package service

import (
	"errors"
	"testing"
	"time"

	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

func TestPasswordOnlySessionIssuanceRechecksTOTPState(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	repo := newTestRepository(t)
	svc := newTestService(t, repo, Config{SessionIdle: time.Minute, SessionAbsolute: time.Hour, SetupTTL: 0, InviteTTL: 0})
	user := sqlite.User{ID: "u1", Username: "admin", Role: "admin", Status: "active", OpaqueRecord: []byte("fixture"), CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}
	if err := repo.CreateUser(ctx, user); err != nil {
		t.Fatal(err)
	}
	if err := repo.SetTOTP(ctx, user.ID, []byte("fixture"), true); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.issueSession(ctx, sessionAuthentication{User: user, MFA: false, TOTPStep: 0, RecoveryHash: nil}); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("password-only issuance with stale account state = %v, want ErrUnauthorized", err)
	}
}

func TestMFAChallengeEstablishesAssuranceOnlyOnNewSession(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	repo := newTestRepository(t)
	svc := newTestService(t, repo, Config{SessionIdle: time.Minute, SessionAbsolute: time.Hour, SetupTTL: 0, InviteTTL: 0})
	user := sqlite.User{ID: "u1", Username: "admin", Role: "admin", Status: "active", OpaqueRecord: []byte("fixture"), CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}
	if err := repo.CreateUser(ctx, user); err != nil {
		t.Fatal(err)
	}
	ordinary, err := svc.issueSession(ctx, sessionAuthentication{User: user, MFA: false, TOTPStep: 0, RecoveryHash: nil})
	if err != nil {
		t.Fatal(err)
	}
	if err := repo.SetTOTP(ctx, user.ID, []byte("fixture"), true); err != nil {
		t.Fatal(err)
	}
	svc.pendingLogins["fixture-challenge"] = pendingLogin{ID: "fixture-challenge", Output: nil, UserID: user.ID, TOTP: true, CSRFHash: HashToken("fixture-csrf"), ExpiresAt: time.Now().Add(time.Minute)}
	verify := func(sqlite.User, string) (int64, error) { return 12345, nil }
	other := TOTPLoginProof{Challenge: "fixture-challenge", CSRF: "other-challenge-csrf", Code: "123456"}
	if _, err := svc.FinishTOTP(ctx, other, verify); !errors.Is(err, ErrChallengeCSRF) {
		t.Fatalf("mismatched browser proof: error = %v, want ErrChallengeCSRF", err)
	}
	verified, err := svc.FinishTOTP(ctx, TOTPLoginProof{Challenge: "fixture-challenge", CSRF: "fixture-csrf", Code: "123456"}, verify)
	if err != nil {
		t.Fatal(err)
	}
	svc.pendingLogins["second-challenge"] = pendingLogin{ID: "second-challenge", Output: nil, UserID: user.ID, TOTP: true, CSRFHash: HashToken("second-csrf"), ExpiresAt: time.Now().Add(time.Minute)}
	if result, err := svc.FinishTOTP(ctx, TOTPLoginProof{Challenge: "second-challenge", CSRF: "second-csrf", Code: "123456"}, verify); !errors.Is(err, ErrUnauthorized) || result.Token != "" {
		t.Fatalf("already consumed TOTP step: issued=%t, err=%v", result.Token != "", err)
	}
	for _, tc := range []struct {
		session SessionResult
		want    bool
	}{{ordinary, false}, {verified, true}} {
		_, session, err := svc.ValidateSession(ctx, tc.session.Token)
		if err != nil {
			t.Fatal(err)
		}
		if got := session.MFAVerified; got != tc.want {
			t.Errorf("persisted session assurance = %t, want %t", got, tc.want)
		}
	}
}
