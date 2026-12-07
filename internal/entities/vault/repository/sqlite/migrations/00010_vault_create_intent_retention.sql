-- +goose Up
CREATE TABLE vault_create_intents_expiring (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_id TEXT NOT NULL,
    revision TEXT NOT NULL,
    -- Browser recovery is valid for 15 minutes; leave a minute for in-flight requests.
    expires_at INTEGER NOT NULL DEFAULT (unixepoch() + 960),
    PRIMARY KEY (user_id, item_id)
) WITHOUT ROWID;
-- Old tombstones have no timestamp; grant all legacy receipts the full window at upgrade.
INSERT INTO vault_create_intents_expiring (user_id, item_id, revision)
SELECT user_id, item_id, revision FROM vault_create_intents;
DROP TABLE vault_create_intents;
ALTER TABLE vault_create_intents_expiring RENAME TO vault_create_intents;
CREATE INDEX idx_vault_create_intents_owner_expiry ON vault_create_intents(user_id, expires_at);

-- +goose StatementBegin
CREATE TRIGGER vault_create_intent_quota
BEFORE INSERT ON vault_create_intents
WHEN NOT EXISTS (SELECT 1 FROM vault_create_intents WHERE user_id = NEW.user_id AND item_id = NEW.item_id)
 AND EXISTS (SELECT 1 FROM vault_create_intents WHERE user_id = NEW.user_id LIMIT 1 OFFSET 9999)
BEGIN
    SELECT RAISE(ABORT, 'vault_item_quota');
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER vault_create_intent_quota;
DROP INDEX idx_vault_create_intents_owner_expiry;
ALTER TABLE vault_create_intents DROP COLUMN expires_at;
