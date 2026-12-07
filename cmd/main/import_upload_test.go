package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestSlowVaultImportAcrossListeners(t *testing.T) {
	t.Parallel()
	const base = "/passgen"
	const batch = `{"items":[{"id":"fixture","nonce":"AAAAAAAAAAAAAAAA","ciphertext":"AAAAAAAAAAAAAAAAAAAAAA","version":1}]}`
	vault := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		if err != nil {
			http.Error(w, "could not read upload", http.StatusBadRequest)
			return
		}
		if string(body) != batch {
			http.Error(w, "unexpected upload", http.StatusBadRequest)
			return
		}
		w.WriteHeader(http.StatusAccepted)
	})
	api := http.NewServeMux()
	registerVaultRoutes(api, func(next http.Handler) http.Handler { return next }, vault)
	backend := newShortTimeoutServer(t, mountAPI(base, api))
	frontendHandler, err := newFrontendHandler(t.TempDir(), backend.URL, base, false)
	if err != nil {
		t.Fatal(err)
	}
	frontend := newShortTimeoutServer(t, frontendHandler)
	for _, tc := range []struct {
		name string
		url  string
		path string
		want int
	}{
		{name: "backend import", url: backend.URL, path: "/api/vault/import", want: http.StatusAccepted},
		{name: "frontend import", url: frontend.URL, path: "/api/vault/import", want: http.StatusAccepted},
		{name: "backend sibling", url: backend.URL, path: "/api/vault/items", want: http.StatusBadRequest},
		{name: "frontend sibling", url: frontend.URL, path: "/api/vault/items", want: http.StatusBadGateway},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			reader, writer := io.Pipe()
			t.Cleanup(func() {
				if err := writer.Close(); err != nil {
					t.Error(err)
				}
			})
			uploaded := make(chan struct{})
			t.Cleanup(func() { <-uploaded })
			go func() {
				defer close(uploaded)
				_, err := io.WriteString(writer, batch[:10])
				if err == nil {
					time.Sleep(600 * time.Millisecond)
					_, err = io.WriteString(writer, batch[10:])
				}
				if closeErr := writer.CloseWithError(err); closeErr != nil {
					t.Error(closeErr)
				}
			}()
			t.Cleanup(func() {
				if err := reader.Close(); err != nil {
					t.Error(err)
				}
			})
			request, err := http.NewRequestWithContext(t.Context(), http.MethodPost, tc.url+base+tc.path, reader)
			if err != nil {
				t.Fatal(err)
			}
			request.ContentLength = int64(len(batch))
			client := backend.Client()
			if tc.url == frontend.URL {
				client = frontend.Client()
			}
			response, err := client.Do(request)
			if err != nil {
				if tc.want == http.StatusAccepted {
					t.Fatal(err)
				}
				return // A sibling may exhaust its unmodified write deadline before it can reply.
			}
			defer func() {
				if err := response.Body.Close(); err != nil {
					t.Error(err)
				}
			}()
			// With two short deadlines racing, the frontend may receive the backend's
			// body-read error instead of reporting its own upstream timeout.
			if response.StatusCode != tc.want && (tc.want != http.StatusBadGateway || response.StatusCode != http.StatusBadRequest) {
				body, err := io.ReadAll(response.Body)
				t.Fatalf("status = %d, want %d; response = %q, read error = %v", response.StatusCode, tc.want, strings.TrimSpace(string(body)), err)
			}
		})
	}
}

func newShortTimeoutServer(t *testing.T, handler http.Handler) *httptest.Server {
	t.Helper()
	server := httptest.NewUnstartedServer(handler)
	server.Config.ReadHeaderTimeout = 300 * time.Millisecond
	server.Config.ReadTimeout = 300 * time.Millisecond
	server.Config.WriteTimeout = 450 * time.Millisecond
	server.Start()
	server.Client().Timeout = 4 * time.Second
	t.Cleanup(server.Close)
	return server
}
