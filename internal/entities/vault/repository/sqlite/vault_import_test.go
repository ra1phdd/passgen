package sqlite

import (
	"bytes"
	"errors"
	"path/filepath"
	"testing"
)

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
	if got, err := repo.ImportItems(t.Context(), "user-1", []Item{item}); err != nil || got != (VaultImportResult{Added: 0, Skipped: 0, Conflicts: 1}) {
		t.Fatalf("live tombstone: %+v, %v", got, err)
	}
	if stored, err := repo.List(t.Context(), "user-1"); err != nil || len(stored) != 0 {
		t.Fatalf("live tombstone resurrected a row: %d, %v", len(stored), err)
	}
	if _, err := repo.db.ExecContext(t.Context(), `UPDATE vault_create_intents SET expires_at = unixepoch() WHERE user_id = 'user-1' AND item_id = ?`, item.ID); err != nil {
		t.Fatal(err)
	}
	if got, err := repo.ImportItems(t.Context(), "user-1", []Item{item}); err != nil || got != (VaultImportResult{Added: 1, Skipped: 0, Conflicts: 0}) {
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
	got, err := repo.ImportItems(t.Context(), "user-1", []Item{first, second})
	if !errors.Is(err, ErrVaultFull) || got != (VaultImportResult{Added: 0, Skipped: 0, Conflicts: 0}) {
		t.Fatalf("over-quota import: %+v, %v", got, err)
	}
	var count int
	if err := repo.db.QueryRowContext(t.Context(), `SELECT count(*) FROM vault_items WHERE user_id = 'user-1'`).Scan(&count); err != nil || count != 1 {
		t.Fatalf("over-quota import committed partial batch: %d, %v", count, err)
	}
	if got, err := repo.ImportItems(t.Context(), "user-1", []Item{first}); err != nil || got != (VaultImportResult{Added: 1, Skipped: 0, Conflicts: 0}) {
		t.Fatalf("exact quota: %+v, %v", got, err)
	}
	if got, err := repo.ImportItems(t.Context(), "user-1", []Item{first}); err != nil || got != (VaultImportResult{Added: 0, Skipped: 1, Conflicts: 0}) {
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
					result, err := repo.ImportItems(t.Context(), "user-1", []Item{tc.rows[i]})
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
	if got, err := repo.ImportItems(t.Context(), other.ID, []Item{row}); err != nil || got != (VaultImportResult{Added: 1, Skipped: 0, Conflicts: 0}) {
		t.Fatalf("same ID in another vault: %+v, %v", got, err)
	}
	old, err := repo.List(t.Context(), "user-1")
	if err != nil || len(old) != 1 || !bytes.Equal(old[0].Ciphertext, make([]byte, 16)) {
		t.Fatalf("other vault was changed: %d, %v", len(old), err)
	}
}
