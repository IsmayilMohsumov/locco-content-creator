import { Check, ChevronDown, ChevronRight, Film, FolderOpen, Link2, Pause, Pencil, Play, Plus, Trash2, Upload, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { stamp } from '../../shared/stamp'
import type { RefBoardInfo, RefBoardView, RefCategory, RefFrame, RefVideo, RefVideoPrompt } from '../../shared/types'
import { ACCEPT_VIDEO, api, errMsg, load, mediaUrl, save, toAttachments } from './lib'
import { ErrorText, Header } from './ui'
import type { MapDraft } from '../../shared/mapedit'
import { VideoWorkspace, type MapDone, type MapWork, type VideoDone } from './VideoWorkspace'

type HeaderProps = { collapsed: boolean; onExpand: () => void }

const SCOPE = 'refboard' // the scope of files imported on this page (the main process checks it)
const pill = 'inline-flex h-8 items-center gap-1.5 rounded-full border border-line px-3 text-[13px] hover:bg-raised disabled:opacity-40'
const solid = 'inline-flex h-10 items-center gap-2 rounded-full bg-inverse px-5 font-medium text-on-inverse disabled:opacity-40'
// The same size as `solid`, as the outlined secondary button: readable text (not mixed with solid's colours) and a hover fill.
const outlined = 'inline-flex h-10 items-center gap-2 rounded-full border border-line px-5 font-medium text-fg hover:bg-raised disabled:opacity-40'

// The thumbnail of second t is file t + 1 (ffmpeg numbers from 1).
const thumb = (videoId: string, t: number) => mediaUrl({ kind: 'media', file: `refthumb-${videoId}-${t + 1}.jpg` })
// A picked frame's small preview (older frames have none: the thumbnail of its second stands in).
const preview = (f: RefFrame) => (f.small ? mediaUrl({ kind: 'media', file: f.small }) : thumb(f.videoId, Math.floor(f.t / 1000)))
// The running clock, always with hundredths: 00:07.43
const clock = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}.${String(Math.floor((s % 1) * 100)).padStart(2, '0')}`

// The page: the saved boards and the one that is open. Exports and Instagram imports are run from here, not from the board's view, so a
// result that arrives after you have switched boards is still filed under the board it was started for.
export function RefBoardPage({ header }: { header: HeaderProps }) {
  const [boards, setBoards] = useState<RefBoardInfo[] | null>(null)
  const [activeId, setActiveId] = useState<string | null>(() => load<string | null>('refBoardActive', null))
  const [naming, setNaming] = useState<'new' | 'rename' | null>(null)
  const [name, setName] = useState('')
  const [nameError, setNameError] = useState('')
  const [igOpen, setIgOpen] = useState(false)
  const [exportingIds, setExportingIds] = useState<Set<string>>(new Set())
  const [exportTicks, setExportTicks] = useState<Record<string, number>>({})
  const [incoming, setIncoming] = useState<{ boardId: string; videoId: string; n: number } | null>(null)
  const [workspaceId, setWorkspaceId] = useState<string | null>(null) // the board whose Video Workspace is open (null: the editor)
  const activeRef = useRef<string | null>(null)
  const [videoGenerating, setVideoGenerating] = useState<Set<string>>(new Set())
  const [videoDone, setVideoDone] = useState<Record<string, VideoDone>>({})
  const [mapWork, setMapWork] = useState<Record<string, MapWork>>({}) // map previews being made, by the board they were started for
  const [mapDone, setMapDone] = useState<Record<string, MapDone>>({})
  const [mapEdits, setMapEdits] = useState<Record<string, MapDraft>>({}) // open map editors with their unapplied edits, by board: kept when a render fails, dropped on Cancel or success
  const [mapTicks, setMapTicks] = useState<Record<string, number>>({})

  const refreshBoards = () => api.refBoards().then((list) => { setBoards(list); setActiveId((id) => (list.some((b) => b.id === id) ? id : list[0]?.id ?? null)); return list })
  useEffect(() => void refreshBoards(), [])
  useEffect(() => { if (activeId) save('refBoardActive', activeId) }, [activeId])
  const active = boards?.find((b) => b.id === activeId)
  activeRef.current = activeId

  const startExport = async (boardId: string) => {
    setExportingIds((s) => new Set(s).add(boardId))
    try {
      const r = await api.exportRefBoard(boardId)
      // A finished export opens that board's workspace, but only if that board is the one in front of you now. If you moved to another
      // board meanwhile, the export is saved with its own board and you stay where you are. A cancelled Save dialog (null) goes nowhere.
      if (r && activeRef.current === boardId) setWorkspaceId(boardId)
    } finally {
      setExportingIds((s) => (s.delete(boardId), new Set(s)))
      setExportTicks((t) => ({ ...t, [boardId]: (t[boardId] ?? 0) + 1 })) // the board reloads to show the export it now has
    }
  }
  // "Generate video prompt" is run from here too: the main process files the result under the board it was started for, and this page
  // hands the outcome to that board's view whenever it is open (now, or when you come back to it).
  const startVideo = async (boardId: string, idea: string, skill: string) => {
    setVideoGenerating((s) => new Set(s).add(boardId))
    try {
      const v = await api.generateRefVideoPrompt(boardId, idea, skill)
      setVideoDone((d) => ({ ...d, [boardId]: { n: Date.now(), v } }))
    } catch (e) {
      setVideoDone((d) => ({ ...d, [boardId]: { n: Date.now(), error: errMsg(e) } }))
    } finally {
      setVideoGenerating((s) => (s.delete(boardId), new Set(s)))
    }
  }
  // "Create visual preview" and "Render again" are run from here as well: progress and the result belong to the board they were started for.
  useEffect(() => api.onMapProgress((p) => setMapWork((w) => (w[p.boardId] ? { ...w, [p.boardId]: { ...w[p.boardId], phase: p.phase, text: p.text, done: p.done, total: p.total } } : w))), [])
  const runMap = async (boardId: string, again: boolean, job: () => Promise<unknown>) => {
    setMapWork((w) => ({ ...w, [boardId]: { phase: again ? 'rendering' : 'planning', text: again ? 'Drawing frames…' : 'Asking Claude for a plan…', again } }))
    try {
      await job()
      setMapDone((d) => ({ ...d, [boardId]: { n: Date.now() } }))
    } catch (e) {
      setMapDone((d) => ({ ...d, [boardId]: { n: Date.now(), error: errMsg(e) } }))
    } finally {
      setMapWork((w) => { const { [boardId]: _gone, ...rest } = w; return rest })
      setMapTicks((t) => ({ ...t, [boardId]: (t[boardId] ?? 0) + 1 })) // the workspace reloads the board's saved preview
    }
  }
  const startMap = (boardId: string, idea: string) => runMap(boardId, false, () => api.createMapPreview(boardId, idea))
  const setEditDraft = (boardId: string, d: MapDraft | null) => setMapEdits((m) => { const { [boardId]: _old, ...rest } = m; return d ? { ...rest, [boardId]: d } : rest })
  const applyEdit = (boardId: string, draft: MapDraft) => runMap(boardId, true, async () => { await api.applyMapEdits(boardId, draft); setEditDraft(boardId, null) })
  const renderMapAgain = (boardId: string) => runMap(boardId, true, () => api.renderMapPreviewAgain(boardId))
  const submitName = async () => {
    setNameError('')
    try {
      if (naming === 'new') { const b = await api.newRefBoard(name); await refreshBoards(); setActiveId(b.id) }
      else if (naming === 'rename' && active) { setBoards(await api.renameRefBoard(active.id, name)) }
      setNaming(null); setName('')
    } catch (e) { setNameError(errMsg(e)) }
  }
  const picker = (
    <div className="no-drag flex min-w-0 items-center gap-2" id="board-bar">
      {naming ? (
        <>
          <input id={naming === 'new' ? 'new-board-name' : 'rename-board-name'} autoFocus value={name} onChange={(e) => (setName(e.target.value), setNameError(''))} maxLength={80}
            onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) void submitName(); if (e.key === 'Escape') (setNaming(null), setNameError('')) }}
            placeholder={naming === 'new' ? 'Name the new board' : 'Board name'} className="h-8 w-52 rounded-full border border-line bg-bg px-3 text-[13px] focus:border-fg" />
          <button type="button" id="save-board-name" disabled={!name.trim()} onClick={() => void submitName()} className={`${pill} bg-inverse text-on-inverse hover:bg-inverse`}>{naming === 'new' ? 'Create board' : 'Save name'}</button>
          <button type="button" onClick={() => (setNaming(null), setNameError(''))} className={pill}>Cancel</button>
          {nameError && <span id="board-error" className="truncate text-[12px] text-danger" title={nameError}>{nameError}</span>}
        </>
      ) : (
        <>
          <select id="board-picker" aria-label="Board" value={activeId ?? ''} onChange={(e) => setActiveId(e.target.value)} className="h-8 w-52 min-w-0 rounded-full border border-line bg-bg px-3 text-[13px]">
            {(boards ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          <button type="button" id="rename-board" aria-label="Rename this board" title="Rename this board" onClick={() => (setName(active?.name ?? ''), setNaming('rename'))} className="rounded-md p-1.5 text-muted hover:text-fg"><Pencil size={14} /></button>
          <button type="button" id="new-board" onClick={() => (setName(''), setNaming('new'))} className={pill}><Plus size={13} /> New board</button>
        </>
      )}
    </div>
  )
  if (!boards || !active) return <div className="flex h-full flex-col"><Header {...header}><span className="font-medium">Reference Board</span></Header></div>
  const inWorkspace = workspaceId === active.id
  return (
    <div className="@container relative flex h-full flex-col">
      {inWorkspace ? (
        <VideoWorkspace key={active.id} boardId={active.id} header={header} onBack={() => setWorkspaceId(null)} exportTick={(exportTicks[active.id] ?? 0) + (mapTicks[active.id] ?? 0)}
          generating={videoGenerating.has(active.id)} videoDone={videoDone[active.id] ?? null} startVideo={startVideo}
          mapWork={mapWork[active.id] ?? null} mapDone={mapDone[active.id] ?? null} startMap={startMap} renderMapAgain={renderMapAgain}
          editDraft={mapEdits[active.id] ?? null} setEditDraft={setEditDraft} applyEdit={applyEdit} />
      ) : (
        <BoardView key={active.id} boardId={active.id} boardName={active.name} header={header} picker={picker} exporting={exportingIds.has(active.id)} exportTick={exportTicks[active.id] ?? 0} startExport={startExport}
          igOpen={igOpen} onToggleIg={() => setIgOpen((o) => !o)} incoming={incoming} onOpenWorkspace={() => setWorkspaceId(active.id)} />
      )}
      {igOpen && (
        <div className="absolute inset-x-5 top-14 z-30 mx-auto max-w-3xl">
          <InstagramPanel boardId={active.id} boardName={active.name} onClose={() => setIgOpen(false)} onUpload={() => dispatchEvent(new Event('refboard:upload'))}
            onDone={(boardId, _b, videoId) => { setIncoming({ boardId, videoId, n: Date.now() }); void refreshBoards(); if (boardId === active.id) setIgOpen(false) }} />
        </div>
      )}
    </div>
  )
}

type BoardProps = {
  boardId: string; boardName: string; header: HeaderProps; picker: React.ReactNode
  exporting: boolean; exportTick: number; startExport: (boardId: string) => Promise<void>
  igOpen: boolean; onToggleIg: () => void; incoming: { boardId: string; videoId: string; n: number } | null; onOpenWorkspace: () => void
}

// One board's page. It is remounted for each board (keyed by id), so what is open, ticked or typed never leaks from one board to
// another; everything it reads or writes names its board.
function BoardView({ boardId, boardName, header, picker: boardPicker, exporting, exportTick, startExport, igOpen, onToggleIg, incoming, onOpenWorkspace }: BoardProps) {
  const [board, setBoard] = useState<RefBoardView | null>(null)
  const [openId, setOpenId] = useState<string | null>(() => load<string | null>(`refBoardVideo:${boardId}`, null))
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState(false)
  const [sel, setSel] = useState<Set<string>>(new Set()) // tray frames ticked for a category
  const mountedAt = useRef(Date.now())
  const [goal, setGoal] = useState('') // the goal as typed; saved when you leave the field and shortly after you stop typing
  const [savedGoal, setSavedGoal] = useState('')
  const [refining, setRefining] = useState(false)
  const [suggestion, setSuggestion] = useState<string | null>(null)
  const [goalError, setGoalError] = useState('')
  const [catsOpen, setCatsOpen] = useState(() => load<boolean>('refBoardCategoriesOpen', true)) // remembered between visits and restarts
  const picker = useRef<HTMLInputElement>(null)

  const adopt = (b: RefBoardView) => (setBoard(b), setSel((s) => new Set([...s].filter((id) => b.frames.some((f) => f.id === id)))), b)
  const first = useRef(true)
  // The board is read when it opens, and again when an export of it finishes (its latest export is part of what it shows).
  useEffect(() => void api.refBoard(boardId).then((b) => { adopt(b); if (first.current) { first.current = false; setGoal(b.goal); setSavedGoal(b.goal) } }, (e) => setError(errMsg(e))), [boardId, exportTick])
  // A Reel that finished importing into this board while it was open (or just now).
  useEffect(() => { if (incoming && incoming.boardId === boardId && incoming.n > mountedAt.current) void api.refBoard(boardId).then((b) => (adopt(b), setOpenId(incoming.videoId))) }, [incoming?.n])
  const commitGoal = async (text: string) => {
    if (text === savedGoal) return true
    try { const b = await api.saveRefGoal(boardId, text); setSavedGoal(b.goal); setGoalError(''); return true } catch (e) { setGoalError(errMsg(e)); return false }
  }
  // Leaving the board (switching to another) saves what was typed, to this board.
  const latest = useRef({ goal: '', saved: '' })
  latest.current = { goal, saved: savedGoal }
  useEffect(() => () => { if (latest.current.goal !== latest.current.saved) void api.saveRefGoal(boardId, latest.current.goal).catch(() => {}) }, [])
  useEffect(() => { const f = () => picker.current?.click(); addEventListener('refboard:upload', f); return () => removeEventListener('refboard:upload', f) }, [])
  useEffect(() => { const t = setTimeout(() => void commitGoal(goal), 800); return () => clearTimeout(t) }, [goal])
  // Optional: Claude clarifies the goal in its own language; the suggestion is only shown, and applied when you choose.
  const refine = async () => {
    setRefining(true); setGoalError(''); setSuggestion(null)
    try { setSuggestion((await api.refineRefGoal(goal)).goal) } catch (e) { setGoalError(errMsg(e)) } finally { setRefining(false) }
  }
  // Thumbnails arrive while ffmpeg works: show each batch as it is ready.
  useEffect(() => api.onRefProgress((p) => setBoard((b) => b && { ...b, videos: b.videos.map((v) => (v.id === p.videoId ? { ...v, thumbs: p.done, total: p.done >= p.total ? p.done : p.total } : v)) })), [])

  const videos = board?.videos ?? []
  const frames = board?.frames ?? []
  const open = videos.find((v) => v.id === openId) ?? videos[0]
  useEffect(() => { if (open) { save(`refBoardVideo:${boardId}`, open.id); void api.ensureRefThumbs(open.id) } }, [open?.id])
  useEffect(() => setRemoving(false), [open?.id])
  // The tray is the active video's frames; ticks belong to what is shown, so they reset when the video changes.
  useEffect(() => setSel(new Set()), [open?.id])
  const shownFrames = frames.filter((f) => f.videoId === open?.id)
  const nameOf = (id: string) => videos.find((v) => v.id === id)?.file.name ?? 'Removed video'

  async function importFiles(list: FileList | File[]) {
    const files = [...list]
    const ok = files.filter((f) => ACCEPT_VIDEO.split(',').includes(f.type))
    setError(ok.length < files.length ? 'Only MP4 or MOV videos can be added.' : '')
    if (!ok.length) return
    try {
      const added = []
      // One at a time: videos are large.
      for (const [i, f] of ok.entries()) {
        setBusy(`Copying ${i + 1} of ${ok.length}: ${f.name}`)
        added.push(...(await toAttachments([f], ACCEPT_VIDEO, SCOPE)))
      }
      setBusy('Reading the videos…')
      const before = new Set(videos.map((v) => v.id))
      const b = adopt(await api.addRefVideos(boardId, added))
      const first = b.videos.find((v) => !before.has(v.id))
      if (first) setOpenId(first.id)
    } catch (e) {
      setError(errMsg(e))
    } finally {
      setBusy('')
    }
  }
  const exportNow = async () => {
    setError('')
    try {
      await commitGoal(goal) // the PDF carries the goal as it is on screen
      await startExport(boardId)
    } catch (e) {
      setError(errMsg(e))
    }
  }
  const input = <input id="ref-import" ref={picker} type="file" multiple accept={ACCEPT_VIDEO} hidden onChange={(e) => (e.target.files && void importFiles(e.target.files), (e.target.value = ''))} />
  const dropped = (e: React.DragEvent) => { e.preventDefault(); void importFiles(e.dataTransfer.files) }

  if (!board) return <div className="flex h-full flex-col"><Header {...header}><span className="font-medium">Reference Board</span>{boardPicker}</Header></div>
  return (
    <div className="flex min-h-0 flex-1 flex-col" onDragOver={(e) => e.preventDefault()} onDrop={dropped}>
      <Header {...header}>
        <span className="font-medium">Reference Board</span>
        {boardPicker}
        {videos.length > 0 && (
          <>
            <span className="flex-1" />
            {board.lastExport && <button type="button" id="open-workspace" onClick={onOpenWorkspace} className={`${pill} no-drag`} title="Go on to the next step with this board's export: the prompts for Claude">Open video workspace</button>}
            <button type="button" id="export-board" disabled={exporting || !board.categories.length} onClick={() => void exportNow()} className={`${pill} no-drag`}
              title={board.categories.length ? 'Save the categories, notes and frames as one PDF to upload to Claude' : 'Create a category first: the PDF is made of categories'}>
              {exporting ? 'Exporting…' : 'Export board'}
            </button>
          </>
        )}
      </Header>
      {input}
      {error && <p id="ref-error" className="px-5 pb-2 text-[13px] text-danger">{error}</p>}

      {videos.length > 0 && (
        <div id="goal-box" className="relative z-10 shrink-0 px-5 pb-3">
          <div className="flex items-baseline justify-between gap-3">
            <label htmlFor="board-goal" className="text-[13px] font-medium">Board goal <span className="font-normal text-muted">· optional</span></label>
            <span className="text-[12px] text-faint" id="goal-saved">{goal === savedGoal ? (goal ? 'Saved' : '') : 'Saving…'}</span>
          </div>
          <div className="mt-1 flex items-start gap-2">
            <textarea id="board-goal" rows={2} value={goal} onChange={(e) => (setGoal(e.target.value), setSuggestion(null), setGoalError(''))} onBlur={() => void commitGoal(goal)} maxLength={2000}
              placeholder="What kind of videos do you want to make, and what should these references help Claude learn?" className="min-h-[3.25rem] flex-1 resize-y rounded-xl border border-line bg-bg px-3 py-2 text-[13px] leading-relaxed focus:border-fg" />
            <button type="button" id="refine-goal" disabled={!goal.trim() || refining} onClick={() => void refine()} className={`${pill} h-9 shrink-0`} title="Claude rewrites it more clearly, in your language. You review it before it replaces anything. Only the goal text is sent.">{refining ? 'Refining…' : 'Refine with AI'}</button>
          </div>
          {(goalError || suggestion !== null) && (
            <div id="goal-popover" className="absolute inset-x-5 top-full z-20 flex flex-col gap-2 rounded-xl border border-line bg-bg p-3 shadow-lg">
              <button type="button" aria-label="Close" onClick={() => (setGoalError(''), setSuggestion(null))} className="absolute top-2 right-2 rounded-md p-1 text-muted hover:text-fg"><X size={13} /></button>
              {goalError && <p id="goal-error" className="text-[13px] text-danger"><ErrorText text={goalError} /></p>}
              {suggestion !== null && (
            <div id="goal-suggestion" className="flex flex-col gap-2">
              <span className="text-[12px] text-muted">Suggestion: review it, then use it or keep your own wording.</span>
              <p id="goal-suggestion-text" className="text-[13px] leading-relaxed whitespace-pre-wrap select-text">{suggestion}</p>
              <div className="flex gap-2">
                <button type="button" id="apply-goal" onClick={() => { setGoal(suggestion); setSuggestion(null); void commitGoal(suggestion) }} className={`${pill} bg-inverse text-on-inverse hover:bg-inverse`}>Use this</button>
                <button type="button" id="dismiss-goal" onClick={() => setSuggestion(null)} className={pill}>Keep mine</button>
              </div>
            </div>
          )}
            </div>
          )}
        </div>
      )}
      {!videos.length || !open ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 pb-16 text-center">
          <Film size={32} className="text-muted" />
          <h1 className="text-lg font-medium">Collect references from your videos</h1>
          <p className="max-w-md text-[13px] text-muted">Import reference videos, play or scrub to any moment and add the frames you like. Videos are copied into Locco’s storage and everything stays on this Mac. No account or API key is needed.</p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button type="button" id="upload-videos" disabled={!!busy} onClick={() => picker.current?.click()} className={solid}><Upload size={16} /> Upload videos</button>
            <button type="button" id="import-instagram" onClick={onToggleIg} className={outlined}><Link2 size={16} /> Import from Instagram</button>
          </div>
          {busy && <span id="ref-busy" className="text-[13px] text-muted">{busy}</span>}
        </div>
      ) : (
        // Wide: two columns that each fit the window (the player and strip never move; the right panel scrolls inside itself).
        // Narrow: one column that scrolls, with the Selected frames panel below at a fixed height.
        <div className="min-h-0 flex-1 overflow-y-auto @[860px]:overflow-hidden" id="ref-body">
          <div className="flex flex-col gap-4 px-5 pt-1.5 pb-5 @[860px]:h-full @[860px]:flex-row">
            <div className="flex min-w-0 flex-col gap-2.5 @[860px]:h-full @[860px]:flex-1" id="ref-main">
              <div className="flex shrink-0 items-center gap-2">
                <select id="video-picker" value={open.id} onChange={(e) => setOpenId(e.target.value)} className="h-9 min-w-0 flex-1 rounded-full border border-line bg-bg px-3 text-[13px]" aria-label="Video">
                  {videos.map((v) => <option key={v.id} value={v.id}>{v.file.name} · {stamp(Math.round(v.seconds) * 1000)} · {frames.filter((f) => f.videoId === v.id).length} frames</option>)}
                </select>
                <button type="button" id="show-in-finder" onClick={() => void api.revealRefVideo(boardId, open.id).then(() => setError(''), (e) => setError(errMsg(e)))} className={`${pill} h-9 shrink-0`} title="Show this video's file in Finder"><FolderOpen size={13} /> Show in Finder</button>
                <button type="button" id="upload-videos" disabled={!!busy} onClick={() => picker.current?.click()} className={`${pill} h-9 shrink-0`}><Upload size={13} /> Upload videos</button>
                <button type="button" id="import-instagram" onClick={onToggleIg} className={`${pill} h-9 shrink-0`}><Link2 size={13} /> Import from Instagram</button>
                {removing ? (
                  <span className="flex shrink-0 items-center gap-1.5 text-[12px]">
                    <button type="button" data-confirm-remove onClick={() => api.removeRefVideo(boardId, open.id).then((b) => (adopt(b), setRemoving(false)), (e) => setError(errMsg(e)))} className="rounded-full bg-inverse px-2.5 py-1 text-on-inverse">Remove video and its frames</button>
                    <button type="button" onClick={() => setRemoving(false)} className="text-muted">Keep</button>
                  </span>
                ) : (
                  <button type="button" aria-label={`Remove ${open.file.name}`} title="Remove this video and its selected frames" onClick={() => setRemoving(true)} className="shrink-0 rounded-md p-1.5 text-muted hover:text-fg"><Trash2 size={15} /></button>
                )}
              </div>
              {busy && <span id="ref-busy" className="text-[12px] text-muted">{busy}</span>}
              <Player key={open.id} video={open} frames={frames} onAdd={async (ms) => { const known = new Set(frames.map((f) => f.id)); const b = adopt(await api.pickRefFrame(boardId, open.id, ms)); setError(''); return b.frames.find((f) => !known.has(f.id)) }} onError={(m) => setError(m)} />
            </div>

            <aside className="flex h-[520px] w-full shrink-0 flex-col overflow-hidden rounded-2xl border border-line @[860px]:h-full @[860px]:max-h-none @[860px]:w-[clamp(280px,34%,380px)]" id="ref-side">
              <Tray boardId={boardId} frames={shownFrames} videoName={open.file.name} categories={board.categories} nameOf={nameOf} selected={sel}
                onToggle={(id) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })}
                onClear={() => setSel(new Set())}
                onCreate={(name, notes) => api.saveRefCategory(boardId, { name, notes, frameIds: [...sel] }).then((b) => (adopt(b), setSel(new Set()), setError('')))}
                onAddTo={(cat) => api.saveRefCategory(boardId, { id: cat.id, name: cat.name, notes: cat.notes, frameIds: [...cat.frameIds, ...sel] }).then((b) => (adopt(b), setSel(new Set()), setError('')), (e) => setError(errMsg(e)))}
                onRemove={(f) => api.removeRefFrame(boardId, f.id).then(adopt, (e) => setError(errMsg(e)))} />
              <Categories boardId={boardId} categories={board.categories} frames={frames} videos={videos} nameOf={nameOf} onChange={adopt} open={catsOpen} onToggle={() => setCatsOpen((o) => (save('refBoardCategoriesOpen', !o), !o))} />
            </aside>
          </div>
        </div>
      )}
    </div>
  )
}

const SNAPGRAM = 'https://www.snapgram.io/instagram-video-downloader-4k/'

// Import a public Reel with yt-dlp (run locally). On any failure the link stays in the box, the reason is short, and the manual way
// is shown; Cancel stops the download and keeps the form open.
// It imports into the board that is open when Import is pressed, and says so. The Reel stays with that board even if you switch to
// another one before the download ends (the main process was told the board when the import began).
function InstagramPanel({ boardId, boardName, onDone, onUpload, onClose }: { boardId: string; boardName: string; onDone: (boardId: string, b: RefBoardView, videoId: string) => void; onUpload: () => void; onClose: () => void }) {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const job = useRef<{ id: string; name: string } | null>(null)
  const [text, setText] = useState('')
  const [pct, setPct] = useState<number | undefined>()
  const [error, setError] = useState('')
  const [failed, setFailed] = useState(false)
  const [canceled, setCanceled] = useState(false)
  const [tool, setTool] = useState<{ found: boolean; version?: string } | null>(null)
  const [installing, setInstalling] = useState(false)
  useEffect(() => void api.ytdlpStatus().then(setTool, () => setTool({ found: false })), [])
  useEffect(() => api.onInstagramProgress((p) => { if (p.boardId && job.current && p.boardId !== job.current.id) return; setText(p.text); setPct(p.percent) }), [])

  const go = async () => {
    job.current = { id: boardId, name: boardName }
    setBusy(true); setError(''); setFailed(false); setCanceled(false); setText('Starting…'); setPct(undefined)
    try {
      const r = await api.importInstagram(job.current.id, url)
      if (r.canceled) setCanceled(true)
      else onDone(r.boardId, r.board, r.videoId)
    } catch (e) {
      setError(errMsg(e))
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  const install = async () => {
    setInstalling(true); setError(''); setText('Starting…')
    try { await api.installYtdlp(); setTool(await api.ytdlpStatus()) } catch (e) { setError(errMsg(e)) } finally { setInstalling(false) }
  }
  return (
    <div id="ig-panel" className="flex flex-col gap-2 rounded-xl border border-line bg-bg p-3 shadow-lg">
      <div id="ig-target" className="text-[12px] text-muted">{busy && job.current ? <>Importing into <span className="font-medium text-fg">{job.current.name}</span></> : <>Imports into <span className="font-medium text-fg">{boardName}</span></>}</div>
      <div className="flex items-center gap-2">
        <input id="ig-url" value={url} onChange={(e) => setUrl(e.target.value)} disabled={busy} placeholder="Paste a public Instagram Reel link, https://www.instagram.com/reel/…" onKeyDown={(e) => { if (e.key === 'Enter' && url.trim() && !busy) void go() }}
          className="h-9 min-w-0 flex-1 rounded-full border border-line bg-bg px-3 text-[13px] focus:border-fg disabled:opacity-60" />
        {busy ? (
          <button type="button" id="ig-cancel" onClick={() => void api.cancelInstagram()} className={`${pill} h-9`}>Cancel</button>
        ) : (
          <button type="button" id="ig-go" disabled={!url.trim() || installing} onClick={() => void go()} className={`${pill} h-9 bg-inverse text-on-inverse hover:bg-inverse`}>Import</button>
        )}
        {!busy && <button type="button" aria-label="Close" onClick={onClose} className="rounded-md p-1.5 text-muted hover:text-fg"><X size={14} /></button>}
      </div>
      {busy && (
        <div className="flex flex-col gap-1" id="ig-progress">
          <div className="h-1 overflow-hidden rounded-full bg-raised"><div className="h-full bg-inverse transition-all" style={{ width: `${Math.max(3, pct ?? 3)}%` }} /></div>
          <span className="text-[12px] text-muted" id="ig-status">{text}</span>
        </div>
      )}
      {canceled && !busy && <p id="ig-canceled" className="text-[13px]">Import canceled</p>}
      {tool && !tool.found && !busy && (
        <div id="ig-install" className="flex flex-wrap items-center gap-2 text-[12px] text-muted">
          <span>Importing uses yt-dlp, which isn’t installed on this Mac. Locco can download the official copy (about 37 MB, from GitHub) into its own folder, or you can run “brew install yt-dlp”.</span>
          <button type="button" id="ig-install-button" disabled={installing} onClick={() => void install()} className={pill}>{installing ? text || 'Installing…' : 'Install yt-dlp'}</button>
        </div>
      )}
      {error && <p id="ig-error" className="text-[13px] text-danger">{error}</p>}
      {failed && !busy && (
        <div id="ig-fallback" className="flex flex-col gap-2 text-[13px]">
          <p>We couldn’t import this video. Download it manually using <a id="snapgram-link" href={SNAPGRAM} target="_blank" rel="noreferrer" className="underline">Snapgram</a>, then click Upload videos to add the MP4 to Reference Board.</p>
          <div><button type="button" id="ig-upload" onClick={onUpload} className={pill}><Upload size={13} /> Upload videos</button></div>
        </div>
      )}
    </div>
  )
}

// The big preview of one video: play/pause, a scrubber, the exact position, "Add frame", and a strip of one-second thumbnails.
// The position that is captured is the frame on screen, to the millisecond, including positions between whole seconds.
const positions = new Map<string, number>() // where each video was left, so switching back resumes there
function Player({ video, frames, onAdd, onError }: { video: RefVideo; frames: RefFrame[]; onAdd: (ms: number) => Promise<RefFrame | undefined>; onError: (m: string) => void }) {
  const ref = useRef<HTMLVideoElement>(null)
  const strip = useRef<HTMLDivElement>(null)
  const shown = useRef(positions.get(video.id) ?? 0) // media time of the frame on screen
  const [now, setNow] = useState(shown.current) // the player's position, in seconds
  const [playing, setPlaying] = useState(false)
  const [adding, setAdding] = useState(false)
  const [note, setNote] = useState('')
  const set = (t: number) => { shown.current = t; setNow(t) }

  useEffect(() => {
    const v = ref.current
    if (!v) return
    const start = positions.get(video.id) ?? 0
    const seek = () => { if (start > 0) v.currentTime = start }
    v.readyState >= 1 ? seek() : v.addEventListener('loadedmetadata', seek, { once: true })
    // The player's own clock, read every animation frame: smooth while playing and exact after a seek.
    let raf = 0
    const loop = () => { if (v.currentTime !== shown.current) set(v.currentTime); raf = requestAnimationFrame(loop) }
    raf = requestAnimationFrame(loop)
    return () => { cancelAnimationFrame(raf); positions.set(video.id, shown.current) }
  }, [video.id])

    const seek = (t: number) => { const v = ref.current; if (!v) return; v.currentTime = Math.max(0, Math.min(video.seconds, t)); set(v.currentTime) }
  const toggle = () => { const v = ref.current; if (v) void (v.paused ? v.play() : v.pause()) }
  const add = async () => {
    const v = ref.current
    if (!v) return
    const ms = Math.floor(v.currentTime * 1000) // the main process saves the frame on screen at this moment and reports its own time
    setAdding(true)
    try {
      const f = await onAdd(ms)
      setNote(f ? `Added the frame at ${stamp(f.t)}` : '')
      onError('')
    } catch (e) { onError(errMsg(e)); setNote('') } finally { setAdding(false) }
  }
  useEffect(() => setNote(''), [now])
  const second = Math.min(Math.floor(now), video.total - 1)
  useEffect(() => {
    // Keep the thumbnail of the current second in view in the strip (only when it has left it).
    const box = strip.current
    const cell = box?.querySelector<HTMLElement>(`[data-thumb="${second}"]`)
    if (!box || !cell) return
    if (cell.offsetLeft < box.scrollLeft || cell.offsetLeft + cell.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollTo({ left: cell.offsetLeft - box.clientWidth / 2 + cell.offsetWidth / 2 })
  }, [second])
  const mine = frames.filter((f) => f.videoId === video.id)

  return (
    <>
      <div className="relative flex h-[clamp(220px,46vh,460px)] min-h-[180px] items-center justify-center overflow-hidden rounded-xl bg-black @[860px]:h-auto @[860px]:flex-1" id="player-box">
        <video ref={ref} id="player" src={mediaUrl(video.file)} preload="auto" playsInline onClick={toggle} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
          className="size-full cursor-pointer object-contain" />
      </div>
      <div className="flex shrink-0 items-center gap-2" id="controls">
        <button type="button" id="play-pause" aria-label={playing ? 'Pause' : 'Play'} onClick={toggle} className="flex size-9 shrink-0 items-center justify-center rounded-full border border-line hover:bg-raised">{playing ? <Pause size={15} /> : <Play size={15} />}</button>
        <input id="scrubber" type="range" aria-label="Position" min={0} max={video.seconds} step="any" value={now} onChange={(e) => seek(Number(e.target.value))} className="h-1.5 min-w-0 flex-1 accent-current" />
        <span id="time" className="shrink-0 text-[13px] tabular-nums">{clock(now)} <span className="text-muted">/ {stamp(Math.round(video.seconds) * 1000)}</span></span>
        <button type="button" id="add-frame" disabled={adding} onClick={() => void add()} className={`${pill} h-9 shrink-0 bg-inverse text-on-inverse hover:bg-inverse`}><Plus size={14} /> Add frame</button>
      </div>
      <div className="flex shrink-0 items-center justify-between text-[12px] text-muted">
        <span id="at-note">{note || `Adds the frame on screen at ${clock(now)}`}</span>
        {video.thumbs < video.total && <span id="ref-making">Making thumbnails {video.thumbs} / {video.total}…</span>}
      </div>
      <div ref={strip} id="strip" className="flex h-[112px] shrink-0 gap-1.5 overflow-x-auto overflow-y-hidden pb-1.5">
        {Array.from({ length: video.total }, (_, t) => {
          const there = t < video.thumbs
          const taken = mine.some((f) => Math.floor(f.t / 1000) === t)
          return (
            <button key={t} type="button" data-thumb={t} data-active={t === second || undefined} disabled={!there} onClick={() => seek(t)} title={there ? `Go to ${stamp(t * 1000)}` : 'Still being made'}
              className={`relative h-[98px] shrink-0 overflow-hidden rounded-md bg-raised ${there ? '' : 'w-[56px]'} ${t === second ? 'ring-2 ring-fg' : 'hover:ring-2 hover:ring-muted'}`}>
              {there && <img src={thumb(video.id, t)} alt="" loading="lazy" className="h-full w-auto" />}
              <span className="absolute bottom-0.5 left-0.5 rounded-full bg-black/70 px-1.5 text-[10px] text-white tabular-nums">{stamp(t * 1000)}</span>
              {taken && <span data-taken className="absolute top-1 right-1 size-2.5 rounded-full bg-inverse ring-1 ring-black/40" title="A frame from this second is selected" />}
            </button>
          )
        })}
      </div>
    </>
  )
}

const field = 'rounded-xl border border-line bg-bg px-3 py-2 leading-relaxed focus:border-fg'

function Tray({ boardId, frames, videoName, categories, nameOf, selected, onToggle, onClear, onCreate, onAddTo, onRemove }: {
  boardId: string; frames: RefFrame[]; videoName: string; categories: RefCategory[]; nameOf: (id: string) => string; selected: Set<string>
  onToggle: (id: string) => void; onClear: () => void; onCreate: (name: string, notes: string) => Promise<unknown>; onAddTo: (c: RefCategory) => void; onRemove: (f: RefFrame) => void
}) {
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [notes, setNotes] = useState('')
  const [err, setErr] = useState('')
  const [mode, setMode] = useState<'manual' | 'ai'>('manual')
  const [aiText, setAiText] = useState('') // the rough thoughts; kept if generating fails, so it can be retried
  const [aiErr, setAiErr] = useState('')
  const [generating, setGenerating] = useState(false)
  const [filled, setFilled] = useState(false)
  const [asking, setAsking] = useState<string | null>(null)
  const inCats = (f: RefFrame) => categories.filter((c) => c.frameIds.includes(f.id)).length
  const reset = () => { setCreating(false); setName(''); setNotes(''); setErr(''); setMode('manual'); setAiText(''); setAiErr(''); setFilled(false) }
  const save = () => onCreate(name, notes).then(reset, (e) => setErr(errMsg(e)))
  // Only this button talks to the API. It sends the rough text and nothing else; the answer fills the editable form, nothing is saved.
  const generate = async () => {
    setGenerating(true)
    setAiErr('')
    try {
      const r = await api.draftRefCategory(boardId, aiText, [...selected])
      setName(r.name)
      setNotes(r.description)
      setFilled(true)
      setMode('manual')
    } catch (e) {
      setAiErr(errMsg(e))
    } finally {
      setGenerating(false)
    }
  }
  useEffect(() => { if (!selected.size) reset() }, [selected.size])
  return (
    <section className="flex min-h-[150px] flex-[3] flex-col" id="tray">
     <div className="shrink-0 border-b border-line px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 text-[13px] font-medium">Selected frames <span id="tray-count" className="font-normal text-muted">· {frames.length}</span> <span id="tray-video" className="block max-w-full truncate text-[11px] font-normal text-faint" title={videoName}>{videoName}</span></h2>
        {selected.size > 0 && (
          <div id="tray-actions" className="flex flex-wrap items-center gap-2 text-[13px]">
            <span className="text-muted">{selected.size} ticked</span>
            <button type="button" id="create-category" onClick={() => setCreating(true)} className={pill}><Plus size={13} /> Create category</button>
            {categories.length > 0 && (
              <select id="add-to-category" value="" onChange={(e) => { const c = categories.find((x) => x.id === e.target.value); if (c) onAddTo(c) }} className="h-8 rounded-full border border-line bg-bg px-3 text-[13px]">
                <option value="">Add to category…</option>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}
            <button type="button" onClick={onClear} className="text-muted underline">Clear</button>
          </div>
        )}
      </div>
     </div>
     <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3" id="tray-scroll">
      {creating && selected.size > 0 && (
        <div id="category-form" className="mb-3 flex flex-col gap-2 rounded-xl border border-line p-3">
          <div className="text-[13px] text-muted">{selected.size} frame{selected.size === 1 ? '' : 's'} will go in this category. The same frame can also be in other categories.</div>
          <div role="tablist" className="flex w-fit gap-1 rounded-full border border-line p-0.5 text-[12px]">
            <button type="button" role="tab" id="mode-manual" aria-selected={mode === 'manual'} onClick={() => setMode('manual')} className={`rounded-full px-3 py-1 ${mode === 'manual' ? 'bg-inverse text-on-inverse' : 'text-muted'}`}>Write it myself</button>
            <button type="button" role="tab" id="mode-ai" aria-selected={mode === 'ai'} onClick={() => setMode('ai')} className={`rounded-full px-3 py-1 ${mode === 'ai' ? 'bg-inverse text-on-inverse' : 'text-muted'}`}>Use AI mode</button>
          </div>
          {mode === 'ai' ? (
            <>
              <textarea id="ai-text" rows={5} value={aiText} onChange={(e) => setAiText(e.target.value)} placeholder="Your rough thoughts about these frames: what you liked and, if you can, why. You can say “I like this part”. Any language." className={field} />
              <div className="text-[12px] text-muted">When you press Generate, your note and the {selected.size} frame{selected.size === 1 ? '' : 's'} you ticked (smaller copies) are sent to Claude with your Anthropic key. Nothing else is sent, and nothing is saved until you press Save category.</div>
              {aiErr && <p id="ai-error" className="text-[13px] text-danger"><ErrorText text={aiErr} /></p>}
              <div className="flex gap-2">
                <button type="button" id="generate-category" disabled={!aiText.trim() || generating} onClick={() => void generate()} className={solid}>{generating ? 'Generating…' : 'Generate category'}</button>
                <button type="button" onClick={reset} className={pill}>Cancel</button>
              </div>
            </>
          ) : (
            <>
              {filled && <div id="ai-filled" className="flex items-center gap-2 text-[12px] text-muted">Filled from your note. Check both fields before saving. <button type="button" id="back-to-ai" onClick={() => setMode('ai')} className="underline">Edit my note</button></div>}
              <input id="cat-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Category name, e.g. Fonts or Camera Movement" className={`${field} h-10 py-0`} />
              <textarea id="cat-notes" rows={filled ? 5 : 3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What did you like about these frames, and why?" className={field} />
              {err && <p id="cat-error" className="text-[13px] text-danger">{err}</p>}
              <div className="flex gap-2">
                <button type="button" id="save-category" disabled={!name.trim()} onClick={() => void save()} className={solid}>Save category</button>
                <button type="button" onClick={reset} className={pill}>Cancel</button>
              </div>
            </>
          )}
        </div>
      )}
      {frames.length ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(84px,1fr))] gap-2.5">
          {frames.map((f) => {
            const on = selected.has(f.id)
            const n = inCats(f)
            return (
              <div key={f.id} data-frame={`${nameOf(f.videoId)}@${f.t}`} data-ticked={on || undefined} className="group relative flex flex-col gap-1">
                <button type="button" data-tick onClick={() => onToggle(f.id)} title={on ? 'Untick' : 'Tick to put in a category'} className={`relative block overflow-hidden rounded-lg ${on ? 'ring-2 ring-fg' : 'hover:ring-2 hover:ring-muted'}`}>
                  <img src={preview(f)} alt="" className="aspect-[9/16] w-full bg-raised object-contain" />
                  {on && <span className="absolute top-1 left-1 flex size-5 items-center justify-center rounded-full bg-inverse text-on-inverse"><Check size={12} /></span>}
                  {n > 0 && <span data-in-categories className="absolute bottom-1 left-1 rounded-full bg-black/70 px-1.5 text-[11px] text-white" title="In categories">{n} categor{n === 1 ? 'y' : 'ies'}</span>}
                </button>
                <div className="text-[12px] leading-tight">
                  <div className="truncate" data-frame-name title={nameOf(f.videoId)}>{nameOf(f.videoId)}</div>
                  <div className="text-muted tabular-nums" data-frame-time>{stamp(f.t)}</div>
                </div>
                {asking === f.id ? (
                  <div className="absolute inset-x-0 top-0 flex aspect-[9/16] flex-col items-center justify-center gap-1.5 rounded-lg bg-black/85 p-2 text-center text-[11px] text-white">
                    <span>{n > 0 ? `Also removes it from ${n} categor${n === 1 ? 'y' : 'ies'}.` : 'Remove this frame?'}</span>
                    <button type="button" data-confirm-remove-frame onClick={() => (setAsking(null), onRemove(f))} className="rounded-full bg-white px-2 py-0.5 text-black">Remove</button>
                    <button type="button" onClick={() => setAsking(null)} className="underline">Keep</button>
                  </div>
                ) : (
                  <button type="button" aria-label={`Remove ${nameOf(f.videoId)} at ${stamp(f.t)}`} title="Remove from the board (and from every category)" data-remove-frame onClick={() => (n > 0 ? setAsking(f.id) : onRemove(f))}
                    className="absolute top-1 right-1 flex size-5 items-center justify-center rounded-full bg-black/70 text-white opacity-0 group-hover:opacity-100 focus:opacity-100"><X size={12} /></button>
                )}
              </div>
            )
          })}
        </div>
      ) : (
        <p className="text-[13px] text-muted">No frames from this video yet. Press “Add frame” on the player. Each video keeps its own frames, and they stay when you switch videos, leave this page or restart Locco.</p>
      )}
      {frames.length > 0 && selected.size === 0 && <p className="mt-2 text-[12px] text-faint">Click frames here to tick them, then create a category.</p>}
     </div>
    </section>
  )
}

function Categories({ boardId, categories, frames, videos, nameOf, onChange, open, onToggle }: {
  boardId: string; categories: RefCategory[]; frames: RefFrame[]; videos: RefVideo[]; nameOf: (id: string) => string; onChange: (b: RefBoardView) => void; open: boolean; onToggle: () => void
}) {
  // Collapsed: just the heading and the count. Open: a fixed share of the panel with its own scroll, so more categories never move the
  // tray or the player. Categories hold frames from every video, whichever video is showing.
  return (
    <section id="categories" data-open={open || undefined} className={`flex flex-col border-t border-line ${open ? 'min-h-[140px] flex-[2] basis-0 overflow-hidden' : 'shrink-0'}`}>
      <button type="button" id="categories-toggle" aria-expanded={open} onClick={onToggle} className="flex h-10 w-full shrink-0 items-center gap-1.5 px-3 text-left text-[13px] font-medium hover:bg-raised">
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Categories <span id="categories-count" className="font-normal text-muted">· {categories.length}</span>
      </button>
      {open && (
        <div id="categories-scroll" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 pb-3">
          {categories.length ? categories.map((c) => <CategoryCard key={c.id} boardId={boardId} cat={c} frames={frames} videos={videos} nameOf={nameOf} onChange={onChange} />)
            : <p className="text-[13px] text-muted">Tick frames in the tray and choose “Create category” to group them with a note. A category can hold frames from several videos.</p>}
        </div>
      )}
    </section>
  )
}

function CategoryCard({ boardId, cat, frames, videos, nameOf, onChange }: {
  boardId: string; cat: RefCategory; frames: RefFrame[]; videos: RefVideo[]; nameOf: (id: string) => string; onChange: (b: RefBoardView) => void
}) {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(cat.name)
  const [notes, setNotes] = useState(cat.notes)
  const [err, setErr] = useState('')
  const [asking, setAsking] = useState(false)
  useEffect(() => (setName(cat.name), setNotes(cat.notes)), [cat.name, cat.notes])
  const mine = frames.filter((f) => cat.frameIds.includes(f.id)) // already by video, then second
  const groups = videos.map((v) => ({ v, list: mine.filter((f) => f.videoId === v.id) })).filter((g) => g.list.length)
  const save = (patch: Partial<{ name: string; notes: string; frameIds: string[] }>) =>
    api.saveRefCategory(boardId, { id: cat.id, name: cat.name, notes: cat.notes, frameIds: cat.frameIds, ...patch }).then((b) => (onChange(b), setErr(''), true), (e) => (setErr(errMsg(e)), false))
  return (
    <div data-category={cat.name} className="flex flex-col gap-2 rounded-xl border border-line p-3">
      <div className="flex items-start gap-2">
        {editing ? (
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <input data-cat-edit-name value={name} onChange={(e) => setName(e.target.value)} className={`${field} h-9 py-0`} />
            <textarea data-cat-edit-notes rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} className={field} />
            <div className="flex gap-2">
              <button type="button" data-cat-save disabled={!name.trim()} onClick={async () => { if (await save({ name, notes })) setEditing(false) }} className={`${pill} bg-inverse text-on-inverse`}>Save</button>
              <button type="button" onClick={() => (setEditing(false), setName(cat.name), setNotes(cat.notes), setErr(''))} className={pill}>Cancel</button>
            </div>
          </div>
        ) : (
          <div className="min-w-0 flex-1">
            <div className="font-medium" data-cat-name>{cat.name} <span className="text-[13px] font-normal text-muted">· {cat.frameIds.length} frame{cat.frameIds.length === 1 ? '' : 's'}</span></div>
            <p className="mt-0.5 text-[13px] whitespace-pre-wrap text-muted" data-cat-notes>{cat.notes || 'No note yet.'}</p>
          </div>
        )}
        {!editing && (
          <div className="flex shrink-0 items-center gap-1">
            <button type="button" aria-label={`Edit ${cat.name}`} data-cat-edit onClick={() => setEditing(true)} className="rounded-md p-1.5 text-muted hover:text-fg"><Pencil size={14} /></button>
            {asking ? (
              <span className="flex items-center gap-1 text-[12px]">
                <button type="button" data-cat-confirm-delete onClick={() => void api.deleteRefCategory(boardId, cat.id).then(onChange)} className="rounded-full bg-inverse px-2 py-0.5 text-on-inverse">Delete</button>
                <button type="button" onClick={() => setAsking(false)} className="text-muted">Keep</button>
              </span>
            ) : <button type="button" aria-label={`Delete ${cat.name}`} title="Delete the category (its frames stay in the tray)" data-cat-delete onClick={() => setAsking(true)} className="rounded-md p-1.5 text-muted hover:text-fg"><Trash2 size={14} /></button>}
          </div>
        )}
      </div>
      {err && <p data-cat-error className="text-[13px] text-danger">{err}</p>}
      {groups.map(({ v, list }) => (
        <div key={v.id} data-cat-video={v.file.name} className="flex flex-col gap-1">
          <div className="truncate text-[12px] font-medium" title={v.file.name}>{v.file.name}</div>
          <div className="flex flex-wrap gap-2">
            {list.map((f) => (
              <div key={f.id} data-cat-frame={`${v.file.name}@${f.t}`} className="group relative w-[72px]">
                <img src={preview(f)} alt="" className="aspect-[9/16] w-full rounded-lg bg-raised object-contain" />
                <div className="mt-0.5 text-[11px] leading-tight text-muted tabular-nums"><span className="block truncate">{nameOf(f.videoId)}</span>{stamp(f.t)}</div>
                <button type="button" aria-label={`Remove ${v.file.name} at ${stamp(f.t)} from ${cat.name}`} title="Remove from this category (it stays in the tray)" data-cat-remove-frame
                  onClick={() => void save({ frameIds: cat.frameIds.filter((x) => x !== f.id) })}
                  className="absolute top-1 right-1 flex size-5 items-center justify-center rounded-full bg-black/70 text-white opacity-0 group-hover:opacity-100 focus:opacity-100"><X size={12} /></button>
              </div>
            ))}
          </div>
        </div>
      ))}
      {!groups.length && <p className="text-[12px] text-faint">No frames in this category. Tick frames in the tray and add them with “Add to category…”.</p>}
    </div>
  )
}
