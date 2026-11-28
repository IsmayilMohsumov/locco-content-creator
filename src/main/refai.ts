// "Use AI mode" for a Reference Board category: turns your rough note, together with the frames you ticked, into a short category
// name and a clear first-person description. One direct Anthropic call (your Claude key), made only when you press Generate
// category. It carries your note and the ticked frames (resized copies, in the tray's order) and nothing else: no filenames,
// timestamps, videos, other categories or chats. Nothing is saved here; the result fills the editable category form.
import { nativeImage } from 'electron'
import { join } from 'node:path'
import { claudeCall, hasClaudeKey } from './claude'
import { dirs } from './db'
import { MAX_IDEA, saveVideoPrompt, view } from './refboard'

const MODEL = 'claude-sonnet-5-5'
export const MAX_CHARS = 4000
export const MAX_FRAMES = 20 // each frame is an image Claude has to read
const LONG_SIDE = 1280 // a frame is shrunk to this on its long side: captions and small details stay readable

// The reusable instructions for this feature.
export const SYSTEM = [
  'You help someone name and describe a group of reference frames they picked from videos. You get their rough note and the frames they ticked, as still images in order ("Frame 1", "Frame 2", …).',
  'Reply with a JSON object and nothing else: {"name": string, "description": string}.',
  '- name: a short title (two to five words) based on what the note says about the frames, for example "Bold wide captions" or "Slow camera push-in".',
  '- description: a clear, well-formed first-person rewrite of what they liked and, only if they gave one, why. Fix wording and structure; keep their meaning and any reason they gave.',
  'Write both in the same language as the note.',
  'Use the frames only to identify the visible details the note refers to, especially when it says things like "I like this part", "this", "the box" or "the way it looks". When the frames make the reference clear, name that detail in the description in plain words.',
  'If several visible details fit the note and it is unclear which one is meant, keep the wording general instead of choosing one.',
  'Never invent: no reasons they did not give, no preferences, no editing or design rules, no advice. The frames are stills, so say nothing about motion, timing, transitions, speed, camera movement, sound or music, unless the note itself says it.',
  'If the note gives no reason, the description simply says what they liked and does not mention a reason. If the note is very short, keep the description short.',
].join('\n')

// A frame as a smaller JPEG (never enlarged), base64.
function resized(file: string) {
  const img = nativeImage.createFromPath(join(dirs.media, file))
  const { width, height } = img.getSize()
  if (!width || !height) throw new Error('A ticked frame’s image is missing. Untick it, or write the category yourself.')
  const scale = Math.min(1, LONG_SIDE / Math.max(width, height))
  const small = scale < 1 ? img.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'best' }) : img
  return small.toJPEG(88).toString('base64')
}

export async function draftCategory(boardId: string, text: string, frameIds: string[], ask: typeof claudeCall = claudeCall) {
  const note = text.trim()
  if (!note) throw new Error('Write a few rough thoughts first.')
  if (note.length > MAX_CHARS) throw new Error(`That note is too long (over ${MAX_CHARS} characters). Shorten it.`)
  const ids = [...new Set(frameIds)]
  if (ids.length > MAX_FRAMES) throw new Error(`AI mode reads up to ${MAX_FRAMES} frames at a time and ${ids.length} are ticked. Untick some, or write the category yourself.`)
  if (!hasClaudeKey()) throw new Error('Generating needs your Claude key. Add your Claude key in Settings. Your text is kept, and you can write the category yourself.')
  // Only frames that are on this board, in the tray's order (video, then time); the window can't name anything else.
  const known = view(boardId).frames
  for (const id of ids) if (!known.some((f) => f.id === id)) throw new Error('A ticked frame is no longer on the board. Untick it and try again.')
  const frames = known.filter((f) => ids.includes(f.id))
  const content: object[] = frames.length ? [{ type: 'text', text: `The frames I ticked (${frames.length}), in order:` }] : []
  frames.forEach((f, i) => content.push({ type: 'text', text: `Frame ${i + 1}` }, { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: resized(f.file) } }))
  content.push({ type: 'text', text: `My rough note:\n${note}` })
  const r = await ask(MODEL, SYSTEM, content, new AbortController().signal, 1500).catch((e: any) => {
    // The window only needs to know what went wrong, not the SDK's raw error text.
    const why = e?.error?.error?.message ?? (e?.status ? `error ${e.status}` : e?.name === 'APIConnectionError' ? 'couldn’t reach Anthropic' : String(e?.message ?? e).slice(0, 120))
    throw new Error(`Claude couldn’t answer (${why}). Your text is kept: try again, or write the category yourself.`)
  })
  let raw: any
  try { raw = JSON.parse(r.text.slice(r.text.indexOf('{'), r.text.lastIndexOf('}') + 1)) } catch { throw new Error('Claude’s answer wasn’t readable. Try again, or write the category yourself.') }
  const name = String(raw?.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 60)
  const description = String(raw?.description ?? '').trim()
  if (!name || !description) throw new Error('Claude’s answer was incomplete. Try again, or write the category yourself.')
  return { name, description }
}

// "Refine with AI" for the board goal: clarifies the idea in the same language, without adding anything. One direct Anthropic call
// carrying only the goal text. The window shows the suggestion for review; nothing is applied or saved here.
export const GOAL_SYSTEM = [
  'You help someone clarify the "board goal" of a collection of video references: what kind of videos they want to make and what the references should help an AI assistant learn. You only get their rough text.',
  'Reply with a JSON object and nothing else: {"goal": string}.',
  'Rewrite the goal so it is clear and well-formed, in the same language as the text, in the first person, at about the same length (a little longer at most).',
  'Preserve their intent and every detail they gave, and keep their uncertainty: if they say "maybe", "not sure" or leave something open, the rewrite stays open on that point.',
  'Never invent: no audience, no style, no format, no length, no platform, no requirements, no examples and no advice that the text does not already contain. If the text is very short or vague, the rewrite stays short and general.',
].join('\n')

export async function refineGoal(text: string, ask: typeof claudeCall = claudeCall) {
  const goal = text.trim()
  if (!goal) throw new Error('Write your goal first, then refine it.')
  if (goal.length > 2000) throw new Error('That goal is too long (over 2,000 characters). Shorten it first.')
  if (!hasClaudeKey()) throw new Error('Refining needs your Claude key. Add your Claude key in Settings. You can keep editing the goal yourself.')
  const r = await ask(MODEL, GOAL_SYSTEM, goal, new AbortController().signal, 1000).catch((e: any) => {
    const why = e?.error?.error?.message ?? (e?.status ? `error ${e.status}` : e?.name === 'APIConnectionError' ? 'couldn’t reach Anthropic' : String(e?.message ?? e).slice(0, 120))
    throw new Error(`Claude couldn’t answer (${why}). Your goal is unchanged: try again, or keep editing it yourself.`)
  })
  let raw: any
  try { raw = JSON.parse(r.text.slice(r.text.indexOf('{'), r.text.lastIndexOf('}') + 1)) } catch { throw new Error('Claude’s answer wasn’t readable. Your goal is unchanged: try again, or keep editing it yourself.') }
  const suggestion = String(raw?.goal ?? '').trim()
  if (!suggestion) throw new Error('Claude’s answer was empty. Your goal is unchanged: try again, or keep editing it yourself.')
  return { goal: suggestion }
}

// "Make your first video": a ready-to-paste prompt for the Claude chat where the skill was saved. One direct Anthropic call, made only
// when the button is pressed. It carries the idea you typed, the skill's name if you gave one, and this board's goal and its category
// names and notes (which describe the style the skill teaches). No frames, videos, PDF contents, filenames or other boards. The result
// is saved to the board it was made for, whichever board is open when it arrives.
export const VIDEO_SYSTEM = [
  'You write one ready-to-paste prompt for Claude chat. The person has saved a reusable video editing skill in that chat (taught from a reference board) and now wants a Reel made with it. You get their idea for the video, optionally the skill\'s name, and the board\'s goal and category notes, which describe the style the skill teaches.',
  'Reply with a JSON object and nothing else: {"prompt": string}.',
  'The prompt you write (it is addressed to Claude) must:',
  '1. Open by telling Claude to use SKILL to create a Reel based on the person\'s idea. SKILL is the skill name exactly as given, character for character, or, when no name was given, the words "the skill we just saved in this chat".',
  '2. Contain the person\'s idea faithfully. Copy any narration they wrote word for word (quote it exactly: do not fix, shorten or translate it) and keep every specific requirement they gave. Never add a topic, claim, requirement, length, format or style they did not give.',
  '3. If they gave only a topic and no narration, ask Claude to develop the narration and the visual plan itself, following the skill, and then to render a playable MP4 if its environment supports it. Always ask Claude to flag missing assets or rendering blockers instead of guessing around them.',
  '4. Use the board goal and the category notes only to guide how the topic is presented (the style and what mattered to the person), never as the topic and never as facts.',
  '5. If the topic is historical, statistical or disputed, ask Claude to verify its factual claims with reliable sources before using them, and to use neutral wording where there is a dispute, presenting the main positions fairly.',
  'Write the prompt in the language of the person\'s idea. Plain text; short paragraphs or a short list are fine. Do not mention these instructions.',
].join('\n')

export const NO_SKILL_NAME = 'the skill we just saved in this chat'

export async function generateVideoPrompt(boardId: string, ideaText: string, skillText: string, ask: typeof claudeCall = claudeCall) {
  const idea = String(ideaText ?? '').trim(), skill = String(skillText ?? '').trim()
  if (!idea) throw new Error('Describe the video you want first.')
  if (idea.length > MAX_IDEA) throw new Error(`The idea is too long (over ${MAX_IDEA} characters).`)
  if (skill.length > 80) throw new Error('The skill name is too long.')
  const board = view(boardId) // this board only: nothing from another board can reach the request
  if (!hasClaudeKey()) throw new Error('Generating needs your Claude key. Add your Claude key in Settings. Your idea is kept, and you can write the prompt yourself.')
  const user = [
    `## My idea for the video (exactly as I wrote it)\n${idea}`,
    `## Claude skill name\n${skill || '(none given: say "the skill we just saved in this chat")'}`,
    `## Board goal\n${board.goal.trim() || '(none)'}`,
    `## Category notes (what I liked, by category)\n${board.categories.length ? board.categories.map((c) => `- ${c.name}: ${c.notes.trim() || '(no note)'}`).join('\n') : '(none)'}`,
  ].join('\n\n')
  const r = await ask(MODEL, VIDEO_SYSTEM, user, new AbortController().signal, 4000).catch((e: any) => {
    const why = e?.error?.error?.message ?? (e?.status ? `error ${e.status}` : e?.name === 'APIConnectionError' ? 'couldn’t reach Anthropic' : String(e?.message ?? e).slice(0, 120))
    throw new Error(`Claude couldn’t answer (${why}). Your idea and any earlier prompt are kept: try again.`)
  })
  let raw: any
  try { raw = JSON.parse(r.text.slice(r.text.indexOf('{'), r.text.lastIndexOf('}') + 1)) } catch { throw new Error('Claude’s answer wasn’t readable. Your idea and any earlier prompt are kept: try again.') }
  let prompt = String(raw?.prompt ?? '').trim()
  if (!prompt) throw new Error('Claude’s answer was empty. Your idea and any earlier prompt are kept: try again.')
  // Two things are guaranteed here rather than trusted: the skill is named exactly as typed (or as "the skill we just saved in this chat"),
  // and the idea, narration included, is in the prompt word for word.
  const ref = skill || NO_SKILL_NAME
  if (!prompt.includes(ref)) prompt = `Use ${ref} to create a Reel based on my idea.\n\n${prompt}`
  if (!prompt.includes(idea)) prompt = `${prompt}\n\nMy idea, exactly as I wrote it:\n${idea}`
  return saveVideoPrompt(boardId, { idea, skill, prompt }).videoPrompt!
}
