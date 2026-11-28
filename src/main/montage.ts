// A Reel's montage plan: the confirmed narration and visual brief, one approved skill from the same project, and the scene-by-scene
// plan Claude makes from them. The narration is never rewritten: Claude only says where each scene ends, by word number, and
// the app cuts the scenes out of the confirmed text itself, so every scene is word for word. Timing is an estimate from word counts
// until a voiceover sets the real one. Everything here is read from the Reel's own record, its project and the chosen skill.
import { randomUUID } from 'node:crypto'
import { chatModel } from '../shared/models'
import type { AssetKind, Montage, MontageAsset, MontagePlan, MontageScene, MontageView, Project, VisualElement } from '../shared/types'
import { complete, listProjects } from './chat'
import { hasClaudeKey } from './claude'
import { db } from './db'
import { DRAFT_MODELS, getSkill } from './skills'

const KINDS: AssetKind[] = ['image', 'footage', 'text', 'three', 'sound', 'other']
const ELEMENT_KINDS: VisualElement['kind'][] = ['graphic', 'text', 'three', 'footage']
const DEFAULT_RATE = 2.4 // words a second when the skill's references can't say
const clean = (s: unknown) => (typeof s === 'string' ? s.trim() : '')

// --- Words ---

type Tok = { w: string; start: number; end: number }
export const tokens = (text: string): Tok[] => [...text.matchAll(/\S+/g)].map((m) => ({ w: m[0], start: m.index!, end: m.index! + m[0].length }))
const norm = (w: string) => w.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
// Words from..to (1-based, inclusive) exactly as written, spacing and line breaks included.
const slice = (text: string, from: number, to: number) => {
  const t = tokens(text)
  return text.slice(t[from - 1].start, t[to - 1].end)
}
// Finds the phrase's words inside a scene's text: the exact words (any capitalisation, punctuation at the edges ignored).
// Returns the verbatim text and the first word's 1-based position within the scene.
function findIn(sceneText: string, phrase: string) {
  const hay = tokens(sceneText)
  const want = tokens(phrase).map((t) => norm(t.w)).filter(Boolean)
  if (!want.length) return null
  for (let i = 0; i + want.length <= hay.length; i++)
    if (want.every((w, k) => norm(hay[i + k].w) === w)) return { text: sceneText.slice(hay[i].start, hay[i + want.length - 1].end), at: i + 1 }
  return null
}

// --- Provisional timing ---

// Seconds at which each word starts, from a speaking rate; a sentence end adds a short pause.
export function clock(narration: string, rate: number) {
  const at: number[] = []
  let s = 0
  for (const k of tokens(narration)) {
    at.push(s)
    s += 1 / rate
    if (/[.!?…]["»”')\]]*$/.test(k.w)) s += 0.25
  }
  return { at, total: s }
}
const tenth = (n: number) => Math.round(n * 10) / 10
function retime(plan: MontagePlan) {
  const { at, total } = clock(plan.narration, plan.rate)
  const n = at.length
  for (const s of plan.scenes) {
    s.start = tenth(at[s.from - 1] ?? 0)
    s.end = tenth(s.to < n ? at[s.to] : total)
    s.triggerAt = tenth(at[s.triggerWord - 1] ?? s.start)
  }
}
// How fast the skill's own reference videos are spoken (words a second, middle of what was measured), if they were transcribed.
function speakingRate(skillId: string) {
  const rates = getSkill(skillId).videos
    .map((v) => v.transcript)
    .filter((t) => t && t.words.length >= 20)
    .map((t) => t!.words.length / Math.max(1, t!.words.at(-1)!.end - t!.words[0].start))
    .sort((a, b) => a - b)
  if (!rates.length) return { rate: DEFAULT_RATE, source: 'default' as const }
  return { rate: tenth(Math.min(4, Math.max(1.5, rates[Math.floor(rates.length / 2)]))), source: 'skill references' as const }
}

// --- Records ---

function reelOf(chatId: string) {
  const r = db.prepare('SELECT kind, project_id FROM chats WHERE id = ?').get(chatId) as { kind: string | null; project_id: string | null } | undefined
  if (r?.kind !== 'reel' || !r.project_id) throw new Error('A montage plan belongs to a Reel inside a project.')
  return { projectId: r.project_id }
}
const read = (chatId: string) => {
  const r = db.prepare('SELECT data FROM reel_montages WHERE chat_id = ?').get(chatId) as { data: string } | undefined
  return r ? (JSON.parse(r.data) as Montage) : undefined
}
function put(m: Montage) {
  m.updatedAt = Date.now()
  db.prepare('INSERT INTO reel_montages (chat_id, project_id, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(chat_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at')
    .run(m.chatId, m.projectId, JSON.stringify(m), m.updatedAt)
}
function ensure(chatId: string): Montage {
  const { projectId } = reelOf(chatId)
  return read(chatId) ?? { chatId, projectId, narration: '', visual: '', updatedAt: Date.now() }
}
const projectOf = (id: string): Project | undefined => listProjects().find((p) => p.id === id)

export function view(m: Montage): MontageView {
  const skill = m.skillId ? (() => { try { return getSkill(m.skillId!) } catch { return undefined } })() : undefined
  return {
    ...m,
    stale: !!m.plan && (m.plan.narration !== m.narration || m.plan.visual !== m.visual),
    rulesChanged: !!m.plan && !!skill?.saved && skill.saved.at !== m.plan.rulesAt,
    skillMissing: !!m.skillId && !skill,
    words: tokens(m.narration).length,
  }
}
export const getMontage = (chatId: string) => view(ensure(chatId))
const commit = (m: Montage) => (put(m), view(m))

// The skill must be an approved one from this Reel's own project.
function skillFor(m: Montage) {
  if (!m.skillId) throw new Error('Choose an approved skill first.')
  const skill = getSkill(m.skillId)
  if (skill.projectId !== m.projectId) throw new Error('That skill belongs to another project.')
  if (!skill.saved) throw new Error('That skill has no approved rules yet. Approve it under Skills first.')
  return skill
}

// --- Brief ---

// Changing the narration or the visual brief un-confirms it (and makes any plan out of date). An approved plan has to be reopened first.
export function saveBrief(chatId: string, patch: { skillId?: string | null; narration?: string; visual?: string }) {
  const m = ensure(chatId)
  const approved = m.plan?.status === 'approved'
  const briefChanges = (patch.narration !== undefined && patch.narration !== m.narration) || (patch.visual !== undefined && patch.visual !== m.visual)
  if (approved && briefChanges) throw new Error('Reopen the approved plan before changing the brief.')
  if (patch.skillId !== undefined && (patch.skillId || undefined) !== m.skillId) {
    if (approved) throw new Error('Reopen the approved plan before choosing another skill.')
    if (patch.skillId) {
      const skill = getSkill(patch.skillId)
      if (skill.projectId !== m.projectId) throw new Error('That skill belongs to another project.')
      if (!skill.saved) throw new Error('Only approved skills can be used. Approve it under Skills first.')
    }
    m.skillId = patch.skillId || undefined
  }
  if (briefChanges) m.confirmedAt = undefined
  m.narration = patch.narration ?? m.narration
  m.visual = patch.visual ?? m.visual
  return commit(m)
}
export function confirmBrief(chatId: string) {
  const m = ensure(chatId)
  skillFor(m)
  if (!tokens(m.narration).length) throw new Error('Write the exact narration first.')
  if (!clean(m.visual)) throw new Error('Write the visual brief first.')
  m.confirmedAt = Date.now()
  return commit(m)
}

// --- Planning ---

const SYSTEM = [
  'You plan the visuals of a short vertical Reel from a narration the editor has already written and confirmed, following the editor’s approved editing skill.',
  'You get the narration with numbered words, the visual brief, the approved skill’s rules and example, the project’s instructions and the project’s reusable visual elements.',
  'Rules:',
  '- Split the narration into consecutive scenes by word number. Every word belongs to exactly one scene, in order. You never rewrite, translate or reorder the narration: you only choose where each scene ends ("to", the number of its last word).',
  '- For each scene, pick the word or phrase (first and last word number, inside the scene) whose being spoken makes the visual change happen.',
  '- Say concretely what appears on screen and what changes at that trigger. Follow the skill’s rules and name the rule you used in "basedOn".',
  '- List the assets the scene needs (kind: image, footage, text, three, sound or other) with a precise description of each. Do not claim any of them exists.',
  '- Reuse the project’s visual elements by their exact name where they fit. Put new reusable ideas in "suggestedElements" and name them in the scene’s "elements".',
  '- When a scene works best as a custom animated 3D scene, give a Three.js scene description in "three": objects, materials, lighting, camera, and how it animates on the trigger word. Describe it; do not write code. Otherwise leave "three" empty.',
  '- Do not invent timings. The app estimates timing from word counts.',
  'Write the descriptions in the language of the visual brief.',
  'Reply with one JSON object and nothing else: {"scenes":[{"to":number,"screen":string,"trigger":[firstWord,lastWord],"basedOn":string,"assets":[{"kind":string,"description":string}],"elements":[string],"three":string}],"suggestedElements":[{"name":string,"description":string}],"notes":string}',
].join('\n')

// Which numbered words: "[1]Bazar [2]günü …", twelve to a line.
function numbered(narration: string) {
  const t = tokens(narration).map((k, i) => `[${i + 1}]${k.w}`)
  const lines: string[] = []
  for (let i = 0; i < t.length; i += 12) lines.push(t.slice(i, i + 12).join(' '))
  return lines.join('\n')
}

export function planRequest(m: Montage) {
  const skill = skillFor(m)
  const project = projectOf(m.projectId)
  const elements = listElements(m.projectId)
  const user = [
    `Project: "${project?.name ?? ''}".`,
    project?.instructions.trim() && `Project instructions:\n${project.instructions.trim()}`,
    `## The approved skill "${skill.name}": rules\n${skill.saved!.rules}`,
    skill.saved!.example && `## The skill's example\n${skill.saved!.example}`,
    `## Visual brief (confirmed)\n${m.visual.trim()}`,
    `## Narration (confirmed; ${tokens(m.narration).length} words, word for word)\n${m.narration}\n\nThe same words, numbered:\n${numbered(m.narration)}`,
    `## The project's reusable visual elements\n${elements.length ? elements.map((e) => `- ${e.name} (${e.kind}): ${e.description}${e.three ? ` | Three.js: ${e.three}` : ''}`).join('\n') : '(none yet)'}`,
  ].filter(Boolean).join('\n\n')
  return { skill, system: SYSTEM, user, elements }
}

function readJson(text: string) {
  const a = text.indexOf('{')
  const b = text.lastIndexOf('}')
  try { return JSON.parse(text.slice(a, b + 1)) } catch { throw new Error('The model’s plan wasn’t readable. Try again.') }
}

// Turns the model's reply into scenes. Only word numbers are taken from it: where scenes end and which words trigger them. A scene's
// narration is cut from the confirmed text, so a reply can't change a word; gaps and overlaps are repaired so every word is covered once.
export function buildScenes(narration: string, raw: any, elements: VisualElement[]) {
  const n = tokens(narration).length
  const list: any[] = Array.isArray(raw?.scenes) ? raw.scenes : []
  const endOf = (r: any) => Math.min(n, Math.max(1, Math.round(Number(r?.to))))
  // Two scenes claiming the same end: the first one counts.
  const byEnd = new Map<number, any>()
  for (const r of list) if (Number.isFinite(Number(r?.to)) && !byEnd.has(endOf(r))) byEnd.set(endOf(r), r)
  const picked = [...byEnd.entries()].sort((x, y) => x[0] - y[0]).map(([to, raw]) => ({ to, raw }))
  if (!picked.length) throw new Error('The plan had no scenes. Try again.')
  picked.at(-1)!.to = n // a last scene that stops short is stretched to the final word, so every word is covered
  const declared: any[] = Array.isArray(raw?.suggestedElements) ? raw.suggestedElements : []
  const suggested = new Map<string, { name: string; description: string; scenes: string[] }>()
  const suggest = (name: string, id?: string) => {
    const key = name.toLowerCase()
    const s = suggested.get(key) ?? { name, description: clean(declared.find((d) => clean(d?.name).toLowerCase() === key)?.description), scenes: [] }
    if (id) s.scenes.push(id)
    suggested.set(key, s)
  }
  const scenes: MontageScene[] = []
  let from = 1
  for (const { to, raw: r } of picked) {
    const [a0, b0] = Array.isArray(r.trigger) ? r.trigger.map((x: any) => Math.round(Number(x))) : []
    const a = Math.min(to, Math.max(from, Number.isFinite(a0) ? a0 : from))
    const b = Math.min(to, Math.max(a, Number.isFinite(b0) ? b0 : a))
    const id = randomUUID()
    const ids: string[] = []
    for (const name of (Array.isArray(r.elements) ? r.elements : []).map(clean).filter(Boolean)) {
      const known = elements.find((e) => e.name.toLowerCase() === name.toLowerCase())
      if (known) ids.push(known.id)
      else suggest(name, id)
    }
    scenes.push({
      id, from, to, narration: slice(narration, from, to), screen: clean(r.screen), trigger: slice(narration, a, b), triggerWord: a, basedOn: clean(r.basedOn),
      assets: (Array.isArray(r.assets) ? r.assets : []).map(asset).filter((x: MontageAsset | null): x is MontageAsset => !!x),
      elements: [...new Set(ids)], three: clean(r.three), start: 0, end: 0, triggerAt: 0,
    })
    from = to + 1
  }
  // Ideas the model proposed without putting them on a scene are kept, attached to none.
  for (const d of declared) if (clean(d?.name) && !elements.some((e) => e.name.toLowerCase() === clean(d.name).toLowerCase())) suggest(clean(d.name))
  return { scenes, suggested: [...suggested.values()], notes: clean(raw?.notes) }
}
function asset(a: any): MontageAsset | null {
  const description = clean(a?.description)
  if (!description) return null
  const kind = KINDS.includes(a?.kind) ? (a.kind as AssetKind) : 'other'
  return { id: randomUUID(), kind, description }
}

type Io = { ask?: typeof complete; progress?: (text: string) => void }
const planning = new Map<string, AbortController>()
export const stopPlan = (chatId: string) => planning.get(chatId)?.abort()

export async function createPlan(chatId: string, o: { model?: string } = {}, io: Io = {}) {
  if (planning.has(chatId)) throw new Error('This plan is already being made.')
  const m = ensure(chatId)
  if (m.plan?.status === 'approved') throw new Error('Reopen the approved plan before making a new one.')
  const skill = skillFor(m)
  if (!m.confirmedAt) throw new Error('Confirm the narration and visual brief first.')
  if (!hasClaudeKey()) throw new Error('Montage planning needs your Claude key. Add your Claude key in Settings.')
  const model = o.model && DRAFT_MODELS.some((x) => x.id === o.model) ? o.model : DRAFT_MODELS[0].id
  const ctrl = new AbortController()
  planning.set(chatId, ctrl)
  try {
    const req = planRequest(m)
    io.progress?.(`Asking ${chatModel(model).label} to plan the scenes…`)
    const reply = await (io.ask ?? complete)(model, req.system, req.user, ctrl.signal, [], true)
    const built = buildScenes(m.narration, readJson(reply), req.elements)
    const { rate, source } = speakingRate(skill.id)
    const fresh = ensure(chatId)
    // The brief may have been edited while Claude was working: the plan records what it was made from.
    fresh.plan = { skillId: skill.id, skillName: skill.name, narration: m.narration, visual: m.visual, rulesAt: skill.saved!.at, rate, rateSource: source, model, generatedAt: Date.now(), ...built, status: 'draft' }
    retime(fresh.plan)
    return commit(fresh)
  } finally {
    planning.delete(chatId)
  }
}

// --- Editing the plan ---

function editable(chatId: string) {
  const m = ensure(chatId)
  if (!m.plan) throw new Error('There is no plan yet.')
  if (m.plan.status === 'approved') throw new Error('Reopen the approved plan to edit it.')
  return { m, plan: m.plan }
}
export function editScene(chatId: string, sceneId: string, patch: { screen?: string; trigger?: string; basedOn?: string; assets?: { id?: string; kind: string; description: string }[]; elements?: string[]; three?: string }) {
  const { m, plan } = editable(chatId)
  const s = plan.scenes.find((x) => x.id === sceneId)
  if (!s) throw new Error('That scene no longer exists.')
  if (patch.trigger !== undefined) {
    const f = findIn(s.narration, patch.trigger)
    if (!f) throw new Error('The trigger must be words from this scene’s narration, exactly as written.')
    s.trigger = f.text
    s.triggerWord = s.from - 1 + f.at
  }
  if (patch.screen !== undefined) s.screen = patch.screen.trim()
  if (patch.basedOn !== undefined) s.basedOn = patch.basedOn.trim()
  if (patch.three !== undefined) s.three = patch.three.trim()
  if (patch.assets) s.assets = patch.assets.map((a) => ({ id: a.id || randomUUID(), kind: KINDS.includes(a.kind as AssetKind) ? (a.kind as AssetKind) : 'other', description: a.description.trim() })).filter((a) => a.description)
  if (patch.elements) {
    const own = new Set(listElements(m.projectId).map((e) => e.id))
    if (patch.elements.some((id) => !own.has(id))) throw new Error('An element in this scene isn’t in this project.')
    s.elements = [...new Set(patch.elements)]
  }
  retime(plan)
  return commit(m)
}
// Joins a scene with the one after it. The narration stays word for word (it is cut from the same text).
export function mergeScene(chatId: string, sceneId: string) {
  const { m, plan } = editable(chatId)
  const i = plan.scenes.findIndex((x) => x.id === sceneId)
  if (i < 0 || i === plan.scenes.length - 1) throw new Error('There is no scene after this one to join.')
  const [a, b] = [plan.scenes[i], plan.scenes[i + 1]]
  const join = (x: string, y: string) => [x, y].filter(Boolean).join('\n')
  plan.scenes.splice(i, 2, {
    ...a, to: b.to, narration: slice(plan.narration, a.from, b.to), screen: join(a.screen, b.screen), basedOn: [...new Set([a.basedOn, b.basedOn].filter(Boolean))].join('; '),
    assets: [...a.assets, ...b.assets], elements: [...new Set([...a.elements, ...b.elements])], three: join(a.three, b.three),
  })
  for (const sg of plan.suggested) sg.scenes = sg.scenes.map((id) => (id === b.id ? a.id : id))
  retime(plan)
  return commit(m)
}
// Adds a suggested element to the project's library and puts it on the scenes that asked for it.
export function acceptSuggestion(chatId: string, index: number) {
  const { m, plan } = editable(chatId)
  const sg = plan.suggested[index]
  if (!sg) throw new Error('That suggestion is gone.')
  const el = saveElement(m.projectId, { name: sg.name, description: sg.description || sg.name, kind: 'graphic' })
  for (const s of plan.scenes) if (sg.scenes.includes(s.id)) s.elements = [...new Set([...s.elements, el.id])]
  plan.suggested.splice(index, 1)
  return commit(m)
}

// --- Approval ---

export function approvePlan(chatId: string) {
  const m = ensure(chatId)
  const plan = m.plan
  if (!plan) throw new Error('There is no plan to approve.')
  const problems: string[] = []
  if (!m.confirmedAt || plan.narration !== m.narration || plan.visual !== m.visual) problems.push('The brief changed after this plan was made. Confirm it and create the plan again.')
  let next = 1
  for (const [i, s] of plan.scenes.entries()) {
    if (s.from !== next || s.narration !== slice(plan.narration, s.from, s.to)) problems.push(`Scene ${i + 1} doesn’t match the narration.`)
    next = s.to + 1
    if (!s.screen.trim()) problems.push(`Scene ${i + 1} needs a description of what appears on screen.`)
    if (!findIn(s.narration, s.trigger)) problems.push(`Scene ${i + 1} needs trigger words from its narration.`)
  }
  if (next - 1 !== tokens(plan.narration).length) problems.push('The scenes don’t cover the whole narration.')
  if (problems.length) throw new Error(problems.join(' '))
  plan.status = 'approved'
  plan.approvedAt = Date.now()
  return commit(m)
}
export function reopenPlan(chatId: string) {
  const m = ensure(chatId)
  if (!m.plan) throw new Error('There is no plan.')
  m.plan.status = 'draft'
  m.plan.approvedAt = undefined
  return commit(m)
}

// --- Reusable visual elements (per project) ---

export const listElements = (projectId: string) =>
  (db.prepare('SELECT data FROM visual_elements WHERE project_id = ? ORDER BY updated_at DESC').all(projectId) as { data: string }[]).map((r) => JSON.parse(r.data) as VisualElement)
export function saveElement(projectId: string, e: { id?: string; name: string; description: string; kind: string; three?: string }) {
  if (!projectOf(projectId)) throw new Error('That project no longer exists.')
  const name = clean(e.name).replace(/\s+/g, ' ')
  if (!name) throw new Error('Give the element a name.')
  const all = listElements(projectId)
  if (all.some((x) => x.id !== e.id && x.name.toLowerCase() === name.toLowerCase())) throw new Error('This project already has an element with that name.')
  const cur = e.id ? all.find((x) => x.id === e.id) : undefined
  if (e.id && !cur) throw new Error('That element isn’t in this project.')
  const el: VisualElement = {
    id: cur?.id ?? randomUUID(), projectId, name, description: clean(e.description), kind: ELEMENT_KINDS.includes(e.kind as VisualElement['kind']) ? (e.kind as VisualElement['kind']) : 'graphic',
    ...(clean(e.three) && { three: clean(e.three) }), createdAt: cur?.createdAt ?? Date.now(),
  }
  db.prepare('INSERT INTO visual_elements (id, project_id, data, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at').run(el.id, projectId, JSON.stringify(el), Date.now())
  return el
}
// An element an approved plan uses can't be deleted from under it; draft plans just lose it.
export function deleteElement(projectId: string, id: string) {
  const el = listElements(projectId).find((x) => x.id === id)
  if (!el) return
  const plans = (db.prepare('SELECT data FROM reel_montages WHERE project_id = ?').all(projectId) as { data: string }[]).map((r) => JSON.parse(r.data) as Montage)
  if (plans.some((p) => p.plan?.status === 'approved' && p.plan.scenes.some((s) => s.elements.includes(id)))) throw new Error('An approved plan uses this element. Reopen that plan first.')
  for (const p of plans) {
    if (!p.plan?.scenes.some((s) => s.elements.includes(id))) continue
    for (const s of p.plan.scenes) s.elements = s.elements.filter((x) => x !== id)
    put(p)
  }
  db.prepare('DELETE FROM visual_elements WHERE id = ?').run(id)
}
