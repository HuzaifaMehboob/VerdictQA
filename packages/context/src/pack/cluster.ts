/** A changed file as clustering sees it. */
export interface ClusterInput {
  path: string;
  /** What the file costs in the prompt (characters of its numbered diff). */
  size: number;
}

/** Changed files that import each other: they belong in the same reviewer call. */
export interface ImportLink {
  from: string;
  to: string;
}

export interface ReviewCluster {
  /** Stable across runs: the cluster's sorted paths. */
  id: string;
  paths: string[];
  /** linked: holds files that import each other; single: unlinked files packed together; oversize: one file over the limit. */
  reason: 'linked' | 'single' | 'oversize';
}

/**
 * Groups changed files into reviewer calls: files linked by imports stay together
 * when they fit, then groups are packed in order up to `maxSize`. A file over
 * `maxSize` gets a cluster of its own (the review splits its diff). `files` must be
 * in review order; the clusters keep it.
 */
export function clusterFiles(
  files: ClusterInput[],
  links: ImportLink[],
  maxSize: number,
): ReviewCluster[] {
  const index = new Map(files.map((file, i) => [file.path, i]));
  const parent = files.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  for (const { from, to } of links) {
    const a = index.get(from);
    const b = index.get(to);
    if (a === undefined || b === undefined) continue;
    const [ra, rb] = [find(a), find(b)];
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  }

  // Components in the order of their first file.
  const components = new Map<number, ClusterInput[]>();
  files.forEach((file, i) => {
    const root = find(i);
    components.set(root, [...(components.get(root) ?? []), file]);
  });

  const clusters: ReviewCluster[] = [];
  let open: { files: ClusterInput[]; size: number; linked: boolean } | undefined;
  const close = () => {
    if (open?.files.length) clusters.push(cluster(open.files, open.linked ? 'linked' : 'single'));
    open = undefined;
  };

  for (const component of components.values()) {
    const linked = component.length > 1;
    for (const part of fit(component, maxSize)) {
      if (part.length === 1 && part[0]!.size > maxSize) {
        close();
        clusters.push(cluster(part, 'oversize'));
        continue;
      }
      const size = sum(part);
      if (open && open.size + size > maxSize) close();
      open ??= { files: [], size: 0, linked: false };
      open.files.push(...part);
      open.size += size;
      open.linked ||= linked;
    }
  }
  close();
  return clusters;
}

/** Splits a component that is too big into runs that fit, in order; oversize files stand alone. */
function fit(component: ClusterInput[], maxSize: number): ClusterInput[][] {
  if (sum(component) <= maxSize) return [component];
  const parts: ClusterInput[][] = [];
  let current: ClusterInput[] = [];
  for (const file of component) {
    if (file.size > maxSize) {
      if (current.length) parts.push(current);
      parts.push([file]);
      current = [];
    } else if (sum(current) + file.size > maxSize) {
      parts.push(current);
      current = [file];
    } else {
      current.push(file);
    }
  }
  if (current.length) parts.push(current);
  return parts;
}

const sum = (files: ClusterInput[]) => files.reduce((total, file) => total + file.size, 0);

function cluster(files: ClusterInput[], reason: ReviewCluster['reason']): ReviewCluster {
  const paths = files.map((file) => file.path);
  return { id: [...paths].sort().join('|'), paths, reason };
}
