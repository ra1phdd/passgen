package http

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

type mockAuthenticator struct{}

func (m *mockAuthenticator) ValidateSession(ctx context.Context, token string) (sqlite.User, sqlite.Session, error) {
	return sqlite.User{
		ID:            "user-1",
		Username:      "testuser",
		Role:          "user",
		Status:        "active",
		OpaqueRecord:  nil,
		CredentialID:  nil,
		VaultEnvelope: nil,
		TOTPSecret:    nil,
		TOTPEnabled:   false,
	}, sqlite.Session{
		ID:          "session-1",
		TokenHash:   nil,
		CSRFHash:    nil,
		UserID:      "user-1",
		CreatedAt:   time.Time{},
		LastSeenAt:  time.Time{},
		ExpiresAt:   time.Time{},
		MFAVerified: false,
	}, nil
}

type mockRepository struct {
	items  []sqlite.Item
	putErr error
}

func (m *mockRepository) CreateItem(context.Context, string, sqlite.Item) (string, bool, error) {
	panic("unexpected create")
}

func (m *mockRepository) ImportItems(context.Context, string, sqlite.VaultImportBatch) (sqlite.VaultImportResult, error) {
	panic("unexpected import")
}

func (m *mockRepository) UpdateItem(context.Context, string, sqlite.Item) (string, error) {
	panic("unexpected update")
}

func (m *mockRepository) ListPage(context.Context, string, sqlite.VaultPageQuery) (sqlite.VaultPage, error) {
	return sqlite.VaultPage{Items: m.items, NextCursor: 0, Unreadable: 0}, nil
}

func (m *mockRepository) Put(ctx context.Context, userID string, item sqlite.Item) error {
	if m.putErr != nil {
		return m.putErr
	}
	m.items = append(m.items, item)
	return nil
}

func (m *mockRepository) Delete(ctx context.Context, userID, itemID string) error {
	return nil
}

// TestVaultAPIRejectsInvalidBase64 проверяет что API отклоняет некорректный base64.
func TestVaultAPIRejectsInvalidBase64(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name           string
		payload        string
		wantStatusCode int
		wantError      string
	}{
		{
			name: "valid_base64",
			payload: `{
				"id": "item-1",
				"nonce": "AAAAAAAAAAAAAAAA",
				"ciphertext": "AAAAAAAAAAAAAAAAAAAAAA",
				"version": 1
			}`,
			wantStatusCode: http.StatusNoContent,
			wantError:      "",
		},
		{
			name: "invalid_nonce_base64",
			payload: `{
				"id": "item-1",
				"nonce": "not!!!valid!!!base64",
				"ciphertext": "AAAAAAAAAAAAAAAAAAAAAA",
				"version": 1
			}`,
			wantStatusCode: http.StatusBadRequest,
			wantError:      "invalid nonce",
		},
		{
			name: "invalid_ciphertext_base64",
			payload: `{
				"id": "item-1",
				"nonce": "AAAAAAAAAAAAAAAA",
				"ciphertext": "invalid!!!base64",
				"version": 1
			}`,
			wantStatusCode: http.StatusBadRequest,
			wantError:      "invalid ciphertext",
		},
		{
			name: "empty_nonce",
			payload: `{
				"id": "item-1",
				"nonce": "",
				"ciphertext": "AAAAAAAAAAAAAAAAAAAAAA",
				"version": 1
			}`,
			wantStatusCode: http.StatusBadRequest,
			wantError:      "invalid encrypted record",
		},
		{
			name: "empty_ciphertext",
			payload: `{
				"id": "item-1",
				"nonce": "AAAAAAAAAAAAAAAA",
				"ciphertext": "",
				"version": 1
			}`,
			wantStatusCode: http.StatusBadRequest,
			wantError:      "invalid encrypted record",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			handler := New(&mockAuthenticator{}, &mockRepository{items: nil, putErr: nil}, "https://example.com")
			req := httptest.NewRequestWithContext(context.Background(), http.MethodPut, "/api/vault/items/item-1", bytes.NewReader([]byte(tt.payload)))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()

			// Симулируем аутентифицированный запрос
			user := sqlite.User{
				ID:            "user-1",
				Username:      "testuser",
				Role:          "user",
				Status:        "active",
				OpaqueRecord:  nil,
				CredentialID:  nil,
				VaultEnvelope: nil,
				TOTPSecret:    nil,
				TOTPEnabled:   false,
			}
			handler.writeItem(rec, req, user)

			if rec.Code != tt.wantStatusCode {
				t.Errorf("status code = %d, want %d", rec.Code, tt.wantStatusCode)
			}

			if tt.wantError != "" {
				var response map[string]string
				if err := json.NewDecoder(rec.Body).Decode(&response); err != nil {
					t.Fatalf("failed to decode response: %v", err)
				}
				if response["code"] == "" {
					t.Fatalf("error response has no machine-readable code: %#v", response)
				}
				if response["error"] == "" || !strings.Contains(response["error"], tt.wantError) {
					t.Errorf("error message = %q, want to contain %q", response["error"], tt.wantError)
				}
			}
		})
	}
}

func TestVaultAPIReportsVaultQuota(t *testing.T) {
	t.Parallel()
	handler := New(&mockAuthenticator{}, &mockRepository{items: nil, putErr: sqlite.ErrVaultFull}, "https://example.com")
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPut, "/api/vault/items/item-0", strings.NewReader(`{"id":"item-0","nonce":"AAAAAAAAAAAAAAAA","ciphertext":"AAAAAAAAAAAAAAAAAAAAAA","version":1}`))
	req.Header.Set("Origin", "https://example.com")
	req.Header.Set("X-Csrf-Token", "csrf-token")
	req.AddCookie(testCookie("csrf", "csrf-token"))
	resp := httptest.NewRecorder()
	handler.ServeHTTP(resp, req)
	var payload map[string]string
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		t.Fatalf("decode error response: %v", err)
	}
	if resp.Code != http.StatusForbidden || payload["code"] != "vault_is_full" || payload["error"] != "vault is full" {
		t.Fatalf("response = %d %#v, want 403 vault_is_full", resp.Code, payload)
	}
}

func TestVaultAPIExplainsOriginAndCSRFRejections(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name       string
		origin     string
		csrfHeader string
		csrfCookie string
		wantCode   string
		wantText   string
	}{
		{name: "origin mismatch", origin: "https://other.example", csrfHeader: "token", csrfCookie: "token", wantCode: "origin_mismatch", wantText: "Origin"},
		{name: "missing csrf", origin: "https://example.com", csrfHeader: "", csrfCookie: "", wantCode: "csrf_invalid", wantText: "CSRF"},
		{name: "mismatched csrf", origin: "https://example.com", csrfHeader: "header-token", csrfCookie: "cookie-token", wantCode: "csrf_invalid", wantText: "CSRF"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			handler := New(&mockAuthenticator{}, &mockRepository{items: nil, putErr: nil}, "https://example.com")
			request := httptest.NewRequestWithContext(context.Background(), http.MethodPut, "/api/vault/items/item-1", nil)
			request.Header.Set("Origin", tt.origin)
			if tt.csrfHeader != "" {
				request.Header.Set("X-Csrf-Token", tt.csrfHeader)
			}
			if tt.csrfCookie != "" {
				request.Header.Set("Cookie", "csrf="+tt.csrfCookie)
			}
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)
			var payload map[string]string
			if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
				t.Fatalf("decode error response: %v", err)
			}
			if response.Code != http.StatusForbidden || payload["code"] != tt.wantCode || !strings.Contains(payload["error"], tt.wantText) {
				t.Fatalf("response = %d %#v, want 403 code %q with %q", response.Code, payload, tt.wantCode, tt.wantText)
			}
		})
	}
}

func TestUnknownVaultPathReturnsStructuredError(t *testing.T) {
	t.Parallel()
	handler := New(&mockAuthenticator{}, &mockRepository{items: nil, putErr: nil}, "https://example.com")
	request := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/vault/unknown", nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)

	var payload map[string]string
	if err := json.NewDecoder(response.Body).Decode(&payload); err != nil {
		t.Fatalf("decode error response: %v", err)
	}
	if response.Code != http.StatusNotFound || payload["code"] != "vault_route_not_found" {
		t.Fatalf("response = %d %#v, want structured vault_route_not_found", response.Code, payload)
	}
}
