package http

import (
	"testing"

	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

func TestCanAccessVaultRequiresAdminTOTP(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name string
		user sqlite.User
		want bool
	}{
		{name: "administrator without TOTP", user: sqlite.User{ID: "admin-a", Username: "admin-a", Role: "admin", Status: "active", OpaqueRecord: nil, CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}, want: false},
		{name: "administrator with TOTP", user: sqlite.User{ID: "admin-b", Username: "admin-b", Role: "admin", Status: "active", OpaqueRecord: nil, CredentialID: nil, VaultEnvelope: nil, TOTPSecret: []byte("encrypted"), TOTPEnabled: true}, want: true},
		{name: "regular user without TOTP", user: sqlite.User{ID: "user-a", Username: "user-a", Role: "user", Status: "active", OpaqueRecord: nil, CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}, want: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			if got := canAccessVault(tt.user); got != tt.want {
				t.Fatalf("canAccessVault() = %v, want %v", got, tt.want)
			}
		})
	}
}
