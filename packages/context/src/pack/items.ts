import type { LineRange } from './types.js';

/** What a piece of context is, most important first. */
export const ITEM_PRIORITY = {
  /** Base and head signature of a symbol whose change can break callers. */
  'changed-def': 1,
  /** Code that calls a symbol whose signature, export or existence changed. */
  caller: 2,
  /** A type named in a changed signature. */
  type: 3,
  /** Code that calls a symbol whose body changed. */
  'body-caller': 4,
  /** A test that uses a changed symbol. */
  test: 5,
} as const;

export type ItemKind = keyof typeof ITEM_PRIORITY;

export interface ContextItem {
  /** Stable: kind, file and lines. */
  id: string;
  kind: ItemKind;
  path: string;
  range: LineRange;
  text: string;
  /** A smaller version (e.g. the first lines only) used when the whole does not fit. */
  short?: string;
  /** The changed symbol this item is about (`ChangedSymbol.key`). */
  about: string;
}

export const itemId = (kind: ItemKind, path: string, range: LineRange) =>
  `${kind}:${path}:${range.start}-${range.end}`;
