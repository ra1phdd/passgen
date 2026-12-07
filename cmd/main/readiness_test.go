package main

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestReadinessReflectsDependencyAndDrain(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name     string
		probeErr error
		draining bool
		want     int
	}{
		{name: "healthy", probeErr: nil, draining: false, want: http.StatusOK},
		{name: "storage unavailable", probeErr: errors.New("synthetic storage failure"), draining: false, want: http.StatusServiceUnavailable},
		{name: "draining", probeErr: nil, draining: true, want: http.StatusServiceUnavailable},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			called := false
			h := readinessHandler(func(ctx context.Context) error {
				called = true
				if _, ok := ctx.Deadline(); !ok {
					t.Error("storage check has no deadline")
				}
				return tc.probeErr
			}, func() bool { return tc.draining })
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/ready", http.NoBody))
			if rec.Code != tc.want || called == tc.draining {
				t.Fatalf("readiness status = %d, probe called = %v; want %d, %v", rec.Code, called, tc.want, !tc.draining)
			}
			if rec.Header().Get("Cache-Control") != "no-store" {
				t.Fatal("readiness response must not be cached")
			}
		})
	}
}
