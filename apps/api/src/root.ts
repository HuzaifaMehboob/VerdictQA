import path from 'node:path';
import { findConfigFile } from '@qa/shared';

/** The repo root: the folder of the nearest qa.config.yaml, or `cwd` when there is none. */
export function repoRoot(cwd: string = process.cwd()): string {
  const config = findConfigFile(cwd);
  return config ? path.dirname(config) : cwd;
}
