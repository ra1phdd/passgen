package http

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

const (
	itemPath       = itemsPath + "/item-1"
	originalRecord = `{"id":"item-1","nonce":"AAAAAAAAAAAAAAAA","ciphertext":"AAAAAAAAAAAAAAAAAAAAAA","version":1}`
)

func vaultRequest(t *testing.T, handler *Handler, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequestWithContext(t.Context(), method, path, strings.NewReader(body))
	req.Header.Set("Origin", "https://example.com")
	req.Header.Set("X-Csrf-Token", "fixture")
	req.AddCookie(testCookie("csrf", "fixture"))
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, req)
	return response
}

func revisionFixture(t *testing.T) *Handler {
	t.Helper()
	path := filepath.Join(t.TempDir(), "vault.db")
	repo, err := sqlite.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := repo.Close(); err != nil {
			t.Error(err)
		}
	})
	user := sqlite.User{ID: "user-1", Username: "fixture", Role: "user", Status: "active", OpaqueRecord: []byte{1}, CredentialID: []byte{2}, VaultEnvelope: []byte{3}, TOTPSecret: nil, TOTPEnabled: false}
	if err := repo.CreateUser(t.Context(), user); err != nil {
		t.Fatal(err)
	}
	return New(&mockAuthenticator{}, repo, "https://example.com")
}

func listVaultRecords(t *testing.T, handler *Handler) []map[string]any {
	t.Helper()
	resp := vaultRequest(t, handler, http.MethodGet, itemsPath, "")
	var response struct {
		Items []map[string]any `json:"items"`
	}
	if resp.Code != http.StatusOK {
		t.Fatalf("list: %d %s", resp.Code, resp.Body)
	}
	if err := json.Unmarshal(resp.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	return response.Items
}

func TestVaultPutValidatesPathAndEntireBody(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, path, body string
		status, records  int
	}{
		{"matching id and whitespace", itemPath, originalRecord + "\t\n ", 204, 1},
		{"different id", itemsPath + "/item-2", originalRecord, 400, 0},
		{"no id", itemsPath + "/", originalRecord, 400, 0},
		{"not a single segment", itemPath + "/extra", originalRecord, 400, 0},
		{"second object", itemPath, originalRecord + " {}", 400, 0},
		{"incomplete trailer", itemPath, originalRecord + " {", 400, 0},
		{"oversized first object", itemPath, strings.Repeat(" ", 256<<10) + originalRecord, 413, 0},
		{"oversized whitespace", itemPath, originalRecord + strings.Repeat(" ", 256<<10), 413, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			handler := revisionFixture(t)
			if response := vaultRequest(t, handler, http.MethodPut, tc.path, tc.body); response.Code != tc.status {
				t.Errorf("PUT status: %d %s; want %d", response.Code, response.Body, tc.status)
			}
			if got := listVaultRecords(t, handler); len(got) != tc.records {
				t.Errorf("stored records: %v; want count %d", got, tc.records)
			}
		})
	}
}

func TestVaultPutWithMismatchedIDLeavesBothRecordsUnchanged(t *testing.T) {
	t.Parallel()
	handler := revisionFixture(t)
	otherPath := itemsPath + "/item-2"
	for path, record := range map[string]string{itemPath: originalRecord, otherPath: strings.Replace(originalRecord, "item-1", "item-2", 1)} {
		if resp := vaultRequest(t, handler, http.MethodPut, path, record); resp.Code != http.StatusNoContent {
			t.Fatalf("seed %s: %d %s", path, resp.Code, resp.Body)
		}
	}
	before, err := json.Marshal(listVaultRecords(t, handler))
	if err != nil {
		t.Fatal(err)
	}
	if resp := vaultRequest(t, handler, http.MethodPut, otherPath, strings.Replace(originalRecord, "AAAAAAAAAAAAAAAAAAAAAA", "AQEBAQEBAQEBAQEBAQEBAQ", 1)); resp.Code != http.StatusBadRequest {
		t.Errorf("mismatched PUT: %d %s; want 400", resp.Code, resp.Body)
	}
	after, err := json.Marshal(listVaultRecords(t, handler))
	if err != nil || string(after) != string(before) {
		t.Fatalf("readback changed: %s vs %s (%v)", before, after, err)
	}
}

func TestVaultEditUsesExpectedRevision(t *testing.T) {
	t.Parallel()
	handler := revisionFixture(t)
	if got := vaultRequest(t, handler, http.MethodPut, itemPath, originalRecord); got.Code != http.StatusNoContent {
		t.Fatalf("legacy PUT: %d %s", got.Code, got.Body)
	}
	before := listVaultRecords(t, handler)[0]
	revision, _ := before["revision"].(string)
	if revision == "" {
		t.Error("list did not expose a revision for the record")
	}
	edit := func(ciphertext, revision string) *httptest.ResponseRecorder {
		return vaultRequest(t, handler, http.MethodPatch, itemPath, fmt.Sprintf(`{"nonce":"AAAAAAAAAAAAAAAA","ciphertext":%q,"version":1,"revision":%q}`, ciphertext, revision))
	}
	got := edit("AQEBAQEBAQEBAQEBAQEBAQ", revision)
	if got.Code != http.StatusOK {
		t.Fatalf("edit: %d %s; want 200", got.Code, got.Body)
	}
	var result map[string]string
	if err := json.Unmarshal(got.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	after := listVaultRecords(t, handler)[0]
	if result["revision"] == "" || result["revision"] == revision || after["revision"] != result["revision"] || after["version"] != before["version"] {
		t.Fatalf("revision or format mismatch: before %v, edit %v, readback %v", before, result, after)
	}
	if got := edit("AgICAgICAgICAgICAgICAg", revision); got.Code != http.StatusConflict || !strings.Contains(got.Body.String(), `"code":"vault_revision_conflict"`) {
		t.Errorf("stale edit: %d %s; want 409 vault_revision_conflict", got.Code, got.Body)
	}
	current := listVaultRecords(t, handler)[0]
	if current["ciphertext"] != "AQEBAQEBAQEBAQEBAQEBAQ" {
		t.Fatalf("stale edit changed ciphertext: %v", current)
	}
	if got := vaultRequest(t, handler, http.MethodDelete, itemPath, ""); got.Code != http.StatusNoContent {
		t.Fatalf("delete: %d %s", got.Code, got.Body)
	}
	if got := edit("AgICAgICAgICAgICAgICAg", current["revision"].(string)); got.Code != http.StatusConflict {
		t.Errorf("edit after deletion: %d %s; want 409", got.Code, got.Body)
	}
	if items := listVaultRecords(t, handler); len(items) != 0 {
		t.Fatalf("edit resurrected a deleted record: %v", items)
	}
	if got := vaultRequest(t, handler, http.MethodPut, itemPath, originalRecord); got.Code != http.StatusNoContent {
		t.Fatalf("legacy create with reused id: %d %s", got.Code, got.Body)
	}
	if got := edit("AgICAgICAgICAgICAgICAg", revision); got.Code != http.StatusConflict {
		t.Errorf("edit of earlier incarnation: %d %s; want 409", got.Code, got.Body)
	}
}

func TestVaultCreateReplaysOnlyTheSameRecord(t *testing.T) {
	t.Parallel()
	handler := revisionFixture(t)
	create := func(payload string) *httptest.ResponseRecorder {
		return vaultRequest(t, handler, http.MethodPost, itemsPath, payload)
	}
	newItem := create(originalRecord)
	if newItem.Code != http.StatusCreated {
		t.Fatalf("initial create: %d %s; want 201", newItem.Code, newItem.Body)
	}
	retry := create(originalRecord)
	if retry.Code != http.StatusOK || retry.Body.String() != newItem.Body.String() {
		t.Errorf("identical replay: %d %s; want 200 %s", retry.Code, retry.Body, newItem.Body)
	}
	if got := create(strings.Replace(originalRecord, "AAAAAAAAAAAAAAAAAAAAAA", "AQEBAQEBAQEBAQEBAQEBAQ", 1)); got.Code != http.StatusConflict {
		t.Errorf("create with different ciphertext: %d %s; want 409", got.Code, got.Body)
	}
	if items := listVaultRecords(t, handler); len(items) != 1 || items[0]["ciphertext"] != "AAAAAAAAAAAAAAAAAAAAAA" {
		t.Errorf("readback after replay: %v", items)
	}
	if got := vaultRequest(t, handler, http.MethodDelete, itemPath, ""); got.Code != http.StatusNoContent {
		t.Fatalf("delete: %d %s", got.Code, got.Body)
	}
	if got := create(originalRecord); got.Code != http.StatusConflict {
		t.Errorf("create replay after delete: %d %s; want 409", got.Code, got.Body)
	}
	if items := listVaultRecords(t, handler); len(items) != 0 {
		t.Errorf("create replay resurrected deleted record: %v", items)
	}
}
