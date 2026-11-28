// The silent preview, as data: the words with their provisional times, the caption groups and the scene events with the second each
// one happens at. Main builds it from the approved plan and the saved scene script; the renderer plays it. No Electron here, so a
// script can be checked without opening a window.
import type { RenderCaptions, RenderEvent, RenderPalette, RenderScript } from './types'

export const WIDTH = 1080
export const HEIGHT = 1920
export const FPS = 30
export const TAIL = 0.6 // seconds the last frame is held after the final word

export const DEFAULT_PALETTE: RenderPalette = { bg: '#0B1B3A', text: '#FFFFFF', accent: '#DC143C', muted: '#8C94A8', paper: '#E8EAEE' }
export const DEFAULT_CAPTIONS: RenderCaptions = { minWords: 2, maxWords: 3, y: 0.7, margin: 0.07, uppercase: true, keyWords: [] }

export type Word = { text: string; start: number; end: number }
export type Group = { from: number; to: number; start: number; end: number; key?: number } // word numbers, 1-based
export type TimedEvent = RenderEvent & { at: number; until: number } // until: when a movement ends (the next word it names)
export type Cue = { label: string; word: number; text: string; at: number }
export type Timeline = {
  width: number; height: number; fps: number; duration: number; frames: number
  palette: RenderPalette; captions: RenderCaptions; words: Word[]; groups: Group[]; events: TimedEvent[]; cues: Cue[]
}

const SENTENCE_END = /[.!?…]["»”')\]]*$/
const hex = (v: unknown, d: string) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v.trim()) ? v.trim().toUpperCase() : d)
const clamp = (v: unknown, lo: number, hi: number, d: number) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d)

// Start and end of every word, from the plan's own word starts (seconds) and speaking rate. The end is the start plus one word's time,
// so a sentence-end pause shows as a gap before the next word.
export function wordTimes(texts: string[], starts: number[], rate: number): Word[] {
  return texts.map((text, i) => ({ text, start: starts[i], end: Math.min(starts[i] + 1 / rate, starts[i + 1] ?? Infinity) }))
}

// Caption groups: two or three words, never across a sentence end; a sentence's last group isn't left with one word when it could have two.
export function captionGroups(words: Word[], cap: RenderCaptions): Group[] {
  const groups: Group[] = []
  let i = 0
  while (i < words.length) {
    let j = i
    while (j < words.length - 1 && !SENTENCE_END.test(words[j].text)) j++
    let left = j - i + 1
    while (left > 0) {
      const take = left <= cap.maxWords ? left : left - cap.maxWords < cap.minWords ? left - cap.minWords : cap.maxWords
      groups.push({ from: i + 1, to: i + take, start: words[i].start, end: words[i + take - 1].end })
      i += take
      left -= take
    }
  }
  // A group goes when its last word is done (a short pause with no caption), or when the next group starts.
  groups.forEach((g, k) => (g.end = Math.min(g.end + 0.3, groups[k + 1]?.start ?? Infinity)))
  // At most one highlighted word a group: the first key word the script names inside it.
  for (const g of groups) g.key = cap.keyWords.find((w) => w >= g.from && w <= g.to)
  return groups
}

// Keeps what the renderer can play and fixes what it can't: words inside the narration, sane numbers, known colours. Returns the
// problems it repaired, so they can be shown.
export function cleanScript(raw: any, wordCount: number): { script: RenderScript; repairs: string[] } {
  const repairs: string[] = []
  const word = (v: unknown) => Math.min(wordCount, Math.max(1, Math.round(Number(v)) || 1))
  const p = raw?.palette ?? {}
  const palette: RenderPalette = { bg: hex(p.bg, DEFAULT_PALETTE.bg), text: hex(p.text, DEFAULT_PALETTE.text), accent: hex(p.accent, DEFAULT_PALETTE.accent), muted: hex(p.muted, DEFAULT_PALETTE.muted), paper: hex(p.paper, DEFAULT_PALETTE.paper) }
  const c = raw?.captions ?? {}
  const minWords = Math.round(clamp(c.minWords, 1, 4, DEFAULT_CAPTIONS.minWords))
  const captions: RenderCaptions = {
    minWords, maxWords: Math.round(clamp(c.maxWords, minWords, 4, Math.max(minWords, DEFAULT_CAPTIONS.maxWords))),
    y: clamp(c.y, 0.45, 0.9, DEFAULT_CAPTIONS.y), margin: clamp(c.margin, 0.03, 0.2, DEFAULT_CAPTIONS.margin),
    uppercase: typeof c.uppercase === 'boolean' ? c.uppercase : DEFAULT_CAPTIONS.uppercase,
    keyWords: [...new Set((Array.isArray(c.keyWords) ? c.keyWords : []).map(Number).filter((n: number) => Number.isInteger(n) && n >= 1 && n <= wordCount))] as number[],
  }
  const events: RenderEvent[] = []
  const list: any[] = Array.isArray(raw?.events) ? raw.events.slice(0, 60) : []
  for (const e of list) {
    const w = word(e?.word)
    const one = <T extends string>(v: unknown, all: readonly T[], d: T) => (all.includes(v as T) ? (v as T) : d)
    switch (e?.type) {
      case 'stage': events.push({ type: 'stage', word: w, name: one(e.name, ['calendar', 'storefront'], 'calendar'), transition: one(e.transition, ['cut', 'slide-up', 'slide-right'], 'cut') }); break
      case 'calendar.reveal': events.push({ type: 'calendar.reveal', word: w, from: one(e.from, ['right', 'left', 'top'], 'right') }); break
      case 'calendar.mark': events.push({ type: 'calendar.mark', word: w, day: Math.round(clamp(e.day, 0, 6, 6)) }); break
      case 'badge': {
        const glyph = [...String(e.glyph ?? '')].slice(0, 2).join('')
        if (glyph) events.push({ type: 'badge', word: w, glyph, on: one(e.on, ['door', 'sign', 'calendar'], 'door') })
        else repairs.push('A badge with no symbol was dropped.')
        break
      }
      case 'camera.dolly': events.push({ type: 'camera.dolly', word: w, toWord: Math.max(w, word(e.toWord)), distance: clamp(e.distance, 1.4, 6, 4.2) }); break
      case 'sign.drop': {
        const text = String(e.text ?? '').trim().slice(0, 24)
        if (text) events.push({ type: 'sign.drop', word: w, text, note: String(e.note ?? '').trim().slice(0, 40) })
        else repairs.push('A sign with no text was dropped.')
        break
      }
      case 'zoom': events.push({ type: 'zoom', word: w, factor: clamp(e.factor, 1.05, 1.5, 1.2), seconds: clamp(e.seconds, 0.15, 0.8, 0.4) }); break
      default: repairs.push(`An unknown event “${String(e?.type)}” was dropped.`)
    }
  }
  events.sort((a, b) => a.word - b.word)
  if (!events.some((e) => e.type === 'stage' && e.word === 1)) {
    const first = events.find((e) => e.type === 'stage')
    events.unshift({ type: 'stage', word: 1, name: first?.type === 'stage' ? first.name : 'calendar', transition: 'cut' })
    repairs.push('The script had no first stage; one was added at the first word.')
  }
  return { script: { palette, captions, events, notes: String(raw?.notes ?? '').trim().slice(0, 600) }, repairs }
}

// The cues worth checking in a render: when each sign or stage change happens, in seconds and frames.
const label = (e: RenderEvent) =>
  e.type === 'sign.drop' ? `Sign “${e.text}” appears` : e.type === 'stage' ? `Stage: ${e.name}` : e.type === 'calendar.reveal' ? 'Calendar reveal' : e.type === 'calendar.mark' ? 'Day highlighted'
  : e.type === 'camera.dolly' ? 'Camera starts to approach' : e.type === 'badge' ? `Badge “${e.glyph}”` : 'Zoom'

export function buildTimeline(texts: string[], starts: number[], rate: number, script: RenderScript, total: number): Timeline {
  const words = wordTimes(texts, starts, rate)
  const duration = Math.round((total + TAIL) * FPS) / FPS
  const at = (w: number) => words[Math.min(words.length, Math.max(1, w)) - 1].start
  const events: TimedEvent[] = script.events.map((e) => ({ ...e, at: at(e.word), until: e.type === 'camera.dolly' ? at(e.toWord) : at(e.word) }))
  return {
    width: WIDTH, height: HEIGHT, fps: FPS, duration, frames: Math.round(duration * FPS),
    palette: script.palette, captions: script.captions, words, groups: captionGroups(words, script.captions), events,
    cues: events.map((e) => ({ label: label(e), word: e.word, text: texts[e.word - 1], at: e.at })),
  }
}
