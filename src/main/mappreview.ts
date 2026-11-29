// A board's map preview (Video Workspace): a short silent 9:16 map video made from an idea and the board's style notes. Two steps:
//  1. A plan. One Claude request per explicit request for a new plan. It carries the idea, the board's goal and its category names and
//     notes, and nothing else: no videos, frames or PDFs, no other boards. The reply is checked (shared/mapplan.ts) before it is
//     kept; a plan that names a place Locco can't draw is refused, never patched.
//  2. A local render: Three.js draws the map in a hidden window (renderer/preview/map.ts) and ffmpeg encodes a silent MP4.
// The validated plan and the latest successful video are saved with the board, so "Render again" needs no Claude request and a failed
// attempt leaves the last good video alone. Everything is saved to the board the work was started for.
import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { checkDraft, type MapDraft } from '../shared/mapedit'
import { supportedText } from '../shared/maplocations'
import { buildMapTimeline, validateMapPlan } from '../shared/mapplan'
import { FPS, HEIGHT, WIDTH } from '../shared/preview'
import type { MapPlan, MapPreviewState, RefBoardView } from '../shared/types'
import { shell } from 'electron'
import { claudeCall, hasClaudeKey } from './claude'
import { dirs } from './db'
import { logCall, renderFrames } from './preview'
import { MAX_IDEA, readMapPreview, saveMapPreview, view } from './refboard'

const MODEL = 'claude-sonnet-5-5'

export const MAP_SYSTEM = [
  'You plan a short silent vertical (9:16) Reel preview that is drawn as an animated map. You get the person\'s idea for the video, and the goal and category notes of the board of references that describe the style they like. A fixed renderer draws the plan, so use only the vocabulary below.',
  'Reply with one JSON object and nothing else:',
  '{"language": string, "palette": {"bg","text","accent","muted","paper"} (optional #RRGGBB colours), "scenes": [scene, …], "unsupported": [names], "notes": string}',
  'A scene: {"seconds": number, "view": {"action": "broad"|"zoom"|"pan", "to": {"kind":"country"|"region"|"place","name":string}, "span": number}, "highlights": [{"kind","name"}], "labels": [{"text": string, "at": {"kind","name"}}], "caption": string, "emphasis": string}',
  '- Exactly 2 or 3 scenes, 8 to 12 seconds in total (each scene 2.5 to 6 seconds).',
  '- The first scene opens on a wider map (action "broad", or a zoom with a large span), so the viewer sees where we are; later scenes pan or zoom in to the subject.',
  '- view.span is how many degrees of longitude fit across the screen: about 70 is all of Europe, 14 a medium country, 5 a region, 3 a city.',
  '- highlights are countries or regions to fill in the accent colour. labels put a short text (a place name, 28 characters at most) on a place or area.',
  '- caption: one short line (80 characters at most) shown on the screen in that scene, in the language the person asked for (if they didn\'t say, the language of the idea). emphasis is one word of the caption to show in the accent colour.',
  'You may use only these locations, with these exact names:',
  supportedText(),
  'If the idea needs a location that is not in the list, do not substitute another one and do not invent geometry: put the name in "unsupported" (and still return your best plan with the locations that are supported).',
  'Use the board\'s goal and category notes only to decide the style (colours, pace, how captions look), never as the topic. Do not add facts the idea did not ask for; captions should only say things that are simply true.',
].join('\n')

export function mapRequest(boardId: string, idea: string) {
  const board = view(boardId) // this board only: nothing from another board can reach the request
  const user = [
    `## My idea for the video (exactly as I wrote it)\n${idea}`,
    `## Board goal\n${board.goal.trim() || '(none)'}`,
    `## Category notes (what I liked, by category)\n${board.categories.length ? board.categories.map((c) => `- ${c.name}: ${c.notes.trim() || '(no note)'}`).join('\n') : '(none)'}`,
  ].join('\n\n')
  return { system: MAP_SYSTEM, user }
}

const why = (e: any) => e?.error?.error?.message ?? (e?.status ? `error ${e.status}` : e?.name === 'APIConnectionError' ? 'couldn’t reach Anthropic' : String(e?.message ?? e).slice(0, 120))

type Ask = typeof claudeCall
type Render = typeof renderFrames
type Progress = (p: { phase: 'planning' | 'rendering'; text: string; done?: number; total?: number }) => void
type Io = { progress?: Progress; ask?: Ask; render?: Render }
const running = new Map<string, AbortController>()
export const mapRunning = (boardId: string) => running.has(boardId)
export const stopMapPreview = (boardId: string) => running.get(boardId)?.abort()

// Step 1. Exactly one request. The call is logged (model and tokens) whatever the reply looks like, since it is paid for.
async function planFor(boardId: string, idea: string, signal: AbortSignal, ask: Ask, say: Progress) {
  if (!hasClaudeKey()) throw new Error('A new plan needs your Claude key. Add your Claude key in Settings. Your idea is kept.')
  const req = mapRequest(boardId, idea)
  say({ phase: 'planning', text: `Asking ${MODEL} for a plan…` })
  const r = await ask(MODEL, req.system, req.user, signal, 3000).catch((e: any) => {
    throw new Error(`Claude couldn’t answer (${why(e)}). Your last preview is kept: try again.`)
  })
  logCall({ chatId: `board:${boardId}`, step: 'map-plan', model: MODEL, inputTokens: r.usage.input, outputTokens: r.usage.output, cacheReadTokens: r.usage.cacheRead, cacheWriteTokens: r.usage.cacheWrite })
  let raw: any
  try { raw = JSON.parse(r.text.slice(r.text.indexOf('{'), r.text.lastIndexOf('}') + 1)) } catch { throw new Error('Claude’s plan wasn’t readable. Your last preview is kept: try again.') }
  const check = validateMapPlan(raw)
  if (!check.plan) throw new Error(`${check.error ?? 'The plan could not be used.'} Nothing was drawn in its place, and your last preview is kept. Change the idea, or try again.`)
  return { plan: check.plan, call: { model: MODEL, inputTokens: r.usage.input, outputTokens: r.usage.output, at: Date.now() } }
}

// Step 2: draws a plan (the saved one, or an edited one that is saved only if it draws). A failure keeps the board's last video and plan;
// the old file is removed only once the new one is complete.
async function drawFor(boardId: string, io: Io, signal: AbortSignal, edited?: MapPlan) {
  const state = readMapPreview(boardId)
  if (!state) throw new Error('There is no plan yet. Create a visual preview first.')
  const plan = edited ?? state.plan
  const tl = buildMapTimeline(plan)
  const file = `map-preview-${boardId.slice(0, 8)}-${Date.now().toString(36)}.mp4`
  const started = Date.now()
  io.progress?.({ phase: 'rendering', text: 'Drawing frames…', done: 0, total: tl.frames })
  try {
    // LOCCO_TEST_EXPORT_DIR (automated checks only): a file named _maprender there holding "fail" makes the render fail, to check that the last video is kept.
    const dir = process.env.LOCCO_TEST_EXPORT_DIR
    if (dir && existsSync(join(dir, '_maprender')) && readFileSync(join(dir, '_maprender'), 'utf8').trim() === 'fail') throw new Error('test: the render was made to fail')
    await (io.render ?? renderFrames)(tl, join(dirs.media, file), (done, total) => io.progress?.({ phase: 'rendering', text: `Drawing frames ${done}/${total}…`, done, total }), signal, 'map.html')
  } catch (e: any) {
    const why = signal.aborted ? 'stopped' : String(e?.message ?? e).slice(0, 160)
    throw new Error(edited
      ? `The edited preview couldn’t be drawn (${why}). Your edits are kept in the editor and your last preview is kept: press Apply and render to try again.`
      : `The map couldn’t be drawn (${why}). Your plan is saved and your last preview is kept: use Render again.`)
  }
  const old = state.video?.file
  const now = Date.now()
  const planAt = edited ? now : state.planAt
  saveMapPreview(boardId, { ...state, plan, planAt, ...(edited ? { editedAt: now } : {}), video: { file, seconds: tl.duration, width: WIDTH, height: HEIGHT, fps: FPS, frames: tl.frames, renderedAt: now, renderMs: now - started, planAt, plan, idea: state.idea } })
  if (old && old !== file) rmSync(join(dirs.media, old), { force: true })
}

function claim(boardId: string) {
  if (running.has(boardId)) throw new Error('A preview is already being made for this board.')
  const ctrl = new AbortController()
  running.set(boardId, ctrl)
  return ctrl
}

// "Create visual preview": a new plan (one Claude request), then the render.
export async function createMapPreview(boardId: string, ideaText: string, io: Io = {}): Promise<RefBoardView> {
  const idea = String(ideaText ?? '').trim()
  if (!idea) throw new Error('Describe the video you want first.')
  if (idea.length > MAX_IDEA) throw new Error(`The idea is too long (over ${MAX_IDEA} characters).`)
  view(boardId) // the board must exist
  const ctrl = claim(boardId)
  try {
    const { plan, call } = await planFor(boardId, idea, ctrl.signal, io.ask ?? claudeCall, io.progress ?? (() => {}))
    const before = readMapPreview(boardId)
    saveMapPreview(boardId, { idea, plan, planAt: Date.now(), calls: [...(before?.calls ?? []), call].slice(-20), ...(before?.video ? { video: before.video } : {}) })
    await drawFor(boardId, io, ctrl.signal)
    return view(boardId)
  } finally {
    running.delete(boardId)
  }
}

// "Render again": the saved plan, no Claude request.
export async function renderMapAgain(boardId: string, io: Io = {}): Promise<RefBoardView> {
  view(boardId)
  const ctrl = claim(boardId)
  try {
    await drawFor(boardId, io, ctrl.signal)
    return view(boardId)
  } finally {
    running.delete(boardId)
  }
}

// "Apply and render" in the editor: the edited draft is checked with the planner's rules and drawn locally. No Claude request, ever. The edited
// plan and its video are saved together, only after the render succeeds.
export async function applyMapEdit(boardId: string, draft: MapDraft, io: Io = {}): Promise<RefBoardView> {
  view(boardId)
  const state = readMapPreview(boardId)
  if (!state) throw new Error('There is no preview to edit.')
  const { plan, errors } = checkDraft(state.plan, draft)
  if (!plan) throw new Error(`Fix the marked fields first: ${Object.values(errors)[0]}`)
  const ctrl = claim(boardId)
  try {
    await drawFor(boardId, io, ctrl.signal, plan)
    return view(boardId)
  } finally {
    running.delete(boardId)
  }
}

// "Show preview in Finder": selects the MP4 the player shows. The window names the file it is playing; it is only revealed if it is still the
// board's saved video (a render that finished meanwhile replaced it), so the answer is always the exact file on screen or a clear error.
// LOCCO_TEST_OPEN_LOG (automated checks only): the path is recorded instead of opening Finder.
export function revealMapPreview(boardId: string, file: string) {
  const state = readMapPreview(boardId)
  if (!state?.video) throw new Error('There is no preview video on this board.')
  if (state.video.file !== file) throw new Error('That preview has been replaced by a newer one. The player is showing the new one now.')
  const path = join(dirs.media, state.video.file)
  if (!existsSync(path)) throw new Error(`The preview video isn’t at its saved place any more (${path}). Use Render again to make it.`)
  if (process.env.LOCCO_TEST_OPEN_LOG) appendFileSync(process.env.LOCCO_TEST_OPEN_LOG, `reveal:${path}\n`)
  else shell.showItemInFolder(path)
  return path
}
