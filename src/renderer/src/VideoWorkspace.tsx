import { ArrowLeft, Check, ChevronDown, ChevronRight, ExternalLink } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { buildPrompt } from '../../shared/refprompt'
import type { RefBoardView, RefVideoPrompt } from '../../shared/types'
import { api, errMsg } from './lib'
import { ErrorText, Header } from './ui'

type HeaderProps = { collapsed: boolean; onExpand: () => void }
export type VideoDone = { n: number; v?: RefVideoPrompt; error?: string }
type Msg = { id: string; idea: string; prompt: string }

const pill = 'inline-flex h-8 items-center gap-1.5 rounded-full border border-line px-3 text-[13px] hover:bg-raised disabled:opacity-40'

// The next step after an export, as a chat: the board's reference is ready (PDF and the prompt that teaches Claude the style), then you
// type the video you want and get a prompt to paste into the Claude chat where the skill was saved. Opening this page, opening the PDF
// and copying prompts make no API call; only submitting an idea does (one Anthropic call, run from the page that owns the board).
export function VideoWorkspace({ boardId, header, onBack, exportTick, generating, videoDone, startVideo }: {
  boardId: string; header: HeaderProps; onBack: () => void; exportTick: number
  generating: boolean; videoDone: VideoDone | null; startVideo: (boardId: string, idea: string, skill: string) => Promise<void>
}) {
  const [board, setBoard] = useState<RefBoardView | null>(null)
  const [thread, setThread] = useState<Msg[]>([]) // this visit's exchanges; the latest one is what is saved with the board
  const [skill, setSkill] = useState('')
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState<string | null>(null) // the idea being turned into a prompt right now
  const [error, setError] = useState('')
  const [showTeach, setShowTeach] = useState(false)
  const [copied, setCopied] = useState('')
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
            <button type="button" id="generate-video-prompt" disabled={!draft.trim() || busy} onClick={submit} className="inline-flex h-10 shrink-0 items-center rounded-full bg-inverse px-4 text-[13px] font-medium text-on-inverse disabled:opacity-40">{busy ? 'Generating…' : 'Generate video prompt'}</button>
          </div>
        </div>
      </div>
    </div>
  )
}
