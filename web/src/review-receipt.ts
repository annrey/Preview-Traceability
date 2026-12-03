/** An offline display projection. It does not replay or verify the receipt's claims. */
const renderRows = 8;
const renderCells = 12;
const receiptLimit = 64;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '' && [...value].length <= 128;

type Cell = [number, number];
type ObservedResult = 'overlap' | 'no-edge-contact' | 'placed';
type Row = { candidateId: string; result: ObservedResult; attempted: Cell[]; omittedAttempted: number; overlaps: Cell[]; omittedCells: number };
type Summary =
  | { state: 'absent' | 'unreadable' }
  | { state: 'recorded'; runId: string; capturedAt: string; selectedCandidate?: string;
      rows: Row[]; omittedRows: number; occupied: Cell[]; omittedOccupied: number };

function object(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function cells(value: unknown): value is Cell[] {
  return Array.isArray(value) && value.length <= receiptLimit && value.every(cell =>
    Array.isArray(cell) && cell.length === 2 && cell.every(n => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647));
}
function result(value: unknown): value is ObservedResult {
  return value === 'overlap' || value === 'no-edge-contact' || value === 'placed';
}
function row(value: unknown): Row | null {
  const entry = object(value);
  const candidate = object(entry?.candidate);
  if (!identifier(candidate?.id) || !cells(candidate.cells) || !result(entry?.result) || !cells(entry.overlaps)) return null;
  return {
    candidateId: candidate.id, result: entry.result, attempted: candidate.cells.slice(0, renderCells),
    omittedAttempted: Math.max(0, candidate.cells.length - renderCells), overlaps: entry.overlaps.slice(0, renderCells),
    omittedCells: Math.max(0, entry.overlaps.length - renderCells),
  };
}

export function reviewReceipt(schema: unknown, anchor: { snapshotId: string; runId?: unknown; candidateId?: unknown }, raw: unknown): Summary {
  if (raw === undefined && schema !== 2) return { state: 'absent' };
  const receipt = object(raw);
  const time = receipt?.capturedAt;
  if (schema !== 2 || receipt?.schemaVersion !== 1 || receipt.kind !== 'assembly-simulation' ||
      receipt.provenance !== 'self-reported-workbench-observation' ||
      !identifier(receipt.runId) || receipt.runId !== anchor.runId || receipt.snapshotId !== anchor.snapshotId ||
      typeof time !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(time) ||
      !cells(receipt.core) || !cells(receipt.occupied) ||
      !Array.isArray(receipt.observations) || receipt.observations.length > receiptLimit) return { state: 'unreadable' };
  const rows = receipt.observations.map(row);
  if (!rows.every((entry): entry is Row => entry !== null) ||
      new Set(rows.map(entry => entry.candidateId)).size !== rows.length) return { state: 'unreadable' };
  const selected = anchor.candidateId;
  const selectedIndex = rows.findIndex(entry => entry.candidateId === selected);
  if (selected != null && (!identifier(selected) || selectedIndex < 0)) return { state: 'unreadable' };
  const head = rows.slice(0, selectedIndex >= renderRows ? renderRows - 1 : renderRows);
  if (selectedIndex >= renderRows) head.push(rows[selectedIndex]);
  return {
    state: 'recorded', runId: receipt.runId, capturedAt: time,
    ...(identifier(selected) ? { selectedCandidate: selected } : {}),
    rows: head, omittedRows: rows.length - head.length, occupied: receipt.occupied.slice(0, renderCells),
    omittedOccupied: Math.max(0, receipt.occupied.length - renderCells),
  };
}
