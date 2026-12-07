//go:build integration

package sqlite

import (
	"encoding/json"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

//nolint:paralleltest,tparallel // Run the two maintenance commands serially against the same SQLite file.
func TestOperatorRetentionDeletesOnlyExplicitBatchOlderThanCutoff(t *testing.T) {
	t.Parallel()
	python, err := exec.LookPath("python3")
	if err != nil {
		t.Skip("operator command requires Python 3")
	}
	path := filepath.Join(t.TempDir(), "maintenance.sqlite")
	r, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := r.Close(); err != nil {
			t.Error(err)
		}
	})
	_, err = r.db.ExecContext(t.Context(), `INSERT INTO users (id, username, opaque_record, created_at, updated_at) VALUES ('owner', 'owner', X'01', '2020-01-01', '2020-01-01');
INSERT INTO sessions (id, user_id, token_hash, csrf_hash, created_at, last_seen_at, expires_at, revoked_at) VALUES
 ('expired','owner',X'01',X'10','2019-01-01','2019-01-01','2020-02-29T23:59:59.999999999Z',NULL),
 ('revoked','owner',X'02',X'10','2019-01-01','2019-01-01','2099-01-01T00:00:00Z','2020-02-29 12:00:00'),
 ('recent-revocation','owner',X'03',X'10','2019-01-01','2019-01-01','2020-02-29T23:00:00Z','2020-03-01 00:00:00'),
 ('exact','owner',X'04',X'10','2019-01-01','2019-01-01','2020-03-01T00:00:00Z',NULL),
 ('active','owner',X'05',X'10','2019-01-01','2019-01-01','2099-01-01T00:00:00Z',NULL),
 ('uncertain','owner',X'06',X'10','2019-01-01','2019-01-01','2020-02-30T00:00:00Z',NULL);
INSERT INTO audit_events (timestamp, event, target_type, target_id, request_id) VALUES
 ('2020-02-29 23:59:59','legacy','user','legacy-target','legacy-request'),
 ('2020-02-29T23:59:59.999999999Z','older','user','old-target','old-request'),
 ('2020-03-01T00:00:00Z','exact','user','exact-target','exact-request'),
 ('2099-01-01T00:00:00Z','recent','user','kept-target','kept-request'),
 ('2020-02-29T00:00:00+02:00','uncertain','user','unknown-target','unknown-request');`)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		scope         string
		removed, left []string
	}{
		{"sessions", []string{"expired", "revoked"}, []string{"active", "exact", "recent-revocation", "uncertain"}},
		{"audit", []string{"legacy", "older"}, []string{"exact", "recent", "uncertain"}},
	} {
		t.Run(tc.scope, func(t *testing.T) {
			query := `SELECT id FROM sessions ORDER BY id`
			if tc.scope == "audit" {
				query = `SELECT event FROM audit_events ORDER BY event`
			}
			check := func(candidates, deleted int, apply bool) {
				t.Helper()
				args := []string{"admin_retention.py", path, tc.scope, "--before", "2020-03-01", "--limit", "1"}
				if apply {
					args = append(args, "--apply")
				}
				output, err := exec.CommandContext(t.Context(), python, args...).CombinedOutput()
				if err != nil {
					t.Fatalf("operator command: %v: %s", err, output)
				}
				var result struct {
					Candidates int `json:"candidates"`
					Deleted    int `json:"deleted"`
				}
				if err := json.Unmarshal(output, &result); err != nil || result.Candidates != candidates || result.Deleted != deleted {
					t.Fatalf("operator output %s (wanted candidates=%d, deleted=%d): %v", output, candidates, deleted, err)
				}
			}
			before := retentionFixtureIDs(t, r, query)
			check(1, 0, false)
			if !reflect.DeepEqual(before, retentionFixtureIDs(t, r, query)) {
				t.Fatal("dry-run changed stored rows")
			}
			check(1, 1, true)
			afterFirst := retentionFixtureIDs(t, r, query)
			if len(afterFirst) != len(before)-1 || strings.Contains(" "+strings.Join(afterFirst, " ")+" ", " "+tc.removed[0]+" ") {
				t.Fatalf("unexpected first batch: %v", afterFirst)
			}
			check(1, 1, true)
			check(0, 0, false)
			if got := retentionFixtureIDs(t, r, query); !reflect.DeepEqual(got, tc.left) {
				t.Fatalf("remaining = %v; want %v", got, tc.left)
			}
		})
	}
	var target, request string
	if err := r.db.QueryRowContext(t.Context(), `SELECT target_id, request_id FROM audit_events WHERE event='recent'`).Scan(&target, &request); err != nil || target != "kept-target" || request != "kept-request" {
		t.Fatalf("retained audit projection: target=%q request=%q error=%v", target, request, err)
	}
}

func retentionFixtureIDs(t *testing.T, r *Repository, query string) []string {
	t.Helper()
	rows, err := r.db.QueryContext(t.Context(), query)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return ids
}
