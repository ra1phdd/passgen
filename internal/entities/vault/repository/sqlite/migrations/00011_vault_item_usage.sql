-- +goose Up
-- Backfill once. Usage may already exceed either limit; do not reject or rewrite legacy items.
CREATE TABLE vault_item_usage (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    item_count INTEGER NOT NULL CHECK (item_count >= 0),
    encrypted_bytes INTEGER NOT NULL CHECK (encrypted_bytes >= 0)
) WITHOUT ROWID;
INSERT INTO vault_item_usage (user_id, item_count, encrypted_bytes)
SELECT user_id, count(*), sum(octet_length(nonce) + octet_length(ciphertext))
FROM vault_items GROUP BY user_id;

DROP TRIGGER vault_item_quota;
DROP TRIGGER vault_item_bytes_insert;
DROP TRIGGER vault_item_bytes_update;

-- +goose StatementBegin
CREATE TRIGGER vault_item_quota
BEFORE INSERT ON vault_items
WHEN (SELECT item_count FROM vault_item_usage WHERE user_id = NEW.user_id) >= 10000
 AND NOT EXISTS (SELECT 1 FROM vault_items WHERE user_id = NEW.user_id AND id = NEW.id)
BEGIN
    SELECT RAISE(ABORT, 'vault_item_quota');
END;
-- +goose StatementEnd

-- Only charge actual inserts, not ON CONFLICT updates or no-ops.
-- +goose StatementBegin
CREATE TRIGGER vault_item_bytes_insert
AFTER INSERT ON vault_items
BEGIN
    INSERT INTO vault_item_usage (user_id, item_count, encrypted_bytes)
    VALUES (NEW.user_id, 1, octet_length(NEW.nonce) + octet_length(NEW.ciphertext))
    ON CONFLICT(user_id) DO UPDATE SET
        item_count = item_count + 1,
        encrypted_bytes = encrypted_bytes + excluded.encrypted_bytes;

    SELECT RAISE(ABORT, 'vault_item_quota') FROM vault_item_usage
    WHERE user_id = NEW.user_id AND encrypted_bytes > 16777216;
END;
-- +goose StatementEnd

-- An owner move removes one item from the source and adds one to the destination.
-- Within the same owner, only growth is restricted; non-growing edits remain possible.
-- +goose StatementBegin
CREATE TRIGGER vault_item_bytes_update
AFTER UPDATE OF user_id, nonce, ciphertext ON vault_items
WHEN NEW.user_id <> OLD.user_id
 OR octet_length(NEW.nonce) + octet_length(NEW.ciphertext) <> octet_length(OLD.nonce) + octet_length(OLD.ciphertext)
BEGIN
    UPDATE vault_item_usage SET item_count = item_count - 1,
        encrypted_bytes = encrypted_bytes - octet_length(OLD.nonce) - octet_length(OLD.ciphertext)
    WHERE user_id = OLD.user_id;

    INSERT INTO vault_item_usage (user_id, item_count, encrypted_bytes)
    VALUES (NEW.user_id, 1, octet_length(NEW.nonce) + octet_length(NEW.ciphertext))
    ON CONFLICT(user_id) DO UPDATE SET
        item_count = item_count + 1,
        encrypted_bytes = encrypted_bytes + excluded.encrypted_bytes;

    SELECT RAISE(ABORT, 'vault_item_quota') FROM vault_item_usage
    WHERE user_id = NEW.user_id AND (item_count > 10000 OR encrypted_bytes > 16777216)
      AND (NEW.user_id <> OLD.user_id
       OR octet_length(NEW.nonce) + octet_length(NEW.ciphertext) > octet_length(OLD.nonce) + octet_length(OLD.ciphertext));
END;
-- +goose StatementEnd

-- On owner deletion, the usage row itself also cascades and may already be gone.
-- +goose StatementBegin
CREATE TRIGGER vault_item_usage_delete
AFTER DELETE ON vault_items
BEGIN
    UPDATE vault_item_usage SET item_count = item_count - 1,
        encrypted_bytes = encrypted_bytes - octet_length(OLD.nonce) - octet_length(OLD.ciphertext)
    WHERE user_id = OLD.user_id;
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER vault_item_usage_delete;
DROP TRIGGER vault_item_bytes_update;
DROP TRIGGER vault_item_bytes_insert;
DROP TRIGGER vault_item_quota;
DROP TABLE vault_item_usage;

-- Restore the published quota guards without touching stored items.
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
