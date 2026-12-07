package http

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"unicode"

	"github.com/google/uuid"
	"github.com/ra1phdd/passgen/internal/core/encoding"
	"github.com/ra1phdd/passgen/internal/entities/auth/service"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

const minCiphertextSize = 16 // AES-GCM authentication tag
const itemsPath = "/api/vault/items"

type Authenticator interface {
	ValidateSession(ctx context.Context, token string) (sqlite.User, sqlite.Session, error)
}

type Repository interface {
	ListPage(ctx context.Context, userID string, query sqlite.VaultPageQuery) (sqlite.VaultPage, error)
	Put(ctx context.Context, userID string, item sqlite.Item) error
	CreateItem(ctx context.Context, userID string, item sqlite.Item) (string, bool, error)
	UpdateItem(ctx context.Context, userID string, item sqlite.Item) (string, error)
	Delete(ctx context.Context, userID, itemID string) error
}

// Handler provides owner-scoped encrypted vault storage endpoints.
type Handler struct {
	auth         Authenticator
	repo         Repository
	importer     vaultImporter
	publicOrigin string
}

// New creates a vault API handler.
func New(auth Authenticator, repo interface {
	Repository
	vaultImporter
}, publicOrigin string) *Handler {
	return &Handler{auth: auth, repo: repo, importer: repo, publicOrigin: publicOrigin}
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
	user, _, verified := service.VerifiedSessionFromContext(r.Context())
	var err error
	if !verified {
		user, _, err = h.auth.ValidateSession(r.Context(), cookie(r, "session"))
	}
	if err != nil {
		if errors.Is(err, service.ErrInfrastructure) {
			writeVaultUnavailable(w, r, "validate session", err)
			return
		}
		writeError(w, http.StatusUnauthorized, "sign in required")
		return
	}
	switch {
	case r.Method == http.MethodGet && r.URL.Path == itemsPath:
		h.list(w, r, user)
	case r.Method == http.MethodPost && r.URL.Path == itemsPath:
		h.writeItem(w, r, user)
	case r.Method == http.MethodPost && r.URL.Path == importPath:
		h.importVault(w, r, user.ID)
	case (r.Method == http.MethodPut || r.Method == http.MethodPatch) && strings.HasPrefix(r.URL.Path, itemsPath+"/"):
		h.writeItem(w, r, user)
	case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, itemsPath+"/"):
		h.delete(w, r, user)
	default:
		writeErrorCode(w, http.StatusNotFound, "vault_route_not_found", "No vault endpoint matches the requested method and path; check the URL and HTTP method")
	}
}

type encryptedItemDTO struct {
	ID         string `json:"id"`
	Nonce      string `json:"nonce"`
	Ciphertext string `json:"ciphertext"`
	Version    int    `json:"version"`
}

type itemDTO struct {
	encryptedItemDTO

	Revision string `json:"revision,omitempty"`
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request, user sqlite.User) {
	query, err := vaultPageQuery(r.URL.RawQuery)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid vault pagination")
		return
	}
	page, err := h.repo.ListPage(r.Context(), user.ID, query)
	if err != nil {
		writeVaultUnavailable(w, r, "list vault", err)
		return
	}
	if query.Legacy && (page.NextCursor != 0 || page.Unreadable != 0) {
		writeErrorCode(w, http.StatusRequestEntityTooLarge, "vault_pagination_required", "reload with a client that supports paginated vault listings")
		return
	}
	response := make([]itemDTO, 0, len(page.Items))
	for _, item := range page.Items {
		response = append(response, itemDTO{
			ID: item.ID, Nonce: encoding.EncodeRawURL(item.Nonce), Ciphertext: encoding.EncodeRawURL(item.Ciphertext), Version: item.Version,
			Revision: item.Revision,
		})
	}
	result := map[string]any{"items": response}
	if query.Legacy || query.After == 0 {
		result["envelope"] = encoding.EncodeRawURL(user.VaultEnvelope)
	}
	if page.NextCursor != 0 {
		result["next_cursor"] = strconv.FormatInt(page.NextCursor, 10)
	}
	if page.Unreadable != 0 {
		result["unreadable"] = page.Unreadable
	}
	writeJSON(w, http.StatusOK, result)
}

func vaultPageQuery(raw string) (sqlite.VaultPageQuery, error) {
	values, err := url.ParseQuery(raw)
	if err != nil || len(values["limit"]) > 1 || len(values["cursor"]) > 1 {
		return sqlite.VaultPageQuery{}, errors.New("invalid query")
	}
	if !values.Has("limit") && !values.Has("cursor") {
		return sqlite.VaultPageQuery{After: 0, Limit: sqlite.MaxVaultLegacySize, Legacy: true}, nil
	}
	limit := sqlite.MaxVaultPageSize
	if values.Has("limit") {
		limit, err = strconv.Atoi(values.Get("limit"))
		if err != nil || limit < 1 || limit > sqlite.MaxVaultPageSize {
			return sqlite.VaultPageQuery{}, errors.New("invalid page size")
		}
	}
	var after int64
	if values.Has("cursor") {
		after, err = strconv.ParseInt(values.Get("cursor"), 10, 64)
		if err != nil || after <= 0 {
			return sqlite.VaultPageQuery{}, errors.New("invalid cursor")
		}
	}
	return sqlite.VaultPageQuery{After: after, Limit: limit, Legacy: false}, nil
}

func (h *Handler) writeItem(w http.ResponseWriter, r *http.Request, user sqlite.User) {
	id := strings.TrimPrefix(r.URL.Path, itemsPath+"/")
	if r.Method != http.MethodPost && !validItemID(id) {
		writeError(w, http.StatusBadRequest, "invalid record id")
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 256<<10))
	if err != nil {
		if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
			writeError(w, http.StatusRequestEntityTooLarge, "request body too large")
			return
		}
		writeError(w, http.StatusBadRequest, "invalid encrypted record")
		return
	}
	var item itemDTO
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&item); err != nil || len(item.Nonce) == 0 || len(item.Ciphertext) == 0 {
		writeError(w, http.StatusBadRequest, "invalid encrypted record")
		return
	}
	if err := decoder.Decode(new(json.RawMessage)); !errors.Is(err, io.EOF) {
		writeError(w, http.StatusBadRequest, "invalid encrypted record")
		return
	}
	if r.Method == http.MethodPost {
		id = item.ID
		if !validItemID(id) {
			writeError(w, http.StatusBadRequest, "invalid record id")
			return
		}
	} else if (r.Method == http.MethodPut || item.ID != "") && item.ID != id {
		writeError(w, http.StatusBadRequest, "record id must match request path")
		return
	}
	if r.Method == http.MethodPatch && item.Revision == "" {
		writeError(w, http.StatusBadRequest, "expected record revision is required")
		return
	}
	if r.Method != http.MethodPatch && item.Revision != "" {
		writeError(w, http.StatusBadRequest, "use PATCH to update a record by revision")
		return
	}
	item.ID = id
	record, err := item.decode(sqlite.MaxVaultCiphertextSize)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	record.Revision = item.Revision
	status := http.StatusOK
	var revision string
	switch r.Method {
	case http.MethodPost:
		var created bool
		revision, created, err = h.repo.CreateItem(r.Context(), user.ID, record)
		if created {
			status = http.StatusCreated
		}
	case http.MethodPatch:
		revision, err = h.repo.UpdateItem(r.Context(), user.ID, record)
	default:
		status = http.StatusNoContent
		err = h.repo.Put(r.Context(), user.ID, record)
	}
	switch {
	case errors.Is(err, sqlite.ErrVaultFull):
		writeError(w, http.StatusForbidden, "vault is full")
	case errors.Is(err, sqlite.ErrVaultCreateConflict):
		writeErrorCode(w, http.StatusConflict, "vault_create_conflict", "record id cannot be created or retried with this payload")
	case errors.Is(err, sqlite.ErrVaultRevisionConflict):
		writeErrorCode(w, http.StatusConflict, "vault_revision_conflict", "record was changed or removed; reload the vault")
	case err != nil:
		writeVaultUnavailable(w, r, "write vault item", err)
	case status == http.StatusNoContent:
		w.WriteHeader(status)
	default:
		writeJSON(w, status, map[string]string{"revision": revision})
	}
}

func (item encryptedItemDTO) decode(maxCiphertextSize int) (sqlite.Item, error) {
	if item.Nonce == "" || item.Ciphertext == "" {
		return sqlite.Item{}, errors.New("invalid encrypted record")
	}
	if item.Version != 0 && item.Version != 1 { // Legacy writes may omit version.
		return sqlite.Item{}, errors.New("unsupported record version")
	}
	nonce, err := encoding.DecodeRawURL(item.Nonce)
	if err != nil {
		return sqlite.Item{}, errors.New("invalid nonce: must be valid base64")
	}
	if len(nonce) != sqlite.VaultNonceSize {
		return sqlite.Item{}, errors.New("invalid nonce length")
	}
	ciphertext, err := encoding.DecodeRawURL(item.Ciphertext)
	if err != nil {
		return sqlite.Item{}, errors.New("invalid ciphertext: must be valid base64")
	}
	if len(ciphertext) < minCiphertextSize {
		return sqlite.Item{}, errors.New("ciphertext too short")
	}
	if len(ciphertext) > maxCiphertextSize {
		return sqlite.Item{}, errors.New("ciphertext too large")
	}
	return sqlite.Item{ID: item.ID, Nonce: nonce, Ciphertext: ciphertext, Version: item.Version, Revision: ""}, nil
}

func (h *Handler) delete(w http.ResponseWriter, r *http.Request, user sqlite.User) {
	id := strings.TrimPrefix(r.URL.Path, itemsPath+"/")
	if !validItemID(id) {
		writeError(w, http.StatusBadRequest, "invalid record id")
		return
	}
	if err := h.repo.Delete(r.Context(), user.ID, id); err != nil {
		writeVaultUnavailable(w, r, "delete vault item", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func validItemID(id string) bool {
	return id != "" && len(id) <= sqlite.MaxVaultItemIDSize && id != "." && id != ".." && strings.IndexFunc(id, func(ch rune) bool {
		return ch == '/' || unicode.IsControl(ch)
	}) < 0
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

func writeVaultUnavailable(w http.ResponseWriter, r *http.Request, action string, err error) {
	id := uuid.NewString()
	w.Header().Set("X-Request-ID", id)
	slog.ErrorContext(r.Context(), "vault request failed", "operation", action, "request_id", id, "error", err)
	writeErrorCode(w, http.StatusServiceUnavailable, "service_unavailable", "service unavailable")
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
