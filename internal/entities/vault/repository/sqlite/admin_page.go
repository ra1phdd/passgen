package sqlite

import (
	"context"
	"database/sql"
	"fmt"
	"time"
)

// AdminPage bounds a listing and optionally starts after an ordering key.
type AdminPage struct {
	Limit int
	After AdminPosition
}

// AdminPosition stores the sort key and the row ID used to break ties.
type AdminPosition struct {
	Key string
	ID  string
}

// AdminListing is a projected page and the position of its last row if more rows exist.
type AdminListing[T any] struct {
	Items []T
	Next  *AdminPosition
}

// ListAdminUsers returns public user metadata in username order. Usernames are unique.
func (r *Repository) ListAdminUsers(ctx context.Context, page AdminPage) (AdminListing[User], error) {
	const selectUsers = `SELECT id, username, role, status, totp_enabled FROM users`
	query := selectUsers + ` ORDER BY username LIMIT ?`
	args := []any{page.Limit + 1}
	if page.After.Key != "" {
		query = selectUsers + ` WHERE username > ? ORDER BY username LIMIT ?`
		args = []any{page.After.Key, page.Limit + 1}
	}
	return queryAdminPage(ctx, r.db, adminQuery[User]{query: query, args: args, limit: page.Limit, scan: scanAdminUser})
}

func scanAdminUser(rows *sql.Rows) (User, AdminPosition, error) {
	var user User
	err := rows.Scan(&user.ID, &user.Username, &user.Role, &user.Status, &user.TOTPEnabled)
	return user, AdminPosition{Key: user.Username, ID: ""}, err
}

// ListAdminInvitations returns invitation metadata, including used invitations.
func (r *Repository) ListAdminInvitations(ctx context.Context, page AdminPage) (AdminListing[ListedInvitation], error) {
	const selectInvitations = `SELECT id, created_by, created_at, expires_at, used_at IS NOT NULL FROM invitations`
	const order = ` ORDER BY rtrim(created_at, 'Z') DESC, id DESC LIMIT ?`
	query := selectInvitations + order
	args := []any{page.Limit + 1}
	if page.After.Key != "" {
		// The explicit first-key bound lets SQLite seek on the expression index.
		query = selectInvitations + ` WHERE rtrim(created_at, 'Z') <= ?1 AND (rtrim(created_at, 'Z'), id) < (?1, ?2)` + order
		args = []any{page.After.Key, page.After.ID, page.Limit + 1}
	}
	return queryAdminPage(ctx, r.db, adminQuery[ListedInvitation]{query: query, args: args, limit: page.Limit, scan: scanAdminInvitation})
}

func scanAdminInvitation(rows *sql.Rows) (ListedInvitation, AdminPosition, error) {
	var item ListedInvitation
	var created, expiry string
	if err := rows.Scan(&item.ID, &item.CreatedBy, &created, &expiry, &item.Used); err != nil {
		return item, AdminPosition{}, err
	}
	var err error
	if item.CreatedAt, err = time.Parse(time.RFC3339Nano, created); err != nil {
		return item, AdminPosition{}, fmt.Errorf("parse invitation creation: %w", err)
	}
	if item.ExpiresAt, err = time.Parse(time.RFC3339Nano, expiry); err != nil {
		return item, AdminPosition{}, fmt.Errorf("parse invitation expiry: %w", err)
	}
	return item, AdminPosition{Key: sessionInstant(item.CreatedAt), ID: item.ID}, nil
}

// ListAdminSessions returns only unrevoked, unexpired sessions of active accounts.
func (r *Repository) ListAdminSessions(ctx context.Context, page AdminPage, activity SessionActivity) (AdminListing[ActiveSession], error) {
	const selectSessions = `SELECT s.id, s.user_id, s.created_at, s.last_seen_at, s.expires_at, u.username
FROM sessions s JOIN users u ON u.id = s.user_id
WHERE s.revoked_at IS NULL AND u.status = 'active' AND ` + activeSessionTimes
	const order = ` ORDER BY rtrim(s.created_at, 'Z') DESC, s.id DESC LIMIT ?`
	query := selectSessions
	args := []any{sessionInstant(activity.Now), sessionInstant(activity.Now.Add(-activity.Idle))}
	if page.After.Key != "" {
		query += ` AND rtrim(s.created_at, 'Z') <= ?3 AND (rtrim(s.created_at, 'Z'), s.id) < (?3, ?4)`
		args = append(args, page.After.Key, page.After.ID)
	}
	return queryAdminPage(ctx, r.db, adminQuery[ActiveSession]{query: query + order, args: append(args, page.Limit+1), limit: page.Limit, scan: scanAdminSession})
}

func scanAdminSession(rows *sql.Rows) (ActiveSession, AdminPosition, error) {
	var item ActiveSession
	session := &item.Session
	var created, seen, expiry string
	if err := rows.Scan(&session.ID, &session.UserID, &created, &seen, &expiry, &item.Username); err != nil {
		return item, AdminPosition{}, err
	}
	var err error
	if session.CreatedAt, err = time.Parse(time.RFC3339Nano, created); err != nil {
		return item, AdminPosition{}, fmt.Errorf("parse session creation: %w", err)
	}
	if session.LastSeenAt, err = time.Parse(time.RFC3339Nano, seen); err != nil {
		return item, AdminPosition{}, fmt.Errorf("parse session activity: %w", err)
	}
	if session.ExpiresAt, err = time.Parse(time.RFC3339Nano, expiry); err != nil {
		return item, AdminPosition{}, fmt.Errorf("parse session expiry: %w", err)
	}
	return item, AdminPosition{Key: sessionInstant(session.CreatedAt), ID: session.ID}, nil
}

type adminQuery[T any] struct {
	query string
	args  []any
	limit int
	scan  func(*sql.Rows) (T, AdminPosition, error)
}

func queryAdminPage[T any](ctx context.Context, db *sql.DB, q adminQuery[T]) (AdminListing[T], error) {
	var result AdminListing[T]
	if q.limit < 1 || q.limit > AdminPageMax {
		return result, fmt.Errorf("invalid admin page size: %d", q.limit)
	}
	rows, err := db.QueryContext(ctx, q.query, q.args...)
	if err != nil {
		return result, fmt.Errorf("query admin page: %w", err)
	}
	defer rows.Close()
	var last AdminPosition
	for rows.Next() {
		if len(result.Items) == q.limit {
			result.Next = &last
			break
		}
		item, position, err := q.scan(rows)
		if err != nil {
			return AdminListing[T]{}, fmt.Errorf("scan admin page: %w", err)
		}
		result.Items = append(result.Items, item)
		last = position
	}
	if err := rows.Err(); err != nil {
		return AdminListing[T]{}, fmt.Errorf("iterate admin page: %w", err)
	}
	return result, nil
}

// AdminPageMax is the largest supported administrative listing page.
const AdminPageMax = 100
