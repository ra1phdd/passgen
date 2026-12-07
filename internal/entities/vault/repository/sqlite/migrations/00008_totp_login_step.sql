-- +goose Up
CREATE TABLE totp_login_steps (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    last_step INTEGER NOT NULL CHECK (last_step > 0)
);

-- +goose Down
DROP TABLE totp_login_steps;
