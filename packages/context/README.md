# @qa/context

Codebase context for the code review. Phase 1 of `docs/full-codebase-context.md` builds on it.

- `src/core/`: the shared records (`SymbolRecord`, `ReferenceRecord`, `ImportEdge`) and the `Indexer` interface.
- `src/indexers/tree-sitter/`: the tree-sitter indexer (TS, TSX, JS, JSX): symbols with signatures and spans,
  references, and imports resolved to repo files. Grammars ship as `.wasm` files with their licenses, so there is
  no native build.

This layer was moved here from the code-graph draft (PR #27), which will import it from `@qa/context`
instead of keeping its own copy. The store, registry and database tables stay with the code graph.
