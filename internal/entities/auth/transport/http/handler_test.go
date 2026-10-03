package http

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/ra1phdd/passgen/internal/entities/auth/service"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

type loginFinishAuthMock struct{}

func (loginFinishAuthMock) StartRegistration(context.Context, string, string, []byte, bool) (string, []byte, error) {
	return "", nil, nil
}
func (loginFinishAuthMock) CompleteRegistration(context.Context, string, string, []byte, []byte, bool) (service.SessionResult, error) {
	return service.SessionResult{Token: "", CSRFToken: "", User: sqlite.User{ID: "", Username: "", Role: "", Status: "", OpaqueRecord: nil, CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}}, nil
}
func (loginFinishAuthMock) StartLogin(context.Context, string, []byte) (string, []byte, error) {
	return "", nil, nil
}
func (loginFinishAuthMock) FinishLogin(context.Context, string, []byte) (string, service.SessionResult, bool, error) {
	return "challenge-1", service.SessionResult{Token: "", CSRFToken: "", User: sqlite.User{ID: "", Username: "", Role: "", Status: "", OpaqueRecord: nil, CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}}, true, nil
}
func (loginFinishAuthMock) FinishTOTP(context.Context, string, string, func(context.Context, sqlite.User, string) bool) (service.SessionResult, error) {
	return service.SessionResult{Token: "", CSRFToken: "", User: sqlite.User{ID: "", Username: "", Role: "", Status: "", OpaqueRecord: nil, CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}}, nil
}
func (loginFinishAuthMock) ValidateSession(context.Context, string) (sqlite.User, sqlite.Session, error) {
	return sqlite.User{ID: "", Username: "", Role: "", Status: "", OpaqueRecord: nil, CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}, sqlite.Session{ID: "", TokenHash: nil, CSRFHash: nil, UserID: "", CreatedAt: time.Time{}, LastSeenAt: time.Time{}, ExpiresAt: time.Time{}}, nil
}

type noopAuditMock struct{}

func (noopAuditMock) Log(context.Context, string, string, string) {}

func TestAdminInvitationDTOUsesPublicSnakeCaseMetadata(t *testing.T) {
	t.Parallel()
	invitation := sqlite.Invitation{
		ID:        "invite-1",
		TokenHash: []byte("secret-hash"),
		CreatedBy: "admin-1",
		CreatedAt: time.Unix(1, 0).UTC(),
		ExpiresAt: time.Unix(2, 0).UTC(),
	}

	payload, err := json.Marshal(adminInvitation(invitation))
	if err != nil {
		t.Fatalf("json.Marshal() error = %v", err)
	}
	var got map[string]any
	if err := json.Unmarshal(payload, &got); err != nil {
		t.Fatalf("json.Unmarshal() error = %v", err)
	}
	if got["id"] != "invite-1" || got["created_by"] != "admin-1" {
		t.Fatalf("DTO = %#v, want snake_case metadata", got)
	}
	if _, ok := got["TokenHash"]; ok {
		t.Fatalf("DTO exposes Go storage field TokenHash: %#v", got)
	}
	if _, ok := got["token_hash"]; ok {
		t.Fatalf("DTO exposes token_hash: %#v", got)
	}
}

func TestAdminSessionDTOUsesPublicSnakeCaseMetadata(t *testing.T) {
	t.Parallel()
	session := sqlite.Session{
		ID:         "session-1",
		TokenHash:  []byte("session-hash"),
		CSRFHash:   []byte("csrf-hash"),
		UserID:     "user-1",
		CreatedAt:  time.Unix(1, 0).UTC(),
		LastSeenAt: time.Unix(2, 0).UTC(),
		ExpiresAt:  time.Unix(3, 0).UTC(),
	}

	payload, err := json.Marshal(adminSession(session))
	if err != nil {
		t.Fatalf("json.Marshal() error = %v", err)
	}
	var got map[string]any
	if err := json.Unmarshal(payload, &got); err != nil {
		t.Fatalf("json.Unmarshal() error = %v", err)
	}
	if got["id"] != "session-1" || got["user_id"] != "user-1" {
		t.Fatalf("DTO = %#v, want snake_case metadata", got)
	}
	if _, ok := got["TokenHash"]; ok {
		t.Fatalf("DTO exposes Go storage field TokenHash: %#v", got)
	}
	if _, ok := got["CSRFHash"]; ok {
		t.Fatalf("DTO exposes Go storage field CSRFHash: %#v", got)
	}
}

func TestMiddlewareRequiresCSRFForTOTPVerify(t *testing.T) {
	t.Parallel()
	handler := &Handler{auth: nil, store: nil, totp: nil, audit: nil, cfg: Config{PublicOrigin: "https://passgen.example", SessionIdle: 0, SessionAbsolute: 0, InviteTTL: 0, CookieSecure: false, TLSEnabled: false}, mux: http.NewServeMux()}
	nextCalled := false
	next := http.HandlerFunc(func(http.ResponseWriter, *http.Request) { nextCalled = true })
	request := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "https://passgen.example/api/auth/totp/verify", nil)
	request.Header.Set("Origin", "https://passgen.example")
	response := httptest.NewRecorder()

	handler.Middleware(next).ServeHTTP(response, request)

	if response.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want %d", response.Code, http.StatusForbidden)
	}
	if nextCalled {
		t.Fatal("next handler called without pre-auth CSRF token")
	}
}

func TestMiddlewareAcceptsMatchingPreAuthCSRFForTOTPVerify(t *testing.T) {
	t.Parallel()
	handler := &Handler{auth: nil, store: nil, totp: nil, audit: nil, cfg: Config{PublicOrigin: "https://passgen.example", SessionIdle: 0, SessionAbsolute: 0, InviteTTL: 0, CookieSecure: false, TLSEnabled: false}, mux: http.NewServeMux()}
	nextCalled := false
	next := http.HandlerFunc(func(http.ResponseWriter, *http.Request) { nextCalled = true })
	request := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "https://passgen.example/api/auth/totp/verify", nil)
	request.Header.Set("Origin", "https://passgen.example")
	request.Header.Set("X-Csrf-Token", "challenge-csrf")
	request.Header.Set("Cookie", "csrf=challenge-csrf")
	response := httptest.NewRecorder()

	handler.Middleware(next).ServeHTTP(response, request)

	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", response.Code, http.StatusOK)
	}
	if !nextCalled {
		t.Fatal("next handler was not called with valid pre-auth CSRF token")
	}
}

func TestMiddlewareRequiresSameOriginForPublicMutations(t *testing.T) {
	t.Parallel()
	handler := &Handler{auth: nil, store: nil, totp: nil, audit: nil, cfg: Config{PublicOrigin: "https://passgen.example", SessionIdle: 0, SessionAbsolute: 0, InviteTTL: 0, CookieSecure: false, TLSEnabled: false}, mux: http.NewServeMux()}
	next := http.HandlerFunc(func(http.ResponseWriter, *http.Request) {})
	request := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "https://passgen.example/api/auth/login/start", nil)
	response := httptest.NewRecorder()
	handler.Middleware(next).ServeHTTP(response, request)
	if response.Code != http.StatusForbidden {
		t.Fatalf("missing Origin status = %d, want %d", response.Code, http.StatusForbidden)
	}
	request.Header.Set("Origin", "https://attacker.example")
	response = httptest.NewRecorder()
	handler.Middleware(next).ServeHTTP(response, request)
	if response.Code != http.StatusForbidden {
		t.Fatalf("wrong Origin status = %d, want %d", response.Code, http.StatusForbidden)
	}
}

func TestLoginFinishIssuesPreAuthCSRFTokenForTOTPChallenge(t *testing.T) {
	t.Parallel()
	handler := New(loginFinishAuthMock{}, nil, nil, noopAuditMock{}, Config{PublicOrigin: "https://passgen.example", SessionIdle: time.Minute, SessionAbsolute: time.Hour, InviteTTL: time.Hour, CookieSecure: false, TLSEnabled: false})
	request := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "https://passgen.example/api/auth/login/finish", strings.NewReader(`{"transaction":"tx","message":"message"}`))
	response := httptest.NewRecorder()

	handler.loginFinish(response, request)

	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", response.Code, http.StatusOK)
	}
	if response.Header().Get("Set-Cookie") == "" {
		t.Fatal("login challenge did not issue a CSRF cookie")
	}
	var payload map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if payload["csrf_token"] == nil || payload["csrf_token"] == "" {
		t.Fatalf("response = %#v, want csrf_token", payload)
	}
}

func TestRegisterFinishMarksBootstrapAdminAsRequiringTOTP(t *testing.T) {
	t.Parallel()
	handler := New(loginFinishAuthMock{}, nil, nil, noopAuditMock{}, Config{PublicOrigin: "https://passgen.example", SessionIdle: time.Minute, SessionAbsolute: time.Hour, InviteTTL: time.Hour, CookieSecure: false, TLSEnabled: false})
	request := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "https://passgen.example/api/auth/register/finish", strings.NewReader(`{"transaction":"tx","token":"token","record":"cmVjb3Jk","envelope":"ZW52ZWxvcGU","setup":true}`))
	response := httptest.NewRecorder()

	handler.registerFinish(response, request)

	if response.Code != http.StatusCreated {
		t.Fatalf("status = %d, want %d", response.Code, http.StatusCreated)
	}
	var payload map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if payload["requires_totp_setup"] != true {
		t.Fatalf("response = %#v, want requires_totp_setup=true", payload)
	}
}

type csrfSessionAuthMock struct {
	loginFinishAuthMock

	session sqlite.Session
}

func (m csrfSessionAuthMock) ValidateSession(context.Context, string) (sqlite.User, sqlite.Session, error) {
	return sqlite.User{ID: "", Username: "", Role: "", Status: "", OpaqueRecord: nil, CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}, m.session, nil
}

func TestMiddlewareChecksStoredSessionCSRFHash(t *testing.T) {
	t.Parallel()
	token, err := service.NewToken()
	if err != nil {
		t.Fatalf("service.NewToken() error = %v", err)
	}
	handler := &Handler{
		auth:  csrfSessionAuthMock{loginFinishAuthMock: loginFinishAuthMock{}, session: sqlite.Session{ID: "", TokenHash: nil, CSRFHash: token.Hash, UserID: "", CreatedAt: time.Time{}, LastSeenAt: time.Time{}, ExpiresAt: time.Time{}}},
		store: nil,
		totp:  nil,
		audit: nil,
		cfg:   Config{PublicOrigin: "https://passgen.example", SessionIdle: 0, SessionAbsolute: 0, InviteTTL: 0, CookieSecure: false, TLSEnabled: false},
		mux:   http.NewServeMux(),
	}
	next := http.HandlerFunc(func(http.ResponseWriter, *http.Request) {})

	request := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "https://passgen.example/api/auth/logout", nil)
	request.Header.Set("Origin", "https://passgen.example")
	request.Header.Set("X-Csrf-Token", token.Value)
	request.Header.Set("Cookie", "session=session-token; csrf="+token.Value)
	response := httptest.NewRecorder()
	handler.Middleware(next).ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("valid CSRF status = %d, want %d", response.Code, http.StatusOK)
	}

	request.Header.Set("X-Csrf-Token", "wrong-token")
	request.Header.Set("Cookie", "session=session-token; csrf=wrong-token")
	response = httptest.NewRecorder()
	handler.Middleware(next).ServeHTTP(response, request)
	if response.Code != http.StatusForbidden {
		t.Fatalf("invalid stored CSRF status = %d, want %d", response.Code, http.StatusForbidden)
	}
}
