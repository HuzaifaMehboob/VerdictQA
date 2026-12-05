# Vendored tree-sitter grammars and queries

Binaries and queries copied from npm packages. Both grammar packages are MIT licensed; the
upstream `LICENSE` sits next to the binaries in `javascript/` and `typescript/` and must travel
with any copy.

## Grammar binaries

Obtained with `npm pack <package>@<version>`, then extracted from the tarball. The sha256 of each
vendored file equals the sha256 of the file inside the tarball.

| Vendored file                            | Package                         | Path inside the tarball               | sha256                                                             |
| ---------------------------------------- | ------------------------------- | ------------------------------------- | ------------------------------------------------------------------ |
| `javascript/tree-sitter-javascript.wasm` | `tree-sitter-javascript@0.25.0` | `package/tree-sitter-javascript.wasm` | `5fb488d0cabb4775a594bab85682de5ad6ce83c0d6ac997a9f82dd084d571240` |
| `typescript/tree-sitter-typescript.wasm` | `tree-sitter-typescript@0.23.2` | `package/tree-sitter-typescript.wasm` | `778025db5a8be0e70f8ccc3671e486dfeddd048c25d9e8a70c26de2e1bf6f97d` |
| `typescript/tree-sitter-tsx.wasm`        | `tree-sitter-typescript@0.23.2` | `package/tree-sitter-tsx.wasm`        | `79e5da75ea62855a0cd67177685f0164eac87d5f630b3cbe1e0a099751ad30f8` |

## Query files

| File                  | Contents                                         | sha256                                                             |
| --------------------- | ------------------------------------------------ | ------------------------------------------------------------------ |
| `javascript/tags.scm` | upstream JS tags plus VerdictQA additions        | `26d1dddd2fec7c3615570d52b5ca5947065a08324771820ae1966b7520d4c12d` |
| `typescript/tags.scm` | upstream JS and TS tags plus VerdictQA additions | `4fa0cb84673d4391a88e62c9f57cdc39c496907dbd986adf4f27492fb228eeb5` |
| `jsx.scm`             | VerdictQA JSX reference query                    | `3469cc0f6ed8042d0e269ef703bc9caaf3f802f4705a439a37ae5d14b7b44b89` |

`javascript/tags.scm` is upstream `tree-sitter-javascript@0.25.0` `package/queries/tags.scm` plus
VerdictQA additions. `typescript/tags.scm` is that same JavaScript query followed by upstream
`tree-sitter-typescript@0.23.2` `package/queries/tags.scm`, plus VerdictQA additions. `jsx.scm` is
written by VerdictQA.

## Updating

1. `npm pack tree-sitter-javascript@<ver> tree-sitter-typescript@<ver>` and extract both tarballs.
2. Copy the three `.wasm` files and each package's `LICENSE` over the vendored ones.
3. Re-concatenate the upstream `queries/tags.scm` files and re-apply the VerdictQA additions at the
   end of each `tags.scm`; update the version in its header comment.
4. Recompute the sha256 values above (`sha256sum`) and update this file.
5. Run the graph tests, including the golden and contract suites.
