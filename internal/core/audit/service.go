package audit

import (
	"context"
	"log/slog"
)

// Repository persists audit events.
type Repository interface {
	CreateAuditEvent(ctx context.Context, actorUserID, action, result string) error
}

// Service logs security-relevant actions without secrets.
type Service struct {
	repo Repository
}

// New creates an audit service.
func New(repo Repository) *Service {
	return &Service{repo: repo}
}

// Log records an audit event.
func (s *Service) Log(ctx context.Context, actorUserID, action, result string) {
	if err := s.repo.CreateAuditEvent(ctx, actorUserID, action, result); err != nil {
		slog.ErrorContext(ctx, "write audit event", "action", action, "result", result, "error", err)
	}
}
