package http

import (
	"crypto/hmac"
	"crypto/sha256"
	"errors"
	"net/http"
	"time"

	"github.com/ra1phdd/passgen/internal/core/encoding"
	"github.com/ra1phdd/passgen/internal/entities/auth/service"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

const sessionActivityPath = "/api/auth/session/activity"
const sessionWrapPath = "/api/auth/session/wrap"

type sessionDeadlineDTO struct {
	ID          string `json:"id"`
	ServerTime  int64  `json:"server_time_ms"`
	Absolute    int64  `json:"expires_at_ms"`
	Idle        int64  `json:"idle_expires_at_ms"`
	IdleTimeout int64  `json:"idle_timeout_ms"`
}

func (h *Handler) sessionDeadline(session sqlite.Session) sessionDeadlineDTO {
	return sessionDeadlineDTO{
		ID: session.ID, ServerTime: time.Now().UnixMilli(), Absolute: session.ExpiresAt.UnixMilli(),
		Idle: session.LastSeenAt.Add(h.cfg.SessionIdle).UnixMilli(), IdleTimeout: h.cfg.SessionIdle.Milliseconds(),
	}
}

func (h *Handler) issuedSessionDeadline(result service.SessionResult) sessionDeadlineDTO {
	var session sqlite.Session
	session.ID, session.LastSeenAt, session.ExpiresAt = result.SessionID, result.IssuedAt, result.ExpiresAt
	return h.sessionDeadline(session)
}

func (h *Handler) inspectSession(w http.ResponseWriter, r *http.Request) (sqlite.User, sqlite.Session, bool) {
	user, session, err := h.auth.InspectSession(r.Context(), cookieValue(r, "session"))
	if err != nil {
		if errors.Is(err, service.ErrInfrastructure) {
			writeAuthUnavailable(w, r, "inspect session", err)
		} else {
			writeError(w, http.StatusUnauthorized, "sign in required")
		}
		return user, session, false
	}
	return user, session, true
}

func (h *Handler) sessionStatus(w http.ResponseWriter, r *http.Request) {
	if _, session, ok := h.inspectSession(w, r); ok {
		writeJSON(w, http.StatusOK, h.sessionDeadline(session))
	}
}

func (h *Handler) sessionActivity(w http.ResponseWriter, r *http.Request) {
	var body struct {
		SessionID string `json:"session_id"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	_, expected, ok := service.VerifiedSessionFromContext(r.Context())
	if !ok || body.SessionID == "" || expected.ID != body.SessionID {
		writeError(w, http.StatusUnauthorized, "sign in required")
		return
	}
	if _, _, err := h.auth.ValidateSession(r.Context(), cookieValue(r, "session")); err != nil {
		if errors.Is(err, service.ErrInfrastructure) {
			writeAuthUnavailable(w, r, "renew session activity", err)
		} else {
			writeError(w, http.StatusUnauthorized, "sign in required")
		}
		return
	}
	h.sessionStatus(w, r)
}

func (h *Handler) sessionWrap(w http.ResponseWriter, r *http.Request) {
	var body struct {
		SessionID string `json:"session_id"`
		TabNonce  string `json:"tab_nonce"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	user, session, ok := service.VerifiedSessionFromContext(r.Context())
	if !ok || body.SessionID == "" || session.ID != body.SessionID {
		writeError(w, http.StatusUnauthorized, "sign in required")
		return
	}
	if user.TOTPEnabled && !session.MFAVerified {
		writeErrorCode(w, http.StatusForbidden, "mfa_reauthentication_required", "Sign in again using two-factor authentication")
		return
	}
	nonce, err := encoding.DecodeRawURL(body.TabNonce)
	if err != nil || len(nonce) != sha256.Size || encoding.EncodeRawURL(nonce) != body.TabNonce {
		writeError(w, http.StatusBadRequest, "invalid tab nonce")
		return
	}
	// The raw HttpOnly cookie is high-entropy and never returned or persisted here.
	// This is a domain-separated derivative, never an API credential. No vault
	// key or ciphertext enters this endpoint, and the derivative is not stored.
	mac := hmac.New(sha256.New, []byte(cookieValue(r, "session")))
	if _, err := mac.Write([]byte("passgen-tab-wrap-v1\x00" + session.ID + "\x00" + body.TabNonce)); err != nil {
		writeAuthUnavailable(w, r, "derive tab wrapping key", err)
		return
	}
	key := mac.Sum(nil)
	defer clear(key)
	writeJSON(w, http.StatusOK, map[string]any{
		"key": encoding.EncodeRawURL(key), "session": h.sessionDeadline(session),
		"user": publicUser(user), "mfa_verified": session.MFAVerified,
	})
}
