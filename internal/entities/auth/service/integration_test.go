//go:build integration

package service

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/ra1phdd/passgen/internal/core/opaque"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

func TestAuthFlow_SetupAndLogin(t *testing.T) {
	t.Parallel()
	store, cleanup := setupTestDB(t)
	defer cleanup()

	opaqueServer, err := opaque.New("")
	if err != nil {
		t.Fatal(err)
	}

	cfg := Config{
		SessionIdle:     15 * time.Minute,
		SessionAbsolute: 8 * time.Hour,
		SetupTTL:        15 * time.Minute,
		InviteTTL:       24 * time.Hour,
	}

	svc := New(store, opaqueServer, cfg, nil)
	ctx := context.Background()

	// Ensure bootstrap creates setup token
	if err := svc.EnsureBootstrap(ctx); err != nil {
		t.Fatal(err)
	}

	// Get setup token
	_, expiresAt, err := store.GetSetupToken(ctx)
	if err != nil {
		t.Fatal(err)
	}

	if time.Now().After(expiresAt) {
		t.Error("setup token should not be expired")
	}

	// Count should be 0
	count, err := store.CountUsers(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Errorf("expected 0 users, got %d", count)
	}

	// After creating a user, setup token should be deleted
	user := sqlite.User{
		ID:            "user-1",
		Username:      "admin",
		Role:          "admin",
		Status:        "active",
		OpaqueRecord:  []byte("fake-record"),
		CredentialID:  []byte("fake-credential"),
		VaultEnvelope: []byte("fake-envelope"),
		TOTPSecret:    nil,
		TOTPEnabled:   false,
	}

	if err := store.CreateUser(ctx, user); err != nil {
		t.Fatal(err)
	}

	// Bootstrap should delete setup token
	if err := svc.EnsureBootstrap(ctx); err != nil {
		t.Fatal(err)
	}

	_, _, err = store.GetSetupToken(ctx)
	if err == nil {
		t.Error("setup token should be deleted after first user")
	}
}

func TestAuthFlow_InviteRegistration(t *testing.T) {
	t.Parallel()
	store, cleanup := setupTestDB(t)
	defer cleanup()

	ctx := context.Background()

	// Create an admin user first
	admin := sqlite.User{
		ID:            "admin-1",
		Username:      "admin",
		Role:          "admin",
		Status:        "active",
		OpaqueRecord:  []byte("fake-record"),
		CredentialID:  []byte("fake-credential"),
		VaultEnvelope: []byte("fake-envelope"),
		TOTPSecret:    nil,
		TOTPEnabled:   false,
	}
	if err := store.CreateUser(ctx, admin); err != nil {
		t.Fatal(err)
	}

	// Create invitation
	token, err := NewToken()
	if err != nil {
		t.Fatal(err)
	}

	invitation := sqlite.Invitation{
		ID:        "inv-1",
		TokenHash: token.Hash,
		CreatedBy: admin.ID,
		CreatedAt: time.Now().UTC(),
		ExpiresAt: time.Now().Add(24 * time.Hour),
	}

	if err := store.CreateInvitation(ctx, invitation); err != nil {
		t.Fatal(err)
	}

	// Try to consume invitation
	if err := store.ConsumeInvitation(ctx, token.Hash, time.Now()); err != nil {
		t.Errorf("failed to consume valid invitation: %v", err)
	}

	// Try to consume again - should fail
	err = store.ConsumeInvitation(ctx, token.Hash, time.Now())
	if err == nil {
		t.Error("expected error when consuming invitation twice")
	}
}

func TestAuthFlow_SessionExpiry(t *testing.T) {
	t.Parallel()
	store, cleanup := setupTestDB(t)
	defer cleanup()

	opaqueServer, err := opaque.New("")
	if err != nil {
		t.Fatal(err)
	}

	cfg := Config{
		SessionIdle:     100 * time.Millisecond,
		SessionAbsolute: 8 * time.Hour,
		SetupTTL:        15 * time.Minute,
		InviteTTL:       24 * time.Hour,
	}

	svc := New(store, opaqueServer, cfg, nil)
	ctx := context.Background()

	// Create user
	user := sqlite.User{
		ID:            "user-1",
		Username:      "testuser",
		Role:          "user",
		Status:        "active",
		OpaqueRecord:  []byte("fake-record"),
		CredentialID:  []byte("fake-credential"),
		VaultEnvelope: []byte("fake-envelope"),
		TOTPSecret:    nil,
		TOTPEnabled:   false,
	}
	if err := store.CreateUser(ctx, user); err != nil {
		t.Fatal(err)
	}

	// Create session
	sessionToken, err := NewToken()
	if err != nil {
		t.Fatal(err)
	}
	csrfToken, err := NewToken()
	if err != nil {
		t.Fatal(err)
	}

	now := time.Now().UTC()
	session := sqlite.Session{
		ID:         "sess-1",
		TokenHash:  sessionToken.Hash,
		CSRFHash:   csrfToken.Hash,
		UserID:     user.ID,
		CreatedAt:  now,
		LastSeenAt: now,
		ExpiresAt:  now.Add(cfg.SessionAbsolute),
	}

	if err := store.CreateSession(ctx, session); err != nil {
		t.Fatal(err)
	}

	// Session should be valid immediately
	_, _, err = svc.ValidateSession(ctx, sessionToken.Value)
	if err != nil {
		t.Errorf("session should be valid immediately: %v", err)
	}

	// Wait for idle timeout
	time.Sleep(150 * time.Millisecond)

	// Session should be expired due to idle timeout
	_, _, err = svc.ValidateSession(ctx, sessionToken.Value)
	if !errors.Is(err, ErrExpired) {
		t.Errorf("expected ErrExpired, got %v", err)
	}
}

func TestAuthFlow_UserDeletion(t *testing.T) {
	t.Parallel()
	store, cleanup := setupTestDB(t)
	defer cleanup()

	ctx := context.Background()

	// Create user with vault items, sessions, backup codes
	user := sqlite.User{
		ID:            "user-1",
		Username:      "testuser",
		Role:          "user",
		Status:        "active",
		OpaqueRecord:  []byte("fake-record"),
		CredentialID:  []byte("fake-credential"),
		VaultEnvelope: []byte("fake-envelope"),
		TOTPSecret:    nil,
		TOTPEnabled:   false,
	}
	if err := store.CreateUser(ctx, user); err != nil {
		t.Fatal(err)
	}

	// Create vault item
	item := sqlite.Item{
		ID:         "item-1",
		Nonce:      []byte("nonce"),
		Ciphertext: []byte("ciphertext"),
		Version:    1,
	}
	if err := store.Put(ctx, user.ID, item); err != nil {
		t.Fatal(err)
	}

	// Create session
	sessionToken, _ := NewToken()
	csrfToken, _ := NewToken()
	now := time.Now().UTC()
	session := sqlite.Session{
		ID:         "sess-1",
		TokenHash:  sessionToken.Hash,
		CSRFHash:   csrfToken.Hash,
		UserID:     user.ID,
		CreatedAt:  now,
		LastSeenAt: now,
		ExpiresAt:  now.Add(8 * time.Hour),
	}
	if err := store.CreateSession(ctx, session); err != nil {
		t.Fatal(err)
	}

	// Create backup codes
	code, _ := NewToken()
	if err := store.ReplaceBackupCodes(ctx, user.ID, [][]byte{code.Hash}); err != nil {
		t.Fatal(err)
	}

	// Delete user - should cascade
	if err := store.DeleteUser(ctx, user.ID); err != nil {
		t.Fatal(err)
	}

	// Verify user is deleted
	_, err := store.FindUserByID(ctx, user.ID)
	if err == nil {
		t.Error("user should be deleted")
	}

	// Verify vault items are deleted
	items, err := store.List(ctx, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 0 {
		t.Errorf("vault items should be deleted, got %d", len(items))
	}

	// Verify sessions are deleted
	_, err = store.FindSession(ctx, sessionToken.Hash)
	if err == nil {
		t.Error("session should be deleted")
	}
}

func setupTestDB(t *testing.T) (*sqlite.Repository, func()) {
	t.Helper()
	store, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	return store, func() { store.Close() }
}
