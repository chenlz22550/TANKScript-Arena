import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  addDesertLights,
  animateNode,
  animateWeapon,
  configureRenderer,
  createDesertEnvMap,
  createHeadquartersModel,
  createLaserModel,
  createProjectileModel,
  createResourceNodeModel,
  createTankModel,
  setTankDetail,
  rollTracks,
  Wrecks,
  disposeModelAssets,
  disposeObject,
  ModelEffects,
  setHeadquartersWreck,
  setNodeProgress,
  type TankModelType,
  type TankTeam,
} from './tankModels3D';
import { createTerrainDiorama } from './terrainArt3D';
import { PostFx } from './postfx';
import './styles/models-showcase.css';

const tanks: TankModelType[] = ['light', 'medium', 'heavy'];
const sheetModes = [...tanks, 'hq', 'nodes', 'terrain'] as const;
const modes = ['lineup', ...tanks, 'weapons', 'hq', 'nodes', 'terrain'] as const;
type Mode = (typeof modes)[number];
const subjects: Record<Mode, { tab: string; title: string; radius: number }> = {
  lineup: { tab: '红蓝队列', title: '全兵种对照', radius: 4.35 },
  light: { tab: '轻坦', title: '轻型激光侦察车', radius: 1.02 },
  medium: { tab: '中坦', title: '中型主战坦克', radius: 1.22 },
  heavy: { tab: '重坦', title: '重型导弹发射车', radius: 1.42 },
  weapons: { tab: '武器特写', title: '双束激光、炮弹与导弹', radius: 4 },
  hq: { tab: '基地 HQ', title: '基地指挥总部', radius: 3.15 },
  nodes: { tab: '资源节点', title: '采矿站与核心反应堆', radius: 5.6 },
  terrain: { tab: '地形道具', title: '沙漠战区地形', radius: 6.4 },
};
const presets = { hero: '3/4 近景', back: '背面细节', side: '侧面轮廓', battle: '实战斜俯视', top: '正顶视' };
const factions = { neutral: '中立', red: '红方', blue: '蓝方' };
const conditions = { intact: '完好', damaged: '受损', wreck: '摧毁' };
type Options = {
  mode: Mode;
  team: TankTeam;
  owner: keyof typeof factions;
  damage: keyof typeof conditions;
  progress: number;
  preset: keyof typeof presets;
  radius: boolean;
  smoke: boolean;
  spin: boolean;
  shot: number;
  drive: boolean;
  near: boolean;
  wreck: number;
  reset: number;
};
const initial: Options = {
  mode: 'lineup',
  team: 'red',
  owner: 'neutral',
  damage: 'intact',
  progress: 65,
  preset: 'hero',
  radius: false,
  smoke: false,
  spin: false,
  shot: 0,
  drive: false,
  near: true,
  wreck: 0,
  reset: 0,
};
type Stats = { calls: number; triangles: number };

const gridStep = (radius: number) => (radius < 2 ? 0.25 : 1);

// Dial ticks mark angles. The Cartesian grid and concentric circles follow world units.
function stageFloor(scene: THREE.Scene, radius: number) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1024;
  const c = canvas.getContext('2d')!;
  c.translate(512, 512);
  const metal = c.createRadialGradient(0, 0, 60, 0, 0, 512);
  metal.addColorStop(0, '#4e4d49');
  metal.addColorStop(0.8, '#363735');
  metal.addColorStop(1, '#252623');
  c.fillStyle = metal;
  c.fillRect(-512, -512, 1024, 1024);
  c.strokeStyle = 'rgba(230,224,203,.095)';
  const step = (512 / radius) * gridStep(radius);
  c.beginPath();
  for (let i = 0; i <= 512; i += step) {
    for (const sign of [-1, 1]) {
      c.moveTo(sign * i, -512);
      c.lineTo(sign * i, 512);
      c.moveTo(-512, sign * i);
      c.lineTo(512, sign * i);
    }
  }
  c.stroke();
  for (let r = step; r < 465; r += step) {
    c.beginPath();
    c.arc(0, 0, r, 0, 2 * Math.PI);
    c.stroke();
  }
  c.strokeStyle = 'rgba(231,185,106,.52)';
  c.lineWidth = 2;
  for (const r of [456, 494]) {
    c.beginPath();
    c.arc(0, 0, r, 0, 2 * Math.PI);
    c.stroke();
  }
  c.beginPath();
  for (let i = 0; i < 180; i++) {
    c.moveTo(0, 461);
    c.lineTo(0, i % 15 === 0 ? 489 : i % 5 === 0 ? 478 : 468);
    c.rotate(Math.PI / 90);
  }
  c.stroke();
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  const deck = new THREE.Mesh(
    new THREE.CircleGeometry(radius, 96),
    new THREE.MeshStandardMaterial({ map, roughness: 0.84, metalness: 0.1 }),
  );
  deck.rotation.x = -Math.PI / 2;
  deck.receiveShadow = true;
  const rim = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius * 1.015, radius * 0.04, 96, 1, true),
    new THREE.MeshStandardMaterial({ color: 0x413c34, metalness: 0.66 }),
  );
  rim.position.y = -radius * 0.02;
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(250, 250),
    new THREE.MeshStandardMaterial({ color: 0x1b1c1c, roughness: 0.94 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -radius * 0.04;
  ground.receiveShadow = true;
  scene.add(deck, rim, ground);
  return map;
}

function muzzlePorts(model: THREE.Group) {
  const { recoilGroup, muzzlePoints } = model.userData;
  recoilGroup.updateWorldMatrix(true, false);
  return (muzzlePoints as THREE.Vector3[]).map((point) => point.clone().applyMatrix4(recoilGroup.matrixWorld));
}

function buildWeapons(team: TankTeam) {
  // Isolate the scout's actual emitter and lenses. The rows show details at different magnifications.
  const scout = createTankModel('light', team);
  const turret = scout.userData.turret as THREE.Group;
  const radar = scout.userData.radar as THREE.Group;
  turret.removeFromParent();
  turret.position.set(-2.44, 0, 0);
  turret.rotation.set(0.36, -Math.PI / 2, 0);
  const ports = muzzlePorts(scout);
  disposeObject(scout);
  const start = ports[0].clone().lerp(ports[1], 0.5);
  const laser = createLaserModel(team, start, new THREE.Vector3(2.78, start.y, start.z), ports);
  const emitter = new THREE.Group();
  emitter.add(turret, laser);
  const shell = createProjectileModel('shell', team);
  const missile = createProjectileModel('missile', team);
  shell.scale.setScalar(1.6);
  missile.scale.setScalar(1.35);
  shell.rotation.y = missile.rotation.y = -Math.PI / 2;
  const root = new THREE.Group();
  root.add(emitter, shell, missile);
  return {
    root,
    layout(aspect: number) {
      // Separate in both Y and Z so the silhouettes also clear one another in side and top views.
      const spacing = THREE.MathUtils.clamp(1.4 / aspect, 1, 1.9);
      emitter.position.set(0, 0.53 + 1.24 * spacing, -1.26 * spacing);
      shell.position.set(1.69, 0.53 + 0.62 * spacing, 0);
      missile.position.set(0.98, 0.53, 1.26 * spacing);
    },
    centerY: () => shell.position.y + 0.12,
    animate(now: number) {
      animateWeapon(laser, now, 0.9 + 0.1 * Math.sin(now * 0.021));
      animateWeapon(shell, now);
      animateWeapon(missile, now);
      radar.rotation.y = now * 0.0026;
    },
  };
}

// Match the selected barrel, including its elevation, recoil and turntable heading.
// Projectiles leave the vehicle in world space, independently of subsequent turret movement.
function launchPreview(scene: THREE.Scene, effects: ModelEffects, model: THREE.Group, fired: number) {
  const { type, team, recoilGroup, salvo } = model.userData;
  const ports = muzzlePorts(model);
  const forward = new THREE.Vector3(0, 0, -1).transformDirection(recoilGroup.matrixWorld);
  const beam = type === 'light',
    missile = type === 'heavy';
  const origin = beam ? ports[0].clone().lerp(ports[1], 0.5) : ports[salvo];
  const emitter = beam ? recoilGroup.worldToLocal(origin.clone()) : null;
  const scale = beam ? 0.52 : missile ? 0.4 : 0.32;
  const visual = beam
    ? createLaserModel(
        team,
        new THREE.Vector3(),
        forward.clone().multiplyScalar(6 / scale),
        ports.map((p) => p.sub(origin).divideScalar(scale)),
      )
    : createProjectileModel(missile ? 'missile' : 'shell', team);
  const carrier = new THREE.Group();
  carrier.scale.setScalar(scale);
  if (!beam) carrier.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), forward);
  carrier.add(visual);
  scene.add(carrier);
  return (now: number) => {
    const t = (now - fired) / (beam ? 260 : missile ? 1450 : 1220);
    if (t >= 1) {
      disposeObject(carrier);
      return false;
    }
    if (emitter) {
      recoilGroup.localToWorld(carrier.position.copy(emitter));
    } else {
      const distance = missile ? 0.85 * scale + 4 * t + 3 * t * t : 0.34 * scale + 5 * t;
      carrier.position.copy(origin).addScaledVector(forward, distance);
    }
    if (missile) effects.trail(carrier, now);
    animateWeapon(visual, now, beam ? 1 - t * t : Math.min(1, (now - fired) / 55, (1 - t) * 6));
    return true;
  };
}

function makePanel(env: THREE.Texture, options: Options) {
  const { mode, team, owner, progress } = options;
  const scene = new THREE.Scene();
  const radius = subjects[mode].radius;
  scene.environment = env;
  scene.background = new THREE.Color(0x141517);
  scene.fog = new THREE.Fog(scene.background, radius * 4.8, radius * 9);
  addDesertLights(scene, radius * 1.3);
  const floorTexture = stageFloor(scene, radius);
  const content = new THREE.Group();
  const markers = new THREE.Group();
  scene.add(content, markers);
  const models: THREE.Group[] = [];
  function add(model: THREE.Group, x = 0, z = 0) {
    if (model.userData.travel) setTankDetail(model, options.near);
    models.push(model);
    content.add(model);
    model.position.set(x, 0, z);
    const r = model.userData.collisionRadius;
    if (r) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(r * 0.991, r * 1.009, 96),
        new THREE.MeshBasicMaterial({
          color: model.userData.team === 'red' ? 0xff6043 : 0x5eb9ff,
          transparent: true,
          opacity: 0.9,
          depthWrite: false,
          toneMapped: false,
        }),
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(x, 0.02, z);
      markers.add(ring);
    }
  }
  let weapons: ReturnType<typeof buildWeapons> | undefined;
  if (mode === 'lineup') {
    for (const side of ['red', 'blue'] as const) {
      tanks.forEach((type, i) => add(createTankModel(type, side), (i - 1) * 2.3, side === 'red' ? 1.4 : -1.4));
    }
  } else if (mode === 'weapons') {
    weapons = buildWeapons(team);
    add(weapons.root);
  } else if (mode === 'hq') {
    add(createHeadquartersModel(team));
  } else if (mode === 'nodes') {
    add(createResourceNodeModel(owner, progress, 'front'), -2.6);
    add(createResourceNodeModel(owner, progress, 'core'), 2.1);
  } else if (mode === 'terrain') {
    add(createTerrainDiorama());
  } else {
    add(createTankModel(mode, team));
  }
  markers.visible = options.radius;
  return {
    scene,
    mode,
    radius,
    content,
    models,
    markers,
    weapons,
    dispose() {
      floorTexture.dispose();
      disposeObject(scene);
    },
  };
}
type Panel = ReturnType<typeof makePanel>;

// Read actual per-draw deltas, including instancing and material groups, excluding shadow passes,
// floor, debug circles and transient effects.
function trackDraws(content: THREE.Group) {
  const frame: Stats = { calls: 0, triangles: 0 };
  let calls = 0,
    triangles = 0;
  content.traverse((mesh) => {
    if (!(mesh instanceof THREE.Mesh)) return;
    mesh.onBeforeRender = (renderer) => {
      calls = renderer.info.render.calls;
      triangles = renderer.info.render.triangles;
    };
    mesh.onAfterRender = (renderer) => {
      frame.calls += renderer.info.render.calls - calls;
      frame.triangles += renderer.info.render.triangles - triangles;
    };
  });
  return frame;
}

// Fit the actual silhouettes (including the barrel, radar and every terrain instance) at a
// fixed viewing distance. An axis-aligned box leaves large empty corners in a 3/4 view.
function fitLens(camera: THREE.PerspectiveCamera, content: THREE.Group, sheet: boolean) {
  camera.updateMatrixWorld();
  content.updateMatrixWorld();
  const point = new THREE.Vector3();
  const view = new THREE.Matrix4(),
    instance = new THREE.Matrix4();
  let slope = 0;
  const vertical = sheet ? 0.72 : 0.74;
  function include(padding = 0) {
    slope = Math.max(
      slope,
      (Math.abs(point.x) + padding) / (-point.z * camera.aspect * 0.86),
      (Math.abs(point.y) + padding) / (-point.z * vertical),
    );
  }
  content.traverseVisible((mesh) => {
    if (!(mesh instanceof THREE.Mesh)) return;
    // Axial flares extend along local -Z in the shader. Their CPU geometry is just a unit quad.
    if (mesh.material instanceof THREE.ShaderMaterial && mesh.material.uniforms.reach) {
      view.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
      const { reach, radius } = mesh.material.uniforms;
      for (const z of [0, -reach.value]) {
        point.set(0, 0, z).applyMatrix4(view);
        include(radius.value * view.getMaxScaleOnAxis() * 0.45);
      }
      return;
    }
    const positions = mesh.geometry.getAttribute('position');
    for (let i = 0; i < (mesh instanceof THREE.InstancedMesh ? mesh.count : 1); i++) {
      view.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
      if (mesh instanceof THREE.InstancedMesh) {
        mesh.getMatrixAt(i, instance);
        view.multiply(instance);
      }
      for (let j = 0; j < positions.count; j++) {
        point.fromBufferAttribute(positions, j).applyMatrix4(view);
        include();
      }
    }
  });
  camera.fov = 2 * THREE.MathUtils.radToDeg(Math.atan(slope));
}

function framePanel(
  camera: THREE.PerspectiveCamera,
  panel: Panel,
  preset: Options['preset'],
  aspect: number,
  sheet = false,
) {
  const { mode, models, content, radius, weapons } = panel;
  weapons?.layout(aspect);
  const lineup = mode === 'lineup';
  const multiple = models.length > 1;
  const battle = preset === 'battle';
  const heroPitch = lineup ? 0.66 : mode === 'terrain' ? 0.55 : 0.4;
  const pitch = {
    hero: heroPitch,
    back: lineup ? 0.62 : 0.31,
    side: lineup ? 0.56 : 0.14,
    battle: Math.atan2(0.82, 0.56),
    top: Math.PI / 2,
  }[preset];
  const heroYaw = weapons ? 0.1 : multiple ? (lineup ? -2.57 : -2.94) : mode === 'terrain' ? -2.8 : -2.35;
  const yaw = { hero: heroYaw, back: weapons ? -0.88 : 0.45, side: weapons ? 0 : -Math.PI / 2, battle: 0, top: 0 }[
    preset
  ];
  // Turn each subject in a comparison together so the side preset never hides an entire row.
  if (multiple) for (const model of models) model.rotation.y = -yaw;
  const target = new THREE.Vector3();
  if (weapons && !battle) {
    target.y = weapons.centerY();
  } else if (!battle) {
    const box = new THREE.Box3().setFromObject(content, true);
    box.getCenter(target);
    target.y *= mode === 'terrain' ? 0.55 : 0.91;
  }
  camera.aspect = aspect;
  if (battle) {
    // Match the nearest playable zoom, lens and inclination in BattleScene3D.
    const distance = Math.min(120, Math.max(23, (radius * 2.1) / aspect));
    camera.position.set(0, 0.82 * distance, 0.56 * distance);
    camera.lookAt(target);
    camera.fov = 55;
  } else {
    camera.position
      .setFromSphericalCoords(Math.max(3.65, radius * 2.8), Math.PI / 2 - pitch, multiple ? 0 : yaw)
      .add(target);
    camera.lookAt(target);
    fitLens(camera, content, sheet);
  }
  camera.updateProjectionMatrix();
  return target;
}

/** Run the gear on the stand: straight ahead with a slow weave, so both tracks can be compared. */
function drive(model: THREE.Group, dt: number, now: number) {
  const step = Math.min(0.05, dt);
  const weave = 0.55 * Math.sin(now * 0.0011);
  rollTracks(model, step * (1.5 - weave), step * (1.5 + weave));
  model.rotation.x = 0.008 * Math.sin(now * 0.013);
  model.rotation.z = 0.006 * Math.sin(now * 0.017);
}

function startInteractive(
  renderer: THREE.WebGLRenderer,
  env: THREE.Texture,
  read: () => Options,
  report: (stats: Stats) => void,
) {
  const camera = new THREE.PerspectiveCamera(30, 1, 0.025, 300);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enablePan = false;
  controls.maxPolarAngle = Math.PI / 2 - 0.025;
  controls.maxDistance = 120;
  controls.autoRotateSpeed = 0.75;
  const shots = new Set<ReturnType<typeof launchPreview>>();
  let panel: Panel;
  let effects: ModelEffects;
  let wrecks: Wrecks;
  let post: PostFx | undefined;
  let stats: Stats;
  let previous: Options | undefined;
  let sizeChanged = true;
  let last: Stats = { calls: -1, triangles: -1 };
  let raf = 0;
  let rebuildAt = 0;
  const size = new THREE.Vector2(1, 1);
  let lastTime = performance.now();
  function release() {
    shots.clear();
    wrecks?.clear();
    effects?.dispose();
    panel?.dispose();
  }
  function draw(now: number) {
    const o = read();
    const modeChanged = previous?.mode !== o.mode;
    const rebuild =
      modeChanged || previous?.team !== o.team || previous?.owner !== o.owner || (rebuildAt !== 0 && now >= rebuildAt);
    if (rebuild) {
      const orientation = modeChanged ? 0 : panel.models[0].rotation.y;
      rebuildAt = 0;
      release();
      panel = makePanel(env, o);
      panel.weapons?.layout(camera.aspect);
      for (const model of panel.models) model.rotation.y = orientation;
      effects = new ModelEffects(panel.scene);
      wrecks = new Wrecks(effects);
      if (post) post.setScene(panel.scene);
      else {
        post = new PostFx(renderer, panel.scene, camera);
        post.setSize(size.x, size.y);
      }
      stats = trackDraws(panel.content);
    }
    if (modeChanged || sizeChanged || previous?.reset !== o.reset) {
      controls.target.copy(framePanel(camera, panel, o.preset, size.x / size.y));
      controls.minDistance = panel.radius * 0.93;
      sizeChanged = false;
    }
    if (previous?.smoke !== o.smoke || previous?.damage !== o.damage) effects.clear();
    panel.markers.visible = o.radius;
    for (const model of panel.models) {
      if (panel.weapons) {
        panel.weapons.animate(now);
      } else if (o.mode === 'nodes') {
        if (previous?.progress !== o.progress) setNodeProgress(model, o.progress);
        animateNode(model, now);
      } else if (o.mode === 'hq') {
        if (rebuild || previous?.damage !== o.damage) setHeadquartersWreck(model, o.damage === 'wreck');
        effects.headquarters(model, now, o.damage === 'intact' ? 1 : o.damage === 'damaged' ? 0.35 : 0);
      } else if (o.mode !== 'terrain') {
        const fired = previous && previous.shot !== o.shot;
        if (fired) effects.fire(model, now);
        if (previous && previous.wreck !== o.wreck) {
          effects.explode(model.position.clone().setY(0.4), now, 0.91);
          wrecks.add(model, now);
          // Bring in a fresh vehicle once the wreck has burnt out.
          rebuildAt = now + 7600;
        }
        if (rebuildAt) continue;
        if (!rebuild && previous?.near !== o.near) setTankDetail(model, o.near);
        if (o.drive) drive(model, (now - lastTime) / 1000, now);
        effects.tank(model, now, o.smoke ? 0.16 : 1);
        if (fired) effects.muzzleBlast(model, now);
        if (fired) shots.add(launchPreview(panel.scene, effects, model, now));
      }
    }
    for (const advance of shots) if (!advance(now)) shots.delete(advance);
    wrecks.update(now);
    effects.update(now);
    controls.autoRotate = o.spin;
    controls.update(Math.min(0.1, (now - lastTime) / 1000));
    // Fade the far edge of the studio floor while keeping the subject clear even at battle zoom.
    const fog = panel.scene.fog as THREE.Fog;
    fog.near = controls.getDistance() + panel.radius * 1.25;
    fog.far = fog.near + panel.radius * 4;
    lastTime = now;
    stats.calls = stats.triangles = 0;
    post!.render(now);
    if (stats.calls !== last.calls || stats.triangles !== last.triangles) {
      last = { ...stats };
      report(last);
    }
    previous = o;
    raf = requestAnimationFrame(draw);
  }
  raf = requestAnimationFrame(draw);
  return {
    resize(w: number, h: number) {
      size.set(w, h);
      post?.setSize(w, h);
      sizeChanged = true;
    },
    dispose() {
      cancelAnimationFrame(raf);
      controls.dispose();
      release();
      post?.dispose();
    },
  };
}

function startSheet(renderer: THREE.WebGLRenderer, env: THREE.Texture) {
  const camera = new THREE.PerspectiveCamera(30, 1, 0.025, 300);
  const panels = sheetModes.map((mode, i) => makePanel(env, { ...initial, mode, team: i % 2 ? 'blue' : 'red' }));
  renderer.setScissorTest(true);
  return {
    resize(w: number, h: number) {
      const columns = w >= h ? 3 : 2;
      const rows = panels.length / columns;
      panels.forEach((panel, i) => {
        const col = i % columns,
          row = rows - 1 - Math.floor(i / columns);
        const x = Math.round((col * w) / columns),
          y = Math.round((row * h) / rows);
        const width = Math.round(((col + 1) * w) / columns) - x,
          height = Math.round(((row + 1) * h) / rows) - y;
        renderer.setViewport(x, y, width, height);
        renderer.setScissor(x, y, width, height);
        framePanel(camera, panel, 'hero', width / height, true);
        renderer.render(panel.scene, camera);
      });
    },
    dispose() {
      for (const panel of panels) panel.dispose();
    },
  };
}

function Viewport({ sheet, options, report }: { sheet: boolean; options: Options; report: (stats: Stats) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  }, [options]);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    // Defer WebGL allocation until the host has a layout and survives StrictMode's trial mount.
    let cleanUp: (() => void) | undefined;
    const start = requestAnimationFrame(() => {
      let renderer: THREE.WebGLRenderer;
      try {
        renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: sheet });
      } catch {
        el.textContent = '当前浏览器无法启动 WebGL，请检查硬件加速设置。';
        return;
      }
      configureRenderer(renderer);
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
      el.appendChild(renderer.domElement);
      const env = createDesertEnvMap(renderer);
      const view = sheet ? startSheet(renderer, env) : startInteractive(renderer, env, () => latest.current, report);
      let width = 0,
        height = 0;
      const resize = () => {
        const w = Math.max(3, el.clientWidth),
          h = Math.max(3, el.clientHeight);
        if (w === width && h === height) return;
        width = w;
        height = h;
        renderer.setSize(w, h, false);
        view.resize(w, h);
      };
      resize();
      const observer = new ResizeObserver(resize);
      observer.observe(el);
      cleanUp = () => {
        observer.disconnect();
        view.dispose();
        env.dispose();
        disposeModelAssets();
        renderer.dispose();
        renderer.domElement.remove();
      };
    });
    return () => {
      cancelAnimationFrame(start);
      cleanUp?.();
    };
  }, [sheet, report]);
  return <div className="ms-viewport" ref={host} />;
}

const keys = <T extends object>(table: T) => Object.keys(table) as (keyof T)[];

export default function ModelsShowcase() {
  const sheet = new URLSearchParams(window.location.search).get('shot') === 'sheet';
  const [options, setOptions] = useState<Options>(() => {
    const panel = new URLSearchParams(window.location.search).get('panel');
    return { ...initial, mode: modes.find((item) => item === panel) ?? initial.mode };
  });
  const [stats, setStats] = useState<Stats>({ calls: 0, triangles: 0 });
  const patch = (changes: Partial<Options>) => setOptions((current) => ({ ...current, ...changes }));
  const { mode, team, owner, preset, radius, spin, smoke, damage, progress } = options;
  const vehicle = mode === 'lineup' || tanks.some((type) => type === mode);
  function selectPanel(item: Mode) {
    const url = new URL(window.location.href);
    if (item === initial.mode) url.searchParams.delete('panel');
    else url.searchParams.set('panel', item);
    window.history.replaceState(window.history.state, '', url);
    patch({ mode: item, reset: options.reset + 1 });
  }
  return (
    <main className="model-showcase">
      <header className="ms-header">
        <a href="./" className="brand-mark" aria-label="返回竞技场">
          <span className="brand-icon" aria-hidden="true">
            ◈
          </span>
          <strong>
            TANK<span>Script</span>
          </strong>
        </a>
        <span className="ms-header-label">{sheet ? '模型对照' : '模型检视台'}</span>
        {!sheet && (
          <nav aria-label="选择模型">
            {modes.map((item) => (
              <button key={item} type="button" aria-pressed={mode === item} onClick={() => selectPanel(item)}>
                {subjects[item].tab}
              </button>
            ))}
          </nav>
        )}
        <a className="ms-link" href={sheet ? '?preview=models' : '?preview=models&shot=sheet'}>
          <svg
            viewBox="0 0 20 20"
            aria-hidden="true"
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
          >
            <path d={sheet ? 'M4 10h13M10 4l-6 6 6 6' : 'M2 3h16v14H2zM7.3 3v14m5.4-14v14M2 10h16'} />
          </svg>
          {sheet ? '交互检视' : '六宫格总览'}
        </a>
      </header>
      <section className="ms-stage" aria-label={sheet ? '全模型六宫格' : subjects[mode].title}>
        <Viewport sheet={sheet} options={options} report={setStats} />
        {sheet ? (
          <div className="ms-sheet">
            {sheetModes.map((item, i) => (
              <div key={item}>
                <span>0{i + 1}</span>
                {subjects[item].title}
              </div>
            ))}
          </div>
        ) : (
          <>
            <div className="ms-hud">
              <h1>{subjects[mode].title}</h1>
              <div className="ms-stats" title="仅统计当前可见模型，包含接触阴影，不计展台、特效和阴影贴图绘制">
                <span>
                  Draw Calls<b>{stats.calls}</b>
                </span>
                <span>
                  三角面数<b>{stats.triangles.toLocaleString('zh-CN')}</b>
                </span>
              </div>
            </div>
            <div className="ms-guides">
              <span>
                {mode === 'weapons' ? '分项放大' : `每格 ${gridStep(subjects[mode].radius)} 单位`}
                　·　拖动旋转　/　滚轮缩放
              </span>
              <div>
                {(vehicle || mode === 'hq') && (
                  <button type="button" aria-pressed={radius} onClick={() => patch({ radius: !radius })}>
                    碰撞半径
                  </button>
                )}
                <button type="button" aria-pressed={spin} onClick={() => patch({ spin: !spin })}>
                  自动旋转
                </button>
              </div>
            </div>
          </>
        )}
      </section>
      {!sheet && (
        <footer className="ms-toolbar">
          <div className="ms-presets">
            {keys(presets).map((p) => (
              <button
                type="button"
                key={p}
                aria-pressed={preset === p}
                onClick={() => patch({ preset: p, spin: false, reset: options.reset + 1 })}
              >
                {presets[p]}
              </button>
            ))}
          </div>
          {mode === 'terrain' ? (
            <div className="ms-actions">
              <a className="ms-link" href="?preview=map">
                战场全景
                <svg
                  viewBox="0 0 20 20"
                  aria-hidden="true"
                  width="16"
                  height="16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                >
                  <path d="M3 10h14M11 4l6 6-6 6" />
                </svg>
              </a>
            </div>
          ) : (
            <div className="ms-actions">
              {mode !== 'lineup' && (
                <div className="ms-toggle">
                  {keys(factions).map(
                    (faction) =>
                      (faction !== 'neutral' || mode === 'nodes') && (
                        <button
                          key={faction}
                          type="button"
                          data-team={faction}
                          aria-pressed={(mode === 'nodes' ? owner : team) === faction}
                          onClick={() =>
                            patch(mode !== 'nodes' && faction !== 'neutral' ? { team: faction } : { owner: faction })
                          }
                        >
                          {factions[faction]}
                        </button>
                      ),
                  )}
                </div>
              )}
              {vehicle && (
                <>
                  <button type="button" aria-pressed={smoke} onClick={() => patch({ smoke: !smoke })}>
                    低血冒烟
                  </button>
                  <button type="button" aria-pressed={options.drive} onClick={() => patch({ drive: !options.drive })}>
                    行驶
                  </button>
                  <button
                    type="button"
                    aria-pressed={options.near}
                    title="近景高模与实战远景模型对照"
                    onClick={() => patch({ near: !options.near })}
                  >
                    高模
                  </button>
                  <button type="button" onClick={() => patch({ wreck: options.wreck + 1 })}>
                    击毁
                  </button>
                  <button className="ms-fire" type="button" onClick={() => patch({ shot: options.shot + 1 })}>
                    <svg
                      viewBox="0 0 20 20"
                      width="17"
                      height="17"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      aria-hidden="true"
                    >
                      <circle cx="10" cy="10" r="6.4" />
                      <path d="M1 10h5m8 0h5M10 1v5m0 8v5" />
                    </svg>
                    测试开火
                  </button>
                </>
              )}
              {mode === 'hq' && (
                <div className="ms-toggle">
                  {keys(conditions).map((d) => (
                    <button type="button" key={d} aria-pressed={d === damage} onClick={() => patch({ damage: d })}>
                      {conditions[d]}
                    </button>
                  ))}
                </div>
              )}
              {mode === 'nodes' && (
                <label>
                  占领进度
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={progress}
                    onChange={(e) => patch({ progress: e.target.valueAsNumber })}
                  />
                  <output>{progress}%</output>
                </label>
              )}
            </div>
          )}
        </footer>
      )}
    </main>
  );
}
