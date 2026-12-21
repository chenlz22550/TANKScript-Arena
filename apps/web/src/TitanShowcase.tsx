import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { animateTitanModel, createTankModel, createTitanModel, disposeModelTextures, disposeObject } from './tankModels3D'
import type { TankTeam } from './tankModels3D'

type ShowcaseMode = 'red' | 'blue' | 'lineup' | 'duel'
type CameraPreset = 'hero' | 'back' | 'side' | 'battle'

const PRESETS: Record<CameraPreset, { yaw: number; pitch: number; dist: number; targetY: number }> = {
  hero: { yaw: -.58, pitch: .26, dist: 5.4, targetY: 1.35 },
  back: { yaw: 2.52, pitch: .28, dist: 5.5, targetY: 1.35 },
  side: { yaw: 1.48, pitch: .16, dist: 5.6, targetY: 1.3 },
  battle: { yaw: -.42, pitch: .58, dist: 9.8, targetY: 1.0 },
}

function createPadFloor() {
  const group = new THREE.Group()
  // Matte tactical arena concrete floor with subtle range rings.
  const canvas = document.createElement('canvas')
  canvas.width = 512; canvas.height = 512
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#24201b'; ctx.fillRect(0, 0, 512, 512)
  ctx.strokeStyle = 'rgba(210, 185, 145, 0.08)'; ctx.lineWidth = 1
  for (let i = 0; i <= 512; i += 32) {
    ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, 512); ctx.stroke()
    ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(512, i); ctx.stroke()
  }
  ctx.strokeStyle = 'rgba(235, 168, 72, 0.24)'; ctx.lineWidth = 2
  for (const r of [72, 148, 224]) { ctx.beginPath(); ctx.arc(256, 256, r, 0, Math.PI * 2); ctx.stroke() }
  ctx.strokeStyle = 'rgba(235, 168, 72, 0.14)'; ctx.lineWidth = 1.5
  ctx.beginPath(); ctx.moveTo(256, 20); ctx.lineTo(256, 492); ctx.stroke()
  ctx.beginPath(); ctx.moveTo(20, 256); ctx.lineTo(492, 256); ctx.stroke()
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  const disc = new THREE.Mesh(
    new THREE.CylinderGeometry(8.5, 8.9, .18, 48),
    new THREE.MeshStandardMaterial({ map: tex, metalness: .18, roughness: .84 }),
  )
  disc.position.y = -.09; disc.receiveShadow = true
  group.add(disc)

  const rim = new THREE.Mesh(
    new THREE.TorusGeometry(8.55, .06, 10, 64),
    new THREE.MeshStandardMaterial({ color: 0x6a5c4a, metalness: .65, roughness: .42 }),
  )
  rim.rotation.x = Math.PI / 2; rim.position.y = 0
  group.add(rim)
  return { group, tex }
}

function setupLights(scene: THREE.Scene, frontKey = true) {
  scene.add(new THREE.HemisphereLight(0xfff0d8, 0x2c2520, 1.55))
  const key = new THREE.DirectionalLight(0xffe6c4, 3.0)
  key.position.set(frontKey ? -6.5 : 6.5, 11.5, frontKey ? -8.5 : 8.5); key.castShadow = true
  key.shadow.mapSize.set(2048, 2048); key.shadow.bias = -0.0005; key.shadow.normalBias = .025
  Object.assign(key.shadow.camera, { left: -9, right: 9, top: 9, bottom: -9, near: 1, far: 30 })
  scene.add(key)
  const rim = new THREE.DirectionalLight(0x88c8ff, 1.35)
  rim.position.set(frontKey ? 7.5 : -7.5, 6.5, frontKey ? 7.5 : -7.5)
  scene.add(rim)
  const fill = new THREE.DirectionalLight(0xffcaa0, .85)
  fill.position.set(frontKey ? 5.5 : -5.5, 3.5, frontKey ? -5.0 : 5.0)
  scene.add(fill)
}

function makeScene(bg = 0x161310, frontKey = true) {
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(bg)
  scene.fog = new THREE.Fog(bg, 16, 36)
  setupLights(scene, frontKey)
  const floor = createPadFloor()
  scene.add(floor.group)
  scene.userData.floorMap = floor.tex
  return scene
}

/** Static 4-panel turntable + scale comparison sheet for crisp visual review / screenshots. */
function TitanSheetView() {
  const hostRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.12
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFShadowMap
    renderer.setScissorTest(true)
    host.appendChild(renderer.domElement)

    // Panel 1: Red Titan Hero Front 3/4
    const sHero = makeScene(0x181411)
    const redHero = createTitanModel('red')
    animateTitanModel(redHero, 0.35, false, 0)
    const heroTurret = redHero.getObjectByName('turret')
    if (heroTurret) heroTurret.rotation.y = -.18
    sHero.add(redHero)

    // Panel 2: Blue Titan Rear 3/4 Reactor & Hydraulics
    const sBack = makeScene(0x13171d, false)
    const blueBack = createTitanModel('blue')
    animateTitanModel(blueBack, 1.1, false, 0)
    const backTurret = blueBack.getObjectByName('turret')
    if (backTurret) backTurret.rotation.y = .22
    sBack.add(blueBack)

    // Panel 3: Red vs Blue Titan Mid-Stride Duel
    const sDuel = makeScene(0x171412, true)
    const rDuel = createTitanModel('red'); rDuel.position.set(-1.65, 0, .55); rDuel.rotation.y = -Math.PI * .38
    animateTitanModel(rDuel, .82, true, .45)
    const rT = rDuel.getObjectByName('turret'); if (rT) rT.rotation.y = -.12
    const bDuel = createTitanModel('blue'); bDuel.position.set(1.65, 0, -.55); bDuel.rotation.y = Math.PI * .62
    animateTitanModel(bDuel, 1.58, true, .2)
    const bT = bDuel.getObjectByName('turret'); if (bT) bT.rotation.y = .14
    sDuel.add(rDuel, bDuel)

    // Panel 4: Full Unit Lineup Scale Comparison (camera sits on -z looking toward +z, so +x is screen-left).
    const sLineup = makeScene(0x161411, true)
    const light = createTankModel('light', 'red'); light.position.set(3.55, 0, .35)
    const med = createTankModel('medium', 'red'); med.position.set(1.65, 0, .20)
    const heavy = createTankModel('heavy', 'red'); heavy.position.set(-.55, 0, .05)
    const titan = createTitanModel('red'); titan.position.set(-3.15, 0, -.10)
    animateTitanModel(titan, 0.4, false, 0)
    for (const u of [light, med, heavy, titan]) {
      u.rotation.y = -.24
      sLineup.add(u)
    }

    const panels = [
      { scene: sHero, col: 0, row: 1, pos: [-2.45, 2.15, -3.45], target: [0, 1.38, 0] },
      { scene: sBack, col: 1, row: 1, pos: [2.55, 2.25, 3.55], target: [0, 1.38, 0] },
      { scene: sDuel, col: 0, row: 0, pos: [0.2, 2.95, -5.7], target: [0, 1.28, 0] },
      { scene: sLineup, col: 1, row: 0, pos: [0.35, 2.45, -7.1], target: [-0.05, 1.08, 0] },
    ] as const

    const camera = new THREE.PerspectiveCamera(42, 1, .1, 100)
    const renderAll = () => {
      const w = Math.max(2, host.clientWidth)
      const h = Math.max(2, host.clientHeight)
      renderer.setSize(w, h, false)
      const pw = Math.floor(w / 2), ph = Math.floor(h / 2)
      camera.aspect = pw / ph
      camera.updateProjectionMatrix()
      for (const p of panels) {
        const x = p.col * pw, y = p.row * ph
        renderer.setViewport(x, y, pw, ph)
        renderer.setScissor(x, y, pw, ph)
        camera.position.set(p.pos[0], p.pos[1], p.pos[2])
        camera.lookAt(p.target[0], p.target[1], p.target[2])
        renderer.render(p.scene, camera)
      }
    }
    renderAll()
    const onResize = () => renderAll()
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      for (const { scene } of panels) {
        scene.userData.floorMap.dispose()
        disposeObject(scene)
      }
      disposeModelTextures()
      renderer.dispose()
      if (renderer.domElement.parentNode === host) host.removeChild(renderer.domElement)
    }
  }, [])

  const labels = [
    { pos: 'top-left', title: '01 · 红方泰坦机甲 · 正面 3/4', sub: '战术目镜 · 胸口反应核 · 攻城塔盾 · 双联机炮 · 肩部轨炮 & 6联导弹巢' },
    { pos: 'top-right', title: '02 · 蓝方泰坦机甲 · 背面 3/4', sub: '聚变反应堆背包 · 斜置散热翼 · 双矢量喷口 · 腿部双液压连杆' },
    { pos: 'bottom-left', title: '03 · 红蓝泰坦 · 双足迈步对峙', sub: '支持独立腰部旋转炮塔 + 步态摆动 + 武器后坐力回弹' },
    { pos: 'bottom-right', title: '04 · 全兵种尺寸比例同框', sub: '从左到右：轻坦 (0.75) · 中坦 (0.92) · 重坦 (1.10) · 泰坦机甲 (1.32)' },
  ] as const

  return (
    <div style={{ position: 'relative', width: '100vw', height: '100vh', background: '#111', overflow: 'hidden', fontFamily: 'system-ui, -apple-system, sans-serif' }}>
      <div ref={hostRef} style={{ width: '100%', height: '100%' }} />
      <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
        <div style={{ position: 'absolute', left: '50%', top: 0, bottom: 0, width: 1, background: 'rgba(255,220,170,0.18)' }} />
        <div style={{ position: 'absolute', top: '50%', left: 0, right: 0, height: 1, background: 'rgba(255,220,170,0.18)' }} />
        {labels.map((l) => {
          const isTop = l.pos.startsWith('top'), isLeft = l.pos.endsWith('left')
          return (
            <div key={l.pos} style={{
              position: 'absolute',
              top: isTop ? 14 : 'calc(50% + 14px)',
              left: isLeft ? 16 : 'calc(50% + 16px)',
              background: 'rgba(18,15,12,0.72)',
              border: '1px solid rgba(240,185,110,0.32)',
              borderRadius: 8,
              padding: '7px 12px',
              color: '#f5ead8',
              backdropFilter: 'blur(6px)',
            }}>
              <div style={{ fontSize: 13, fontWeight: 700, letterSpacing: 0.4 }}>{l.title}</div>
              <div style={{ fontSize: 11, color: '#cbb99e', marginTop: 2 }}>{l.sub}</div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function TitanShowcase() {
  const params = new URLSearchParams(window.location.search)
  if (params.get('shot') === 'sheet') return <TitanSheetView />

  const hostRef = useRef<HTMLDivElement>(null)
  const [mode, setMode] = useState<ShowcaseMode>('lineup')
  const [walking, setWalking] = useState(true)
  const [autoSpin, setAutoSpin] = useState(false)
  const [preset, setPreset] = useState<CameraPreset>('hero')
  const fireAtRef = useRef(-1000)
  const stateRef = useRef({ walking, autoSpin })
  stateRef.current = { walking, autoSpin }
  const camRef = useRef({ ...PRESETS.hero })

  useEffect(() => {
    const p = PRESETS[preset]
    camRef.current = { ...p, dist: mode === 'lineup' ? Math.max(p.dist, 7.6) : mode === 'duel' ? Math.max(p.dist, 6.8) : p.dist }
  }, [preset, mode])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const scene = makeScene(0x161310)
    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.12
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFShadowMap
    host.appendChild(renderer.domElement)

    const camera = new THREE.PerspectiveCamera(42, 1, .1, 100)
    const titans: THREE.Group[] = []
    if (mode === 'red' || mode === 'blue') {
      const t = createTitanModel(mode as TankTeam)
      scene.add(t); titans.push(t)
    } else if (mode === 'duel') {
      const r = createTitanModel('red'); r.position.set(-1.6, 0, .5); r.rotation.y = -Math.PI * .38
      const b = createTitanModel('blue'); b.position.set(1.6, 0, -.5); b.rotation.y = Math.PI * .62
      scene.add(r, b); titans.push(r, b)
    } else {
      const l = createTankModel('light', 'red'); l.position.set(3.55, 0, .3)
      const m = createTankModel('medium', 'red'); m.position.set(1.65, 0, .15)
      const h = createTankModel('heavy', 'red'); h.position.set(-.55, 0, 0)
      const t = createTitanModel('red'); t.position.set(-3.15, 0, -.15)
      scene.add(l, m, h, t); titans.push(t)
    }

    let drag: { x: number; y: number; yaw: number; pitch: number } | null = null
    const el = renderer.domElement
    const onDown = (e: PointerEvent) => { el.setPointerCapture(e.pointerId); drag = { x: e.clientX, y: e.clientY, yaw: camRef.current.yaw, pitch: camRef.current.pitch } }
    const onMove = (e: PointerEvent) => {
      if (!drag) return
      camRef.current.yaw = drag.yaw - (e.clientX - drag.x) * .008
      camRef.current.pitch = Math.max(.05, Math.min(1.35, drag.pitch + (e.clientY - drag.y) * .006))
    }
    const onUp = () => { drag = null }
    const onWheel = (e: WheelEvent) => { e.preventDefault(); camRef.current.dist = Math.max(2.8, Math.min(14, camRef.current.dist * (e.deltaY > 0 ? 1.08 : .92))) }
    el.addEventListener('pointerdown', onDown)
    el.addEventListener('pointermove', onMove)
    el.addEventListener('pointerup', onUp)
    el.addEventListener('wheel', onWheel, { passive: false })

    const resize = () => {
      const w = Math.max(1, host.clientWidth), h = Math.max(1, host.clientHeight)
      renderer.setSize(w, h, false)
      camera.aspect = w / h; camera.updateProjectionMatrix()
    }
    resize(); window.addEventListener('resize', resize)

    let raf = 0
    const start = performance.now()
    const loop = () => {
      raf = requestAnimationFrame(loop)
      const now = performance.now()
      const t = (now - start) / 1000
      if (stateRef.current.autoSpin && !drag) camRef.current.yaw += .006
      const recoil = Math.max(0, 1 - (now - fireAtRef.current) / 260)
      titans.forEach((titan, idx) => {
        animateTitanModel(titan, t + idx * .7, stateRef.current.walking, recoil)
        const turret = titan.getObjectByName('turret')
        if (turret) turret.rotation.y = Math.sin(t * .9 + idx) * .28
      })
      const { yaw, pitch, dist, targetY } = camRef.current
      camera.position.set(Math.sin(yaw) * Math.cos(pitch) * dist, targetY + Math.sin(pitch) * dist, -Math.cos(yaw) * Math.cos(pitch) * dist)
      camera.lookAt(0, targetY, 0)
      renderer.render(scene, camera)
    }
    loop()

    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', resize)
      el.removeEventListener('pointerdown', onDown)
      el.removeEventListener('pointermove', onMove)
      el.removeEventListener('pointerup', onUp)
      el.removeEventListener('wheel', onWheel)
      scene.userData.floorMap.dispose()
      disposeObject(scene)
      disposeModelTextures()
      renderer.dispose()
      if (el.parentNode === host) host.removeChild(el)
    }
  }, [mode])

  const btn = (active = false): React.CSSProperties => ({
    padding: '6px 12px', borderRadius: 6, cursor: 'pointer', fontSize: 12, fontWeight: 600,
    background: active ? '#d96b38' : 'rgba(30,25,20,0.85)',
    color: active ? '#fff' : '#e6d8c3',
    border: `1px solid ${active ? '#ff9966' : 'rgba(235,180,110,0.3)'}`,
  })

  return (
    <div style={{ position: 'relative', width: '100vw', height: '100vh', background: '#161310', overflow: 'hidden', fontFamily: 'system-ui, -apple-system, sans-serif' }}>
      <div ref={hostRef} style={{ width: '100%', height: '100%' }} />
      <div style={{ position: 'absolute', top: 14, left: 16, right: 16, display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between', pointerEvents: 'none' }}>
        <div style={{ background: 'rgba(18,15,12,0.82)', border: '1px solid rgba(240,185,110,0.32)', borderRadius: 8, padding: '8px 14px', color: '#f5ead8', pointerEvents: 'auto' }}>
          <div style={{ fontSize: 14, fontWeight: 700 }}>泰坦双足机甲 · 3D 预览展台</div>
          <div style={{ fontSize: 11, color: '#bfa98a' }}>拖拽 360° 旋转 · 滚轮缩放 · 兼容现有迷彩与炮塔旋转协议</div>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, pointerEvents: 'auto' }}>
          <button style={btn(mode === 'red')} onClick={() => setMode('red')}>红方泰坦</button>
          <button style={btn(mode === 'blue')} onClick={() => setMode('blue')}>蓝方泰坦</button>
          <button style={btn(mode === 'duel')} onClick={() => setMode('duel')}>双雄对峙</button>
          <button style={btn(mode === 'lineup')} onClick={() => setMode('lineup')}>全兵种比例</button>
          <span style={{ width: 8 }} />
          <button style={btn(preset === 'hero')} onClick={() => setPreset('hero')}>正面</button>
          <button style={btn(preset === 'back')} onClick={() => setPreset('back')}>背面</button>
          <button style={btn(preset === 'side')} onClick={() => setPreset('side')}>侧面</button>
          <span style={{ width: 8 }} />
          <button style={btn(walking)} onClick={() => setWalking(v => !v)}>{walking ? '停止迈步' : '演示迈步'}</button>
          <button style={btn(autoSpin)} onClick={() => setAutoSpin(v => !v)}>{autoSpin ? '停止自转' : '360° 自转'}</button>
          <button style={btn(false)} onClick={() => { fireAtRef.current = performance.now() }}>测试开火后坐力</button>
        </div>
      </div>
    </div>
  )
}
