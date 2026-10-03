// Regenerate test vectors after algorithm fix (letters now guaranteed)
package main

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"

	"github.com/ra1phdd/passgen/internal/entities/vault/service"
)

func main() {
	vectors := []struct {
		key     string
		domain  string
		account string
		rules   service.Rules
	}{
		{
			key:     "0000000000000000000000000000000000000000000000000000000000000000",
			domain:  "example.com",
			account: "user@example.com",
			rules:   service.Rules{Length: 16, Digits: true, Symbols: true},
		},
		{
			key:     "0101010101010101010101010101010101010101010101010101010101010101",
			domain:  "github.com",
			account: "testuser",
			rules:   service.Rules{Length: 20, Digits: true, Symbols: false},
		},
	}

	for i, v := range vectors {
		keyBytes, _ := hex.DecodeString(v.key)
		password, err := service.GeneratePassword(keyBytes, v.domain, v.account, v.rules)
		if err != nil {
			_, _ = fmt.Fprintf(os.Stdout, "Error: %v\n", err)
			continue
		}
		hash := sha256.Sum256([]byte(password))
		_, _ = fmt.Fprintf(os.Stdout, "Vector %d:\n", i+1)
		_, _ = fmt.Fprintf(os.Stdout, "  Password: %s\n", password)
		_, _ = fmt.Fprintf(os.Stdout, "  Hash: %s\n", hex.EncodeToString(hash[:]))
		_, _ = fmt.Fprintln(os.Stdout)
	}
}
