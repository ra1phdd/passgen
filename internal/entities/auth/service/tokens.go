package service

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"regexp"
	"strings"
)

var usernamePattern = regexp.MustCompile(`^[a-z0-9_-]{3,32}$`)

// Token contains a one-time clear value and its persisted hash.
type Token struct {
	Value string
	Hash  []byte
}

// NormalizeUsername validates and canonicalizes a login identifier.
func NormalizeUsername(raw string) (string, error) {
	username := strings.ToLower(strings.TrimSpace(raw))
	if !usernamePattern.MatchString(username) {
		return "", errors.New("username must use 3-32 lowercase ASCII letters, digits, hyphens, or underscores")
	}
	return username, nil
}

// NewToken creates a 32-byte URL-safe token and its SHA-256 hash.
func NewToken() (Token, error) {
	value := make([]byte, 32)
	if _, err := rand.Read(value); err != nil {
		return Token{}, fmt.Errorf("generate token: %w", err)
	}
	clearValue := base64.RawURLEncoding.EncodeToString(value)
	return Token{Value: clearValue, Hash: HashToken(clearValue)}, nil
}

// HashToken returns a fixed-length digest suitable for storage and comparison.
func HashToken(value string) []byte {
	digest := sha256.Sum256([]byte(value))
	return digest[:]
}
