package security

import (
	"crypto/rand"
	"crypto/subtle"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/pquerna/otp"
	"github.com/pquerna/otp/totp"
)

// TOTPService owns the server-only encryption key for TOTP secrets.
type TOTPService struct {
	key []byte
}

// NewTOTPService creates a service from a 32-byte key.
func NewTOTPService(key []byte) (*TOTPService, error) {
	if len(key) != 32 {
		return nil, errors.New("TOTP encryption key must be 32 bytes")
	}
	return &TOTPService{key: append([]byte(nil), key...)}, nil
}

// Generate creates a standard TOTP secret and otpauth URI.
func (s *TOTPService) Generate(username string) (secret, uri string, err error) {
	key, err := totp.Generate(totp.GenerateOpts{
		Secret:      nil,
		Issuer:      "Passgen",
		AccountName: username,
		Period:      30,
		SecretSize:  20,
		Algorithm:   otp.AlgorithmSHA1,
		Digits:      otp.DigitsSix,
		Rand:        rand.Reader,
	})
	if err != nil {
		return "", "", fmt.Errorf("generate TOTP secret: %w", err)
	}
	return key.Secret(), key.URL(), nil
}

// Verify checks a six-digit code against a decrypted secret.
func (s *TOTPService) Verify(secret, code string) bool {
	return totp.Validate(code, secret)
}

// VerifiedStep returns the matched TOTP counter, or zero when no step matches.
func (s *TOTPService) VerifiedStep(secret, code string, now time.Time) (int64, error) {
	const period = 30
	code = strings.TrimSpace(code)
	if len(code) != 6 {
		return 0, nil
	}
	current := now.Unix() / period
	for _, step := range []int64{current + 1, current, current - 1} {
		if step <= 0 {
			continue
		}
		candidate, err := totp.GenerateCode(secret, time.Unix(step*period, 0))
		if err != nil {
			return 0, fmt.Errorf("verify TOTP step: %w", err)
		}
		if subtle.ConstantTimeCompare([]byte(candidate), []byte(code)) == 1 {
			return step, nil
		}
	}
	return 0, nil
}

// Seal encrypts a TOTP secret for database storage.
func (s *TOTPService) Seal(secret, userID string) ([]byte, error) {
	return Seal(s.key, []byte(secret), []byte("totp:"+userID))
}

// Open decrypts a TOTP secret from database storage.
func (s *TOTPService) Open(encrypted []byte, userID string) (string, error) {
	plaintext, err := Open(s.key, encrypted, []byte("totp:"+userID))
	if err != nil {
		return "", err
	}
	return string(plaintext), nil
}
