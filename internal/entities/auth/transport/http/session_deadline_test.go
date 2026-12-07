package http

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/ra1phdd/passgen/internal/core/encoding"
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

func TestPassiveSessionDiscoveryDoesNotTouchIdle(t *testing.T) {
	t.Parallel()
	fixture := newEnrollmentFixture(t, ":memory:")
	const token = "discovery-fixture"
	fixture.session(t, token)
	before, err := fixture.store.FindSession(t.Context(), service.HashToken(token))
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/me?touch=0", nil)
	request.AddCookie(requestCookie("session", token))
	response := httptest.NewRecorder()
	fixture.handler.ServeHTTP(response, request)
	after, err := fixture.store.FindSession(t.Context(), before.TokenHash)
	if response.Code != http.StatusOK || err != nil || !after.LastSeenAt.Equal(before.LastSeenAt) {
		t.Fatalf("passive discovery status = %d, last seen = %v, error = %v", response.Code, after.LastSeenAt, err)
	}
}

func TestPassiveReloadVaultListDoesNotTouchIdle(t *testing.T) {
	t.Parallel()
	fixture := newEnrollmentFixture(t, ":memory:")
	const token = "reload-list-fixture"
	fixture.session(t, token)
	before, err := fixture.store.FindSession(t.Context(), service.HashToken(token))
	if err != nil {
		t.Fatal(err)
	}
	auth := service.New(fixture.store, nil, service.Config{SessionIdle: time.Minute, SessionAbsolute: time.Hour, SetupTTL: 0, InviteTTL: 0}, nil)
	handler := New(auth, fixture.store, nil, noopAuditMock{}, adminTestConfig())
	request := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/vault/items?limit=64", nil)
	request.AddCookie(requestCookie("session", token))
	response := httptest.NewRecorder()
	handler.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		owner, session, ok := service.VerifiedSessionFromContext(r.Context())
		if !ok || owner.ID != fixture.userID || session.ID != before.ID {
			t.Error("passive vault read was not given the authenticated session")
		}
		w.WriteHeader(http.StatusNoContent)
	})).ServeHTTP(response, request)
	after, err := fixture.store.FindSession(t.Context(), before.TokenHash)
	if response.Code != http.StatusNoContent || err != nil || !after.LastSeenAt.Equal(before.LastSeenAt) {
		t.Fatalf("passive vault request status = %d, last seen = %v, error = %v", response.Code, after.LastSeenAt, err)
	}
}

func TestSessionActivityReturnsRenewedDeadlineOnlyForBoundRequest(t *testing.T) {
	t.Parallel()
	fixture := newEnrollmentFixture(t, ":memory:")
	const token = "activity-fixture"
	now := time.Now()
	session := sqlite.Session{
		ID: "activity-session", UserID: fixture.userID, TokenHash: service.HashToken(token),
		CSRFHash: service.HashToken(token + "-csrf"), CreatedAt: now.Add(-time.Minute), LastSeenAt: now.Add(-15 * time.Second),
		ExpiresAt: now.Add(31 * time.Minute), MFAVerified: false,
	}
	if err := fixture.store.CreateSession(t.Context(), session); err != nil {
		t.Fatal(err)
	}
	const path = "/api/auth/session/activity"
	cookies := fixtureCookies(token)
	t.Run("rejected requests do not touch", func(t *testing.T) {
		t.Parallel()
		for _, tc := range []struct {
			name   string
			body   string
			origin string
			csrf   string
			status int
		}{
			{"wrong origin", `{"session_id":"activity-session"}`, "https://elsewhere.example", token + "-csrf", http.StatusForbidden},
			{"wrong csrf", `{"session_id":"activity-session"}`, adminTestConfig().PublicOrigin, "other-csrf", http.StatusForbidden},
			{"different session", `{"session_id":"another-session"}`, adminTestConfig().PublicOrigin, token + "-csrf", http.StatusUnauthorized},
		} {
			t.Run(tc.name, func(t *testing.T) {
				t.Parallel()
				request := httptest.NewRequestWithContext(t.Context(), http.MethodPost, path, strings.NewReader(tc.body))
				request.Header.Set("Origin", tc.origin)
				request.Header.Set("X-Csrf-Token", tc.csrf)
				for _, cookie := range cookies {
					request.AddCookie(cookie)
				}
				response := httptest.NewRecorder()
				fixture.handler.ServeHTTP(response, request)
				persisted, err := fixture.store.FindSession(t.Context(), session.TokenHash)
				if response.Code != tc.status || err != nil || !persisted.LastSeenAt.Equal(session.LastSeenAt) {
					t.Fatalf("rejected activity: status = %d, want %d; last seen = %v, error = %v", response.Code, tc.status, persisted.LastSeenAt, err)
				}
			})
		}
	})
	t.Run("confirmed renewal", func(t *testing.T) {
		t.Parallel()
		// Use a separate fixture because the rejected requests must observe no touch.
		fixture := newEnrollmentFixture(t, ":memory:")
		if err := fixture.store.CreateSession(t.Context(), session); err != nil {
			t.Fatal(err)
		}
		response := fixture.request(t, path, `{"session_id":"activity-session"}`, cookies...)
		if response.Code != http.StatusOK || response.Header().Get("Cache-Control") != "no-store" || response.Header().Get("Set-Cookie") != "" {
			t.Fatalf("activity status = %d, headers = %v", response.Code, response.Header())
		}
		var deadline wireSessionDeadline
		if err := json.NewDecoder(response.Body).Decode(&deadline); err != nil {
			t.Fatal(err)
		}
		persisted, err := fixture.store.FindSession(t.Context(), session.TokenHash)
		if err != nil || !persisted.LastSeenAt.After(session.LastSeenAt) || deadline.ID != session.ID ||
			deadline.Idle != persisted.LastSeenAt.Add(adminTestConfig().SessionIdle).UnixMilli() || deadline.Absolute != session.ExpiresAt.UnixMilli() {
			t.Fatalf("activity did not return the persisted renewal: deadline=%+v, last seen=%v, error=%v", deadline, persisted.LastSeenAt, err)
		}
	})
}

func TestSessionWrappingAccessIsNonTouchingAndBoundToSessionAndTab(t *testing.T) {
	t.Parallel()
	fixture := newEnrollmentFixture(t, ":memory:")
	fixture.session(t, "wrap-fixture")
	fixture.session(t, "another-fixture")
	const path = "/api/auth/session/wrap"
	cookies := fixtureCookies("wrap-fixture")
	before, err := fixture.store.FindSession(t.Context(), service.HashToken("wrap-fixture"))
	if err != nil {
		t.Fatal(err)
	}
	request := func(tab byte) string {
		var nonce [32]byte
		nonce[0] = tab
		return `{"session_id":"wrap-fixture","tab_nonce":"` + encoding.EncodeRawURL(nonce[:]) + `"}`
	}
	key := func(tab byte) string {
		t.Helper()
		response := fixture.request(t, path, request(tab), cookies...)
		if response.Code != http.StatusOK || response.Header().Get("Cache-Control") != "no-store" || response.Header().Get("Set-Cookie") != "" {
			t.Fatalf("wrap status %d, want authenticated no-store response without new cookie", response.Code)
		}
		var body struct {
			Key     string              `json:"key"`
			Session wireSessionDeadline `json:"session"`
			User    struct {
				ID string `json:"id"`
			} `json:"user"`
		}
		if err := json.NewDecoder(response.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		decoded, err := encoding.DecodeRawURL(body.Key)
		if err != nil || len(decoded) != 32 || body.Session.ID != before.ID || body.User.ID != fixture.userID || body.Session.Idle != before.LastSeenAt.Add(time.Minute).UnixMilli() {
			t.Fatal("wrapping access did not return the bound key, user and stored deadline")
		}
		return body.Key
	}
	if first := key(0); first != key(0) || first == key(1) {
		t.Fatal("wrapping key is not stable for the same handoff and distinct for different tabs")
	}
	if response := fixture.request(t, path, request(0), fixtureCookies("another-fixture")...); response.Code != http.StatusUnauthorized {
		t.Fatalf("other session wrapping status = %d, want 401", response.Code)
	}
	if response := fixture.request(t, path, request(0), cookies[0]); response.Code != http.StatusForbidden {
		t.Fatalf("wrapping without CSRF proof = %d, want 403", response.Code)
	}
	after, err := fixture.store.FindSession(t.Context(), before.TokenHash)
	if err != nil || !after.LastSeenAt.Equal(before.LastSeenAt) {
		t.Fatalf("wrapping changed last seen: %v, %v", after.LastSeenAt, err)
	}
	if err := fixture.store.SetTOTP(t.Context(), fixture.userID, []byte("fixture"), true); err != nil {
		t.Fatal(err)
	}
	if response := fixture.request(t, path, request(0), cookies...); response.Code != http.StatusForbidden {
		t.Fatalf("unverified MFA wrapping status = %d, want 403", response.Code)
	}
	if err := fixture.store.RevokeSession(t.Context(), before.ID); err != nil {
		t.Fatal(err)
	}
	if response := fixture.request(t, path, request(0), cookies...); response.Code == http.StatusOK {
		t.Fatal("revoked session still grants wrapping access")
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
