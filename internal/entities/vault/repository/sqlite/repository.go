package sqlite

import (
	"context"
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/pressly/goose/v3"
	sqlite3 "modernc.org/sqlite"
	sqlitelib "modernc.org/sqlite/lib"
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
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	db.SetMaxOpenConns(1)
	repo := &Repository{db: db}
	if err := repo.migrate(context.Background()); err != nil {
		_ = db.Close()
		return nil, err
	}
	return repo, nil
}

func (r *Repository) migrate(ctx context.Context) error {
	gooseMigrationMu.Lock()
	defer gooseMigrationMu.Unlock()

	// Set SQLite pragmas
	if _, err := r.db.ExecContext(ctx, `
		PRAGMA foreign_keys = ON;
		PRAGMA journal_mode = WAL;
		PRAGMA busy_timeout = 5000;
	`); err != nil {
		return fmt.Errorf("set pragmas: %w", err)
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

// CreateUser persists a new account and its opaque authentication record.
func (r *Repository) CreateUser(ctx context.Context, user User) error {
	_, err := r.db.ExecContext(ctx, `
INSERT INTO users (id, username, role, status, opaque_record, credential_id, vault_envelope, totp_secret, totp_enabled, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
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

// SetUserStatus changes an account status.
func (r *Repository) SetUserStatus(ctx context.Context, userID, status string) error {
	if _, err := r.db.ExecContext(ctx, `UPDATE users SET status = ?, updated_at = datetime('now') WHERE id = ?`, status, userID); err != nil {
		return fmt.Errorf("set user status: %w", err)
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
	result, err := r.db.ExecContext(ctx, `UPDATE invitations SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?`, now.UTC().Format(time.RFC3339Nano), tokenHash, now.UTC().Format(time.RFC3339Nano))
	if err != nil {
		return fmt.Errorf("consume invitation: %w", err)
	}
	count, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("check invitation consumption: %w", err)
	}
	if count != 1 {
		return errors.New("invitation is invalid or expired")
	}
	return nil
}

// RevokeInvitation deletes an invitation by ID.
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
		return errors.New("invitation not found or already used")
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

// ListSessions returns all active sessions.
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
	_, err := r.db.ExecContext(ctx, `INSERT INTO sessions(id, token_hash, user_id, csrf_hash, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, session.ID, session.TokenHash, session.UserID, session.CSRFHash, session.CreatedAt.UTC().Format(time.RFC3339Nano), session.LastSeenAt.UTC().Format(time.RFC3339Nano), session.ExpiresAt.UTC().Format(time.RFC3339Nano))
	if err != nil {
		return fmt.Errorf("create session: %w", err)
	}
	return nil
}

// FindSession retrieves a session by its token hash.
func (r *Repository) FindSession(ctx context.Context, tokenHash []byte) (Session, error) {
	var session Session
	var created, lastSeen, expires string
	if err := r.db.QueryRowContext(ctx, `SELECT id, token_hash, user_id, csrf_hash, created_at, last_seen_at, expires_at FROM sessions WHERE token_hash = ? AND revoked_at IS NULL`, tokenHash).Scan(&session.ID, &session.TokenHash, &session.UserID, &session.CSRFHash, &created, &lastSeen, &expires); err != nil {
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

// TouchSession updates activity after a successful request.
func (r *Repository) TouchSession(ctx context.Context, sessionID string, lastSeenAt time.Time) error {
	if _, err := r.db.ExecContext(ctx, `UPDATE sessions SET last_seen_at = ? WHERE id = ? AND revoked_at IS NULL`, lastSeenAt.UTC().Format(time.RFC3339Nano), sessionID); err != nil {
		return fmt.Errorf("touch session: %w", err)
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
INSERT INTO vault_items (id, user_id, nonce, ciphertext, format_version, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, datetime('now'), datetime('now'))
ON CONFLICT(id) DO UPDATE SET nonce=excluded.nonce, ciphertext=excluded.ciphertext,
format_version=excluded.format_version, updated_at=datetime('now')
WHERE vault_items.user_id = excluded.user_id`, item.ID, userID, item.Nonce, item.Ciphertext, item.Version)
	if err != nil {
		var sqliteErr *sqlite3.Error
		if errors.As(err, &sqliteErr) && sqliteErr.Code() == sqlitelib.SQLITE_CONSTRAINT_TRIGGER && strings.Contains(sqliteErr.Error(), ": vault_item_quota (") {
			return ErrVaultFull
		}
		return fmt.Errorf("put vault item: %w", err)
	}
	return nil
}

// List returns only records owned by userID.
func (r *Repository) List(ctx context.Context, userID string) ([]Item, error) {
	rows, err := r.db.QueryContext(ctx, `SELECT id, nonce, ciphertext, format_version FROM vault_items WHERE user_id = ? ORDER BY id`, userID)
	if err != nil {
		return nil, fmt.Errorf("list vault items: %w", err)
	}
	defer rows.Close()
	items := make([]Item, 0)
	for rows.Next() {
		var item Item
		if err := rows.Scan(&item.ID, &item.Nonce, &item.Ciphertext, &item.Version); err != nil {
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
