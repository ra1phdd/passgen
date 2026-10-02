package service

import (
	"testing"

	"github.com/ra1phdd/logger"
	"github.com/ra1phdd/passgen/internal/core/opaque"
	"github.com/ra1phdd/passgen/internal/entities/vault/repository/sqlite"
)

// newTestRepository создает in-memory SQLite репозиторий для тестов.
func newTestRepository(t *testing.T) *sqlite.Repository {
	t.Helper()
	repo, err := sqlite.Open(":memory:")
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	t.Cleanup(func() { _ = repo.Close() })
	return repo
}

// newTestService создает сервис с тестовым OPAQUE сервером.
func newTestService(t *testing.T, repo *sqlite.Repository, cfg Config) *Service {
	t.Helper()

	// Создаем test OPAQUE server
	opaqueServer, err := opaque.New("")
	if err != nil {
		t.Fatalf("opaque.New() error = %v", err)
	}

	log := logger.New(logger.WithoutFile())

	return New(repo, opaqueServer, cfg, log)
}
