package service

import (
	"context"

	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

type verifiedSessionKey struct{}

type verifiedSession struct {
	user    sqlite.User
	session sqlite.Session
}

// WithVerifiedSession passes an authenticated session to handlers of the same request.
func WithVerifiedSession(ctx context.Context, user sqlite.User, session sqlite.Session) context.Context {
	return context.WithValue(ctx, verifiedSessionKey{}, verifiedSession{user: user, session: session})
}

// VerifiedSessionFromContext returns the current request's verified session, if available.
func VerifiedSessionFromContext(ctx context.Context) (sqlite.User, sqlite.Session, bool) {
	verified, ok := ctx.Value(verifiedSessionKey{}).(verifiedSession)
	return verified.user, verified.session, ok
}
