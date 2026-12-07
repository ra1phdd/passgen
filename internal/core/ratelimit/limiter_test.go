package ratelimit

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"golang.org/x/time/rate"
)

func TestLimiter_Allow(t *testing.T) {
	t.Parallel()
	limiter := New(t.Context(), rate.Limit(2), 2)

	if !limiter.Allow("test-ip") {
		t.Error("first request should be allowed")
	}
	if !limiter.Allow("test-ip") {
		t.Error("second request should be allowed")
	}
	if limiter.Allow("test-ip") {
		t.Error("third request should be blocked")
	}

	if !limiter.Allow("other-ip") {
		t.Error("different IP should have separate limit")
	}
}

func TestLimiter_Middleware(t *testing.T) {
	t.Parallel()
	limiter := New(t.Context(), rate.Limit(1), 1)
	getIP := func(r *http.Request) string {
		return r.RemoteAddr
	}

	handler := limiter.Middleware(getIP)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	req1 := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/", nil)
	req1.RemoteAddr = "192.168.1.1:1234"
	rec1 := httptest.NewRecorder()
	handler.ServeHTTP(rec1, req1)
	if rec1.Code != http.StatusOK {
		t.Errorf("first request should pass, got %d", rec1.Code)
	}

	req2 := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/", nil)
	req2.RemoteAddr = "192.168.1.1:1234"
	rec2 := httptest.NewRecorder()
	handler.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusTooManyRequests {
		t.Errorf("second request should be blocked, got %d", rec2.Code)
	}
	if rec2.Header().Get("Content-Type") != "application/json; charset=utf-8" {
		t.Errorf("content type = %q, want JSON", rec2.Header().Get("Content-Type"))
	}
	var payload map[string]string
	if err := json.Unmarshal(rec2.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode error response: %v", err)
	}
	if payload["error"] != "rate limit exceeded" || payload["code"] != "rate_limit_exceeded" {
		t.Errorf("body = %#v, want structured rate-limit error", payload)
	}
}

func TestLimiter_Cleanup(t *testing.T) {
	t.Parallel()
	limiter := newWithCleanup(rate.Limit(10), 10, time.Millisecond*50)

	limiter.Allow("test-ip")
	last := limiter.last["test-ip"]
	limiter.expire(last.Add(limiter.cleanup - time.Nanosecond))
	if len(limiter.limiters) != 1 {
		t.Fatal("an entry before its deadline was removed")
	}

	limiter.expire(last.Add(limiter.cleanup))
	if len(limiter.limiters) != 0 || len(limiter.last) != 0 {
		t.Error("an expired entry and its last-use timestamp should both be removed")
	}
}
