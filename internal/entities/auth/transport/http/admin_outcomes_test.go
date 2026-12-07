package http

import (
	"database/sql"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/ra1phdd/passgen/internal/core/audit"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

func TestAdminBlockOutcomes(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name       string
		status     string
		refuseSQL  bool
		wantHTTP   int
		wantStatus string
		wantCode   string
	}{
		{name: "active", status: "active", refuseSQL: false, wantHTTP: http.StatusNoContent, wantStatus: "blocked", wantCode: ""},
		{name: "already blocked", status: "blocked", refuseSQL: false, wantHTTP: http.StatusNoContent, wantStatus: "blocked", wantCode: ""},
		{name: "absent", status: "", refuseSQL: false, wantHTTP: http.StatusNotFound, wantStatus: "", wantCode: "user_not_found"},
		{name: "SQL error", status: "active", refuseSQL: true, wantHTTP: http.StatusInternalServerError, wantStatus: "active", wantCode: "cannot_update_user"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			store, db := openAdminFixture(t)
			id := uuid.NewString()
			if tc.status != "" {
				seedAdminFixtureUser(t, store, id, "member", tc.status)
			}
			if tc.refuseSQL {
				if _, err := db.ExecContext(t.Context(), `CREATE TRIGGER fixture_update BEFORE UPDATE OF status ON users BEGIN SELECT RAISE(ABORT, 'fixture sqlite failure'); END`); err != nil {
					t.Fatal(err)
				}
			}
			h := New(adminAuthMock{loginFinishAuthMock: loginFinishAuthMock{}, mfaVerified: true}, store, nil, audit.New(store), adminTestConfig())
			response := httptest.NewRecorder()
			h.ServeHTTP(response, httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/admin/users/"+id+"/block?value=true", nil))
			assertAdminOutcome(t, response, tc.wantHTTP, tc.wantCode)
			result := "success"
			if tc.wantHTTP != http.StatusNoContent {
				result = "failed"
			} else if tc.status == tc.wantStatus {
				result = "no_op"
			}
			assertAdminAudit(t, db, adminAuditRow{actor: "admin-1", action: "user_block", result: result, targetType: "user", targetID: id, requestID: response.Header().Get("X-Request-ID")})
			if tc.wantStatus != "" {
				user, err := store.FindUserByID(t.Context(), id)
				if err != nil || user.Status != tc.wantStatus {
					t.Fatalf("stored status = %q, err = %v; want %q", user.Status, err, tc.wantStatus)
				}
			}
		})
	}
}

func TestAdminRevokeInvitationOutcomes(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name      string
		present   bool
		used      bool
		refuseSQL bool
		wantHTTP  int
		wantCount int
		wantCode  string
	}{
		{name: "unused", present: true, used: false, refuseSQL: false, wantHTTP: http.StatusNoContent, wantCount: 0, wantCode: ""},
		{name: "absent", present: false, used: false, refuseSQL: false, wantHTTP: http.StatusNoContent, wantCount: 0, wantCode: ""},
		{name: "used", present: true, used: true, refuseSQL: false, wantHTTP: http.StatusNoContent, wantCount: 1, wantCode: ""},
		{name: "SQL error", present: true, used: false, refuseSQL: true, wantHTTP: http.StatusInternalServerError, wantCount: 1, wantCode: "cannot_revoke_invitation"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			store, db := openAdminFixture(t)
			id := randomID()
			if tc.present {
				seedAdminFixtureUser(t, store, "admin-1", "admin", "active")
				now := time.Now()
				invitation := sqlite.Invitation{ID: id, TokenHash: []byte("synthetic-verifier"), CreatedBy: "admin-1", CreatedAt: now, ExpiresAt: now.Add(time.Hour)}
				if err := store.CreateInvitation(t.Context(), invitation); err != nil {
					t.Fatal(err)
				}
				if tc.used {
					if err := store.ConsumeInvitation(t.Context(), invitation.TokenHash, now); err != nil {
						t.Fatal(err)
					}
				}
			}
			if tc.refuseSQL {
				if _, err := db.ExecContext(t.Context(), `CREATE TRIGGER fixture_delete BEFORE DELETE ON invitations BEGIN SELECT RAISE(ABORT, 'fixture sqlite failure'); END`); err != nil {
					t.Fatal(err)
				}
			}
			h := New(adminAuthMock{loginFinishAuthMock: loginFinishAuthMock{}, mfaVerified: true}, store, nil, audit.New(store), adminTestConfig())
			response := httptest.NewRecorder()
			h.ServeHTTP(response, httptest.NewRequestWithContext(t.Context(), http.MethodDelete, "/api/admin/invitations/"+id, nil))
			assertAdminOutcome(t, response, tc.wantHTTP, tc.wantCode)
			result := "success"
			if tc.refuseSQL {
				result = "failed"
			} else if !tc.present || tc.used {
				result = "no_op"
			}
			assertAdminAudit(t, db, adminAuditRow{actor: "admin-1", action: "invitation_revoke", result: result, targetType: "invitation", targetID: id, requestID: response.Header().Get("X-Request-ID")})
			invitations, err := store.ListInvitations(t.Context())
			if err != nil || len(invitations) != tc.wantCount || tc.wantCount == 1 && (invitations[0].ID != id || invitations[0].Used != tc.used) {
				t.Fatalf("invitation list has %d rows, err = %v; want %d rows with expected ID and used state", len(invitations), err, tc.wantCount)
			}
		})
	}
}

func TestAdminDeleteUserAuditsTargetAndOutcome(t *testing.T) {
	t.Parallel()
	store, db := openAdminFixture(t)
	id := uuid.NewString()
	seedAdminFixtureUser(t, store, id, "member", "active")
	h := New(adminAuthMock{loginFinishAuthMock: loginFinishAuthMock{}, mfaVerified: true}, store, nil, audit.New(store), adminTestConfig())
	for i, result := range []string{"success", "no_op"} {
		response := httptest.NewRecorder()
		h.ServeHTTP(response, httptest.NewRequestWithContext(t.Context(), http.MethodDelete, "/api/admin/users/"+id, nil))
		assertAdminOutcome(t, response, http.StatusNoContent, "")
		assertAdminAuditAt(t, db, i+1, adminAuditRow{actor: "admin-1", action: "user_delete", result: result, targetType: "user", targetID: id, requestID: response.Header().Get("X-Request-ID")})
	}
}

func TestAdminRevokeSessionAuditsTargetAndOutcome(t *testing.T) {
	t.Parallel()
	store, db := openAdminFixture(t)
	ownerID := uuid.NewString()
	seedAdminFixtureUser(t, store, ownerID, "member", "active")
	id := uuid.NewString()
	now := time.Now()
	if err := store.CreateSession(t.Context(), sqlite.Session{ID: id, UserID: ownerID, TokenHash: []byte("synthetic-session-verifier"), CSRFHash: []byte("synthetic-csrf-verifier"), CreatedAt: now, LastSeenAt: now, ExpiresAt: now.Add(time.Hour), MFAVerified: false}); err != nil {
		t.Fatal(err)
	}
	h := New(adminAuthMock{loginFinishAuthMock: loginFinishAuthMock{}, mfaVerified: true}, store, nil, audit.New(store), adminTestConfig())
	for i, result := range []string{"success", "no_op"} {
		response := httptest.NewRecorder()
		h.ServeHTTP(response, httptest.NewRequestWithContext(t.Context(), http.MethodDelete, "/api/admin/sessions/"+id, nil))
		assertAdminOutcome(t, response, http.StatusNoContent, "")
		assertAdminAuditAt(t, db, i+1, adminAuditRow{actor: "admin-1", action: "session_revoke", result: result, targetType: "session", targetID: id, requestID: response.Header().Get("X-Request-ID")})
	}
}

func TestAdminInvitationAuditDoesNotCopyUnrecognizedIDOrRequestID(t *testing.T) {
	t.Parallel()
	store, db := openAdminFixture(t)
	h := New(adminAuthMock{loginFinishAuthMock: loginFinishAuthMock{}, mfaVerified: true}, store, nil, audit.New(store), adminTestConfig())
	response := httptest.NewRecorder()
	request := httptest.NewRequestWithContext(t.Context(), http.MethodDelete, "/api/admin/invitations/fixture-private-input", nil)
	request.Header.Set("X-Request-ID", "fixture-client-input")
	h.ServeHTTP(response, request)
	assertAdminOutcome(t, response, http.StatusNoContent, "")
	assertAdminAudit(t, db, adminAuditRow{actor: "admin-1", action: "invitation_revoke", result: "no_op", targetType: "invitation", targetID: "", requestID: response.Header().Get("X-Request-ID")})
}

type adminAuditRow struct {
	actor, action, result, targetType, targetID, requestID string
}

func assertAdminAudit(t *testing.T, db *sql.DB, want adminAuditRow) {
	t.Helper()
	assertAdminAuditAt(t, db, 1, want)
	var count int
	if err := db.QueryRowContext(t.Context(), `SELECT COUNT(*) FROM audit_events`).Scan(&count); err != nil || count != 1 {
		t.Errorf("audit event count = %d, err = %v; want 1", count, err)
	}
}

func assertAdminAuditAt(t *testing.T, db *sql.DB, id int, want adminAuditRow) {
	t.Helper()
	if _, err := uuid.Parse(want.requestID); err != nil {
		t.Errorf("response request ID is not a server-generated UUID: %v", err)
	}
	var got adminAuditRow
	err := db.QueryRowContext(t.Context(), `SELECT user_id, event, details, target_type, COALESCE(target_id, ''), request_id FROM audit_events WHERE id = ?`, id).Scan(
		&got.actor, &got.action, &got.result, &got.targetType, &got.targetID, &got.requestID)
	if err != nil {
		t.Fatal(err)
	}
	if got != want {
		t.Errorf("audit row = %#v; want %#v", got, want)
	}
}

func openAdminFixture(t *testing.T) (*sqlite.Repository, *sql.DB) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "admin.sqlite")
	store, err := sqlite.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Error(err)
		}
	})
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := db.Close(); err != nil {
			t.Error(err)
		}
	})
	return store, db
}

func seedAdminFixtureUser(t *testing.T, store *sqlite.Repository, id, username, status string) {
	t.Helper()
	if err := store.CreateUser(t.Context(), sqlite.User{ID: id, Username: username, Role: "user", Status: status, OpaqueRecord: []byte("synthetic-record"), CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}); err != nil {
		t.Fatal(err)
	}
}

func assertAdminOutcome(t *testing.T, response *httptest.ResponseRecorder, wantHTTP int, wantCode string) {
	t.Helper()
	body := response.Body.String()
	if response.Code != wantHTTP || wantCode == "" && body != "" || wantCode != "" && !strings.Contains(body, `"code":"`+wantCode+`"`) {
		t.Errorf("response = %d %q; want %d with code %q", response.Code, body, wantHTTP, wantCode)
	}
	if strings.Contains(body, "fixture sqlite failure") {
		t.Error("response disclosed the SQLite error")
	}
}
