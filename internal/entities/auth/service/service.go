package service

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/ra1phdd/logger"
	appopaque "github.com/ra1phdd/passgen/internal/core/opaque"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

const maxSessionsPerUser = 10

const (
	registrationAttemptTTL       = 5 * time.Minute
	registrationPendingLimit     = 256
	registrationPendingPerInvite = 4
	loginPendingLimit            = 1024
)

// TOTPChallengeTTL bounds the lifetime of the pending login and its browser cookie.
const TOTPChallengeTTL = 5 * time.Minute

var (
	ErrChallengeCSRF = errors.New("invalid challenge CSRF proof")
	ErrUnauthorized  = errors.New("unauthorized")
	ErrExpired       = errors.New("session or token expired")
	ErrUnavailable   = errors.New("account unavailable")
	// ErrAccountCreated means registration committed, but no session was issued.
	ErrAccountCreated = errors.New("account created; sign in to continue")
	// ErrInfrastructure distinguishes system failures from invalid credentials.
	ErrInfrastructure = errors.New("authentication infrastructure failure")
)

// Config contains auth session policy.
type Config struct {
	SessionIdle     time.Duration
	SessionAbsolute time.Duration
	SetupTTL        time.Duration
	InviteTTL       time.Duration
}

type pendingRegistration struct {
	ID           string
	Username     string
	CredentialID []byte
	SetupToken   string
	InviteToken  string
	Setup        bool
	ExpiresAt    time.Time
}

type pendingLogin struct {
	ID        string
	UserID    string
	Output    any
	TOTP      bool
	CSRFHash  []byte
	ExpiresAt time.Time
}

// SessionResult contains raw values used once to establish browser cookies.
type SessionResult struct {
	Token       string
	CSRFToken   string
	User        sqlite.User
	MFAVerified bool
	SessionID   string
	IssuedAt    time.Time
	ExpiresAt   time.Time
}

// Service implements authentication and account lifecycle use cases.
type Service struct {
	store  *sqlite.Repository
	opaque *appopaque.Server
	config Config
	log    *logger.Logger

	mu                   sync.Mutex
	pendingRegistrations map[string]pendingRegistration
	pendingLogins        map[string]pendingLogin
	vaultMasterAttempts  map[string]vaultMasterAttempt
	setupToken           string
	setupTokenExpiresAt  time.Time
	setupInProgress      bool
	registrationTimer    *time.Timer
}

// New creates the auth service.
func New(store *sqlite.Repository, opaqueServer *appopaque.Server, cfg Config, log *logger.Logger) *Service {
	return &Service{
		store:                store,
		opaque:               opaqueServer,
		config:               cfg,
		log:                  log,
		mu:                   sync.Mutex{},
		pendingRegistrations: make(map[string]pendingRegistration),
		pendingLogins:        make(map[string]pendingLogin),
		vaultMasterAttempts:  make(map[string]vaultMasterAttempt),
		setupToken:           "",
		setupTokenExpiresAt:  time.Time{},
		setupInProgress:      false,
		registrationTimer:    nil,
	}
}

// EnsureBootstrap creates and logs a one-time setup token when no users exist.
func (s *Service) EnsureBootstrap(ctx context.Context) error {
	count, err := s.store.CountUsers(ctx)
	if err != nil {
		return err
	}
	if count > 0 {
		s.mu.Lock()
		s.clearSetupTokenLocked()
		s.mu.Unlock()
		return s.store.DeleteSetupToken(ctx)
	}
	// Remove hashes left by versions that persisted the setup token.
	if err := s.store.DeleteSetupToken(ctx); err != nil {
		return err
	}
	s.mu.Lock()
	if s.setupToken != "" && time.Now().Before(s.setupTokenExpiresAt) {
		s.mu.Unlock()
		return nil
	}
	token, err := NewToken()
	if err != nil {
		s.mu.Unlock()
		return err
	}
	s.setupToken = token.Value
	s.setupTokenExpiresAt = time.Now().Add(s.config.SetupTTL)
	s.mu.Unlock()
	if s.log != nil {
		s.log.Warn("one-time setup token generated", logger.String("setup_token", token.Value))
	}
	return nil
}

func (s *Service) clearSetupTokenLocked() {
	s.setupToken = ""
	s.setupTokenExpiresAt = time.Time{}
	for id, pending := range s.pendingRegistrations {
		if pending.Setup {
			delete(s.pendingRegistrations, id)
		}
	}
}

// StartRegistration begins setup or invite registration.
func (s *Service) StartRegistration(ctx context.Context, token, username string, request []byte, setup bool) (string, []byte, error) {
	if strings.TrimSpace(token) == "" {
		return "", nil, ErrUnauthorized
	}
	if setup {
		s.mu.Lock()
		validSetupToken := s.setupToken != "" && time.Now().Before(s.setupTokenExpiresAt) && subtle.ConstantTimeCompare([]byte(token), []byte(s.setupToken)) == 1 && !s.setupInProgress
		s.mu.Unlock()
		if !validSetupToken {
			return "", nil, ErrUnauthorized
		}
	} else {
		claim := sqlite.InvitationClaim{TokenHash: HashToken(token), Now: time.Now()}
		if err := s.store.CheckInvitation(ctx, claim); err != nil {
			if errors.Is(err, sqlite.ErrInvitationInvalid) {
				return "", nil, ErrUnauthorized
			}
			return "", nil, infrastructureError(err)
		}
	}
	canonicalUsername, err := NormalizeUsername(username)
	if err != nil {
		return "", nil, err
	}
	if _, err := s.store.FindUserByUsername(ctx, canonicalUsername); err == nil {
		return "", nil, sqlite.ErrUsernameTaken
	} else if !errors.Is(err, sql.ErrNoRows) {
		return "", nil, infrastructureError(err)
	}
	credentialID, err := NewToken()
	if err != nil {
		return "", nil, infrastructureError(err)
	}
	registrationRequest, err := s.opaque.RegistrationResponse(request, []byte(credentialID.Value))
	if err != nil {
		return "", nil, err
	}
	id := uuid.NewString()
	expiresIn := min(s.config.SetupTTL, registrationAttemptTTL)
	if !setup {
		expiresIn = min(s.config.InviteTTL, registrationAttemptTTL)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	s.cleanupExpiredPendingLocked(now)
	if !s.registrationHasCapacity(token, setup) {
		return "", nil, ErrUnauthorized
	}
	expiresAt := now.Add(expiresIn)
	s.pendingRegistrations[id] = pendingRegistration{ID: id, Username: canonicalUsername, CredentialID: []byte(credentialID.Value), SetupToken: token, InviteToken: token, Setup: setup, ExpiresAt: expiresAt}
	if s.registrationTimer == nil {
		s.scheduleRegistrationCleanup(expiresAt)
	}
	return id, registrationRequest, nil
}

func (s *Service) registrationHasCapacity(token string, setup bool) bool {
	if len(s.pendingRegistrations) >= registrationPendingLimit {
		return false
	}
	var sameToken int
	for _, pending := range s.pendingRegistrations {
		if pending.Setup == setup && pending.SetupToken == token {
			sameToken++
		}
	}
	return sameToken < registrationPendingPerInvite
}

// CompleteRegistration stores a client OPAQUE record after validating its one-time token.
func (s *Service) CompleteRegistration(ctx context.Context, transactionID, token string, record, envelope []byte, setup bool) (SessionResult, error) {
	s.mu.Lock()
	pending, ok := s.pendingRegistrations[transactionID]
	delete(s.pendingRegistrations, transactionID)
	s.mu.Unlock()
	if !ok || time.Now().After(pending.ExpiresAt) {
		return SessionResult{}, ErrExpired
	}
	if pending.Setup != setup {
		return SessionResult{}, ErrUnauthorized
	}
	if subtle.ConstantTimeCompare([]byte(token), []byte(pending.SetupToken)) != 1 {
		return SessionResult{}, ErrUnauthorized
	}
	if setup {
		s.mu.Lock()
		if s.setupToken == "" || !time.Now().Before(s.setupTokenExpiresAt) || s.setupInProgress || subtle.ConstantTimeCompare([]byte(token), []byte(s.setupToken)) != 1 {
			s.mu.Unlock()
			return SessionResult{}, ErrUnauthorized
		}
		s.setupInProgress = true
		s.mu.Unlock()
		defer func() {
			s.mu.Lock()
			s.setupInProgress = false
			s.mu.Unlock()
		}()
	}
	if err := s.opaque.ValidateRecord(record); err != nil {
		return SessionResult{}, fmt.Errorf("validate opaque record: %w", err)
	}
	userID := uuid.NewString()
	role := "user"
	if setup {
		role = "admin"
	}
	user := sqlite.User{ID: userID, Username: pending.Username, Role: role, Status: "active", OpaqueRecord: record, CredentialID: pending.CredentialID, VaultEnvelope: envelope, TOTPSecret: nil, TOTPEnabled: false}
	if setup {
		created, err := s.store.CreateFirstUser(ctx, user)
		if err != nil {
			return SessionResult{}, infrastructureError(err)
		}
		// Once an account exists, setup is over even if a session cannot be issued.
		s.mu.Lock()
		s.clearSetupTokenLocked()
		s.mu.Unlock()
		if !created {
			return SessionResult{}, ErrUnauthorized
		}
	} else {
		claim := sqlite.InvitationClaim{TokenHash: HashToken(token), Now: time.Now()}
		if err := s.store.CreateInvitedUser(ctx, claim, user); err != nil {
			if errors.Is(err, sqlite.ErrInvitationInvalid) {
				return SessionResult{}, ErrUnauthorized
			}
			if errors.Is(err, sqlite.ErrUsernameTaken) {
				return SessionResult{}, err
			}
			return SessionResult{}, infrastructureError(err)
		}
	}
	publicUser := sqlite.User{ID: userID, Username: pending.Username, Role: role, Status: "active", OpaqueRecord: nil, CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false}
	session, err := s.issueSession(ctx, sessionAuthentication{User: publicUser, MFA: false, TOTPStep: 0, RecoveryHash: nil})
	if err != nil {
		session.User = publicUser
		return session, fmt.Errorf("%w: %w", ErrAccountCreated, err)
	}
	return session, nil
}

// StartLogin returns a transaction ID and serialized KE2.
func (s *Service) StartLogin(ctx context.Context, username string, ke1 []byte) (string, []byte, error) {
	canonicalUsername, err := NormalizeUsername(username)
	if err != nil {
		return "", nil, ErrUnauthorized
	}
	user, err := s.store.FindUserByUsername(ctx, canonicalUsername)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", nil, infrastructureError(err)
	}
	var ke2 []byte
	var output *appopaque.LoginState
	var owner string
	if user.Status == "active" {
		owner = user.ID
		ke2, output, err = s.opaque.LoginStart(ke1, user.OpaqueRecord, user.CredentialID, []byte(user.Username))
	} else {
		ke2, output, err = s.opaque.UnavailableLoginStart(ke1, HashToken(canonicalUsername), []byte(canonicalUsername))
	}
	if err != nil {
		return "", nil, ErrUnauthorized
	}
	id := uuid.NewString()
	// An overloaded lane still returns the normal start response. The unrecorded
	// exchange cannot authenticate, and admission does not expose account status.
	s.admitPendingLogin(pendingLogin{ID: id, UserID: owner, Output: output, TOTP: false, CSRFHash: nil, ExpiresAt: time.Now().Add(TOTPChallengeTTL)})
	return id, ke2, nil
}

// FinishLogin verifies KE3 and either returns a session or a TOTP challenge.
func (s *Service) FinishLogin(ctx context.Context, transactionID string, ke3 []byte) (string, SessionResult, bool, error) {
	s.mu.Lock()
	pending, ok := s.pendingLogins[transactionID]
	delete(s.pendingLogins, transactionID)
	s.mu.Unlock()
	if !ok || time.Now().After(pending.ExpiresAt) {
		return "", SessionResult{}, false, ErrExpired
	}
	output, ok := pending.Output.(*appopaque.LoginState)
	if !ok {
		return "", SessionResult{}, false, ErrUnauthorized
	}
	if err := s.opaque.LoginFinish(ke3, output); err != nil {
		return "", SessionResult{}, false, ErrUnauthorized
	}
	if pending.UserID == "" {
		return "", SessionResult{}, false, ErrUnauthorized
	}
	user, err := s.store.FindUserByID(ctx, pending.UserID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", SessionResult{}, false, infrastructureError(err)
	}
	if user.Status != "active" {
		return "", SessionResult{}, false, ErrUnavailable
	}
	if user.TOTPEnabled {
		challenge, err := NewToken()
		if err != nil {
			return "", SessionResult{}, false, infrastructureError(err)
		}
		csrf, err := NewToken()
		if err != nil {
			return "", SessionResult{}, false, infrastructureError(err)
		}
		if !s.admitPendingLogin(pendingLogin{ID: challenge.Value, UserID: user.ID, Output: nil, TOTP: true, CSRFHash: csrf.Hash, ExpiresAt: time.Now().Add(TOTPChallengeTTL)}) {
			return "", SessionResult{}, false, ErrUnauthorized
		}
		var pendingResult SessionResult
		pendingResult.CSRFToken = csrf.Value
		return challenge.Value, pendingResult, true, nil
	}
	session, err := s.issueSession(ctx, sessionAuthentication{User: user, MFA: false, TOTPStep: 0, RecoveryHash: nil})
	return "", session, false, err
}

func (s *Service) cleanupExpiredPending(now time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.cleanupExpiredPendingLocked(now)
}

func (s *Service) cleanupExpiredPendingLocked(now time.Time) {
	for id, pending := range s.pendingRegistrations {
		if !now.Before(pending.ExpiresAt) {
			delete(s.pendingRegistrations, id)
		}
	}
	for id, pending := range s.pendingLogins {
		if !now.Before(pending.ExpiresAt) {
			delete(s.pendingLogins, id)
		}
	}
}

func (s *Service) scheduleRegistrationCleanup(expiresAt time.Time) {
	s.registrationTimer = time.AfterFunc(time.Until(expiresAt), func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		s.registrationTimer = nil
		s.cleanupExpiredPendingLocked(time.Now())
		var next time.Time
		for _, pending := range s.pendingRegistrations {
			if next.IsZero() || pending.ExpiresAt.Before(next) {
				next = pending.ExpiresAt
			}
		}
		if !next.IsZero() {
			s.scheduleRegistrationCleanup(next)
		}
	})
}

func (s *Service) admitPendingLogin(pending pendingLogin) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.cleanupExpiredPendingLocked(time.Now())
	// Independent bounded lanes keep decoy work from displacing account exchanges,
	// or password-stage traffic from displacing challenges already past OPAQUE.
	var occupied int
	for _, current := range s.pendingLogins {
		if current.TOTP == pending.TOTP && (current.UserID == "") == (pending.UserID == "") {
			occupied++
			if occupied >= loginPendingLimit {
				return false
			}
		}
	}
	s.pendingLogins[pending.ID] = pending
	s.scheduleLoginExpiry(pending.ID, pending.ExpiresAt)
	return true
}

func (s *Service) scheduleLoginExpiry(id string, expiresAt time.Time) {
	time.AfterFunc(time.Until(expiresAt), func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		pending, ok := s.pendingLogins[id]
		if ok && pending.ExpiresAt.Equal(expiresAt) {
			delete(s.pendingLogins, id)
		}
	})
}

// TOTPLoginProof identifies a pending login and carries the matching browser proof and second factor.
type TOTPLoginProof struct {
	Challenge string
	CSRF      string
	Code      string
}

// FinishTOTP verifies a pending login challenge and creates the session.
func (s *Service) FinishTOTP(ctx context.Context, proof TOTPLoginProof, verify func(sqlite.User, string) (int64, error)) (SessionResult, error) {
	s.mu.Lock()
	pending, ok := s.pendingLogins[proof.Challenge]
	if !ok || !pending.TOTP || !time.Now().Before(pending.ExpiresAt) {
		s.mu.Unlock()
		return SessionResult{}, ErrUnauthorized
	}
	if proof.CSRF == "" || subtle.ConstantTimeCompare(pending.CSRFHash, HashToken(proof.CSRF)) != 1 {
		s.mu.Unlock()
		return SessionResult{}, ErrChallengeCSRF
	}
	delete(s.pendingLogins, proof.Challenge)
	s.mu.Unlock()
	user, err := s.store.FindUserByID(ctx, pending.UserID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return SessionResult{}, infrastructureError(err)
	}
	if user.Status != "active" || !user.TOTPEnabled {
		return SessionResult{}, ErrUnauthorized
	}
	if len(user.TOTPSecret) == 0 {
		return SessionResult{}, infrastructureError(errors.New("active authenticator is missing"))
	}
	step, err := verify(user, proof.Code)
	if err != nil {
		return SessionResult{}, infrastructureError(err)
	}
	var recoveryHash []byte
	if step == 0 {
		recoveryHash = HashToken(proof.Code)
	}
	return s.issueSession(ctx, sessionAuthentication{User: user, MFA: true, TOTPStep: step, RecoveryHash: recoveryHash})
}

type sessionAuthentication struct {
	User         sqlite.User
	MFA          bool
	TOTPStep     int64
	RecoveryHash []byte
}

func (s *Service) issueSession(ctx context.Context, proof sessionAuthentication) (SessionResult, error) {
	result, session, err := newSessionCredentials(sessionParams{UserID: proof.User.ID, TTL: s.config.SessionAbsolute, MFAVerified: proof.MFA})
	if err != nil {
		return SessionResult{}, infrastructureError(err)
	}
	issue := sqlite.SessionIssue{Session: session, Authenticator: proof.User.TOTPSecret, TOTPStep: proof.TOTPStep, RecoveryHash: proof.RecoveryHash, Idle: s.config.SessionIdle, Limit: maxSessionsPerUser}
	err = s.store.IssueSession(ctx, issue)
	if errors.Is(err, sqlite.ErrSessionAccountChanged) || errors.Is(err, sqlite.ErrRecoveryCodeInvalid) || errors.Is(err, sqlite.ErrTOTPStepUsed) {
		return SessionResult{}, ErrUnauthorized
	}
	if err != nil {
		return SessionResult{}, infrastructureError(err)
	}
	result.User = proof.User
	return result, nil
}

type sessionParams struct {
	UserID      string
	TTL         time.Duration
	MFAVerified bool
}

func newSessionCredentials(params sessionParams) (SessionResult, sqlite.Session, error) {
	token, err := NewToken()
	if err != nil {
		return SessionResult{}, sqlite.Session{}, err
	}
	csrf, err := NewToken()
	if err != nil {
		return SessionResult{}, sqlite.Session{}, err
	}
	now := time.Now().UTC()
	var result SessionResult
	result.Token, result.CSRFToken, result.MFAVerified = token.Value, csrf.Value, params.MFAVerified
	result.SessionID, result.IssuedAt, result.ExpiresAt = uuid.NewString(), now, now.Add(params.TTL)
	return result, sqlite.Session{
		ID: result.SessionID, TokenHash: token.Hash, CSRFHash: csrf.Hash, UserID: params.UserID,
		CreatedAt: now, LastSeenAt: now, ExpiresAt: result.ExpiresAt, MFAVerified: params.MFAVerified,
	}, nil
}

// ValidateRecord checks that a serialized client record is structurally valid.
func (s *Service) ValidateRecord(record []byte) error {
	return s.opaque.ValidateRecord(record)
}

// ValidateSession authenticates a cookie and records activity without extending absolute expiry.
func (s *Service) ValidateSession(ctx context.Context, rawToken string) (sqlite.User, sqlite.Session, error) {
	return s.validateSession(ctx, rawToken, true)
}

// InspectSession validates an existing session without writing or renewing idle time.
func (s *Service) InspectSession(ctx context.Context, rawToken string) (sqlite.User, sqlite.Session, error) {
	return s.validateSession(ctx, rawToken, false)
}

func (s *Service) validateSession(ctx context.Context, rawToken string, touch bool) (sqlite.User, sqlite.Session, error) {
	if rawToken == "" {
		return sqlite.User{}, sqlite.Session{}, ErrUnauthorized
	}
	session, err := s.store.FindSession(ctx, HashToken(rawToken))
	if errors.Is(err, sql.ErrNoRows) {
		return sqlite.User{}, sqlite.Session{}, ErrUnauthorized
	}
	if err != nil {
		return sqlite.User{}, sqlite.Session{}, infrastructureError(err)
	}
	now := time.Now()
	activity := sqlite.SessionActivity{Now: now, Idle: s.config.SessionIdle}
	if !activity.Allows(session) {
		if touch {
			if err := s.store.RevokeExpiredSession(ctx, session, activity); err != nil {
				return sqlite.User{}, sqlite.Session{}, infrastructureError(err)
			}
		}
		return sqlite.User{}, sqlite.Session{}, ErrExpired
	}
	user, err := s.store.FindUserByID(ctx, session.UserID)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return sqlite.User{}, sqlite.Session{}, infrastructureError(err)
	}
	if user.Status != "active" {
		return sqlite.User{}, sqlite.Session{}, ErrUnauthorized
	}
	if !touch {
		return user, session, nil
	}
	if err := s.store.TouchSession(ctx, session.ID, now); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return sqlite.User{}, sqlite.Session{}, ErrUnauthorized
		}
		return sqlite.User{}, sqlite.Session{}, infrastructureError(err)
	}
	return user, session, nil
}

func infrastructureError(err error) error {
	return fmt.Errorf("%w: %w", ErrInfrastructure, err)
}

// ValidateCSRF compares a request header value to a session's stored hash.
func ValidateCSRF(session sqlite.Session, value string) bool {
	return subtle.ConstantTimeCompare(session.CSRFHash, HashToken(value)) == 1
}
