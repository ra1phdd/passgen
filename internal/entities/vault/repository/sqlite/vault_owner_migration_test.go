package sqlite

import (
	"bytes"
	"database/sql"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/pressly/goose/v3"
)

func TestVaultOwnerMigrationBlocksLegacyOrphanWithoutLosingData(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	dir := t.TempDir()
	path := filepath.Join(dir, "vault.db")
	backup := filepath.Join(dir, "before.db")
	// Prepare a historical fixture without FK enforcement; production Open enables it.
	db := openOwnerMigrationDB(t, path+"?_pragma=foreign_keys(0)")
	migrations := ownerMigrationProvider(t, db)
	if _, err := migrations.UpTo(ctx, 2); err != nil {
		t.Fatal(err)
	}
	execOwnerMigrationSQL(t, db, `INSERT INTO users (id, username, opaque_record, created_at, updated_at)
VALUES ('owner-a', 'owner-a', x'01', 'created', 'updated')`)
	execOwnerMigrationSQL(t, db, `INSERT INTO vault_items (id, user_id, nonce, ciphertext, format_version, created_at, updated_at)
VALUES ('live', 'owner-a', x'0102', x'0304', 1, 'created', 'updated'),
       ('orphan', 'missing', x'0506', x'0708', 1, 'created', 'updated')`)
	execOwnerMigrationSQL(t, db, `VACUUM INTO ?`, backup)
	before, err := os.ReadFile(backup)
	if err != nil {
		t.Fatal(err)
	}

	repo, err := Open(path)
	if err == nil {
		if err := repo.Close(); err != nil {
			t.Error(err)
		}
		t.Fatal("upgrade unexpectedly accepted orphan")
	}
	if !strings.Contains(err.Error(), "orphaned vault items; see DEPLOYMENT.md") {
		t.Errorf("upgrade did not report how to recover: %v", err)
	}
	// Earlier migrations may commit; the table rebuild itself must not start.
	assertOwnerSchemaVersion(t, migrations, 4)
	assertOwnerMigrationCount(t, db, `SELECT count(*) FROM sqlite_schema WHERE name = 'vault_item_quota'`, 1)
	assertOwnerMigrationCount(t, db, `SELECT count(*) FROM sqlite_schema WHERE name = 'vault_items_by_owner'`, 0)
	assertOwnerMigrationCount(t, db, `SELECT count(*) FROM vault_items WHERE id = 'live' AND user_id = 'owner-a'
AND nonce = x'0102' AND ciphertext = x'0304' AND length(revision) = 32`, 1)
	assertOwnerMigrationCount(t, db, `SELECT count(*) FROM vault_items WHERE id = 'orphan' AND user_id = 'missing'
AND nonce = x'0506' AND ciphertext = x'0708' AND length(revision) = 32`, 1)

	// Simulate an explicit decision for this synthetic row on the working copy only.
	execOwnerMigrationSQL(t, db, `DELETE FROM vault_items WHERE id = 'orphan' AND user_id = 'missing'`)
	upgraded := openRevisionRepository(t, path)
	assertOwnerMigrationCount(t, upgraded.db, `SELECT count(*) FROM vault_items WHERE id = 'live' AND user_id = 'owner-a'
AND nonce = x'0102' AND ciphertext = x'0304' AND length(revision) = 32`, 1)
	assertOwnerMigrationCount(t, upgraded.db, `SELECT count(*) FROM pragma_foreign_key_check`, 0)
	after, err := os.ReadFile(backup)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(before, after) {
		t.Fatal("pre-upgrade backup changed during failed upgrade or retry")
	}
}

func TestVaultOwnerMigrationRollbackRequiresGloballyUniqueIDs(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	repo := openRevisionRepository(t, filepath.Join(t.TempDir(), "vault.db"))
	migrations := ownerMigrationProvider(t, repo.db)
	execOwnerMigrationSQL(t, repo.db, `INSERT INTO users (id, username, opaque_record, created_at, updated_at)
VALUES ('owner-a', 'owner-a', x'01', 'created', 'updated'), ('owner-b', 'owner-b', x'02', 'created', 'updated')`)
	execOwnerMigrationSQL(t, repo.db, `INSERT INTO vault_items (id, user_id, nonce, ciphertext, created_at, updated_at)
VALUES ('shared', 'owner-a', x'01', x'02', 'created', 'updated'), ('shared', 'owner-b', x'03', x'04', 'created', 'updated')`)

	if _, err := migrations.DownTo(ctx, 2); err == nil || !strings.Contains(err.Error(), "UNIQUE constraint failed: vault_items_by_id.id") {
		t.Fatalf("expected duplicate IDs to block rollback: %v", err)
	}
	assertOwnerSchemaVersion(t, migrations, 6)
	assertOwnerMigrationCount(t, repo.db, `SELECT count(*) FROM vault_items WHERE id = 'shared'
AND ((user_id = 'owner-a' AND nonce = x'01' AND ciphertext = x'02')
  OR (user_id = 'owner-b' AND nonce = x'03' AND ciphertext = x'04'))`, 2)
	assertOwnerMigrationCount(t, repo.db, `SELECT count(*) FROM sqlite_schema WHERE name IN
('vault_item_quota', 'vault_item_bytes_insert', 'vault_item_bytes_update')`, 3)
}

func TestVaultOwnerMigrationRollbackSupportsLegacyPut(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	repo := openRevisionRepository(t, filepath.Join(t.TempDir(), "vault.db"))
	migrations := ownerMigrationProvider(t, repo.db)
	execOwnerMigrationSQL(t, repo.db, `INSERT INTO users (id, username, opaque_record, created_at, updated_at)
VALUES ('owner-a', 'owner-a', x'01', 'created', 'updated')`)
	execOwnerMigrationSQL(t, repo.db, `INSERT INTO vault_items (id, user_id, nonce, ciphertext, created_at, updated_at)
VALUES ('live', 'owner-a', x'01', x'02', 'created', 'updated')`)
	// The previous binary's SQLite Put requires the original global ID key.
	const legacyPut = `INSERT INTO vault_items (id, user_id, nonce, ciphertext, format_version, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, datetime('now'), datetime('now'))
ON CONFLICT(id) DO UPDATE SET nonce=excluded.nonce, ciphertext=excluded.ciphertext,
format_version=excluded.format_version, updated_at=datetime('now')
WHERE vault_items.user_id = excluded.user_id`
	if _, err := repo.db.ExecContext(ctx, legacyPut, "live", "owner-a", []byte{3}, []byte{4}, 1); err == nil || !strings.Contains(err.Error(), "ON CONFLICT clause does not match") {
		t.Fatalf("expected old Put to fail before schema rollback: %v", err)
	}
	if _, err := migrations.DownTo(ctx, 2); err != nil {
		t.Fatal(err)
	}
	assertOwnerSchemaVersion(t, migrations, 2)
	assertOwnerMigrationCount(t, repo.db, `SELECT count(*) FROM vault_items WHERE id = 'live'
AND user_id = 'owner-a' AND nonce = x'01' AND ciphertext = x'02'`, 1)
	execOwnerMigrationSQL(t, repo.db, legacyPut, "live", "owner-a", []byte{3}, []byte{4}, 1)
	assertOwnerMigrationCount(t, repo.db, `SELECT count(*) FROM vault_items WHERE id = 'live'
AND user_id = 'owner-a' AND nonce = x'03' AND ciphertext = x'04'`, 1)
	assertOwnerMigrationCount(t, repo.db, `SELECT count(*) FROM pragma_foreign_key_check`, 0)
	if _, err := migrations.Up(ctx); err != nil {
		t.Fatal(err)
	}
	assertOwnerMigrationCount(t, repo.db, `SELECT count(*) FROM vault_items WHERE id = 'live'
AND user_id = 'owner-a' AND nonce = x'03' AND ciphertext = x'04'`, 1)
}

func openOwnerMigrationDB(t *testing.T, dsn string) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := db.Close(); err != nil {
			t.Error(err)
		}
	})
	return db
}

func ownerMigrationProvider(t *testing.T, db *sql.DB) *goose.Provider {
	t.Helper()
	migrationsFS, err := fs.Sub(embedMigrations, "migrations")
	if err != nil {
		t.Fatal(err)
	}
	provider, err := goose.NewProvider(goose.DialectSQLite3, db, migrationsFS)
	if err != nil {
		t.Fatal(err)
	}
	return provider
}

func execOwnerMigrationSQL(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.ExecContext(t.Context(), query, args...); err != nil {
		t.Fatal(err)
	}
}

func assertOwnerMigrationCount(t *testing.T, db *sql.DB, query string, want int) {
	t.Helper()
	var got int
	if err := db.QueryRowContext(t.Context(), query).Scan(&got); err != nil || got != want {
		t.Fatalf("%s: count=%d, want %d, err=%v", query, got, want, err)
	}
}

func assertOwnerSchemaVersion(t *testing.T, migrations *goose.Provider, want int64) {
	t.Helper()
	if got, err := migrations.GetDBVersion(t.Context()); err != nil || got != want {
		t.Fatalf("migration version=%d, want %d, err=%v", got, want, err)
	}
}
