import * as THREE from 'three'
import { palette, TITAN_DEFAULT_RADIUS, type TankTeam } from './constants'
import { fitFootprint, mesh } from './geometry'
import { camoTexture, hazardTexture } from './textures'
const GUNMETAL = 0x3c3f42, TRACK = 0x1d1b19
function titanMaterials(team: TankTeam) {
  const p = palette[team]
  return {
    camo: new THREE.MeshStandardMaterial({ color: 0xffffff, map: camoTexture(team), metalness: .38, roughness: .72 }),
    dark: new THREE.MeshStandardMaterial({ color: TRACK, metalness: .3, roughness: .9 }),
    gun: new THREE.MeshStandardMaterial({ color: GUNMETAL, metalness: .78, roughness: .38 }),
    stripe: new THREE.MeshStandardMaterial({ color: p.stripe, metalness: .3, roughness: .6 }),
  }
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
  const mats = titanMaterials(team)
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

