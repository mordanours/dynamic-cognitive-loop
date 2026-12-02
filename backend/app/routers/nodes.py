from __future__ import annotations

import json
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.agents.distiller import distill_stream_item
from app.agents.linker import (
    VALID_RELATION_TYPES,
    discover_domain_links,
    find_valid_anchor,
    upsert_node_edge,
)
from app.agents.summarizer import generate_folder_summary_card
from app.db.database import get_conn, new_id
from app.db.md_mirror import delete_node_markdown, export_node_markdown
from app.services.auth import get_current_user
from app.services.llm_client import LLMConfigError

router = APIRouter(prefix="/api/nodes", tags=["nodes"])


class DistillRequest(BaseModel):
    stream_id: str
    domain_slug: str | None = None


class SummarizeFolderRequest(BaseModel):
    domain_slug: str
    folder_path: str | None = None


class DiscoverLinksRequest(BaseModel):
    domain_slug: str
    folder_path: str | None = None


class CreateEdgeRequest(BaseModel):
    source_id: str = Field(..., min_length=2, max_length=64)
    target_id: str = Field(..., min_length=2, max_length=64)
    relation_type: str = Field("explains", max_length=32)
    anchor_text: str = Field("", max_length=120)
    rationale: str = Field("", max_length=240)


class UpdateEdgeRequest(BaseModel):
    target_id: str | None = Field(None, min_length=2, max_length=64)
    relation_type: str | None = Field(None, max_length=32)
    anchor_text: str | None = Field(None, max_length=120)
    rationale: str | None = Field(None, max_length=240)


class CreateFolderRequest(BaseModel):
    domain_slug: str
    folder_name: str = Field(..., min_length=1, max_length=32)
    parent_id: str | None = None


class RenameFolderRequest(BaseModel):
    domain_slug: str
    folder_id: str | None = None
    old_name: str = Field(..., min_length=1, max_length=32)
    new_name: str = Field(..., min_length=1, max_length=32)


class MoveNodeFolderRequest(BaseModel):
    folder_name: str = Field(..., min_length=1, max_length=80)


class RichBlockInput(BaseModel):
    title: str = Field("", max_length=120)
    markdown: str = Field("", max_length=50000)


class CreateNodeRequest(BaseModel):
    domain_slug: str = Field(..., min_length=1, max_length=64)
    node_type: Literal["knowledge", "decision", "summary"] = "decision"
    folder_path: str | None = Field(None, max_length=120)
    short_keyword: str = Field("", max_length=64)
    title: str = Field(..., min_length=1, max_length=200)
    atomic_claim: str = Field(..., min_length=1, max_length=5000)
    payload: dict[str, Any] = Field(default_factory=dict)
    rich_blocks: list[RichBlockInput] = Field(default_factory=list)
    confidence: float = Field(0.8, ge=0.0, le=1.0)
    conversion_weight: float = Field(0.5, ge=0.0, le=1.0)


class UpdateNodeRequest(BaseModel):
    node_type: Literal["knowledge", "decision", "summary"] | None = None
    folder_path: str | None = Field(None, max_length=120)
    short_keyword: str | None = Field(None, max_length=64)
    title: str | None = Field(None, min_length=1, max_length=200)
    atomic_claim: str | None = Field(None, min_length=1, max_length=5000)
    payload: dict[str, Any] | None = None
    rich_blocks: list[RichBlockInput] | None = None
    confidence: float | None = Field(None, ge=0.0, le=1.0)
    conversion_weight: float | None = Field(None, ge=0.0, le=1.0)


def _normalize_folder_path(domain_slug: str, raw_folder_path: str | None) -> str:
    raw = (raw_folder_path or "").strip().strip("/")
    if raw.startswith(f"{domain_slug}/"):
        raw = raw[len(domain_slug) + 1 :]
    elif raw == domain_slug:
        raw = ""
    parts = [p.strip().replace("/", "_") for p in raw.split("/") if p.strip()][:2]
    if not parts:
        parts = ["核心认知"]
    return f"{domain_slug}/{'/'.join(parts)}"


def _serialize_node_row(conn: Any, row: Any, user_id: str) -> dict[str, Any]:
    d = dict(row)
    try:
        d["payload"] = json.loads(d["payload_json"])
    except Exception:
        d["payload"] = {}
    try:
        d["rich_blocks"] = json.loads(d.get("rich_blocks_json") or "[]")
    except Exception:
        d["rich_blocks"] = []
    try:
        att_ids = json.loads(d.get("attachment_ids_json") or "[]")
    except Exception:
        att_ids = []
    if att_ids:
        placeholders = ",".join("?" for _ in att_ids)
        frows = conn.execute(
            f"SELECT id, filename, content_type, is_image FROM uploaded_files WHERE id IN ({placeholders}) AND user_id = ?",
            (*att_ids, user_id),
        ).fetchall()
        d["attachments"] = [dict(fr) for fr in frows]
    else:
        d["attachments"] = []
    return d


@router.post("/distill")
async def distill_endpoint(
    req: DistillRequest,
    current_user: dict = Depends(get_current_user),
) -> dict:
    try:
        return await distill_stream_item(
            req.stream_id, req.domain_slug, user_id=current_user["id"]
        )
    except LLMConfigError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"降维提炼失败: {exc}") from exc


@router.post("/summarize-folder")
async def summarize_folder_endpoint(
    req: SummarizeFolderRequest,
    current_user: dict = Depends(get_current_user),
) -> dict:
    try:
        return await generate_folder_summary_card(
            domain_slug=req.domain_slug,
            folder_path=req.folder_path,
            user_id=current_user["id"],
        )
    except LLMConfigError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"生成目录总结卡片失败: {exc}") from exc


@router.get("")
def list_nodes(
    domain_slug: str | None = None,
    include_archived: bool = False,
    current_user: dict = Depends(get_current_user),
) -> list[dict]:
    with get_conn() as conn:
        where_clauses = ["user_id = ?"]
        params: list[str] = [current_user["id"]]
        if domain_slug:
            where_clauses.append("domain_slug = ?")
            params.append(domain_slug)
        if not include_archived:
            where_clauses.append("status NOT IN ('merged', 'deprecated')")
        where_sql = " WHERE " + " AND ".join(where_clauses)
        rows = conn.execute(
            f"SELECT * FROM crystallized_nodes{where_sql} ORDER BY conversion_weight DESC, created_at DESC",
            tuple(params),
        ).fetchall()
        return [_serialize_node_row(conn, r, current_user["id"]) for r in rows]


@router.post("")
def create_node(
    req: CreateNodeRequest,
    current_user: dict = Depends(get_current_user),
) -> dict:
    user_id = current_user["id"]
    title = req.title.strip()
    atomic_claim = req.atomic_claim.strip()
    if not title or not atomic_claim:
        raise HTTPException(status_code=400, detail="卡片标题与核心命题不能为空")

    short_keyword = req.short_keyword.strip() or title[:16]
    folder_path = _normalize_folder_path(req.domain_slug, req.folder_path)
    clean_blocks = [
        {"title": b.title.strip() or "补充内容", "markdown": b.markdown.strip()}
        for b in req.rich_blocks
        if b.title.strip() or b.markdown.strip()
    ]
    node_id = new_id("node")

    with get_conn() as conn:
        schema_row = conn.execute(
            """
            SELECT version FROM domain_schemas
            WHERE user_id = ? AND domain_slug = ? AND is_active = 1
            ORDER BY version DESC LIMIT 1
            """,
            (user_id, req.domain_slug),
        ).fetchone()
        schema_version = int(schema_row["version"]) if schema_row else 1

        conn.execute(
            """
            INSERT INTO crystallized_nodes (
                id, user_id, domain_slug, schema_version, node_type, folder_path,
                short_keyword, title, atomic_claim, payload_json, rich_blocks_json,
                attachment_ids_json, confidence, conversion_weight, status,
                source_stream_ids, discarded_noise, compression_ratio, needs_verification
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, 'active', '[]', '手动创建', 1.0, 0)
            """,
            (
                node_id,
                user_id,
                req.domain_slug,
                schema_version,
                req.node_type,
                folder_path,
                short_keyword,
                title,
                atomic_claim,
                json.dumps(req.payload, ensure_ascii=False),
                json.dumps(clean_blocks, ensure_ascii=False),
                float(req.confidence),
                float(req.conversion_weight),
            ),
        )
        row = conn.execute("SELECT * FROM crystallized_nodes WHERE id = ?", (node_id,)).fetchone()
        serialized = _serialize_node_row(conn, row, user_id)
        export_node_markdown(dict(row))
    return serialized


@router.get("/schemas")
def list_domain_schemas(current_user: dict = Depends(get_current_user)) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM domain_schemas WHERE user_id = ? ORDER BY domain_slug, version",
            (current_user["id"],),
        ).fetchall()
    result = []
    for r in rows:
        d = dict(r)
        d["json_schema_obj"] = json.loads(d["json_schema"])
        result.append(d)
    return result


@router.get("/folders")
def list_folders(
    domain_slug: str | None = None,
    current_user: dict = Depends(get_current_user),
) -> list[dict]:
    user_id = current_user["id"]
    with get_conn() as conn:
        if domain_slug:
            rows = conn.execute(
                "SELECT * FROM domain_folders WHERE user_id = ? AND domain_slug = ? ORDER BY is_system DESC, parent_id IS NOT NULL, created_at ASC",
                (user_id, domain_slug),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM domain_folders WHERE user_id = ? ORDER BY domain_slug, is_system DESC, parent_id IS NOT NULL, created_at ASC",
                (user_id,),
            ).fetchall()
    return [dict(r) for r in rows]


@router.post("/folders")
def create_folder(
    req: CreateFolderRequest,
    current_user: dict = Depends(get_current_user),
) -> dict:
    user_id = current_user["id"]
    clean_name = req.folder_name.strip().replace("/", "_")
    if not clean_name:
        raise HTTPException(status_code=400, detail="目录名不能为空")
    with get_conn() as conn:
        if req.parent_id:
            parent = conn.execute(
                "SELECT * FROM domain_folders WHERE id = ? AND user_id = ? AND domain_slug = ?",
                (req.parent_id, user_id, req.domain_slug),
            ).fetchone()
            if not parent:
                raise HTTPException(status_code=404, detail="未找到父级目录")
            if parent["parent_id"] is not None:
                raise HTTPException(status_code=400, detail="仅支持固定两级目录，不能在二级目录下继续建目录")

        exists = conn.execute(
            "SELECT id FROM domain_folders WHERE user_id = ? AND domain_slug = ? AND folder_name = ? AND COALESCE(parent_id, '') = ?",
            (user_id, req.domain_slug, clean_name, req.parent_id or ""),
        ).fetchone()
        if exists:
            raise HTTPException(status_code=400, detail=f"同级目录下 '{clean_name}' 已存在")

        fid = new_id("fld")
        conn.execute(
            "INSERT INTO domain_folders (id, user_id, domain_slug, folder_name, parent_id, is_system) VALUES (?, ?, ?, ?, ?, 0)",
            (fid, user_id, req.domain_slug, clean_name, req.parent_id),
        )
        row = conn.execute("SELECT * FROM domain_folders WHERE id = ?", (fid,)).fetchone()
    return dict(row)


@router.patch("/folders")
def rename_folder(
    req: RenameFolderRequest,
    current_user: dict = Depends(get_current_user),
) -> dict:
    user_id = current_user["id"]
    old_clean = req.old_name.strip()
    new_clean = req.new_name.strip().replace("/", "_")
    if old_clean == "核心认知":
        raise HTTPException(status_code=400, detail="系统固定目录「核心认知」不可重命名")
    if not new_clean:
        raise HTTPException(status_code=400, detail="新目录名不能为空")

    with get_conn() as conn:
        if req.folder_id:
            target = conn.execute(
                "SELECT * FROM domain_folders WHERE id = ? AND user_id = ?",
                (req.folder_id, user_id),
            ).fetchone()
        else:
            target = conn.execute(
                "SELECT * FROM domain_folders WHERE user_id = ? AND domain_slug = ? AND folder_name = ?",
                (user_id, req.domain_slug, old_clean),
            ).fetchone()

        if not target or target["is_system"] == 1:
            raise HTTPException(status_code=400, detail="目录不存在或不可重命名")

        conn.execute(
            "UPDATE domain_folders SET folder_name = ? WHERE id = ? AND user_id = ?",
            (new_clean, target["id"], user_id),
        )

        # Update crystallized_nodes.folder_path cleanly for level-1 or level-2 folder
        if target["parent_id"]:
            parent = conn.execute(
                "SELECT folder_name FROM domain_folders WHERE id = ?", (target["parent_id"],)
            ).fetchone()
            prefix = f"{req.domain_slug}/{parent['folder_name']}/" if parent else f"{req.domain_slug}/"
            conn.execute(
                "UPDATE crystallized_nodes SET folder_path = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND folder_path = ?",
                (prefix + new_clean, user_id, prefix + old_clean),
            )
        else:
            old_prefix = f"{req.domain_slug}/{old_clean}"
            new_prefix = f"{req.domain_slug}/{new_clean}"
            conn.execute(
                "UPDATE crystallized_nodes SET folder_path = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND folder_path = ?",
                (new_prefix, user_id, old_prefix),
            )
            conn.execute(
                """
                UPDATE crystallized_nodes
                SET folder_path = ? || substr(folder_path, length(?) + 1),
                    updated_at = CURRENT_TIMESTAMP
                WHERE user_id = ? AND folder_path LIKE ?
                """,
                (new_prefix + "/", old_prefix + "/", user_id, old_prefix + "/%"),
            )
    return {"domain_slug": req.domain_slug, "old_name": old_clean, "new_name": new_clean}


@router.get("/edges")
def list_node_edges(
    domain_slug: str | None = None,
    node_id: str | None = None,
    current_user: dict = Depends(get_current_user),
) -> list[dict]:
    user_id = current_user["id"]
    with get_conn() as conn:
        clauses = ["e.user_id = ?"]
        params: list[str] = [user_id]
        if domain_slug:
            clauses.append("(s.domain_slug = ? OR t.domain_slug = ?)")
            params.extend([domain_slug, domain_slug])
        if node_id:
            clauses.append("(e.source_id = ? OR e.target_id = ?)")
            params.extend([node_id, node_id])
        where_sql = " WHERE " + " AND ".join(clauses)
        rows = conn.execute(
            f"""
            SELECT e.*,
                   s.title AS source_title,
                   s.short_keyword AS source_keyword,
                   s.domain_slug AS source_domain,
                   s.folder_path AS source_folder,
                   t.title AS target_title,
                   t.short_keyword AS target_keyword,
                   t.domain_slug AS target_domain,
                   t.folder_path AS target_folder,
                   t.node_type AS target_type
            FROM node_edges e
            JOIN crystallized_nodes s ON e.source_id = s.id AND s.status NOT IN ('merged', 'deprecated')
            JOIN crystallized_nodes t ON e.target_id = t.id AND t.status NOT IN ('merged', 'deprecated')
            {where_sql}
            ORDER BY e.created_at DESC
            """,
            tuple(params),
        ).fetchall()
    return [dict(r) for r in rows]


@router.post("/edges")
def create_node_edge(
    req: CreateEdgeRequest,
    current_user: dict = Depends(get_current_user),
) -> dict:
    user_id = current_user["id"]
    if req.source_id == req.target_id:
        raise HTTPException(status_code=400, detail="不能将卡片关联到自身")
    rel = req.relation_type if req.relation_type in VALID_RELATION_TYPES else "explains"

    with get_conn() as conn:
        src = conn.execute(
            "SELECT * FROM crystallized_nodes WHERE id = ? AND user_id = ?",
            (req.source_id, user_id),
        ).fetchone()
        tgt = conn.execute(
            "SELECT * FROM crystallized_nodes WHERE id = ? AND user_id = ?",
            (req.target_id, user_id),
        ).fetchone()
        if not src or not tgt:
            raise HTTPException(status_code=404, detail="未找到源卡片或目标卡片")

        # Keep user's chosen anchor_text verbatim (snapping case/whitespace if it matches)
        raw_anchor = req.anchor_text.strip()
        snapped = find_valid_anchor(dict(src), raw_anchor) if raw_anchor else ""
        final_anchor = snapped or raw_anchor

        created = upsert_node_edge(
            conn,
            user_id=user_id,
            source_id=req.source_id,
            target_id=req.target_id,
            relation_type=rel,
            anchor_text=final_anchor,
            rationale=req.rationale,
            origin="user",
        )
        if not created:
            raise HTTPException(status_code=400, detail="相同的卡片与锚点关联已存在")

        row = conn.execute(
            """
            SELECT e.*,
                   s.title AS source_title,
                   s.short_keyword AS source_keyword,
                   s.domain_slug AS source_domain,
                   s.folder_path AS source_folder,
                   t.title AS target_title,
                   t.short_keyword AS target_keyword,
                   t.domain_slug AS target_domain,
                   t.folder_path AS target_folder,
                   t.node_type AS target_type
            FROM node_edges e
            JOIN crystallized_nodes s ON e.source_id = s.id
            JOIN crystallized_nodes t ON e.target_id = t.id
            WHERE e.id = ?
            """,
            (created["id"],),
        ).fetchone()
    return dict(row)


@router.patch("/edges/{edge_id}")
def update_node_edge(
    edge_id: str,
    req: UpdateEdgeRequest,
    current_user: dict = Depends(get_current_user),
) -> dict:
    user_id = current_user["id"]
    with get_conn() as conn:
        existing = conn.execute(
            "SELECT * FROM node_edges WHERE id = ? AND user_id = ?",
            (edge_id, user_id),
        ).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="未找到该关联记录")

        next_target = req.target_id if req.target_id is not None else existing["target_id"]
        if next_target == existing["source_id"]:
            raise HTTPException(status_code=400, detail="不能将卡片关联到自身")
        tgt_exists = conn.execute(
            "SELECT id FROM crystallized_nodes WHERE id = ? AND user_id = ?",
            (next_target, user_id),
        ).fetchone()
        if not tgt_exists:
            raise HTTPException(status_code=404, detail="未找到目标卡片")

        next_rel = (
            req.relation_type
            if (req.relation_type and req.relation_type in VALID_RELATION_TYPES)
            else existing["relation_type"]
        )
        next_anchor = req.anchor_text.strip() if req.anchor_text is not None else existing["anchor_text"]
        next_rationale = req.rationale.strip() if req.rationale is not None else existing["rationale"]

        conn.execute(
            """
            UPDATE node_edges
            SET target_id = ?, relation_type = ?, anchor_text = ?, rationale = ?, origin = 'user'
            WHERE id = ? AND user_id = ?
            """,
            (next_target, next_rel, next_anchor, next_rationale, edge_id, user_id),
        )
        row = conn.execute(
            """
            SELECT e.*,
                   s.title AS source_title,
                   s.short_keyword AS source_keyword,
                   s.domain_slug AS source_domain,
                   s.folder_path AS source_folder,
                   t.title AS target_title,
                   t.short_keyword AS target_keyword,
                   t.domain_slug AS target_domain,
                   t.folder_path AS target_folder,
                   t.node_type AS target_type
            FROM node_edges e
            JOIN crystallized_nodes s ON e.source_id = s.id
            JOIN crystallized_nodes t ON e.target_id = t.id
            WHERE e.id = ?
            """,
            (edge_id,),
        ).fetchone()
    return dict(row)


@router.delete("/edges/{edge_id}")
def delete_node_edge(
    edge_id: str,
    current_user: dict = Depends(get_current_user),
) -> dict:
    with get_conn() as conn:
        cur = conn.execute(
            "DELETE FROM node_edges WHERE id = ? AND user_id = ?",
            (edge_id, current_user["id"]),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到该关联记录")
    return {"deleted": edge_id}


@router.post("/discover-links")
async def discover_links_endpoint(
    req: DiscoverLinksRequest,
    current_user: dict = Depends(get_current_user),
) -> dict:
    try:
        return await discover_domain_links(
            domain_slug=req.domain_slug,
            folder_path=req.folder_path,
            user_id=current_user["id"],
        )
    except LLMConfigError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"发现语义关联失败: {exc}") from exc


@router.patch("/{node_id}/folder")
def move_node_folder(
    node_id: str,
    req: MoveNodeFolderRequest,
    current_user: dict = Depends(get_current_user),
) -> dict:
    user_id = current_user["id"]
    rel_parts = [p.strip() for p in req.folder_name.strip("/").split("/") if p.strip()][:2]
    if not rel_parts:
        rel_parts = ["核心认知"]
    with get_conn() as conn:
        node = conn.execute(
            "SELECT * FROM crystallized_nodes WHERE id = ? AND user_id = ?",
            (node_id, user_id),
        ).fetchone()
        if not node:
            raise HTTPException(status_code=404, detail="未找到卡片")
        new_path = f"{node['domain_slug']}/{'/'.join(rel_parts)}"
        conn.execute(
            "UPDATE crystallized_nodes SET folder_path = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?",
            (new_path, node_id, user_id),
        )
        updated = dict(
            conn.execute("SELECT * FROM crystallized_nodes WHERE id = ?", (node_id,)).fetchone()
        )
        export_node_markdown(updated)
    return {"id": node_id, "folder_path": new_path}


@router.post("/{node_id}/verify")
def verify_migrated_node(
    node_id: str,
    current_user: dict = Depends(get_current_user),
) -> dict:
    with get_conn() as conn:
        cur = conn.execute(
            "UPDATE crystallized_nodes SET needs_verification = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ?",
            (node_id, current_user["id"]),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到卡片")
    return {"id": node_id, "needs_verification": 0}


@router.patch("/{node_id}")
def update_node(
    node_id: str,
    req: UpdateNodeRequest,
    current_user: dict = Depends(get_current_user),
) -> dict:
    user_id = current_user["id"]
    with get_conn() as conn:
        existing = conn.execute(
            "SELECT * FROM crystallized_nodes WHERE id = ? AND user_id = ?",
            (node_id, user_id),
        ).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="未找到卡片")

        next_type = req.node_type if req.node_type is not None else existing["node_type"]
        next_folder = (
            _normalize_folder_path(existing["domain_slug"], req.folder_path)
            if req.folder_path is not None
            else existing["folder_path"]
        )
        next_title = req.title.strip() if req.title is not None else existing["title"]
        next_claim = req.atomic_claim.strip() if req.atomic_claim is not None else existing["atomic_claim"]
        if not next_title or not next_claim:
            raise HTTPException(status_code=400, detail="卡片标题与核心命题不能为空")

        if req.short_keyword is not None:
            next_kw = req.short_keyword.strip() or next_title[:16]
        else:
            next_kw = existing["short_keyword"]

        next_payload_json = (
            json.dumps(req.payload, ensure_ascii=False)
            if req.payload is not None
            else existing["payload_json"]
        )
        if req.rich_blocks is not None:
            clean_blocks = [
                {"title": b.title.strip() or "补充内容", "markdown": b.markdown.strip()}
                for b in req.rich_blocks
                if b.title.strip() or b.markdown.strip()
            ]
            next_rich_blocks_json = json.dumps(clean_blocks, ensure_ascii=False)
        else:
            next_rich_blocks_json = existing["rich_blocks_json"]

        next_confidence = float(req.confidence) if req.confidence is not None else float(existing["confidence"])
        next_weight = (
            float(req.conversion_weight)
            if req.conversion_weight is not None
            else float(existing["conversion_weight"])
        )

        conn.execute(
            """
            UPDATE crystallized_nodes
            SET node_type = ?,
                folder_path = ?,
                short_keyword = ?,
                title = ?,
                atomic_claim = ?,
                payload_json = ?,
                rich_blocks_json = ?,
                confidence = ?,
                conversion_weight = ?,
                needs_verification = 0,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND user_id = ?
            """,
            (
                next_type,
                next_folder,
                next_kw,
                next_title,
                next_claim,
                next_payload_json,
                next_rich_blocks_json,
                next_confidence,
                next_weight,
                node_id,
                user_id,
            ),
        )
        row = conn.execute("SELECT * FROM crystallized_nodes WHERE id = ?", (node_id,)).fetchone()
        actions = [
            dict(a)
            for a in conn.execute(
                "SELECT * FROM action_experiments WHERE node_id = ? AND user_id = ?",
                (node_id, user_id),
            ).fetchall()
        ]
        serialized = _serialize_node_row(conn, row, user_id)
        export_node_markdown(dict(row), actions or None)
    return serialized


@router.delete("/{node_id}")
def delete_node(
    node_id: str,
    current_user: dict = Depends(get_current_user),
) -> dict:
    user_id = current_user["id"]
    with get_conn() as conn:
        existing = conn.execute(
            "SELECT * FROM crystallized_nodes WHERE id = ? AND user_id = ?",
            (node_id, user_id),
        ).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="未找到卡片")
        conn.execute(
            "DELETE FROM node_edges WHERE source_id = ? OR target_id = ?",
            (node_id, node_id),
        )
        conn.execute(
            "DELETE FROM crystallized_nodes WHERE id = ? AND user_id = ?",
            (node_id, user_id),
        )
    delete_node_markdown(dict(existing))
    return {"deleted": node_id}
