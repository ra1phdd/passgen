package service

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

func TestCleanupExpiredPendingRemovesExpiredEntries(t *testing.T) {
	t.Parallel()
	now := time.Now()
	svc := &Service{
		store:               nil,
		opaque:              nil,
		config:              Config{SessionIdle: 0, SessionAbsolute: 0, SetupTTL: 0, InviteTTL: 0},
		log:                 nil,
		mu:                  sync.Mutex{},
		setupToken:          "",
		setupTokenExpiresAt: time.Time{},
		setupInProgress:     false,
		pendingRegistrations: map[string]pendingRegistration{
			"expired-registration": {ID: "expired-registration", Username: "", CredentialID: nil, SetupToken: "", InviteToken: "", Setup: false, ExpiresAt: now.Add(-time.Second)},
			"live-registration":    {ID: "live-registration", Username: "", CredentialID: nil, SetupToken: "", InviteToken: "", Setup: false, ExpiresAt: now.Add(time.Minute)},
		},
		pendingLogins: map[string]pendingLogin{
			"expired-login": {ID: "expired-login", UserID: "", Output: nil, TOTP: false, ExpiresAt: now.Add(-time.Second)},
			"live-login":    {ID: "live-login", UserID: "", Output: nil, TOTP: false, ExpiresAt: now.Add(time.Minute)},
		},
	}

	svc.cleanupExpiredPending(now)

	if _, ok := svc.pendingRegistrations["expired-registration"]; ok {
		t.Fatal("expired registration was not removed")
	}
	if _, ok := svc.pendingRegistrations["live-registration"]; !ok {
		t.Fatal("live registration was removed")
	}
	if _, ok := svc.pendingLogins["expired-login"]; ok {
		t.Fatal("expired login was not removed")
	}
	if _, ok := svc.pendingLogins["live-login"]; !ok {
		t.Fatal("live login was removed")
	}
}

func TestFinishTOTPRejectsPasswordExchangeTransaction(t *testing.T) {
	t.Parallel()
	repo := newTestRepository(t)
	ctx := context.Background()
	if err := repo.CreateUser(ctx, sqlite.User{ID: "user-1", Username: "user", Role: "user", Status: "active", OpaqueRecord: []byte("opaque"), CredentialID: []byte("credential"), VaultEnvelope: nil, TOTPSecret: []byte("encrypted-secret"), TOTPEnabled: true}); err != nil {
		t.Fatalf("CreateUser() error = %v", err)
	}

	svc := newTestService(t, repo, Config{SessionIdle: time.Minute, SessionAbsolute: time.Hour, SetupTTL: time.Minute, InviteTTL: time.Hour})
	svc.pendingLogins["opaque-transaction"] = pendingLogin{ID: "opaque-transaction", UserID: "user-1", Output: nil, TOTP: false, ExpiresAt: time.Now().Add(time.Minute)}

	_, err := svc.FinishTOTP(ctx, "opaque-transaction", "123456", func(context.Context, sqlite.User, string) bool { return true })
	if !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("FinishTOTP() error = %v, want ErrUnauthorized", err)
	}
}
