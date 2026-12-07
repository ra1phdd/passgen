-- +goose Up
CREATE INDEX idx_invitations_admin_page ON invitations(rtrim(created_at, 'Z') DESC, id DESC);
CREATE INDEX idx_sessions_admin_page ON sessions(rtrim(created_at, 'Z') DESC, id DESC) WHERE revoked_at IS NULL;

-- +goose Down
DROP INDEX idx_sessions_admin_page;
DROP INDEX idx_invitations_admin_page;
