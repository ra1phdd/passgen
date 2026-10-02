package main

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/ra1phdd/logger"
	"github.com/ra1phdd/passgen/internal/core/audit"
	appcfg "github.com/ra1phdd/passgen/internal/core/config"
	"github.com/ra1phdd/passgen/internal/core/middleware"
	appopaque "github.com/ra1phdd/passgen/internal/core/opaque"
	"github.com/ra1phdd/passgen/internal/core/ratelimit"
	"github.com/ra1phdd/passgen/internal/core/security"
	authservice "github.com/ra1phdd/passgen/internal/entities/auth/service"
	authhttp "github.com/ra1phdd/passgen/internal/entities/auth/transport/http"
	vaultsqlite "github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
	vaulthttp "github.com/ra1phdd/passgen/internal/entities/vault/transport/http"
	"golang.org/x/time/rate"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run() error {
	cfg, err := appcfg.Load()
	if err != nil {
		return err
	}
	logOptions := []logger.Option{logger.WithLevelString(cfg.LogLevel), logger.WithComponent("passgen")}
	if cfg.LogFile == "" {
		logOptions = append(logOptions, logger.WithoutFile())
	} else {
		logOptions = append(logOptions, logger.WithFile(cfg.LogFile))
	}
	log := logger.New(logOptions...)

	store, err := vaultsqlite.Open(cfg.DatabasePath)
	if err != nil {
		return err
	}
	defer store.Close()
	if !cfg.AllowEphemeralSecrets && (cfg.OpaqueServerMaterial.String() == "" || cfg.TOTPEncryptionKey.String() == "") {
		return errors.New("PASSGEN_OPAQUE_SERVER_MATERIAL and PASSGEN_TOTP_ENCRYPTION_KEY are required; set PASSGEN_ALLOW_EPHEMERAL_SECRETS=true only for disposable development")
	}
	opaqueServer, err := appopaque.New(cfg.OpaqueServerMaterial.String())
	if err != nil {
		return err
	}
	totpKey, err := loadSecretKey(cfg.TOTPEncryptionKey.String())
	if err != nil {
		return fmt.Errorf("load TOTP encryption key: %w", err)
	}
	totpService, err := security.NewTOTPService(totpKey)
	if err != nil {
		return err
	}
	auditService := audit.New(store)
	auth := authservice.New(store, opaqueServer, authservice.Config{
		SessionIdle:     cfg.SessionIdle,
		SessionAbsolute: cfg.SessionAbsolute,
		SetupTTL:        cfg.SetupTTL,
		InviteTTL:       cfg.InviteTTL,
	}, log.Named("auth"))
	if err := auth.EnsureBootstrap(context.Background()); err != nil {
		return err
	}

	// Rate limiters: 5 requests per minute for auth, 10 for admin
	authLimiter := ratelimit.New(rate.Limit(cfg.AuthRateLimit), 5)
	adminLimiter := ratelimit.New(rate.Limit(cfg.AdminRateLimit), 10)
	getIP := func(r *http.Request) string {
		return middleware.GetClientIP(r, cfg.TrustedProxyHeaders, cfg.TrustedProxyCIDRs)
	}

	authHandler := authhttp.New(auth, store, totpService, auditService, authhttp.Config{PublicOrigin: cfg.PublicOrigin, SessionIdle: cfg.SessionIdle, SessionAbsolute: cfg.SessionAbsolute, InviteTTL: cfg.InviteTTL, CookieSecure: cfg.CookieSecure, TLSEnabled: cfg.BackendTLSEnabled})
	vaultHandler := vaulthttp.New(auth, store, cfg.PublicOrigin)
	api := http.NewServeMux()
	api.Handle(cfg.BasePath+"/api/vault/", authHandler.Middleware(vaultHandler))
	api.Handle(cfg.BasePath+"/api/auth/", authLimiter.Middleware(getIP)(authHandler.Middleware(authHandler)))
	api.Handle(cfg.BasePath+"/api/admin/", adminLimiter.Middleware(getIP)(authHandler.Middleware(authHandler)))
	api.Handle(cfg.BasePath+"/api/", authHandler.Middleware(authHandler))
	frontend, err := newFrontendHandler(cfg.FrontendBuildDir, cfg.BackendProxyURL, cfg.BasePath, cfg.FrontendTLSEnabled)
	if err != nil {
		return err
	}

	backendServer := &http.Server{Addr: cfg.BackendAddr, Handler: api, DisableGeneralOptionsHandler: false, TLSConfig: nil, ReadTimeout: 15 * time.Second, ReadHeaderTimeout: 10 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 0, MaxHeaderValueCount: 0, TLSNextProto: nil, ConnState: nil, ErrorLog: nil, BaseContext: nil, ConnContext: nil, HTTP2: nil, Protocols: nil, DisableClientPriority: false}
	frontendServer := &http.Server{Addr: cfg.FrontendAddr, Handler: frontend, DisableGeneralOptionsHandler: false, TLSConfig: nil, ReadTimeout: 15 * time.Second, ReadHeaderTimeout: 10 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 0, MaxHeaderValueCount: 0, TLSNextProto: nil, ConnState: nil, ErrorLog: nil, BaseContext: nil, ConnContext: nil, HTTP2: nil, Protocols: nil, DisableClientPriority: false}
	errorsCh := make(chan error, 2)
	go serveHTTP(backendServer, cfg.BackendTLSEnabled, cfg.BackendCertFile, cfg.BackendKeyFile, errorsCh)
	go serveHTTP(frontendServer, cfg.FrontendTLSEnabled, cfg.FrontendCertFile, cfg.FrontendKeyFile, errorsCh)
	log.Info("servers started", logger.String("backend_addr", cfg.BackendAddr), logger.String("frontend_addr", cfg.FrontendAddr))

	stopCtx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	select {
	case err := <-errorsCh:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			return err
		}
	case <-stopCtx.Done():
	}
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = backendServer.Shutdown(shutdownCtx)
	_ = frontendServer.Shutdown(shutdownCtx)
	return nil
}

func serveHTTP(server *http.Server, tlsEnabled bool, certFile, keyFile string, errorsCh chan<- error) {
	var err error
	if tlsEnabled {
		err = server.ListenAndServeTLS(certFile, keyFile)
	} else {
		err = server.ListenAndServe()
	}
	errorsCh <- err
}

func newFrontendHandler(buildDir, backendProxyURL, basePath string, tlsEnabled bool) (http.Handler, error) {
	target, err := url.Parse(backendProxyURL)
	if err != nil || (target.Scheme != "http" && target.Scheme != "https") || target.Host == "" {
		return nil, errors.New("invalid backend proxy URL")
	}
	apiProxy := httputil.NewSingleHostReverseProxy(target)
	fileServer := http.FileServer(http.Dir(buildDir))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Strip base path for API requests
		if strings.HasPrefix(r.URL.Path, basePath+"/api/") {
			apiProxy.ServeHTTP(w, r)
			return
		}
		w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		if tlsEnabled {
			w.Header().Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
		}

		// Handle base path routing for frontend
		requestPath := strings.TrimPrefix(r.URL.Path, basePath)
		if requestPath == "" {
			requestPath = "/"
		}

		path := filepath.Join(buildDir, filepath.Clean(requestPath))
		if _, err := os.Stat(path); err != nil || requestPath == "/" {
			requestPath = "/"
		}
		if requestPath == "/" {
			index := filepath.Join(buildDir, "index.html")
			if _, err := os.Stat(index); err != nil {
				http.Error(w, "frontend is not built", http.StatusServiceUnavailable)
				return
			}
			http.ServeFile(w, r, index)
			return
		}
		r.URL.Path = requestPath
		fileServer.ServeHTTP(w, r)
	}), nil
}

func loadSecretKey(value string) ([]byte, error) {
	if value == "" {
		key := make([]byte, 32)
		if _, err := rand.Read(key); err != nil {
			return nil, err
		}
		return key, nil
	}
	if key, err := hex.DecodeString(value); err == nil && len(key) == 32 {
		return key, nil
	}
	if key, err := base64.RawURLEncoding.DecodeString(value); err == nil && len(key) == 32 {
		return key, nil
	}
	return nil, errors.New("secret must be a 32-byte hex or base64url value")
}
