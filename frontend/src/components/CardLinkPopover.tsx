import { ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, BookOpen, Compass, Folder, Layers, Link2, Sparkles } from 'lucide-react';
import { CrystallizedNode, NodeEdge } from '../api';
import { getRelationMeta } from '../lib/relations';
import { RichMarkdown } from './RichMarkdown';

interface PopoverPos {
  top: number;
  left: number;
  placement: 'above' | 'below';
}

function computePopoverPos(rect: DOMRect): PopoverPos {
  const width = Math.min(340, window.innerWidth - 24);
  const spaceBelow = window.innerHeight - rect.bottom;
  const placement: 'above' | 'below' = spaceBelow < 240 && rect.top > 240 ? 'above' : 'below';
  const left = Math.max(12, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 12));
  const top = placement === 'below' ? rect.bottom + 8 : rect.top - 8;
  return { top, left, placement };
}

function CardPreviewPortal({
  edge,
  targetNode,
  pos,
  onMouseEnter,
  onMouseLeave,
  onJump,
}: {
  edge: NodeEdge;
  targetNode: CrystallizedNode | undefined;
  pos: PopoverPos;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onJump: () => void;
}) {
  const rel = getRelationMeta(edge.relation_type);
  const nodeType = targetNode?.node_type || edge.target_type || 'decision';
  const isKnowledge = nodeType === 'knowledge';
  const isSummary = nodeType === 'summary';
  const title = targetNode?.title || edge.target_title || '关联卡片';
  const folder = (targetNode?.folder_path || edge.target_folder || '').split('/').slice(1).join('/') || '核心认知';

  return createPortal(
    <div
      role="tooltip"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      style={{
        position: 'fixed',
        left: `${pos.left}px`,
        top: `${pos.top}px`,
        transform: pos.placement === 'above' ? 'translateY(-100%)' : 'none',
        width: 'min(340px, calc(100vw - 24px))',
      }}
      className="z-[70] rounded-2xl border border-line-strong bg-surface p-3.5 shadow-pop"
    >
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={`chip ${rel.chipClass} !py-0 !text-[11px]`}>
            <Link2 className="h-3 w-3" />
            {rel.label}
          </span>
          <span
            className={`chip !py-0 !text-[11px] ${
              isSummary ? 'chip-sun' : isKnowledge ? 'chip-mind' : 'chip-leaf'
            }`}
          >
            {isSummary ? (
              <Layers className="h-3 w-3" />
            ) : isKnowledge ? (
              <BookOpen className="h-3 w-3" />
            ) : (
              <Compass className="h-3 w-3" />
            )}
            {isSummary ? '总结' : isKnowledge ? '知识' : '决策'}
          </span>
        </div>
        <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-ink-faint">
          {edge.origin === 'ai' ? <Sparkles className="h-3 w-3 text-mind-500" /> : null}
          {edge.origin === 'ai' ? 'AI 关联' : '手动关联'}
        </span>
      </div>

      <div className="flex items-center gap-1 text-[11px] font-semibold text-ink-muted">
        <Folder className="h-3 w-3 text-clay-500" />
        <span className="truncate">/{folder}</span>
      </div>

      <div className="mt-0.5 text-sm leading-snug font-extrabold text-ink">{title}</div>

      {edge.rationale && (
        <div className="mt-2 rounded-xl border border-mind-100 bg-mind-50/70 px-2.5 py-1.5 text-xs font-medium text-mind-700">
          {edge.rationale}
        </div>
      )}

      {targetNode?.atomic_claim && (
        <div className="mt-2 max-h-28 overflow-y-auto rounded-xl bg-paper-2 px-2.5 py-2 text-xs">
          <RichMarkdown content={targetNode.atomic_claim} className="!text-xs" />
        </div>
      )}

      <div className="mt-2.5 flex items-center justify-end border-t border-line pt-2">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onJump();
          }}
          className="btn btn-soft-leaf btn-sm !px-2.5 !py-1 !text-xs"
        >
          跳转到该卡片
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>,
    document.body,
  );
}

/** Inline dashed-underline anchor inside Markdown text or KaTeX math blocks. */
export function CardAnchorSpan({
  edge,
  targetNode,
  isMath = false,
  onJump,
  children,
}: {
  edge: NodeEdge;
  targetNode: CrystallizedNode | undefined;
  isMath?: boolean;
  onJump?: (targetId: string) => void;
  children: ReactNode;
}) {
  const rel = getRelationMeta(edge.relation_type);
  const spanRef = useRef<HTMLSpanElement | null>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<PopoverPos | null>(null);
  const openTimer = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (openTimer.current !== null) {
      window.clearTimeout(openTimer.current);
      openTimer.current = null;
    }
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  // Close on outside click (for touch tap preview)
  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (spanRef.current && spanRef.current.contains(e.target as Node)) return;
      setOpen(false);
    };
    window.addEventListener('click', onDocClick);
    return () => window.removeEventListener('click', onDocClick);
  }, [open]);

  const showPopover = useCallback(() => {
    if (!spanRef.current) return;
    setPos(computePopoverPos(spanRef.current.getBoundingClientRect()));
    setOpen(true);
  }, []);

  const handleMouseEnter = () => {
    clearTimers();
    openTimer.current = window.setTimeout(showPopover, 120);
  };

  const handleMouseLeave = () => {
    clearTimers();
    closeTimer.current = window.setTimeout(() => setOpen(false), 180);
  };

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    const isTouch = window.matchMedia('(hover: none)').matches;
    if (isTouch && !open) {
      showPopover();
      return;
    }
    setOpen(false);
    onJump?.(edge.target_id);
  };

  return (
    <>
      <span
        ref={spanRef}
        role="button"
        tabIndex={0}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onClick={handleClick}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setOpen(false);
            onJump?.(edge.target_id);
          }
        }}
        className={`cursor-pointer transition-colors ${
          isMath
            ? `inline-block rounded-md border-b-2 border-dashed px-1 ${rel.underlineClass}`
            : `rounded-[3px] border-b-[1.5px] border-dashed pb-[1px] ${rel.underlineClass}`
        }`}
      >
        {children}
      </span>
      {open && pos && (
        <CardPreviewPortal
          edge={edge}
          targetNode={targetNode}
          pos={pos}
          onMouseEnter={clearTimers}
          onMouseLeave={handleMouseLeave}
          onJump={() => {
            setOpen(false);
            onJump?.(edge.target_id);
          }}
        />
      )}
    </>
  );
}

/** Dashed-border pill for card-level links, unmatched anchors, or backlinks. */
export function CardEdgeChip({
  edge,
  displayNode,
  direction = 'outgoing',
  onJump,
}: {
  edge: NodeEdge;
  displayNode: CrystallizedNode | undefined;
  direction?: 'outgoing' | 'incoming';
  onJump?: (nodeId: string) => void;
}) {
  const rel = getRelationMeta(edge.relation_type);
  const jumpId = direction === 'outgoing' ? edge.target_id : edge.source_id;
  const label =
    displayNode?.short_keyword ||
    displayNode?.title ||
    (direction === 'outgoing' ? edge.target_keyword || edge.target_title : edge.source_keyword || edge.source_title) ||
    '关联卡片';

  const btnRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<PopoverPos | null>(null);
  const openTimer = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (openTimer.current !== null) {
      window.clearTimeout(openTimer.current);
      openTimer.current = null;
    }
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const showPopover = useCallback(() => {
    if (!btnRef.current) return;
    setPos(computePopoverPos(btnRef.current.getBoundingClientRect()));
    setOpen(true);
  }, []);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onMouseEnter={() => {
          clearTimers();
          openTimer.current = window.setTimeout(showPopover, 120);
        }}
        onMouseLeave={() => {
          clearTimers();
          closeTimer.current = window.setTimeout(() => setOpen(false), 180);
        }}
        onClick={() => {
          setOpen(false);
          onJump?.(jumpId);
        }}
        className="inline-flex max-w-full items-center gap-1 rounded-xl border border-dashed border-mind-400/80 bg-surface px-2.5 py-1 text-xs font-bold text-ink-soft transition hover:border-mind-600 hover:bg-mind-50/70 hover:text-mind-700"
      >
        <Link2 className="h-3 w-3 shrink-0 text-mind-600" />
        <span className="text-[11px] font-semibold text-ink-muted">{rel.shortLabel}</span>
        <span className="truncate">{label}</span>
      </button>
      {open && pos && (
        <CardPreviewPortal
          edge={
            direction === 'outgoing'
              ? edge
              : {
                  ...edge,
                  target_id: edge.source_id,
                  target_title: edge.source_title,
                  target_keyword: edge.source_keyword,
                  target_folder: edge.source_folder,
                }
          }
          targetNode={displayNode}
          pos={pos}
          onMouseEnter={clearTimers}
          onMouseLeave={() => {
            clearTimers();
            closeTimer.current = window.setTimeout(() => setOpen(false), 180);
          }}
          onJump={() => {
            setOpen(false);
            onJump?.(jumpId);
          }}
        />
      )}
    </>
  );
}
