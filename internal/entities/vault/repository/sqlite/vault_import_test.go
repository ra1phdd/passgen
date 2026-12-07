package sqlite

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	sqlite3 "modernc.org/sqlite"
	sqlitelib "modernc.org/sqlite/lib"
)

func TestVaultImportSnapshotUsesLiveOwnerMetadataInUTF8ByteOrder(t *testing.T) {
	t.Parallel()
	repo := openRevisionRepository(t, filepath.Join(t.TempDir(), "vault.db"))
	seedRevisionUser(t, repo)
	other := User{ID: "user-2", Username: "second", Role: "user", Status: "active", OpaqueRecord: []byte("fixture"), CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}
	if err := repo.CreateUser(t.Context(), other); err != nil {
		t.Fatal(err)
	}
	if _, err := repo.db.ExecContext(t.Context(), `
INSERT INTO vault_items (user_id, id, revision, nonce, ciphertext, created_at, updated_at) VALUES
('user-1', ?, '', zeroblob(12), zeroblob(16), CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('user-1', ?, 'р', zeroblob(12), zeroblob(16), CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('user-2', 'A', 'foreign', zeroblob(12), zeroblob(16), CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('user-1', 'A', '1', zeroblob(12), zeroblob(16), CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`, "\U00010000", "\uE000"); err != nil {
		t.Fatal(err)
	}
	deleted := Item{ID: "deleted", Nonce: make([]byte, VaultNonceSize), Ciphertext: make([]byte, 16), Version: 1, Revision: ""}
	if _, _, err := repo.CreateItem(t.Context(), "user-1", deleted); err != nil {
		t.Fatal(err)
	}
	if err := repo.Delete(t.Context(), "user-1", deleted.ID); err != nil {
		t.Fatal(err)
	}
	// SHA-256 of length-prefixed UTF-8 fields from [A,1], [U+E000,р], [U+10000,""]
	// in that order. In UTF-16 code unit order the two non-ASCII IDs are reversed.
	raw, err := base64.RawURLEncoding.DecodeString("TiUrHpE1qPPdYw33nTCLRHXoCYzYMm70Bbszyu6rroo")
	if err != nil {
		t.Fatal(err)
	}
	expected := [sha256.Size]byte(raw)
	if got, err := repo.ImportItems(t.Context(), "user-1", VaultImportBatch{Items: []Item{deleted}, Snapshot: &expected}); err != nil || got != (VaultImportResult{Added: 0, Skipped: 0, Conflicts: 1}) {
		t.Fatalf("matching snapshot must ignore the tombstone while the insert still respects it: %+v, %v", got, err)
	}
}

func TestVaultImportSnapshotAcquiresWriterBeforeReading(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "vault.db")
	writer := openRevisionRepository(t, path)
	importer := openRevisionRepository(t, path)
	seedRevisionUser(t, writer)
	ctx := t.Context()
	// Make lock contention observable without sleeping: a WAL reader would still
	// see the old (empty) snapshot while the separate writer is uncommitted.
	if _, err := importer.db.ExecContext(ctx, `PRAGMA busy_timeout = 0`); err != nil {
		t.Fatal(err)
	}
	tx, err := writer.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `
INSERT INTO vault_items (user_id, id, revision, nonce, ciphertext, created_at, updated_at)
VALUES ('user-1', 'new', 'fixture', zeroblob(12), zeroblob(16), CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`); err != nil {
		t.Fatal(err)
	}
	empty := sha256.Sum256(nil)
	batch := VaultImportBatch{Items: nil, Snapshot: &empty}
	_, err = importer.ImportItems(ctx, "user-1", batch)
	var lockError *sqlite3.Error
	if !errors.As(err, &lockError) || lockError.Code() != sqlitelib.SQLITE_BUSY {
		t.Fatalf("expected the guard to contend for the SQLite writer lock: %v", err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	var noChanges VaultImportResult
	if got, err := importer.ImportItems(ctx, "user-1", batch); !errors.Is(err, ErrVaultImportSnapshotChanged) || got != noChanges {
		t.Fatalf("guard did not see the committed insert: %+v, %v", got, err)
	}
}

func TestVaultImportsWithSameSnapshotSerializeAcrossConnections(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "vault.db")
	first := openRevisionRepository(t, path)
	second := openRevisionRepository(t, path)
	seedRevisionUser(t, first)
	empty := sha256.Sum256(nil)
	start := make(chan struct{})
	type outcome struct {
		id     string
		result VaultImportResult
		err    error
	}
	outcomes := make(chan outcome, 2)
	ids := [2]string{"first", "second"}
	for i, repo := range [2]*Repository{first, second} {
		go func() {
			<-start
			item := Item{ID: ids[i], Nonce: make([]byte, VaultNonceSize), Ciphertext: make([]byte, 16), Version: 1, Revision: ""}
			result, err := repo.ImportItems(t.Context(), "user-1", VaultImportBatch{Items: []Item{item}, Snapshot: &empty})
			outcomes <- outcome{id: item.ID, result: result, err: err}
		}()
	}
	close(start)
	winner, loser := <-outcomes, <-outcomes
	if winner.err != nil {
		winner, loser = loser, winner
	}
	var noChanges VaultImportResult
	if winner.err != nil || winner.result != (VaultImportResult{Added: 1, Skipped: 0, Conflicts: 0}) ||
		!errors.Is(loser.err, ErrVaultImportSnapshotChanged) || loser.result != noChanges {
		t.Fatalf("concurrent imports: winner %+v; loser %+v", winner, loser)
	}
	if stored, err := second.List(t.Context(), "user-1"); err != nil || len(stored) != 1 || stored[0].ID != winner.id {
		t.Fatalf("winner not persisted alone: %v, %v", stored, err)
	}
}

func TestVaultImportSnapshotRejectsOversizedLegacyMetadata(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ name, id, revision string }{
		{"id", strings.Repeat("a", MaxVaultItemIDSize+1), "fixture"},
		{"revision", "legacy", strings.Repeat("a", 33)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			repo := openRevisionRepository(t, filepath.Join(t.TempDir(), "vault.db"))
			seedRevisionUser(t, repo)
			ctx := t.Context()
			if _, err := repo.db.ExecContext(ctx, `
INSERT INTO vault_items (user_id, id, revision, nonce, ciphertext, created_at, updated_at)
VALUES ('user-1', ?, ?, zeroblob(12), zeroblob(16), CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`, tc.id, tc.revision); err != nil {
				t.Fatal(err)
			}
			empty := sha256.Sum256(nil)
			if _, err := repo.ImportItems(ctx, "user-1", VaultImportBatch{Items: nil, Snapshot: &empty}); !errors.Is(err, ErrVaultImportSnapshotChanged) {
				t.Fatalf("oversized metadata did not prevent an incomplete snapshot: %v", err)
			}
		})
	}
}

func TestVaultImportDoesNotResurrectLiveCreateTombstone(t *testing.T) {
	t.Parallel()
	repo := openRevisionRepository(t, filepath.Join(t.TempDir(), "vault.db"))
	seedRevisionUser(t, repo)
	item := Item{ID: "deleted", Nonce: make([]byte, VaultNonceSize), Ciphertext: make([]byte, 16), Version: 1, Revision: ""}
	old, _, err := repo.CreateItem(t.Context(), "user-1", item)
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.Delete(t.Context(), "user-1", item.ID); err != nil {
		t.Fatal(err)
	}
	batch := VaultImportBatch{Items: []Item{item}, Snapshot: nil}
	if got, err := repo.ImportItems(t.Context(), "user-1", batch); err != nil || got != (VaultImportResult{Added: 0, Skipped: 0, Conflicts: 1}) {
		t.Fatalf("live tombstone: %+v, %v", got, err)
	}
	if stored, err := repo.List(t.Context(), "user-1"); err != nil || len(stored) != 0 {
		t.Fatalf("live tombstone resurrected a row: %d, %v", len(stored), err)
	}
	if _, err := repo.db.ExecContext(t.Context(), `UPDATE vault_create_intents SET expires_at = unixepoch() WHERE user_id = 'user-1' AND item_id = ?`, item.ID); err != nil {
		t.Fatal(err)
	}
	if got, err := repo.ImportItems(t.Context(), "user-1", batch); err != nil || got != (VaultImportResult{Added: 1, Skipped: 0, Conflicts: 0}) {
		t.Fatalf("expired tombstone: %+v, %v", got, err)
	}
	stored, err := repo.List(t.Context(), "user-1")
	if err != nil || len(stored) != 1 || stored[0].Revision == "" || stored[0].Revision == old {
		t.Fatalf("import did not create a fresh revision: %v, %v", stored, err)
	}
}

func TestVaultImportByteQuotaRollback(t *testing.T) {
	t.Parallel()
	repo := openRevisionRepository(t, filepath.Join(t.TempDir(), "vault.db"))
	seedRevisionUser(t, repo)
	// Seed a legacy oversized row to leave less room than two valid items.
	const remaining = VaultNonceSize + 16
	if _, err := repo.db.ExecContext(t.Context(), `
INSERT INTO vault_items (id, user_id, nonce, ciphertext, created_at, updated_at) VALUES
('existing', 'user-1', zeroblob(?1), zeroblob(?2), CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
		VaultNonceSize, MaxVaultEncryptedBytes-VaultNonceSize-remaining); err != nil {
		t.Fatal(err)
	}
	first := Item{ID: "first", Nonce: make([]byte, VaultNonceSize), Ciphertext: make([]byte, 16), Version: 1, Revision: ""}
	second := first
	second.ID = "second"
	got, err := repo.ImportItems(t.Context(), "user-1", VaultImportBatch{Items: []Item{first, second}, Snapshot: nil})
	if !errors.Is(err, ErrVaultFull) || got != (VaultImportResult{Added: 0, Skipped: 0, Conflicts: 0}) {
		t.Fatalf("over-quota import: %+v, %v", got, err)
	}
	var count int
	if err := repo.db.QueryRowContext(t.Context(), `SELECT count(*) FROM vault_items WHERE user_id = 'user-1'`).Scan(&count); err != nil || count != 1 {
		t.Fatalf("over-quota import committed partial batch: %d, %v", count, err)
	}
	batch := VaultImportBatch{Items: []Item{first}, Snapshot: nil}
	if got, err := repo.ImportItems(t.Context(), "user-1", batch); err != nil || got != (VaultImportResult{Added: 1, Skipped: 0, Conflicts: 0}) {
		t.Fatalf("exact quota: %+v, %v", got, err)
	}
	if got, err := repo.ImportItems(t.Context(), "user-1", batch); err != nil || got != (VaultImportResult{Added: 0, Skipped: 1, Conflicts: 0}) {
		t.Fatalf("exact retry at quota: %+v, %v", got, err)
	}
}

func TestVaultImportsClassifyCommittedRowsAcrossConnections(t *testing.T) {
	t.Parallel()
	item := Item{ID: "same-id", Nonce: make([]byte, VaultNonceSize), Ciphertext: make([]byte, 16), Version: 1, Revision: ""}
	changed := item
	changed.Ciphertext = bytes.Repeat([]byte{1}, len(item.Ciphertext))
	for _, tc := range []struct {
		name  string
		rows  [2]Item
		loser VaultImportResult
	}{
		{"identical", [2]Item{item, item}, VaultImportResult{Added: 0, Skipped: 1, Conflicts: 0}},
		{"different", [2]Item{item, changed}, VaultImportResult{Added: 0, Skipped: 0, Conflicts: 1}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			path := filepath.Join(t.TempDir(), "vault.db")
			first := openRevisionRepository(t, path)
			second := openRevisionRepository(t, path)
			seedRevisionUser(t, first)
			start := make(chan struct{})
			type outcome struct {
				result VaultImportResult
				item   Item
				err    error
			}
			outcomes := make(chan outcome, 2)
			for i, repo := range [2]*Repository{first, second} {
				go func() {
					<-start
					result, err := repo.ImportItems(t.Context(), "user-1", VaultImportBatch{Items: []Item{tc.rows[i]}, Snapshot: nil})
					outcomes <- outcome{result, tc.rows[i], err}
				}()
			}
			close(start)
			winner, loser := <-outcomes, <-outcomes
			if loser.result.Added == 1 {
				winner, loser = loser, winner
			}
			if winner.err != nil || loser.err != nil || winner.result != (VaultImportResult{Added: 1, Skipped: 0, Conflicts: 0}) || loser.result != tc.loser {
				t.Fatalf("concurrent imports: %+v (%v), %+v (%v)", winner.result, winner.err, loser.result, loser.err)
			}
			stored, err := second.List(t.Context(), "user-1")
			if err != nil || len(stored) != 1 || !bytes.Equal(stored[0].Ciphertext, winner.item.Ciphertext) {
				t.Fatalf("persisted import doesn't match winner: %v, %v", stored, err)
			}
		})
	}
}

func TestVaultImportScopesIDsToOwner(t *testing.T) {
	t.Parallel()
	repo := openRevisionRepository(t, filepath.Join(t.TempDir(), "vault.db"))
	seedRevisionUser(t, repo)
	other := User{ID: "user-2", Username: "second", Role: "user", Status: "active", OpaqueRecord: []byte("fixture"), CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}
	if err := repo.CreateUser(t.Context(), other); err != nil {
		t.Fatal(err)
	}
	row := Item{ID: "shared-id", Nonce: make([]byte, VaultNonceSize), Ciphertext: make([]byte, 16), Version: 1, Revision: ""}
	if _, _, err := repo.CreateItem(t.Context(), "user-1", row); err != nil {
		t.Fatal(err)
	}
	row.Ciphertext = bytes.Repeat([]byte{1}, len(row.Ciphertext))
	if got, err := repo.ImportItems(t.Context(), other.ID, VaultImportBatch{Items: []Item{row}, Snapshot: nil}); err != nil || got != (VaultImportResult{Added: 1, Skipped: 0, Conflicts: 0}) {
		t.Fatalf("same ID in another vault: %+v, %v", got, err)
	}
	old, err := repo.List(t.Context(), "user-1")
	if err != nil || len(old) != 1 || !bytes.Equal(old[0].Ciphertext, make([]byte, 16)) {
		t.Fatalf("other vault was changed: %d, %v", len(old), err)
	}
}
