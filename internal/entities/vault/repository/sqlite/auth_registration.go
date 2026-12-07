package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"
)

var (
	// ErrInvitationInvalid indicates an unavailable, expired, or used invitation.
	ErrInvitationInvalid = errors.New("invitation is invalid or expired")
	// ErrUsernameTaken means another account already owns this username.
	ErrUsernameTaken = errors.New("username is already taken")
)

type authExecer interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

// InvitationClaim identifies a one-time invitation and its validation time.
type InvitationClaim struct {
	TokenHash []byte
	Now       time.Time
}

const availableInvitation = `token_hash = ? AND used_at IS NULL AND rtrim(expires_at, 'Z') > ?`

// CheckInvitation validates availability without redeeming the invitation.
func (r *Repository) CheckInvitation(ctx context.Context, claim InvitationClaim) error {
	var found bool
	if err := r.db.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM invitations WHERE `+availableInvitation+`)`,
		claim.TokenHash, sessionInstant(claim.Now)).Scan(&found); err != nil {
		return fmt.Errorf("check invitation: %w", err)
	}
	if !found {
		return ErrInvitationInvalid
	}
	return nil
}

// CreateInvitedUser consumes an invitation only if the new account is committed.
func (r *Repository) CreateInvitedUser(ctx context.Context, claim InvitationClaim, user User) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin invited registration: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if err := consumeInvitation(ctx, tx, claim); err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, insertUserSQL+` ON CONFLICT(username) DO NOTHING`,
		user.ID, user.Username, user.Role, user.Status, user.OpaqueRecord, user.CredentialID,
		user.VaultEnvelope, user.TOTPSecret, user.TOTPEnabled)
	if err != nil {
		return fmt.Errorf("insert invited user: %w", err)
	}
	count, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("check invited user insertion: %w", err)
	}
	if count != 1 {
		return ErrUsernameTaken
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit invited registration: %w", err)
	}
	return nil
}

const insertUserSQL = `INSERT INTO users (id, username, role, status, opaque_record, credential_id, vault_envelope, totp_secret, totp_enabled, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`
