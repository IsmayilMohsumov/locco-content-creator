// Local speech to text with faster-whisper, used by Skills to transcribe reference videos on this Mac (nothing is uploaded).
// Setup creates a Python virtual environment in locco's data folder, installs faster-whisper into it and downloads the model once.
// Transcription runs in a separate Python process, so the window and the main process stay responsive; one process serves all of a
// draft's videos so the model is loaded once. Word times are estimates: Whisper aligns words from its own attention, not from a
// forced alignment.
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { WHISPER_MODELS } from '../shared/models'
import type { WhisperStatus } from '../shared/types'
import { dirs, getSetting, setSetting } from './db'

const DEFAULT_MODEL = WHISPER_MODELS[0].id
const MIN_PYTHON = [3, 9]
// A GUI app doesn't get the shell's PATH, so look in the usual places. The Xcode command line tools' python3 (3.9) is enough.
const PYTHONS = ['/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/Library/Frameworks/Python.framework/Versions/Current/bin/python3', '/usr/bin/python3']

// LOCCO_WHISPER_DIR moves the environment and models elsewhere (an external drive, say).
const home = () => process.env.LOCCO_WHISPER_DIR || join(dirs.root, 'whisper')
const venvPython = () => join(home(), 'venv', 'bin', 'python')
const script = () => join(home(), 'transcribe.py')
const models = () => join(home(), 'models')
const markerFile = () => join(home(), 'ready.json')
export const chosenModel = () => {
  const m = getSetting('whisperModel')
  return WHISPER_MODELS.some((x) => x.id === m) ? m! : DEFAULT_MODEL
}

// The worker: `--download` fetches the model; `--serve` loads it once and answers one JSON request per line on stdin.
const SCRIPT = `import argparse, json, sys
ap = argparse.ArgumentParser()
ap.add_argument('--model', required=True)
ap.add_argument('--root', required=True)
ap.add_argument('--download', action='store_true')
ap.add_argument('--serve', action='store_true')
a = ap.parse_args()
from faster_whisper import WhisperModel
model = WhisperModel(a.model, device='cpu', compute_type='int8', download_root=a.root, local_files_only=not a.download)
if a.download:
    print(json.dumps({'ok': True}), flush=True)
    sys.exit(0)

def transcribe(audio, language):
    segments, info = model.transcribe(audio, word_timestamps=True, vad_filter=True, language=language or None,
                                      beam_size=5, condition_on_previous_text=False)
    words = []
    for s in segments:
        for w in (s.words or []):
            t = w.word.strip()
            if t:
                words.append({'text': t, 'start': round(float(w.start), 2), 'end': round(float(w.end), 2)})
    return {'language': info.language, 'probability': round(float(info.language_probability), 3), 'duration': float(info.duration), 'words': words}

print(json.dumps({'ready': True}), flush=True)
for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        req = json.loads(line)
        print(json.dumps(transcribe(req['audio'], req.get('language'))), flush=True)
    except Exception as e:
        print(json.dumps({'error': str(e)}), flush=True)
`

const run = promisify(execFile)
async function pythonVersion(py: string) {
  try {
    const { stdout } = await run(py, ['-c', 'import sys; print("%d.%d" % sys.version_info[:2])'], { timeout: 15_000 })
    const [maj, min] = stdout.trim().split('.').map(Number)
    return maj > MIN_PYTHON[0] || (maj === MIN_PYTHON[0] && min >= MIN_PYTHON[1]) ? { py, version: stdout.trim(), minor: maj * 100 + min } : null
  } catch {
    return null
  }
}
// The newest Python 3.9+ found.
async function findPython() {
  const found = (await Promise.all(PYTHONS.filter((p) => existsSync(p)).map(pythonVersion))).filter((x) => x !== null)
  return found.sort((a, b) => b.minor - a.minor)[0]
}

// Runs a command, passing its output lines on as they come; rejects with the end of its error output.
function exec(cmd: string, args: string[], o: { onLine?: (l: string) => void; signal?: AbortSignal; env?: Record<string, string> } = {}) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(cmd, args, { env: { ...process.env, ...o.env }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    const tail: string[] = []
    const lines = (stream: NodeJS.ReadableStream, keep: boolean) => {
      let buf = ''
      stream.on('data', (d: Buffer) => {
        buf += d.toString().replace(/\r/g, '\n')
        let i: number
        while ((i = buf.indexOf('\n')) >= 0) {
          const l = buf.slice(0, i).trim()
          buf = buf.slice(i + 1)
          if (!l) continue
          if (keep) out += l + '\n'
          tail.push(l)
          if (tail.length > 12) tail.shift()
          o.onLine?.(l)
        }
      })
    }
    lines(child.stdout!, true)
    lines(child.stderr!, false)
    const stop = () => child.kill()
    o.signal?.addEventListener('abort', stop)
    child.on('error', (e) => reject(e))
    child.on('close', (code) => {
      o.signal?.removeEventListener('abort', stop)
      if (o.signal?.aborted) reject(new Error('Stopped.'))
      else if (code === 0) resolve(out)
      else reject(new Error(tail.slice(-4).join(' · ') || `exited with code ${code}`))
    })
  })
}

type Marker = { models: string[]; at: number }
const readMarker = async (): Promise<Marker | null> => JSON.parse(await readFile(markerFile(), 'utf8').catch(() => 'null'))

export async function whisperStatus(): Promise<WhisperStatus> {
  const model = chosenModel()
  const marker = await readMarker()
  const hasVenv = existsSync(venvPython())
  const python = hasVenv ? undefined : await findPython()
  const ready = hasVenv && !!marker?.models.includes(model)
  const reason = ready ? undefined
    : hasVenv && marker ? `The ${model} model isn't downloaded yet.`
    : hasVenv ? 'Local transcription setup didn’t finish.'
    : python ? 'Local transcription isn’t set up yet.'
    : `Python ${MIN_PYTHON.join('.')} or newer wasn’t found. Install it (for example with “brew install python”), then set up again.`
  return { model, installed: marker?.models ?? [], ready, python: python?.version, dir: home(), reason }
}

// Creates the environment, installs faster-whisper and downloads the model. Safe to run again (it picks up where it stopped).
export async function setupWhisper(model: string, progress: (line: string) => void) {
  if (!WHISPER_MODELS.some((m) => m.id === model)) throw new Error('Unknown model.')
  progress('Looking for Python…')
  const py = await findPython()
  if (!py && !existsSync(venvPython())) throw new Error(`Python ${MIN_PYTHON.join('.')} or newer wasn’t found. Install it (for example with “brew install python”), then try again.`)
  await mkdir(models(), { recursive: true })
  await writeFile(script(), SCRIPT)
  if (!existsSync(venvPython())) {
    progress(`Creating the Python environment with Python ${py!.version}…`)
    await exec(py!.py, ['-m', 'venv', join(home(), 'venv')])
  }
  progress('Installing faster-whisper (a few minutes)…')
  await exec(venvPython(), ['-m', 'pip', 'install', '--disable-pip-version-check', '--upgrade', 'faster-whisper'], { onLine: (l) => progress(l.slice(0, 140)) })
  progress(`Downloading the ${model} model…`)
  await exec(venvPython(), [script(), '--download', '--model', model, '--root', models()], { onLine: (l) => progress(l.slice(0, 140)), env: { TOKENIZERS_PARALLELISM: 'false' } })
  const marker = await readMarker()
  await writeFile(markerFile(), JSON.stringify({ models: [...new Set([...(marker?.models ?? []), model])], at: Date.now() } satisfies Marker))
  setSetting('whisperModel', model)
  progress('Ready.')
  return whisperStatus()
}

export type Spoken = { language: string; probability: number; duration: number; words: { text: string; start: number; end: number }[] }

// One running worker with the model loaded, reused for every video of a draft. Close it when done to free the memory.
export class WhisperSession {
  private child: ChildProcess
  private buffer = ''
  private waiting: { resolve: (v: any) => void; reject: (e: Error) => void } | null = null
  private tail: string[] = []
  private dead: Error | null = null
  readonly model: string

  private constructor(child: ChildProcess, model: string) {
    this.child = child
    this.model = model
    child.stdout!.on('data', (d: Buffer) => {
      this.buffer += d.toString()
      let i: number
      while ((i = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, i).trim()
        this.buffer = this.buffer.slice(i + 1)
        if (!line.startsWith('{')) continue
        try { this.waiting?.resolve(JSON.parse(line)) } catch {}
      }
    })
    child.stderr!.on('data', (d: Buffer) => { this.tail.push(...d.toString().split('\n').filter(Boolean)); this.tail = this.tail.slice(-6) })
    child.on('close', (code) => {
      this.dead = new Error(this.tail.slice(-3).join(' · ') || `the transcription process stopped (code ${code})`)
      this.waiting?.reject(this.dead)
    })
    child.on('error', (e) => { this.dead = e; this.waiting?.reject(e) })
  }

  static async open(signal?: AbortSignal) {
    const status = await whisperStatus()
    if (!status.ready) throw new Error(status.reason ?? 'Local transcription isn’t set up.')
    // The model is already on disk; never reach for the network while transcribing.
    const child = spawn(venvPython(), [script(), '--serve', '--model', status.model, '--root', models()], {
      env: { ...process.env, HF_HUB_OFFLINE: '1', TOKENIZERS_PARALLELISM: 'false' }, stdio: ['pipe', 'pipe', 'pipe'],
    })
    const s = new WhisperSession(child, status.model)
    await s.ask<{ ready: boolean }>(null, signal, 240_000) // loading the model
    return s
  }

  private ask<T>(request: object | null, signal?: AbortSignal, timeout = 20 * 60_000): Promise<T> {
    if (this.dead) return Promise.reject(this.dead)
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => (this.close(), reject(new Error('Transcription took too long.'))), timeout)
      const abort = () => (this.close(), reject(new Error('Stopped.')))
      signal?.addEventListener('abort', abort)
      const done = () => (clearTimeout(timer), signal?.removeEventListener('abort', abort), (this.waiting = null))
      this.waiting = { resolve: (v) => (done(), v.error ? reject(new Error(String(v.error))) : resolve(v)), reject: (e) => (done(), reject(e)) }
      if (request) this.child.stdin!.write(JSON.stringify(request) + '\n')
    })
  }
  transcribe(audio: string, language: string | undefined, signal?: AbortSignal) {
    return this.ask<Spoken>({ audio, language }, signal)
  }
  close() {
    this.child.stdin?.end()
    this.child.kill()
  }
}
