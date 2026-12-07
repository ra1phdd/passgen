package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
)

// ErrTOTPEnrollmentChanged means setup is no longer allowed or the attempt is no longer current.
var ErrTOTPEnrollmentChanged = errors.New("TOTP enrollment is no longer current")

// TOTPEnrollmentKey binds an attempt to one account and one authenticated session.
type TOTPEnrollmentKey struct {
	UserID    string
	SessionID string
	ID        string
}

// TOTPEnrollment stores only encrypted credentials and recovery-code verifiers.
type TOTPEnrollment struct {
	Key             TOTPEnrollmentKey
	EncryptedSecret []byte
	BackupHashes    [][]byte
	ExpiresAt       time.Time
}

// SaveTOTPEnrollment replaces the pending attempt only while the account has no active TOTP.
func (r *Repository) SaveTOTPEnrollment(ctx context.Context, pending TOTPEnrollment) error {
	hashes, err := json.Marshal(pending.BackupHashes)
	if err != nil {
		return fmt.Errorf("encode pending recovery hashes: %w", err)
	}
	result, err := r.db.ExecContext(ctx, `
INSERT INTO totp_enrollments (user_id, session_id, enrollment_id, encrypted_secret, backup_hashes, expires_at_ms)
SELECT u.id, s.id, ?, ?, ?, ? FROM users u JOIN sessions s ON s.user_id = u.id
WHERE u.id = ? AND u.status = 'active' AND u.totp_enabled = 0
  AND s.id = ? AND s.revoked_at IS NULL AND julianday(s.expires_at) > julianday('now')
ON CONFLICT(user_id) DO UPDATE SET session_id = excluded.session_id, enrollment_id = excluded.enrollment_id,
    encrypted_secret = excluded.encrypted_secret, backup_hashes = excluded.backup_hashes, expires_at_ms = excluded.expires_at_ms`,
		pending.Key.ID, pending.EncryptedSecret, hashes, pending.ExpiresAt.UnixMilli(), pending.Key.UserID, pending.Key.SessionID)
	return requireEnrollmentRow(result, err, "save pending TOTP")
}

// FindTOTPEnrollmentSecret reads the encrypted secret for precisely the presented attempt.
func (r *Repository) FindTOTPEnrollmentSecret(ctx context.Context, key TOTPEnrollmentKey) ([]byte, error) {
	var secret []byte
	err := r.db.QueryRowContext(ctx, `SELECT encrypted_secret FROM totp_enrollments
WHERE user_id = ? AND session_id = ? AND enrollment_id = ? AND expires_at_ms > unixepoch('subsec') * 1000`,
		key.UserID, key.SessionID, key.ID).Scan(&secret)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrTOTPEnrollmentChanged
	}
	if err != nil {
		return nil, fmt.Errorf("find pending TOTP: %w", err)
	}
	return secret, nil
}

// ActivateTOTPEnrollment commits the exact attempt and substitutes its verified session in one transaction.
func (r *Repository) ActivateTOTPEnrollment(ctx context.Context, key TOTPEnrollmentKey, issue SessionIssue) error {
	if issue.Session.UserID != key.UserID || issue.Limit < 1 {
		return errors.New("invalid enrollment session parameters")
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin TOTP activation: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var secret, encodedHashes []byte
	err = tx.QueryRowContext(ctx, `DELETE FROM totp_enrollments
WHERE user_id = ? AND session_id = ? AND enrollment_id = ? AND expires_at_ms > unixepoch('subsec') * 1000
  AND EXISTS (SELECT 1 FROM sessions WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND julianday(expires_at) > julianday('now'))
RETURNING encrypted_secret, backup_hashes`, key.UserID, key.SessionID, key.ID, key.SessionID, key.UserID).Scan(&secret, &encodedHashes)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrTOTPEnrollmentChanged
	}
	if err != nil {
		return fmt.Errorf("claim pending TOTP: %w", err)
	}
	result, err := tx.ExecContext(ctx, `UPDATE users SET totp_secret = ?, totp_enabled = 1, updated_at = datetime('now')
WHERE id = ? AND status = 'active' AND totp_enabled = 0`, secret, key.UserID)
	if err := requireEnrollmentRow(result, err, "activate TOTP"); err != nil {
		return err
	}
	if err := replaceEnrollmentBackupCodes(ctx, tx, key.UserID, encodedHashes); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE sessions SET revoked_at = datetime('now') WHERE user_id = ? AND revoked_at IS NULL AND (mfa_verified = 0 OR id = ?)`, key.UserID, key.SessionID); err != nil {
		return fmt.Errorf("revoke unverified sessions: %w", err)
	}
	issue.Session.MFAVerified = true
	issue.Authenticator = secret
	if err := insertIssuedSession(ctx, tx, issue); err != nil {
		return fmt.Errorf("insert verified enrollment session: %w", err)
	}
	if err := trimOwnerSessions(ctx, tx, issue); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit TOTP activation: %w", err)
	}
	return nil
}

func replaceEnrollmentBackupCodes(ctx context.Context, tx *sql.Tx, userID string, encodedHashes []byte) error {
	var hashes [][]byte
	if err := json.Unmarshal(encodedHashes, &hashes); err != nil {
		return fmt.Errorf("decode pending recovery hashes: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM backup_codes WHERE user_id = ?`, userID); err != nil {
		return fmt.Errorf("delete previous recovery codes: %w", err)
	}
	for _, hash := range hashes {
		if _, err := tx.ExecContext(ctx, `INSERT INTO backup_codes (id, user_id, code_hash) VALUES (?, ?, ?)`, uuid.NewString(), userID, hash); err != nil {
			return fmt.Errorf("insert enrolled recovery code: %w", err)
		}
	}
	return nil
}

func requireEnrollmentRow(result sql.Result, err error, operation string) error {
	if err != nil {
		return fmt.Errorf("%s: %w", operation, err)
	}
	count, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("%s row count: %w", operation, err)
	}
	if count != 1 {
		return ErrTOTPEnrollmentChanged
	}
	return nil
}
