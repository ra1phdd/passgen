package service

import (
	"bytes"
	"testing"

	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

func TestNormalizeUsername(t *testing.T) {
	t.Parallel()
	got, err := NormalizeUsername("  Alice-01 ")
	if err != nil {
		t.Fatalf("NormalizeUsername() error = %v", err)
	}
	if got != "alice-01" {
		t.Fatalf("NormalizeUsername() = %q, want alice-01", got)
	}
}

func TestTokenHashIsStableAndTokensAreRandom(t *testing.T) {
	t.Parallel()
	first, err := NewToken()
	if err != nil {
		t.Fatalf("NewToken() error = %v", err)
	}
	second, err := NewToken()
	if err != nil {
		t.Fatalf("NewToken() second error = %v", err)
	}
	if first.Value == second.Value || bytes.Equal(first.Hash, second.Hash) {
		t.Fatal("generated tokens are not unique")
	}
	if !bytes.Equal(HashToken(first.Value), first.Hash) {
		t.Fatal("HashToken() is not stable")
	}
}

func TestAdminLoginRequiresTOTPSetup(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name string
		user sqlite.User
		want bool
	}{
		{name: "administrator without TOTP", user: sqlite.User{ID: "admin-a", Username: "admin-a", Role: "admin", Status: "active", OpaqueRecord: nil, CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}, want: true},
		{name: "administrator with TOTP", user: sqlite.User{ID: "admin-b", Username: "admin-b", Role: "admin", Status: "active", OpaqueRecord: nil, CredentialID: nil, VaultEnvelope: nil, TOTPSecret: []byte("encrypted"), TOTPEnabled: true}, want: false},
		{name: "regular user without TOTP", user: sqlite.User{ID: "user-a", Username: "user-a", Role: "user", Status: "active", OpaqueRecord: nil, CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}, want: false},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			if got := requiresTOTPSetup(tt.user); got != tt.want {
				t.Fatalf("requiresTOTPSetup() = %v, want %v", got, tt.want)
			}
		})
	}
}
