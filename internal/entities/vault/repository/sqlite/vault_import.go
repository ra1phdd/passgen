package sqlite

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
)

const (
	// MaxVaultItems matches the per-owner count limit enforced by the schema.
	MaxVaultItems = 10_000
	// MaxVaultEncryptedBytes matches the per-owner nonce plus ciphertext quota.
	MaxVaultEncryptedBytes = 16 << 20
)

// VaultImportResult partitions the batch into newly inserted, identical, and conflicting rows.
type VaultImportResult struct {
	Added     int `json:"added"`
	Skipped   int `json:"skipped"`
	Conflicts int `json:"conflicts"`
}

// ErrVaultImportSnapshotChanged means the expected live vault snapshot could not be matched.
var ErrVaultImportSnapshotChanged = errors.New("vault import snapshot changed")

// VaultImportBatch contains validated encrypted items and an optional snapshot precondition.
type VaultImportBatch struct {
	Items []Item
	// Snapshot is the expected SHA-256 digest of live [id, revision] pairs, or nil to skip the check.
	Snapshot *[sha256.Size]byte
}

// ImportItems inserts a fully validated batch in one transaction without updating existing items.
// A live create receipt for a missing ID is a conflict; expired receipts do not block import.
func (r *Repository) ImportItems(ctx context.Context, userID string, batch VaultImportBatch) (VaultImportResult, error) {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return VaultImportResult{}, fmt.Errorf("begin vault import: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	// Begin with a write, not a read snapshot. SQLite serializes the whole batch with
	// other writers, including create/delete and imports through separate connections.
	if batch.Snapshot != nil {
		// Even when no rows are updated, SQLite takes the writer lock for this statement.
		if _, err := tx.ExecContext(ctx, `UPDATE vault_items SET id = id WHERE 0`); err != nil {
			return VaultImportResult{}, fmt.Errorf("reserve vault import writer: %w", err)
		}
		current, err := vaultImportSnapshot(ctx, tx, userID)
		if err != nil {
			return VaultImportResult{}, err
		}
		if current != *batch.Snapshot {
			return VaultImportResult{}, ErrVaultImportSnapshotChanged
		}
	}
	insert, err := tx.PrepareContext(ctx, `
INSERT INTO vault_items (id, user_id, nonce, ciphertext, format_version, created_at, updated_at, revision)
SELECT ?1, ?2, ?3, ?4, ?5, CURRENT_TIMESTAMP, datetime('now'), lower(hex(randomblob(16)))
WHERE NOT EXISTS (SELECT 1 FROM vault_create_intents WHERE user_id = ?2 AND item_id = ?1 AND expires_at > unixepoch())
ON CONFLICT(user_id, id) DO NOTHING`)
	if err != nil {
		return VaultImportResult{}, fmt.Errorf("prepare vault import insert: %w", err)
	}
	defer func() { _ = insert.Close() }()

	var result VaultImportResult
	for _, item := range batch.Items {
		if item.Version == 0 {
			item.Version = 1
		}
		inserted, err := insert.ExecContext(ctx, item.ID, userID, item.Nonce, item.Ciphertext, item.Version)
		if isVaultQuota(err) {
			return VaultImportResult{}, ErrVaultFull
		}
		if err != nil {
			return VaultImportResult{}, fmt.Errorf("insert imported vault item: %w", err)
		}
		added, err := inserted.RowsAffected()
		if err != nil {
			return VaultImportResult{}, fmt.Errorf("count inserted vault items: %w", err)
		}
		if added == 1 {
			result.Added++
			continue
		}
		var identical bool
		if err := tx.QueryRowContext(ctx, `
SELECT EXISTS (SELECT 1 FROM vault_items WHERE user_id = ? AND id = ? AND nonce = ? AND ciphertext = ? AND format_version = ?)`,
			userID, item.ID, item.Nonce, item.Ciphertext, item.Version).Scan(&identical); err != nil {
			return VaultImportResult{}, fmt.Errorf("classify existing vault item: %w", err)
		}
		if identical {
			result.Skipped++
		} else {
			result.Conflicts++
		}
	}
	if err := tx.Commit(); err != nil {
		return VaultImportResult{}, fmt.Errorf("commit vault import: %w", err)
	}
	return result, nil
}

// vaultImportSnapshot hashes only live metadata, ordered by UTF-8 ID bytes.
// Each ID and revision is prefixed with its byte length as a big-endian uint32.
// Query one extra row to fail closed rather than hash a truncated over-quota vault.
func vaultImportSnapshot(ctx context.Context, tx *sql.Tx, userID string) ([sha256.Size]byte, error) {
	rows, err := tx.QueryContext(ctx, `
SELECT CASE WHEN octet_length(id) <= ? THEN id END,
       CASE WHEN octet_length(revision) <= 32 THEN revision END
FROM vault_items WHERE user_id = ? ORDER BY id COLLATE BINARY LIMIT ?`, MaxVaultItemIDSize, userID, MaxVaultItems+1)
	if err != nil {
		return [sha256.Size]byte{}, fmt.Errorf("query vault import snapshot: %w", err)
	}
	defer rows.Close()
	digest := sha256.New()
	var size [4]byte
	for count := 0; rows.Next(); count++ {
		var id, revision *string
		if err := rows.Scan(&id, &revision); err != nil {
			return [sha256.Size]byte{}, fmt.Errorf("scan vault import snapshot: %w", err)
		}
		if count == MaxVaultItems || id == nil || revision == nil {
			return [sha256.Size]byte{}, ErrVaultImportSnapshotChanged
		}
		for _, field := range []string{*id, *revision} {
			binary.BigEndian.PutUint32(size[:], uint32(len(field)))
			// hash.Hash.Write never returns an error.
			_, _ = digest.Write(size[:])
			_, _ = io.WriteString(digest, field)
		}
	}
	if err := rows.Err(); err != nil {
		return [sha256.Size]byte{}, fmt.Errorf("iterate vault import snapshot: %w", err)
	}
	return [sha256.Size]byte(digest.Sum(nil)), nil
}
