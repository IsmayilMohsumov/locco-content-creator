// The preview renderer: a hidden window loads this page, and the main process asks it for one frame at a time (frame(i)).
// A frame is a pure function of the time, so the same timeline always draws the same video. Everything is drawn here with Three.js
// and the 2D canvas; nothing is fetched, and there is no sound.
import * as THREE from 'three'
import type { TimedEvent, Timeline } from '../../../shared/preview'

const FONT = '"Arial Black", "Helvetica Neue", Arial, sans-serif'
const MONO = '"SF Mono", Menlo, monospace'
const clamp01 = (x: number) => Math.min(1, Math.max(0, x))
const outCubic = (t: number) => 1 - (1 - t) ** 3
const inOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)
const outBack = (t: number) => 1 + 2.70158 * (t - 1) ** 3 + 1.70158 * (t - 1) ** 2
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const phase = (t: number, at: number, dur: number) => clamp01((t - at) / dur)

function canvasTexture(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  draw(c.getContext('2d')!)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 8
  return t
}
const flat = (w: number, h: number, map: THREE.Texture) => new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map, transparent: true }))
function roundRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath()
  c.roundRect(x, y, w, h, r)
}
// Shrinks a font until the text fits the width.
function fit(c: CanvasRenderingContext2D, text: string, family: string, weight: string, size: number, maxW: number) {
  let s = size
  do { c.font = `${weight} ${s}px ${family}` } while (c.measureText(text).width > maxW && (s -= 2) > 10)
  return s
}

interface Stage {
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  update(t: number, events: TimedEvent[]): void
}

// --- Calendar ---

const WEEK = ['PN', 'WT', 'ŚR', 'CZ', 'PT', 'SB', 'ND'] // Polish weekday abbreviations, Monday first
const PAGE = { w: 4.4, h: 4.928, px: 1000, py: 1120 }
function calendarStage(tl: Timeline): Stage {
  const { palette: p } = tl
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(38, tl.width / tl.height, 0.1, 100)
  camera.position.set(0, 0, 13.5)
  const page = new THREE.Group()
  page.position.y = 1.2
  scene.add(page)
  const unit = PAGE.w / PAGE.px
  const px = (x: number) => (x - PAGE.px / 2) * unit
  const py = (y: number) => (PAGE.py / 2 - y) * unit
  const cell = { x0: 30, w: (PAGE.px - 60) / 7, head: 250, row: 150 }
  const board = new THREE.Mesh(new THREE.BoxGeometry(PAGE.w + 0.14, PAGE.h + 0.14, 0.16), new THREE.MeshBasicMaterial({ color: '#C5CAD6' }))
  page.add(board)
  const face = flat(PAGE.w, PAGE.h, canvasTexture(PAGE.px, PAGE.py, (c) => {
    c.fillStyle = p.paper
    c.fillRect(0, 0, PAGE.px, PAGE.py)
    c.fillStyle = p.bg
    c.fillRect(0, 0, PAGE.px, 130)
    c.fillStyle = p.text
    c.font = `900 64px ${FONT}`
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillText('TAQVİM', PAGE.px / 2, 68)
    c.font = `700 40px ${MONO}`
    c.fillStyle = p.bg
    WEEK.forEach((d, i) => c.fillText(d, cell.x0 + cell.w * (i + 0.5), 190))
    c.strokeStyle = '#B8BECB'
    c.lineWidth = 3
    for (let r = 0; r <= 5; r++) { c.beginPath(); c.moveTo(cell.x0, cell.head + r * cell.row); c.lineTo(PAGE.px - cell.x0, cell.head + r * cell.row); c.stroke() }
    c.font = `700 46px ${FONT}`
    for (let r = 0; r < 5; r++) for (let i = 0; i < 7; i++) { const n = r * 7 + i + 1; if (n <= 31) c.fillText(String(n), cell.x0 + cell.w * (i + 0.5), cell.head + r * cell.row + cell.row / 2) }
  }))
  face.position.z = 0.085
  page.add(face)

  // A highlighted day: the weekday label and one date in that column, filled with the accent colour.
  const marks = new Map<number, THREE.Group>()
  const markFor = (day: number) => {
    let g = marks.get(day)
    if (g) return g
    g = new THREE.Group()
    const make = (cx: number, cy: number, w: number, h: number, text: string, font: string) => {
      const m = flat(w * unit, h * unit, canvasTexture(Math.round(w), Math.round(h), (c) => {
        c.fillStyle = p.accent
        roundRect(c, 0, 0, w, h, 14)
        c.fill()
        c.fillStyle = p.text
        c.font = font
        c.textAlign = 'center'
        c.textBaseline = 'middle'
        c.fillText(text, w / 2, h / 2 + 2)
      }))
      m.position.set(px(cx), py(cy), 0.1)
      g!.add(m)
    }
    const cx = cell.x0 + cell.w * (day + 0.5)
    make(cx, 190, cell.w - 8, 76, WEEK[day], `700 40px ${MONO}`)
    make(cx, cell.head + 2 * cell.row + cell.row / 2, cell.w - 8, cell.row - 12, String(2 * 7 + day + 1), `900 52px ${FONT}`)
    g.visible = false
    page.add(g)
    marks.set(day, g)
    return g
  }

  return {
    scene, camera,
    update(t, events) {
      const reveal = events.find((e) => e.type === 'calendar.reveal')
      const k = reveal ? outCubic(phase(t, reveal.at, 0.6)) : 1
      const from = reveal?.type === 'calendar.reveal' ? reveal.from : 'right'
      page.visible = !reveal || t >= reveal.at
      page.position.x = from === 'right' ? lerp(7, 0, k) : from === 'left' ? lerp(-7, 0, k) : 0
      page.position.y = 1.2 + (from === 'top' ? lerp(8, 0, k) : 0)
      page.rotation.y = lerp(from === 'left' ? 0.6 : -0.6, -0.12, k) + Math.sin(t * 0.8) * 0.015
      page.rotation.x = -0.05
      for (const g of marks.values()) g.visible = false
      for (const e of events) {
        if (e.type === 'calendar.mark' && t >= e.at) {
          const g = markFor(e.day)
          g.visible = true
          g.scale.setScalar(Math.max(0.001, outBack(phase(t, e.at, 0.35))))
        }
      }
      for (const e of events) {
        if (e.type !== 'badge') continue
        const b = badgeFor(tl, e.glyph, page, 0.7)
        b.position.set(PAGE.w / 2 - 0.2, PAGE.h / 2 - 0.15, 0.3)
        b.visible = t >= e.at
        b.scale.setScalar(Math.max(0.001, outBack(phase(t, e.at, 0.3))))
      }
      camera.fov = 38 / zoomAt(t, events)
      camera.updateProjectionMatrix()
    },
  }
}

// A round badge with a symbol in it (a "!", a "?").
function badgeMesh(tl: Timeline, size: number, glyph = '!') {
  const m = flat(size, size, canvasTexture(256, 256, (c) => {
    c.fillStyle = tl.palette.accent
    c.beginPath()
    c.arc(128, 128, 120, 0, Math.PI * 2)
    c.fill()
    c.lineWidth = 12
    c.strokeStyle = tl.palette.text
    c.stroke()
    c.fillStyle = tl.palette.text
    c.font = `900 150px ${FONT}`
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.fillText(glyph, 128, 140)
  }))
  return m
}
const badges = new Map<string, THREE.Mesh>()
function badgeFor(tl: Timeline, glyph: string, parent: THREE.Object3D, size: number) {
  const key = `${parent.uuid}:${glyph}`
  let b = badges.get(key)
  if (!b) { b = badgeMesh(tl, size, glyph); b.visible = false; parent.add(b); badges.set(key, b) }
  return b
}

// How much the camera has zoomed in at time t: each zoom event eases in, and they multiply.
function zoomAt(t: number, events: TimedEvent[]) {
  let z = 1
  for (const e of events) if (e.type === 'zoom') z *= lerp(1, e.factor, inOut(phase(t, e.at, e.seconds)))
  return z
}

// --- Storefront ---

// A portrait frame is narrow, so the storefront camera is wide: at ~3 units away the door and its hanging sign fill the width.
const STORE_FOV = 55
const START_Z = 10

function storefrontStage(tl: Timeline): Stage {
  const { palette: p } = tl
  const scene = new THREE.Scene()
  scene.fog = new THREE.Fog(p.bg, 14, 34)
  const camera = new THREE.PerspectiveCamera(STORE_FOV, tl.width / tl.height, 0.1, 80)
  const std = (color: string, extra: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.7, metalness: 0.05, ...extra })
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(geo, mat)
    m.position.set(x, y, z)
    m.castShadow = m.receiveShadow = true
    scene.add(m)
    return m
  }
  const floorTex = canvasTexture(256, 256, (c) => {
    c.fillStyle = '#16294F'
    c.fillRect(0, 0, 256, 256)
    c.strokeStyle = '#223966'
    c.lineWidth = 4
    c.strokeRect(0, 0, 256, 256)
  })
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping
  floorTex.repeat.set(20, 20)
  const floor = add(new THREE.PlaneGeometry(40, 40), new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.9 }), 0, 0, 8)
  floor.rotation.x = -Math.PI / 2
  // The building: wall, cornice, a shop sign, a door with two glass leaves, two windows.
  add(new THREE.BoxGeometry(8, 4.4, 0.8), std('#D3D7E0'), 0, 2.2, -0.4)
  add(new THREE.BoxGeometry(8.3, 0.25, 1.1), std('#B9BFCC'), 0, 4.5, -0.3)
  add(new THREE.BoxGeometry(2.6, 3.1, 0.1), std('#0A1226'), 0, 1.55, 0.03)
  add(new THREE.BoxGeometry(2.9, 0.18, 0.3), std('#FFFFFF'), 0, 3.2, 0.12)
  add(new THREE.BoxGeometry(0.16, 3.1, 0.3), std('#FFFFFF'), -1.38, 1.55, 0.12)
  add(new THREE.BoxGeometry(0.16, 3.1, 0.3), std('#FFFFFF'), 1.38, 1.55, 0.12)
  const glass = new THREE.MeshPhysicalMaterial({ color: '#9DB9DD', transparent: true, opacity: 0.42, roughness: 0.1, metalness: 0.2 })
  add(new THREE.BoxGeometry(1.2, 2.95, 0.04), glass, -0.62, 1.52, 0.2)
  add(new THREE.BoxGeometry(1.2, 2.95, 0.04), glass, 0.62, 1.52, 0.2)
  add(new THREE.BoxGeometry(0.06, 2.95, 0.08), std('#FFFFFF'), 0, 1.52, 0.2)
  add(new THREE.CylinderGeometry(0.03, 0.03, 0.9, 12), std('#C9CED8', { metalness: 0.8, roughness: 0.3 }), -0.2, 1.4, 0.3)
  add(new THREE.CylinderGeometry(0.03, 0.03, 0.9, 12), std('#C9CED8', { metalness: 0.8, roughness: 0.3 }), 0.2, 1.4, 0.3)
  for (const x of [-2.9, 2.9]) {
    add(new THREE.BoxGeometry(1.8, 1.9, 0.12), std('#FFFFFF'), x, 1.9, 0.06)
    add(new THREE.BoxGeometry(1.6, 1.7, 0.1), new THREE.MeshStandardMaterial({ color: '#3A4C73', roughness: 0.2, metalness: 0.3 }), x, 1.9, 0.12)
  }
  const shop = flat(2.8, 0.62, canvasTexture(560, 124, (c) => {
    c.fillStyle = '#FFFFFF'
    c.fillRect(0, 0, 560, 124)
    c.fillStyle = p.bg
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    c.font = `900 ${fit(c, 'MARKET', FONT, '900', 80, 500)}px ${FONT}`
    c.fillText('MARKET', 280, 66)
  }))
  shop.position.set(0, 3.72, 0.2)
  scene.add(shop)

  // The sign: hangs from a hook on two strings and swings.
  const hook = new THREE.Group()
  hook.position.set(0, 2.55, 0.42)
  scene.add(hook)
  const board = new THREE.Group()
  board.position.y = -0.85
  hook.add(board)
  const signTex = canvasTexture(768, 360, (c) => {
    c.fillStyle = p.accent
    roundRect(c, 0, 0, 768, 360, 28)
    c.fill()
    c.strokeStyle = p.text
    c.lineWidth = 10
    roundRect(c, 14, 14, 740, 332, 20)
    c.stroke()
  })
  const sign = flat(1.3, 0.62, signTex)
  board.add(sign)
  let drawn = ''
  const drawSign = (text: string, note: string) => {
    if (drawn === text + note) return
    drawn = text + note
    const c = (signTex.image as HTMLCanvasElement).getContext('2d')!
    c.clearRect(0, 0, 768, 360)
    c.fillStyle = p.accent
    roundRect(c, 0, 0, 768, 360, 28)
    c.fill()
    c.strokeStyle = p.text
    c.lineWidth = 10
    roundRect(c, 14, 14, 740, 332, 20)
    c.stroke()
    c.fillStyle = p.text
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    const size = fit(c, text, FONT, '900', 120, 660)
    c.font = `900 ${size}px ${FONT}`
    c.fillText(text, 384, note ? 150 : 180)
    if (note) {
      c.font = `700 ${fit(c, note, MONO, '700', 38, 640)}px ${MONO}`
      c.fillText(note, 384, 275)
    }
    signTex.needsUpdate = true
  }
  const stringMat = new THREE.MeshBasicMaterial({ color: p.text })
  // Two strings from the hook to the board's top corners.
  const topY = -0.85 + 0.31
  for (const x of [-0.5, 0.5]) {
    const len = Math.hypot(x, -topY)
    const s = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, len, 6), stringMat)
    s.position.set(x / 2, topY / 2, 0)
    s.rotation.z = Math.atan2(x, -topY)
    hook.add(s)
  }
  hook.visible = false

  // Lights.
  scene.add(new THREE.AmbientLight('#FFFFFF', 0.75))
  const key = new THREE.DirectionalLight('#FFFFFF', 1.4)
  key.position.set(3, 7, 9)
  key.castShadow = true
  key.shadow.mapSize.set(1024, 1024)
  Object.assign(key.shadow.camera, { left: -8, right: 8, top: 8, bottom: -2, near: 1, far: 30 })
  scene.add(key)
  const spot = new THREE.SpotLight('#FFE9C4', 90, 14, 0.7, 0.6)
  spot.position.set(0, 4.2, 3)
  spot.target.position.set(0, 1.6, 0.4)
  scene.add(spot, spot.target)

  return {
    scene, camera,
    update(t, events) {
      // Camera: eye height, an approach along the street, a slow handheld drift. It stays on the door once it arrives.
      let z = START_Z
      for (const e of events) if (e.type === 'camera.dolly' && t >= e.at) z = lerp(z, e.distance, inOut(phase(t, e.at, Math.max(0.2, e.until - e.at))))
      camera.position.set(Math.sin(t * 0.9) * 0.03, 1.75 + Math.sin(t * 1.3) * 0.015, z)
      camera.lookAt(0, 1.62, 0)
      camera.fov = STORE_FOV / zoomAt(t, events)
      camera.updateProjectionMatrix()

      const drop = events.find((e) => e.type === 'sign.drop')
      hook.visible = !!drop && t >= drop.at
      if (drop?.type === 'sign.drop' && t >= drop.at) {
        drawSign(drop.text, drop.note)
        const tau = t - drop.at
        hook.rotation.z = 0.95 * Math.exp(-tau / 0.9) * Math.cos((2 * Math.PI * tau) / 1.15) + Math.sin(t * 1.3) * 0.012
        hook.scale.setScalar(lerp(0.8, 1, outBack(phase(t, drop.at, 0.25))))
      }
      for (const e of events) {
        if (e.type !== 'badge' || e.on === 'calendar') continue
        const parent = e.on === 'sign' ? board : scene
        const b = badgeFor(tl, e.glyph, parent, e.on === 'sign' ? 0.38 : 0.5)
        if (e.on === 'sign') b.position.set(0.58, 0.3, 0.05)
        else b.position.set(0.9, 2.5, 0.5)
        b.visible = t >= e.at
        b.scale.setScalar(Math.max(0.001, outBack(phase(t, e.at, 0.3))))
      }
    },
  }
}

// --- The whole frame ---

class Preview {
  tl!: Timeline
  gl!: THREE.WebGLRenderer
  out!: HTMLCanvasElement
  ctx!: CanvasRenderingContext2D
  stages!: Record<'calendar' | 'storefront', Stage>
  stageEvents: Extract<TimedEvent, { type: 'stage' }>[] = []

  init(tl: Timeline) {
    this.tl = tl
    badges.clear()
    const glCanvas = document.createElement('canvas')
    this.gl = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true, preserveDrawingBuffer: true })
    this.gl.setPixelRatio(1)
    this.gl.setSize(tl.width, tl.height, false)
    this.gl.shadowMap.enabled = true
    this.gl.shadowMap.type = THREE.PCFSoftShadowMap
    this.out = document.createElement('canvas')
    this.out.width = tl.width
    this.out.height = tl.height
    this.ctx = this.out.getContext('2d')!
    this.stages = { calendar: calendarStage(tl), storefront: storefrontStage(tl) }
    this.stageEvents = tl.events.filter((e): e is Extract<TimedEvent, { type: 'stage' }> => e.type === 'stage')
    return { renderer: this.gl.getContext().getParameter(this.gl.getContext().VERSION) as string }
  }

  private drawStage(name: 'calendar' | 'storefront', t: number, dx: number, dy: number) {
    const st = this.stages[name]
    const own = this.tl.events.filter((e) => e.type !== 'stage' && this.stageOf(e.at) === name)
    st.update(t, own)
    this.gl.setClearColor(this.tl.palette.bg, 1)
    this.gl.render(st.scene, st.camera)
    this.ctx.drawImage(this.gl.domElement, dx, dy)
  }
  // The stage showing at a time.
  stageOf(t: number): 'calendar' | 'storefront' {
    let name: 'calendar' | 'storefront' = 'calendar'
    for (const e of this.stageEvents) if (e.at <= t + 1e-6) name = e.name
    return name
  }

  frame(i: number) {
    const { tl, ctx } = this
    const t = i / tl.fps
    ctx.fillStyle = tl.palette.bg
    ctx.fillRect(0, 0, tl.width, tl.height)
    const cur = this.stageOf(t)
    const change = [...this.stageEvents].reverse().find((e) => e.at <= t + 1e-6)
    const k = change && change.transition !== 'cut' ? phase(t, change.at, 0.55) : 1
    const prev = change ? this.stageOf(change.at - 1e-3) : cur
    if (k < 1 && prev !== cur) {
      const e = inOut(k)
      if (change!.transition === 'slide-up') {
        this.drawStage(prev, t, 0, -tl.height * e)
        this.drawStage(cur, t, 0, tl.height * (1 - e))
      } else {
        this.drawStage(prev, t, 0, 0)
        this.drawStage(cur, t, tl.width * (1 - e), 0)
      }
    } else this.drawStage(cur, t, 0, 0)
    this.captions(t)
    return this.out.toDataURL('image/png')
  }

  private captions(t: number) {
    const { tl, ctx } = this
    const g = tl.groups.find((x) => t >= x.start - 1e-6 && t < x.end)
    if (!g) return
    const cap = tl.captions
    const maxW = tl.width * (1 - 2 * cap.margin)
    const words = tl.words.slice(g.from - 1, g.to).map((w, k) => ({ ...w, n: g.from + k, label: cap.uppercase ? w.text.toLocaleUpperCase('az') : w.text }))
    let size = 96
    const widths = () => words.map((w) => ctx.measureText(w.label).width)
    const gap = () => size * 0.3
    for (;;) {
      ctx.font = `900 ${size}px ${FONT}`
      if (widths().reduce((a, b) => a + b, 0) + gap() * (words.length - 1) <= maxW || size <= 40) break
      size -= 2
    }
    const ws = widths()
    const total = ws.reduce((a, b) => a + b, 0) + gap() * (words.length - 1)
    let x = (tl.width - total) / 2
    const y = tl.height * cap.y
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    ctx.lineJoin = 'round'
    words.forEach((w, k) => {
      const spoken = t >= w.start - 0.05
      if (w.n === g.key && spoken) {
        const pop = outBack(phase(t, w.start, 0.14))
        const bw = ws[k] + size * 0.5
        const bh = size * 1.3
        ctx.save()
        ctx.translate(x + ws[k] / 2, y)
        ctx.scale(lerp(0.85, 1, pop), lerp(0.85, 1, pop))
        ctx.fillStyle = tl.palette.accent
        roundRect(ctx, -bw / 2, -bh / 2, bw, bh, size * 0.28)
        ctx.fill()
        ctx.restore()
      }
      ctx.lineWidth = size * 0.14
      ctx.strokeStyle = w.n === g.key && spoken ? tl.palette.accent : tl.palette.bg
      ctx.strokeText(w.label, x, y + size * 0.04)
      ctx.fillStyle = spoken ? tl.palette.text : tl.palette.muted
      ctx.fillText(w.label, x, y + size * 0.04)
      x += ws[k] + gap()
    })
  }
}

const preview = new Preview()
;(window as any).__preview = {
  init: (tl: Timeline) => preview.init(tl),
  frame: (i: number) => preview.frame(i),
}
