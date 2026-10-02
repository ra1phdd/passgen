package sqlite

import (
	"context"
	"testing"
	"time"
)

func TestRepositoryStoresOpaqueVaultItemsPerUser(t *testing.T) {
	t.Parallel()
	repo := newTestRepository(t)
	ctx := context.Background()
	if err := repo.CreateUser(ctx, User{ID: "user-a", Username: "alice", Role: "user", Status: "active", OpaqueRecord: []byte("opaque-a"), CredentialID: []byte("credential-a"), VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}); err != nil {
		t.Fatalf("CreateUser() error = %v", err)
	}
	if err := repo.CreateUser(ctx, User{ID: "user-b", Username: "bob", Role: "user", Status: "active", OpaqueRecord: []byte("opaque-b"), CredentialID: []byte("credential-b"), VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}); err != nil {
		t.Fatalf("CreateUser() second error = %v", err)
	}

	if err := repo.Put(ctx, "user-a", Item{ID: "item-a", Nonce: []byte("nonce"), Ciphertext: []byte("ciphertext"), Version: 0}); err != nil {
		t.Fatalf("Put() error = %v", err)
	}
	if err := repo.Put(ctx, "user-b", Item{ID: "item-b", Nonce: []byte("nonce-b"), Ciphertext: []byte("ciphertext-b"), Version: 0}); err != nil {
		t.Fatalf("Put() second error = %v", err)
	}

	items, err := repo.List(ctx, "user-a")
	if err != nil {
		t.Fatalf("List() error = %v", err)
	}
	if len(items) != 1 || items[0].ID != "item-a" || string(items[0].Ciphertext) != "ciphertext" {
		t.Fatalf("List() = %#v, want only user-a item", items)
	}

	if err := repo.Delete(ctx, "user-a", "item-a"); err != nil {
		t.Fatalf("Delete() error = %v", err)
	}
	items, err = repo.List(ctx, "user-a")
	if err != nil {
		t.Fatalf("List() after delete error = %v", err)
	}
	if len(items) != 0 {
		t.Fatalf("List() after delete = %#v, want empty", items)
	}
}

func TestRepositoryConsumesBackupCodeOnce(t *testing.T) {
	t.Parallel()
	repo := newTestRepository(t)
	ctx := context.Background()
	if err := repo.CreateUser(ctx, User{ID: "user-a", Username: "alice", Role: "user", Status: "active", OpaqueRecord: []byte("opaque"), CredentialID: []byte("credential"), VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}); err != nil {
		t.Fatalf("CreateUser() error = %v", err)
	}
	if err := repo.ReplaceBackupCodes(ctx, "user-a", [][]byte{[]byte("hash-a")}); err != nil {
		t.Fatalf("ReplaceBackupCodes() error = %v", err)
	}
	consumed, err := repo.ConsumeBackupCode(ctx, "user-a", []byte("hash-a"))
	if err != nil || !consumed {
		t.Fatalf("ConsumeBackupCode() = %v, %v; want true, nil", consumed, err)
	}
	consumed, err = repo.ConsumeBackupCode(ctx, "user-a", []byte("hash-a"))
	if err != nil || consumed {
		t.Fatalf("ConsumeBackupCode() second = %v, %v; want false, nil", consumed, err)
	}
}

func TestRepositoryConsumesSetupTokenOnce(t *testing.T) {
	t.Parallel()
	repo := newTestRepository(t)
	ctx := context.Background()
	hash := []byte("setup-hash")
	expiresAt := time.Now().Add(time.Hour)
	if err := repo.SetSetupToken(ctx, hash, expiresAt); err != nil {
		t.Fatalf("SetSetupToken() error = %v", err)
	}
	if err := repo.ConsumeSetupToken(ctx, hash, time.Now()); err != nil {
		t.Fatalf("ConsumeSetupToken() error = %v", err)
	}
	if err := repo.ConsumeSetupToken(ctx, hash, time.Now()); err == nil {
		t.Fatal("ConsumeSetupToken() second call succeeded")
	}
}

func TestRepositoryCreatesAuditEvent(t *testing.T) {
	t.Parallel()
	repo := newTestRepository(t)

	if err := repo.CreateAuditEvent(context.Background(), "user-a", "login", "success"); err != nil {
		t.Fatalf("CreateAuditEvent() error = %v", err)
	}

	var userID, event, details, timestamp string
	err := repo.db.QueryRowContext(context.Background(), `
		SELECT user_id, event, details, timestamp
		FROM audit_events
		WHERE user_id = ? AND event = ?`, "user-a", "login").Scan(&userID, &event, &details, &timestamp)
	if err != nil {
		t.Fatalf("query audit event: %v", err)
	}
	if userID != "user-a" || event != "login" || details != "success" || timestamp == "" {
		t.Fatalf("audit event = (%q, %q, %q, %q), want user, event, result and timestamp", userID, event, details, timestamp)
	}
}

func newTestRepository(t *testing.T) *Repository {
	t.Helper()
	repo, err := Open(":memory:")
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	t.Cleanup(func() { _ = repo.Close() })
	return repo
}
