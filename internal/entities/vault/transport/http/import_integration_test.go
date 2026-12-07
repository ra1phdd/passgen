//go:build integration

package http

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

func TestVaultImportAcceptsFullVault(t *testing.T) {
	t.Parallel()
	const ciphertextSize = sqlite.MaxVaultEncryptedBytes/sqlite.MaxVaultItems - sqlite.VaultNonceSize
	backup := importBatch(sqlite.MaxVaultItems, ciphertextSize, sqlite.MaxVaultEncryptedBytes%sqlite.MaxVaultItems)
	handler := revisionFixture(t)
	server := httptest.NewUnstartedServer(handler)
	server.Config.ReadHeaderTimeout = 10 * time.Second
	server.Config.ReadTimeout = 15 * time.Second
	server.Config.WriteTimeout = 30 * time.Second
	server.Start()
	t.Cleanup(server.Close)
	client := server.Client()
	client.Timeout = 25 * time.Second // Match the browser's request budget.

	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, server.URL+testImportPath, strings.NewReader(backup))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Origin", "https://example.com")
	req.Header.Set("X-Csrf-Token", "fixture")
	req.Header.Set("X-Vault-Import-Snapshot", emptyVaultSnapshot)
	req.AddCookie(testCookie("csrf", "fixture"))
	started := time.Now()
	response, err := client.Do(req)
	if err != nil {
		t.Fatalf("full import after %v: %v", time.Since(started), err)
	}
	defer func() {
		if err := response.Body.Close(); err != nil {
			t.Error(err)
		}
	}()
	body, err := io.ReadAll(response.Body)
	t.Logf("full import HTTP round trip: %v", time.Since(started))
	if err != nil || response.StatusCode != http.StatusOK || strings.TrimSpace(string(body)) != `{"added":10000,"skipped":0,"conflicts":0}` {
		t.Fatalf("full import: %d %s (%v)", response.StatusCode, body, err)
	}

	fresh := strings.Replace(originalRecord, "item-1", "fresh", 1)
	if got := vaultRequest(t, handler, http.MethodPost, testImportPath, `{"items":[`+fresh+`]}`); got.Code != http.StatusForbidden || !strings.Contains(got.Body.String(), `"code":"vault_is_full"`) {
		t.Fatalf("new record in a full vault: %d %s", got.Code, got.Body)
	}
}
