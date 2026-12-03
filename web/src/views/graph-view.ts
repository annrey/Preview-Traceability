import { anchorHint, edgeColor, edgeGroup, edgeStateLabel, group, isUnconfirmedEdge, nodeCaption, nodeColor, type Node } from '../graph';
import { kindCounts, scopeLine } from '../graph-reading';
import { esc } from '../inspector';
import { sameEdge } from '../path-query';
import { state } from '../state';
import { pathMotionFrame } from '../path-motion';
import { choose } from './selection-actions';
import { frameAround, zoomFrame, type Frame } from '../viewport';
import { currentGraph, layers } from '../shell';

let logicLayout: { positions: Map<string, { x: number; y: number }>; full: Frame } = {
  positions: new Map(),
  full: { x: 0, y: 0, width: 840, height: 340 },
};

function paintGraphReading(graph: { nodes: Node[]; edges: unknown[]; limited: boolean }) {
  const scope = document.querySelector('#graph-scope');
  if (scope) scope.textContent = scopeLine({
    shownNodes: graph.nodes.length,
    snapshotNodes: state.version.nodes.length,
    shownEdges: graph.edges.length,
    limited: graph.limited,
  });
  const legend = document.querySelector('#graph-legend');
  if (legend) {
    legend.innerHTML = kindCounts(graph.nodes).map(row => {
      const swatch = nodeColor({ id: '', label: '', kind: row.kind });
      return `<span><i class="dot" style="background:${swatch}"></i>${esc(row.kind)} ${row.count}</span>`;
    }).join('');
  }
}

export function renderRelationships() {
  const graph = currentGraph();
  paintGraphReading(graph);
  const { nodes, edges } = graph;
  const byId = new Map(nodes.map(n => [n.id, n]));
  const relMount = document.querySelector('#graph-relationships');
  if (relMount) {
    relMount.innerHTML = `<h3>Visible relationships</h3>${edges.map(e => `<div class="graph-link"><button type="button" data-node="${esc(e.from)}">${esc(nodeCaption(byId.get(e.from)!))}</button><code style="color:${edgeColor(e)}">${esc(e.type)}${edgeStateLabel(e)} →</code><button type="button" data-node="${esc(e.to)}">${esc(nodeCaption(byId.get(e.to)!))}</button></div>`).join('') || '<p class="muted">No connections match this filter.</p>'}`;
  }
}

export function renderLogicMap() {
  const graph = currentGraph();
  paintGraphReading(graph);
  const { nodes, edges, pathNodes, pathEdges } = graph;
  const rows = layers.map((_, i) => nodes.filter(n => group(n) === i));
  const width = 840;
  const height = Math.max(340, 100 + Math.max(1, ...rows.map(row => row.length)) * 74);
  const positions = new Map<string, { x: number; y: number }>();
  rows.forEach((row, i) => row.forEach((n, j) => positions.set(n.id, { x: 145 + i * 275, y: 92 + 72 * j })));

  const pairCounts = new Map<string, number>();
  edges.forEach(e => {
    const key = e.from < e.to ? `${e.from}\u0000${e.to}` : `${e.to}\u0000${e.from}`;
    pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
  });
  const pairSlots = new Map<string, number>();
  const edgeSpecs = edges.map(e => {
    const a = positions.get(e.from)!;
    const b = positions.get(e.to)!;
    const color = edgeColor(e);
    const pairKey = e.from < e.to ? `${e.from}\u0000${e.to}` : `${e.to}\u0000${e.from}`;
    const slot = pairSlots.get(pairKey) ?? 0;
    pairSlots.set(pairKey, slot + 1);
    const pairCount = pairCounts.get(pairKey) ?? 1;
    // Cap total lane span so arrow endpoints stay within the card's ±25 half-height
    const laneStep = Math.min(12, 44 / Math.max(1, pairCount - 1));
    const delta = (slot - (pairCount - 1) / 2) * laneStep;
    const sameColumn = a.x === b.x;
    const ax = a.x + (sameColumn ? 92 : Math.sign(b.x - a.x) * 92);
    const bx = b.x + (sameColumn ? 92 : -Math.sign(b.x - a.x) * 92);
    const bend = sameColumn ? ax + 24 + Math.abs(delta) : (ax + bx) / 2 + delta;
    const self = e.from === e.to;
    const ay = a.y + delta + (self ? -8 : 0);
    const by = b.y + delta + (self ? 8 : 0);
    const labelY = self ? ay - 10 : (ay + by) / 2 - 5 + delta;
    const active = e.from === state.selected || e.to === state.selected;
    const hop = pathEdges.findIndex(edge => sameEdge(edge, e));
    return { e, color, active, ax, ay, bx, by, bend, hop, labelX: bend, labelY };
  });
  const byLabelX = [...edgeSpecs].sort((s, t) => s.labelX - t.labelX || s.labelY - t.labelY);
  for (let i = 0; i < byLabelX.length; i++) {
    const spec = byLabelX[i];
    for (let j = 0; j < i; j++) {
      const other = byLabelX[j];
      if (Math.abs(other.labelX - spec.labelX) < 60 && Math.abs(other.labelY - spec.labelY) < 14) {
        spec.labelY = Math.max(spec.labelY, other.labelY + 14);
      }
    }
  }
  const connections = edgeSpecs.map(s => `<g class="map-edge ${s.active ? 'is-active' : ''}"><title>${esc(s.e.from)} ${esc(s.e.type)} ${esc(s.e.to)}</title><path ${s.hop >= 0 ? `data-trace-hop="${s.hop}"` : ''} d="M${s.ax} ${s.ay} C${s.bend} ${s.ay},${s.bend} ${s.by},${s.bx} ${s.by}" fill="none" stroke="${s.hop >= 0 ? '#d7b56a' : s.color}" stroke-opacity="${s.active ? '0.92' : isUnconfirmedEdge(s.e) ? '0.26' : '0.45'}" stroke-width="${s.hop >= 0 ? '4' : s.active ? '1.8' : '1.25'}" ${edgeGroup(s.e) === 'evidence' || isUnconfirmedEdge(s.e) ? 'stroke-dasharray="4 3"' : ''} marker-end="url(#graph-arrow)"/><text class="map-edge-label" x="${s.labelX}" y="${s.labelY}" text-anchor="middle" fill="${s.color}">${esc(s.e.type)}${edgeStateLabel(s.e)}</text></g>`).join('');

  const trunc = (s: string, len: number) => (s.length > len ? s.slice(0, len - 1) + '…' : s);
  const cards = nodes.map(n => {
    const { x, y } = positions.get(n.id)!;
    const caption = nodeCaption(n);
    return `<g class="map-node ${pathNodes.has(n.id) ? 'path-highlight' : ''}" role="button" tabindex="0" data-node="${esc(n.id)}" aria-label="${esc(n.kind)}: ${esc(caption)}. ${esc(anchorHint(n))}" transform="translate(${x - 92} ${y - 25})"><rect width="184" height="50" rx="2" stroke="${nodeColor(n)}"/><text x="12" y="18" fill="${nodeColor(n)}" class="map-kind">${esc(n.kind)}</text><text x="12" y="36" class="map-title">${esc(trunc(caption, 24))}</text></g>`;
  }).join('');

  const view = state.logicView ?? { x: 0, y: 0, width, height };
  const mount = document.querySelector('#logic-map')!;
  mount.innerHTML = `<svg width="100%" height="${height}" viewBox="${view.x} ${view.y} ${view.width} ${view.height}" aria-label="Classified relationship map" role="group"><defs><marker id="graph-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#a89880"/></marker></defs>${layers.map((label, i) => `<rect class="map-column" x="${i * 275 + 18}" y="14" width="254" height="${height - 28}" rx="2"/><text class="map-layer" text-anchor="middle" x="${i * 275 + 145}" y="42">${label}</text>`).join('')}${connections}<circle data-trace-marker aria-hidden="true" r="5" fill="#ffe8a0" stroke="#523700" stroke-width="1.5" visibility="hidden" pointer-events="none"/>${cards}</svg>`;
  const svg = mount.querySelector('svg')!;
  const full = { x: 0, y: 0, width, height };
  logicLayout = { positions, full };
  bindLogicViewport(svg, full);
  if (pathEdges.length && state.pathResult) {
    const accepted = state.pathResult;
    const marker = svg.querySelector<SVGCircleElement>('[data-trace-marker]')!;
    const curves = new Map(Array.from(svg.querySelectorAll<SVGPathElement>('[data-trace-hop]')).map(path =>
      [Number(path.dataset.traceHop), { path, length: path.getTotalLength() }]));
    let raf = 0;
    function frame(now: number) {
      raf = 0;
      if (!svg.isConnected) return;
      const next = state.pathResult === accepted ? pathMotionFrame(accepted, now) : null;
      const curve = next ? curves.get(next.hop) : undefined;
      if (!next || !curve) { marker.setAttribute('visibility', 'hidden'); return; }
      const point = curve.path.getPointAtLength(curve.length * next.progress);
      marker.setAttribute('cx', String(point.x));
      marker.setAttribute('cy', String(point.y));
      marker.setAttribute('visibility', 'visible');
      raf = requestAnimationFrame(frame);
    }
    function wake() { if (!raf && pathMotionFrame(accepted, performance.now())) raf = requestAnimationFrame(frame); }
    svg.addEventListener('trace-replay', wake);
    wake();
  }
  mount.querySelectorAll<SVGGElement>('[data-node]').forEach(el => {
    el.onkeydown = e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        choose(el.dataset.node!, true, el);
      }
    };
  });
  renderRelationships();
}

export function focusLogicSelection() {
  const center = logicLayout.positions.get(state.selected);
  if (!center) return;
  const current = state.logicView ?? logicLayout.full;
  state.logicBack = current;
  state.logicView = frameAround(center, { width: 280, height: 180 }, logicLayout.full);
  renderLogicMap();
}

export function restoreLogicView() {
  if (!state.logicBack) return;
  state.logicView = state.logicBack;
  state.logicBack = null;
  renderLogicMap();
}

function bindLogicViewport(svg: SVGSVGElement, full: Frame) {
  svg.onwheel = event => {
    event.preventDefault();
    const current = state.logicView ?? full;
    const point = svgPoint(svg, event.clientX, event.clientY);
    state.logicView = zoomFrame(current, event.deltaY < 0 ? 1.12 : 0.9, point, full);
    svg.setAttribute('viewBox', box(state.logicView));
  };
  let drag: { x: number; y: number; frame: Frame } | null = null;
  svg.onpointerdown = event => {
    if ((event.target as Element).closest('[data-node]')) return;
    const frame = state.logicView ?? full;
    drag = { x: event.clientX, y: event.clientY, frame };
    svg.setPointerCapture(event.pointerId);
  };
  svg.onpointermove = event => {
    if (!drag) return;
    const rect = svg.getBoundingClientRect();
    const dx = (event.clientX - drag.x) / Math.max(1, rect.width) * drag.frame.width;
    const dy = (event.clientY - drag.y) / Math.max(1, rect.height) * drag.frame.height;
    state.logicView = frameAround(
      { x: drag.frame.x + drag.frame.width / 2 - dx, y: drag.frame.y + drag.frame.height / 2 - dy },
      drag.frame,
      full,
    );
    svg.setAttribute('viewBox', box(state.logicView));
  };
  svg.onpointerup = () => { drag = null; };
}

function box(frame: Frame): string {
  return `${frame.x} ${frame.y} ${frame.width} ${frame.height}`;
}

function svgPoint(svg: SVGSVGElement, clientX: number, clientY: number): { x: number; y: number } {
  const rect = svg.getBoundingClientRect();
  const frame = state.logicView ?? logicLayout.full;
  return {
    x: frame.x + ((clientX - rect.left) / Math.max(1, rect.width)) * frame.width,
    y: frame.y + ((clientY - rect.top) / Math.max(1, rect.height)) * frame.height,
  };
}
