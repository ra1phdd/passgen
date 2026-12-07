"""Preview one offline Passgen SQLite retention batch (Python 3 standard library)."""

import argparse
from contextlib import closing
from datetime import date, datetime, timezone
import json
from pathlib import Path
import re
import sqlite3


# Current UTC RFC3339Nano and legacy SQLite datetime('now') only. Parse the
# calendar date and clock as well: an unknown or damaged timestamp stays put.
UTC_TIMESTAMP = re.compile(
    r"([0-9]{4}-[0-9]{2}-[0-9]{2})(?:T([0-9]{2}:[0-9]{2}:[0-9]{2})(?:\.[0-9]{1,9})?Z"
    r"| ([0-9]{2}:[0-9]{2}:[0-9]{2}))"
)
SOURCES = {
    "sessions": ("sessions", "coalesce(revoked_at, expires_at)"),
    "audit": ("audit_events", "timestamp"),
}


def utc_day(value):
    match = UTC_TIMESTAMP.fullmatch(value) if isinstance(value, str) else None
    if match is None:
        return None
    day, utc_clock, sqlite_clock = match.groups()
    try:
        return datetime.fromisoformat(f"{day}T{utc_clock or sqlite_clock}").date().isoformat()
    except ValueError:
        return None


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path, help="absolute path to an existing, migrated Passgen database")
    parser.add_argument("scope", choices=SOURCES)
    parser.add_argument("--before", required=True, help="exclusive UTC calendar date (YYYY-MM-DD)")
    parser.add_argument("--limit", type=int, default=100, help="rows per batch (1–1000; default: 100)")
    parser.add_argument("--apply", action="store_true", help="delete one batch; use only with the service stopped and backed up")
    args = parser.parse_args()
    try:
        cutoff = date.fromisoformat(args.before)
    except ValueError:
        parser.error("--before must be a UTC date in YYYY-MM-DD format")
    if cutoff.isoformat() != args.before or cutoff > datetime.now(timezone.utc).date():
        parser.error("--before must be a UTC date in YYYY-MM-DD format, not a future date")
    if not 1 <= args.limit <= 1000:
        parser.error("--limit must be between 1 and 1000")
    if not args.database.is_absolute() or not args.database.is_file():
        parser.error("database must be an absolute path to an existing file")
    return parser, args


def run_batch(args):
    table, timestamp = SOURCES[args.scope]
    path = args.database.resolve(strict=True).as_uri()
    query = f"SELECT id FROM {table} WHERE passgen_utc_day({timestamp}) < ? ORDER BY id LIMIT ?"
    mode = "rw" if args.apply else "ro"
    with closing(sqlite3.connect(f"{path}?mode={mode}", uri=True, timeout=2)) as db, db:
        db.execute("PRAGMA foreign_keys = ON")
        db.create_function("passgen_utc_day", 1, utc_day, deterministic=True)
        if args.apply:
            db.execute("BEGIN IMMEDIATE")
        migrated = db.execute(
            "SELECT is_applied FROM goose_db_version WHERE version_id = 9 ORDER BY id DESC LIMIT 1"
        ).fetchone()
        if migrated != (1,):
            raise sqlite3.OperationalError("expected a Passgen database with migration 00009 applied")
        candidates = db.execute(query, (args.before, args.limit)).fetchall()
        deleted = 0
        if args.apply and candidates:
            deleted = db.executemany(f"DELETE FROM {table} WHERE id = ?", candidates).rowcount
            if deleted != len(candidates):
                raise sqlite3.OperationalError("batch count changed; rolling back")
        return {"scope": args.scope, "before": args.before, "candidates": len(candidates), "deleted": deleted}


def main():
    parser, args = parse_args()
    try:
        result = run_batch(args)
    except (OSError, sqlite3.Error) as error:
        parser.exit(1, f"retention batch failed: {error}\n")
    print(json.dumps(result))


if __name__ == "__main__":
    main()
