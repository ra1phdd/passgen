package service

import (
	"strings"
	"testing"
)

// TestAllPasswordRuleCombinations проверяет все 4 комбинации digits/symbols.
func TestAllPasswordRuleCombinations(t *testing.T) {
	t.Parallel()

	key := []byte("test-vault-key-32-bytes-long!!")
	domain := "example.com"
	account := "alice"

	tests := []struct {
		name    string
		rules   Rules
		wantErr bool
	}{
		{
			name:    "digits_and_symbols",
			rules:   Rules{Length: 18, Digits: true, Symbols: true},
			wantErr: false,
		},
		{
			name:    "digits_only",
			rules:   Rules{Length: 18, Digits: true, Symbols: false},
			wantErr: false,
		},
		{
			name:    "symbols_only",
			rules:   Rules{Length: 18, Digits: false, Symbols: true},
			wantErr: false,
		},
		{
			name:    "letters_only",
			rules:   Rules{Length: 18, Digits: false, Symbols: false},
			wantErr: false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			password, err := GeneratePassword(key, domain, account, tt.rules)

			if tt.wantErr {
				if err == nil {
					t.Fatal("GeneratePassword() expected error, got nil")
				}
				return
			}

			if err != nil {
				t.Fatalf("GeneratePassword() error = %v", err)
			}

			// Проверка длины
			if len(password) != tt.rules.Length {
				t.Errorf("password length = %d, want %d", len(password), tt.rules.Length)
			}

			// Проверка наличия букв (всегда должны быть)
			hasLetter := false
			for _, r := range password {
				if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') {
					hasLetter = true
					break
				}
			}
			if !hasLetter {
				t.Errorf("password %q does not contain any letters", password)
			}

			// Проверка наличия цифр
			hasDigit := strings.ContainsAny(password, "0123456789")
			if tt.rules.Digits && !hasDigit {
				t.Errorf("password %q does not contain a digit (digits enabled)", password)
			}

			// Проверка наличия символов
			hasSymbol := strings.ContainsAny(password, symbolAlphabet)
			if tt.rules.Symbols && !hasSymbol {
				t.Errorf("password %q does not contain a symbol (symbols enabled)", password)
			}

			// Проверка детерминизма
			password2, err := GeneratePassword(key, domain, account, tt.rules)
			if err != nil {
				t.Fatalf("GeneratePassword() second call error = %v", err)
			}
			if password != password2 {
				t.Errorf("GeneratePassword() not deterministic: %q != %q", password, password2)
			}
		})
	}
}

// TestPasswordRulesEdgeCases проверяет граничные случаи правил.
func TestPasswordRulesEdgeCases(t *testing.T) {
	t.Parallel()

	key := []byte("test-vault-key-32-bytes-long!!")
	domain := "example.com"
	account := "test"

	tests := []struct {
		name    string
		rules   Rules
		wantErr bool
	}{
		{
			name:    "minimum_length",
			rules:   Rules{Length: 6, Digits: true, Symbols: false},
			wantErr: false,
		},
		{
			name:    "maximum_length",
			rules:   Rules{Length: 128, Digits: true, Symbols: true},
			wantErr: false,
		},
		{
			name:    "length_too_short",
			rules:   Rules{Length: 5, Digits: false, Symbols: false},
			wantErr: true,
		},
		{
			name:    "length_too_long",
			rules:   Rules{Length: 129, Digits: false, Symbols: false},
			wantErr: true,
		},
		{
			name:    "length_shorter_than_required_classes",
			rules:   Rules{Length: 1, Digits: true, Symbols: true},
			wantErr: true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			password, err := GeneratePassword(key, domain, account, tt.rules)

			if tt.wantErr {
				if err == nil {
					t.Fatalf("GeneratePassword() expected error, got password %q", password)
				}
				return
			}

			if err != nil {
				t.Fatalf("GeneratePassword() error = %v", err)
			}

			if len(password) != tt.rules.Length {
				t.Errorf("password length = %d, want %d", len(password), tt.rules.Length)
			}
		})
	}
}

// TestPasswordGenerationWithDifferentInputs проверяет что разные входы дают разные пароли.
func TestPasswordGenerationWithDifferentInputs(t *testing.T) {
	t.Parallel()

	key := []byte("test-vault-key-32-bytes-long!!")
	rules := DefaultRules()

	// Разные домены
	pass1, err := GeneratePassword(key, "example.com", "alice", rules)
	if err != nil {
		t.Fatalf("GeneratePassword() error = %v", err)
	}
	pass2, err := GeneratePassword(key, "different.com", "alice", rules)
	if err != nil {
		t.Fatalf("GeneratePassword() error = %v", err)
	}
	if pass1 == pass2 {
		t.Error("different domains produced the same password")
	}

	// Разные аккаунты
	pass3, err := GeneratePassword(key, "example.com", "bob", rules)
	if err != nil {
		t.Fatalf("GeneratePassword() error = %v", err)
	}
	if pass1 == pass3 {
		t.Error("different accounts produced the same password")
	}

	// Разные правила
	pass4, err := GeneratePassword(key, "example.com", "alice", Rules{Length: 20, Digits: false, Symbols: false})
	if err != nil {
		t.Fatalf("GeneratePassword() error = %v", err)
	}
	if pass1 == pass4 {
		t.Error("different rules produced the same password")
	}

	// Разные ключи
	pass5, err := GeneratePassword([]byte("different-key-32-bytes-long!!"), "example.com", "alice", rules)
	if err != nil {
		t.Fatalf("GeneratePassword() error = %v", err)
	}
	if pass1 == pass5 {
		t.Error("different keys produced the same password")
	}
}
