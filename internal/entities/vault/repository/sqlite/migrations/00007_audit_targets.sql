-- +goose Up
ALTER TABLE audit_events ADD COLUMN target_type TEXT;
ALTER TABLE audit_events ADD COLUMN target_id TEXT;
ALTER TABLE audit_events ADD COLUMN request_id TEXT;

-- +goose Down
ALTER TABLE audit_events DROP COLUMN request_id;
ALTER TABLE audit_events DROP COLUMN target_id;
ALTER TABLE audit_events DROP COLUMN target_type;
