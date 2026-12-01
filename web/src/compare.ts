// Cross-revision comparison — pure derivation for the Before|After view.
// A counterpart is the same stable object ID in another snapshot; nothing
// is ever matched by label, so a missing counterpart stays explicitly
// missing instead of being guessed.

import { explicitNodeLinks } from './canvas.ts';
import { edgeState } from './graph.ts';
import type { Check, CodeLink, Edge, Node, Version } from './graph';

export type DiffState = 'added' | 'removed' | 'changed' | 'unchanged';

export type FieldDiff = {
  field: string;
  state: DiffState;
  before?: string;
  after?: string;
};

const text = (value: unknown) => (typeof value === 'string' ? value : '');

function diffScalar(field: string, before: string, after: string): FieldDiff {
  if (before === after) return { field, state: 'unchanged', before, after };
  if (!before) return { field, state: 'added', after };
  if (!after) return { field, state: 'removed', before };
  return { field, state: 'changed', before, after };
}

const SCALAR_FIELDS = ['label', 'contextLabel', 'description', 'status', 'source'] as const;

export function diffNodeFields(before: Node | undefined, after: Node | undefined): FieldDiff[] {
  return SCALAR_FIELDS.map(field =>
    diffScalar(field, before ? text(before[field]) : '', after ? text(after[field]) : ''));
}

// codeLinks compare as a set: bundle order carries no priority, so a
// reordered but identical list is unchanged.
export type CodeLinkDiff = { key: string; state: DiffState };

const linkKey = (link: CodeLink) =>
  JSON.stringify([link.path, link.symbol, link.language ?? '', link.revision ?? '']);

export function diffCodeLinks(before: Node | undefined, after: Node | undefined): CodeLinkDiff[] {
  const beforeKeys = new Set((before?.codeLinks ?? []).map(linkKey));
  const afterKeys = new Set((after?.codeLinks ?? []).map(linkKey));
  const rows: CodeLinkDiff[] = [];
  for (const key of [...beforeKeys].sort()) {
    rows.push({ key, state: afterKeys.has(key) ? 'unchanged' : 'removed' });
  }
  for (const key of [...afterKeys].sort()) {
    if (!beforeKeys.has(key)) rows.push({ key, state: 'added' });
  }
  return rows;
}

export type LinkDiff = {
  direction: 'incoming' | 'outgoing';
  type: string;
  otherId: string;
  edgeState: string;
  state: DiffState;
};

const linkId = (direction: LinkDiff['direction'], edge: Edge) =>
  `${direction}|${edge.type}|${direction === 'incoming' ? edge.from : edge.to}`;

export function diffLinks(beforeVersion: Version, afterVersion: Version, nodeId: string): LinkDiff[] {
  const collect = (version: Version) => {
    const { incoming, outgoing } = explicitNodeLinks(version, nodeId);
    const rows = new Map<string, LinkDiff>();
    for (const edge of incoming) {
      rows.set(linkId('incoming', edge), { direction: 'incoming', type: edge.type, otherId: edge.from, edgeState: edgeState(edge), state: 'unchanged' });
    }
    for (const edge of outgoing) {
      rows.set(linkId('outgoing', edge), { direction: 'outgoing', type: edge.type, otherId: edge.to, edgeState: edgeState(edge), state: 'unchanged' });
    }
    return rows;
  };
  const before = collect(beforeVersion);
  const after = collect(afterVersion);
  const rows: LinkDiff[] = [];
  for (const key of [...before.keys()].sort()) {
    const row = before.get(key)!;
    const other = after.get(key);
    rows.push({ ...row, state: !other ? 'removed' : other.edgeState === row.edgeState ? 'unchanged' : 'changed' });
  }
  for (const key of [...after.keys()].sort()) {
    if (!before.has(key)) rows.push({ ...after.get(key)!, state: 'added' });
  }
  return rows;
}

// One row per evidence record directly linked to the object in one
// snapshot. A record without a check is the fixture's Not-tested case:
// it stays visible as a row so a reviewer can see what was never run.
// How the record is attached to the object, exactly as the edge states it:
// confirmed support is a confirmed or declared supportedBy edge pointing
// from the object at the record; a candidate association is the same shape
// still awaiting review; anything else is adjacent context, never proof.
export type SupportKind = 'confirmed' | 'candidate' | 'adjacent';

export type CheckRow = {
  snapshot: string;
  evidenceId: string;
  evidenceLabel: string;
  check?: Check;
  relation: string;
  direction: 'incoming' | 'outgoing';
  edgeState: string;
  support: SupportKind;
};

const CONFIRMED_STATES = new Set(['confirmed', 'declared']);

export function evidenceCheckRows(version: Version, objectId: string): CheckRow[] {
  const byId = new Map(version.nodes.map(node => [node.id, node]));
  const { incoming, outgoing } = explicitNodeLinks(version, objectId);
  // Every distinct edge to an evidence record produces the attachment for
  // that record; duplicates collapse to the most confirmed state, matching
  // the link table's rule.
  const rank = (state: string) => (CONFIRMED_STATES.has(state) ? 0 : 1);
  const attachments = new Map<string, { relation: string; direction: 'incoming' | 'outgoing'; edgeState: string }>();
  for (const edge of [...incoming, ...outgoing]) {
    const other = edge.from === objectId ? edge.to : edge.from;
    if (byId.get(other)?.kind !== 'evidence') continue;
    const direction: 'incoming' | 'outgoing' = edge.from === objectId ? 'outgoing' : 'incoming';
    const state = edgeState(edge);
    const current = attachments.get(other);
    // Forward support is the attachment the evidence question is about:
    // it outranks every non-support relation at any confirmation state, so
    // confirmed documentation can never hide even an unconfirmed candidate.
    // Within the same support-relevance, the more confirmed state wins.
    const supportRank = (type: string, dir: string) => (type === 'supportedBy' && dir === 'outgoing' ? 0 : 1);
    const better =
      !current
      || supportRank(edge.type, direction) < supportRank(current.relation, current.direction)
      || (supportRank(edge.type, direction) === supportRank(current.relation, current.direction)
        && rank(state) < rank(current.edgeState));
    if (better) {
      attachments.set(other, { relation: edge.type, direction, edgeState: state });
    }
  }
  return [...attachments.keys()].sort().map(id => {
    const evidence = byId.get(id)!;
    const attachment = attachments.get(id)!;
    const support: SupportKind =
      attachment.relation === 'supportedBy' && attachment.direction === 'outgoing'
        ? CONFIRMED_STATES.has(attachment.edgeState)
          ? 'confirmed'
          : 'candidate'
        : 'adjacent';
    return {
      snapshot: version.id,
      evidenceId: id,
      evidenceLabel: evidence.label,
      check: evidence.check,
      ...attachment,
      support,
    };
  });
}

export type Counterpart = { node: Node; version: Version } | { node: undefined; version: Version };

// The counterpart of an object in another snapshot is the same stable ID
// or nothing. Version order in the bundle decides which side is Before.
export function counterpartIn(versions: Version[], nodeId: string, versionId: string): Counterpart {
  const version = versions.find(v => v.id === versionId)!;
  return { node: version.nodes.find(n => n.id === nodeId), version };
}

export type CompareBaseDecision =
  | { result: 'applies'; compareBase: string; boundObjectId: string }
  | { result: 'clearedForDifferentObject'; compareBase: ''; boundObjectId: string }
  | { result: 'inactive'; compareBase: ''; boundObjectId: string };

// The inspector compare control is about one object. A base chosen for
// that object must not stay selected after the reviewer picks another
// object, even when the new object id is the previous snapshot id.
export function decideCompareBase(input: {
  compareBase: string;
  boundObjectId: string;
  selectedObjectId: string;
  otherSnapshotIds: readonly string[];
}): CompareBaseDecision {
  if (input.boundObjectId !== input.selectedObjectId) {
    return { result: 'clearedForDifferentObject', compareBase: '', boundObjectId: input.selectedObjectId };
  }
  if (input.compareBase !== '' && input.otherSnapshotIds.includes(input.compareBase)) {
    return { result: 'applies', compareBase: input.compareBase, boundObjectId: input.selectedObjectId };
  }
  return { result: 'inactive', compareBase: '', boundObjectId: input.selectedObjectId };
}

export type CompareChapter = {
  id: 'presence' | 'confirmation' | 'links' | 'fields' | 'anchors';
  title: string;
  detail: string;
};

// Chapters are ordered by what would change a reviewer's judgment first:
// the object missing, then a confirmation change, then links appearing or
// disappearing, then recorded fields, then source anchors. An unchanged
// field is not a chapter.
export function compareChapters(before: Version, after: Version, nodeId: string): CompareChapter[] {
  const beforeNode = before.nodes.find(node => node.id === nodeId);
  const afterNode = after.nodes.find(node => node.id === nodeId);
  const chapters: CompareChapter[] = [];
  if (!beforeNode || !afterNode) {
    chapters.push({
      id: 'presence',
      title: 'The object is not in both snapshots',
      detail: !afterNode
        ? `It is absent from ${after.label}. The selection stays on the original id.`
        : `It is absent from ${before.label}. Nothing is matched by label.`,
    });
  }
  const links = diffLinks(before, after, nodeId);
  const confirmation = links.filter(link => link.state === 'changed');
  const membership = links.filter(link => link.state === 'added' || link.state === 'removed');
  if (confirmation.length) {
    chapters.push({
      id: 'confirmation',
      title: 'A link’s confirmation changed',
      detail: `${confirmation.length} direct ${confirmation.length === 1 ? 'link' : 'links'} changed confirmation. An unconfirmed link is not proof.`,
    });
  }
  if (membership.length) {
    chapters.push({
      id: 'links',
      title: 'Direct links were added or removed',
      detail: `${membership.length} direct ${membership.length === 1 ? 'link was' : 'links were'} added or removed.`,
    });
  }
  const fields = diffNodeFields(beforeNode, afterNode).filter(row => row.state !== 'unchanged');
  if (fields.length) {
    chapters.push({
      id: 'fields',
      title: 'Recorded fields differ',
      detail: fields.map(row => row.field).join(', '),
    });
  }
  const anchors = diffCodeLinks(beforeNode, afterNode).filter(row => row.state !== 'unchanged');
  if (anchors.length) {
    chapters.push({
      id: 'anchors',
      title: 'Source anchors differ',
      detail: `${anchors.length} source ${anchors.length === 1 ? 'anchor' : 'anchors'} ${anchors.length === 1 ? 'was' : 'were'} added or removed.`,
    });
  }
  return chapters;
}

