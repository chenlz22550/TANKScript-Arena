import * as THREE from 'three'
import { TERRAIN_CONFIGS, UNIT_CONFIGS } from '@tankscript/engine'
import type { Terrain } from '@tankscript/engine'
import {
  addDesertLights, aimSun, animateNode, configureRenderer, createDesertEnvMap, createHeadquartersModel, createResourceNodeModel,
  createLaserModel, createProjectileModel, animateWeapon, createTankModel, disposeModelAssets, disposeObject, GroundMarks, ModelEffects,
  rollTracks, setHeadquartersWreck, setNodeProgress, setTankDetail, Wrecks,
} from './tankModels3D'
import type { DustKind } from './tankModels3D'
import { sharedGeometry, safeMergeGeometries } from './models/geometry'
import { PostFx } from './postfx'
import { Glide, groundTilt, lerpAngle, Suspension, TickClock, trackTravel } from './unitMotion'
import { buildBattlefield, surfaceHeight } from './terrainArt3D'
import type { Battlefield } from './terrainArt3D'

export type SceneTeam = 'red' | 'blue'
export type SceneVision = 'all' | SceneTeam
export type SceneView = 'tilted' | 'top'
export interface SceneUnit { id: string; team: SceneTeam; type: 'light' | 'medium' | 'heavy'; x: number; y: number; hp: number; maxHp: number; facing?: number; turretAngle?: number; moving?: boolean; lastFiredTick?: number }
export interface SceneNode { id: string; x: number; y: number; owner: 'neutral' | SceneTeam; progress: number; kind?: string }
export interface SceneBase { team: SceneTeam; x: number; y: number; hp: number; maxHp: number }
/** Attack event: laser shots (instant), projectile impacts (shell / missile) and strategic strikes. Heights are engine z. */
export interface SceneAttack { id: string; attackerId?: string; tick: number; team: SceneTeam; weapon: 'laser' | 'shell' | 'missile'; fromX: number; fromY: number; toX: number; toY: number; travelTicks: number; killed: boolean; fromZ?: number; toZ?: number; blocked?: boolean; missed?: boolean; strategic?: boolean; damage?: number }
/** Shell / missile in flight, straight from the engine (z = height above the map datum). */
export interface SceneProjectile { id: string; attackerId?: string; launchTick?: number; arcHeight?: number; team: SceneTeam; weapon: 'shell' | 'missile'; x: number; y: number; z: number; toX: number; toY: number; toZ: number; locked: boolean; highArc: boolean; splashRadius: number }
// Camera distance multiplier bounds (distance = 92 * zoom). The far limit stops roughly where the whole 150-unit map
// fits on screen, so tanks never shrink to unreadable specks.
const MIN_CAMERA_ZOOM = .25
const MAX_CAMERA_ZOOM = 1.3

export interface SceneProps { units: SceneUnit[]; nodes: SceneNode[]; bases: SceneBase[]; terrain: ArrayLike<number>; recentAttacks: SceneAttack[]; projectiles?: SceneProjectile[]; vision: SceneVision; tick: number; view: SceneView; onZoom?: (zoom: number) => void }

const FORWARD = new THREE.Vector3(0, 0, -1)
const SIZE = 150
const HALF = SIZE / 2
// Same height model as the engine (TERRAIN_CONFIGS.elevation): mountain 2.4, highland 0.9, road 0.14, swamp -0.14.
const elevation = (kind: number) => TERRAIN_CONFIGS[kind as Terrain]?.elevation ?? 0
const visionOf = (type: SceneUnit['type']) => UNIT_CONFIGS[type].vision
const world = (x: number, y: number, h = 0) => new THREE.Vector3(x - HALF, h, y - HALF)

function barTexture(color: string) { const canvas = document.createElement('canvas'); canvas.width = 96; canvas.height = 10; const ctx = canvas.getContext('2d')!; ctx.fillStyle = '#17120d'; ctx.fillRect(0, 0, 96, 10); ctx.fillStyle = color; ctx.fillRect(1, 1, 94, 8); const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace; return texture }

/** Heading of the model for an engine angle. */
const yawOf = (angle: number) => -(angle + Math.PI / 2)
const DUST: Record<number, DustKind> = { 2: 'road', 3: 'grass', 4: 'mud' }
/** Camera distances at which tanks switch to / from the close-up mesh. The gap prevents flicker. */
const NEAR_DETAIL = 48
const FAR_DETAIL = 56
/** Only tanks around the view centre get the close-up mesh, and never more than this many at once. */
const DETAIL_RADIUS = 24
const DETAIL_LIMIT = 36

/** Rendered pose glides from the previous snapshot to the newest one. Angles are engine angles. */
interface UnitRecord {
  object: THREE.Group; bar: THREE.Sprite; hpRatio: number; fireTick: number
  glide: Glide; from: THREE.Vector3; target: THREE.Vector3
  fromFacing: number; facing: number; fromTurret: number; turret: number
  yaw: number; suspension: Suspension; dust: number; print: number
}
interface ProjectileRecord { group: THREE.Group; glide: Glide; from: THREE.Vector3; target: THREE.Vector3; marker: THREE.Mesh | null; data: SceneProjectile }

export class BattleScene3D {
  readonly scene = new THREE.Scene()
  readonly camera = new THREE.PerspectiveCamera(55, 1, .1, 500)
  readonly renderer: THREE.WebGLRenderer
  private host: HTMLElement
  private modelEffects = new ModelEffects(this.scene)
  private terrainGroup = new THREE.Group()
  private unitsGroup = new THREE.Group()
  private effectsGroup = new THREE.Group()
  private fogGroup = new THREE.Group()
  private units = new Map<string, UnitRecord>()
  /** Units that left the snapshot but have not yet reached their last rendered position. */
  private dying = new Set<UnitRecord>()
  private marks = new GroundMarks(this.scene)
  private wrecks = new Wrecks(this.modelEffects)
  private clock = new TickClock()
  private post: PostFx
  private sun: THREE.DirectionalLight
  private wholeMap = false
  private closeUp = false
  private detailed = 0
  private baseModels = new Map<string, THREE.Group>()
  private nodeModels = new Map<string, THREE.Group>()
  private velocity = new THREE.Vector3()
  private heading = new THREE.Quaternion()
  private attackIds = new Set<string>()
  /** One shared HP-bar texture per team (sprites only scale it), disposed with the scene. */
  private barTextures: Partial<Record<'red' | 'blue', THREE.CanvasTexture>> = {}
  private attackEffects = new Map<string, { group: THREE.Group; attack: SceneAttack; born: number }>()
  private projectiles = new Map<string, ProjectileRecord>()
  /** Shells that already hit in the engine and are flying their last segment on screen. */
  private landing = new Set<ProjectileRecord>()
  private transientEffects: Array<{ group: THREE.Object3D; born: number; durationMs: number; onUpdate: (p: number) => void }> = []
  /** Delayed one-shot effects (HQ chain explosions). */
  private scheduled: Array<{ at: number; run: () => void }> = []
  private raf = 0
  private lastFrame = performance.now()
  private zoom = 0.95
  private maxZoom = MAX_CAMERA_ZOOM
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
    this.renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, powerPreference: 'high-performance' })
    configureRenderer(this.renderer)
    this.renderer.setClearColor(0x17131a, 1)
    this.post = new PostFx(this.renderer, this.scene, this.camera)
    host.appendChild(this.renderer.domElement)
    this.renderer.domElement.className = 'battle-canvas battle-canvas-3d'
    this.scene.fog = new THREE.Fog(0x2a1f22, 190, 460)
    this.scene.background = new THREE.Color(0x231c20)
    this.scene.add(this.terrainGroup, this.unitsGroup, this.effectsGroup, this.fogGroup)
    this.scene.environment = createDesertEnvMap(this.renderer)
    this.sun = addDesertLights(this.scene)
    this.camera.up.set(0, 1, 0); this.buildTerrain(props.terrain); this.createFogOverlay(); this.bindControls(); this.resize(); this.props.onZoom?.(2.2 / this.zoom); this.update(props); this.animate()
  }
  private buildTerrain(terrain: ArrayLike<number>) {
    this.battlefield = buildBattlefield(terrain, this.renderer)
    this.terrainGroup.add(this.battlefield.group)
  }
  private createFogOverlay() { const canvas = document.createElement('canvas'); canvas.width = 192; canvas.height = 192; this.fogTexture = new THREE.CanvasTexture(canvas); this.fogTexture.colorSpace = THREE.SRGBColorSpace; const material = new THREE.MeshBasicMaterial({ map: this.fogTexture, transparent: true, depthWrite: false, depthTest: false, side: THREE.DoubleSide }); this.fogOverlay = new THREE.Mesh(new THREE.PlaneGeometry(SIZE, SIZE), material); this.fogOverlay.rotation.x = -Math.PI / 2; this.fogOverlay.position.y = 8; this.fogOverlay.renderOrder = 20; this.scene.add(this.fogOverlay) }
  private publishCamera() { window.dispatchEvent(new CustomEvent('arena-camera-target', { detail: { x: this.target.x + HALF, y: this.target.z + HALF } })) }
  private bindControls() { const canvas = this.renderer.domElement; canvas.addEventListener('pointerdown', event => { canvas.setPointerCapture(event.pointerId); this.pointer = { x: event.clientX, y: event.clientY, panX: this.target.x, panZ: this.target.z } }); canvas.addEventListener('pointermove', event => { if (!this.pointer) return; const dx = event.clientX - this.pointer.x, dy = event.clientY - this.pointer.y; this.target.x = this.pointer.panX - dx * this.zoom * .09; this.target.z = this.pointer.panZ - dy * this.zoom * .09; this.publishCamera() }); canvas.addEventListener('pointerup', () => { this.pointer = null }); canvas.addEventListener('wheel', event => { event.preventDefault(); this.zoom = Math.max(MIN_CAMERA_ZOOM, Math.min(this.maxZoom, this.zoom * (event.deltaY < 0 ? .9 : 1.1))); this.props.onZoom?.(2.2 / this.zoom) }, { passive: false }); window.addEventListener('arena-camera-jump', this.jumpHandler) }
  private jumpHandler = (event: Event) => { const detail = (event as CustomEvent<{ x: number; y: number }>).detail; if (detail) { this.target.x = detail.x - HALF; this.target.z = detail.y - HALF; this.publishCamera() } }
  private updateCamera() {
    const distance = 92 * this.zoom
    // At full-map distances the near plane must scale too, or the shallow water and
    // asphalt markings quantize to the same depth as the ground on narrow displays.
    this.camera.near = distance * .04
    this.camera.position.set(this.target.x, this.view === 'top' ? distance : distance * .82, this.target.z + (this.view === 'top' ? .001 : distance * .56))
    this.camera.lookAt(this.target.x, 0, this.target.z)
    this.camera.updateProjectionMatrix()
    // Ground width in view grows with distance and aspect; the margin covers casters just off screen.
    const reach = this.wholeMap ? 108 : distance * .52 * Math.max(1, this.camera.aspect) * 1.12 + 5
    aimSun(this.sun, this.wholeMap ? new THREE.Vector3() : this.target, Math.min(108, reach))
    this.closeUp = distance < (this.closeUp ? FAR_DETAIL : NEAR_DETAIL)
  }
  /** Fit the full plinth for the map viewer without changing the match camera limits. */
  overview(view: SceneView) {
    this.view = view
    this.wholeMap = true
    const top = view === 'top'
    const half = HALF + 2.5
    const slope = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2))
    const widthFit = half / (slope * this.camera.aspect * .94)
    // In the oblique view the nearest edge projects wider. Aim slightly toward it
    // so the two ends have roughly equal vertical margins.
    const offset = top ? 0 : Math.min(24, half * half * .56 / (widthFit + 34))
    const distance = top
      ? Math.max(widthFit, half / (slope * .92)) + 5
      : Math.max(136, widthFit + .56 * (half - offset) + 5)
    this.target.set(0, 0, offset)
    this.maxZoom = this.zoom = distance / 92
    this.camera.far = Math.max(500, distance + SIZE)
    this.scene.fog = null
    this.updateCamera()
  }
  resize() { const rect = this.host.getBoundingClientRect(); this.post.setSize(Math.max(1, rect.width), Math.max(1, rect.height)); this.camera.aspect = Math.max(1, rect.width) / Math.max(1, rect.height); this.camera.updateProjectionMatrix() }
  update(props: SceneProps) {
    // Replays and new matches can reuse unit ids and rewind fire ticks.
    if (props.tick < this.props.tick) {
      this.scheduled.length = this.transientEffects.length = 0
      this.attackEffects.clear()
      this.attackIds.clear()
      this.projectiles.clear()
      this.landing.clear()
      this.dying.clear()
      this.wrecks.clear()
      this.marks.clear()
      this.modelEffects.clear()
      // A rewind can cancel the pending collapse while the HQ is still at zero HP.
      for (const base of this.baseModels.values()) {
        if (base.userData.destroyed) setHeadquartersWreck(base, true)
      }
      this.clearGroup(this.effectsGroup)
      this.clearGroup(this.unitsGroup)
      this.units.clear()
    }
    if (props.vision !== this.props.vision) this.marks.clear()
    const advanced = this.clock.sample(props.tick, performance.now())
    this.props = props; this.view = props.view; this.syncUnits(props, advanced); this.syncBases(props); this.syncNodes(props); this.syncFog(props); this.syncProjectiles(props, advanced)
    this.wrecks.setVisibility((x, z) => this.pointVisible(x + HALF, z + HALF, props))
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
  private syncUnits(props: SceneProps, advanced: boolean) {
    const now = performance.now()
    const present = new Set<string>(); const visible = new Set<string>();
    props.units.forEach(unit => {
      present.add(unit.id)
      if (props.vision !== 'all' && unit.team !== props.vision) {
        const seen = props.units.some(other => other.team === props.vision && Math.hypot(other.x - unit.x, other.y - unit.y) < visionOf(other.type))
        if (!seen) { const hidden = this.units.get(unit.id); if (hidden) hidden.object.visible = false; return }
      }
      visible.add(unit.id)
      const pos = world(unit.x, unit.y, surfaceHeight(props.terrain, unit.x, unit.y))
      const facing = unit.facing ?? 0
      const turretAngle = unit.turretAngle ?? facing
      let record = this.units.get(unit.id)
      if (record && (record.object.userData.type !== unit.type || record.object.userData.team !== unit.team)) {
        this.disposeObject(record.object)
        record = undefined
      }
      if (!record) {
        const model = createTankModel(unit.type, unit.team)
        const bar = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.barTexture(unit.team), transparent: true, depthTest: false }))
        // The model is scaled to its collision radius; keep the HP bar a readable world size above it.
        const s = Number(model.userData.modelScale ?? 1)
        bar.scale.set(2 / s, .22 / s, 1); bar.position.y = 2.1 / s; bar.userData.baseWidth = 2 / s; model.add(bar)
        // Spawn directly at the unit's real world coordinates and heading so new tanks never drift from map center.
        model.position.copy(pos)
        model.rotation.y = yawOf(facing)
        const turret = model.getObjectByName('turret')
        if (turret) turret.rotation.y = -(turretAngle - facing)
        this.unitsGroup.add(model)
        record = {
          object: model, bar, hpRatio: 1, fireTick: -1, glide: new Glide(), from: pos.clone(), target: pos.clone(),
          fromFacing: facing, facing, fromTurret: turretAngle, turret: turretAngle,
          yaw: model.rotation.y, suspension: new Suspension(), dust: 0, print: 0,
        }
        this.units.set(unit.id, record)
      }
      const wasHidden = !record.object.visible
      const teleported = record.object.position.distanceToSquared(pos) > 25
      if (advanced) {
        // Start the next segment from the pose on screen, so early or late snapshots never cause a jump.
        const t = record.glide.progress(now)
        record.from.copy(record.object.position)
        record.fromFacing = lerpAngle(record.fromFacing, record.facing, t)
        record.fromTurret = lerpAngle(record.fromTurret, record.turret, t)
        record.glide.begin(now, this.clock.interval)
      }
      record.target.copy(pos); record.facing = unit.facing ?? record.facing; record.turret = unit.turretAngle ?? record.turret
      // Snap immediately when reappearing from fog or after a match reset reuses an opening unit id.
      if (wasHidden || teleported) {
        record.object.position.copy(pos); record.from.copy(pos)
        record.fromFacing = record.facing; record.fromTurret = record.turret
        record.yaw = record.object.rotation.y = yawOf(record.facing)
        record.object.userData.turret.rotation.y = -(record.turret - record.facing)
      }
      if (unit.lastFiredTick !== undefined && unit.lastFiredTick !== record.fireTick) {
        record.fireTick = unit.lastFiredTick
        if (record.fireTick >= 0 && props.tick - record.fireTick <= 1 && !wasHidden) {
          // The hull can still be turning when the engine fires. Align its child turret
          // with the shot in world space before reading the actual muzzle coordinates.
          record.fromTurret = record.turret
          record.object.userData.turret.rotation.y = yawOf(record.turret) - record.object.rotation.y
          this.modelEffects.fire(record.object, now)
          this.modelEffects.muzzleBlast(record.object, now)
          record.suspension.kick(record.object.userData.turret.rotation.y, unit.type === 'medium' ? .85 : unit.type === 'heavy' ? .55 : .1)
        }
      }
      record.hpRatio = THREE.MathUtils.clamp(unit.hp / Math.max(1, unit.maxHp), 0, 1)
      record.bar.scale.x = Number(record.bar.userData.baseWidth) * record.hpRatio
      record.object.visible = true
    })
    this.units.forEach((record, id) => {
      if (!present.has(id)) {
        this.units.delete(id)
        if (!record.object.visible) { this.disposeObject(record.object); return }
        // The killing shot is still on its last segment. Finish the move, then burn.
        this.dying.add(record)
        this.scheduled.push({ at: now + this.clock.interval, run: () => {
          if (!this.dying.delete(record)) return
          this.disposeObject(record.bar)
          this.spawnExplosion(record.object.position, false)
          this.modelEffects.shatter(record.object.position, performance.now(), 1.2, 14)
          this.wrecks.add(record.object, performance.now())
        } })
      } else if (!visible.has(id)) record.object.visible = false
    })
  }
  private disposeObject(object: THREE.Object3D) { disposeObject(object, this.fogMaterial) }
  private clearGroup(group: THREE.Group) { group.children.slice().forEach(child => this.disposeObject(child)) }
  private spawnExplosion(position: THREE.Vector3, large: boolean) {
    const size = large ? 1.68 : .91
    this.modelEffects.explode(position, performance.now(), size)
    const ground = surfaceHeight(this.props.terrain, position.x + HALF, position.z + HALF)
    if (position.y - ground < 1.3) this.marks.scorch(new THREE.Vector3(position.x, ground + .02, position.z), size * 2.9, performance.now())
    this.spawnSparks(position, 0xffb344, size)
    const mat = new THREE.MeshBasicMaterial({ color: 0xffce77, transparent: true, opacity: .85, depthWrite: false, side: THREE.DoubleSide })
    const ring = new THREE.Mesh(sharedGeometry('impact-ring', () => new THREE.RingGeometry(.89, 1, 36)), mat)
    ring.position.copy(position); ring.rotation.x = -Math.PI / 2
    this.effectsGroup.add(ring)
    this.transientEffects.push({ group: ring, born: performance.now(), durationMs: large ? 500 : 340, onUpdate: p => {
      ring.scale.setScalar(size * (.26 + Math.sqrt(p) * 1.55))
      mat.opacity = .85 * (1 - p) ** 2
    } })
  }
  private syncBases(props: SceneProps) {
    const live = new Set<string>();
    props.bases.forEach(base => {
      const id = base.team; live.add(id); let model = this.baseModels.get(id)
      // A new match revives a destroyed HQ: rebuild the intact fortress.
      if (model?.userData.destroyed && base.hp > 0) { this.disposeObject(model); this.baseModels.delete(id); model = undefined }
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
      this.scheduled.push({ at: now + 120 + i * 140 + (i % 2) * 60, run: () => model.parent && this.spawnExplosion(center.clone().add(new THREE.Vector3(Math.cos(a) * r, h, Math.sin(a) * r)), i % 3 !== 1) })
    }
    this.scheduled.push({ at: now + 900, run: () => { if (!model.parent) return; this.spawnExplosion(center.clone().add(new THREE.Vector3(0, 2.4, 0)), true); this.spawnShockwave(center.clone().add(new THREE.Vector3(0, .15, 0)), 7) } })
    this.scheduled.push({ at: now + 650, run: () => {
      if (model.parent) setHeadquartersWreck(model, true)
    } })
  }
  private spawnShockwave(position: THREE.Vector3, radius: number) {
    const mat = new THREE.MeshBasicMaterial({ color: 0xffc27a, transparent: true, opacity: .85, side: THREE.DoubleSide, depthWrite: false })
    const ring = new THREE.Mesh(new THREE.RingGeometry(.8, 1.2, 48), mat); ring.rotation.x = -Math.PI / 2; ring.position.copy(position); this.effectsGroup.add(ring)
    this.transientEffects.push({ group: ring, born: performance.now(), durationMs: 900, onUpdate: (p) => { ring.scale.setScalar(1 + p * radius); mat.opacity = Math.max(0, .85 * (1 - p)) } })
  }
  private syncNodes(props: SceneProps) {
    const live = new Set<string>();
    for (const node of props.nodes) {
      live.add(node.id)
      let model = this.nodeModels.get(node.id)
      if (!model || model.userData.owner !== node.owner || model.userData.kind !== (node.kind ?? 'expansion')) {
        if (model) this.disposeObject(model)
        model = createResourceNodeModel(node.owner, node.progress, node.kind)
        this.nodeModels.set(node.id, model)
        this.scene.add(model)
      }
      const tile = props.terrain[Math.floor(node.y) * SIZE + Math.floor(node.x)]
      model.position.copy(world(node.x, node.y, elevation(Number(tile ?? 0))))
      setNodeProgress(model, node.progress)
    }
    this.nodeModels.forEach((model, id) => { if (!live.has(id)) { this.disposeObject(model); this.nodeModels.delete(id) } })
  }
  private syncFog(props: SceneProps) {
    if (!this.fogOverlay || !this.fogTexture) return
    const canvas = this.fogTexture.image as HTMLCanvasElement; const ctx = canvas.getContext('2d')!; ctx.clearRect(0, 0, canvas.width, canvas.height)
    if (props.vision === 'all') { this.fogOverlay.visible = this.fogGroup.visible = false; return }
    this.fogOverlay.visible = this.fogGroup.visible = true; ctx.fillStyle = 'rgba(14,10,12,.82)'; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.globalCompositeOperation = 'destination-out'
    const scale = canvas.width / SIZE; const reveal = (x: number, y: number, radius: number) => { ctx.beginPath(); ctx.arc(x * scale, y * scale, radius * scale, 0, Math.PI * 2); ctx.fill() }
    props.units.filter(unit => unit.team === props.vision).forEach(unit => reveal(unit.x, unit.y, visionOf(unit.type))); props.nodes.filter(node => node.owner === props.vision).forEach(node => reveal(node.x, node.y, 14)); const base = props.bases.find(item => item.team === props.vision); if (base) reveal(base.x, base.y, 20); ctx.globalCompositeOperation = 'source-over'; this.fogTexture.needsUpdate = true
    // One pooled ring per friendly unit. Ring geometry is shared per unit type.
    let used = 0
    for (const unit of props.units) {
      if (unit.team !== props.vision) continue
      const radius = visionOf(unit.type)
      let ring = this.fogGroup.children[used] as THREE.Mesh | undefined
      if (!ring) { ring = new THREE.Mesh(undefined, this.fogMaterial); ring.rotation.x = -Math.PI / 2; this.fogGroup.add(ring) }
      ring.geometry = sharedGeometry(`vision-${unit.type}`, () => new THREE.RingGeometry(radius - .12, radius, 64))
      ring.position.copy(world(unit.x, unit.y, 8.1)); ring.visible = true
      used += 1
    }
    for (let i = used; i < this.fogGroup.children.length; i += 1) this.fogGroup.children[i].visible = false
  }
  /** Projectile meshes follow the engine's live shells / missiles (true 3D parabola, cut short where cover stops them). */
  private syncProjectiles(props: SceneProps, advanced: boolean) {
    const now = performance.now()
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
      // ArenaEngine increments its tick after firing, before it publishes the snapshot.
      const launch = p.launchTick === props.tick - 1
      if (!record) {
        const group = createProjectileModel(p.weapon, p.team, p.highArc)
        group.scale.setScalar(p.weapon === 'missile' ? .54 : .74)
        const direction = this.velocity.set(p.toX - p.x, p.toZ - p.z + (launch ? 4 * (p.arcHeight ?? 0) : 0), p.toY - p.y).normalize()
        group.quaternion.setFromUnitVectors(FORWARD, direction)
        if (launch) {
          const port = this.muzzlePorts(p.attackerId)?.[0]
          if (port) target.copy(port).addScaledVector(direction, group.scale.z * (p.weapon === 'missile' ? .85 : .34))
        }
        group.position.copy(target)
        this.effectsGroup.add(group)
        record = { group, glide: new Glide(), from: target.clone(), target: target.clone(), marker: null, data: p }
        this.projectiles.set(p.id, record)
      }
      if (!launch && advanced) { record.from.copy(record.group.position); record.target.copy(target); record.glide.begin(now, this.clock.interval) }
      record.data = p
      // Locked missiles paint their blast circle on the ground: a fast tank can still run out of it.
      if (p.weapon === 'missile' && p.locked && !record.marker) {
        const color = p.team === 'red' ? 0xff6a4a : 0x6cc4ff
        const marker = new THREE.Mesh(new THREE.RingGeometry(Math.max(.2, p.splashRadius - .18), p.splashRadius, 40), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: .55, side: THREE.DoubleSide, depthWrite: false }))
        marker.rotation.x = -Math.PI / 2; this.effectsGroup.add(marker); record.marker = marker
      }
      if (record.marker) record.marker.position.copy(world(p.toX, p.toY, surfaceHeight(props.terrain, p.toX, p.toY) + .08))
    }
    this.projectiles.forEach((record, id) => {
      if (live.has(id)) return
      this.projectiles.delete(id)
      // Its impact event arrives in this same snapshot and may move the end point (see createAttack).
      record.from.copy(record.group.position)
      record.glide.begin(now, this.clock.interval)
      this.landing.add(record)
    })
  }
  private muzzlePorts(attackerId?: string): THREE.Vector3[] | undefined {
    if (!attackerId) return
    const model = this.units.get(attackerId)?.object
    if (!model?.visible) return
    const { recoilGroup, muzzlePoints, salvo, type } = model.userData
    recoilGroup.updateWorldMatrix(true, false)
    const ports: THREE.Vector3[] = type === 'heavy' ? [muzzlePoints[salvo ?? 0]] : muzzlePoints
    return ports.map(point => point.clone().applyMatrix4(recoilGroup.matrixWorld))
  }
  private createAttack(attack: SceneAttack) {
    const to = world(attack.toX, attack.toY, attack.toZ ?? 1)
    if (attack.weapon === 'laser') {
      // Instant beam between the real 3D muzzle and the impact point (on the cover face when blocked).
      const from = world(attack.fromX, attack.fromY, attack.fromZ ?? 1)
      const group = createLaserModel(attack.team, from, to, this.muzzlePorts(attack.attackerId))
      this.effectsGroup.add(group); this.attackEffects.set(attack.id, { group, attack, born: performance.now() })
      if (attack.blocked) this.spawnSparks(to, 0xffc07a)
      else if (!attack.missed) this.spawnSparks(to, 0xffffff, .5)
      return
    }
    if (attack.strategic) {
      // Strategic strikes are instant engine events: animate the long-range missile flight for the viewer.
      const group = createProjectileModel('missile', attack.team)
      this.effectsGroup.add(group); this.attackEffects.set(attack.id, { group, attack, born: performance.now() })
      return
    }
    // Shell / missile impact: let the mesh from the live projectile list reach the impact point first.
    for (const record of this.landing) {
      if (record.data.attackerId !== attack.attackerId || record.data.weapon !== attack.weapon || record.data.team !== attack.team) continue
      if (Math.hypot(record.data.x - attack.toX, record.data.y - attack.toY) > 6) continue
      record.target.copy(to)
      break
    }
    this.scheduled.push({ at: performance.now() + this.clock.interval, run: () => this.showImpact(attack, to) })
  }
  private showImpact(attack: SceneAttack, to: THREE.Vector3) {
    if (attack.blocked) this.spawnSparks(to, 0xffb35c, attack.weapon === 'missile' ? 1.4 : 1)
    else if (attack.missed) this.modelEffects.impact(to, performance.now(), attack.weapon === 'missile' ? 1.6 : .9, true)
    else this.spawnExplosion(to, attack.weapon === 'missile')
  }
  private spawnSparks(position: THREE.Vector3, color: number, size = 1) {
    const material = new THREE.MeshBasicMaterial({ color, transparent: true, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending })
    const sparks = new THREE.Mesh(sharedGeometry('impact-sparks', () => {
      const parts = []
      for (let i = 0; i < 13; i++) {
        const a = i * 2.4
        const dir = new THREE.Vector3(Math.cos(a), (i % 5) * .28, Math.sin(a)).normalize()
        const streak = new THREE.OctahedronGeometry(1).scale(.024, .024, .16 + (i % 3) * .07)
        streak.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(FORWARD, dir))
        dir.multiplyScalar(.62 + (i % 4) * .21)
        parts.push(streak.translate(dir.x, dir.y, dir.z))
      }
      return safeMergeGeometries(parts)
    }), material)
    sparks.position.copy(position); this.effectsGroup.add(sparks)
    this.transientEffects.push({ group: sparks, born: performance.now(), durationMs: 305, onUpdate: p => {
      sparks.scale.setScalar((.1 + Math.sqrt(p) * 1.54) * size)
      sparks.position.y = position.y - p * p * size * .52
      material.opacity = 1 - p
    } })
  }
  private animate = () => {
    this.raf = requestAnimationFrame(this.animate); const now = performance.now()
    const dt = Math.min(.1, Math.max(.001, (now - this.lastFrame) / 1000))
    this.lastFrame = now
    this.updateCamera()
    this.detailed = 0
    this.units.forEach(record => this.animateUnit(record, now, dt))
    this.dying.forEach(record => this.animateUnit(record, now, dt))
    this.wrecks.update(now)
    this.marks.update(now)
    for (let i = this.scheduled.length - 1; i >= 0; i -= 1) if (this.scheduled[i].at <= now) { const job = this.scheduled[i]; this.scheduled.splice(i, 1); job.run() }
    this.baseModels.forEach(model => {
      this.modelEffects.headquarters(model, now, model.userData.hp / Math.max(1, model.userData.maxHp))
    })
    this.nodeModels.forEach(model => animateNode(model, now))
    this.projectiles.forEach(record => {
      this.flyProjectile(record, now, dt)
      if (record.marker) { const mat = record.marker.material as THREE.MeshBasicMaterial; mat.opacity = .35 + .3 * Math.abs(Math.sin(now * .012)) }
    })
    this.landing.forEach(record => {
      this.flyProjectile(record, now, dt)
      if (record.glide.progress(now) < 1) return
      this.landing.delete(record)
      this.disposeObject(record.group)
      if (record.marker) this.disposeObject(record.marker)
    })
    this.attackEffects.forEach((effect, id) => {
      const age = (now - effect.born) / 100
      const attack = effect.attack
      if (attack.weapon === 'laser') {
        const rawP = age / 2.5
        animateWeapon(effect.group, now, Math.min(1, (1 - rawP) * 1.35))
        if (rawP >= 1) { this.disposeObject(effect.group); this.attackEffects.delete(id) }
        return
      }
      // Strategic strike flight (from the strongest owned node to the enemy HQ).
      const duration = Math.max(1, attack.travelTicks), p = Math.min(1, age / duration)
      const from = world(attack.fromX, attack.fromY, 1), to = world(attack.toX, attack.toY, 1.5)
      const arc = Math.min(20, Math.max(9, from.distanceTo(to) * .42))
      const pos = from.clone().lerp(to, p); pos.y += Math.sin(p * Math.PI) * arc
      const tangent = to.clone().sub(from); tangent.y += Math.cos(p * Math.PI) * Math.PI * arc
      effect.group.position.copy(pos); effect.group.quaternion.setFromUnitVectors(FORWARD, tangent.normalize())
      animateWeapon(effect.group, now)
      this.modelEffects.trail(effect.group, now)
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
    this.battlefield?.update(now)
    this.modelEffects.update(now)
    this.post.render(now)
  }
  private animateUnit(record: UnitRecord, now: number, dt: number) {
    const { object, suspension } = record
    if (!object.visible) return
    const { turret, gauge, modelScale, hullLength, hullWidth } = object.userData
    const { terrain } = this.props
    const position = object.position
    const t = record.glide.progress(now)
    const px = position.x, pz = position.z, previousYaw = record.yaw
    position.x = THREE.MathUtils.lerp(record.from.x, record.target.x, t)
    position.z = THREE.MathUtils.lerp(record.from.z, record.target.z, t)
    const height = (x: number, z: number) => surfaceHeight(terrain, x + HALF, z + HALF)
    // Ledges are vertical in the height model. Ease over them instead of popping.
    position.y += (height(position.x, position.z) - position.y) * (1 - Math.exp(-dt * 16))
    record.yaw = yawOf(lerpAngle(record.fromFacing, record.facing, t))
    const turn = lerpAngle(0, record.yaw - previousYaw, 1)
    const travel = trackTravel(position.x - px, position.z - pz, record.yaw, turn, gauge * modelScale / 2)
    rollTracks(object, travel.left, travel.right)
    const advance = (travel.left + travel.right) / 2
    suspension.step(dt, advance / dt)
    const tilt = groundTilt(height, position.x, position.z, record.yaw, hullLength * modelScale * .42, hullWidth * modelScale * .42)
    const settle = 1 - Math.exp(-dt * 11)
    object.userData.slopePitch = THREE.MathUtils.lerp(object.userData.slopePitch ?? 0, tilt.pitch, settle)
    object.userData.slopeRoll = THREE.MathUtils.lerp(object.userData.slopeRoll ?? 0, tilt.roll, settle)
    object.rotation.set(object.userData.slopePitch + suspension.pitch, record.yaw, object.userData.slopeRoll + suspension.roll)
    turret.rotation.y = yawOf(lerpAngle(record.fromTurret, record.turret, t)) - record.yaw
    const detail = this.closeUp && this.detailed < DETAIL_LIMIT && Math.hypot(position.x - this.target.x, position.z - this.target.z) < DETAIL_RADIUS
    if (detail) this.detailed += 1
    setTankDetail(object, detail)
    this.leaveTracks(record, now, travel.left, travel.right)
    this.modelEffects.tank(object, now, record.hpRatio)
  }
  /** Prints and dust are spaced by distance, so frame rate and match speed do not change their density. */
  private leaveTracks(record: UnitRecord, now: number, left: number, right: number) {
    const { object } = record
    const { gauge, modelScale, hullLength, type } = object.userData
    const moved = Math.max(Math.abs(left), Math.abs(right))
    // Skip snaps after a teleport.
    if (moved < 1e-4 || moved > 3) return
    record.print += moved; record.dust += moved
    const spacing = .46
    const stamp = record.print >= spacing, puff = record.dust >= .72
    if (!stamp && !puff) return
    const kind = Number(this.props.terrain[Math.floor(object.position.z + HALF) * SIZE + Math.floor(object.position.x + HALF)] ?? 0)
    const point = new THREE.Vector3()
    if (stamp) {
      record.print %= spacing
      const width = (type === 'light' ? .235 : type === 'medium' ? .31 : .37) * modelScale
      if (kind !== 4) for (const side of [-1, 1]) {
        point.set(side * gauge / 2, 0, hullLength * .36)
        object.localToWorld(point).y += .014
        this.marks.print(point, object.quaternion, width, spacing * 1.04, now, kind === 2 ? .2 : .42)
      }
    }
    if (puff) {
      record.dust %= .72
      const back = this.velocity.set(0, 0, 1).applyQuaternion(object.quaternion)
      for (const side of [-1, 1]) {
        if (Math.random() < .3) continue
        point.set(side * gauge / 2, .06, hullLength * .46)
        this.modelEffects.dust(object.localToWorld(point), now, DUST[kind] ?? 'sand', type === 'heavy' ? 1.35 : 1, back)
      }
    }
  }
  private flyProjectile(record: ProjectileRecord, now: number, dt: number) {
    const { group, from, target, data } = record
    const velocity = this.velocity.subVectors(target, from)
    // Successive ticks form a polyline along the arc; ease the heading through its corners.
    if (velocity.lengthSq() > 1e-6) group.quaternion.slerp(this.heading.setFromUnitVectors(FORWARD, velocity.normalize()), 1 - Math.exp(-dt * 28))
    group.position.lerpVectors(from, target, record.glide.progress(now))
    animateWeapon(group, now)
    if (data.weapon === 'missile') this.modelEffects.trail(group, now)
  }
  dispose() {
    cancelAnimationFrame(this.raf)
    window.removeEventListener('arena-camera-jump', this.jumpHandler)
    this.scheduled.length = this.transientEffects.length = 0
    this.battlefield?.dispose()
    this.wrecks.clear()
    this.marks.dispose()
    this.modelEffects.dispose()
    this.post.dispose()
    this.disposeObject(this.scene)
    this.scene.environment?.dispose()
    this.scene.environment = null
    this.fogTexture?.dispose()
    this.fogMaterial.dispose()
    Object.values(this.barTextures).forEach(texture => texture?.dispose())
    this.barTextures = {}
    disposeModelAssets()
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }
}
