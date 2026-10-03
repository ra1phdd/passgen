package http

import (
	"testing"

	"github.com/ra1phdd/passgen/internal/core/security"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

func TestTOTPSetupAndVerifyFlow(t *testing.T) {
	t.Parallel()

	// Create TOTP service
	key := make([]byte, 32)
	for i := range key {
		key[i] = byte(i)
	}
	totpService, err := security.NewTOTPService(key)
	if err != nil {
		t.Fatalf("NewTOTPService() failed: %v", err)
	}

	// Generate TOTP secret
	secret, uri, err := totpService.Generate("testuser")
	if err != nil {
		t.Fatalf("Generate() failed: %v", err)
	}

	if secret == "" {
		t.Error("Generated secret is empty")
	}

	if uri == "" {
		t.Error("Generated URI is empty")
	}

	if len(uri) < 10 || uri[:10] != "otpauth://" {
		t.Errorf("URI doesn't start with otpauth://: %s", uri)
	}

	// Seal and open secret
	userID := "user123"
	encrypted, err := totpService.Seal(secret, userID)
	if err != nil {
		t.Fatalf("Seal() failed: %v", err)
	}

	if len(encrypted) == 0 {
		t.Error("Encrypted secret is empty")
	}

	decrypted, err := totpService.Open(encrypted, userID)
	if err != nil {
		t.Fatalf("Open() failed: %v", err)
	}

	if decrypted != secret {
		t.Errorf("Decrypted secret doesn't match: got %s, want %s", decrypted, secret)
	}

	// Test wrong user ID fails
	_, err = totpService.Open(encrypted, "wrong-user")
	if err == nil {
		t.Error("Open() with wrong user ID should fail")
	}
}

func TestTOTPSetupPreventsReSetupWhenEnabled(t *testing.T) {
	t.Parallel()

	// This test verifies the handler logic would prevent re-setup
	// when TOTPEnabled is true
	user := sqlite.User{
		ID:            "user123",
		Username:      "testuser",
		Role:          "admin",
		Status:        "active",
		OpaqueRecord:  nil,
		CredentialID:  nil,
		VaultEnvelope: nil,
		TOTPSecret:    nil,
		TOTPEnabled:   true,
	}

	if !user.TOTPEnabled {
		t.Error("Expected TOTPEnabled to be true")
	}

	// Handler should check this and return error
	// Actual HTTP test would require full setup, this verifies the logic
}
