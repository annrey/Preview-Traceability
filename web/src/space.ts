import { edgeColor, group, isUnconfirmedEdge, nodeCaption, nodeColor, type Edge, type Node } from './graph';
import { sameEdge } from './path-query';

export type SpaceDiff = {
  added: Set<string>;
  removed: Set<string>;
  changed: Set<string>;
  addedEdges: Edge[];
  removedEdges: Edge[];
  /** Links whose confirmation state changed — current-state link. */
  changedEdges: Edge[];
  /** Removed objects — rendered as red wireframe ghosts. */
  ghosts: Node[];
  /** Surviving objects outside the neighborhood pulled in for diff links — neutral wireframe. */
  context: Node[];
} | null;

export type SpaceOptions = {
  nodes: Node[];
  edges: Edge[];
  pathNodes: Set<string>;
  pathEdges: Edge[];
  traceFrame?: (now: number) => { hop: number; progress: number } | null;
  selected: string;
  diff: SpaceDiff;
  onSelect: (id: string) => void;
  onHover?: (id: string, x: number, y: number) => void;
  onHoverEnd?: () => void;
};

export type SpaceHandle = {
  /** Refresh selection, diff and graph data after state changes. */
  update: (options: SpaceOptions) => void;
  /** Fly the camera to a node and return its current position, or null. */
  flyTo: (id: string) => void;
  frameTrace: () => void;
  pose: () => { x: number; y: number; z: number; tx: number; ty: number; tz: number };
  lookAt: (pose: { x: number; y: number; z: number; tx: number; ty: number; tz: number }) => void;
  positionOf: (id: string) => { x: number; y: number; z: number } | null;
  select: (id: string) => void;
  dispose: () => void;
};

type Vec3 = { x: number; y: number; z: number };
type SimNode = { id: string; node: Node; pos: Vec3; vel: Vec3; fixed?: boolean; ghost: boolean; context: boolean };

const seed = (s: string) => {
  let h = 2166136261;
  for (const c of s) { h ^= c.codePointAt(0)!; h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967295;
};

const LAYER_Y = [2.4, 0, -2.4] as const;

// Deterministic scatter position from an object id — identical
// placement for live nodes, diff ghosts, and pulled-in context.
const seedPosition = (node: Node, radius: number, layerScale: number, layerJitter = 0.4): Vec3 => {
  const a = seed(node.id) * Math.PI * 2, b = Math.acos(2 * seed(node.id + ':e') - 1), r = radius + seed(node.id + ':r') * 5;
  return { x: r * Math.sin(b) * Math.cos(a), y: LAYER_Y[group(node)] * (layerScale + seed(node.id + ':y') * layerJitter), z: r * Math.sin(b) * Math.sin(a) };
};

export async function createSpace(mount: HTMLElement, options: SpaceOptions): Promise<SpaceHandle> {
  const THREE = await import('three');
  const { OrbitControls } = await import('three/addons/controls/OrbitControls.js');

  const field = '#090d14';
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(field, 28, 92);
  const camera = new THREE.PerspectiveCamera(46, 1, 0.1, 220);
  camera.position.set(0, 7, 20);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  mount.append(renderer.domElement);
  renderer.domElement.setAttribute('aria-label', 'Force-directed 3D logic space');
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;

  let resources: { dispose: () => void }[] = [];
  let raf = 0, alive = true, alpha = 1;
  const state: { sim: SimNode[]; edges: { e: Edge; a: SimNode; b: SimNode; removed?: boolean; added?: boolean }[] } = { sim: [], edges: [] };
  const visuals = new Map<string, { mesh: InstanceType<typeof THREE.Mesh>; ring?: InstanceType<typeof THREE.Mesh>; label: InstanceType<typeof THREE.Sprite> }>();
  const edgeVisuals: { tube?: InstanceType<typeof THREE.Mesh>; line?: InstanceType<typeof THREE.Line>; cone?: InstanceType<typeof THREE.Mesh>; radius?: number; hop?: number }[] = [];
  let traceFrame = options.traceFrame;
  let traceMarker: InstanceType<typeof THREE.Mesh> | undefined;
  const traceLinks = new Map<number, ReturnType<typeof edgeCurve>>();
  let particles: InstanceType<typeof THREE.Points> | undefined;
  let selectedId = '', diff: SpaceDiff = null, frameCount = 0, wasSettled = false;
  let fly: { id: string; dir: Vec3; t: number } | null = null;
  let onSelect = options.onSelect;
  let onHover = options.onHover;
  let onHoverEnd = options.onHoverEnd;

  // Gently arched tube between endpoints — the "glowing conduit" look.
  const edgeCurve = (l: { a: SimNode; b: SimNode }) => {
    const a = new THREE.Vector3(l.a.pos.x, l.a.pos.y, l.a.pos.z), b = new THREE.Vector3(l.b.pos.x, l.b.pos.y, l.b.pos.z);
    const dir = b.clone().sub(a), len = dir.length() || 0.01;
    const side = dir.clone().cross(new THREE.Vector3(0, 1, 0));
    if (side.length() < 0.01) side.set(1, 0, 0);
    side.normalize().add(new THREE.Vector3(0, 0.3, 0)).normalize();
    const mid = a.clone().lerp(b, 0.5).addScaledVector(side, len * 0.07);
    return new THREE.QuadraticBezierCurve3(a, mid, b);
  };

  const sprite = (text: string, color: string, scale: number) => {
    const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 96;
    const ctx = canvas.getContext('2d')!;
    ctx.font = '32px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const width = Math.min(630, ctx.measureText(text).width + 30);
    ctx.fillStyle = 'rgba(9,13,20,.82)';
    ctx.strokeStyle = 'rgba(230,238,247,.22)';
    ctx.lineWidth = 2;
    if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect((640 - width) / 2, 18, width, 60, 2); ctx.fill(); ctx.stroke(); }
    else { ctx.fillRect((640 - width) / 2, 18, width, 60); ctx.strokeRect((640 - width) / 2, 18, width, 60); }
    ctx.fillStyle = color; ctx.fillText(text, 320, 48, 610);
    const texture = new THREE.CanvasTexture(canvas);
    const mat = new THREE.SpriteMaterial({ map: texture, depthTest: false });
    const item = new THREE.Sprite(mat); item.scale.set(scale, scale * 0.15, 1);
    resources.push(texture, mat);
    return item;
  };

  // Geometries swapped in during tick are not in `resources`; dispose the
  // live edge geometry explicitly so rebuilds do not leak them.
  const disposeEdgeGeometries = () => {
    for (const v of edgeVisuals) { v.line?.geometry.dispose(); v.tube?.geometry.dispose(); }
  };

  const syncEdges = () => {
    state.edges.forEach((l, i) => {
      const v = edgeVisuals[i]; if (!v) return;
      const curve = edgeCurve(l);
      if (v.hop !== undefined) traceLinks.set(v.hop, curve);
      if (v.line) {
        const pos = v.line.geometry.getAttribute('position') as InstanceType<typeof THREE.BufferAttribute>;
        pos.setXYZ(0, l.a.pos.x, l.a.pos.y, l.a.pos.z);
        pos.setXYZ(1, l.b.pos.x, l.b.pos.y, l.b.pos.z);
        pos.needsUpdate = true;
        v.line.geometry.computeBoundingSphere();
        v.line.computeLineDistances();
      }
      if (v.tube) {
        v.tube.geometry.dispose();
        v.tube.geometry = new THREE.TubeGeometry(curve, 20, v.radius ?? 0.05, 8, false);
      }
      if (v.cone) {
        const len = curve.getLength();
        v.cone.visible = len > 1.5;
        if (v.cone.visible) {
          v.cone.position.copy(curve.getPointAt(0.8));
          v.cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), curve.getTangentAt(0.8).normalize());
        }
      }
    });
  };

  // Atmosphere: soft studio lighting plus a slow-drifting particle field.
  function buildAtmosphere() {
    scene.add(new THREE.AmbientLight('#d5e4f2', 0.55));
    const key = new THREE.DirectionalLight('#f4fbff', 1.15); key.position.set(8, 14, 6); scene.add(key);
    const fill = new THREE.DirectionalLight('#cdd9ff', 0.55); fill.position.set(-10, -4, -8); scene.add(fill);
    const dotCanvas = document.createElement('canvas'); dotCanvas.width = dotCanvas.height = 64;
    const dctx = dotCanvas.getContext('2d')!;
    const grad = dctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,255,255,1)'); grad.addColorStop(0.45, 'rgba(255,255,255,.7)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
    dctx.fillStyle = grad; dctx.fillRect(0, 0, 64, 64);
    const dotTexture = new THREE.CanvasTexture(dotCanvas);
    const pcount = 420, ppos = new Float32Array(pcount * 3), pcol = new Float32Array(pcount * 3);
    const palette = ['#d7b56a', '#8faf98', '#8aa0b5', '#e0a15a', '#c4a15a', '#f3ecdf'].map(c => new THREE.Color(c));
    for (let i = 0; i < pcount; i++) {
      const a = seed('p' + i) * Math.PI * 2, b = Math.acos(2 * seed('p' + i + ':b') - 1), r = 11 + seed('p' + i + ':r') * 40;
      ppos.set([r * Math.sin(b) * Math.cos(a), r * Math.sin(b) * Math.sin(a) * 0.55, r * Math.cos(b)], i * 3);
      const c = palette[Math.floor(seed('p' + i + ':c') * palette.length)];
      pcol.set([c.r, c.g, c.b], i * 3);
    }
    const pgeo = new THREE.BufferGeometry();
    pgeo.setAttribute('position', new THREE.BufferAttribute(ppos, 3));
    pgeo.setAttribute('color', new THREE.BufferAttribute(pcol, 3));
    const pmat = new THREE.PointsMaterial({ size: 0.45, map: dotTexture, vertexColors: true, transparent: true, opacity: 0.42, depthWrite: false, sizeAttenuation: true });
    particles = new THREE.Points(pgeo, pmat);
    scene.add(particles);
    resources.push(pgeo, pmat, dotTexture);
  }

  // Sim nodes for the visible graph plus diff ghosts/context, keeping
  // positions and velocities across rebuilds so the layout does not jump.
  function buildSim(opts: SpaceOptions) {
    const kept = new Map(state.sim.map(n => [n.id, n]));
    state.sim = [];
    for (const node of opts.nodes) {
      const prev = kept.get(node.id);
      const pos = prev?.pos ?? seedPosition(node, 7, 0.4);
      state.sim.push({ id: node.id, node, pos: { ...pos }, vel: prev?.vel ?? { x: 0, y: 0, z: 0 }, ghost: false, context: false });
    }
    for (const ghost of diff?.ghosts ?? []) {
      state.sim.push({ id: ghost.id, node: ghost, pos: seedPosition(ghost, 7, 0.5, 0), vel: { x: 0, y: 0, z: 0 }, ghost: true, context: false });
    }
    for (const ctx of diff?.context ?? []) {
      state.sim.push({ id: ctx.id, node: ctx, pos: seedPosition(ctx, 7, 0.5, 0), vel: { x: 0, y: 0, z: 0 }, ghost: false, context: true });
    }
    const byId = new Map(state.sim.map(n => [n.id, n]));
    state.edges = [
      ...opts.edges.map(e => ({ e, a: byId.get(e.from)!, b: byId.get(e.to)!, added: !!diff?.addedEdges.includes(e) })).filter(l => l.a && l.b),
      // Added links whose endpoints were pulled in as ghosts/context but which
      // are not part of the neighborhood edge set must still be drawn.
      ...(diff?.addedEdges ?? []).filter(e => !opts.edges.includes(e)).map(e => ({ e, a: byId.get(e.from)!, b: byId.get(e.to)!, added: true })).filter(l => l.a && l.b),
      // A state-changed link still exists in the current snapshot — draw
      // it as an ordinary link (dashed when unconfirmed) even when its
      // endpoints were pulled in only as context.
      ...(diff?.changedEdges ?? []).filter(e => !opts.edges.includes(e)).map(e => ({ e, a: byId.get(e.from)!, b: byId.get(e.to)! })).filter(l => l.a && l.b),
      ...(diff?.removedEdges ?? []).map(e => ({ e, a: byId.get(e.from)!, b: byId.get(e.to)!, removed: true })).filter(l => l.a && l.b),
    ];
  }

  function buildNodeVisuals(opts: SpaceOptions) {
    for (const sn of state.sim) {
      const n = sn.node;
      const geo = new THREE.SphereGeometry(0.42, 32, 24);
      const mat = sn.ghost
        ? new THREE.MeshBasicMaterial({ color: '#d97f73', wireframe: true, transparent: true, opacity: 0.55 })
        : sn.context
          ? new THREE.MeshBasicMaterial({ color: '#8fa4b2', wireframe: true, transparent: true, opacity: 0.4 })
          : new THREE.MeshPhysicalMaterial({ color: nodeColor(n), emissive: nodeColor(n), emissiveIntensity: 0.28, roughness: 0.32, metalness: 0.12, clearcoat: 0.6, clearcoatRoughness: 0.35, transparent: true, opacity: n.status === 'missing' ? 0.72 : 0.94 });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(sn.pos.x, sn.pos.y, sn.pos.z);
      mesh.userData.id = sn.id;
      mesh.userData.ghost = sn.ghost || sn.context;
      resources.push(geo, mat); scene.add(mesh);
      const label = sprite(nodeCaption(n), sn.ghost ? '#f0b2aa' : sn.context ? '#b7c6d4' : '#e6eef7', 3.4);
      label.position.y = 0.85;
      mesh.add(label);
      let ring: InstanceType<typeof THREE.Mesh> | undefined;
      if (opts.pathNodes.has(n.id) || (diff && (diff.added.has(n.id) || diff.changed.has(n.id)))) {
        const rgeo = new THREE.TorusGeometry(0.62, 0.05, 10, 40);
        const rmat = new THREE.MeshBasicMaterial({ color: opts.pathNodes.has(n.id) ? '#d7b56a' : diff?.added.has(n.id) ? '#8faf98' : '#e0a15a' });
        ring = new THREE.Mesh(rgeo, rmat);
        mesh.add(ring); resources.push(rgeo, rmat);
      }
      visuals.set(sn.id, { mesh, ring, label });
    }
  }

  function buildEdgeVisuals(opts: SpaceOptions) {
    for (const link of state.edges) {
      const unconfirmed = isUnconfirmedEdge(link.e);
      const curve = edgeCurve(link);
      const hop = link.removed || unconfirmed ? -1 : opts.pathEdges.findIndex(edge => sameEdge(edge, link.e));
      const onPath = hop >= 0;
      if (onPath) traceLinks.set(hop, curve);
      const color = onPath ? '#d7b56a' : link.added ? '#8faf98' : edgeColor(link.e);
      const visual: { tube?: InstanceType<typeof THREE.Mesh>; line?: InstanceType<typeof THREE.Line>; cone?: InstanceType<typeof THREE.Mesh>; radius?: number; hop?: number } = { radius: onPath ? 0.12 : 0.05, hop: onPath ? hop : undefined };
      if (link.removed || unconfirmed) {
        // Dashed cue: removed links and unconfirmed links (importer-asserted,
        // unresolved or stale) are not solid conduits — they stay thin dashes.
        const geo = new THREE.BufferGeometry().setFromPoints([curve.getPointAt(0), curve.getPointAt(1)]);
        const mat = new THREE.LineDashedMaterial({ color: link.removed ? '#93a4b0' : color, dashSize: 0.3, gapSize: 0.25, transparent: true, opacity: link.removed ? 0.5 : link.added ? 0.7 : 0.45 });
        const line = new THREE.Line(geo, mat);
        line.computeLineDistances();
        resources.push(geo, mat); scene.add(line);
        visual.line = line;
      } else {
        const tgeo = new THREE.TubeGeometry(curve, 20, onPath ? 0.12 : 0.05, 8, false);
        const tmat = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.5, roughness: 0.4, metalness: 0, transparent: true, opacity: link.added ? 0.85 : 0.62 });
        const tube = new THREE.Mesh(tgeo, tmat);
        resources.push(tgeo, tmat); scene.add(tube);
        visual.tube = tube;
        if (curve.getLength() > 1.5) {
          const cgeo = new THREE.ConeGeometry(0.12, 0.32, 8);
          const cmat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8 });
          const cone = new THREE.Mesh(cgeo, cmat);
          cone.position.copy(curve.getPointAt(0.8));
          cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), curve.getTangentAt(0.8).normalize());
          resources.push(cgeo, cmat); scene.add(cone);
          visual.cone = cone;
        }
      }
      edgeVisuals.push(visual);
    }
  }

  function rebuild(opts: SpaceOptions) {
    scene.clear();
    scene.background = null;
    scene.fog = new THREE.Fog(field, 28, 92);
    disposeEdgeGeometries();
    resources.forEach(r => r.dispose()); resources = [];
    visuals.clear(); edgeVisuals.length = 0;
    particles = undefined; traceMarker = undefined; traceLinks.clear();
    traceFrame = opts.traceFrame;

    buildAtmosphere();
    selectedId = opts.selected; diff = opts.diff; onSelect = opts.onSelect;
    onHover = opts.onHover;
    onHoverEnd = opts.onHoverEnd;
    buildSim(opts);
    buildNodeVisuals(opts);
    buildEdgeVisuals(opts);
    if (traceLinks.size) {
      const geometry = new THREE.SphereGeometry(0.23, 12, 8);
      const material = new THREE.MeshBasicMaterial({ color: '#ffe8a0' });
      traceMarker = new THREE.Mesh(geometry, material);
      traceMarker.visible = false;
      resources.push(geometry, material);
      scene.add(traceMarker);
    }
    alpha = 1;
  }

  function wake() {
    if (alive && !raf) raf = requestAnimationFrame(tick);
  }

  function tick(now = performance.now()) {
    // Repulsion (O(n^2) — graphs here stay small), springs, centering, weak layer pull.
    const settled = alpha < 0.005 && !dragged;
    const k = Math.min(1, alpha);
    for (let i = 0; !settled && i < state.sim.length; i++) {
      const a = state.sim[i];
      if (a.fixed) continue;
      for (let j = i + 1; j < state.sim.length; j++) {
        const b = state.sim[j];
        let dx = a.pos.x - b.pos.x, dy = a.pos.y - b.pos.y, dz = a.pos.z - b.pos.z;
        let d2 = dx * dx + dy * dy + dz * dz || 0.01;
        const f = Math.min(1.4, 6.5 / d2) * k;
        const d = Math.sqrt(d2);
        a.vel.x += dx / d * f; a.vel.y += dy / d * f; a.vel.z += dz / d * f;
        b.vel.x -= dx / d * f; b.vel.y -= dy / d * f; b.vel.z -= dz / d * f;
      }
      const g = group(a.node);
      a.vel.y += (LAYER_Y[g] - a.pos.y) * 0.015 * k;
      a.vel.x -= a.pos.x * 0.006 * k; a.vel.z -= a.pos.z * 0.006 * k;
    }
    for (const l of settled ? [] : state.edges) {
      const rest = 4.2;
      const dx = l.b.pos.x - l.a.pos.x, dy = l.b.pos.y - l.a.pos.y, dz = l.b.pos.z - l.a.pos.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 0.01;
      const f = (d - rest) * 0.02 * k;
      if (!l.a.fixed) { l.a.vel.x += dx / d * f; l.a.vel.y += dy / d * f; l.a.vel.z += dz / d * f; }
      if (!l.b.fixed) { l.b.vel.x -= dx / d * f; l.b.vel.y -= dy / d * f; l.b.vel.z -= dz / d * f; }
    }
    if (!settled) for (const a of state.sim) {
      if (a.fixed) continue;
      a.pos.x += a.vel.x * 0.55; a.pos.y += a.vel.y * 0.55; a.pos.z += a.vel.z * 0.55;
      a.vel.x *= 0.82; a.vel.y *= 0.82; a.vel.z *= 0.82;
    }
    alpha *= 0.994;
    // Sync visuals
    for (const sn of state.sim) {
      const v = visuals.get(sn.id); if (!v) continue;
      v.mesh.position.set(sn.pos.x, sn.pos.y, sn.pos.z);
      const want = sn.id === selectedId ? 1.45 : 1;
      const s = v.mesh.scale.x + (want - v.mesh.scale.x) * 0.2;
      v.mesh.scale.setScalar(s);
      if (v.ring && !settled) { v.ring.rotation.y += 0.02; v.ring.rotation.x += 0.008; }
    }
    if (particles && !settled) particles.rotation.y += 0.0006;
    // Tube geometry is re-uploaded every other frame while the layout
    // settles, then once more on the final frame, instead of per frame.
    if (!settled && (frameCount & 1) === 0) syncEdges();
    if (settled && !wasSettled) syncEdges();
    wasSettled = settled;
    frameCount++;
    // Camera fly
    if (fly) {
      const sn = state.sim.find(n => n.id === fly!.id);
      if (!sn) { fly = null; }
      else {
        fly.t = Math.min(1, fly.t + 0.02);
        const e = 1 - Math.pow(1 - fly.t, 3);
        const { dir } = fly;
        controls.target.lerp(new THREE.Vector3(sn.pos.x, sn.pos.y, sn.pos.z), e * 0.2 + 0.06);
        camera.position.lerp(new THREE.Vector3(sn.pos.x + dir.x * 7, sn.pos.y + dir.y * 7, sn.pos.z + dir.z * 7), e * 0.2 + 0.06);
        if (fly.t >= 1) fly = null;
      }
    }
    const nextTrace = traceMarker ? traceFrame?.(now) : null;
    const trace = nextTrace ? traceLinks.get(nextTrace.hop) : undefined;
    if (traceMarker) {
      traceMarker.visible = !!trace;
      if (trace && nextTrace) traceMarker.position.copy(trace.getPointAt(nextTrace.progress));
    }
    renderer.domElement.toggleAttribute('data-trace-playing', !!trace);
    controls.update();
    renderer.render(scene, camera);
    const highlighting = [...visuals.values()].some(v => Math.abs(v.mesh.scale.x - (v.mesh.userData.id === selectedId ? 1.45 : 1)) > 0.02);
    if (alive && (!settled || fly || dragged || highlighting || trace)) raf = requestAnimationFrame(tick);
    else raf = 0;
  }

  // Picking + dragging
  const ray = new THREE.Raycaster(), ptr = new THREE.Vector2();
  let downX = 0, downY = 0, dragged: SimNode | null = null;
  const toSim = (o: InstanceType<typeof THREE.Object3D>) => state.sim.find(n => n.id === o.userData.id && !n.ghost && !n.context);
  let hoveredId = '';
  const pickId = (clientX: number, clientY: number) => {
    const rect = renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return '';
    ptr.set((clientX - rect.left) / rect.width * 2 - 1, -(clientY - rect.top) / rect.height * 2 + 1);
    ray.setFromCamera(ptr, camera);
    const hit = ray.intersectObjects([...visuals.values()].map(v => v.mesh))[0];
    if (!hit || hit.object.userData.ghost) return '';
    return String(hit.object.userData.id ?? '');
  };
  renderer.domElement.onpointerdown = e => {
    downX = e.clientX; downY = e.clientY; fly = null;
    wake();
    const rect = renderer.domElement.getBoundingClientRect();
    ptr.set((e.clientX - rect.left) / rect.width * 2 - 1, -(e.clientY - rect.top) / rect.height * 2 + 1);
    ray.setFromCamera(ptr, camera);
    const hit = ray.intersectObjects([...visuals.values()].map(v => v.mesh))[0];
    if (hit) { dragged = toSim(hit.object) ?? null; if (dragged) { dragged.fixed = true; controls.enabled = false; } }
  };
  renderer.domElement.onpointermove = e => {
    if (dragged) {
      const rect = renderer.domElement.getBoundingClientRect();
      ptr.set((e.clientX - rect.left) / rect.width * 2 - 1, -(e.clientY - rect.top) / rect.height * 2 + 1);
      ray.setFromCamera(ptr, camera);
      const t = ray.ray.closestPointToPoint(new THREE.Vector3(dragged.pos.x, dragged.pos.y, dragged.pos.z), new THREE.Vector3());
      dragged.pos = { x: t.x, y: t.y, z: t.z };
      dragged.vel = { x: 0, y: 0, z: 0 };
      alpha = Math.max(alpha, 0.4);
      return;
    }
    const id = pickId(e.clientX, e.clientY);
    renderer.domElement.style.cursor = id ? 'pointer' : 'grab';
    if (id) onHover?.(id, e.clientX, e.clientY);
    else if (hoveredId) onHoverEnd?.();
    hoveredId = id;
  };
  renderer.domElement.onpointerup = e => {
    const wasDrag = dragged;
    if (dragged) { dragged.fixed = false; dragged = null; controls.enabled = true; }
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 5) return;
    if (wasDrag && !wasDrag.ghost) { onSelect(wasDrag.id); return; }
    const rect = renderer.domElement.getBoundingClientRect();
    ptr.set((e.clientX - rect.left) / rect.width * 2 - 1, -(e.clientY - rect.top) / rect.height * 2 + 1);
    ray.setFromCamera(ptr, camera);
    const hit = ray.intersectObjects([...visuals.values()].map(v => v.mesh))[0];
    if (hit && !hit.object.userData.ghost) onSelect(hit.object.userData.id);
  };
  renderer.domElement.onpointercancel = () => { if (dragged) { dragged.fixed = false; dragged = null; controls.enabled = true; } };
  renderer.domElement.onpointerleave = () => {
    hoveredId = '';
    renderer.domElement.style.cursor = 'grab';
    onHoverEnd?.();
  };

  const resize = () => {
    const w = mount.clientWidth, h = mount.clientHeight;
    camera.aspect = w / Math.max(1, h);
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
  };
  const ro = new ResizeObserver(resize);
  ro.observe(mount);
  try {
    resize();
    rebuild(options);
    tick();
  } catch (error) {
    ro.disconnect(); renderer.dispose();
    throw error;
  }

  return {
    update(opts) { rebuild(opts); wake(); },
    select(id) { selectedId = id; wake(); },
    frameTrace() {
      if (!traceLinks.size) return;
      const bounds = new THREE.Box3();
      for (const curve of traceLinks.values()) {
        bounds.expandByPoint(curve.v0).expandByPoint(curve.v1).expandByPoint(curve.v2);
      }
      const { center, radius } = bounds.getBoundingSphere(new THREE.Sphere());
      const vertical = THREE.MathUtils.degToRad(camera.fov / 2);
      const horizontal = Math.atan(Math.tan(vertical) * camera.aspect);
      const distance = (radius + 2) / Math.sin(Math.min(vertical, horizontal));
      const direction = camera.position.clone().sub(controls.target).normalize();
      if (!direction.lengthSq()) direction.set(0, 0.4, 1).normalize();
      fly = null;
      controls.target.copy(center);
      camera.position.copy(center).addScaledVector(direction, distance);
      controls.update();
      wake();
    },
    flyTo(id) {
      if (!state.sim.some(n => n.id === id)) return;
      const dir = camera.position.clone().sub(controls.target).normalize();
      fly = { id, dir: { x: dir.x, y: dir.y, z: dir.z }, t: 0 };
      wake();
    },
    pose() {
      return {
        x: camera.position.x,
        y: camera.position.y,
        z: camera.position.z,
        tx: controls.target.x,
        ty: controls.target.y,
        tz: controls.target.z,
      };
    },
    lookAt(pose: { x: number; y: number; z: number; tx: number; ty: number; tz: number }) {
      fly = null;
      camera.position.set(pose.x, pose.y, pose.z);
      controls.target.set(pose.tx, pose.ty, pose.tz);
      controls.update();
      wake();
    },
    positionOf(id) { const sn = state.sim.find(n => n.id === id); return sn ? { ...sn.pos } : null; },
    dispose() {
      alive = false; cancelAnimationFrame(raf); ro.disconnect(); controls.dispose();
      disposeEdgeGeometries();
      resources.forEach(r => r.dispose()); renderer.dispose(); renderer.domElement.remove();
    },
  };
}
