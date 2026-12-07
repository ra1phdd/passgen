package http

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/ra1phdd/passgen/internal/entities/auth/service"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

type countingSessionAuth struct {
	csrfSessionAuthMock

	calls int
}

func (m *countingSessionAuth) ValidateSession(ctx context.Context, token string) (sqlite.User, sqlite.Session, error) {
	m.calls++
	return m.csrfSessionAuthMock.ValidateSession(ctx, token)
}

func TestMutationChecksSessionOnce(t *testing.T) {
	t.Parallel()
	csrf, err := service.NewToken()
	if err != nil {
		t.Fatal(err)
	}
	var session sqlite.Session
	session.CSRFHash = csrf.Hash
	auth := &countingSessionAuth{loginFinishAuthMock: loginFinishAuthMock{}, session: session, calls: 0}
	h := New(auth, nil, nil, nil, adminTestConfig())
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if _, _, ok := h.requireUserSession(w, r); ok {
			w.WriteHeader(http.StatusNoContent)
		}
	})
	r := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/auth/logout", http.NoBody)
	r.Header.Set("Origin", h.cfg.PublicOrigin)
	r.Header.Set("X-Csrf-Token", csrf.Value)
	var cookie http.Cookie
	cookie.Name, cookie.Value = "csrf", csrf.Value
	r.AddCookie(&cookie)
	w := httptest.NewRecorder()
	h.Middleware(next).ServeHTTP(w, r)
	if w.Code != http.StatusNoContent || auth.calls != 1 {
		t.Fatalf("mutation status = %d, session checks = %d; want 204, 1", w.Code, auth.calls)
	}
}
