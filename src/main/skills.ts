// Skills: a project's reusable editing rules, learned from its reference screenshots (the board, grouped into named
// categories with notes) and its original videos. Everything a skill uses is read from that skill's own record, so a request
// can only ever hold that skill's material (and its own project's instructions).
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chatModel } from '../shared/models'
import type { Attachment, Project, Skill, SkillCategory, SkillCoverage, SkillInputs, SkillText, SkillVideo, SkillWhere, Transcript } from '../shared/types'
import { complete, listProjects } from './chat'
import { hasClaudeKey } from './claude'
import { db, dirs } from './db'
import { pathOf } from './media'
import { ffmpeg, probe, run } from './series'
import { chosenModel, WhisperSession, whisperStatus } from './whisper'

// Drafting uses Claude directly on the user's Anthropic key (nothing goes through kie.ai). Claude can't take an MP4 or audio, so
// videos go in as timestamped frames plus a word-timed transcript made locally with faster-whisper (see whisper.ts). Claude takes up to
// 100 images in a request.
export const DRAFT_MODELS = [
  { id: 'claude-sonnet-5-5', images: 80 },
  { id: 'claude-opus-5-5', images: 80 },
]
const ANALYZE_SECONDS = 180 // the first three minutes of each video are sampled and transcribed
const MIN_STEP = 0.5 // frames are at most this close together
const MIN_FRAMES = 4 // fewest frames worth sending for one video
const HISTORY = 20
const AUDIO_NOTE = 'Speech was transcribed locally with faster-whisper where listed; its word times are estimates. Music and sound effects were not analyzed: Claude was given no audio, so the draft cannot describe them.'

// --- Records ---

const parse = (r: { data: string }) => JSON.parse(r.data) as Skill
export const listSkills = (projectId: string) =>
  (db.prepare('SELECT data FROM skills WHERE project_id = ? ORDER BY updated_at DESC').all(projectId) as { data: string }[]).map(parse)
export function getSkill(id: string): Skill {
  const r = db.prepare('SELECT data FROM skills WHERE id = ?').get(id) as { data: string } | undefined
  if (!r) throw new Error('That skill no longer exists.')
  return parse(r)
}
function put(s: Skill) {
  s.updatedAt = Date.now()
  db.prepare('INSERT INTO skills (id, project_id, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at')
    .run(s.id, s.projectId, JSON.stringify(s), s.updatedAt)
  return s
}
const change = (id: string, edit: (s: Skill) => void) => {
  const s = getSkill(id)
  edit(s)
  return put(s)
}
const clean = (s: string) => s.replace(/\s+/g, ' ').trim()

export function createSkill(projectId: string, name: string): Skill {
  if (!listProjects().some((p) => p.id === projectId)) throw new Error('That project no longer exists.')
  const n = clean(name)
  if (!n) throw new Error('Give the skill a name.')
  if (listSkills(projectId).some((s) => s.name.toLowerCase() === n.toLowerCase())) throw new Error('This project already has a skill with that name.')
  const now = Date.now()
  return put({ id: randomUUID(), projectId, name: n, board: [], categories: [], videos: [], history: [], createdAt: now, updatedAt: now })
}
export async function renameSkill(id: string, name: string) {
  const n = clean(name)
  if (!n) throw new Error('Give the skill a name.')
  const s = getSkill(id)
  if (listSkills(s.projectId).some((x) => x.id !== id && x.name.toLowerCase() === n.toLowerCase())) throw new Error('This project already has a skill with that name.')
  const out = change(id, (x) => void (x.name = n))
  await writeMirror(out)
  return out
}
export async function deleteSkill(id: string) {
  db.prepare('DELETE FROM skills WHERE id = ?').run(id)
  db.prepare('DELETE FROM upload_scopes WHERE scope = ?').run(id)
  await rm(skillDir(id), { recursive: true, force: true })
}
// Deleting a project deletes its skills (their files stay in uploads, like a deleted chat's).
export async function deleteSkillsOf(projectId: string) {
  for (const s of listSkills(projectId)) await deleteSkill(s.id)
}

// --- Board, videos, categories ---

// Files come in through files:save with the skill's id as scope. Anything else, such as another skill's file, is refused.
function own(s: Skill, files: Attachment[], mime: string) {
  const scoped = db.prepare('SELECT 1 FROM upload_scopes WHERE file = ? AND scope = ?')
  for (const a of files) {
    if (a.kind !== 'uploads' || !scoped.get(a.file, s.id)) throw new Error(`"${a.name}" wasn't added to this skill.`)
    if (!a.mime.startsWith(mime)) throw new Error(`"${a.name}" isn't ${mime === 'image/' ? 'an image' : 'a video'}.`)
  }
}
export const addBoard = (id: string, files: Attachment[]) =>
  change(id, (s) => {
    own(s, files, 'image/')
    for (const a of files) if (!s.board.some((b) => b.file === a.file)) s.board.push(a)
  })
export const removeBoard = (id: string, file: string) =>
  change(id, (s) => {
    s.board = s.board.filter((b) => b.file !== file)
    for (const c of s.categories) c.shots = c.shots.filter((f) => f !== file)
  })
export const addVideos = (id: string, files: Attachment[]) =>
  change(id, (s) => {
    own(s, files, 'video/')
    for (const a of files) if (!s.videos.some((v) => v.file.file === a.file)) s.videos.push({ file: a })
  })
export const removeVideo = (id: string, file: string) => change(id, (s) => void (s.videos = s.videos.filter((v) => v.file.file !== file)))

// Create or update a category. Its screenshots must be on this skill's board; no video or time is involved.
export const saveCategory = (id: string, c: { id?: string; name: string; notes: string; shots: string[] }) =>
  change(id, (s) => {
    const name = clean(c.name)
    if (!name) throw new Error('Give the category a name.')
    if (s.categories.some((x) => x.id !== c.id && x.name.toLowerCase() === name.toLowerCase())) throw new Error('Another category already has that name.')
    const shots = [...new Set(c.shots)]
    for (const f of shots) if (!s.board.some((b) => b.file === f)) throw new Error('A screenshot in this category isn’t on the skill’s board.')
    const cat: SkillCategory = { id: c.id ?? randomUUID(), name, notes: c.notes, shots }
    const at = s.categories.findIndex((x) => x.id === cat.id)
    if (at >= 0) s.categories[at] = cat
    else s.categories.push(cat)
  })
export const deleteCategory = (id: string, categoryId: string) => change(id, (s) => void (s.categories = s.categories.filter((c) => c.id !== categoryId)))

// --- What a draft is built from ---

type Labeled = { ref: Attachment; label: string }
type Io = {
  ask?: typeof complete
  // Replaces local transcription (tests).
  transcribe?: (video: Attachment, upTo: number, language: string) => Promise<{ words: Transcript['words']; language?: string; probability?: number; model?: string }>
  progress?: (text: string) => void
}

const base = (f: string) => f.replace(/\.[^.]+$/, '')
const media = (file: string, name: string): Attachment => ({ kind: 'media', file, name, mime: 'image/jpeg' })
async function pool<T>(items: T[], size: number, fn: (t: T) => Promise<void>) {
  let i = 0
  await Promise.all(Array.from({ length: size }, async () => { while (i < items.length) await fn(items[i++]) }))
}
// A screenshot as a smaller JPEG (kept next to the media, made once), so up to 40 of them fit in one request.
async function shotSample(a: Attachment): Promise<Attachment | null> {
  const file = `skillshot-${base(a.file)}.jpg`
  const out = join(dirs.media, file)
  if (!existsSync(out)) await run(ffmpeg(), ['-y', '-hide_banner', '-loglevel', 'error', '-i', pathOf(a), '-frames:v', '1', '-vf', "scale='min(1024,iw)':-2", '-q:v', '3', out]).catch(() => {})
  return existsSync(out) ? media(file, a.name) : null
}
async function frameAt(v: Attachment, t: number): Promise<Attachment | null> {
  const file = `skillframe-${base(v.file)}-${Math.round(t * 1000)}.jpg`
  const out = join(dirs.media, file)
  if (!existsSync(out)) await run(ffmpeg(), ['-y', '-hide_banner', '-loglevel', 'error', '-ss', t.toFixed(3), '-i', pathOf(v), '-frames:v', '1', '-vf', 'scale=540:-2', '-q:v', '4', out]).catch(() => {})
  return existsSync(out) ? media(file, v.name) : null
}

// Words with their times, grouped into phrases: "[3.2–5.0] upcoming@3.2 words@3.6 ...".
function transcriptText(words: Transcript['words']) {
  const lines: string[] = []
  let cur: Transcript['words'] = []
  const flush = () => {
    if (cur.length) lines.push(`[${cur[0].start.toFixed(1)}–${cur.at(-1)!.end.toFixed(1)}] ${cur.map((w) => `${w.text}@${w.start.toFixed(1)}`).join(' ')}`)
    cur = []
  }
  for (const w of words) {
    if (cur.length && (w.start - cur.at(-1)!.end > 0.6 || cur.length >= 10)) flush()
    cur.push(w)
  }
  flush()
  return lines.join('\n')
}

// The video's first `upTo` seconds of sound as a small mono mp3 (made with ffmpeg here); the caller deletes the file.
async function extractAudio(video: Attachment, upTo: number) {
  const tmp = join(dirs.media, `skillaudio-${randomUUID()}.mp3`)
  await run(ffmpeg(), ['-y', '-hide_banner', '-loglevel', 'error', '-t', upTo.toFixed(2), '-i', pathOf(video), '-vn', '-ac', '1', '-ar', '16000', '-b:a', '64k', tmp])
  return tmp
}

// One local transcription worker per gather, opened on first use so the model loads once, closed when the gather ends.
type Local = { session?: WhisperSession; blocked?: { state: 'unavailable' | 'failed'; note: string } }
type Speech = { state: SkillCoverage['videos'][number]['transcript']; note?: string; text?: string }

// What the speech of one video contributes. Only local faster-whisper transcripts count: one saved by anything else (an earlier
// ElevenLabs Scribe run) is ignored and never reported as local. With run off, nothing is transcribed.
async function speech(skill: Skill, v: SkillVideo, audio: boolean, covered: number, run: boolean, io: Io, local: Local, signal?: AbortSignal): Promise<Speech> {
  const wanted = skill.language ?? ''
  const cur = v.transcript
  const usable = (t: Transcript | undefined) => !!t && t.source === 'faster-whisper' && t.requested === wanted && t.upTo >= covered - 0.5
  const describe = (t: Transcript): Speech => ({
    state: t.words.length ? 'words' : 'no-speech',
    note: `${t.words.length} words up to ${t.upTo.toFixed(0)} s · faster-whisper ${t.model} · language ${t.language ?? '?'} (${t.requested ? 'set by you' : 'detected'}) · word times are estimates`,
    text: `word-timed transcript (local faster-whisper ${t.model}; language: ${t.language ?? 'unknown'}; word times are estimates) (word@seconds):\n${transcriptText(t.words)}`,
  })
  if (!audio) return { state: 'no-audio' }
  if (usable(cur)) return describe(cur!)
  const stale = cur ? (cur.source !== 'faster-whisper' ? ' An earlier transcript from another source was not used.' : ' The saved transcript was made for a different language setting or length.') : ''
  if (!io.transcribe) {
    if (local.blocked) return { ...local.blocked, note: local.blocked.note + stale }
    const st = await whisperStatus()
    if (!st.ready) return { state: 'unavailable', note: (st.reason ?? 'Local transcription isn’t set up.') + stale }
  }
  if (!run) return { state: 'pending', note: stale.trim() || undefined }
  const model = chosenModel()
  let tmp = ''
  try {
    let got: Awaited<ReturnType<NonNullable<Io['transcribe']>>>
    if (io.transcribe) got = await io.transcribe(v.file, covered, wanted)
    else {
      try {
        local.session ??= await WhisperSession.open(signal)
      } catch (e) {
        local.blocked = { state: 'failed', note: `Local transcription could not start: ${(e as Error).message}` }
        return { ...local.blocked, note: local.blocked.note + stale }
      }
      tmp = await extractAudio(v.file, covered)
      const r = await local.session.transcribe(tmp, wanted || undefined, signal)
      got = { words: r.words, language: r.language, probability: r.probability, model: local.session.model }
    }
    v.transcript = { words: got.words, upTo: covered, at: Date.now(), source: 'faster-whisper', model: got.model ?? model, requested: wanted, language: got.language, languageProbability: got.probability }
    return describe(v.transcript)
  } catch (e) {
    if (signal?.aborted) throw e
    return { state: 'failed', note: `Local transcription failed: ${(e as Error).message}` }
  } finally {
    if (tmp) await unlink(tmp).catch(() => {})
  }
}

// Gathers the images and text a draft sends, and writes down exactly what was and wasn't covered. With transcribe off
// (checking inputs), only transcripts already kept are used. Mutates `skill` with what it learns (lengths, transcripts).
export async function gather(skill: Skill, project: Project | undefined, o: { model: string; transcribe: boolean; io?: Io; signal?: AbortSignal }) {
  const local: Local = {}
  try {
    return await gatherWith(skill, project, o, local)
  } finally {
    local.session?.close()
  }
}
async function gatherWith(skill: Skill, project: Project | undefined, o: { model: string; transcribe: boolean; io?: Io; signal?: AbortSignal }, local: Local) {
  const budget = DRAFT_MODELS.find((m) => m.id === o.model)?.images ?? 50
  const io = o.io ?? {}
  const images: Labeled[] = []
  const gaps: string[] = []
  const cov: SkillCoverage = { model: o.model, imageBudget: budget, board: { total: skill.board.length, sent: 0, skipped: [] }, categories: skill.categories.length, videos: [], audio: AUDIO_NOTE, gaps }

  // Board: screenshots in categories first, then the rest. Up to half the images when videos need frames too.
  const inCats = (f: string) => skill.categories.filter((c) => c.shots.includes(f)).map((c) => c.name)
  const order = [...new Set([...skill.categories.flatMap((c) => c.shots), ...skill.board.map((b) => b.file)])]
    .map((f) => skill.board.find((b) => b.file === f)!).filter(Boolean)
  const boardCap = skill.videos.length ? Math.floor(budget / 2) : budget
  const boardAt = new Map<string, number>()
  io.progress?.('Preparing board screenshots…')
  const samples = new Map<string, Attachment | null>()
  await pool(order.slice(0, boardCap), 4, async (a) => void samples.set(a.file, await shotSample(a)))
  for (const a of order) {
    const s = samples.get(a.file)
    if (s) {
      images.push({ ref: s, label: `Board screenshot "${a.name}"${inCats(a.file).length ? ` (categories: ${inCats(a.file).join(', ')})` : ' (not in a category)'}` })
      boardAt.set(a.file, images.length)
    } else cov.board.skipped.push(a.name)
  }
  cov.board.sent = boardAt.size
  const overBoard = order.length - boardCap
  if (overBoard > 0) gaps.push(`${overBoard} board screenshot(s) were left out to stay within the ${budget}-image limit: ${order.slice(boardCap).map((a) => a.name).join(', ')}.`)
  const failed = cov.board.skipped.length - Math.max(0, overBoard)
  if (failed > 0) gaps.push(`${failed} board screenshot(s) could not be read.`)

  // Videos: frames spread over the first ANALYZE_SECONDS of each, as many as the image budget allows.
  const remaining = budget - images.length
  const perVideo = skill.videos.length ? Math.max(MIN_FRAMES, Math.floor(remaining / skill.videos.length)) : 0
  const sampled = skill.videos.length ? Math.floor(remaining / perVideo) : 0
  const frameLines: string[] = []
  const transcripts: string[] = []
  for (const [i, v] of skill.videos.entries()) {
    const name = v.file.name
    const entry: SkillCoverage['videos'][number] = { name, seconds: 0, status: 'skipped', frames: 0, transcript: 'skipped' }
    cov.videos.push(entry)
    if (!existsSync(pathOf(v.file))) {
      entry.note = 'the file is missing from the uploads folder'
      gaps.push(`Video "${name}" was skipped: ${entry.note}.`)
      continue
    }
    io.progress?.(`Reading video ${i + 1} of ${skill.videos.length}…`)
    const info = await probe(pathOf(v.file))
    v.seconds = info.seconds
    v.hasAudio = info.audio
    entry.seconds = info.seconds
    if (i >= sampled) {
      entry.note = `skipped: the ${budget}-image limit was used up by earlier items`
      gaps.push(`Video "${name}" was ${entry.note}.`)
      continue
    }
    if (!info.seconds) {
      entry.note = 'its length could not be read'
      gaps.push(`Video "${name}" was skipped: ${entry.note}.`)
      continue
    }
    const covered = Math.min(info.seconds, ANALYZE_SECONDS)
    const n = Math.min(perVideo, Math.ceil(covered / MIN_STEP))
    const step = covered / n
    io.progress?.(`Sampling frames from video ${i + 1} of ${skill.videos.length}…`)
    const got: { t: number; a: Attachment }[] = []
    await pool(Array.from({ length: n }, (_, k) => +(Math.min(k * step, Math.max(0, info.seconds - 0.1))).toFixed(2)), 4, async (t) => {
      const a = await frameAt(v.file, t)
      if (a) got.push({ t, a })
    })
    got.sort((a, b) => a.t - b.t)
    if (!got.length) {
      entry.note = 'no frames could be extracted'
      gaps.push(`Video "${name}" was skipped: ${entry.note}.`)
      continue
    }
    const first = images.length + 1
    for (const g of got) images.push({ ref: g.a, label: `Video ${i + 1} "${name}" at ${g.t.toFixed(1)} s` })
    entry.status = 'sampled'
    entry.frames = got.length
    entry.stepSeconds = +step.toFixed(2)
    entry.coveredSeconds = +covered.toFixed(1)
    if (got.length < n) gaps.push(`Video "${name}": ${n - got.length} sampled frame(s) could not be extracted.`)
    if (info.seconds > covered) {
      entry.note = `only the first ${ANALYZE_SECONDS} s of ${Math.round(info.seconds)} s were sampled`
      gaps.push(`Video "${name}": ${entry.note}.`)
    }
    frameLines.push(`Video ${i + 1} "${name}" (${info.seconds.toFixed(1)} s${info.audio ? '' : ', no audio track'}): images ${first}–${images.length}, one about every ${step.toFixed(1)} s; times are listed in the image labels.`)

    // Speech with word times, made locally (kept once made). Without it the frames are still used.
    if (o.transcribe && info.audio && !(v.transcript?.source === 'faster-whisper')) io.progress?.(`Transcribing video ${i + 1} of ${skill.videos.length} on this Mac…`)
    const sp = await speech(skill, v, info.audio, covered, o.transcribe, io, local, o.signal)
    entry.transcript = sp.state
    entry.transcriptNote = sp.note
    if (sp.text) transcripts.push(`Video ${i + 1} "${name}" ${sp.text}`)
    if (['unavailable', 'failed', 'pending'].includes(sp.state))
      gaps.push(`Video "${name}": no transcript (${sp.state === 'pending' ? 'not made yet' : sp.note}); the frames alone were used for what is said.`)
    if (sp.state === 'no-speech') gaps.push(`Video "${name}": no speech was found.`)
  }
  if (skill.videos.length) gaps.push(AUDIO_NOTE)

  // The text that goes with the images.
  const lines: string[] = []
  lines.push(`Skill: "${skill.name}"${project ? ` (project "${project.name}")` : ''}.`)
  if (project?.instructions.trim()) lines.push(`Project instructions (this project's creative rules):\n${project.instructions.trim()}`)
  if (skill.instructions?.trim()) lines.push(`## The editor's instructions for this skill (what they want learned from these references, in their words)\n${skill.instructions.trim()}`)
  lines.push(`## Inspiration board: ${skill.board.length} screenshot(s), ${boardAt.size} attached as images 1–${boardAt.size}`)
  if (!skill.categories.length) lines.push('No categories yet: the screenshots are ungrouped.')
  for (const c of skill.categories) {
    const at = c.shots.map((f) => boardAt.get(f)).filter((n): n is number => n !== undefined)
    lines.push(`### Category "${c.name}": images ${at.join(', ') || 'none attached'}${c.shots.length > at.length ? ` (${c.shots.length - at.length} not attached)` : ''}\nWhat I liked and how to apply it: ${c.notes.trim() || '(no notes)'}`)
  }
  const loose = [...boardAt].filter(([f]) => !skill.categories.some((c) => c.shots.includes(f))).map(([, n]) => n)
  if (loose.length) lines.push(`Screenshots in no category: images ${loose.join(', ')}.`)
  if (skill.videos.length) {
    lines.push(`## Reference videos: ${skill.videos.length}\nThe original videos are a separate input from the categories: they show how each edit changes over time. Frames, in time order:`)
    lines.push(...frameLines, ...transcripts)
  } else lines.push('## Reference videos: none added.')
  lines.push(`## Audio\n${AUDIO_NOTE}`)
  lines.push(`## Coverage (worked out by the app, not by you)\n${gaps.length ? gaps.map((g) => `- ${g}`).join('\n') : '- Everything on the board and every video was included.'}`)
  return { images, text: lines.join('\n\n'), coverage: cov }
}

// "Check inputs": what a draft would send, without sending anything (or spending credits).
export async function skillInputs(id: string, modelId?: string): Promise<SkillInputs> {
  const skill = getSkill(id)
  const model = pickModel(modelId)
  const g = await gather(skill, projectOf(skill), { model, transcribe: false })
  return { images: g.images.map((i) => i.label), text: g.text, coverage: g.coverage }
}

// The editor's instructions for what to learn. Only this field changes: the draft and the approved rules stay as they are
// until a new draft is made and approved.
export const setInstructions = (id: string, text: string) =>
  change(id, (s) => {
    s.instructions = text.trim() || undefined
  })

// The language spoken in the videos ('' = detected automatically). Transcripts made for another setting are made again.
export const setLanguage = (id: string, language: string) =>
  change(id, (s) => {
    if (language && !/^[a-z]{2,3}$/.test(language)) throw new Error('Unknown language.')
    s.language = language || undefined
  })

// "Transcribe": makes (or reuses) the local transcript of every video that has sound, without frames or a draft.
export async function transcribeVideos(id: string, io: Io = {}) {
  if (drafting.has(id)) throw new Error('This skill is busy. Wait for it to finish.')
  const skill = getSkill(id)
  const ctrl = new AbortController()
  drafting.set(id, ctrl)
  const local: Local = {}
  const results: { name: string; state: Speech['state']; note?: string }[] = []
  try {
    for (const [i, v] of skill.videos.entries()) {
      if (!existsSync(pathOf(v.file))) { results.push({ name: v.file.name, state: 'skipped', note: 'the file is missing from the uploads folder' }); continue }
      const info = await probe(pathOf(v.file))
      v.seconds = info.seconds
      v.hasAudio = info.audio
      if (!info.seconds) { results.push({ name: v.file.name, state: 'skipped', note: 'its length could not be read' }); continue }
      io.progress?.(`Transcribing video ${i + 1} of ${skill.videos.length} on this Mac…`)
      const sp = await speech(skill, v, info.audio, Math.min(info.seconds, ANALYZE_SECONDS), true, io, local, ctrl.signal)
      results.push({ name: v.file.name, state: sp.state, note: sp.note })
    }
  } finally {
    local.session?.close()
    drafting.delete(id)
  }
  const out = change(id, (fresh) => {
    for (const v of skill.videos) {
      const f = fresh.videos.find((x) => x.file.file === v.file.file)
      if (f) Object.assign(f, { seconds: v.seconds, hasAudio: v.hasAudio, transcript: v.transcript })
    }
  })
  return { skill: out, results }
}

// --- Drafting ---

const SYSTEM = [
  'You help a short-form video editor turn a collection of references into a reusable editing skill for future Reels.',
  'The editor collects Instagram videos, screenshots them, groups screenshots into named categories and writes what they liked about each group.',
  'You get: (1) the whole inspiration board as images; (2) their category notes, the primary statement of which creative choices to carry into future videos; (3) frames sampled from the original videos in time order, with a word-timed transcript of any speech (made automatically, so words can be wrong and word times are estimates: treat triggers as approximate), so you can see how an edit changes while a sentence is spoken.',
  'The board and the videos are separate, complementary inputs: a category does not need to link to a video or a time.',
  'The editor may also write instructions saying what to learn from the references. Follow them: they decide what to focus on and what to carry into the rules. They do not replace the evidence: if the references do not show something the instructions ask about, say so in the summary instead of inventing it.',
  'Ground every rule in this evidence and say when you are inferring from sparse frames. You were not given audio: never claim to have heard music or sound effects. If the coverage section lists gaps, respect them and report them; do not fill them with guesses.',
  'Reply with one JSON object and nothing else: {"rules": string, "example": string, "summary": string, "changes": string}.',
  'rules: markdown with practical, concrete imperatives (use seconds and which spoken words trigger a change) under headings for Visual beats, Transitions, Narration-synced animation, Captions, and any other pattern the references support (for example Fonts, Colour, Pacing). Keep it under 600 words.',
  'example: one short invented narration line (in the language of the notes or videos) and how it becomes an edit: for each spoken word or phrase, the time it starts, what is on screen and what changes.',
  'summary: 4 to 8 short lines: which inputs you used, what was not covered (copy the gaps that matter), and one line starting "I can review:" listing what you could check in a future video against these rules (only checks the rules support).',
  'changes: for a revision, a short list of what you changed and why; otherwise an empty string.',
  'Write in the language of the editor\'s notes.',
].join('\n')

const pickModel = (id?: string) => (id && DRAFT_MODELS.some((m) => m.id === id) ? id : DRAFT_MODELS[0].id)
// Drafting is Claude on your own Anthropic key; there is no fallback to another provider. Checked before any frames are made.
function needKey() {
  if (!hasClaudeKey()) throw new Error('Drafting needs your Claude key. Add your Claude key in Settings.')
}

function readDraft(text: string): SkillText & { changes: string } {
  const a = text.indexOf('{')
  const b = text.lastIndexOf('}')
  let o: any
  try { o = JSON.parse(text.slice(a, b + 1)) } catch { throw new Error('The model’s draft wasn’t readable. Try again.') }
  const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const out = { rules: s(o.rules), example: s(o.example), summary: s(o.summary), changes: s(o.changes) }
  if (!out.rules) throw new Error('The draft came back with no rules. Try again.')
  if (!out.example) throw new Error('The draft came back without a narration example. Try again.')
  return out
}

const drafting = new Map<string, AbortController>()
export const stopDraft = (id: string) => drafting.get(id)?.abort()
const projectOf = (s: Skill) => listProjects().find((p) => p.id === s.projectId)

export async function draftSkill(id: string, o: { model?: string; feedback?: string }, io: Io = {}): Promise<Skill> {
  if (drafting.has(id)) throw new Error('This skill is already being drafted.')
  const skill = getSkill(id)
  if (!skill.board.length && !skill.videos.length) throw new Error('Add screenshots or reference videos first.')
  const model = pickModel(o.model)
  needKey()
  const ctrl = new AbortController()
  drafting.set(id, ctrl)
  try {
    const g = await gather(skill, projectOf(skill), { model, transcribe: true, io, signal: ctrl.signal })
    if (ctrl.signal.aborted) throw new Error('Stopped.')
    // Keep the transcripts and lengths learned, without overwriting edits made while frames were being made.
    change(id, (fresh) => {
      for (const v of skill.videos) {
        const f = fresh.videos.find((x) => x.file.file === v.file.file)
        if (f) Object.assign(f, { seconds: v.seconds, hasAudio: v.hasAudio, transcript: v.transcript })
      }
    })
    const saved = skill.saved
    const refs = [...skill.board.map((b) => ({ file: b.file, name: b.name })), ...skill.videos.map((v) => ({ file: v.file.file, name: v.file.name }))]
    const added = saved ? refs.filter((r) => !saved.refs.includes(r.file)).map((r) => r.name) : []
    const feedback = o.feedback?.trim()
    const user = [
      g.text,
      saved && `## The current saved skill (approved by the editor)\nRules:\n${saved.rules}\n\nExample:\n${saved.example}\n\nThis is a revision: return the complete updated skill. Keep rules that still hold. If the editor explicitly changes a preference, replace the matching rule instead of keeping both. Put a short list of what changed in "changes".${added.length ? `\nAdded since it was saved: ${added.join(', ')}.` : ''}`,
      feedback && `## The editor's feedback\n${feedback}`,
    ].filter(Boolean).join('\n\n')
    io.progress?.(`Asking ${chatModel(model).label} (${g.images.length} images)…`)
    const reply = await (io.ask ?? complete)(model, SYSTEM, user, ctrl.signal, g.images.map((i) => i.ref), true)
    const d = readDraft(reply)
    return change(id, (fresh) => {
      fresh.draft = { rules: d.rules, example: d.example, summary: d.summary, at: Date.now(), model, kind: saved ? 'revision' : 'new', feedback, instructions: skill.instructions?.trim() || undefined, changes: d.changes || undefined, coverage: g.coverage }
    })
  } finally {
    drafting.delete(id)
  }
}

// --- Review and approval ---

const TEMPLATE = '## Visual beats\n\n## Transitions\n\n## Narration-synced animation\n\n## Captions\n'
// A draft written (or edited) by hand: no model, no key. A saved skill's text is the starting point.
export const startManual = (id: string) =>
  change(id, (s) => {
    s.draft = { ...(s.saved ? { rules: s.saved.rules, example: s.saved.example, summary: s.saved.summary } : { rules: TEMPLATE, example: '', summary: '' }), at: Date.now(), model: 'manual', kind: 'manual' }
  })
export const editDraft = (id: string, t: SkillText) =>
  change(id, (s) => {
    if (!s.draft) throw new Error('There is no draft to edit.')
    s.draft = { ...s.draft, rules: t.rules, example: t.example, summary: t.summary }
  })
export const discardDraft = (id: string) => change(id, (s) => void (s.draft = undefined))

// Approving makes the draft the skill. Until then the previously saved rules stay as they were.
export async function approveDraft(id: string, note?: string) {
  const out = change(id, (s) => {
    const d = s.draft
    if (!d) throw new Error('There is no draft to save.')
    if (!d.rules.trim()) throw new Error('The rules are empty.')
    const label = note?.trim() || (d.kind === 'manual' ? (s.saved ? 'Edited by hand' : 'Written by hand') : d.kind === 'revision' ? `Revision${d.changes ? `: ${clean(d.changes).slice(0, 120)}` : ''}` : s.saved ? 'Drafted again' : 'First version')
    s.saved = { rules: d.rules.trim(), example: d.example.trim(), summary: d.summary.trim(), at: Date.now(), refs: [...s.board.map((b) => b.file), ...s.videos.map((v) => v.file.file)] }
    s.history = [{ at: s.saved.at, note: label, rules: s.saved.rules }, ...s.history].slice(0, HISTORY)
    s.draft = undefined
  })
  await writeMirror(out)
  return out
}

// --- Where it lives ---

const skillDir = (id: string) => join(dirs.root, 'skills', id)
export const skillFile = (id: string) => join(skillDir(id), 'SKILL.md')
export const whereIs = (id: string): SkillWhere => ({ database: join(dirs.root, 'locco.db'), skillFile: skillFile(id), skillFileExists: existsSync(skillFile(id)), uploads: dirs.uploads })

// A readable copy of the saved skill, rewritten each time it is approved: the rules, the categories' notes and where each
// reference is stored.
export async function writeMirror(s: Skill) {
  if (!s.saved) return
  const project = projectOf(s)
  const d = (t: number) => new Date(t).toISOString().slice(0, 16).replace('T', ' ')
  const text = [
    '---', `name: ${s.name}`, `project: ${project?.name ?? ''}`, `saved: ${new Date(s.saved.at).toISOString()}`, '---', '',
    `# ${s.name}`, '', '## Rules', '', s.saved.rules, '', '## Example', '', s.saved.example, '', '## Review summary', '', s.saved.summary, '',
    ...(s.instructions?.trim() ? ['## Skill instructions', '', s.instructions.trim(), ''] : []),
    '## Categories', '', ...(s.categories.length ? s.categories.flatMap((c) => [`### ${c.name}`, c.notes.trim() || '(no notes)', `Screenshots: ${c.shots.map((f) => s.board.find((b) => b.file === f)?.name ?? f).join(', ') || 'none'}`, '']) : ['(none)', '']),
    '## References', '', `Stored in ${dirs.uploads}`, '',
    ...s.board.map((b) => `- screenshot "${b.name}" → ${b.file}`), ...s.videos.map((v) => `- video "${v.file.name}" → ${v.file.file}`), '',
    '## Revision history', '', ...s.history.map((h) => `- ${d(h.at)} ${h.note}`), '',
  ].join('\n')
  await mkdir(skillDir(s.id), { recursive: true })
  await writeFile(skillFile(s.id), text)
}
