-- +goose Up
-- Legacy connections could leave orphaned vault items. Stop before rebuilding the table.
CREATE TEMP TABLE vault_owner_migration_guard (
    ok INTEGER CONSTRAINT "orphaned vault items; see DEPLOYMENT.md" CHECK (ok = 1)
);
INSERT INTO temp.vault_owner_migration_guard
SELECT 0 WHERE EXISTS (
    SELECT 1 FROM vault_items AS item
    WHERE NOT EXISTS (SELECT 1 FROM users WHERE id = item.user_id)
);
DROP TABLE temp.vault_owner_migration_guard;

DROP TRIGGER vault_item_quota;
CREATE TABLE vault_items_by_owner (
    row_id INTEGER PRIMARY KEY,
    id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    nonce BLOB NOT NULL,
    ciphertext BLOB NOT NULL,
    format_version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    revision TEXT NOT NULL DEFAULT '',
    UNIQUE (user_id, id)
);
INSERT INTO vault_items_by_owner (row_id, id, user_id, nonce, ciphertext, format_version, created_at, updated_at, revision)
SELECT rowid, id, user_id, nonce, ciphertext, format_version, created_at, updated_at, revision FROM vault_items;
DROP TABLE vault_items;
ALTER TABLE vault_items_by_owner RENAME TO vault_items;
CREATE INDEX idx_vault_items_user ON vault_items(user_id);
-- +goose StatementBegin
CREATE TRIGGER vault_item_quota
BEFORE INSERT ON vault_items
WHEN NOT EXISTS (SELECT 1 FROM vault_items WHERE id = NEW.id AND user_id = NEW.user_id)
 AND (SELECT COUNT(*) FROM vault_items WHERE user_id = NEW.user_id) >= 10000
BEGIN
    SELECT RAISE(ABORT, 'vault_item_quota');
END;
-- +goose StatementEnd

-- +goose StatementBegin
CREATE TRIGGER vault_item_bytes_insert
BEFORE INSERT ON vault_items
WHEN NOT EXISTS (SELECT 1 FROM vault_items WHERE id = NEW.id AND user_id = NEW.user_id)
 AND (SELECT total(octet_length(nonce) + octet_length(ciphertext)) FROM vault_items WHERE user_id = NEW.user_id)
       + octet_length(NEW.nonce) + octet_length(NEW.ciphertext) > 16777216
BEGIN
    SELECT RAISE(ABORT, 'vault_item_quota');
END;
-- +goose StatementEnd
-- +goose StatementBegin
CREATE TRIGGER vault_item_bytes_update
BEFORE UPDATE OF nonce, ciphertext ON vault_items
WHEN octet_length(NEW.nonce) + octet_length(NEW.ciphertext) > octet_length(OLD.nonce) + octet_length(OLD.ciphertext)
 AND (SELECT total(octet_length(nonce) + octet_length(ciphertext)) FROM vault_items WHERE user_id = OLD.user_id)
       + octet_length(NEW.nonce) + octet_length(NEW.ciphertext) - octet_length(OLD.nonce) - octet_length(OLD.ciphertext) > 16777216
BEGIN
    SELECT RAISE(ABORT, 'vault_item_quota');
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER vault_item_bytes_update;
DROP TRIGGER vault_item_bytes_insert;
DROP TRIGGER vault_item_quota;
CREATE TABLE vault_items_by_id (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    nonce BLOB NOT NULL,
    ciphertext BLOB NOT NULL,
    format_version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    revision TEXT NOT NULL DEFAULT ''
);
-- Abort the transaction rather than drop records if multiple owners now share an ID.
INSERT INTO vault_items_by_id (rowid, id, user_id, nonce, ciphertext, format_version, created_at, updated_at, revision)
SELECT row_id, id, user_id, nonce, ciphertext, format_version, created_at, updated_at, revision FROM vault_items;
DROP TABLE vault_items;
ALTER TABLE vault_items_by_id RENAME TO vault_items;
CREATE INDEX idx_vault_items_user ON vault_items(user_id);
-- +goose StatementBegin
CREATE TRIGGER vault_item_quota
BEFORE INSERT ON vault_items
WHEN NOT EXISTS (SELECT 1 FROM vault_items WHERE id = NEW.id AND user_id = NEW.user_id)
 AND (SELECT COUNT(*) FROM vault_items WHERE user_id = NEW.user_id) >= 10000
BEGIN
    SELECT RAISE(ABORT, 'vault_item_quota');
END;
-- +goose StatementEnd
