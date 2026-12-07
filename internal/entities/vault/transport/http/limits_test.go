package http

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

func TestVaultWriteFormatLimits(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name                 string
		id                   string
		nonce, size, version int
		status               int
	}{
		{"largest supported", strings.Repeat("x", 128), 12, 4096, 1, 201},
		{"short nonce", "item", 11, 16, 1, 400},
		{"long nonce", "item", 13, 16, 1, 400},
		{"short ciphertext", "item", 12, 15, 1, 400},
		{"large ciphertext", "item", 12, 4097, 1, 400},
		{"unsupported version", "item", 12, 16, 2, 400},
		{"legacy implicit version", "item", 12, 16, 0, 201},
		{"id byte limit", strings.Repeat("я", 65), 12, 16, 1, 400},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			handler := revisionFixture(t)
			body := fmt.Sprintf(`{"id":%q,"nonce":%q,"ciphertext":%q,"version":%d}`, tc.id,
				base64.RawURLEncoding.EncodeToString(make([]byte, tc.nonce)),
				base64.RawURLEncoding.EncodeToString(make([]byte, tc.size)), tc.version)
			response := vaultRequest(t, handler, http.MethodPost, itemsPath, body)
			if response.Code != tc.status {
				t.Fatalf("write = %d, want %d: %s", response.Code, tc.status, response.Body)
			}
			want := 0
			if tc.status == http.StatusCreated {
				want = 1
			}
			if got := len(listVaultRecords(t, handler)); got != want {
				t.Fatalf("stored %d rows, want %d", got, want)
			}
		})
	}
}

func TestVaultImportAllowsBoundedSavedRecordOverhead(t *testing.T) {
	t.Parallel()
	handler := revisionFixture(t)
	id := "saved-" + strings.Repeat("A", 43)
	makeBatch := func(id string, size int) string {
		return fmt.Sprintf(`{"items":[{"id":%q,"nonce":%q,"ciphertext":%q,"version":1}]}`, id,
			base64.RawURLEncoding.EncodeToString(make([]byte, 12)), base64.RawURLEncoding.EncodeToString(make([]byte, size)))
	}
	if got := vaultRequest(t, handler, http.MethodPost, testImportPath, makeBatch(id, 4300)); got.Code != http.StatusOK {
		t.Fatalf("import = %d: %s", got.Code, got.Body)
	}
	if got := vaultRequest(t, handler, http.MethodPost, testImportPath, makeBatch(id, 5121)); got.Code != http.StatusBadRequest {
		t.Fatalf("oversize saved import = %d", got.Code)
	}
	if got := vaultRequest(t, handler, http.MethodPost, testImportPath, makeBatch("ordinary", 4300)); got.Code != http.StatusBadRequest {
		t.Fatalf("oversize ordinary import = %d", got.Code)
	}
	rows := listVaultRecords(t, handler)
	if len(rows) != 1 || rows[0]["id"] != id || rows[0]["ciphertext"] != base64.RawURLEncoding.EncodeToString(make([]byte, 4300)) {
		t.Fatalf("imported saved row not visible: %d rows", len(rows))
	}
}

func TestVaultListPagination(t *testing.T) {
	t.Parallel()
	handler := revisionFixture(t)
	repo := handler.repo.(*sqlite.Repository)
	for _, record := range []struct{ id, payload string }{{"a", "one"}, {"b", strings.Repeat("x", 4097)}, {"c", "three"}} {
		if err := repo.Put(t.Context(), "user-1", sqlite.Item{ID: record.id, Nonce: []byte("fixture"), Ciphertext: []byte(record.payload), Version: 1, Revision: ""}); err != nil {
			t.Fatal(err)
		}
	}
	type page struct {
		Items      []itemDTO `json:"items"`
		NextCursor string    `json:"next_cursor"`
		Unreadable int       `json:"unreadable"`
	}
	get := func(query string, status int) page {
		t.Helper()
		resp := vaultRequest(t, handler, http.MethodGet, itemsPath+query, "")
		if resp.Code != status {
			t.Fatalf("GET %s = %d, want %d", query, resp.Code, status)
		}
		var result page
		if err := json.Unmarshal(resp.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	first := get("?limit=1", 200)
	if len(first.Items) != 1 || first.Items[0].ID != "a" || first.NextCursor == "" || first.Unreadable != 0 {
		t.Fatalf("first page: %d rows, cursor %q, unreadable %d", len(first.Items), first.NextCursor, first.Unreadable)
	}
	second := get("?limit=1&cursor="+first.NextCursor, 200)
	if len(second.Items) != 0 || second.Items == nil || second.Unreadable != 1 || second.NextCursor == "" || second.NextCursor == first.NextCursor {
		t.Fatalf("unreadable page: %+v", second)
	}
	last := get("?limit=1&cursor="+second.NextCursor, 200)
	if len(last.Items) != 1 || last.Items[0].ID != "c" || last.NextCursor != "" || last.Unreadable != 0 {
		t.Fatalf("final page: %+v", last)
	}
	get("?limit=65", 400)
	get("?limit=1&cursor=invalid", 400)
	get("", 413)
	stored, err := repo.List(t.Context(), "user-1")
	if err != nil || len(stored) != 3 || len(stored[1].Ciphertext) != 4097 {
		t.Fatalf("storage changed: %d rows (%v)", len(stored), err)
	}
}
