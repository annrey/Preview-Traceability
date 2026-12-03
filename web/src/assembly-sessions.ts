import { assemble, newRunId, type AssemblyRun } from './assembly.ts';

type Scope = { bundle: object; snapshotId: string };
type RunChange =
  | { scope: Scope; kind: 'started'; run: AssemblyRun }
  | { scope: Scope; kind: 'reset' };
type Listener = (change: RunChange) => void;

/** Page-local state, isolated by the loaded bundle object and exact snapshot. */
export function createAssemblySessions(runId = newRunId) {
  const scopes = new WeakMap<object, Map<string, AssemblyRun>>();
  const listeners = new Set<Listener>();
  const get = (scope: Scope) => scopes.get(scope.bundle)?.get(scope.snapshotId);
  const emit = (change: RunChange) => listeners.forEach(listener => listener(change));
  return {
    get,
    start(scope: Scope): boolean {
      if (get(scope)) return false;
      const run = assemble(runId(), scope.snapshotId);
      let snapshots = scopes.get(scope.bundle);
      if (!snapshots) scopes.set(scope.bundle, snapshots = new Map());
      snapshots.set(scope.snapshotId, run);
      emit({ kind: 'started', scope, run });
      return true;
    },
    reset(scope: Scope): boolean {
      if (!scopes.get(scope.bundle)?.delete(scope.snapshotId)) return false;
      emit({ kind: 'reset', scope });
      return true;
    },
    subscribe(listener: Listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const assemblySessions = createAssemblySessions();
