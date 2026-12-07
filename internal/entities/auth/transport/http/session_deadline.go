package http

import (
	"errors"
	"net/http"
	"time"

	"github.com/ra1phdd/passgen/internal/entities/auth/service"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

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

func (h *Handler) sessionStatus(w http.ResponseWriter, r *http.Request) {
	_, session, err := h.auth.InspectSession(r.Context(), cookieValue(r, "session"))
	if err != nil {
		if errors.Is(err, service.ErrInfrastructure) {
			writeAuthUnavailable(w, r, "inspect session", err)
		} else {
			writeError(w, http.StatusUnauthorized, "sign in required")
		}
		return
	}
	writeJSON(w, http.StatusOK, h.sessionDeadline(session))
}
