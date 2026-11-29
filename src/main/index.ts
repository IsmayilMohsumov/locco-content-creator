import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, nativeTheme, protocol, safeStorage, session, shell, systemPreferences } from 'electron'
import { appendFileSync, createReadStream, existsSync, readFileSync } from 'node:fs'
import { copyFile, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { Readable } from 'node:stream'
import { chatModel, ELEVEN_VOICES, setElevenVoices } from '../shared/models'
import type { Attachment, Character, ChatEvent, EditProject, GenerateRequest, MediaKind, Project, ProjectRender, Ref, RenderRequest, Scene, SendRequest, Series, Settings } from '../shared/types'
import {
  cancelCall, createReel, deleteChat, deleteProject, enhancePrompt, exportMarkdown, getMessages, listChats, listProjects, moveChat, pinChat, regenerate,
  renameChat, runCall, saveProject, searchChats, send, stopChat,
} from './chat'
import { dirs, getSetting, openDb, setSetting, usage } from './db'
import { cover, deleteProject as deleteEdit, extractSound, getVersion, listProjects as listEdits, listVersions, renderProject, saveProject as saveEdit, saveVersion, sound, SOUNDS, thumb, waveform, wordsIn } from './editor'
import { addVoice, allVoices, hasElevenKey, setElevenKey } from './eleven'
import { checkClaudeKey, hasClaudeKey, setClaudeKey } from './claude'
import { credits, hasKey as hasKieKey, setKey } from './kie'
import { mimeOf, pathOf, saveUpload, boardsPath } from './media'
import {
  deleteCharacter, deletedSeries, deleteSeries, listCharacters, listSeries, mediaSeconds, render, restoreSeries, reviseScript, saveCharacter, saveSeries,
  directScript, improveScene, improveSummary, writeRecap, writeScript, planAds, reviewScript, voiceTrack, writeAds, writeSeries } from './series'
import { addBoard, addVideos, approveDraft, createSkill, deleteCategory, deleteSkill, deleteSkillsOf, discardDraft, draftSkill, editDraft, listSkills, removeBoard, removeVideo, renameSkill, saveCategory, setInstructions, setLanguage, skillFile, skillInputs, startManual, stopDraft, transcribeVideos, whereIs } from './skills'
import { acceptSuggestion, approvePlan, confirmBrief, createPlan, deleteElement, editScene, getMontage, listElements, mergeScene, reopenPlan, saveBrief, saveElement, stopPlan } from './montage'
import { exportBoard } from './refexport'
import { cancelImport, ImportCanceled, importReel, installYtdlp, runningImport, sweepTemp, ytdlpStatus } from './instagram'
import type { MapDraft } from '../shared/mapedit'
import { revealMapPreview, applyMapEdit, createMapPreview, renderMapAgain, stopMapPreview } from './mappreview'
import { draftCategory, generateVideoPrompt, refineGoal } from './refai'
import { revealPath, saveVideoPrompt, createBoard, listBoards, renameBoard, saveGoal, deleteCategory as deleteRefCategory, saveCategory as saveRefCategory, addFrame, addVideos as addRefVideos, removeFrame, removeVideo as removeRefVideo, setProgressListener, view as refView, ensureThumbs } from './refboard'
import { previewView, renderPreview, stopPreview } from './preview'
import { setupWhisper, whisperStatus } from './whisper'
import { addFootage, generate, listTasks, removeTask, starTask, startPoller, transcribe } from './tasks'

let win: BrowserWindow | null = null
let keySource: Settings['keySource'] = null

// locco://media/<file> and locco://uploads/<file> serve local files to the window, and nothing outside those folders.
protocol.registerSchemesAsPrivileged([{ scheme: 'locco', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }])

const decrypt = async (b64: string) => (await safeStorage.decryptStringAsync(Buffer.from(b64, 'base64'))).result
const encrypt = async (text: string) => {
  try {
    return (await safeStorage.encryptStringAsync(text)).toString('base64')
  } catch (e) {
    throw new Error(`locco couldn’t store the key in the macOS Keychain (${(e as Error).message}). Allow Keychain access and try again.`)
  }
}

// The ElevenLabs key and its voices. Voices load in the background so startup doesn't wait on ElevenLabs.
async function loadElevenKey() {
  const saved = getSetting('elevenKey')
  if (!saved) return
  try {
    setElevenKey(await decrypt(saved))
    void allVoices().then(setElevenVoices, () => {})
  } catch {} // Keychain refused: paste the key again in Settings.
}

async function loadClaudeKey() {
  const saved = getSetting('claudeKey')
  if (saved) try { setClaudeKey(await decrypt(saved)) } catch {} // Keychain refused: paste the key again in Settings.
}

async function loadKey() {
  const saved = getSetting('apiKey')
  if (saved) {
    try {
      setKey(await decrypt(saved))
      keySource = 'saved'
      return
    } catch {} // Keychain refused: fall through and ask again in Settings.
  }
  if (!app.isPackaged) {
    try {
      process.loadEnvFile(join(app.getAppPath(), '.env'))
    } catch {}
  }
  if (process.env.KIE_API_KEY) {
    setKey(process.env.KIE_API_KEY)
    keySource = 'env'
  }
}

const settings = (): Settings => ({
  hasKey: keySource !== null,
  keySource,
  about: getSetting('about') ?? '',
  model: chatModel(getSetting('model')).id,
  agentBudget: Number(getSetting('agentBudget')) || 2,
  hasEleven: hasElevenKey(),
  hasClaude: hasClaudeKey(),
  elevenVoices: ELEVEN_VOICES.length,
})

function createWindow() {
  win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 760,
    minHeight: 520,
    show: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 18 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0f0f10' : '#ffffff',
    webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: true, contextIsolation: true },
  })
  win.once('ready-to-show', () => win?.show())
  win.on('closed', () => (win = null))
  win.on('focus', () => win?.webContents.send('focus'))
  // Links open in your browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    // LOCCO_TEST_OPEN_LOG: automated checks record the link instead of opening a browser; not set in normal use.
    if (process.env.LOCCO_TEST_OPEN_LOG && /^https?:/.test(url)) appendFileSync(process.env.LOCCO_TEST_OPEN_LOG, url + '\n')
    else if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (url === win?.webContents.getURL()) return
    e.preventDefault()
    if (/^https?:/.test(url)) void shell.openExternal(url)
  })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

const emit = (e: ChatEvent) => win?.webContents.send('chat:event', e)

app.whenReady().then(async () => {
  openDb(app.getPath('userData'))
  await loadKey()
  await loadElevenKey()
  await loadClaudeKey()
  sweepTemp()

  protocol.handle('locco', async (req) => {
    const { host, pathname } = new URL(req.url)
    if (host !== 'media' && host !== 'uploads' && host !== 'boards') return new Response('Not found', { status: 404 })
    let path: string
    try { path = host === 'boards' ? boardsPath(decodeURIComponent(pathname).replace(/^\/+/, '')) : join(dirs[host], basename(decodeURIComponent(pathname))) } catch { return new Response('Not found', { status: 404 }) }
    const size = await stat(path).then((s) => s.size, () => -1)
    if (size < 0) return new Response('Not found', { status: 404 })
    const headers = { 'Content-Type': mimeOf(path), 'Accept-Ranges': 'bytes' }
    // Video players ask for byte ranges to seek; answer them with 206 Partial Content.
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.get('range') ?? '')
    if (!range || (!range[1] && !range[2]))
      return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { headers: { ...headers, 'Content-Length': String(size) } })
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
    if (start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
    return new Response(Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream, {
      status: 206,
      headers: { ...headers, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}` },
    })
  })

  ipcMain.handle('settings:get', settings)
  // Each field is optional and only what's sent changes. A blank key never touches a saved one (null removes the Claude key).
  // Every key sent is checked before anything is saved, so a refused key leaves nothing half-saved; each is stored encrypted
  // before it's used, so what the app shows as configured is what survives a restart.
  ipcMain.handle('settings:set', async (_e, s: { apiKey?: string; elevenKey?: string; claudeKey?: string | null; about?: string; model?: string; agentBudget?: number }) => {
    const eleven = s.elevenKey?.trim()
    const claude = typeof s.claudeKey === 'string' ? s.claudeKey.trim() : ''
    const kie = s.apiKey?.trim()
    const voices = eleven ? await allVoices(eleven) : undefined // throws a readable error if ElevenLabs refuses the key
    if (claude) await checkClaudeKey(claude)
    if (kie) {
      setKey(kie)
      await credits() // throws a readable error if the key is wrong
    }
    const [elevenSaved, claudeSaved, kieSaved] = [eleven && (await encrypt(eleven)), claude && (await encrypt(claude)), kie && (await encrypt(kie))]
    if (eleven && elevenSaved) (setSetting('elevenKey', elevenSaved), setElevenKey(eleven), setElevenVoices(voices!))
    if (claude && claudeSaved) (setSetting('claudeKey', claudeSaved), setClaudeKey(claude))
    else if (s.claudeKey === null) (setClaudeKey(''), setSetting('claudeKey', ''))
    if (kie && kieSaved) (setSetting('apiKey', kieSaved), (keySource = 'saved'))
    if (s.about !== undefined) setSetting('about', s.about)
    if (s.model !== undefined) setSetting('model', s.model)
    if (s.agentBudget !== undefined && s.agentBudget > 0) setSetting('agentBudget', String(s.agentBudget))
    return settings()
  })
  // No kie.ai key (the Reels workflow doesn't need one): no balance to show, and nothing to report as an error.
  ipcMain.handle('credits', () => (hasKieKey() ? credits() : null))
  ipcMain.handle('clipboard:write', (_e, text: string) => clipboard.writeText(String(text)))
  ipcMain.handle('eleven:voices', () => ELEVEN_VOICES)
  ipcMain.handle('eleven:refresh', async () => (setElevenVoices(await allVoices()), ELEVEN_VOICES))
  ipcMain.handle('eleven:add', async (_e, text: string) => {
    const voice = await addVoice(text)
    setElevenVoices(await allVoices())
    return { voice, list: ELEVEN_VOICES }
  })
  ipcMain.handle('usage', () => usage())

  ipcMain.handle('chats:list', listChats)
  ipcMain.handle('chats:search', (_e, q: string) => searchChats(q))
  ipcMain.handle('chats:messages', (_e, id: string) => getMessages(id))
  ipcMain.handle('chats:rename', (_e, id: string, title: string) => void renameChat(id, title))
  ipcMain.handle('chats:delete', (_e, id: string) => void deleteChat(id))
  ipcMain.handle('chats:pin', (_e, id: string, on: boolean) => void pinChat(id, on))
  ipcMain.handle('chats:move', (_e, id: string, projectId: string | null) => void moveChat(id, projectId))
  ipcMain.handle('chats:export', async (_e, id: string) => {
    if (!win) return
    const { title, markdown } = exportMarkdown(id)
    const name = title.replace(/[/\\:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'Chat'
    const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath: join(app.getPath('downloads'), `${name}.md`) })
    if (!canceled && filePath) await writeFile(filePath, markdown)
  })
  ipcMain.handle('reels:create', (_e, projectId: string, title: string) => createReel(projectId, title))
  ipcMain.handle('projects:list', listProjects)
  ipcMain.handle('projects:save', (_e, p: Partial<Project>) => saveProject(p))
  ipcMain.handle('projects:delete', async (_e, id: string) => (await deleteSkillsOf(id), deleteProject(id)))
  ipcMain.handle('skills:list', (_e, projectId: string) => listSkills(projectId))
  ipcMain.handle('skills:create', (_e, projectId: string, name: string) => createSkill(projectId, name))
  ipcMain.handle('skills:rename', (_e, id: string, name: string) => renameSkill(id, name))
  ipcMain.handle('skills:delete', (_e, id: string) => deleteSkill(id))
  ipcMain.handle('skills:addBoard', (_e, id: string, files: Attachment[]) => addBoard(id, files))
  ipcMain.handle('skills:removeBoard', (_e, id: string, file: string) => removeBoard(id, file))
  ipcMain.handle('skills:addVideos', (_e, id: string, files: Attachment[]) => addVideos(id, files))
  ipcMain.handle('skills:removeVideo', (_e, id: string, file: string) => removeVideo(id, file))
  ipcMain.handle('skills:saveCategory', (_e, id: string, c: { id?: string; name: string; notes: string; shots: string[] }) => saveCategory(id, c))
  ipcMain.handle('skills:deleteCategory', (_e, id: string, categoryId: string) => deleteCategory(id, categoryId))
  ipcMain.handle('skills:inputs', (_e, id: string, model?: string) => skillInputs(id, model))
  ipcMain.handle('skills:draft', (_e, id: string, o: { model?: string; feedback?: string }) =>
    draftSkill(id, o, { progress: (text) => win?.webContents.send('skill:progress', { id, text }) }))
  ipcMain.handle('skills:transcribe', (_e, id: string) => transcribeVideos(id, { progress: (text) => win?.webContents.send('skill:progress', { id, text }) }))
  ipcMain.handle('skills:instructions', (_e, id: string, text: string) => setInstructions(id, text))
  ipcMain.handle('skills:language', (_e, id: string, language: string) => setLanguage(id, language))
  ipcMain.handle('whisper:status', () => whisperStatus())
  ipcMain.handle('whisper:setup', (_e, model: string) => setupWhisper(model, (line) => win?.webContents.send('whisper:progress', line)))
  ipcMain.handle('montage:get', (_e, chatId: string) => getMontage(chatId))
  ipcMain.handle('montage:brief', (_e, chatId: string, patch: { skillId?: string | null; narration?: string; visual?: string }) => saveBrief(chatId, patch))
  ipcMain.handle('montage:confirm', (_e, chatId: string) => confirmBrief(chatId))
  ipcMain.handle('montage:plan', (_e, chatId: string, o: { model?: string }) => createPlan(chatId, o, { progress: (text) => win?.webContents.send('montage:progress', { chatId, text }) }))
  ipcMain.handle('montage:stop', (_e, chatId: string) => void stopPlan(chatId))
  ipcMain.handle('montage:scene', (_e, chatId: string, sceneId: string, patch: Parameters<typeof editScene>[2]) => editScene(chatId, sceneId, patch))
  ipcMain.handle('montage:merge', (_e, chatId: string, sceneId: string) => mergeScene(chatId, sceneId))
  ipcMain.handle('montage:suggestion', (_e, chatId: string, index: number) => acceptSuggestion(chatId, index))
  ipcMain.handle('montage:approve', (_e, chatId: string) => approvePlan(chatId))
  ipcMain.handle('montage:reopen', (_e, chatId: string) => reopenPlan(chatId))
  setProgressListener((videoId, done, total) => win?.webContents.send('refboard:progress', { videoId, done, total }))
  // Reference Boards: every call names its board, and the main process only touches that board's videos, frames and categories.
  ipcMain.handle('refboard:boards', () => listBoards())
  ipcMain.handle('refboard:new', (_e, name: string) => createBoard(name))
  ipcMain.handle('refboard:rename', (_e, id: string, name: string) => renameBoard(id, name))
  ipcMain.handle('refboard:get', (_e, boardId: string) => refView(boardId))
  ipcMain.handle('refboard:add', (_e, boardId: string, files: Attachment[]) => addRefVideos(boardId, files))
  // "Show in Finder": selects the video's actual file (a new Instagram import in its board folder, or an older video in uploads).
  // LOCCO_TEST_OPEN_LOG: automated checks record the path instead of opening Finder; not set in normal use.
  ipcMain.handle('refboard:reveal', (_e, boardId: string, videoId: string) => {
    const path = revealPath(boardId, videoId)
    if (process.env.LOCCO_TEST_OPEN_LOG) appendFileSync(process.env.LOCCO_TEST_OPEN_LOG, `reveal:${path}\n`)
    else shell.showItemInFolder(path)
  })
  ipcMain.handle('refboard:thumbs', (_e, id: string) => void ensureThumbs(id))
  ipcMain.handle('refboard:frame', (_e, boardId: string, videoId: string, t: number) => addFrame(boardId, videoId, t))
  ipcMain.handle('refboard:unframe', (_e, boardId: string, id: string) => removeFrame(boardId, id))
  ipcMain.handle('refboard:goal', (_e, boardId: string, text: string) => saveGoal(boardId, text))
  ipcMain.handle('refboard:refine', (_e, text: string) => refineGoal(text))
  ipcMain.handle('refboard:video-save', (_e, boardId: string, v: { idea: string; skill: string; prompt: string }) => saveVideoPrompt(boardId, v))
  // Map preview: the plan (one Claude request) and the render for the board it was started for; progress goes to the window with the board's id.
  const mapProgress = (boardId: string) => (p: object) => win?.webContents.send('refboard:map-progress', { boardId, ...p })
  ipcMain.handle('refboard:map-create', (_e, boardId: string, idea: string) => createMapPreview(boardId, idea, { progress: mapProgress(boardId) }))
  ipcMain.handle('refboard:map-render', (_e, boardId: string) => renderMapAgain(boardId, { progress: mapProgress(boardId) }))
  ipcMain.handle('refboard:map-apply', (_e, boardId: string, draft: MapDraft) => applyMapEdit(boardId, draft, { progress: mapProgress(boardId) }))
  ipcMain.handle('refboard:map-reveal', (_e, boardId: string, file: string) => void revealMapPreview(boardId, file))
  ipcMain.handle('refboard:map-stop', (_e, boardId: string) => stopMapPreview(boardId))
  ipcMain.handle('refboard:video-generate', (_e, boardId: string, idea: string, skill: string) => generateVideoPrompt(boardId, idea, skill))
  ipcMain.handle('refboard:draft', (_e, boardId: string, text: string, frameIds: string[]) => draftCategory(boardId, text, Array.isArray(frameIds) ? frameIds : []))
  // Instagram import: yt-dlp runs locally; progress goes to the window, and cancel stops the download and removes its temporary files.
  // The Reel goes to the board it was started from, even if another board is open when it finishes.
  ipcMain.handle('refboard:ig-status', () => ytdlpStatus())
  ipcMain.handle('refboard:ig-running', () => runningImport())
  ipcMain.handle('refboard:ig-install', () => installYtdlp((text) => win?.webContents.send('refboard:ig-progress', { text })))
  ipcMain.handle('refboard:ig-import', async (_e, boardId: string, url: string) => {
    try {
      return { ...(await importReel(boardId, url, (text, percent) => win?.webContents.send('refboard:ig-progress', { boardId, text, percent }))), boardId, canceled: false as const }
    } catch (e) {
      if (e instanceof ImportCanceled) return { canceled: true as const, boardId }
      throw e
    }
  })
  ipcMain.handle('refboard:ig-cancel', () => void cancelImport())
  app.on('before-quit', () => cancelImport())
  // Opens the board's latest PDF in the default app. Only the path this board's export recorded can be opened.
  // (LOCCO_TEST_OPEN_LOG: automated checks record it instead of launching an app; not set in normal use.)
  ipcMain.handle('refboard:open-pdf', async (_e, boardId: string) => {
    const path = refView(boardId).lastExport?.path
    if (!path || !existsSync(path)) throw new Error('The PDF was moved or deleted. Go back to the board and export it again.')
    if (process.env.LOCCO_TEST_OPEN_LOG) appendFileSync(process.env.LOCCO_TEST_OPEN_LOG, `pdf:${path}\n`)
    else { const err = await shell.openPath(path); if (err) throw new Error(`The PDF couldn’t be opened (${err}).`) }
  })
  ipcMain.handle('refboard:savecat', (_e, boardId: string, c: Parameters<typeof saveRefCategory>[1]) => saveRefCategory(boardId, c))
  ipcMain.handle('refboard:delcat', (_e, boardId: string, id: string) => deleteRefCategory(boardId, id))
  // The PDF is made from the board it was started for. LOCCO_TEST_EXPORT_DIR / LOCCO_TEST_EXPORT_PATH let automated checks skip the
  // Save dialog (a folder: one file per board name; or one fixed path). In the folder, a file named _mode holding "cancel" or "fail"
  // makes the next export behave like a cancelled dialog or a failed export. None of this is set in normal use.
  ipcMain.handle('refboard:export', async (_e, boardId: string) => {
    const name = refView(boardId).name
    const dir = process.env.LOCCO_TEST_EXPORT_DIR
    const mode = dir && existsSync(join(dir, '_mode')) ? readFileSync(join(dir, '_mode'), 'utf8').trim() : ''
    if (mode === 'cancel') return null
    if (mode === 'fail') throw new Error('The PDF couldn’t be written (simulated failure).')
    const path = dir ? join(dir, `${name}.pdf`) : process.env.LOCCO_TEST_EXPORT_PATH
      ?? (await dialog.showSaveDialog(win!, { defaultPath: join(app.getPath('downloads'), `${name}.pdf`), filters: [{ name: 'PDF', extensions: ['pdf'] }] })).filePath
    return path ? exportBoard(boardId, path) : null
  })
  ipcMain.handle('refboard:remove', (_e, boardId: string, id: string) => removeRefVideo(boardId, id))
  ipcMain.handle('preview:get', (_e, chatId: string) => previewView(chatId))
  ipcMain.handle('preview:render', (_e, chatId: string) => renderPreview(chatId, { progress: (text) => win?.webContents.send('preview:progress', { chatId, text }) }))
  ipcMain.handle('preview:stop', (_e, chatId: string) => void stopPreview(chatId))
  ipcMain.handle('elements:list', (_e, projectId: string) => listElements(projectId))
  ipcMain.handle('elements:save', (_e, projectId: string, el: { id?: string; name: string; description: string; kind: string; three?: string }) => saveElement(projectId, el))
  ipcMain.handle('elements:delete', (_e, projectId: string, id: string) => deleteElement(projectId, id))
  ipcMain.handle('skills:stop', (_e, id: string) => void stopDraft(id))
  ipcMain.handle('skills:manual', (_e, id: string) => startManual(id))
  ipcMain.handle('skills:editDraft', (_e, id: string, t: { rules: string; example: string; summary: string }) => editDraft(id, t))
  ipcMain.handle('skills:discard', (_e, id: string) => discardDraft(id))
  ipcMain.handle('skills:approve', (_e, id: string) => approveDraft(id))
  ipcMain.handle('skills:where', (_e, id: string) => whereIs(id))
  ipcMain.handle('skills:reveal', (_e, id: string) => (existsSync(skillFile(id)) ? shell.showItemInFolder(skillFile(id)) : shell.openPath(dirs.root)))
  ipcMain.handle('series:list', listSeries)
  ipcMain.handle('series:save', (_e, s: Series) => saveSeries(s))
  ipcMain.handle('series:delete', (_e, id: string) => deleteSeries(id))
  ipcMain.handle('series:deleted', deletedSeries)
  ipcMain.handle('series:restore', (_e, id: string) => restoreSeries(id))
  ipcMain.handle('series:write', (_e, idea: string, episodes: number, seconds: number, cast: string[], style?: { text?: string; refs?: Attachment[] }, elements?: string[]) =>
    writeSeries(idea, episodes, seconds, cast, style, elements))
  ipcMain.handle('ads:write', (_e, product: { description: string; photos: Attachment[]; id?: string }, ads: number, seconds: number, cast: string[], elements: string[], viral?: boolean, videoModel?: string) =>
    writeAds(product, ads, seconds, cast, elements, viral, videoModel))
  ipcMain.handle('ads:plan', (_e, s: Series, count: number) => planAds(s, count))
  ipcMain.handle('series:script', (_e, s: Series, index: number) => writeScript(s, index))
  ipcMain.handle('series:direct', (_e, s: Series, index: number, scenes: Scene[]) => directScript(s, index, scenes))
  ipcMain.handle('series:improveScene', (_e, s: Series, index: number, scenes: Scene[], at: number, note: string) => improveScene(s, index, scenes, at, note))
  ipcMain.handle('series:review', (_e, s: Series, index: number, scenes: Scene[], writtenBy?: string) => reviewScript(s, index, scenes, writtenBy))
  ipcMain.handle('series:revise', (_e, s: Series, index: number, scenes: Scene[], change: string) => reviseScript(s, index, scenes, change))
  ipcMain.handle('series:recap', (_e, s: Series, index: number) => writeRecap(s, index))
  ipcMain.handle('series:improve', (_e, s: Series, index: number, text: string) => improveSummary(s, index, text))
  ipcMain.handle('series:render', (_e, req: RenderRequest) => render(req))
  ipcMain.handle('characters:list', listCharacters)
  ipcMain.handle('characters:save', (_e, c: Character) => saveCharacter(c))
  ipcMain.handle('characters:delete', (_e, id: string) => deleteCharacter(id))
  ipcMain.handle('media:seconds', (_e, file: string | Ref) => mediaSeconds(file))
  ipcMain.handle('series:voiceTrack', (_e, video: string, voices: { file: string; at: number }[]) => voiceTrack(video, voices))
  ipcMain.handle('media:thumb', (_e, ref: Ref) => thumb(ref))
  ipcMain.handle('edits:list', listEdits)
  ipcMain.handle('edits:save', (_e, p: EditProject) => saveEdit(p))
  ipcMain.handle('edits:delete', (_e, id: string) => deleteEdit(id))
  ipcMain.handle('edits:render', (_e, req: ProjectRender) => renderProject(req))
  ipcMain.handle('edits:words', (_e, ref: Ref, from: number, to: number) => wordsIn(ref, from, to))
  ipcMain.handle('edits:waveform', (_e, ref: Ref) => waveform(ref))
  ipcMain.handle('edits:extractSound', (_e, ref: Ref, from: number, to: number, speed: number, reverse: boolean) => extractSound(ref, from, to, speed, reverse))
  ipcMain.handle('edits:versions', (_e, id: string) => listVersions(id))
  ipcMain.handle('edits:version', (_e, id: string) => getVersion(id))
  ipcMain.handle('edits:saveVersion', (_e, p: EditProject, label: string) => saveVersion(p, label))
  ipcMain.handle('edits:sounds', () => Object.entries(SOUNDS).map(([id, x]) => ({ id, label: x.label })))
  ipcMain.handle('edits:sound', (_e, name: string) => sound(name))
  ipcMain.handle('edits:cover', (_e, file: string, t: number) => cover(file, t))
  ipcMain.handle('chat:send', (_e, req: SendRequest) => send(req, emit))
  ipcMain.handle('chat:regenerate', (_e, id: string, model: string, thinking: boolean, agent: boolean) => regenerate(id, model, thinking, agent, emit))
  ipcMain.handle('chat:stop', (_e, id: string) => void stopChat(id))
  ipcMain.handle('chat:runCall', (_e, messageId: string, callId: string) => runCall(messageId, callId))
  ipcMain.handle('chat:cancelCall', (_e, messageId: string, callId: string) => cancelCall(messageId, callId))

  ipcMain.handle('files:save', (_e, name: string, mime: string, bytes: Uint8Array, scope?: string) => saveUpload(name, mime, bytes, scope))
  ipcMain.handle('files:reveal', (_e, ref: Ref) => shell.showItemInFolder(pathOf(ref)))
  // Which of these files are gone (moved to the Trash, say), as kind/file.
  ipcMain.handle('files:missing', (_e, refs: Ref[]) => refs.filter((r) => !existsSync(pathOf(r))).map((r) => `${r.kind}/${r.file}`))
  ipcMain.handle('files:saveAs', async (_e, ref: Ref) => {
    if (!win) return
    const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath: join(app.getPath('downloads'), ref.file) })
    if (!canceled && filePath) await copyFile(pathOf(ref), filePath)
  })
  ipcMain.handle('files:openData', () => shell.openPath(dirs.root))

  ipcMain.handle('tasks:list', listTasks)
  ipcMain.handle('tasks:generate', (_e, req: GenerateRequest) => generate(req))
  ipcMain.handle('tasks:star', (_e, id: string, on: boolean) => starTask(id, on))
  ipcMain.handle('tasks:footage', (_e, name: string, bytes: Uint8Array) => addFootage(name, bytes))
  ipcMain.handle('create:enhance', (_e, prompt: string, kind: MediaKind, modelLabel: string) => enhancePrompt(prompt, kind, modelLabel))
  ipcMain.handle('audio:transcribe', (_e, recording: Ref) => transcribe(recording))
  // The microphone is only used while you hold dictation open; macOS asks once.
  ipcMain.handle('audio:micAccess', () => (process.platform === 'darwin' ? systemPreferences.askForMediaAccess('microphone') : true))
  const audioOnly = (types?: string[]) => !!types?.length && types.every((t) => t === 'audio')
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb, details) =>
    cb(permission === 'media' && audioOnly((details as { mediaTypes?: string[] }).mediaTypes)))
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'media')
  ipcMain.handle('tasks:remove', (_e, id: string) => removeTask(id))

  createWindow()
  // ⌥Space from anywhere: bring locco up with a fresh chat, or hide it again.
  // ponytail: fails quietly if another app (ChatGPT, Raycast) owns ⌥Space; make it a setting if that bites.
  globalShortcut.register('Alt+Space', () => {
    if (win?.isFocused()) return app.hide()
    if (!win) return createWindow()
    win.show()
    win.focus()
    win.webContents.send('quick')
  })
  startPoller(() => win?.webContents.send('tasks:changed'))
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow())
})

app.on('will-quit', () => globalShortcut.unregisterAll())
app.on('window-all-closed', () => process.platform !== 'darwin' && app.quit())
