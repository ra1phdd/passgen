package service

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/ra1phdd/passgen/internal/core/security"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
	"github.com/skip2/go-qrcode"
)

const (
	totpEnrollmentTTL = 10 * time.Minute
	totpBackupCount   = 10
)

// ErrInvalidTOTPCode means the enrollment code did not verify.
var ErrInvalidTOTPCode = errors.New("invalid TOTP code")

// EnrollmentStore persists the pending attempt and its atomic activation.
type EnrollmentStore interface {
	SaveTOTPEnrollment(ctx context.Context, pending sqlite.TOTPEnrollment) error
	FindTOTPEnrollmentSecret(ctx context.Context, key sqlite.TOTPEnrollmentKey) ([]byte, error)
	ActivateTOTPEnrollment(ctx context.Context, key sqlite.TOTPEnrollmentKey, issue sqlite.SessionIssue) error
}

// TOTPEnrollment manages the pending-to-verified transition for an authenticated account.
type TOTPEnrollment struct {
	store  EnrollmentStore
	crypto *security.TOTPService
	policy EnrollmentSessionPolicy
}

// EnrollmentSessionPolicy contains the idle and absolute timeouts for the replacement session.
type EnrollmentSessionPolicy struct {
	Idle     time.Duration
	Absolute time.Duration
}

// NewTOTPEnrollment constructs the use case with the existing TOTP encryption and session policy.
func NewTOTPEnrollment(store EnrollmentStore, crypto *security.TOTPService, policy EnrollmentSessionPolicy) *TOTPEnrollment {
	return &TOTPEnrollment{store: store, crypto: crypto, policy: policy}
}

// TOTPSetup is the one-time material the browser needs to display an enrollment attempt.
type TOTPSetup struct {
	ID          string   `json:"enrollment_id"`
	Secret      string   `json:"secret"`
	URI         string   `json:"uri"`
	QRData      string   `json:"qr_data"`
	BackupCodes []string `json:"backup_codes"`
}

// Start prepares a pending attempt without modifying active authentication credentials.
func (s *TOTPEnrollment) Start(ctx context.Context, user sqlite.User, sessionID string) (TOTPSetup, error) {
	if user.TOTPEnabled {
		return TOTPSetup{}, sqlite.ErrTOTPEnrollmentChanged
	}
	secret, uri, err := s.crypto.Generate(user.Username)
	if err != nil {
		return TOTPSetup{}, err
	}
	sealed, err := s.crypto.Seal(secret, user.ID)
	if err != nil {
		return TOTPSetup{}, fmt.Errorf("encrypt pending TOTP: %w", err)
	}
	qr, err := qrcode.Encode(uri, qrcode.Medium, 240)
	if err != nil {
		return TOTPSetup{}, fmt.Errorf("encode TOTP QR: %w", err)
	}
	codes, hashes := make([]string, totpBackupCount), make([][]byte, totpBackupCount)
	for i := range codes {
		code, err := NewToken()
		if err != nil {
			return TOTPSetup{}, fmt.Errorf("generate recovery code: %w", err)
		}
		codes[i], hashes[i] = code.Value, code.Hash
	}
	key := sqlite.TOTPEnrollmentKey{UserID: user.ID, SessionID: sessionID, ID: uuid.NewString()}
	if err := s.store.SaveTOTPEnrollment(ctx, sqlite.TOTPEnrollment{Key: key, EncryptedSecret: sealed, BackupHashes: hashes, ExpiresAt: time.Now().Add(totpEnrollmentTTL)}); err != nil {
		return TOTPSetup{}, err
	}
	return TOTPSetup{ID: key.ID, Secret: secret, URI: uri, QRData: "data:image/png;base64," + base64.StdEncoding.EncodeToString(qr), BackupCodes: codes}, nil
}

// Confirm verifies the exact displayed attempt and creates a replacement MFA-proven session.
func (s *TOTPEnrollment) Confirm(ctx context.Context, key sqlite.TOTPEnrollmentKey, code string) (SessionResult, error) {
	sealed, err := s.store.FindTOTPEnrollmentSecret(ctx, key)
	if err != nil {
		return SessionResult{}, err
	}
	secret, err := s.crypto.Open(sealed, key.UserID)
	if err != nil {
		return SessionResult{}, fmt.Errorf("decrypt pending TOTP: %w", err)
	}
	if !s.crypto.Verify(secret, code) {
		return SessionResult{}, ErrInvalidTOTPCode
	}
	result, session, err := newSessionCredentials(sessionParams{UserID: key.UserID, TTL: s.policy.Absolute, MFAVerified: true})
	if err != nil {
		return SessionResult{}, err
	}
	issue := sqlite.SessionIssue{Session: session, Authenticator: sealed, TOTPStep: 0, RecoveryHash: nil, Idle: s.policy.Idle, Limit: maxSessionsPerUser}
	if err := s.store.ActivateTOTPEnrollment(ctx, key, issue); err != nil {
		return SessionResult{}, err
	}
	return result, nil
}
