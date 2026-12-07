//go:build integration

package service

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
	"testing/synctest"
	"time"

	opaquev1 "github.com/bytemare/opaque"
	appopaque "github.com/ra1phdd/passgen/internal/core/opaque"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

func TestBootstrapSetupTokenLifecycle(t *testing.T) {
	t.Parallel()
	store, cleanup := setupTestDB(t)
	defer cleanup()

	opaqueServer, err := appopaque.New("")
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

	// Ensure bootstrap creates an in-memory setup token without persisting it.
	if err := svc.EnsureBootstrap(ctx); err != nil {
		t.Fatal(err)
	}
	setupToken := svc.setupToken
	if setupToken == "" {
		t.Fatal("bootstrap setup token is empty")
	}
	if time.Now().After(svc.setupTokenExpiresAt) {
		t.Error("setup token should not be expired")
	}
	if _, _, err := store.GetSetupToken(ctx); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("setup token should not be persisted, GetSetupToken() error = %v", err)
	}

	// A fresh process over the same empty database issues a new in-memory token.
	restarted := New(store, opaqueServer, cfg, nil)
	if err := restarted.EnsureBootstrap(ctx); err != nil {
		t.Fatalf("EnsureBootstrap() after restart error = %v", err)
	}
	if restarted.setupToken == "" || restarted.setupToken == setupToken {
		t.Fatal("restart did not generate a fresh setup token")
	}
	svc = restarted
	setupToken = svc.setupToken

	// Repeated bootstrap checks keep the same token in this process.
	if err := svc.EnsureBootstrap(ctx); err != nil {
		t.Fatal(err)
	}
	if svc.setupToken != setupToken {
		t.Fatal("repeated bootstrap check replaced the active in-memory token")
	}

	count, err := store.CountUsers(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Errorf("expected 0 users, got %d", count)
	}

	// After an administrator exists, bootstrap state is cleared.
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
	if err := svc.EnsureBootstrap(ctx); err != nil {
		t.Fatal(err)
	}
	if svc.setupToken != "" {
		t.Fatal("in-memory setup token should be cleared after an administrator exists")
	}
	if _, _, err := store.GetSetupToken(ctx); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("database setup token should remain absent, got error %v", err)
	}
}

func TestBootstrapSetupTokenIsMemoryOnlyAndConsumedOnAdminSession(t *testing.T) {
	t.Parallel()
	store, cleanup := setupTestDB(t)
	defer cleanup()
	ctx := context.Background()
	opaqueServer, err := appopaque.New("")
	if err != nil {
		t.Fatalf("appopaque.New() error = %v", err)
	}
	cfg := Config{SessionIdle: 15 * time.Minute, SessionAbsolute: 8 * time.Hour, SetupTTL: 15 * time.Minute, InviteTTL: 24 * time.Hour}
	svc := New(store, opaqueServer, cfg, nil)
	if err := svc.EnsureBootstrap(ctx); err != nil {
		t.Fatalf("EnsureBootstrap() error = %v", err)
	}
	token := svc.setupToken
	if token == "" {
		t.Fatal("in-memory setup token is empty")
	}
	if _, _, err := store.GetSetupToken(ctx); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("setup token was persisted: %v", err)
	}

	conf := opaquev1.DefaultConfiguration()
	client, err := conf.Client()
	if err != nil {
		t.Fatalf("Client() error = %v", err)
	}
	password := []byte("Master!Password1")
	username := "first-admin"
	registrationRequest, err := client.RegistrationInit(password)
	if err != nil {
		t.Fatalf("RegistrationInit() error = %v", err)
	}
	transaction, responseBytes, err := svc.StartRegistration(ctx, token, username, registrationRequest.Serialize(), true)
	if err != nil {
		t.Fatalf("StartRegistration() error = %v", err)
	}
	registrationResponse, err := client.Deserialize.RegistrationResponse(responseBytes)
	if err != nil {
		t.Fatalf("RegistrationResponse() error = %v", err)
	}
	record, _, err := client.RegistrationFinalize(registrationResponse, []byte(username), opaqueServer.Identity())
	if err != nil {
		t.Fatalf("RegistrationFinalize() error = %v", err)
	}
	session, err := svc.CompleteRegistration(ctx, transaction, token, record.Serialize(), []byte("encrypted-envelope"), true)
	if err != nil {
		t.Fatalf("CompleteRegistration() error = %v", err)
	}
	if session.User.Role != "admin" {
		t.Fatalf("created role = %q, want admin", session.User.Role)
	}
	if svc.setupToken != "" {
		t.Fatal("in-memory setup token was not cleared after creating the administrator session")
	}
	if _, _, err := store.GetSetupToken(ctx); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("database setup token appeared after registration: %v", err)
	}
	if _, _, err := svc.StartRegistration(ctx, token, "second-admin", registrationRequestFixture(t), true); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("consumed setup token with a valid request: %v, want ErrUnauthorized", err)
	}
}

func TestBootstrapConsumesTokenWhenSessionCreationFails(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "auth.db")
	store, err := sqlite.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err := db.ExecContext(ctx, `CREATE TRIGGER reject_test_session BEFORE INSERT ON sessions
BEGIN SELECT RAISE(ABORT, 'test session storage failure'); END`); err != nil {
		t.Fatal(err)
	}
	svc := newTestService(t, store, Config{SessionIdle: time.Minute, SessionAbsolute: time.Hour, SetupTTL: time.Minute, InviteTTL: time.Hour})
	svc.log = nil
	transaction, token, record := beginBootstrapRegistration(t, svc, "first-admin")
	if _, err := svc.CompleteRegistration(ctx, transaction, token, record, []byte("envelope"), true); err == nil {
		t.Fatal("expected session creation to fail")
	}
	user, err := store.FindUserByUsername(ctx, "first-admin")
	if err != nil || user.Role != "admin" {
		t.Fatalf("persisted user role = %q, err = %v; want admin", user.Role, err)
	}
	client, err := opaquev1.DefaultConfiguration().Client()
	if err != nil {
		t.Fatal(err)
	}
	request, err := client.RegistrationInit([]byte("test master password"))
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := svc.StartRegistration(ctx, token, "other-admin", request.Serialize(), true); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("registration with consumed token: got %v, want ErrUnauthorized", err)
	}
}

func TestBootstrapCreatesOneAdminAcrossRepositories(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "auth.db")
	cfg := Config{SessionIdle: time.Minute, SessionAbsolute: time.Hour, SetupTTL: time.Minute, InviteTTL: time.Hour}
	first, err := sqlite.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = first.Close() })
	second, err := sqlite.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = second.Close() })
	type attempt struct {
		svc         *Service
		transaction string
		token       string
		record      []byte
	}
	attempts := make([]attempt, 0, 2)
	for i, store := range []*sqlite.Repository{first, second} {
		svc := newTestService(t, store, cfg)
		svc.log = nil
		username := []string{"first-admin", "other-admin"}[i]
		transaction, token, record := beginBootstrapRegistration(t, svc, username)
		attempts = append(attempts, attempt{svc: svc, transaction: transaction, token: token, record: record})
	}
	start := make(chan struct{})
	type result struct {
		session SessionResult
		err     error
	}
	results := make(chan result, 2)
	for _, a := range attempts {
		go func() {
			<-start
			session, err := a.svc.CompleteRegistration(ctx, a.transaction, a.token, a.record, []byte("envelope"), true)
			results <- result{session: session, err: err}
		}()
	}
	close(start)
	var adminID string
	var denied int
	for range 2 {
		outcome := <-results
		switch {
		case errors.Is(outcome.err, ErrUnauthorized):
			denied++
		case outcome.err != nil:
			t.Errorf("CompleteRegistration: %v", outcome.err)
		case outcome.session.User.Role != "admin" || outcome.session.Token == "":
			t.Error("successful bootstrap did not issue an admin session")
		default:
			adminID = outcome.session.User.ID
		}
	}
	if denied != 1 || adminID == "" {
		t.Fatalf("expected one admin session and one ErrUnauthorized, got %d denials", denied)
	}
	users, err := second.ListUsers(ctx)
	if err != nil || len(users) != 1 || users[0].ID != adminID {
		t.Fatalf("expected the winning admin to be the only persisted user: count = %d, err = %v", len(users), err)
	}
	if _, _, err := second.GetSetupToken(ctx); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("setup token persisted: %v", err)
	}
}

func beginBootstrapRegistration(t *testing.T, svc *Service, username string) (string, string, []byte) {
	t.Helper()
	if err := svc.EnsureBootstrap(t.Context()); err != nil {
		t.Fatal(err)
	}
	token := svc.setupToken
	client, err := opaquev1.DefaultConfiguration().Client()
	if err != nil {
		t.Fatal(err)
	}
	request, err := client.RegistrationInit([]byte("test master password"))
	if err != nil {
		t.Fatal(err)
	}
	transaction, responseBytes, err := svc.StartRegistration(t.Context(), token, username, request.Serialize(), true)
	if err != nil {
		t.Fatal(err)
	}
	response, err := client.Deserialize.RegistrationResponse(responseBytes)
	if err != nil {
		t.Fatal(err)
	}
	record, _, err := client.RegistrationFinalize(response, []byte(username), svc.opaque.Identity())
	if err != nil {
		t.Fatal(err)
	}
	return transaction, token, record.Serialize()
}

func TestRepositoryConsumesInvitationOnlyOnce(t *testing.T) {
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
	synctest.Test(t, verifySessionExpiry)
}

func verifySessionExpiry(t *testing.T) {
	store, cleanup := setupTestDB(t)
	defer cleanup()

	opaqueServer, err := appopaque.New("")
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
		MFAVerified: false,
		ID:          "sess-1",
		TokenHash:   sessionToken.Hash,
		CSRFHash:    csrfToken.Hash,
		UserID:      user.ID,
		CreatedAt:   now,
		LastSeenAt:  now,
		ExpiresAt:   now.Add(cfg.SessionAbsolute),
	}

	if err := store.CreateSession(ctx, session); err != nil {
		t.Fatal(err)
	}

	// Session should be valid immediately
	_, _, err = svc.ValidateSession(ctx, sessionToken.Value)
	if err != nil {
		t.Errorf("session should be valid immediately: %v", err)
	}

	// This advances the bubble's virtual clock, not wall-clock time.
	time.Sleep(cfg.SessionIdle + time.Nanosecond)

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
		Revision:   "",
	}
	if err := store.Put(ctx, user.ID, item); err != nil {
		t.Fatal(err)
	}

	// Create session
	sessionToken, _ := NewToken()
	csrfToken, _ := NewToken()
	now := time.Now().UTC()
	session := sqlite.Session{
		MFAVerified: false,
		ID:          "sess-1",
		TokenHash:   sessionToken.Hash,
		CSRFHash:    csrfToken.Hash,
		UserID:      user.ID,
		CreatedAt:   now,
		LastSeenAt:  now,
		ExpiresAt:   now.Add(8 * time.Hour),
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
	if !errors.Is(err, sql.ErrNoRows) {
		t.Errorf("FindSession() after deletion = %v, want sql.ErrNoRows", err)
	}
	if consumed, err := store.ConsumeBackupCode(ctx, user.ID, code.Hash); err != nil || consumed {
		t.Errorf("ConsumeBackupCode() after deletion = %t, %v; want false, nil", consumed, err)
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
