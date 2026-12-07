package config

import (
	"errors"
	"fmt"
	"strings"
	"time"

	appconfig "github.com/ra1phdd/config"
)

// Config contains process configuration for both HTTP servers.
type Config struct {
	BackendAddr           string                 `json:"backend_addr" yaml:"backend_addr" env:"PASSGEN_BACKEND_ADDR"`
	BackendProxyURL       string                 `json:"backend_proxy_url" yaml:"backend_proxy_url" env:"PASSGEN_BACKEND_PROXY_URL"`
	FrontendAddr          string                 `json:"frontend_addr" yaml:"frontend_addr" env:"PASSGEN_FRONTEND_ADDR"`
	DatabasePath          string                 `json:"database_path" yaml:"database_path" env:"PASSGEN_DATABASE_PATH"`
	PublicOrigin          string                 `json:"public_origin" yaml:"public_origin" env:"PASSGEN_PUBLIC_ORIGIN"`
	BasePath              string                 `json:"base_path" yaml:"base_path" env:"PASSGEN_BASE_PATH"`
	BackendTLSEnabled     bool                   `json:"backend_tls_enabled" yaml:"backend_tls_enabled" env:"PASSGEN_BACKEND_TLS_ENABLED"`
	FrontendTLSEnabled    bool                   `json:"frontend_tls_enabled" yaml:"frontend_tls_enabled" env:"PASSGEN_FRONTEND_TLS_ENABLED"`
	BackendCertFile       string                 `json:"backend_cert_file" yaml:"backend_cert_file" env:"PASSGEN_BACKEND_CERT_FILE"`
	BackendKeyFile        string                 `json:"backend_key_file" yaml:"backend_key_file" env:"PASSGEN_BACKEND_KEY_FILE"`
	FrontendCertFile      string                 `json:"frontend_cert_file" yaml:"frontend_cert_file" env:"PASSGEN_FRONTEND_CERT_FILE"`
	FrontendKeyFile       string                 `json:"frontend_key_file" yaml:"frontend_key_file" env:"PASSGEN_FRONTEND_KEY_FILE"`
	FrontendBuildDir      string                 `json:"frontend_build_dir" yaml:"frontend_build_dir" env:"PASSGEN_FRONTEND_BUILD_DIR"`
	TrustedProxyHeaders   bool                   `json:"trusted_proxy_headers" yaml:"trusted_proxy_headers" env:"PASSGEN_TRUSTED_PROXY_HEADERS"`
	TrustedProxyCIDRs     string                 `json:"trusted_proxy_cidrs" yaml:"trusted_proxy_cidrs" env:"PASSGEN_TRUSTED_PROXY_CIDRS"`
	AllowEphemeralSecrets bool                   `json:"allow_ephemeral_secrets" yaml:"allow_ephemeral_secrets" env:"PASSGEN_ALLOW_EPHEMERAL_SECRETS"`
	CookieSecure          bool                   `json:"cookie_secure" yaml:"cookie_secure" env:"PASSGEN_COOKIE_SECURE"`
	OpaqueServerMaterial  appconfig.SecureString `json:"opaque_server_material,omitzero" yaml:"opaque_server_material,omitempty" env:"PASSGEN_OPAQUE_SERVER_MATERIAL"`
	TOTPEncryptionKey     appconfig.SecureString `json:"totp_encryption_key,omitzero" yaml:"totp_encryption_key,omitempty" env:"PASSGEN_TOTP_ENCRYPTION_KEY"`
	SessionIdle           time.Duration          `json:"session_idle" yaml:"session_idle" env:"PASSGEN_SESSION_IDLE"`
	SessionAbsolute       time.Duration          `json:"session_absolute" yaml:"session_absolute" env:"PASSGEN_SESSION_ABSOLUTE"`
	SetupTTL              time.Duration          `json:"setup_ttl" yaml:"setup_ttl" env:"PASSGEN_SETUP_TTL"`
	InviteTTL             time.Duration          `json:"invite_ttl" yaml:"invite_ttl" env:"PASSGEN_INVITE_TTL"`
	AuthRateLimit         float64                `json:"auth_rate_limit" yaml:"auth_rate_limit" env:"PASSGEN_AUTH_RATE_LIMIT"`
	AdminRateLimit        float64                `json:"admin_rate_limit" yaml:"admin_rate_limit" env:"PASSGEN_ADMIN_RATE_LIMIT"`
	LogLevel              string                 `json:"log_level" yaml:"log_level" env:"PASSGEN_LOG_LEVEL"`
	LogFile               string                 `json:"log_file" yaml:"log_file" env:"PASSGEN_LOG_FILE"`
}

func defaults() *Config {
	return &Config{
		BackendAddr:           "127.0.0.1:8090",
		BackendProxyURL:       "http://127.0.0.1:8090",
		FrontendAddr:          "127.0.0.1:8080",
		DatabasePath:          "passgen.db",
		PublicOrigin:          "https://localhost",
		BasePath:              "",
		BackendTLSEnabled:     false,
		FrontendTLSEnabled:    false,
		BackendCertFile:       "",
		BackendKeyFile:        "",
		FrontendCertFile:      "",
		FrontendKeyFile:       "",
		FrontendBuildDir:      "web/dist",
		TrustedProxyHeaders:   false,
		TrustedProxyCIDRs:     "",
		AllowEphemeralSecrets: false,
		CookieSecure:          true,
		OpaqueServerMaterial:  appconfig.SecureString{},
		TOTPEncryptionKey:     appconfig.SecureString{},
		SessionIdle:           15 * time.Minute,
		SessionAbsolute:       8 * time.Hour,
		SetupTTL:              15 * time.Minute,
		InviteTTL:             24 * time.Hour,
		AuthRateLimit:         5.0 / 60.0,
		AdminRateLimit:        10.0 / 60.0,
		LogLevel:              "info",
		LogFile:               "",
	}
}

// Validate checks configuration that cannot be safely inferred at runtime.
func (c *Config) Validate() error {
	if strings.TrimSpace(c.BackendAddr) == "" || strings.TrimSpace(c.FrontendAddr) == "" {
		return errors.New("server addresses must not be empty")
	}
	if strings.TrimSpace(c.BackendProxyURL) == "" {
		return errors.New("backend proxy URL must not be empty")
	}
	if strings.TrimSpace(c.DatabasePath) == "" {
		return errors.New("database path must not be empty")
	}
	if c.BasePath != "" {
		if !strings.HasPrefix(c.BasePath, "/") {
			return errors.New("base_path must start with /")
		}
		for segment := range strings.SplitSeq(c.BasePath[1:], "/") {
			if segment == "" || segment == "." || segment == ".." || strings.ContainsFunc(segment, invalidBasePathRune) {
				return errors.New("base_path must contain nonempty ASCII URL segments, without dot segments or a trailing slash")
			}
		}
	}
	if c.SessionIdle <= 0 || c.SessionAbsolute <= 0 || c.SetupTTL <= 0 || c.InviteTTL <= 0 {
		return errors.New("timeouts must be positive")
	}
	if c.SessionIdle >= c.SessionAbsolute {
		return errors.New("session idle timeout must be shorter than absolute timeout")
	}
	if c.TrustedProxyHeaders && strings.TrimSpace(c.TrustedProxyCIDRs) == "" {
		return errors.New("trusted proxy headers require trusted proxy CIDRs")
	}
	if c.BackendTLSEnabled && (c.BackendCertFile == "" || c.BackendKeyFile == "") {
		return errors.New("backend TLS requires certificate and key")
	}
	if c.FrontendTLSEnabled && (c.FrontendCertFile == "" || c.FrontendKeyFile == "") {
		return errors.New("frontend TLS requires certificate and key")
	}
	return nil
}

func invalidBasePathRune(r rune) bool {
	return (r < 'a' || r > 'z') && (r < 'A' || r > 'Z') && (r < '0' || r > '9') && !strings.ContainsRune("._~-", r)
}

// Load reads config, security overlay, dotenv, and process environment.
func Load() (*Config, error) {
	cfg, err := appconfig.LoadGeneric(
		defaults,
		appconfig.WithConfigPath(".env"),
		appconfig.WithSecurityPath(".security.yml"),
		appconfig.WithMissingConfigAllowed(true),
		appconfig.WithEmptyConfigAllowed(true),
		appconfig.WithStrictJSON(true),
	)
	if err != nil {
		return nil, fmt.Errorf("load configuration: %w", err)
	}
	if err := cfg.Validate(); err != nil {
		return nil, fmt.Errorf("validate configuration: %w", err)
	}
	return cfg, nil
}
