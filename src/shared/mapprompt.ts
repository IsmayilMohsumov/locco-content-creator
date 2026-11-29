// "Copy prompt with preview": the prompt for Claude Web that goes with the preview MP4. Built here, on this Mac, from the idea and the plan
// that actually produced the MP4 (the video carries its own plan; a newer plan whose render failed, or edits not applied yet, never change
// it). No Claude request. The wording of each scene follows what the renderer really does (camera glide, highlight fill, labels, captions).
import { accentOf } from './mapedit'
import { DEFAULT_MAP_PALETTE, moveSeconds } from './mapplan'
import type { LocationRef, MapPlan, MapPreviewState, MapPreviewVideo } from './types'

export const NO_SKILL = 'the skill we saved in this chat'

// The plan and idea behind the video on screen. Videos saved before Locco kept their plan fall back to the saved plan only when that plan is
// the one the video was drawn from; otherwise there is nothing trustworthy to describe.
export function planBehind(m: MapPreviewState | undefined): { video: MapPreviewVideo; plan: MapPlan; idea: string } | { video?: MapPreviewVideo; missing: string } {
  const v = m?.video
  if (!m || !v) return { missing: 'There is no preview video yet.' }
  if (v.plan && v.idea !== undefined) return { video: v, plan: v.plan, idea: v.idea }
  if (v.planAt === m.planAt) return { video: v, plan: m.plan, idea: m.idea }
  return { video: v, missing: 'This video was made before Locco recorded the plan behind each video, and the saved plan has changed since. Use Render again to make a video whose plan is recorded.' }
}

const where = (r?: LocationRef) => (r ? `${r.name}${r.kind === 'region' ? ' (region)' : r.kind === 'place' ? ' (city)' : ''}` : '')
const size = (span: number) => (span >= 40 ? 'all of Europe' : span >= 10 ? 'a country-sized view' : span >= 4 ? 'a region-sized view' : 'a city-sized view')
const sec = (n: number) => `${(Math.round(n * 100) / 100).toString()} s`

export function buildPreviewPrompt(o: { idea: string; skill: string; plan: MapPlan; seconds: number }): string {
  const { plan } = o
  const skill = o.skill.trim() || NO_SKILL
  const accent = accentOf(plan)
  const pal = { ...DEFAULT_MAP_PALETTE, ...plan.palette }
  let t = 0
  const scenes = plan.scenes.map((s, i) => {
    const start = t
    t += s.seconds
    const move = moveSeconds(i, s.seconds)
    const target = s.view.to ? where(s.view.to) : 'Europe and its neighbours'
    const camera = i === 0
      ? `${s.view.action === 'broad' ? 'Broad map' : 'Opening framing'} centred on ${target}, about ${s.view.span}° of longitude across the screen (${size(s.view.span)}). The camera is still.`
      : `The camera glides, with eased motion, from the previous scene's framing to ${target} during the first ${sec(move)} of this scene, ending about ${s.view.span}° of longitude across the screen (${size(s.view.span)}); then it holds.`
    const colour = s.highlightColor ?? accent
    return [
      `Scene ${i + 1} · ${sec(start)}–${sec(t)} (${sec(s.seconds)})`,
      `- Camera and zoom target: ${camera}`,
      `- Highlights: ${s.highlights.length ? `${s.highlights.map(where).join(', ')}, filled with ${colour}, fading in just after the scene starts` : 'none'}.`,
      `- Labels: ${s.labels.length ? s.labels.map((l) => `“${l.text}” on ${where(l.at)} (a small dot with a dark label pill, appearing about half a second in)`).join('; ') : 'none'}.`,
      `- Caption: “${s.caption}”${s.emphasis ? `, with the word “${s.emphasis}” in ${accent}` : ''}. Large bold capitals, white with a dark outline, in the lower part of the screen.`,
    ].join('\n')
  })
  return [
    `Use ${skill} to create the full Reel for my idea below. I'm attaching a short silent map preview (an MP4 made in Locco) as a visual reference.`,
    `My idea, exactly as I wrote it. It sets the scope of the full Reel (its topic, narration, structure and length):\n${o.idea}`,
    `About the attached preview: it is only a ${sec(o.seconds)} silent demonstration of the look I want, not the Reel. Take its visual language and keep following the skill's rules; do not limit the Reel to the preview's length, number of scenes, wording or the places it shows unless my idea says so. Watch the MP4 and also use the details below, which are exactly what the preview does.`,
    `Details to carry over, scene by scene:\n\n${scenes.join('\n\n')}`,
    `Look: vertical 9:16, 1080×1920, 30 fps. Background ${pal.bg}, text ${pal.text}, accent ${accent}. Plan language: ${plan.language}; keep captions in the language of my idea.`,
    `Please create the full Reel with the saved skill, reusing this look for the places and moments my idea needs, and render a playable MP4 if your environment supports it. Flag anything in the preview you cannot reproduce or any missing asset instead of guessing. If the topic is historical, statistical or disputed, verify factual claims with reliable sources and use neutral wording where there is a dispute.`,
  ].join('\n\n')
}
