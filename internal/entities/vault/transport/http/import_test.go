package http

import (
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/ra1phdd/passgen/internal/core/encoding"
	"github.com/ra1phdd/passgen/internal/entities/auth/service"
	authhttp "github.com/ra1phdd/passgen/internal/entities/auth/transport/http"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

const testImportPath = "/api/vault/import"
const emptyVaultSnapshot = "47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU"

func TestVaultImportSnapshotDoesNotReplaceAuthorization(t *testing.T) {
	t.Parallel()
	base := revisionFixture(t)
	repo, ok := base.repo.(*sqlite.Repository)
	if !ok {
		t.Fatal("expected the fixture with a SQLite repository")
	}
	const origin = "https://example.com"
	const session = "fixture-session"
	const csrf = "fixture-csrf"
	now := time.Now()
	if err := repo.CreateSession(t.Context(), sqlite.Session{ID: "session-id", UserID: "user-1", TokenHash: service.HashToken(session), CSRFHash: service.HashToken(csrf), CreatedAt: now, LastSeenAt: now, ExpiresAt: now.Add(time.Hour), MFAVerified: false}); err != nil {
		t.Fatal(err)
	}
	auth := service.New(repo, nil, service.Config{SessionIdle: time.Minute, SessionAbsolute: time.Hour, SetupTTL: 0, InviteTTL: 0}, nil)
	authHandler := authhttp.New(auth, repo, nil, nil, authhttp.Config{PublicOrigin: origin, SessionIdle: time.Minute, SessionAbsolute: time.Hour, InviteTTL: 0, CookieSecure: true, TLSEnabled: true})
	handler := authHandler.Middleware(New(auth, repo, origin))
	for _, tc := range []struct{ name, origin, session, csrf, code string }{
		{"missing origin", "", session, csrf, "origin_mismatch"},
		{"missing csrf", origin, session, "", "csrf_invalid"},
		{"missing session", origin, "", csrf, "csrf_invalid"},
		{"missing master proof", origin, session, csrf, "vault_import_proof_required"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			request := httptest.NewRequestWithContext(t.Context(), http.MethodPost, testImportPath, strings.NewReader(`{"items":[`+originalRecord+`]}`))
			request.Header.Set("Origin", tc.origin)
			request.Header.Set("X-Csrf-Token", tc.csrf)
			request.AddCookie(testCookie("session", tc.session))
			request.AddCookie(testCookie("csrf", tc.csrf))
			request.Header.Set("X-Vault-Import-Snapshot", emptyVaultSnapshot)
			got := httptest.NewRecorder()
			handler.ServeHTTP(got, request)
			if got.Code != http.StatusForbidden || !strings.Contains(got.Body.String(), `"code":"`+tc.code+`"`) {
				t.Errorf("guarded import: %d %s; want 403 %s", got.Code, got.Body, tc.code)
			}
			if rows := listVaultRecords(t, base); len(rows) != 0 {
				t.Fatalf("unauthorized import added %d rows", len(rows))
			}
		})
	}
}

func TestVaultImportSnapshotRejectsMalformedHeader(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name   string
		values []string
	}{
		{"empty", []string{""}},
		{"short", []string{emptyVaultSnapshot[1:]}},
		{"invalid alphabet", []string{"/" + emptyVaultSnapshot[1:]}},
		{"padded", []string{emptyVaultSnapshot + "="}},
		{"noncanonical trailing bits", []string{emptyVaultSnapshot[:42] + "V"}},
		{"repeated", []string{emptyVaultSnapshot, emptyVaultSnapshot}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			handler := revisionFixture(t)
			got := vaultImportWithSnapshots(t, handler, `{"items":[`+originalRecord+`]}`, tc.values...)
			if got.Code != http.StatusBadRequest || !strings.Contains(got.Body.String(), `"code":"invalid_vault_import_snapshot"`) {
				t.Errorf("invalid snapshot: %d %s", got.Code, got.Body)
			}
			if rows := listVaultRecords(t, handler); len(rows) != 0 {
				t.Fatalf("invalid snapshot added %d rows", len(rows))
			}
		})
	}
}

func TestVaultImportSnapshotRejectsChangedRevision(t *testing.T) {
	t.Parallel()
	handler := revisionFixture(t)
	if got := vaultRequest(t, handler, http.MethodPost, itemsPath, originalRecord); got.Code != http.StatusCreated {
		t.Fatalf("seed: %d %s", got.Code, got.Body)
	}
	beforeEdit := importSnapshotForSingleRecord(t, handler)
	changed := strings.Replace(originalRecord, "AAAAAAAAAAAAAAAAAAAAAA", "AQEBAQEBAQEBAQEBAQEBAQ", 1)
	if got := vaultRequest(t, handler, http.MethodPut, itemPath, changed); got.Code != http.StatusNoContent {
		t.Fatalf("edit: %d %s", got.Code, got.Body)
	}
	afterEdit := importSnapshotForSingleRecord(t, handler)
	fresh := strings.Replace(originalRecord, "item-1", "new", 1)
	for _, body := range []string{`{"items":[` + fresh + `]}`, `{"items":[]}`} {
		got := vaultImportWithSnapshots(t, handler, body, beforeEdit)
		if got.Code != http.StatusConflict || !strings.Contains(got.Body.String(), `"code":"vault_import_snapshot_changed"`) {
			t.Errorf("stale import for %s: %d %s", body, got.Code, got.Body)
		}
	}
	if durable := importSnapshotForSingleRecord(t, handler); durable != afterEdit {
		t.Fatal("stale import changed the vault")
	}
	if got := vaultImportWithSnapshots(t, handler, `{"items":[]}`, afterEdit); got.Code != http.StatusOK || strings.TrimSpace(got.Body.String()) != `{"added":0,"skipped":0,"conflicts":0}` {
		t.Fatalf("matching empty import: %d %s", got.Code, got.Body)
	}
	if got := vaultImportWithSnapshots(t, handler, `{"items":[`+fresh+`]}`, afterEdit); got.Code != http.StatusOK || strings.TrimSpace(got.Body.String()) != `{"added":1,"skipped":0,"conflicts":0}` {
		t.Fatalf("matching import: %d %s", got.Code, got.Body)
	}
	if rows := listVaultRecords(t, handler); len(rows) != 2 || rows[1]["id"] != "new" {
		t.Fatalf("matching import did not add the row: %v", rows)
	}
}

func importSnapshotForSingleRecord(t *testing.T, handler *Handler) string {
	t.Helper()
	rows := listVaultRecords(t, handler)
	if len(rows) != 1 {
		t.Fatalf("want one row, got %d", len(rows))
	}
	var frame []byte
	for _, key := range []string{"id", "revision"} {
		value, ok := rows[0][key].(string)
		if !ok || value == "" {
			t.Fatalf("missing %s", key)
		}
		frame = binary.BigEndian.AppendUint32(frame, uint32(len(value)))
		frame = append(frame, value...)
	}
	digest := sha256.Sum256(frame)
	return encoding.EncodeRawURL(digest[:])
}

func vaultImportWithSnapshots(t *testing.T, handler *Handler, body string, snapshots ...string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, testImportPath, strings.NewReader(body))
	req.Header.Set("Origin", "https://example.com")
	req.Header.Set("X-Csrf-Token", "fixture")
	req.AddCookie(testCookie("csrf", "fixture"))
	for _, snapshot := range snapshots {
		req.Header.Add("X-Vault-Import-Snapshot", snapshot)
	}
	got := httptest.NewRecorder()
	handler.ServeHTTP(got, req)
	return got
}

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
