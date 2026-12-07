package sqlite

import (
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"errors"
	"path/filepath"
	"testing"
)

func TestVaultQuotaMigrationPreservesLegacyUsageAndRestoresOldGuards(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openOwnerMigrationDB(t, filepath.Join(t.TempDir(), "vault.db")+"?_pragma=foreign_keys(1)")
	migrations := ownerMigrationProvider(t, db)
	if _, err := migrations.UpTo(ctx, 1); err != nil {
		t.Fatal(err)
	}
	execOwnerMigrationSQL(t, db, `INSERT INTO users (id, username, opaque_record, created_at, updated_at)
VALUES ('many', 'many', x'01', 'created', 'updated'), ('large', 'large', x'01', 'created', 'updated')`)
	execOwnerMigrationSQL(t, db, `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i <= ?)
INSERT INTO vault_items (id, user_id, nonce, ciphertext, created_at, updated_at)
SELECT 'record-' || i, 'many', x'01', x'0203', 'created', 'updated' FROM n`, MaxVaultItems)
	execOwnerMigrationSQL(t, db, `INSERT INTO vault_items (id, user_id, nonce, ciphertext, created_at, updated_at)
VALUES ('legacy', 'large', x'04', zeroblob(?), 'created', 'updated')`, MaxVaultEncryptedBytes+1)
	if _, err := migrations.UpTo(ctx, 10); err != nil {
		t.Fatal(err)
	}
	if _, err := migrations.UpTo(ctx, 11); err != nil {
		t.Fatal(err)
	}
	assertOwnerSchemaVersion(t, migrations, 11)
	assertVaultUsage(t, db, "many", [2]int{MaxVaultItems + 1, (MaxVaultItems + 1) * 3})
	assertVaultUsage(t, db, "large", [2]int{1, MaxVaultEncryptedBytes + 2})
	repo := &Repository{db: db}
	// An inherited over-quota vault must not accept a digest for its first 10,000 rows.
	items, err := repo.List(ctx, "many")
	if err != nil || len(items) != MaxVaultItems+1 {
		t.Fatalf("read legacy over-quota vault: %d rows, %v", len(items), err)
	}
	var frame []byte
	for _, item := range items[:MaxVaultItems] {
		for _, field := range []string{item.ID, item.Revision} {
			frame = binary.BigEndian.AppendUint32(frame, uint32(len(field)))
			frame = append(frame, field...)
		}
	}
	prefix := sha256.Sum256(frame)
	if _, err := repo.ImportItems(ctx, "many", VaultImportBatch{Items: nil, Snapshot: &prefix}); !errors.Is(err, ErrVaultImportSnapshotChanged) {
		t.Fatalf("over-quota vault accepted a truncated snapshot: %v", err)
	}
	newItem := Item{ID: "fresh", Nonce: []byte{1}, Ciphertext: []byte{2}, Version: 1, Revision: ""}
	for _, owner := range []string{"many", "large"} {
		if err := repo.Put(ctx, owner, newItem); !errors.Is(err, ErrVaultFull) {
			t.Fatalf("new record in over-quota vault %s: %v", owner, err)
		}
	}
	grow := newItem
	grow.ID, grow.Ciphertext = "record-1", []byte{2, 3, 4}
	if err := repo.Put(ctx, "many", grow); !errors.Is(err, ErrVaultFull) {
		t.Fatalf("growing a legacy vault already above the item limit: %v", err)
	}
	shrink := newItem
	shrink.ID = "record-1"
	if err := repo.Put(ctx, "many", shrink); err != nil {
		t.Fatalf("shrinking an over-quota vault via legacy upsert: %v", err)
	}
	assertVaultUsage(t, db, "many", [2]int{MaxVaultItems + 1, (MaxVaultItems+1)*3 - 1})
	execOwnerMigrationSQL(t, db, `UPDATE vault_items SET ciphertext = zeroblob(?) WHERE user_id = 'large'`, MaxVaultEncryptedBytes)
	assertVaultUsage(t, db, "large", [2]int{1, MaxVaultEncryptedBytes + 1})

	if _, err := migrations.DownTo(ctx, 10); err != nil {
		t.Fatal(err)
	}
	assertOwnerSchemaVersion(t, migrations, 10)
	assertOwnerMigrationCount(t, db, `SELECT count(*) FROM sqlite_schema WHERE name = 'vault_item_usage'`, 0)
	for _, owner := range []string{"many", "large"} {
		if err := repo.Put(ctx, owner, newItem); !errors.Is(err, ErrVaultFull) {
			t.Fatalf("downgraded guards allowed a new record in %s: %v", owner, err)
		}
	}
	if err := repo.Put(ctx, "many", shrink); err != nil {
		t.Fatalf("legacy upsert after rollback: %v", err)
	}
	assertOwnerMigrationCount(t, db, `SELECT count(*) FROM vault_items WHERE user_id = 'many' AND id = 'record-1' AND nonce = x'01' AND ciphertext = x'02'`, 1)
	if _, err := migrations.UpTo(ctx, 11); err != nil {
		t.Fatal(err)
	}
	assertVaultUsage(t, db, "many", [2]int{MaxVaultItems + 1, (MaxVaultItems+1)*3 - 1})
	assertVaultUsage(t, db, "large", [2]int{1, MaxVaultEncryptedBytes + 1})
}

func TestVaultQuotaAccountsForOwnershipChangeAndCascade(t *testing.T) {
	t.Parallel()
	repo := openRevisionRepository(t, filepath.Join(t.TempDir(), "vault.db"))
	ctx := t.Context()
	execOwnerMigrationSQL(t, repo.db, `INSERT INTO users (id, username, opaque_record, created_at, updated_at)
VALUES ('source', 'source', x'01', 'created', 'updated'), ('target', 'target', x'01', 'created', 'updated')`)
	execOwnerMigrationSQL(t, repo.db, `INSERT INTO vault_items (id, user_id, nonce, ciphertext, created_at, updated_at)
VALUES ('moving', 'source', x'01', x'0203', 'created', 'updated'),
       ('remaining', 'source', x'04', x'05', 'created', 'updated'),
       ('large', 'target', x'01', zeroblob(?), 'created', 'updated')`, MaxVaultEncryptedBytes-3)
	const move = `UPDATE vault_items SET user_id = 'target' WHERE user_id = 'source' AND id = 'moving'`
	if _, err := repo.db.ExecContext(ctx, move); !isVaultQuota(err) {
		t.Fatalf("move over target's quota: %v", err)
	}
	assertVaultUsage(t, repo.db, "source", [2]int{2, 5})
	assertVaultUsage(t, repo.db, "target", [2]int{1, MaxVaultEncryptedBytes - 2})
	execOwnerMigrationSQL(t, repo.db, `UPDATE vault_items SET ciphertext = zeroblob(?) WHERE user_id = 'target'`, MaxVaultEncryptedBytes-4)
	execOwnerMigrationSQL(t, repo.db, move)
	assertVaultUsage(t, repo.db, "source", [2]int{1, 2})
	assertVaultUsage(t, repo.db, "target", [2]int{2, MaxVaultEncryptedBytes})
	if err := repo.Delete(ctx, "target", "moving"); err != nil {
		t.Fatal(err)
	}
	assertVaultUsage(t, repo.db, "target", [2]int{1, MaxVaultEncryptedBytes - 3})
	if err := repo.DeleteUser(ctx, "target"); err != nil {
		t.Fatal(err)
	}
	assertOwnerMigrationCount(t, repo.db, `SELECT count(*) FROM vault_items WHERE user_id = 'target'`, 0)
	assertOwnerMigrationCount(t, repo.db, `SELECT count(*) FROM vault_item_usage WHERE user_id = 'target'`, 0)
	assertOwnerMigrationCount(t, repo.db, `SELECT count(*) FROM pragma_foreign_key_check`, 0)
	assertVaultUsage(t, repo.db, "source", [2]int{1, 2})
}

func TestVaultQuotaSerializesImportAndLegacyUpsert(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "vault.db")
	importer := openRevisionRepository(t, path)
	writer := openRevisionRepository(t, path)
	seedRevisionUser(t, importer)
	ctx := t.Context()
	const spare = VaultNonceSize + 16
	execOwnerMigrationSQL(t, importer.db, `INSERT INTO vault_items (id, user_id, nonce, ciphertext, created_at, updated_at)
VALUES ('large', 'user-1', x'01', zeroblob(?), 'created', 'updated'),
       ('upsert', 'user-1', x'02', x'03', 'created', 'updated')`, MaxVaultEncryptedBytes-spare-3)
	ready := make(chan struct{})
	imported := make(chan error, 1)
	updated := make(chan error, 1)
	go func() {
		<-ready
		item := Item{ID: "restored", Nonce: make([]byte, VaultNonceSize), Ciphertext: make([]byte, 16), Version: 1, Revision: ""}
		_, err := importer.ImportItems(ctx, "user-1", VaultImportBatch{Items: []Item{item}, Snapshot: nil})
		imported <- err
	}()
	go func() {
		<-ready
		item := Item{ID: "upsert", Nonce: []byte{2}, Ciphertext: make([]byte, 1+spare), Version: 1, Revision: ""}
		updated <- writer.Put(ctx, "user-1", item)
	}()
	close(ready)
	importErr, updateErr := <-imported, <-updated
	var count int
	switch {
	case importErr == nil && errors.Is(updateErr, ErrVaultFull):
		count = 3
	case updateErr == nil && errors.Is(importErr, ErrVaultFull):
		count = 2
	default:
		t.Fatalf("import = %v, upsert = %v; want one success and one ErrVaultFull", importErr, updateErr)
	}
	assertVaultUsage(t, writer.db, "user-1", [2]int{count, MaxVaultEncryptedBytes})
}

func assertVaultUsage(t *testing.T, db *sql.DB, owner string, want [2]int) {
	t.Helper()
	var usage, actual [2]int
	if err := db.QueryRowContext(t.Context(), `SELECT item_count, encrypted_bytes FROM vault_item_usage WHERE user_id = ?`, owner).
		Scan(&usage[0], &usage[1]); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRowContext(t.Context(), `SELECT count(*), coalesce(sum(octet_length(nonce) + octet_length(ciphertext)), 0) FROM vault_items WHERE user_id = ?`, owner).
		Scan(&actual[0], &actual[1]); err != nil {
		t.Fatal(err)
	}
	if usage != want || actual != want {
		t.Fatalf("%s: accounted %v, stored %v, want %v", owner, usage, actual, want)
	}
}
