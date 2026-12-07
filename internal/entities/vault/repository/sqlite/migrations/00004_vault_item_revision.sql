-- +goose Up
ALTER TABLE vault_items ADD COLUMN revision TEXT NOT NULL DEFAULT '';
UPDATE vault_items SET revision = lower(hex(randomblob(16)));

CREATE TABLE vault_create_intents (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    item_id TEXT NOT NULL,
    revision TEXT NOT NULL,
    PRIMARY KEY (user_id, item_id)
) WITHOUT ROWID;

-- +goose Down
DROP TABLE vault_create_intents;
ALTER TABLE vault_items DROP COLUMN revision;
