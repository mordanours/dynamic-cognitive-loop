import { useEffect, useMemo, useState } from 'react';
import { BookOpen, Compass, Layers, Link2, Loader2, Search } from 'lucide-react';
import { api, CrystallizedNode, EdgeRelationType, NodeEdge } from '../api';
import { USER_SELECTABLE_RELATIONS } from '../lib/relations';
import { IconBadge, Modal } from './ui/Modal';

interface Props {
  open: boolean;
  sourceNode: CrystallizedNode | null;
  initialAnchorText: string;
  allNodes: CrystallizedNode[];
  onClose: () => void;
  onCreated: (edge: NodeEdge) => Promise<void> | void;
}

export function QuickLinkModal({
  open,
  sourceNode,
  initialAnchorText,
  allNodes,
  onClose,
  onCreated,
}: Props) {
  const [anchorText, setAnchorText] = useState('');
  const [targetId, setTargetId] = useState('');
  const [relationType, setRelationType] = useState<EdgeRelationType>('explains');
  const [rationale, setRationale] = useState('');
  const [search, setSearch] = useState('');
  const [includeOtherDomains, setIncludeOtherDomains] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setAnchorText(initialAnchorText.trim().slice(0, 120));
    setTargetId('');
    setRelationType(
      /[\\^_{}=()]/.test(initialAnchorText) ? 'formula_def' : 'explains',
    );
    setRationale('');
    setSearch('');
    setIncludeOtherDomains(false);
    setError(null);
  }, [open, initialAnchorText, sourceNode]);

  const candidates = useMemo(() => {
    if (!sourceNode) return [];
    const q = search.trim().toLowerCase();
    return allNodes
      .filter((n) => n.id !== sourceNode.id)
      .filter((n) => includeOtherDomains || n.domain_slug === sourceNode.domain_slug)
      .filter((n) => {
        if (!q) return true;
        return (
          n.title.toLowerCase().includes(q) ||
          (n.short_keyword || '').toLowerCase().includes(q) ||
          n.atomic_claim.toLowerCase().includes(q) ||
          (n.folder_path || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const sameA = a.domain_slug === sourceNode.domain_slug ? 0 : 1;
        const sameB = b.domain_slug === sourceNode.domain_slug ? 0 : 1;
        if (sameA !== sameB) return sameA - sameB;
        return b.conversion_weight - a.conversion_weight;
      });
  }, [allNodes, sourceNode, search, includeOtherDomains]);

  const handleSubmit = async () => {
    if (!sourceNode) return;
    if (!targetId) {
      setError('请选择要关联的目标卡片');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const created = await api.createEdge({
        source_id: sourceNode.id,
        target_id: targetId,
        relation_type: relationType,
        anchor_text: anchorText.trim(),
        rationale: rationale.trim(),
      });
      await onCreated(created);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open && sourceNode !== null}
      onClose={onClose}
      maxWidth="sm:max-w-xl"
      title="建立卡片语义关联"
      icon={
        <IconBadge tone="mind">
          <Link2 className="h-4 w-4" />
        </IconBadge>
      }
    >
      <div className="flex-1 space-y-4 overflow-y-auto p-5">
        {error && (
          <div className="rounded-2xl border border-coral-600/20 bg-coral-50 px-3.5 py-2 text-sm font-semibold text-coral-700">
            {error}
          </div>
        )}

        {sourceNode && (
          <div className="rounded-2xl border border-line bg-paper px-3.5 py-2.5 text-xs text-ink-muted">
            源卡片：<span className="font-extrabold text-ink">{sourceNode.title}</span>
          </div>
        )}

        {/* Anchor text */}
        <div>
          <label className="label" htmlFor="quick-link-anchor">
            下划虚线锚点词 / 公式片段
          </label>
          <input
            id="quick-link-anchor"
            value={anchorText}
            onChange={(e) => setAnchorText(e.target.value)}
            placeholder="填写卡片正文中的词句或 LaTeX 片段（留空则显示在卡片底部关联栏）"
            className="input"
          />
          <p className="mt-1 text-xs text-ink-muted">
            命中文字或公式后会自动在下方显示虚线，鼠标悬停可预览目标卡片，点击即可跳转。
          </p>
        </div>

        {/* Relation type */}
        <div>
          <span className="label">关联关系类型</span>
          <div className="flex flex-wrap gap-1.5">
            {USER_SELECTABLE_RELATIONS.map((rel) => {
              const active = relationType === rel.value;
              return (
                <button
                  key={rel.value}
                  type="button"
                  onClick={() => setRelationType(rel.value)}
                  className={`btn btn-sm ${active ? 'btn-soft-mind ring-2 ring-mind-300' : 'btn-outline'}`}
                >
                  {rel.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Target card search & list */}
        <div>
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <label className="label !mb-0" htmlFor="quick-link-search">
              选择目标卡片 <span className="text-coral-600">*</span>
            </label>
            <label className="flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-ink-muted">
              <input
                type="checkbox"
                checked={includeOtherDomains}
                onChange={(e) => setIncludeOtherDomains(e.target.checked)}
                className="accent-emerald-600"
              />
              包含其他领域
            </label>
          </div>

          <div className="relative mb-2">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-ink-faint" />
            <input
              id="quick-link-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索目标卡片标题、关键词、目录或正文..."
              className="input !pl-9 !py-2 !text-sm"
            />
          </div>

          <div className="max-h-52 space-y-1.5 overflow-y-auto rounded-2xl border border-line bg-paper p-2">
            {candidates.length === 0 ? (
              <div className="py-6 text-center text-xs text-ink-muted">未找到匹配的候选卡片</div>
            ) : (
              candidates.map((cand) => {
                const selected = targetId === cand.id;
                const relFolder = (cand.folder_path || '').split('/').slice(1).join('/') || '核心认知';
                const isK = cand.node_type === 'knowledge';
                const isS = cand.node_type === 'summary';
                return (
                  <button
                    key={cand.id}
                    type="button"
                    onClick={() => setTargetId(cand.id)}
                    className={`w-full rounded-xl border p-2.5 text-left transition ${
                      selected
                        ? 'border-mind-500 bg-mind-50/70 ring-2 ring-mind-200'
                        : 'border-transparent bg-surface hover:border-line-strong'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 text-xs font-bold text-ink">
                        {isS ? (
                          <Layers className="h-3.5 w-3.5 shrink-0 text-sun-600" />
                        ) : isK ? (
                          <BookOpen className="h-3.5 w-3.5 shrink-0 text-mind-600" />
                        ) : (
                          <Compass className="h-3.5 w-3.5 shrink-0 text-leaf-600" />
                        )}
                        <span className="truncate">{cand.title}</span>
                      </span>
                      <span className="shrink-0 text-[11px] font-semibold text-ink-muted">/{relFolder}</span>
                    </div>
                    <p className="mt-1 line-clamp-1 text-xs text-ink-muted">{cand.atomic_claim}</p>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Rationale */}
        <div>
          <label className="label" htmlFor="quick-link-rationale">
            关联说明（选填，悬浮预览时显示）
          </label>
          <input
            id="quick-link-rationale"
            value={rationale}
            onChange={(e) => setRationale(e.target.value)}
            placeholder="例如：该卡片完整推导了这个公式中的缩放系数与复杂度"
            className="input !text-sm"
          />
        </div>
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-line bg-surface px-5 py-3.5">
        <button type="button" onClick={onClose} disabled={saving} className="btn btn-outline btn-sm">
          取消
        </button>
        <button
          type="button"
          onClick={handleSubmit}
          disabled={saving || !targetId}
          className="btn btn-mind btn-press btn-sm"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
          创建下划虚线关联
        </button>
      </div>
    </Modal>
  );
}
