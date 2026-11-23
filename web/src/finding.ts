export type FindingAnchor = {
  snapshotId: string;
  objectId: string;
  runId?: string;
  candidateId?: string;
};

export type FindingInput = {
  title: string;
  reproduction: string;
  expected: string;
  actual: string;
};

export type Finding = FindingInput & {
  schemaVersion: 1;
  anchor: FindingAnchor;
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

export function createFinding(anchor: FindingAnchor, input: FindingInput): Finding {
  const normalized: FindingAnchor = {
    snapshotId: checkedId(anchor.snapshotId, 'Snapshot ID'),
    objectId: checkedId(anchor.objectId, 'Object ID'),
  };
  if (anchor.runId !== undefined) normalized.runId = checkedId(anchor.runId, 'Run ID');
  if (anchor.candidateId !== undefined) {
    if (!normalized.runId) throw new Error('A candidate requires a run ID.');
    normalized.candidateId = checkedId(anchor.candidateId, 'Candidate ID');
  }

  // Select fields explicitly: never include an agent log, source excerpt, or whole bundle.
  return {
    schemaVersion: 1,
    anchor: normalized,
    title: checked(input.title, 'Title', 200),
    reproduction: checked(input.reproduction, 'Reproduction', 4000),
    expected: checked(input.expected, 'Expected behavior', 4000),
    actual: checked(input.actual, 'Actual behavior', 4000),
  };
}
