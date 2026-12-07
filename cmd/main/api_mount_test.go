package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestAPIPrefixIsRemovedBeforeDispatch(t *testing.T) {
	t.Parallel()
	api := http.NewServeMux()
	api.HandleFunc("POST /api/auth/login/start", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusAccepted)
	})
	for _, tc := range []struct {
		prefix string
		path   string
		want   int
	}{
		{prefix: "", path: "/api/auth/login/start", want: http.StatusAccepted},
		{prefix: "/passgen", path: "/passgen/api/auth/login/start", want: http.StatusAccepted},
		{prefix: "/passgen", path: "/passgen-other/api/auth/login/start", want: http.StatusNotFound},
		{prefix: "/passgen", path: "/api/auth/login/start", want: http.StatusNotFound},
	} {
		t.Run(tc.prefix+":"+tc.path, func(t *testing.T) {
			t.Parallel()
			rec := httptest.NewRecorder()
			h := mountAPI(tc.prefix, api)
			h.ServeHTTP(rec, httptest.NewRequestWithContext(t.Context(), http.MethodPost, tc.path, http.NoBody))
			if rec.Code != tc.want {
				t.Fatalf("mountAPI returned %d; want %d", rec.Code, tc.want)
			}
		})
	}
}
