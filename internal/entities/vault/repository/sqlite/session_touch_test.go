package sqlite

import (
	"database/sql"
	"errors"
	"testing"
	"time"
)

func TestTouchSessionMaintainsLatestActivityAndRejectsRevokedSession(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	repo := newTestRepository(t)
	user := User{ID: "operator", Username: "operator", Role: "admin", Status: "active", OpaqueRecord: []byte("fixture"), CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}
	if err := repo.CreateUser(ctx, user); err != nil {
		t.Fatal(err)
	}
	start := time.Date(2026, time.January, 1, 0, 0, 0, 0, time.UTC)
	session := Session{ID: "fixture-id", UserID: user.ID, TokenHash: []byte("fixture-token-hash"), CSRFHash: []byte("fixture-csrf-hash"), CreatedAt: start, LastSeenAt: start, ExpiresAt: start.Add(time.Hour), MFAVerified: false}
	if err := repo.CreateSession(ctx, session); err != nil {
		t.Fatal(err)
	}

	latest := start.Add(time.Nanosecond)
	if err := repo.TouchSession(ctx, session.ID, latest); err != nil {
		t.Fatal(err)
	}
	if err := repo.TouchSession(ctx, session.ID, start); err != nil {
		t.Fatal(err)
	}
	found, err := repo.FindSession(ctx, session.TokenHash)
	if err != nil || !found.LastSeenAt.Equal(latest) {
		t.Errorf("LastSeenAt = %s, err = %v; want %s", found.LastSeenAt, err, latest)
	}

	if err := repo.RevokeSession(ctx, session.ID); err != nil {
		t.Fatal(err)
	}
	if err := repo.TouchSession(ctx, session.ID, latest); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("TouchSession after revoke = %v; want sql.ErrNoRows", err)
	}
}
