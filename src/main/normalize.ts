// Makes a downloaded video play everywhere on a Mac, QuickTime Player included: MP4 with H.264 video (8-bit yuv420p, avc1) and AAC audio.
// Streams that already fit are copied untouched (no quality loss, quick); only an incompatible one is converted. The first video
// and first audio stream are kept, anything else (data tracks, subtitles) is dropped. Rotation, aspect ratio and the frame timing
// are preserved, and the result's duration is checked against the source so audio can't drift. Without ffprobe on the Mac the
// streams are read from ffmpeg's own report.
import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { rmSync } from 'node:fs'
import { promisify } from 'node:util'
import { ffmpeg } from './series'

const run = promisify(execFile)

export type StreamInfo = { seconds: number; video?: { codec: string; tag: string; pixFmt: string; width: number; height: number; rotation: number }; audio?: { codec: string; rate: number }; hasMoreStreams: boolean }

// A phone video is often stored sideways with a rotation note, listed as side data right under its stream line.
function rotationOf(report: string, streamLine: string) {
  const lines = report.split('\n')
  const at = lines.indexOf(streamLine)
  for (let i = at + 1; at >= 0 && i < lines.length && !/^\s*Stream #/.test(lines[i]); i++) {
    const m = /rotation of (-?[\d.]+) degrees/.exec(lines[i])
    if (m) return Number(m[1])
  }
  return 0
}

// What is in a file, from `ffmpeg -i` (which exits with an error when given no output; its report is what matters).
export async function inspect(path: string): Promise<StreamInfo> {
  const err: string = await run(ffmpeg(), ['-hide_banner', '-i', path]).then(() => '', (e) => String(e.stderr ?? ''))
  const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(err)
  const lines = err.split('\n').filter((l) => /^\s*Stream #/.test(l))
  const v = lines.find((l) => /: Video: /.test(l) && !/attached pic/.test(l))
  const a = lines.find((l) => /: Audio: /.test(l))
  return {
    seconds: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : 0,
    video: v ? {
      codec: /Video: (\w+)/.exec(v)?.[1] ?? '?',
      tag: /\((\w{4}) \/ 0x/.exec(v)?.[1] ?? '',
      pixFmt: /Video: [^,]*(?:\([^)]*\))*[^,]*, ([a-z0-9_]+)/.exec(v)?.[1] ?? '',
      width: Number(/(?<![\dx])(\d{2,5})x(\d{2,5})\b/.exec(v)?.[1] ?? 0),
      height: Number(/(?<![\dx])(\d{2,5})x(\d{2,5})\b/.exec(v)?.[2] ?? 0),
      rotation: rotationOf(err, v),
    } : undefined,
    audio: a ? { codec: /Audio: (\w+)/.exec(a)?.[1] ?? '?', rate: Number(/(\d+) Hz/.exec(a)?.[1] ?? 0) } : undefined,
    hasMoreStreams: lines.length > [v, a].filter(Boolean).length,
  }
}

// The size a viewer sees: width and height swap when the video is stored sideways with a quarter-turn rotation note.
export const shown = (v?: StreamInfo['video']) => (v && Math.abs(Math.round(v.rotation / 90)) % 2 === 1 ? [v.height, v.width] : [v?.width ?? 0, v?.height ?? 0])

// QuickTime plays 8-bit 4:2:0 H.264 tagged avc1, and AAC. (Its HE-AAC is fine too, so any AAC is copied.)
export const videoFits = (v?: StreamInfo['video']) => !!v && v.codec === 'h264' && v.pixFmt === 'yuv420p' && v.tag === 'avc1'
export const audioFits = (a?: StreamInfo['audio']) => !!a && a.codec === 'aac'

export type Normalized = { source: StreamInfo; result: StreamInfo; videoCopied: boolean; audioCopied: boolean }

// Writes `out` from `src`. Throws (and leaves no file) if it can't, or if the result's length is off by more than a tenth of a second.
export async function normalizeVideo(src: string, out: string, o: { onChild?: (c: ChildProcess) => void; onProgress?: (percent: number) => void; stopped?: () => boolean } = {}): Promise<Normalized> {
  const source = await inspect(src)
  if (!source.video) throw new Error('the download has no video')
  const videoCopied = videoFits(source.video)
  const audioCopied = !source.audio || audioFits(source.audio)
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', '-i', src, '-map', '0:v:0', ...(source.audio ? ['-map', '0:a:0'] : []), '-dn', '-sn']
  if (videoCopied) args.push('-c:v', 'copy')
  // Re-encoded video: visually lossless H.264, even dimensions, same frame timing (no frame dropping or duplicating).
  else args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-fps_mode', 'passthrough')
  if (!source.audio) args.push('-an')
  else if (audioFits(source.audio)) args.push('-c:a', 'copy')
  else args.push('-c:a', 'aac', '-b:a', '160k', '-ac', '2')
  args.push('-tag:v', 'avc1', '-movflags', '+faststart', '-f', 'mp4', out)
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(ffmpeg(), args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true })
      o.onChild?.(child)
      let err = ''
      let buf = ''
      child.stdout!.on('data', (d: Buffer) => {
        buf += d
        let i: number
        while ((i = buf.indexOf('\n')) >= 0) {
          const m = /^out_time_(?:us|ms)=(\d+)/.exec(buf.slice(0, i))
          buf = buf.slice(i + 1)
          if (m && source.seconds) o.onProgress?.(Math.min(99, (Number(m[1]) / 1e6 / source.seconds) * 100))
        }
      })
      child.stderr!.on('data', (d: Buffer) => (err = (err + d).slice(-800)))
      child.on('error', reject)
      child.on('close', (code) => (o.stopped?.() ? reject(new Error('stopped')) : code === 0 ? resolve() : reject(new Error(err.trim().split('\n').pop() || `ffmpeg exited with code ${code}`))))
    })
    const result = await inspect(out)
    if (!videoFits(result.video) || (result.audio && !audioFits(result.audio))) throw new Error('the converted file still isn’t QuickTime-compatible')
    const [sw, sh] = shown(source.video), [rw, rh] = shown(result.video)
    if (Math.abs(sw - rw) > 1 || Math.abs(sh - rh) > 1) throw new Error(`the picture came out ${rw}x${rh} instead of ${sw}x${sh}`)
    if (Math.abs(result.seconds - source.seconds) > 0.1) throw new Error(`the converted video is ${result.seconds.toFixed(2)} s long instead of ${source.seconds.toFixed(2)} s`)
    return { source, result, videoCopied, audioCopied }
  } catch (e) {
    rmSync(out, { force: true })
    throw e
  }
}
