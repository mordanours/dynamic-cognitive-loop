from __future__ import annotations

import json
from typing import Any

from pydantic import BaseModel, Field

from app.agents.linker import upsert_node_edge
from app.db.database import get_conn, new_id
from app.db.md_mirror import export_node_markdown
from app.services.llm_client import call_structured_llm

SUMMARY_SUBFOLDER = "核心认知/总结卡片"


class SummarySectionPlan(BaseModel):
    section_title: str = Field(
        ...,
        min_length=2,
        max_length=60,
        description="逻辑分区标题，例如：'一、底层原理与方法框架'、'二、核心决策纪律与边界'",
    )
    section_role: str = Field(
        ...,
        min_length=2,
        max_length=180,
        description="简述该分区在整体知识结构中的位置与承接关系（严禁改写或替代原卡片正文）",
    )
    card_ids: list[str] = Field(
        ...,
        min_length=1,
        description="归属本分区的原始卡片 ID 列表，按逻辑阅读先后顺序排列",
    )


class SummaryStructureOutput(BaseModel):
    summary_title: str = Field(..., min_length=2, max_length=80, description="总结卡片标题")
    short_keyword: str = Field(..., min_length=2, max_length=16, description="精炼主题短语")
    structure_overview: str = Field(
        ...,
        min_length=10,
        max_length=400,
        description="整体结构导览：说明决策类与知识/方法类卡片之间的结构位置与衔接逻辑",
    )
    sections: list[SummarySectionPlan] = Field(..., min_length=1)


def _format_card_verbatim(card: dict[str, Any]) -> str:
    """Render a single source card 100% verbatim without dropping or altering any content."""
    kind_label = "知识/方法类" if card.get("node_type") == "knowledge" else "决策类"
    lines: list[str] = [
        f"#### [{kind_label}] {card['title']}",
        "",
        f"> **核心命题**：{card['atomic_claim']}",
        "",
    ]

    payload = (
        json.loads(card["payload_json"])
        if isinstance(card.get("payload_json"), str)
        else (card.get("payload") or {})
    )
    if payload:
        for k, v in payload.items():
            val_str = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)
            lines.append(f"- **{k}**：{val_str}")
        lines.append("")

    rich_blocks = (
        json.loads(card["rich_blocks_json"])
        if isinstance(card.get("rich_blocks_json"), str)
        else (card.get("rich_blocks") or [])
    )
    for rb in rich_blocks:
        if isinstance(rb, dict) and rb.get("markdown"):
            if rb.get("title"):
                lines.append(f"**{rb['title']}**")
                lines.append("")
            lines.append(rb["markdown"])
            lines.append("")

    return "\n".join(lines).strip()


async def generate_folder_summary_card(
    domain_slug: str,
    folder_path: str | None = None,
    user_id: str = "usr_default",
) -> dict[str, Any]:
    """
    Analyze structural placement of all knowledge/method + decision cards in a directory via LLM,
    then deterministically stitch every card's exact verbatim core content into a summary card
    stored under `<domain_slug>/核心认知/总结卡片`.
    """
    summary_full_path = f"{domain_slug}/{SUMMARY_SUBFOLDER}"
    clean_rel = (folder_path or "").strip("/")
    if clean_rel == SUMMARY_SUBFOLDER:
        raise ValueError("「总结卡片」目录用于存放汇总结果，请选择其他业务目录或整个领域进行总结。")

    with get_conn() as conn:
        dom_row = conn.execute(
            "SELECT name FROM user_domains WHERE user_id = ? AND slug = ?",
            (user_id, domain_slug),
        ).fetchone()
        domain_name = dom_row["name"] if dom_row else domain_slug

        all_rows = conn.execute(
            """
            SELECT * FROM crystallized_nodes
            WHERE user_id = ? AND domain_slug = ?
              AND status NOT IN ('merged', 'deprecated')
              AND node_type != 'summary'
              AND folder_path != ?
            ORDER BY CASE WHEN node_type = 'knowledge' THEN 0 ELSE 1 END,
                     conversion_weight DESC,
                     created_at ASC
            """,
            (user_id, domain_slug, summary_full_path),
        ).fetchall()

    source_nodes: list[dict[str, Any]] = []
    for r in all_rows:
        d = dict(r)
        rel = (d.get("folder_path") or f"{domain_slug}/核心认知").split("/", 1)[-1]
        if not clean_rel or rel == clean_rel or rel.startswith(clean_rel + "/"):
            source_nodes.append(d)

    if not source_nodes:
        raise ValueError("当前目录下没有可汇总的决策类或知识/方法类卡片。")

    # Pass lightweight metadata to LLM so it ONLY performs structural placement analysis
    catalog = [
        {
            "id": n["id"],
            "node_type": "知识/方法类" if n["node_type"] == "knowledge" else "决策类",
            "folder_path": n["folder_path"],
            "short_keyword": n["short_keyword"],
            "title": n["title"],
            "atomic_claim": n["atomic_claim"],
        }
        for n in source_nodes
    ]

    scope_label = f"{domain_name} / {clean_rel}" if clean_rel else f"{domain_name}（全领域）"

    system_prompt = (
        "你是【知识结构编排师】。你的唯一任务是分析给定目录下所有「知识/方法类」与「决策类」卡片之间的逻辑关系，"
        "决定它们在总结卡片中的【分区结构与先后位置】。\n"
        "严格铁律：\n"
        "1. 你只做结构位置分析与分组排序（返回 sections 及每组包含的 card_ids），**绝对不要**改写、删减或重新总结原卡片正文——原卡片正文将由程序按你排好的位置 100% 原样拼入。\n"
        "2. 每一条输入的卡片 id 必须且只能出现在 sections 中一次，严禁遗漏任何一张卡片。\n"
        "3. 建议按「底层原理/方法认知 → 核心判断/决策纪律 → 场景边界/协同执行」等自然逻辑编排，让知识/方法类卡片与决策类卡片形成有机支撑。"
    )
    user_prompt = (
        f"请为目录【{scope_label}】下的 {len(catalog)} 张卡片规划总结卡片的逻辑分区与排列顺序：\n"
        f"{json.dumps(catalog, ensure_ascii=False)}"
    )

    plan = await call_structured_llm(
        system_prompt=system_prompt,
        user_prompt=user_prompt,
        response_model=SummaryStructureOutput,
        tier="reasoning",
        user_id=user_id,
    )

    # Deterministic completeness guardrail + verbatim assembly (unlimited length, zero alteration)
    node_by_id = {n["id"]: n for n in source_nodes}
    placed_ids: set[str] = set()
    assembled_blocks: list[dict[str, str]] = []
    outline_lines: list[str] = []

    for sec in plan.sections:
        sec_cards: list[dict[str, Any]] = []
        for cid in sec.card_ids:
            if cid in node_by_id and cid not in placed_ids:
                placed_ids.add(cid)
                sec_cards.append(node_by_id[cid])
        if not sec_cards:
            continue

        md_parts = [f"*{sec.section_role}*", ""]
        for c in sec_cards:
            md_parts.append(_format_card_verbatim(c))
            md_parts.append("\n---\n")
        # Remove trailing divider
        if md_parts and md_parts[-1] == "\n---\n":
            md_parts.pop()

        assembled_blocks.append(
            {
                "title": sec.section_title,
                "markdown": "\n".join(md_parts).strip(),
            }
        )
        outline_lines.append(
            f"- **{sec.section_title}**（{len(sec_cards)} 张）：{sec.section_role}"
        )

    # Guarantee 0 cards dropped if LLM omitted any id
    missing_cards = [n for n in source_nodes if n["id"] not in placed_ids]
    if missing_cards:
        md_parts = ["*以下卡片由系统完整性校验自动补齐，原文未作任何删改：*", ""]
        for c in missing_cards:
            md_parts.append(_format_card_verbatim(c))
            md_parts.append("\n---\n")
        if md_parts and md_parts[-1] == "\n---\n":
            md_parts.pop()
        assembled_blocks.append(
            {
                "title": "补充收录卡片",
                "markdown": "\n".join(md_parts).strip(),
            }
        )
        outline_lines.append(f"- **补充收录卡片**（{len(missing_cards)} 张）：系统完整性校验补齐")

    k_cnt = sum(1 for n in source_nodes if n["node_type"] == "knowledge")
    d_cnt = len(source_nodes) - k_cnt
    avg_weight = round(
        sum(float(n["conversion_weight"]) for n in source_nodes) / len(source_nodes), 3
    )
    avg_conf = round(
        sum(float(n["confidence"]) for n in source_nodes) / len(source_nodes), 3
    )

    payload_obj = {
        "汇总来源目录": scope_label,
        "收录卡片统计": f"共 {len(source_nodes)} 张（知识/方法类 {k_cnt} 张 · 决策类 {d_cnt} 张），100% 原文保留未删改",
        "结构分区导览": "\n".join(outline_lines),
    }

    node_id = new_id("sum")
    with get_conn() as conn:
        # Ensure fixed '总结卡片' level-2 folder exists under '核心认知'
        core_fld = conn.execute(
            """
            SELECT id FROM domain_folders
            WHERE user_id = ? AND domain_slug = ? AND folder_name = '核心认知' AND parent_id IS NULL
            """,
            (user_id, domain_slug),
        ).fetchone()
        if core_fld:
            exists_sum = conn.execute(
                """
                SELECT id FROM domain_folders
                WHERE user_id = ? AND domain_slug = ? AND parent_id = ? AND folder_name = '总结卡片'
                """,
                (user_id, domain_slug, core_fld["id"]),
            ).fetchone()
            if not exists_sum:
                conn.execute(
                    """
                    INSERT INTO domain_folders (id, user_id, domain_slug, folder_name, parent_id, is_system)
                    VALUES (?, ?, ?, '总结卡片', ?, 1)
                    """,
                    (new_id("fld"), user_id, domain_slug, core_fld["id"]),
                )

        conn.execute(
            """
            INSERT INTO crystallized_nodes
            (id, user_id, domain_slug, schema_version, node_type, folder_path, short_keyword,
             title, atomic_claim, payload_json, rich_blocks_json, attachment_ids_json,
             confidence, conversion_weight, status, source_stream_ids, discarded_noise)
            VALUES (?, ?, ?, 1, 'summary', ?, ?, ?, ?, ?, ?, '[]', ?, ?, 'active', ?, ?)
            """,
            (
                node_id,
                user_id,
                domain_slug,
                summary_full_path,
                plan.short_keyword.strip(),
                plan.summary_title.strip(),
                plan.structure_overview.strip(),
                json.dumps(payload_obj, ensure_ascii=False),
                json.dumps(assembled_blocks, ensure_ascii=False),
                avg_conf,
                avg_weight,
                json.dumps([n["id"] for n in source_nodes]),
                f"结构化汇总自 {scope_label}（{len(source_nodes)} 张原卡零删改拼接）",
            ),
        )
        row = conn.execute("SELECT * FROM crystallized_nodes WHERE id = ?", (node_id,)).fetchone()
        node_dict = dict(row)
        node_dict["payload"] = payload_obj
        node_dict["rich_blocks"] = assembled_blocks
        node_dict["attachments"] = []
        export_node_markdown(node_dict)

        # 1. Link each source card title inside the summary card directly back to the original card
        source_ids = [n["id"] for n in source_nodes]
        for src in source_nodes:
            src_rel = (src.get("folder_path") or f"{domain_slug}/核心认知").split("/", 1)[-1]
            upsert_node_edge(
                conn,
                user_id=user_id,
                source_id=node_id,
                target_id=src["id"],
                relation_type="summarizes",
                anchor_text=src["title"],
                rationale=f"原文收录自 /{src_rel}，点击直达原卡片",
                origin="ai",
            )

        # 2. Inherit existing outgoing semantic links from source cards so dashed anchors shine verbatim in the summary
        if source_ids:
            placeholders = ",".join("?" for _ in source_ids)
            inherited_rows = conn.execute(
                f"""
                SELECT target_id, relation_type, anchor_text, rationale
                FROM node_edges
                WHERE user_id = ? AND source_id IN ({placeholders})
                """,
                (user_id, *source_ids),
            ).fetchall()
            for ir in inherited_rows:
                if ir["target_id"] == node_id:
                    continue
                upsert_node_edge(
                    conn,
                    user_id=user_id,
                    source_id=node_id,
                    target_id=ir["target_id"],
                    relation_type=ir["relation_type"],
                    anchor_text=ir["anchor_text"],
                    rationale=ir["rationale"],
                    origin="ai",
                )

    return {
        "node": node_dict,
        "source_count": len(source_nodes),
        "sections_count": len(assembled_blocks),
        "target_folder": SUMMARY_SUBFOLDER,
    }
