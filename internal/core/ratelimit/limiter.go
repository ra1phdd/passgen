package ratelimit

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"golang.org/x/time/rate"
)

// Limiter provides IP-based rate limiting for HTTP endpoints.
type Limiter struct {
	mu       sync.RWMutex
	limiters map[string]*rate.Limiter
	rate     rate.Limit
	burst    int
	cleanup  time.Duration
	last     map[string]time.Time
}

// New creates a rate limiter that allows r requests per second with burst b.
// Cleanup stops when ctx is canceled.
func New(ctx context.Context, r rate.Limit, burst int) *Limiter {
	limiter := newWithCleanup(r, burst, 10*time.Minute)
	go limiter.cleanupLoop(ctx)
	return limiter
}

func newWithCleanup(r rate.Limit, burst int, cleanup time.Duration) *Limiter {
	return &Limiter{
		mu:       sync.RWMutex{},
		limiters: make(map[string]*rate.Limiter),
		rate:     r,
		burst:    burst,
		cleanup:  cleanup,
		last:     make(map[string]time.Time),
	}
}

func (l *Limiter) getLimiter(key string) *rate.Limiter {
	l.mu.Lock()
	defer l.mu.Unlock()

	limiter, exists := l.limiters[key]
	if !exists {
		limiter = rate.NewLimiter(l.rate, l.burst)
		l.limiters[key] = limiter
	}
	l.last[key] = time.Now()
	return limiter
}

// Allow checks if a request from the given key should be allowed.
func (l *Limiter) Allow(key string) bool {
	return l.getLimiter(key).Allow()
}

func (l *Limiter) cleanupLoop(ctx context.Context) {
	ticker := time.NewTicker(l.cleanup)
	defer ticker.Stop()
	for {
		select {
		case now := <-ticker.C:
			l.expire(now)
		case <-ctx.Done():
			return
		}
	}
}

func (l *Limiter) expire(now time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for key, lastSeen := range l.last {
		if now.Sub(lastSeen) >= l.cleanup {
			delete(l.limiters, key)
			delete(l.last, key)
		}
	}
}

// Middleware returns an HTTP middleware that rate limits requests by IP.
func (l *Limiter) Middleware(getIP func(*http.Request) string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ip := getIP(r)
			if ip == "" {
				ip = "unknown"
			}
			if !l.Allow(ip) {
				w.Header().Set("Content-Type", "application/json; charset=utf-8")
				w.Header().Set("Cache-Control", "no-store")
				w.WriteHeader(http.StatusTooManyRequests)
				if err := json.NewEncoder(w).Encode(map[string]string{
					"error": "rate limit exceeded",
					"code":  "rate_limit_exceeded",
				}); err != nil {
					return
				}
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
