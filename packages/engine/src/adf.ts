/**
 * Atlassian Document Format (ADF) → plain text.
 *
 * Jira Cloud's v3 API returns rich-text fields (like `description`) as an ADF
 * JSON tree. We render it as light Markdown-ish text so that later steps (and
 * people) can read it:
 *
 *   heading      → "## Title"   (one `#` per level)
 *   bulletList   → "- item"     (nested lists indented by two spaces)
 *   orderedList  → "1. item"
 *   taskList     → "- [ ] item" / "- [x] item"
 *   codeBlock    → fenced with ```
 *   blockquote   → "> line"
 *   rule         → "---"
 *
 * Inline marks (bold, italic, links) are dropped; link URLs are kept for
 * inline cards. Unknown node types fall back to their children's text, so
 * new Atlassian node types degrade gracefully instead of disappearing.
 */

export interface AdfNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: AdfNode[];
  marks?: { type: string; attrs?: Record<string, unknown> }[];
}

const INDENT = '  ';

export function adfToText(doc: AdfNode | string | null | undefined): string {
  if (!doc) return '';
  if (typeof doc === 'string') return doc; // v2 API / plain-text descriptions
  const blocks = renderBlocks(doc.content ?? [], 0);
  return blocks
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Renders block-level children, returning one string per block. */
function renderBlocks(nodes: AdfNode[], depth: number): string[] {
  const out: string[] = [];
  for (const node of nodes) {
    const rendered = renderBlock(node, depth);
    if (rendered.trim() !== '') out.push(rendered);
  }
  return out;
}

function renderBlock(node: AdfNode, depth: number): string {
  switch (node.type) {
    case 'paragraph':
      return renderInline(node.content);

    case 'heading': {
      const level = clamp(Number(node.attrs?.level ?? 1), 1, 6);
      return `${'#'.repeat(level)} ${renderInline(node.content)}`;
    }

    case 'bulletList':
      return renderList(node, depth, () => '- ');

    case 'orderedList': {
      const start = Number(node.attrs?.order ?? 1);
      return renderList(node, depth, (index) => `${start + index}. `);
    }

    case 'taskList':
      return renderList(node, depth, (_index, item) =>
        item.attrs?.state === 'DONE' ? '- [x] ' : '- [ ] ',
      );

    case 'codeBlock': {
      const language = typeof node.attrs?.language === 'string' ? node.attrs.language : '';
      return `\`\`\`${language}\n${renderInline(node.content)}\n\`\`\``;
    }

    case 'blockquote':
      return renderBlocks(node.content ?? [], depth)
        .join('\n\n')
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n');

    case 'rule':
      return '---';

    case 'table':
      return (node.content ?? [])
        .map((row) =>
          (row.content ?? [])
            .map((cell) =>
              renderBlocks(cell.content ?? [], 0)
                .join(' ')
                .trim(),
            )
            .join(' | '),
        )
        .join('\n');

    case 'media':
    case 'mediaSingle':
    case 'mediaGroup':
      return '';

    default:
      // panel, expand, nestedExpand, layoutSection, decisionList, ... → just their content.
      if (node.content?.some(isBlockNode)) {
        return renderBlocks(node.content, depth).join('\n\n');
      }
      return renderInline(node.content ?? [node]);
  }
}

function renderList(
  list: AdfNode,
  depth: number,
  marker: (index: number, item: AdfNode) => string,
): string {
  const indent = INDENT.repeat(depth);
  const lines: string[] = [];

  (list.content ?? []).forEach((item, index) => {
    const prefix = `${indent}${marker(index, item)}`;
    const children = item.content ?? [];

    // taskItem holds inline nodes directly; listItem holds paragraphs and nested lists.
    if (!children.some(isBlockNode)) {
      lines.push(prefix + oneLine(renderInline(children)));
      return;
    }

    const textParts: string[] = [];
    const nested: string[] = [];
    for (const child of children) {
      if (isListNode(child)) nested.push(renderBlock(child, depth + 1));
      else textParts.push(oneLine(renderBlock(child, depth + 1)));
    }
    lines.push(prefix + textParts.filter(Boolean).join(' '));
    lines.push(...nested);
  });

  return lines.join('\n');
}

function renderInline(nodes: AdfNode[] | undefined): string {
  if (!nodes) return '';
  return nodes.map(renderInlineNode).join('');
}

function renderInlineNode(node: AdfNode): string {
  switch (node.type) {
    case 'text':
      return node.text ?? '';
    case 'hardBreak':
      return '\n';
    case 'mention':
      return String(node.attrs?.text ?? '@someone');
    case 'emoji':
      return String(node.attrs?.text ?? node.attrs?.shortName ?? '');
    case 'inlineCard':
    case 'blockCard':
      return String(node.attrs?.url ?? '');
    case 'status':
      return `[${String(node.attrs?.text ?? '')}]`;
    case 'date': {
      const timestamp = Number(node.attrs?.timestamp);
      return Number.isFinite(timestamp) ? new Date(timestamp).toISOString().slice(0, 10) : '';
    }
    default:
      return renderInline(node.content);
  }
}

const BLOCK_TYPES = new Set([
  'paragraph',
  'heading',
  'bulletList',
  'orderedList',
  'taskList',
  'codeBlock',
  'blockquote',
  'rule',
  'table',
  'panel',
  'expand',
  'nestedExpand',
  'mediaSingle',
  'mediaGroup',
  'decisionList',
  'layoutSection',
]);

function isBlockNode(node: AdfNode): boolean {
  return BLOCK_TYPES.has(node.type);
}

function isListNode(node: AdfNode): boolean {
  return node.type === 'bulletList' || node.type === 'orderedList' || node.type === 'taskList';
}

function oneLine(text: string): string {
  return text.replace(/\s*\n\s*/g, ' ').trim();
}

function clamp(value: number, min: number, max: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;
}
