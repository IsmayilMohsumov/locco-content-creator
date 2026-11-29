// Editing a saved map preview: the editor works on a draft (every field as typed) and this checks it against the same rules the planner's
// plan must meet (maplocations.ts, mapplan.ts). Errors are keyed by scene and field so the window can show each one beside its control.
// An edit never repairs anything silently: a value that would be changed is an error instead. No Electron here.
import type { MapPlan, MapScene } from './types'
import { resolveLocation } from './maplocations'
import { DEFAULT_MAP_PALETTE, MAX_CAPTION, MAX_SECONDS, MIN_SECONDS, validateMapPlan } from './mapplan'

export type SceneDraft = { caption: string; color: string; target: string; span: string; seconds: string }
export type MapDraft = SceneDraft[]
export type DraftErrors = Record<string, string> // "0.caption", "1.seconds", … and "total"

export const MIN_SCENE = 2.5
export const MAX_SCENE = 6
export const MIN_SPAN = 1.5
export const MAX_SPAN = 90
export const FIRST_SCENE_SPAN = 20 // scene 1 opens on a wider map: at least this many degrees across

export const accentOf = (plan: MapPlan) => plan.palette?.accent ?? DEFAULT_MAP_PALETTE.accent

export const draftFrom = (plan: MapPlan): MapDraft => plan.scenes.map((s) => ({
  caption: s.caption, color: s.highlightColor ?? accentOf(plan), target: s.view.to?.name ?? '', span: String(Math.round(s.view.span * 100) / 100), seconds: String(Math.round(s.seconds * 100) / 100),
}))

export const sameDraft = (a: MapDraft, b: MapDraft) => JSON.stringify(a) === JSON.stringify(b)

const num = (v: string) => (v.trim() === '' ? NaN : Number(v.replace(',', '.')))

export function checkDraft(plan: MapPlan, draft: MapDraft): { plan?: MapPlan; errors: DraftErrors } {
  const errors: DraftErrors = {}
  if (!Array.isArray(draft) || draft.length !== plan.scenes.length) return { errors: { total: 'The scenes changed. Close the editor and open it again.' } }
  const scenes: MapScene[] = plan.scenes.map((s, i) => {
    const d = draft[i]
    const caption = String(d.caption ?? '').replace(/\s+/g, ' ').trim()
    if (!caption) errors[`${i}.caption`] = 'Write a caption.'
    else if (caption.length > MAX_CAPTION) errors[`${i}.caption`] = `Too long: ${caption.length} of ${MAX_CAPTION} characters.`
    const color = String(d.color ?? '').trim()
    if (!/^#[0-9a-f]{6}$/i.test(color)) errors[`${i}.color`] = 'Use a colour like #1E90FF.'
    const targetText = String(d.target ?? '').trim()
    const to = targetText ? resolveLocation(targetText) : null
    if (targetText && !to) errors[`${i}.target`] = `Locco can’t draw “${targetText}”. Pick a supported country, region or place.`
    else if (!targetText && s.view.action !== 'broad') errors[`${i}.target`] = `A ${s.view.action} needs a target.`
    const span = num(String(d.span ?? ''))
    if (!(span >= MIN_SPAN && span <= MAX_SPAN)) errors[`${i}.span`] = `Zoom level must be between ${MIN_SPAN} and ${MAX_SPAN} degrees.`
    const seconds = num(String(d.seconds ?? ''))
    if (!(seconds >= MIN_SCENE && seconds <= MAX_SCENE)) errors[`${i}.seconds`] = `Each scene is ${MIN_SCENE} to ${MAX_SCENE} seconds.`
    return {
      ...s, caption, seconds, view: to ? { ...s.view, to, span } : { action: 'broad', span }, // a scene without a target is the broad map
      ...(emphasisKept(s, caption)), highlightColor: /^#[0-9a-f]{6}$/i.test(color) ? color.toUpperCase() : undefined,
    }
  })
  const total = scenes.reduce((a, s) => a + (Number.isFinite(s.seconds) ? s.seconds : 0), 0)
  if (!Object.keys(errors).some((k) => k.endsWith('.seconds')) && (total < MIN_SECONDS - 1e-6 || total > MAX_SECONDS + 1e-6)) errors.total = `The scenes add up to ${total.toFixed(1)} seconds; the preview is ${MIN_SECONDS} to ${MAX_SECONDS}.`
  if (!errors['0.span'] && scenes[0].view.span < FIRST_SCENE_SPAN) errors['0.span'] = `Scene 1 opens on a wider map: use ${FIRST_SCENE_SPAN} or more.`
  const last = scenes.length - 1
  if (!errors['0.span'] && !errors[`${last}.span`] && !scenes.slice(1).some((s) => s.view.span < scenes[0].view.span)) errors[`${last}.span`] = 'At least one later scene must zoom in closer than scene 1.'
  if (Object.keys(errors).length) return { errors }
  // The planner's own validator has the last word. It repairs what it can; an edit that needed repairs is refused with what it would have changed.
  const accent = accentOf(plan)
  scenes.forEach((s) => { if (s.highlightColor === accent) delete s.highlightColor })
  const checked = validateMapPlan({ ...plan, scenes })
  if (!checked.plan) return { errors: { total: checked.error ?? 'The edited plan could not be used.' } }
  if (checked.repairs.length) return { errors: { total: checked.repairs.join(' ') } }
  return { plan: checked.plan, errors }
}

// The emphasised word stays only while the caption still contains it.
const emphasisKept = (s: MapScene, caption: string) => (s.emphasis && caption.toLocaleLowerCase('az').includes(s.emphasis.toLocaleLowerCase('az')) ? { emphasis: s.emphasis } : { emphasis: undefined })
