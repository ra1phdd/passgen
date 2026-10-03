package service

import (
	"bytes"
	"testing"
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

// requiresTOTPSetup was removed - administrators without TOTP can now log in.
// They still cannot access admin endpoints until TOTP is configured.
