package http

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/ra1phdd/passgen/internal/core/encoding"
	"github.com/ra1phdd/passgen/internal/core/security"
	"github.com/ra1phdd/passgen/internal/entities/auth/service"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

type AuthService interface {
	StartRegistration(ctx context.Context, token, username string, request []byte, setup bool) (string, []byte, error)
	CompleteRegistration(ctx context.Context, transaction, token string, record, envelope []byte, setup bool) (service.SessionResult, error)
	StartLogin(ctx context.Context, username string, request []byte) (string, []byte, error)
	FinishLogin(ctx context.Context, transaction string, response []byte) (string, service.SessionResult, bool, error)
	FinishTOTP(ctx context.Context, proof service.TOTPLoginProof, verify func(sqlite.User, string) (int64, error)) (service.SessionResult, error)
	ValidateSession(ctx context.Context, token string) (sqlite.User, sqlite.Session, error)
	InspectSession(ctx context.Context, token string) (sqlite.User, sqlite.Session, error)
}

type Store interface {
	service.EnrollmentStore
	CountUsers(ctx context.Context) (int, error)
	CreateInvitation(ctx context.Context, invitation sqlite.Invitation) error
	CreateTargetAuditEvent(ctx context.Context, event sqlite.TargetAuditEvent) error
	ListAdminUsers(ctx context.Context, page sqlite.AdminPage) (sqlite.AdminListing[sqlite.User], error)
	ListAdminInvitations(ctx context.Context, page sqlite.AdminPage) (sqlite.AdminListing[sqlite.ListedInvitation], error)
	ListAdminSessions(ctx context.Context, page sqlite.AdminPage, activity sqlite.SessionActivity) (sqlite.AdminListing[sqlite.ActiveSession], error)
	SetUserStatus(ctx context.Context, userID, status string) error
	DeleteUserWithAudit(ctx context.Context, userID string, event sqlite.TargetAuditEvent) error
	RevokeSession(ctx context.Context, sessionID string) error
	RevokeSessionWithAudit(ctx context.Context, sessionID string, event sqlite.TargetAuditEvent) error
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
	auth       AuthService
	store      Store
	totp       *security.TOTPService
	enrollment *service.TOTPEnrollment
	audit      AuditService
	cfg        Config
	mux        *http.ServeMux
}

func New(auth AuthService, store Store, totpService *security.TOTPService, auditService AuditService, cfg Config) *Handler {
	policy := service.EnrollmentSessionPolicy{Idle: cfg.SessionIdle, Absolute: cfg.SessionAbsolute}
	h := &Handler{auth: auth, store: store, totp: totpService, enrollment: service.NewTOTPEnrollment(store, totpService, policy), audit: auditService, cfg: cfg, mux: http.NewServeMux()}
	h.mux.HandleFunc("GET /api/health", h.health)
	h.mux.HandleFunc("GET /api/setup/status", h.setupStatus)
	h.mux.HandleFunc("POST /api/auth/register/start", h.registerStart)
	h.mux.HandleFunc("POST /api/auth/register/finish", h.registerFinish)
	h.mux.HandleFunc("POST /api/auth/login/start", h.loginStart)
	h.mux.HandleFunc("POST /api/auth/login/finish", h.loginFinish)
	h.mux.HandleFunc("POST "+vaultMasterStartPath, h.vaultMasterStart)
	h.mux.HandleFunc("POST "+vaultMasterFinishPath, h.vaultMasterFinish)
	h.mux.HandleFunc("POST /api/auth/totp/verify", h.totpVerify)
	h.mux.HandleFunc("POST /api/auth/logout", h.logout)
	h.mux.HandleFunc("GET /api/auth/session", h.sessionStatus)
	h.mux.HandleFunc("POST "+sessionActivityPath, h.sessionActivity)
	h.mux.HandleFunc("POST "+sessionWrapPath, h.sessionWrap)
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
		// The vault automatically loads this list after a reload; a read is not user input.
		if r.URL.Path == "/api/vault/items" && (r.Method == http.MethodGet || r.Method == http.MethodHead) {
			user, session, ok := h.inspectSession(w, r)
			if !ok {
				return
			}
			r = r.WithContext(service.WithVerifiedSession(r.Context(), user, session))
		}
		publicMutation := strings.HasPrefix(r.URL.Path, "/api/auth/login/") || strings.HasPrefix(r.URL.Path, "/api/auth/register/") || strings.HasPrefix(r.URL.Path, "/api/setup/")
		vaultImport := r.Method == http.MethodPost && r.URL.Path == vaultImportPath
		vaultMasterProof := r.URL.Path == vaultMasterStartPath || r.URL.Path == vaultMasterFinishPath
		if !publicMutation && r.Method != http.MethodGet && r.Method != http.MethodHead {
			if r.Header.Get("Origin") != h.cfg.PublicOrigin || ((vaultImport || vaultMasterProof) && h.cfg.PublicOrigin == "") {
				writeErrorCode(w, http.StatusForbidden, "origin_mismatch", "Origin header is missing or does not match the configured public origin")
				return
			}
			csrf := r.Header.Get("X-Csrf-Token")
			var validCSRF bool
			if r.URL.Path == "/api/auth/totp/verify" {
				validCSRF = csrf != "" && csrf == cookieValue(r, "totp_csrf")
			} else if csrf != "" && csrf == cookieValue(r, "csrf") {
				validate := h.auth.ValidateSession
				if r.URL.Path == sessionActivityPath || r.URL.Path == sessionWrapPath || vaultMasterProof || vaultImport {
					// Reject bad proofs and mismatched sessions without recording activity.
					validate = h.auth.InspectSession
				}
				user, session, err := validate(r.Context(), cookieValue(r, "session"))
				if errors.Is(err, service.ErrInfrastructure) {
					writeAuthUnavailable(w, r, "validate session for CSRF", err)
					return
				}
				validCSRF = err == nil && service.ValidateCSRF(session, csrf)
				if validCSRF {
					r = r.WithContext(service.WithVerifiedSession(r.Context(), user, session))
				}
			}
			if !validCSRF {
				writeErrorCode(w, http.StatusForbidden, "csrf_invalid", "CSRF token is missing or invalid; reload the page and sign in again")
				return
			}
		} else if publicMutation && r.Method != http.MethodGet && r.Method != http.MethodHead && r.Header.Get("Origin") != h.cfg.PublicOrigin {
			writeErrorCode(w, http.StatusForbidden, "origin_mismatch", "Origin header is missing or does not match the configured public origin")
			return
		}
		if vaultImport {
			if !h.authorizeVaultImport(w, r) {
				return
			}
			// The vault import decoder applies its own batch-size limit.
		} else {
			r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
		}
		next.ServeHTTP(w, r)
	})
}

func (h *Handler) health(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (h *Handler) setupStatus(w http.ResponseWriter, r *http.Request) {
	count, err := h.store.CountUsers(r.Context())
	if err != nil {
		writeAuthUnavailable(w, r, "read setup status", err)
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
		if errors.Is(err, service.ErrInfrastructure) {
			writeAuthUnavailable(w, r, "start registration", err)
			return
		}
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
	if errors.Is(err, service.ErrAccountCreated) {
		h.audit.Log(r.Context(), session.User.ID, "registration_complete", "success")
		if req.Setup {
			h.audit.Log(r.Context(), session.User.ID, "admin_setup", "success")
		}
		logAuthFailure(w, r, "issue registration session", err)
		writeErrorCode(w, http.StatusServiceUnavailable, "account_created_sign_in", "Аккаунт создан. Войдите, чтобы продолжить.")
		return
	}
	if err != nil {
		h.audit.Log(r.Context(), "", "registration_complete", "failed")
		if errors.Is(err, service.ErrInfrastructure) {
			writeAuthUnavailable(w, r, "complete registration", err)
			return
		}
		writeError(w, http.StatusBadRequest, "cannot complete registration")
		return
	}
	h.audit.Log(r.Context(), session.User.ID, "registration_complete", "success")
	if req.Setup {
		h.audit.Log(r.Context(), session.User.ID, "admin_setup", "success")
	}
	h.setSession(w, session)
	writeJSON(w, http.StatusCreated, map[string]any{"user": publicUser(session.User), "mfa_verified": session.MFAVerified, "csrf_token": session.CSRFToken, "requires_totp_setup": req.Setup, "session": h.issuedSessionDeadline(session)})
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
		if errors.Is(err, service.ErrInfrastructure) {
			writeAuthUnavailable(w, r, "start login", err)
			return
		}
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
		if errors.Is(err, service.ErrInfrastructure) {
			writeAuthUnavailable(w, r, "finish login", err)
			return
		}
		writeError(w, http.StatusUnauthorized, "Неверный логин или пароль")
		return
	}
	if needsTOTP {
		http.SetCookie(w, &http.Cookie{Name: "totp_csrf", Value: session.CSRFToken, Path: "/", Quoted: false, Domain: "", Expires: time.Time{}, RawExpires: "", MaxAge: int(service.TOTPChallengeTTL.Seconds()), Secure: h.cfg.CookieSecure, HttpOnly: true, SameSite: http.SameSiteStrictMode, Partitioned: false, Raw: "", Unparsed: nil})
		writeJSON(w, http.StatusOK, map[string]any{"requires_totp": true, "challenge": challenge, "csrf_token": session.CSRFToken})
		return
	}
	h.audit.Log(r.Context(), session.User.ID, "login", "success")
	h.setSession(w, session)
	h.writeLoginSession(w, session)
}

func (h *Handler) totpVerify(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Challenge string `json:"challenge"`
		Code      string `json:"code"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	proof := service.TOTPLoginProof{Challenge: req.Challenge, CSRF: r.Header.Get("X-Csrf-Token"), Code: req.Code}
	session, err := h.auth.FinishTOTP(r.Context(), proof, func(user sqlite.User, value string) (int64, error) {
		if len(strings.TrimSpace(value)) != 6 {
			return 0, nil // Recovery codes do not depend on decrypting the TOTP secret.
		}
		secret, decryptErr := h.totp.Open(user.TOTPSecret, user.ID)
		if decryptErr != nil {
			return 0, decryptErr
		}
		return h.totp.VerifiedStep(secret, value, time.Now())
	})
	if err != nil {
		h.audit.Log(r.Context(), "", "totp_verify", "failed")
		if errors.Is(err, service.ErrChallengeCSRF) {
			writeErrorCode(w, http.StatusForbidden, "csrf_invalid", "Login challenge changed; sign in again")
			return
		}
		if errors.Is(err, service.ErrInfrastructure) {
			writeAuthUnavailable(w, r, "verify login second factor", err)
			return
		}
		writeError(w, http.StatusUnauthorized, "Код введён неверно")
		return
	}
	h.audit.Log(r.Context(), session.User.ID, "totp_verify", "success")
	h.audit.Log(r.Context(), session.User.ID, "login", "success")
	h.setSession(w, session)
	h.writeLoginSession(w, session)
}

func (h *Handler) writeLoginSession(w http.ResponseWriter, session service.SessionResult) {
	writeJSON(w, http.StatusOK, map[string]any{"user": publicUser(session.User), "mfa_verified": session.MFAVerified, "csrf_token": session.CSRFToken, "envelope": encoding.EncodeRawURL(session.User.VaultEnvelope), "session": h.issuedSessionDeadline(session)})
}

func (h *Handler) logout(w http.ResponseWriter, r *http.Request) {
	raw := cookieValue(r, "session")
	if raw != "" {
		_, session, err := h.requestSession(r)
		if errors.Is(err, service.ErrInfrastructure) {
			writeAuthUnavailable(w, r, "validate logout session", err)
			return
		}
		if err == nil {
			if revokeErr := h.store.RevokeSession(r.Context(), session.ID); revokeErr != nil {
				writeAuthUnavailable(w, r, "revoke logout session", revokeErr)
				return
			}
		}
	}
	h.clearCookies(w)
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) me(w http.ResponseWriter, r *http.Request) {
	read := h.requireUserSession
	if r.URL.Query().Get("touch") == "0" {
		read = h.inspectSession
	}
	user, session, ok := read(w, r)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": publicUser(user), "mfa_verified": session.MFAVerified})
}

func (h *Handler) totpSetup(w http.ResponseWriter, r *http.Request) {
	user, session, ok := h.requireUserSession(w, r)
	if !ok {
		return
	}
	setup, err := h.enrollment.Start(r.Context(), user, session.ID)
	if err != nil {
		writeEnrollmentError(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, setup)
}

func (h *Handler) totpConfirm(w http.ResponseWriter, r *http.Request) {
	user, session, ok := h.requireUserSession(w, r)
	if !ok {
		return
	}
	var req struct {
		ID   string `json:"enrollment_id"`
		Code string `json:"code"`
	}
	if !decodeJSON(w, r, &req) {
		return
	}
	if _, err := uuid.Parse(req.ID); err != nil || len(req.ID) != 36 {
		writeError(w, http.StatusBadRequest, "invalid enrollment_id")
		return
	}
	key := sqlite.TOTPEnrollmentKey{UserID: user.ID, SessionID: session.ID, ID: req.ID}
	verified, err := h.enrollment.Confirm(r.Context(), key, req.Code)
	if err != nil {
		h.audit.Log(r.Context(), user.ID, "totp_enable", "failed")
		writeEnrollmentError(w, r, err)
		return
	}
	h.setSession(w, verified)
	h.audit.Log(r.Context(), user.ID, "totp_enable", "success")
	writeJSON(w, http.StatusOK, map[string]any{"enabled": true, "mfa_verified": verified.MFAVerified, "csrf_token": verified.CSRFToken, "session": h.issuedSessionDeadline(verified)})
}

func writeEnrollmentError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, sqlite.ErrTOTPEnrollmentChanged):
		writeErrorCode(w, http.StatusConflict, "totp_enrollment_changed", "Настройка 2FA больше не актуальна. Закройте окно и начните настройку заново или войдите снова, если 2FA уже включена.")
	case errors.Is(err, service.ErrInvalidTOTPCode):
		writeError(w, http.StatusBadRequest, "Код введён неверно")
	default:
		writeAuthUnavailable(w, r, "complete two-factor setup", err)
	}
}

func (h *Handler) adminUsers(w http.ResponseWriter, r *http.Request) {
	_, ok := h.requireAdmin(w, r)
	if !ok {
		return
	}
	page, ok := readAdminPage(w, r, "users")
	if !ok {
		return
	}
	users, err := h.store.ListAdminUsers(r.Context(), page)
	if err != nil {
		logAuthFailure(w, r, "list users", err)
		writeError(w, http.StatusInternalServerError, "cannot list users")
		return
	}
	result := make([]map[string]any, 0, len(users.Items))
	for _, item := range users.Items {
		result = append(result, publicUser(item))
	}
	writeAdminPage(w, "users", result, users.Next)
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
	err := h.store.SetUserStatus(r.Context(), targetID, status)
	event := sqlite.TargetAuditEvent{ActorUserID: admin.ID, Action: action, Result: "success", TargetType: "user", TargetID: targetID, RequestID: ""}
	switch {
	case errors.Is(err, sql.ErrNoRows):
		event.Result = "failed"
		h.logAdminAction(w, r, event)
		writeErrorCode(w, http.StatusNotFound, "user_not_found", "User not found")
		return
	case errors.Is(err, sqlite.ErrUserStatusUnchanged):
		event.Result = "no_op"
	case err != nil:
		event.Result = "failed"
		h.logAdminAction(w, r, event)
		logAuthFailure(w, r, action, err)
		writeError(w, http.StatusInternalServerError, "cannot update user")
		return
	}
	h.logAdminAction(w, r, event)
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
	event := adminAction(w, sqlite.TargetAuditEvent{ActorUserID: admin.ID, Action: "user_delete", Result: "", TargetType: "user", TargetID: targetID, RequestID: ""})
	if err := h.store.DeleteUserWithAudit(r.Context(), targetID, event); err != nil {
		event.Result = "failed"
		h.logAdminAction(w, r, event)
		logAuthFailure(w, r, event.Action, err)
		writeError(w, http.StatusInternalServerError, "cannot delete user")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) revokeInvitation(w http.ResponseWriter, r *http.Request) {
	admin, ok := h.requireAdmin(w, r)
	if !ok {
		return
	}
	invitationID := r.PathValue("id")
	event := sqlite.TargetAuditEvent{ActorUserID: admin.ID, Action: "invitation_revoke", Result: "success", TargetType: "invitation", TargetID: invitationID, RequestID: ""}
	store, ok := h.store.(interface {
		RevokeInvitation(ctx context.Context, invitationID string) error
	})
	if !ok {
		event.Result = "failed"
		h.logAdminAction(w, r, event)
		writeError(w, http.StatusInternalServerError, "cannot revoke invitation")
		return
	}
	err := store.RevokeInvitation(r.Context(), invitationID)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		event.Result = "no_op"
	case err != nil:
		event.Result = "failed"
		h.logAdminAction(w, r, event)
		logAuthFailure(w, r, event.Action, err)
		writeError(w, http.StatusInternalServerError, "cannot revoke invitation")
		return
	}
	h.logAdminAction(w, r, event)
	w.WriteHeader(http.StatusNoContent)
}

func adminAction(w http.ResponseWriter, event sqlite.TargetAuditEvent) sqlite.TargetAuditEvent {
	event.RequestID = uuid.NewString()
	w.Header().Set("X-Request-ID", event.RequestID)
	// Only log the formats generated for public IDs, not arbitrary path text or
	// the longer invitation credential a client might send by mistake.
	switch event.TargetType {
	case "user", "session":
		if _, err := uuid.Parse(event.TargetID); err != nil || len(event.TargetID) != 36 {
			event.TargetID = ""
		}
	case "invitation":
		if len(event.TargetID) != base64.RawURLEncoding.EncodedLen(16) {
			event.TargetID = ""
		} else if raw, err := base64.RawURLEncoding.Strict().DecodeString(event.TargetID); err != nil || len(raw) != 16 {
			event.TargetID = ""
		}
	}
	return event
}

func (h *Handler) logAdminAction(w http.ResponseWriter, r *http.Request, event sqlite.TargetAuditEvent) {
	if event.RequestID == "" {
		event = adminAction(w, event)
	}
	if err := h.store.CreateTargetAuditEvent(r.Context(), event); err != nil {
		slog.ErrorContext(r.Context(), "write admin audit event", "action", event.Action, "result", event.Result, "request_id", event.RequestID, "error", err)
	}
}

func (h *Handler) revokeSession(w http.ResponseWriter, r *http.Request) {
	admin, ok := h.requireAdmin(w, r)
	if !ok {
		return
	}
	sessionID := r.PathValue("id")
	event := adminAction(w, sqlite.TargetAuditEvent{ActorUserID: admin.ID, Action: "session_revoke", Result: "", TargetType: "session", TargetID: sessionID, RequestID: ""})
	if err := h.store.RevokeSessionWithAudit(r.Context(), sessionID, event); err != nil {
		event.Result = "failed"
		h.logAdminAction(w, r, event)
		logAuthFailure(w, r, event.Action, err)
		writeError(w, http.StatusInternalServerError, "cannot revoke session")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) listInvitations(w http.ResponseWriter, r *http.Request) {
	_, ok := h.requireAdmin(w, r)
	if !ok {
		return
	}
	page, ok := readAdminPage(w, r, "invitations")
	if !ok {
		return
	}
	invitations, err := h.store.ListAdminInvitations(r.Context(), page)
	if err != nil {
		logAuthFailure(w, r, "list invitations", err)
		writeError(w, http.StatusInternalServerError, "cannot list invitations")
		return
	}
	response := make([]adminInvitationDTO, 0, len(invitations.Items))
	for _, invitation := range invitations.Items {
		response = append(response, adminInvitation(invitation.Invitation, invitation.Used))
	}
	writeAdminPage(w, "invitations", response, invitations.Next)
}

func (h *Handler) listSessions(w http.ResponseWriter, r *http.Request) {
	_, current, ok := h.requireAdminSession(w, r)
	if !ok {
		return
	}
	page, ok := readAdminPage(w, r, "sessions")
	if !ok {
		return
	}
	sessions, err := h.store.ListAdminSessions(r.Context(), page, sqlite.SessionActivity{Now: time.Now(), Idle: h.cfg.SessionIdle})
	if err != nil {
		writeAuthUnavailable(w, r, "list active sessions", err)
		return
	}
	response := make([]adminSessionDTO, 0, len(sessions.Items))
	for _, session := range sessions.Items {
		response = append(response, adminSession(session.Session, session.Username, session.Session.ID == current.ID))
	}
	writeAdminPage(w, "sessions", response, sessions.Next)
}

func (h *Handler) requireUserSession(w http.ResponseWriter, r *http.Request) (sqlite.User, sqlite.Session, bool) {
	user, session, err := h.requestSession(r)
	if err != nil {
		if errors.Is(err, service.ErrInfrastructure) {
			writeAuthUnavailable(w, r, "validate session", err)
		} else {
			writeError(w, http.StatusUnauthorized, "sign in required")
		}
		return user, session, false
	}
	return user, session, true
}

func (h *Handler) requestSession(r *http.Request) (sqlite.User, sqlite.Session, error) {
	if user, session, ok := service.VerifiedSessionFromContext(r.Context()); ok {
		return user, session, nil
	}
	return h.auth.ValidateSession(r.Context(), cookieValue(r, "session"))
}

func (h *Handler) requireAdmin(w http.ResponseWriter, r *http.Request) (sqlite.User, bool) {
	user, _, ok := h.requireAdminSession(w, r)
	return user, ok
}

func (h *Handler) requireAdminSession(w http.ResponseWriter, r *http.Request) (sqlite.User, sqlite.Session, bool) {
	user, session, ok := h.requireUserSession(w, r)
	if !ok {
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
	if !session.MFAVerified {
		writeErrorCode(w, http.StatusForbidden, "mfa_reauthentication_required", "Sign in again using two-factor authentication")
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

func writeAuthUnavailable(w http.ResponseWriter, r *http.Request, action string, err error) {
	logAuthFailure(w, r, action, err)
	writeError(w, http.StatusServiceUnavailable, "service unavailable")
}

func logAuthFailure(w http.ResponseWriter, r *http.Request, action string, err error) {
	id := w.Header().Get("X-Request-ID")
	if id == "" {
		id = uuid.NewString()
		w.Header().Set("X-Request-ID", id)
	}
	slog.ErrorContext(r.Context(), "authentication request failed", "operation", action, "request_id", id, "error", err)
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
