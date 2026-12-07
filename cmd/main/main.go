package main

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"html"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"sync/atomic"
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

	if !cfg.AllowEphemeralSecrets && (cfg.OpaqueServerMaterial.String() == "" || cfg.TOTPEncryptionKey.String() == "") {
		return errors.New("PASSGEN_OPAQUE_SERVER_MATERIAL and PASSGEN_TOTP_ENCRYPTION_KEY are required; set PASSGEN_ALLOW_EPHEMERAL_SECRETS=true only for disposable development")
	}
	opaqueServer, err := appopaque.New(cfg.OpaqueServerMaterial.String())
	if err != nil {
		return err
	}
	if cfg.OpaqueServerMaterial.String() == "" {
		log.Error("CRITICAL: Using ephemeral OPAQUE server material - all users will lose access on restart!")
	}
	totpKey, err := loadSecretKey(cfg.TOTPEncryptionKey.String())
	if err != nil {
		return fmt.Errorf("load TOTP encryption key: %w", err)
	}
	if cfg.TOTPEncryptionKey.String() == "" {
		log.Error("CRITICAL: Using ephemeral TOTP encryption key - all TOTP secrets will be lost on restart!")
	}
	totpService, err := security.NewTOTPService(totpKey)
	if err != nil {
		return err
	}
	store, err := vaultsqlite.Open(cfg.DatabasePath)
	if err != nil {
		return err
	}
	defer store.Close()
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

	// Keep discovery/session checks separate from credential attempts. A page reload
	// may call setup/status repeatedly, while login and TOTP endpoints must remain strict.
	stopCtx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	authLimiter := ratelimit.New(stopCtx, rate.Limit(10.0/60.0), 10)
	loginLimiter := ratelimit.New(stopCtx, rate.Limit(cfg.AuthRateLimit), 5)
	vaultMasterLimiter := ratelimit.New(stopCtx, rate.Limit(cfg.AuthRateLimit), 10)
	registrationLimiter := ratelimit.New(stopCtx, rate.Limit(3.0/60.0), 3)
	totpVerifyLimiter := ratelimit.New(stopCtx, rate.Limit(5.0/60.0), 5)
	totpSetupLimiter := ratelimit.New(stopCtx, rate.Limit(10.0/60.0), 5)
	sessionLimiter := ratelimit.New(stopCtx, rate.Limit(30.0/60.0), 10)
	adminLimiter := ratelimit.New(stopCtx, rate.Limit(cfg.AdminRateLimit), 10)
	setupLimiter := ratelimit.New(stopCtx, rate.Limit(2), 20)
	getIP := func(r *http.Request) string {
		return middleware.GetClientIP(r, cfg.TrustedProxyHeaders, cfg.TrustedProxyCIDRs)
	}

	authHandler := authhttp.New(auth, store, totpService, auditService, authhttp.Config{PublicOrigin: cfg.PublicOrigin, SessionIdle: cfg.SessionIdle, SessionAbsolute: cfg.SessionAbsolute, InviteTTL: cfg.InviteTTL, CookieSecure: cfg.CookieSecure, TLSEnabled: cfg.BackendTLSEnabled})
	vaultHandler := vaulthttp.New(auth, store, cfg.PublicOrigin)

	// Create backend API mux with base path support
	api := http.NewServeMux()
	var draining atomic.Bool
	api.Handle("GET /api/ready", authHandler.Middleware(readinessHandler(store.CheckReadiness, draining.Load)))
	registerVaultRoutes(api, authHandler.Middleware, vaultHandler)
	authHandlerWithLimit := func(limiter *ratelimit.Limiter) http.Handler {
		return limiter.Middleware(getIP)(authHandler.Middleware(authHandler))
	}
	api.Handle("/api/auth/register/start", authHandlerWithLimit(registrationLimiter))
	api.Handle("/api/auth/register/finish", authHandlerWithLimit(registrationLimiter))
	api.Handle("/api/auth/login/start", authHandlerWithLimit(loginLimiter))
	api.Handle("/api/auth/login/finish", authHandlerWithLimit(loginLimiter))
	api.Handle("/api/auth/vault-import/", authHandlerWithLimit(vaultMasterLimiter))
	api.Handle("/api/auth/totp/verify", authHandlerWithLimit(totpVerifyLimiter))
	api.Handle("/api/auth/totp/setup", authHandlerWithLimit(totpSetupLimiter))
	api.Handle("/api/auth/totp/confirm", authHandlerWithLimit(totpSetupLimiter))
	api.Handle("/api/auth/logout", authHandlerWithLimit(sessionLimiter))
	api.Handle("/api/auth/", authHandlerWithLimit(authLimiter))
	api.Handle("/api/admin/", authHandlerWithLimit(adminLimiter))
	api.Handle("/api/setup/", authHandlerWithLimit(setupLimiter))
	api.Handle("/api/", authHandler.Middleware(authHandler))

	frontend, err := newFrontendHandler(cfg.FrontendBuildDir, cfg.BackendProxyURL, cfg.BasePath, cfg.FrontendTLSEnabled)
	if err != nil {
		return err
	}

	backendServer := &http.Server{Addr: cfg.BackendAddr, Handler: mountAPI(cfg.BasePath, api), DisableGeneralOptionsHandler: false, TLSConfig: nil, ReadTimeout: 15 * time.Second, ReadHeaderTimeout: 10 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 0, MaxHeaderValueCount: 0, TLSNextProto: nil, ConnState: nil, ErrorLog: nil, BaseContext: nil, ConnContext: nil, HTTP2: nil, Protocols: nil, DisableClientPriority: false}
	frontendServer := &http.Server{Addr: cfg.FrontendAddr, Handler: frontend, DisableGeneralOptionsHandler: false, TLSConfig: nil, ReadTimeout: 15 * time.Second, ReadHeaderTimeout: 10 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 0, MaxHeaderValueCount: 0, TLSNextProto: nil, ConnState: nil, ErrorLog: nil, BaseContext: nil, ConnContext: nil, HTTP2: nil, Protocols: nil, DisableClientPriority: false}
	backendListener, frontendListener, err := bindListeners(stopCtx, backendServer.Addr, frontendServer.Addr)
	if err != nil {
		return err
	}
	errorsCh := make(chan error, 2)
	go serveHTTP(backendServer, backendListener, listenerTLS{enabled: cfg.BackendTLSEnabled, certFile: cfg.BackendCertFile, keyFile: cfg.BackendKeyFile}, errorsCh)
	go serveHTTP(frontendServer, frontendListener, listenerTLS{enabled: cfg.FrontendTLSEnabled, certFile: cfg.FrontendCertFile, keyFile: cfg.FrontendKeyFile}, errorsCh)
	log.Info("listeners bound", logger.String("backend_addr", backendListener.Addr().String()), logger.String("frontend_addr", frontendListener.Addr().String()))

	var serveErr error
	select {
	case serveErr = <-errorsCh:
	case <-stopCtx.Done():
	}
	draining.Store(true)
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return drainServers(shutdownCtx, frontendServer, backendServer, serveErr)
}

type drainableServer interface {
	Shutdown(ctx context.Context) error
	Close() error
}

// mountAPI removes the mount point before any API routing or rate-limit selection.
func mountAPI(basePath string, api http.Handler) http.Handler {
	if basePath == "" {
		return api
	}
	mounted := http.StripPrefix(basePath, api)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, basePath+"/") {
			http.NotFound(w, r)
			return
		}
		mounted.ServeHTTP(w, r)
	})
}

func readinessHandler(probe func(context.Context) error, draining func() bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		ctx, cancel := context.WithTimeout(r.Context(), time.Second)
		defer cancel()
		if draining() || probe(ctx) != nil || draining() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
	}
}

func drainServers(ctx context.Context, frontend, backend drainableServer, serveErr error) error {
	if errors.Is(serveErr, http.ErrServerClosed) {
		serveErr = nil
	}
	for _, entry := range []struct {
		name   string
		server drainableServer
	}{
		{name: "frontend", server: frontend},
		{name: "backend", server: backend},
	} {
		if err := entry.server.Shutdown(ctx); err != nil {
			serveErr = errors.Join(serveErr, fmt.Errorf("drain %s: %w", entry.name, err))
			if err := entry.server.Close(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				serveErr = errors.Join(serveErr, fmt.Errorf("close %s: %w", entry.name, err))
			}
		}
	}
	return serveErr
}

func bindListeners(ctx context.Context, backend, frontend string) (net.Listener, net.Listener, error) {
	var config net.ListenConfig
	backendListener, err := config.Listen(ctx, "tcp", backend)
	if err != nil {
		return nil, nil, fmt.Errorf("bind backend listener: %w", err)
	}
	frontendListener, err := config.Listen(ctx, "tcp", frontend)
	if err != nil {
		return nil, nil, errors.Join(fmt.Errorf("bind frontend listener: %w", err), backendListener.Close())
	}
	return backendListener, frontendListener, nil
}

type listenerTLS struct {
	enabled  bool
	certFile string
	keyFile  string
}

func serveHTTP(server *http.Server, listener net.Listener, tls listenerTLS, errorsCh chan<- error) {
	defer func() { _ = listener.Close() }()
	var err error
	if tls.enabled {
		err = server.ServeTLS(listener, tls.certFile, tls.keyFile)
	} else {
		err = server.Serve(listener)
	}
	errorsCh <- err
}

func newFrontendHandler(buildDir, backendProxyURL, basePath string, tlsEnabled bool) (http.Handler, error) {
	target, err := url.Parse(backendProxyURL)
	if err != nil || (target.Scheme != "http" && target.Scheme != "https") || target.Host == "" {
		return nil, errors.New("invalid backend proxy URL")
	}
	apiProxy := httputil.NewSingleHostReverseProxy(target)
	// This listener cannot validate the grant; the backend does so before reading the batch.
	importProxy := withVaultImportTimeouts(apiProxy, 65*time.Second, 90*time.Second)
	fileServer := http.FileServer(http.Dir(buildDir))

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Proxy API requests to backend
		if r.Method == http.MethodPost && r.URL.Path == basePath+vaultImportPath {
			importProxy.ServeHTTP(w, r)
			return
		}
		if strings.HasPrefix(r.URL.Path, basePath+"/api/") {
			apiProxy.ServeHTTP(w, r)
			return
		}

		// Security headers
		w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		if tlsEnabled {
			w.Header().Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
		}

		// Handle base path routing for static files
		requestPath := r.URL.Path
		if basePath != "" && strings.HasPrefix(requestPath, basePath) {
			requestPath = strings.TrimPrefix(requestPath, basePath)
		}
		if requestPath == "" {
			requestPath = "/"
		}

		// Check if file exists
		filePath := filepath.Join(buildDir, filepath.Clean(requestPath))
		if _, err := os.Stat(filePath); err != nil || requestPath == "/" {
			// Serve index.html for SPA routing
			indexPath := filepath.Join(buildDir, "index.html")
			if _, err := os.Stat(indexPath); err != nil {
				http.Error(w, "frontend is not built", http.StatusServiceUnavailable)
				return
			}

			// Inject base path into index.html with HTML escaping
			content, err := os.ReadFile(indexPath)
			if err != nil {
				http.Error(w, "cannot read index.html", http.StatusInternalServerError)
				return
			}

			// Replace base-path meta tag with HTML escaping
			htmlContent := string(content)
			htmlContent = strings.Replace(htmlContent, `<meta name="base-path" content="" />`, `<meta name="base-path" content="`+html.EscapeString(basePath)+`" />`, 1)

			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Write([]byte(htmlContent))
			return
		}

		// Serve static file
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
