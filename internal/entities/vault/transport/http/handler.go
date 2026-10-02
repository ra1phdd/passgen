package http

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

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
		if r.Header.Get("Origin") != h.publicOrigin || r.Header.Get("X-Csrf-Token") == "" || cookie(r, "csrf") != r.Header.Get("X-Csrf-Token") {
			writeError(w, http.StatusForbidden, "request rejected")
			return
		}
	}
	user, _, err := h.auth.ValidateSession(r.Context(), cookie(r, "session"))
	if err != nil {
		writeError(w, http.StatusUnauthorized, "sign in required")
		return
	}
	if !canAccessVault(user) {
		writeError(w, http.StatusForbidden, "administrator two-factor setup required")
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
		http.NotFound(w, r)
	}
}

func canAccessVault(user sqlite.User) bool {
	return user.Role != "admin" || user.TOTPEnabled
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
		response = append(response, itemDTO{ID: item.ID, Nonce: encode(item.Nonce), Ciphertext: encode(item.Ciphertext), Version: item.Version})
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": response, "envelope": encode(user.VaultEnvelope)})
}

func (h *Handler) put(w http.ResponseWriter, r *http.Request, user sqlite.User) {
	var item itemDTO
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&item); err != nil || item.ID == "" || len(item.Nonce) == 0 || len(item.Ciphertext) == 0 {
		writeError(w, http.StatusBadRequest, "invalid encrypted record")
		return
	}

	// P2 fix: validate base64 decoding
	nonce := decode(item.Nonce)
	if len(nonce) == 0 {
		writeError(w, http.StatusBadRequest, "invalid nonce: must be valid base64")
		return
	}

	ciphertext := decode(item.Ciphertext)
	if len(ciphertext) == 0 {
		writeError(w, http.StatusBadRequest, "invalid ciphertext: must be valid base64")
		return
	}

	if err := h.repo.Put(r.Context(), user.ID, sqlite.Item{ID: item.ID, Nonce: nonce, Ciphertext: ciphertext, Version: item.Version}); err != nil {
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

func encode(value []byte) string { return base64.RawURLEncoding.EncodeToString(value) }

func decode(value string) []byte {
	decoded, err := base64.RawURLEncoding.DecodeString(value)
	if err != nil {
		return nil
	}
	return decoded
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		return
	}
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}
