package middleware

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestGetClientIPUsesForwardedHeaderOnlyFromTrustedProxy(t *testing.T) {
	t.Parallel()
	tests := []struct {
		name       string
		remoteAddr string
		cidrs      string
		want       string
	}{
		{name: "trusted proxy", remoteAddr: "172.18.0.4:8080", cidrs: "172.16.0.0/12", want: "198.51.100.10"},
		{name: "untrusted sender", remoteAddr: "203.0.113.5:8080", cidrs: "172.16.0.0/12", want: "203.0.113.5"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			r := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "https://passgen.example", nil)
			r.RemoteAddr = tt.remoteAddr
			r.Header.Set("X-Forwarded-For", "198.51.100.10")
			if got := GetClientIP(r, true, tt.cidrs); got != tt.want {
				t.Fatalf("GetClientIP() = %q, want %q", got, tt.want)
			}
		})
	}
}
