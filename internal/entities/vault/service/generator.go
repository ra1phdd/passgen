package service

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net/url"
	"strings"

	"golang.org/x/crypto/hkdf"
	"golang.org/x/net/idna"
)

const (
	// SymbolAlphabet defines the fixed set of special characters for password generation.
	// Sites that reject any of these symbols MUST disable the symbols class entirely.
	// Per-symbol customization is out of MVP scope per specification section "Canonicalization and password rules".
	SymbolAlphabet = "!@#$%^&*_-+="
)

var (
	errInvalidDomain  = errors.New("invalid domain")
	errInvalidAccount = errors.New("account identifier is empty")
	errInvalidRules   = errors.New("invalid password rules")
)

// Rules describes the password format stored inside an encrypted vault record.
type Rules struct {
	Length  int  `json:"length"`
	Digits  bool `json:"digits"`
	Symbols bool `json:"symbols"`
}

// DefaultRules returns the format used for a domain without custom settings.
func DefaultRules() Rules {
	return Rules{Length: 18, Digits: true, Symbols: true}
}

// Validate checks that rules are valid and can generate a password.
func (r Rules) Validate() error {
	if r.Length < 6 || r.Length > 128 {
		return fmt.Errorf("%w: length must be between 6 and 128", errInvalidRules)
	}

	// Count required character classes: letters are always included
	requiredClasses := 1 // letters (always enabled)
	if r.Digits {
		requiredClasses++
	}
	if r.Symbols {
		requiredClasses++
	}

	if r.Length < requiredClasses {
		return fmt.Errorf("%w: length %d is too short for %d required character classes",
			errInvalidRules, r.Length, requiredClasses)
	}

	return nil
}

func (r Rules) validate() error {
	return r.Validate()
}

// NormalizeDomain converts a URL-like value into a canonical hostname.
func NormalizeDomain(raw string) (string, error) {
	value := strings.TrimSpace(raw)
	if value == "" {
		return "", errInvalidDomain
	}
	if !strings.Contains(value, "://") {
		value = "//" + value
	}
	parsed, err := url.Parse(value)
	if err != nil || parsed.Hostname() == "" {
		return "", errInvalidDomain
	}
	host := strings.TrimSuffix(strings.ToLower(parsed.Hostname()), ".")
	if host == "" || strings.ContainsAny(host, " \t\r\n") {
		return "", errInvalidDomain
	}
	ascii, err := idna.Lookup.ToASCII(host)
	if err != nil || ascii == "" {
		return "", errInvalidDomain
	}
	return strings.ToLower(strings.TrimSuffix(ascii, ".")), nil
}

// GeneratePassword deterministically derives a password without persisting it.
func GeneratePassword(key []byte, domain, account string, rules Rules) (string, error) {
	if len(key) == 0 {
		return "", errors.New("vault key is empty")
	}
	normalizedDomain, err := NormalizeDomain(domain)
	if err != nil {
		return "", err
	}
	normalizedAccount := strings.TrimSpace(account)
	if normalizedAccount == "" {
		return "", errInvalidAccount
	}
	if err := rules.validate(); err != nil {
		return "", err
	}

	// Derive password key from vault key using HKDF
	hkdfReader := hkdf.New(sha256.New, key, nil, []byte("passgen-password-v1"))
	passwordKey := make([]byte, 32)
	if _, err := io.ReadFull(hkdfReader, passwordKey); err != nil {
		return "", fmt.Errorf("derive password key: %w", err)
	}

	alphabet := "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
	classes := []string{"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"} // letters always included
	if rules.Digits {
		alphabet += "0123456789"
		classes = append(classes, "0123456789")
	}
	if rules.Symbols {
		alphabet += SymbolAlphabet
		classes = append(classes, SymbolAlphabet)
	}
	if rules.Length < len(classes) {
		return "", fmt.Errorf("%w: length is smaller than required classes", errInvalidRules)
	}

	context := fmt.Sprintf("passgen/v1\x00%s\x00%s\x00%d\x00%t\x00%t", normalizedDomain, normalizedAccount, rules.Length, rules.Digits, rules.Symbols)
	stream := newByteStream(passwordKey, []byte(context))
	result := make([]byte, 0, rules.Length)
	for index, class := range classes {
		result = append(result, sample(class, stream, index))
	}
	for len(result) < rules.Length {
		result = append(result, sample(alphabet, stream, len(result)))
	}
	shuffle(result, stream)
	return string(result), nil
}

type byteStream struct {
	key     []byte
	message []byte
	counter uint64
	buffer  []byte
}

func newByteStream(key, message []byte) *byteStream {
	return &byteStream{key: append([]byte(nil), key...), message: append([]byte(nil), message...), counter: 0, buffer: nil}
}

func (s *byteStream) next() byte {
	if len(s.buffer) == 0 {
		mac := hmac.New(sha256.New, s.key)
		_, _ = mac.Write(s.message)
		var counter [8]byte
		binary.BigEndian.PutUint64(counter[:], s.counter)
		_, _ = mac.Write(counter[:])
		s.buffer = mac.Sum(nil)
		s.counter++
	}
	value := s.buffer[0]
	s.buffer = s.buffer[1:]
	return value
}

func sample(alphabet string, stream *byteStream, _ int) byte {
	bound := 256 - (256 % len(alphabet))
	for {
		value := stream.next()
		if int(value) < bound {
			return alphabet[int(value)%len(alphabet)]
		}
	}
}

func shuffle(value []byte, stream *byteStream) {
	for index := len(value) - 1; index > 0; index-- {
		bound := 256 - (256 % (index + 1))
		for {
			candidate := int(stream.next())
			if candidate < bound {
				other := candidate % (index + 1)
				value[index], value[other] = value[other], value[index]
				break
			}
		}
	}
}
