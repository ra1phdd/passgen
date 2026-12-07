package sqlite

import (
	"errors"
	"path/filepath"
	"testing"

	"github.com/pressly/goose/v3"
)

func TestVaultRevisionMigrationPreservesLegacyCiphertext(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "vault.db")
	repo := openRevisionRepository(t, path)
	ctx := t.Context()
	gooseMigrationMu.Lock()
	err := goose.DownToContext(ctx, repo.db, "migrations", 2)
	gooseMigrationMu.Unlock()
	if err != nil {
		t.Fatalf("load old schema: %v", err)
	}
	seedRevisionUser(t, repo)
	if _, err := repo.db.ExecContext(ctx, `
INSERT INTO vault_items (id, user_id, nonce, ciphertext, format_version, created_at, updated_at)
VALUES ('item-1', 'user-1', x'00616263', x'ff00ff', 1, '2026-01-01', '2026-01-01')`); err != nil {
		t.Fatalf("seed released vault: %v", err)
	}
	reopened := openRevisionRepository(t, path)
	items, err := reopened.List(ctx, "user-1")
	if err != nil || len(items) != 1 {
		t.Fatalf("read old item: %v, %v", items, err)
	}
	item := items[0]
	if item.Revision == "" || item.ID != "item-1" || item.Version != 1 || string(item.Nonce) != "\x00abc" || string(item.Ciphertext) != "\xff\x00\xff" {
		t.Fatalf("migration changed opaque record: %+v", item)
	}
}

func TestVaultRevisionAllowsSingleConcurrentEdit(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "vault.db")
	first := openRevisionRepository(t, path)
	second := openRevisionRepository(t, path)
	seedRevisionUser(t, first)
	ctx := t.Context()
	item := Item{ID: "record", Nonce: []byte("fixture nonce"), Ciphertext: []byte("initial data"), Version: 1, Revision: ""}
	revision, created, err := first.CreateItem(ctx, "user-1", item)
	if err != nil || !created {
		t.Fatalf("create: %t, %v", created, err)
	}
	start := make(chan struct{})
	type outcome struct {
		ciphertext string
		revision   string
		err        error
	}
	results := make(chan outcome, 2)
	for n, repo := range [2]*Repository{first, second} {
		candidate := item
		candidate.Revision = revision
		candidate.Ciphertext = []byte([2]string{"one edit", "other edit"}[n])
		go func() {
			<-start
			next, editErr := repo.UpdateItem(ctx, "user-1", candidate)
			results <- outcome{ciphertext: string(candidate.Ciphertext), revision: next, err: editErr}
		}()
	}
	close(start)
	winner, loser := <-results, <-results
	if winner.err != nil {
		winner, loser = loser, winner
	}
	if winner.err != nil || winner.revision == "" || !errors.Is(loser.err, ErrVaultRevisionConflict) {
		t.Fatalf("concurrent results: %+v and %+v", winner, loser)
	}
	items, err := second.List(ctx, "user-1")
	if err != nil || len(items) != 1 || items[0].Revision != winner.revision || string(items[0].Ciphertext) != winner.ciphertext {
		t.Fatalf("readback does not match winner: %v, %v", items, err)
	}
	if _, _, err := first.CreateItem(ctx, "user-1", item); !errors.Is(err, ErrVaultCreateConflict) {
		t.Fatalf("retry after edit: %v; want create conflict", err)
	}
}

func TestVaultOwnersCanSaveSameLogicalID(t *testing.T) {
	t.Parallel()
	repo := openRevisionRepository(t, filepath.Join(t.TempDir(), "vault.db"))
	seedRevisionUser(t, repo)
	ctx := t.Context()
	if err := repo.CreateUser(ctx, User{ID: "user-2", Username: "other", Role: "user", Status: "active", OpaqueRecord: []byte("fixture"), CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}); err != nil {
		t.Fatal(err)
	}
	migrated := Item{ID: "shared", Nonce: []byte("opaque-nonce"), Ciphertext: []byte("first blob"), Version: 1, Revision: ""}
	if err := repo.Put(ctx, "user-1", migrated); err != nil {
		t.Fatal(err)
	}
	other := Item{ID: "shared", Nonce: []byte("other-nonce"), Ciphertext: []byte("second blob"), Version: 1, Revision: ""}
	revision, created, err := repo.CreateItem(ctx, "user-2", other)
	if err != nil || !created || revision == "" {
		t.Fatalf("second owner creation: created=%t, err=%v", created, err)
	}
	if retryRevision, again, err := repo.CreateItem(ctx, "user-2", other); err != nil || again || retryRevision != revision {
		t.Fatalf("second owner retry: created=%t, err=%v", again, err)
	}
	migrated.Ciphertext = []byte("changed first blob")
	if err := repo.Put(ctx, "user-1", migrated); err != nil {
		t.Fatal(err)
	}
	for owner, want := range map[string]Item{"user-1": migrated, "user-2": other} {
		items, err := repo.List(ctx, owner)
		if err != nil || len(items) != 1 || string(items[0].Ciphertext) != string(want.Ciphertext) || string(items[0].Nonce) != string(want.Nonce) {
			t.Fatalf("readback for %s: %d rows, err=%v", owner, len(items), err)
		}
	}
	if err := repo.Delete(ctx, "user-1", migrated.ID); err != nil {
		t.Fatal(err)
	}
	items, err := repo.List(ctx, "user-2")
	if err != nil || len(items) != 1 || items[0].Revision != revision {
		t.Fatalf("second owner row changed after first owner deletion: %d rows, err=%v", len(items), err)
	}
}

func TestVaultByteBudgetRejectsGrowthButAllowsReduction(t *testing.T) {
	t.Parallel()
	repo := openRevisionRepository(t, filepath.Join(t.TempDir(), "vault.db"))
	seedRevisionUser(t, repo)
	ctx := t.Context()
	// An existing opaque payload may be over budget; the migration must preserve it.
	gooseMigrationMu.Lock()
	err := goose.DownToContext(ctx, repo.db, "migrations", 4)
	gooseMigrationMu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := repo.db.ExecContext(ctx, `INSERT INTO vault_items (id, user_id, nonce, ciphertext, created_at, updated_at, revision)
VALUES ('legacy', 'user-1', zeroblob(12), zeroblob(16777216), '2026-01-01', '2026-01-01', 'legacy-rev'),
       ('editable', 'user-1', zeroblob(12), x'01', '2026-01-01', '2026-01-01', 'editable-rev')`); err != nil {
		t.Fatal(err)
	}
	if err := repo.migrate(ctx); err != nil {
		t.Fatal(err)
	}
	item := Item{ID: "fresh", Nonce: make([]byte, 12), Ciphertext: []byte("fixture"), Version: 1, Revision: ""}
	if _, _, err := repo.CreateItem(ctx, "user-1", item); !errors.Is(err, ErrVaultFull) {
		t.Fatalf("creation above byte budget: %v", err)
	}
	edit := item
	edit.ID, edit.Revision = "editable", "editable-rev"
	if _, err := repo.UpdateItem(ctx, "user-1", edit); !errors.Is(err, ErrVaultFull) {
		t.Fatalf("edit above byte budget: %v", err)
	}
	var storedSize int
	if err := repo.db.QueryRowContext(ctx, `SELECT length(ciphertext) FROM vault_items WHERE id = 'legacy'`).Scan(&storedSize); err != nil || storedSize != 16777216 {
		t.Fatalf("legacy size changed: %d / %v", storedSize, err)
	}
	edit.ID, edit.Revision = "legacy", "legacy-rev"
	if _, err := repo.UpdateItem(ctx, "user-1", edit); err != nil {
		t.Fatalf("reducing existing item: %v", err)
	}
	if _, created, err := repo.CreateItem(ctx, "user-1", item); err != nil || !created {
		t.Fatalf("retry after recovering space: created=%t, err=%v", created, err)
	}
}

func openRevisionRepository(t *testing.T, path string) *Repository {
	t.Helper()
	repo, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := repo.Close(); err != nil {
			t.Error(err)
		}
	})
	return repo
}

func seedRevisionUser(t *testing.T, repo *Repository) {
	t.Helper()
	user := User{ID: "user-1", Username: "fixture", Role: "user", Status: "active", OpaqueRecord: []byte("fixture"), CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}
	if err := repo.CreateUser(t.Context(), user); err != nil {
		t.Fatal(err)
	}
}
