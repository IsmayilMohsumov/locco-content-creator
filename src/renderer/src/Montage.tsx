import { Check, Film, Pencil, Play, Sparkles, Square, Trash2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Chat, MontageAsset, MontageScene, MontageView, PreviewView, Project, Skill, VisualElement } from '../../shared/types'
import { api, errMsg, mediaUrl } from './lib'
import { ErrorText, SelectChip } from './ui'

const field = 'rounded-xl border border-line bg-bg px-3 py-2.5 leading-relaxed focus:border-fg disabled:opacity-60'
const pill = 'inline-flex h-8 items-center gap-1.5 rounded-full border border-line px-3 text-[13px] hover:bg-raised disabled:opacity-40'
const solid = 'inline-flex h-9 items-center gap-2 rounded-full bg-inverse px-4 font-medium text-on-inverse disabled:opacity-40'
const MODELS = [{ value: '', label: 'Claude Sonnet 5.5' }, { value: 'claude-opus-5-5', label: 'Claude Opus 5.5' }]
const KINDS = [['image', 'Image'], ['footage', 'Footage'], ['text', 'Text overlay'], ['three', 'Three.js scene'], ['sound', 'Sound'], ['other', 'Other']] as const
const ELEMENT_KINDS = [['graphic', 'Graphic'], ['text', 'Text style'], ['three', 'Three.js scene'], ['footage', 'Footage']] as const
const secs = (n: number) => `${n.toFixed(1)} s`

export function MontagePanel({ chat, project, lastReply, onOpenProject }: { chat: Chat; project: Project; lastReply: string; onOpenProject: (id: string) => void }) {
  const [m, setM] = useState<MontageView | null>(null)
  const [skills, setSkills] = useState<Skill[]>([])
  const [elements, setElements] = useState<VisualElement[]>([])
  const [narr, setNarr] = useState('')
  const [vis, setVis] = useState('')
  const [model, setModel] = useState('')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const [replace, setReplace] = useState(false)

  const fail = (e: unknown) => setError(errMsg(e))
  const adopt = (v: MontageView) => (setM(v), setError(''), v)
  const refreshElements = () => void api.elements(project.id).then(setElements)
  useEffect(() => {
    void api.montage(chat.id).then((v) => (setM(v), setNarr(v.narration), setVis(v.visual)), fail)
    void api.skills(project.id).then(setSkills)
    refreshElements()
  }, [chat.id])
  useEffect(() => api.onMontageProgress((p) => p.chatId === chat.id && setProgress(p.text)), [chat.id])

  const approved = m?.plan?.status === 'approved'
  const dirty = !!m && (narr !== m.narration || vis !== m.visual)
  // The brief is saved a moment after typing stops, on leaving the box, and before it's confirmed or planned from.
  async function flush() {
    if (!m || (narr === m.narration && vis === m.visual)) return m
    try { return adopt(await api.saveBrief(chat.id, { narration: narr, visual: vis })) } catch (e) { fail(e); return m }
  }
  useEffect(() => {
    if (!dirty || approved) return
    const t = setTimeout(() => void flush(), 700)
    return () => clearTimeout(t)
  }, [narr, vis])

  const usable = skills.filter((s) => s.saved)
  const chosen = skills.find((s) => s.id === m?.skillId)
  if (!m) return <div className="flex-1" />

  async function confirm() {
    setError('')
    try {
      await flush()
      adopt(await api.confirmBrief(chat.id))
    } catch (e) { fail(e) }
  }
  async function plan() {
    if (m?.plan && !replace) return setReplace(true)
    setReplace(false)
    setError('')
    setBusy(true)
    setProgress('Starting…')
    try { adopt(await api.createPlan(chat.id, { model: model || undefined })) } catch (e) { fail(e) } finally { setBusy(false); setProgress('') }
  }
  const act = (p: Promise<MontageView>) => p.then(adopt, fail)
  const section = 'flex flex-col gap-3'
  const words = m.words
  const planned = m.plan

  return (
    <div className="flex-1 overflow-y-auto" id="montage">
      <div className="mx-auto flex max-w-3xl flex-col gap-9 px-6 pt-2 pb-24">
        <div>
          <h1 className="text-[24px] font-semibold tracking-tight">Montage plan</h1>
          <p className="mt-1 text-[13px] text-muted">Choose an approved skill, confirm the exact narration and the visual brief, then plan the scenes. The narration is never changed. Voiceover and rendering come later.</p>
        </div>

        <section className={section}>
          <h2 className="font-medium">1 · Approved skill</h2>
          {usable.length ? (
            <select id="montage-skill" value={m.skillId ?? ''} disabled={approved} onChange={(e) => void act(api.saveBrief(chat.id, { skillId: e.target.value || null }))} className="h-10 rounded-xl border border-line bg-bg px-3 disabled:opacity-60">
              <option value="">Choose a skill…</option>
              {usable.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          ) : (
            <p className="rounded-xl border border-dashed border-line px-4 py-4 text-[13px] text-muted">
              {project.name} has no approved skill yet. Open its Skills section, create a draft and press “Approve and save”.{' '}
              <button type="button" onClick={() => onOpenProject(project.id)} className="underline underline-offset-2">Open {project.name}</button>
            </p>
          )}
          {m.skillMissing && <p className="text-[13px] text-danger">The skill chosen for this Reel no longer exists. Choose another.</p>}
          {chosen?.saved && (
            <details className="rounded-xl border border-line p-3 text-[13px]">
              <summary className="cursor-pointer">Its approved rules, which the plan will follow</summary>
              <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-raised p-2 text-[12px]">{chosen.saved.rules}</pre>
            </details>
          )}
        </section>

        <section className={section}>
          <div className="flex items-center justify-between">
            <h2 className="font-medium">2 · Brief</h2>
            <span id="brief-status" className="text-[13px] text-muted">
              {m.confirmedAt ? <span className="inline-flex items-center gap-1 font-medium text-fg"><Check size={13} /> Confirmed</span> : 'Not confirmed'}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <label className="text-[13px] font-medium" htmlFor="montage-narration">Exact narration <span className="font-normal text-muted">· kept word for word</span></label>
            <button type="button" disabled={!lastReply || approved} onClick={() => setNarr(lastReply)} className={pill}>Use last reply</button>
          </div>
          <textarea id="montage-narration" rows={7} readOnly={approved} value={narr} onChange={(e) => setNarr(e.target.value)} onBlur={() => void flush()}
            placeholder="The narration exactly as it will be spoken." className={field} />
          <div className="flex items-center justify-between">
            <label className="text-[13px] font-medium" htmlFor="montage-visual">Visual brief</label>
            <button type="button" disabled={!lastReply || approved} onClick={() => setVis(lastReply)} className={pill}>Use last reply</button>
          </div>
          <textarea id="montage-visual" rows={4} readOnly={approved} value={vis} onChange={(e) => setVis(e.target.value)} onBlur={() => void flush()}
            placeholder="What it should look like: the look, the characters, the mood, what must appear." className={field} />
          <div className="flex items-center gap-3">
            <button type="button" id="confirm-brief" disabled={approved || !m.skillId || !narr.trim() || !vis.trim() || (!!m.confirmedAt && !dirty)} onClick={confirm} className={solid}>
              <Check size={15} /> Confirm brief
            </button>
            <span className="text-[13px] text-muted">{words} word{words === 1 ? '' : 's'}{words > 0 && ` · about ${secs(words / 2.4)} spoken (provisional)`}</span>
          </div>
          {approved && <p className="text-[13px] text-muted">The plan is approved. Reopen it below to change the brief.</p>}
        </section>

        <section className={section} id="plan">
          <h2 className="font-medium">3 · Scenes</h2>
          <div className="flex flex-wrap items-center gap-2">
            <SelectChip title="Model that plans the scenes" label={MODELS.find((x) => x.value === model)?.label ?? 'Claude Sonnet 5.5'} value={model} onChange={setModel} options={MODELS} />
            <button type="button" id="create-plan" disabled={busy || approved || !m.confirmedAt || !m.skillId || dirty} onClick={plan} className={solid}>
              <Sparkles size={15} /> {replace ? 'Replace the current plan' : 'Create Montage Plan'}
            </button>
            {replace && <button type="button" onClick={() => setReplace(false)} className={pill}>Keep it</button>}
            {busy && <button type="button" onClick={() => api.stopPlan(chat.id)} className={pill}>Stop</button>}
          </div>
          {!m.confirmedAt && !approved && <p className="text-[13px] text-muted">Confirm the brief first: the plan uses exactly the confirmed narration and visual brief with the approved skill's rules.</p>}
          {busy && <p className="text-[13px] text-muted">{progress}</p>}
          {error && <p className="text-danger" id="montage-error"><ErrorText text={error} /></p>}

          {planned && (
            <div className="flex flex-col gap-4" id="plan-body">
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line px-3 py-2 text-[13px]">
                <span id="plan-status" className={`rounded-full px-2.5 py-0.5 text-[12px] font-medium ${approved ? 'bg-inverse text-on-inverse' : 'bg-raised'}`}>{approved ? 'Approved' : 'Draft'}</span>
                <span className="text-muted">Planned with {planned.skillName} · {planned.scenes.length} scenes · timing is <span className="font-medium text-fg">provisional</span>: estimated from word count at {planned.rate} words/s ({planned.rateSource === 'default' ? 'default pace' : 'the pace of the skill’s reference videos'}). A voiceover will set the real timing.</span>
              </div>
              {m.stale && <p className="rounded-xl border border-line px-3 py-2 text-[13px] text-danger">The brief changed after this plan was made. Confirm it and create the plan again.</p>}
              {m.rulesChanged && <p className="rounded-xl border border-line px-3 py-2 text-[13px]">The skill’s approved rules changed after this plan was made. You can keep this plan or create it again.</p>}
              {planned.notes && <p className="text-[13px] text-muted"><span className="font-medium text-fg">Planner’s notes: </span>{planned.notes}</p>}

              {planned.scenes.map((s, i) => (
                <SceneCard key={s.id} scene={s} index={i} last={i === planned.scenes.length - 1} locked={approved} elements={elements}
                  onSave={(patch) => api.editScene(chat.id, s.id, patch).then((v) => (adopt(v), ''), (e) => errMsg(e))} onMerge={() => void act(api.mergeScene(chat.id, s.id))} />
              ))}

              {planned.suggested.length > 0 && !approved && (
                <div className="flex flex-col gap-2 rounded-xl border border-line p-3 text-[13px]" id="suggested">
                  <div className="font-medium">Suggested reusable elements</div>
                  {planned.suggested.map((sg, i) => (
                    <div key={sg.name} className="flex items-center gap-2">
                      <span className="min-w-0 flex-1"><span className="font-medium">{sg.name}</span> <span className="text-muted">{sg.description}</span></span>
                      <button type="button" onClick={() => void act(api.acceptSuggestion(chat.id, i)).then(refreshElements)} className={pill}>Add to project elements</button>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                {approved ? (
                  <>
                    <span id="approved-note" className="inline-flex items-center gap-1.5 text-[13px] font-medium"><Check size={14} /> Approved {planned.approvedAt && new Date(planned.approvedAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
                    <button type="button" id="reopen-plan" onClick={() => void act(api.reopenPlan(chat.id))} className={pill}>Reopen for editing</button>
                  </>
                ) : (
                  <button type="button" id="approve-plan" disabled={busy} onClick={() => void act(api.approvePlan(chat.id))} className={solid}><Check size={15} /> Approve plan</button>
                )}
              </div>
            </div>
          )}
        </section>

        {planned && <PreviewSection chatId={chat.id} approved={!!approved} />}

        <ElementsSection projectId={project.id} projectName={project.name} elements={elements} onChanged={refreshElements} />
      </div>
    </div>
  )
}

function SceneCard({ scene, index, last, locked, elements, onSave, onMerge }: {
  scene: MontageScene
  index: number
  last: boolean
  locked: boolean
  elements: VisualElement[]
  onSave: (patch: { screen?: string; trigger?: string; assets?: { id?: string; kind: string; description: string }[]; elements?: string[]; three?: string }) => Promise<string>
  onMerge: () => void
}) {
  const [screen, setScreen] = useState(scene.screen)
  const [trigger, setTrigger] = useState(scene.trigger)
  const [three, setThree] = useState(scene.three)
  const [assets, setAssets] = useState<MontageAsset[]>(scene.assets)
  const [err, setErr] = useState('')
  useEffect(() => (setScreen(scene.screen), setTrigger(scene.trigger), setThree(scene.three), setAssets(scene.assets)), [scene])
  const save = (patch: Parameters<typeof onSave>[0]) => onSave(patch).then(setErr)
  // The trigger inside the narration, marked.
  const words = [...scene.narration.matchAll(/\S+/g)]
  const at = words[scene.triggerWord - scene.from]?.index ?? Math.max(0, scene.narration.indexOf(scene.trigger))
  const pre = scene.narration.slice(0, at)
  const hit = scene.narration.slice(at, at + scene.trigger.length)
  const post = scene.narration.slice(at + scene.trigger.length)
  const commitAssets = (next: MontageAsset[]) => (setAssets(next), void save({ assets: next }))

  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-line p-4" data-scene={index + 1}>
      <div className="flex items-center gap-2 text-[13px]">
        <span className="font-medium">Scene {index + 1}</span>
        <span className="text-muted" title="Estimated from the word count; a voiceover will set real timing.">≈ {secs(scene.start)}–{secs(scene.end)} · provisional</span>
        <span className="ml-auto text-muted">words {scene.from}–{scene.to}</span>
        {!last && !locked && <button type="button" onClick={onMerge} className={pill}>Join with next</button>}
      </div>
      <p className="rounded-xl bg-raised px-3 py-2 leading-relaxed whitespace-pre-wrap" data-narration>
        <span className="mr-2 text-[11px] font-medium tracking-wide text-muted uppercase">Narration, word for word</span><br />
        {pre}<mark className="rounded bg-inverse px-1 text-on-inverse">{hit}</mark>{post}
      </p>
      <label className="flex flex-col gap-1.5">
        <span className="text-[13px] font-medium">On screen</span>
        <textarea rows={3} disabled={locked} value={screen} onChange={(e) => setScreen(e.target.value)} onBlur={() => screen !== scene.screen && void save({ screen })} className={field} />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className="text-[13px] font-medium">Triggered by <span className="font-normal text-muted">· the exact words that make it change (≈ {secs(scene.triggerAt)}, provisional)</span></span>
        <input disabled={locked} value={trigger} onChange={(e) => setTrigger(e.target.value)} onBlur={() => trigger !== scene.trigger && void save({ trigger })}
          className={`${field} h-10 py-0`} data-trigger />
      </label>
      {scene.basedOn && <p className="text-[12px] text-muted">Skill rule: {scene.basedOn}</p>}
      <div className="flex flex-col gap-1.5">
        <span className="text-[13px] font-medium">Assets needed</span>
        {assets.map((a, k) => (
          <div key={a.id} className="flex items-center gap-2">
            <select disabled={locked} value={a.kind} onChange={(e) => commitAssets(assets.map((x, j) => (j === k ? { ...x, kind: e.target.value as MontageAsset['kind'] } : x)))} className="h-9 rounded-lg border border-line bg-bg px-2 text-[13px]">
              {KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <input disabled={locked} value={a.description} onChange={(e) => setAssets(assets.map((x, j) => (j === k ? { ...x, description: e.target.value } : x)))} onBlur={() => void save({ assets })}
              className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-bg px-3 text-[13px] focus:border-fg" aria-label="Asset description" />
            {!locked && <button type="button" aria-label="Remove asset" onClick={() => commitAssets(assets.filter((_, j) => j !== k))} className="rounded-lg p-1.5 text-muted hover:bg-raised"><X size={14} /></button>}
          </div>
        ))}
        {!assets.length && <span className="text-[13px] text-muted">None listed.</span>}
        {!locked && <button type="button" onClick={() => setAssets([...assets, { id: crypto.randomUUID(), kind: 'image', description: '' }])} /* kept here until it has a description */ className={`${pill} self-start`}>+ Add asset</button>}
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-[13px] font-medium">Reusable elements</span>
        <div className="flex flex-wrap gap-1.5">
          {elements.map((e) => {
            const on = scene.elements.includes(e.id)
            return (
              <button key={e.id} type="button" disabled={locked} aria-pressed={on} title={e.description}
                onClick={() => void save({ elements: on ? scene.elements.filter((x) => x !== e.id) : [...scene.elements, e.id] })}
                className={`inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[12px] ${on ? 'border-fg bg-raised font-medium' : 'border-line text-muted hover:bg-raised'}`}>
                {on && <Check size={11} />} {e.name}
              </button>
            )
          })}
          {!elements.length && <span className="text-[13px] text-muted">No elements in this project yet. Add one under “Reusable visual elements” below.</span>}
        </div>
      </div>
      <label className="flex flex-col gap-1.5">
        <span className="text-[13px] font-medium">Three.js scene <span className="font-normal text-muted">· optional description of a custom 3D scene</span></span>
        <textarea rows={3} disabled={locked} value={three} onChange={(e) => setThree(e.target.value)} onBlur={() => three !== scene.three && void save({ three })}
          placeholder="Objects, materials, lighting, camera, and how it animates on the trigger word." className={field} />
      </label>
      {err && <p className="text-[13px] text-danger" data-scene-error>{err}</p>}
    </div>
  )
}

function ElementsSection({ projectId, projectName, elements, onChanged }: { projectId: string; projectName: string; elements: VisualElement[]; onChanged: () => void }) {
  const [form, setForm] = useState<{ id?: string; name: string; kind: string; description: string; three: string } | null>(null)
  const [error, setError] = useState('')
  const save = () => {
    if (!form) return
    api.saveElement(projectId, form).then(() => (setForm(null), setError(''), onChanged()), (e) => setError(errMsg(e)))
  }
  return (
    <section className="flex flex-col gap-3" id="elements">
      <div className="flex items-center justify-between">
        <h2 className="font-medium">Reusable visual elements <span className="font-normal text-muted">· {elements.length}, shared by every Reel in {projectName}</span></h2>
        <button type="button" id="new-element" onClick={() => setForm({ name: '', kind: 'graphic', description: '', three: '' })} className={pill}><Film size={13} /> New element</button>
      </div>
      {form && (
        <div className="flex flex-col gap-2 rounded-xl border border-line bg-side p-3">
          <input id="element-name" autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Name, e.g. Closed shop door" className={`${field} h-10 py-0`} />
          <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })} className="h-10 rounded-xl border border-line bg-bg px-3">
            {ELEMENT_KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <textarea id="element-description" rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="What it looks like and how it behaves." className={field} />
          <textarea rows={2} value={form.three} onChange={(e) => setForm({ ...form, three: e.target.value })} placeholder="Three.js scene description (optional)" className={field} />
          {error && <p className="text-[13px] text-danger">{error}</p>}
          <div className="flex gap-2">
            <button type="button" id="save-element" disabled={!form.name.trim()} onClick={save} className={solid}>Save element</button>
            <button type="button" onClick={() => (setForm(null), setError(''))} className="h-9 rounded-full px-3 hover:bg-raised">Cancel</button>
          </div>
        </div>
      )}
      {elements.map((e) => (
        <div key={e.id} className="flex items-start gap-2 rounded-xl border border-line px-3 py-2 text-[13px]" data-element={e.name}>
          <div className="min-w-0 flex-1">
            <span className="font-medium">{e.name}</span> <span className="text-muted">· {ELEMENT_KINDS.find(([v]) => v === e.kind)?.[1]}</span>
            <p className="text-muted">{e.description}</p>
            {e.three && <p className="text-muted">Three.js: {e.three}</p>}
          </div>
          <button type="button" aria-label={`Edit ${e.name}`} onClick={() => setForm({ id: e.id, name: e.name, kind: e.kind, description: e.description, three: e.three ?? '' })} className="rounded-lg p-1.5 text-muted hover:bg-raised"><Pencil size={14} /></button>
          <button type="button" aria-label={`Delete ${e.name}`} onClick={() => api.deleteElement(projectId, e.id).then(() => (setError(''), onChanged()), (er) => setError(errMsg(er)))} className="rounded-lg p-1.5 text-muted hover:bg-raised"><Trash2 size={14} /></button>
        </div>
      ))}
      {!elements.length && !form && <p className="text-[13px] text-muted">A recurring graphic, text style or 3D scene you want to reuse across this project's Reels. Describe it once, then attach it to scenes.</p>}
      {!form && error && <p className="text-[13px] text-danger">{error}</p>}
    </section>
  )
}

// --- Silent preview ---

const when = (t: number) => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

function PreviewSection({ chatId, approved }: { chatId: string; approved: boolean }) {
  const [v, setV] = useState<PreviewView | null>(null)
  const [busy, setBusy] = useState(false)
  const [ask, setAsk] = useState(false)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const video = useRef<HTMLVideoElement>(null)
  const load = () => void api.preview(chatId).then(setV, (e) => setError(errMsg(e)))
  useEffect(load, [chatId, approved])
  useEffect(() => api.onPreviewProgress((p) => p.chatId === chatId && setProgress(p.text)), [chatId])

  const render = async () => {
    setAsk(false)
    setBusy(true)
    setError('')
    setProgress('Starting…')
    try {
      setV(await api.renderPreview(chatId))
    } catch (e) {
      setError(errMsg(e))
      load()
    } finally {
      setBusy(false)
      setProgress('')
    }
  }
  const seek = (t: number) => {
    if (!video.current) return
    video.current.currentTime = t
    video.current.pause()
  }

  const section = 'flex flex-col gap-3 rounded-2xl border border-line p-4'
  if (!v) return <section className={section} id="preview"><h2 className="font-medium">4 · Silent preview</h2></section>
  const needs = v.needsClaude
  const blocked = !v.ready || (needs && !v.hasKey)
  return (
    <section className={section} id="preview">
      <div className="flex items-center justify-between">
        <h2 className="font-medium">4 · Silent preview</h2>
        <span className="text-[13px] text-muted">1080×1920 · no sound · timing provisional</span>
      </div>
      {!v.ready ? (
        <p className="text-[13px] text-muted" id="preview-why">{v.why}</p>
      ) : (
        <>
          <p className="text-[13px] text-muted">
            Plays the approved plan with its provisional word timing, the skill’s palette and its caption rules. It needs no MP3 and no ElevenLabs key.
            {needs ? ' The first time, Claude writes a scene script from the plan; the script is saved so later renders reuse it.' : ` The scene script was saved ${v.scriptSavedAt ? when(v.scriptSavedAt) : ''}, so rendering again makes no Anthropic call.`}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {busy ? (
              <button type="button" id="stop-preview" onClick={() => void api.stopPreview(chatId)} className={pill}><Square size={13} /> Stop</button>
            ) : ask ? (
              <>
                <span id="render-ask" className="text-[13px]">This sends the plan to {v.model} once to write the scene script (the only Anthropic call).</span>
                <button type="button" id="confirm-render" onClick={() => void render()} className={solid}><Play size={15} /> Call Anthropic and render</button>
                <button type="button" onClick={() => setAsk(false)} className={pill}>Cancel</button>
              </>
            ) : (
              <button type="button" id="render-preview" disabled={blocked} onClick={() => (needs ? setAsk(true) : void render())} className={solid}>
                <Film size={15} /> {v.video ? 'Render silent preview again' : 'Render silent preview'}
              </button>
            )}
            {busy && <span id="preview-progress" className="text-[13px] text-muted">{progress}</span>}
            {needs && !v.hasKey && !busy && <span className="text-[13px] text-muted">Add your Claude key in Settings first.</span>}
          </div>
          {error && <p className="text-danger" id="preview-error"><ErrorText text={error} /></p>}

          {v.video && (
            <div className="flex flex-col gap-3">
              {v.stale && <p id="preview-stale" className="rounded-xl border border-line px-3 py-2 text-[13px]">The plan changed after this video was rendered. Render again to match it.</p>}
              <div className="flex flex-wrap items-start gap-5">
                <video ref={video} id="preview-video" key={v.video.file} src={mediaUrl({ kind: 'media', file: v.video.file })} controls muted loop playsInline
                  className="aspect-[9/16] h-[560px] max-w-full rounded-xl border border-line bg-black" />
                <div className="flex min-w-[240px] flex-1 flex-col gap-2 text-[13px]">
                  <div className="font-medium">Cues <span className="font-normal text-muted">· click to jump · provisional</span></div>
                  {v.video.cues.map((c, i) => (
                    <button key={i} type="button" data-cue={c.label} onClick={() => seek(c.at)} className="flex items-baseline justify-between gap-3 rounded-lg border border-line px-3 py-1.5 text-left hover:bg-raised">
                      <span><span className="font-medium">{c.label}</span> <span className="text-muted">at “{c.text}”</span></span>
                      <span className="shrink-0 tabular-nums text-muted">≈ {secs(c.at)} · frame {c.frame}</span>
                    </button>
                  ))}
                  <div className="text-muted">{v.video.frames} frames at {v.video.fps} fps · {secs(v.video.seconds)} · no audio track · rendered {when(v.video.renderedAt)} in {(v.video.renderMs / 1000).toFixed(0)} s · script {v.video.scriptSource === 'saved' ? 'reused' : 'new'}</div>
                </div>
              </div>
            </div>
          )}

          {v.script && (
            <details className="text-[13px]">
              <summary className="cursor-pointer text-muted">Scene script · palette, caption rules, events</summary>
              <div className="mt-2 flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2" id="script-palette">
                  {Object.entries(v.script.palette).map(([k, c]) => (
                    <span key={k} className="inline-flex items-center gap-1.5 rounded-full border border-line px-2 py-0.5"><span className="size-3 rounded-full border border-line" style={{ background: c }} />{k} {c}</span>
                  ))}
                </div>
                <div className="text-muted">Captions: {v.script.captions.minWords}–{v.script.captions.maxWords} words a group, {Math.round(v.script.captions.y * 100)}% down, {Math.round(v.script.captions.margin * 100)}% side margins, {v.script.captions.uppercase ? 'capitals' : 'as written'}, key words {v.script.captions.keyWords.join(', ') || 'none'}.</div>
                <ul className="flex flex-col gap-0.5 text-muted">
                  {v.script.events.map((e, i) => <li key={i}>word {e.word} · {e.type}{'name' in e ? ` ${e.name}` : ''}{'text' in e ? ` “${e.text}”` : ''}{'glyph' in e ? ` ${e.glyph}` : ''}{'factor' in e ? ` ×${e.factor}` : ''}{'day' in e ? ` day ${e.day + 1}` : ''}</li>)}
                </ul>
                {v.script.notes && <p className="text-muted">{v.script.notes}</p>}
              </div>
            </details>
          )}

          <div className="flex flex-col gap-1 text-[13px]" id="preview-steps">
            <div className="font-medium">What each step uses</div>
            {v.steps.map((st) => (
              <div key={st.name} className="flex items-baseline gap-2">
                <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] ${st.where === 'Anthropic' ? 'border-fg font-medium' : 'border-line text-muted'}`}>{st.where}</span>
                <span><span className="font-medium">{st.name}.</span> <span className="text-muted">{st.note}</span></span>
              </div>
            ))}
          </div>
          {v.calls.length > 0 && (
            <div className="flex flex-col gap-1 text-[13px]" id="preview-calls">
              <div className="font-medium">Anthropic calls made for this preview</div>
              {v.calls.map((c) => (
                <div key={c.id} className="flex flex-wrap gap-x-3 text-muted">
                  <span>{when(c.at)}</span><span>{c.step}</span><span>{c.model}</span>
                  <span className="tabular-nums">{c.inputTokens.toLocaleString('en-GB')} in · {c.outputTokens.toLocaleString('en-GB')} out{c.cacheReadTokens + c.cacheWriteTokens > 0 && ` · cache ${c.cacheReadTokens.toLocaleString('en-GB')} read / ${c.cacheWriteTokens.toLocaleString('en-GB')} written`}</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  )
}
