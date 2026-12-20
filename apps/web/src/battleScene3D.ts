import * as THREE from 'three'
import { TERRAIN_CONFIGS, UNIT_CONFIGS } from '@tankscript/engine'
import type { Terrain } from '@tankscript/engine'
import { createHeadquartersModel, createResourceNodeModel, createTankModel, disposeModelTextures } from './tankModels3D'
import { buildBattlefield } from './terrainArt3D'
import type { Battlefield } from './terrainArt3D'

export type SceneTeam = 'red' | 'blue'
export type SceneVision = 'all' | SceneTeam
export type SceneView = 'tilted' | 'top'
export interface SceneUnit { id: string; team: SceneTeam; type: 'light' | 'medium' | 'heavy'; x: number; y: number; hp: number; maxHp: number; facing?: number; turretAngle?: number; moving?: boolean; lastFiredTick?: number }
export interface SceneNode { id: string; x: number; y: number; owner: 'neutral' | SceneTeam; progress: number; kind?: string }
export interface SceneBase { team: SceneTeam; x: number; y: number; hp: number; maxHp: number }
/** Attack event: laser shots (instant), projectile impacts (shell / missile) and strategic strikes. Heights are engine z. */
export interface SceneAttack { id: string; tick: number; team: SceneTeam; weapon: 'laser' | 'shell' | 'missile'; fromX: number; fromY: number; toX: number; toY: number; travelTicks: number; killed: boolean; fromZ?: number; toZ?: number; blocked?: boolean; missed?: boolean; strategic?: boolean; damage?: number }
/** Shell / missile in flight, straight from the engine (z = height above the map datum). */
export interface SceneProjectile { id: string; team: SceneTeam; weapon: 'shell' | 'missile'; x: number; y: number; z: number; toX: number; toY: number; toZ: number; locked: boolean; highArc: boolean; splashRadius: number }
// Camera distance multiplier bounds (distance = 92 * zoom). The far limit stops roughly where the whole 150-unit map
// fits on screen, so tanks never shrink to unreadable specks.
const MIN_CAMERA_ZOOM = .25
const MAX_CAMERA_ZOOM = 1.3

export interface SceneProps { units: SceneUnit[]; nodes: SceneNode[]; bases: SceneBase[]; terrain: ArrayLike<number>; recentAttacks: SceneAttack[]; projectiles?: SceneProjectile[]; vision: SceneVision; tick: number; view: SceneView; onZoom?: (zoom: number) => void }

const SIZE = 150
const HALF = SIZE / 2
// Same height model as the engine (TERRAIN_CONFIGS.elevation): mountain 2.4, highland 0.9, road 0.14, swamp -0.14.
const elevation = (kind: number) => TERRAIN_CONFIGS[kind as Terrain]?.elevation ?? 0
const visionOf = (type: SceneUnit['type']) => UNIT_CONFIGS[type].vision
const world = (x: number, y: number, h = 0) => new THREE.Vector3(x - HALF, h, y - HALF)

function barTexture(color: string) { const canvas = document.createElement('canvas'); canvas.width = 96; canvas.height = 10; const ctx = canvas.getContext('2d')!; ctx.fillStyle = '#17120d'; ctx.fillRect(0, 0, 96, 10); ctx.fillStyle = color; ctx.fillRect(1, 1, 94, 8); const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace; return texture }

function dampAngle(current: number, target: number, factor: number): number {
  let diff = (target - current) % (Math.PI * 2)
  if (diff > Math.PI) diff -= Math.PI * 2
  if (diff < -Math.PI) diff += Math.PI * 2
  return current + diff * factor
}

export class BattleScene3D {
  readonly scene = new THREE.Scene()
  readonly camera = new THREE.PerspectiveCamera(55, 1, .1, 500)
  readonly renderer: THREE.WebGLRenderer
  private host: HTMLElement
  private terrainGroup = new THREE.Group()
  private unitsGroup = new THREE.Group()
  private effectsGroup = new THREE.Group()
  private fogGroup = new THREE.Group()
  private units = new Map<string, { object: THREE.Group; target: THREE.Vector3; facing: number; turret: number; hp: number; bar: THREE.Sprite; fireTick: number }>()
  private baseModels = new Map<string, THREE.Group>()
  private nodeModels = new Map<string, THREE.Group>()
  private attackIds = new Set<string>()
  /** One shared HP-bar texture per team (sprites only scale it), disposed with the scene. */
  private barTextures: Partial<Record<'red' | 'blue', THREE.CanvasTexture>> = {}
  private attackEffects = new Map<string, { group: THREE.Group; attack: SceneAttack; born: number; lastSmokeAt: number }>()
  private projectiles = new Map<string, { group: THREE.Group; target: THREE.Vector3; marker: THREE.Mesh | null; data: SceneProjectile; lastSmokeAt: number }>()
  private transientEffects: Array<{ group: THREE.Object3D; born: number; durationMs: number; onUpdate: (p: number) => void }> = []
  private disposables: THREE.Object3D[] = []
  /** Delayed one-shot effects (HQ chain explosions). */
  private scheduled: Array<{ at: number; run: () => void }> = []
  private raf = 0
  private lastFrame = performance.now()
  private zoom = 0.95
  private view: SceneView = 'tilted'
  private target = new THREE.Vector3(0, 0, 0)
  private pointer: { x: number; y: number; panX: number; panZ: number } | null = null
  private props: SceneProps
  private battlefield: Battlefield | null = null
  private fogMaterial = new THREE.MeshBasicMaterial({ color: 0xe6a83a, transparent: true, opacity: .2, depthWrite: false, side: THREE.DoubleSide })
  private fogOverlay: THREE.Mesh | null = null
  private fogTexture: THREE.CanvasTexture | null = null

  constructor(host: HTMLElement, props: SceneProps) {
    this.host = host; this.props = props; this.view = props.view
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' }); this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1)); this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping; this.renderer.toneMappingExposure = 1.08
    this.renderer.shadowMap.enabled = true; this.renderer.shadowMap.type = THREE.PCFShadowMap; this.renderer.setClearColor(0x1a1612, 1); host.appendChild(this.renderer.domElement); this.renderer.domElement.className = 'battle-canvas battle-canvas-3d'
    // Warm dusk over the desert: low raking sun with crisp shadows, warm sky / earth bounce and a soft fill.
    this.scene.fog = new THREE.Fog(0x221c16, 210, 470); this.scene.background = new THREE.Color(0x1a1612); this.scene.add(this.terrainGroup, this.unitsGroup, this.effectsGroup, this.fogGroup)
    this.scene.add(new THREE.HemisphereLight(0xffe7c2, 0x3d3124, 1.5))
    const sun = new THREE.DirectionalLight(0xffd9a8, 2.5); sun.position.set(-78, 92, 58); sun.target.position.set(0, 0, 0); sun.castShadow = true
    sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0006; sun.shadow.normalBias = .03
    Object.assign(sun.shadow.camera, { left: -90, right: 90, top: 90, bottom: -90, near: 10, far: 260 }); sun.shadow.camera.updateProjectionMatrix()
    this.scene.add(sun, sun.target)
    const fill = new THREE.DirectionalLight(0xffc89a, .45); fill.position.set(70, 40, -60); this.scene.add(fill)
    this.camera.up.set(0, 1, 0); this.buildTerrain(props.terrain); this.createFogOverlay(); this.bindControls(); this.resize(); this.props.onZoom?.(2.2 / this.zoom); this.update(props); this.animate()
  }
  private buildTerrain(terrain: ArrayLike<number>) {
    this.battlefield = buildBattlefield(terrain, this.renderer)
    this.terrainGroup.add(this.battlefield.group)
  }
  private createFogOverlay() { const canvas = document.createElement('canvas'); canvas.width = 192; canvas.height = 192; this.fogTexture = new THREE.CanvasTexture(canvas); this.fogTexture.colorSpace = THREE.SRGBColorSpace; const material = new THREE.MeshBasicMaterial({ map: this.fogTexture, transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide }); this.fogOverlay = new THREE.Mesh(new THREE.PlaneGeometry(SIZE, SIZE), material); this.fogOverlay.rotation.x = -Math.PI / 2; this.fogOverlay.position.y = 8; this.fogOverlay.renderOrder = 20; this.scene.add(this.fogOverlay) }
  private publishCamera() { window.dispatchEvent(new CustomEvent('arena-camera-target', { detail: { x: this.target.x + HALF, y: this.target.z + HALF } })) }
  private bindControls() { const canvas = this.renderer.domElement; canvas.addEventListener('pointerdown', event => { canvas.setPointerCapture(event.pointerId); this.pointer = { x: event.clientX, y: event.clientY, panX: this.target.x, panZ: this.target.z } }); canvas.addEventListener('pointermove', event => { if (!this.pointer) return; const dx = event.clientX - this.pointer.x, dy = event.clientY - this.pointer.y; this.target.x = this.pointer.panX - dx * this.zoom * .09; this.target.z = this.pointer.panZ - dy * this.zoom * .09; this.publishCamera() }); canvas.addEventListener('pointerup', () => { this.pointer = null }); canvas.addEventListener('wheel', event => { event.preventDefault(); this.zoom = Math.max(MIN_CAMERA_ZOOM, Math.min(MAX_CAMERA_ZOOM, this.zoom * (event.deltaY < 0 ? .9 : 1.1))); this.props.onZoom?.(2.2 / this.zoom) }, { passive: false }); window.addEventListener('arena-camera-jump', this.jumpHandler) }
  private jumpHandler = (event: Event) => { const detail = (event as CustomEvent<{ x: number; y: number }>).detail; if (detail) { this.target.x = detail.x - HALF; this.target.z = detail.y - HALF; this.publishCamera() } }
  private updateCamera() { const tilt = this.view === 'top' ? .06 : 1; const distance = 92 * this.zoom; this.camera.position.set(this.target.x, this.view === 'top' ? distance : distance * .82, this.target.z + (this.view === 'top' ? .001 : distance * .56)); this.camera.lookAt(this.target.x, 0, this.target.z); this.camera.updateProjectionMatrix() }
  resize() { const rect = this.host.getBoundingClientRect(); this.renderer.setSize(Math.max(1, rect.width), Math.max(1, rect.height), false); this.camera.aspect = Math.max(1, rect.width) / Math.max(1, rect.height); this.camera.updateProjectionMatrix() }
  update(props: SceneProps) {
    this.props = props; this.view = props.view; this.syncUnits(props); this.syncBases(props); this.syncNodes(props); this.syncFog(props); this.syncProjectiles(props)
    // Fog views: own attacks always show; enemy attacks show when their muzzle or impact point is inside our vision,
    // so incoming fire visibly lands on us. Enemy effects that fall completely outside our vision are dropped.
    this.attackEffects.forEach((effect, id) => { if (!this.attackVisible(effect.attack, props)) { this.disposeObject(effect.group); this.attackEffects.delete(id) } })
    const current = new Set<string>()
    props.recentAttacks.forEach(attack => { current.add(attack.id); if (this.attackIds.has(attack.id) || !this.attackVisible(attack, props)) return; this.attackIds.add(attack.id); this.createAttack(attack) })
    // Remember exactly the events still in the feed: an id never re-enters the set while it is listed, so no replays.
    this.attackIds.forEach(id => { if (!current.has(id)) this.attackIds.delete(id) })
  }
  private pointVisible(x: number, y: number, props: SceneProps) {
    const team = props.vision
    if (team === 'all') return true
    if (props.units.some(unit => unit.team === team && Math.hypot(unit.x - x, unit.y - y) < visionOf(unit.type))) return true
    if (props.nodes.some(node => node.owner === team && Math.hypot(node.x - x, node.y - y) < 14)) return true
    const base = props.bases.find(item => item.team === team)
    return !!base && Math.hypot(base.x - x, base.y - y) < 20
  }
  private attackVisible(attack: SceneAttack, props: SceneProps) {
    return props.vision === 'all' || attack.team === props.vision || this.pointVisible(attack.fromX, attack.fromY, props) || this.pointVisible(attack.toX, attack.toY, props)
  }
  private barTexture(team: 'red' | 'blue') {
    let texture = this.barTextures[team]
    if (!texture) { texture = barTexture(team === 'red' ? '#e8604f' : '#5aa7d6'); this.barTextures[team] = texture }
    return texture
  }
  private syncUnits(props: SceneProps) {
    const present = new Set<string>(); const visible = new Set<string>();
    props.units.forEach(unit => {
      present.add(unit.id)
      if (props.vision !== 'all' && unit.team !== props.vision) {
        const seen = props.units.some(other => other.team === props.vision && Math.hypot(other.x - unit.x, other.y - unit.y) < visionOf(other.type))
        if (!seen) { const hidden = this.units.get(unit.id); if (hidden) hidden.object.visible = false; return }
      }
      visible.add(unit.id)
      const pos = world(unit.x, unit.y, elevation(Number(props.terrain[Math.floor(unit.y) * SIZE + Math.floor(unit.x)] ?? 0)))
      const facing = unit.facing ?? 0
      const turretAngle = unit.turretAngle ?? facing
      let record = this.units.get(unit.id)
      if (!record) {
        const model = createTankModel(unit.type, unit.team)
        const bar = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.barTexture(unit.team), transparent: true, depthTest: false }))
        // The model is scaled to its collision radius; keep the HP bar a readable world size above it.
        const s = Number(model.userData.modelScale ?? 1)
        bar.scale.set(2 / s, .22 / s, 1); bar.position.y = 2.1 / s; bar.userData.baseWidth = 2 / s; model.add(bar)
        // Spawn directly at the unit's real world coordinates and heading so new tanks never drift from map center.
        model.position.copy(pos)
        model.rotation.y = -(facing + Math.PI / 2)
        const turret = model.getObjectByName('turret')
        if (turret) turret.rotation.y = -(turretAngle - facing)
        this.unitsGroup.add(model)
        record = { object: model, target: pos.clone(), facing, turret: turretAngle, hp: unit.hp, bar, fireTick: unit.lastFiredTick ?? -1 }; this.units.set(unit.id, record)
      }
      const wasHidden = !record.object.visible
      const teleported = record.object.position.distanceToSquared(pos) > 25
      record.target.copy(pos); record.facing = unit.facing ?? record.facing; record.turret = unit.turretAngle ?? record.turret
      // Snap immediately when reappearing from fog or after a match reset reuses an opening unit id.
      if (wasHidden || teleported) {
        record.object.position.copy(pos)
        record.object.rotation.y = -(record.facing + Math.PI / 2)
        const turret = record.object.getObjectByName('turret')
        if (turret) turret.rotation.y = -(record.turret - record.facing)
      }
      if (unit.lastFiredTick !== undefined && unit.lastFiredTick !== record.fireTick) { record.fireTick = unit.lastFiredTick; record.object.userData.fireAt = performance.now() }
      record.hp = unit.hp; const ratio = Math.max(0, Math.min(1, unit.hp / Math.max(1, unit.maxHp))); record.bar.scale.x = Number(record.bar.userData.baseWidth ?? 2.4) * ratio; record.object.userData.moving = unit.moving; record.object.visible = true
    })
    this.units.forEach((record, id) => { if (!present.has(id)) { this.spawnExplosion(record.object.position, false); this.disposeObject(record.object); this.units.delete(id) } else if (!visible.has(id)) record.object.visible = false })
  }
  private disposeObject(object: THREE.Object3D) { object.traverse(item => { const mesh = item as THREE.Mesh; mesh.geometry?.dispose?.(); const material = mesh.material as THREE.Material | undefined; if (material && material !== this.fogMaterial) material.dispose() }); object.parent?.remove(object) }
  private clearGroup(group: THREE.Group) { group.children.slice().forEach(child => this.disposeObject(child)) }
  private spawnExplosion(position: THREE.Vector3, large: boolean) {
    const group = new THREE.Group(); group.position.copy(position)
    const color = large ? 0xff9d32 : 0xff5364
    const sphereMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: .82 })
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xffdca0, transparent: true, opacity: .7, side: THREE.DoubleSide })
    const sphere = new THREE.Mesh(new THREE.SphereGeometry(large ? 1.8 : .8, 12, 8), sphereMat)
    const ring = new THREE.Mesh(new THREE.RingGeometry(.2, large ? 2.6 : 1.2, 32), ringMat)
    ring.rotation.x = -Math.PI / 2; group.add(sphere, ring); this.effectsGroup.add(group)
    this.transientEffects.push({
      group, born: performance.now(), durationMs: large ? 480 : 360,
      onUpdate: (age) => {
        sphere.scale.setScalar(1 + age * 1.8)
        ring.scale.setScalar(1 + age * 1.6)
        sphereMat.opacity = Math.max(0, .82 * (1 - age))
        ringMat.opacity = Math.max(0, .7 * (1 - age))
      },
    })
  }
  private syncBases(props: SceneProps) {
    const live = new Set<string>();
    props.bases.forEach(base => {
      const id = base.team; live.add(id); let model = this.baseModels.get(id)
      // A new match revives a destroyed HQ: rebuild the intact fortress.
      if (model && model.userData.destroyed && base.hp > 0) { this.disposeObject(model); this.baseModels.delete(id); model = undefined }
      if (!model) { model = createHeadquartersModel(base.team); this.baseModels.set(id, model); this.scene.add(model) }
      model.position.copy(world(base.x, base.y, elevation(Number(props.terrain[Math.floor(base.y) * SIZE + Math.floor(base.x)] ?? 0)))); model.userData.hp = base.hp; model.userData.maxHp = base.maxHp
      if (base.hp <= 0 && !model.userData.destroyed) this.destroyHeadquarters(model)
    })
    this.baseModels.forEach((model, id) => { if (!live.has(id)) { this.disposeObject(model); this.baseModels.delete(id) } })
  }
  /** First time an HQ reaches 0 HP: a large chain of explosions, a shock wave, then a burning, smoking wreck. */
  private destroyHeadquarters(model: THREE.Group) {
    model.userData.destroyed = true
    const center = model.position.clone(), now = performance.now()
    this.spawnExplosion(center.clone().add(new THREE.Vector3(0, 1.6, 0)), true)
    this.spawnShockwave(center.clone().add(new THREE.Vector3(0, .15, 0)), 11)
    for (let i = 0; i < 11; i += 1) {
      const a = i * 2.39996, r = .6 + (i % 4) * .75, h = .6 + (i % 3) * 1.1
      this.scheduled.push({ at: now + 120 + i * 140 + (i % 2) * 60, run: () => this.spawnExplosion(center.clone().add(new THREE.Vector3(Math.cos(a) * r, h, Math.sin(a) * r)), i % 3 !== 1) })
    }
    this.scheduled.push({ at: now + 900, run: () => { this.spawnExplosion(center.clone().add(new THREE.Vector3(0, 2.4, 0)), true); this.spawnShockwave(center.clone().add(new THREE.Vector3(0, .15, 0)), 7) } })
    // Scorched, slumped wreck: darken every material, kill lamps and radars, tilt the tower.
    this.scheduled.push({ at: now + 650, run: () => {
      model.traverse(item => { const mat = (item as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined; if (mat && 'color' in mat) { mat.color.multiplyScalar(.28); if (mat.emissive) mat.emissiveIntensity = 0 } })
      model.userData.radar = null; model.userData.radar2 = null; model.userData.lampMat = null
      model.rotation.z = .07; model.rotation.x = -.05; model.position.y -= .25
    } })
  }
  private spawnShockwave(position: THREE.Vector3, radius: number) {
    const mat = new THREE.MeshBasicMaterial({ color: 0xffc27a, transparent: true, opacity: .85, side: THREE.DoubleSide, depthWrite: false })
    const ring = new THREE.Mesh(new THREE.RingGeometry(.8, 1.2, 48), mat); ring.rotation.x = -Math.PI / 2; ring.position.copy(position); this.effectsGroup.add(ring)
    this.transientEffects.push({ group: ring, born: performance.now(), durationMs: 900, onUpdate: (p) => { ring.scale.setScalar(1 + p * radius); mat.opacity = Math.max(0, .85 * (1 - p)) } })
  }
  private syncNodes(props: SceneProps) {
    const live = new Set<string>();
    props.nodes.forEach(node => { live.add(node.id); let model = this.nodeModels.get(node.id); if (model && model.userData.owner !== undefined && model.userData.owner !== node.owner) { this.disposeObject(model); this.nodeModels.delete(node.id); model = undefined } if (!model) { model = createResourceNodeModel(node.owner, node.progress, node.kind); this.nodeModels.set(node.id, model); this.scene.add(model) } model.position.copy(world(node.x, node.y, elevation(Number(props.terrain[Math.floor(node.y) * SIZE + Math.floor(node.x)] ?? 0)))); model.userData.owner = node.owner; model.userData.progress = node.progress; const ring = model.userData.ring as THREE.Object3D | undefined; if (ring) ring.scale.setScalar(.65 + Math.max(0, Math.min(100, node.progress)) / 100 * .35) })
    this.nodeModels.forEach((model, id) => { if (!live.has(id)) { this.disposeObject(model); this.nodeModels.delete(id) } })
  }
  private syncFog(props: SceneProps) {
    this.clearGroup(this.fogGroup); if (!this.fogOverlay || !this.fogTexture) return
    const canvas = this.fogTexture.image as HTMLCanvasElement; const ctx = canvas.getContext('2d')!; ctx.clearRect(0, 0, canvas.width, canvas.height)
    if (props.vision === 'all') { this.fogOverlay.visible = false; this.fogTexture.needsUpdate = true; return }
    this.fogOverlay.visible = true; ctx.fillStyle = 'rgba(18,13,9,.78)'; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.globalCompositeOperation = 'destination-out'
    const scale = canvas.width / SIZE; const reveal = (x: number, y: number, radius: number) => { ctx.beginPath(); ctx.arc(x * scale, y * scale, radius * scale, 0, Math.PI * 2); ctx.fill() }
    props.units.filter(unit => unit.team === props.vision).forEach(unit => reveal(unit.x, unit.y, visionOf(unit.type))); props.nodes.filter(node => node.owner === props.vision).forEach(node => reveal(node.x, node.y, 14)); const base = props.bases.find(item => item.team === props.vision); if (base) reveal(base.x, base.y, 20); ctx.globalCompositeOperation = 'source-over'; this.fogTexture.needsUpdate = true
    props.units.filter(unit => unit.team === props.vision).forEach(unit => { const radius = visionOf(unit.type); const ring = new THREE.Mesh(new THREE.RingGeometry(radius - .12, radius, 64), this.fogMaterial); ring.rotation.x = -Math.PI / 2; ring.position.copy(world(unit.x, unit.y, 8.1)); this.fogGroup.add(ring) })
  }
  /** Projectile meshes follow the engine's live shells / missiles (true 3D parabola, cut short where cover stops them). */
  private syncProjectiles(props: SceneProps) {
    const live = new Set<string>()
    for (const p of props.projectiles ?? []) {
      if (props.vision !== 'all' && p.team !== props.vision) {
        // Enemy fire is only shown once it is close to something the viewer can see.
        const seen = props.units.some(u => u.team === props.vision && (Math.hypot(u.x - p.x, u.y - p.y) < visionOf(u.type) || Math.hypot(u.x - p.toX, u.y - p.toY) < visionOf(u.type)))
        if (!seen) continue
      }
      live.add(p.id)
      let record = this.projectiles.get(p.id)
      const target = world(p.x, p.y, p.z)
      if (!record) {
        const group = this.createProjectileMesh(p)
        group.position.copy(target)
        this.effectsGroup.add(group)
        record = { group, target: target.clone(), marker: null, data: p, lastSmokeAt: 0 }
        this.projectiles.set(p.id, record)
      }
      record.target.copy(target); record.data = p
      // Locked missiles paint their blast circle on the ground: a fast tank can still run out of it.
      if (p.weapon === 'missile' && p.locked && !record.marker) {
        const color = p.team === 'red' ? 0xff6a4a : 0x6cc4ff
        const marker = new THREE.Mesh(new THREE.RingGeometry(Math.max(.2, p.splashRadius - .18), p.splashRadius, 40), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: .55, side: THREE.DoubleSide, depthWrite: false }))
        marker.rotation.x = -Math.PI / 2; this.effectsGroup.add(marker); record.marker = marker
      }
      if (record.marker) record.marker.position.copy(world(p.toX, p.toY, elevation(Number(props.terrain[Math.floor(p.toY) * SIZE + Math.floor(p.toX)] ?? 0)) + .06))
    }
    this.projectiles.forEach((record, id) => { if (!live.has(id)) { this.disposeObject(record.group); if (record.marker) this.disposeObject(record.marker); this.projectiles.delete(id) } })
  }
  private createProjectileMesh(p: SceneProjectile) {
    const group = new THREE.Group()
    if (p.weapon === 'shell') {
      const shell = new THREE.Mesh(new THREE.SphereGeometry(.16, 8, 6), new THREE.MeshBasicMaterial({ color: p.highArc ? 0xffe9a6 : 0xffd47a })); shell.scale.z = 2.2; shell.name = 'shell'; group.add(shell)
      const trail = new THREE.Mesh(new THREE.CylinderGeometry(.04, .13, 1.6, 6), new THREE.MeshBasicMaterial({ color: 0xff9f2d, transparent: true, opacity: .6 })); trail.rotation.x = Math.PI / 2; trail.position.z = .9; trail.name = 'shell-trail'; group.add(trail)
    } else {
      const body = new THREE.Mesh(new THREE.CylinderGeometry(.14, .18, 1.2, 8), new THREE.MeshStandardMaterial({ color: 0xc7d4df, metalness: .7, roughness: .22 })); body.rotation.x = Math.PI / 2; body.name = 'missile-body'; group.add(body)
      const nose = new THREE.Mesh(new THREE.ConeGeometry(.18, .38, 8), new THREE.MeshBasicMaterial({ color: 0xffa432 })); nose.rotation.x = -Math.PI / 2; nose.position.z = -.78; group.add(nose)
      const flame = new THREE.Mesh(new THREE.ConeGeometry(.15, .5, 8), new THREE.MeshBasicMaterial({ color: 0xffe9a6, transparent: true, opacity: .9 })); flame.rotation.x = Math.PI / 2; flame.position.z = .82; group.add(flame)
    }
    return group
  }
  private createAttack(attack: SceneAttack) {
    const color = attack.team === 'red' ? 0xff6a4a : 0x6cc4ff
    const to = world(attack.toX, attack.toY, attack.toZ ?? 1)
    if (attack.weapon === 'laser') {
      // Instant beam between the real 3D muzzle and the impact point (on the cover face when blocked).
      const group = new THREE.Group()
      const glowMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: .85 })
      const outer = new THREE.Mesh(new THREE.CylinderGeometry(.11, .11, 1, 8), glowMat); outer.name = 'laser-outer'
      const core = new THREE.Mesh(new THREE.CylinderGeometry(.04, .04, 1, 8), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true })); core.name = 'laser-core'
      group.add(outer, core)
      this.effectsGroup.add(group); this.attackEffects.set(attack.id, { group, attack, born: performance.now(), lastSmokeAt: 0 })
      if (attack.blocked) this.spawnSparks(to, 0xffc07a)
      else if (!attack.missed) this.spawnSparks(to, 0xffffff, .5)
      return
    }
    if (attack.strategic) {
      // Strategic strikes are instant engine events: animate the long-range missile flight for the viewer.
      const group = this.createProjectileMesh({ id: attack.id, team: attack.team, weapon: 'missile', x: attack.fromX, y: attack.fromY, z: 0, toX: attack.toX, toY: attack.toY, toZ: 0, locked: true, highArc: true, splashRadius: 0 })
      this.effectsGroup.add(group); this.attackEffects.set(attack.id, { group, attack, born: performance.now(), lastSmokeAt: 0 })
      return
    }
    // Shell / missile impact: the projectile mesh itself came from the live projectile list.
    if (attack.blocked) this.spawnSparks(to, 0xffb35c, attack.weapon === 'missile' ? 1.4 : 1)
    else if (attack.missed) this.spawnDust(to, attack.weapon === 'missile' ? 1.6 : .9)
    else this.spawnExplosion(to, attack.weapon === 'missile')
  }
  private spawnSparks(position: THREE.Vector3, color: number, size = 1) {
    const group = new THREE.Group(); group.position.copy(position)
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: .95 })
    const flash = new THREE.Mesh(new THREE.SphereGeometry(.28 * size, 8, 6), mat); group.add(flash)
    const shards: THREE.Mesh[] = []
    for (let i = 0; i < 6; i += 1) { const shard = new THREE.Mesh(new THREE.BoxGeometry(.06, .06, .3 * size), mat); shard.rotation.set(Math.random() * 3, Math.random() * 3, 0); shard.userData.dir = new THREE.Vector3(Math.cos(i), .6 + (i % 3) * .3, Math.sin(i)).normalize(); shards.push(shard); group.add(shard) }
    this.effectsGroup.add(group)
    this.transientEffects.push({ group, born: performance.now(), durationMs: 300, onUpdate: (p) => { flash.scale.setScalar(1 + p * 1.5); mat.opacity = Math.max(0, .95 * (1 - p)); shards.forEach(sh => sh.position.copy((sh.userData.dir as THREE.Vector3).clone().multiplyScalar(p * 1.4 * size))) } })
  }
  private spawnDust(position: THREE.Vector3, size: number) {
    const mat = new THREE.MeshBasicMaterial({ color: 0xb9a888, transparent: true, opacity: .55 })
    const puff = new THREE.Mesh(new THREE.SphereGeometry(.5 * size, 10, 6), mat); puff.position.copy(position); puff.scale.y = .45; this.effectsGroup.add(puff)
    this.transientEffects.push({ group: puff, born: performance.now(), durationMs: 520, onUpdate: (p) => { puff.scale.set(1 + p * 1.6, .45 + p * .5, 1 + p * 1.6); mat.opacity = Math.max(0, .55 * (1 - p)) } })
  }
  private addSmoke(position: THREE.Vector3, color = 0xf2f5f5, size = 1) {
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: .52 })
    const smoke = new THREE.Mesh(new THREE.SphereGeometry((.2 + Math.random() * .12) * size, 6, 5), mat)
    smoke.position.copy(position); this.effectsGroup.add(smoke)
    this.transientEffects.push({
      group: smoke, born: performance.now(), durationMs: 620,
      onUpdate: (p) => { smoke.scale.setScalar(1 + p * 2.1); mat.opacity = Math.max(0, .52 * (1 - p)) },
    })
  }
  private animate = () => {
    this.raf = requestAnimationFrame(this.animate); const now = performance.now()
    const dt = Math.min(.1, Math.max(.001, (now - this.lastFrame) / 1000))
    this.lastFrame = now
    const posLerp = 1 - Math.exp(-dt * 24)
    const rotLerp = 1 - Math.exp(-dt * 22)
    const turretLerp = 1 - Math.exp(-dt * 26)
    const projLerp = 1 - Math.exp(-dt * 30)
    this.updateCamera()
    this.units.forEach(record => {
      if (record.object.position.distanceToSquared(record.target) < 1e-4) record.object.position.copy(record.target)
      else record.object.position.lerp(record.target, posLerp)
      record.object.rotation.y = dampAngle(record.object.rotation.y, -(record.facing + Math.PI / 2), rotLerp)
      const turret = record.object.getObjectByName('turret')
      if (turret) {
        turret.rotation.y = dampAngle(turret.rotation.y, -(record.turret - record.facing), turretLerp)
        const recoil = Math.max(0, 1 - (now - Number(record.object.userData.fireAt ?? -1000)) / 180)
        turret.position.z = recoil * .24
      }
      const moving = Boolean(record.object.userData.moving)
      record.object.position.y = record.target.y + (moving ? Math.sin(now * .018 + record.target.x) * .035 : 0)
    })
    for (let i = this.scheduled.length - 1; i >= 0; i -= 1) if (this.scheduled[i].at <= now) { const job = this.scheduled[i]; this.scheduled.splice(i, 1); job.run() }
    this.baseModels.forEach(model => {
      // Burning wreck: a dark smoke column rising from the destroyed fortress.
      if (model.userData.destroyed && now - Number(model.userData.lastSmokeAt ?? 0) > 130) {
        model.userData.lastSmokeAt = now
        const puff = model.position.clone().add(new THREE.Vector3((Math.random() - .5) * 2.2, 2 + Math.random() * 1.2, (Math.random() - .5) * 2.2))
        this.addSmoke(puff, Math.random() < .25 ? 0xff8a3a : 0x2a2420, 3.2)
      }
      const radar = model.userData.radar as THREE.Object3D | undefined, radar2 = model.userData.radar2 as THREE.Object3D | undefined, lampMat = model.userData.lampMat as THREE.MeshStandardMaterial | undefined
      if (radar) radar.rotation.y += .02; if (radar2) radar2.rotation.y -= .045
      // Warm warning lamps pulse faster as the HQ takes damage.
      if (lampMat) { const hurt = 1 - Number(model.userData.hp ?? 1) / Math.max(1, Number(model.userData.maxHp ?? 1)); lampMat.emissiveIntensity = 1.1 + 1.3 * Math.max(0, Math.sin(now * (.004 + hurt * .012))) }
    })
    this.nodeModels.forEach(model => {
      const ring = model.userData.ring as THREE.Object3D | undefined, core = model.userData.core as THREE.Mesh | undefined, halo = model.userData.halo as THREE.Object3D | undefined
      if (ring) ring.rotation.z += .02
      if (core) { core.rotation.y += .02; const pulse = 1 + .08 * Math.sin(now * .004 + model.position.x); core.scale.setScalar(pulse); const mat = core.material as THREE.MeshStandardMaterial; mat.emissiveIntensity = 1.4 + .6 * Math.sin(now * .004 + model.position.x) }
      if (halo) halo.rotation.z += .015
    })
    this.projectiles.forEach(record => {
      const previous = record.group.position.clone()
      record.group.position.lerp(record.target, projLerp)
      const velocity = record.group.position.clone().sub(previous)
      if (velocity.lengthSq() > 1e-6) record.group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), velocity.normalize())
      if (record.data.weapon === 'missile' && now - record.lastSmokeAt >= 70) { record.lastSmokeAt = now; this.addSmoke(record.group.position.clone()) }
      if (record.marker) { const mat = record.marker.material as THREE.MeshBasicMaterial; mat.opacity = .35 + .3 * Math.abs(Math.sin(now * .012)) }
    })
    this.attackEffects.forEach((effect, id) => {
      const age = (now - effect.born) / 100
      const attack = effect.attack
      if (attack.weapon === 'laser') {
        const rawP = age / 2.5
        const from = world(attack.fromX, attack.fromY, attack.fromZ ?? 1), to = world(attack.toX, attack.toY, attack.toZ ?? 1)
        const delta = to.clone().sub(from), dist = Math.max(.01, delta.length())
        effect.group.position.copy(from.clone().add(to).multiplyScalar(.5))
        effect.group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.divideScalar(dist))
        effect.group.children.forEach(child => { const mesh = child as THREE.Mesh; mesh.scale.y = dist; const mat = mesh.material as THREE.MeshBasicMaterial; if (mat?.opacity !== undefined) mat.opacity = Math.max(0, 1 - rawP) })
        if (rawP >= 1) { this.disposeObject(effect.group); this.attackEffects.delete(id) }
        return
      }
      // Strategic strike flight (from the strongest owned node to the enemy HQ).
      const duration = Math.max(1, attack.travelTicks), p = Math.min(1, age / duration)
      const from = world(attack.fromX, attack.fromY, 1), to = world(attack.toX, attack.toY, 1.5)
      const arc = Math.min(20, Math.max(9, from.distanceTo(to) * .42))
      const pos = from.clone().lerp(to, p); pos.y += Math.sin(p * Math.PI) * arc
      const tangent = to.clone().sub(from); tangent.y += Math.cos(p * Math.PI) * Math.PI * arc
      effect.group.position.copy(pos); effect.group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), tangent.normalize())
      if (now - effect.lastSmokeAt >= 75) { effect.lastSmokeAt = now; this.addSmoke(pos.clone()) }
      if (p >= 1) { this.spawnExplosion(to, true); this.disposeObject(effect.group); this.attackEffects.delete(id) }
    })
    for (let i = this.transientEffects.length - 1; i >= 0; i -= 1) {
      const fx = this.transientEffects[i]
      const progress = (now - fx.born) / fx.durationMs
      if (progress >= 1) {
        this.disposeObject(fx.group)
        this.transientEffects.splice(i, 1)
      } else {
        fx.onUpdate(progress)
      }
    }
    this.renderer.render(this.scene, this.camera)
  }
  dispose() { cancelAnimationFrame(this.raf); window.removeEventListener('arena-camera-jump', this.jumpHandler); this.renderer.dispose(); this.battlefield?.dispose(); disposeModelTextures(); this.fogTexture?.dispose(); this.fogMaterial.dispose(); Object.values(this.barTextures).forEach(texture => texture?.dispose()); this.barTextures = {}; this.host.removeChild(this.renderer.domElement); this.scene.traverse(item => { const mesh = item as THREE.Mesh; mesh.geometry?.dispose?.(); const material = mesh.material as THREE.Material | undefined; material?.dispose?.() }) }
}

