// Client for the workbench-owned finding store. Saving is idempotent by
// content: the finding ID is the sha256 of the exact bytes, so a retry after
// a lost acknowledgement is checked by ID before being repeated — never
// blindly re-posted (per docs/task-contract-audit.md).

export interface FindingMeta {
  findingId: string;
  bundleDigest?: string;
  snapshotId?: string;
  objectId?: string;
  title?: string;
  damaged?: boolean;
}

export interface RuntimeEvidence {
  status: string;
  runId?: string;
  candidateId?: string;
  receiptSummary?: Record<string, unknown>;
  conflicts?: string[];
  limits?: string;
}

export interface LaterReproduction {
  status: string;
  runId?: string;
  reason?: string;
  receiptSummary?: Record<string, unknown>;
}

export interface SavedFinding {
  submittedJson?: string;
  meta: FindingMeta & { originalBundleAvailable: boolean };
  finding: Record<string, unknown>;
  bundleVerification?: string;
  runtimeEvidence?: RuntimeEvidence;
  laterReproduction?: LaterReproduction;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function listFindings(): Promise<FindingMeta[]> {
  const response = await fetch('/api/findings', { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`finding list unavailable (${response.status})`);
  return (await response.json()).findings ?? [];
}

export async function loadFinding(id: string, reproductionId?: string): Promise<SavedFinding> {
  const query = reproductionId ? `?reproduction=${encodeURIComponent(reproductionId)}` : '';
  const response = await fetch(`/api/findings/${id}${query}`, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`finding ${id.slice(0, 12)}… unavailable (${response.status})`);
  return response.json();
}

export type SaveOutcome =
  | { kind: 'saved'; findingId: string; bundleDigest: string; scope: string }
  | { kind: 'rejected'; error: string }
  | { kind: 'uncertain'; findingId: string };

function anchorOf(findingJson: string): { snapshotId?: string; objectId?: string } {
  try {
    return JSON.parse(findingJson)?.anchor ?? {};
  } catch {
    return {};
  }
}

export async function saveFinding(findingJson: string): Promise<SaveOutcome> {
  // The ID is derivable locally, so an uncertain write can always be settled
  // by looking the ID up instead of saving again.
  const findingId = await sha256Hex(findingJson);
  const anchor = anchorOf(findingJson);
  let response: Response;
  try {
    response = await fetch('/api/findings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: findingJson,
    });
  } catch {
    return settleUncertain(findingId, anchor);
  }
  let payload: Record<string, unknown> = {};
  try {
    payload = await response.json();
  } catch {
    return settleUncertain(findingId, anchor);
  }
  // An acknowledgement is only authoritative for the bytes we sent: an id
  // that does not match the locally derived one acknowledges something else.
  if (response.ok && payload.status === 'saved' && payload.findingId === findingId) {
    return {
      kind: 'saved',
      findingId,
      bundleDigest: String(payload.bundleDigest),
      scope: String(payload.scope ?? ''),
    };
  }
  if (response.ok) return settleUncertain(findingId, anchor);
  if (payload.status === 'rejected') return { kind: 'rejected', error: String(payload.error ?? 'rejected') };
  return settleUncertain(findingId, anchor);
}

async function settleUncertain(findingId: string, anchor: { snapshotId?: string; objectId?: string }): Promise<SaveOutcome> {
  try {
    const probe = await fetch(`/api/findings/${findingId}`, { headers: { Accept: 'application/json' } });
    if (probe.ok) {
      const body = await probe.json().catch(() => null);
      // A 200 alone proves nothing: the body must be the stored envelope for
      // this exact finding id, or the recovery stays uncertain.
      // The recovery must be this finding, not just a record at this id:
      // anchor identity is the cheapest exact check.
      const bodyAnchor = body?.finding?.anchor ?? {};
      if (body?.meta?.findingId === findingId
        && body?.finding
        && bodyAnchor.snapshotId === anchor.snapshotId
        && bodyAnchor.objectId === anchor.objectId) {
        return {
          kind: 'saved',
          findingId,
          bundleDigest: '',
          scope: 'The acknowledgement was lost, but the finding was already stored — recovered by ID instead of re-saving.',
        };
      }
    }
  } catch {
    // store unreachable
  }
  return { kind: 'uncertain', findingId };
}
