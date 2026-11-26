import type { RunReceipt } from './assembly';

export type FindingAnchor = {
  snapshotId: string;
  objectId: string;
  runId?: string;
  candidateId?: string;
  /** Hex SHA-256 of the bundle bytes the finding was exported against. */
  bundleSha256?: string;
};

export type FindingInput = {
  title: string;
  reproduction: string;
  expected: string;
  actual: string;
};

export type Finding = FindingInput & {
  schemaVersion: 1 | 2;
  anchor: FindingAnchor;
  runReceipt?: RunReceipt;
};

function checked(value: string, label: string, max: number): string {
  const trimmed = value.trim();
  if (!trimmed || Array.from(trimmed).length > max) {
    throw new Error(`${label} must contain 1 to ${max} characters.`);
  }
  return trimmed;
}

function checkedId(value: string, label: string): string {
  if (!value.trim() || Array.from(value).length > 128) {
    throw new Error(`${label} must contain 1 to 128 characters.`);
  }
  return value;
}

export async function bundleSha256Hex(data: BufferSource): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export function createFinding(anchor: FindingAnchor, input: FindingInput, runReceipt?: RunReceipt): Finding {
  const normalized: FindingAnchor = {
    snapshotId: checkedId(anchor.snapshotId, 'Snapshot ID'),
    objectId: checkedId(anchor.objectId, 'Object ID'),
  };
  if (anchor.bundleSha256 !== undefined) {
    if (!/^[0-9a-f]{64}$/.test(anchor.bundleSha256)) {
      throw new Error('Bundle SHA-256 must be 64 lowercase hex characters.');
    }
    normalized.bundleSha256 = anchor.bundleSha256;
  }
  if (anchor.runId !== undefined) normalized.runId = checkedId(anchor.runId, 'Run ID');
  if (anchor.candidateId !== undefined) {
    if (!normalized.runId) throw new Error('A candidate requires a run ID.');
    normalized.candidateId = checkedId(anchor.candidateId, 'Candidate ID');
  }

  if (runReceipt) {
    if (runReceipt.runId !== normalized.runId || runReceipt.snapshotId !== normalized.snapshotId) {
      throw new Error('The run receipt must match the selected run and snapshot.');
    }
  }

  // Select fields explicitly: never include an agent log, source excerpt, or whole bundle.
  return {
    schemaVersion: runReceipt ? 2 : 1,
    anchor: normalized,
    ...(runReceipt ? { runReceipt } : {}),
    title: checked(input.title, 'Title', 200),
    reproduction: checked(input.reproduction, 'Reproduction', 4000),
    expected: checked(input.expected, 'Expected behavior', 4000),
    actual: checked(input.actual, 'Actual behavior', 4000),
  };
}

export function serializeFinding(finding: Finding): string {
  return JSON.stringify(finding, null, 2) + '\n';
}
