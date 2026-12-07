package sqlite

import (
	"net/url"
	"path/filepath"
	"testing"
)

func TestRepositoryPreservesSQLiteSettingsAfterConnectionReplacement(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name string
		uri  bool
	}{
		{name: "path", uri: false},
		{name: "existing SQLite URI options", uri: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			path := filepath.Join(t.TempDir(), "vault.db")
			if tc.uri {
				var uri url.URL
				uri.Scheme, uri.Path, uri.RawQuery = "file", path, "mode=rwc&_fk=0&_timeout=15"
				path = uri.String()
			}
			repo, err := Open(path)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				if err := repo.Close(); err != nil {
					t.Error(err)
				}
			})

			user := User{ID: "fixture", Username: "fixture", Role: "user", Status: "active", OpaqueRecord: []byte("fixture"), CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}
			if err := repo.CreateUser(ctx, user); err != nil {
				t.Fatal(err)
			}
			if err := repo.Put(ctx, user.ID, Item{ID: "item-fixture", Nonce: []byte("nonce"), Ciphertext: []byte("encrypted"), Version: 1, Revision: ""}); err != nil {
				t.Fatal(err)
			}

			// Close the only idle connection without changing the configured database.
			repo.db.SetMaxIdleConns(0)
			repo.db.SetMaxIdleConns(1)
			var foreignKeys, busyTimeout int
			var journalMode string
			if err := repo.db.QueryRowContext(ctx, `SELECT (SELECT foreign_keys FROM pragma_foreign_keys), (SELECT timeout FROM pragma_busy_timeout), (SELECT journal_mode FROM pragma_journal_mode)`).Scan(&foreignKeys, &busyTimeout, &journalMode); err != nil {
				t.Fatal(err)
			}
			if foreignKeys != 1 || busyTimeout != 5000 || journalMode != "wal" {
				t.Errorf("replacement connection settings = FK %d, timeout %d, journal %s; want 1, 5000, wal", foreignKeys, busyTimeout, journalMode)
			}
			if err := repo.DeleteUser(ctx, user.ID); err != nil {
				t.Fatal(err)
			}
			items, err := repo.List(ctx, user.ID)
			if err != nil || len(items) != 0 {
				t.Fatalf("List after deletion returned %d items and %v; want none", len(items), err)
			}
		})
	}
}
