package http

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/ra1phdd/passgen/internal/core/encoding"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

const maxCiphertextSize = 4 << 10 // 4KB per item

type Authenticator interface {
	ValidateSession(ctx context.Context, token string) (sqlite.User, sqlite.Session, error)
}

type Repository interface {
	List(ctx context.Context, userID string) ([]sqlite.Item, error)
	Put(ctx context.Context, userID string, item sqlite.Item) error
	Delete(ctx context.Context, userID, itemID string) error
}

// Handler provides owner-scoped encrypted vault storage endpoints.
type Handler struct {
	auth         Authenticator
	repo         Repository
	publicOrigin string
}

// New creates a vault API handler.
func New(auth Authenticator, repo Repository, publicOrigin string) *Handler {
	return &Handler{auth: auth, repo: repo, publicOrigin: publicOrigin}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		if r.Header.Get("Origin") != h.publicOrigin {
			writeErrorCode(w, http.StatusForbidden, "origin_mismatch", "Origin header is missing or does not match the configured public origin")
			return
		}
		csrf := r.Header.Get("X-Csrf-Token")
		if csrf == "" || cookie(r, "csrf") != csrf {
			writeErrorCode(w, http.StatusForbidden, "csrf_invalid", "CSRF token is missing or invalid; reload the page and sign in again")
			return
		}
	}
	user, _, err := h.auth.ValidateSession(r.Context(), cookie(r, "session"))
	if err != nil {
		writeError(w, http.StatusUnauthorized, "sign in required")
		return
	}
	switch {
	case r.Method == http.MethodGet && r.URL.Path == "/api/vault/items":
		h.list(w, r, user)
	case r.Method == http.MethodPut && strings.HasPrefix(r.URL.Path, "/api/vault/items/"):
		h.put(w, r, user)
	case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/api/vault/items/"):
		h.delete(w, r, user)
	default:
		writeErrorCode(w, http.StatusNotFound, "vault_route_not_found", "No vault endpoint matches the requested method and path; check the URL and HTTP method")
	}
}

type itemDTO struct {
	ID         string `json:"id"`
	Nonce      string `json:"nonce"`
	Ciphertext string `json:"ciphertext"`
	Version    int    `json:"version"`
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request, user sqlite.User) {
	items, err := h.repo.List(r.Context(), user.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "cannot load vault")
		return
	}
	response := make([]itemDTO, 0, len(items))
	for _, item := range items {
		response = append(response, itemDTO{ID: item.ID, Nonce: encoding.EncodeRawURL(item.Nonce), Ciphertext: encoding.EncodeRawURL(item.Ciphertext), Version: item.Version})
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": response, "envelope": encoding.EncodeRawURL(user.VaultEnvelope)})
}

func (h *Handler) put(w http.ResponseWriter, r *http.Request, user sqlite.User) {
	var item itemDTO
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&item); err != nil || item.ID == "" || len(item.Nonce) == 0 || len(item.Ciphertext) == 0 {
		writeError(w, http.StatusBadRequest, "invalid encrypted record")
		return
	}

	// Validate base64 decoding with explicit error handling
	nonce, err := encoding.DecodeRawURL(item.Nonce)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid nonce: must be valid base64")
		return
	}

	ciphertext, err := encoding.DecodeRawURL(item.Ciphertext)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid ciphertext: must be valid base64")
		return
	}

	// Check ciphertext size
	if len(ciphertext) > maxCiphertextSize {
		writeError(w, http.StatusBadRequest, "ciphertext too large")
		return
	}

	if err := h.repo.Put(r.Context(), user.ID, sqlite.Item{ID: item.ID, Nonce: nonce, Ciphertext: ciphertext, Version: item.Version}); err != nil {
		if errors.Is(err, sqlite.ErrVaultFull) {
			writeError(w, http.StatusForbidden, "vault is full")
			return
		}
		writeError(w, http.StatusInternalServerError, "cannot save vault record")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) delete(w http.ResponseWriter, r *http.Request, user sqlite.User) {
	id := strings.TrimPrefix(r.URL.Path, "/api/vault/items/")
	if id == "" || strings.Contains(id, "/") {
		writeError(w, http.StatusBadRequest, "invalid record id")
		return
	}
	if err := h.repo.Delete(r.Context(), user.ID, id); err != nil {
		writeError(w, http.StatusInternalServerError, "cannot remove vault record")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func cookie(r *http.Request, name string) string {
	value, err := r.Cookie(name)
	if err != nil {
		return ""
	}
	return value.Value
}

// encode and decode functions removed - using encoding package instead

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		return
	}
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message, "code": debugErrorCode(message)})
}

func writeErrorCode(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]string{"error": message, "code": code})
}

func debugErrorCode(message string) string {
	switch strings.ToLower(message) {
	case "неверный логин или пароль":
		return "invalid_credentials"
	case "код введён неверно":
		return "invalid_totp"
	}

	var code strings.Builder
	lastUnderscore := false
	for _, char := range strings.ToLower(message) {
		if char >= 'a' && char <= 'z' || char >= '0' && char <= '9' {
			code.WriteRune(char)
			lastUnderscore = false
		} else if code.Len() > 0 && !lastUnderscore {
			code.WriteByte('_')
			lastUnderscore = true
		}
	}
	slug := strings.Trim(code.String(), "_")
	if slug == "" {
		return "http_error"
	}
	if len(slug) > 64 {
		slug = slug[:64]
	}
	return slug
}
