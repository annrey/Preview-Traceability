import { normalizeBoardDigest } from './board.ts';
import type { ViewMode } from './state';

export type ViewpointVersion = { id: string; nodes: { id: string }[] };

export type CameraPose = { x: number; y: number; z: number; tx: number; ty: number; tz: number };

export type CameraParam =
  | { status: 'absent' }
  | { status: 'rejected' }
  | { status: 'preset'; preset: 'hero' | 'top' | 'focus' | 'reset' }
  | { status: 'pose'; pose: CameraPose };

export type ViewpointChrome = {
  dimension: 'space' | 'logic' | null;
  boardMode: 'design' | 'prototype' | 'inspect' | 'more';
};

export type ViewpointParse =
  | { status: 'absent-query' }
  | { status: 'missing-snapshot'; snapshotId: string }
  | { status: 'missing-object'; snapshotId: string; objectId: string }
  | { status: 'applied'; snapshotId: string; objectId: string; mode: ViewMode; note: string; bundleSha256?: string; camera: CameraParam };

const MODES = new Set<ViewMode>(['space', 'html', 'logic', 'context', 'flow', 'project']);
const PRESETS = new Set(['hero', 'top', 'focus', 'reset']);

export function chromeForMode(mode: ViewMode): ViewpointChrome {
  switch (mode) {
    case 'space':
      return { dimension: 'space', boardMode: 'design' };
    case 'logic':
      return { dimension: 'logic', boardMode: 'design' };
    case 'html':
      return { dimension: null, boardMode: 'prototype' };
    case 'context':
    case 'flow':
    case 'project':
      return { dimension: null, boardMode: 'more' };
    default: {
      const unexpected: never = mode;
      return unexpected;
    }
  }
}

export function formatCameraPose(pose: CameraPose): string {
  return [pose.x, pose.y, pose.z, pose.tx, pose.ty, pose.tz].map(value => value.toFixed(1)).join(',');
}

export function parseCameraParam(value: string | null): CameraParam {
  const raw = (value ?? '').trim();
  if (!raw) return { status: 'absent' };
  if (PRESETS.has(raw)) return { status: 'preset', preset: raw as 'hero' | 'top' | 'focus' | 'reset' };
  const parts = raw.split(',');
  if (parts.length !== 6) return { status: 'rejected' };
  const numbers = parts.map(part => Number(part));
  if (numbers.some(part => !Number.isFinite(part) || Math.abs(part) > 400)) return { status: 'rejected' };
  const [x, y, z, tx, ty, tz] = numbers;
  return { status: 'pose', pose: { x, y, z, tx, ty, tz } };
}

export function viewpointQuery(snapshotId: string, objectId: string, mode: ViewMode, note = '', camera = '', bundleSha256?: string): string {
  const params = new URLSearchParams({ snapshot: snapshotId, object: objectId, mode });
  const trimmed = note.trim().slice(0, 280);
  const scope = normalizeBoardDigest(bundleSha256);
  if (scope) {
    params.set('bundle', scope);
    if (trimmed) params.set('note', trimmed);
  }
  if (camera.trim()) params.set('camera', camera.trim());
  return params.toString();
}

export function viewpointNoteText(parsed: ViewpointParse, currentDigest?: string): string {
  const scope = normalizeBoardDigest(currentDigest);
  return parsed.status === 'applied' && scope && parsed.bundleSha256 === scope ? parsed.note : '';
}

export function parseViewpoint(params: URLSearchParams, versions: readonly ViewpointVersion[]): ViewpointParse {
  const snapshotId = params.get('snapshot') ?? '';
  const objectId = params.get('object') ?? '';
  if (!snapshotId && !objectId) return { status: 'absent-query' };
  const version = versions.find(item => item.id === snapshotId);
  if (!version) return { status: 'missing-snapshot', snapshotId };
  if (!version.nodes.some(node => node.id === objectId)) return { status: 'missing-object', snapshotId, objectId };
  const requested = params.get('mode') ?? 'space';
  const mode = MODES.has(requested as ViewMode) ? requested as ViewMode : 'space';
  const note = (params.get('note') ?? '').trim().slice(0, 280);
  return { status: 'applied', snapshotId, objectId, mode, note, bundleSha256: normalizeBoardDigest(params.get('bundle')), camera: parseCameraParam(params.get('camera')) };
}
