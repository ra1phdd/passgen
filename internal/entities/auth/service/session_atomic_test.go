package service

import (
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

func TestRecoveryCodeSurvivesFailedSessionWrite(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "auth.db")
	store := openAuthTestRepository(t, path)
	svc := newTestService(t, store, testRegistrationConfig())
	user := seedSessionUser(t, store, true)
	const backup = "fixture-recovery-code"
	if err := store.ReplaceBackupCodes(t.Context(), user.ID, [][]byte{HashToken(backup)}); err != nil {
		t.Fatal(err)
	}
	db := openAuthFaultDB(t, path)
	execAuthFixture(t, db, `CREATE TRIGGER reject_test_session BEFORE INSERT ON sessions
BEGIN SELECT RAISE(ABORT, 'fixture session storage failure'); END`)
	proof := newMFAChallengeFixture(svc, user.ID, "first", backup)
	if result, err := svc.FinishTOTP(t.Context(), proof, rejectTOTPFixture); !errors.Is(err, ErrInfrastructure) || result.Token != "" {
		t.Fatalf("expected a failed session write without credentials: issued=%t, err=%v", result.Token != "", err)
	}
	execAuthFixture(t, db, `DROP TRIGGER reject_test_session`)
	proof = newMFAChallengeFixture(svc, user.ID, "second", backup)
	result, err := svc.FinishTOTP(t.Context(), proof, rejectTOTPFixture)
	if err != nil {
		t.Fatalf("valid recovery retry after failed session write: %v", err)
	}
	_, session, err := svc.ValidateSession(t.Context(), result.Token)
	if err != nil || !session.MFAVerified {
		t.Fatalf("stored session proof: %t, %v", session.MFAVerified, err)
	}
	proof = newMFAChallengeFixture(svc, user.ID, "third", backup)
	if _, err := svc.FinishTOTP(t.Context(), proof, rejectTOTPFixture); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("recovery after successful session issuance: %v, want unauthorized", err)
	}
}

func TestRecoveryCodeCommitsOneProvenSessionAcrossRepositories(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "auth.db")
	left := openAuthTestRepository(t, path)
	right := openAuthTestRepository(t, path)
	user := seedSessionUser(t, left, true)
	const code = "fixture-recovery"
	if err := left.ReplaceBackupCodes(t.Context(), user.ID, [][]byte{HashToken(code)}); err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	type outcome struct {
		result SessionResult
		err    error
	}
	results := make(chan outcome, 2)
	for _, store := range []*sqlite.Repository{left, right} {
		svc := newTestService(t, store, testRegistrationConfig())
		proof := newMFAChallengeFixture(svc, user.ID, "challenge", code)
		go func() {
			<-start
			result, err := svc.FinishTOTP(t.Context(), proof, rejectTOTPFixture)
			results <- outcome{result: result, err: err}
		}()
	}
	close(start)
	var success, rejected int
	for range 2 {
		got := <-results
		switch {
		case got.err == nil:
			success++
			session, err := right.FindSession(t.Context(), HashToken(got.result.Token))
			if err != nil || !session.MFAVerified {
				t.Errorf("durable session proof = %t, %v", session.MFAVerified, err)
			}
		case errors.Is(got.err, ErrUnauthorized):
			rejected++
		default:
			t.Errorf("unexpected MFA outcome: %v", got.err)
		}
	}
	if success != 1 || rejected != 1 {
		t.Errorf("successes=%d, denials=%d; want one each", success, rejected)
	}
}

func TestTOTPStepCommitsOnlyOneSessionAcrossRepositories(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "auth.db")
	left := openAuthTestRepository(t, path)
	right := openAuthTestRepository(t, path)
	user := seedSessionUser(t, left, true)
	start := make(chan struct{})
	results := make(chan error, 2)
	verify := func(sqlite.User, string) (int64, error) { return 12345, nil }
	for _, store := range []*sqlite.Repository{left, right} {
		svc := newTestService(t, store, testRegistrationConfig())
		proof := newMFAChallengeFixture(svc, user.ID, "challenge", "123456")
		go func() {
			<-start
			_, err := svc.FinishTOTP(t.Context(), proof, verify)
			results <- err
		}()
	}
	close(start)
	var success, rejected int
	for range 2 {
		if err := <-results; err == nil {
			success++
		} else if errors.Is(err, ErrUnauthorized) {
			rejected++
		} else {
			t.Errorf("unexpected TOTP result: %v", err)
		}
	}
	if success != 1 || rejected != 1 {
		t.Fatalf("TOTP successes = %d, rejections = %d; want one each", success, rejected)
	}
	svc := newTestService(t, right, testRegistrationConfig())
	later := newMFAChallengeFixture(svc, user.ID, "later", "654321")
	if _, err := svc.FinishTOTP(t.Context(), later, func(sqlite.User, string) (int64, error) { return 12346, nil }); err != nil {
		t.Fatalf("a new TOTP step should remain usable: %v", err)
	}
}

func TestSessionRotationPreservesOldestOnFailedWrite(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "auth.db")
	store := openAuthTestRepository(t, path)
	svc := newTestService(t, store, testRegistrationConfig())
	user := seedSessionUser(t, store, false)
	tokens := seedActiveSessions(t, svc, user, maxSessionsPerUser)
	execAuthFixture(t, openAuthFaultDB(t, path), `CREATE TRIGGER reject_test_session BEFORE INSERT ON sessions
BEGIN SELECT RAISE(ABORT, 'fixture session storage failure'); END`)
	if _, err := svc.issueSession(t.Context(), sessionAuthentication{User: user, MFA: false, TOTPStep: 0, RecoveryHash: nil}); err == nil {
		t.Fatal("expected session insertion to fail")
	}
	for i, token := range tokens {
		if _, err := store.FindSession(t.Context(), HashToken(token)); err != nil {
			t.Errorf("existing session %d was lost: %v", i, err)
		}
	}
}

func TestExpiredSessionsDoNotEvictStillActiveSessions(t *testing.T) {
	t.Parallel()
	store := newTestRepository(t)
	svc := newTestService(t, store, testRegistrationConfig())
	user := seedSessionUser(t, store, false)
	tokens := seedActiveSessions(t, svc, user, maxSessionsPerUser-1)
	now := time.Now()
	for _, session := range []sqlite.Session{
		{ID: "absolutely-expired", UserID: user.ID, TokenHash: HashToken("expired"), CSRFHash: HashToken("csrf"), CreatedAt: now.Add(-time.Hour), LastSeenAt: now, ExpiresAt: now.Add(-time.Second), MFAVerified: false},
		{ID: "idle-expired", UserID: user.ID, TokenHash: HashToken("idle"), CSRFHash: HashToken("csrf"), CreatedAt: now.Add(-2 * time.Hour), LastSeenAt: now.Add(-2 * time.Minute), ExpiresAt: now.Add(time.Hour), MFAVerified: false},
	} {
		if err := store.CreateSession(t.Context(), session); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := svc.issueSession(t.Context(), sessionAuthentication{User: user, MFA: false, TOTPStep: 0, RecoveryHash: nil}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.FindSession(t.Context(), HashToken(tokens[0])); err != nil {
		t.Fatalf("oldest active session lost before reaching the active cap: %v", err)
	}
	if _, err := svc.issueSession(t.Context(), sessionAuthentication{User: user, MFA: false, TOTPStep: 0, RecoveryHash: nil}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.FindSession(t.Context(), HashToken(tokens[0])); !errors.Is(err, sql.ErrNoRows) {
		t.Errorf("oldest active session after exceeding the active cap: %v, want revoked", err)
	}
	for i, token := range tokens[1:] {
		if _, err := store.FindSession(t.Context(), HashToken(token)); err != nil {
			t.Errorf("active successor %d was lost: %v", i, err)
		}
	}
}

func TestOwnerSessionCapHoldsAcrossRepositories(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "auth.db")
	left := openAuthTestRepository(t, path)
	right := openAuthTestRepository(t, path)
	user := seedSessionUser(t, left, false)
	other := sqlite.User{ID: "other-owner", Username: "other-owner", Role: "user", Status: "active", OpaqueRecord: []byte("fixture"), CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}
	if err := right.CreateUser(t.Context(), other); err != nil {
		t.Fatal(err)
	}
	svcs := []*Service{newTestService(t, left, testRegistrationConfig()), newTestService(t, right, testRegistrationConfig())}
	otherToken := seedActiveSessions(t, svcs[0], other, 1)[0]
	seedActiveSessions(t, svcs[0], user, maxSessionsPerUser)
	start := make(chan struct{})
	results := make(chan error, maxSessionsPerUser*2)
	for i := range cap(results) {
		go func() {
			<-start
			_, err := svcs[i%len(svcs)].issueSession(t.Context(), sessionAuthentication{User: user, MFA: false, TOTPStep: 0, RecoveryHash: nil})
			results <- err
		}()
	}
	close(start)
	for range cap(results) {
		if err := <-results; err != nil {
			t.Errorf("session insertion failed: %v", err)
		}
	}
	sessions, err := right.ListSessions(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if got := len(sessions); got != maxSessionsPerUser+1 {
		t.Errorf("active sessions (including unrelated owner) = %d, want %d", got, maxSessionsPerUser+1)
	}
	if _, err := right.FindSession(t.Context(), HashToken(otherToken)); err != nil {
		t.Errorf("unrelated owner's session was affected: %v", err)
	}
}

func seedActiveSessions(t *testing.T, svc *Service, user sqlite.User, count int) []string {
	t.Helper()
	tokens := make([]string, 0, count)
	for range count {
		session, err := svc.issueSession(t.Context(), sessionAuthentication{User: user, MFA: false, TOTPStep: 0, RecoveryHash: nil})
		if err != nil {
			t.Fatal(err)
		}
		tokens = append(tokens, session.Token)
	}
	return tokens
}

func rejectTOTPFixture(sqlite.User, string) (int64, error) { return 0, nil }

func newMFAChallengeFixture(svc *Service, userID, challenge, code string) TOTPLoginProof {
	const csrf = "fixture-csrf"
	svc.mu.Lock()
	defer svc.mu.Unlock()
	svc.pendingLogins[challenge] = pendingLogin{ID: challenge, UserID: userID, Output: nil, TOTP: true, CSRFHash: HashToken(csrf), ExpiresAt: time.Now().Add(time.Minute)}
	return TOTPLoginProof{Challenge: challenge, CSRF: csrf, Code: code}
}

func openAuthFaultDB(t *testing.T, path string) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := db.Close(); err != nil {
			t.Error(err)
		}
	})
	return db
}

func execAuthFixture(t *testing.T, db *sql.DB, stmt string) {
	t.Helper()
	if _, err := db.ExecContext(t.Context(), stmt); err != nil {
		t.Fatal(err)
	}
}

func seedSessionUser(t *testing.T, store *sqlite.Repository, enabled bool) sqlite.User {
	t.Helper()
	user := sqlite.User{ID: "fixture-owner", Username: "fixture-owner", Role: "user", Status: "active", OpaqueRecord: []byte("fixture"), CredentialID: nil, VaultEnvelope: nil, TOTPSecret: []byte("fixture"), TOTPEnabled: enabled}
	if err := store.CreateUser(t.Context(), user); err != nil {
		t.Fatal(err)
	}
	return user
}
