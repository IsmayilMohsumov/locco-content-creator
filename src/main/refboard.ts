// Reference Board: videos you import, a gallery of one thumbnail per second, and the frames you pick from them. All local: ffmpeg
// on this Mac, no API and no key. Videos are copied into locco's uploads folder by the usual import (so they stay if you move the
// original); thumbnails are small JPEGs made in the background; a picked frame is saved once, at the video's own resolution.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Attachment, RefBoardInfo, RefBoardView, RefCategory, RefExport, RefFrame, RefVideo, RefVideoPrompt, MapPreviewState } from '../shared/types'
import { db, dirs } from './db'
import { boardsPath, pathOf } from './media'
import { ffmpeg, probe, run } from './series'
const smallOf = (file: string) => file.replace(/\.jpg$/, '-s.jpg')

export const MAX_GOAL = 2000
export const SCOPE = 'refboard' // the scope the window gives the files it imports for this page
type Stored = { id: string; boardId?: string; file: Attachment; seconds: number; addedAt: number; count?: number } // count: thumbnails made, once finished

// ffmpeg numbers its files from 1, so the thumbnail of second t is file t + 1.
const thumbName = (id: string, t: number) => `refthumb-${id}-${t + 1}.jpg`
const totalOf = (s: Stored) => s.count ?? Math.max(1, Math.ceil(s.seconds - 0.001))
const stored = (): Stored[] => (db.prepare('SELECT data, board_id FROM ref_videos ORDER BY added_at, rowid').all() as { data: string; board_id: string | null }[]).map((r) => ({ ...JSON.parse(r.data), boardId: r.board_id ?? undefined }))
const storedOne = (id: string) => stored().find((v) => v.id === id)
// The board id is its own column; the rest of a video is JSON.
const save = (s: Stored) => { const { boardId, ...rest } = s; db.prepare('INSERT INTO ref_videos (id, data, added_at, board_id) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(s.id, JSON.stringify(rest), s.addedAt, boardId ?? null) }

// --- Thumbnails ---

const made = new Map<string, number>() // thumbnails finished so far, for jobs running now
const jobs = new Map<string, Promise<void>>()
const waiting: (() => void)[] = []
let active = 0
export let onProgress: (videoId: string, done: number, total: number) => void = () => {}
export const setProgressListener = (f: typeof onProgress) => (onProgress = f)

// How many thumbnails exist on disk (a thumbnail still being written isn't counted).
function onDisk(s: Stored) {
  let n = 0
  while (n < totalOf(s) && existsSync(join(dirs.media, thumbName(s.id, n)))) n++
  return n
}
const ready = (s: Stored) => (s.count !== undefined ? s.count : made.get(s.id) ?? onDisk(s))

// One ffmpeg run makes every thumbnail of a video (one a second, the first at 00:00); at most two videos at a time. Safe to call
// again: a video already being made, or already done, is left alone.
export function ensureThumbs(id: string) {
  const s = storedOne(id)
  if (!s || s.count !== undefined || jobs.has(id)) return
  const job = new Promise<void>((resolve) => {
    const start = () => {
      active++
      void makeThumbs(s).finally(() => { active--; jobs.delete(id); made.delete(id); waiting.shift()?.(); resolve() })
    }
    active < 2 ? start() : waiting.push(start)
  })
  jobs.set(id, job)
}

async function makeThumbs(s: Stored) {
  const total = totalOf(s)
  made.set(s.id, 0)
  await new Promise<void>((resolve) => {
    const child = spawn(ffmpeg(), ['-y', '-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', '-i', pathOf(s.file), '-an', '-vf', 'fps=1,scale=240:-2', '-frames:v', String(total), '-q:v', '5', '-start_number', '1', join(dirs.media, `refthumb-${s.id}-%d.jpg`)], { stdio: ['ignore', 'pipe', 'ignore'] })
    let buf = ''
    child.stdout.on('data', (d: Buffer) => {
      buf += d
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        const m = /^frame=(\d+)/.exec(buf.slice(0, i))
        buf = buf.slice(i + 1)
        // A frame is only counted once the next one has started, so a half-written file is never shown.
        if (m && Number(m[1]) - 1 > (made.get(s.id) ?? 0)) { made.set(s.id, Number(m[1]) - 1); onProgress(s.id, Number(m[1]) - 1, total) }
      }
    })
    child.on('error', () => resolve())
    child.on('close', () => resolve())
  })
  const got = onDisk(s)
  if (got > 0) save({ ...s, count: got }) // finished: the exact number of thumbnails is kept
  onProgress(s.id, got, got || total)
}

// --- Boards ---

type BoardRow = { id: string; name: string; goal: string | null; last_export: string | null; video_prompt: string | null; map_preview: string | null; folder: string | null; created_at: number; updated_at: number }
const boardRow = (id: string) => {
  const r = db.prepare('SELECT * FROM ref_boards WHERE id = ?').get(id) as BoardRow | undefined
  if (!r) throw new Error('That board no longer exists.')
  return r
}
const touch = (id: string) => db.prepare('UPDATE ref_boards SET updated_at = ? WHERE id = ?').run(Date.now(), id)
const cleanName = (name: string) => String(name ?? '').trim().replace(/\s+/g, ' ').slice(0, 80)
function uniqueName(name: string, exceptId?: string) {
  if (!name) throw new Error('Give the board a name.')
  if ((db.prepare('SELECT id, name FROM ref_boards').all() as { id: string; name: string }[]).some((b) => b.id !== exceptId && b.name.toLowerCase() === name.toLowerCase())) throw new Error('Another board already has that name.')
  return name
}

// The saved boards, oldest first. There is always at least one: a profile with nothing gets an empty "My Reference Board".
export function listBoards(): RefBoardInfo[] {
  if (!db.prepare('SELECT 1 FROM ref_boards LIMIT 1').get()) {
    const now = Date.now()
    db.prepare("INSERT OR IGNORE INTO ref_boards (id, name, goal, created_at, updated_at) VALUES ('legacy-board', 'My Reference Board', '', ?, ?)").run(now, now)
  }
  const videos = stored()
  return (db.prepare('SELECT * FROM ref_boards ORDER BY created_at, rowid').all() as BoardRow[]).map((b): RefBoardInfo => {
    const mine = videos.filter((v) => v.boardId === b.id).map((v) => v.id)
    return {
      id: b.id, name: b.name, updatedAt: b.updated_at, videos: mine.length,
      categories: (db.prepare('SELECT count(*) AS n FROM ref_categories WHERE board_id = ?').get(b.id) as { n: number }).n,
      frames: mine.reduce((n, id) => n + (db.prepare('SELECT count(*) AS n FROM ref_frames WHERE video_id = ?').get(id) as { n: number }).n, 0),
    }
  })
}
// A new board starts empty. Everything about it is saved as you work, from the first change.
export function createBoard(name: string) {
  const n = uniqueName(cleanName(name))
  const id = randomUUID(), now = Date.now()
  db.prepare("INSERT INTO ref_boards (id, name, goal, created_at, updated_at) VALUES (?, ?, '', ?, ?)").run(id, n, now, now)
  return listBoards().find((b) => b.id === id)!
}
export function renameBoard(id: string, name: string) {
  boardRow(id)
  db.prepare('UPDATE ref_boards SET name = ?, updated_at = ? WHERE id = ?').run(uniqueName(cleanName(name), id), Date.now(), id)
  return listBoards()
}
// The board's goal: kept as typed (only trailing blanks trimmed), local, saved with its board.
export function saveGoal(boardId: string, text: string) {
  boardRow(boardId)
  const goal = String(text ?? '').replace(/\s+$/, '')
  if (goal.length > MAX_GOAL) throw new Error(`The goal is too long (over ${MAX_GOAL} characters).`)
  db.prepare('UPDATE ref_boards SET goal = ?, updated_at = ? WHERE id = ?').run(goal, Date.now(), boardId)
  return view(boardId)
}
// The latest export of a board, kept with it (what the PDF's goal was, so the prompt can be rebuilt exactly).
export function saveExport(boardId: string, e: RefExport) {
  boardRow(boardId)
  db.prepare('UPDATE ref_boards SET last_export = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(e), Date.now(), boardId)
}

// The board's idea, skill name and video prompt, kept with it (typed text is saved as you work; a generated prompt is saved by the main
// process to the board it was generated for).
export const MAX_IDEA = 4000
export function saveVideoPrompt(boardId: string, v: { idea: string; skill: string; prompt: string }) {
  boardRow(boardId)
  const idea = String(v.idea ?? '').replace(/\s+$/, ''), skill = String(v.skill ?? '').trim(), prompt = String(v.prompt ?? '')
  if (idea.length > MAX_IDEA || prompt.length > 20000 || skill.length > 80) throw new Error('That text is too long to save.')
  const value: RefVideoPrompt = { idea, skill, prompt, at: Date.now() }
  db.prepare('UPDATE ref_boards SET video_prompt = ?, updated_at = ? WHERE id = ?').run(idea || skill || prompt ? JSON.stringify(value) : null, value.at, boardId)
  return view(boardId)
}

// Checks that make every read and write belong to the board it names: a video, frame or category of another board is refused.
const videoIn = (boardId: string, videoId: string) => {
  const v = stored().find((x) => x.id === videoId)
  if (!v || v.boardId !== boardId) throw new Error('That video isn’t on this board.')
  return v
}
const frameIn = (boardId: string, frameId: string) => {
  const r = db.prepare('SELECT video_id, file FROM ref_frames WHERE id = ?').get(frameId) as { video_id: string; file: string } | undefined
  if (!r || stored().find((v) => v.id === r.video_id)?.boardId !== boardId) return undefined
  return r
}

// The board's map preview as saved. A video whose file has gone is left out, so the window never offers one that can't play.
function mapState(json: string | null): MapPreviewState | undefined {
  if (!json) return undefined
  const m = JSON.parse(json) as MapPreviewState
  if (m.video && !existsSync(join(dirs.media, m.video.file))) delete m.video
  return m
}
export const readMapPreview = (boardId: string): MapPreviewState | undefined => mapState((boardRow(boardId) as BoardRow).map_preview)
export function saveMapPreview(boardId: string, m: MapPreviewState) {
  boardRow(boardId)
  db.prepare('UPDATE ref_boards SET map_preview = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(m), Date.now(), boardId)
}

// --- Reading ---

export function view(boardId: string): RefBoardView {
  const b = boardRow(boardId)
  const videos = stored().filter((v) => v.boardId === boardId)
  for (const s of videos) if (s.count === undefined) ensureThumbs(s.id) // picks up videos whose thumbnails were interrupted
  const ids = new Set(videos.map((v) => v.id))
  const frames = (db.prepare('SELECT * FROM ref_frames').all() as any[]).filter((r) => ids.has(r.video_id))
    .map((r): RefFrame => ({ id: r.id, videoId: r.video_id, t: r.t, file: r.file, small: existsSync(join(dirs.media, smallOf(r.file))) ? smallOf(r.file) : undefined, addedAt: r.added_at }))
    .sort((a, b) => videos.findIndex((v) => v.id === a.videoId) - videos.findIndex((v) => v.id === b.videoId) || a.t - b.t)
  const members = db.prepare('SELECT category_id, frame_id FROM ref_category_frames').all() as { category_id: string; frame_id: string }[]
  return {
    id: b.id, name: b.name, goal: b.goal ?? '', lastExport: b.last_export ? (JSON.parse(b.last_export) as RefExport) : undefined,
    videoPrompt: b.video_prompt ? (JSON.parse(b.video_prompt) as RefVideoPrompt) : undefined,
    mapPreview: mapState(b.map_preview),
    videos: videos.map((s): RefVideo => ({ id: s.id, file: s.file, seconds: s.seconds, addedAt: s.addedAt, thumbs: ready(s), total: totalOf(s) })),
    // In the order of the videos, then by second: saving a frame takes a moment, so click order isn't a stable order.
    frames,
    // A category lists its frames the same way, so each video's frames read in time order.
    categories: (db.prepare('SELECT * FROM ref_categories WHERE board_id = ? ORDER BY created_at, rowid').all(boardId) as any[]).map((c): RefCategory => ({
      id: c.id, name: c.name, notes: c.notes, createdAt: c.created_at,
      frameIds: frames.filter((f) => members.some((m) => m.category_id === c.id && m.frame_id === f.id)).map((f) => f.id),
    })),
  }
}

// --- Videos ---

// Videos the window has just imported (copied into uploads under this page's scope), added to the board that was open when the import
// began. A video already on that board is not added twice (the same file can be on several boards, each with its own frames).
export async function addVideos(boardId: string, files: Attachment[]) {
  boardRow(boardId)
  for (const a of files) {
    if (!a.mime.startsWith('video/')) throw new Error('Only videos can be added here.')
    if (!db.prepare('SELECT 1 FROM upload_scopes WHERE file = ? AND scope = ?').get(a.file, SCOPE)) throw new Error('That file wasn’t imported for the Reference Board.')
    if (stored().some((v) => v.boardId === boardId && v.file.kind === 'uploads' && v.file.file === a.file)) continue
    const seconds = (await probe(pathOf({ kind: 'uploads', file: a.file }))).seconds
    if (!seconds) throw new Error(`“${a.name}” couldn’t be read as a video.`)
    const s: Stored = { id: randomUUID(), boardId, file: { kind: 'uploads', file: a.file, name: a.name, mime: a.mime }, seconds, addedAt: Date.now() }
    save(s)
    ensureThumbs(s.id)
  }
  touch(boardId)
  return view(boardId)
}

// --- A board's folder ---

// A folder name safe in Finder and in a path: no slashes or colons or control characters, no leading dots.
const folderName = (name: string) => name
  .replace(/[\/\\:]+/g, ' - ') // a slash or colon reads as a separator
  .replace(/["*?<>|\u0000-\u001f]+/g, '') // other characters Finder or the path can't take are dropped
  .replace(/\s+/g, ' ').replace(/( - )+/g, ' - ').replace(/^[.\s-]+|[.\s-]+$/g, '').slice(0, 60).trim() || 'Board'
// Each board keeps its videos from Instagram in its own folder inside "Reference Boards", named like the board when the folder is first
// made (with the board's short id added if that name is already taken, by another board or by anything on disk). The name is stored
// with the board and never changes, so renaming a board can't move or break its files, and two boards can never share a folder.
export function boardFolder(boardId: string) {
  const b = boardRow(boardId)
  if (b.folder) return b.folder
  const taken = (db.prepare('SELECT folder FROM ref_boards WHERE folder IS NOT NULL').all() as { folder: string }[]).map((r) => r.folder.toLowerCase())
  let name = folderName(b.name)
  if (taken.includes(name.toLowerCase()) || existsSync(join(dirs.boards, name))) name = `${name} (${boardId.slice(0, 8)})`
  db.prepare('UPDATE ref_boards SET folder = ? WHERE id = ?').run(name, boardId)
  return name
}

// Adds a finished, QuickTime-compatible video to a board by copying it into that board's folder as `name`. Importing the same Reel again
// into the same board finds the video that is already there and adds nothing; a file left in the folder after its video was removed from
// the board is reused. Nothing is added unless the file can be read as a video.
export async function addBoardVideo(boardId: string, src: string, name: string) {
  boardRow(boardId)
  const rel = `${boardFolder(boardId)}/${name}`
  const dest = boardsPath(rel)
  const existing = stored().find((v) => v.boardId === boardId && v.file.kind === 'boards' && v.file.file === rel)
  let created = false
  if (!existing || !existsSync(dest)) {
    mkdirSync(dirname(dest), { recursive: true })
    copyFileSync(src, `${dest}.part`)
    renameSync(`${dest}.part`, dest)
    created = true
  }
  if (!existing) {
    const seconds = (await probe(dest)).seconds
    if (!seconds) { if (created) rmSync(dest, { force: true }); throw new Error(`“${name}” couldn’t be read as a video.`) }
    const s: Stored = { id: randomUUID(), boardId, file: { kind: 'boards', file: rel, name, mime: 'video/mp4' }, seconds, addedAt: Date.now() }
    save(s)
    ensureThumbs(s.id)
  }
  touch(boardId)
  return view(boardId)
}

// Where a video really is, for "Show in Finder"; a clear error if the file is gone.
export function revealPath(boardId: string, videoId: string) {
  const s = videoIn(boardId, videoId)
  const p = pathOf(s.file)
  if (!existsSync(p)) throw new Error(`“${s.file.name}” isn’t at its saved place any more (${p}). It may have been moved or deleted.`)
  return p
}

// Takes a video off its board with its thumbnails and picked frames. The copy in uploads stays while any board still uses the file.
export function removeVideo(boardId: string, id: string) {
  const s = videoIn(boardId, id)
  for (const f of db.prepare('SELECT file FROM ref_frames WHERE video_id = ?').all(id) as { file: string }[]) (rmSync(join(dirs.media, f.file), { force: true }), rmSync(join(dirs.media, smallOf(f.file)), { force: true }))
  db.prepare('DELETE FROM ref_category_frames WHERE frame_id IN (SELECT id FROM ref_frames WHERE video_id = ?)').run(id)
  db.prepare('DELETE FROM ref_frames WHERE video_id = ?').run(id)
  db.prepare('DELETE FROM ref_videos WHERE id = ?').run(id)
  for (let t = 0; t <= totalOf(s); t++) rmSync(join(dirs.media, thumbName(id, t)), { force: true })
  // The copy in uploads stays while any board still uses it. A video in a board's folder is never deleted: it is your file.
  if (s.file.kind === 'uploads' && !stored().some((v) => v.file.kind === 'uploads' && v.file.file === s.file.file)) db.prepare('DELETE FROM upload_scopes WHERE file = ? AND scope = ?').run(s.file.file, SCOPE)
  touch(boardId)
  return view(boardId)
}

// --- Picked frames ---

const picking = new Set<string>()
// Saves the frame the player is showing at `ms` milliseconds: the last frame at or before that time (what a player displays), at the
// video's own size, with a small preview. The frame's own time (which can be a few milliseconds before `ms`) is what is stored and
// shown, so the label is the real capture timestamp. The same frame can't be picked twice.
export async function addFrame(boardId: string, videoId: string, ms: number) {
  const s = videoIn(boardId, videoId)
  if (!Number.isInteger(ms) || ms < 0 || ms > s.seconds * 1000) throw new Error('That position is outside the video.')
  if (picking.has(videoId)) throw new Error('Still saving the last frame. Try again in a moment.')
  picking.add(videoId)
  const tmp = join(dirs.media, `refframe-${randomUUID()}.jpg`)
  try {
    // Seek a little before, keep the original timestamps, drop every frame after `ms`; each kept frame overwrites the file, so the
    // last one written is the wanted frame, and showinfo says when it was.
    const T = (ms / 1000).toFixed(3)
    const { stderr } = await run(ffmpeg(), ['-y', '-hide_banner', '-nostats', '-copyts', '-ss', Math.max(0, ms / 1000 - 0.6).toFixed(3), '-i', pathOf(s.file),
      '-vf', `select='lte(t,${T}+0.0005)',showinfo`, '-fps_mode', 'passthrough', '-q:v', '2', '-update', '1', tmp])
    const times = [...String(stderr).matchAll(/pts_time:(-?[\d.]+)/g)]
    if (!times.length || !existsSync(tmp)) throw new Error('That frame couldn’t be saved. Try a position a little later.')
    const at = Math.max(0, Math.round(Number(times.at(-1)![1]) * 1000))
    if (db.prepare('SELECT 1 FROM ref_frames WHERE video_id = ? AND t = ?').get(videoId, at)) throw new Error('That frame is already selected.')
    const file = `refframe-${videoId}-${at}.jpg`
    renameSync(tmp, join(dirs.media, file))
    await run(ffmpeg(), ['-y', '-hide_banner', '-loglevel', 'error', '-i', join(dirs.media, file), '-vf', 'scale=240:-2', '-q:v', '5', join(dirs.media, smallOf(file))])
    db.prepare('INSERT INTO ref_frames (id, video_id, t, file, added_at) VALUES (?, ?, ?, ?, ?)').run(randomUUID(), videoId, at, file, Date.now())
  } finally {
    rmSync(tmp, { force: true })
    picking.delete(videoId)
  }
  touch(boardId)
  return view(boardId)
}

export function removeFrame(boardId: string, id: string) {
  const r = frameIn(boardId, id)
  if (r) rmSync(join(dirs.media, r.file), { force: true }), rmSync(join(dirs.media, smallOf(r.file)), { force: true })
  if (r) {
    db.prepare('DELETE FROM ref_category_frames WHERE frame_id = ?').run(id) // taking a frame off the board takes it out of every category
    db.prepare('DELETE FROM ref_frames WHERE id = ?').run(id)
    touch(boardId)
  }
  return view(boardId)
}

// --- Categories ---

const categoryIn = (boardId: string, id: string) => db.prepare('SELECT id FROM ref_categories WHERE id = ? AND board_id = ?').get(id, boardId)

// Creates a category (no id) or updates one: its name, its note and which frames are in it. The frames must be on this board (they can
// come from any of its videos); the same frame can be in any number of categories, since a category only lists frame ids.
export function saveCategory(boardId: string, c: { id?: string; name: string; notes: string; frameIds: string[] }) {
  boardRow(boardId)
  if (c.id && !categoryIn(boardId, c.id)) throw new Error('That category no longer exists.')
  const name = c.name.trim().replace(/\s+/g, ' ')
  if (!name) throw new Error('Give the category a name.')
  const all = db.prepare('SELECT id, name FROM ref_categories WHERE board_id = ?').all(boardId) as { id: string; name: string }[]
  if (all.some((x) => x.id !== c.id && x.name.toLowerCase() === name.toLowerCase())) throw new Error('Another category already has that name.')
  const ids = [...new Set(c.frameIds)]
  for (const f of ids) if (!frameIn(boardId, f)) throw new Error('A frame in this category is no longer on this board.')
  if (!c.id && !ids.length) throw new Error('Select at least one frame for the category.')
  const id = c.id ?? randomUUID()
  if (c.id) db.prepare('UPDATE ref_categories SET name = ?, notes = ? WHERE id = ?').run(name, c.notes.trim(), id)
  else db.prepare('INSERT INTO ref_categories (id, name, notes, created_at, board_id) VALUES (?, ?, ?, ?, ?)').run(id, name, c.notes.trim(), Date.now(), boardId)
  db.prepare('DELETE FROM ref_category_frames WHERE category_id = ?').run(id)
  for (const f of ids) db.prepare('INSERT INTO ref_category_frames (category_id, frame_id) VALUES (?, ?)').run(id, f)
  touch(boardId)
  return view(boardId)
}

// Deleting a category leaves its frames in the tray and in any other category.
export function deleteCategory(boardId: string, id: string) {
  if (categoryIn(boardId, id)) {
    db.prepare('DELETE FROM ref_category_frames WHERE category_id = ?').run(id)
    db.prepare('DELETE FROM ref_categories WHERE id = ?').run(id)
    touch(boardId)
  }
  return view(boardId)
}
