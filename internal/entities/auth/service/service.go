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

var (
	ErrUnauthorized = errors.New("unauthorized")
	ErrExpired      = errors.New("session or token expired")
	ErrUnavailable  = errors.New("account unavailable")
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
	ExpiresAt time.Time
}

// SessionResult contains raw values used once to establish browser cookies.
type SessionResult struct {
	Token     string
	CSRFToken string
	User      sqlite.User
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
	setupToken           string
	setupTokenExpiresAt  time.Time
	setupInProgress      bool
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
		setupToken:           "",
		setupTokenExpiresAt:  time.Time{},
		setupInProgress:      false,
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
	}
	canonicalUsername, err := NormalizeUsername(username)
	if err != nil {
		return "", nil, err
	}
	if _, err := s.store.FindUserByUsername(ctx, canonicalUsername); err == nil {
		return "", nil, errors.New("username is already taken")
	} else if !errors.Is(err, sql.ErrNoRows) {
		return "", nil, err
	}
	credentialID, err := NewToken()
	if err != nil {
		return "", nil, err
	}
	registrationRequest, err := s.opaque.RegistrationResponse(request, []byte(credentialID.Value))
	if err != nil {
		return "", nil, err
	}
	id := uuid.NewString()
	expiresIn := s.config.SetupTTL
	if !setup {
		expiresIn = s.config.InviteTTL
	}
	s.mu.Lock()
	s.cleanupExpiredPendingLocked(time.Now())
	expiresAt := time.Now().Add(expiresIn)
	s.pendingRegistrations[id] = pendingRegistration{ID: id, Username: canonicalUsername, CredentialID: []byte(credentialID.Value), SetupToken: token, InviteToken: token, Setup: setup, ExpiresAt: expiresAt}
	s.mu.Unlock()
	s.scheduleRegistrationExpiry(id, expiresAt)
	return id, registrationRequest, nil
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
	if !setup {
		if err := s.store.ConsumeInvitation(ctx, HashToken(token), time.Now()); err != nil {
			return SessionResult{}, ErrUnauthorized
		}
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
			return SessionResult{}, err
		}
		// Once an account exists, setup is over even if a session cannot be issued.
		s.mu.Lock()
		s.clearSetupTokenLocked()
		s.mu.Unlock()
		if !created {
			return SessionResult{}, ErrUnauthorized
		}
	} else if err := s.store.CreateUser(ctx, user); err != nil {
		return SessionResult{}, err
	}
	return s.createSession(ctx, sqlite.User{ID: userID, Username: pending.Username, Role: role, Status: "active", OpaqueRecord: nil, CredentialID: nil, VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false})
}

// StartLogin returns a transaction ID and serialized KE2.
func (s *Service) StartLogin(ctx context.Context, username string, ke1 []byte) (string, []byte, error) {
	canonicalUsername, err := NormalizeUsername(username)
	if err != nil {
		return "", nil, ErrUnauthorized
	}
	user, err := s.store.FindUserByUsername(ctx, canonicalUsername)
	if err != nil || user.Status != "active" {
		return "", nil, ErrUnauthorized
	}
	ke2, output, err := s.opaque.LoginStart(ke1, user.OpaqueRecord, user.CredentialID, []byte(user.Username))
	if err != nil {
		return "", nil, ErrUnauthorized
	}
	id := uuid.NewString()
	s.mu.Lock()
	s.cleanupExpiredPendingLocked(time.Now())
	expiresAt := time.Now().Add(5 * time.Minute)
	s.pendingLogins[id] = pendingLogin{ID: id, UserID: user.ID, Output: output, TOTP: false, ExpiresAt: expiresAt}
	s.mu.Unlock()
	s.scheduleLoginExpiry(id, expiresAt)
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
	user, err := s.store.FindUserByID(ctx, pending.UserID)
	if err != nil || user.Status != "active" {
		return "", SessionResult{}, false, ErrUnavailable
	}
	if user.TOTPEnabled {
		challenge, err := NewToken()
		if err != nil {
			return "", SessionResult{}, false, err
		}
		s.mu.Lock()
		s.cleanupExpiredPendingLocked(time.Now())
		expiresAt := time.Now().Add(5 * time.Minute)
		s.pendingLogins[challenge.Value] = pendingLogin{ID: challenge.Value, UserID: user.ID, Output: nil, TOTP: true, ExpiresAt: expiresAt}
		s.mu.Unlock()
		s.scheduleLoginExpiry(challenge.Value, expiresAt)
		var empty SessionResult
		return challenge.Value, empty, true, nil
	}
	session, err := s.createSession(ctx, user)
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

func (s *Service) scheduleRegistrationExpiry(id string, expiresAt time.Time) {
	time.AfterFunc(time.Until(expiresAt), func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		pending, ok := s.pendingRegistrations[id]
		if ok && pending.ExpiresAt.Equal(expiresAt) {
			delete(s.pendingRegistrations, id)
		}
	})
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

// FinishTOTP verifies a pending login challenge and creates the session.
func (s *Service) FinishTOTP(ctx context.Context, challenge, code string, verify func(context.Context, sqlite.User, string) bool) (SessionResult, error) {
	s.mu.Lock()
	pending, ok := s.pendingLogins[challenge]
	delete(s.pendingLogins, challenge)
	s.mu.Unlock()
	if !ok || !pending.TOTP || time.Now().After(pending.ExpiresAt) || !verifyForUser(ctx, s.store, pending.UserID, code, verify) {
		return SessionResult{}, ErrUnauthorized
	}
	user, err := s.store.FindUserByID(ctx, pending.UserID)
	if err != nil || user.Status != "active" {
		return SessionResult{}, ErrUnauthorized
	}
	return s.createSession(ctx, user)
}

func verifyForUser(ctx context.Context, store *sqlite.Repository, userID, code string, verify func(context.Context, sqlite.User, string) bool) bool {
	user, err := store.FindUserByID(ctx, userID)
	if err != nil || len(user.TOTPSecret) == 0 {
		return false
	}
	return verify(ctx, user, code)
}

func (s *Service) createSession(ctx context.Context, user sqlite.User) (SessionResult, error) {
	// Serialize the session-count check with insertion so concurrent logins cannot
	// bypass the per-user session limit within one process.
	s.mu.Lock()
	defer s.mu.Unlock()

	// Check existing session count and enforce limit
	type sessionLister interface {
		ListSessions(ctx context.Context) ([]sqlite.Session, error)
	}

	if lister, ok := any(s.store).(sessionLister); ok {
		sessions, err := lister.ListSessions(ctx)
		if err == nil {
			userSessionCount := 0
			var oldestSessionID string
			oldestCreatedAt := time.Now()

			for _, sess := range sessions {
				if sess.UserID == user.ID {
					userSessionCount++
					if sess.CreatedAt.Before(oldestCreatedAt) {
						oldestCreatedAt = sess.CreatedAt
						oldestSessionID = sess.ID
					}
				}
			}

			// If at limit, revoke oldest session
			if userSessionCount >= maxSessionsPerUser && oldestSessionID != "" {
				_ = s.store.RevokeSession(ctx, oldestSessionID)
			}
		}
	}

	token, err := NewToken()
	if err != nil {
		return SessionResult{}, err
	}
	csrf, err := NewToken()
	if err != nil {
		return SessionResult{}, err
	}
	now := time.Now().UTC()
	if err := s.store.CreateSession(ctx, sqlite.Session{ID: uuid.NewString(), TokenHash: token.Hash, CSRFHash: csrf.Hash, UserID: user.ID, CreatedAt: now, LastSeenAt: now, ExpiresAt: now.Add(s.config.SessionAbsolute)}); err != nil {
		return SessionResult{}, err
	}
	return SessionResult{Token: token.Value, CSRFToken: csrf.Value, User: user}, nil
}

// ValidateRecord checks that a serialized client record is structurally valid.
func (s *Service) ValidateRecord(record []byte) error {
	return s.opaque.ValidateRecord(record)
}

// ValidateSession authenticates a raw cookie and enforces idle/absolute timeouts.
// The idle timeout is reset on each request (via TouchSession), but the absolute
// timeout is NOT extended. A session always expires after SessionAbsolute duration,
// regardless of activity. This prevents indefinite session lifetime.
func (s *Service) ValidateSession(ctx context.Context, rawToken string) (sqlite.User, sqlite.Session, error) {
	session, err := s.store.FindSession(ctx, HashToken(rawToken))
	if err != nil {
		return sqlite.User{}, sqlite.Session{}, ErrUnauthorized
	}
	now := time.Now()
	if now.After(session.ExpiresAt) || now.Sub(session.LastSeenAt) > s.config.SessionIdle {
		_ = s.store.RevokeSession(ctx, session.ID)
		return sqlite.User{}, sqlite.Session{}, ErrExpired
	}
	user, err := s.store.FindUserByID(ctx, session.UserID)
	if err != nil || user.Status != "active" {
		return sqlite.User{}, sqlite.Session{}, ErrUnauthorized
	}
	if err := s.store.TouchSession(ctx, session.ID, now); err != nil {
		return sqlite.User{}, sqlite.Session{}, err
	}
	return user, session, nil
}

// ValidateCSRF compares a request header value to a session's stored hash.
func ValidateCSRF(session sqlite.Session, value string) bool {
	return subtle.ConstantTimeCompare(session.CSRFHash, HashToken(value)) == 1
}
