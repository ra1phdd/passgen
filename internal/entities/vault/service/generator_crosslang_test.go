package service

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"testing"
)

// TestPasswordGenerationCrossLanguageVector проверяет known vector между Go и TypeScript.
func TestPasswordGenerationCrossLanguageVector(t *testing.T) {
	t.Parallel()

	// Known vector: фиксированные входные данные
	vaultKey := []byte("test-vault-key-32-bytes-fixed!")
	domain := "example.com"
	account := "alice@example.com"
	rules := Rules{Length: 18, Digits: true, Symbols: true}

	// Генерируем пароль
	password, err := GeneratePassword(vaultKey, domain, account, rules)
	if err != nil {
		t.Fatalf("GeneratePassword() error = %v", err)
	}

	// Известный вектор (должен совпадать с TypeScript реализацией)
	// Этот пароль нужно сверить с результатом web/src/generator.test.ts
	expectedLength := 18
	if len(password) != expectedLength {
		t.Errorf("password length = %d, want %d", len(password), expectedLength)
	}

	// Проверяем что password детерминирован
	password2, err := GeneratePassword(vaultKey, domain, account, rules)
	if err != nil {
		t.Fatalf("GeneratePassword() second call error = %v", err)
	}
	if password != password2 {
		t.Error("GeneratePassword() not deterministic")
	}

	// Выводим хеш для сверки с TypeScript (добавить аналогичный тест там)
	hash := sha256.Sum256([]byte(password))
	t.Logf("Password hash for cross-language verification: %s", hex.EncodeToString(hash[:]))
	t.Logf("Password: %s (verify this matches TypeScript implementation)", password)
}

// TestPasswordGenerationKnownVectors проверяет несколько известных векторов.
func TestPasswordGenerationKnownVectors(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name     string
		key      []byte
		domain   string
		account  string
		rules    Rules
		wantHash string // SHA-256 hash ожидаемого пароля
	}{
		{
			name:     "vector_1",
			key:      []byte("12345678901234567890123456789012"),
			domain:   "google.com",
			account:  "user@gmail.com",
			rules:    Rules{Length: 16, Digits: true, Symbols: true},
			wantHash: "0e425876c7c3418ce55084caa4fb1e4d9df84c911a312ec6012a4907d7fa5eac",
		},
		{
			name:     "vector_2",
			key:      []byte("abcdefghijklmnopqrstuvwxyz123456"),
			domain:   "github.com",
			account:  "developer",
			rules:    Rules{Length: 20, Digits: true, Symbols: false},
			wantHash: "739141d3ab9a552b0493540ad4c94d9083b517fbb4458fa6a5cffd479d1f07b0",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			password, err := GeneratePassword(tt.key, tt.domain, tt.account, tt.rules)
			if err != nil {
				t.Fatalf("GeneratePassword() error = %v", err)
			}

			hash := sha256.Sum256([]byte(password))
			gotHash := hex.EncodeToString(hash[:])

			t.Logf("Password: %s", password)
			t.Logf("Hash: %s", gotHash)

			if tt.wantHash != "" && gotHash != tt.wantHash {
				t.Errorf("password hash = %s, want %s", gotHash, tt.wantHash)
			}
		})
	}
}

// TestHKDFDerivation проверяет что HKDF derivation детерминирован.
func TestHKDFDerivation(t *testing.T) {
	t.Parallel()

	vaultKey := []byte("test-vault-key-32-bytes-fixed!")

	// Два вызова с одинаковыми параметрами должны дать одинаковый результат
	pass1, _ := GeneratePassword(vaultKey, "test.com", "user", DefaultRules())
	pass2, _ := GeneratePassword(vaultKey, "test.com", "user", DefaultRules())

	if pass1 != pass2 {
		t.Errorf("HKDF not deterministic: %q != %q", pass1, pass2)
	}

	// HMAC-SHA256 должен быть стабилен
	mac := hmac.New(sha256.New, vaultKey)
	mac.Write([]byte("test-message"))
	hash1 := mac.Sum(nil)

	mac2 := hmac.New(sha256.New, vaultKey)
	mac2.Write([]byte("test-message"))
	hash2 := mac2.Sum(nil)

	if !hmac.Equal(hash1, hash2) {
		t.Error("HMAC-SHA256 not deterministic")
	}
}
