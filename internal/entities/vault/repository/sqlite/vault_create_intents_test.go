package sqlite

import (
	"errors"
	"path/filepath"
	"testing"

	"github.com/pressly/goose/v3"
)

func TestVaultCreateIntentUpgradeAndRetention(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "vault.db")
	repo := openRevisionRepository(t, path)
	ctx := t.Context()
	gooseMigrationMu.Lock()
	err := goose.DownToContext(ctx, repo.db, "migrations", 9)
	gooseMigrationMu.Unlock()
	if err != nil {
		t.Fatalf("open schema before retention: %v", err)
	}
	seedRevisionUser(t, repo)
	if _, err := repo.db.ExecContext(ctx, `
INSERT INTO vault_create_intents (user_id, item_id, revision) VALUES
    ('user-1', 'live', 'initial-revision'), ('user-1', 'deleted', 'deleted-revision');
INSERT INTO vault_items (id, user_id, nonce, ciphertext, created_at, updated_at, revision)
VALUES ('live', 'user-1', x'01', x'02', CURRENT_TIMESTAMP, datetime('now'), 'initial-revision');`); err != nil {
		t.Fatalf("seed pre-retention receipts: %v", err)
	}
	reopened := openRevisionRepository(t, path)
	live := Item{ID: "live", Nonce: []byte{1}, Ciphertext: []byte{2}, Version: 1, Revision: ""}
	deleted := live
	deleted.ID = "deleted"
	var protected int
	if err := reopened.db.QueryRowContext(ctx, `SELECT count(*) FROM vault_create_intents WHERE expires_at >= unixepoch() + 900`).Scan(&protected); err != nil || protected != 2 {
		t.Fatalf("legacy receipts protected for full retry interval: count=%d, err=%v", protected, err)
	}
	if revision, created, err := reopened.CreateItem(ctx, "user-1", live); err != nil || created || revision != "initial-revision" {
		t.Fatalf("live retry immediately after migration: revision=%q, created=%t, err=%v", revision, created, err)
	}
	if _, created, err := reopened.CreateItem(ctx, "user-1", deleted); !errors.Is(err, ErrVaultCreateConflict) || created {
		t.Fatalf("deleted retry immediately after migration: created=%t, err=%v", created, err)
	}

	if _, err := reopened.db.ExecContext(ctx, `UPDATE vault_create_intents SET expires_at = unixepoch() WHERE user_id = 'user-1'`); err != nil {
		t.Fatalf("age pre-retention receipts: %v", err)
	}
	fresh := live
	fresh.ID = "fresh"
	if _, created, err := reopened.CreateItem(ctx, "user-1", fresh); err != nil || !created {
		t.Fatalf("create after expiry: created=%t, err=%v", created, err)
	}
	var receipts, grace int
	if err := reopened.db.QueryRowContext(ctx, `SELECT count(*), max(expires_at - unixepoch()) FROM vault_create_intents WHERE user_id = 'user-1'`).Scan(&receipts, &grace); err != nil || receipts != 1 || grace < 900 || grace > 960 {
		t.Fatalf("readback after expired receipt pruning: count=%d, grace=%ds, err=%v", receipts, grace, err)
	}
	if _, created, err := reopened.CreateItem(ctx, "user-1", live); !errors.Is(err, ErrVaultCreateConflict) || created {
		t.Fatalf("expired receipt allowed overwriting a live record: created=%t, err=%v", created, err)
	}
	stored, err := reopened.List(ctx, "user-1")
	if err != nil || len(stored) != 2 || stored[1].ID != live.ID || stored[1].Revision != "initial-revision" {
		t.Fatalf("live item changed after receipt expiry: %v, err=%v", stored, err)
	}
	if revision, created, err := reopened.CreateItem(ctx, "user-1", deleted); err != nil || !created || revision == "" || revision == "deleted-revision" {
		t.Fatalf("reuse after retention: revision=%q, created=%t, err=%v", revision, created, err)
	}
}

func TestVaultCreateIntentLimitAcrossConnections(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "vault.db")
	first := openRevisionRepository(t, path)
	seedRevisionUser(t, first)
	ctx := t.Context()
	// Seed bulk legacy history before the admission trigger to avoid quadratic fixture work.
	gooseMigrationMu.Lock()
	err := goose.DownToContext(ctx, first.db, "migrations", 9)
	gooseMigrationMu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := first.db.ExecContext(ctx, `
WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n < 9999)
INSERT INTO vault_create_intents (user_id, item_id, revision)
SELECT 'user-1', 'history-' || n, 'fixture' FROM seq`); err != nil {
		t.Fatal(err)
	}
	second := openRevisionRepository(t, path)

	item := Item{ID: "record-a", Nonce: []byte("fixture nonce"), Ciphertext: []byte("fixture ciphertext"), Version: 1, Revision: ""}
	items := [2]Item{item, item}
	items[1].ID = "record-b"
	type outcome struct {
		item     Item
		revision string
		created  bool
		err      error
	}
	start := make(chan struct{})
	results := make(chan outcome, len(items))
	for i, repo := range [2]*Repository{first, second} {
		go func() {
			<-start
			revision, created, err := repo.CreateItem(ctx, "user-1", items[i])
			results <- outcome{item: items[i], revision: revision, created: created, err: err}
		}()
	}
	close(start)
	winner, loser := <-results, <-results
	if winner.err != nil {
		winner, loser = loser, winner
	}
	if winner.err != nil || !winner.created || winner.revision == "" || !errors.Is(loser.err, ErrVaultFull) || loser.created {
		t.Fatalf("last-slot results: first %t/%v, second %t/%v", winner.created, winner.err, loser.created, loser.err)
	}
	if revision, created, err := second.CreateItem(ctx, "user-1", winner.item); err != nil || created || revision != winner.revision {
		t.Fatalf("exact retry at receipt limit: revision=%q, created=%t, err=%v", revision, created, err)
	}
	if err := first.Delete(ctx, "user-1", winner.item.ID); err != nil {
		t.Fatal(err)
	}
	if _, created, err := second.CreateItem(ctx, "user-1", winner.item); !errors.Is(err, ErrVaultCreateConflict) || created {
		t.Fatalf("deleted retry at receipt limit: created=%t, err=%v", created, err)
	}
	remaining, err := first.List(ctx, "user-1")
	if err != nil || len(remaining) != 0 {
		t.Fatalf("owner readback after deletion: %d items, err=%v", len(remaining), err)
	}
	otherOwner := User{ID: "user-2", Username: "second", Role: "user", Status: "active", OpaqueRecord: []byte("fixture"), CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}
	if err := first.CreateUser(ctx, otherOwner); err != nil {
		t.Fatal(err)
	}
	if _, created, err := second.CreateItem(ctx, "user-2", winner.item); err != nil || !created {
		t.Fatalf("different owner can create at first owner's limit: created=%t, err=%v", created, err)
	}
	if _, err := first.db.ExecContext(ctx, `UPDATE vault_create_intents SET expires_at = 1 WHERE user_id = 'user-1' AND item_id = 'history-1'`); err != nil {
		t.Fatal(err)
	}
	if _, created, err := second.CreateItem(ctx, "user-1", loser.item); err != nil || !created {
		t.Fatalf("new create after capacity expires: created=%t, err=%v", created, err)
	}
	var count int
	if err := first.db.QueryRowContext(ctx, `SELECT count(*) FROM vault_create_intents WHERE user_id = 'user-1'`).Scan(&count); err != nil || count != 10000 {
		t.Fatalf("owner receipt count after capacity reuse: %d, err=%v", count, err)
	}
}
