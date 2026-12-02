from __future__ import annotations

import json
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator

from app.config import DB_PATH, ensure_dirs
from app.db.seed_schemas import DEFAULT_USER_PROFILE, SEED_SCHEMAS

SCHEMA_SQL_PATH = Path(__file__).resolve().parent / "schema.sql"


def new_id(prefix: str = "") -> str:
    uid = uuid.uuid4().hex[:12]
    return f"{prefix}_{uid}" if prefix else uid


def estimate_tokens(text: str) -> int:
    if not text:
        return 0
    return max(1, int(len(text) / 1.5))


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


@contextmanager
def get_conn() -> Iterator[sqlite3.Connection]:
    ensure_dirs()
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    ensure_dirs()
    schema_sql = SCHEMA_SQL_PATH.read_text(encoding="utf-8")
    with get_conn() as conn:
        conn.executescript(schema_sql)
        _run_migrations(conn)
        _seed_initial_data(conn)


def _run_migrations(conn: sqlite3.Connection) -> None:
    """Safe additive migrations for existing Phase 1-3 SQLite databases."""
    node_cols = {
        row["name"]
        for row in conn.execute("PRAGMA table_info(crystallized_nodes)").fetchall()
    }
    if "node_type" not in node_cols:
        conn.execute(
            "ALTER TABLE crystallized_nodes ADD COLUMN node_type TEXT NOT NULL DEFAULT 'decision'"
        )
    if "folder_path" not in node_cols:
        conn.execute(
            "ALTER TABLE crystallized_nodes ADD COLUMN folder_path TEXT NOT NULL DEFAULT ''"
        )
    if "short_keyword" not in node_cols:
        conn.execute(
            "ALTER TABLE crystallized_nodes ADD COLUMN short_keyword TEXT NOT NULL DEFAULT ''"
        )
    if "rich_blocks_json" not in node_cols:
        conn.execute(
            "ALTER TABLE crystallized_nodes ADD COLUMN rich_blocks_json TEXT NOT NULL DEFAULT '[]'"
        )
    if "attachment_ids_json" not in node_cols:
        conn.execute(
            "ALTER TABLE crystallized_nodes ADD COLUMN attachment_ids_json TEXT NOT NULL DEFAULT '[]'"
        )

    stream_cols = {
        row["name"]
        for row in conn.execute("PRAGMA table_info(stream_items)").fetchall()
    }
    if "attachment_ids_json" not in stream_cols:
        conn.execute(
            "ALTER TABLE stream_items ADD COLUMN attachment_ids_json TEXT NOT NULL DEFAULT '[]'"
        )

    folder_cols = {
        row["name"]
        for row in conn.execute("PRAGMA table_info(domain_folders)").fetchall()
    }
    if "parent_id" not in folder_cols:
        conn.execute(
            "ALTER TABLE domain_folders ADD COLUMN parent_id TEXT DEFAULT NULL"
        )

    action_cols = {
        row["name"]
        for row in conn.execute("PRAGMA table_info(action_experiments)").fetchall()
    }
    if "theoretical_basis" not in action_cols:
        conn.execute(
            "ALTER TABLE action_experiments ADD COLUMN theoretical_basis TEXT NOT NULL DEFAULT ''"
        )

    # Multi-tenant user_id additive migration on all business tables
    for table in (
        "stream_items",
        "domain_schemas",
        "crystallized_nodes",
        "action_experiments",
        "audit_logs",
        "profile_signals",
        "architect_proposals",
        "socratic_logs",
        "domain_folders",
    ):
        cols = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}
        if "user_id" not in cols:
            conn.execute(
                f"ALTER TABLE {table} ADD COLUMN user_id TEXT NOT NULL DEFAULT 'usr_default'"
            )

    # Migrate legacy 'default' user_profile row to 'usr_default'
    legacy_prof = conn.execute(
        "SELECT profile_json FROM user_profile WHERE id = 'default'"
    ).fetchone()
    usr_prof = conn.execute(
        "SELECT id FROM user_profile WHERE id = 'usr_default'"
    ).fetchone()
    if legacy_prof and not usr_prof:
        conn.execute(
            "INSERT INTO user_profile (id, profile_json) VALUES ('usr_default', ?)",
            (legacy_prof["profile_json"],),
        )
        conn.execute("DELETE FROM user_profile WHERE id = 'default'")

    # Backfill fixed level-2 '总结卡片' folder under every '核心认知' folder
    core_folders = conn.execute(
        "SELECT id, user_id, domain_slug FROM domain_folders WHERE folder_name = '核心认知' AND parent_id IS NULL"
    ).fetchall()
    for cf in core_folders:
        exists_sum = conn.execute(
            """
            SELECT id FROM domain_folders
            WHERE user_id = ? AND domain_slug = ? AND parent_id = ? AND folder_name = '总结卡片'
            """,
            (cf["user_id"], cf["domain_slug"], cf["id"]),
        ).fetchone()
        if not exists_sum:
            conn.execute(
                """
                INSERT INTO domain_folders (id, user_id, domain_slug, folder_name, parent_id, is_system)
                VALUES (?, ?, ?, '总结卡片', ?, 1)
                """,
                (new_id("fld"), cf["user_id"], cf["domain_slug"], cf["id"]),
            )

    # Backfill empty folder_path / short_keyword
    conn.execute(
        """
        UPDATE crystallized_nodes
        SET folder_path = domain_slug || '/核心认知'
        WHERE folder_path = ''
        """
    )
    conn.execute(
        """
        UPDATE crystallized_nodes
        SET short_keyword = substr(title, 1, 16)
        WHERE short_keyword = ''
        """
    )

    # Migrate legacy node_edges table (composite PK without id/anchor_text/user_id) to rich semantic edges
    edge_cols = {
        row["name"]
        for row in conn.execute("PRAGMA table_info(node_edges)").fetchall()
    }
    if "id" not in edge_cols:
        legacy_edges = conn.execute("SELECT * FROM node_edges").fetchall()
        conn.execute("DROP TABLE node_edges")
        conn.execute(
            """
            CREATE TABLE node_edges (
                id              TEXT PRIMARY KEY,
                user_id         TEXT NOT NULL DEFAULT 'usr_default',
                source_id       TEXT NOT NULL REFERENCES crystallized_nodes(id) ON DELETE CASCADE,
                target_id       TEXT NOT NULL REFERENCES crystallized_nodes(id) ON DELETE CASCADE,
                relation_type   TEXT NOT NULL DEFAULT 'explains',
                anchor_text     TEXT NOT NULL DEFAULT '',
                rationale       TEXT NOT NULL DEFAULT '',
                origin          TEXT NOT NULL DEFAULT 'user',
                created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        for le in legacy_edges:
            src_row = conn.execute(
                "SELECT user_id FROM crystallized_nodes WHERE id = ?", (le["source_id"],)
            ).fetchone()
            tgt_row = conn.execute(
                "SELECT id FROM crystallized_nodes WHERE id = ?", (le["target_id"],)
            ).fetchone()
            if src_row and tgt_row:
                conn.execute(
                    """
                    INSERT INTO node_edges (id, user_id, source_id, target_id, relation_type, anchor_text, rationale, origin, created_at)
                    VALUES (?, ?, ?, ?, ?, '', '', 'ai', COALESCE(?, CURRENT_TIMESTAMP))
                    """,
                    (
                        new_id("edg"),
                        src_row["user_id"],
                        le["source_id"],
                        le["target_id"],
                        le["relation_type"],
                        le["created_at"],
                    ),
                )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_node_edges_user_source ON node_edges(user_id, source_id)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_node_edges_user_target ON node_edges(user_id, target_id)"
    )


def seed_user_defaults(conn: sqlite3.Connection, user_id: str) -> None:
    """Ensure a user has their own starter schemas, profile, and fixed system folders."""
    for s in SEED_SCHEMAS:
        schema_id = s["id"] if user_id == "usr_default" else f"{s['id']}_{user_id}"
        conn.execute(
            """
            INSERT OR IGNORE INTO domain_schemas
            (id, user_id, domain_slug, domain_name, version, mastery_tier, json_schema, rationale, is_active)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                schema_id,
                user_id,
                s["domain_slug"],
                s["domain_name"],
                s["version"],
                s["mastery_tier"],
                json.dumps(s["json_schema"], ensure_ascii=False),
                s["rationale"],
                s["is_active"],
            ),
        )

    existing_profile = conn.execute(
        "SELECT id FROM user_profile WHERE id = ?", (user_id,)
    ).fetchone()
    if not existing_profile:
        conn.execute(
            "INSERT INTO user_profile (id, profile_json) VALUES (?, ?)",
            (user_id, json.dumps(DEFAULT_USER_PROFILE, ensure_ascii=False)),
        )

    for domain_slug, domain_name, domain_desc in (
        ("investing", "个人投资与决策", "仓位纪律、赔率模型与风险边界"),
        ("learning", "教育学习", "费曼类比、心智模型与跨场景迁移"),
    ):
        dom_id = (
            f"dom_{domain_slug}"
            if user_id == "usr_default"
            else f"dom_{domain_slug}_{user_id}"
        )
        conn.execute(
            """
            INSERT OR IGNORE INTO user_domains (id, user_id, slug, name, description, sort_order)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (dom_id, user_id, domain_slug, domain_name, domain_desc, 0 if domain_slug == "investing" else 1),
        )
        fld_id = (
            f"fld_{domain_slug}_core"
            if user_id == "usr_default"
            else f"fld_{domain_slug}_core_{user_id}"
        )
        conn.execute(
            """
            INSERT OR IGNORE INTO domain_folders (id, user_id, domain_slug, folder_name, parent_id, is_system)
            VALUES (?, ?, ?, '核心认知', NULL, 1)
            """,
            (fld_id, user_id, domain_slug),
        )
        sum_fld_id = (
            f"fld_{domain_slug}_summary"
            if user_id == "usr_default"
            else f"fld_{domain_slug}_summary_{user_id}"
        )
        conn.execute(
            """
            INSERT OR IGNORE INTO domain_folders (id, user_id, domain_slug, folder_name, parent_id, is_system)
            VALUES (?, ?, ?, '总结卡片', ?, 1)
            """,
            (sum_fld_id, user_id, domain_slug, fld_id),
        )


def _seed_initial_data(conn: sqlite3.Connection) -> None:
    conn.execute(
        "INSERT OR IGNORE INTO users (id, nickname, role, is_active) VALUES ('usr_default', 'Admin', 'admin', 1)"
    )
    seed_user_defaults(conn, "usr_default")
