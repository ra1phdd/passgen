package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"time"
)

const vaultImportPath = "/api/vault/import"

func registerVaultRoutes(api *http.ServeMux, authorize func(http.Handler) http.Handler, vault http.Handler) {
	api.Handle("/api/vault/", authorize(vault))
	// The short listener deadlines apply until the session, CSRF, and one-time
	// proof have been checked from the headers. Only this upload gets more time.
	api.Handle("POST "+vaultImportPath, authorize(withVaultImportTimeouts(vault, time.Minute, 85*time.Second)))
}

func withVaultImportTimeouts(next http.Handler, readTimeout, writeTimeout time.Duration) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		now := time.Now()
		controller := http.NewResponseController(w)
		if err := errors.Join(controller.SetReadDeadline(now.Add(readTimeout)), controller.SetWriteDeadline(now.Add(writeTimeout))); err != nil {
			slog.ErrorContext(r.Context(), "set vault import deadlines", "error", err)
			http.Error(w, "service unavailable", http.StatusServiceUnavailable)
			return
		}
		// Leave room for the error response if the import work reaches its deadline.
		ctx, cancel := context.WithDeadline(r.Context(), now.Add(writeTimeout-5*time.Second))
		defer cancel()
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}
