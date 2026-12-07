-- +goose Up
ALTER TABLE sessions ADD COLUMN mfa_verified INTEGER NOT NULL DEFAULT 0 CHECK (mfa_verified IN (0, 1));

CREATE TABLE totp_enrollments (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    enrollment_id TEXT NOT NULL,
    encrypted_secret BLOB NOT NULL,
    backup_hashes BLOB NOT NULL,
    expires_at_ms INTEGER NOT NULL
);

-- +goose Down
DROP TABLE totp_enrollments;
ALTER TABLE sessions DROP COLUMN mfa_verified;
