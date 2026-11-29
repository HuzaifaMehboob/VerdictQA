import path from 'node:path';

/**
 * The GET /artifacts path of a stored screenshot: `/artifacts/<runId>/<file>`,
 * for a file inside that run's folder. `screenshot` is relative to the repo
 * root, as runs store it. Undefined for files outside the run folder (e.g.
 * runs from before week 8, which lived under runs/).
 */
export function artifactPath(
  { root, artifactsDir }: { root: string; artifactsDir: string },
  runId: string,
  screenshot: string,
): string | undefined {
  const inRun = path.relative(path.join(artifactsDir, runId), path.resolve(root, screenshot));
  if (!inRun || inRun.startsWith('..') || path.isAbsolute(inRun)) return undefined;
  return `/artifacts/${runId}/${inRun.split(path.sep).map(encodeURIComponent).join('/')}`;
}
