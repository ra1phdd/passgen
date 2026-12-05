package http

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/ra1phdd/passgen/internal/core/encoding"
	"github.com/ra1phdd/passgen/internal/core/security"
	"github.com/ra1phdd/passgen/internal/entities/auth/service"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
	"github.com/skip2/go-qrcode"
)

type AuthService interface {
	StartRegistration(ctx context.Context, token, username string, request []byte, setup bool) (string, []byte, error)
	CompleteRegistration(ctx context.Context, transaction, token string, record, envelope []byte, setup bool) (service.SessionResult, error)
	StartLogin(ctx context.Context, username string, request []byte) (string, []byte, error)
	FinishLogin(ctx context.Context, transaction string, response []byte) (string, service.SessionResult, bool, error)
	FinishTOTP(ctx context.Context, challenge, code string, verify func(context.Context, sqlite.User, string) bool) (service.SessionResult, error)
	ValidateSession(ctx context.Context, token string) (sqlite.User, sqlite.Session, error)
}

type Store interface {
	CountUsers(ctx context.Context) (int, error)
	CreateInvitation(ctx context.Context, invitation sqlite.Invitation) error
	ListUsers(ctx context.Context) ([]sqlite.User, error)
	SetUserStatus(ctx context.Context, userID, status string) error
	DeleteUser(ctx context.Context, userID string) error
	RevokeSession(ctx context.Context, sessionID string) error
	SetTOTP(ctx context.Context, userID string, secret []byte, enabled bool) error
	ReplaceBackupCodes(ctx context.Context, userID string, hashes [][]byte) error
	ConsumeBackupCode(ctx context.Context, userID string, codeHash []byte) (bool, error)
	FindUserByID(ctx context.Context, userID string) (sqlite.User, error)
}

type AuditService interface {
	Log(ctx context.Context, actorUserID, action, result string)
}

type Config struct {
	PublicOrigin    string
	SessionIdle     time.Duration
	SessionAbsolute time.Duration
	InviteTTL       time.Duration
	CookieSecure    bool
	TLSEnabled      bool
}

type adminInvitationDTO struct {
	ID        string    `json:"id"`
	CreatedBy string    `json:"created_by"`
	CreatedAt time.Time `json:"created_at"`
	ExpiresAt time.Time `json:"expires_at"`
	Used      bool      `json:"used"`
}

type adminSessionDTO struct {
	ID         string    `json:"id"`
	UserID     string    `json:"user_id"`
	Username   string    `json:"username"`
	Current    bool      `json:"current"`
	CreatedAt  time.Time `json:"created_at"`
	LastSeenAt time.Time `json:"last_seen_at"`
	ExpiresAt  time.Time `json:"expires_at"`
}

func adminInvitation(invitation sqlite.Invitation, used bool) adminInvitationDTO {
	return adminInvitationDTO{ID: invitation.ID, CreatedBy: invitation.CreatedBy, CreatedAt: invitation.CreatedAt, ExpiresAt: invitation.ExpiresAt, Used: used}
}

func adminSession(session sqlite.Session, username string, current bool) adminSessionDTO {
	return adminSessionDTO{ID: session.ID, UserID: session.UserID, Username: username, Current: current, CreatedAt: session.CreatedAt, LastSeenAt: session.LastSeenAt, ExpiresAt: session.ExpiresAt}
}

type Handler struct {
	auth  AuthService
	store Store
	totp  *security.TOTPService
	audit AuditService
	cfg   Config
	mux   *http.ServeMux
}

func New(auth AuthService, store Store, totpService *security.TOTPService, auditService AuditService, cfg Config) *Handler {
	h := &Handler{auth: auth, store: store, totp: totpService, audit: auditService, cfg: cfg, mux: http.NewServeMux()}
	h.mux.HandleFunc("GET /api/health", h.health)
	h.mux.HandleFunc("GET /api/setup/status", h.setupStatus)
	h.mux.HandleFunc("POST /api/auth/register/start", h.registerStart)
	h.mux.HandleFunc("POST /api/auth/register/finish", h.registerFinish)
	h.mux.HandleFunc("POST /api/auth/login/start", h.loginStart)
	h.mux.HandleFunc("POST /api/auth/login/finish", h.loginFinish)
	h.mux.HandleFunc("POST /api/auth/totp/verify", h.totpVerify)
	h.mux.HandleFunc("POST /api/auth/logout", h.logout)
	h.mux.HandleFunc("GET /api/me", h.me)
	h.mux.HandleFunc("POST /api/auth/totp/setup", h.totpSetup)
	h.mux.HandleFunc("POST /api/auth/totp/confirm", h.totpConfirm)
	h.mux.HandleFunc("GET /api/admin/users", h.adminUsers)
	h.mux.HandleFunc("POST /api/admin/invitations", h.createInvitation)
	h.mux.HandleFunc("GET /api/admin/invitations", h.listInvitations)
	h.mux.HandleFunc("DELETE /api/admin/invitations/{id}", h.revokeInvitation)
	h.mux.HandleFunc("GET /api/admin/sessions", h.listSessions)
	h.mux.HandleFunc("POST /api/admin/users/{id}/block", h.setBlocked)
	h.mux.HandleFunc("DELETE /api/admin/users/{id}", h.deleteUser)
	h.mux.HandleFunc("DELETE /api/admin/sessions/{id}", h.revokeSession)
	return h
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !strings.HasPrefix(r.URL.Path, "/api/") {
		writeErrorCode(w, http.StatusNotFound, "route_not_found", "No API endpoint matches the requested path; check the URL")
		return
	}
	if fallback, pattern := h.mux.Handler(r); pattern == "" {
		// Let ServeMux determine supported methods and populate Allow. Only
		// replace the default body when no registered handler handles the URL.
		candidate := &apiFallbackWriter{ResponseWriter: w, structured: false}
		fallback.ServeHTTP(candidate, r)
		return
	}
	h.mux.ServeHTTP(w, r)
}

type apiFallbackWriter struct {
	http.ResponseWriter

	structured bool
}

func (w *apiFallbackWriter) WriteHeader(status int) {
	switch status {
	case http.StatusNotFound:
		w.structured = true
		writeErrorCode(w.ResponseWriter, status, "route_not_found", "No API endpoint matches the requested path; check the URL")
	case http.StatusMethodNotAllowed:
		w.structured = true
		writeErrorCode(w.ResponseWriter, status, "method_not_allowed", "The HTTP method is not supported for this endpoint; check the Allow header")
	default:
		w.ResponseWriter.WriteHeader(status)
	}
}

func (w *apiFallbackWriter) Write(body []byte) (int, error) {
	if w.structured {
		return len(body), nil
	}
	return w.ResponseWriter.Write(body)
}

func (h *Handler) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		setSecurityHeaders(w, h.cfg.TLSEnabled)
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		publicMutation := strings.HasPrefix(r.URL.Path, "/api/auth/login/") || strings.HasPrefix(r.URL.Path, "/api/auth/register/") || strings.HasPrefix(r.URL.Path, "/api/setup/")
		if !publicMutation && r.Method != http.MethodGet && r.Method != http.MethodHead {
			if r.Header.Get("Origin") != h.cfg.PublicOrigin {
				writeErrorCode(w, http.StatusForbidden, "origin_mismatch", "Origin header is missing or does not match the configured public origin")
				return
			}
			csrf := r.Header.Get("X-Csrf-Token")
			validCSRF := csrf != "" && csrf == cookieValue(r, "csrf")
			if r.URL.Path != "/api/auth/totp/verify" {
				_, session, err := h.auth.ValidateSession(r.Context(), cookieValue(r, "session"))
				validCSRF = validCSRF && err == nil && service.ValidateCSRF(session, csrf)
			}
			if !validCSRF {
				writeErrorCode(w, http.StatusForbidden, "csrf_invalid", "CSRF token is missing or invalid; reload the page and sign in again")
				return
			}
		} else if publicMutation && r.Method != http.MethodGet && r.Method != http.MethodHead && r.Header.Get("Origin") != h.cfg.PublicOrigin {
			writeErrorCode(w, http.StatusForbidden, "origin_mismatch", "Origin header is missing or does not match the configured public origin")
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
		next.ServeHTTP(w, r)
	})
}

func (h *Handler) health(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) setupStatus(w http.ResponseWriter, r *http.Request) {
	count, err := h.store.CountUsers(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "service unavailable")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"setup_required": count == 0})
}

type registerStartRequest struct {
	Token    string `json:"token"`
	Username string `json:"username"`
	Message  string `json:"message"`
	Setup    bool   `json:"setup"`
}

func (h *Handler) registerStart(w http.ResponseWriter, r *http.Request) {
	var req registerStartRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	message, err := encoding.DecodeRawURL(req.Message)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid request: message must be valid base64")
		return
	}
	transaction, response, err := h.auth.StartRegistration(r.Context(), req.Token, req.Username, message, req.Setup)
	if err != nil {
		writeError(w, http.StatusBadRequest, "cannot start registration")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"transaction": transaction, "message": encoding.EncodeRawURL(response)})
}

type registerFinishRequest struct {
	Token       string `json:"token"`
	Transaction string `json:"transaction"`
	Record      string `json:"record"`
	Envelope    string `json:"envelope"`
	Setup       bool   `json:"setup"`
}

func (h *Handler) registerFinish(w http.ResponseWriter, r *http.Request) {
	var req registerFinishRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	record, err := encoding.DecodeRawURL(req.Record)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid request: record must be valid base64")
		return
	}
	envelope, err := encoding.DecodeRawURL(req.Envelope)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid request: envelope must be valid base64")
		return
	}
	session, err := h.auth.CompleteRegistration(r.Context(), req.Transaction, req.Token, record, envelope, req.Setup)
	if err != nil {
		h.audit.Log(r.Context(), "", "registration_complete", "failed")
		writeError(w, http.StatusBadRequest, "cannot complete registration")
		return
	}
	h.audit.Log(r.Context(), session.User.ID, "registration_complete", "success")
	if req.Setup {
		h.audit.Log(r.Context(), session.User.ID, "admin_setup", "success")
	}
	h.setSession(w, session)
	writeJSON(w, http.StatusCreated, map[string]any{"user": publicUser(session.User), "csrf_token": session.CSRFToken, "requires_totp_setup": req.Setup})
}

type loginStartRequest struct {
	Username string `json:"username"`
	Message  string `json:"message"`
}

func (h *Handler) loginStart(w http.ResponseWriter, r *http.Request) {
	var req loginStartRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	message, err := encoding.DecodeRawURL(req.Message)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid request: message must be valid base64")
		return
	}
	transaction, response, err := h.auth.StartLogin(r.Context(), req.Username, message)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "Неверный логин или пароль")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"transaction": transaction, "message": encoding.EncodeRawURL(response)})
}

type loginFinishRequest struct {
	Transaction string `json:"transaction"`
	Message     string `json:"message"`
}

func (h *Handler) loginFinish(w http.ResponseWriter, r *http.Request) {
	var req loginFinishRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	message, err := encoding.DecodeRawURL(req.Message)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid request: message must be valid base64")
		return
	}
	challenge, session, needsTOTP, err := h.auth.FinishLogin(r.Context(), req.Transaction, message)
	if err != nil {
		h.audit.Log(r.Context(), "", "login", "failed")
		writeError(w, http.StatusUnauthorized, "Неверный логин или пароль")
		return
	}
	if needsTOTP {
		csrfToken, err := randomCSRFToken()
		if err != nil {
			writeError(w, http.StatusInternalServerError, "cannot create login challenge")
			return
		}
		h.setCSRFToken(w, csrfToken)
		writeJSON(w, http.StatusOK, map[string]any{"requires_totp": true, "challenge": challenge, "csrf_token": csrfToken})
		return
	}
	h.audit.Log(r.Context(), session.User.ID, "login", "success")
	h.setSession(w, session)
	writeJSON(w, http.StatusOK, map[string]any{"user": publicUser(session.User), "csrf_token": session.CSRFToken, "envelope": encoding.EncodeRawURL(session.User.VaultEnvelope)})
}

func (h *Handler) totpVerify(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Challenge string `json:"challenge"`
		Code      string `json:"code"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	session, err := h.auth.FinishTOTP(r.Context(), req.Challenge, req.Code, func(ctx context.Context, user sqlite.User, value string) bool {
		secret, decryptErr := h.totp.Open(user.TOTPSecret, user.ID)
		if decryptErr == nil && h.totp.Verify(secret, value) {
			return true
		}
		consumed, consumeErr := h.store.ConsumeBackupCode(ctx, user.ID, service.HashToken(value))
		return consumeErr == nil && consumed
	})
	if err != nil {
		h.audit.Log(r.Context(), "", "totp_verify", "failed")
		writeError(w, http.StatusUnauthorized, "Код введён неверно")
		return
	}
	h.audit.Log(r.Context(), session.User.ID, "totp_verify", "success")
	h.audit.Log(r.Context(), session.User.ID, "login", "success")
	h.setSession(w, session)
	writeJSON(w, http.StatusOK, map[string]any{"user": publicUser(session.User), "csrf_token": session.CSRFToken, "envelope": encoding.EncodeRawURL(session.User.VaultEnvelope)})
}

func (h *Handler) logout(w http.ResponseWriter, r *http.Request) {
	raw := cookieValue(r, "session")
	if raw != "" {
		_, session, err := h.auth.ValidateSession(r.Context(), raw)
		if err == nil {
			if revokeErr := h.store.RevokeSession(r.Context(), session.ID); revokeErr != nil {
				writeError(w, http.StatusInternalServerError, "cannot end session")
				return
			}
		}
	}
	h.clearCookies(w)
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) me(w http.ResponseWriter, r *http.Request) {
	user, ok := h.requireUser(w, r)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": publicUser(user)})
}

func (h *Handler) totpSetup(w http.ResponseWriter, r *http.Request) {
	user, ok := h.requireUser(w, r)
	if !ok {
		return
	}

	// Prevent re-setup if TOTP already enabled
	if user.TOTPEnabled {
		writeError(w, http.StatusBadRequest, "two-factor authentication is already enabled")
		return
	}

	secret, uri, err := h.totp.Generate(user.Username)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "cannot create two-factor setup")
		return
	}
	encrypted, err := h.totp.Seal(secret, user.ID)
	if err != nil || h.store.SetTOTP(r.Context(), user.ID, encrypted, false) != nil {
		writeError(w, http.StatusInternalServerError, "cannot save two-factor setup")
		return
	}
	qr, err := qrcode.Encode(uri, qrcode.Medium, 240)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "cannot create QR code")
		return
	}
	backupCodes := make([]string, 10)
	hashes := make([][]byte, 0, len(backupCodes))
	for index := range backupCodes {
		code, tokenErr := service.NewToken()
		if tokenErr != nil {
			writeError(w, http.StatusInternalServerError, "cannot create recovery codes")
			return
		}
		backupCodes[index] = code.Value
		hashes = append(hashes, code.Hash)
	}
	if err := h.store.ReplaceBackupCodes(r.Context(), user.ID, hashes); err != nil {
		writeError(w, http.StatusInternalServerError, "cannot save recovery codes")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"secret": secret, "uri": uri, "qr_data": "data:image/png;base64," + base64.StdEncoding.EncodeToString(qr), "backup_codes": backupCodes})
}

func (h *Handler) totpConfirm(w http.ResponseWriter, r *http.Request) {
	user, ok := h.requireUser(w, r)
	if !ok {
		return
	}
	var req struct {
		Code string `json:"code"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	stored, ok := h.store.(interface {
		FindUserByID(ctx context.Context, userID string) (sqlite.User, error)
	})
	if !ok {
		writeError(w, http.StatusInternalServerError, "service unavailable")
		return
	}
	current, err := stored.FindUserByID(r.Context(), user.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "service unavailable")
		return
	}
	secret, err := h.totp.Open(current.TOTPSecret, user.ID)
	if err != nil || !h.totp.Verify(secret, req.Code) {
		h.audit.Log(r.Context(), user.ID, "totp_enable", "failed")
		writeError(w, http.StatusBadRequest, "Код введён неверно")
		return
	}
	if err := h.store.SetTOTP(r.Context(), user.ID, current.TOTPSecret, true); err != nil {
		writeError(w, http.StatusInternalServerError, "cannot enable two-factor authentication")
		return
	}
	h.audit.Log(r.Context(), user.ID, "totp_enable", "success")
	writeJSON(w, http.StatusOK, map[string]bool{"enabled": true})
}

func (h *Handler) adminUsers(w http.ResponseWriter, r *http.Request) {
	user, ok := h.requireAdmin(w, r)
	if !ok {
		return
	}
	_ = user
	store, ok := h.store.(interface {
		ListUsers(ctx context.Context) ([]sqlite.User, error)
	})
	if !ok {
		writeError(w, http.StatusInternalServerError, "service unavailable")
		return
	}
	users, err := store.ListUsers(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "cannot list users")
		return
	}
	result := make([]map[string]any, 0, len(users))
	for _, item := range users {
		result = append(result, publicUser(item))
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": result})
}

func (h *Handler) createInvitation(w http.ResponseWriter, r *http.Request) {
	user, ok := h.requireAdmin(w, r)
	if !ok {
		return
	}
	token, err := service.NewToken()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "cannot create invitation")
		return
	}
	now := time.Now()
	invitation := sqlite.Invitation{ID: randomID(), TokenHash: token.Hash, CreatedBy: user.ID, CreatedAt: now, ExpiresAt: now.Add(h.cfg.InviteTTL)}
	if err := h.store.CreateInvitation(r.Context(), invitation); err != nil {
		writeError(w, http.StatusInternalServerError, "cannot create invitation")
		return
	}
	h.audit.Log(r.Context(), user.ID, "invitation_create", "success")
	writeJSON(w, http.StatusCreated, map[string]any{"id": invitation.ID, "token": token.Value, "expires_at": invitation.ExpiresAt})
}

func (h *Handler) setBlocked(w http.ResponseWriter, r *http.Request) {
	admin, ok := h.requireAdmin(w, r)
	if !ok {
		return
	}
	value := r.URL.Query().Get("value")
	if value != "true" && value != "false" {
		writeError(w, http.StatusBadRequest, "invalid block status")
		return
	}
	blocked := value == "true"
	status := "active"
	action := "user_unblock"
	if blocked {
		status = "blocked"
		action = "user_block"
	}
	targetID := r.PathValue("id")
	if blocked && targetID == admin.ID {
		writeError(w, http.StatusBadRequest, "cannot block your own administrator account")
		return
	}
	store, ok := h.store.(interface {
		SetUserStatus(ctx context.Context, userID, status string) error
	})
	if !ok || store.SetUserStatus(r.Context(), targetID, status) != nil {
		h.audit.Log(r.Context(), admin.ID, action, "failed")
		writeError(w, http.StatusInternalServerError, "cannot update user")
		return
	}
	h.audit.Log(r.Context(), admin.ID, action, "success")
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) deleteUser(w http.ResponseWriter, r *http.Request) {
	admin, ok := h.requireAdmin(w, r)
	if !ok {
		return
	}
	targetID := r.PathValue("id")
	if targetID == admin.ID {
		writeError(w, http.StatusBadRequest, "cannot delete the active administrator")
		return
	}
	store, ok := h.store.(interface {
		DeleteUser(ctx context.Context, userID string) error
	})
	if !ok || store.DeleteUser(r.Context(), targetID) != nil {
		h.audit.Log(r.Context(), admin.ID, "user_delete", "failed")
		writeError(w, http.StatusInternalServerError, "cannot delete user")
		return
	}
	h.audit.Log(r.Context(), admin.ID, "user_delete", "success")
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) revokeInvitation(w http.ResponseWriter, r *http.Request) {
	admin, ok := h.requireAdmin(w, r)
	if !ok {
		return
	}
	invitationID := r.PathValue("id")
	store, ok := h.store.(interface {
		RevokeInvitation(ctx context.Context, invitationID string) error
	})
	if !ok || store.RevokeInvitation(r.Context(), invitationID) != nil {
		h.audit.Log(r.Context(), admin.ID, "invitation_revoke", "failed")
		writeError(w, http.StatusInternalServerError, "cannot revoke invitation")
		return
	}
	h.audit.Log(r.Context(), admin.ID, "invitation_revoke", "success")
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) revokeSession(w http.ResponseWriter, r *http.Request) {
	admin, ok := h.requireAdmin(w, r)
	if !ok {
		return
	}
	sessionID := r.PathValue("id")
	if err := h.store.RevokeSession(r.Context(), sessionID); err != nil {
		h.audit.Log(r.Context(), admin.ID, "session_revoke", "failed")
		writeError(w, http.StatusInternalServerError, "cannot revoke session")
		return
	}
	h.audit.Log(r.Context(), admin.ID, "session_revoke", "success")
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) listInvitations(w http.ResponseWriter, r *http.Request) {
	_, ok := h.requireAdmin(w, r)
	if !ok {
		return
	}
	store, ok := h.store.(interface {
		ListInvitations(ctx context.Context) ([]sqlite.ListedInvitation, error)
	})
	if !ok {
		writeError(w, http.StatusInternalServerError, "service unavailable")
		return
	}
	invitations, err := store.ListInvitations(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "cannot list invitations")
		return
	}
	response := make([]adminInvitationDTO, 0, len(invitations))
	for _, invitation := range invitations {
		response = append(response, adminInvitation(invitation.Invitation, invitation.Used))
	}
	writeJSON(w, http.StatusOK, map[string]any{"invitations": response})
}

func (h *Handler) listSessions(w http.ResponseWriter, r *http.Request) {
	_, current, ok := h.requireAdminSession(w, r)
	if !ok {
		return
	}
	store, ok := h.store.(interface {
		ListSessions(ctx context.Context) ([]sqlite.Session, error)
	})
	if !ok {
		writeError(w, http.StatusInternalServerError, "service unavailable")
		return
	}
	sessions, err := store.ListSessions(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "cannot list sessions")
		return
	}
	users, err := h.store.ListUsers(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "cannot list session owners")
		return
	}
	names := make(map[string]string, len(users))
	for _, user := range users {
		names[user.ID] = user.Username
	}
	response := make([]adminSessionDTO, 0, len(sessions))
	for _, session := range sessions {
		response = append(response, adminSession(session, names[session.UserID], session.ID == current.ID))
	}
	writeJSON(w, http.StatusOK, map[string]any{"sessions": response})
}

func (h *Handler) requireUser(w http.ResponseWriter, r *http.Request) (sqlite.User, bool) {
	user, _, err := h.auth.ValidateSession(r.Context(), cookieValue(r, "session"))
	if err != nil {
		writeError(w, http.StatusUnauthorized, "sign in required")
		var emptyUser sqlite.User
		return emptyUser, false
	}
	return user, true
}

func (h *Handler) requireAdmin(w http.ResponseWriter, r *http.Request) (sqlite.User, bool) {
	user, _, ok := h.requireAdminSession(w, r)
	return user, ok
}

func (h *Handler) requireAdminSession(w http.ResponseWriter, r *http.Request) (sqlite.User, sqlite.Session, bool) {
	user, session, err := h.auth.ValidateSession(r.Context(), cookieValue(r, "session"))
	if err != nil {
		writeError(w, http.StatusUnauthorized, "sign in required")
		return user, session, false
	}
	if user.Role != "admin" {
		writeError(w, http.StatusForbidden, "administrator access required")
		return user, session, false
	}
	if !user.TOTPEnabled {
		writeError(w, http.StatusForbidden, "administrator two-factor setup required")
		return user, session, false
	}
	return user, session, true
}

func (h *Handler) setSession(w http.ResponseWriter, session service.SessionResult) {
	sessionCookie := http.Cookie{Name: "session", Value: session.Token, Quoted: false, Path: "/", Domain: "", Expires: time.Time{}, RawExpires: "", MaxAge: int(h.cfg.SessionAbsolute.Seconds()), Secure: h.cfg.CookieSecure, HttpOnly: true, SameSite: http.SameSiteStrictMode, Partitioned: false, Raw: "", Unparsed: nil}
	http.SetCookie(w, &sessionCookie)
	h.setCSRFToken(w, session.CSRFToken)
}

func (h *Handler) setCSRFToken(w http.ResponseWriter, token string) {
	csrfCookie := http.Cookie{Name: "csrf", Value: token, Quoted: false, Path: "/", Domain: "", Expires: time.Time{}, RawExpires: "", MaxAge: int(h.cfg.SessionAbsolute.Seconds()), Secure: h.cfg.CookieSecure, HttpOnly: false, SameSite: http.SameSiteStrictMode, Partitioned: false, Raw: "", Unparsed: nil}
	http.SetCookie(w, &csrfCookie)
}

func randomCSRFToken() (string, error) {
	token := make([]byte, 32)
	if _, err := rand.Read(token); err != nil {
		return "", err
	}
	return encoding.EncodeRawURL(token), nil
}

func (h *Handler) clearCookies(w http.ResponseWriter) {
	sessionCookie := http.Cookie{Name: "session", Value: "", Quoted: false, Path: "/", Domain: "", Expires: time.Time{}, RawExpires: "", MaxAge: -1, Secure: h.cfg.CookieSecure, HttpOnly: true, SameSite: http.SameSiteStrictMode, Partitioned: false, Raw: "", Unparsed: nil}
	http.SetCookie(w, &sessionCookie)
	csrfCookie := http.Cookie{Name: "csrf", Value: "", Quoted: false, Path: "/", Domain: "", Expires: time.Time{}, RawExpires: "", MaxAge: -1, Secure: h.cfg.CookieSecure, HttpOnly: false, SameSite: http.SameSiteStrictMode, Partitioned: false, Raw: "", Unparsed: nil}
	http.SetCookie(w, &csrfCookie)
}

func setSecurityHeaders(w http.ResponseWriter, secure bool) {
	w.Header().Set("Content-Security-Policy", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
	w.Header().Set("Cache-Control", "no-store")
	if secure {
		w.Header().Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
	}
}

func publicUser(user sqlite.User) map[string]any {
	return map[string]any{"id": user.ID, "username": user.Username, "role": user.Role, "status": user.Status, "totp_enabled": user.TOTPEnabled}
}

func decodeJSON(w http.ResponseWriter, r *http.Request, target any) bool {
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request")
		return false
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		writeError(w, http.StatusBadRequest, "invalid request")
		return false
	}
	return true
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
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

// encode and decode functions removed - using encoding package instead

func cookieValue(r *http.Request, name string) string {
	cookie, err := r.Cookie(name)
	if err != nil {
		return ""
	}
	return cookie.Value
}

func randomID() string {
	value := make([]byte, 16)
	if _, err := rand.Read(value); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 10)
	}
	return base64.RawURLEncoding.EncodeToString(value)
}
