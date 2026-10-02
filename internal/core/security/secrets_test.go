package security

import "testing"

func TestEnvelopeRoundTripAndTamperRejection(t *testing.T) {
	t.Parallel()
	key := []byte("01234567890123456789012345678901")
	sealed, err := Seal(key, []byte("totp-secret"), []byte("user-a"))
	if err != nil {
		t.Fatalf("Seal() error = %v", err)
	}
	opened, err := Open(key, sealed, []byte("user-a"))
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	if string(opened) != "totp-secret" {
		t.Fatalf("Open() = %q, want totp-secret", opened)
	}
	sealed[len(sealed)-1] ^= 1
	if _, err := Open(key, sealed, []byte("user-a")); err == nil {
		t.Fatal("Open() accepted a tampered envelope")
	}
}
