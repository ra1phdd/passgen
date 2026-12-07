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

func (loginFinishAuthMock) InspectSession(context.Context, string) (sqlite.User, sqlite.Session, error) {
	return sqlite.User{}, sqlite.Session{}, service.ErrUnauthorized
}

func (loginFinishAuthMock) StartRegistration(context.Context, string, string, []byte, bool) (string, []byte, error) {
	return "", nil, nil
}
func (loginFinishAuthMock) CompleteRegistration(context.Context, string, string, []byte, []byte, bool) (service.SessionResult, error) {
	return service.SessionResult{Token: "", CSRFToken: "", User: sqlite.User{ID: "", Username: "", Role: "", Status: "", OpaqueRecord: nil, CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}, MFAVerified: false, SessionID: "", IssuedAt: time.Time{}, ExpiresAt: time.Time{}}, nil
}
func (loginFinishAuthMock) StartLogin(context.Context, string, []byte) (string, []byte, error) {
	return "", nil, nil
}
func (loginFinishAuthMock) FinishLogin(context.Context, string, []byte) (string, service.SessionResult, bool, error) {
	return "challenge-1", service.SessionResult{Token: "", CSRFToken: "fixture-challenge-csrf", User: sqlite.User{ID: "", Username: "", Role: "", Status: "", OpaqueRecord: nil, CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}, MFAVerified: false, SessionID: "", IssuedAt: time.Time{}, ExpiresAt: time.Time{}}, true, nil
}
func (loginFinishAuthMock) FinishTOTP(context.Context, service.TOTPLoginProof, func(sqlite.User, string) (int64, error)) (service.SessionResult, error) {
	return service.SessionResult{Token: "", CSRFToken: "", User: sqlite.User{ID: "", Username: "", Role: "", Status: "", OpaqueRecord: nil, CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}, MFAVerified: false, SessionID: "", IssuedAt: time.Time{}, ExpiresAt: time.Time{}}, nil
}
func (loginFinishAuthMock) ValidateSession(context.Context, string) (sqlite.User, sqlite.Session, error) {
	return sqlite.User{ID: "", Username: "", Role: "", Status: "", OpaqueRecord: nil, CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}, sqlite.Session{ID: "", TokenHash: nil, CSRFHash: nil, UserID: "", CreatedAt: time.Time{}, LastSeenAt: time.Time{}, ExpiresAt: time.Time{}, MFAVerified: false}, nil
}

type noopAuditMock struct{}

func (noopAuditMock) Log(context.Context, string, string, string) {}

type adminAuthMock struct {
	loginFinishAuthMock

	mfaVerified bool
}

func (m adminAuthMock) ValidateSession(context.Context, string) (sqlite.User, sqlite.Session, error) {
	return sqlite.User{ID: "admin-1", Username: "admin", Role: "admin", Status: "active", OpaqueRecord: nil, CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: true}, sqlite.Session{ID: "session-1", TokenHash: nil, CSRFHash: nil, UserID: "admin-1", CreatedAt: time.Time{}, LastSeenAt: time.Time{}, ExpiresAt: time.Time{}, MFAVerified: m.mfaVerified}, nil
}

func TestAdminRequiresMFAProofOnCurrentSession(t *testing.T) {
	t.Parallel()
	handler := New(adminAuthMock{loginFinishAuthMock: loginFinishAuthMock{}, mfaVerified: false}, &blockStoreMock{EnrollmentStore: nil, status: ""}, nil, noopAuditMock{}, adminTestConfig())
	request := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/admin/users", nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusForbidden {
		t.Fatalf("session without MFA proof: status = %d, want %d", response.Code, http.StatusForbidden)
	}
}

type blockStoreMock struct {
	service.EnrollmentStore

	status string
}

func (s *blockStoreMock) CountUsers(context.Context) (int, error)                   { return 0, nil }
func (s *blockStoreMock) CreateInvitation(context.Context, sqlite.Invitation) error { return nil }
func (s *blockStoreMock) CreateTargetAuditEvent(context.Context, sqlite.TargetAuditEvent) error {
	return nil
}
func (s *blockStoreMock) ListAdminUsers(context.Context, sqlite.AdminPage) (sqlite.AdminListing[sqlite.User], error) {
	return sqlite.AdminListing[sqlite.User]{Items: nil, Next: nil}, nil
}
func (s *blockStoreMock) ListAdminInvitations(context.Context, sqlite.AdminPage) (sqlite.AdminListing[sqlite.ListedInvitation], error) {
	return sqlite.AdminListing[sqlite.ListedInvitation]{Items: nil, Next: nil}, nil
}
func (s *blockStoreMock) ListAdminSessions(context.Context, sqlite.AdminPage, sqlite.SessionActivity) (sqlite.AdminListing[sqlite.ActiveSession], error) {
	return sqlite.AdminListing[sqlite.ActiveSession]{Items: nil, Next: nil}, nil
}
func (s *blockStoreMock) SetUserStatus(_ context.Context, _, status string) error {
	s.status = status
	return nil
}
func (s *blockStoreMock) DeleteUserWithAudit(context.Context, string, sqlite.TargetAuditEvent) error {
	return nil
}
func (s *blockStoreMock) RevokeSessionWithAudit(context.Context, string, sqlite.TargetAuditEvent) error {
	return nil
}
func (s *blockStoreMock) RevokeSession(context.Context, string) error                { return nil }
func (s *blockStoreMock) SetTOTP(context.Context, string, []byte, bool) error        { return nil }
func (s *blockStoreMock) ReplaceBackupCodes(context.Context, string, [][]byte) error { return nil }
func (s *blockStoreMock) ConsumeBackupCode(context.Context, string, []byte) (bool, error) {
	return false, nil
}
func (s *blockStoreMock) FindUserByID(context.Context, string) (sqlite.User, error) {
	return sqlite.User{ID: "", Username: "", Role: "", Status: "", OpaqueRecord: nil, CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}, nil
}

func TestSetBlockedRejectsInvalidValue(t *testing.T) {
	t.Parallel()
	store := &blockStoreMock{EnrollmentStore: nil, status: ""}
	handler := New(adminAuthMock{loginFinishAuthMock: loginFinishAuthMock{}, mfaVerified: true}, store, nil, noopAuditMock{}, Config{PublicOrigin: "https://passgen.example", SessionIdle: time.Minute, SessionAbsolute: time.Hour, InviteTTL: time.Hour, CookieSecure: false, TLSEnabled: false})
	request := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/admin/users/user-1/block?value=unexpected", nil)
	response := httptest.NewRecorder()

	handler.setBlocked(response, request)

	if response.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want %d", response.Code, http.StatusBadRequest)
	}
	if store.status != "" {
		t.Fatalf("status update = %q, want no update", store.status)
	}
}

func adminTestConfig() Config {
	return Config{PublicOrigin: "https://passgen.example", SessionIdle: time.Minute, SessionAbsolute: time.Hour, InviteTTL: time.Hour, CookieSecure: false, TLSEnabled: false}
}

func TestAdminCannotBlockOwnAccount(t *testing.T) {
	t.Parallel()
	store := &blockStoreMock{EnrollmentStore: nil, status: ""}
	handler := New(adminAuthMock{loginFinishAuthMock: loginFinishAuthMock{}, mfaVerified: true}, store, nil, noopAuditMock{}, adminTestConfig())
	request := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/admin/users/admin-1/block?value=true", nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusBadRequest || store.status != "" {
		t.Fatalf("status = %d, stored status = %q; want rejection without update", response.Code, store.status)
	}
}

func TestAdminInvitationLifecycleReturnsPublicIDAndUsedStatus(t *testing.T) {
	t.Parallel()
	store, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Error(err)
		}
	})
	ctx := t.Context()
	if err := store.CreateUser(ctx, sqlite.User{ID: "admin-1", Username: "admin", Role: "admin", Status: "active", OpaqueRecord: []byte("opaque"), CredentialID: []byte("credential"), VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: true}); err != nil {
		t.Fatal(err)
	}
	handler := New(adminAuthMock{loginFinishAuthMock: loginFinishAuthMock{}, mfaVerified: true}, store, nil, noopAuditMock{}, adminTestConfig())

	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequestWithContext(ctx, http.MethodPost, "/api/admin/invitations", nil))
	var created struct {
		ID    string `json:"id"`
		Token string `json:"token"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if response.Code != http.StatusCreated || created.ID == "" || created.Token == "" {
		t.Errorf("create status = %d, public ID present = %t, one-time code present = %t", response.Code, created.ID != "", created.Token != "")
	}
	if err := store.ConsumeInvitation(ctx, service.HashToken(created.Token), time.Now()); err != nil {
		t.Fatal(err)
	}
	response = httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/admin/invitations", nil))
	var listed struct {
		Invitations []struct {
			ID   string `json:"id"`
			Used bool   `json:"used"`
		} `json:"invitations"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &listed); err != nil {
		t.Fatal(err)
	}
	if response.Code != http.StatusOK || len(listed.Invitations) != 1 || !listed.Invitations[0].Used || listed.Invitations[0].ID != created.ID {
		t.Errorf("list status = %d; expected one used invitation with the issued public ID", response.Code)
	}
	if strings.Contains(response.Body.String(), `"token`) || created.Token != "" && strings.Contains(response.Body.String(), created.Token) {
		t.Error("list leaked invitation credentials")
	}
}

type sessionListStoreMock struct{ blockStoreMock }

func (sessionListStoreMock) ListAdminSessions(context.Context, sqlite.AdminPage, sqlite.SessionActivity) (sqlite.AdminListing[sqlite.ActiveSession], error) {
	return sqlite.AdminListing[sqlite.ActiveSession]{Items: []sqlite.ActiveSession{
		{Session: sqlite.Session{ID: "session-1", UserID: "admin-1", TokenHash: nil, CSRFHash: nil, CreatedAt: time.Time{}, LastSeenAt: time.Time{}, ExpiresAt: time.Time{}, MFAVerified: false}, Username: "admin"},
		{Session: sqlite.Session{ID: "other-session", UserID: "admin-1", TokenHash: nil, CSRFHash: nil, CreatedAt: time.Time{}, LastSeenAt: time.Time{}, ExpiresAt: time.Time{}, MFAVerified: false}, Username: "admin"},
		{Session: sqlite.Session{ID: "member-session", UserID: "member-1", TokenHash: nil, CSRFHash: nil, CreatedAt: time.Time{}, LastSeenAt: time.Time{}, ExpiresAt: time.Time{}, MFAVerified: false}, Username: "member"},
	}, Next: nil}, nil
}

func TestAdminSessionListIdentifiesExactSessionAndOwner(t *testing.T) {
	t.Parallel()
	store := new(sessionListStoreMock)
	handler := New(adminAuthMock{loginFinishAuthMock: loginFinishAuthMock{}, mfaVerified: true}, store, nil, noopAuditMock{}, adminTestConfig())
	request := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/admin/sessions", nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	var listed struct {
		Sessions []struct {
			ID       string `json:"id"`
			Username string `json:"username"`
			Current  *bool  `json:"current"`
		} `json:"sessions"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &listed); err != nil {
		t.Fatal(err)
	}
	if response.Code != http.StatusOK || len(listed.Sessions) != 3 {
		t.Fatalf("status %d, rows %d, want 200 with three sessions", response.Code, len(listed.Sessions))
	}
	for _, session := range listed.Sessions {
		username := "admin"
		if session.ID == "member-session" {
			username = "member"
		}
		if session.Username != username || session.Current == nil || *session.Current != (session.ID == "session-1") {
			t.Errorf("unexpected owner/current marker for %s", session.ID)
		}
	}
}

func TestDecodeJSONRejectsTrailingValues(t *testing.T) {
	t.Parallel()
	request := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/test", strings.NewReader(`{"value":"ok"} {"value":"unexpected"}`))
	response := httptest.NewRecorder()
	var payload struct {
		Value string `json:"value"`
	}

	if decodeJSON(response, request, &payload) {
		t.Fatal("decodeJSON accepted trailing JSON values")
	}
	if response.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want %d", response.Code, http.StatusBadRequest)
	}
}

func TestAdminInvitationDTOUsesPublicSnakeCaseMetadata(t *testing.T) {
	t.Parallel()
	invitation := sqlite.Invitation{
		ID:        "invite-1",
		TokenHash: []byte("secret-hash"),
		CreatedBy: "admin-1",
		CreatedAt: time.Unix(1, 0).UTC(),
		ExpiresAt: time.Unix(2, 0).UTC(),
	}

	payload, err := json.Marshal(adminInvitation(invitation, false))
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
		ID:          "session-1",
		TokenHash:   []byte("session-hash"),
		CSRFHash:    []byte("csrf-hash"),
		UserID:      "user-1",
		CreatedAt:   time.Unix(1, 0).UTC(),
		LastSeenAt:  time.Unix(2, 0).UTC(),
		ExpiresAt:   time.Unix(3, 0).UTC(),
		MFAVerified: false,
	}

	payload, err := json.Marshal(adminSession(session, "member", false))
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
	handler := &Handler{auth: nil, store: nil, totp: nil, enrollment: nil, audit: nil, cfg: Config{PublicOrigin: "https://passgen.example", SessionIdle: 0, SessionAbsolute: 0, InviteTTL: 0, CookieSecure: false, TLSEnabled: false}, mux: http.NewServeMux()}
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
	handler := &Handler{auth: nil, store: nil, totp: nil, enrollment: nil, audit: nil, cfg: Config{PublicOrigin: "https://passgen.example", SessionIdle: 0, SessionAbsolute: 0, InviteTTL: 0, CookieSecure: false, TLSEnabled: false}, mux: http.NewServeMux()}
	nextCalled := false
	next := http.HandlerFunc(func(http.ResponseWriter, *http.Request) { nextCalled = true })
	request := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "https://passgen.example/api/auth/totp/verify", nil)
	request.Header.Set("Origin", "https://passgen.example")
	request.Header.Set("X-Csrf-Token", "challenge-csrf")
	request.Header.Set("Cookie", "totp_csrf=challenge-csrf")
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
	handler := &Handler{auth: nil, store: nil, totp: nil, enrollment: nil, audit: nil, cfg: Config{PublicOrigin: "https://passgen.example", SessionIdle: 0, SessionAbsolute: 0, InviteTTL: 0, CookieSecure: false, TLSEnabled: false}, mux: http.NewServeMux()}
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
	var payload map[string]string
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode error response: %v", err)
	}
	if payload["code"] != "origin_mismatch" || !strings.Contains(payload["error"], "Origin") {
		t.Fatalf("error response = %#v, want actionable origin diagnostic", payload)
	}
}

func TestMiddlewareReportsCSRFFailureSeparately(t *testing.T) {
	t.Parallel()
	handler := &Handler{auth: loginFinishAuthMock{}, store: nil, totp: nil, enrollment: nil, audit: nil, cfg: Config{PublicOrigin: "https://passgen.example", SessionIdle: 0, SessionAbsolute: 0, InviteTTL: 0, CookieSecure: false, TLSEnabled: false}, mux: http.NewServeMux()}
	request := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "https://passgen.example/api/auth/logout", nil)
	request.Header.Set("Origin", "https://passgen.example")
	response := httptest.NewRecorder()
	handler.Middleware(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {})).ServeHTTP(response, request)

	if response.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want %d", response.Code, http.StatusForbidden)
	}
	var payload map[string]string
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode error response: %v", err)
	}
	if payload["code"] != "csrf_invalid" || !strings.Contains(payload["error"], "CSRF") {
		t.Fatalf("error response = %#v, want actionable CSRF diagnostic", payload)
	}
}

func TestWriteErrorReturnsStableDebugCode(t *testing.T) {
	t.Parallel()
	response := httptest.NewRecorder()
	writeError(response, http.StatusBadRequest, "invalid request")

	var payload map[string]string
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode error response: %v", err)
	}
	if payload["error"] != "invalid request" || payload["code"] != "invalid_request" {
		t.Fatalf("error response = %#v, want error and stable code", payload)
	}
}

func TestUnknownAPIPathReturnsStructuredError(t *testing.T) {
	t.Parallel()
	handler := New(loginFinishAuthMock{}, nil, nil, noopAuditMock{}, Config{PublicOrigin: "https://passgen.example", SessionIdle: time.Minute, SessionAbsolute: time.Hour, InviteTTL: time.Hour, CookieSecure: false, TLSEnabled: false})
	request := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/unknown", nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)

	var payload map[string]string
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode error response: %v", err)
	}
	if response.Code != http.StatusNotFound || payload["code"] != "route_not_found" {
		t.Fatalf("response = %d %#v, want structured route_not_found", response.Code, payload)
	}
}

func TestUnsupportedMethodReturnsStructuredError(t *testing.T) {
	t.Parallel()
	handler := New(loginFinishAuthMock{}, nil, nil, noopAuditMock{}, Config{PublicOrigin: "https://passgen.example", SessionIdle: time.Minute, SessionAbsolute: time.Hour, InviteTTL: time.Hour, CookieSecure: false, TLSEnabled: false})
	request := httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/api/health", nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)

	var payload map[string]string
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode error response: %v", err)
	}
	if response.Code != http.StatusMethodNotAllowed || payload["code"] != "method_not_allowed" || response.Header().Get("Allow") != "GET, HEAD" {
		t.Fatalf("response = %d %#v (Allow: %q), want structured 405 and GET, HEAD", response.Code, payload, response.Header().Get("Allow"))
	}
}

func TestAbandonedTOTPChallengeKeepsSessionCSRFUsable(t *testing.T) {
	t.Parallel()
	const sessionCSRF = "existing-csrf"
	var session sqlite.Session
	session.CSRFHash = service.HashToken(sessionCSRF)
	auth := csrfSessionAuthMock{loginFinishAuthMock: loginFinishAuthMock{}, session: session}
	handler := New(auth, &blockStoreMock{EnrollmentStore: nil, status: ""}, nil, noopAuditMock{}, adminTestConfig())
	route := handler.Middleware(handler)
	begin := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/auth/login/finish", strings.NewReader(`{"transaction":"tx","message":"message"}`))
	begin.Header.Set("Origin", adminTestConfig().PublicOrigin)
	response := httptest.NewRecorder()
	route.ServeHTTP(response, begin)
	if response.Code != http.StatusOK {
		t.Fatalf("login challenge status = %d, want 200", response.Code)
	}
	var payload map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	cookies := map[string]string{"session": "existing-session", "csrf": sessionCSRF}
	var cookieResponse http.Response
	cookieResponse.Header = response.Header()
	for _, cookie := range cookieResponse.Cookies() {
		cookies[cookie.Name] = cookie.Value
	}
	logout := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/auth/logout", nil)
	logout.Header.Set("Origin", adminTestConfig().PublicOrigin)
	logout.Header.Set("X-Csrf-Token", sessionCSRF)
	for name, value := range cookies {
		logout.AddCookie(requestCookie(name, value))
	}
	response = httptest.NewRecorder()
	route.ServeHTTP(response, logout)
	if response.Code != http.StatusNoContent {
		t.Fatalf("logout after abandoned challenge = %d, want 204", response.Code)
	}
	if cookies["totp_csrf"] == "" || cookies["totp_csrf"] != payload["csrf_token"] {
		t.Fatal("challenge did not issue its own CSRF cookie")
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
		auth:       csrfSessionAuthMock{loginFinishAuthMock: loginFinishAuthMock{}, session: sqlite.Session{ID: "", TokenHash: nil, CSRFHash: token.Hash, UserID: "", CreatedAt: time.Time{}, LastSeenAt: time.Time{}, ExpiresAt: time.Time{}, MFAVerified: false}},
		store:      nil,
		totp:       nil,
		enrollment: nil,
		audit:      nil,
		cfg:        Config{PublicOrigin: "https://passgen.example", SessionIdle: 0, SessionAbsolute: 0, InviteTTL: 0, CookieSecure: false, TLSEnabled: false},
		mux:        http.NewServeMux(),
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
