import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { nodeCaption, nodeColor, type Edge, type Node } from './graph';
import { CARD_SIZE, computeSceneLayout, type Vec3 } from './scene3dLayout';

export type CameraPreset = 'hero' | 'top' | 'focus' | 'reset';

export type GraphSlice = {
  nodes: Node[];
  edges: Edge[];
};

export type RebuildCameraMode = 'none' | 'focus' | 'fit';

export type Scene3DController = {
  rebuild: (graph: GraphSlice, selectedId: string, cameraMode?: RebuildCameraMode) => void;
  setPreset: (preset: CameraPreset) => void;
  dispose: () => void;
};

function toVec3(v: Vec3): THREE.Vector3 {
  return new THREE.Vector3(v.x, v.y, v.z);
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth || !current) {
      current = candidate;
    } else if (lines.length < maxLines - 1) {
      lines.push(current);
      current = word;
    } else {
      current = `${current} ${words.slice(i).join(' ')}`;
      break;
    }
  }
  if (current) lines.push(current);

  const lastIdx = lines.length - 1;
  if (lastIdx >= 0 && ctx.measureText(lines[lastIdx]).width > maxWidth) {
    let trimmed = lines[lastIdx];
    while (trimmed.length > 1 && ctx.measureText(`${trimmed}…`).width > maxWidth) {
      trimmed = trimmed.slice(0, -1);
    }
    lines[lastIdx] = `${trimmed}…`;
  }
  return lines;
}

function createCardTexture(
  node: Node,
  accent: string,
  isSelected: boolean,
  isMissing: boolean,
  maxAnisotropy: number,
): THREE.CanvasTexture {
  const w = 512;
  const h = 192;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Editorial dark blueprint card fill
  ctx.fillStyle = isMissing
    ? 'rgba(32, 16, 20, 0.92)'
    : isSelected
      ? '#132234'
      : '#0e1623';
  ctx.fillRect(0, 0, w, h);

  // Subtle top highlight wash for selected focal card
  if (isSelected) {
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, 'rgba(103, 221, 200, 0.14)');
    grad.addColorStop(1, 'rgba(103, 221, 200, 0.02)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }

  // Left semantic accent stripe
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, 12, h);

  // Hairline border (dashed for missing status)
  ctx.save();
  ctx.strokeStyle = isSelected ? accent : isMissing ? '#ea786f' : 'rgba(220, 236, 255, 0.22)';
  ctx.lineWidth = isSelected ? 4 : 2;
  if (isMissing) ctx.setLineDash([12, 8]);
  ctx.strokeRect(2, 2, w - 4, h - 4);
  ctx.restore();

  // Kind eyebrow
  ctx.font = '600 22px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
  ctx.fillStyle = accent;
  ctx.textBaseline = 'top';
  ctx.fillText(node.kind.toUpperCase(), 30, 24);

  // Optional [MISSING] semantic badge
  if (isMissing) {
    ctx.font = '700 18px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
    const badgeText = 'MISSING';
    const bw = ctx.measureText(badgeText).width + 20;
    const bx = w - bw - 22;
    ctx.fillStyle = 'rgba(234, 120, 111, 0.22)';
    ctx.fillRect(bx, 20, bw, 30);
    ctx.strokeStyle = '#ea786f';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(bx, 20, bw, 30);
    ctx.fillStyle = '#ffaba3';
    ctx.fillText(badgeText, bx + 10, 25);
  }

  // Crisp title text (up to 2 lines)
  ctx.font = '600 32px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.fillStyle = '#edf4fb';
  const caption = nodeCaption(node);
  const lines = wrapText(ctx, caption, w - 54, 2);
  lines.forEach((line, idx) => {
    ctx.fillText(line, 30, 68 + idx * 42);
  });

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = Math.min(8, maxAnisotropy);
  texture.needsUpdate = true;
  return texture;
}

function createPlaneBorder(width: number, height: number, color: string, opacity: number): THREE.LineLoop {
  const hw = width / 2;
  const hh = height / 2;
  const pts = [
    new THREE.Vector3(-hw, -hh, 0),
    new THREE.Vector3(hw, -hh, 0),
    new THREE.Vector3(hw, hh, 0),
    new THREE.Vector3(-hw, hh, 0),
  ];
  const geo = new THREE.BufferGeometry().setFromPoints(pts);
  const mat = new THREE.LineBasicMaterial({ color, transparent: true, opacity });
  return new THREE.LineLoop(geo, mat);
}

export function mountScene3D(
  mount: HTMLDivElement,
  onSelect: (id: string) => void,
  hover: { onHover?: (id: string, x: number, y: number) => void; onHoverEnd?: () => void; camera?: CameraPreset } = {},
): Scene3DController {
  mount.innerHTML = '';
  mount.classList.add('scene-host');

  const labelLayer = document.createElement('div');
  labelLayer.className = 'scene-labels';
  labelLayer.setAttribute('aria-hidden', 'true');

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2('#090d14', 0.013);

  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 200);
  camera.position.set(8.5, 4.2, 12.5);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.domElement.setAttribute('aria-label', 'Interactive 3D logic relationship graph');
  mount.append(renderer.domElement, labelLayer);

  const maxAnisotropy = renderer.capabilities.getMaxAnisotropy();

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.075;
  controls.rotateSpeed = 0.72;
  controls.zoomSpeed = 0.85;
  controls.panSpeed = 0.75;
  controls.maxPolarAngle = Math.PI * 0.72;
  controls.minPolarAngle = 0.14;
  controls.minDistance = 3.8;
  controls.maxDistance = 38;

  // Subtle architectural floor reference grid far below the upright Z-planes
  const grid = new THREE.GridHelper(32, 32, '#6d5a3a', '#241f18');
  grid.position.y = -4.2;
  const gridMats = Array.isArray(grid.material) ? grid.material : [grid.material];
  gridMats.forEach(mat => {
    mat.transparent = true;
    mat.opacity = 0.34;
  });
  scene.add(grid);

  const graphGroup = new THREE.Group();
  scene.add(graphGroup);

  const cardGeo = new THREE.BoxGeometry(CARD_SIZE.width, CARD_SIZE.height, CARD_SIZE.thickness);
  const coneGeo = new THREE.ConeGeometry(0.062, 0.20, 10);
  const dotGeo = new THREE.SphereGeometry(0.042, 8, 8);

  type Disposable = { dispose: () => void };
  let resources: Disposable[] = [];
  let pickables: THREE.Mesh[] = [];

  type NodeVisual = {
    mesh: THREE.Mesh;
    faceMat: THREE.MeshBasicMaterial;
    sideMat: THREE.MeshBasicMaterial;
    frameMat: THREE.LineBasicMaterial;
    baseZ: number;
  };
  let nodeVisuals = new Map<string, NodeVisual>();
  let nodePositions = new Map<string, THREE.Vector3>();

  type EdgeVisual = {
    from: string;
    to: string;
    type: string;
    lineMat: THREE.Material & { opacity: number };
    arrowMat: THREE.MeshBasicMaterial;
    dotMat: THREE.MeshBasicMaterial;
    labelEl: HTMLDivElement;
  };
  let edgeVisuals: EdgeVisual[] = [];

  let currentEdges: Edge[] = [];
  let currentSelected = '';
  let hoveredId = '';
  let hasInitialFit = false;
  let disposed = false;

  type ProjectedLabel = {
    el: HTMLDivElement;
    worldPos: THREE.Vector3;
    kind: 'layer' | 'edge';
    edgeFrom?: string;
    edgeTo?: string;
    priority: number;
  };
  let labels: ProjectedLabel[] = [];

  // Smooth camera transition state
  let animStart = 0;
  let animDuration = 0;
  const animFromPos = new THREE.Vector3();
  const animToPos = new THREE.Vector3();
  const animFromTarget = new THREE.Vector3();
  const animToTarget = new THREE.Vector3();

  const startCameraAnim = (toPos: THREE.Vector3, toTarget: THREE.Vector3, duration = 480) => {
    animFromPos.copy(camera.position);
    animToPos.copy(toPos);
    animFromTarget.copy(controls.target);
    animToTarget.copy(toTarget);
    animStart = performance.now();
    animDuration = duration;
    requestRender();
  };

  const cancelCameraAnim = () => {
    animDuration = 0;
  };
  controls.addEventListener('start', cancelCameraAnim);

  const computeGraphBounds = () => {
    const box = new THREE.Box3();
    if (nodePositions.size > 0) {
      nodePositions.forEach(pos => {
        box.expandByPoint(new THREE.Vector3(pos.x - CARD_SIZE.width * 0.65, pos.y - CARD_SIZE.height * 0.8, pos.z - 0.6));
        box.expandByPoint(new THREE.Vector3(pos.x + CARD_SIZE.width * 0.65, pos.y + CARD_SIZE.height * 0.8, pos.z + 0.6));
      });
    } else {
      box.setFromCenterAndSize(new THREE.Vector3(0, 0, 0), new THREE.Vector3(8, 4, 10));
    }
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);
    const radius = Math.max(4.4, size.length() * 0.5);
    return { center, radius };
  };

  const computeFitDistance = (radius: number) => {
    const vFovRad = THREE.MathUtils.degToRad(camera.fov);
    const aspect = Math.max(0.35, camera.aspect);
    const hFovRad = 2 * Math.atan(Math.tan(vFovRad / 2) * aspect);
    const limitingFov = Math.min(vFovRad, hFovRad);
    const fitDist = (radius / Math.sin(limitingFov / 2)) * (aspect < 1 ? 1.06 : 0.88);
    return THREE.MathUtils.clamp(fitDist, 8.2, 34);
  };

  const frameCamera = (preset: CameraPreset, animate: boolean) => {
    const { center, radius } = computeGraphBounds();
    const dist = computeFitDistance(radius);

    const target = center.clone();
    const pos = new THREE.Vector3();

    if (preset === 'top') {
      // Overhead plan view angled slightly forward so card faces and Z-depth planes remain legible
      pos.set(center.x, center.y + dist * 1.08, center.z + dist * 0.44);
    } else if (preset === 'focus' && currentSelected && nodePositions.has(currentSelected)) {
      const focusIds = new Set<string>([currentSelected]);
      currentEdges.forEach(e => {
        if (e.from === currentSelected) focusIds.add(e.to);
        if (e.to === currentSelected) focusIds.add(e.from);
      });
      const focusBox = new THREE.Box3();
      focusIds.forEach(id => {
        const p = nodePositions.get(id);
        if (!p) return;
        focusBox.expandByPoint(new THREE.Vector3(p.x - CARD_SIZE.width * 0.65, p.y - CARD_SIZE.height * 0.8, p.z - 0.5));
        focusBox.expandByPoint(new THREE.Vector3(p.x + CARD_SIZE.width * 0.65, p.y + CARD_SIZE.height * 0.8, p.z + 0.5));
      });
      const focusCenter = new THREE.Vector3();
      const focusSize = new THREE.Vector3();
      focusBox.getCenter(focusCenter);
      focusBox.getSize(focusSize);
      const focusRadius = Math.max(2.6, focusSize.length() * 0.5);
      const focusDist = computeFitDistance(focusRadius);
      target.copy(focusCenter);
      pos.set(
        focusCenter.x + focusDist * 0.52,
        focusCenter.y + focusDist * 0.24,
        focusCenter.z + focusDist * 0.82,
      );
    } else {
      // 3/4 exploded axonometric angle: Surface plane in front-left, Logic & Evidence receding along -Z
      pos.set(center.x + dist * 0.58, center.y + dist * 0.24, center.z + dist * 0.78);
    }

    if (animate) {
      startCameraAnim(pos, target, 520);
    } else {
      cancelCameraAnim();
      camera.position.copy(pos);
      controls.target.copy(target);
      controls.update();
      requestRender();
    }
  };

  const fitCurrentView = (animate: boolean) => {
    const { center, radius } = computeGraphBounds();
    const dist = computeFitDistance(radius);
    const dir = camera.position.clone().sub(controls.target);
    if (dir.lengthSq() < 1e-6) {
      dir.set(0.58, 0.24, 0.78);
    }
    dir.normalize();
    const pos = center.clone().addScaledVector(dir, dist);
    if (animate) {
      startCameraAnim(pos, center, 480);
    } else {
      cancelCameraAnim();
      camera.position.copy(pos);
      controls.target.copy(center);
      controls.update();
      requestRender();
    }
  };

  const clearGraph = () => {
    graphGroup.clear();
    resources.forEach(r => r.dispose());
    resources = [];
    pickables = [];
    nodeVisuals.clear();
    nodePositions.clear();
    edgeVisuals = [];
    labelLayer.replaceChildren();
    labels = [];
  };

  const updateFocusVisuals = () => {
    const activeId = hoveredId || currentSelected;
    const activeAdjacent = new Set<string>();
    if (activeId) {
      currentEdges.forEach(e => {
        if (e.from === activeId) activeAdjacent.add(e.to);
        if (e.to === activeId) activeAdjacent.add(e.from);
      });
    }

    nodeVisuals.forEach((visual, id) => {
      const isSelected = id === currentSelected;
      const isHovered = id === hoveredId;
      const isAdjacent = activeAdjacent.has(id);
      const isEmphasized = !activeId || isSelected || isHovered || isAdjacent;

      visual.faceMat.opacity = isSelected || isHovered ? 1 : isAdjacent ? 0.94 : !activeId ? 0.95 : 0.3;
      visual.sideMat.opacity = visual.faceMat.opacity;
      visual.frameMat.opacity = isSelected ? 1 : isHovered ? 0.92 : isAdjacent ? 0.65 : !activeId ? 0.45 : 0.16;

      const zLift = isSelected ? 0.22 : isHovered ? 0.12 : 0;
      visual.mesh.position.z = visual.baseZ + zLift;
      const scale = isSelected ? 1.06 : isHovered ? 1.03 : 1;
      visual.mesh.scale.set(scale, scale, 1);
      if (isEmphasized) visual.mesh.renderOrder = 2;
      else visual.mesh.renderOrder = 1;
    });

    edgeVisuals.forEach(ev => {
      const touchesActive = !!activeId && (ev.from === activeId || ev.to === activeId);
      ev.lineMat.opacity = touchesActive ? 0.95 : !activeId ? 0.42 : 0.14;
      ev.arrowMat.opacity = touchesActive ? 0.98 : !activeId ? 0.52 : 0.18;
      ev.dotMat.opacity = touchesActive ? 0.95 : !activeId ? 0.45 : 0.15;
      ev.labelEl.hidden = !touchesActive;
    });

    requestRender();
  };

  const rebuild = ({ nodes, edges }: GraphSlice, selectedId: string, cameraMode: RebuildCameraMode = 'none') => {
    clearGraph();
    currentSelected = selectedId;
    currentEdges = edges;

    const layout = computeSceneLayout(nodes, edges);

    // Adjust subtle floor reference grid beneath tallest plane
    const maxPlaneHeight = Math.max(...layout.planes.map(p => p.height), 3.2);
    grid.position.y = -(maxPlaneHeight / 2) - 1.15;

    // 1. Render upright translucent blueprint Z-planes
    layout.planes.forEach(plane => {
      const { spec, width, height, center, nodeCount } = plane;

      const planeGeo = new THREE.PlaneGeometry(width, height);
      const planeMat = new THREE.MeshBasicMaterial({
        color: spec.color,
        transparent: true,
        opacity: nodeCount ? 0.045 : 0.02,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const planeMesh = new THREE.Mesh(planeGeo, planeMat);
      planeMesh.position.set(center.x, center.y, center.z - 0.04);
      resources.push(planeGeo, planeMat);
      graphGroup.add(planeMesh);

      const border = createPlaneBorder(width, height, spec.color, nodeCount ? 0.36 : 0.14);
      border.position.set(center.x, center.y, center.z - 0.035);
      resources.push(border.geometry, border.material as THREE.Material);
      graphGroup.add(border);

      // Plane header label projected at top-left of upright plane
      const layerEl = document.createElement('div');
      layerEl.className = 'scene-layer-label';
      layerEl.style.setProperty('--layer-accent', spec.color);
      layerEl.textContent = `0${spec.index + 1} ${spec.title} (${nodeCount})`;
      labelLayer.append(layerEl);
      labels.push({
        el: layerEl,
        worldPos: new THREE.Vector3(center.x - width / 2 + 0.12, center.y + height / 2 + 0.24, center.z),
        kind: 'layer',
        priority: 0.6,
      });
    });

    // 2. Render thin floating 3D logic cards
    layout.nodes.forEach(item => {
      const { node, position } = item;
      const isSelected = node.id === selectedId;
      const isMissing = node.status === 'missing';
      const accent = nodeColor(node);
      const pos = toVec3(position);
      nodePositions.set(node.id, pos);

      const tex = createCardTexture(node, accent, isSelected, isMissing, maxAnisotropy);
      const faceMat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        opacity: 1,
      });
      const sideMat = new THREE.MeshBasicMaterial({
        color: accent,
        transparent: true,
        opacity: 0.55,
      });

      // BoxGeometry material order: +X, -X, +Y, -Y, +Z (front), -Z (back — BoxGeometry orients UVs upright)
      const materials = [sideMat, sideMat, sideMat, sideMat, faceMat, faceMat];
      const mesh = new THREE.Mesh(cardGeo, materials);
      mesh.position.copy(pos);
      mesh.userData.id = node.id;

      // Crisp hairline focus frame mounted on both front and back faces
      const frame = createPlaneBorder(
        CARD_SIZE.width + 0.08,
        CARD_SIZE.height + 0.08,
        accent,
        isSelected ? 1 : 0.45,
      );
      frame.position.z = CARD_SIZE.thickness / 2 + 0.008;
      mesh.add(frame);

      const backFrame = new THREE.LineLoop(frame.geometry, frame.material);
      backFrame.position.z = -(CARD_SIZE.thickness / 2 + 0.008);
      mesh.add(backFrame);

      resources.push(tex, faceMat, sideMat, frame.geometry, frame.material as THREE.Material);
      graphGroup.add(mesh);
      pickables.push(mesh);
      nodeVisuals.set(node.id, {
        mesh,
        faceMat,
        sideMat,
        frameMat: frame.material as THREE.LineBasicMaterial,
        baseZ: pos.z,
      });
    });

    // 3. Render 3D schematic edges (solid logic, dashed evidence, dotted other)
    layout.edges.forEach(item => {
      const curve = new THREE.CubicBezierCurve3(
        toVec3(item.start),
        toVec3(item.c1),
        toVec3(item.c2),
        toVec3(item.end),
      );

      let lineMat: THREE.Material & { opacity: number };

      if (item.style === 'solid') {
        const tubeGeo = new THREE.TubeGeometry(curve, 28, 0.017, 6, false);
        const mat = new THREE.MeshBasicMaterial({
          color: item.color,
          transparent: true,
          opacity: 0.42,
        });
        const tube = new THREE.Mesh(tubeGeo, mat);
        resources.push(tubeGeo, mat);
        graphGroup.add(tube);
        lineMat = mat;
      } else {
        const points = curve.getPoints(36);
        const lineGeo = new THREE.BufferGeometry().setFromPoints(points);
        const mat = new THREE.LineDashedMaterial({
          color: item.color,
          dashSize: item.style === 'dashed' ? 0.24 : 0.08,
          gapSize: 0.14,
          transparent: true,
          opacity: 0.42,
        });
        const line = new THREE.Line(lineGeo, mat);
        line.computeLineDistances();
        resources.push(lineGeo, mat);
        graphGroup.add(line);
        lineMat = mat;
      }

      // Origin anchor dot
      const dotMat = new THREE.MeshBasicMaterial({
        color: item.color,
        transparent: true,
        opacity: 0.45,
      });
      const dot = new THREE.Mesh(dotGeo, dotMat);
      dot.position.copy(curve.getPoint(0.02));
      resources.push(dotMat);
      graphGroup.add(dot);

      // Directional arrowhead strictly following recorded from -> to direction
      const tArrow = item.selfLoop ? 0.86 : item.crossLayer ? 0.84 : 0.78;
      const arrowPos = curve.getPoint(tArrow);
      const tangent = curve.getTangent(tArrow).normalize();
      const arrowMat = new THREE.MeshBasicMaterial({
        color: item.color,
        transparent: true,
        opacity: 0.52,
      });
      const arrow = new THREE.Mesh(coneGeo, arrowMat);
      arrow.position.copy(arrowPos);
      arrow.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tangent);
      resources.push(arrowMat);
      graphGroup.add(arrow);

      // Exact edge.type label (shown when edge touches selected or hovered node)
      const edgeEl = document.createElement('div');
      edgeEl.className = 'scene-edge-label';
      edgeEl.style.setProperty('--edge-accent', item.color);
      edgeEl.textContent = item.edge.type;
      edgeEl.hidden = true;
      labelLayer.append(edgeEl);
      labels.push({
        el: edgeEl,
        worldPos: curve.getPoint(0.5).add(new THREE.Vector3(0, 0.14, 0)),
        kind: 'edge',
        edgeFrom: item.edge.from,
        edgeTo: item.edge.to,
        priority: 1.8,
      });

      edgeVisuals.push({
        from: item.edge.from,
        to: item.edge.to,
        type: item.edge.type,
        lineMat,
        arrowMat,
        dotMat,
        labelEl: edgeEl,
      });
    });

    updateFocusVisuals();

    if (!hasInitialFit) {
      hasInitialFit = true;
      frameCamera(hover.camera ?? 'hero', false);
    } else if (cameraMode === 'fit') {
      fitCurrentView(true);
    } else if (cameraMode === 'focus' && selectedId && nodePositions.has(selectedId)) {
      const { center } = computeGraphBounds();
      const targetPos = nodePositions.get(selectedId)!.clone().lerp(center, 0.35);
      const offset = camera.position.clone().sub(controls.target);
      const clampedDist = THREE.MathUtils.clamp(offset.length(), 9.0, 18.0);
      offset.setLength(clampedDist);
      startCameraAnim(targetPos.clone().add(offset), targetPos, 460);
    }
  };

  // Pointer interaction: hover highlight + click-to-select
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let downX = 0;
  let downY = 0;

  const castPointer = (clientX: number, clientY: number) => {
    const rect = renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return undefined;
    pointer.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    raycaster.setFromCamera(pointer, camera);
    const hit = raycaster.intersectObjects(pickables, false)[0];
    return hit ? String(hit.object.userData.id) : undefined;
  };

  const onPointerDown = (e: PointerEvent) => {
    downX = e.clientX;
    downY = e.clientY;
  };
  const onPointerMove = (e: PointerEvent) => {
    const hitId = castPointer(e.clientX, e.clientY) ?? '';
    if (hitId !== hoveredId) {
      hoveredId = hitId;
      renderer.domElement.style.cursor = hoveredId ? 'pointer' : 'grab';
      updateFocusVisuals();
    }
    if (hoveredId) hover.onHover?.(hoveredId, e.clientX, e.clientY);
    else hover.onHoverEnd?.();
  };
  const onPointerUp = (e: PointerEvent) => {
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return;
    const hitId = castPointer(e.clientX, e.clientY);
    if (hitId) onSelect(hitId);
  };
  const onPointerLeave = () => {
    if (hoveredId) {
      hoveredId = '';
      renderer.domElement.style.cursor = 'grab';
      updateFocusVisuals();
      hover.onHoverEnd?.();
    }
  };

  renderer.domElement.style.cursor = 'grab';
  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  renderer.domElement.addEventListener('pointermove', onPointerMove);
  renderer.domElement.addEventListener('pointerup', onPointerUp);
  renderer.domElement.addEventListener('pointerleave', onPointerLeave);

  // Project plane headers and active edge type badges to crisp 2D HTML overlay
  const projVec = new THREE.Vector3();
  const updateLabels = () => {
    const w = mount.clientWidth;
    const h = mount.clientHeight;
    if (!w || !h) return;

    const placed: { x: number; y: number; w: number; h: number }[] = [];
    const sorted = [...labels].sort((a, b) => b.priority - a.priority);

    for (const item of sorted) {
      if (item.el.hidden) continue;

      projVec.copy(item.worldPos).project(camera);
      const behind = projVec.z > 1 || projVec.z < -1;
      const x = (projVec.x * 0.5 + 0.5) * w;
      const y = (-projVec.y * 0.5 + 0.5) * h;

      if (behind || x < -120 || x > w + 120 || y < -60 || y > h + 60) {
        item.el.style.opacity = '0';
        continue;
      }

      const dist = camera.position.distanceTo(item.worldPos);
      const depthScale = THREE.MathUtils.clamp(13 / Math.max(6, dist), 0.8, 1.04);

      const boxW = item.kind === 'layer' ? 150 : 94;
      const boxH = item.kind === 'layer' ? 22 : 20;
      let occluded = false;
      if (item.kind === 'edge') {
        for (const box of placed) {
          if (Math.abs(x - box.x) < (boxW + box.w) * 0.44 && Math.abs(y - box.y) < (boxH + box.h) * 0.48) {
            occluded = true;
            break;
          }
        }
      }

      if (occluded) {
        item.el.style.opacity = '0';
        continue;
      }

      placed.push({ x, y, w: boxW, h: boxH });
      item.el.style.opacity = '';
      item.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(${item.kind === 'layer' ? '0%' : '-50%'}, -100%) scale(${depthScale.toFixed(3)})`;
    }
  };

  let rafId = 0;
  let needsRender = false;
  const prevCamPos = new THREE.Vector3();
  const prevTarget = new THREE.Vector3();

  function requestRender() {
    if (disposed) return;
    needsRender = true;
    if (!rafId) rafId = requestAnimationFrame(tick);
  }

  function tick(now: number) {
    rafId = 0;
    if (disposed) return;

    prevCamPos.copy(camera.position);
    prevTarget.copy(controls.target);

    if (animDuration > 0) {
      const t = Math.min(1, (now - animStart) / animDuration);
      const ease = 1 - Math.pow(1 - t, 3);
      camera.position.lerpVectors(animFromPos, animToPos, ease);
      controls.target.lerpVectors(animFromTarget, animToTarget, ease);
      if (t >= 1) animDuration = 0;
    }

    const dampingActive = controls.update();
    renderer.render(scene, camera);
    updateLabels();
    needsRender = false;

    const moved =
      prevCamPos.distanceToSquared(camera.position) > 1e-8 ||
      prevTarget.distanceToSquared(controls.target) > 1e-8;
    if (!rafId && (animDuration > 0 || dampingActive || moved || needsRender)) {
      rafId = requestAnimationFrame(tick);
    }
  }

  const onControlsChange = () => requestRender();
  controls.addEventListener('change', onControlsChange);

  let width = 1;
  let height = 1;
  const resize = () => {
    width = Math.max(1, mount.clientWidth);
    height = Math.max(1, mount.clientHeight);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height);
    requestRender();
  };

  const ro = new ResizeObserver(resize);
  ro.observe(mount);
  resize();

  return {
    rebuild,
    setPreset: preset => frameCamera(preset, true),
    dispose: () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      ro.disconnect();
      controls.removeEventListener('start', cancelCameraAnim);
      controls.removeEventListener('change', onControlsChange);
      controls.dispose();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
      clearGraph();
      cardGeo.dispose();
      coneGeo.dispose();
      dotGeo.dispose();
      grid.geometry.dispose();
      gridMats.forEach(m => m.dispose());
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
