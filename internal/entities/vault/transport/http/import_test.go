package http

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/ra1phdd/passgen/internal/core/encoding"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

const testImportPath = "/api/vault/import"

func TestVaultImportPreservesExistingRecords(t *testing.T) {
	t.Parallel()
	handler := revisionFixture(t)
	existing := strings.Replace(originalRecord, "item-1", "existing", 1)
	for _, row := range []string{originalRecord, existing} {
		if got := vaultRequest(t, handler, http.MethodPost, itemsPath, row); got.Code != http.StatusCreated {
			t.Fatalf("seed: %d %s", got.Code, got.Body)
		}
	}
	before := listVaultRecords(t, handler)
	collision := strings.Replace(existing, "AAAAAAAAAAAAAAAAAAAAAA", "AQEBAQEBAQEBAQEBAQEBAQ", 1)
	fresh := strings.Replace(originalRecord, "item-1", "new", 1)
	backup := `{"items":[` + originalRecord + `,` + collision + `,` + fresh + `]}`

	if got := vaultRequest(t, handler, http.MethodPost, testImportPath, backup); got.Code != http.StatusOK || strings.TrimSpace(got.Body.String()) != `{"added":1,"skipped":1,"conflicts":1}` {
		t.Fatalf("import: %d %s", got.Code, got.Body)
	}
	if got := vaultRequest(t, handler, http.MethodPost, testImportPath, backup); got.Code != http.StatusOK || strings.TrimSpace(got.Body.String()) != `{"added":0,"skipped":2,"conflicts":1}` {
		t.Fatalf("retry: %d %s", got.Code, got.Body)
	}
	stored := listVaultRecords(t, handler)
	if len(stored) != 3 || stored[2]["id"] != "new" || stored[2]["revision"] == "" {
		t.Fatalf("expected a new editable record, got %v", stored)
	}
	for i, row := range before {
		if stored[i]["ciphertext"] != row["ciphertext"] || stored[i]["revision"] != row["revision"] {
			t.Fatalf("existing row changed: %v → %v", row, stored[i])
		}
	}
}

func TestVaultImportRejectsInvalidBatchWithoutWriting(t *testing.T) {
	t.Parallel()
	base := `{"items":[` + originalRecord
	second := strings.Replace(originalRecord, "item-1", "item-2", 1)
	for _, tc := range []struct{ name, body, code string }{
		{"missing items", `{}`, "invalid_encrypted_vault_backup"},
		{"null items", `{"items":null}`, "invalid_encrypted_vault_backup"},
		{"unknown envelope field", base + `],"extra":true}`, "invalid_encrypted_vault_backup"},
		{"duplicate member", base + `],"items":[]}`, "invalid_encrypted_vault_backup"},
		{"duplicate item property", base + `,` + strings.Replace(second, `"version":1`, `"version":1,"version":1`, 1) + `]}`, "invalid_encrypted_vault_backup"},
		{"duplicate item id", base + `,` + originalRecord + `]}`, "duplicate_record_id"},
		{"invalid item id", base + `,` + strings.Replace(second, "item-2", "invalid/id", 1) + `]}`, "invalid_record_id"},
		{"invalid nonce", base + `,` + strings.Replace(second, "AAAAAAAAAAAAAAAA", "AQ", 1) + `]}`, "invalid_nonce_length"},
		{"invalid ciphertext", base + `,` + strings.Replace(second, "AAAAAAAAAAAAAAAAAAAAAA", "!", 1) + `]}`, "invalid_ciphertext_must_be_valid_base64"},
		{"invalid version", base + `,` + strings.Replace(second, `"version":1`, `"version":2`, 1) + `]}`, "unsupported_record_version"},
		{"unexpected revision", base + `,` + strings.Replace(second, `"version":1`, `"version":1,"revision":"fixture"`, 1) + `]}`, "invalid_encrypted_vault_backup"},
		{"trailing value", base + `]} {}`, "invalid_encrypted_vault_backup"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			handler := revisionFixture(t)
			if got := vaultRequest(t, handler, http.MethodPost, testImportPath, tc.body); got.Code != http.StatusBadRequest || !strings.Contains(got.Body.String(), `"code":"`+tc.code+`"`) {
				t.Fatalf("import: %d %s; want 400 %s", got.Code, got.Body, tc.code)
			}
			if stored := listVaultRecords(t, handler); len(stored) != 0 {
				t.Fatalf("invalid batch inserted records: %v", stored)
			}
		})
	}
}

func TestVaultImportRequestLimits(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name    string
		body    func() string
		chunked bool
		code    string
	}{
		{"too many rows", func() string { return importBatch(sqlite.MaxVaultItems+1, 16, 0) }, false, "vault_backup_exceeds_batch_limits"},
		{"too many decoded bytes", func() string {
			return importBatch(sqlite.MaxVaultEncryptedBytes/(sqlite.MaxVaultCiphertextSize+sqlite.VaultNonceSize)+1, sqlite.MaxVaultCiphertextSize, 0)
		}, false, "vault_backup_exceeds_batch_limits"},
		{"known body length", func() string { return `{"items":[]}` + strings.Repeat(" ", maxVaultImportBody) }, false, "request_body_too_large"},
		{"unknown body length", func() string { return `{"items":[]}` + strings.Repeat(" ", maxVaultImportBody) }, true, "request_body_too_large"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			handler := revisionFixture(t)
			req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, testImportPath, strings.NewReader(tc.body()))
			req.Header.Set("Origin", "https://example.com")
			req.Header.Set("X-Csrf-Token", "fixture")
			req.AddCookie(testCookie("csrf", "fixture"))
			if tc.chunked {
				req.ContentLength = -1
			}
			got := httptest.NewRecorder()
			handler.ServeHTTP(got, req)
			if got.Code != http.StatusRequestEntityTooLarge || !strings.Contains(got.Body.String(), `"code":"`+tc.code+`"`) {
				t.Fatalf("import: %d %s; want 413 %s", got.Code, got.Body, tc.code)
			}
			if stored := listVaultRecords(t, handler); len(stored) != 0 {
				t.Fatalf("oversized batch inserted %d records", len(stored))
			}
		})
	}
}

func importBatch(count, ciphertextSize, extraBytes int) string {
	ciphertext := encoding.EncodeRawURL(make([]byte, ciphertextSize))
	larger := ""
	if extraBytes > 0 {
		larger = encoding.EncodeRawURL(make([]byte, ciphertextSize+1))
	}
	var body strings.Builder
	body.WriteString(`{"items":[`)
	for n := range count {
		if n != 0 {
			body.WriteByte(',')
		}
		encoded := ciphertext
		if n < extraBytes {
			encoded = larger
		}
		fmt.Fprintf(&body, `{"id":"item-%d","nonce":"AAAAAAAAAAAAAAAA","ciphertext":"%s","version":1}`, n, encoded)
	}
	body.WriteString(`]}`)
	return body.String()
}
