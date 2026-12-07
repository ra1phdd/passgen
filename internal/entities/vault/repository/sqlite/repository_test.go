package sqlite

import (
	"context"
	"errors"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/pressly/goose/v3"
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

	if err := repo.Put(ctx, "user-a", Item{ID: "item-a", Nonce: []byte("nonce"), Ciphertext: []byte("ciphertext"), Version: 0, Revision: ""}); err != nil {
		t.Fatalf("Put() error = %v", err)
	}
	if err := repo.Put(ctx, "user-b", Item{ID: "item-b", Nonce: []byte("nonce-b"), Ciphertext: []byte("ciphertext-b"), Version: 0, Revision: ""}); err != nil {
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

func TestRepositoryEnforcesVaultQuota(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "vault.db")
	repo, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = repo.Close() })
	// Seed the previous schema and verify that the quota applies after upgrading it.
	gooseMigrationMu.Lock()
	err = goose.DownToContext(ctx, repo.db, "migrations", 1)
	gooseMigrationMu.Unlock()
	if err != nil {
		t.Fatalf("load previous schema: %v", err)
	}
	for _, name := range []string{"alice", "bob"} {
		user := User{ID: name, Username: name, Role: "user", Status: "active", OpaqueRecord: []byte("record"), CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}
		if err := repo.CreateUser(ctx, user); err != nil {
			t.Fatalf("CreateUser(%s): %v", name, err)
		}
	}
	if _, err := repo.db.ExecContext(ctx, `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < 10000)
INSERT INTO vault_items (id, user_id, nonce, ciphertext, created_at, updated_at)
SELECT 'item-' || i, 'alice', x'00', x'01', datetime('now'), datetime('now') FROM n`); err != nil {
		t.Fatalf("seed full vault: %v", err)
	}
	if err := repo.migrate(ctx); err != nil {
		t.Fatalf("upgrade existing vault: %v", err)
	}
	item := Item{ID: "new-item", Nonce: []byte("nonce"), Ciphertext: []byte("ciphertext"), Version: 1, Revision: ""}
	if err := repo.Put(ctx, "alice", item); !errors.Is(err, ErrVaultFull) {
		t.Fatalf("Put in a full vault: got %v, want ErrVaultFull", err)
	}
	if err := repo.Put(ctx, "bob", item); err != nil {
		t.Fatalf("Put in a different vault: %v", err)
	}
	if err := repo.Put(ctx, "alice", item); !errors.Is(err, ErrVaultFull) {
		t.Fatalf("Put with another owner's ID at quota: got %v, want ErrVaultFull", err)
	}
	item.ID = "item-1"
	if err := repo.Put(ctx, "bob", item); err != nil {
		t.Fatalf("Put with an ID shared by another owner: %v", err)
	}
	bobItems, err := repo.List(ctx, "bob")
	if err != nil || len(bobItems) != 2 || bobItems[0].ID != item.ID || string(bobItems[0].Ciphertext) != string(item.Ciphertext) {
		t.Fatalf("second owner's shared ID was not stored: count = %d, err = %v", len(bobItems), err)
	}
	items, err := repo.List(ctx, "alice")
	if err != nil || len(items) != 10000 {
		t.Fatalf("full vault after foreign Put: count = %d, err = %v", len(items), err)
	}
	index := slices.IndexFunc(items, func(stored Item) bool { return stored.ID == item.ID })
	if index < 0 || string(items[index].Ciphertext) != "\x01" {
		t.Fatal("foreign Put changed the existing item")
	}
	item.Ciphertext = []byte("updated")
	if err := repo.Put(ctx, "alice", item); err != nil {
		t.Fatalf("Put should update an existing item in a full vault: %v", err)
	}
	items, err = repo.List(ctx, "alice")
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(items) != 10000 {
		t.Fatalf("full vault after update: item count = %d", len(items))
	}
	index = slices.IndexFunc(items, func(stored Item) bool { return stored.ID == item.ID })
	if index < 0 || string(items[index].Ciphertext) != string(item.Ciphertext) {
		t.Fatal("existing item was not updated")
	}
	other, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = other.Close() })
	if err := repo.Delete(ctx, "alice", "item-2"); err != nil {
		t.Fatalf("Delete: %v", err)
	}
	start := make(chan struct{})
	results := make(chan error, 2)
	for i, store := range []*Repository{repo, other} {
		candidate := item
		candidate.ID = []string{"candidate-a", "candidate-b"}[i]
		go func() {
			<-start
			results <- store.Put(ctx, "alice", candidate)
		}()
	}
	close(start)
	first, second := <-results, <-results
	if first != nil {
		first, second = second, first
	}
	if first != nil || !errors.Is(second, ErrVaultFull) {
		t.Fatalf("concurrent Put: got %v and %v, want one success and one ErrVaultFull", first, second)
	}
	items, err = other.List(ctx, "alice")
	if err != nil || len(items) != 10000 {
		t.Fatalf("vault after concurrent Put: count = %d, err = %v", len(items), err)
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
