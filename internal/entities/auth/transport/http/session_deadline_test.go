package http

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/ra1phdd/passgen/internal/entities/auth/service"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

type wireSessionDeadline struct {
	ID          string `json:"id"`
	ServerTime  int64  `json:"server_time_ms"`
	Absolute    int64  `json:"expires_at_ms"`
	Idle        int64  `json:"idle_expires_at_ms"`
	IdleTimeout int64  `json:"idle_timeout_ms"`
}

func TestSessionStatusReturnsStoredDeadlineWithoutTouchingIdle(t *testing.T) {
	t.Parallel()
	fixture := newEnrollmentFixture(t, ":memory:")
	now := time.Now()
	session := sqlite.Session{
		ID: "deadline-fixture", UserID: fixture.userID, TokenHash: service.HashToken("fixture-cookie"),
		CSRFHash: service.HashToken("fixture-csrf"), CreatedAt: now.Add(-time.Minute), LastSeenAt: now.Add(-15 * time.Second),
		ExpiresAt: now.Add(31 * time.Minute), MFAVerified: false,
	}
	if err := fixture.store.CreateSession(t.Context(), session); err != nil {
		t.Fatal(err)
	}
	read := func(path string) *httptest.ResponseRecorder {
		t.Helper()
		request := httptest.NewRequestWithContext(t.Context(), http.MethodGet, path, nil)
		request.AddCookie(requestCookie("session", "fixture-cookie"))
		response := httptest.NewRecorder()
		fixture.handler.ServeHTTP(response, request)
		return response
	}
	for range 2 {
		response := read("/api/auth/session")
		if response.Code != http.StatusOK || response.Header().Get("Cache-Control") != "no-store" || response.Header().Get("Set-Cookie") != "" {
			t.Fatalf("session status = %d, headers = %v", response.Code, response.Header())
		}
		var deadline wireSessionDeadline
		if err := json.NewDecoder(response.Body).Decode(&deadline); err != nil {
			t.Fatal(err)
		}
		idle := adminTestConfig().SessionIdle
		if deadline.ID != session.ID || deadline.Absolute != session.ExpiresAt.UnixMilli() ||
			deadline.Idle != session.LastSeenAt.Add(idle).UnixMilli() || deadline.IdleTimeout != idle.Milliseconds() ||
			deadline.ServerTime < now.UnixMilli() || deadline.ServerTime > time.Now().UnixMilli() {
			t.Errorf("unexpected deadline: %+v", deadline)
		}
	}
	persisted, err := fixture.store.FindSession(t.Context(), session.TokenHash)
	if err != nil || !persisted.LastSeenAt.Equal(session.LastSeenAt) {
		t.Fatalf("status changed idle: last seen %v, error %v", persisted.LastSeenAt, err)
	}
	if response := read("/api/me"); response.Code != http.StatusOK {
		t.Fatalf("existing /api/me status = %d", response.Code)
	}
	persisted, err = fixture.store.FindSession(t.Context(), session.TokenHash)
	if err != nil || !persisted.LastSeenAt.After(session.LastSeenAt) {
		t.Fatalf("normal authenticated request did not update idle: last seen %v, error %v", persisted.LastSeenAt, err)
	}
	if err := fixture.store.RevokeSession(t.Context(), session.ID); err != nil {
		t.Fatal(err)
	}
	if response := read("/api/auth/session"); response.Code != http.StatusUnauthorized || response.Header().Get("Set-Cookie") != "" {
		t.Fatalf("revoked session status = %d, headers = %v", response.Code, response.Header())
	}
}

func TestEnrollmentReturnsDeadlineOfPersistedReplacementSession(t *testing.T) {
	t.Parallel()
	fixture := newEnrollmentFixture(t, ":memory:")
	fixture.session(t, "original")
	original := fixtureCookies("original")
	setup := fixture.setup(t, original)
	response := fixture.confirm(t, setup, original)
	if response.Code != http.StatusOK {
		t.Fatalf("confirm status = %d, want 200", response.Code)
	}
	var payload struct {
		Session wireSessionDeadline `json:"session"`
	}
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatal(err)
	}
	var cookieResponse http.Response
	cookieResponse.Header = response.Header()
	rotated := cookieResponse.Cookies()
	if len(rotated) != 2 || rotated[0].Name != "session" {
		t.Fatal("missing rotated session cookie")
	}
	persisted, err := fixture.store.FindSession(t.Context(), service.HashToken(rotated[0].Value))
	if err != nil {
		t.Fatal(err)
	}
	idle := adminTestConfig().SessionIdle
	deadline := payload.Session
	if deadline.ID != persisted.ID || deadline.Absolute != persisted.ExpiresAt.UnixMilli() ||
		deadline.Idle != persisted.LastSeenAt.Add(idle).UnixMilli() || deadline.IdleTimeout != idle.Milliseconds() ||
		deadline.ServerTime < persisted.CreatedAt.UnixMilli() || deadline.ServerTime > time.Now().UnixMilli() {
		t.Errorf("unexpected deadline: %+v", deadline)
	}
}
