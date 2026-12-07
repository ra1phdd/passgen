package service

import (
	"context"
	"testing"
	"time"

	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

// TestSetupTokenOneShot проверяет что setup token можно использовать только один раз.
func TestSetupTokenOneShot(t *testing.T) {
	t.Parallel()

	repo := newTestRepository(t)
	ctx := context.Background()

	token := []byte("setup-token")
	tokenHash := HashToken(string(token))
	expiresAt := time.Now().Add(15 * time.Minute)

	// Устанавливаем setup token
	if err := repo.SetSetupToken(ctx, tokenHash, expiresAt); err != nil {
		t.Fatalf("SetSetupToken() error = %v", err)
	}

	// Первое использование - должно пройти
	if err := repo.ConsumeSetupToken(ctx, tokenHash, time.Now()); err != nil {
		t.Fatalf("ConsumeSetupToken() first use error = %v", err)
	}

	// Второе использование - должно провалиться
	err := repo.ConsumeSetupToken(ctx, tokenHash, time.Now())
	if err == nil {
		t.Fatal("ConsumeSetupToken() second use expected error, got nil")
	}
}

// TestSetupTokenExpiration проверяет что истекший setup token нельзя использовать.
func TestSetupTokenExpiration(t *testing.T) {
	t.Parallel()

	repo := newTestRepository(t)
	ctx := context.Background()

	token := []byte("setup-token")
	tokenHash := HashToken(string(token))
	expiresAt := time.Now().Add(-1 * time.Hour) // Истек час назад

	// Устанавливаем истекший setup token
	if err := repo.SetSetupToken(ctx, tokenHash, expiresAt); err != nil {
		t.Fatalf("SetSetupToken() error = %v", err)
	}

	// Попытка использовать - должна провалиться
	err := repo.ConsumeSetupToken(ctx, tokenHash, time.Now())
	if err == nil {
		t.Fatal("ConsumeSetupToken() expected error for expired token, got nil")
	}
}

// TestInvitationTokenOneShot проверяет что invitation token можно использовать только один раз.
func TestInvitationTokenOneShot(t *testing.T) {
	t.Parallel()

	repo := newTestRepository(t)
	ctx := context.Background()

	// Создаем admin пользователя
	admin := sqlite.User{
		ID:            "admin-1",
		Username:      "admin",
		Role:          "admin",
		Status:        "active",
		OpaqueRecord:  []byte("opaque"),
		CredentialID:  []byte("cred"),
		VaultEnvelope: []byte("envelope"),
		TOTPSecret:    []byte("totp-secret"),
		TOTPEnabled:   true,
	}
	if err := repo.CreateUser(ctx, admin); err != nil {
		t.Fatalf("CreateUser() error = %v", err)
	}

	token := []byte("invite-token")
	tokenHash := HashToken(string(token))

	invitation := sqlite.Invitation{
		ID:        "inv-1",
		TokenHash: tokenHash,
		CreatedBy: admin.ID,
		CreatedAt: time.Now(),
		ExpiresAt: time.Now().Add(24 * time.Hour),
	}

	if err := repo.CreateInvitation(ctx, invitation); err != nil {
		t.Fatalf("CreateInvitation() error = %v", err)
	}

	// Первое использование - должно пройти
	if err := repo.ConsumeInvitation(ctx, tokenHash, time.Now()); err != nil {
		t.Fatalf("ConsumeInvitation() first use error = %v", err)
	}

	// Второе использование - должно провалиться
	err := repo.ConsumeInvitation(ctx, tokenHash, time.Now())
	if err == nil {
		t.Fatal("ConsumeInvitation() second use expected error, got nil")
	}
}

// TestInvitationTokenExpiration проверяет что истекший invitation token нельзя использовать.
func TestInvitationTokenExpiration(t *testing.T) {
	t.Parallel()

	repo := newTestRepository(t)
	ctx := context.Background()

	// Создаем admin пользователя
	admin := sqlite.User{
		ID:            "admin-1",
		Username:      "admin",
		Role:          "admin",
		Status:        "active",
		OpaqueRecord:  []byte("opaque"),
		CredentialID:  []byte("cred"),
		VaultEnvelope: []byte("envelope"),
		TOTPSecret:    []byte("totp-secret"),
		TOTPEnabled:   true,
	}
	if err := repo.CreateUser(ctx, admin); err != nil {
		t.Fatalf("CreateUser() error = %v", err)
	}

	token := []byte("invite-token")
	tokenHash := HashToken(string(token))

	invitation := sqlite.Invitation{
		ID:        "inv-1",
		TokenHash: tokenHash,
		CreatedBy: admin.ID,
		CreatedAt: time.Now().Add(-25 * time.Hour),
		ExpiresAt: time.Now().Add(-1 * time.Hour), // Истек час назад
	}

	if err := repo.CreateInvitation(ctx, invitation); err != nil {
		t.Fatalf("CreateInvitation() error = %v", err)
	}

	// Попытка использовать - должна провалиться
	err := repo.ConsumeInvitation(ctx, tokenHash, time.Now())
	if err == nil {
		t.Fatal("ConsumeInvitation() expected error for expired token, got nil")
	}
}

// TestBackupCodeOneShot проверяет что backup code можно использовать только один раз.
func TestBackupCodeOneShot(t *testing.T) {
	t.Parallel()

	repo := newTestRepository(t)
	ctx := context.Background()

	// Создаем пользователя
	user := sqlite.User{
		ID:            "user-1",
		Username:      "testuser",
		Role:          "user",
		Status:        "active",
		OpaqueRecord:  []byte("opaque"),
		CredentialID:  []byte("cred"),
		VaultEnvelope: []byte("envelope"),
		TOTPSecret:    []byte("totp-secret"),
		TOTPEnabled:   true,
	}
	if err := repo.CreateUser(ctx, user); err != nil {
		t.Fatalf("CreateUser() error = %v", err)
	}

	code := []byte("backup-code")
	codeHash := HashToken(string(code))

	// Создаем backup codes
	if err := repo.ReplaceBackupCodes(ctx, user.ID, [][]byte{codeHash}); err != nil {
		t.Fatalf("ReplaceBackupCodes() error = %v", err)
	}

	// Первое использование - должно пройти
	consumed, err := repo.ConsumeBackupCode(ctx, user.ID, codeHash)
	if err != nil {
		t.Fatalf("ConsumeBackupCode() first use error = %v", err)
	}
	if !consumed {
		t.Fatal("ConsumeBackupCode() first use returned false, want true")
	}

	// Второе использование - должно вернуть false
	consumed, err = repo.ConsumeBackupCode(ctx, user.ID, codeHash)
	if err != nil {
		t.Fatalf("ConsumeBackupCode() second use error = %v", err)
	}
	if consumed {
		t.Fatal("ConsumeBackupCode() second use returned true, want false")
	}
}

// TestInvitationRevocation проверяет что отозванный invitation нельзя использовать.
func TestInvitationRevocation(t *testing.T) {
	t.Parallel()

	repo := newTestRepository(t)
	ctx := context.Background()

	// Создаем admin пользователя
	admin := sqlite.User{
		ID:            "admin-1",
		Username:      "admin",
		Role:          "admin",
		Status:        "active",
		OpaqueRecord:  []byte("opaque"),
		CredentialID:  []byte("cred"),
		VaultEnvelope: []byte("envelope"),
		TOTPSecret:    []byte("totp-secret"),
		TOTPEnabled:   true,
	}
	if err := repo.CreateUser(ctx, admin); err != nil {
		t.Fatalf("CreateUser() error = %v", err)
	}

	token := []byte("invite-token")
	tokenHash := HashToken(string(token))

	invitation := sqlite.Invitation{
		ID:        "inv-1",
		TokenHash: tokenHash,
		CreatedBy: admin.ID,
		CreatedAt: time.Now(),
		ExpiresAt: time.Now().Add(24 * time.Hour),
	}

	if err := repo.CreateInvitation(ctx, invitation); err != nil {
		t.Fatalf("CreateInvitation() error = %v", err)
	}

	// Отзываем invitation
	if err := repo.RevokeInvitation(ctx, invitation.ID); err != nil {
		t.Fatalf("RevokeInvitation() error = %v", err)
	}

	// Попытка использовать - должна провалиться
	err := repo.ConsumeInvitation(ctx, tokenHash, time.Now())
	if err == nil {
		t.Fatal("ConsumeInvitation() expected error for revoked invitation, got nil")
	}
}

// TestPendingRegistrationExpiration проверяет что pending registration истекает.
func TestPendingRegistrationExpiration(t *testing.T) {
	t.Parallel()

	repo := newTestRepository(t)
	svc := newTestService(t, repo, Config{
		SessionIdle:     15 * time.Minute,
		SessionAbsolute: 1 * time.Hour,
		SetupTTL:        15 * time.Minute,
		InviteTTL:       24 * time.Hour,
	})

	now := time.Now()
	transactionID := "tx-1"

	// Добавляем pending registration с коротким TTL
	svc.pendingRegistrations[transactionID] = pendingRegistration{
		ID:           transactionID,
		Username:     "testuser",
		CredentialID: []byte("cred"),
		SetupToken:   "token",
		InviteToken:  "token",
		Setup:        false,
		ExpiresAt:    now.Add(1 * time.Second),
	}

	// Проверяем что запись существует
	if _, ok := svc.pendingRegistrations[transactionID]; !ok {
		t.Fatal("pending registration not found")
	}

	svc.cleanupExpiredPending(now.Add(time.Second - time.Nanosecond))
	if _, ok := svc.pendingRegistrations[transactionID]; !ok {
		t.Fatal("pending registration was cleaned up before expiration")
	}
	svc.cleanupExpiredPending(now.Add(time.Second))

	// Проверяем что запись удалена
	if _, ok := svc.pendingRegistrations[transactionID]; ok {
		t.Fatal("pending registration was not cleaned up after expiration")
	}
}
