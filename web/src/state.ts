import type { GraphFilter, Version } from './graph';
import type { CanvasTool } from './canvas';
import type { PathResult } from './path-query';
import type { CameraPreset } from './scene3d';

export type BundleVersion = Version & { capture?: unknown };
export type Bundle = { schemaVersion: number | string; versions: BundleVersion[] };
export type ViewMode = 'space' | 'html' | 'logic' | 'context' | 'flow' | 'project';
export type InspectorTab = 'overview' | 'links' | 'finding';

// The one workbench state: loaded bundle, selected snapshot and object,
// mounted view, and the latest query result. Every view, dock, and panel
// reads and writes this object — DOM handles, abort controllers, and
// per-render caches stay as module variables in main.ts.
// `bundle`/`version` are assigned by init() before the first render; the
// casts mirror the previous uninitialized `let` declarations.
export const state = {
  bundle: undefined as unknown as Bundle,
  bundleSha256: undefined as string | undefined,
  bundleWritable: false,
  previewMode: null as string | null,
  version: undefined as unknown as BundleVersion,
  selected: '',
  mode: 'space' as ViewMode,
  dimension: 'space' as 'space' | 'logic',
  boardMode: 'design' as 'design' | 'prototype' | 'inspect' | 'more',
  filter: 'all' as GraphFilter,
  pathResult: null as PathResult | null,
  sliceRoot: '',
  logicView: null as { x: number; y: number; width: number; height: number } | null,
  logicBack: null as { x: number; y: number; width: number; height: number } | null,
  cameraBack: '' as '' | CameraPreset,
  viewpointNote: '',
  holdEmptySelection: false,
  compareBase: '',
  compareBaseObjectId: '',
  canvasTool: 'use' as CanvasTool,
  inspectorOpen: false,
  inspectorTab: 'overview' as InspectorTab,
  nodesDrawerOpen: true,
  runtimePopoverOpen: false,
  activeCamPreset: 'hero' as CameraPreset,
  spacePose: null as null | { x: number; y: number; z: number; tx: number; ty: number; tz: number },
};
