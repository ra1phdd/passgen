package sqlite

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"embed"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/pressly/goose/v3"
	sqlite3 "modernc.org/sqlite"

)

//go:embed migrations/*.sql
var embedMigrations embed.FS

var gooseMigrationMu sync.Mutex

// ErrVaultFull means that an item cannot be added to a vault at its quota.
var ErrVaultFull = errors.New("vault is full")

// Item is the opaque representation of one encrypted vault record.
type Item struct {
	ID         string
	Nonce      []byte
	Ciphertext []byte
	Version    int
	Revision   string
}

// User contains the server-side authentication metadata for one account.
type User struct {
	ID            string
	Username      string
	Role          string
	Status        string
	OpaqueRecord  []byte
	CredentialID  []byte
	VaultEnvelope []byte
	TOTPSecret    []byte
	TOTPEnabled   bool
}

// Session contains server-side session metadata.
type Session struct {
	ID         string
	TokenHash  []byte
	CSRFHash   []byte
	UserID     string
	CreatedAt  time.Time
	LastSeenAt time.Time
	ExpiresAt  time.Time
	MFAVerified bool
}

// Invitation contains a hashed one-time registration token.
type Invitation struct {
	ID        string
	TokenHash []byte
	CreatedBy string
	CreatedAt time.Time
	ExpiresAt time.Time
}

// ListedInvitation adds consumption state to public invitation metadata.
type ListedInvitation struct {
	Invitation

	Used bool
}

// Repository stores encrypted vault records without interpreting their payload.
type Repository struct {
	db *sql.DB
}

// Open opens a SQLite database and applies the vault schema.
func Open(path string) (*Repository, error) {
	connector, err := sqlite3.NewConnector(path)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	db := sql.OpenDB(vaultConnector{Connector: connector})
	db.SetMaxOpenConns(1)
	repo := &Repository{db: db}
	if err := repo.migrate(context.Background()); err != nil {
		_ = db.Close()
		return nil, err
	}
	return repo, nil
}

// vaultConnector sets connection-local invariants after SQLite applies the DSN options.
type vaultConnector struct{ driver.Connector }

func (c vaultConnector) Connect(ctx context.Context) (driver.Conn, error) {
	conn, err := c.Connector.Connect(ctx)
	if err != nil {
		return nil, fmt.Errorf("connect sqlite: %w", err)
	}
	exec, ok := conn.(driver.ExecerContext)
	if !ok {
		return nil, errors.Join(errors.New("sqlite connection does not support context execution"), conn.Close())
	}
	if _, err := exec.ExecContext(ctx, `PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;`, nil); err != nil {
		return nil, errors.Join(fmt.Errorf("configure sqlite connection: %w", err), conn.Close())
	}
	return conn, nil
}

func (r *Repository) migrate(ctx context.Context) error {
	gooseMigrationMu.Lock()
	defer gooseMigrationMu.Unlock()

	// WAL is persisted in the database; it cannot be enabled on an in-memory database.
	if _, err := r.db.ExecContext(ctx, `PRAGMA journal_mode = WAL`); err != nil {
		return fmt.Errorf("enable WAL: %w", err)
	}

	// Run goose migrations
	goose.SetBaseFS(embedMigrations)
	if err := goose.SetDialect("sqlite3"); err != nil {
		return fmt.Errorf("set goose dialect: %w", err)
	}
	if err := goose.Up(r.db, "migrations"); err != nil {
		return fmt.Errorf("run migrations: %w", err)
	}
	return nil
}

// Close releases the database handle.
func (r *Repository) Close() error {
	return r.db.Close()
}

// CheckReadiness verifies that the application schema is available for reads.
func (r *Repository) CheckReadiness(ctx context.Context) error {
	var usersExist, itemsExist bool
	if err := r.db.QueryRowContext(ctx, `SELECT EXISTS (SELECT id FROM users), EXISTS (SELECT id FROM vault_items)`).Scan(&usersExist, &itemsExist); err != nil {
		return fmt.Errorf("check sqlite schema: %w", err)
	}
	return nil
}

// CreateUser persists a new account and its opaque authentication record.
func (r *Repository) CreateUser(ctx context.Context, user User) error {
	_, err := r.db.ExecContext(ctx, insertUserSQL,
		user.ID, user.Username, user.Role, user.Status, user.OpaqueRecord, user.CredentialID,
		user.VaultEnvelope, user.TOTPSecret, user.TOTPEnabled)
	if err != nil {
		return fmt.Errorf("create user: %w", err)
	}
	return nil
}

// CreateFirstUser creates the bootstrap account, returning false if an account already exists.
func (r *Repository) CreateFirstUser(ctx context.Context, user User) (bool, error) {
	// The existence check shares the INSERT's SQLite write transaction across connections.
	result, err := r.db.ExecContext(ctx, `
INSERT INTO users (id, username, role, status, opaque_record, credential_id, vault_envelope, totp_secret, totp_enabled, created_at, updated_at)
SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now')
WHERE NOT EXISTS (SELECT 1 FROM users)`,
		user.ID, user.Username, user.Role, user.Status, user.OpaqueRecord, user.CredentialID,
		user.VaultEnvelope, user.TOTPSecret, user.TOTPEnabled)
	if err != nil {
		return false, fmt.Errorf("create first user: %w", err)
	}
	created, err := result.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("check first user creation: %w", err)
	}
	return created == 1, nil
}

// FindUserByUsername returns authentication metadata for a username.
func (r *Repository) FindUserByUsername(ctx context.Context, username string) (User, error) {
	var user User
	var totpEnabled int
	err := r.db.QueryRowContext(ctx, `
SELECT id, username, role, status, opaque_record, credential_id, vault_envelope, totp_secret, totp_enabled
FROM users WHERE username = ?`, username).Scan(
		&user.ID, &user.Username, &user.Role, &user.Status, &user.OpaqueRecord, &user.CredentialID,
		&user.VaultEnvelope, &user.TOTPSecret, &totpEnabled)
	if err != nil {
		return User{}, fmt.Errorf("find user: %w", err)
	}
	user.TOTPEnabled = totpEnabled != 0
	return user, nil
}

// FindUserByID returns user metadata by stable ID.
func (r *Repository) FindUserByID(ctx context.Context, userID string) (User, error) {
	var user User
	var totpEnabled int
	err := r.db.QueryRowContext(ctx, `
SELECT id, username, role, status, opaque_record, credential_id, vault_envelope, totp_secret, totp_enabled
FROM users WHERE id = ?`, userID).Scan(
		&user.ID, &user.Username, &user.Role, &user.Status, &user.OpaqueRecord, &user.CredentialID,
		&user.VaultEnvelope, &user.TOTPSecret, &totpEnabled)
	if err != nil {
		return User{}, fmt.Errorf("find user by id: %w", err)
	}
	user.TOTPEnabled = totpEnabled != 0
	return user, nil
}

// ListUsers returns administrative metadata without vault payloads.
func (r *Repository) ListUsers(ctx context.Context) ([]User, error) {
	rows, err := r.db.QueryContext(ctx, `SELECT id, username, role, status, totp_enabled FROM users ORDER BY username`)
	if err != nil {
		return nil, fmt.Errorf("list users: %w", err)
	}
	defer rows.Close()
	users := make([]User, 0)
	for rows.Next() {
		var user User
		var totpEnabled int
		if err := rows.Scan(&user.ID, &user.Username, &user.Role, &user.Status, &totpEnabled); err != nil {
			return nil, fmt.Errorf("scan user: %w", err)
		}
		user.TOTPEnabled = totpEnabled != 0
		users = append(users, user)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate users: %w", err)
	}
	return users, nil
}

// ErrUserStatusUnchanged indicates that the user already has the requested status.
var ErrUserStatusUnchanged = errors.New("user status unchanged")

// SetUserStatus changes an account status. It returns sql.ErrNoRows for an absent
// account and ErrUserStatusUnchanged when there was no change.
func (r *Repository) SetUserStatus(ctx context.Context, userID, status string) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin user status update: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	// Start with a write so a concurrent delete cannot change the meaning of zero affected rows.
	result, err := tx.ExecContext(ctx, `UPDATE users SET status = ?, updated_at = datetime('now') WHERE id = ? AND status <> ?`, status, userID, status)
	if err != nil {
		return fmt.Errorf("set user status: %w", err)
	}
	count, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("check user status update: %w", err)
	}
	if count == 0 {
		var exists bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM users WHERE id = ?)`, userID).Scan(&exists); err != nil {
			return fmt.Errorf("check user existence: %w", err)
		}
		if !exists {
			return sql.ErrNoRows
		}
		return ErrUserStatusUnchanged
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit user status update: %w", err)
	}
	return nil
}

// CountUsers returns the number of registered accounts.
func (r *Repository) CountUsers(ctx context.Context) (int, error) {
	var count int
	if err := r.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM users`).Scan(&count); err != nil {
		return 0, fmt.Errorf("count users: %w", err)
	}
	return count, nil
}

// SetVaultEnvelope stores the encrypted client-side vault envelope.
func (r *Repository) SetVaultEnvelope(ctx context.Context, userID string, envelope []byte) error {
	if _, err := r.db.ExecContext(ctx, `UPDATE users SET vault_envelope = ?, updated_at = datetime('now') WHERE id = ?`, envelope, userID); err != nil {
		return fmt.Errorf("set vault envelope: %w", err)
	}
	return nil
}

// SetTOTP stores an encrypted TOTP secret and its enabled state.
func (r *Repository) SetTOTP(ctx context.Context, userID string, encryptedSecret []byte, enabled bool) error {
	if _, err := r.db.ExecContext(ctx, `UPDATE users SET totp_secret = ?, totp_enabled = ?, updated_at = datetime('now') WHERE id = ?`, encryptedSecret, enabled, userID); err != nil {
		return fmt.Errorf("set totp: %w", err)
	}
	return nil
}

// ReplaceBackupCodes replaces one user's one-time recovery code hashes.
func (r *Repository) ReplaceBackupCodes(ctx context.Context, userID string, hashes [][]byte) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin backup code replacement: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `DELETE FROM backup_codes WHERE user_id = ?`, userID); err != nil {
		return fmt.Errorf("delete backup codes: %w", err)
	}
	for _, hash := range hashes {
		if _, err := tx.ExecContext(ctx, `INSERT INTO backup_codes(id, user_id, code_hash) VALUES (?, ?, ?)`, uuid.NewString(), userID, hash); err != nil {
			return fmt.Errorf("insert backup code: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit backup codes: %w", err)
	}
	return nil
}

// ConsumeBackupCode atomically marks one matching recovery code as used.
func (r *Repository) ConsumeBackupCode(ctx context.Context, userID string, codeHash []byte) (bool, error) {
	result, err := r.db.ExecContext(ctx, `UPDATE backup_codes SET used_at = datetime('now') WHERE user_id = ? AND code_hash = ? AND used_at IS NULL`, userID, codeHash)
	if err != nil {
		return false, fmt.Errorf("consume backup code: %w", err)
	}
	count, err := result.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("check backup code consumption: %w", err)
	}
	return count == 1, nil
}

// SetSetupToken replaces the one-time bootstrap token.
func (r *Repository) SetSetupToken(ctx context.Context, tokenHash []byte, expiresAt time.Time) error {
	if _, err := r.db.ExecContext(ctx, `INSERT INTO setup_tokens(id, token_hash, expires_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET token_hash=excluded.token_hash, expires_at=excluded.expires_at`, tokenHash, expiresAt.UTC().Format(time.RFC3339Nano)); err != nil {
		return fmt.Errorf("set setup token: %w", err)
	}
	return nil
}

// GetSetupToken returns the current bootstrap token hash and expiration.
func (r *Repository) GetSetupToken(ctx context.Context) ([]byte, time.Time, error) {
	var hash []byte
	var expires string
	if err := r.db.QueryRowContext(ctx, `SELECT token_hash, expires_at FROM setup_tokens WHERE id = 1`).Scan(&hash, &expires); err != nil {
		return nil, time.Time{}, fmt.Errorf("get setup token: %w", err)
	}
	expiresAt, err := time.Parse(time.RFC3339Nano, expires)
	if err != nil {
		return nil, time.Time{}, fmt.Errorf("parse setup expiry: %w", err)
	}
	return hash, expiresAt, nil
}

// ConsumeSetupToken atomically invalidates the bootstrap token once.
func (r *Repository) ConsumeSetupToken(ctx context.Context, tokenHash []byte, now time.Time) error {
	result, err := r.db.ExecContext(ctx, `DELETE FROM setup_tokens WHERE id = 1 AND token_hash = ? AND expires_at > ?`, tokenHash, now.UTC().Format(time.RFC3339Nano))
	if err != nil {
		return fmt.Errorf("consume setup token: %w", err)
	}
	count, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("check setup token consumption: %w", err)
	}
	if count != 1 {
		return errors.New("setup token is invalid or expired")
	}
	return nil
}

// DeleteSetupToken invalidates bootstrap access.
func (r *Repository) DeleteSetupToken(ctx context.Context) error {
	if _, err := r.db.ExecContext(ctx, `DELETE FROM setup_tokens WHERE id = 1`); err != nil {
		return fmt.Errorf("delete setup token: %w", err)
	}
	return nil
}

// CreateInvitation stores a new hashed invitation token.
func (r *Repository) CreateInvitation(ctx context.Context, invitation Invitation) error {
	if _, err := r.db.ExecContext(ctx, `INSERT INTO invitations(id, token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?)`, invitation.ID, invitation.TokenHash, invitation.CreatedBy, invitation.CreatedAt.UTC().Format(time.RFC3339Nano), invitation.ExpiresAt.UTC().Format(time.RFC3339Nano)); err != nil {
		return fmt.Errorf("create invitation: %w", err)
	}
	return nil
}

// ConsumeInvitation validates and atomically consumes a token.
func (r *Repository) ConsumeInvitation(ctx context.Context, tokenHash []byte, now time.Time) error {
	return consumeInvitation(ctx, r.db, InvitationClaim{TokenHash: tokenHash, Now: now})
}

func consumeInvitation(ctx context.Context, db authExecer, redemption InvitationClaim) error {
	// Drop the UTC suffix so a shorter fractional prefix sorts first.
	timestamp := redemption.Now.UTC().Format(time.RFC3339Nano)
	result, err := db.ExecContext(ctx, `UPDATE invitations SET used_at = ? WHERE `+availableInvitation,
		timestamp, redemption.TokenHash, strings.TrimSuffix(timestamp, "Z"))
	if err != nil {
		return fmt.Errorf("consume invitation: %w", err)
	}
	count, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("check invitation consumption: %w", err)
	}
	if count != 1 {
		return ErrInvitationInvalid
	}
	return nil
}

// RevokeInvitation deletes an unused invitation, or returns sql.ErrNoRows when none matched.
func (r *Repository) RevokeInvitation(ctx context.Context, invitationID string) error {
	result, err := r.db.ExecContext(ctx, `DELETE FROM invitations WHERE id = ? AND used_at IS NULL`, invitationID)
	if err != nil {
		return fmt.Errorf("revoke invitation: %w", err)
	}
	count, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("check invitation revocation: %w", err)
	}
	if count != 1 {
		return sql.ErrNoRows
	}
	return nil
}

// ListInvitations returns all invitations (active and used).
func (r *Repository) ListInvitations(ctx context.Context) ([]ListedInvitation, error) {
	rows, err := r.db.QueryContext(ctx, `SELECT id, created_by, created_at, expires_at, used_at FROM invitations ORDER BY created_at DESC`)
	if err != nil {
		return nil, fmt.Errorf("list invitations: %w", err)
	}
	defer rows.Close()
	var invitations []ListedInvitation
	for rows.Next() {
		var inv ListedInvitation
		var created, expires, used sql.NullString
		if err := rows.Scan(&inv.ID, &inv.CreatedBy, &created, &expires, &used); err != nil {
			return nil, fmt.Errorf("scan invitation: %w", err)
		}
		inv.Used = used.Valid
		if created.Valid {
			if inv.CreatedAt, err = time.Parse(time.RFC3339Nano, created.String); err != nil {
				return nil, fmt.Errorf("parse created_at: %w", err)
			}
		}
		if expires.Valid {
			if inv.ExpiresAt, err = time.Parse(time.RFC3339Nano, expires.String); err != nil {
				return nil, fmt.Errorf("parse expires_at: %w", err)
			}
		}
		invitations = append(invitations, inv)
	}
	return invitations, rows.Err()
}

// ListSessions returns all unrevoked sessions, including expired sessions.
func (r *Repository) ListSessions(ctx context.Context) ([]Session, error) {
	rows, err := r.db.QueryContext(ctx, `SELECT id, user_id, created_at, last_seen_at, expires_at FROM sessions WHERE revoked_at IS NULL ORDER BY created_at DESC`)
	if err != nil {
		return nil, fmt.Errorf("list sessions: %w", err)
	}
	defer rows.Close()
	var sessions []Session
	for rows.Next() {
		var sess Session
		var created, lastSeen, expires string
		if err := rows.Scan(&sess.ID, &sess.UserID, &created, &lastSeen, &expires); err != nil {
			return nil, fmt.Errorf("scan session: %w", err)
		}
		if sess.CreatedAt, err = time.Parse(time.RFC3339Nano, created); err != nil {
			return nil, fmt.Errorf("parse created_at: %w", err)
		}
		if sess.LastSeenAt, err = time.Parse(time.RFC3339Nano, lastSeen); err != nil {
			return nil, fmt.Errorf("parse last_seen_at: %w", err)
		}
		if sess.ExpiresAt, err = time.Parse(time.RFC3339Nano, expires); err != nil {
			return nil, fmt.Errorf("parse expires_at: %w", err)
		}
		sessions = append(sessions, sess)
	}
	return sessions, rows.Err()
}

// CreateSession stores only hashes of the browser tokens.
func (r *Repository) CreateSession(ctx context.Context, session Session) error {
	_, err := r.db.ExecContext(ctx, `INSERT INTO sessions(id, token_hash, user_id, csrf_hash, created_at, last_seen_at, expires_at, mfa_verified) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, session.ID, session.TokenHash, session.UserID, session.CSRFHash, session.CreatedAt.UTC().Format(time.RFC3339Nano), session.LastSeenAt.UTC().Format(time.RFC3339Nano), session.ExpiresAt.UTC().Format(time.RFC3339Nano), session.MFAVerified)
	if err != nil {
		return fmt.Errorf("create session: %w", err)
	}
	return nil
}

// FindSession retrieves a session by its token hash.
func (r *Repository) FindSession(ctx context.Context, tokenHash []byte) (Session, error) {
	var session Session
	var created, lastSeen, expires string
	if err := r.db.QueryRowContext(ctx, `SELECT id, token_hash, user_id, csrf_hash, created_at, last_seen_at, expires_at, mfa_verified FROM sessions WHERE token_hash = ? AND revoked_at IS NULL`, tokenHash).Scan(&session.ID, &session.TokenHash, &session.UserID, &session.CSRFHash, &created, &lastSeen, &expires, &session.MFAVerified); err != nil {
		return Session{}, fmt.Errorf("find session: %w", err)
	}
	var err error
	if session.CreatedAt, err = time.Parse(time.RFC3339Nano, created); err != nil {
		return Session{}, fmt.Errorf("parse session created time: %w", err)
	}
	if session.LastSeenAt, err = time.Parse(time.RFC3339Nano, lastSeen); err != nil {
		return Session{}, fmt.Errorf("parse session last seen time: %w", err)
	}
	if session.ExpiresAt, err = time.Parse(time.RFC3339Nano, expires); err != nil {
		return Session{}, fmt.Errorf("parse session expiry: %w", err)
	}
	return session, nil
}

// TouchSession updates activity monotonically, or reports sql.ErrNoRows for an inactive session.
func (r *Repository) TouchSession(ctx context.Context, sessionID string, lastSeenAt time.Time) error {
	timestamp := lastSeenAt.UTC().Format(time.RFC3339Nano)
	result, err := r.db.ExecContext(ctx, `
UPDATE sessions SET last_seen_at = CASE WHEN rtrim(last_seen_at, 'Z') < ? THEN ? ELSE last_seen_at END
WHERE id = ? AND revoked_at IS NULL`, strings.TrimSuffix(timestamp, "Z"), timestamp, sessionID)
	if err != nil {
		return fmt.Errorf("touch session: %w", err)
	}
	count, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("check session activity update: %w", err)
	}
	if count == 0 {
		return sql.ErrNoRows
	}
	return nil
}

// RevokeSession revokes one session.
func (r *Repository) RevokeSession(ctx context.Context, sessionID string) error {
	if _, err := r.db.ExecContext(ctx, `UPDATE sessions SET revoked_at = datetime('now') WHERE id = ?`, sessionID); err != nil {
		return fmt.Errorf("revoke session: %w", err)
	}
	return nil
}

// DeleteUser cascades all user-owned metadata and encrypted vault records.
func (r *Repository) DeleteUser(ctx context.Context, userID string) error {
	if _, err := r.db.ExecContext(ctx, `DELETE FROM users WHERE id = ?`, userID); err != nil {
		return fmt.Errorf("delete user: %w", err)
	}
	return nil
}

// Put inserts or replaces one encrypted record for a user. Inserts at the quota return ErrVaultFull.
func (r *Repository) Put(ctx context.Context, userID string, item Item) error {
	if item.Version == 0 {
		item.Version = 1
	}
	_, err := r.db.ExecContext(ctx, `
INSERT INTO vault_items (id, user_id, nonce, ciphertext, format_version, created_at, updated_at, revision)
VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, datetime('now'), lower(hex(randomblob(16))))
ON CONFLICT(user_id, id) DO UPDATE SET nonce=excluded.nonce, ciphertext=excluded.ciphertext,
format_version=excluded.format_version, updated_at=datetime('now'), revision=excluded.revision`, item.ID, userID, item.Nonce, item.Ciphertext, item.Version)
	if err != nil {
		if isVaultQuota(err) {
			return ErrVaultFull
		}
		return fmt.Errorf("put vault item: %w", err)
	}
	return nil
}

// List returns only records owned by userID.
func (r *Repository) List(ctx context.Context, userID string) ([]Item, error) {
	rows, err := r.db.QueryContext(ctx, `SELECT id, nonce, ciphertext, format_version, revision FROM vault_items WHERE user_id = ? ORDER BY id`, userID)
	if err != nil {
		return nil, fmt.Errorf("list vault items: %w", err)
	}
	defer rows.Close()
	items := make([]Item, 0)
	for rows.Next() {
		var item Item
		if err := rows.Scan(&item.ID, &item.Nonce, &item.Ciphertext, &item.Version, &item.Revision); err != nil {
			return nil, fmt.Errorf("scan vault item: %w", err)
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate vault items: %w", err)
	}
	return items, nil
}

// Delete removes one record only when it belongs to userID.
func (r *Repository) Delete(ctx context.Context, userID, itemID string) error {
	if _, err := r.db.ExecContext(ctx, `DELETE FROM vault_items WHERE user_id = ? AND id = ?`, userID, itemID); err != nil {
		return fmt.Errorf("delete vault item: %w", err)
	}
	return nil
}

// CreateAuditEvent records a security-relevant action.
func (r *Repository) CreateAuditEvent(ctx context.Context, actorUserID, action, result string) error {
	_, err := r.db.ExecContext(ctx, `INSERT INTO audit_events(user_id, event, details, timestamp) VALUES (?, ?, ?, ?)`,
		actorUserID, action, result, time.Now().UTC().Format(time.RFC3339Nano))
	if err != nil {
		return fmt.Errorf("create audit event: %w", err)
	}
	return nil
}

// TargetAuditEvent contains only audit metadata, never credentials or object contents.
type TargetAuditEvent struct {
	ActorUserID string
	Action      string
	Result      string
	TargetType  string
	TargetID    string
	RequestID   string
}

// CreateTargetAuditEvent records an administrative action, preserving the legacy actor/action/result columns.
func (r *Repository) CreateTargetAuditEvent(ctx context.Context, event TargetAuditEvent) error {
	return createTargetAuditEvent(ctx, r.db, event)
}

func createTargetAuditEvent(ctx context.Context, db authExecer, event TargetAuditEvent) error {
	_, err := db.ExecContext(ctx, `INSERT INTO audit_events(user_id, event, details, timestamp, target_type, target_id, request_id)
VALUES (?, ?, ?, ?, ?, NULLIF(?, ''), ?)`, event.ActorUserID, event.Action, event.Result, time.Now().UTC().Format(time.RFC3339Nano),
		event.TargetType, event.TargetID, event.RequestID)
	if err != nil {
		return fmt.Errorf("create target audit event: %w", err)
	}
	return nil
}

// DeleteUserWithAudit atomically records the result of an administrative deletion.
func (r *Repository) DeleteUserWithAudit(ctx context.Context, userID string, event TargetAuditEvent) error {
	return r.mutateWithAudit(ctx, auditedMutation{query: `DELETE FROM users WHERE id = ?`, id: userID, event: event})
}

// RevokeSessionWithAudit atomically records the result of an administrative revocation.
func (r *Repository) RevokeSessionWithAudit(ctx context.Context, sessionID string, event TargetAuditEvent) error {
	return r.mutateWithAudit(ctx, auditedMutation{query: `UPDATE sessions SET revoked_at = datetime('now') WHERE id = ? AND revoked_at IS NULL`, id: sessionID, event: event})
}

type auditedMutation struct {
	query string
	id    string
	event TargetAuditEvent
}

func (r *Repository) mutateWithAudit(ctx context.Context, mutation auditedMutation) error {
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin audited mutation: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	result, err := tx.ExecContext(ctx, mutation.query, mutation.id)
	if err != nil {
		return fmt.Errorf("execute audited mutation: %w", err)
	}
	count, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("check audited mutation: %w", err)
	}
	event := mutation.event
	if count == 0 {
		event.Result = "no_op"
	} else {
		event.Result = "success"
	}
	if err := createTargetAuditEvent(ctx, tx, event); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit audited mutation: %w", err)
	}
	return nil
}
