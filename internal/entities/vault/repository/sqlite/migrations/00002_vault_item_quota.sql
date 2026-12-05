-- +goose Up
-- +goose StatementBegin
-- Check before the upsert so a full vault cannot distinguish a new ID from
-- another user's ID. Existing items owned by the caller can still be updated.
CREATE TRIGGER vault_item_quota
BEFORE INSERT ON vault_items
WHEN NOT EXISTS (SELECT 1 FROM vault_items WHERE id = NEW.id AND user_id = NEW.user_id)
 AND (SELECT COUNT(*) FROM vault_items WHERE user_id = NEW.user_id) >= 10000
BEGIN
    SELECT RAISE(ABORT, 'vault_item_quota');
END;
-- +goose StatementEnd

-- +goose Down
DROP TRIGGER vault_item_quota;
