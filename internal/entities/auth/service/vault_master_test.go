package service

import (
	"crypto/sha256"
	"errors"
	"testing"
	"time"

	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

func TestExpiredVaultImportGrantIsNotConsumed(t *testing.T) {
	t.Parallel()
	svc := newTestService(t, newTestRepository(t), testRegistrationConfig())
	now := time.Now()
	var user sqlite.User
	user.ID, user.Status, user.OpaqueRecord = "test-account", "active", []byte("fixture record")
	var session sqlite.Session
	session.ID, session.UserID = "test-session", user.ID
	ctx := WithVerifiedSession(t.Context(), user, session)
	grant, err := NewToken()
	if err != nil {
		t.Fatal(err)
	}
	var attempt vaultMasterAttempt
	attempt.sessionID, attempt.record, attempt.expiresAt = session.ID, sha256.Sum256(user.OpaqueRecord), now.Add(time.Minute)
	attempt.grantHash, attempt.grantUntil = grant.Hash, now
	svc.vaultMasterAttempts[user.ID] = attempt
	if err := svc.ConsumeVaultImportGrant(ctx, grant.Value); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("expired grant consumption: %v, want unauthorized", err)
	}
}
