/** Visual timing only. Playback never implies an observed execution. */
const hopMs = 520;
type VisualPath = { status: string; edges: readonly unknown[] };
export function createPathMotion() {
  let active: { path: VisualPath; startedAt: number } | null = null;
  return {
    start(path: VisualPath, now: number) {
      active = path.status === 'found' && path.edges.length > 0 ? { path, startedAt: now } : null;
    },
    sample(path: VisualPath | null, now: number, reducedMotion: boolean) {
      if (!active || active.path !== path || reducedMotion) return null;
      const elapsed = Math.max(0, now - active.startedAt) / hopMs;
      const hop = Math.floor(elapsed);
      return hop < active.path.edges.length ? { hop, progress: elapsed - hop } : null;
    },
  };
}

const motion = createPathMotion();
let preference: MediaQueryList | undefined;
const preferStatic = () => (preference ??= matchMedia('(prefers-reduced-motion: reduce)')).matches;
export const startPathMotion = (path: VisualPath) => motion.start(path, performance.now());
export const pathMotionFrame = (path: VisualPath | null, now: number) => motion.sample(path, now, preferStatic());
