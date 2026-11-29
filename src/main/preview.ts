// A Reel's silent preview, made from its approved montage plan. Two steps:
//  1. A scene script. Claude turns the approved plan (what is on screen, which word triggers it, the skill's palette and caption
//     rules) into a short list of events tied to word numbers. This is the only step that calls Anthropic. It runs once per plan:
//     the script is saved, and rendering the same plan again reuses it. Every call is logged with its model and token usage.
//  2. A local render. Times come from the plan's provisional word timing; Three.js draws 1080×1920 frames in a hidden window and
//     ffmpeg encodes them into an MP4 with no audio track. No ElevenLabs key, no voiceover and no MP3 is involved.
import { BrowserWindow } from 'electron'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { buildTimeline, cleanScript, FPS, HEIGHT, WIDTH, type Timeline } from '../shared/preview'
import type { AiCall, Montage, PreviewVideo, PreviewView, RenderScript } from '../shared/types'
import { claudeCall, hasClaudeKey } from './claude'
import { db, dirs } from './db'
import { clock, getMontage, listElements, tokens } from './montage'
import { DRAFT_MODELS, getSkill } from './skills'
import { ffmpeg } from './series'

export const SCRIPT_VERSION = 1 // bump when the script's vocabulary changes: saved scripts are made again
export const RENDER_VERSION = 1 // bump when the drawing changes: saved videos are marked out of date

const STEPS: PreviewView['steps'] = [
  { name: 'Write the scene script', where: 'Anthropic', note: 'One Claude call, only the first time for this plan. The script is saved and reused.' },
  { name: 'Timing and captions', where: 'this Mac', note: 'Word times are the plan’s provisional estimate; caption groups follow the skill’s rules.' },
  { name: 'Draw 1080×1920 frames with Three.js', where: 'this Mac', note: 'A hidden window draws each frame. Nothing is uploaded.' },
  { name: 'Encode the MP4', where: 'this Mac', note: 'ffmpeg, H.264, no audio track.' },
]

const SYSTEM = [
  'You turn an approved montage plan for a short vertical Reel into a scene script. A fixed renderer plays the script with Three.js, so use only the vocabulary below.',
  'Everything is tied to word numbers of the confirmed narration (given as [n]word). The app turns word numbers into seconds; never write seconds for when something happens.',
  'Follow the plan: its scenes say what appears on screen and which word triggers it. Follow the visual brief and the skill’s rules for palette and captions.',
  'Stages (one is on screen at a time): "calendar" (a flat 3D wall calendar) and "storefront" (a simple 3D shop front with a door, a hanging sign, a hanging-sign hook).',
  'Events, each {"type":…, "word":n, …}:',
  '- {"type":"stage","word":n,"name":"calendar"|"storefront","transition":"cut"|"slide-up"|"slide-right"} — a stage must start at word 1; later ones switch to another stage.',
  '- {"type":"calendar.reveal","word":n,"from":"right"|"left"|"top"} — the calendar slides in (calendar stage).',
  '- {"type":"calendar.mark","word":n,"day":0..6} — fill a weekday column’s label and date with the accent colour (0 Monday … 6 Sunday).',
  '- {"type":"camera.dolly","word":n,"toWord":m,"distance":number} — storefront: the camera starts moving toward the door at word n and arrives `distance` units from the building (1.4 to 6; about 4.2 frames the door with its hanging sign across the portrait frame, leaving room for later zooms) at word m.',
  '- {"type":"sign.drop","word":n,"text":"…","note":"…"} — storefront: the hanging sign appears on the door at word n and swings. `note` is an optional small line under the text.',
  '- {"type":"badge","word":n,"glyph":"!","on":"calendar"|"door"|"sign"} — a round badge with a short symbol (a "!" or "?") pops in.',
  '- {"type":"zoom","word":n,"factor":1.05..1.5,"seconds":0.15..0.8} — the camera of the stage on screen zooms in and stays there.',
  'The camera stays still unless an event moves it: if the plan says the camera stays on something, add no further camera events.',
  'Captions: the app groups the narration into 2–3 word groups and turns each word white as it is spoken. You choose key words: put in captions.keyWords the word numbers that get the accent-colour box, at most one per group, following the skill’s caption rules.',
  'Palette: take colours from the skill’s rules as #RRGGBB: bg (background), text, accent, muted (words not yet spoken), paper (light surfaces). Caption layout: y (fraction of the height where captions sit), margin (fraction kept free at each side), minWords, maxWords, uppercase.',
  'Write sign text and notes exactly as the plan gives them (for example the Polish word on the sign). Do not invent extra events the plan does not call for.',
  'Reply with one JSON object and nothing else: {"palette":{"bg":"#…","text":"#…","accent":"#…","muted":"#…","paper":"#…"},"captions":{"minWords":2,"maxWords":3,"y":0.7,"margin":0.07,"uppercase":true,"keyWords":[numbers]},"events":[…],"notes":"one or two sentences on what you did"}',
].join('\n')

const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 24)

// What the script depends on: the approved plan's words and scenes, the visual brief and the skill's approved rules.
function scriptKey(m: Montage) {
  const p = m.plan!
  return sha({ v: SCRIPT_VERSION, narration: p.narration, visual: p.visual, rulesAt: p.rulesAt, skillId: p.skillId,
    scenes: p.scenes.map((s) => ({ from: s.from, to: s.to, screen: s.screen, trigger: s.trigger, triggerWord: s.triggerWord, three: s.three, assets: s.assets.map((a) => [a.kind, a.description]), elements: s.elements })) })
}
const videoKey = (m: Montage) => sha({ s: scriptKey(m), rate: m.plan!.rate, r: RENDER_VERSION })

// --- Saved things ---

const readScript = (chatId: string) => {
  const r = db.prepare('SELECT key, data, updated_at FROM reel_scripts WHERE chat_id = ?').get(chatId) as { key: string; data: string; updated_at: number } | undefined
  return r ? { key: r.key, script: JSON.parse(r.data) as RenderScript, at: r.updated_at } : undefined
}
const saveScript = (chatId: string, key: string, script: RenderScript) =>
  db.prepare('INSERT INTO reel_scripts (chat_id, key, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(chat_id) DO UPDATE SET key = excluded.key, data = excluded.data, updated_at = excluded.updated_at')
    .run(chatId, key, JSON.stringify(script), Date.now())
const readVideo = (chatId: string) => {
  const r = db.prepare('SELECT data FROM reel_previews WHERE chat_id = ?').get(chatId) as { data: string } | undefined
  return r ? (JSON.parse(r.data) as PreviewVideo & { videoKey: string }) : undefined
}
export function listCalls(chatId: string): AiCall[] {
  return (db.prepare('SELECT * FROM reel_ai_calls WHERE chat_id = ? ORDER BY at DESC LIMIT 20').all(chatId) as any[]).map((r) => ({
    id: r.id, chatId: r.chat_id, step: r.step, model: r.model, inputTokens: r.input_tokens, outputTokens: r.output_tokens, cacheReadTokens: r.cache_read, cacheWriteTokens: r.cache_write, at: r.at,
  }))
}
export function logCall(c: Omit<AiCall, 'id' | 'at'>) {
  const id = randomUUID()
  db.prepare('INSERT INTO reel_ai_calls (id, chat_id, step, model, input_tokens, output_tokens, cache_read, cache_write, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, c.chatId, c.step, c.model, c.inputTokens, c.outputTokens, c.cacheReadTokens, c.cacheWriteTokens, Date.now())
}

// --- View ---

export function previewView(chatId: string): PreviewView {
  const m = getMontage(chatId)
  const base = { hasKey: hasClaudeKey(), calls: listCalls(chatId), model: DRAFT_MODELS[0].id, steps: STEPS }
  const plan = m.plan
  if (!plan) return { ...base, ready: false, why: 'Make and approve a montage plan first.', needsClaude: false, stale: false }
  if (plan.status !== 'approved') return { ...base, ready: false, why: 'Approve the montage plan first. The preview is made from the approved plan.', needsClaude: false, stale: false }
  const key = scriptKey(m)
  const saved = readScript(chatId)
  const video = readVideo(chatId)
  const usable = video && existsSync(join(dirs.media, video.file))
  const { videoKey: _k, ...shown } = video ?? ({} as any)
  return {
    ...base, ready: true, scriptKey: key, needsClaude: saved?.key !== key,
    script: saved?.key === key ? saved.script : undefined, scriptSavedAt: saved?.key === key ? saved.at : undefined,
    video: usable ? (shown as PreviewVideo) : undefined, stale: !!usable && video!.videoKey !== videoKey(m),
  }
}

// --- Step 1: the scene script ---

export function scriptRequest(chatId: string) {
  const m = getMontage(chatId)
  const plan = m.plan!
  const skill = getSkill(plan.skillId)
  const names = new Map(listElements(m.projectId).map((e) => [e.id, e.name]))
  const user = [
    `## The approved skill "${skill.name}": rules (palette, captions, animation)\n${skill.saved!.rules}`,
    `## Visual brief (confirmed)\n${plan.visual.trim()}`,
    `## Narration (confirmed; ${tokens(plan.narration).length} words)\n${tokens(plan.narration).map((k, i) => `[${i + 1}]${k.w}`).join(' ')}`,
    `## The approved plan, scene by scene (words are numbered as above)`,
    ...plan.scenes.map((s, i) => [
      `### Scene ${i + 1}: words ${s.from}–${s.to} “${s.narration}” (timing is provisional)`,
      `On screen: ${s.screen}`,
      `Triggered by: “${s.trigger}” (word ${s.triggerWord})`,
      s.three && `3D scene: ${s.three}`,
      s.assets.length && `Assets: ${s.assets.map((a) => `${a.kind}: ${a.description}`).join(' | ')}`,
      s.elements.length && `Reusable elements: ${s.elements.map((id) => names.get(id)).filter(Boolean).join(', ')}`,
    ].filter(Boolean).join('\n')),
  ].join('\n\n')
  return { system: SYSTEM, user }
}

type Ask = typeof claudeCall
async function ensureScript(chatId: string, m: Montage, signal: AbortSignal, ask: Ask, progress: (t: string) => void) {
  const key = scriptKey(m)
  const saved = readScript(chatId)
  if (saved?.key === key) return { script: saved.script, source: 'saved' as const, repairs: [] as string[] }
  if (!hasClaudeKey()) throw new Error('The scene script is written by Claude, once per plan. Add your Claude key in Settings.')
  const model = DRAFT_MODELS[0].id
  const req = scriptRequest(chatId)
  progress(`Asking ${model} to write the scene script…`)
  const r = await ask(model, req.system, req.user, signal, 8000)
  // The call is paid for whatever the reply looks like, so it is logged before the reply is read.
  logCall({ chatId, step: 'scene-script', model, inputTokens: r.usage.input, outputTokens: r.usage.output, cacheReadTokens: r.usage.cacheRead, cacheWriteTokens: r.usage.cacheWrite })
  const a = r.text.indexOf('{')
  const b = r.text.lastIndexOf('}')
  let raw: any
  try { raw = JSON.parse(r.text.slice(a, b + 1)) } catch { throw new Error('Claude’s scene script wasn’t readable. Try again.') }
  const { script, repairs } = cleanScript(raw, tokens(m.plan!.narration).length)
  if (script.events.length < 2) throw new Error('Claude’s scene script had no events. Try again.')
  saveScript(chatId, key, script)
  return { script, source: 'generated' as const, repairs }
}

// --- Step 2: render ---

export function timelineFor(m: Montage, script: RenderScript): Timeline {
  const plan = m.plan!
  const { at, total } = clock(plan.narration, plan.rate)
  return buildTimeline(tokens(plan.narration).map((k) => k.w), at, plan.rate, script, total)
}

// Draws every frame in a hidden window and pipes them to ffmpeg. The window has no preload and no node, and loads only the
// app's own preview page.
export async function renderFrames(tl: Pick<Timeline, 'fps' | 'frames'>, out: string, progress: (done: number, total: number) => void, signal: AbortSignal, page = 'preview.html') {
  const win = new BrowserWindow({ show: false, width: 540, height: 960, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } })
  let ff: ReturnType<typeof spawn> | undefined
  const stop = () => (ff?.kill(), win.destroy())
  signal.addEventListener('abort', stop)
  try {
    if (process.env.ELECTRON_RENDERER_URL) await win.loadURL(`${process.env.ELECTRON_RENDERER_URL}/${page}`)
    else await win.loadFile(join(__dirname, '../renderer', page))
    const run = <T>(js: string) => win.webContents.executeJavaScript(js) as Promise<T>
    await run(`window.__preview.init(${JSON.stringify(tl)})`)
    ff = spawn(ffmpeg(), ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(tl.fps), '-c:v', 'png', '-i', '-', '-an',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p', '-r', String(tl.fps), '-movflags', '+faststart', out], { stdio: ['pipe', 'ignore', 'pipe'] })
    let err = ''
    ff.stderr!.on('data', (d: Buffer) => (err = (err + d).slice(-600)))
    const closed = new Promise<void>((resolve, reject) => {
      ff!.on('error', reject)
      ff!.on('close', (code) => (signal.aborted ? reject(new Error('Stopped.')) : code === 0 ? resolve() : reject(new Error(`ffmpeg: ${err.trim().split('\n').pop() || `exit ${code}`}`))))
    })
    closed.catch(() => {})
    for (let i = 0; i < tl.frames; i++) {
      if (signal.aborted) throw new Error('Stopped.')
      const url = await run<string>(`window.__preview.frame(${i})`)
      const png = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')
      if (!ff.stdin!.write(png)) await new Promise<void>((r) => ff!.stdin!.once('drain', () => r()))
      if (i % 10 === 0) progress(i, tl.frames)
    }
    ff.stdin!.end()
    await closed
    progress(tl.frames, tl.frames)
  } catch (e) {
    ff?.kill()
    rmSync(out, { force: true })
    throw signal.aborted ? new Error('Stopped.') : e
  } finally {
    signal.removeEventListener('abort', stop)
    if (!win.isDestroyed()) win.destroy()
  }
}

type Io = { progress?: (text: string) => void; ask?: Ask; render?: typeof renderFrames }
const running = new Map<string, AbortController>()
export const stopPreview = (chatId: string) => running.get(chatId)?.abort()

export async function renderPreview(chatId: string, io: Io = {}) {
  if (running.has(chatId)) throw new Error('This preview is already being made.')
  const m = getMontage(chatId)
  if (m.plan?.status !== 'approved') throw new Error('Approve the montage plan first. The preview is made from the approved plan.')
  const ctrl = new AbortController()
  running.set(chatId, ctrl)
  const say = io.progress ?? (() => {})
  try {
    const { script, source } = await ensureScript(chatId, m, ctrl.signal, io.ask ?? claudeCall, say)
    const tl = timelineFor(m, script)
    const key = videoKey(m)
    const file = `reel-preview-${chatId.slice(0, 8)}-${key.slice(0, 8)}.mp4`
    const started = Date.now()
    say('Drawing frames…')
    await (io.render ?? renderFrames)(tl, join(dirs.media, file), (done, total) => say(`Drawing frames ${done}/${total}…`), ctrl.signal)
    const old = readVideo(chatId)
    if (old && old.file !== file) rmSync(join(dirs.media, old.file), { force: true })
    const video: PreviewVideo & { videoKey: string } = {
      file, key, videoKey: key, width: WIDTH, height: HEIGHT, fps: FPS, frames: tl.frames, seconds: tl.duration, silent: true, renderedAt: Date.now(), renderMs: Date.now() - started,
      scriptSource: source,
      cues: tl.cues.map((c, i) => ({ ...c, type: tl.events[i].type })).filter((c) => ['sign.drop', 'stage', 'calendar.reveal', 'calendar.mark'].includes(c.type))
        .map((c) => ({ label: c.label, word: c.word, text: c.text, at: Math.round(c.at * 100) / 100, frame: Math.ceil(c.at * FPS - 1e-9) })),
    }
    db.prepare('INSERT INTO reel_previews (chat_id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(chat_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at')
      .run(chatId, JSON.stringify(video), Date.now())
    return previewView(chatId)
  } finally {
    running.delete(chatId)
  }
}
