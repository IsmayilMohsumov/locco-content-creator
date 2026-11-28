// Reference Board: import a public Instagram Reel with yt-dlp, run locally on this Mac. The download goes into a temporary folder,
// then through the page's usual video import (copied into Locco's uploads, added to the board); the temporary folder is always
// removed, on success, failure and cancel. No Claude or other API is involved; only Instagram (through yt-dlp) is contacted, and
// GitHub when you ask Locco to install yt-dlp.
import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, chmodSync, renameSync, createWriteStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import type { RefBoardView } from '../shared/types'
import { dirs } from './db'
import { addVideos, SCOPE, view } from './refboard'
import { ffmpeg } from './series'
import { saveUpload } from './media'
import { normalizeVideo } from './normalize'

const run = promisify(execFile)
const toolsDir = () => join(dirs.root, 'tools')
const ownCopy = () => join(toolsDir(), 'yt-dlp')
const RELEASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download'

// Where yt-dlp may be: LOCCO_YTDLP (used by automated checks), Locco's own copy, Homebrew, ~/.local/bin, then PATH.
export function ytdlpPath() {
  const dirsOnPath = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const candidates = [process.env.LOCCO_YTDLP, ownCopy(), '/opt/homebrew/bin/yt-dlp', '/usr/local/bin/yt-dlp', join(homedir(), '.local/bin/yt-dlp'), ...dirsOnPath.map((d) => join(d, 'yt-dlp'))]
  return candidates.find((p): p is string => !!p && existsSync(p) && statSync(p).isFile())
}

export async function ytdlpStatus(): Promise<{ found: boolean; path?: string; version?: string }> {
  const path = ytdlpPath()
  if (!path) return { found: false }
  // It is installed if the file is there; the version is only for show (the first run of a fresh copy can be slow).
  const version = await run(path, ['--version'], { timeout: 30_000 }).then((r) => r.stdout.trim(), () => undefined)
  return { found: true as const, path, version }
}

// Downloads the official standalone yt-dlp for macOS from its GitHub release into Locco's own folder. Only when you press Install.
// The file is checked against the SHA2-256SUMS published with the same release before it is made executable.
export async function installYtdlp(progress: (text: string) => void) {
  mkdirSync(toolsDir(), { recursive: true })
  const part = `${ownCopy()}.part`
  try {
    progress('Looking up the official release…')
    const sums = await fetch(`${RELEASE}/SHA2-256SUMS`).then((r) => (r.ok ? r.text() : Promise.reject(new Error(`GitHub answered ${r.status}`))))
    const want = sums.split('\n').map((l) => l.trim().split(/\s+/)).find(([, f]) => f === 'yt-dlp_macos')?.[0]
    if (!want) throw new Error('The release has no macOS build listed.')
    const res = await fetch(`${RELEASE}/yt-dlp_macos`)
    if (!res.ok || !res.body) throw new Error(`GitHub answered ${res.status}`)
    const total = Number(res.headers.get('content-length')) || 0
    let got = 0
    const hash = createHash('sha256')
    const body = Readable.fromWeb(res.body as any)
    body.on('data', (d: Buffer) => { got += d.length; hash.update(d); progress(total ? `Downloading yt-dlp… ${Math.round((got / total) * 100)}%` : `Downloading yt-dlp… ${(got / 1048576).toFixed(0)} MB`) })
    await pipeline(body, createWriteStream(part))
    if (hash.digest('hex') !== want) throw new Error('The download didn’t match the published checksum, so it was discarded.')
    chmodSync(part, 0o755)
    renameSync(part, ownCopy())
    progress('Checking it runs…')
    const v = await run(ownCopy(), ['--version'], { timeout: 30_000 })
    return { path: ownCopy(), version: v.stdout.trim() }
  } catch (e) {
    rmSync(part, { force: true })
    if (existsSync(ownCopy()) && !(await run(ownCopy(), ['--version'], { timeout: 30_000 }).then(() => true, () => false))) rmSync(ownCopy(), { force: true })
    throw new Error(`Couldn’t install yt-dlp: ${(e as Error).message}. You can also install it yourself with “brew install yt-dlp”.`)
  } finally {
    rmSync(part, { force: true })
  }
}

// A public Reel link: instagram.com/reel/<code>, also /reels/, /p/ and /tv/ posts that hold a video.
export function reelCode(input: string) {
  let u: URL
  try { u = new URL(input.trim()) } catch { return null }
  if (u.protocol !== 'https:' || !/^(www\.)?instagram\.com$/i.test(u.hostname)) return null
  const m = /^\/(?:[\w.]+\/)?(?:reels?|p|tv)\/([A-Za-z0-9_-]{5,})/.exec(u.pathname)
  return m ? { code: m[1], url: `https://www.instagram.com/reel/${m[1]}/` } : null
}

type Job = { child?: ChildProcess; canceled: boolean; boardId?: string }
let current: Job | null = null
export function cancelImport() {
  if (!current) return
  current.canceled = true
  const c = current.child
  // The whole process group, so anything yt-dlp started (ffmpeg, say) stops with it.
  const stop = (sig: NodeJS.Signals) => { try { process.kill(-c!.pid!, sig) } catch { try { c!.kill(sig) } catch {} } }
  if (c?.pid) { stop('SIGTERM'); setTimeout(() => c.exitCode === null && stop('SIGKILL'), 2000) }
}
export class ImportCanceled extends Error { constructor() { super('Import canceled') } }

// Short, readable reason from yt-dlp's last error line.
const reason = (stderr: string) => {
  const line = stderr.split('\n').map((l) => l.trim()).filter((l) => /^ERROR/.test(l)).at(-1) ?? stderr.trim().split('\n').at(-1) ?? ''
  const text = line.replace(/^ERROR:\s*(\[[^\]]+\]\s*)?(\w[\w-]*:\s*)?/, '')
  if (/empty media response|login|log in|cookies|private/i.test(text)) return 'Instagram didn’t share this video without a login (it may be private or removed)'
  return text.slice(0, 140) || 'the download didn’t finish'
}

// Downloads one Reel and adds it to the board. Returns the board and the new video's id. Throws ImportCanceled when stopped.
export const runningImport = () => (current ? { boardId: current.boardId } : null)
export async function importReel(boardId: string, input: string, progress: (text: string, percent?: number) => void): Promise<{ board: RefBoardView; videoId: string }> {
  if (current) throw new Error('An import is already running.')
  const link = reelCode(input)
  if (!link) throw new Error('Paste a link to a public Instagram Reel, like instagram.com/reel/…')
  view(boardId) // the board must exist; the Reel is added to this board whichever board is open when the download ends
  const state: Job = { canceled: false, boardId }
  const stopped = () => state.canceled
  current = state
  const tmp = join(tmpdir(), `locco-ig-${randomUUID()}`)
  try {
    const tool = ytdlpPath()
    if (!tool) throw new Error('yt-dlp isn’t installed on this Mac')
    mkdirSync(tmp, { recursive: true })
    progress('Starting the download…')
    let err = ''
    await new Promise<void>((resolve, reject) => {
      const child = spawn(tool, ['--ignore-config', '--no-warnings', '--no-playlist', '--socket-timeout', '20', '--max-filesize', '500M', '--newline', '--progress',
        '--progress-template', 'download:%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s', '--ffmpeg-location', ffmpeg(),
        '-f', 'bv*[vcodec^=avc1]+ba[acodec^=mp4a]/bv*[vcodec^=avc1]+ba/bv*+ba/b', '--merge-output-format', 'mp4', '-o', join(tmp, 'video.%(ext)s'), link.url], { stdio: ['ignore', 'pipe', 'pipe'], detached: true })
      state.child = child
      let buf = ''
      child.stdout!.on('data', (d: Buffer) => {
        buf += d
        let i: number
        while ((i = buf.indexOf('\n')) >= 0) {
          const m = /^([\d.]+)%\|([^|]*)\|(.*)$/.exec(buf.slice(0, i).trim())
          buf = buf.slice(i + 1)
          if (m) progress(`Downloading… ${Math.round(Number(m[1]))}%${m[2].trim() && !/NA|Unknown/.test(m[2]) ? ` · ${m[2].trim()}` : ''}`, Number(m[1]))
        }
      })
      child.stderr!.on('data', (d: Buffer) => (err = (err + d).slice(-2000)))
      child.on('error', (e) => reject(e))
      child.on('close', (code) => (stopped() ? reject(new ImportCanceled()) : code === 0 ? resolve() : reject(new Error(reason(err)))))
    })
    if (stopped()) throw new ImportCanceled()
    const file = readdirSync(tmp).find((f) => /\.mp4$/i.test(f))
    if (!file) throw new Error('the download produced no video')
    // Whatever Instagram sent, the saved file is MP4 with H.264 (yuv420p) and AAC, so QuickTime opens it. Compatible streams are copied.
    progress('Preparing the video for QuickTime…', 0)
    const fixed = join(tmp, 'normalized.mp4')
    try {
      await normalizeVideo(join(tmp, file), fixed, { onChild: (c) => (state.child = c), stopped, onProgress: (p) => progress(`Preparing the video for QuickTime… ${Math.round(p)}%`, p) })
    } catch (e) {
      if (stopped()) throw new ImportCanceled()
      throw new Error(`couldn’t prepare the video for QuickTime (${(e as Error).message.slice(0, 100)})`)
    }
    if (stopped()) throw new ImportCanceled()
    progress('Adding it to the board…')
    // The page's own import: stored by content in uploads under this page's scope, then added to the board.
    const bytes = await readFile(fixed)
    const att = await saveUpload(`instagram-${link.code}.mp4`, 'video/mp4', bytes, SCOPE)
    const before = new Set(view(boardId).videos.map((v) => v.id))
    const board = await addVideos(boardId, [att])
    const added = board.videos.find((v) => !before.has(v.id)) ?? board.videos.find((v) => v.file.file === att.file)
    if (!added) throw new Error('the video couldn’t be added')
    return { board, videoId: added.id }
  } finally {
    current = null
    rmSync(tmp, { recursive: true, force: true })
  }
}

// A download that was cut short by a crash or a quit leaves its temporary folder; those older than an hour are removed at startup.
export function sweepTemp() {
  try {
    for (const name of readdirSync(tmpdir())) {
      const dir = join(tmpdir(), name)
      if (name.startsWith('locco-ig-') && Date.now() - statSync(dir).mtimeMs > 3_600_000) rmSync(dir, { recursive: true, force: true })
    }
  } catch {}
}
