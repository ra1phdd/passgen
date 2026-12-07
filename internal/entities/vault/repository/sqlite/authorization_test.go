package sqlite

import (
	"context"
	"testing"
	"time"
)

// TestVaultAuthorizationIsolation проверяет что пользователи изолированы друг от друга.
func TestVaultAuthorizationIsolation(t *testing.T) {
	t.Parallel()

	repo := newTestRepository(t)
	ctx := context.Background()

	// Создаем двух пользователей
	userA := User{
		ID:            "user-a",
		Username:      "alice",
		Role:          "user",
		Status:        "active",
		OpaqueRecord:  []byte("opaque-a"),
		CredentialID:  []byte("cred-a"),
		VaultEnvelope: nil,
		TOTPSecret:    nil,
		TOTPEnabled:   false,
	}
	userB := User{
		ID:            "user-b",
		Username:      "bob",
		Role:          "user",
		Status:        "active",
		OpaqueRecord:  []byte("opaque-b"),
		CredentialID:  []byte("cred-b"),
		VaultEnvelope: nil,
		TOTPSecret:    nil,
		TOTPEnabled:   false,
	}

	if err := repo.CreateUser(ctx, userA); err != nil {
		t.Fatalf("CreateUser(userA) error = %v", err)
	}
	if err := repo.CreateUser(ctx, userB); err != nil {
		t.Fatalf("CreateUser(userB) error = %v", err)
	}

	// Создаем vault items для каждого пользователя
	itemA1 := Item{ID: "item-a-1", Nonce: []byte("nonce-a-1"), Ciphertext: []byte("cipher-a-1"), Version: 1, Revision: ""}
	itemA2 := Item{ID: "item-a-2", Nonce: []byte("nonce-a-2"), Ciphertext: []byte("cipher-a-2"), Version: 1, Revision: ""}
	itemB1 := Item{ID: "item-b-1", Nonce: []byte("nonce-b-1"), Ciphertext: []byte("cipher-b-1"), Version: 1, Revision: ""}

	if err := repo.Put(ctx, userA.ID, itemA1); err != nil {
		t.Fatalf("Put(userA, itemA1) error = %v", err)
	}
	if err := repo.Put(ctx, userA.ID, itemA2); err != nil {
		t.Fatalf("Put(userA, itemA2) error = %v", err)
	}
	if err := repo.Put(ctx, userB.ID, itemB1); err != nil {
		t.Fatalf("Put(userB, itemB1) error = %v", err)
	}

	// User A видит только свои items
	itemsA, err := repo.List(ctx, userA.ID)
	if err != nil {
		t.Fatalf("List(userA) error = %v", err)
	}
	if len(itemsA) != 2 {
		t.Errorf("List(userA) returned %d items, want 2", len(itemsA))
	}
	for _, item := range itemsA {
		if item.ID != "item-a-1" && item.ID != "item-a-2" {
			t.Errorf("List(userA) returned item %q, want only user A items", item.ID)
		}
	}

	// User B видит только свои items
	itemsB, err := repo.List(ctx, userB.ID)
	if err != nil {
		t.Fatalf("List(userB) error = %v", err)
	}
	if len(itemsB) != 1 {
		t.Errorf("List(userB) returned %d items, want 1", len(itemsB))
	}
	if itemsB[0].ID != "item-b-1" {
		t.Errorf("List(userB) returned item %q, want item-b-1", itemsB[0].ID)
	}

	// User A не может удалить item User B
	if err := repo.Delete(ctx, userA.ID, itemB1.ID); err != nil {
		t.Fatalf("Delete(userA, itemB1) error = %v", err)
	}

	// Проверяем что item B1 все еще существует
	itemsB, err = repo.List(ctx, userB.ID)
	if err != nil {
		t.Fatalf("List(userB) after delete attempt error = %v", err)
	}
	if len(itemsB) != 1 {
		t.Errorf("List(userB) after delete returned %d items, want 1 (not deleted)", len(itemsB))
	}

	// User B может удалить свой item
	if err := repo.Delete(ctx, userB.ID, itemB1.ID); err != nil {
		t.Fatalf("Delete(userB, itemB1) error = %v", err)
	}

	// Проверяем что item B1 удален
	itemsB, err = repo.List(ctx, userB.ID)
	if err != nil {
		t.Fatalf("List(userB) after own delete error = %v", err)
	}
	if len(itemsB) != 0 {
		t.Errorf("List(userB) after own delete returned %d items, want 0", len(itemsB))
	}
}

// TestSessionAuthorizationIsolation проверяет что сессии изолированы по пользователям.
func TestSessionAuthorizationIsolation(t *testing.T) {
	t.Parallel()

	repo := newTestRepository(t)
	ctx := context.Background()

	// Создаем двух пользователей
	userA := User{
		ID:            "user-a",
		Username:      "alice",
		Role:          "user",
		Status:        "active",
		OpaqueRecord:  []byte("opaque-a"),
		CredentialID:  []byte("cred-a"),
		VaultEnvelope: nil,
		TOTPSecret:    nil,
		TOTPEnabled:   false,
	}
	userB := User{
		ID:            "user-b",
		Username:      "bob",
		Role:          "user",
		Status:        "active",
		OpaqueRecord:  []byte("opaque-b"),
		CredentialID:  []byte("cred-b"),
		VaultEnvelope: nil,
		TOTPSecret:    nil,
		TOTPEnabled:   false,
	}

	if err := repo.CreateUser(ctx, userA); err != nil {
		t.Fatalf("CreateUser(userA) error = %v", err)
	}
	if err := repo.CreateUser(ctx, userB); err != nil {
		t.Fatalf("CreateUser(userB) error = %v", err)
	}

	// Создаем сессии для каждого пользователя
	now := time.Now()
	sessionA := Session{
		ID:         "session-a",
		TokenHash:  []byte("token-hash-a"),
		CSRFHash:   []byte("csrf-hash-a"),
		UserID:     userA.ID,
		CreatedAt:  now,
		LastSeenAt: now,
		ExpiresAt:  now.Add(1 * time.Hour),
		MFAVerified: false,
	}
	sessionB := Session{
		ID:         "session-b",
		TokenHash:  []byte("token-hash-b"),
		CSRFHash:   []byte("csrf-hash-b"),
		UserID:     userB.ID,
		CreatedAt:  now,
		LastSeenAt: now,
		ExpiresAt:  now.Add(1 * time.Hour),
		MFAVerified: false,
	}

	if err := repo.CreateSession(ctx, sessionA); err != nil {
		t.Fatalf("CreateSession(sessionA) error = %v", err)
	}
	if err := repo.CreateSession(ctx, sessionB); err != nil {
		t.Fatalf("CreateSession(sessionB) error = %v", err)
	}

	// Получаем сессию A и проверяем что она принадлежит user A
	foundSessionA, err := repo.FindSession(ctx, sessionA.TokenHash)
	if err != nil {
		t.Fatalf("FindSession(sessionA) error = %v", err)
	}
	if foundSessionA.UserID != userA.ID {
		t.Errorf("FindSession(sessionA) userID = %q, want %q", foundSessionA.UserID, userA.ID)
	}

	// Получаем сессию B и проверяем что она принадлежит user B
	foundSessionB, err := repo.FindSession(ctx, sessionB.TokenHash)
	if err != nil {
		t.Fatalf("FindSession(sessionB) error = %v", err)
	}
	if foundSessionB.UserID != userB.ID {
		t.Errorf("FindSession(sessionB) userID = %q, want %q", foundSessionB.UserID, userB.ID)
	}
}

// TestBackupCodeAuthorizationIsolation проверяет что backup codes изолированы по пользователям.
func TestBackupCodeAuthorizationIsolation(t *testing.T) {
	t.Parallel()

	repo := newTestRepository(t)
	ctx := context.Background()

	// Создаем двух пользователей с TOTP
	userA := User{
		ID:            "user-a",
		Username:      "alice",
		Role:          "user",
		Status:        "active",
		OpaqueRecord:  []byte("opaque-a"),
		CredentialID:  []byte("cred-a"),
		VaultEnvelope: nil,
		TOTPSecret:    []byte("secret-a"),
		TOTPEnabled:   true,
	}
	userB := User{
		ID:            "user-b",
		Username:      "bob",
		Role:          "user",
		Status:        "active",
		OpaqueRecord:  []byte("opaque-b"),
		CredentialID:  []byte("cred-b"),
		VaultEnvelope: nil,
		TOTPSecret:    []byte("secret-b"),
		TOTPEnabled:   true,
	}

	if err := repo.CreateUser(ctx, userA); err != nil {
		t.Fatalf("CreateUser(userA) error = %v", err)
	}
	if err := repo.CreateUser(ctx, userB); err != nil {
		t.Fatalf("CreateUser(userB) error = %v", err)
	}

	// Создаем backup codes для обоих пользователей
	codeA := []byte("code-hash-a")
	codeB := []byte("code-hash-b")

	if err := repo.ReplaceBackupCodes(ctx, userA.ID, [][]byte{codeA}); err != nil {
		t.Fatalf("ReplaceBackupCodes(userA) error = %v", err)
	}
	if err := repo.ReplaceBackupCodes(ctx, userB.ID, [][]byte{codeB}); err != nil {
		t.Fatalf("ReplaceBackupCodes(userB) error = %v", err)
	}

	// User A не может использовать код User B
	consumed, err := repo.ConsumeBackupCode(ctx, userA.ID, codeB)
	if err != nil {
		t.Fatalf("ConsumeBackupCode(userA, codeB) error = %v", err)
	}
	if consumed {
		t.Error("ConsumeBackupCode(userA, codeB) returned true, want false (code belongs to userB)")
	}

	// User B может использовать свой код
	consumed, err = repo.ConsumeBackupCode(ctx, userB.ID, codeB)
	if err != nil {
		t.Fatalf("ConsumeBackupCode(userB, codeB) error = %v", err)
	}
	if !consumed {
		t.Error("ConsumeBackupCode(userB, codeB) returned false, want true")
	}

	// User A может использовать свой код
	consumed, err = repo.ConsumeBackupCode(ctx, userA.ID, codeA)
	if err != nil {
		t.Fatalf("ConsumeBackupCode(userA, codeA) error = %v", err)
	}
	if !consumed {
		t.Error("ConsumeBackupCode(userA, codeA) returned false, want true")
	}
}

// TestInvitationAuthorizationIsolation проверяет что admin видит все invitations.
func TestInvitationAuthorizationIsolation(t *testing.T) {
	t.Parallel()

	repo := newTestRepository(t)
	ctx := context.Background()

	// Создаем двух админов
	admin1 := User{
		ID:            "admin-1",
		Username:      "admin1",
		Role:          "admin",
		Status:        "active",
		OpaqueRecord:  []byte("opaque-1"),
		CredentialID:  []byte("cred-1"),
		VaultEnvelope: nil,
		TOTPSecret:    nil,
		TOTPEnabled:   true,
	}
	admin2 := User{
		ID:            "admin-2",
		Username:      "admin2",
		Role:          "admin",
		Status:        "active",
		OpaqueRecord:  []byte("opaque-2"),
		CredentialID:  []byte("cred-2"),
		VaultEnvelope: nil,
		TOTPSecret:    nil,
		TOTPEnabled:   true,
	}

	if err := repo.CreateUser(ctx, admin1); err != nil {
		t.Fatalf("CreateUser(admin1) error = %v", err)
	}
	if err := repo.CreateUser(ctx, admin2); err != nil {
		t.Fatalf("CreateUser(admin2) error = %v", err)
	}

	// Каждый админ создает invitation
	now := time.Now()
	inv1 := Invitation{
		ID:        "inv-1",
		TokenHash: []byte("hash-1"),
		CreatedBy: admin1.ID,
		CreatedAt: now,
		ExpiresAt: now.Add(24 * time.Hour),
	}
	inv2 := Invitation{
		ID:        "inv-2",
		TokenHash: []byte("hash-2"),
		CreatedBy: admin2.ID,
		CreatedAt: now,
		ExpiresAt: now.Add(24 * time.Hour),
	}

	if err := repo.CreateInvitation(ctx, inv1); err != nil {
		t.Fatalf("CreateInvitation(inv1) error = %v", err)
	}
	if err := repo.CreateInvitation(ctx, inv2); err != nil {
		t.Fatalf("CreateInvitation(inv2) error = %v", err)
	}

	// ListInvitations должен возвращать все invitations (для любого админа)
	invitations, err := repo.ListInvitations(ctx)
	if err != nil {
		t.Fatalf("ListInvitations() error = %v", err)
	}

	if len(invitations) != 2 {
		t.Errorf("ListInvitations() returned %d invitations, want 2", len(invitations))
	}

	// Проверяем что есть обе invitations
	foundInv1, foundInv2 := false, false
	for _, inv := range invitations {
		if inv.ID == "inv-1" && inv.CreatedBy == admin1.ID {
			foundInv1 = true
		}
		if inv.ID == "inv-2" && inv.CreatedBy == admin2.ID {
			foundInv2 = true
		}
	}

	if !foundInv1 {
		t.Error("ListInvitations() did not return inv-1")
	}
	if !foundInv2 {
		t.Error("ListInvitations() did not return inv-2")
	}
}
