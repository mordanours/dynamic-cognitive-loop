import { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Compass,
  Eye,
  EyeOff,
  Layers,
  Loader2,
  Pencil,
  Plus,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { api, CrystallizedNode, DomainSlug, NodeType, RichBlock } from '../api';
import { RichMarkdown } from './RichMarkdown';
import { IconBadge, Modal } from './ui/Modal';

type PayloadValueMode = 'text' | 'list' | 'json';

interface PayloadEntry {
  uid: string;
  key: string;
  mode: PayloadValueMode;
  textValue: string;
  listItems: string[];
}

function makeUid() {
  return Math.random().toString(36).slice(2, 10);
}

function payloadToEntries(payload: Record<string, unknown> | undefined): PayloadEntry[] {
  if (!payload) return [];
  return Object.entries(payload).map(([key, val]) => {
    if (Array.isArray(val) && val.every((item) => typeof item !== 'object' || item === null)) {
      return {
        uid: makeUid(),
        key,
        mode: 'list',
        textValue: '',
        listItems: val.map((item) => String(item ?? '')),
      };
    }
    if (typeof val === 'string') {
      return {
        uid: makeUid(),
        key,
        mode: 'text',
        textValue: val,
        listItems: [],
      };
    }
    return {
      uid: makeUid(),
      key,
      mode: 'json',
      textValue: JSON.stringify(val, null, 2),
      listItems: [],
    };
  });
}

function entriesToPayload(entries: PayloadEntry[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const entry of entries) {
    const cleanKey = entry.key.trim();
    if (!cleanKey) continue;
    if (entry.mode === 'text') {
      out[cleanKey] = entry.textValue;
    } else if (entry.mode === 'list') {
      out[cleanKey] = entry.listItems.map((s) => s.trim()).filter(Boolean);
    } else {
      const raw = entry.textValue.trim();
      if (!raw) {
        out[cleanKey] = {};
      } else {
        try {
          out[cleanKey] = JSON.parse(raw);
        } catch {
          throw new Error(`结构化字段「${cleanKey}」的 JSON 格式不合法，请检查括号与引号`);
        }
      }
    }
  }
  return out;
}

interface Props {
  open: boolean;
  /** Non-null when editing an existing node; null when creating a new card manually. */
  node: CrystallizedNode | null;
  domainSlug: DomainSlug | null;
  defaultFolderPath: string;
  defaultNodeType?: NodeType;
  folderPaths: string[];
  onClose: () => void;
  onSaved: (saved: CrystallizedNode, mode: 'create' | 'edit') => Promise<void> | void;
  onDeleted: (nodeId: string, title: string) => Promise<void> | void;
}

export function NodeEditorModal({
  open,
  node,
  domainSlug,
  defaultFolderPath,
  defaultNodeType = 'decision',
  folderPaths,
  onClose,
  onSaved,
  onDeleted,
}: Props) {
  const isEdit = node !== null;

  const [nodeType, setNodeType] = useState<NodeType>('decision');
  const [folderPath, setFolderPath] = useState('核心认知');
  const [shortKeyword, setShortKeyword] = useState('');
  const [title, setTitle] = useState('');
  const [atomicClaim, setAtomicClaim] = useState('');
  const [richBlocks, setRichBlocks] = useState<RichBlock[]>([]);
  const [payloadEntries, setPayloadEntries] = useState<PayloadEntry[]>([]);
  const [confidence, setConfidence] = useState(0.8);
  const [conversionWeight, setConversionWeight] = useState(0.5);

  const [previewMarkdown, setPreviewMarkdown] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setConfirmDelete(false);
    setPreviewMarkdown(false);
    if (node) {
      const rel = (node.folder_path || `${node.domain_slug}/核心认知`).split('/').slice(1).join('/') || '核心认知';
      setNodeType(node.node_type);
      setFolderPath(rel);
      setShortKeyword(node.short_keyword || '');
      setTitle(node.title || '');
      setAtomicClaim(node.atomic_claim || '');
      setRichBlocks((node.rich_blocks || []).map((b) => ({ title: b.title, markdown: b.markdown })));
      setPayloadEntries(payloadToEntries(node.payload));
      setConfidence(node.confidence ?? 0.8);
      setConversionWeight(node.conversion_weight ?? 0.5);
    } else {
      setNodeType(defaultNodeType);
      setFolderPath(defaultFolderPath || '核心认知');
      setShortKeyword('');
      setTitle('');
      setAtomicClaim('');
      setRichBlocks([]);
      setPayloadEntries([]);
      setConfidence(0.8);
      setConversionWeight(0.5);
    }
  }, [open, node, defaultFolderPath, defaultNodeType]);

  const effectiveFolders = Array.from(new Set([folderPath, ...folderPaths].filter(Boolean)));

  const handleAddRichBlock = () => {
    setRichBlocks((prev) => [...prev, { title: '', markdown: '' }]);
  };

  const handleUpdateRichBlock = (idx: number, patch: Partial<RichBlock>) => {
    setRichBlocks((prev) => prev.map((b, i) => (i === idx ? { ...b, ...patch } : b)));
  };

  const handleMoveRichBlock = (idx: number, dir: -1 | 1) => {
    setRichBlocks((prev) => {
      const next = [...prev];
      const target = idx + dir;
      if (target < 0 || target >= next.length) return prev;
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
  };

  const handleRemoveRichBlock = (idx: number) => {
    setRichBlocks((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleAddPayloadField = () => {
    setPayloadEntries((prev) => [
      ...prev,
      { uid: makeUid(), key: '', mode: 'text', textValue: '', listItems: [''] },
    ]);
  };

  const handleUpdatePayloadEntry = (uid: string, patch: Partial<PayloadEntry>) => {
    setPayloadEntries((prev) => prev.map((e) => (e.uid === uid ? { ...e, ...patch } : e)));
  };

  const handleSwitchPayloadMode = (entry: PayloadEntry, nextMode: PayloadValueMode) => {
    if (entry.mode === nextMode) return;
    if (nextMode === 'list') {
      const items =
        entry.mode === 'text'
          ? entry.textValue
              .split('\n')
              .map((s) => s.trim())
              .filter(Boolean)
          : (() => {
              try {
                const parsed = JSON.parse(entry.textValue);
                return Array.isArray(parsed) ? parsed.map((x) => String(x)) : [entry.textValue];
              } catch {
                return [entry.textValue];
              }
            })();
      handleUpdatePayloadEntry(entry.uid, {
        mode: 'list',
        listItems: items.length > 0 ? items : [''],
      });
    } else if (nextMode === 'text') {
      const text =
        entry.mode === 'list' ? entry.listItems.filter(Boolean).join('\n') : entry.textValue;
      handleUpdatePayloadEntry(entry.uid, { mode: 'text', textValue: text });
    } else {
      const jsonVal =
        entry.mode === 'list'
          ? JSON.stringify(entry.listItems.filter(Boolean), null, 2)
          : entry.textValue || '{}';
      handleUpdatePayloadEntry(entry.uid, { mode: 'json', textValue: jsonVal });
    }
  };

  const handleRemovePayloadEntry = (uid: string) => {
    setPayloadEntries((prev) => prev.filter((e) => e.uid !== uid));
  };

  const handleApplyPresetFields = (preset: 'decision' | 'knowledge') => {
    const existingKeys = new Set(payloadEntries.map((e) => e.key.trim()));
    const additions: PayloadEntry[] =
      preset === 'decision'
        ? [
            { uid: makeUid(), key: '适用条件 (If)', mode: 'text', textValue: '', listItems: [] },
            { uid: makeUid(), key: '执行动作 (Then)', mode: 'text', textValue: '', listItems: [] },
            { uid: makeUid(), key: '避坑边界', mode: 'list', textValue: '', listItems: [''] },
          ]
        : [
            { uid: makeUid(), key: '核心机制', mode: 'text', textValue: '', listItems: [] },
            { uid: makeUid(), key: '直观类比', mode: 'text', textValue: '', listItems: [] },
            { uid: makeUid(), key: '关键要点', mode: 'list', textValue: '', listItems: [''] },
          ];
    const filtered = additions.filter((a) => !existingKeys.has(a.key));
    if (filtered.length > 0) {
      setPayloadEntries((prev) => [...prev, ...filtered]);
    }
  };

  const handleSave = async () => {
    const cleanTitle = title.trim();
    const cleanClaim = atomicClaim.trim();
    if (!cleanTitle) {
      setError('请填写卡片标题');
      return;
    }
    if (!cleanClaim) {
      setError('请填写核心命题 / 正文');
      return;
    }

    let builtPayload: Record<string, unknown>;
    try {
      builtPayload = entriesToPayload(payloadEntries);
    } catch (e) {
      setError((e as Error).message);
      return;
    }

    const cleanBlocks = richBlocks
      .map((b) => ({ title: b.title.trim() || '补充内容', markdown: b.markdown.trim() }))
      .filter((b) => b.markdown.length > 0 || b.title !== '补充内容');

    setSaving(true);
    setError(null);
    try {
      if (isEdit && node) {
        const updated = await api.updateNode(node.id, {
          node_type: nodeType,
          folder_path: folderPath,
          short_keyword: shortKeyword.trim() || cleanTitle.slice(0, 16),
          title: cleanTitle,
          atomic_claim: cleanClaim,
          payload: builtPayload,
          rich_blocks: cleanBlocks,
          confidence,
          conversion_weight: conversionWeight,
        });
        await onSaved(updated, 'edit');
      } else {
        if (!domainSlug) {
          setError('未选择目标领域');
          setSaving(false);
          return;
        }
        const created = await api.createNode({
          domain_slug: domainSlug,
          node_type: nodeType,
          folder_path: folderPath,
          short_keyword: shortKeyword.trim() || cleanTitle.slice(0, 16),
          title: cleanTitle,
          atomic_claim: cleanClaim,
          payload: builtPayload,
          rich_blocks: cleanBlocks,
          confidence,
          conversion_weight: conversionWeight,
        });
        await onSaved(created, 'create');
      }
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!node) return;
    setDeleting(true);
    setError(null);
    try {
      await api.deleteNode(node.id);
      await onDeleted(node.id, node.title);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      maxWidth="sm:max-w-3xl"
      title={isEdit ? '编辑认知卡片' : '手动新建卡片'}
      icon={
        <IconBadge tone={isEdit ? 'clay' : 'leaf'}>
          {isEdit ? <Pencil className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
        </IconBadge>
      }
      headerExtra={
        <button
          type="button"
          onClick={() => setPreviewMarkdown((v) => !v)}
          className={`btn btn-sm ${previewMarkdown ? 'btn-soft-mind' : 'btn-ghost'}`}
          title="预览 Markdown 与 LaTeX 数学公式渲染效果"
        >
          {previewMarkdown ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          {previewMarkdown ? '退出预览' : '预览渲染'}
        </button>
      }
    >
      <div className="flex-1 space-y-5 overflow-y-auto p-5">
        {error && (
          <div className="rounded-2xl border border-coral-600/20 bg-coral-50 px-3.5 py-2.5 text-sm font-semibold text-coral-700">
            {error}
          </div>
        )}

        {/* Row 1: Type + Folder */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <span className="label">卡片类型</span>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: 'decision', label: '决策类', icon: Compass, activeClass: 'btn-soft-leaf' },
                  { id: 'knowledge', label: '知识类', icon: BookOpen, activeClass: 'btn-soft-mind' },
                  { id: 'summary', label: '总结类', icon: Layers, activeClass: 'btn-soft-sun' },
                ] as const
              ).map((opt) => {
                const Icon = opt.icon;
                const active = nodeType === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setNodeType(opt.id)}
                    className={`btn btn-sm justify-center ${active ? opt.activeClass : 'btn-outline'}`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="label" htmlFor="node-folder-select">
              所属目录
            </label>
            <select
              id="node-folder-select"
              value={folderPath}
              onChange={(e) => setFolderPath(e.target.value)}
              className="input"
            >
              {effectiveFolders.map((p) => (
                <option key={p} value={p}>
                  /{p}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Row 2: Title + Keyword */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label className="label" htmlFor="node-title-input">
              卡片标题 <span className="text-coral-600">*</span>
            </label>
            <input
              id="node-title-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：Attention Scaled Dot-Product 核心公式与工程直觉"
              className="input"
            />
          </div>
          <div>
            <label className="label" htmlFor="node-kw-input">
              精炼短关键词
            </label>
            <input
              id="node-kw-input"
              value={shortKeyword}
              onChange={(e) => setShortKeyword(e.target.value)}
              placeholder="用于知识树展示（选填）"
              className="input"
            />
          </div>
        </div>

        {/* Row 3: Atomic claim */}
        <div>
          <div className="mb-1 flex items-center justify-between gap-2">
            <label className="label !mb-0" htmlFor="node-claim-input">
              核心命题 / 卡片正文 <span className="text-coral-600">*</span>
            </label>
            <span className="text-xs text-ink-muted">支持 Markdown 与 $...$ / $$...$$ 公式</span>
          </div>
          {previewMarkdown ? (
            <div className="min-h-[88px] rounded-2xl border border-line bg-paper-2 p-3.5">
              {atomicClaim.trim() ? (
                <RichMarkdown content={atomicClaim} />
              ) : (
                <span className="text-sm text-ink-faint">（暂无内容）</span>
              )}
            </div>
          ) : (
            <textarea
              id="node-claim-input"
              rows={3}
              value={atomicClaim}
              onChange={(e) => setAtomicClaim(e.target.value)}
              placeholder="输入核心命题、决策规则或总结正文..."
              className="input resize-y"
            />
          )}
        </div>

        {/* Row 4: Rich blocks (add / edit / reorder / delete) */}
        <div className="space-y-2.5 rounded-2xl border border-line bg-paper p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-extrabold text-ink">内容分区（详细条目 / 表格 / 公式块）</div>
              <div className="text-xs text-ink-muted">可自由新增、排序、修改或删除卡片中的内容区块</div>
            </div>
            <button type="button" onClick={handleAddRichBlock} className="btn btn-soft-clay btn-sm">
              <Plus className="h-3.5 w-3.5" />
              添加内容分区
            </button>
          </div>

          {richBlocks.length === 0 ? (
            <div className="rounded-xl border border-dashed border-line-strong py-3 text-center text-xs text-ink-muted">
              暂无内容分区，点击右上方「添加内容分区」即可补充多段正文、公式或 Markdown 表格。
            </div>
          ) : (
            <div className="space-y-3">
              {richBlocks.map((block, idx) => (
                <div key={idx} className="space-y-2 rounded-2xl border border-line bg-surface p-3">
                  <div className="flex items-center gap-2">
                    <input
                      value={block.title}
                      onChange={(e) => handleUpdateRichBlock(idx, { title: e.target.value })}
                      placeholder={`分区 ${idx + 1} 标题（如：逻辑分区 / 代码或公式推导）`}
                      className="input !py-1.5 !text-sm font-bold"
                    />
                    <button
                      type="button"
                      onClick={() => handleMoveRichBlock(idx, -1)}
                      disabled={idx === 0}
                      className="icon-btn"
                      title="上移分区"
                    >
                      <ArrowUp className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleMoveRichBlock(idx, 1)}
                      disabled={idx === richBlocks.length - 1}
                      className="icon-btn"
                      title="下移分区"
                    >
                      <ArrowDown className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemoveRichBlock(idx)}
                      className="icon-btn text-coral-600 hover:bg-coral-50 hover:text-coral-700"
                      title="删除该分区"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                  {previewMarkdown ? (
                    <div className="rounded-xl bg-paper-2 p-3">
                      <RichMarkdown content={block.markdown} />
                    </div>
                  ) : (
                    <textarea
                      rows={4}
                      value={block.markdown}
                      onChange={(e) => handleUpdateRichBlock(idx, { markdown: e.target.value })}
                      placeholder="输入该分区的 Markdown 内容、列表、表格或公式..."
                      className="input resize-y !text-sm"
                    />
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Row 5: Structured payload fields (add / edit / delete) */}
        <div className="space-y-2.5 rounded-2xl border border-line bg-paper p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-extrabold text-ink">结构化字段（展开区内容）</div>
              <div className="text-xs text-ink-muted">支持文本、条目列表与 JSON 结构，随时增删改任意字段</div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {!isEdit && payloadEntries.length === 0 && (
                <button
                  type="button"
                  onClick={() => handleApplyPresetFields(nodeType === 'knowledge' ? 'knowledge' : 'decision')}
                  className="btn btn-soft-leaf btn-sm"
                >
                  套用{nodeType === 'knowledge' ? '知识' : '决策'}字段模板
                </button>
              )}
              <button type="button" onClick={handleAddPayloadField} className="btn btn-soft-mind btn-sm">
                <Plus className="h-3.5 w-3.5" />
                新增字段
              </button>
            </div>
          </div>

          {payloadEntries.length === 0 ? (
            <div className="rounded-xl border border-dashed border-line-strong py-3 text-center text-xs text-ink-muted">
              暂无结构化字段，可点击「新增字段」自定义键值对或条目清单。
            </div>
          ) : (
            <div className="space-y-2.5">
              {payloadEntries.map((entry) => (
                <div key={entry.uid} className="space-y-2 rounded-2xl border border-line bg-surface p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      value={entry.key}
                      onChange={(e) => handleUpdatePayloadEntry(entry.uid, { key: e.target.value })}
                      placeholder="字段名（如：core_hypothesis / 适用边界）"
                      className="input min-w-[140px] flex-1 !py-1.5 !text-sm font-bold"
                    />
                    <select
                      value={entry.mode}
                      onChange={(e) => handleSwitchPayloadMode(entry, e.target.value as PayloadValueMode)}
                      className="rounded-xl border border-line bg-paper px-2.5 py-1.5 text-xs font-bold text-ink-soft outline-none focus:border-leaf-400"
                    >
                      <option value="text">文本</option>
                      <option value="list">条目列表</option>
                      <option value="json">JSON</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => handleRemovePayloadEntry(entry.uid)}
                      className="icon-btn text-coral-600 hover:bg-coral-50 hover:text-coral-700"
                      title="删除字段"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>

                  {entry.mode === 'text' && (
                    <textarea
                      rows={2}
                      value={entry.textValue}
                      onChange={(e) => handleUpdatePayloadEntry(entry.uid, { textValue: e.target.value })}
                      placeholder="输入字段文本内容..."
                      className="input resize-y !text-sm"
                    />
                  )}

                  {entry.mode === 'list' && (
                    <div className="space-y-1.5">
                      {entry.listItems.map((item, itemIdx) => (
                        <div key={itemIdx} className="flex items-center gap-1.5">
                          <input
                            value={item}
                            onChange={(e) => {
                              const next = [...entry.listItems];
                              next[itemIdx] = e.target.value;
                              handleUpdatePayloadEntry(entry.uid, { listItems: next });
                            }}
                            placeholder={`条目 ${itemIdx + 1}`}
                            className="input !py-1.5 !text-sm"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              const next = entry.listItems.filter((_, i) => i !== itemIdx);
                              handleUpdatePayloadEntry(entry.uid, {
                                listItems: next.length > 0 ? next : [''],
                              });
                            }}
                            className="icon-btn shrink-0"
                            title="删除该条目"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                      <button
                        type="button"
                        onClick={() =>
                          handleUpdatePayloadEntry(entry.uid, { listItems: [...entry.listItems, ''] })
                        }
                        className="btn btn-ghost btn-sm !px-2 !text-xs"
                      >
                        <Plus className="h-3 w-3" />
                        新增一条
                      </button>
                    </div>
                  )}

                  {entry.mode === 'json' && (
                    <textarea
                      rows={3}
                      value={entry.textValue}
                      onChange={(e) => handleUpdatePayloadEntry(entry.uid, { textValue: e.target.value })}
                      placeholder='{"key": "value"}'
                      className="input resize-y font-mono !text-xs"
                    />
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Row 6: Confidence & Conversion Weight */}
        <div className="grid grid-cols-1 gap-4 rounded-2xl border border-line bg-paper p-3.5 sm:grid-cols-2">
          <div>
            <div className="mb-1 flex items-center justify-between text-xs font-bold text-ink-soft">
              <span>可信度</span>
              <span className="tabular-nums text-sun-700">{Math.round(confidence * 100)}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(confidence * 100)}
              onChange={(e) => setConfidence(Number(e.target.value) / 100)}
              className="w-full accent-amber-500"
            />
          </div>
          <div>
            <div className="mb-1 flex items-center justify-between text-xs font-bold text-ink-soft">
              <span>效用权重</span>
              <span className="tabular-nums text-leaf-700">{Math.round(conversionWeight * 100)}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(conversionWeight * 100)}
              onChange={(e) => setConversionWeight(Number(e.target.value) / 100)}
              className="w-full accent-emerald-600"
            />
          </div>
        </div>
      </div>

      {/* Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-surface px-5 py-3.5">
        <div>
          {isEdit && !confirmDelete && (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              disabled={saving || deleting}
              className="btn btn-ghost btn-sm text-coral-600 hover:bg-coral-50 hover:text-coral-700"
            >
              <Trash2 className="h-4 w-4" />
              删除卡片
            </button>
          )}
          {isEdit && confirmDelete && (
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-coral-700">确认永久删除该卡片？</span>
              <button
                type="button"
                onClick={handleDelete}
                disabled={deleting}
                className="btn btn-danger btn-press btn-sm"
              >
                {deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                确认删除
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                disabled={deleting}
                className="btn btn-ghost btn-sm"
              >
                取消
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button type="button" onClick={onClose} disabled={saving || deleting} className="btn btn-outline btn-sm">
            取消
          </button>
          <button type="button" onClick={handleSave} disabled={saving || deleting} className="btn btn-primary btn-press btn-sm">
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {isEdit ? '保存修改' : '创建卡片'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
