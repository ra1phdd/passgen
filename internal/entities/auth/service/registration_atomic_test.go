package service

import (
	"database/sql"
	"errors"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	opaquev1 "github.com/bytemare/opaque"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

func TestUnknownInvitationDoesNotAllocateRegistration(t *testing.T) {
	t.Parallel()
	store := newTestRepository(t)
	svc := newTestService(t, store, testRegistrationConfig())
	request := registrationRequestFixture(t)
	transaction, response, err := svc.StartRegistration(t.Context(), "unknown-invitation", "available-name", request, false)
	if !errors.Is(err, ErrUnauthorized) || transaction != "" || len(response) != 0 || len(svc.pendingRegistrations) != 0 {
		t.Fatalf("unknown invitation: allocated=%d, error=%v", len(svc.pendingRegistrations), err)
	}
}

func TestInvitationStartBoundsPendingAndKeepsShortAttemptTTL(t *testing.T) {
	t.Parallel()
	store := newTestRepository(t)
	svc := newTestService(t, store, testRegistrationConfig())
	token := seedRegistrationInvite(t, store)
	for i := range 4 {
		transaction, _, err := svc.StartRegistration(t.Context(), token, "available-name", registrationRequestFixture(t), false)
		if err != nil {
			t.Fatalf("admit pending registration %d: %v", i, err)
		}
		if pending := svc.pendingRegistrations[transaction]; time.Until(pending.ExpiresAt) > 5*time.Minute {
			t.Errorf("pending registration lives longer than five minutes")
		}
	}
	if _, _, err := svc.StartRegistration(t.Context(), token, "available-name", registrationRequestFixture(t), false); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("invite over pending limit: %v, want generic refusal", err)
	}
	if len(svc.pendingRegistrations) != 4 {
		t.Fatalf("pending count = %d, want four", len(svc.pendingRegistrations))
	}
}

func TestRegistrationProcessCapacityDoesNotEvictPendingAttempts(t *testing.T) {
	t.Parallel()
	store := newTestRepository(t)
	svc := newTestService(t, store, testRegistrationConfig())
	token := seedRegistrationInvite(t, store)
	for i := range registrationPendingLimit {
		id := "pending-" + strconv.Itoa(i)
		svc.pendingRegistrations[id] = pendingRegistration{ID: id, Username: "fixture-name", CredentialID: nil, SetupToken: id, InviteToken: id, Setup: false, ExpiresAt: time.Now().Add(time.Minute)}
	}
	transaction, response, err := svc.StartRegistration(t.Context(), token, "available-name", registrationRequestFixture(t), false)
	if !errors.Is(err, ErrUnauthorized) || transaction != "" || len(response) != 0 || len(svc.pendingRegistrations) != registrationPendingLimit {
		t.Fatalf("registration at process capacity: pending count=%d, error=%v", len(svc.pendingRegistrations), err)
	}
}

func registrationRequestFixture(t *testing.T) []byte {
	t.Helper()
	client, err := opaquev1.DefaultConfiguration().Client()
	if err != nil {
		t.Fatal(err)
	}
	request, err := client.RegistrationInit([]byte("fixture password"))
	if err != nil {
		t.Fatal(err)
	}
	return request.Serialize()
}

func TestRegistrationReturnsCommittedAccountWhenSessionWriteFails(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "auth.db")
	store := openAuthTestRepository(t, path)
	svc := newTestService(t, store, testRegistrationConfig())
	token := seedRegistrationInvite(t, store)
	transaction, record := beginInviteRegistration(t, svc, token, "registered-user")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err := db.ExecContext(t.Context(), `CREATE TRIGGER reject_test_session BEFORE INSERT ON sessions
BEGIN SELECT RAISE(ABORT, 'fixture session storage failure'); END`); err != nil {
		t.Fatal(err)
	}
	result, err := svc.CompleteRegistration(t.Context(), transaction, token, record, []byte("fixture"), false)
	if !errors.Is(err, ErrAccountCreated) || result.User.Username != "registered-user" || result.Token != "" {
		t.Fatalf("expected committed account without a session and a session-write error; user=%q, token issued=%t, err=%v", result.User.Username, result.Token != "", err)
	}
	user, err := store.FindUserByID(t.Context(), result.User.ID)
	if err != nil || user.Username != result.User.Username {
		t.Fatalf("account not durable: %v", err)
	}
	invites, err := store.ListInvitations(t.Context())
	if err != nil || len(invites) != 1 || !invites[0].Used {
		t.Fatalf("invitation was not committed with account: %v", err)
	}
}

func TestInvitationSurvivesAccountInsertFailure(t *testing.T) {
	t.Parallel()
	store := newTestRepository(t)
	svc := newTestService(t, store, testRegistrationConfig())
	token := seedRegistrationInvite(t, store)
	transaction, record := beginInviteRegistration(t, svc, token, "claimed-name")
	if err := store.CreateUser(t.Context(), sqlite.User{ID: "fixture-existing", Username: "claimed-name", Role: "user", Status: "active", OpaqueRecord: []byte("fixture"), CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.CompleteRegistration(t.Context(), transaction, token, record, []byte("fixture"), false); err == nil {
		t.Fatal("expected duplicate username to prevent account creation")
	}
	transaction, record = beginInviteRegistration(t, svc, token, "available-name")
	issued, err := svc.CompleteRegistration(t.Context(), transaction, token, record, []byte("fixture"), false)
	if err != nil || issued.Token == "" {
		t.Fatalf("registration after failed account insert: session issued %t, error %v", issued.Token != "", err)
	}
}

func TestInvitationCommitsOneAccountAcrossRepositories(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "auth.db")
	left := openAuthTestRepository(t, path)
	right := openAuthTestRepository(t, path)
	token := seedRegistrationInvite(t, left)
	start := make(chan struct{})
	results := make(chan error, 2)
	for i, store := range []*sqlite.Repository{left, right} {
		svc := newTestService(t, store, testRegistrationConfig())
		transaction, record := beginInviteRegistration(t, svc, token, []string{"first-user", "second-user"}[i])
		go func() {
			<-start
			_, err := svc.CompleteRegistration(t.Context(), transaction, token, record, []byte("fixture"), false)
			results <- err
		}()
	}
	close(start)
	var success, rejected int
	for range 2 {
		err := <-results
		switch {
		case err == nil:
			success++
		case errors.Is(err, ErrUnauthorized):
			rejected++
		default:
			t.Errorf("unexpected registration error: %v", err)
		}
	}
	count, err := right.CountUsers(t.Context())
	if success != 1 || rejected != 1 || err != nil || count != 2 {
		t.Fatalf("successes=%d, denials=%d, durable user count=%d, error=%v", success, rejected, count, err)
	}
}

func testRegistrationConfig() Config {
	return Config{SessionIdle: time.Minute, SessionAbsolute: time.Hour, SetupTTL: time.Minute, InviteTTL: time.Hour}
}

func openAuthTestRepository(t *testing.T, path string) *sqlite.Repository {
	t.Helper()
	store, err := sqlite.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Error(err)
		}
	})
	return store
}

func seedRegistrationInvite(t *testing.T, store *sqlite.Repository) string {
	t.Helper()
	admin := sqlite.User{ID: "fixture-inviter", Username: "fixture-admin", Role: "admin", Status: "active", OpaqueRecord: []byte("fixture"), CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}
	if err := store.CreateUser(t.Context(), admin); err != nil {
		t.Fatal(err)
	}
	const token = "fixture-invitation"
	now := time.Now()
	if err := store.CreateInvitation(t.Context(), sqlite.Invitation{ID: "fixture-invite", CreatedBy: admin.ID, TokenHash: HashToken(token), CreatedAt: now, ExpiresAt: now.Add(time.Hour)}); err != nil {
		t.Fatal(err)
	}
	return token
}

func beginInviteRegistration(t *testing.T, svc *Service, token, username string) (string, []byte) {
	t.Helper()
	client, err := opaquev1.DefaultConfiguration().Client()
	if err != nil {
		t.Fatal(err)
	}
	request, err := client.RegistrationInit([]byte("fixture password"))
	if err != nil {
		t.Fatal(err)
	}
	transaction, responseBytes, err := svc.StartRegistration(t.Context(), token, username, request.Serialize(), false)
	if err != nil {
		t.Fatal(err)
	}
	response, err := client.Deserialize.RegistrationResponse(responseBytes)
	if err != nil {
		t.Fatal(err)
	}
	record, _, err := client.RegistrationFinalize(response, []byte(username), svc.opaque.Identity())
	if err != nil {
		t.Fatal(err)
	}
	return transaction, record.Serialize()
}
