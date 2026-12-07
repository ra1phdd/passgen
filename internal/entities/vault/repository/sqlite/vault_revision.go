package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	sqlite3 "modernc.org/sqlite"
	sqlitelib "modernc.org/sqlite/lib"
)

// ErrVaultRevisionConflict means a record no longer matches the expected revision.
var ErrVaultRevisionConflict = errors.New("vault record no longer matches the expected revision")

// ErrVaultCreateConflict means the ID cannot be created or retried with this payload.
var ErrVaultCreateConflict = errors.New("vault item id cannot be created")

// CreateItem inserts a new item or acknowledges an exact retry of its initial write.
// Its receipt survives item deletion during the retry window and contains no encrypted payload.
func (r *Repository) CreateItem(ctx context.Context, userID string, item Item) (revision string, created bool, err error) {
	if item.Version == 0 {
		item.Version = 1
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return "", false, fmt.Errorf("begin vault item creation: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	// Prune before claiming so expiry frees capacity atomically across repository handles.
	if _, err := tx.ExecContext(ctx, `DELETE FROM vault_create_intents WHERE user_id = ? AND expires_at <= unixepoch()`, userID); err != nil {
		return "", false, fmt.Errorf("prune expired vault create intents: %w", err)
	}
	err = tx.QueryRowContext(ctx, `
INSERT INTO vault_create_intents (user_id, item_id, revision)
SELECT ?, ?, lower(hex(randomblob(16))) WHERE NOT EXISTS (SELECT 1 FROM vault_items WHERE user_id = ? AND id = ?)
ON CONFLICT(user_id, item_id) DO NOTHING
RETURNING revision`, userID, item.ID, userID, item.ID).Scan(&revision)
	if errors.Is(err, sql.ErrNoRows) {
		err = tx.QueryRowContext(ctx, `
SELECT i.revision FROM vault_items i JOIN vault_create_intents c
ON i.user_id = c.user_id AND i.id = c.item_id AND i.revision = c.revision
WHERE i.user_id = ? AND i.id = ? AND i.nonce = ? AND i.ciphertext = ? AND i.format_version = ?`,
			userID, item.ID, item.Nonce, item.Ciphertext, item.Version).Scan(&revision)
		if errors.Is(err, sql.ErrNoRows) {
			return "", false, ErrVaultCreateConflict
		}
		if err != nil {
			return "", false, fmt.Errorf("verify vault create retry: %w", err)
		}
		return revision, false, nil
	}
	if isVaultQuota(err) {
		return "", false, ErrVaultFull
	}
	if err != nil {
		return "", false, fmt.Errorf("claim vault create intent: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
INSERT INTO vault_items (id, user_id, nonce, ciphertext, format_version, created_at, updated_at, revision)
VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, datetime('now'), ?)`, item.ID, userID, item.Nonce, item.Ciphertext, item.Version, revision); err != nil {
		if isVaultQuota(err) {
			return "", false, ErrVaultFull
		}
		return "", false, fmt.Errorf("create vault item: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return "", false, fmt.Errorf("commit vault item creation: %w", err)
	}
	return revision, true, nil
}

// UpdateItem replaces ciphertext only when the owner's current revision matches.
// A new token for each write prevents a stale edit from matching a re-created ID.
func (r *Repository) UpdateItem(ctx context.Context, userID string, item Item) (string, error) {
	if item.Version == 0 {
		item.Version = 1
	}
	var revision string
	err := r.db.QueryRowContext(ctx, `
UPDATE vault_items
SET nonce = ?, ciphertext = ?, format_version = ?, updated_at = datetime('now'), revision = lower(hex(randomblob(16)))
WHERE user_id = ? AND id = ? AND revision = ?
RETURNING revision`, item.Nonce, item.Ciphertext, item.Version, userID, item.ID, item.Revision).Scan(&revision)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrVaultRevisionConflict
	}
	if isVaultQuota(err) {
		return "", ErrVaultFull
	}
	if err != nil {
		return "", fmt.Errorf("update vault item: %w", err)
	}
	return revision, nil
}

func isVaultQuota(err error) bool {
	var sqliteErr *sqlite3.Error
	return errors.As(err, &sqliteErr) && sqliteErr.Code() == sqlitelib.SQLITE_CONSTRAINT_TRIGGER && strings.Contains(sqliteErr.Error(), ": vault_item_quota (")
}
