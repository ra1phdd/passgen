-- +goose Up
-- +goose StatementBegin

-- Версия 2: Добавлена поддержка будущих изменений схемы
-- Эта миграция добавляет metadata таблицу для отслеживания версий схемы

CREATE TABLE IF NOT EXISTS schema_metadata (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO schema_metadata (key, value, updated_at)
VALUES ('schema_version', '1', datetime('now'));

-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DROP TABLE IF EXISTS schema_metadata;
-- +goose StatementEnd
