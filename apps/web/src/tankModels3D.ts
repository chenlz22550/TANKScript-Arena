import * as THREE from 'three'
import { BASE_COLLISION_RADIUS, UNIT_CONFIGS } from '@tankscript/engine'

export type TankTeam = 'red' | 'blue'
export type TankModelType = 'light' | 'medium' | 'heavy'
export type UnitModelType = TankModelType | 'titan'
export type NodeKind = 'safe' | 'expansion' | 'flank' | 'front' | 'core' | string

export const TITAN_DEFAULT_RADIUS = 1.32

/** Matte field camouflage per team; `light` is the small faction lamp, the only emissive accent on a tank. */
const palette: Record<TankTeam, { camo: [string, string, string, string]; stripe: number; light: number }> = {
  red: { camo: ['#7c2a21', '#a33d2c', '#5a1f19', '#b8553a'], stripe: 0xd2533f, light: 0xff6a4a },
  blue: { camo: ['#34556f', '#4b6f8f', '#243a4e', '#6a8ba6'], stripe: 0x5a9fcf, light: 0x6cc4ff },
}

const GUNMETAL = 0x3c3f42, TRACK = 0x1d1b19, WHEEL = 0x4a4d50, CONCRETE = 0x8f877a, CONCRETE_DARK = 0x5e584f, STEEL = 0x6f7275

// Shared canvas textures (materials are per model so the scene can dispose them; textures are cached here).
const textureCache = new Map<string, THREE.CanvasTexture>()
function cachedTexture(key: string, draw: (ctx: CanvasRenderingContext2D, size: number) => void, size = 128): THREE.CanvasTexture {
  const hit = textureCache.get(key)
  if (hit) return hit
  const canvas = document.createElement('canvas'); canvas.width = size; canvas.height = size
  draw(canvas.getContext('2d')!, size)
  const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping; texture.anisotropy = 4
  textureCache.set(key, texture)
  return texture
}
/** Releases the shared model textures (called when the 3D scene is disposed). */
export function disposeModelTextures() { textureCache.forEach(texture => texture.dispose()); textureCache.clear() }

function seeded(seed: number) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296 } }

function camoTexture(team: TankTeam) {
  return cachedTexture(`camo-${team}`, (ctx, size) => {
    const [a, b, c, d] = palette[team].camo
    ctx.fillStyle = a; ctx.fillRect(0, 0, size, size)
    const rnd = seeded(team === 'red' ? 17 : 29)
    for (const [color, count, scale] of [[b, 16, 22], [c, 14, 18], [d, 8, 11]] as const) {
      ctx.fillStyle = color
      for (let i = 0; i < count; i += 1) {
        const x = rnd() * size, y = rnd() * size, r = scale * (.5 + rnd())
        ctx.beginPath()
        for (let k = 0; k < 9; k += 1) { const ang = k / 9 * Math.PI * 2, rr = r * (.55 + rnd() * .6); const px = x + Math.cos(ang) * rr, py = y + Math.sin(ang) * rr * .7; if (k) ctx.lineTo(px, py); else ctx.moveTo(px, py) }
        ctx.closePath(); ctx.fill()
      }
    }
    // Dust and wear.
    const img = ctx.getImageData(0, 0, size, size)
    for (let i = 0; i < img.data.length; i += 4) { const n = (rnd() - .5) * 22; img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n }
    ctx.putImageData(img, 0, 0)
  })
}

function concreteTexture() {
  return cachedTexture('concrete', (ctx, size) => {
    ctx.fillStyle = '#8f877a'; ctx.fillRect(0, 0, size, size)
    const rnd = seeded(5)
    const img = ctx.getImageData(0, 0, size, size)
    for (let i = 0; i < img.data.length; i += 4) { const n = (rnd() - .5) * 26; img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n * .9 }
    ctx.putImageData(img, 0, 0)
    ctx.strokeStyle = 'rgba(40,34,28,.45)'; ctx.lineWidth = 1.5
    for (let i = 0; i <= 4; i += 1) { ctx.beginPath(); ctx.moveTo(0, i * size / 4); ctx.lineTo(size, i * size / 4); ctx.stroke(); ctx.beginPath(); ctx.moveTo(i * size / 4, 0); ctx.lineTo(i * size / 4, size); ctx.stroke() }
    ctx.fillStyle = 'rgba(60,48,36,.22)'
    for (let i = 0; i < 10; i += 1) { ctx.beginPath(); ctx.arc(rnd() * size, rnd() * size, 3 + rnd() * 10, 0, Math.PI * 2); ctx.fill() }
  })
}

function helipadTexture() {
  return cachedTexture('helipad', (ctx, size) => {
    ctx.fillStyle = '#3b3a37'; ctx.fillRect(0, 0, size, size)
    ctx.strokeStyle = '#e6a83a'; ctx.lineWidth = size * .05; ctx.beginPath(); ctx.arc(size / 2, size / 2, size * .4, 0, Math.PI * 2); ctx.stroke()
    ctx.fillStyle = '#efe4cf'; const w = size * .1, h = size * .42, cx = size / 2, cy = size / 2
    ctx.fillRect(cx - size * .17, cy - h / 2, w, h); ctx.fillRect(cx + size * .07, cy - h / 2, w, h); ctx.fillRect(cx - size * .17, cy - w / 2, size * .34, w)
  })
}

interface Mats { camo: THREE.MeshStandardMaterial; dark: THREE.MeshStandardMaterial; gun: THREE.MeshStandardMaterial; wheel: THREE.MeshStandardMaterial; stripe: THREE.MeshStandardMaterial; lamp: THREE.MeshStandardMaterial }
function tankMaterials(team: TankTeam): Mats {
  const p = palette[team]
  return {
    camo: new THREE.MeshStandardMaterial({ color: 0xffffff, map: camoTexture(team), metalness: .38, roughness: .72 }),
    dark: new THREE.MeshStandardMaterial({ color: TRACK, metalness: .3, roughness: .9 }),
    gun: new THREE.MeshStandardMaterial({ color: GUNMETAL, metalness: .78, roughness: .38 }),
    wheel: new THREE.MeshStandardMaterial({ color: WHEEL, metalness: .7, roughness: .45 }),
    stripe: new THREE.MeshStandardMaterial({ color: p.stripe, metalness: .3, roughness: .6 }),
    lamp: new THREE.MeshStandardMaterial({ color: p.light, emissive: p.light, emissiveIntensity: 1.3, roughness: .3 }),
  }
}
function mesh(geometry: THREE.BufferGeometry, mat: THREE.Material, y = 0) { const m = new THREE.Mesh(geometry, mat); m.position.y = y; m.castShadow = true; m.receiveShadow = true; return m }

/**
 * Conservative horizontal footprint radius of a model in its local frame (box corners in XZ). The turret rotates
 * around the origin, so a barrel tip never reaches further than this in any heading.
 */
export function footprintRadius(object: THREE.Object3D, round = false): number {
  object.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(object)
  const hx = Math.max(Math.abs(box.min.x), Math.abs(box.max.x)), hz = Math.max(Math.abs(box.min.z), Math.abs(box.max.z))
  // Round models (HQ plinth) are bounded by their largest half-extent; boxy tanks by the box corner.
  return round ? Math.max(hx, hz) : Math.hypot(hx, hz)
}

/** Scales a model uniformly so its footprint fits inside `radius` (with a small gap so touching tanks never interpenetrate). */
function fitFootprint(group: THREE.Group, radius: number, margin = .96, round = false) {
  group.scale.setScalar(1)
  const native = footprintRadius(group, round)
  const scale = native > 0 ? radius * margin / native : 1
  group.scale.setScalar(scale)
  group.userData.footprintRadius = native * scale
  group.userData.modelScale = scale
}

// Native proportions (before fitting): narrow tracks run along the length (z); forward is -z.
const DIMS: Record<TankModelType, { trackW: number; trackL: number; hullW: number; hullH: number; turretR: number; barrelL: number }> = {
  light: { trackW: .34, trackL: 1.75, hullW: .86, hullH: .4, turretR: .34, barrelL: .62 },
  medium: { trackW: .4, trackL: 2.05, hullW: 1.02, hullH: .46, turretR: .44, barrelL: .82 },
  heavy: { trackW: .44, trackL: 2.4, hullW: 1.22, hullH: .54, turretR: .5, barrelL: .4 },
}

export function createTankModel(type: TankModelType, team: TankTeam): THREE.Group {
  const group = new THREE.Group(); group.name = `${team}-${type}-tank`; const mats = tankMaterials(team); const d = DIMS[type]
  const trackOffset = d.hullW / 2 + d.trackW / 2
  for (const side of [-1, 1]) {
    // Track run with front / rear sprockets, gunmetal road wheels and a side skirt in the hull colour.
    const t = mesh(new THREE.BoxGeometry(d.trackW, .34, d.trackL - .14), mats.dark, .2); t.position.x = side * trackOffset; group.add(t)
    for (const end of [-1, 1]) { const sprocket = mesh(new THREE.CylinderGeometry(.17, .17, d.trackW, 12), mats.dark, .2); sprocket.rotation.z = Math.PI / 2; sprocket.position.set(side * trackOffset, .2, end * (d.trackL / 2 - .17)); group.add(sprocket) }
    const wheels = type === 'light' ? 4 : type === 'medium' ? 5 : 6
    for (let i = 0; i < wheels; i += 1) {
      const wheel = mesh(new THREE.CylinderGeometry(.13, .13, d.trackW + .03, 12), mats.wheel, .17); wheel.rotation.z = Math.PI / 2
      wheel.position.set(side * trackOffset, .17, -d.trackL / 2 + .32 + i * (d.trackL - .64) / Math.max(1, wheels - 1)); group.add(wheel)
    }
    const skirt = mesh(new THREE.BoxGeometry(.05, .16, d.trackL * .82), mats.camo, .36); skirt.position.x = side * (trackOffset + d.trackW / 2 - .02); group.add(skirt)
  }
  const hullY = .3 + d.hullH / 2
  const hull = mesh(new THREE.BoxGeometry(d.hullW, d.hullH, d.trackL * .88), mats.camo, hullY); hull.name = 'chassis'; group.add(hull)
  // Sloped glacis and engine deck.
  const glacis = mesh(new THREE.BoxGeometry(d.hullW * .98, d.hullH * .55, .42), mats.camo, hullY + d.hullH * .08); glacis.rotation.x = -.62; glacis.position.z = -d.trackL * .4; group.add(glacis)
  const deck = mesh(new THREE.BoxGeometry(d.hullW * .7, .06, d.trackL * .26), mats.dark, .3 + d.hullH + .03); deck.position.z = d.trackL * .3; group.add(deck)
  for (const side of [-1, 1]) { const exhaust = mesh(new THREE.CylinderGeometry(.05, .05, .14, 8), mats.gun, .3 + d.hullH * .7); exhaust.rotation.x = Math.PI / 2; exhaust.position.set(side * d.hullW * .3, .3 + d.hullH * .7, d.trackL * .42); group.add(exhaust) }
  const turret = new THREE.Group(); turret.name = 'turret'; turret.position.y = .3 + d.hullH + .17; group.add(turret)
  if (type === 'heavy') {
    // Missile carrier: boxy launcher with a 2×3 tube block and a sensor mast.
    turret.add(mesh(new THREE.BoxGeometry(d.turretR * 1.9, .34, d.turretR * 1.7), mats.camo))
    const launcher = mesh(new THREE.BoxGeometry(d.turretR * 1.6, .34, d.barrelL * 2), mats.camo, .3); launcher.position.z = -.05; launcher.rotation.x = .12; turret.add(launcher)
    for (let i = -1; i <= 1; i += 1) for (let j = 0; j < 2; j += 1) { const tube = mesh(new THREE.CylinderGeometry(.08, .08, .04, 10), mats.dark, .23 + j * .15); tube.rotation.x = Math.PI / 2 + .12; tube.position.set(i * .24, .23 + j * .15, -.05 - d.barrelL - .02); turret.add(tube) }
    const mast = mesh(new THREE.CylinderGeometry(.02, .02, .55, 6), mats.gun, .45); mast.position.set(.36, .45, .25); turret.add(mast)
    const lamp = mesh(new THREE.SphereGeometry(.045, 8, 6), mats.lamp, .74); lamp.position.set(.36, .74, .25); turret.add(lamp)
    for (const side of [-1, 1]) { const stripe = mesh(new THREE.BoxGeometry(.02, .08, d.turretR * 1.2), mats.stripe, .05); stripe.position.x = side * d.turretR * .96; turret.add(stripe) }
  } else {
    const shell = mesh(new THREE.CylinderGeometry(d.turretR * .82, d.turretR, .32, 8), mats.camo); shell.rotation.y = Math.PI / 8; turret.add(shell)
    const bustle = mesh(new THREE.BoxGeometry(d.turretR * 1.1, .24, d.turretR * .7), mats.camo, -.02); bustle.position.z = d.turretR * .85; turret.add(bustle)
    const mantlet = mesh(new THREE.BoxGeometry(d.turretR * .7, .2, .16), mats.gun, .02); mantlet.position.z = -d.turretR * .82; turret.add(mantlet)
    const barrels = type === 'light' ? [-.1, .1] : [0]
    barrels.forEach(offset => {
      const barrel = mesh(new THREE.CylinderGeometry(type === 'light' ? .04 : .06, type === 'light' ? .05 : .075, d.barrelL, 12), mats.gun, .03)
      barrel.rotation.x = Math.PI / 2; barrel.position.set(offset, 0, -d.turretR * .8 - d.barrelL / 2); turret.add(barrel)
      const muzzle = mesh(new THREE.CylinderGeometry(type === 'light' ? .055 : .085, type === 'light' ? .055 : .085, .1, 12), mats.gun, .03)
      muzzle.rotation.x = Math.PI / 2; muzzle.position.set(offset, 0, -d.turretR * .8 - d.barrelL + .05); turret.add(muzzle)
    })
    const hatch = mesh(new THREE.CylinderGeometry(d.turretR * .3, d.turretR * .3, .06, 10), mats.gun, .18); hatch.position.set(.08, .18, .05); turret.add(hatch)
    const lamp = mesh(new THREE.SphereGeometry(.04, 8, 6), mats.lamp, .23); lamp.position.set(-d.turretR * .45, .2, .12); turret.add(lamp)
    for (const side of [-1, 1]) { const stripe = mesh(new THREE.BoxGeometry(.02, .07, d.turretR * .9), mats.stripe, .02); stripe.position.x = side * d.turretR * .93; turret.add(stripe) }
    if (type === 'light') { const sensor = mesh(new THREE.TorusGeometry(.14, .025, 8, 18), mats.gun, .32); sensor.rotation.x = Math.PI / 2; sensor.position.z = .1; turret.add(sensor) }
  }
  // The visual footprint never exceeds the engine's collision radius: touching tanks leave a hairline gap.
  fitFootprint(group, UNIT_CONFIGS[type].radius)
  group.userData = { ...group.userData, type, team, turret, accentColor: palette[team].light, collisionRadius: UNIT_CONFIGS[type].radius }
  return group
}

function hazardTexture() {
  return cachedTexture('hazard', (ctx, size) => {
    ctx.fillStyle = '#d49a2a'; ctx.fillRect(0, 0, size, size)
    ctx.fillStyle = '#1e1c1a'
    const step = size / 4
    for (let i = -size; i < size * 2; i += step) {
      ctx.beginPath()
      ctx.moveTo(i, 0); ctx.lineTo(i + step * .48, 0)
      ctx.lineTo(i + step * .48 - size, size); ctx.lineTo(i - size, size)
      ctx.closePath(); ctx.fill()
    }
    const rnd = seeded(91), img = ctx.getImageData(0, 0, size, size)
    for (let i = 0; i < img.data.length; i += 4) { const n = (rnd() - .5) * 18; img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n }
    ctx.putImageData(img, 0, 0)
  })
}

export interface TitanRig {
  turret: THREE.Group
  pelvis: THREE.Group
  leftLeg: THREE.Group
  rightLeg: THREE.Group
  leftKnee: THREE.Group
  rightKnee: THREE.Group
  leftFoot: THREE.Group
  rightFoot: THREE.Group
  leftArm: THREE.Group
  rightArm: THREE.Group
  rightWeapon: THREE.Group
  railgun: THREE.Group
  head: THREE.Group
  coreGlow: THREE.MeshStandardMaterial
  thrusterGlow: THREE.MeshStandardMaterial
}

/**
 * Heavy bipedal Titan mech (forward = -z, up = +y).
 * Shares the field-camo / gunmetal military aesthetic of the tanks while towering over them:
 * articulated reverse-braced hydraulic legs, armored waist turret, glowing visor & chest reactor,
 * shoulder 6-tube missile pod + electromagnetic railgun, twin-barrel autocannon right arm and
 * siege shield + heavy cannon left arm.
 */
export function createTitanModel(team: TankTeam, collisionRadius = TITAN_DEFAULT_RADIUS): THREE.Group {
  const group = new THREE.Group(); group.name = `${team}-titan-mech`
  const mats = tankMaterials(team)
  const p = palette[team]
  const armorDark = new THREE.MeshStandardMaterial({ color: 0x2a2d30, metalness: .55, roughness: .52 })
  const pistonMat = new THREE.MeshStandardMaterial({ color: 0xaab2b8, metalness: .88, roughness: .24 })
  const hazardMat = new THREE.MeshStandardMaterial({ color: 0xffffff, map: hazardTexture(), metalness: .25, roughness: .65 })
  const coreGlow = new THREE.MeshStandardMaterial({ color: p.light, emissive: p.light, emissiveIntensity: 2.1, roughness: .18, metalness: .1 })
  const thrusterGlow = new THREE.MeshStandardMaterial({ color: team === 'red' ? 0xff944d : 0x7ae2ff, emissive: team === 'red' ? 0xff5a22 : 0x2db8ff, emissiveIntensity: 1.5, roughness: .25 })

  const addBox = (parent: THREE.Object3D, w: number, h: number, d: number, mat: THREE.Material, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
    const m = mesh(new THREE.BoxGeometry(w, h, d), mat, y)
    m.position.set(x, y, z); m.rotation.set(rx, ry, rz); parent.add(m); return m
  }
  const addCyl = (parent: THREE.Object3D, rt: number, rb: number, h: number, seg: number, mat: THREE.Material, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
    const m = mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat, y)
    m.position.set(x, y, z); m.rotation.set(rx, ry, rz); parent.add(m); return m
  }

  // ---- Lower body: articulated hydraulic legs + heavy pelvis (ground = y 0, hip pivot = y 1.32) ----
  const pelvis = new THREE.Group(); pelvis.name = 'pelvis'; pelvis.position.y = 1.32; group.add(pelvis)
  addBox(pelvis, .58, .32, .56, armorDark, 0, .02, 0)
  addBox(pelvis, .36, .38, .22, mats.camo, 0, -.02, -.28, -.16)
  addBox(pelvis, .10, .28, .04, mats.stripe, 0, -.02, -.40, -.16)
  addBox(pelvis, .48, .12, .12, hazardMat, 0, .14, -.26, -.25)
  addCyl(pelvis, .13, .13, .92, 12, mats.gun, 0, 0, .02, 0, 0, Math.PI / 2)
  // Front & side armored skirts.
  for (const side of [-1, 1]) {
    addBox(pelvis, .10, .30, .44, mats.camo, side * .45, .04, -.02, 0, 0, -side * .18)
    addBox(pelvis, .03, .22, .32, mats.stripe, side * .51, .04, -.02, 0, 0, -side * .18)
    addBox(pelvis, .20, .22, .08, mats.camo, side * .24, -.06, -.31, -.18, side * .15, 0)
  }
  addBox(pelvis, .54, .26, .16, mats.camo, 0, .03, .30, .16)
  // Waist turret ring.
  addCyl(pelvis, .38, .42, .16, 12, mats.gun, 0, .23, 0)
  addCyl(pelvis, .30, .30, .12, 12, armorDark, 0, .30, 0)

  const buildLeg = (side: -1 | 1) => {
    const leg = new THREE.Group(); leg.name = side < 0 ? 'leftLeg' : 'rightLeg'; leg.position.set(side * .44, 1.32, .02); leg.rotation.set(-.10, -side * .10, side * .05); group.add(leg)
    // Hip drum & heavy armored thigh.
    addCyl(leg, .15, .15, .20, 12, armorDark, 0, 0, 0, 0, 0, Math.PI / 2)
    addBox(leg, .34, .56, .40, mats.camo, 0, -.30, -.04, .14)
    addBox(leg, .24, .50, .24, armorDark, -side * .04, -.30, .06, .14)
    // Outer thigh reactive armor block + faction stripe.
    addBox(leg, .10, .44, .32, mats.camo, side * .20, -.29, -.03, .14, 0, -side * .06)
    addBox(leg, .025, .34, .09, mats.stripe, side * .255, -.29, -.06, .14)
    // Rear hydraulic piston on thigh.
    addCyl(leg, .048, .048, .44, 8, pistonMat, 0, -.28, .20, .22)

    // Knee pivot (slight combat crouch for heroic mech silhouette).
    const knee = new THREE.Group(); knee.name = side < 0 ? 'leftKnee' : 'rightKnee'; knee.position.set(0, -.58, -.08); knee.rotation.x = .16; leg.add(knee)
    addCyl(knee, .145, .145, .39, 12, mats.gun, 0, 0, 0, 0, 0, Math.PI / 2)
    addCyl(knee, .09, .09, .43, 10, pistonMat, 0, 0, 0, 0, 0, Math.PI / 2)
    // Protruding angled armored knee guard.
    addBox(knee, .32, .30, .16, mats.camo, 0, .03, -.19, -.22)
    addBox(knee, .24, .13, .11, armorDark, 0, .17, -.16, -.48)
    addBox(knee, .28, .065, .045, hazardMat, 0, -.09, -.25, -.22)

    // Heavy greave / shin (flared lower leg silhouette).
    addBox(knee, .22, .58, .25, armorDark, 0, -.31, .08, -.14)
    addBox(knee, .38, .54, .30, mats.camo, 0, -.34, -.02, -.10)
    addBox(knee, .42, .20, .35, mats.camo, 0, -.52, -.02, -.05)
    addBox(knee, .09, .46, .24, mats.camo, side * .22, -.36, .01, -.10, 0, -side * .10)
    addBox(knee, .025, .36, .09, mats.stripe, side * .27, -.36, -.02, -.10)
    // Twin exposed hydraulic shocks behind the calf.
    for (const dx of [-.085, .085]) {
      addCyl(knee, .044, .044, .26, 8, mats.gun, dx, -.18, .21, -.22)
      addCyl(knee, .028, .028, .35, 8, pistonMat, dx, -.40, .26, -.22)
    }

    // Ankle & wide split-toe mechanical foot (compensates stance pitch so sole sits flush on y = 0).
    const foot = new THREE.Group(); foot.name = side < 0 ? 'leftFoot' : 'rightFoot'; foot.position.set(0, -.64, .08); foot.rotation.set(-.06, 0, -side * .05); knee.add(foot)
    addCyl(foot, .115, .115, .32, 10, mats.gun, 0, .03, 0, 0, 0, Math.PI / 2)
    addBox(foot, .44, .11, .46, armorDark, 0, -.05, -.02)
    addBox(foot, .40, .08, .38, mats.camo, 0, .01, -.04)
    // Two splayed front armored toes + rear recoil heel spur.
    for (const toe of [-1, 1]) {
      const tx = toe * .145
      addBox(foot, .17, .11, .32, mats.dark, tx, -.05, -.30, 0, -toe * .15)
      addBox(foot, .15, .10, .26, mats.camo, tx, -.01, -.28, .22, -toe * .15)
    }
    addBox(foot, .28, .11, .26, mats.dark, 0, -.05, .28)
    addBox(foot, .24, .09, .20, mats.gun, 0, .00, .25, -.24)
    return { leg, knee, foot }
  }
  const left = buildLeg(-1), right = buildLeg(1)

  // ---- Upper body turret group (rotates independently with turretAngle) ----
  const turret = new THREE.Group(); turret.name = 'turret'; turret.position.y = 1.66; group.add(turret)
  // Armored torso core (heroic broad-shouldered V-taper).
  addBox(turret, .68, .22, .56, armorDark, 0, .10, .02)
  for (const side of [-1, 1]) addCyl(turret, .055, .055, .24, 8, pistonMat, side * .32, .12, -.16, -.15, 0, side * .18)
  addBox(turret, 1.08, .62, .76, mats.camo, 0, .50, .02)
  addBox(turret, 1.22, .22, .74, mats.camo, 0, .82, .04)
  // Sloped front glacis chest armor + side cooling vents.
  addBox(turret, .88, .44, .26, mats.camo, 0, .54, -.36, -.26)
  addBox(turret, .98, .16, .22, mats.camo, 0, .76, -.30, -.42)
  addBox(turret, .64, .18, .22, armorDark, 0, .24, -.30, .24)
  for (const side of [-1, 1]) {
    addBox(turret, .16, .24, .08, armorDark, side * .33, .54, -.47, -.26)
    addBox(turret, .19, .055, .045, mats.stripe, side * .33, .69, -.44, -.26)
    addBox(turret, .04, .28, .48, mats.stripe, side * .55, .54, -.02)
  }
  // Glowing chest reactor / optical core framed by heavy hex steel bezel.
  addCyl(turret, .21, .24, .10, 6, mats.gun, 0, .53, -.46, Math.PI / 2 - .26)
  addCyl(turret, .15, .17, .11, 6, armorDark, 0, .53, -.48, Math.PI / 2 - .26)
  addCyl(turret, .105, .105, .13, 6, coreGlow, 0, .53, -.49, Math.PI / 2 - .26)
  // High armored collar framing the head.
  addBox(turret, .60, .18, .10, mats.camo, 0, .96, .26, .18)
  for (const side of [-1, 1]) addBox(turret, .10, .20, .38, mats.camo, side * .32, .95, .03, 0, 0, -side * .20)

  // Tactical armored head with fierce angled visor, chin guard & dual comm antennas.
  const head = new THREE.Group(); head.name = 'head'; head.position.set(0, 1.01, -.05); turret.add(head)
  addCyl(head, .14, .16, .14, 10, armorDark, 0, -.03, 0)
  addBox(head, .40, .25, .46, mats.camo, 0, .13, .02)
  addBox(head, .26, .11, .44, mats.camo, 0, .27, .05, .16)
  addBox(head, .10, .12, .48, armorDark, 0, .30, .03, .16) // central crest ridge
  addBox(head, .38, .08, .16, armorDark, 0, .21, -.20, .22) // aggressive brow hood
  addBox(head, .28, .07, .12, mats.gun, 0, .03, -.21, -.22) // armored chin guard
  // Glowing visor slit + inner optic bar.
  addBox(head, .36, .09, .08, armorDark, 0, .13, -.20)
  addBox(head, .32, .065, .06, coreGlow, 0, .13, -.22)
  for (const side of [-1, 1]) {
    addBox(head, .085, .19, .30, armorDark, side * .22, .12, .02)
    addBox(head, .025, .09, .19, mats.stripe, side * .268, .12, -.02)
  }
  // Asymmetric radar & comm masts on head.
  addCyl(head, .016, .022, .44, 6, mats.gun, .23, .36, .12, -.15)
  const headLamp = mesh(new THREE.SphereGeometry(.038, 8, 6), coreGlow, .58); headLamp.position.set(.23, .58, .09); head.add(headLamp)
  addCyl(head, .014, .018, .26, 6, mats.gun, -.23, .27, .10, -.12)

  // Fusion reactor backpack with angled radiator fins & twin thrusters.
  const pack = new THREE.Group(); pack.name = 'backpack'; pack.position.set(0, .54, .54); turret.add(pack)
  addBox(pack, .74, .66, .34, mats.camo, 0, 0, 0)
  addBox(pack, .52, .50, .12, armorDark, 0, .02, .18)
  addBox(pack, .18, .36, .06, coreGlow, 0, .04, .23)
  for (const side of [-1, 1]) {
    // Angled cooling vents + glowing heat-sink slit.
    const fin = new THREE.Group(); fin.position.set(side * .38, .14, .08); fin.rotation.set(.12, side * .35, -side * .28); pack.add(fin)
    addBox(fin, .16, .52, .22, armorDark, 0, 0, 0)
    for (let k = -1; k <= 1; k += 1) addBox(fin, .18, .05, .24, mats.gun, 0, k * .14, .01)
    addBox(fin, .04, .38, .06, coreGlow, side * .07, 0, .09)
    // Lower vectored exhaust thruster bells.
    addCyl(pack, .10, .15, .24, 10, mats.gun, side * .21, -.36, .08, .32)
    addCyl(pack, .07, .11, .06, 10, thrusterGlow, side * .21, -.45, .11, .32)
  }
  // Tall tactical datalink antenna on rear shoulder.
  addCyl(pack, .02, .03, .62, 6, mats.gun, -.28, .58, .02, -.1)
  addBox(pack, .16, .10, .05, mats.stripe, -.28, .82, -.01, -.1)

  // ---- Massive layered shoulder pauldrons ----
  for (const side of [-1, 1]) {
    const pad = new THREE.Group(); pad.position.set(side * .76, .76, 0); turret.add(pad)
    addBox(pad, .36, .34, .66, mats.camo, 0, 0, 0, 0, 0, -side * .22)
    addBox(pad, .26, .16, .56, armorDark, side * .06, .18, 0, 0, 0, -side * .28)
    addBox(pad, .04, .18, .54, mats.stripe, side * .18, -.02, 0, 0, 0, -side * .22)
    addBox(pad, .24, .07, .48, hazardMat, side * .04, -.16, 0, 0, 0, -side * .22)
    addCyl(pad, .12, .12, .22, 10, mats.gun, -side * .16, -.08, 0, 0, 0, Math.PI / 2)
  }

  // ---- Left shoulder top mount: 6-tube tactical missile pod ----
  const pod = new THREE.Group(); pod.name = 'missilePod'; pod.position.set(-.60, 1.12, .06); pod.rotation.x = .14; turret.add(pod)
  addBox(pod, .09, .24, .14, mats.gun, .06, -.16, .04)
  addBox(pod, .48, .32, .56, mats.camo, 0, 0, 0)
  addBox(pod, .42, .06, .48, armorDark, 0, .17, 0)
  addBox(pod, .03, .14, .44, mats.stripe, -.25, 0, 0)
  for (let i = -1; i <= 1; i += 1) for (let j = 0; j < 2; j += 1) {
    addCyl(pod, .055, .055, .06, 10, mats.dark, i * .135, -.065 + j * .135, -.29, Math.PI / 2)
    addCyl(pod, .026, .026, .03, 8, coreGlow, i * .135, -.065 + j * .135, -.30, Math.PI / 2)
  }

  // ---- Right shoulder top mount: heavy electromagnetic railgun ----
  const railgun = new THREE.Group(); railgun.name = 'railgun'; railgun.position.set(.60, 1.10, -.12); turret.add(railgun)
  addBox(railgun, .10, .24, .16, mats.gun, -.06, -.16, .18)
  addBox(railgun, .30, .26, .52, mats.camo, 0, 0, .20)
  addBox(railgun, .24, .18, .22, armorDark, 0, .02, .48)
  // Twin parallel rails with glowing accelerator core between them.
  addBox(railgun, .14, .06, .92, mats.gun, 0, .085, -.34)
  addBox(railgun, .14, .06, .92, mats.gun, 0, -.085, -.34)
  addBox(railgun, .07, .05, .86, coreGlow, 0, 0, -.32)
  for (const rz of [-.12, -.42, -.68]) addBox(railgun, .19, .22, .06, pistonMat, 0, 0, rz)

  // ---- Right arm: heavy twin-barrel rotary autocannon ----
  const rightArm = new THREE.Group(); rightArm.name = 'rightArm'; rightArm.position.set(.82, .60, -.02); rightArm.rotation.set(.08, -.06, -.08); turret.add(rightArm)
  addBox(rightArm, .24, .38, .28, armorDark, 0, -.18, 0)
  addBox(rightArm, .28, .28, .32, mats.camo, .02, -.16, 0)
  addCyl(rightArm, .11, .11, .28, 10, mats.gun, 0, -.38, -.02, 0, 0, Math.PI / 2)
  const rightWeapon = new THREE.Group(); rightWeapon.name = 'rightWeapon'; rightWeapon.position.set(.02, -.38, -.16); rightArm.add(rightWeapon)
  addBox(rightWeapon, .30, .28, .54, mats.camo, 0, 0, -.18)
  addBox(rightWeapon, .14, .22, .34, armorDark, .20, -.02, -.10) // side ammo drum
  addBox(rightWeapon, .03, .12, .26, hazardMat, .275, -.02, -.10)
  for (const ox of [-.075, .075]) {
    addCyl(rightWeapon, .048, .056, .66, 12, mats.gun, ox, .02, -.72, Math.PI / 2)
    addCyl(rightWeapon, .066, .066, .12, 10, pistonMat, ox, .02, -.98, Math.PI / 2)
  }
  addBox(rightWeapon, .26, .16, .10, armorDark, 0, .02, -.66) // barrel clamp

  // ---- Left arm: heavy siege tower shield + heavy assault cannon ----
  const leftArm = new THREE.Group(); leftArm.name = 'leftArm'; leftArm.position.set(-.82, .60, -.02); leftArm.rotation.set(.10, .14, .08); turret.add(leftArm)
  addBox(leftArm, .24, .38, .28, armorDark, 0, -.18, 0)
  addBox(leftArm, .28, .28, .32, mats.camo, -.02, -.16, 0)
  addCyl(leftArm, .11, .11, .28, 10, mats.gun, 0, -.38, -.02, 0, 0, Math.PI / 2)
  // Under-arm heavy assault cannon.
  addBox(leftArm, .26, .24, .48, armorDark, -.02, -.38, -.30)
  addCyl(leftArm, .072, .085, .56, 12, mats.gun, -.02, -.38, -.74, Math.PI / 2)
  addCyl(leftArm, .095, .095, .10, 12, pistonMat, -.02, -.38, -.96, Math.PI / 2)
  addCyl(leftArm, .088, .088, .05, 12, coreGlow, -.02, -.38, -.68, Math.PI / 2)
  // Heavy angled siege tower shield mounted on outer forearm.
  const shield = new THREE.Group(); shield.name = 'siegeShield'; shield.position.set(-.22, -.34, -.40); shield.rotation.set(.05, -.38, .06); leftArm.add(shield)
  addBox(shield, .12, .92, .62, mats.camo, 0, 0, 0)
  addBox(shield, .10, .24, .52, mats.camo, .02, .48, 0, 0, 0, .28)
  addBox(shield, .10, .22, .52, mats.camo, .02, -.48, 0, 0, 0, -.28)
  // Reactive armor plates & faction markings on outer face of shield.
  for (const sy of [-.24, .02, .28]) addBox(shield, .05, .20, .50, armorDark, -.07, sy, 0)
  addBox(shield, .03, .14, .54, mats.stripe, -.095, .02, 0)
  addBox(shield, .03, .10, .48, hazardMat, -.085, -.38, 0)
  addBox(shield, .04, .06, .34, coreGlow, -.09, .24, -.04) // optical slit

  // Ground the model cleanly so even with combat-crouch legs its soles rest exactly on y = 0.
  group.updateMatrixWorld(true)
  const minY = new THREE.Box3().setFromObject(group).min.y
  if (Math.abs(minY) > 1e-4) {
    pelvis.position.y -= minY
    left.leg.position.y -= minY
    right.leg.position.y -= minY
    turret.position.y -= minY
  }
  const basePelvisY = pelvis.position.y
  const baseTurretY = turret.position.y

  fitFootprint(group, collisionRadius)
  const rig: TitanRig = {
    turret, pelvis, leftLeg: left.leg, rightLeg: right.leg, leftKnee: left.knee, rightKnee: right.knee,
    leftFoot: left.foot, rightFoot: right.foot, leftArm, rightArm, rightWeapon, railgun, head, coreGlow, thrusterGlow,
  }
  group.userData = {
    ...group.userData,
    type: 'titan',
    team,
    turret,
    titanRig: rig,
    basePelvisY,
    baseTurretY,
    accentColor: p.light,
    collisionRadius,
  }
  return group
}

/**
 * Updates bipedal walk cycle, idle reactor breathing and weapon recoil for a Titan mech.
 * Keeps feet grounded (no floating) and gives each stride heavy mechanical weight.
 */
export function animateTitanModel(model: THREE.Group, timeSec: number, moving: boolean, recoil = 0) {
  const rig = model.userData.titanRig as TitanRig | undefined
  if (!rig) return
  const basePelvisY = Number(model.userData.basePelvisY ?? 1.32)
  const baseTurretY = Number(model.userData.baseTurretY ?? 1.66)
  const pulse = 1.75 + .55 * Math.sin(timeSec * 3.2)
  rig.coreGlow.emissiveIntensity = pulse + recoil * 1.4
  rig.thrusterGlow.emissiveIntensity = (moving ? 1.85 : 1.05) + .35 * Math.sin(timeSec * 7.5)

  if (moving) {
    const phase = timeSec * 4.4
    const s = Math.sin(phase)
    const c = Math.cos(phase)
    const swing = .34
    rig.leftLeg.rotation.x = -.08 + s * swing
    rig.rightLeg.rotation.x = -.08 - s * swing
    rig.leftKnee.rotation.x = .14 + Math.max(0, -c) * .42
    rig.rightKnee.rotation.x = .14 + Math.max(0, c) * .42
    rig.leftFoot.rotation.x = -(rig.leftLeg.rotation.x + rig.leftKnee.rotation.x) * .78
    rig.rightFoot.rotation.x = -(rig.rightLeg.rotation.x + rig.rightKnee.rotation.x) * .78
    // Heavy stomp bob & subtle torso counter-sway.
    const stomp = Math.abs(s)
    rig.pelvis.position.y = basePelvisY - stomp * .065
    rig.pelvis.rotation.z = s * .045
    rig.turret.position.y = baseTurretY - stomp * .075
    rig.turret.rotation.z = -s * .055
    rig.leftArm.rotation.x = .10 - s * .14
    rig.rightArm.rotation.x = .08 + s * .14
  } else {
    const breath = Math.sin(timeSec * 2.1)
    rig.leftLeg.rotation.x = -.10; rig.rightLeg.rotation.x = -.10
    rig.leftKnee.rotation.x = .16; rig.rightKnee.rotation.x = .16
    rig.leftFoot.rotation.x = -.06; rig.rightFoot.rotation.x = -.06
    rig.pelvis.position.y = basePelvisY + breath * .012
    rig.pelvis.rotation.z *= .85
    rig.turret.position.y = baseTurretY + breath * .022
    rig.turret.rotation.z *= .85
    rig.leftArm.rotation.x = .10 + breath * .025
    rig.rightArm.rotation.x = .08 - breath * .025
  }

  // Recoil kicks the right autocannon and shoulder railgun back cleanly.
  rig.rightWeapon.position.z = -.16 + recoil * .22
  rig.railgun.position.z = -.12 + recoil * .18
}

function concreteMat(color = CONCRETE) { return new THREE.MeshStandardMaterial({ color, map: concreteTexture(), metalness: .08, roughness: .88 }) }

/** HQ command fortress: octagonal concrete bastion, armored command tower, helipad, twin radars, warning lamps. */
export function createHeadquartersModel(team: TankTeam): THREE.Group {
  const group = new THREE.Group(); group.name = `${team}-hq`
  const p = palette[team]
  const concrete = concreteMat(), concreteDark = concreteMat(CONCRETE_DARK)
  const armor = new THREE.MeshStandardMaterial({ color: 0xffffff, map: camoTexture(team), metalness: .4, roughness: .68 })
  const steel = new THREE.MeshStandardMaterial({ color: STEEL, metalness: .75, roughness: .4 })
  const glass = new THREE.MeshStandardMaterial({ color: 0x2a2219, emissive: 0xf2b45a, emissiveIntensity: .55, metalness: .6, roughness: .25 })
  const teamMat = new THREE.MeshStandardMaterial({ color: p.stripe, emissive: p.stripe, emissiveIntensity: .25, metalness: .35, roughness: .5 })
  const lampMat = new THREE.MeshStandardMaterial({ color: 0xffb347, emissive: 0xff9a2e, emissiveIntensity: 2 })
  // Bastion: wide octagon plinth, sloped wall tier, faction band.
  const plinth = mesh(new THREE.CylinderGeometry(3.3, 3.5, .5, 8), concreteDark, .25); plinth.rotation.y = Math.PI / 8; group.add(plinth)
  const wall = mesh(new THREE.CylinderGeometry(2.75, 3.15, .7, 8), concrete, .85); wall.rotation.y = Math.PI / 8; group.add(wall)
  const teamRing = mesh(new THREE.CylinderGeometry(3.2, 3.2, .14, 8, 1, true), teamMat, .58); teamRing.rotation.y = Math.PI / 8; group.add(teamRing)
  // Corner bunkers with lit firing slits.
  for (let i = 0; i < 4; i += 1) {
    const a = i * Math.PI / 2 + Math.PI / 4
    const bunker = mesh(new THREE.BoxGeometry(.7, .5, .7), concreteDark, 1.45); bunker.position.set(Math.cos(a) * 2.25, 1.45, Math.sin(a) * 2.25); bunker.rotation.y = -a; group.add(bunker)
    const slit = mesh(new THREE.BoxGeometry(.02, .07, .5), glass, 1.5); slit.position.set(Math.cos(a) * 2.61, 1.5, Math.sin(a) * 2.61); slit.rotation.y = -a; group.add(slit)
  }
  // Command tower (armored, faction camo) with a band of lit windows.
  group.add(mesh(new THREE.BoxGeometry(1.7, 1.9, 1.7), armor, 2.15))
  group.add(mesh(new THREE.BoxGeometry(1.74, .2, 1.74), glass, 2.75))
  group.add(mesh(new THREE.BoxGeometry(1.9, .14, 1.9), concreteDark, 3.17))
  // Helipad on the deck beside the tower.
  const pad = mesh(new THREE.CylinderGeometry(.82, .82, .06, 24), new THREE.MeshStandardMaterial({ color: 0xffffff, map: helipadTexture(), roughness: .8 }), 1.23); pad.position.set(-1.3, 1.23, 1.15); group.add(pad)
  // Twin radars: a large rotating array on the roof and a smaller counter-rotating dish.
  const radar = new THREE.Group(); radar.position.y = 3.24; group.add(radar)
  radar.add(mesh(new THREE.CylinderGeometry(.09, .12, .5, 8), steel, .25))
  const array = mesh(new THREE.BoxGeometry(1.5, .42, .07), steel, .58); array.rotation.x = -.25; radar.add(array)
  const feed = mesh(new THREE.BoxGeometry(.06, .06, .4), steel, .58); feed.position.z = -.2; radar.add(feed)
  const radar2 = new THREE.Group(); radar2.position.set(.6, 3.24, .6); group.add(radar2)
  radar2.add(mesh(new THREE.CylinderGeometry(.04, .05, .32, 6), steel, .16))
  const dish = mesh(new THREE.SphereGeometry(.26, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2.6), steel, .38); dish.rotation.x = Math.PI / 2.4; radar2.add(dish)
  // Warning lamps on the tower roof corners (pulsed by the scene).
  const lamps: THREE.Mesh[] = []
  for (const [x, z] of [[.85, .85], [-.85, -.85], [.85, -.85], [-.85, .85]]) { const lamp = mesh(new THREE.SphereGeometry(.07, 10, 8), lampMat, 3.3); lamp.position.x = x; lamp.position.z = z; lamp.castShadow = false; group.add(lamp); lamps.push(lamp) }
  // The plinth matches the HQ collision footprint, so tanks park right against it.
  fitFootprint(group, BASE_COLLISION_RADIUS, 1, true)
  group.userData = { ...group.userData, team, radar, radar2, lamps, lampMat }
  return group
}

const nodeColors = (owner: TankTeam | 'neutral') => owner === 'red' ? { team: 0xd2533f, glow: 0xff6a4a } : owner === 'blue' ? { team: 0x5a9fcf, glow: 0x6cc4ff } : { team: 0xb59a6a, glow: 0xf2c46d }

/**
 * Resource site. Regular nodes: steel derrick / mining tower, storage tanks and a glowing energy core on a concrete
 * pad. The central `core` node is a larger energy reactor tower. `userData.ring` (capture ring) scales with progress.
 */
export function createResourceNodeModel(owner: TankTeam | 'neutral' = 'neutral', progress = 0, kind: NodeKind = 'expansion'): THREE.Group {
  const group = new THREE.Group(); group.name = `node-${kind}`
  const c = nodeColors(owner)
  const concrete = concreteMat(CONCRETE_DARK)
  const steel = new THREE.MeshStandardMaterial({ color: STEEL, metalness: .78, roughness: .42 })
  const rust = new THREE.MeshStandardMaterial({ color: 0x8a5a36, metalness: .55, roughness: .7 })
  const tankMat = new THREE.MeshStandardMaterial({ color: 0xc9bfae, metalness: .45, roughness: .55 })
  const teamMat = new THREE.MeshStandardMaterial({ color: c.team, emissive: c.team, emissiveIntensity: .35, metalness: .3, roughness: .5 })
  const glowMat = new THREE.MeshStandardMaterial({ color: c.glow, emissive: c.glow, emissiveIntensity: 1.8, roughness: .2, transparent: true, opacity: .92 })
  const isCore = kind === 'core'
  const padR = isCore ? 2.3 : 1.75
  const pad = mesh(new THREE.CylinderGeometry(padR, padR + .15, .22, 8), concrete, .11); pad.rotation.y = Math.PI / 8; group.add(pad)
  const ring = mesh(new THREE.TorusGeometry(padR - .12, .07, 8, 40), teamMat, .26); ring.rotation.x = Math.PI / 2; ring.scale.setScalar(.65 + Math.max(0, Math.min(100, progress)) / 100 * .35); group.add(ring)
  let core: THREE.Mesh
  if (isCore) {
    // Central energy reactor: stepped containment drum, cooling fins, pylons and a pulsing core.
    group.add(mesh(new THREE.CylinderGeometry(1.25, 1.45, .7, 16), tankMat, .57))
    group.add(mesh(new THREE.CylinderGeometry(.9, 1.1, 1.5, 16), steel, 1.65))
    for (let i = 0; i < 12; i += 1) { const a = i / 12 * Math.PI * 2; const fin = mesh(new THREE.BoxGeometry(.06, 1.3, .32), steel, 1.65); fin.position.set(Math.cos(a) * 1.02, 1.65, Math.sin(a) * 1.02); fin.rotation.y = -a; group.add(fin) }
    group.add(mesh(new THREE.CylinderGeometry(1.0, .9, .14, 16), teamMat, 2.45))
    core = mesh(new THREE.IcosahedronGeometry(.55, 1), glowMat, 3.05); core.castShadow = false; group.add(core)
    const halo = mesh(new THREE.TorusGeometry(.8, .05, 8, 32), glowMat, 3.05); halo.rotation.x = Math.PI / 2; halo.castShadow = false; group.add(halo)
    for (let i = 0; i < 4; i += 1) {
      const a = i * Math.PI / 2 + Math.PI / 4
      const pylon = mesh(new THREE.CylinderGeometry(.08, .13, 2.6, 6), steel, 1.3); pylon.position.set(Math.cos(a) * 1.8, 1.3, Math.sin(a) * 1.8); group.add(pylon)
      const tip = mesh(new THREE.SphereGeometry(.12, 8, 6), glowMat, 2.65); tip.position.set(Math.cos(a) * 1.8, 2.65, Math.sin(a) * 1.8); tip.castShadow = false; group.add(tip)
    }
    group.userData.halo = halo
  } else {
    // Steel lattice derrick (four tapered legs + braces) over a wellhead, two storage tanks, small energy core.
    const legH = 2.3, base = .55, top = .16, lean = Math.atan((base - top) / legH)
    for (let i = 0; i < 4; i += 1) {
      const a = i * Math.PI / 2 + Math.PI / 4
      const leg = mesh(new THREE.CylinderGeometry(.035, .05, legH, 5), steel, .22 + legH / 2)
      leg.position.set(Math.cos(a) * (base + top) / 2, .22 + legH / 2, Math.sin(a) * (base + top) / 2)
      leg.rotation.set(Math.sin(a) * lean, 0, -Math.cos(a) * lean); group.add(leg)
    }
    for (let k = 1; k <= 3; k += 1) { const h = .22 + legH * k / 4, w = (base - (base - top) * k / 4) * Math.SQRT2; const brace = mesh(new THREE.TorusGeometry(w, .022, 4, 4), rust, h); brace.rotation.x = Math.PI / 2; group.add(brace) }
    group.add(mesh(new THREE.BoxGeometry(.4, .12, .4), rust, .22 + legH + .06))
    for (const [x, z, r, h] of [[1.0, .55, .38, .8], [-.95, .7, .3, .62]]) {
      const tank = mesh(new THREE.CylinderGeometry(r, r, h, 16), tankMat, .22 + h / 2); tank.position.set(x, .22 + h / 2, z); group.add(tank)
      const dome = mesh(new THREE.SphereGeometry(r, 16, 6, 0, Math.PI * 2, 0, Math.PI / 2), tankMat, .22 + h); dome.position.set(x, .22 + h, z); group.add(dome)
      const band = mesh(new THREE.CylinderGeometry(r + .01, r + .01, .08, 16, 1, true), teamMat, .22 + h * .7); band.position.set(x, .22 + h * .7, z); group.add(band)
    }
    const pump = mesh(new THREE.BoxGeometry(.5, .32, .36), rust, .38); pump.position.set(.15, .38, -.9); group.add(pump)
    core = mesh(new THREE.OctahedronGeometry(.22, 0), glowMat, .7); core.castShadow = false; group.add(core)
  }
  group.userData = { ...group.userData, owner, progress, ring, core, kind }
  return group
}
