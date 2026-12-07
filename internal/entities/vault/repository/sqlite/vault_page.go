package sqlite

import (
	"context"
	"errors"
	"fmt"
)

const (
	// MaxVaultItemIDSize is the byte limit for new IDs and for ID projection.
	MaxVaultItemIDSize = 128
	// VaultNonceSize is the nonce length used by the browser's AES-GCM format.
	VaultNonceSize = 12
	// MaxVaultCiphertextSize is the decoded ciphertext limit per record.
	MaxVaultCiphertextSize = 4 << 10
	// MaxSavedVaultCiphertextSize includes the overhead of a saved password after import.
	MaxSavedVaultCiphertextSize = 5 << 10
	// MaxVaultPageSize limits the number of records in a paginated response.
	MaxVaultPageSize = 64
	// MaxVaultLegacySize bounds a compatibility response without pagination.
	MaxVaultLegacySize = 256
)

// IsSavedVaultItemID reports whether the ID uses the archive-scoped saved-record namespace.
func IsSavedVaultItemID(id string) bool {
	const prefix = "saved-"
	if len(id) != len(prefix)+43 || id[:len(prefix)] != prefix {
		return false
	}
	for _, ch := range id[len(prefix):] {
		if (ch < 'A' || ch > 'Z') && (ch < 'a' || ch > 'z') && (ch < '0' || ch > '9') && ch != '-' && ch != '_' {
			return false
		}
	}
	return true
}

// VaultPageQuery selects a bounded window. Legacy requests keep their ID order.
type VaultPageQuery struct {
	After  int64
	Limit  int
	Legacy bool
}

// VaultPage contains readable-size records without changing the stored rows.
type VaultPage struct {
	Items      []Item
	NextCursor int64
	Unreadable int
}

// ListPage projects bounded fields before transferring blobs from SQLite to Go.
func (r *Repository) ListPage(ctx context.Context, userID string, query VaultPageQuery) (VaultPage, error) {
	maxSize := MaxVaultPageSize
	order := `WHERE user_id = ? AND rowid > ? ORDER BY rowid LIMIT ?`
	if query.Legacy {
		maxSize = MaxVaultLegacySize
		order = `WHERE user_id = ? AND rowid > ? ORDER BY id LIMIT ?`
	}
	if query.Limit < 1 || query.Limit > maxSize || query.After < 0 || (query.Legacy && query.After != 0) {
		return VaultPage{}, errors.New("invalid vault page bounds")
	}
	rows, err := r.db.QueryContext(ctx, `SELECT rowid, CASE WHEN octet_length(id) <= ? THEN id END,
  CASE WHEN octet_length(nonce) <= ? THEN nonce END,
  CASE WHEN octet_length(ciphertext) <= CASE
    WHEN length(id) = 49 AND substr(id, 1, 6) = 'saved-' AND substr(id, 7) NOT GLOB '*[^A-Za-z0-9_-]*' THEN ? ELSE ? END
    THEN ciphertext END,
  format_version, CASE WHEN octet_length(revision) <= 32 THEN revision END
  FROM vault_items `+order, MaxVaultItemIDSize, VaultNonceSize, MaxSavedVaultCiphertextSize, MaxVaultCiphertextSize, userID, query.After, query.Limit+1)
	if err != nil {
		return VaultPage{}, fmt.Errorf("query vault page: %w", err)
	}
	defer rows.Close()
	page := VaultPage{Items: make([]Item, 0, query.Limit), NextCursor: 0, Unreadable: 0}
	var cursor int64
	for read := 0; rows.Next(); read++ {
		if read == query.Limit {
			page.NextCursor = cursor
			break
		}
		var item Item
		var id, revision *string
		if err := rows.Scan(&cursor, &id, &item.Nonce, &item.Ciphertext, &item.Version, &revision); err != nil {
			return VaultPage{}, fmt.Errorf("scan vault page: %w", err)
		}
		if id == nil || revision == nil || item.Nonce == nil || item.Ciphertext == nil {
			page.Unreadable++
			continue
		}
		item.ID = *id
		item.Revision = *revision
		page.Items = append(page.Items, item)
	}
	if err := rows.Err(); err != nil {
		return VaultPage{}, fmt.Errorf("iterate vault page: %w", err)
	}
	return page, nil
}
