package sqlite

import (
	"testing"
	"time"
)

func TestConsumeInvitationComparesSubsecondExpiry(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	repo := newTestRepository(t)
	user := User{ID: "operator", Username: "operator", Role: "admin", Status: "active", OpaqueRecord: []byte("fixture"), CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}
	if err := repo.CreateUser(ctx, user); err != nil {
		t.Fatal(err)
	}

	base := time.Date(2026, time.January, 1, 0, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name       string
		expires    time.Duration
		now        time.Duration
		wantUsable bool
	}{
		{name: "after an exact second", expires: 0, now: time.Nanosecond, wantUsable: false},
		{name: "just before a fractional expiry", expires: time.Nanosecond, now: 0, wantUsable: true},
		{name: "fractional prefix before expiry", expires: 101 * time.Millisecond, now: 100 * time.Millisecond, wantUsable: true},
		{name: "exact expiry", expires: time.Millisecond, now: time.Millisecond, wantUsable: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			hash := []byte(tc.name)
			invitation := Invitation{ID: tc.name, TokenHash: hash, CreatedBy: user.ID, CreatedAt: base.Add(-time.Hour), ExpiresAt: base.Add(tc.expires)}
			if err := repo.CreateInvitation(ctx, invitation); err != nil {
				t.Fatal(err)
			}
			now := base.Add(tc.now)
			if err := repo.ConsumeInvitation(ctx, hash, now); (err == nil) != tc.wantUsable {
				t.Fatalf("ConsumeInvitation() = %v; want usable = %v", err, tc.wantUsable)
			}
			if tc.wantUsable && repo.ConsumeInvitation(ctx, hash, now) == nil {
				t.Error("ConsumeInvitation() accepted a second use")
			}
		})
	}
}
