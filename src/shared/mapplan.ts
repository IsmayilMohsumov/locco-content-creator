// The map preview's plan as data: what Claude returns is checked here before anything is drawn. Locations must be ones Locco can draw
// (see maplocations.ts); a plan that names anything else is refused as a whole, never patched with a substitute. Small problems
// (durations a little off, a long caption, a bad colour) are repaired and reported. No Electron here, so tests can call it directly.
import type { LocationRef, MapPlan, MapScene, RenderPalette } from './types'
import { MAP_CENTER, resolveLocation } from './maplocations'
import { DEFAULT_PALETTE, FPS, HEIGHT, WIDTH } from './preview'

export const MIN_SECONDS = 8
export const MAX_SECONDS = 12
export const MIN_SCENES = 2
export const MAX_SCENES = 3
export const BROAD_SPAN = 70 // degrees of longitude across the screen for the "broad map"
export const MAX_CAPTION = 80
export const MAX_LABEL = 28

const hex = (v: unknown) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v.trim()) ? v.trim().toUpperCase() : undefined)
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const text = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

export type MapCheck = { plan?: MapPlan; repairs: string[]; unsupported: string[]; error?: string }

// How wide the screen is, in degrees of longitude, when a location is zoomed to and no span was given.
const DEFAULT_SPAN = { country: 14, region: 5, place: 3 } as const

export function validateMapPlan(raw: any): MapCheck {
  const repairs: string[] = []
  const unsupported: string[] = []
  const miss = (name: unknown) => { const n = text(name, 60) || '(unnamed)'; if (!unsupported.includes(n)) unsupported.push(n) }
  const ref = (v: any, expect?: LocationRef['kind'][]): LocationRef | null => {
    const r = resolveLocation(v?.name ?? v, v?.kind)
    if (!r) { miss(v?.name ?? v); return null }
    if (expect && !expect.includes(r.kind)) { miss(`${r.name} (a ${r.kind} can't be used here)`); return null }
    return r
  }
  for (const u of Array.isArray(raw?.unsupported) ? raw.unsupported.slice(0, 8) : []) if (!resolveLocation(u)) miss(u)

  const list: any[] = Array.isArray(raw?.scenes) ? raw.scenes : []
  if (!list.length) return { repairs, unsupported, error: unsupported.length ? undefined : 'The plan had no scenes.' }
  if (list.length < MIN_SCENES || list.length > MAX_SCENES) return { repairs, unsupported, error: `The plan had ${list.length} scene${list.length === 1 ? '' : 's'}; it needs ${MIN_SCENES} to ${MAX_SCENES}.` }

  const scenes: MapScene[] = list.map((s, i) => {
    const action = s?.view?.action === 'zoom' || s?.view?.action === 'pan' ? s.view.action : 'broad'
    const to = s?.view?.to ? ref(s.view.to) : null
    if ((action !== 'broad') && !s?.view?.to) repairs.push(`Scene ${i + 1}: a ${action} needs a place; shown as the broad map.`)
    const kind = to?.kind ?? 'country'
    const wanted = Number(s?.view?.span)
    const span = Number.isFinite(wanted) && wanted > 0 ? clamp(wanted, 1.5, 90) : action === 'broad' || !to ? BROAD_SPAN : DEFAULT_SPAN[kind]
    const highlights = (Array.isArray(s?.highlights) ? s.highlights : []).slice(0, 4).map((h: any) => ref(h, ['country', 'region'])).filter(Boolean) as LocationRef[]
    const labels = (Array.isArray(s?.labels) ? s.labels : []).slice(0, 3).map((l: any) => {
      const at = ref(l?.at)
      const t = text(l?.text, MAX_LABEL)
      return at && t ? { text: t, at } : null
    }).filter(Boolean) as MapScene['labels']
    const caption = text(s?.caption, 400)
    if (!caption) repairs.push(`Scene ${i + 1}: no caption.`)
    if (caption.length > MAX_CAPTION) repairs.push(`Scene ${i + 1}: the caption was shortened to ${MAX_CAPTION} characters.`)
    const shown = caption.length > MAX_CAPTION ? caption.slice(0, MAX_CAPTION).replace(/\s+\S*$/, '').trim() || caption.slice(0, MAX_CAPTION) : caption
    const emphasis = text(s?.emphasis, 30)
    const seconds = Number(s?.seconds)
    return {
      seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : 4, caption: shown,
      view: action === 'broad' || !to ? { action: 'broad', span, ...(to ? { to } : {}) } : { action, to, span },
      highlights: highlights.filter((h, k) => highlights.findIndex((x) => x.kind === h.kind && x.name === h.name) === k), labels,
      ...(hex(s?.highlightColor) ? { highlightColor: hex(s?.highlightColor) } : {}),
      ...(emphasis && caption.toLocaleLowerCase('az').includes(emphasis.toLocaleLowerCase('az')) ? { emphasis } : {}),
    }
  })
  if (unsupported.length) return { repairs, unsupported, error: `Locco can't draw ${unsupported.join(', ')} yet.` }
  if (scenes.some((s) => !s.caption)) return { repairs, unsupported, error: 'A scene had no caption.' }

  // The first scene opens on a wider map: the audience sees where we are before we zoom.
  if (scenes[0].view.span < 20) { repairs.push('Scene 1 opened too close; it now starts on the broad map.'); scenes[0].view = { action: 'broad', span: BROAD_SPAN } }
  if (!scenes.slice(1).some((s) => s.view.span < scenes[0].view.span)) {
    // A preview that never moves in closer isn't what was asked for.
    const last = scenes[scenes.length - 1]
    if (last.view.to) { last.view = { ...last.view, action: 'zoom', span: Math.min(last.view.span, scenes[0].view.span * 0.6) }; repairs.push('The last scene now zooms in.') }
  }

  // Durations: each scene 2.5 to 6 seconds, together 8 to 12. Out-of-range totals are scaled, and the scaling is reported.
  scenes.forEach((s) => (s.seconds = clamp(s.seconds, 2.5, 6)))
  const total = scenes.reduce((a, s) => a + s.seconds, 0)
  const goal = clamp(total, MIN_SECONDS, MAX_SECONDS)
  if (Math.abs(goal - total) > 0.01) { scenes.forEach((s) => (s.seconds = Math.round(s.seconds * (goal / total) * 100) / 100)); repairs.push(`Scene lengths were adjusted to total ${goal.toFixed(1)} seconds.`) }
  scenes.forEach((s) => (s.seconds = Math.round(s.seconds * FPS) / FPS))

  const p = raw?.palette ?? {}
  const palette: Partial<RenderPalette> = {}
  for (const k of ['bg', 'text', 'accent', 'muted', 'paper'] as const) { const h = hex(p[k]); if (h) palette[k] = h; else if (p[k]) repairs.push(`Colour “${k}” wasn't a #RRGGBB value; the default is used.`) }
  const language = text(raw?.language, 30) || 'unspecified'
  return { plan: { language, palette, scenes, notes: text(raw?.notes, 400) }, repairs, unsupported }
}

// --- The timeline the renderer plays ---

// How long a scene's camera takes to glide from the previous framing to its own; the first scene doesn't move. The renderer and the prompt for
// Claude Web both use this, so what the prompt says is what the video does.
export const moveSeconds = (sceneIndex: number, sceneSeconds: number) => (sceneIndex === 0 ? 0 : Math.min(2.4, sceneSeconds * 0.75))

export type MapTimeline = {
  width: number; height: number; fps: number; duration: number; frames: number; palette: RenderPalette
  scenes: (MapScene & { start: number; end: number })[]
  center: { lon: number; lat: number }; language: string
}
export function buildMapTimeline(plan: MapPlan): MapTimeline {
  let t = 0
  const scenes = plan.scenes.map((s) => { const x = { ...s, start: t, end: t + s.seconds }; t = x.end; return x })
  const frames = Math.round(t * FPS)
  return { width: WIDTH, height: HEIGHT, fps: FPS, duration: frames / FPS, frames, palette: { ...DEFAULT_MAP_PALETTE, ...plan.palette }, scenes, center: { ...MAP_CENTER }, language: plan.language }
}
export const DEFAULT_MAP_PALETTE: RenderPalette = { ...DEFAULT_PALETTE, bg: '#0B1B3A', paper: '#16294F', muted: '#2A4070' }
