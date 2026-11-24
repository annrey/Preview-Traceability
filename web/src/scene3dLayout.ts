import { edgeColor, edgeGroup, group, type Edge, type Node } from './graph.ts';

export type Vec3 = { x: number; y: number; z: number };

export type PlaneSpec = {
  index: 0 | 1 | 2;
  title: string;
  subtitle: string;
  color: string;
  z: number;
};

export const PLANE_SPECS: readonly PlaneSpec[] = [
  { index: 0, title: 'Surface', subtitle: 'Prototype plane', color: '#67ddc8', z: 4.4 },
  { index: 1, title: 'Logic & architecture', subtitle: 'Dependencies & rules', color: '#8f88ff', z: 0.0 },
  { index: 2, title: 'Provenance & evidence', subtitle: 'Records & audit trail', color: '#f4bb6d', z: -4.4 },
] as const;

export const CARD_SIZE = {
  width: 2.12,
  height: 0.78,
  thickness: 0.036,
} as const;

export type EdgeLineStyle = 'solid' | 'dashed' | 'dotted';

export function edgeLineStyle(edge: Edge): EdgeLineStyle {
  const grp = edgeGroup(edge);
  if (grp === 'logic') return 'solid';
  if (grp === 'evidence') return 'dashed';
  return 'dotted';
}

export type PlaneLayout = {
  spec: PlaneSpec;
  width: number;
  height: number;
  center: Vec3;
  nodeCount: number;
};

export type NodeLayout = {
  id: string;
  node: Node;
  planeIndex: 0 | 1 | 2;
  position: Vec3;
};

export type EdgeLayout = {
  edge: Edge;
  style: EdgeLineStyle;
  color: string;
  selfLoop: boolean;
  crossLayer: boolean;
  laneIndex: number;
  laneCount: number;
  start: Vec3;
  c1: Vec3;
  c2: Vec3;
  end: Vec3;
};

export type SceneLayout = {
  planes: PlaneLayout[];
  nodes: NodeLayout[];
  edges: EdgeLayout[];
};

const KIND_ORDER: Record<string, number> = {
  target: 0,
  component: 1,
  decision: 0,
  service: 1,
  data: 2,
  evidence: 0,
  session: 1,
  agent: 2,
  action: 3,
};

const COL_GAP = 2.58;
const ROW_GAP = 1.24;

export function computeSceneLayout(nodes: Node[], edges: Edge[]): SceneLayout {
  const planes: PlaneLayout[] = [];
  const nodeLayouts: NodeLayout[] = [];
  const nodeById = new Map<string, NodeLayout>();

  for (const spec of PLANE_SPECS) {
    const members = nodes
      .filter(n => group(n) === spec.index)
      .map((node, originalIdx) => ({ node, originalIdx }))
      .sort((a, b) => {
        const ka = KIND_ORDER[a.node.kind] ?? 9;
        const kb = KIND_ORDER[b.node.kind] ?? 9;
        return ka !== kb ? ka - kb : a.originalIdx - b.originalIdx;
      })
      .map(item => item.node);

    const count = members.length;
    const cols = count <= 2 ? 1 : Math.min(4, Math.ceil(Math.sqrt(count)));
    const rows = count ? Math.ceil(count / cols) : 1;

    const planeWidth = Math.max(3.6, (cols - 1) * COL_GAP + CARD_SIZE.width + 1.3);
    const planeHeight = Math.max(2.9, (rows - 1) * ROW_GAP + CARD_SIZE.height + 1.3);

    planes.push({
      spec,
      width: planeWidth,
      height: planeHeight,
      center: { x: 0, y: 0, z: spec.z },
      nodeCount: count,
    });

    members.forEach((node, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const rowStart = row * cols;
      const colsInRow = Math.min(cols, count - rowStart);
      const x = (col - (colsInRow - 1) / 2) * COL_GAP;
      const y = ((rows - 1) / 2 - row) * ROW_GAP;
      const layout: NodeLayout = {
        id: node.id,
        node,
        planeIndex: spec.index,
        position: { x, y, z: spec.z },
      };
      nodeLayouts.push(layout);
      nodeById.set(node.id, layout);
    });
  }

  // Group edges by unordered node pair so parallel edges and bidirectional cycles never overlap
  const pairGroups = new Map<string, number[]>();
  edges.forEach((edge, idx) => {
    if (!nodeById.has(edge.from) || !nodeById.has(edge.to)) return;
    const key = edge.from <= edge.to ? `${edge.from}\0${edge.to}` : `${edge.to}\0${edge.from}`;
    const bucket = pairGroups.get(key);
    if (bucket) bucket.push(idx);
    else pairGroups.set(key, [idx]);
  });

  const edgeLayouts: EdgeLayout[] = [];

  edges.forEach((edge, idx) => {
    const fromLayout = nodeById.get(edge.from);
    const toLayout = nodeById.get(edge.to);
    if (!fromLayout || !toLayout) return;

    const key = edge.from <= edge.to ? `${edge.from}\0${edge.to}` : `${edge.to}\0${edge.from}`;
    const bucket = pairGroups.get(key) ?? [idx];
    const laneIndex = bucket.indexOf(idx);
    const laneCount = bucket.length;
    const centeredSlot = laneIndex - (laneCount - 1) / 2;

    const a = fromLayout.position;
    const b = toLayout.position;
    const selfLoop = edge.from === edge.to;
    const crossLayer = fromLayout.planeIndex !== toLayout.planeIndex;
    const style = edgeLineStyle(edge);
    const color = edgeColor(edge);

    if (selfLoop) {
      const hw = CARD_SIZE.width / 2;
      const hh = CARD_SIZE.height / 2;
      const zOut = fromLayout.planeIndex === 0 ? 0.42 : -0.42;
      const spread = 0.25 * centeredSlot;
      const start: Vec3 = { x: a.x + hw * 0.48, y: a.y + hh, z: a.z };
      const end: Vec3 = { x: a.x + hw, y: a.y + 0.04, z: a.z };
      const c1: Vec3 = { x: a.x + hw + 0.64 + spread, y: a.y + hh + 0.62, z: a.z + zOut };
      const c2: Vec3 = { x: a.x + hw + 0.88 + spread, y: a.y - 0.14, z: a.z + zOut };
      edgeLayouts.push({
        edge,
        style,
        color,
        selfLoop: true,
        crossLayer: false,
        laneIndex,
        laneCount,
        start,
        c1,
        c2,
        end,
      });
      return;
    }

    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const xyLen = Math.hypot(dx, dy);

    // Deterministic perpendicular vector in XY for fanning parallel/bidirectional lanes
    let perpX = 0;
    let perpY = 1;
    if (xyLen > 1e-4) {
      // Canonicalize direction by unordered pair so A->B and B->A share the same perpendicular basis
      const sign = edge.from < edge.to ? 1 : -1;
      perpX = (-dy / xyLen) * sign;
      perpY = (dx / xyLen) * sign;
    }
    const laneOffset = centeredSlot * 0.46;

    if (crossLayer) {
      const zDir = dz < 0 ? -1 : 1;
      const zPad = CARD_SIZE.thickness / 2 + 0.03;
      const start: Vec3 = { x: a.x, y: a.y, z: a.z + zDir * zPad };
      const end: Vec3 = { x: b.x, y: b.y, z: b.z - zDir * zPad };
      const midZSpan = (end.z - start.z) * 0.42;
      const arcLift = Math.abs(dz) > 5 ? 0.48 : 0.18;
      const c1: Vec3 = {
        x: start.x + dx * 0.22 + perpX * laneOffset,
        y: start.y + dy * 0.22 + perpY * laneOffset + arcLift,
        z: start.z + midZSpan,
      };
      const c2: Vec3 = {
        x: end.x - dx * 0.22 + perpX * laneOffset,
        y: end.y - dy * 0.22 + perpY * laneOffset + arcLift,
        z: end.z - midZSpan,
      };
      edgeLayouts.push({
        edge,
        style,
        color,
        selfLoop: false,
        crossLayer: true,
        laneIndex,
        laneCount,
        start,
        c1,
        c2,
        end,
      });
    } else {
      // Intra-layer edge: arch smoothly off the plane in Z so it never cuts flat through sibling cards
      const bowSign = fromLayout.planeIndex === 0 ? 1 : -1;
      const bowDepth = 0.72 + Math.min(1.15, xyLen * 0.16) + Math.abs(centeredSlot) * 0.34;
      const zPad = (CARD_SIZE.thickness / 2 + 0.02) * bowSign;
      const start: Vec3 = { x: a.x, y: a.y, z: a.z + zPad };
      const end: Vec3 = { x: b.x, y: b.y, z: b.z + zPad };
      const c1: Vec3 = {
        x: a.x + dx * 0.3 + perpX * laneOffset,
        y: a.y + dy * 0.3 + perpY * laneOffset,
        z: a.z + bowSign * bowDepth,
      };
      const c2: Vec3 = {
        x: a.x + dx * 0.7 + perpX * laneOffset,
        y: a.y + dy * 0.7 + perpY * laneOffset,
        z: b.z + bowSign * bowDepth,
      };
      edgeLayouts.push({
        edge,
        style,
        color,
        selfLoop: false,
        crossLayer: false,
        laneIndex,
        laneCount,
        start,
        c1,
        c2,
        end,
      });
    }
  });

  return { planes, nodes: nodeLayouts, edges: edgeLayouts };
}
