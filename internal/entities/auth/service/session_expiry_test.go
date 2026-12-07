package service

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

// TestSessionIdleTimeout проверяет что сессия истекает при превышении idle timeout.
func TestSessionIdleTimeout(t *testing.T) {
	t.Parallel()

	repo := newTestRepository(t)
	svc := newTestService(t, repo, Config{
		SessionIdle:     5 * time.Minute,
		SessionAbsolute: 1 * time.Hour,
		SetupTTL:        15 * time.Minute,
		InviteTTL:       24 * time.Hour,
	})

	ctx := context.Background()

	// Создаем пользователя
	user := sqlite.User{
		ID:            "user-1",
		Username:      "testuser",
		Role:          "user",
		Status:        "active",
		OpaqueRecord:  []byte("opaque-record"),
		CredentialID:  []byte("credential"),
		VaultEnvelope: nil,
		TOTPSecret:    nil,
		TOTPEnabled:   false,
	}
	if err := repo.CreateUser(ctx, user); err != nil {
		t.Fatalf("CreateUser() error = %v", err)
	}

	// Создаем сессию
	now := time.Now()
	session := sqlite.Session{
		MFAVerified: false,
		ID:          "session-1",
		TokenHash:   HashToken("token-value"),
		CSRFHash:    HashToken("csrf-value"),
		UserID:      user.ID,
		CreatedAt:   now,
		LastSeenAt:  now.Add(-10 * time.Minute), // 10 минут назад
		ExpiresAt:   now.Add(1 * time.Hour),
	}
	if err := repo.CreateSession(ctx, session); err != nil {
		t.Fatalf("CreateSession() error = %v", err)
	}

	// Проверяем сессию - должна быть истекшей из-за idle timeout
	_, _, err := svc.ValidateSession(ctx, "token-value")
	if err == nil {
		t.Fatal("ValidateSession() expected error for idle timeout, got nil")
	}
	if !errors.Is(err, ErrExpired) {
		t.Errorf("ValidateSession() error = %v, want ErrExpired", err)
	}

	// Проверяем что сессия была отозвана в базе
	sessions, err := repo.ListSessions(ctx)
	if err != nil {
		t.Fatalf("ListSessions() error = %v", err)
	}
	if len(sessions) != 0 {
		t.Errorf("ListSessions() returned %d sessions, want 0 (revoked)", len(sessions))
	}
}

// TestSessionAbsoluteTimeout проверяет что сессия истекает при превышении absolute timeout.
func TestSessionAbsoluteTimeout(t *testing.T) {
	t.Parallel()

	repo := newTestRepository(t)
	svc := newTestService(t, repo, Config{
		SessionIdle:     15 * time.Minute,
		SessionAbsolute: 1 * time.Hour,
		SetupTTL:        15 * time.Minute,
		InviteTTL:       24 * time.Hour,
	})

	ctx := context.Background()

	// Создаем пользователя
	user := sqlite.User{
		ID:            "user-1",
		Username:      "testuser",
		Role:          "user",
		Status:        "active",
		OpaqueRecord:  []byte("opaque-record"),
		CredentialID:  []byte("credential"),
		VaultEnvelope: nil,
		TOTPSecret:    nil,
		TOTPEnabled:   false,
	}
	if err := repo.CreateUser(ctx, user); err != nil {
		t.Fatalf("CreateUser() error = %v", err)
	}

	// Создаем сессию с истекшим absolute timeout
	now := time.Now()
	session := sqlite.Session{
		MFAVerified: false,
		ID:          "session-1",
		TokenHash:   HashToken("token-value"),
		CSRFHash:    HashToken("csrf-value"),
		UserID:      user.ID,
		CreatedAt:   now.Add(-2 * time.Hour),
		LastSeenAt:  now.Add(-5 * time.Minute), // В пределах idle timeout
		ExpiresAt:   now.Add(-1 * time.Hour),   // Истек час назад
	}
	if err := repo.CreateSession(ctx, session); err != nil {
		t.Fatalf("CreateSession() error = %v", err)
	}

	// Проверяем сессию - должна быть истекшей из-за absolute timeout
	_, _, err := svc.ValidateSession(ctx, "token-value")
	if err == nil {
		t.Fatal("ValidateSession() expected error for absolute timeout, got nil")
	}
	if !errors.Is(err, ErrExpired) {
		t.Errorf("ValidateSession() error = %v, want ErrExpired", err)
	}
}

// TestSessionValidWithinTimeouts проверяет что валидная сессия проходит проверку.
func TestSessionValidWithinTimeouts(t *testing.T) {
	t.Parallel()

	repo := newTestRepository(t)
	svc := newTestService(t, repo, Config{
		SessionIdle:     15 * time.Minute,
		SessionAbsolute: 1 * time.Hour,
		SetupTTL:        15 * time.Minute,
		InviteTTL:       24 * time.Hour,
	})

	ctx := context.Background()

	// Создаем пользователя
	user := sqlite.User{
		ID:            "user-1",
		Username:      "testuser",
		Role:          "user",
		Status:        "active",
		OpaqueRecord:  []byte("opaque-record"),
		CredentialID:  []byte("credential"),
		VaultEnvelope: []byte("envelope"),
		TOTPSecret:    nil,
		TOTPEnabled:   false,
	}
	if err := repo.CreateUser(ctx, user); err != nil {
		t.Fatalf("CreateUser() error = %v", err)
	}

	// Создаем валидную сессию
	now := time.Now()
	session := sqlite.Session{
		MFAVerified: false,
		ID:          "session-1",
		TokenHash:   HashToken("token-value"),
		CSRFHash:    HashToken("csrf-value"),
		UserID:      user.ID,
		CreatedAt:   now.Add(-10 * time.Minute),
		LastSeenAt:  now.Add(-2 * time.Minute), // В пределах idle timeout
		ExpiresAt:   now.Add(50 * time.Minute), // В пределах absolute timeout
	}
	if err := repo.CreateSession(ctx, session); err != nil {
		t.Fatalf("CreateSession() error = %v", err)
	}

	// Проверяем сессию - должна быть валидной
	validatedUser, validatedSession, err := svc.ValidateSession(ctx, "token-value")
	if err != nil {
		t.Fatalf("ValidateSession() error = %v, want nil", err)
	}

	if validatedUser.ID != user.ID {
		t.Errorf("ValidateSession() user.ID = %q, want %q", validatedUser.ID, user.ID)
	}
	if validatedSession.ID != session.ID {
		t.Errorf("ValidateSession() session.ID = %q, want %q", validatedSession.ID, session.ID)
	}

	// Проверяем что LastSeenAt был обновлен
	updatedSession, err := repo.FindSession(ctx, session.TokenHash)
	if err != nil {
		t.Fatalf("FindSession() error = %v", err)
	}
	if !updatedSession.LastSeenAt.After(session.LastSeenAt) {
		t.Error("ValidateSession() did not update LastSeenAt")
	}
}

// TestSessionRevokedUserBlocked проверяет что заблокированный пользователь не может использовать сессию.
func TestSessionRevokedUserBlocked(t *testing.T) {
	t.Parallel()

	repo := newTestRepository(t)
	svc := newTestService(t, repo, Config{
		SessionIdle:     15 * time.Minute,
		SessionAbsolute: 1 * time.Hour,
		SetupTTL:        15 * time.Minute,
		InviteTTL:       24 * time.Hour,
	})

	ctx := context.Background()

	// Создаем пользователя
	user := sqlite.User{
		ID:            "user-1",
		Username:      "testuser",
		Role:          "user",
		Status:        "active",
		OpaqueRecord:  []byte("opaque-record"),
		CredentialID:  []byte("credential"),
		VaultEnvelope: nil,
		TOTPSecret:    nil,
		TOTPEnabled:   false,
	}
	if err := repo.CreateUser(ctx, user); err != nil {
		t.Fatalf("CreateUser() error = %v", err)
	}

	// Создаем валидную сессию
	now := time.Now()
	session := sqlite.Session{
		MFAVerified: false,
		ID:          "session-1",
		TokenHash:   HashToken("token-value"),
		CSRFHash:    HashToken("csrf-value"),
		UserID:      user.ID,
		CreatedAt:   now,
		LastSeenAt:  now,
		ExpiresAt:   now.Add(1 * time.Hour),
	}
	if err := repo.CreateSession(ctx, session); err != nil {
		t.Fatalf("CreateSession() error = %v", err)
	}

	// Блокируем пользователя
	if err := repo.SetUserStatus(ctx, user.ID, "blocked"); err != nil {
		t.Fatalf("SetUserStatus() error = %v", err)
	}

	// Проверяем сессию - должна быть отклонена
	_, _, err := svc.ValidateSession(ctx, "token-value")
	if err == nil {
		t.Fatal("ValidateSession() expected error for blocked user, got nil")
	}
	if !errors.Is(err, ErrUnauthorized) {
		t.Errorf("ValidateSession() error = %v, want ErrUnauthorized", err)
	}
}
