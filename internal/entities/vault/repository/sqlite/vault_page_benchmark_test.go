package sqlite

import (
	"path/filepath"
	"strconv"
	"testing"
)

// BenchmarkVaultPage measures the SQLite adapter only, not HTTP or browser latency.
func BenchmarkVaultPage(b *testing.B) {
	for _, tc := range []struct {
		name  string
		count int
		bytes int
	}{
		{name: "ordinary_100x256B", count: 100, bytes: 256},
		{name: "many_10000x256B", count: 10_000, bytes: 256},
		{name: "large_4000x4096B", count: 4_000, bytes: 4_096},
	} {
		b.Run(tc.name, func(b *testing.B) {
			ctx := b.Context()
			repo, err := Open(filepath.Join(b.TempDir(), "vault.db"))
			if err != nil {
				b.Fatal(err)
			}
			b.Cleanup(func() {
				if err := repo.Close(); err != nil {
					b.Error(err)
				}
			})
			if err := repo.CreateUser(ctx, User{ID: "fixture", Username: "fixture", Role: "user", Status: "active", OpaqueRecord: []byte("fixture"), CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}); err != nil {
				b.Fatal(err)
			}
			// Seed structurally valid blobs in a local snapshot without timing the writes or quota check.
			if _, err := repo.db.ExecContext(ctx, `DROP TRIGGER vault_item_quota; DROP TRIGGER vault_item_bytes_insert`); err != nil {
				b.Fatal(err)
			}
			if _, err := repo.db.ExecContext(ctx, `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n < ?)
INSERT INTO vault_items (id,user_id,nonce,ciphertext,created_at,updated_at,revision)
SELECT 'fixture-' || n, 'fixture', zeroblob(12), zeroblob(?), CURRENT_TIMESTAMP, datetime('now'), lower(hex(randomblob(16))) FROM seq`, tc.count, tc.bytes); err != nil {
				b.Fatal(err)
			}
			for _, offset := range []int{0, tc.count - MaxVaultPageSize} {
				b.Run("after_"+strconv.Itoa(offset), func(b *testing.B) {
					q := VaultPageQuery{After: int64(offset), Limit: MaxVaultPageSize, Legacy: false}
					b.ReportAllocs()
					for b.Loop() {
						page, err := repo.ListPage(ctx, "fixture", q)
						if err != nil || len(page.Items) != MaxVaultPageSize {
							b.Fatalf("page size = %d, err = %v", len(page.Items), err)
						}
					}
				})
			}
		})
	}
}
