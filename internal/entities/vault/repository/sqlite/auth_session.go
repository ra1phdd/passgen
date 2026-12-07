package sqlite

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
)

var (
	// ErrSessionAccountChanged means the account no longer accepts this authentication factor.
	ErrSessionAccountChanged = errors.New("account does not accept this session proof")
	// ErrRecoveryCodeInvalid indicates that no unused matching recovery code exists.
	ErrRecoveryCodeInvalid = errors.New("recovery code is invalid or already used")
	// ErrTOTPStepUsed indicates that the account already consumed this or a later step.
	ErrTOTPStepUsed = errors.New("TOTP step is already used")
)

// SessionActivity is the evaluation time and idle cutoff for a session.
type SessionActivity struct {
	Now  time.Time
	Idle time.Duration
}

// Allows reports whether the session's time limits permit use at Now.
func (a SessionActivity) Allows(session Session) bool {
	return a.Now.Before(session.ExpiresAt) && !session.LastSeenAt.Before(a.Now.Add(-a.Idle))
}

// Both session timestamps are stored as UTC RFC3339Nano. Ignore Z when comparing
// strings so fractional prefixes sort chronologically without losing precision.
const activeSessionTimes = `rtrim(s.expires_at, 'Z') > ? AND rtrim(s.last_seen_at, 'Z') >= ?`

// RevokeExpiredSession rechecks expiry at the write so a stale read cannot
// revoke a session that a concurrent request already refreshed.
func (r *Repository) RevokeExpiredSession(ctx context.Context, session Session, activity SessionActivity) error {
	if _, err := r.db.ExecContext(ctx, `UPDATE sessions AS s SET revoked_at = ? WHERE s.id = ? AND s.user_id = ? AND s.revoked_at IS NULL
AND NOT (`+activeSessionTimes+`)`, activity.Now.UTC().Format(time.RFC3339Nano), session.ID, session.UserID, sessionInstant(activity.Now), sessionInstant(activity.Now.Add(-activity.Idle))); err != nil {
		return fmt.Errorf("revoke expired session: %w", err)
	}
	return nil
}

func sessionInstant(t time.Time) string {
	return strings.TrimSuffix(t.UTC().Format(time.RFC3339Nano), "Z")
}

// ActiveSession is the public session projection including its owner's username.
type ActiveSession struct {
	Session  Session
	Username string
}

// ListActiveSessions returns only unrevoked, unexpired sessions of active accounts.
func (r *Repository) ListActiveSessions(ctx context.Context, activity SessionActivity) ([]ActiveSession, error) {
	rows, err := r.db.QueryContext(ctx, `SELECT s.id, s.user_id, s.created_at, s.last_seen_at, s.expires_at, u.username
FROM sessions s JOIN users u ON u.id = s.user_id
WHERE s.revoked_at IS NULL AND u.status = 'active' AND `+activeSessionTimes+`
ORDER BY rtrim(s.created_at, 'Z') DESC, s.id DESC`, sessionInstant(activity.Now), sessionInstant(activity.Now.Add(-activity.Idle)))
	if err != nil {
		return nil, fmt.Errorf("list active sessions: %w", err)
	}
	defer rows.Close()
	var sessions []ActiveSession
	for rows.Next() {
		var session ActiveSession
		s := &session.Session
		var created, seen, expiry string
		if err := rows.Scan(&s.ID, &s.UserID, &created, &seen, &expiry, &session.Username); err != nil {
			return nil, fmt.Errorf("scan active session: %w", err)
		}
		if s.CreatedAt, err = time.Parse(time.RFC3339Nano, created); err != nil {
			return nil, fmt.Errorf("parse session creation: %w", err)
		}
		if s.LastSeenAt, err = time.Parse(time.RFC3339Nano, seen); err != nil {
			return nil, fmt.Errorf("parse session activity: %w", err)
		}
		if s.ExpiresAt, err = time.Parse(time.RFC3339Nano, expiry); err != nil {
			return nil, fmt.Errorf("parse session expiry: %w", err)
		}
		sessions = append(sessions, session)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate active sessions: %w", err)
	}
	return sessions, nil
}

// SessionIssue describes a session, its authenticated factor, and the per-owner cap.
type SessionIssue struct {
	Session       Session
	Authenticator []byte
	TOTPStep      int64
	RecoveryHash  []byte
	Idle          time.Duration
	Limit         int
}

// IssueSession atomically checks account status and factor, consumes a recovery
// code when present, issues the session and evicts excess active sessions.
func (r *Repository) IssueSession(ctx context.Context, issue SessionIssue) error {
	recovery := len(issue.RecoveryHash) > 0
	totp := issue.TOTPStep > 0
	if issue.Limit < 1 || (recovery && totp) || issue.Session.MFAVerified != (recovery || totp) {
		return errors.New("invalid session issuance parameters")
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin session issuance: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	// The transaction's first statement is a write, so independent processes
	// serialize before making any policy decision from a transaction snapshot.
	if len(issue.RecoveryHash) > 0 {
		if err := claimSessionRecovery(ctx, tx, issue); err != nil {
			return err
		}
	}
	if err := insertIssuedSession(ctx, tx, issue); err != nil {
		return err
	}
	if totp {
		if err := consumeTOTPStep(ctx, tx, issue); err != nil {
			return err
		}
	}
	if err := trimOwnerSessions(ctx, tx, issue); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit session issuance: %w", err)
	}
	return nil
}

func consumeTOTPStep(ctx context.Context, tx *sql.Tx, issue SessionIssue) error {
	result, err := tx.ExecContext(ctx, `INSERT INTO totp_login_steps (user_id, last_step) VALUES (?, ?)
ON CONFLICT(user_id) DO UPDATE SET last_step = excluded.last_step WHERE excluded.last_step > totp_login_steps.last_step`,
		issue.Session.UserID, issue.TOTPStep)
	if err != nil {
		return fmt.Errorf("consume TOTP step: %w", err)
	}
	count, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("check TOTP step consumption: %w", err)
	}
	if count != 1 {
		return ErrTOTPStepUsed
	}
	return nil
}

func claimSessionRecovery(ctx context.Context, tx *sql.Tx, issue SessionIssue) error {
	result, err := tx.ExecContext(ctx, `UPDATE backup_codes SET used_at = ?
WHERE user_id = ? AND code_hash = ? AND used_at IS NULL
  AND EXISTS (SELECT 1 FROM users WHERE id = backup_codes.user_id AND status = 'active' AND totp_enabled = 1 AND totp_secret = ?)`,
		issue.Session.CreatedAt.UTC().Format(time.RFC3339Nano), issue.Session.UserID, issue.RecoveryHash, issue.Authenticator)
	if err != nil {
		return fmt.Errorf("consume login recovery code: %w", err)
	}
	count, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("check login recovery code consumption: %w", err)
	}
	if count != 1 {
		return ErrRecoveryCodeInvalid
	}
	return nil
}

func insertIssuedSession(ctx context.Context, tx *sql.Tx, issue SessionIssue) error {
	s := issue.Session
	result, err := tx.ExecContext(ctx, `INSERT INTO sessions
(id, token_hash, user_id, csrf_hash, created_at, last_seen_at, expires_at, mfa_verified)
SELECT ?, ?, id, ?, ?, ?, ?, ? FROM users
WHERE id = ? AND status = 'active' AND ((totp_enabled = 0 AND NOT ?) OR (totp_enabled = 1 AND ? AND totp_secret = ?))`,
		s.ID, s.TokenHash, s.CSRFHash, s.CreatedAt.UTC().Format(time.RFC3339Nano),
		s.LastSeenAt.UTC().Format(time.RFC3339Nano), s.ExpiresAt.UTC().Format(time.RFC3339Nano), s.MFAVerified,
		s.UserID, s.MFAVerified, s.MFAVerified, issue.Authenticator)
	if err != nil {
		return fmt.Errorf("insert issued session: %w", err)
	}
	count, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("check session insertion: %w", err)
	}
	if count != 1 {
		return ErrSessionAccountChanged
	}
	return nil
}

func trimOwnerSessions(ctx context.Context, tx *sql.Tx, issue SessionIssue) error {
	s := issue.Session
	if _, err := tx.ExecContext(ctx, `UPDATE sessions SET revoked_at = ?
WHERE user_id = ? AND id IN (
    SELECT s.id FROM sessions s WHERE s.user_id = ? AND s.id != ? AND s.revoked_at IS NULL AND `+activeSessionTimes+`
    ORDER BY rtrim(s.created_at, 'Z') DESC, s.id DESC LIMIT -1 OFFSET ?
)`, s.CreatedAt.UTC().Format(time.RFC3339Nano), s.UserID, s.UserID, s.ID, sessionInstant(s.CreatedAt), sessionInstant(s.CreatedAt.Add(-issue.Idle)), issue.Limit-1); err != nil {
		return fmt.Errorf("evict owner sessions: %w", err)
	}
	return nil
}
