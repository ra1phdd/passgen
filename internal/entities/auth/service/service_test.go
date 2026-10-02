package service

import (
	"sync"
	"testing"
	"time"
)

func TestCleanupExpiredPendingRemovesExpiredEntries(t *testing.T) {
	t.Parallel()
	now := time.Now()
	svc := &Service{
		store:  nil,
		opaque: nil,
		config: Config{SessionIdle: 0, SessionAbsolute: 0, SetupTTL: 0, InviteTTL: 0},
		log:    nil,
		mu:     sync.Mutex{},
		pendingRegistrations: map[string]pendingRegistration{
			"expired-registration": {ID: "expired-registration", Username: "", CredentialID: nil, SetupToken: "", InviteToken: "", ExpiresAt: now.Add(-time.Second)},
			"live-registration":    {ID: "live-registration", Username: "", CredentialID: nil, SetupToken: "", InviteToken: "", ExpiresAt: now.Add(time.Minute)},
		},
		pendingLogins: map[string]pendingLogin{
			"expired-login": {ID: "expired-login", UserID: "", Output: nil, ExpiresAt: now.Add(-time.Second)},
			"live-login":    {ID: "live-login", UserID: "", Output: nil, ExpiresAt: now.Add(time.Minute)},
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
