import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Maximize2, Minimize2, Pause, Play, RotateCcw } from 'lucide-react';
import { Article } from '../types/research';

interface KnowledgeOrb3DProps {
  articles: Article[];
  selectedArticleId: string | null;
  onSelectArticle: (article: Article) => void;
  isSearching: boolean;
}

const MAX_NODES = 160;
const _dummy = new THREE.Object3D();
const _color = new THREE.Color();
const _targetCamPos = new THREE.Vector3(0, 3.2, 8.8);
const _pointer = new THREE.Vector2();

function detectSoftwareGl(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function createCalibrationDialTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#0F172A';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Subtle brushed grain
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.lineWidth = 1;
    for (let y = 0; y < canvas.height; y += 4) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(canvas.width, y);
      ctx.stroke();
    }

    // Precision astronomical degree ticks
    for (let i = 0; i < 120; i++) {
      const x = (i / 120) * canvas.width;
      const major = i % 10 === 0;
      ctx.strokeStyle = major ? '#38BDF8' : 'rgba(148, 163, 184, 0.45)';
      ctx.lineWidth = major ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(x, major ? 18 : 34);
      ctx.lineTo(x, major ? 110 : 94);
      ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

interface NodeOrbitData {
  radius: number;
  theta: number;
  phi: number;
  speed: number;
  baseScale: number;
  isOpen: boolean;
}

export const KnowledgeOrb3D: React.FC<KnowledgeOrb3DProps> = ({
  articles,
  selectedArticleId,
  onSelectArticle,
  isSearching,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const articlesRef = useRef<Article[]>(articles);
  const selectedIdRef = useRef<string | null>(selectedArticleId);
  const isSearchingRef = useRef<boolean>(isSearching);
  const onSelectRef = useRef(onSelectArticle);
  const isPausedRef = useRef<boolean>(false);
  const resetRequestedRef = useRef<boolean>(false);
  const nodeDataRef = useRef<NodeOrbitData[]>([]);
  const updateNodesFnRef = useRef<(() => void) | null>(null);

  const [isPaused, setIsPaused] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [hoveredArticle, setHoveredArticle] = useState<Article | null>(null);
  const [webglUnavailable, setWebglUnavailable] = useState(false);

  articlesRef.current = articles;
  selectedIdRef.current = selectedArticleId;
  isSearchingRef.current = isSearching;
  onSelectRef.current = onSelectArticle;
  isPausedRef.current = isPaused;

  useEffect(() => {
    updateNodesFnRef.current?.();
  }, [articles, selectedArticleId]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#070A12');
    scene.fog = new THREE.FogExp2('#070A12', 0.042);

    const width = container.clientWidth || 560;
    const height = container.clientHeight || 420;
    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 100);
    camera.position.set(0, 3.2, 8.8);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
      });
    } catch {
      setWebglUnavailable(true);
      return;
    }
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.setSize(width, height);
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);

    // Studio Environment Map (RoomEnvironment) for PBR metals & glass
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const envTarget = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
    scene.environment = envTarget.texture;
    pmremGenerator.dispose();

    // Balanced warm/cool 3-point studio lighting
    const hemiLight = new THREE.HemisphereLight('#7DD3FC', '#0F172A', 0.75);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight('#FFF5E1', 2.2);
    keyLight.position.set(7, 9, 6);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight('#06B6D4', 1.4);
    rimLight.position.set(-7, -3, -6);
    scene.add(rimLight);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.enablePan = false;
    controls.minDistance = 4.5;
    controls.maxDistance = 15;
    controls.target.set(0, 0, 0);

    controls.addEventListener('start', () => {
      resetRequestedRef.current = false;
    });

    // =========================================================================
    // Composite Multi-Part Procedural Hero Astrolabe (THREE.Group)
    // =========================================================================
    const astrolabeGroup = new THREE.Group();
    scene.add(astrolabeGroup);

    const maxAniso = renderer.capabilities.getMaxAnisotropy();
    const dialTexture = createCalibrationDialTexture(maxAniso);

    // 1. Central Crystalline Core (Icosahedron)
    const coreGeo = new THREE.IcosahedronGeometry(1.05, 1);
    const coreMat = new THREE.MeshPhysicalMaterial({
      color: '#083344',
      emissive: '#0891B2',
      emissiveIntensity: 0.35,
      metalness: 0.15,
      roughness: 0.14,
      clearcoat: 1.0,
      clearcoatRoughness: 0.08,
      transmission: isSoftwareGl ? 0 : 0.72,
      transparent: isSoftwareGl,
      opacity: isSoftwareGl ? 0.65 : 1.0,
      ior: 1.52,
      thickness: 1.2,
    });
    const coreMesh = new THREE.Mesh(coreGeo, coreMat);
    astrolabeGroup.add(coreMesh);

    // 2. Luminous Wireframe Cage around Core
    const coreEdgesGeo = new THREE.EdgesGeometry(coreGeo, 12);
    const coreEdgesMat = new THREE.LineBasicMaterial({
      color: '#38BDF8',
      transparent: true,
      opacity: 0.55,
    });
    const coreCage = new THREE.LineSegments(coreEdgesGeo, coreEdgesMat);
    coreCage.scale.setScalar(1.02);
    astrolabeGroup.add(coreCage);

    // 3. Polar Axis Precision Spindle (LatheGeometry)
    const spindleProfile = [
      new THREE.Vector2(0.0, -2.25),
      new THREE.Vector2(0.08, -2.05),
      new THREE.Vector2(0.04, -1.55),
      new THREE.Vector2(0.11, -1.2),
      new THREE.Vector2(0.05, 0.0),
      new THREE.Vector2(0.11, 1.2),
      new THREE.Vector2(0.04, 1.55),
      new THREE.Vector2(0.08, 2.05),
      new THREE.Vector2(0.0, 2.25),
    ];
    const spindleGeo = new THREE.LatheGeometry(spindleProfile, 24);
    const titaniumMat = new THREE.MeshStandardMaterial({
      color: '#94A3B8',
      metalness: 0.88,
      roughness: 0.24,
    });
    const spindleMesh = new THREE.Mesh(spindleGeo, titaniumMat);
    astrolabeGroup.add(spindleMesh);

    // 4. Equatorial Calibrated Titanium Ring (with procedural tick texture)
    const eqRingGeo = new THREE.CylinderGeometry(2.32, 2.32, 0.18, 72, 1, true);
    const eqRingMat = new THREE.MeshStandardMaterial({
      map: dialTexture,
      metalness: 0.55,
      roughness: 0.42,
      side: THREE.DoubleSide,
    });
    const eqRing = new THREE.Mesh(eqRingGeo, eqRingMat);
    astrolabeGroup.add(eqRing);

    // 5. Outer Brushed Amber/Brass Gimbal Ring
    const outerGimbalGeo = new THREE.TorusGeometry(2.75, 0.045, 20, 96);
    const brassMat = new THREE.MeshStandardMaterial({
      color: '#F59E0B',
      metalness: 0.9,
      roughness: 0.22,
    });
    const outerGimbal = new THREE.Mesh(outerGimbalGeo, brassMat);
    outerGimbal.rotation.x = Math.PI * 0.34;
    outerGimbal.rotation.y = Math.PI * 0.16;
    astrolabeGroup.add(outerGimbal);

    // 6. Inner Precision Cyan Orbital Ring
    const innerGimbalGeo = new THREE.TorusGeometry(1.82, 0.032, 16, 84);
    const cyanMetalMat = new THREE.MeshStandardMaterial({
      color: '#06B6D4',
      metalness: 0.78,
      roughness: 0.28,
      emissive: '#0891B2',
      emissiveIntensity: 0.25,
    });
    const innerGimbal = new THREE.Mesh(innerGimbalGeo, cyanMetalMat);
    innerGimbal.rotation.x = -Math.PI * 0.42;
    innerGimbal.rotation.z = Math.PI * 0.22;
    astrolabeGroup.add(innerGimbal);

    // 7. Subtle Ground Horizon Grid Ring
    const baseRingGeo = new THREE.RingGeometry(3.5, 3.55, 96);
    const baseRingMat = new THREE.MeshBasicMaterial({
      color: '#1E293B',
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.65,
    });
    const baseRing = new THREE.Mesh(baseRingGeo, baseRingMat);
    baseRing.rotation.x = -Math.PI / 2;
    baseRing.position.y = -2.45;
    scene.add(baseRing);

    // =========================================================================
    // InstancedMesh for Dynamic Research Article Nodes
    // =========================================================================
    const nodeGeo = new THREE.SphereGeometry(0.115, 16, 16);
    const nodeMat = new THREE.MeshStandardMaterial({
      color: '#FFFFFF',
      metalness: 0.35,
      roughness: 0.25,
      emissive: '#0E7490',
      emissiveIntensity: 0.28,
    });
    const instancedNodes = new THREE.InstancedMesh(nodeGeo, nodeMat, MAX_NODES);
    instancedNodes.frustumCulled = false;
    scene.add(instancedNodes);

    // Constellation Filament Lines connecting articles to core rings
    const linePositions = new Float32Array(MAX_NODES * 2 * 3);
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.BufferAttribute(linePositions, 3));
    const lineMat = new THREE.LineBasicMaterial({
      color: '#1E3A5F',
      transparent: true,
      opacity: 0.35,
    });
    const constellationLines = new THREE.LineSegments(lineGeo, lineMat);
    constellationLines.frustumCulled = false;
    scene.add(constellationLines);

    // Populate / refresh orbit metadata when search articles change
    const rebuildOrbitLayout = () => {
      const list = articlesRef.current.slice(0, MAX_NODES);
      const count = list.length > 0 ? list.length : 42; // Show ambient 42-node academic nebula when idle
      const orbits: NodeOrbitData[] = [];

      const currentYear = new Date().getFullYear();

      for (let i = 0; i < count; i++) {
        const art = list[i];
        // Golden angle Fibonacci distribution for clean non-overlapping 3D shell
        const goldenAngle = Math.PI * (3 - Math.sqrt(5));
        const yNorm = 1 - (i / Math.max(1, count - 1)) * 2;
        const phi = Math.acos(THREE.MathUtils.clamp(yNorm, -0.88, 0.88));
        const theta = goldenAngle * i;

        let radius = 3.15 + (i % 5) * 0.32;
        let baseScale = 0.72 + ((i * 17) % 10) * 0.04;
        let isOpen = i % 3 !== 0;

        if (art) {
          const age = art.year ? THREE.MathUtils.clamp(currentYear - art.year, 0, 25) : 10;
          radius = 2.65 + (age / 25) * 2.05;
          const citeBoost = Math.log10((art.citationCount ?? 0) + 1) * 0.26;
          baseScale = THREE.MathUtils.clamp(0.75 + citeBoost, 0.75, 1.75);
          isOpen = Boolean(art.directStreamReady);
        }

        orbits.push({
          radius,
          theta,
          phi,
          speed: 0.06 + (1 / radius) * 0.14,
          baseScale,
          isOpen,
        });

        const isSelected = art && art.id === selectedIdRef.current;
        if (isSelected) {
          _color.set('#34D399');
        } else if (isOpen) {
          _color.set('#22D3EE');
        } else {
          _color.set('#F59E0B');
        }
        instancedNodes.setColorAt(i, _color);
      }

      // Hide unused instances cleanly
      for (let i = count; i < MAX_NODES; i++) {
        _dummy.position.set(0, -999, 0);
        _dummy.scale.setScalar(0.0001);
        _dummy.updateMatrix();
        instancedNodes.setMatrixAt(i, _dummy.matrix);
      }

      instancedNodes.count = count;
      if (instancedNodes.instanceColor) instancedNodes.instanceColor.needsUpdate = true;
      instancedNodes.instanceMatrix.needsUpdate = true;
      nodeDataRef.current = orbits;
    };

    updateNodesFnRef.current = rebuildOrbitLayout;
    rebuildOrbitLayout();

    // =========================================================================
    // Raycasting for Interactive Node Hover & Click
    // =========================================================================
    const raycaster = new THREE.Raycaster();
    let lastRaycastMs = 0;
    let hoveredIndex = -1;

    const getHitArticleIndex = (event: PointerEvent): number => {
      const rect = renderer.domElement.getBoundingClientRect();
      _pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      _pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(_pointer, camera);
      const hits = raycaster.intersectObject(instancedNodes, false);
      if (hits.length > 0 && typeof hits[0].instanceId === 'number') {
        return hits[0].instanceId;
      }
      return -1;
    };

    const handlePointerMove = (event: PointerEvent) => {
      const now = performance.now();
      if (now - lastRaycastMs < 55) return;
      lastRaycastMs = now;

      if (articlesRef.current.length === 0) return;
      const idx = getHitArticleIndex(event);
      if (idx !== hoveredIndex) {
        hoveredIndex = idx;
        if (idx >= 0 && idx < articlesRef.current.length) {
          renderer.domElement.style.cursor = 'pointer';
          setHoveredArticle(articlesRef.current[idx]);
        } else {
          renderer.domElement.style.cursor = 'grab';
          setHoveredArticle(null);
        }
      }
    };

    const handleClick = (event: MouseEvent) => {
      if (articlesRef.current.length === 0) return;
      const idx = getHitArticleIndex(event as unknown as PointerEvent);
      if (idx >= 0 && idx < articlesRef.current.length) {
        onSelectRef.current(articlesRef.current[idx]);
      }
    };

    renderer.domElement.addEventListener('pointermove', handlePointerMove);
    renderer.domElement.addEventListener('click', handleClick);

    // ResizeObserver for crisp responsive viewport (including expand/collapse)
    const resizeObserver = new ResizeObserver(() => {
      if (!container) return;
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w <= 0 || h <= 0) return;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    resizeObserver.observe(container);

    // Pre-compile shaders on hardware GPU
    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    // =========================================================================
    // Frame Loop with Software WebGL Pacing (`afterDraw`)
    // =========================================================================
    const clock = new THREE.Clock();
    let frameId = 0;
    let disposed = false;
    let simTime = 0;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 6);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 6);
    }

    function tick() {
      if (disposed) return;
      const delta = Math.min(clock.getDelta(), 0.08);
      const speedMult = isSearchingRef.current ? 3.2 : isPausedRef.current ? 0 : 1.0;
      simTime += delta * speedMult;

      // Rotate composite astrolabe assemblies
      coreMesh.rotation.y += delta * 0.35 * (isSearchingRef.current ? 2.8 : 1);
      coreMesh.rotation.x += delta * 0.14;
      coreCage.rotation.copy(coreMesh.rotation);
      outerGimbal.rotation.z += delta * 0.22 * (isSearchingRef.current ? 2.4 : 1);
      innerGimbal.rotation.y -= delta * 0.38 * (isSearchingRef.current ? 2.4 : 1);
      eqRing.rotation.y += delta * 0.09;

      // Update instanced article orbital nodes & constellation lines
      const orbits = nodeDataRef.current;
      const posAttr = lineGeo.attributes.position as THREE.BufferAttribute;
      const posArray = posAttr.array as Float32Array;
      const selId = selectedIdRef.current;
      const currentArticles = articlesRef.current;

      for (let i = 0; i < orbits.length; i++) {
        const o = orbits[i];
        const angle = o.theta + simTime * o.speed;
        const sinPhi = Math.sin(o.phi);
        const x = o.radius * sinPhi * Math.cos(angle);
        const y = o.radius * Math.cos(o.phi) * 0.72 + Math.sin(simTime * 0.8 + i) * 0.06;
        const z = o.radius * sinPhi * Math.sin(angle);

        const isSel = currentArticles[i]?.id === selId;
        const scale = isSel ? o.baseScale * 1.45 : i === hoveredIndex ? o.baseScale * 1.3 : o.baseScale;

        _dummy.position.set(x, y, z);
        _dummy.scale.setScalar(scale);
        _dummy.updateMatrix();
        instancedNodes.setMatrixAt(i, _dummy.matrix);

        // Draw subtle orbital tether to inner sphere surface for first 45 nodes
        const lineOffset = i * 6;
        if (i < 45) {
          const innerScale = 1.05 / o.radius;
          posArray[lineOffset] = x * innerScale;
          posArray[lineOffset + 1] = y * innerScale;
          posArray[lineOffset + 2] = z * innerScale;
          posArray[lineOffset + 3] = x;
          posArray[lineOffset + 4] = y;
          posArray[lineOffset + 5] = z;
        } else {
          posArray[lineOffset] = 0;
          posArray[lineOffset + 1] = 0;
          posArray[lineOffset + 2] = 0;
          posArray[lineOffset + 3] = 0;
          posArray[lineOffset + 4] = 0;
          posArray[lineOffset + 5] = 0;
        }
      }
      instancedNodes.instanceMatrix.needsUpdate = true;
      posAttr.needsUpdate = true;

      // Smooth damped camera reset when requested
      if (resetRequestedRef.current) {
        camera.position.x = THREE.MathUtils.damp(camera.position.x, _targetCamPos.x, 5, delta);
        camera.position.y = THREE.MathUtils.damp(camera.position.y, _targetCamPos.y, 5, delta);
        camera.position.z = THREE.MathUtils.damp(camera.position.z, _targetCamPos.z, 5, delta);
        if (camera.position.distanceTo(_targetCamPos) < 0.05) {
          resetRequestedRef.current = false;
        }
      }

      controls.update();
      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    }

    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('pointermove', handlePointerMove);
      renderer.domElement.removeEventListener('click', handleClick);
      controls.dispose();

      // Dispose geometries, materials & textures cleanly
      coreGeo.dispose();
      coreMat.dispose();
      coreEdgesGeo.dispose();
      coreEdgesMat.dispose();
      spindleGeo.dispose();
      titaniumMat.dispose();
      eqRingGeo.dispose();
      eqRingMat.dispose();
      outerGimbalGeo.dispose();
      brassMat.dispose();
      innerGimbalGeo.dispose();
      cyanMetalMat.dispose();
      baseRingGeo.dispose();
      baseRingMat.dispose();
      nodeGeo.dispose();
      nodeMat.dispose();
      lineGeo.dispose();
      lineMat.dispose();
      dialTexture.dispose();
      envTarget.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  const directCount = articles.filter((a) => a.directStreamReady).length;
  const browserCount = articles.length - directCount;

  return (
    <div
      className={
        expanded
          ? 'fixed inset-4 z-50 flex flex-col bg-[#070A12] border border-slate-800 rounded-xl overflow-hidden shadow-2xl'
          : 'relative flex flex-col h-full min-h-[420px] bg-[#070A12] border border-slate-800 rounded-xl overflow-hidden'
      }
    >
      {/* Top minimal legend — solid dark surface, no backdrop-filter over WebGL */}
      <div className="flex items-center justify-between gap-4 px-4 py-2.5 bg-[#0B101D] border-b border-slate-800/90 text-xs">
        <div className="font-medium text-slate-200 whitespace-nowrap">
          خريطة الأبحاث ثلاثية الأبعاد
        </div>
        <div className="flex items-center gap-4 text-slate-400 font-mono tabular-nums whitespace-nowrap">
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-2 h-2 rounded-full bg-cyan-400" aria-hidden="true" />
            <span>تحميل فوري ({articles.length ? directCount : '—'})</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-block w-2 h-2 rounded-full bg-amber-400" aria-hidden="true" />
            <span>PDF مفتوح ({articles.length ? browserCount : '—'})</span>
          </span>
        </div>
      </div>

      {/* Dedicated WebGL Mount Container */}
      <div className="relative flex-1 w-full min-h-[340px]">
        {webglUnavailable ? (
          <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center text-xs text-slate-400">
            <p className="text-slate-200 font-medium">العرض ثلاثي الأبعاد غير مدعوم في هذا المتصفح</p>
            <p className="mt-1">يمكنك استخدام جميع أدوات البحث وتحميل ملفات PDF بشكل طبيعي.</p>
          </div>
        ) : (
          <div ref={mountRef} className="w-full h-full cursor-grab active:cursor-grabbing" />
        )}

        {/* Hovered Node Readout (bottom-right above dock, solid surface) */}
        {hoveredArticle && (
          <div className="pointer-events-none absolute bottom-16 right-4 left-4 sm:left-auto sm:max-w-sm bg-[#0D1424]/95 border border-cyan-500/40 rounded-lg px-3.5 py-2.5 text-right shadow-lg">
            <p className="text-xs font-semibold text-slate-100 line-clamp-2 leading-relaxed">
              {hoveredArticle.title}
            </p>
            <div className="mt-1.5 flex items-center gap-2 text-[11px] text-slate-400 font-mono tabular-nums">
              <span>{hoveredArticle.year ?? 'غير محدد'}</span>
              <span aria-hidden="true">·</span>
              <span>{hoveredArticle.sourceLabel}</span>
              <span aria-hidden="true">·</span>
              <span>استشهادات: {hoveredArticle.citationCount ?? 0}</span>
            </div>
          </div>
        )}

        {/* Unified Bottom Control Dock (solid dark surface — zero backdrop-blur over WebGL) */}
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-1.5 bg-[#0E1526]/95 border border-slate-700/80 rounded-lg px-2 py-1.5 shadow-lg">
          <button
            type="button"
            onClick={() => setIsPaused((p) => !p)}
            className="flex items-center gap-1.5 px-2.5 py-1 text-xs text-slate-200 hover:text-cyan-300 hover:bg-slate-800/80 rounded transition-colors whitespace-nowrap shrink-0"
            title={isPaused ? 'تشغيل الدوران' : 'إيقاف الدوران مؤقتاً'}
          >
            {isPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
            <span>{isPaused ? 'تشغيل' : 'إيقاف'}</span>
          </button>

          <span className="w-px h-4 bg-slate-700" aria-hidden="true" />

          <button
            type="button"
            onClick={() => {
              resetRequestedRef.current = true;
            }}
            className="flex items-center gap-1.5 px-2.5 py-1 text-xs text-slate-200 hover:text-cyan-300 hover:bg-slate-800/80 rounded transition-colors whitespace-nowrap shrink-0"
            title="إعادة ضبط الكاميرا"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>إعادة ضبط</span>
          </button>

          <span className="w-px h-4 bg-slate-700" aria-hidden="true" />

          <button
            type="button"
            onClick={() => setExpanded((e) => !e)}
            className="flex items-center gap-1.5 px-2.5 py-1 text-xs text-slate-200 hover:text-cyan-300 hover:bg-slate-800/80 rounded transition-colors whitespace-nowrap shrink-0"
            title={expanded ? 'تصغير المشهد' : 'تكبير المشهد ثلاثي الأبعاد'}
          >
            {expanded ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            <span>{expanded ? 'تصغير' : 'ملء الشاشة'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
