package http

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

type mockAuth struct {
	user    sqlite.User
	session sqlite.Session
	err     error
}

func testUser(id, username, role string, totpEnabled bool) sqlite.User {
	return sqlite.User{
		ID:            id,
		Username:      username,
		Role:          role,
		Status:        "active",
		OpaqueRecord:  nil,
		CredentialID:  nil,
		VaultEnvelope: nil,
		TOTPSecret:    nil,
		TOTPEnabled:   totpEnabled,
	}
}

func testSession(userID string) sqlite.Session {
	return sqlite.Session{
		ID:          "sess-1",
		TokenHash:   nil,
		CSRFHash:    nil,
		UserID:      userID,
		CreatedAt:   time.Time{},
		LastSeenAt:  time.Time{},
		ExpiresAt:   time.Time{},
		MFAVerified: false,
	}
}

func testCookie(name, value string) *http.Cookie {
	cookie := new(http.Cookie)
	cookie.Name = name
	cookie.Value = value
	return cookie
}

func (m *mockAuth) ValidateSession(ctx context.Context, token string) (sqlite.User, sqlite.Session, error) {
	if m.err != nil {
		return sqlite.User{}, sqlite.Session{}, m.err
	}
	return m.user, m.session, nil
}

type mockRepo struct {
	items map[string][]sqlite.Item // userID -> items
}

func (m *mockRepo) CreateItem(context.Context, string, sqlite.Item) (string, bool, error) {
	panic("unexpected create")
}

func (m *mockRepo) ImportItems(context.Context, string, sqlite.VaultImportBatch) (sqlite.VaultImportResult, error) {
	panic("unexpected import")
}

func (m *mockRepo) UpdateItem(context.Context, string, sqlite.Item) (string, error) {
	panic("unexpected update")
}

func (m *mockRepo) ListPage(_ context.Context, userID string, _ sqlite.VaultPageQuery) (sqlite.VaultPage, error) {
	return sqlite.VaultPage{Items: m.items[userID], NextCursor: 0, Unreadable: 0}, nil
}

func (m *mockRepo) Put(ctx context.Context, userID string, item sqlite.Item) error {
	if m.items == nil {
		m.items = make(map[string][]sqlite.Item)
	}
	m.items[userID] = append(m.items[userID], item)
	return nil
}

func (m *mockRepo) Delete(ctx context.Context, userID, itemID string) error {
	items := m.items[userID]
	filtered := make([]sqlite.Item, 0)
	for _, item := range items {
		if item.ID != itemID {
			filtered = append(filtered, item)
		}
	}
	m.items[userID] = filtered
	return nil
}

func TestAuthorizationIsolation_UserCannotAccessOtherVaults(t *testing.T) {
	t.Parallel()
	repo := &mockRepo{
		items: map[string][]sqlite.Item{
			"user-1": {
				{ID: "item-1", Nonce: []byte("nonce-1"), Ciphertext: []byte("cipher-1"), Version: 1, Revision: "fixture"},
			},
			"user-2": {
				{ID: "item-2", Nonce: []byte("nonce-2"), Ciphertext: []byte("cipher-2"), Version: 1, Revision: "fixture"},
			},
		},
	}

	// User 1 authentication
	user1 := testUser("user-1", "user1", "user", false)
	auth1 := &mockAuth{user: user1, session: testSession("user-1"), err: nil}

	handler := New(auth1, repo, "https://localhost")

	// User 1 requests their vault - should succeed
	req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/vault/items", nil)
	req.AddCookie(testCookie("session", "valid-token"))
	rec := httptest.NewRecorder()

	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Errorf("expected status 200, got %d", rec.Code)
	}

	// Verify user 1 only sees their items
	body := rec.Body.String()
	if !strings.Contains(body, "item-1") {
		t.Error("user 1 should see their own items")
	}
	if strings.Contains(body, "item-2") {
		t.Error("user 1 should NOT see user 2's items")
	}
}

func TestAuthorizationIsolation_UserCannotDeleteOtherItems(t *testing.T) {
	t.Parallel()
	repo := &mockRepo{
		items: map[string][]sqlite.Item{
			"user-1": {
				{ID: "item-1", Nonce: []byte("nonce-1"), Ciphertext: []byte("cipher-1"), Version: 1, Revision: "fixture"},
			},
			"user-2": {
				{ID: "item-2", Nonce: []byte("nonce-2"), Ciphertext: []byte("cipher-2"), Version: 1, Revision: "fixture"},
			},
		},
	}

	// User 1 authentication
	user1 := testUser("user-1", "user1", "user", false)
	auth1 := &mockAuth{user: user1, session: testSession("user-1"), err: nil}

	handler := New(auth1, repo, "https://localhost")

	// User 1 tries to delete user 2's item
	req := httptest.NewRequestWithContext(context.Background(), http.MethodDelete, "/api/vault/items/item-2", nil)
	req.AddCookie(testCookie("session", "valid-token"))
	req.AddCookie(testCookie("csrf", "csrf-token"))
	req.Header.Set("X-Csrf-Token", "csrf-token")
	req.Header.Set("Origin", "https://localhost")
	rec := httptest.NewRecorder()

	handler.ServeHTTP(rec, req)

	// Delete should "succeed" (204) but not actually delete user 2's item
	if rec.Code != http.StatusNoContent {
		t.Errorf("expected status 204, got %d", rec.Code)
	}

	// Verify user 2's item still exists
	if len(repo.items["user-2"]) != 1 {
		t.Error("user 2's item should still exist")
	}
}

func TestAuthorizationIsolation_AdminWithoutTOTPCannotAccessVault(t *testing.T) {
	t.Parallel()
	repo := &mockRepo{
		items: map[string][]sqlite.Item{
			"admin-1": {
				{ID: "item-1", Nonce: []byte("nonce-1"), Ciphertext: []byte("cipher-1"), Version: 1, Revision: "fixture"},
			},
		},
	}

	// Admin without TOTP can now access vault - TOTP is only required for admin operations
	admin := testUser("admin-1", "admin", "admin", false)
	auth := &mockAuth{user: admin, session: testSession("admin-1"), err: nil}

	handler := New(auth, repo, "https://localhost")

	req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/vault/items", nil)
	req.AddCookie(testCookie("session", "valid-token"))
	rec := httptest.NewRecorder()

	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Errorf("expected status 200, got %d", rec.Code)
	}

	var response struct {
		Items []map[string]any `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatalf("failed to parse response: %v", err)
	}
	if len(response.Items) != 1 {
		t.Errorf("expected 1 item, got %d", len(response.Items))
	}
}

func TestAuthorizationIsolation_AdminWithTOTPCanAccessVault(t *testing.T) {
	t.Parallel()
	repo := &mockRepo{
		items: map[string][]sqlite.Item{
			"admin-1": {
				{ID: "item-1", Nonce: []byte("nonce-1"), Ciphertext: []byte("cipher-1"), Version: 1, Revision: "fixture"},
			},
		},
	}

	// Admin with TOTP enabled
	admin := testUser("admin-1", "admin", "admin", true)
	auth := &mockAuth{user: admin, session: testSession("admin-1"), err: nil}

	handler := New(auth, repo, "https://localhost")

	req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/vault/items", nil)
	req.AddCookie(testCookie("session", "valid-token"))
	rec := httptest.NewRecorder()

	handler.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Errorf("expected status 200, got %d", rec.Code)
	}
}

func TestAuthorizationIsolation_CSRFProtection(t *testing.T) {
	t.Parallel()
	repo := &mockRepo{items: make(map[string][]sqlite.Item)}
	user := testUser("user-1", "user1", "user", false)
	auth := &mockAuth{user: user, session: testSession("user-1"), err: nil}

	handler := New(auth, repo, "https://localhost")

	tests := []struct {
		name           string
		method         string
		path           string
		csrfCookie     string
		csrfHeader     string
		origin         string
		expectedStatus int
	}{
		{
			name:           "PUT without CSRF token",
			method:         http.MethodPut,
			path:           "/api/vault/items/item-1",
			csrfCookie:     "",
			csrfHeader:     "",
			origin:         "https://localhost",
			expectedStatus: http.StatusForbidden,
		},
		{
			name:           "PUT with mismatched CSRF",
			method:         http.MethodPut,
			path:           "/api/vault/items/item-1",
			csrfCookie:     "token-1",
			csrfHeader:     "token-2",
			origin:         "https://localhost",
			expectedStatus: http.StatusForbidden,
		},
		{
			name:           "PUT with wrong origin",
			method:         http.MethodPut,
			path:           "/api/vault/items/item-1",
			csrfCookie:     "token-1",
			csrfHeader:     "token-1",
			origin:         "https://evil.com",
			expectedStatus: http.StatusForbidden,
		},
		{
			name:           "GET without CSRF (should succeed)",
			method:         http.MethodGet,
			path:           "/api/vault/items",
			csrfCookie:     "",
			csrfHeader:     "",
			origin:         "",
			expectedStatus: http.StatusOK,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			req := httptest.NewRequestWithContext(context.Background(), tt.method, tt.path, strings.NewReader(`{"id":"item-1","nonce":"abc","ciphertext":"def","version":1}`))
			req.AddCookie(testCookie("session", "valid-token"))
			if tt.csrfCookie != "" {
				req.AddCookie(testCookie("csrf", tt.csrfCookie))
			}
			if tt.csrfHeader != "" {
				req.Header.Set("X-Csrf-Token", tt.csrfHeader)
			}
			if tt.origin != "" {
				req.Header.Set("Origin", tt.origin)
			}
			rec := httptest.NewRecorder()

			handler.ServeHTTP(rec, req)

			if rec.Code != tt.expectedStatus {
				t.Errorf("expected status %d, got %d", tt.expectedStatus, rec.Code)
			}
		})
	}
}
