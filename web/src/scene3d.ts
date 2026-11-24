import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { edgeColor, edgeGroup, group, nodeCaption, nodeColor, type Edge, type Node } from './graph';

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

const LAYERS = [
  { title: 'Surface', color: '#67ddc8', elevation: 0.55 },
  { title: 'Logic & design', color: '#8f88ff', elevation: 0.0 },
  { title: 'Development evidence', color: '#f4bb6d', elevation: -0.55 },
] as const;

function createRoundedBoxGeometry(width: number, height: number, depth: number, radius: number): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  const hw = width / 2;
  const hd = depth / 2;
  const r = Math.min(radius, hw, hd);
  shape.moveTo(-hw + r, -hd);
  shape.lineTo(hw - r, -hd);
  shape.quadraticCurveTo(hw, -hd, hw, -hd + r);
  shape.lineTo(hw, hd - r);
  shape.quadraticCurveTo(hw, hd, hw - r, hd);
  shape.lineTo(-hw + r, hd);
  shape.quadraticCurveTo(-hw, hd, -hw, hd - r);
  shape.lineTo(-hw, -hd + r);
  shape.quadraticCurveTo(-hw, -hd, -hw + r, -hd);

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: height,
    bevelEnabled: true,
    bevelSegments: 3,
    steps: 1,
    bevelSize: 0.045,
    bevelThickness: 0.045,
  });
  geo.rotateX(-Math.PI / 2);
  geo.center();
  return geo;
}

export function mountScene3D(
  mount: HTMLDivElement,
  onSelect: (id: string) => void,
): Scene3DController {
  mount.innerHTML = '';
  mount.classList.add('scene-host');

  const labelLayer = document.createElement('div');
  labelLayer.className = 'scene-labels';
  labelLayer.setAttribute('aria-hidden', 'true');

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2('#090d14', 0.019);

  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 180);
  camera.position.set(8.5, 6.2, 11.5);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.setAttribute('aria-label', 'Interactive 3D classified relationship graph');
  mount.append(renderer.domElement, labelLayer);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.075;
  controls.rotateSpeed = 0.72;
  controls.zoomSpeed = 0.85;
  controls.panSpeed = 0.75;
  controls.maxPolarAngle = Math.PI * 0.485;
  controls.minPolarAngle = 0.18;
  controls.minDistance = 4.2;
  controls.maxDistance = 34;

  // 3-point studio lighting + hemisphere fill for crisp 3D shading
  const hemi = new THREE.HemisphereLight('#b8d6f5', '#101824', 0.85);
  scene.add(hemi);

  const keyLight = new THREE.DirectionalLight('#f4f9ff', 1.45);
  keyLight.position.set(8, 15, 11);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1024, 1024);
  keyLight.shadow.camera.near = 2;
  keyLight.shadow.camera.far = 42;
  const shadowSpan = 13;
  keyLight.shadow.camera.left = -shadowSpan;
  keyLight.shadow.camera.right = shadowSpan;
  keyLight.shadow.camera.top = shadowSpan;
  keyLight.shadow.camera.bottom = -shadowSpan;
  keyLight.shadow.bias = -0.0005;
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight('#67ddc8', 0.7);
  rimLight.position.set(-11, 7, -10);
  scene.add(rimLight);

  const warmFill = new THREE.PointLight('#f4bb6d', 0.5, 32, 1.5);
  warmFill.position.set(9, 4, -6);
  scene.add(warmFill);

  // Subtle architectural ground grid + shadow catcher
  const grid = new THREE.GridHelper(36, 36, '#1f3045', '#131d2b');
  grid.position.y = -1.45;
  const gridMats = Array.isArray(grid.material) ? grid.material : [grid.material];
  gridMats.forEach(mat => {
    mat.transparent = true;
    mat.opacity = 0.42;
  });
  scene.add(grid);

  const shadowFloorGeo = new THREE.PlaneGeometry(42, 42);
  const shadowFloorMat = new THREE.ShadowMaterial({ opacity: 0.28 });
  const shadowFloor = new THREE.Mesh(shadowFloorGeo, shadowFloorMat);
  shadowFloor.rotation.x = -Math.PI / 2;
  shadowFloor.position.y = -1.44;
  shadowFloor.receiveShadow = true;
  scene.add(shadowFloor);

  const graphGroup = new THREE.Group();
  scene.add(graphGroup);

  const nodeGeo = createRoundedBoxGeometry(0.98, 0.34, 0.72, 0.12);
  const ringGeo = new THREE.TorusGeometry(0.68, 0.028, 12, 40);
  ringGeo.rotateX(Math.PI / 2);
  const coneGeo = new THREE.ConeGeometry(0.085, 0.24, 12);

  type Disposable = { dispose: () => void };
  let resources: Disposable[] = [];
  let pickables: THREE.Mesh[] = [];
  let nodeMeshes = new Map<string, THREE.Mesh>();
  let nodePositions = new Map<string, THREE.Vector3>();
  let adjacentIds = new Set<string>();
  let currentSelected = '';
  let hoveredId = '';
  let hasInitialFit = false;
  let disposed = false;

  type ProjectedLabel = {
    el: HTMLDivElement;
    worldPos: THREE.Vector3;
    kind: 'node' | 'layer' | 'edge';
    nodeId?: string;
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
      nodePositions.forEach(pos => box.expandByPoint(pos));
      box.expandByScalar(1.9);
    } else {
      box.setFromCenterAndSize(new THREE.Vector3(0, 0, 0), new THREE.Vector3(10, 3, 6));
    }
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);
    const radius = Math.max(3.6, size.length() * 0.5);
    return { center, radius };
  };

  const computeFitDistance = (radius: number) => {
    const vFovRad = THREE.MathUtils.degToRad(camera.fov);
    const aspect = Math.max(0.35, camera.aspect);
    const hFovRad = 2 * Math.atan(Math.tan(vFovRad / 2) * aspect);
    const limitingFov = Math.min(vFovRad, hFovRad);
    const fitDist = (radius / Math.sin(limitingFov / 2)) * (aspect < 1 ? 1.05 : 0.84);
    return THREE.MathUtils.clamp(fitDist, 7.5, 30);
  };

  const frameCamera = (preset: CameraPreset, animate: boolean) => {
    const { center, radius } = computeGraphBounds();
    const dist = computeFitDistance(radius);

    const target = center.clone();
    const pos = new THREE.Vector3();

    if (preset === 'top') {
      pos.set(center.x, center.y + dist * 1.15, center.z + dist * 0.22);
    } else if (preset === 'focus' && currentSelected && nodePositions.has(currentSelected)) {
      const nodePos = nodePositions.get(currentSelected)!;
      target.copy(nodePos);
      pos.set(nodePos.x + 3.4, nodePos.y + 3.1, nodePos.z + 5.2);
    } else {
      // Hero low-angle 3/4 perspective showcasing depth across stepped decks
      pos.set(center.x + dist * 0.42, center.y + dist * 0.44, center.z + dist * 0.86);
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
      dir.set(0.42, 0.44, 0.86);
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
    nodeMeshes.clear();
    nodePositions.clear();
    labelLayer.replaceChildren();
    labels = [];
  };

  const updateHoverVisuals = () => {
    nodeMeshes.forEach((mesh, id) => {
      const mat = mesh.material as THREE.MeshStandardMaterial;
      const isSelected = id === currentSelected;
      const isHovered = id === hoveredId;
      const isAdjacent = adjacentIds.has(id);
      mat.emissiveIntensity = isSelected ? 0.52 : isHovered ? 0.38 : isAdjacent ? 0.16 : 0.08;
      mat.opacity = isSelected || isHovered || isAdjacent || !currentSelected ? 1 : 0.72;
      const targetScale = isSelected ? 1.16 : isHovered ? 1.08 : 1;
      mesh.scale.setScalar(targetScale);
    });
    labels.forEach(item => {
      if (item.kind !== 'node' || !item.nodeId) return;
      const isSelected = item.nodeId === currentSelected;
      const isHovered = item.nodeId === hoveredId;
      const isAdjacent = adjacentIds.has(item.nodeId);
      item.el.classList.toggle('is-selected', isSelected);
      item.el.classList.toggle('is-hovered', isHovered);
      item.el.classList.toggle('is-adjacent', isAdjacent && !isSelected);
      item.el.classList.toggle('is-dim', !isSelected && !isHovered && !isAdjacent && !!currentSelected);
      item.priority = isSelected ? 3 : isHovered ? 2.5 : isAdjacent ? 2 : 1;
    });
    requestRender();
  };

  const rebuild = ({ nodes, edges }: GraphSlice, selectedId: string, cameraMode: RebuildCameraMode = 'none') => {
    clearGraph();
    currentSelected = selectedId;
    adjacentIds = new Set<string>();
    edges.forEach(e => {
      if (e.from === selectedId) adjacentIds.add(e.to);
      if (e.to === selectedId) adjacentIds.add(e.from);
    });

    const layerSpacingX = 4.6;
    const nodeSpacingZ = 1.68;

    LAYERS.forEach((layerCfg, layerIdx) => {
      const members = nodes.filter(n => group(n) === layerIdx);
      const x = (layerIdx - 1) * layerSpacingX;
      const y = layerCfg.elevation;
      const deckDepth = Math.max(3.6, members.length * nodeSpacingZ + 1.5);
      const deckWidth = 3.5;

      // Translucent elevated 3D glass deck
      const deckGeo = new THREE.BoxGeometry(deckWidth, 0.12, deckDepth);
      const deckMat = new THREE.MeshStandardMaterial({
        color: layerCfg.color,
        roughness: 0.38,
        metalness: 0.15,
        transparent: true,
        opacity: members.length ? 0.14 : 0.06,
      });
      const deck = new THREE.Mesh(deckGeo, deckMat);
      deck.position.set(x, y - 0.34, 0);
      deck.receiveShadow = true;
      resources.push(deckGeo, deckMat);
      graphGroup.add(deck);

      // Glowing crisp deck rim
      const edgesGeo = new THREE.EdgesGeometry(deckGeo);
      const edgesMat = new THREE.LineBasicMaterial({
        color: layerCfg.color,
        transparent: true,
        opacity: members.length ? 0.45 : 0.16,
      });
      const rim = new THREE.LineSegments(edgesGeo, edgesMat);
      rim.position.copy(deck.position);
      resources.push(edgesGeo, edgesMat);
      graphGroup.add(rim);

      // Layer label anchored to front-center of the deck
      const layerEl = document.createElement('div');
      layerEl.className = 'scene-layer-label';
      layerEl.style.setProperty('--layer-accent', layerCfg.color);
      layerEl.textContent = layerCfg.title;
      labelLayer.append(layerEl);
      labels.push({
        el: layerEl,
        worldPos: new THREE.Vector3(x, y - 0.22, deckDepth / 2 + 0.36),
        kind: 'layer',
        priority: 0.5,
      });

      members.forEach((node, idx) => {
        const z = (idx - (members.length - 1) / 2) * nodeSpacingZ;
        const isSelected = node.id === selectedId;
        const pos = new THREE.Vector3(x, y + (isSelected ? 0.12 : 0), z);
        nodePositions.set(node.id, pos);

        const accent = nodeColor(node);
        const mat = new THREE.MeshStandardMaterial({
          color: accent,
          emissive: accent,
          emissiveIntensity: isSelected ? 0.52 : 0.14,
          roughness: 0.28,
          metalness: 0.22,
          transparent: true,
          opacity: 1,
        });
        const mesh = new THREE.Mesh(nodeGeo, mat);
        mesh.position.copy(pos);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.userData.id = node.id;
        resources.push(mat);
        graphGroup.add(mesh);
        pickables.push(mesh);
        nodeMeshes.set(node.id, mesh);

        // Selection beacon ring beneath selected node
        if (isSelected) {
          const ringMat = new THREE.MeshBasicMaterial({
            color: accent,
            transparent: true,
            opacity: 0.85,
          });
          const ring = new THREE.Mesh(ringGeo, ringMat);
          ring.position.set(x, y - 0.24, z);
          resources.push(ringMat);
          graphGroup.add(ring);
        }

        // Crisp HTML projected label
        const el = document.createElement('div');
        el.className = 'scene-node-label';
        el.style.setProperty('--node-accent', accent);
        const kindSpan = document.createElement('span');
        kindSpan.className = 'scene-node-kind';
        kindSpan.textContent = node.kind;
        const titleSpan = document.createElement('span');
        titleSpan.className = 'scene-node-title';
        titleSpan.textContent = nodeCaption(node);
        el.append(kindSpan, titleSpan);
        labelLayer.append(el);
        labels.push({
          el,
          worldPos: new THREE.Vector3(pos.x, pos.y + 0.42, pos.z),
          kind: 'node',
          nodeId: node.id,
          priority: isSelected ? 3 : 1,
        });
      });
    });

    // Smooth 3D Bezier curved connections with tangent-aligned arrowheads
    edges.forEach((edge, idx) => {
      const a = nodePositions.get(edge.from);
      const b = nodePositions.get(edge.to);
      if (!a || !b) return;

      const color = edgeColor(edge);
      const touchesSelected = edge.from === selectedId || edge.to === selectedId;
      const isEvidence = edgeGroup(edge) === 'evidence';
      const selfLoop = edge.from === edge.to;

      const start = a.clone();
      const end = b.clone();
      const dist = start.distanceTo(end);
      const mid = start.clone().lerp(end, 0.5);
      const lift = selfLoop ? 1.15 : Math.min(2.1, 0.55 + dist * 0.16 + (idx % 3) * 0.22);
      const lateral = selfLoop ? 0.85 : ((idx % 3) - 1) * 0.22;
      const ctrl = mid.add(new THREE.Vector3(selfLoop ? 0.75 : 0, lift, lateral));

      const curve = new THREE.QuadraticBezierCurve3(start, ctrl, end);
      const radius = touchesSelected ? 0.032 : 0.02;
      const tubeGeo = new THREE.TubeGeometry(curve, 24, radius, 8, false);
      const tubeMat = new THREE.MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity: touchesSelected ? 0.65 : 0.2,
        roughness: 0.4,
        transparent: true,
        opacity: touchesSelected ? 0.92 : isEvidence ? 0.48 : 0.4,
      });
      const tube = new THREE.Mesh(tubeGeo, tubeMat);
      resources.push(tubeGeo, tubeMat);
      graphGroup.add(tube);

      // Arrowhead near target end
      const tArrow = selfLoop ? 0.82 : Math.max(0.55, 1 - 0.58 / Math.max(1.2, dist));
      const arrowPos = curve.getPoint(tArrow);
      const tangent = curve.getTangent(tArrow).normalize();
      const arrowMat = new THREE.MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity: touchesSelected ? 0.7 : 0.25,
        transparent: true,
        opacity: touchesSelected ? 0.95 : 0.55,
      });
      const arrow = new THREE.Mesh(coneGeo, arrowMat);
      arrow.position.copy(arrowPos);
      arrow.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tangent);
      arrow.scale.setScalar(touchesSelected ? 1.05 : 0.82);
      resources.push(arrowMat);
      graphGroup.add(arrow);

      if (touchesSelected) {
        const edgeEl = document.createElement('div');
        edgeEl.className = 'scene-edge-label';
        edgeEl.style.setProperty('--edge-accent', color);
        edgeEl.textContent = edge.type;
        labelLayer.append(edgeEl);
        labels.push({
          el: edgeEl,
          worldPos: curve.getPoint(0.5).add(new THREE.Vector3(0, 0.14, 0)),
          kind: 'edge',
          priority: 1.6,
        });
      }
    });

    updateHoverVisuals();

    if (!hasInitialFit) {
      hasInitialFit = true;
      frameCamera('hero', false);
    } else if (cameraMode === 'fit') {
      fitCurrentView(true);
    } else if (cameraMode === 'focus' && selectedId && nodePositions.has(selectedId)) {
      const { center } = computeGraphBounds();
      const targetPos = nodePositions.get(selectedId)!.clone().lerp(center, 0.35);
      const offset = camera.position.clone().sub(controls.target);
      const clampedDist = THREE.MathUtils.clamp(offset.length(), 10.5, 16.5);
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
      updateHoverVisuals();
    }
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
      updateHoverVisuals();
    }
  };

  renderer.domElement.style.cursor = 'grab';
  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  renderer.domElement.addEventListener('pointermove', onPointerMove);
  renderer.domElement.addEventListener('pointerup', onPointerUp);
  renderer.domElement.addEventListener('pointerleave', onPointerLeave);

  // Project 3D coordinates to crisp 2D HTML overlay with collision avoidance
  const projVec = new THREE.Vector3();
  const updateLabels = () => {
    const w = mount.clientWidth;
    const h = mount.clientHeight;
    if (!w || !h) return;

    const placed: { x: number; y: number; w: number; h: number }[] = [];
    const sorted = [...labels].sort((a, b) => b.priority - a.priority);

    for (const item of sorted) {
      projVec.copy(item.worldPos).project(camera);
      const behind = projVec.z > 1 || projVec.z < -1;
      const x = (projVec.x * 0.5 + 0.5) * w;
      const y = (-projVec.y * 0.5 + 0.5) * h;

      if (behind || x < -120 || x > w + 120 || y < -60 || y > h + 60) {
        item.el.style.opacity = '0';
        continue;
      }

      const dist = camera.position.distanceTo(item.worldPos);
      const depthScale = THREE.MathUtils.clamp(12 / Math.max(6, dist), 0.78, 1.06);

      // Prevent non-selected node/edge labels from piling on top of higher-priority labels
      const boxW = item.kind === 'layer' ? 120 : item.kind === 'edge' ? 92 : 148;
      const boxH = item.kind === 'layer' ? 24 : item.kind === 'edge' ? 20 : 34;
      let occluded = false;
      if (item.priority < 2.5) {
        for (const box of placed) {
          if (Math.abs(x - box.x) < (boxW + box.w) * 0.42 && Math.abs(y - box.y) < (boxH + box.h) * 0.48) {
            occluded = true;
            break;
          }
        }
      }

      if (occluded && item.kind !== 'layer') {
        item.el.style.opacity = '0';
        continue;
      }

      placed.push({ x, y, w: boxW, h: boxH });
      item.el.style.opacity = '';
      item.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -100%) scale(${depthScale.toFixed(3)})`;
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
    setPreset: (preset: CameraPreset) => frameCamera(preset, true),
    dispose: () => {
      disposed = true;
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
      controls.removeEventListener('start', cancelCameraAnim);
      controls.removeEventListener('change', onControlsChange);
      controls.dispose();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
      clearGraph();
      nodeGeo.dispose();
      ringGeo.dispose();
      coneGeo.dispose();
      shadowFloorGeo.dispose();
      shadowFloorMat.dispose();
      grid.geometry.dispose();
      gridMats.forEach(m => m.dispose());
      renderer.dispose();
      mount.replaceChildren();
    },
  };
}
