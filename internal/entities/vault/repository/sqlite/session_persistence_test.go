package sqlite

import (
	"path/filepath"
	"testing"
	"time"
)

//nolint:tparallel // The same on-disk fixture must be opened and closed in order.
func TestSessionRevocationPersistsAcrossDatabaseReopen(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "vault.db")
	open := func(t *testing.T) *Repository {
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
	user := User{ID: "operator", Username: "operator", Role: "admin", Status: "active", OpaqueRecord: []byte("fixture"), CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}
	now := time.Now()
	session := Session{ID: "fixture-id", UserID: user.ID, TokenHash: []byte("fixture-token-hash"), CSRFHash: []byte("fixture-csrf-hash"), CreatedAt: now, LastSeenAt: now, ExpiresAt: now.Add(time.Hour), MFAVerified: false}
	if !t.Run("create session", func(t *testing.T) {
		repo := open(t)
		if err := repo.CreateUser(ctx, user); err != nil {
			t.Fatal(err)
		}
		if err := repo.CreateSession(ctx, session); err != nil {
			t.Fatal(err)
		}
	}) {
		return
	}
	if !t.Run("reopen and revoke", func(t *testing.T) {
		repo := open(t)
		if found, err := repo.FindSession(ctx, session.TokenHash); err != nil || found.ID != session.ID {
			t.Fatalf("session should survive a database reopen: ID = %q, err = %v", found.ID, err)
		}
		if err := repo.RevokeSession(ctx, session.ID); err != nil {
			t.Fatal(err)
		}
	}) {
		return
	}
	t.Run("reopen after revoke", func(t *testing.T) {
		if _, err := open(t).FindSession(ctx, session.TokenHash); err == nil {
			t.Fatal("revoked session was still readable after reopening the database")
		}
	})
}
