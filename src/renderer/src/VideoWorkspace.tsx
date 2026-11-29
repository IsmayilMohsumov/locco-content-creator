import { ArrowLeft, Check, ChevronDown, ChevronRight, ExternalLink, FolderOpen, RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { accentOf, checkDraft, draftFrom, MAX_SCENE, MIN_SCENE, sameDraft, type MapDraft } from '../../shared/mapedit'
import { COUNTRIES, PLACES, REGIONS } from '../../shared/maplocations'
import { buildPreviewPrompt, planBehind } from '../../shared/mapprompt'
import { buildPrompt } from '../../shared/refprompt'
import type { MapPlan, MapPreviewState, MapScene, RefBoardView, RefVideoPrompt } from '../../shared/types'
import { api, errMsg, mediaUrl } from './lib'
import { ErrorText, Header } from './ui'

type HeaderProps = { collapsed: boolean; onExpand: () => void }
export type VideoDone = { n: number; v?: RefVideoPrompt; error?: string }
export type MapWork = { phase: 'planning' | 'rendering'; text: string; done?: number; total?: number; again: boolean }
export type MapDone = { n: number; error?: string }
type Msg = { id: string; idea: string; prompt: string }

const pill = 'inline-flex h-8 items-center gap-1.5 rounded-full border border-line px-3 text-[13px] hover:bg-raised disabled:opacity-40'

// The next step after an export, as a chat: the board's reference is ready (PDF and the prompt that teaches Claude the style), then you
// type the video you want and get a prompt to paste into the Claude chat where the skill was saved. Opening this page, opening the PDF
// and copying prompts make no API call; only submitting an idea does (one Anthropic call, run from the page that owns the board).
export function VideoWorkspace({ boardId, header, onBack, exportTick, generating, videoDone, startVideo, mapWork, mapDone, startMap, renderMapAgain, editDraft, setEditDraft, applyEdit }: {
  boardId: string; header: HeaderProps; onBack: () => void; exportTick: number
  generating: boolean; videoDone: VideoDone | null; startVideo: (boardId: string, idea: string, skill: string) => Promise<void>
  mapWork: MapWork | null; mapDone: MapDone | null; startMap: (boardId: string, idea: string) => Promise<void>; renderMapAgain: (boardId: string) => Promise<void>
  editDraft: MapDraft | null; setEditDraft: (boardId: string, d: MapDraft | null) => void; applyEdit: (boardId: string, d: MapDraft) => Promise<void>
}) {
  const [board, setBoard] = useState<RefBoardView | null>(null)
  const [thread, setThread] = useState<Msg[]>([]) // this visit's exchanges; the latest one is what is saved with the board
  const [skill, setSkill] = useState('')
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState<string | null>(null) // the idea being turned into a prompt right now
  const [error, setError] = useState('')
  const [showTeach, setShowTeach] = useState(false)
  const [copied, setCopied] = useState('')
  const [mapError, setMapError] = useState('')
  const [showPlan, setShowPlan] = useState(false)
  const loaded = useRef(false)
  const mountedAt = useRef(Date.now())
  const saved = useRef('')
  const pendingRef = useRef('')
  const scroller = useRef<HTMLDivElement>(null)

  useEffect(() => void api.refBoard(boardId).then((b) => {
    setBoard(b)
    if (!loaded.current) {
      loaded.current = true
      const v = b.videoPrompt
      setSkill(v?.skill ?? '')
      if (v?.prompt) setThread([{ id: 'saved', idea: v.idea, prompt: v.prompt }])
      saved.current = JSON.stringify([v?.idea ?? '', v?.skill ?? '', v?.prompt ?? ''])
    }
  }, (e) => setError(errMsg(e))), [boardId, exportTick])

  // What is saved with the board: the latest idea, the skill name and the latest prompt (as edited). Saved shortly after typing, when
  // you leave a field, and when you leave this page.
  const last = thread.at(-1)
  const now = JSON.stringify([last?.idea ?? '', skill, last?.prompt ?? ''])
  const latest = useRef({ now, idea: '', skill: '', prompt: '' })
  latest.current = { now, idea: last?.idea ?? '', skill, prompt: last?.prompt ?? '' }
  const save = () => {
    const v = latest.current
    if (!loaded.current || v.now === saved.current) return
    saved.current = v.now
    return api.saveRefVideoPrompt(boardId, { idea: v.idea, skill: v.skill, prompt: v.prompt }).catch(() => { saved.current = '' })
  }
  useEffect(() => { if (!loaded.current) return; const t = setTimeout(() => void save(), 800); return () => clearTimeout(t) }, [now])
  useEffect(() => () => void save(), [])

  // The outcome of a submission (it can also arrive while this page was closed: then the saved board already has it).
  useEffect(() => {
    if (!videoDone || videoDone.n <= mountedAt.current) return
    setPending(null)
    if (videoDone.v) {
      const v = videoDone.v
      setThread((t) => [...t, { id: crypto.randomUUID(), idea: v.idea, prompt: v.prompt }])
      setSkill(v.skill)
      saved.current = JSON.stringify([v.idea, v.skill, v.prompt])
      setError('')
    } else {
      setError(videoDone.error ?? 'Generating failed.')
      setDraft((d) => d || pendingRef.current) // the idea goes back in the box so nothing is lost
    }
  }, [videoDone?.n])
  // The outcome of a map preview (a failed attempt leaves the board's last video in place, so only the message is new).
  useEffect(() => { if (mapDone && mapDone.n > mountedAt.current) setMapError(mapDone.error ?? '') }, [mapDone?.n])
  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight }) }, [thread.length, pending, error, generating])

  const submit = () => {
    const text = draft.trim()
    if (!text || generating) return
    setError('')
    pendingRef.current = text
    setPending(text)
    setDraft('')
    void startVideo(boardId, text, skill)
  }
  const createPreview = () => {
    const text = draft.trim()
    if (!text || mapWork) return
    setMapError('')
    void startMap(boardId, text)
  }
  const copy = (key: string, text: string) => void api.copy(text).then(() => (setCopied(key), setTimeout(() => setCopied((k) => (k === key ? '' : k)), 2500)))

  const le = board?.lastExport
  const busy = generating || pending !== null
  return (
    <div id="workspace" className="flex min-h-0 flex-1 flex-col">
      <Header {...header}>
        <button type="button" id="back-to-board" onClick={onBack} className={`${pill} no-drag`}><ArrowLeft size={13} /> Back to board</button>
        <span id="workspace-title" className="min-w-0 truncate font-medium" title={board?.name}>{board?.name ?? ''}</span>
        <span className="shrink-0 text-[13px] text-muted">Video workspace</span>
      </Header>
      <div ref={scroller} id="conversation" className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        <div className="mx-auto flex max-w-3xl flex-col gap-4 px-5 py-5">
          <div id="ready-card" className="flex flex-col gap-2 rounded-2xl border border-line p-4">
            {le ? (
              <>
                <div className="flex items-center gap-2 font-medium"><Check size={16} /> Your reference is ready</div>
                <p id="ref-exported" title={`Saved ${le.path}`} className="line-clamp-2 text-[12px] break-all text-muted">
                  Saved {le.path} · {le.pages} page{le.pages === 1 ? '' : 's'}, {le.categories} categor{le.categories === 1 ? 'y' : 'ies'}, {le.frames} frame{le.frames === 1 ? '' : 's'}, {(le.bytes / 1048576).toFixed(1)} MB
                  {le.warning && <span id="ref-export-warning" className="block text-fg">{le.warning}</span>}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" id="open-pdf" onClick={() => void api.openRefPdf(boardId).then(() => setError(''), (e) => setError(errMsg(e)))} className={pill}><ExternalLink size={13} /> Open PDF</button>
                  <button type="button" id="copy-prompt" onClick={() => copy('teach', buildPrompt(le.goal))} className={pill}>{copied === 'teach' ? <><Check size={13} /> Copied</> : 'Copy prompt for Claude'}</button>
                  <button type="button" id="toggle-teaching" aria-expanded={showTeach} onClick={() => setShowTeach((o) => !o)} className="inline-flex items-center gap-1 text-[12px] text-muted hover:text-fg">{showTeach ? <ChevronDown size={13} /> : <ChevronRight size={13} />} {showTeach ? 'Hide the prompt' : 'Read the prompt'}</button>
                </div>
                {showTeach && <pre id="prompt-preview" className="max-h-72 overflow-y-auto rounded-lg bg-raised p-3 font-sans text-[12px] leading-relaxed break-words whitespace-pre-wrap text-muted select-text">{buildPrompt(le.goal)}</pre>}
                {board && board.goal.trim() !== le.goal && <p id="prompt-stale" className="text-[12px] text-faint">The goal has changed since this export. Go back to the board and export again to update the prompt.</p>}
                <p className="text-[12px] text-faint">Paste the prompt into Claude chat with the PDF and your source videos, and save the skill there. Then describe the video you want below.</p>
              </>
            ) : (
              <p className="text-[13px] text-muted">{board ? 'This board has no export yet. Go back to the board and export it first.' : 'Loading…'}</p>
            )}
          </div>

          {(board?.mapPreview || mapWork) && <MapCard skill={skill} board={board} work={mapWork} error={mapError} draft={editDraft} onDraft={(d) => setEditDraft(boardId, d)} onApply={() => editDraft && void (setMapError(''), applyEdit(boardId, editDraft))} showPlan={showPlan} onTogglePlan={() => setShowPlan((o) => !o)} onAgain={() => (setMapError(''), void renderMapAgain(boardId))} />}

          {thread.map((m, i) => (
            <div key={m.id} className="flex flex-col gap-3">
              <div data-role="user" className="ml-auto max-w-[85%] rounded-2xl bg-raised px-4 py-2.5 text-[14px] leading-relaxed break-words whitespace-pre-wrap select-text">{m.idea}</div>
              <div data-role="assistant" className="flex flex-col gap-2 rounded-2xl border border-line p-3">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor={i === thread.length - 1 ? 'video-prompt' : undefined} className="text-[12px] font-medium">Prompt for your Claude chat {i === thread.length - 1 && <span className="font-normal text-muted">· edit it if you like</span>}</label>
                  <button type="button" id={i === thread.length - 1 ? 'copy-video-prompt' : undefined} data-copy-response onClick={() => copy(m.id, m.prompt)} className={pill}>{copied === m.id ? <><Check size={13} /> Copied</> : 'Copy video prompt'}</button>
                </div>
                <textarea id={i === thread.length - 1 ? 'video-prompt' : undefined} value={m.prompt} readOnly={i !== thread.length - 1}
                  onChange={(e) => setThread((t) => t.map((x) => (x.id === m.id ? { ...x, prompt: e.target.value } : x)))} onBlur={() => void save()}
                  className="max-h-[40vh] min-h-24 w-full resize-none rounded-xl border border-line bg-bg px-3 py-2 text-[13px] leading-relaxed [field-sizing:content] focus:border-fg" />
              </div>
            </div>
          ))}
          {busy && (
            <div className="flex flex-col gap-3">
              {pending && <div data-role="user" className="ml-auto max-w-[85%] rounded-2xl bg-raised px-4 py-2.5 text-[14px] leading-relaxed break-words whitespace-pre-wrap select-text">{pending}</div>}
              <div id="video-pending" className="rounded-2xl border border-line p-3 text-[13px] text-muted">Writing the prompt…</div>
            </div>
          )}
          {error && <p id="video-error" className="rounded-2xl border border-line p-3 text-[13px] text-danger"><ErrorText text={error} /> <span className="text-muted">Your idea is back in the box.</span></p>}
        </div>
      </div>
      <div id="composer-area" className="shrink-0 border-t border-line px-5 py-3">
        <div className="mx-auto flex max-w-3xl flex-col gap-2">
          <div className="flex items-center gap-2">
            <label htmlFor="skill-name" className="shrink-0 text-[12px] font-medium">Claude skill name <span className="font-normal text-muted">· optional</span></label>
            <input id="skill-name" value={skill} onChange={(e) => setSkill(e.target.value)} onBlur={() => void save()} maxLength={80} placeholder="/map-explainer-reel" className="h-8 min-w-0 flex-1 rounded-full border border-line bg-bg px-3 text-[13px] focus:border-fg" />
          </div>
          <label htmlFor="video-idea" className="text-[13px] font-medium">What video do you want to create with this skill?</label>
          <div className="flex items-end gap-2">
            <textarea id="video-idea" rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={4000} placeholder="Your video idea, or the narration you want used word for word."
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit() } }}
              className="max-h-32 min-h-16 min-w-0 flex-1 resize-none rounded-xl border border-line bg-bg px-3 py-2 text-[13px] leading-relaxed focus:border-fg" />
            <div className="flex shrink-0 flex-col gap-2">
              <button type="button" id="create-visual-preview" disabled={!draft.trim() || !!mapWork || !!editDraft} onClick={createPreview} title={editDraft ? 'Close the editor first: a new plan replaces the one you are editing.' : 'A short silent map preview of this idea, made on this Mac from a plan Claude writes (one request)'} className="inline-flex h-10 items-center justify-center rounded-full border border-line px-4 text-[13px] font-medium hover:bg-raised disabled:opacity-40">{mapWork && !mapWork.again ? 'Creating preview…' : 'Create visual preview'}</button>
              <button type="button" id="generate-video-prompt" disabled={!draft.trim() || busy} onClick={submit} className="inline-flex h-10 items-center justify-center rounded-full bg-inverse px-4 text-[13px] font-medium text-on-inverse disabled:opacity-40">{busy ? 'Generating…' : 'Generate video prompt'}</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

const where = (r?: { kind: string; name: string }) => (r ? `${r.name}${r.kind === 'region' ? ' (region)' : r.kind === 'place' ? ' (place)' : ''}` : 'the whole map')
const sceneLine = (s: MapScene) => `${s.view.action === 'broad' ? 'Broad map' : s.view.action === 'zoom' ? `Zoom to ${where(s.view.to)}` : `Pan to ${where(s.view.to)}`}${s.highlights.length ? ` · highlight ${s.highlights.map(where).join(', ')}` : ''}${s.labels.length ? ` · label ${s.labels.map((l) => `“${l.text}”`).join(', ')}` : ''}`

// The board's map preview: the latest video, the plan it was drawn from, and Render again (the saved plan, no Claude request).
function MapCard({ skill, board, work, error, draft, onDraft, onApply, showPlan, onTogglePlan, onAgain }: { skill: string; board: RefBoardView | null; work: MapWork | null; error: string; draft: MapDraft | null; onDraft: (d: MapDraft | null) => void; onApply: () => void; showPlan: boolean; onTogglePlan: () => void; onAgain: () => void }) {
  const m = board?.mapPreview
  const older = !!m?.video && m.video.planAt !== m.planAt
  const pct = work?.total ? Math.round(((work.done ?? 0) / work.total) * 100) : undefined
  return (
    <div id="map-preview" className="flex flex-col gap-3 rounded-2xl border border-line p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-medium">Visual preview <span className="text-[12px] font-normal text-muted">· silent map, made on this Mac</span></div>
        {m && <button type="button" id="render-again" disabled={!!work} onClick={onAgain} title="Draws the saved plan again. No Claude request." className={pill}><RefreshCw size={13} /> Render again</button>}
      </div>
      {work && (
        <div id="map-progress" data-phase={work.phase} className="flex flex-col gap-1.5 text-[13px] text-muted">
          <span>{work.phase === 'planning' ? 'Planning: ' : 'Rendering: '}{work.text}</span>
          {pct !== undefined && <div className="h-1.5 overflow-hidden rounded-full bg-raised"><div className="h-full rounded-full bg-inverse" style={{ width: `${pct}%` }} /></div>}
        </div>
      )}
      {error && <p id="map-error" className="text-[13px] text-danger"><ErrorText text={error} /></p>}
      {m?.video && (
        <div className="flex flex-col items-center gap-2 @[860px]:flex-row @[860px]:items-start">
          <video key={m.video.file} id="map-video" src={mediaUrl({ kind: 'media', file: m.video.file })} controls loop playsInline preload="auto" className="aspect-[9/16] max-h-[min(60vh,520px)] rounded-xl bg-black" />
          <div className="flex min-w-0 flex-1 flex-col gap-1 text-[12px] text-muted">
            <p id="map-meta">{m.video.seconds.toFixed(1)} s · {m.video.width}×{m.video.height} · {m.video.fps} fps · no sound · drawn in {(m.video.renderMs / 1000).toFixed(1)} s</p>
            {draft && m ? <MapEditor plan={m.plan} draft={draft} busy={!!work} onChange={onDraft} onApply={onApply} />
                : <button type="button" id="edit-preview" disabled={!!work} onClick={() => onDraft(draftFrom(m.plan))} className={`${pill} self-start`}>Edit preview</button>}
            {board && <MapReference boardId={board.id} m={m} skill={skill} unapplied={!!draft && !sameDraft(draft, draftFrom(m.plan))} />}
            {m.editedAt && !draft && <p id="map-edited" className="text-faint">Edited by you {new Date(m.editedAt).toLocaleString()}. No Claude request is made when you edit.</p>}
            {older && <p id="map-older" className="text-fg">This video comes from an earlier plan: the newest plan couldn’t be drawn. Press Render again to draw it.</p>}
          </div>
        </div>
      )}
      {m && !m.video && !work && <p id="map-no-video" className="text-[13px] text-muted">The plan is saved but there is no video yet. Press Render again.</p>}
      {m && (
        <>
          <button type="button" id="toggle-map-plan" aria-expanded={showPlan} onClick={onTogglePlan} className="inline-flex items-center gap-1 self-start text-[12px] text-muted hover:text-fg">{showPlan ? <ChevronDown size={13} /> : <ChevronRight size={13} />} {showPlan ? 'Hide the plan' : 'Show the plan'} · {m.plan.scenes.length} scenes, {m.plan.scenes.reduce((a, s) => a + s.seconds, 0).toFixed(1)} s</button>
          {showPlan && (
            <ol id="map-plan" className="flex flex-col gap-2 text-[12px]">
              {m.plan.scenes.map((s, i) => (
                <li key={i} className="rounded-lg bg-raised p-2.5"><div className="font-medium">{i + 1}. {s.seconds.toFixed(1)} s · “{s.caption}”</div><div className="text-muted">{sceneLine(s)}</div></li>
              ))}
              <li className="text-muted">Idea: {m.idea}{m.plan.notes && <> · {m.plan.notes}</>}</li>
              <li className="text-faint">Plan requests so far: {m.calls.length}{m.calls.at(-1) && <> · latest {m.calls.at(-1)!.model}, {m.calls.at(-1)!.inputTokens} in / {m.calls.at(-1)!.outputTokens} out tokens</>}</li>
            </ol>
          )}
        </>
      )}
      <details className="text-[12px] text-faint">
        <summary className="cursor-pointer hover:text-muted">What the map can draw</summary>
        <p className="mt-1 break-words">Countries: {COUNTRIES.join(', ')}. Regions: {Object.keys(REGIONS).join(', ')}. Places: {Object.keys(PLACES).join(', ')}. Anything else is reported, never replaced by a look-alike.</p>
      </details>
    </div>
  )
}

const field = 'h-8 w-full min-w-0 rounded-lg border border-line bg-bg px-2 text-[13px] focus:border-fg disabled:opacity-50'
const bad = 'border-danger'

// The compact editor: one section per scene. It edits a draft that lives on the page that owns the board, so a failed render keeps your edits
// and switching boards doesn't lose them. Errors are shown beside the control they belong to; Apply and render is off until there are none.
function MapEditor({ plan, draft, busy, onChange, onApply }: { plan: MapPlan; draft: MapDraft; busy: boolean; onChange: (d: MapDraft | null) => void; onApply: () => void }) {
  const { errors } = useMemo(() => checkDraft(plan, draft), [plan, draft])
  const dirty = !sameDraft(draft, draftFrom(plan))
  const set = (i: number, k: keyof MapDraft[number], v: string) => onChange(draft.map((d, n) => (n === i ? { ...d, [k]: v } : d)))
  const err = (i: number | 'total', k?: string) => errors[i === 'total' ? 'total' : `${i}.${k}`]
  const total = draft.reduce((a, d) => a + (Number(d.seconds.replace(',', '.')) || 0), 0)
  const Err = ({ id, text }: { id: string; text?: string }) => (text ? <p id={id} role="alert" className="text-[11px] text-danger">{text}</p> : null)
  return (
    <div id="map-editor" className="flex w-full flex-col gap-3">
      <datalist id="map-places">{[...COUNTRIES, ...Object.keys(REGIONS), ...Object.keys(PLACES)].map((n) => <option key={n} value={n} />)}</datalist>
      <fieldset disabled={busy} className="flex flex-col gap-3">
        {draft.map((d, i) => (
          <section key={i} data-scene={i} className="flex flex-col gap-2 rounded-lg bg-raised p-2.5">
            <div className="text-[12px] font-medium">Scene {i + 1} <span className="font-normal text-muted">· {plan.scenes[i].view.action === 'broad' ? 'broad map' : plan.scenes[i].view.action}</span></div>
            <label className="flex flex-col gap-0.5 text-[11px] text-muted">Caption <span className="float-right">{d.caption.trim().length}/80</span>
              <input id={`edit-${i}-caption`} value={d.caption} onChange={(e) => set(i, 'caption', e.target.value)} aria-invalid={!!err(i, 'caption')} className={`${field} ${err(i, 'caption') ? bad : ''}`} />
            </label>
            <Err id={`err-${i}-caption`} text={err(i, 'caption')} />
            <div className="grid grid-cols-2 gap-x-2 gap-y-2">
              <label className="flex flex-col gap-0.5 text-[11px] text-muted">Highlight colour
                <span className="flex items-center gap-1">
                  <input id={`edit-${i}-colorpick`} type="color" aria-label={`Scene ${i + 1} highlight colour picker`} value={/^#[0-9a-f]{6}$/i.test(d.color) ? d.color : '#000000'} onChange={(e) => set(i, 'color', e.target.value.toUpperCase())} className="h-8 w-8 shrink-0 cursor-pointer rounded border border-line bg-bg p-0.5" />
                  <input id={`edit-${i}-color`} value={d.color} onChange={(e) => set(i, 'color', e.target.value)} maxLength={7} aria-invalid={!!err(i, 'color')} className={`${field} min-w-[5.5rem] ${err(i, 'color') ? bad : ''}`} />
                </span>
              </label>
              <label className="flex flex-col gap-0.5 text-[11px] text-muted">Zoom target
                <input id={`edit-${i}-target`} list="map-places" value={d.target} onChange={(e) => set(i, 'target', e.target.value)} placeholder={plan.scenes[i].view.action === 'broad' ? 'whole map' : ''} aria-invalid={!!err(i, 'target')} className={`${field} ${err(i, 'target') ? bad : ''}`} />
              </label>
              <label className="flex flex-col gap-0.5 text-[11px] text-muted" title="Degrees of longitude across the screen: about 70 is Europe, 14 a country, 5 a region, 3 a city">Zoom level (°)
                <input id={`edit-${i}-span`} inputMode="decimal" value={d.span} onChange={(e) => set(i, 'span', e.target.value)} aria-invalid={!!err(i, 'span')} className={`${field} ${err(i, 'span') ? bad : ''}`} />
              </label>
              <label className="flex flex-col gap-0.5 text-[11px] text-muted">Duration (s)
                <input id={`edit-${i}-seconds`} inputMode="decimal" value={d.seconds} onChange={(e) => set(i, 'seconds', e.target.value)} aria-invalid={!!err(i, 'seconds')} className={`${field} ${err(i, 'seconds') ? bad : ''}`} />
              </label>
            </div>
            <Err id={`err-${i}-color`} text={err(i, 'color')} /><Err id={`err-${i}-target`} text={err(i, 'target')} /><Err id={`err-${i}-span`} text={err(i, 'span')} /><Err id={`err-${i}-seconds`} text={err(i, 'seconds')} />
          </section>
        ))}
      </fieldset>
      <p id="edit-total" className="text-[12px] text-muted">Total {total.toFixed(1)} s · each scene {MIN_SCENE}–{MAX_SCENE} s · highlights default to {accentOf(plan)}</p>
      <Err id="err-total" text={err('total')} />
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" id="apply-edit" disabled={busy || Object.keys(errors).length > 0 || !dirty} onClick={onApply} title={Object.keys(errors).length ? 'Fix the marked fields first' : !dirty ? 'Nothing has changed' : 'Draws the edited plan on this Mac. No Claude request.'} className="inline-flex h-9 items-center rounded-full bg-inverse px-4 text-[13px] font-medium text-on-inverse disabled:opacity-40">Apply and render</button>
        <button type="button" id="cancel-edit" disabled={busy} onClick={() => onChange(null)} className={pill}>Cancel</button>
        <span className="text-[11px] text-faint">Renders locally. No Claude request.</span>
      </div>
    </div>
  )
}

// Use the preview as a visual reference in Claude Web: show the MP4 in Finder, and copy a prompt built here from the plan that made this exact MP4.
// Nothing is sent anywhere; you attach the file and paste the prompt yourself.
function MapReference({ boardId, m, skill, unapplied }: { boardId: string; m: MapPreviewState; skill: string; unapplied: boolean }) {
  const [copied, setCopied] = useState(false)
  const [open, setOpen] = useState(false)
  const [err, setErr] = useState('')
  const behind = planBehind(m)
  const ready = 'plan' in behind
  const prompt = ready ? buildPreviewPrompt({ idea: behind.idea, skill, plan: behind.plan, seconds: behind.video.seconds }) : ''
  const newer = ready && m.planAt !== behind.video.planAt
  return (
    <div id="map-reference" className="mt-1 flex flex-col gap-1.5 rounded-lg border border-line p-2.5">
      <div className="text-[12px] font-medium text-fg">Use this preview in Claude Web</div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" id="show-map-preview" onClick={() => void api.revealMapPreview(boardId, m.video!.file).then(() => setErr(''), (e) => setErr(errMsg(e)))} className={pill}><FolderOpen size={13} /> Show preview in Finder</button>
        <button type="button" id="copy-map-prompt" disabled={!ready} onClick={() => void api.copy(prompt).then(() => (setCopied(true), setTimeout(() => setCopied(false), 2500)))} className={pill}>{copied ? <><Check size={13} /> Copied</> : 'Copy prompt with preview'}</button>
        {ready && <button type="button" id="toggle-map-prompt" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="inline-flex items-center gap-1 text-[12px] text-muted hover:text-fg">{open ? <ChevronDown size={13} /> : <ChevronRight size={13} />} {open ? 'Hide the prompt' : 'Read the prompt'}</button>}
      </div>
      {ready ? (
        <p id="map-prompt-describes">The prompt describes the video shown above: {behind.plan.scenes.length} scenes, {behind.video.seconds.toFixed(1)} s, rendered {new Date(behind.video.renderedAt).toLocaleTimeString()}{behind.video.planAt === m.editedAt ? ' (your edited plan)' : ''}. Captions: {behind.plan.scenes.map((s) => `“${s.caption}”`).join(' · ')}</p>
      ) : <p id="map-prompt-missing" className="text-fg">{behind.missing}</p>}
      {newer && <p id="map-prompt-newer" className="text-fg">A newer plan is saved but its video hasn’t been drawn. The prompt still matches the video shown. Press Render again to update both.</p>}
      {unapplied && <p id="map-prompt-unapplied" className="text-fg">Your unapplied edits aren’t in this prompt. Apply and render to include them.</p>}
      {err && <p id="map-reference-error" className="text-danger"><ErrorText text={err} /></p>}
      <p className="text-faint">Attach the MP4 in Claude Web and paste the prompt. Neither button contacts Claude or Anthropic. {skill.trim() ? `Names the skill ${skill.trim()}.` : 'No skill name entered: it says “the skill we saved in this chat”.'}</p>
      {open && ready && <pre id="map-prompt-preview" className="max-h-72 overflow-y-auto rounded-lg bg-raised p-3 font-sans text-[12px] leading-relaxed break-words whitespace-pre-wrap text-fg select-text">{prompt}</pre>}
    </div>
  )
}
