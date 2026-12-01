import type { ViewMode } from './state';

export type ViewpointVersion = { id: string; nodes: { id: string }[] };

export type ViewpointParse =
  | { status: 'absent-query' }
  | { status: 'missing-snapshot'; snapshotId: string }
  | { status: 'missing-object'; snapshotId: string; objectId: string }
  | { status: 'applied'; snapshotId: string; objectId: string; mode: ViewMode };

const MODES = new Set<ViewMode>(['space', 'html', 'logic', 'context', 'flow', 'project']);

export function viewpointQuery(snapshotId: string, objectId: string, mode: ViewMode): string {
  return new URLSearchParams({ snapshot: snapshotId, object: objectId, mode }).toString();
}

export function parseViewpoint(params: URLSearchParams, versions: readonly ViewpointVersion[]): ViewpointParse {
  const snapshotId = params.get('snapshot') ?? '';
  const objectId = params.get('object') ?? '';
  if (!snapshotId && !objectId) return { status: 'absent-query' };
  const version = versions.find(item => item.id === snapshotId);
  if (!version) return { status: 'missing-snapshot', snapshotId };
  if (!version.nodes.some(node => node.id === objectId)) return { status: 'missing-object', snapshotId, objectId };
  const requested = params.get('mode') ?? 'logic';
  const mode = MODES.has(requested as ViewMode) ? requested as ViewMode : 'logic';
  return { status: 'applied', snapshotId, objectId, mode };
}
