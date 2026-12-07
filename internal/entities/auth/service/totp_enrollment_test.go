package service

import (
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

func testEnrollmentIssue(session sqlite.Session) sqlite.SessionIssue {
	return sqlite.SessionIssue{Session: session, Authenticator: nil, TOTPStep: 0, RecoveryHash: nil, Idle: time.Minute, Limit: maxSessionsPerUser}
}

func TestEnrollmentConcurrentCommitDoesNotAllowStaleSetup(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "enrollment.sqlite3")
	open := func() *sqlite.Repository {
		t.Helper()
		repo, err := sqlite.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = repo.Close() })
		return repo
	}
	primary, other := open(), open()
	user := sqlite.User{ID: "u1", Username: "admin", Role: "admin", Status: "active", OpaqueRecord: []byte("fixture"), CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}
	if err := primary.CreateUser(ctx, user); err != nil {
		t.Fatal(err)
	}
	_, original, err := newSessionCredentials(sessionParams{UserID: user.ID, TTL: time.Hour, MFAVerified: false})
	if err != nil {
		t.Fatal(err)
	}
	if err := primary.CreateSession(ctx, original); err != nil {
		t.Fatal(err)
	}
	key := sqlite.TOTPEnrollmentKey{UserID: user.ID, SessionID: original.ID, ID: "fixture-attempt"}
	pending := sqlite.TOTPEnrollment{Key: key, EncryptedSecret: []byte("ciphertext-fixture"), BackupHashes: [][]byte{HashToken("fixture-code")}, ExpiresAt: time.Now().Add(time.Minute)}
	if err := primary.SaveTOTPEnrollment(ctx, pending); err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	results := make(chan error, 2)
	for _, repo := range []*sqlite.Repository{primary, other} {
		_, replacement, err := newSessionCredentials(sessionParams{UserID: user.ID, TTL: time.Hour, MFAVerified: true})
		if err != nil {
			t.Fatal(err)
		}
		go func() {
			<-start
			results <- repo.ActivateTOTPEnrollment(ctx, key, testEnrollmentIssue(replacement))
		}()
	}
	close(start)
	succeeded := 0
	for range 2 {
		err := <-results
		if err == nil {
			succeeded++
		} else if !errors.Is(err, sqlite.ErrTOTPEnrollmentChanged) {
			t.Fatalf("concurrent activation returned unexpected error: %v", err)
		}
	}
	if succeeded != 1 {
		t.Fatalf("successful activations = %d, want 1", succeeded)
	}
	pending.Key.ID = "stale-attempt"
	if err := other.SaveTOTPEnrollment(ctx, pending); !errors.Is(err, sqlite.ErrTOTPEnrollmentChanged) {
		t.Fatalf("stale setup result = %v, want conflict", err)
	}
	current, err := other.FindUserByID(ctx, user.ID)
	if err != nil || !current.TOTPEnabled || string(current.TOTPSecret) != string(pending.EncryptedSecret) {
		t.Fatalf("confirmed credential did not survive stale setup, lookup error = %v", err)
	}
}

func TestEnrollmentFailurePreservesPendingAttemptAndSession(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	repo := newTestRepository(t)
	user := sqlite.User{ID: "u1", Username: "admin", Role: "admin", Status: "active", OpaqueRecord: []byte("fixture"), CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}
	if err := repo.CreateUser(ctx, user); err != nil {
		t.Fatal(err)
	}
	_, original, err := newSessionCredentials(sessionParams{UserID: user.ID, TTL: time.Hour, MFAVerified: false})
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.CreateSession(ctx, original); err != nil {
		t.Fatal(err)
	}
	key := sqlite.TOTPEnrollmentKey{UserID: user.ID, SessionID: original.ID, ID: "fixture-attempt"}
	pending := sqlite.TOTPEnrollment{Key: key, EncryptedSecret: []byte("ciphertext-fixture"), BackupHashes: [][]byte{HashToken("fixture-code")}, ExpiresAt: time.Now().Add(time.Minute)}
	if err := repo.SaveTOTPEnrollment(ctx, pending); err != nil {
		t.Fatal(err)
	}
	// Force the final session INSERT to fail, after the other changes in activation.
	if err := repo.ActivateTOTPEnrollment(ctx, key, testEnrollmentIssue(original)); err == nil || errors.Is(err, sqlite.ErrTOTPEnrollmentChanged) {
		t.Fatalf("activation error = %v, want storage failure", err)
	}
	current, err := repo.FindUserByID(ctx, user.ID)
	if err != nil || current.TOTPEnabled || len(current.TOTPSecret) != 0 {
		t.Fatalf("user changed after failed activation, lookup error = %v", err)
	}
	if _, err := repo.FindSession(ctx, original.TokenHash); err != nil {
		t.Fatalf("original session revoked by failed activation: %v", err)
	}
	consumed, err := repo.ConsumeBackupCode(ctx, user.ID, pending.BackupHashes[0])
	if err != nil || consumed {
		t.Fatalf("pending code is already active: %t, %v", consumed, err)
	}
	_, replacement, err := newSessionCredentials(sessionParams{UserID: user.ID, TTL: time.Hour, MFAVerified: true})
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.ActivateTOTPEnrollment(ctx, key, testEnrollmentIssue(replacement)); err != nil {
		t.Fatalf("pending attempt not retryable after failure: %v", err)
	}
}

func TestEnrollmentRejectsExpiredOrSupersededAttemptAtCommit(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	repo := newTestRepository(t)
	user := sqlite.User{ID: "u1", Username: "admin", Role: "admin", Status: "active", OpaqueRecord: []byte("fixture"), CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}
	if err := repo.CreateUser(ctx, user); err != nil {
		t.Fatal(err)
	}
	_, original, err := newSessionCredentials(sessionParams{UserID: user.ID, TTL: time.Hour, MFAVerified: false})
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.CreateSession(ctx, original); err != nil {
		t.Fatal(err)
	}
	first := sqlite.TOTPEnrollmentKey{UserID: user.ID, SessionID: original.ID, ID: "first"}
	second := sqlite.TOTPEnrollmentKey{UserID: user.ID, SessionID: original.ID, ID: "second"}
	for _, key := range []sqlite.TOTPEnrollmentKey{first, second} {
		expiry := time.Now().Add(time.Minute)
		if key == second {
			expiry = time.Now().Add(-time.Minute)
		}
		if err := repo.SaveTOTPEnrollment(ctx, sqlite.TOTPEnrollment{Key: key, EncryptedSecret: []byte("fixture"), BackupHashes: nil, ExpiresAt: expiry}); err != nil {
			t.Fatal(err)
		}
	}
	for _, key := range []sqlite.TOTPEnrollmentKey{first, second} {
		if _, err := repo.FindTOTPEnrollmentSecret(ctx, key); !errors.Is(err, sqlite.ErrTOTPEnrollmentChanged) {
			t.Errorf("lookup %s: error = %v, want ErrTOTPEnrollmentChanged", key.ID, err)
		}
		if err := repo.ActivateTOTPEnrollment(ctx, key, testEnrollmentIssue(original)); !errors.Is(err, sqlite.ErrTOTPEnrollmentChanged) {
			t.Errorf("activation %s: error = %v, want ErrTOTPEnrollmentChanged", key.ID, err)
		}
	}
}
