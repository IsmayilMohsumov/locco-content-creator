// The map preview's renderer: a hidden window loads this page and the main process asks for one frame at a time (frame(i)). A frame is
// a pure function of the time. The map is real geometry: Natural Earth countries (the bundled `world-atlas` 1:10m data) cut to a box
// around Europe, projected with a Lambert azimuthal equal-area projection and drawn with Three.js; captions and labels are drawn on a
// 2D canvas over it. Nothing is fetched and there is no sound.
import * as THREE from 'three'
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import { feature } from 'topojson-client'
import { MAP_CENTER, PLACES, REGIONS } from '../../../shared/maplocations'
import { moveSeconds, type MapTimeline } from '../../../shared/mapplan'
import type { LocationRef } from '../../../shared/types'
import { loadTopology } from './mapdata'

const FONT = '"Arial Black", "Helvetica Neue", Arial, sans-serif'
const CLIP = { lon: [-80, 150], lat: [-10, 89.9] } as const // the world is cut to this box before it is projected; it is always off screen
const D2R = Math.PI / 180
const COS0 = Math.cos(MAP_CENTER.lat * D2R)
const clamp01 = (x: number) => Math.min(1, Math.max(0, x))
const inOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)
const outCubic = (t: number) => 1 - (1 - t) ** 3
const lerp = (a: number, b: number, t: number) => a + (b - a) * t

// Lambert azimuthal equal-area, centred on the map centre. Units: radians of the sphere.
const L0 = MAP_CENTER.lon * D2R, P0 = MAP_CENTER.lat * D2R
function project(lon: number, lat: number): [number, number] {
  const l = lon * D2R - L0, p = lat * D2R
  const k = Math.sqrt(2 / (1 + Math.sin(P0) * Math.sin(p) + Math.cos(P0) * Math.cos(p) * Math.cos(l)))
  return [k * Math.cos(p) * Math.sin(l), k * (Math.cos(P0) * Math.sin(p) - Math.sin(P0) * Math.cos(p) * Math.cos(l))]
}

type Pt = [number, number]
// Sutherland–Hodgman against one side of the box at a time.
function clipRing(ring: Pt[]): Pt[] {
  const sides: { inside: (p: Pt) => boolean; cut: (a: Pt, b: Pt) => Pt }[] = [
    { inside: (p) => p[0] >= CLIP.lon[0], cut: (a, b) => [CLIP.lon[0], a[1] + ((b[1] - a[1]) * (CLIP.lon[0] - a[0])) / (b[0] - a[0])] },
    { inside: (p) => p[0] <= CLIP.lon[1], cut: (a, b) => [CLIP.lon[1], a[1] + ((b[1] - a[1]) * (CLIP.lon[1] - a[0])) / (b[0] - a[0])] },
    { inside: (p) => p[1] >= CLIP.lat[0], cut: (a, b) => [a[0] + ((b[0] - a[0]) * (CLIP.lat[0] - a[1])) / (b[1] - a[1]), CLIP.lat[0]] },
    { inside: (p) => p[1] <= CLIP.lat[1], cut: (a, b) => [a[0] + ((b[0] - a[0]) * (CLIP.lat[1] - a[1])) / (b[1] - a[1]), CLIP.lat[1]] },
  ]
  let out = ring.slice(0, -1) // GeoJSON rings repeat the first point
  for (const s of sides) {
    const input = out
    out = []
    for (let i = 0; i < input.length; i++) {
      const cur = input[i], prev = input[(i + input.length - 1) % input.length]
      if (s.inside(cur)) { if (!s.inside(prev)) out.push(s.cut(prev, cur)); out.push(cur) } else if (s.inside(prev)) out.push(s.cut(prev, cur))
    }
    if (!out.length) break
  }
  return out
}

type Poly = { rings: Pt[][]; bbox: [number, number, number, number]; area: number } // rings[0] outer, the rest holes (lon/lat)
type Shape = { name: string; polys: Poly[] }
const bboxOf = (r: Pt[]): [number, number, number, number] => r.reduce((b, p) => [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])], [Infinity, Infinity, -Infinity, -Infinity])

function meshOf(polys: Poly[], color: THREE.ColorRepresentation, z: number, opacity = 1) {
  const positions: number[] = []
  const index: number[] = []
  for (const poly of polys) {
    if (poly.rings[0].length < 4) continue
    const outer = clipRing(poly.rings[0])
    if (outer.length < 3) continue
    const holes = poly.rings.slice(1).map(clipRing).filter((r) => r.length >= 3)
    const pts = [outer, ...holes].flat().map(([lo, la]) => project(lo, la))
    const base = positions.length / 3
    for (const [x, y] of pts) positions.push(x, y, z)
    const v = (r: Pt[]) => r.map(([lo, la]) => new THREE.Vector2(...project(lo, la)))
    for (const f of THREE.ShapeUtils.triangulateShape(v(outer), holes.map(v))) index.push(base + f[0], base + f[1], base + f[2])
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  g.setIndex(index)
  return new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity, depthTest: false }))
}
function outlineOf(polys: Poly[], color: THREE.ColorRepresentation, width: number, z: number, opacity = 1) {
  const seg: number[] = []
  for (const poly of polys) for (const ring of poly.rings) {
    const pts = clipRing(ring).map(([lo, la]) => project(lo, la))
    for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; seg.push(a[0], a[1], z, b[0], b[1], z) }
  }
  const g = new LineSegmentsGeometry()
  g.setPositions(seg)
  const m = new LineMaterial({ color: new THREE.Color(color).getHex(), linewidth: width, transparent: true, opacity, depthTest: false })
  m.resolution.set(1080, 1920)
  return new LineSegments2(g, m)
}

const key = (r: LocationRef) => `${r.kind}:${r.name}`

class MapPreview {
  tl!: MapTimeline
  gl!: THREE.WebGLRenderer
  out!: HTMLCanvasElement
  ctx!: CanvasRenderingContext2D
  scene = new THREE.Scene()
  camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10)
  shapes = new Map<string, Shape>()
  highlight = new Map<string, { fill: THREE.Mesh; line: LineSegments2 }>()
  targets: { c: Pt; span: number }[] = []

  async init(tl: MapTimeline) {
    this.tl = tl
    const topo: any = await loadTopology()
    const countries: any[] = (feature(topo, topo.objects.countries) as any).features
    for (const f of countries) {
      const g = f.geometry
      const polys: Poly[] = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).map((rings: Pt[][]) => ({ rings, bbox: bboxOf(rings[0]), area: 0 }))
      // A polygon that crosses the antimeridian (Russia with Chukotka, Fiji) has points at both ends of the longitude range; its western
      // longitudes are shifted by 360° so it is one piece again (cut to a box it would otherwise streak across the map).
      for (const p of polys) {
        if (p.bbox[2] - p.bbox[0] > 200) { p.rings = p.rings.map((r) => r.map(([lo, la]) => [lo < 0 ? lo + 360 : lo, la] as Pt)); p.bbox = bboxOf(p.rings[0]) }
        p.area = (p.bbox[2] - p.bbox[0]) * (p.bbox[3] - p.bbox[1])
      }
      this.shapes.set(`country:${f.properties.name}`, { name: f.properties.name, polys })
    }
    for (const [name, r] of Object.entries(REGIONS)) {
      const parent = this.shapes.get(`country:${r.country}`)!
      const polys = parent.polys.filter((p) => p.bbox[0] >= r.lon[0] && p.bbox[2] <= r.lon[1] && p.bbox[1] >= r.lat[0] && p.bbox[3] <= r.lat[1])
      if (!polys.length) throw new Error(`No geometry for ${name}`)
      this.shapes.set(`region:${name}`, { name, polys })
    }
    const { palette: p } = tl
    const bg = new THREE.Color(p.bg), text = new THREE.Color(p.text)
    const land = bg.clone().lerp(text, 0.13), edge = bg.clone().lerp(text, 0.32)
    const all = [...this.shapes.entries()].filter(([k]) => k.startsWith('country:')).flatMap(([, s]) => s.polys)
    this.scene.add(meshOf(all, land, 0))
    this.scene.add(outlineOf(all, edge, 1.6, 0.1))
    const needed = new Set(tl.scenes.flatMap((s) => s.highlights.map(key)))
    for (const k of needed) {
      const shape = this.shapes.get(k)
      if (!shape) throw new Error(`No geometry for ${k}`)
      const fill = meshOf(shape.polys, p.accent, 0.2, 0)
      const line = outlineOf(shape.polys, '#FFFFFF', 3.2, 0.3, 0)
      this.scene.add(fill, line)
      this.highlight.set(k, { fill, line })
    }
    this.targets = tl.scenes.map((s) => ({ c: this.centerOf(s.view.to), span: s.view.span }))
    this.gl = new THREE.WebGLRenderer({ canvas: document.createElement('canvas'), antialias: true, preserveDrawingBuffer: true })
    this.gl.setPixelRatio(1)
    this.gl.setSize(tl.width, tl.height, false)
    this.gl.setClearColor(p.bg, 1)
    this.out = document.createElement('canvas')
    this.out.width = tl.width
    this.out.height = tl.height
    this.ctx = this.out.getContext('2d')!
    return { renderer: this.gl.getContext().getParameter(this.gl.getContext().VERSION) as string, shapes: this.shapes.size }
  }

  // Where a location sits: a point, or the middle of a country's main land or a region's polygons.
  lonLatOf(r?: LocationRef): Pt {
    if (!r) return [MAP_CENTER.lon, MAP_CENTER.lat]
    if (r.kind === 'place') return [PLACES[r.name].at[1], PLACES[r.name].at[0]]
    const s = this.shapes.get(key(r))!
    const main = r.kind === 'region' ? s.polys : [s.polys.reduce((a, b) => (b.area > a.area ? b : a))]
    const b = main.map((x) => x.bbox).reduce((a, x) => [Math.min(a[0], x[0]), Math.min(a[1], x[1]), Math.max(a[2], x[2]), Math.max(a[3], x[3])])
    return [Math.min(CLIP.lon[1], (b[0] + b[2]) / 2), (b[1] + b[3]) / 2]
  }
  centerOf(r?: LocationRef): Pt { return project(...this.lonLatOf(r)) }

  // The camera at a time: each scene moves from where the last one ended to its own view during its first moments.
  view(t: number) {
    const { scenes } = this.tl
    let i = scenes.findIndex((s) => t < s.end - 1e-9)
    if (i < 0) i = scenes.length - 1
    const to = this.targets[i], from = this.targets[Math.max(0, i - 1)]
    const dur = moveSeconds(i, scenes[i].seconds)
    const k = dur ? inOut(clamp01((t - scenes[i].start) / dur)) : 1
    const span = Math.exp(lerp(Math.log(from.span), Math.log(to.span), k))
    return { i, c: [lerp(from.c[0], to.c[0], k), lerp(from.c[1], to.c[1], k)] as Pt, span, width: span * D2R * COS0 }
  }

  frame(i: number) {
    const { tl, ctx } = this
    const t = i / tl.fps
    const v = this.view(t)
    const w = v.width, h = (v.width * tl.height) / tl.width
    this.camera.left = -w / 2; this.camera.right = w / 2; this.camera.top = h / 2; this.camera.bottom = -h / 2
    this.camera.position.set(v.c[0], v.c[1], 5)
    this.camera.updateProjectionMatrix()
    const s = tl.scenes[v.i], prev = tl.scenes[v.i - 1]
    for (const [k, o] of this.highlight) {
      const now = s.highlights.some((r) => key(r) === k), before = !!prev?.highlights.some((r) => key(r) === k)
      const a = now ? (before ? 1 : outCubic(clamp01((t - s.start - 0.25) / 0.7))) : before ? 1 - clamp01((t - s.start) / 0.4) : 0
      const m = o.fill.material as THREE.MeshBasicMaterial
      m.color.set((now ? s.highlightColor : prev?.highlightColor) ?? tl.palette.accent) // the colour of the scene that shows it (the earlier one while it fades out)
      m.opacity = 0.92 * a
      ;(o.line.material as LineMaterial).opacity = a
      o.fill.visible = o.line.visible = a > 0.001
    }
    this.gl.render(this.scene, this.camera)
    ctx.drawImage(this.gl.domElement, 0, 0)
    this.labels(t, v)
    this.caption(t, v.i)
    return this.out.toDataURL('image/png')
  }

  private toScreen(r: LocationRef, v: { c: Pt; width: number }): Pt {
    const [x, y] = this.centerOf(r)
    const px = this.tl.width / v.width
    return [this.tl.width / 2 + (x - v.c[0]) * px, this.tl.height / 2 - (y - v.c[1]) * px]
  }

  private labels(t: number, v: { c: Pt; width: number; i: number }) {
    const { ctx, tl } = this
    const s = tl.scenes[v.i]
    const placed: { x: number; y: number; w: number; h: number }[] = []
    s.labels.forEach((l, n) => {
      const a = outCubic(clamp01((t - s.start - 0.5 - n * 0.25) / 0.45))
      if (a <= 0) return
      const [x, y0] = this.toScreen(l.at, v)
      const size = 46
      ctx.font = `900 ${size}px ${FONT}`
      const text = tl.language.toLowerCase().startsWith('az') ? l.text.toLocaleUpperCase('az') : l.text.toLocaleUpperCase()
      const tw = ctx.measureText(text).width
      let y = y0 - 34
      const box = () => ({ x: x - tw / 2 - 18, y: y - size * 0.85, w: tw + 36, h: size * 1.5 })
      for (let guard = 0; guard < 6 && placed.some((p) => box().x < p.x + p.w && p.x < box().x + box().w && box().y < p.y + p.h && p.y < box().y + box().h); guard++) y += size * 1.7
      const b = box()
      placed.push(b)
      ctx.save()
      ctx.globalAlpha = a
      ctx.fillStyle = tl.palette.text
      ctx.beginPath(); ctx.arc(x, y0, 10, 0, Math.PI * 2); ctx.fill()
      ctx.lineWidth = 4; ctx.strokeStyle = tl.palette.bg; ctx.stroke()
      ctx.fillStyle = 'rgba(8,16,36,0.78)'
      ctx.beginPath(); ctx.roundRect(b.x, b.y + (1 - a) * 8, b.w, b.h, 18); ctx.fill()
      ctx.fillStyle = tl.palette.text
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
      ctx.fillText(text, x, b.y + b.h / 2 + 2 + (1 - a) * 8)
      ctx.restore()
    })
  }

  private caption(t: number, i: number) {
    const { ctx, tl } = this
    const s = tl.scenes[i]
    const a = Math.min(outCubic(clamp01((t - s.start) / 0.3)), clamp01((s.end - t) / 0.25))
    if (a <= 0) return
    const lang = tl.language.toLowerCase().startsWith('az') ? 'az' : undefined
    const words = s.caption.split(' ').map((w) => ({ w: w.toLocaleUpperCase(lang), key: !!s.emphasis && s.emphasis.toLocaleLowerCase(lang) === w.replace(/[.,!?:;«»"”“]/g, '').toLocaleLowerCase(lang) }))
    const maxW = tl.width * 0.86
    let size = 92
    let lines: typeof words[] = []
    for (;;) {
      ctx.font = `900 ${size}px ${FONT}`
      lines = [[]]
      let w = 0
      for (const word of words) {
        const ww = ctx.measureText(word.w + ' ').width
        if (w + ww > maxW + ctx.measureText(' ').width && lines[lines.length - 1].length) { lines.push([]); w = 0 }
        lines[lines.length - 1].push(word)
        w += ww
      }
      const widest = Math.max(...lines.map((l) => ctx.measureText(l.map((x) => x.w).join(' ')).width))
      if ((lines.length <= 3 && widest <= maxW) || size <= 44) break
      size -= 4
    }
    const lh = size * 1.22
    const y0 = tl.height * 0.8 - (lines.length * lh) / 2 + (1 - a) * 24
    ctx.save()
    ctx.globalAlpha = a
    const grad = ctx.createLinearGradient(0, tl.height * 0.55, 0, tl.height)
    grad.addColorStop(0, 'rgba(8,16,36,0)'); grad.addColorStop(1, 'rgba(8,16,36,0.85)')
    ctx.fillStyle = grad
    ctx.fillRect(0, tl.height * 0.55, tl.width, tl.height * 0.45)
    ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.lineJoin = 'round'
    ctx.font = `900 ${size}px ${FONT}`
    lines.forEach((l, n) => {
      const total = ctx.measureText(l.map((x) => x.w).join(' ')).width
      let x = (tl.width - total) / 2
      const y = y0 + n * lh + lh / 2
      for (const word of l) {
        ctx.lineWidth = size * 0.16; ctx.strokeStyle = tl.palette.bg
        ctx.strokeText(word.w, x, y)
        ctx.fillStyle = word.key ? tl.palette.accent : tl.palette.text
        ctx.fillText(word.w, x, y)
        x += ctx.measureText(word.w + ' ').width
      }
    })
    ctx.restore()
  }
}

const preview = new MapPreview()
;(window as any).__preview = {
  init: (tl: MapTimeline) => preview.init(tl),
  frame: (i: number) => preview.frame(i),
}
