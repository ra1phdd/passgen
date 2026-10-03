package http

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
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
		ID:         "session-1",
		TokenHash:  nil,
		CSRFHash:   nil,
		UserID:     "user-1",
		CreatedAt:  time.Time{},
		LastSeenAt: time.Time{},
		ExpiresAt:  time.Time{},
	}, nil
}

type mockRepository struct {
	items []sqlite.Item
}

func (m *mockRepository) List(ctx context.Context, userID string) ([]sqlite.Item, error) {
	return m.items, nil
}

func (m *mockRepository) Put(ctx context.Context, userID string, item sqlite.Item) error {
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
				"nonce": "YWJjZGVm",
				"ciphertext": "MTIzNDU2",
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
				"ciphertext": "MTIzNDU2",
				"version": 1
			}`,
			wantStatusCode: http.StatusBadRequest,
			wantError:      "invalid nonce",
		},
		{
			name: "invalid_ciphertext_base64",
			payload: `{
				"id": "item-1",
				"nonce": "YWJjZGVm",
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
				"ciphertext": "MTIzNDU2",
				"version": 1
			}`,
			wantStatusCode: http.StatusBadRequest,
			wantError:      "invalid encrypted record",
		},
		{
			name: "empty_ciphertext",
			payload: `{
				"id": "item-1",
				"nonce": "YWJjZGVm",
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
			handler := New(&mockAuthenticator{}, &mockRepository{items: nil}, "https://example.com")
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
			handler.put(rec, req, user)

			if rec.Code != tt.wantStatusCode {
				t.Errorf("status code = %d, want %d", rec.Code, tt.wantStatusCode)
			}

			if tt.wantError != "" {
				var response map[string]string
				if err := json.NewDecoder(rec.Body).Decode(&response); err != nil {
					t.Fatalf("failed to decode response: %v", err)
				}
				if response["error"] == "" || !strings.Contains(response["error"], tt.wantError) {
					t.Errorf("error message = %q, want to contain %q", response["error"], tt.wantError)
				}
			}
		})
	}
}

func TestVaultAPIAllowsUpdatingExistingItemAtLimit(t *testing.T) {
	t.Parallel()
	items := make([]sqlite.Item, maxVaultItems)
	for i := range items {
		items[i] = sqlite.Item{ID: "item-" + strconv.Itoa(i), Nonce: []byte("nonce"), Ciphertext: []byte("ciphertext"), Version: 1}
	}
	repo := &mockRepository{items: items}
	handler := New(&mockAuthenticator{}, repo, "https://example.com")
	user := sqlite.User{ID: "user-1", Username: "testuser", Role: "user", Status: "active", OpaqueRecord: nil, CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}
	req := httptest.NewRequestWithContext(context.Background(), http.MethodPut, "/api/vault/items/item-0", bytes.NewBufferString(`{"id":"item-0","nonce":"YWJj","ciphertext":"ZGVm","version":1}`))
	rec := httptest.NewRecorder()
	handler.put(rec, req, user)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("status code = %d, want %d", rec.Code, http.StatusNoContent)
	}
}
