// Workbench-owned browser-local records; imported bundles and findings are immutable.
export type QaEvent = { schemaVersion: 1; id: string; findingId: string; bundleDigest: string; createdAt: string } &
  ({ kind: 'link'; candidateSnapshotId: string } | { kind: 'retest'; candidateSnapshotId: string; outcome: 'not-run' | 'blocked' | 'pass' | 'fail'; scope: string; source: 'original-observation' | 'later-retest' | 'fixture-simulation'; evidence: string });
const prefix = 'preview-qa-event-v1:';
const digest = /^[0-9a-f]{64}$/;
export function validateEvent(value: unknown): value is QaEvent {
  if (!value || typeof value !== 'object') return false;
  const e = value as Record<string, unknown>;
  const text = (x: unknown) => typeof x === 'string' && x.trim().length > 0 && x.length <= 2000;
  return e.schemaVersion === 1 && typeof e.id === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(e.id)
    && typeof e.findingId === 'string' && digest.test(e.findingId) && typeof e.bundleDigest === 'string' && digest.test(e.bundleDigest)
    && typeof e.createdAt === 'string' && !Number.isNaN(Date.parse(e.createdAt)) && text(e.candidateSnapshotId)
    && (e.kind === 'link' || (e.kind === 'retest' && ['not-run', 'blocked', 'pass', 'fail'].includes(String(e.outcome))
      && ['original-observation', 'later-retest', 'fixture-simulation'].includes(String(e.source)) && text(e.scope)
      && typeof e.evidence === 'string' && e.evidence.length <= 2000));
}
export function appendEvent(storage: Storage, event: QaEvent): void {
  if (!validateEvent(event)) throw new Error('Invalid QA event.');
  const key = prefix + event.id, bytes = JSON.stringify(event), old = storage.getItem(key);
  if (old !== null && old !== bytes) throw new Error('QA event ID already has different content.');
  if (old === null) storage.setItem(key, bytes);
  if (storage.getItem(key) !== bytes) throw new Error('QA event readback did not match.');
}
export function readEvents(storage: Storage, findingId: string, bundleDigest: string): QaEvent[] {
  const events: QaEvent[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(prefix)) continue;
    let event: unknown;
    try { event = JSON.parse(storage.getItem(key) ?? ''); } catch { throw new Error('A QA event is damaged.'); }
    if (!validateEvent(event) || key !== prefix + event.id) throw new Error('A QA event is damaged.');
    if (event.findingId === findingId) {
      if (event.bundleDigest !== bundleDigest) throw new Error('QA event bundle digest does not match this finding.');
      events.push(event);
    }
  }
  return events.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}
export function queueState(events: QaEvent[]): 'awaiting' | 'failed' | 'missing' | 'other' {
  let linkIndex = events.length - 1;
  while (linkIndex >= 0 && events[linkIndex].kind !== 'link') linkIndex--;
  if (linkIndex < 0) return 'missing';
  const link = events[linkIndex];
  const receipt = events.slice(linkIndex + 1).reverse().find((e): e is Extract<QaEvent, { kind: 'retest' }> => e.kind === 'retest' && e.candidateSnapshotId === link.candidateSnapshotId);
  if (!receipt || receipt.outcome === 'not-run' || receipt.outcome === 'blocked') return 'awaiting';
  if (!receipt.evidence.trim()) return 'missing';
  return receipt.outcome === 'fail' ? 'failed' : 'other';
}
