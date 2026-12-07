package sqlite

import (
	"context"
	"testing"
	"time"
)

// TestUserDeletionCascadesVaultItems проверяет что при удалении пользователя удаляются все его vault items.
func TestUserDeletionCascadesVaultItems(t *testing.T) {
	t.Parallel()

	repo := newTestRepository(t)
	ctx := context.Background()

	// Создаем пользователя
	user := User{
		ID:            "user-1",
		Username:      "testuser",
		Role:          "user",
		Status:        "active",
		OpaqueRecord:  []byte("opaque"),
		CredentialID:  []byte("cred"),
		VaultEnvelope: nil,
		TOTPSecret:    nil,
		TOTPEnabled:   false,
	}
	if err := repo.CreateUser(ctx, user); err != nil {
		t.Fatalf("CreateUser() error = %v", err)
	}

	// Создаем несколько vault items
	item1 := Item{ID: "item-1", Nonce: []byte("nonce-1"), Ciphertext: []byte("cipher-1"), Version: 1, Revision: ""}
	item2 := Item{ID: "item-2", Nonce: []byte("nonce-2"), Ciphertext: []byte("cipher-2"), Version: 1, Revision: ""}
	item3 := Item{ID: "item-3", Nonce: []byte("nonce-3"), Ciphertext: []byte("cipher-3"), Version: 1, Revision: ""}

	if err := repo.Put(ctx, user.ID, item1); err != nil {
		t.Fatalf("Put(item1) error = %v", err)
	}
	if err := repo.Put(ctx, user.ID, item2); err != nil {
		t.Fatalf("Put(item2) error = %v", err)
	}
	if err := repo.Put(ctx, user.ID, item3); err != nil {
		t.Fatalf("Put(item3) error = %v", err)
	}

	// Проверяем что items существуют
	items, err := repo.List(ctx, user.ID)
	if err != nil {
		t.Fatalf("List() error = %v", err)
	}
	if len(items) != 3 {
		t.Fatalf("List() returned %d items, want 3", len(items))
	}

	// Удаляем пользователя
	if err := repo.DeleteUser(ctx, user.ID); err != nil {
		t.Fatalf("DeleteUser() error = %v", err)
	}

	// Проверяем что все vault items удалены
	items, err = repo.List(ctx, user.ID)
	if err != nil {
		t.Fatalf("List() after delete error = %v", err)
	}
	if len(items) != 0 {
		t.Errorf("List() after delete returned %d items, want 0 (cascaded)", len(items))
	}
}

// TestUserDeletionCascadesSessions проверяет что при удалении пользователя удаляются все его сессии.
func TestUserDeletionCascadesSessions(t *testing.T) {
	t.Parallel()

	repo := newTestRepository(t)
	ctx := context.Background()

	// Создаем пользователя
	user := User{
		ID:            "user-1",
		Username:      "testuser",
		Role:          "user",
		Status:        "active",
		OpaqueRecord:  []byte("opaque"),
		CredentialID:  []byte("cred"),
		VaultEnvelope: nil,
		TOTPSecret:    nil,
		TOTPEnabled:   false,
	}
	if err := repo.CreateUser(ctx, user); err != nil {
		t.Fatalf("CreateUser() error = %v", err)
	}

	// Создаем несколько сессий
	now := time.Now()
	session1 := Session{
		ID:         "session-1",
		TokenHash:  []byte("hash-1"),
		CSRFHash:   []byte("csrf-1"),
		UserID:     user.ID,
		CreatedAt:  now,
		LastSeenAt: now,
		ExpiresAt:  now.Add(1 * time.Hour),
		MFAVerified: false,
	}
	session2 := Session{
		ID:         "session-2",
		TokenHash:  []byte("hash-2"),
		CSRFHash:   []byte("csrf-2"),
		UserID:     user.ID,
		CreatedAt:  now,
		LastSeenAt: now,
		ExpiresAt:  now.Add(1 * time.Hour),
		MFAVerified: false,
	}

	if err := repo.CreateSession(ctx, session1); err != nil {
		t.Fatalf("CreateSession(session1) error = %v", err)
	}
	if err := repo.CreateSession(ctx, session2); err != nil {
		t.Fatalf("CreateSession(session2) error = %v", err)
	}

	// Проверяем что сессии существуют
	sessions, err := repo.ListSessions(ctx)
	if err != nil {
		t.Fatalf("ListSessions() error = %v", err)
	}
	userSessions := 0
	for _, s := range sessions {
		if s.UserID == user.ID {
			userSessions++
		}
	}
	if userSessions != 2 {
		t.Fatalf("ListSessions() found %d user sessions, want 2", userSessions)
	}

	// Удаляем пользователя
	if err := repo.DeleteUser(ctx, user.ID); err != nil {
		t.Fatalf("DeleteUser() error = %v", err)
	}

	// Проверяем что все сессии удалены
	sessions, err = repo.ListSessions(ctx)
	if err != nil {
		t.Fatalf("ListSessions() after delete error = %v", err)
	}
	userSessions = 0
	for _, s := range sessions {
		if s.UserID == user.ID {
			userSessions++
		}
	}
	if userSessions != 0 {
		t.Errorf("ListSessions() after delete found %d user sessions, want 0 (cascaded)", userSessions)
	}
}

// TestUserDeletionCascadesBackupCodes проверяет что при удалении пользователя удаляются его backup codes.
func TestUserDeletionCascadesBackupCodes(t *testing.T) {
	t.Parallel()

	repo := newTestRepository(t)
	ctx := context.Background()

	// Создаем пользователя с TOTP
	user := User{
		ID:            "user-1",
		Username:      "testuser",
		Role:          "user",
		Status:        "active",
		OpaqueRecord:  []byte("opaque"),
		CredentialID:  []byte("cred"),
		VaultEnvelope: nil,
		TOTPSecret:    []byte("secret"),
		TOTPEnabled:   true,
	}
	if err := repo.CreateUser(ctx, user); err != nil {
		t.Fatalf("CreateUser() error = %v", err)
	}

	// Создаем backup codes
	codes := [][]byte{
		[]byte("code-hash-1"),
		[]byte("code-hash-2"),
		[]byte("code-hash-3"),
	}
	if err := repo.ReplaceBackupCodes(ctx, user.ID, codes); err != nil {
		t.Fatalf("ReplaceBackupCodes() error = %v", err)
	}

	// Проверяем что коды существуют
	var count int
	if err := repo.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM backup_codes WHERE user_id = ?`, user.ID).Scan(&count); err != nil {
		t.Fatalf("Query backup_codes error = %v", err)
	}
	if count != 3 {
		t.Fatalf("backup_codes count = %d, want 3", count)
	}

	// Удаляем пользователя
	if err := repo.DeleteUser(ctx, user.ID); err != nil {
		t.Fatalf("DeleteUser() error = %v", err)
	}

	// Проверяем что все backup codes удалены
	if err := repo.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM backup_codes WHERE user_id = ?`, user.ID).Scan(&count); err != nil {
		t.Fatalf("Query backup_codes after delete error = %v", err)
	}
	if count != 0 {
		t.Errorf("backup_codes count after delete = %d, want 0 (cascaded)", count)
	}
}

// TestUserDeletionCascadesInvitations проверяет что при удалении админа удаляются его invitations.
func TestUserDeletionCascadesInvitations(t *testing.T) {
	t.Parallel()

	repo := newTestRepository(t)
	ctx := context.Background()

	// Создаем админа
	admin := User{
		ID:            "admin-1",
		Username:      "admin",
		Role:          "admin",
		Status:        "active",
		OpaqueRecord:  []byte("opaque"),
		CredentialID:  []byte("cred"),
		VaultEnvelope: nil,
		TOTPSecret:    nil,
		TOTPEnabled:   true,
	}
	if err := repo.CreateUser(ctx, admin); err != nil {
		t.Fatalf("CreateUser() error = %v", err)
	}

	// Создаем invitations
	now := time.Now()
	inv1 := Invitation{
		ID:        "inv-1",
		TokenHash: []byte("hash-1"),
		CreatedBy: admin.ID,
		CreatedAt: now,
		ExpiresAt: now.Add(24 * time.Hour),
	}
	inv2 := Invitation{
		ID:        "inv-2",
		TokenHash: []byte("hash-2"),
		CreatedBy: admin.ID,
		CreatedAt: now,
		ExpiresAt: now.Add(24 * time.Hour),
	}

	if err := repo.CreateInvitation(ctx, inv1); err != nil {
		t.Fatalf("CreateInvitation(inv1) error = %v", err)
	}
	if err := repo.CreateInvitation(ctx, inv2); err != nil {
		t.Fatalf("CreateInvitation(inv2) error = %v", err)
	}

	// Проверяем что invitations существуют
	invitations, err := repo.ListInvitations(ctx)
	if err != nil {
		t.Fatalf("ListInvitations() error = %v", err)
	}
	adminInvitations := 0
	for _, inv := range invitations {
		if inv.CreatedBy == admin.ID {
			adminInvitations++
		}
	}
	if adminInvitations != 2 {
		t.Fatalf("ListInvitations() found %d admin invitations, want 2", adminInvitations)
	}

	// Удаляем админа
	if err := repo.DeleteUser(ctx, admin.ID); err != nil {
		t.Fatalf("DeleteUser() error = %v", err)
	}

	// Проверяем что все invitations удалены
	invitations, err = repo.ListInvitations(ctx)
	if err != nil {
		t.Fatalf("ListInvitations() after delete error = %v", err)
	}
	adminInvitations = 0
	for _, inv := range invitations {
		if inv.CreatedBy == admin.ID {
			adminInvitations++
		}
	}
	if adminInvitations != 0 {
		t.Errorf("ListInvitations() after delete found %d admin invitations, want 0 (cascaded)", adminInvitations)
	}
}

// TestUserDeletionMakesUsernameReusable проверяет что username становится доступным после удаления.
func TestUserDeletionMakesUsernameReusable(t *testing.T) {
	t.Parallel()

	repo := newTestRepository(t)
	ctx := context.Background()

	username := "testuser"

	// Создаем первого пользователя
	user1 := User{
		ID:            "user-1",
		Username:      username,
		Role:          "user",
		Status:        "active",
		OpaqueRecord:  []byte("opaque-1"),
		CredentialID:  []byte("cred-1"),
		VaultEnvelope: nil,
		TOTPSecret:    nil,
		TOTPEnabled:   false,
	}
	if err := repo.CreateUser(ctx, user1); err != nil {
		t.Fatalf("CreateUser(user1) error = %v", err)
	}

	// Попытка создать второго пользователя с тем же username - должна провалиться
	user2 := User{
		ID:            "user-2",
		Username:      username,
		Role:          "user",
		Status:        "active",
		OpaqueRecord:  []byte("opaque-2"),
		CredentialID:  []byte("cred-2"),
		VaultEnvelope: nil,
		TOTPSecret:    nil,
		TOTPEnabled:   false,
	}
	err := repo.CreateUser(ctx, user2)
	if err == nil {
		t.Fatal("CreateUser(user2) with duplicate username expected error, got nil")
	}

	// Удаляем первого пользователя
	if err := repo.DeleteUser(ctx, user1.ID); err != nil {
		t.Fatalf("DeleteUser(user1) error = %v", err)
	}

	// Теперь можем создать пользователя с тем же username
	user3 := User{
		ID:            "user-3",
		Username:      username,
		Role:          "user",
		Status:        "active",
		OpaqueRecord:  []byte("opaque-3"),
		CredentialID:  []byte("cred-3"),
		VaultEnvelope: nil,
		TOTPSecret:    nil,
		TOTPEnabled:   false,
	}
	if err := repo.CreateUser(ctx, user3); err != nil {
		t.Fatalf("CreateUser(user3) after delete error = %v, want nil (username reusable)", err)
	}

	// Проверяем что новый пользователь создан
	foundUser, err := repo.FindUserByUsername(ctx, username)
	if err != nil {
		t.Fatalf("FindUserByUsername() error = %v", err)
	}
	if foundUser.ID != user3.ID {
		t.Errorf("FindUserByUsername() returned user.ID = %q, want %q", foundUser.ID, user3.ID)
	}
}

// TestMultipleUsersDeletionIsolation проверяет что удаление одного пользователя не влияет на других.
func TestMultipleUsersDeletionIsolation(t *testing.T) {
	t.Parallel()

	repo := newTestRepository(t)
	ctx := context.Background()

	// Создаем трех пользователей
	users := []User{
		{ID: "user-1", Username: "alice", Role: "user", Status: "active", OpaqueRecord: []byte("opaque-1"), CredentialID: []byte("cred-1"), VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false},
		{ID: "user-2", Username: "bob", Role: "user", Status: "active", OpaqueRecord: []byte("opaque-2"), CredentialID: []byte("cred-2"), VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false},
		{ID: "user-3", Username: "charlie", Role: "user", Status: "active", OpaqueRecord: []byte("opaque-3"), CredentialID: []byte("cred-3"), VaultEnvelope: nil, TOTPSecret: nil, TOTPEnabled: false},
	}

	for _, user := range users {
		if err := repo.CreateUser(ctx, user); err != nil {
			t.Fatalf("CreateUser(%s) error = %v", user.Username, err)
		}
	}

	// Каждый пользователь создает vault item
	for i, user := range users {
		item := Item{
			ID:         user.ID + "-item",
			Nonce:      []byte("nonce-" + user.ID),
			Ciphertext: []byte("cipher-" + user.ID),
			Version:    1,
			Revision:   "",
		}
		if err := repo.Put(ctx, user.ID, item); err != nil {
			t.Fatalf("Put(%s) error = %v", user.Username, err)
		}

		// Проверяем что item создан
		items, err := repo.List(ctx, user.ID)
		if err != nil || len(items) != 1 {
			t.Fatalf("List(%s) after put: items=%d, error=%v", user.Username, len(items), err)
		}

		_ = i
	}

	// Удаляем среднего пользователя (bob)
	if err := repo.DeleteUser(ctx, users[1].ID); err != nil {
		t.Fatalf("DeleteUser(bob) error = %v", err)
	}

	// Проверяем что alice и charlie остались нетронутыми
	for _, user := range []User{users[0], users[2]} {
		// Пользователь существует
		foundUser, err := repo.FindUserByUsername(ctx, user.Username)
		if err != nil {
			t.Errorf("FindUserByUsername(%s) error = %v, want nil", user.Username, err)
		}
		if foundUser.ID != user.ID {
			t.Errorf("FindUserByUsername(%s) returned wrong user", user.Username)
		}

		// Vault items существуют
		items, err := repo.List(ctx, user.ID)
		if err != nil {
			t.Errorf("List(%s) error = %v", user.Username, err)
		}
		if len(items) != 1 {
			t.Errorf("List(%s) returned %d items, want 1", user.Username, len(items))
		}
	}

	// Проверяем что bob удален
	_, err := repo.FindUserByUsername(ctx, users[1].Username)
	if err == nil {
		t.Error("FindUserByUsername(bob) expected error, got nil (should be deleted)")
	}

	// Проверяем что vault items bob'а удалены
	items, err := repo.List(ctx, users[1].ID)
	if err != nil {
		t.Fatalf("List(bob) error = %v", err)
	}
	if len(items) != 0 {
		t.Errorf("List(bob) returned %d items, want 0 (cascaded)", len(items))
	}
}
