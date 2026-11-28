import { Check, FileText, Film, FolderOpen, Folder, Sparkles, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { SPEECH_LANGUAGES, WHISPER_MODELS } from '../../shared/models'
import type { Project, Skill, SkillCoverage, SkillInputs, WhisperStatus } from '../../shared/types'
import { ACCEPT_IMAGES, ACCEPT_VIDEO, api, errMsg, mediaUrl, toAttachments } from './lib'
import { Markdown } from './Markdown'
import { ErrorText, Header, IconButton, SelectChip } from './ui'

const MODELS = [
  { value: '', label: 'Claude Sonnet 5.5' },
  { value: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
]
const field = 'rounded-xl border border-line bg-bg px-3 py-2.5 leading-relaxed focus:border-fg'
const pill = 'inline-flex h-8 items-center gap-1.5 rounded-full border border-line px-3 text-[13px] hover:bg-raised disabled:opacity-40'
const solid = 'inline-flex h-9 items-center gap-2 rounded-full bg-inverse px-4 font-medium text-on-inverse disabled:opacity-40'

// Line by line, which lines of `after` are new and which of `before` are gone.
function diffLines(before: string, after: string) {
  const a = before.split('\n')
  const b = after.split('\n')
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const out: { kind: 'same' | 'add' | 'del'; text: string }[] = []
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) (out.push({ kind: 'same', text: a[i] }), i++, j++)
    else if (j < b.length && (i === a.length || dp[i][j + 1] >= dp[i + 1][j])) out.push({ kind: 'add', text: b[j++] })
    else out.push({ kind: 'del', text: a[i++] })
  }
  return out
}

function Coverage({ c }: { c: SkillCoverage }) {
  return (
    <div className="flex flex-col gap-1.5 rounded-xl border border-line p-3 text-[13px]">
      <div className="font-medium">What this was built from</div>
      <div>Board: {c.board.sent} of {c.board.total} screenshots sent · {c.categories} categor{c.categories === 1 ? 'y' : 'ies'} with notes · limit {c.imageBudget} images · {c.model}</div>
      {c.videos.map((v) => (
        <div key={v.name} className="text-muted">
          <span className="text-fg">{v.name}</span> ({Math.round(v.seconds)} s):{' '}
          {v.status === 'sampled' ? `${v.frames} frames, about every ${v.stepSeconds} s over the first ${v.coveredSeconds} s` : `skipped${v.note ? ` (${v.note})` : ''}`}
          {' · '}speech: {({ words: 'transcribed', 'no-speech': 'none found', 'no-audio': 'no audio track', pending: 'will be transcribed', unavailable: 'unavailable', failed: 'failed', skipped: 'not read' })[v.transcript]}
          {v.transcriptNote ? ` – ${v.transcriptNote}` : ''}
        </div>
      ))}
      <div className="text-muted">Audio: {c.audio}</div>
      {c.gaps.length > 0 && (
        <ul className="list-disc pl-5 text-muted">
          {c.gaps.map((g, i) => <li key={i}>{g}</li>)}
        </ul>
      )}
    </div>
  )
}

export function SkillView({ skillId, project, header, onOpenProject, onChanged }: {
  skillId: string
  project: Project
  header: { collapsed: boolean; onExpand: () => void }
  onOpenProject: (id: string) => void
  onChanged: () => void
}) {
  const [skill, setSkill] = useState<Skill | null>(null)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [catName, setCatName] = useState('')
  const [catNotes, setCatNotes] = useState('')
  const [model, setModel] = useState('')
  const [feedback, setFeedback] = useState('')
  const [inputs, setInputs] = useState<SkillInputs | null>(null)
  const [progress, setProgress] = useState('')
  const [busy, setBusy] = useState<'' | 'draft' | 'inputs' | 'import'>('')
  const [text, setText] = useState({ rules: '', example: '', summary: '' })
  const [where, setWhere] = useState<{ database: string; skillFile: string; skillFileExists: boolean; uploads: string } | null>(null)
  const [name, setName] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [instr, setInstr] = useState('')
  const [ws, setWs] = useState<WhisperStatus | null>(null)
  const [wsModel, setWsModel] = useState('')
  const [wsLog, setWsLog] = useState('')
  const [wsBusy, setWsBusy] = useState(false)
  const [txResults, setTxResults] = useState<{ name: string; state: string; note?: string }[] | null>(null)

  const adopt = (s: Skill) => (setSkill(s), s)
  const fail = (e: unknown) => setError(errMsg(e))
  useEffect(() => void api.skills(project.id).then((all) => {
    const s = all.find((x) => x.id === skillId)
    if (s) (setSkill(s), setName(s.name), setInstr(s.instructions ?? ''))
  }), [skillId, project.id])
  useEffect(() => void api.whisperStatus().then((s) => (setWs(s), setWsModel(s.model))), [])
  useEffect(() => api.onWhisperProgress(setWsLog), [])
  useEffect(() => api.onSkillProgress((p) => p.id === skillId && setProgress(p.text)), [skillId])
  useEffect(() => void (skill?.saved && api.skillWhere(skillId).then(setWhere)), [skillId, skill?.saved?.at])
  // A new draft replaces the text in the editors.
  const draftAt = skill?.draft?.at
  useEffect(() => {
    if (skill?.draft) setText({ rules: skill.draft.rules, example: skill.draft.example, summary: skill.draft.summary })
  }, [draftAt])

  // The instructions are saved with the skill a moment after typing stops, on leaving the box, and before anything is sent to Claude.
  // Saving them touches nothing else: the draft and the approved rules stay as they are.
  const savedInstr = skill?.instructions ?? ''
  async function saveInstr() {
    if (!skill || instr.trim() === savedInstr.trim()) return
    try { adopt(await api.setSkillInstructions(skillId, instr)) } catch (e) { fail(e) }
  }
  useEffect(() => {
    if (!skill || instr.trim() === savedInstr.trim()) return
    const t = setTimeout(() => void saveInstr(), 700)
    return () => clearTimeout(t)
  }, [instr])
  const catMatch = useMemo(() => skill?.categories.find((c) => c.name.toLowerCase() === catName.trim().toLowerCase()), [skill, catName])
  const picker = useRef<HTMLInputElement>(null)
  if (!skill) return <div className="flex h-full flex-col"><Header {...header} /></div>
  const fileOf = (f: string) => skill.board.find((b) => b.file === f)
  const newRefs = skill.saved ? [...skill.board.map((b) => b.file), ...skill.videos.map((v) => v.file.file)].filter((f) => !skill.saved!.refs.includes(f)).length : 0

  async function importFiles(list: FileList | File[], accept: string, add: (files: Awaited<ReturnType<typeof toAttachments>>) => Promise<Skill>) {
    setError('')
    const files = [...list]
    const ok = files.filter((f) => accept.split(',').includes(f.type))
    setNote(ok.length < files.length ? `${files.length - ok.length} file(s) skipped: wrong type.` : '')
    setBusy('import')
    try {
      const added = []
      // One at a time: videos are large.
      for (const [i, f] of ok.entries()) {
        setProgress(`Importing ${i + 1} of ${ok.length}: ${f.name}`)
        added.push(...(await toAttachments([f], accept, skillId)))
      }
      if (added.length) adopt(await add(added))
    } catch (e) {
      fail(e)
    } finally {
      setBusy('')
      setProgress('')
    }
  }
  const saveSelection = () =>
    api.saveCategory(skillId, {
      id: catMatch?.id, name: catName, notes: catNotes.trim() || catMatch?.notes || '',
      shots: [...(catMatch?.shots ?? []), ...picked],
    }).then((s) => (adopt(s), setPicked([]), setCatName(''), setCatNotes(''), setError('')), fail)
  const saveCat = (id: string, patch: Partial<{ name: string; notes: string; shots: string[] }>) => {
    const c = skill.categories.find((x) => x.id === id)!
    return api.saveCategory(skillId, { id, name: c.name, notes: c.notes, shots: c.shots, ...patch }).then(adopt, fail)
  }

  async function check() {
    setError('')
    setBusy('inputs')
    try { await saveInstr(); setInputs(await api.skillInputs(skillId, model || undefined)) } catch (e) { fail(e) } finally { setBusy('') }
  }
  async function draft() {
    setError('')
    setBusy('draft')
    setProgress('Starting…')
    try {
      await saveInstr()
      adopt(await api.draftSkill(skillId, { model: model || undefined, feedback: feedback.trim() || undefined }))
      setFeedback('')
      setInputs(null)
    } catch (e) {
      fail(e)
    } finally {
      setBusy('')
      setProgress('')
    }
  }
  async function setupLocal() {
    setError('')
    setWsBusy(true)
    setWsLog('Starting…')
    try { setWs(await api.setupWhisper(wsModel || WHISPER_MODELS[0].id)); setInputs(null) } catch (e) { fail(e) } finally { setWsBusy(false) }
  }
  async function transcribe() {
    setError('')
    setBusy('draft')
    setProgress('Starting…')
    setTxResults(null)
    try {
      const r = await api.transcribeVideos(skillId)
      adopt(r.skill)
      setTxResults(r.results)
      setInputs(null) // the coverage shown earlier is out of date now
    } catch (e) { fail(e) } finally { setBusy(''); setProgress('') }
  }
  const saveDraft = () => api.editDraft(skillId, text).then(adopt, fail)
  const approve = async () => {
    try {
      await api.editDraft(skillId, text)
      adopt(await api.approveDraft(skillId))
      setError('')
      onChanged()
    } catch (e) { fail(e) }
  }
  const dropTo = (accept: string, add: (files: Awaited<ReturnType<typeof toAttachments>>) => Promise<Skill>) => (e: React.DragEvent) => {
    e.preventDefault()
    void importFiles(e.dataTransfer.files, accept, add)
  }

  const d = skill.draft
  const proposed = d && skill.saved ? diffLines(skill.saved.rules, text.rules) : null
  const section = 'flex flex-col gap-3'
  return (
    <div className="flex h-full flex-col">
      <Header {...header}>
        <button type="button" onClick={() => onOpenProject(project.id)} className="no-drag inline-flex shrink-0 items-center gap-1.5 text-muted hover:text-fg">
          <Folder size={14} /> {project.name}
        </button>
        <span className="text-faint">/</span>
        <span className="truncate font-medium">Skill</span>
      </Header>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-9 px-6 pt-2 pb-20">
          <div className="flex items-center gap-3">
            <input
              id="skill-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => name.trim() && name.trim() !== skill.name && api.renameSkill(skillId, name).then(adopt, (e) => (fail(e), setName(skill.name)))}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
              aria-label="Skill name"
              className="min-w-0 flex-1 bg-transparent text-[26px] font-semibold tracking-tight"
            />
            <span className="shrink-0 text-[13px] text-muted">{skill.saved ? 'Saved skill' : 'Not saved yet'}</span>
          </div>

          <section className={section} onDragOver={(e) => e.preventDefault()} onDrop={dropTo(ACCEPT_IMAGES, (a) => api.addBoard(skillId, a))}>
            <div className="flex items-center justify-between">
              <h2 className="font-medium">Inspiration board <span className="font-normal text-muted">· {skill.board.length} screenshot{skill.board.length === 1 ? '' : 's'}</span></h2>
              <button type="button" disabled={busy === 'import'} onClick={() => picker.current?.click()} className={pill}>Import screenshots</button>
              <input id="import-shots" ref={picker} type="file" multiple accept={ACCEPT_IMAGES} hidden
                onChange={(e) => (e.target.files && importFiles(e.target.files, ACCEPT_IMAGES, (a) => api.addBoard(skillId, a)), (e.target.value = ''))} />
            </div>
            {skill.board.length ? (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-2" id="board">
                {skill.board.map((b) => {
                  const cats = skill.categories.filter((c) => c.shots.includes(b.file)).length
                  const on = picked.includes(b.file)
                  return (
                    <div key={b.file} className="group relative">
                      <button type="button" title={b.name} onClick={() => setPicked((p) => (on ? p.filter((f) => f !== b.file) : [...p, b.file]))}
                        className={`block aspect-square w-full overflow-hidden rounded-xl border-2 ${on ? 'border-fg' : 'border-transparent'}`}>
                        <img src={mediaUrl(b)} alt={b.name} className="size-full object-cover" />
                      </button>
                      {on && <span className="absolute top-1.5 left-1.5 flex size-5 items-center justify-center rounded-full bg-inverse text-on-inverse"><Check size={12} /></span>}
                      {cats > 0 && <span className="absolute bottom-1.5 left-1.5 rounded-full bg-inverse px-1.5 text-[11px] text-on-inverse" title="In categories">{cats}</span>}
                      <button type="button" aria-label={`Remove ${b.name}`} onClick={() => api.removeBoard(skillId, b.file).then((s) => (adopt(s), setPicked((p) => p.filter((f) => f !== b.file))), fail)}
                        className="absolute -top-1.5 -right-1.5 hidden size-5 items-center justify-center rounded-full bg-inverse text-on-inverse group-hover:flex"><X size={12} /></button>
                    </div>
                  )
                })}
              </div>
            ) : (
              <p className="rounded-xl border border-dashed border-line px-4 py-8 text-center text-[13px] text-muted">Drop screenshots here, or import them. They stay on your Mac.</p>
            )}
            {picked.length > 0 && (
              <div className="flex flex-col gap-2 rounded-xl border border-line bg-side p-3" id="selection">
                <div className="text-[13px] text-muted">{picked.length} selected. Name a category and say what you liked and how to apply it. The same screenshot can be in several categories.</div>
                <input id="category-name" list="category-names" value={catName} onChange={(e) => setCatName(e.target.value)} placeholder="Category name, e.g. Fonts" className={`${field} h-10 py-0`} />
                <datalist id="category-names">{skill.categories.map((c) => <option key={c.id} value={c.name} />)}</datalist>
                <textarea id="category-notes" rows={3} value={catNotes} onChange={(e) => setCatNotes(e.target.value)}
                  placeholder={catMatch ? `Notes for "${catMatch.name}" (leave empty to keep the current ones)` : 'What you liked and how it should be applied…'} className={`${field} resize-none`} />
                <div className="flex items-center gap-2">
                  <button type="button" id="save-category" disabled={!catName.trim()} onClick={saveSelection} className={solid}>{catMatch ? `Add to “${catMatch.name}”` : 'Save category'}</button>
                  <button type="button" onClick={() => setPicked([])} className="h-9 rounded-full px-3 hover:bg-raised">Clear selection</button>
                </div>
              </div>
            )}
          </section>

          <section className={section}>
            <h2 className="font-medium">Categories <span className="font-normal text-muted">· {skill.categories.length}</span></h2>
            {skill.categories.map((c) => (
              <CategoryCard key={c.id} cat={c} fileOf={fileOf}
                onName={(n) => saveCat(c.id, { name: n })} onNotes={(n) => saveCat(c.id, { notes: n })}
                onRemoveShot={(f) => saveCat(c.id, { shots: c.shots.filter((x) => x !== f) })}
                onDelete={() => api.deleteCategory(skillId, c.id).then(adopt, fail)} />
            ))}
            {!skill.categories.length && <p className="text-[13px] text-muted">Select screenshots on the board to group them. A category needs only screenshots and notes: no video or time.</p>}
          </section>

          <section className={section} onDragOver={(e) => e.preventDefault()} onDrop={dropTo(ACCEPT_VIDEO, (a) => api.addVideos(skillId, a))}>
            <div className="flex items-center justify-between">
              <h2 className="font-medium">Reference videos <span className="font-normal text-muted">· {skill.videos.length}</span></h2>
              <label className={`${pill} cursor-pointer`}>
                Import MP4s
                <input id="import-videos" type="file" multiple accept={ACCEPT_VIDEO} hidden disabled={busy === 'import'}
                  onChange={(e) => (e.target.files && importFiles(e.target.files, ACCEPT_VIDEO, (a) => api.addVideos(skillId, a)), (e.target.value = ''))} />
              </label>
            </div>
            <p className="text-[13px] text-muted">The original videos, separate from the categories. Drafting reads how each edit changes over time.</p>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3" id="videos">
              {skill.videos.map((v) => (
                <div key={v.file.file} className="group relative flex flex-col gap-1">
                  <video src={mediaUrl(v.file)} controls preload="metadata" className="aspect-[9/16] w-full rounded-xl bg-raised object-contain" />
                  <div className="flex items-center gap-1.5 text-[12px] text-muted"><Film size={12} className="shrink-0" /><span className="truncate" title={v.file.name}>{v.file.name}</span></div>
                  <button type="button" aria-label={`Remove ${v.file.name}`} onClick={() => api.removeVideo(skillId, v.file.file).then(adopt, fail)}
                    className="absolute -top-1.5 -right-1.5 hidden size-5 items-center justify-center rounded-full bg-inverse text-on-inverse group-hover:flex"><X size={12} /></button>
                </div>
              ))}
            </div>
            {!skill.videos.length && <p className="rounded-xl border border-dashed border-line px-4 py-6 text-center text-[13px] text-muted">Drop the original MP4s here, or import them.</p>}
          </section>

          <section className={section} id="local-transcription">
            <h2 className="font-medium">Local transcription</h2>
            <p className="text-[13px] text-muted">
              Speech in the reference videos is transcribed on this Mac with faster-whisper (nothing is uploaded) and sent to Claude with the frames. Word times are estimates.
            </p>
            <div className="flex flex-col gap-2 rounded-xl border border-line p-3 text-[13px]">
              <div id="whisper-status">
                {ws?.ready ? <>Ready: <span className="font-medium">{ws.model}</span> is installed.</> : <span className="text-muted">{ws?.reason ?? 'Checking…'}</span>}
                {ws && !ws.ready && ws.python && <span className="text-muted"> Python {ws.python} found.</span>}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <SelectChip title="Speech model" label={WHISPER_MODELS.find((m) => m.id === (wsModel || ws?.model))?.label.split(' (')[0] ?? 'Model'} value={wsModel || ws?.model || ''} onChange={setWsModel}
                  options={WHISPER_MODELS.map((m) => ({ value: m.id, label: `${m.label}${ws?.installed.includes(m.id) ? ' ✓' : ''}` }))} />
                <button type="button" id="setup-whisper" disabled={wsBusy || !!busy || (!!ws?.ready && wsModel === ws.model)} onClick={setupLocal} className={pill}>
                  {ws?.ready && wsModel !== ws.model ? 'Download this model' : ws?.installed.length ? 'Repair setup' : 'Set up local transcription'}
                </button>
                <SelectChip title="Language spoken in the videos" label={SPEECH_LANGUAGES.find((l) => l.id === (skill.language ?? ''))?.label ?? 'Language'} value={skill.language ?? ''}
                  onChange={(l) => api.setSkillLanguage(skillId, l).then(adopt, fail)} options={SPEECH_LANGUAGES.map((l) => ({ value: l.id, label: l.label }))} />
                <button type="button" id="transcribe" disabled={!ws?.ready || !!busy || wsBusy || !skill.videos.length} onClick={transcribe} className={pill}>Transcribe videos</button>
              </div>
              {wsBusy && <div className="font-mono text-[12px] text-muted" id="whisper-log">{wsLog}</div>}
              {busy === 'draft' && <div className="text-muted">{progress}</div>}
              {txResults && (
                <ul className="list-disc pl-5 text-muted" id="transcribe-results">
                  {txResults.map((r) => <li key={r.name}><span className="text-fg">{r.name}</span>: {r.state}{r.note ? ` – ${r.note}` : ''}</li>)}
                </ul>
              )}
              {skill.videos.some((v) => v.transcript) && (
                <div className="flex flex-col gap-1" id="transcripts">
                  {skill.videos.filter((v) => v.transcript).map((v) => (
                    <details key={v.file.file}>
                      <summary className="cursor-pointer">{v.file.name} <span className="text-muted">· {v.transcript!.words.length} words · {v.transcript!.language ?? '?'} · faster-whisper {v.transcript!.model}</span></summary>
                      <p className="mt-1 rounded-lg bg-raised p-2 leading-relaxed">{v.transcript!.words.map((w) => w.text).join(' ') || '(no speech found)'}</p>
                    </details>
                  ))}
                </div>
              )}
            </div>
          </section>

          {(busy === 'import' || note) && <p className="-mt-5 text-[13px] text-muted">{busy === 'import' ? progress : note}</p>}

          <section className={section}>
            <h2 className="font-medium">{skill.saved ? 'Refine the skill' : 'Create the skill'}</h2>
            <p className="text-[13px] text-muted">
              Claude (your Anthropic key) gets the whole board, every category's notes and each video's frames with a word-timed transcript made on this Mac by faster-whisper (set up above; without it the draft uses the frames only). Music and sound effects can't be analyzed. The draft says what it could and couldn't use.
              {newRefs > 0 && <> <span className="font-medium text-fg">{newRefs} reference{newRefs === 1 ? '' : 's'} added since this skill was saved.</span></>}
            </p>
            <label className="flex flex-col gap-1.5">
              <span className="text-[13px] font-medium">Skill instructions <span className="font-normal text-muted">· optional</span></span>
              <textarea id="skill-instructions" rows={3} value={instr} onChange={(e) => setInstr(e.target.value)} onBlur={saveInstr} className={`${field} resize-none`}
                placeholder="In your own words: what should Claude learn from these screenshots, notes and videos? e.g. “Learn how the captions follow the narration and how emphasis words change.”" />
              <span className="text-xs text-muted">Saved with the skill and sent with every draft or revision. Changing it doesn't change the approved rules until you approve a new draft.</span>
            </label>
            {skill.saved && (
              <textarea id="skill-feedback" rows={2} value={feedback} onChange={(e) => setFeedback(e.target.value)} className={`${field} resize-none`}
                placeholder="Feedback or a changed preference, e.g. “key words get a yellow box now, not blue” (optional)" />
            )}
            <div className="flex flex-wrap items-center gap-2">
              <SelectChip title="Model that writes the draft" label={MODELS.find((m) => m.value === model)?.label ?? 'Auto'} value={model} onChange={setModel} options={MODELS} />
              <button type="button" id="check-inputs" disabled={!!busy} onClick={check} className={pill}>Check inputs</button>
              <button type="button" id="create-draft" disabled={!!busy || (!skill.board.length && !skill.videos.length)} onClick={draft} className={solid}>
                <Sparkles size={15} /> {skill.saved ? 'Request revision' : 'Create Skill Draft'}
              </button>
              {!d && <button type="button" id="write-by-hand" disabled={!!busy} onClick={() => api.manualDraft(skillId).then(adopt, fail)} className={pill}>{skill.saved ? 'Edit rules by hand' : 'Write by hand'}</button>}
              {busy === 'draft' && <button type="button" onClick={() => api.stopDraft(skillId)} className={pill}>Stop</button>}
            </div>
            {busy === 'draft' && <p className="text-[13px] text-muted">{progress}</p>}
            {error && <p className="text-danger"><ErrorText text={error} /></p>}
            {inputs && (
              <div className="flex flex-col gap-2" id="inputs">
                <Coverage c={inputs.coverage} />
                <details className="rounded-xl border border-line p-3 text-[13px]">
                  <summary className="cursor-pointer text-muted">The {inputs.images.length} images and the text a draft would send</summary>
                  <ol className="mt-2 list-decimal pl-5 text-muted">{inputs.images.map((l, i) => <li key={i}>{l}</li>)}</ol>
                  <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-raised p-2 text-[12px]">{inputs.text}</pre>
                </details>
              </div>
            )}
          </section>

          {d && (
            <section className={section} id="draft">
              <h2 className="font-medium">{skill.saved ? 'Proposed changes' : 'Draft'} <span className="font-normal text-muted">· not saved until you approve it{skill.saved && ' (the saved rules stay as they are)'}</span></h2>
              {d.changes && <p className="rounded-xl border border-line px-3 py-2 text-[13px]"><span className="font-medium">What changed: </span>{d.changes}</p>}
              {d.instructions && <p className="rounded-xl border border-line px-3 py-2 text-[13px]" id="draft-instructions"><span className="font-medium">Built with your skill instructions: </span>{d.instructions}</p>}
              {d.coverage && <Coverage c={d.coverage} />}
              {proposed && (
                <div className="flex flex-col rounded-xl border border-line p-3 font-mono text-[12px] leading-relaxed" id="diff">
                  {proposed.every((l) => l.kind === 'same') ? <span className="text-muted">No change to the rules yet.</span> : proposed.filter((l) => l.text.trim()).map((l, i) => (
                    <div key={i} className={l.kind === 'add' ? 'bg-raised font-medium' : l.kind === 'del' ? 'text-danger line-through' : 'text-muted'}>{l.kind === 'add' ? '+ ' : l.kind === 'del' ? '− ' : '  '}{l.text}</div>
                  ))}
                </div>
              )}
              <label className="text-[13px] font-medium">Rules</label>
              <textarea id="draft-rules" rows={14} value={text.rules} onChange={(e) => setText({ ...text, rules: e.target.value })} onBlur={saveDraft} className={`${field} font-mono text-[13px]`} />
              <label className="text-[13px] font-medium">Example: one line of narration as an edit</label>
              <textarea id="draft-example" rows={5} value={text.example} onChange={(e) => setText({ ...text, example: e.target.value })} onBlur={saveDraft} className={field} />
              <label className="text-[13px] font-medium">Review summary</label>
              <textarea id="draft-summary" rows={4} value={text.summary} onChange={(e) => setText({ ...text, summary: e.target.value })} onBlur={saveDraft} className={field} />
              <div className="flex items-center gap-2">
                <button type="button" id="approve" disabled={!text.rules.trim()} onClick={approve} className={solid}><Check size={15} /> Approve and save</button>
                <button type="button" onClick={() => api.discardDraft(skillId).then(adopt, fail)} className="h-9 rounded-full px-3 hover:bg-raised">Discard draft</button>
              </div>
            </section>
          )}

          {skill.saved && (
            <section className={section} id="saved">
              <h2 className="font-medium">Saved skill <span className="font-normal text-muted">· {new Date(skill.saved.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span></h2>
              <div className="rounded-xl border border-line px-4 py-3"><Markdown text={skill.saved.rules} /></div>
              {skill.saved.example && <div className="rounded-xl border border-line px-4 py-3"><div className="mb-1 text-[13px] font-medium">Example</div><Markdown text={skill.saved.example} /></div>}
              {skill.saved.summary && <div className="rounded-xl border border-line px-4 py-3 text-[13px]"><div className="mb-1 font-medium">Review summary</div><Markdown text={skill.saved.summary} /></div>}
              <details className="rounded-xl border border-line p-3 text-[13px]">
                <summary className="cursor-pointer">Revision history · {skill.history.length}</summary>
                <ul className="mt-2 flex flex-col gap-2">
                  {skill.history.map((h) => (
                    <li key={h.at}>
                      <details><summary className="cursor-pointer"><span className="text-muted">{new Date(h.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span> {h.note}</summary>
                        <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap rounded-lg bg-raised p-2 text-[12px]">{h.rules}</pre></details>
                    </li>
                  ))}
                </ul>
              </details>
              <details className="rounded-xl border border-line p-3 text-[13px]" id="where">
                <summary className="cursor-pointer">Where this is stored in Locco</summary>
                {where && (
                  <div className="mt-2 flex flex-col gap-1.5 text-muted">
                    <div>Rules, categories and notes: the <span className="text-fg">skills</span> table of <span className="font-mono text-[12px] text-fg">{where.database}</span></div>
                    <div className="flex items-center gap-2">Readable copy (updated whenever you approve): <span className="font-mono text-[12px] text-fg">{where.skillFile}</span>
                      <button type="button" onClick={() => api.revealSkill(skillId)} className={pill}><FolderOpen size={13} /> Show in Finder</button></div>
                    <div>References live in <span className="font-mono text-[12px] text-fg">{where.uploads}</span>:</div>
                    <ul className="flex flex-col gap-0.5">
                      {skill.board.map((b) => <li key={b.file}><FileText size={12} className="mr-1 inline" />{b.name} → <button type="button" onClick={() => api.reveal(b)} className="font-mono text-[12px] underline">{b.file}</button></li>)}
                      {skill.videos.map((v) => <li key={v.file.file}><Film size={12} className="mr-1 inline" />{v.file.name} → <button type="button" onClick={() => api.reveal(v.file)} className="font-mono text-[12px] underline">{v.file.file}</button></li>)}
                    </ul>
                  </div>
                )}
              </details>
            </section>
          )}

          <div className="flex items-center gap-2 border-t border-line pt-4 text-[13px]">
            {confirm ? (
              <>
                <span>Delete this skill, its board and categories? The files stay in the uploads folder.</span>
                <button type="button" onClick={() => api.deleteSkill(skillId).then(() => (onChanged(), onOpenProject(project.id)), fail)} className="h-8 rounded-full bg-inverse px-3.5 font-medium text-on-inverse">Delete</button>
                <button type="button" onClick={() => setConfirm(false)} className="h-8 rounded-full px-3 hover:bg-raised">Keep</button>
              </>
            ) : (
              <IconButton title="Delete skill" onClick={() => setConfirm(true)}><Trash2 size={15} /></IconButton>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function CategoryCard({ cat, fileOf, onName, onNotes, onRemoveShot, onDelete }: {
  cat: Skill['categories'][number]
  fileOf: (f: string) => Skill['board'][number] | undefined
  onName: (n: string) => void
  onNotes: (n: string) => void
  onRemoveShot: (f: string) => void
  onDelete: () => void
}) {
  const [name, setName] = useState(cat.name)
  const [notes, setNotes] = useState(cat.notes)
  useEffect(() => {
    if (notes === cat.notes) return
    const t = setTimeout(() => onNotes(notes), 700)
    return () => clearTimeout(t)
  }, [notes])
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line p-3" data-category={cat.name}>
      <div className="flex items-center gap-2">
        <input value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name.trim() !== cat.name && onName(name)} aria-label="Category name"
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} className="min-w-0 flex-1 bg-transparent font-medium" />
        <span className="text-[12px] text-muted">{cat.shots.length} screenshot{cat.shots.length === 1 ? '' : 's'}</span>
        <IconButton title="Delete category" onClick={onDelete} className="size-7"><Trash2 size={14} /></IconButton>
      </div>
      <div className="flex flex-wrap gap-2">
        {cat.shots.map((f) => {
          const a = fileOf(f)
          return a && (
            <div key={f} className="group relative">
              <img src={mediaUrl(a)} alt={a.name} title={a.name} className="size-20 rounded-lg border border-line object-cover" />
              <button type="button" aria-label={`Remove ${a.name} from ${cat.name}`} onClick={() => onRemoveShot(f)}
                className="absolute -top-1.5 -right-1.5 hidden size-5 items-center justify-center rounded-full bg-inverse text-on-inverse group-hover:flex"><X size={12} /></button>
            </div>
          )
        })}
      </div>
      <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={() => notes !== cat.notes && onNotes(notes)} aria-label={`Notes for ${cat.name}`}
        placeholder="What you liked and how it should be applied…" className={`${field} resize-none`} />
    </div>
  )
}
