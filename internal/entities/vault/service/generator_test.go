package service

import (
	"strings"
	"testing"
)

func TestNormalizeDomain(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name  string
		input string
		want  string
	}{
		{name: "url", input: "  HTTPS://Example.COM:443/login. ", want: "example.com"},
		{name: "unicode", input: "https://пример.рф.", want: "xn--e1afmkfd.xn--p1ai"},
		{name: "hostname", input: "Example.com", want: "example.com"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			got, err := NormalizeDomain(tt.input)
			if err != nil {
				t.Fatalf("NormalizeDomain() error = %v", err)
			}
			if got != tt.want {
				t.Fatalf("NormalizeDomain() = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestGeneratePasswordIsDeterministicAndRespectsRules(t *testing.T) {
	t.Parallel()
	rules := Rules{Length: 18, Digits: true, Symbols: true}
	first, err := GeneratePassword([]byte("vault-key"), "example.com", "alice", rules)
	if err != nil {
		t.Fatalf("GeneratePassword() error = %v", err)
	}
	second, err := GeneratePassword([]byte("vault-key"), "example.com", "alice", rules)
	if err != nil {
		t.Fatalf("GeneratePassword() second error = %v", err)
	}
	if first != second {
		t.Fatalf("GeneratePassword() is not deterministic: %q != %q", first, second)
	}
	if len(first) != rules.Length {
		t.Fatalf("password length = %d, want %d", len(first), rules.Length)
	}
	if !strings.ContainsAny(first, "0123456789") {
		t.Fatalf("password %q does not contain a digit", first)
	}
	if !strings.ContainsAny(first, "!@#$%^&*_-+=") {
		t.Fatalf("password %q does not contain a symbol", first)
	}
	if first == mustGenerate(t, []byte("vault-key"), "example.com", "bob", rules) {
		t.Fatal("different account produced the same password")
	}
}

func TestGeneratePasswordRejectsInvalidRules(t *testing.T) {
	t.Parallel()
	_, err := GeneratePassword([]byte("key"), "example.com", "alice", Rules{Length: 5, Digits: false, Symbols: false})
	if err == nil {
		t.Fatal("GeneratePassword() accepted a length below six")
	}
}

func mustGenerate(t *testing.T, key []byte, domain, account string, rules Rules) string {
	t.Helper()
	got, err := GeneratePassword(key, domain, account, rules)
	if err != nil {
		t.Fatalf("GeneratePassword() error = %v", err)
	}
	return got
}
