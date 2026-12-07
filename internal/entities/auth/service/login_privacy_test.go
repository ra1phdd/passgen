package service

import (
	"errors"
	"strconv"
	"testing"
	"time"

	opaquev1 "github.com/bytemare/opaque"
)

func TestPendingLoginAdmissionIsBounded(t *testing.T) {
	t.Parallel()
	store := newTestRepository(t)
	svc := newTestService(t, store, testRegistrationConfig())
	deadline := time.Now().Add(time.Minute)
	for i := range loginPendingLimit {
		id := strconv.Itoa(i)
		svc.pendingLogins[id] = pendingLogin{ID: id, UserID: "account", Output: nil, TOTP: false, CSRFHash: nil, ExpiresAt: deadline}
	}
	pending := pendingLogin{ID: "new", UserID: "account", Output: nil, TOTP: false, CSRFHash: nil, ExpiresAt: deadline}
	if svc.admitPendingLogin(pending) || len(svc.pendingLogins) != loginPendingLimit {
		t.Fatal("an in-flight login was unexpectedly admitted or evicted")
	}
	delete(svc.pendingLogins, "0")
	if !svc.admitPendingLogin(pending) || len(svc.pendingLogins) != loginPendingLimit {
		t.Fatal("the freed slot did not become available")
	}
}

func TestUnavailableLoginStateCannotConsumeAnAccountSlot(t *testing.T) {
	t.Parallel()
	store := newTestRepository(t)
	svc := newTestService(t, store, testRegistrationConfig())
	deadline := time.Now().Add(time.Minute)
	for i := range loginPendingLimit {
		id := strconv.Itoa(i)
		svc.pendingLogins[id] = pendingLogin{ID: id, UserID: "", Output: nil, TOTP: false, CSRFHash: nil, ExpiresAt: deadline}
	}
	if svc.admitPendingLogin(pendingLogin{ID: "unavailable", UserID: "", Output: nil, TOTP: false, CSRFHash: nil, ExpiresAt: deadline}) {
		t.Fatal("an unavailable login took a reserved slot")
	}
	if !svc.admitPendingLogin(pendingLogin{ID: "account-login", UserID: "account", Output: nil, TOTP: false, CSRFHash: nil, ExpiresAt: deadline}) {
		t.Fatal("unavailable login states exhausted admission for an account")
	}
}

func TestLoginStartUsesSameResponseShapeForUnavailableAccounts(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	store := newTestRepository(t)
	svc := newTestService(t, store, testRegistrationConfig())
	token := seedRegistrationInvite(t, store)
	id, record := beginInviteRegistration(t, svc, token, "active-fixture")
	session, err := svc.CompleteRegistration(ctx, id, token, record, []byte("fixture"), false)
	if err != nil {
		t.Fatal(err)
	}
	length := 0
	for i, username := range []string{"active-fixture", "active-fixture", "absent-fixture"} {
		if i == 1 {
			if err := store.SetUserStatus(ctx, session.User.ID, "blocked"); err != nil {
				t.Fatal(err)
			}
		}
		client, err := opaquev1.DefaultConfiguration().Client()
		if err != nil {
			t.Fatal(err)
		}
		request, err := client.GenerateKE1([]byte("fixture password"))
		if err != nil {
			t.Fatal(err)
		}
		id, response, err := svc.StartLogin(ctx, username, request.Serialize())
		if err != nil || len(id) == 0 || len(response) == 0 {
			t.Errorf("StartLogin(%s) gave no exchange: %v", username, err)
			continue
		}
		if length == 0 {
			length = len(response)
		}
		if len(response) != length {
			t.Errorf("StartLogin(%s): response length = %d, want %d", username, len(response), length)
		}
		pending, present := svc.pendingLogins[id]
		if !present || pending.Output == nil || pending.ExpiresAt.IsZero() {
			t.Fatalf("case %d: expected the ordinary login state in every branch", i)
		}
		if (pending.UserID != "") != (i == 0) {
			t.Errorf("case %d: state associated with the wrong account", i)
		}
		if i != 0 {
			_, session, _, err := svc.FinishLogin(ctx, id, nil)
			if !errors.Is(err, ErrUnauthorized) || session.Token != "" {
				t.Errorf("case %d: rejected ordinary finish = %v", i, err)
			}
			if _, exists := svc.pendingLogins[id]; exists {
				t.Errorf("case %d: finish did not consume the pending exchange", i)
			}
		}
	}
}
