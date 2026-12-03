export const fields = ['build', 'scene', 'run', 'object', 'check', 'sha'];

export function resolveEvidence(scope, candidates) {
  if (!fields.every(key => typeof scope?.[key] === 'string' && scope[key].length)) {
    return { kind: 'unknown' };
  }
  const exact = candidates.filter(row => fields.every(key => row[key] === scope[key]));
  if (exact.length > 1) return { kind: 'ambiguous' };
  if (exact.length === 1) return { kind: 'matched', receipt: exact[0] };
  const otherRun = candidates.some(row => row.run && row.run !== scope.run &&
    fields.every(key => key === 'run' || row[key] === scope[key]));
  return { kind: otherRun ? 'different-run' : 'unverified' };
}
