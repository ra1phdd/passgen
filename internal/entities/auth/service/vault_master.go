package service

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"time"

	"github.com/google/uuid"
	appopaque "github.com/ra1phdd/passgen/internal/core/opaque"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

const (
	vaultMasterWindow   = time.Minute
	vaultMasterGrantTTL = 30 * time.Second
	vaultMasterAttempts = 5
	vaultMasterCapacity = 1024
)

// ErrVaultMasterRateLimit indicates the account or process reached its admission limit.
var ErrVaultMasterRateLimit = errors.New("vault import proof rate limit exceeded")

// ErrVaultMasterMFA indicates the current session must already have satisfied MFA.
var ErrVaultMasterMFA = errors.New("vault import proof requires an MFA-verified session")

// VaultMasterProof contains the transaction ID and the final OPAQUE message.
type VaultMasterProof struct {
	Transaction string
	Message     []byte
}

// VaultMasterConfirmation returns the account envelope and a one-time import grant.
type VaultMasterConfirmation struct {
	UserID   string
	Envelope []byte
	Grant    string
}

type vaultMasterAttempt struct {
	windowUntil time.Time
	attempts    int
	expiresAt   time.Time
	timer       *time.Timer
	transaction string
	sessionID   string
	record      [sha256.Size]byte
	output      *appopaque.LoginState
	grantHash   []byte
	grantUntil  time.Time
}

// StartVaultMasterProof begins an authenticated exchange for this account only.
func (s *Service) StartVaultMasterProof(ctx context.Context, message []byte) (string, []byte, error) {
	user, session, err := vaultMasterIdentity(ctx)
	if err != nil {
		return "", nil, err
	}
	now := time.Now()
	transaction := uuid.NewString()
	userID := user.ID
	s.mu.Lock()
	attempt, ok := s.vaultMasterAttempts[userID]
	if !ok && len(s.vaultMasterAttempts) >= vaultMasterCapacity {
		s.mu.Unlock()
		return "", nil, ErrVaultMasterRateLimit
	}
	if !now.Before(attempt.windowUntil) {
		attempt.windowUntil, attempt.attempts = now.Add(vaultMasterWindow), 0
	}
	if attempt.attempts >= vaultMasterAttempts {
		s.mu.Unlock()
		return "", nil, ErrVaultMasterRateLimit
	}
	if attempt.timer != nil {
		attempt.timer.Stop()
	}
	attempt.attempts++
	attempt.transaction, attempt.sessionID = transaction, session.ID
	attempt.record, attempt.expiresAt = sha256.Sum256(user.OpaqueRecord), now.Add(vaultMasterWindow)
	attempt.output, attempt.grantHash, attempt.grantUntil = nil, nil, time.Time{}
	attempt.timer = time.AfterFunc(time.Until(attempt.expiresAt), func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.vaultMasterAttempts[userID].transaction == transaction {
			delete(s.vaultMasterAttempts, userID)
		}
	})
	s.vaultMasterAttempts[userID] = attempt
	s.mu.Unlock()

	response, state, err := s.opaque.LoginStart(message, user.OpaqueRecord, user.CredentialID, []byte(user.Username))
	if err != nil {
		return "", nil, ErrUnauthorized
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	attempt = s.vaultMasterAttempts[userID]
	if attempt.transaction != transaction || !time.Now().Before(attempt.expiresAt) {
		return "", nil, ErrExpired
	}
	attempt.output = state
	s.vaultMasterAttempts[userID] = attempt
	return transaction, response, nil
}

// FinishVaultMasterProof consumes its exchange and issues a grant for this session only.
func (s *Service) FinishVaultMasterProof(ctx context.Context, proof VaultMasterProof) (VaultMasterConfirmation, error) {
	user, session, err := vaultMasterIdentity(ctx)
	if err != nil {
		return VaultMasterConfirmation{}, err
	}
	s.mu.Lock()
	attempt := s.vaultMasterAttempts[user.ID]
	if attempt.transaction != proof.Transaction || !attempt.matches(user, session) || attempt.output == nil {
		s.mu.Unlock()
		return VaultMasterConfirmation{}, ErrUnauthorized
	}
	state := attempt.output
	attempt.output = nil
	s.vaultMasterAttempts[user.ID] = attempt
	s.mu.Unlock()

	if err := s.opaque.LoginFinish(proof.Message, state); err != nil {
		return VaultMasterConfirmation{}, ErrUnauthorized
	}
	grant, err := NewToken()
	if err != nil {
		return VaultMasterConfirmation{}, infrastructureError(err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	attempt = s.vaultMasterAttempts[user.ID]
	if attempt.transaction != proof.Transaction || !time.Now().Before(attempt.expiresAt) {
		return VaultMasterConfirmation{}, ErrExpired
	}
	attempt.grantHash, attempt.grantUntil = grant.Hash, time.Now().Add(vaultMasterGrantTTL)
	s.vaultMasterAttempts[user.ID] = attempt
	return VaultMasterConfirmation{UserID: user.ID, Envelope: user.VaultEnvelope, Grant: grant.Value}, nil
}

// ConsumeVaultImportGrant admits exactly one import request after fresh password proof.
func (s *Service) ConsumeVaultImportGrant(ctx context.Context, rawGrant string) error {
	user, session, err := vaultMasterIdentity(ctx)
	if err != nil {
		return err
	}
	if len(rawGrant) != 43 { // 32 random bytes, encoded as raw base64url.
		return ErrUnauthorized
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	attempt := s.vaultMasterAttempts[user.ID]
	if !attempt.matches(user, session) || !time.Now().Before(attempt.grantUntil) || subtle.ConstantTimeCompare(attempt.grantHash, HashToken(rawGrant)) != 1 {
		return ErrUnauthorized
	}
	attempt.grantHash, attempt.grantUntil = nil, time.Time{}
	s.vaultMasterAttempts[user.ID] = attempt
	return nil
}

func vaultMasterIdentity(ctx context.Context) (sqlite.User, sqlite.Session, error) {
	user, session, ok := VerifiedSessionFromContext(ctx)
	if !ok || user.ID == "" || user.Status != "active" || session.ID == "" || session.UserID != user.ID {
		return sqlite.User{}, sqlite.Session{}, ErrUnauthorized
	}
	if user.TOTPEnabled && !session.MFAVerified {
		return sqlite.User{}, sqlite.Session{}, ErrVaultMasterMFA
	}
	return user, session, nil
}

func (a vaultMasterAttempt) matches(user sqlite.User, session sqlite.Session) bool {
	return a.sessionID == session.ID && a.record == sha256.Sum256(user.OpaqueRecord) && time.Now().Before(a.expiresAt)
}
