package service

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"regexp"
	"testing"
	"time"

	"github.com/ra1phdd/logger"
)

func TestEnsureBootstrapLogsTokenWithoutPersistingIt(t *testing.T) {
	t.Parallel()
	repo := newTestRepository(t)
	var output bytes.Buffer
	service := newTestService(t, repo, Config{SessionIdle: time.Minute, SessionAbsolute: time.Hour, SetupTTL: time.Minute, InviteTTL: time.Hour})
	service.log = logger.New(logger.WithJSONOutput(&output))

	if err := service.EnsureBootstrap(context.Background()); err != nil {
		t.Fatalf("EnsureBootstrap() error = %v", err)
	}

	if !bytes.Contains(output.Bytes(), []byte("one-time setup token generated")) {
		t.Fatal("expected the bootstrap event to be logged")
	}
	match := regexp.MustCompile(`setup_token[^A-Za-z0-9_-]+([A-Za-z0-9_-]{43})`).FindSubmatch(output.Bytes())
	if len(match) != 2 {
		t.Fatal("bootstrap log did not contain the one-time setup token")
	}
	if _, _, err := repo.GetSetupToken(context.Background()); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("setup token should remain in memory, database lookup error = %v", err)
	}
}
