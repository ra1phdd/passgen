package http

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/ra1phdd/passgen/internal/entities/auth/service"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

type unavailableAuth struct{}

func (unavailableAuth) ValidateSession(_ context.Context, _ string) (sqlite.User, sqlite.Session, error) {
	return sqlite.User{}, sqlite.Session{}, fmt.Errorf("fixture SQL failure: %w", service.ErrInfrastructure)
}

func TestVaultReadDistinguishesUnavailableAuthentication(t *testing.T) {
	t.Parallel()
	h := New(unavailableAuth{}, nil, "https://passgen.example.test")
	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/vault/items", http.NoBody)
	response := httptest.NewRecorder()
	h.ServeHTTP(response, req)
	if response.Code != http.StatusServiceUnavailable || response.Header().Get("X-Request-ID") == "" {
		t.Fatalf("vault response = %d, want correlatable 503", response.Code)
	}
	if body := response.Body.String(); strings.Contains(body, "fixture SQL failure") || !strings.Contains(body, `"code":"service_unavailable"`) {
		t.Fatalf("unexpected public error: %s", body)
	}
}
