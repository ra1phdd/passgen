package http

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/pquerna/otp/totp"
	"github.com/ra1phdd/passgen/internal/core/security"
	"github.com/ra1phdd/passgen/internal/entities/auth/service"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

type enrollmentFixture struct {
	store   *sqlite.Repository
	handler http.Handler
	userID  string
}

func newEnrollmentFixture(t *testing.T, path string) enrollmentFixture {
	t.Helper()
	store, err := sqlite.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Error(err)
		}
	})
	user := sqlite.User{ID: "test-user", Username: "test-admin", Role: "admin", Status: "active", OpaqueRecord: []byte("fixture"), CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}
	if err := store.CreateUser(t.Context(), user); err != nil {
		t.Fatal(err)
	}
	crypto, err := security.NewTOTPService(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	auth := service.New(store, nil, service.Config{SessionIdle: time.Minute, SessionAbsolute: time.Hour, SetupTTL: 0, InviteTTL: 0}, nil)
	handler := New(auth, store, crypto, noopAuditMock{}, adminTestConfig())
	return enrollmentFixture{store: store, handler: handler.Middleware(handler), userID: user.ID}
}

func (f enrollmentFixture) session(t *testing.T, token string) {
	t.Helper()
	now := time.Now()
	if err := f.store.CreateSession(t.Context(), sqlite.Session{ID: token, UserID: f.userID, TokenHash: service.HashToken(token), CSRFHash: service.HashToken(token + "-csrf"), CreatedAt: now, LastSeenAt: now, ExpiresAt: now.Add(time.Hour), MFAVerified: false}); err != nil {
		t.Fatal(err)
	}
}

func (f enrollmentFixture) request(t *testing.T, path, body string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
	t.Helper()
	request := httptest.NewRequestWithContext(t.Context(), http.MethodPost, path, strings.NewReader(body))
	request.Header.Set("Origin", adminTestConfig().PublicOrigin)
	for _, cookie := range cookies {
		request.AddCookie(cookie)
		if cookie.Name == "csrf" {
			request.Header.Set("X-Csrf-Token", cookie.Value)
		}
	}
	recorder := httptest.NewRecorder()
	f.handler.ServeHTTP(recorder, request)
	return recorder
}

func fixtureCookies(token string) []*http.Cookie {
	return []*http.Cookie{requestCookie("session", token), requestCookie("csrf", token+"-csrf")}
}

func requestCookie(name, value string) *http.Cookie {
	var cookie http.Cookie
	cookie.Name, cookie.Value = name, value
	return &cookie
}

type enrollmentSetup struct {
	ID          string   `json:"enrollment_id"`
	Secret      string   `json:"secret"`
	BackupCodes []string `json:"backup_codes"`
}

func (f enrollmentFixture) setup(t *testing.T, cookies []*http.Cookie) enrollmentSetup {
	t.Helper()
	response := f.request(t, "/api/auth/totp/setup", "", cookies...)
	if response.Code != http.StatusOK {
		t.Fatalf("setup status = %d, want 200", response.Code)
	}
	var setup enrollmentSetup
	if err := json.NewDecoder(response.Body).Decode(&setup); err != nil {
		t.Fatal(err)
	}
	if setup.ID == "" || setup.Secret == "" || len(setup.BackupCodes) != 10 {
		t.Fatal("setup did not return a generation identifier, secret and ten backup codes")
	}
	return setup
}

func (f enrollmentFixture) confirm(t *testing.T, setup enrollmentSetup, cookies []*http.Cookie) *httptest.ResponseRecorder {
	t.Helper()
	code, err := totp.GenerateCode(setup.Secret, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	return f.request(t, "/api/auth/totp/confirm", `{"code":"`+code+`","enrollment_id":"`+setup.ID+`"}`, cookies...)
}

func TestEnrollmentSetupDoesNotChangeActiveCredentials(t *testing.T) {
	t.Parallel()
	fixture := newEnrollmentFixture(t, ":memory:")
	fixture.session(t, "original")
	response := fixture.request(t, "/api/auth/totp/setup", "", fixtureCookies("original")...)
	if response.Code != http.StatusOK {
		t.Fatalf("setup status = %d, want 200", response.Code)
	}
	user, err := fixture.store.FindUserByID(t.Context(), fixture.userID)
	if err != nil {
		t.Fatal(err)
	}
	if user.TOTPEnabled || len(user.TOTPSecret) != 0 {
		t.Fatal("setup changed active credentials before confirmation")
	}
}

func TestEnrollmentCommitsOnlyMatchingGenerationAndRotatesSession(t *testing.T) {
	t.Parallel()
	fixture := newEnrollmentFixture(t, ":memory:")
	fixture.session(t, "original")
	fixture.session(t, "other")
	original := fixtureCookies("original")
	first := fixture.setup(t, original)
	second := fixture.setup(t, original)
	if first.ID == second.ID {
		t.Fatal("distinct attempts reused a generation identifier")
	}
	if got := fixture.confirm(t, first, original).Code; got != http.StatusConflict {
		t.Fatalf("superseded generation confirm = %d, want 409", got)
	}
	if got := fixture.confirm(t, second, fixtureCookies("other")).Code; got != http.StatusConflict {
		t.Fatalf("other session confirm = %d, want 409", got)
	}
	response := fixture.confirm(t, second, original)
	if response.Code != http.StatusOK {
		t.Fatalf("current generation confirm = %d, want 200", response.Code)
	}
	var confirmation struct {
		Enabled     bool   `json:"enabled"`
		MFAVerified bool   `json:"mfa_verified"`
		CSRF        string `json:"csrf_token"`
	}
	if err := json.NewDecoder(response.Body).Decode(&confirmation); err != nil {
		t.Fatal(err)
	}
	if !confirmation.Enabled || !confirmation.MFAVerified || confirmation.CSRF == "" || confirmation.CSRF == original[1].Value {
		t.Fatal("confirm did not return MFA assurance and a new CSRF value")
	}
	var cookieResponse http.Response
	cookieResponse.Header = response.Header()
	rotated := cookieResponse.Cookies()
	if len(rotated) != 2 || rotated[0].Name != "session" || !rotated[0].HttpOnly || rotated[0].Value == original[0].Value || rotated[1].Name != "csrf" || rotated[1].Value != confirmation.CSRF {
		t.Fatal("confirm did not issue matching rotated session and CSRF cookies")
	}
	for _, token := range []string{"original", "other"} {
		if _, err := fixture.store.FindSession(t.Context(), service.HashToken(token)); err == nil {
			t.Error("an unassured session survived enrollment")
		}
	}
	if got := fixture.request(t, "/api/admin/invitations", "", rotated...).Code; got != http.StatusCreated {
		t.Fatalf("privileged mutation after rotation = %d, want 201", got)
	}
	if got := fixture.request(t, "/api/auth/totp/setup", "", rotated...).Code; got != http.StatusConflict {
		t.Fatalf("setup after confirmation = %d, want 409", got)
	}
	for _, tc := range []struct {
		codes []string
		want  bool
	}{{first.BackupCodes, false}, {second.BackupCodes, true}} {
		for _, code := range tc.codes {
			consumed, err := fixture.store.ConsumeBackupCode(t.Context(), fixture.userID, service.HashToken(code))
			if err != nil || consumed != tc.want {
				t.Errorf("backup code consumption = %t, %v; want %t", consumed, err, tc.want)
			}
		}
	}
}
