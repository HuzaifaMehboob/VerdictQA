import { ITEM_PRIORITY, type ContextItem } from './items.js';
import { estimateTokens, type TokenCounter } from './tokens.js';

export interface PackedContext {
  items: ContextItem[];
  tokens: number;
  dropped: { id: string; kind: ContextItem['kind'] }[];
}

/**
 * Fills a token budget with the most important items first: an item that does
 * not fit is tried in its short form, then dropped. Items of the same file whose
 * lines overlap are sent once. The same input always gives the same pack.
 */
export function packContext(
  items: ContextItem[],
  maxTokens: number,
  count: TokenCounter = estimateTokens,
): PackedContext {
  const sorted = dedupe(items).sort(
    (a, b) =>
      ITEM_PRIORITY[a.kind] - ITEM_PRIORITY[b.kind] ||
      a.path.localeCompare(b.path) ||
      a.range.start - b.range.start ||
      a.id.localeCompare(b.id),
  );
  const kept: ContextItem[] = [];
  const dropped: PackedContext['dropped'] = [];
  let used = 0;
  for (const item of sorted) {
    const full = count(item.text);
    if (used + full <= maxTokens) {
      kept.push(item);
      used += full;
      continue;
    }
    const short = item.short === undefined ? undefined : count(item.short);
    if (short !== undefined && used + short <= maxTokens) {
      kept.push({ ...item, text: item.short! });
      used += short;
    } else {
      dropped.push({ id: item.id, kind: item.kind });
    }
  }
  return { items: kept, tokens: used, dropped };
}

/**
 * The same lines of a file are sent once: an item whose range lies inside a kept
 * item of the same file and kind group (snippets) is left out. Signatures are never merged.
 */
function dedupe(items: ContextItem[]): ContextItem[] {
  const byId = new Map<string, ContextItem>();
  for (const item of items) if (!byId.has(item.id)) byId.set(item.id, item);
  const unique = [...byId.values()];
  return unique.filter(
    (item) =>
      item.kind === 'changed-def' ||
      !unique.some(
        (other) =>
          other !== item &&
          other.kind !== 'changed-def' &&
          other.path === item.path &&
          other.range.start <= item.range.start &&
          other.range.end >= item.range.end &&
          (other.range.start !== item.range.start ||
            other.range.end !== item.range.end ||
            ITEM_PRIORITY[other.kind] < ITEM_PRIORITY[item.kind]),
      ),
  );
}
