package http

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

func TestAdminListingsPageWithStableOrder(t *testing.T) {
	t.Parallel()
	store, _ := openAdminFixture(t)
	now := time.Now().UTC()
	seedAdminFixtureUser(t, store, "admin-1", "admin", "active")
	seedAdminFixtureUser(t, store, "blocked", "blocked", "blocked")
	seedAdminFixtureUser(t, store, "member", "member", "active")
	for _, id := range []string{"a", "b", "c"} {
		err := store.CreateInvitation(t.Context(), sqlite.Invitation{ID: id, TokenHash: []byte(id), CreatedBy: "admin-1", CreatedAt: now, ExpiresAt: now.Add(time.Hour)})
		if err != nil {
			t.Fatal(err)
		}
	}
	for _, session := range []struct {
		id, user     string
		seen, expiry time.Time
	}{
		{"session-1", "admin-1", now, now.Add(time.Hour)},
		{"session-2", "member", now, now.Add(time.Hour)},
		{"session-3", "admin-1", now, now.Add(time.Hour)},
		{"expired", "member", now, now},
		{"idle", "member", now.Add(-time.Hour), now.Add(time.Hour)},
		{"blocked", "blocked", now, now.Add(time.Hour)},
		{"revoked", "member", now, now.Add(time.Hour)},
	} {
		err := store.CreateSession(t.Context(), sqlite.Session{ID: session.id, UserID: session.user, TokenHash: []byte(session.id), CSRFHash: []byte("fixture"), CreatedAt: now, LastSeenAt: session.seen, ExpiresAt: session.expiry, MFAVerified: false})
		if err != nil {
			t.Fatal(err)
		}
	}
	if err := store.RevokeSession(t.Context(), "revoked"); err != nil {
		t.Fatal(err)
	}
	h := New(adminAuthMock{loginFinishAuthMock: loginFinishAuthMock{}, mfaVerified: true}, store, nil, noopAuditMock{}, adminTestConfig())
	for _, tc := range []struct {
		resource string
		want     [3]string
	}{
		{"users", [3]string{"admin-1", "blocked", "member"}},
		{"invitations", [3]string{"c", "b", "a"}},
		{"sessions", [3]string{"session-3", "session-2", "session-1"}},
	} {
		t.Run(tc.resource, func(t *testing.T) {
			t.Parallel()
			path := "/api/admin/" + tc.resource
			for _, query := range []string{"", "?limit=1"} {
				legacy := query == ""
				for idx := range len(tc.want) {
					res := httptest.NewRecorder()
					h.ServeHTTP(res, httptest.NewRequestWithContext(t.Context(), http.MethodGet, path+query, nil))
					var body map[string]json.RawMessage
					if err := json.Unmarshal(res.Body.Bytes(), &body); err != nil || res.Code != http.StatusOK {
						t.Fatalf("status %d, body %s, error %v", res.Code, res.Body, err)
					}
					var rows []struct {
						ID       string `json:"id"`
						Current  bool   `json:"current"`
						Username string `json:"username"`
					}
					if err := json.Unmarshal(body[tc.resource], &rows); err != nil {
						t.Fatal(err)
					}
					want := tc.want[idx : idx+1]
					if legacy {
						want = tc.want[:]
					}
					if len(rows) != len(want) {
						t.Fatalf("got %d rows, want %d", len(rows), len(want))
					}
					for i, row := range rows {
						if row.ID != want[i] {
							t.Fatalf("row %d: got %q, want %q", i, row.ID, want[i])
						}
						if tc.resource == "sessions" && (row.Current != (row.ID == "session-1") || row.Username == "") {
							t.Errorf("unexpected session projection: %+v", row)
						}
					}
					next, more := body["next_cursor"]
					if more != (!legacy && idx < len(tc.want)-1) {
						t.Fatalf("unexpected continuation: %s", res.Body)
					}
					if !more {
						break
					}
					var cursor string
					if err := json.Unmarshal(next, &cursor); err != nil || cursor == "" {
						t.Fatalf("invalid continuation %s: %v", next, err)
					}
					query = "?limit=1&cursor=" + url.QueryEscape(cursor)
				}
			}
		})
	}
}

func TestAdminUsersFirstPageIsBounded(t *testing.T) {
	t.Parallel()
	store, _ := openAdminFixture(t)
	for i := range 101 {
		id := fmt.Sprintf("member-%03d", i)
		seedAdminFixtureUser(t, store, id, id, "active")
	}
	h := New(adminAuthMock{loginFinishAuthMock: loginFinishAuthMock{}, mfaVerified: true}, store, nil, noopAuditMock{}, adminTestConfig())
	for _, tc := range []struct {
		query        string
		status, size int
	}{
		{"", http.StatusOK, 50}, {"?limit=100", http.StatusOK, 100},
		{"?limit=101", http.StatusBadRequest, 0}, {"?limit=0", http.StatusBadRequest, 0},
		{"?limit=10&limit=20", http.StatusBadRequest, 0}, {"?cursor=unknown", http.StatusBadRequest, 0},
	} {
		res := httptest.NewRecorder()
		h.ServeHTTP(res, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/admin/users"+tc.query, nil))
		if res.Code != tc.status {
			t.Errorf("query %q got %d want %d", tc.query, res.Code, tc.status)
			continue
		}
		if tc.size == 0 {
			continue
		}
		var body struct {
			Users []json.RawMessage `json:"users"`
			Next  string            `json:"next_cursor"`
		}
		if err := json.Unmarshal(res.Body.Bytes(), &body); err != nil || len(body.Users) != tc.size || body.Next == "" {
			t.Errorf("query %q got %d users (want %d), continuation %t, error %v", tc.query, len(body.Users), tc.size, body.Next != "", err)
		}
	}
}
