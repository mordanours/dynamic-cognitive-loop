import { HTMLAttributes, useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import 'katex/dist/katex.min.css';
import { CrystallizedNode, NodeEdge } from '../api';
import { CardAnchorSpan } from './CardLinkPopover';

interface Props {
  content: string;
  className?: string;
  anchorEdges?: NodeEdge[];
  nodesById?: Map<string, CrystallizedNode>;
  onJumpToNode?: (targetNodeId: string) => void;
}

/** Normalize LaTeX \[...\] and \(...\) delimiters to $$...$$ / $...$ outside fenced code blocks. */
function normalizeMathDelimiters(text: string): string {
  const parts = text.split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part; // keep code spans/blocks untouched
      return part
        .replace(/\\\[([\s\S]*?)\\\]/g, (_, expr) => `\n$$\n${expr.trim()}\n$$\n`)
        .replace(/\\\((.+?)\\\)/g, (_, expr) => `$${expr.trim()}$`);
    })
    .join('');
}

interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

function getClassList(node: HastNode): string[] {
  const cls = node.properties?.className;
  if (Array.isArray(cls)) return cls.map(String);
  if (typeof cls === 'string') return cls.split(/\s+/);
  return [];
}

function extractAnnotationText(node: HastNode): string {
  if (node.tagName === 'annotation' && Array.isArray(node.children)) {
    return node.children.map((c) => c.value || '').join('');
  }
  if (!Array.isArray(node.children)) return '';
  for (const child of node.children) {
    const found = extractAnnotationText(child);
    if (found) return found;
  }
  return '';
}

function compactMath(s: string): string {
  return s.replace(/^\$+|\$+$/g, '').replace(/\s+/g, '').toLowerCase();
}

/**
 * Post-KaTeX rehype plugin:
 * 1) Matches anchors inside rendered KaTeX formulas via their <annotation> LaTeX source, wrapping the
 *    entire math block in a dashed-underline span without breaking KaTeX syntax.
 * 2) Matches anchors inside normal text nodes (skipping code/pre/a/math) with longest-match priority.
 */
function createRehypeCardAnchors(edges: NodeEdge[]) {
  const sorted = [...edges]
    .filter((e) => e.anchor_text && e.anchor_text.trim().length > 0)
    .sort((a, b) => b.anchor_text.trim().length - a.anchor_text.trim().length);

  if (sorted.length === 0) return null;

  const prepared = sorted.map((edge) => {
    const raw = edge.anchor_text.trim();
    const rawLower = raw.toLowerCase();
    const mathKey = compactMath(raw);
    return { edge, raw, rawLower, mathKey };
  });

  const SKIP_TAGS = new Set(['code', 'pre', 'a', 'script', 'style']);

  return () => (tree: HastNode) => {
    const walk = (parent: HastNode) => {
      if (!Array.isArray(parent.children)) return;
      const nextChildren: HastNode[] = [];

      for (const child of parent.children) {
        if (child.type === 'element') {
          const tag = child.tagName || '';
          if (SKIP_TAGS.has(tag) || child.properties?.['data-card-edge-id']) {
            nextChildren.push(child);
            continue;
          }

          const classes = getClassList(child);
          const isKatexNode = classes.includes('katex-display') || classes.includes('katex');
          if (isKatexNode) {
            const tex = extractAnnotationText(child);
            const normTex = compactMath(tex);
            const matched = normTex
              ? prepared.find(
                  (p) =>
                    p.mathKey.length >= 2 &&
                    (normTex.includes(p.mathKey) ||
                      (normTex.length >= 3 && p.mathKey.includes(normTex))),
                )
              : undefined;

            if (matched) {
              nextChildren.push({
                type: 'element',
                tagName: 'span',
                properties: {
                  'data-card-edge-id': matched.edge.id,
                  'data-card-math': '1',
                },
                children: [child],
              });
            } else {
              nextChildren.push(child);
            }
            continue; // never recurse into KaTeX internals
          }

          walk(child);
          nextChildren.push(child);
        } else if (child.type === 'text' && child.value) {
          const text = child.value;
          const lower = text.toLowerCase();
          // Collect non-overlapping matches (longest anchors checked first)
          const matches: { start: number; end: number; edge: NodeEdge }[] = [];
          const occupied = new Uint8Array(text.length);

          for (const p of prepared) {
            if (!p.rawLower) continue;
            let searchFrom = 0;
            while (searchFrom < lower.length) {
              const idx = lower.indexOf(p.rawLower, searchFrom);
              if (idx === -1) break;
              const end = idx + p.rawLower.length;
              let overlap = false;
              for (let k = idx; k < end; k++) {
                if (occupied[k]) {
                  overlap = true;
                  break;
                }
              }
              if (!overlap) {
                for (let k = idx; k < end; k++) occupied[k] = 1;
                matches.push({ start: idx, end, edge: p.edge });
              }
              searchFrom = end;
            }
          }

          if (matches.length === 0) {
            nextChildren.push(child);
          } else {
            matches.sort((a, b) => a.start - b.start);
            let cursor = 0;
            for (const m of matches) {
              if (m.start > cursor) {
                nextChildren.push({ type: 'text', value: text.slice(cursor, m.start) });
              }
              nextChildren.push({
                type: 'element',
                tagName: 'span',
                properties: { 'data-card-edge-id': m.edge.id },
                children: [{ type: 'text', value: text.slice(m.start, m.end) }],
              });
              cursor = m.end;
            }
            if (cursor < text.length) {
              nextChildren.push({ type: 'text', value: text.slice(cursor) });
            }
          }
        } else {
          nextChildren.push(child);
        }
      }

      parent.children = nextChildren;
    };

    walk(tree);
  };
}

/** Determine which outgoing edges have no text/formula anchor match on the card (so they render as fallback chips). */
export function getUnmatchedOutgoingEdges(node: CrystallizedNode, outgoingEdges: NodeEdge[]): NodeEdge[] {
  if (outgoingEdges.length === 0) return [];
  const corpusParts: string[] = [node.atomic_claim || ''];
  for (const rb of node.rich_blocks || []) {
    if (rb.title) corpusParts.push(rb.title);
    if (rb.markdown) corpusParts.push(rb.markdown);
  }
  for (const v of Object.values(node.payload || {})) {
    corpusParts.push(typeof v === 'string' ? v : JSON.stringify(v));
  }
  const fullText = corpusParts.join('\n');
  const fullLower = fullText.toLowerCase();
  const fullCompact = fullText.replace(/\s+/g, '').toLowerCase();

  return outgoingEdges.filter((e) => {
    const raw = (e.anchor_text || '').trim();
    if (!raw) return true;
    if (fullLower.includes(raw.toLowerCase())) return false;
    const mathKey = compactMath(raw);
    if (mathKey.length >= 2 && fullCompact.includes(mathKey)) return false;
    return true;
  });
}

/** Markdown with @tailwindcss/typography + KaTeX math rendering + semantic dashed-underline card anchors. */
export function RichMarkdown({ content, className = '', anchorEdges, nodesById, onJumpToNode }: Props) {
  const normalized = normalizeMathDelimiters(content);

  const edgeById = useMemo(() => {
    const map = new Map<string, NodeEdge>();
    for (const e of anchorEdges || []) map.set(e.id, e);
    return map;
  }, [anchorEdges]);

  const rehypePlugins = useMemo(() => {
    const base: unknown[] = [[rehypeKatex, { throwOnError: false, strict: false }]];
    if (anchorEdges && anchorEdges.length > 0) {
      const plugin = createRehypeCardAnchors(anchorEdges);
      if (plugin) base.push(plugin);
    }
    return base;
  }, [anchorEdges]);

  return (
    <div
      className={`prose prose-sm max-w-none text-ink-soft prose-headings:font-extrabold prose-headings:text-ink prose-p:my-1.5 prose-p:leading-relaxed prose-a:text-leaf-700 prose-strong:text-ink prose-li:my-0.5 prose-ul:my-1.5 prose-ol:my-1.5 prose-blockquote:border-l-leaf-300 prose-blockquote:text-ink-muted prose-hr:border-line ${className}`}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        rehypePlugins={rehypePlugins as any}
        components={{
          table: ({ children }) => (
            <div className="not-prose my-2 w-full overflow-x-auto rounded-xl border border-line bg-surface">
              <table className="w-full border-collapse text-left text-sm">{children}</table>
            </div>
          ),
          thead: ({ children }) => <thead className="bg-paper-2 text-ink">{children}</thead>,
          th: ({ children }) => (
            <th className="border-b border-line px-3 py-2 font-bold whitespace-nowrap">{children}</th>
          ),
          td: ({ children }) => <td className="border-b border-line/70 px-3 py-2 align-top text-ink-soft">{children}</td>,
          code: ({ children }) => (
            <code className="rounded-md bg-paper-3 px-1.5 py-0.5 text-[0.85em] font-semibold text-clay-700 before:content-none after:content-none">
              {children}
            </code>
          ),
          span: (
            spanProps: HTMLAttributes<HTMLSpanElement> & {
              node?: unknown;
              'data-card-edge-id'?: string;
              'data-card-math'?: string;
            },
          ) => {
            const edgeId = spanProps['data-card-edge-id'];
            if (edgeId) {
              const edge = edgeById.get(edgeId);
              if (edge) {
                const isMath = spanProps['data-card-math'] === '1';
                return (
                  <CardAnchorSpan
                    edge={edge}
                    targetNode={nodesById?.get(edge.target_id)}
                    isMath={isMath}
                    onJump={onJumpToNode}
                  >
                    {spanProps.children}
                  </CardAnchorSpan>
                );
              }
            }
            const { node: _node, ...rest } = spanProps;
            void _node;
            return <span {...rest}>{spanProps.children}</span>;
          },
        }}
      >
        {normalized}
      </ReactMarkdown>
    </div>
  );
}
