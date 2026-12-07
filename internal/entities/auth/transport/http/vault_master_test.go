package http

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	opaquev1 "github.com/bytemare/opaque"
	"github.com/ra1phdd/passgen/internal/core/encoding"
	appopaque "github.com/ra1phdd/passgen/internal/core/opaque"
	"github.com/ra1phdd/passgen/internal/entities/auth/service"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
	vaulthttp "github.com/ra1phdd/passgen/internal/entities/vault/transport/http"
)

const (
	vaultMasterFixturePassword = "fixture master password"
	vaultMasterFixtureUsername = "vault-import-fixture"
	vaultMasterFixtureEnvelope = "existing encrypted envelope"
)

func TestVaultImportMasterProofKeepsCurrentSession(t *testing.T) {
	t.Parallel()
	fixture, server := newVaultMasterFixture(t)
	const session = "current-vault-session"
	fixture.session(t, session)
	before, err := fixture.store.FindSession(t.Context(), service.HashToken(session))
	if err != nil {
		t.Fatal(err)
	}
	proof := beginVaultMasterProof(t, fixture, server, session)
	response := fixture.request(t, "/api/auth/vault-import/finish", proof, fixtureCookies(session)...)
	if response.Code != http.StatusOK || response.Header().Get("Set-Cookie") != "" || response.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("finish status = %d; cookie or cache contract changed", response.Code)
	}
	var finished map[string]string
	if err := json.NewDecoder(response.Body).Decode(&finished); err != nil {
		t.Fatal(err)
	}
	if len(finished) != 3 || finished["user_id"] != fixture.userID || finished["envelope"] != encoding.EncodeRawURL([]byte(vaultMasterFixtureEnvelope)) || finished["grant"] == "" {
		t.Fatal("finished proof did not return the current account, its existing envelope, and a one-time grant")
	}
	replay := fixture.request(t, "/api/auth/vault-import/finish", proof, fixtureCookies(session)...)
	if replay.Code != http.StatusUnauthorized || replay.Header().Get("Set-Cookie") != "" {
		t.Fatalf("replayed proof status = %d, want 401 and no cookies", replay.Code)
	}
	const other = "another-session-of-same-account"
	fixture.session(t, other)
	const batch = `{"items":[{"id":"import-fixture","nonce":"AAAAAAAAAAAAAAAA","ciphertext":"AAAAAAAAAAAAAAAAAAAAAA","version":1}]}`
	for _, tc := range []struct {
		name, cookie, origin, csrf, grant string
		want                              int
	}{
		{"other session", other, adminTestConfig().PublicOrigin, other + "-csrf", finished["grant"], http.StatusForbidden},
		{"wrong origin", session, "https://different.example", session + "-csrf", finished["grant"], http.StatusForbidden},
		{"missing csrf", session, adminTestConfig().PublicOrigin, "", finished["grant"], http.StatusForbidden},
		{"current session", session, adminTestConfig().PublicOrigin, session + "-csrf", finished["grant"], http.StatusOK},
		{"grant replay", session, adminTestConfig().PublicOrigin, session + "-csrf", finished["grant"], http.StatusForbidden},
	} {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/vault/import", strings.NewReader(batch))
		req.Header.Set("Origin", tc.origin)
		req.Header.Set("X-Csrf-Token", tc.csrf)
		req.Header.Set("X-Vault-Import-Proof", tc.grant)
		for _, cookie := range fixtureCookies(tc.cookie) {
			req.AddCookie(cookie)
		}
		rec := httptest.NewRecorder()
		fixture.handler.ServeHTTP(rec, req)
		if rec.Code != tc.want || rec.Header().Get("Set-Cookie") != "" {
			t.Fatalf("%s: status = %d; want %d without cookies", tc.name, rec.Code, tc.want)
		}
		if rec.Code == http.StatusOK && strings.TrimSpace(rec.Body.String()) != `{"added":1,"skipped":0,"conflicts":0}` {
			t.Fatal("import did not insert the encrypted fixture record")
		}
	}
	items, err := fixture.store.List(t.Context(), fixture.userID)
	if err != nil || len(items) != 1 || items[0].ID != "import-fixture" {
		t.Fatalf("serverside write did not persist exactly the encrypted fixture: %v", err)
	}
	after, err := fixture.store.FindSession(t.Context(), before.TokenHash)
	if err != nil || after.ID != before.ID || !after.LastSeenAt.Equal(before.LastSeenAt) || !after.ExpiresAt.Equal(before.ExpiresAt) {
		t.Fatalf("proof changed the existing session: error = %v", err)
	}
	sessions, err := fixture.store.ListSessions(t.Context())
	if err != nil || len(sessions) != 2 {
		t.Fatalf("proof changed the number of sessions: got %d, error = %v", len(sessions), err)
	}
}

func TestVaultImportRequiresProofBeforeDispatch(t *testing.T) {
	t.Parallel()
	fixture := newEnrollmentFixture(t, ":memory:")
	const session = "current-vault-session"
	fixture.session(t, session)
	cfg := adminTestConfig()
	auth := service.New(fixture.store, nil, service.Config{SessionIdle: cfg.SessionIdle, SessionAbsolute: cfg.SessionAbsolute, SetupTTL: 0, InviteTTL: 0}, nil)
	h := New(auth, fixture.store, nil, noopAuditMock{}, cfg)
	dispatch := h.Middleware(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusAccepted)
	}))
	for path, want := range map[string]int{"/api/vault/import": http.StatusForbidden, "/api/vault/items": http.StatusAccepted} {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, path, http.NoBody)
		req.Header.Set("Origin", cfg.PublicOrigin)
		req.Header.Set("X-Csrf-Token", session+"-csrf")
		for _, cookie := range fixtureCookies(session) {
			req.AddCookie(cookie)
		}
		response := httptest.NewRecorder()
		dispatch.ServeHTTP(response, req)
		if response.Code != want || response.Header().Get("Set-Cookie") != "" {
			t.Errorf("POST %s = %d, want %d with no cookie update", path, response.Code, want)
		}
	}
}

func TestVaultImportMasterProofRequiresExistingMFAOnlyWhenEnabled(t *testing.T) {
	t.Parallel()
	fixture, server := newVaultMasterFixture(t)
	if err := fixture.store.SetTOTP(t.Context(), fixture.userID, []byte("fixture-enrolled"), true); err != nil {
		t.Fatal(err)
	}
	const unverified = "unverified-session"
	fixture.session(t, unverified)
	// An existing authenticated session that has not satisfied MFA cannot start a proof.
	response := fixture.request(t, "/api/auth/vault-import/start", `{"message":"AA"}`, fixtureCookies(unverified)...)
	if response.Code != http.StatusForbidden || !strings.Contains(response.Body.String(), `"code":"mfa_reauthentication_required"`) {
		t.Fatalf("unverified start = %d, want MFA-required rejection", response.Code)
	}
	const verified = "already-verified-session"
	now := time.Now()
	if err := fixture.store.CreateSession(t.Context(), sqlite.Session{
		ID: verified, UserID: fixture.userID, TokenHash: service.HashToken(verified), CSRFHash: service.HashToken(verified + "-csrf"),
		CreatedAt: now, LastSeenAt: now, ExpiresAt: now.Add(time.Hour), MFAVerified: true,
	}); err != nil {
		t.Fatal(err)
	}
	proof := beginVaultMasterProof(t, fixture, server, verified)
	response = fixture.request(t, "/api/auth/vault-import/finish", proof, fixtureCookies(verified)...)
	if response.Code != http.StatusOK || response.Header().Get("Set-Cookie") != "" {
		t.Fatalf("verified session finish = %d, want success with no new MFA challenge or cookies", response.Code)
	}
}

func TestVaultImportMasterProofDoesNotShareLoginTransactions(t *testing.T) {
	t.Parallel()
	fixture, server := newVaultMasterFixture(t)
	const session = "current-vault-session"
	fixture.session(t, session)
	proof := beginVaultMasterProof(t, fixture, server, session)
	if got := fixture.request(t, "/api/auth/login/finish", proof); got.Code != http.StatusUnauthorized || got.Header().Get("Set-Cookie") != "" {
		t.Fatalf("ordinary login did not reject a proof transaction: status = %d", got.Code)
	}
	if got := fixture.request(t, "/api/auth/vault-import/finish", proof, fixtureCookies(session)...); got.Code != http.StatusOK {
		t.Fatalf("legitimate import finish after unrelated login request: status = %d", got.Code)
	}
	ordinary := beginVaultMasterWire(t, fixture, vaultMasterWireFixture{
		server: server, path: "/api/auth/login/start", fields: `,"username":"` + vaultMasterFixtureUsername + `"`, cookies: nil,
	})
	if got := fixture.request(t, "/api/auth/vault-import/finish", ordinary, fixtureCookies(session)...); got.Code != http.StatusUnauthorized {
		t.Fatalf("import did not reject an ordinary login transaction: status = %d", got.Code)
	}
}

func TestVaultImportMasterRateLimitIsSharedAcrossAccountSessions(t *testing.T) {
	t.Parallel()
	fixture, _ := newVaultMasterFixture(t)
	for i, token := range []string{"try-1", "try-2", "try-3", "try-4", "try-5", "try-6"} {
		fixture.session(t, token)
		response := fixture.request(t, "/api/auth/vault-import/start", `{"message":"AA"}`, fixtureCookies(token)...)
		want := http.StatusUnauthorized
		if i == 5 {
			want = http.StatusTooManyRequests
		}
		if response.Code != want {
			t.Fatalf("start across session %d = %d, want %d", i, response.Code, want)
		}
	}
}

func TestVaultImportProofRejectsMissingOriginWithEmptyConfiguration(t *testing.T) {
	t.Parallel()
	fixture := newEnrollmentFixture(t, ":memory:")
	const session = "current-vault-session"
	fixture.session(t, session)
	cfg := adminTestConfig()
	cfg.PublicOrigin = ""
	auth := service.New(fixture.store, nil, service.Config{SessionIdle: cfg.SessionIdle, SessionAbsolute: cfg.SessionAbsolute, SetupTTL: 0, InviteTTL: 0}, nil)
	h := New(auth, fixture.store, nil, noopAuditMock{}, cfg)
	for _, path := range []string{"/api/auth/vault-import/start", "/api/auth/vault-import/finish", "/api/vault/import"} {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, path, http.NoBody)
		req.Header.Set("X-Csrf-Token", session+"-csrf")
		for _, cookie := range fixtureCookies(session) {
			req.AddCookie(cookie)
		}
		rec := httptest.NewRecorder()
		h.Middleware(h).ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), `"code":"origin_mismatch"`) {
			t.Errorf("POST %s = %d, want explicit Origin rejection", path, rec.Code)
		}
	}
}

func newVaultMasterFixture(t *testing.T) (enrollmentFixture, *appopaque.Server) {
	t.Helper()
	base := newEnrollmentFixture(t, ":memory:")
	server, err := appopaque.New("")
	if err != nil {
		t.Fatal(err)
	}
	client := newVaultMasterClient(t)
	request, err := client.RegistrationInit([]byte(vaultMasterFixturePassword))
	if err != nil {
		t.Fatal(err)
	}
	credentialID := []byte("vault-import-fixture-credential")
	wire, err := server.RegistrationResponse(request.Serialize(), credentialID)
	if err != nil {
		t.Fatal(err)
	}
	registration, err := client.Deserialize.RegistrationResponse(wire)
	if err != nil {
		t.Fatal(err)
	}
	record, _, err := client.RegistrationFinalize(registration, []byte(vaultMasterFixtureUsername), server.Identity())
	if err != nil {
		t.Fatal(err)
	}
	user := sqlite.User{
		ID: "vault-import-fixture-id", Username: vaultMasterFixtureUsername, Role: "user", Status: "active",
		OpaqueRecord: record.Serialize(), CredentialID: credentialID, VaultEnvelope: []byte(vaultMasterFixtureEnvelope), TOTPSecret: nil, TOTPEnabled: false,
	}
	if err := base.store.CreateUser(t.Context(), user); err != nil {
		t.Fatal(err)
	}
	cfg := adminTestConfig()
	auth := service.New(base.store, server, service.Config{SessionIdle: cfg.SessionIdle, SessionAbsolute: cfg.SessionAbsolute, SetupTTL: 0, InviteTTL: 0}, nil)
	handler := New(auth, base.store, nil, noopAuditMock{}, cfg)
	api := http.NewServeMux()
	api.Handle("/api/vault/", handler.Middleware(vaulthttp.New(auth, base.store, cfg.PublicOrigin)))
	api.Handle("/api/auth/", handler.Middleware(handler))
	return enrollmentFixture{store: base.store, handler: api, userID: user.ID}, server
}

func newVaultMasterClient(t *testing.T) *opaquev1.Client {
	t.Helper()
	client, err := opaquev1.DefaultConfiguration().Client()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.ClearState)
	return client
}

func beginVaultMasterProof(t *testing.T, fixture enrollmentFixture, server *appopaque.Server, session string) string {
	t.Helper()
	return beginVaultMasterWire(t, fixture, vaultMasterWireFixture{
		server: server, path: "/api/auth/vault-import/start", fields: "", cookies: fixtureCookies(session),
	})
}

type vaultMasterWireFixture struct {
	server  *appopaque.Server
	path    string
	fields  string
	cookies []*http.Cookie
}

func beginVaultMasterWire(t *testing.T, fixture enrollmentFixture, requestFixture vaultMasterWireFixture) string {
	t.Helper()
	client := newVaultMasterClient(t)
	request, err := client.GenerateKE1([]byte(vaultMasterFixturePassword))
	if err != nil {
		t.Fatal(err)
	}
	body := `{"message":"` + encoding.EncodeRawURL(request.Serialize()) + `"` + requestFixture.fields + `}`
	response := fixture.request(t, requestFixture.path, body, requestFixture.cookies...)
	if response.Code != http.StatusOK || response.Header().Get("Set-Cookie") != "" || response.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("start status = %d; cookie or cache contract changed", response.Code)
	}
	var start map[string]string
	if err := json.NewDecoder(response.Body).Decode(&start); err != nil {
		t.Fatal(err)
	}
	if len(start) != 2 || start["transaction"] == "" {
		t.Fatal("start must return only the transaction ID and OPAQUE message")
	}
	wire, err := encoding.DecodeRawURL(start["message"])
	if err != nil {
		t.Fatal(err)
	}
	ke2, err := client.Deserialize.KE2(wire)
	if err != nil {
		t.Fatal(err)
	}
	ke3, _, _, err := client.GenerateKE3(ke2, []byte(vaultMasterFixtureUsername), requestFixture.server.Identity())
	if err != nil {
		t.Fatal(err)
	}
	return `{"transaction":"` + start["transaction"] + `","message":"` + encoding.EncodeRawURL(ke3.Serialize()) + `"}`
}
