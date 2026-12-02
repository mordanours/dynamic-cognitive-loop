from __future__ import annotations

import json
import re
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.db.database import get_conn, new_id
from app.services.llm_client import call_structured_llm

RelationType = Literal[
    "explains",
    "formula_def",
    "same_concept",
    "extends",
    "supports",
    "contrasts",
    "summarizes",
]

VALID_RELATION_TYPES: set[str] = {
    "explains",
    "formula_def",
    "same_concept",
    "extends",
    "supports",
    "contrasts",
    "summarizes",
}


class DiscoveredLinkItem(BaseModel):
    source_id: str = Field(..., description="源卡片 ID（锚点文字所在卡片）")
    target_id: str = Field(..., description="目标卡片 ID（点击虚线后跳转到的解释/关联卡片）")
    anchor_text: str = Field(
        ...,
        min_length=1,
        max_length=120,
        description="必须在 source_id 卡片的正文、公式或结构化字段中原样出现的词句或 LaTeX 公式片段",
    )
    relation_type: Literal[
        "explains",
        "formula_def",
        "same_concept",
        "extends",
        "supports",
        "contrasts",
    ] = Field(default="explains")
    rationale: str = Field(..., min_length=2, max_length=140, description="一句话说明两张卡片的逻辑关联")


class DomainLinkDiscoveryOutput(BaseModel):
    links: list[DiscoveredLinkItem] = Field(
        default_factory=list,
        max_length=24,
        description="发现的高价值跨目录卡片语义关联列表（宁缺毋滥）",
    )


def _extract_node_searchable_texts(node: dict[str, Any]) -> list[str]:
    texts: list[str] = []
    if node.get("atomic_claim"):
        texts.append(str(node["atomic_claim"]))

    rich_blocks = node.get("rich_blocks")
    if rich_blocks is None and node.get("rich_blocks_json"):
        try:
            rich_blocks = json.loads(node["rich_blocks_json"])
        except Exception:
            rich_blocks = []
    if isinstance(rich_blocks, list):
        for rb in rich_blocks:
            if isinstance(rb, dict):
                if rb.get("title"):
                    texts.append(str(rb["title"]))
                if rb.get("markdown"):
                    texts.append(str(rb["markdown"]))

    payload = node.get("payload")
    if payload is None and node.get("payload_json"):
        try:
            payload = json.loads(node["payload_json"])
        except Exception:
            payload = {}
    if isinstance(payload, dict):
        for val in payload.values():
            if isinstance(val, str):
                texts.append(val)
            elif isinstance(val, list):
                for item in val:
                    texts.append(str(item) if not isinstance(item, dict) else json.dumps(item, ensure_ascii=False))
            elif val is not None:
                texts.append(json.dumps(val, ensure_ascii=False))

    if node.get("title"):
        texts.append(str(node["title"]))
    return texts


def find_valid_anchor(node: dict[str, Any], candidate: str) -> str:
    """Validate and snap a candidate anchor_text to an exact substring inside the node's text or LaTeX."""
    raw = (candidate or "").strip()
    if not raw:
        return ""

    texts = _extract_node_searchable_texts(node)
    variants = [raw]
    stripped_math = raw.strip("$").strip()
    if stripped_math and stripped_math != raw:
        variants.append(stripped_math)

    # 1. Exact substring match
    for v in variants:
        for t in texts:
            if v in t:
                return v

    # 2. Case-insensitive substring match -> return exact verbatim slice
    for v in variants:
        v_low = v.lower()
        for t in texts:
            idx = t.lower().find(v_low)
            if idx != -1:
                return t[idx : idx + len(v)]

    # 3. Whitespace-collapsed match (for LaTeX formulas where spacing varies slightly)
    norm_v = re.sub(r"\s+", "", stripped_math or raw).lower()
    if len(norm_v) >= 2:
        for t in texts:
            if norm_v in re.sub(r"\s+", "", t).lower():
                return stripped_math or raw

    return ""


def upsert_node_edge(
    conn: Any,
    *,
    user_id: str,
    source_id: str,
    target_id: str,
    relation_type: str = "explains",
    anchor_text: str = "",
    rationale: str = "",
    origin: str = "ai",
) -> dict[str, Any] | None:
    """Insert a semantic edge if it does not already exist for (user, source, target, anchor)."""
    if not source_id or not target_id or source_id == target_id:
        return None
    rel = relation_type if relation_type in VALID_RELATION_TYPES else "explains"
    clean_anchor = (anchor_text or "").strip()[:120]
    clean_rationale = (rationale or "").strip()[:240]

    existing = conn.execute(
        """
        SELECT * FROM node_edges
        WHERE user_id = ? AND source_id = ? AND target_id = ? AND lower(trim(anchor_text)) = lower(?)
        LIMIT 1
        """,
        (user_id, source_id, target_id, clean_anchor),
    ).fetchone()
    if existing:
        return None

    edge_id = new_id("edg")
    conn.execute(
        """
        INSERT INTO node_edges (id, user_id, source_id, target_id, relation_type, anchor_text, rationale, origin)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (edge_id, user_id, source_id, target_id, rel, clean_anchor, clean_rationale, origin),
    )
    row = conn.execute("SELECT * FROM node_edges WHERE id = ?", (edge_id,)).fetchone()
    return dict(row) if row else None


def _build_node_digest(node: dict[str, Any], max_extra: int = 380) -> dict[str, Any]:
    extra_parts: list[str] = []
    try:
        rbs = json.loads(node.get("rich_blocks_json") or "[]")
        for rb in rbs[:3]:
            if isinstance(rb, dict) and rb.get("markdown"):
                extra_parts.append(f"[{rb.get('title', '')}] {rb['markdown'][:220]}")
    except Exception:
        pass
    try:
        payload = json.loads(node.get("payload_json") or "{}")
        for k, v in list(payload.items())[:4]:
            s = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)
            extra_parts.append(f"{k}: {s[:120]}")
    except Exception:
        pass
    extra = " | ".join(extra_parts)[:max_extra]
    return {
        "id": node["id"],
        "node_type": node["node_type"],
        "folder_path": node["folder_path"],
        "short_keyword": node["short_keyword"],
        "title": node["title"],
        "atomic_claim": node["atomic_claim"],
        "details_snippet": extra,
    }


async def discover_domain_links(
    domain_slug: str,
    folder_path: str | None = None,
    user_id: str = "usr_default",
) -> dict[str, Any]:
    """Scan existing cards inside a domain (across all folders) to weave semantic links."""
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT * FROM crystallized_nodes
            WHERE user_id = ? AND domain_slug = ?
              AND status NOT IN ('merged', 'deprecated')
              AND node_type IN ('knowledge', 'decision')
            ORDER BY conversion_weight DESC, created_at DESC
            LIMIT 45
            """,
            (user_id, domain_slug),
        ).fetchall()
        existing_edge_rows = conn.execute(
            """
            SELECT source_id, target_id, anchor_text
            FROM node_edges
            WHERE user_id = ?
            """,
            (user_id,),
        ).fetchall()

    nodes = [dict(r) for r in rows]
    if len(nodes) < 2:
        raise ValueError("当前领域内至少需要 2 张知识/决策卡片才能自动发现语义关联")

    node_by_id = {n["id"]: n for n in nodes}
    clean_rel = (folder_path or "").strip().strip("/")
    if clean_rel.startswith(f"{domain_slug}/"):
        clean_rel = clean_rel[len(domain_slug) + 1 :]
    focus_ids: list[str] = []
    if clean_rel:
        full_prefix = f"{domain_slug}/{clean_rel}"
        focus_ids = [
            n["id"]
            for n in nodes
            if n["folder_path"] == full_prefix or n["folder_path"].startswith(full_prefix + "/")
        ]

    existing_pairs = [
        {"source_id": r["source_id"], "target_id": r["target_id"], "anchor_text": r["anchor_text"]}
        for r in existing_edge_rows
        if r["source_id"] in node_by_id and r["target_id"] in node_by_id
    ]

    digests = [_build_node_digest(n) for n in nodes]
    scope_hint = (
        f"请重点为以下目录卡片（ID: {json.dumps(focus_ids, ensure_ascii=False)}）寻找指向领域内其他任意目录卡片的关联；"
        if focus_ids
        else "请在当前领域内所有目录的卡片之间寻找高价值语义关联；"
    )

    system_prompt = (
        "你是【知识网络织网器 (Semantic Linker)】。你的任务是在同一领域的跨目录卡片之间发现精准的内容关联，"
        "让读者在阅读卡片 A 的某段文字或某个数学公式时，能通过下划虚线直接预览并跳转到卡片 B。\n"
        f"{scope_hint}\n"
        "严格规则：\n"
        "1. 只建立真正有认知价值的关联，宁缺毋滥：\n"
        "   - formula_def：卡片 A 出现某个公式/符号，卡片 B 专门解释或推导该公式；\n"
        "   - explains：卡片 A 提及某个概念/术语，卡片 B 对其有深入原理解释；\n"
        "   - same_concept：两张卡片从不同视角阐述同一核心概念；\n"
        "   - extends：类属关系（上位/下位）或方法论的进阶延伸；\n"
        "   - supports：卡片 B 的底层知识支撑卡片 A 的决策规则（或反之）；\n"
        "   - contrasts：两张卡片构成边界对比或反例警示。\n"
        "2. 【锚点精准铁律】：anchor_text 必须是 source_id 卡片的 atomic_claim、details_snippet 或公式中**原样逐字出现**的精炼词句（2~35字）或关键 LaTeX 公式片段（如 `\\text{Attention}(Q,K,V)`、`\\sqrt{d_k}`），严禁改写或杜撰！\n"
        "3. source_id 与 target_id 必须严格来自下方卡片列表中的真实 id，且二者不能相同。\n"
        "4. 不要重复已存在的关联：\n"
        f"{json.dumps(existing_pairs[:40], ensure_ascii=False)}"
    )

    user_prompt = (
        f"以下是领域 `{domain_slug}` 内的 {len(digests)} 张卡片，请挖掘它们之间最有价值的语义链接：\n\n"
        f"{json.dumps(digests, ensure_ascii=False, indent=2)}"
    )

    result = await call_structured_llm(
        system_prompt=system_prompt,
        user_prompt=user_prompt,
        response_model=DomainLinkDiscoveryOutput,
        tier="reasoning",
        user_id=user_id,
    )

    created_edges: list[dict[str, Any]] = []
    with get_conn() as conn:
        for item in result.links:
            src_node = node_by_id.get(item.source_id)
            tgt_node = node_by_id.get(item.target_id)
            if not src_node or not tgt_node or item.source_id == item.target_id:
                continue
            valid_anchor = find_valid_anchor(src_node, item.anchor_text)
            edge = upsert_node_edge(
                conn,
                user_id=user_id,
                source_id=item.source_id,
                target_id=item.target_id,
                relation_type=item.relation_type,
                anchor_text=valid_anchor,
                rationale=item.rationale,
                origin="ai",
            )
            if edge:
                created_edges.append(edge)

    return {
        "domain_slug": domain_slug,
        "created_count": len(created_edges),
        "edges": created_edges,
    }
