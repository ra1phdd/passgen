package ratelimit

import (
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
func New(r rate.Limit, burst int) *Limiter {
	return newWithCleanup(r, burst, time.Minute*10)
}

func newWithCleanup(r rate.Limit, burst int, cleanup time.Duration) *Limiter {
	limiter := &Limiter{
		mu:       sync.RWMutex{},
		limiters: make(map[string]*rate.Limiter),
		rate:     r,
		burst:    burst,
		cleanup:  cleanup,
		last:     make(map[string]time.Time),
	}
	go limiter.cleanupLoop()
	return limiter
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

func (l *Limiter) cleanupLoop() {
	ticker := time.NewTicker(l.cleanup)
	defer ticker.Stop()
	for range ticker.C {
		l.mu.Lock()
		now := time.Now()
		for key, lastSeen := range l.last {
			if now.Sub(lastSeen) > l.cleanup {
				delete(l.limiters, key)
				delete(l.last, key)
			}
		}
		l.mu.Unlock()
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
				http.Error(w, `{"error":"rate limit exceeded"}`, http.StatusTooManyRequests)
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}
