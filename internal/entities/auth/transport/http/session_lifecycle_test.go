package http

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/ra1phdd/passgen/internal/entities/auth/service"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

type committedRegistrationMock struct{ loginFinishAuthMock }

func (committedRegistrationMock) CompleteRegistration(context.Context, string, string, []byte, []byte, bool) (service.SessionResult, error) {
	return service.SessionResult{}, service.ErrAccountCreated
}

func TestRegistrationWithCommittedAccountAndNoSessionDirectsUserToSignIn(t *testing.T) {
	t.Parallel()
	h := New(committedRegistrationMock{loginFinishAuthMock{}}, nil, nil, noopAuditMock{}, adminTestConfig())
	request := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/auth/register/finish",
		strings.NewReader(`{"transaction":"fixture","token":"fixture","record":"Zml4dHVyZQ","envelope":"Zml4dHVyZQ","setup":false}`))
	response := httptest.NewRecorder()
	h.ServeHTTP(response, request)
	var payload map[string]string
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	if response.Code != http.StatusServiceUnavailable || payload["code"] != "account_created_sign_in" || response.Header().Get("Set-Cookie") != "" {
		t.Fatalf("expected committed outcome without session cookies; status %d, payload %v", response.Code, payload)
	}
}

func TestAuthStorageFailureIsNotReportedAsInvalidCredentialsOrCSRF(t *testing.T) {
	t.Parallel()
	fixture := newEnrollmentFixture(t, filepath.Join(t.TempDir(), "auth.db"))
	fixture.session(t, "fixture-session")
	if err := fixture.store.Close(); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name   string
		method string
		path   string
		body   string
	}{
		{"login", http.MethodPost, "/api/auth/login/start", `{"username":"test-admin","message":"ZmFrZQ"}`},
		{"session read", http.MethodGet, "/api/me", ""},
		{"protected mutation", http.MethodPost, "/api/auth/logout", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			request := httptest.NewRequestWithContext(t.Context(), tc.method, tc.path, strings.NewReader(tc.body))
			request.Header.Set("Origin", adminTestConfig().PublicOrigin)
			request.Header.Set("X-Csrf-Token", "fixture-session-csrf")
			for _, cookie := range fixtureCookies("fixture-session") {
				request.AddCookie(cookie)
			}
			response := httptest.NewRecorder()
			fixture.handler.ServeHTTP(response, request)
			var payload map[string]string
			if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
				t.Fatal(err)
			}
			if response.Code != http.StatusServiceUnavailable || payload["code"] != "service_unavailable" || strings.Contains(payload["error"], "database") || response.Header().Get("Set-Cookie") != "" || response.Header().Get("X-Request-ID") == "" {
				t.Fatalf("expected a generic 503 without cookie changes, got status %d, payload %v", response.Code, payload)
			}
		})
	}
}

func TestEnrollmentReplacementCountsTowardsSessionCap(t *testing.T) {
	t.Parallel()
	fixture := newEnrollmentFixture(t, ":memory:")
	fixture.session(t, "fixture-session")
	now := time.Now()
	for i := range 10 {
		id := "historical-" + strconv.Itoa(i)
		if err := fixture.store.CreateSession(t.Context(), sqlite.Session{ID: id, UserID: fixture.userID, TokenHash: service.HashToken(id), CSRFHash: service.HashToken("csrf"), CreatedAt: now.Add(time.Duration(i-10) * time.Second), LastSeenAt: now, ExpiresAt: now.Add(time.Hour), MFAVerified: true}); err != nil {
			t.Fatal(err)
		}
	}
	cookies := fixtureCookies("fixture-session")
	setup := fixture.setup(t, cookies)
	if response := fixture.confirm(t, setup, cookies); response.Code != http.StatusOK {
		t.Fatalf("confirm status = %d, want 200", response.Code)
	}
	active, err := fixture.store.ListActiveSessions(t.Context(), sqlite.SessionActivity{Now: time.Now(), Idle: adminTestConfig().SessionIdle})
	if err != nil || len(active) != 10 {
		t.Fatalf("active after enrollment = %d, want ten; error = %v", len(active), err)
	}
	if _, err := fixture.store.FindSession(t.Context(), service.HashToken("historical-0")); !errors.Is(err, sql.ErrNoRows) {
		t.Errorf("oldest previous session after enrollment: %v, want revoked", err)
	}
}

func TestAdminSessionListExcludesInactiveSessions(t *testing.T) {
	t.Parallel()
	fixture := newEnrollmentFixture(t, ":memory:")
	if err := fixture.store.SetTOTP(t.Context(), fixture.userID, []byte("fixture"), true); err != nil {
		t.Fatal(err)
	}
	blocked := sqlite.User{ID: "blocked-owner", Username: "blocked-owner", Role: "user", Status: "blocked", OpaqueRecord: []byte("fixture"), CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}
	if err := fixture.store.CreateUser(t.Context(), blocked); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	type sessionFixture struct {
		id      string
		owner   string
		seen    time.Time
		expires time.Time
	}
	for _, row := range []sessionFixture{
		{"current", fixture.userID, now, now.Add(time.Hour)},
		{"absolute-expired", fixture.userID, now, now.Add(-time.Second)},
		{"idle-expired", fixture.userID, now.Add(-2 * time.Minute), now.Add(time.Hour)},
		{"revoked", fixture.userID, now, now.Add(time.Hour)},
		{"blocked", blocked.ID, now, now.Add(time.Hour)},
	} {
		if err := fixture.store.CreateSession(t.Context(), sqlite.Session{ID: row.id, UserID: row.owner, TokenHash: service.HashToken(row.id), CSRFHash: service.HashToken("csrf"), CreatedAt: now.Add(-time.Hour), LastSeenAt: row.seen, ExpiresAt: row.expires, MFAVerified: true}); err != nil {
			t.Fatal(err)
		}
	}
	if err := fixture.store.RevokeSession(t.Context(), "revoked"); err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/admin/sessions", nil)
	request.AddCookie(requestCookie("session", "current"))
	response := httptest.NewRecorder()
	fixture.handler.ServeHTTP(response, request)
	var payload struct {
		Sessions []adminSessionDTO `json:"sessions"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	if response.Code != http.StatusOK || len(payload.Sessions) != 1 || payload.Sessions[0].ID != "current" || !payload.Sessions[0].Current || payload.Sessions[0].Username != "test-admin" {
		t.Fatalf("expected only the current active session; status=%d, sessions=%+v", response.Code, payload.Sessions)
	}
}
