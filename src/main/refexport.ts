// Exports the Reference Board as one PDF for Claude's web chat. Built locally: the board is laid out as an HTML page in a hidden
// window and printed with Electron's own PDF printing (no network, no key). Per category: its name, its note as real text, then its
// frames at full resolution grouped by source video in time order, each labelled with the filename and mm:ss. Claude reads at most
// 100 pages of a PDF, so a longer board is refused with advice instead of saved.
import { BrowserWindow, nativeImage } from 'electron'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { stamp } from '../shared/stamp'
import type { RefBoardView, RefCategory, RefFrame, RefVideo } from '../shared/types'
import { dirs } from './db'
import { saveExport, view } from './refboard'

export const MAX_PAGES = 100
const WARN_BYTES = 25 * 1024 * 1024 // Claude's chat takes files up to about 30 MB

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

// How big a video's frames are drawn on the page (A4, 190 mm of width inside the margins). A sequence of up to six frames stays on
// one page so its progression reads left to right: one to three frames are large (captions stay readable), four sit in a row of four,
// five or six in two rows of three. Longer ones flow over several pages, three to a row. Wide videos go one or two to a row.
export function sizing(n: number, aspect: number) {
  if (aspect >= 1) return n <= 1 ? { cols: 1, width: 180 } : { cols: 2, width: 92 }
  if (n <= 2) return { cols: Math.max(1, n), width: 88 }
  if (n === 3) return { cols: 3, width: 60 }
  if (n === 4) return { cols: 4, width: 43 }
  return { cols: 3, width: n <= 6 ? 54 : 60 }
}

type Group = { video: RefVideo; frames: RefFrame[]; aspect: number }
function groupsOf(cat: RefCategory, board: RefBoardView): Group[] {
  const mine = board.frames.filter((f) => cat.frameIds.includes(f.id)) // already by video, then second
  return board.videos.map((video) => {
    const frames = mine.filter((f) => f.videoId === video.id)
    const size = frames.length ? nativeImage.createFromPath(join(dirs.media, frames[0].file)).getSize() : { width: 9, height: 16 }
    return { video, frames, aspect: size.width / Math.max(1, size.height) }
  }).filter((g) => g.frames.length)
}

export function boardHtml(board: RefBoardView) {
  const intro = board.goal.trim() ? `<div class="goal"><div class="goal-label">Board goal</div><p>${esc(board.goal.trim())}</p></div>` : ''
  const sections = board.categories.map((cat, ci) => {
    const groups = groupsOf(cat, board)
    const body = groups.map((g) => {
      const { cols, width } = sizing(g.frames.length, g.aspect)
      const rows: RefFrame[][] = []
      for (let i = 0; i < g.frames.length; i += cols) rows.push(g.frames.slice(i, i + cols))
      return `<div class="group"><h2>${esc(g.video.file.name)} <span>· ${g.frames.length} frame${g.frames.length === 1 ? '' : 's'}, in time order</span></h2>${rows.map((row, ri) =>
        `<div class="row">${row.map((f, k) => {
          const n = ri * cols + k + 1
          return `<figure style="width:${width}mm"><img src="${pathToFileURL(join(dirs.media, f.file)).href}" alt="${esc(g.video.file.name)} at ${stamp(f.t)}">` +
            `<figcaption><b>${esc(g.video.file.name)} · ${stamp(f.t)}</b><br>${esc(cat.name)}<br>frame ${n} of ${g.frames.length}</figcaption></figure>`
        }).join('')}</div>`).join('')}</div>`
    }).join('')
    return `<section class="cat${ci ? ' next' : ''}"><h1>${esc(cat.name)}</h1><p class="note">${esc(cat.notes || '(no note)')}</p>${body || '<p class="note">(no frames)</p>'}</section>`
  })
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    @page { size: A4; margin: 10mm 10mm 14mm 10mm }
    * { box-sizing: border-box }
    body { margin: 0; font: 10.5pt/1.45 -apple-system, "Helvetica Neue", Arial, sans-serif; color: #111 }
    .next { break-before: page }
    .goal { margin: 0 0 7mm; padding: 4mm 5mm; border-left: 1.2mm solid #111; background: #f3f3f3; break-after: avoid }
    .goal-label { font-size: 9pt; letter-spacing: .06em; text-transform: uppercase; color: #555; margin-bottom: 1mm }
    .goal p { margin: 0; font-size: 12pt; white-space: pre-wrap }
    h1 { font-size: 22pt; margin: 0 0 3mm; break-after: avoid }
    .note { margin: 0 0 6mm; font-size: 12pt; white-space: pre-wrap; break-after: avoid }
    .group { margin-bottom: 4mm }
    h2 { font-size: 11pt; margin: 0 0 2mm; break-after: avoid } h2 span { font-weight: normal; color: #555 }
    .row { display: flex; gap: 5mm; margin-bottom: 4mm; break-inside: avoid; align-items: flex-start }
    figure { margin: 0; flex: none }
    img { display: block; width: 100%; height: auto; border: 0.2mm solid #ccc }
    figcaption { margin-top: 1mm; font-size: 9pt; line-height: 1.3; color: #333 }
  </style></head><body>${intro}${sections.join('')}</body></html>`
}

// Page count of a PDF made by Chromium: one /Type /Page object each.
export const pagesOf = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length

export async function exportBoard(boardId: string, path: string) {
  const board = view(boardId) // this board only: nothing from another board can reach the PDF
  if (!board.categories.length) throw new Error('Create at least one category first. The PDF is made of categories.')
  const dir = mkdtempSync(join(tmpdir(), 'locco-board-'))
  const win = new BrowserWindow({ show: false, width: 900, height: 1200, webPreferences: { sandbox: true, contextIsolation: true } })
  try {
    const file = join(dir, 'board.html')
    await writeFile(file, boardHtml(board))
    await win.loadFile(file)
    await win.webContents.executeJavaScript('Promise.all([...document.images].map((i) => i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r })))')
    const footer = '<div style="width:100%;font-size:8px;color:#666;padding:0 10mm;display:flex;justify-content:space-between;font-family:Helvetica,Arial,sans-serif"><span>Reference Board</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>'
    const pdf = await win.webContents.printToPDF({ pageSize: 'A4', printBackground: true, preferCSSPageSize: true, displayHeaderFooter: true, headerTemplate: '<span></span>', footerTemplate: footer })
    const pages = pagesOf(pdf)
    const frames = new Set(board.categories.flatMap((c) => c.frameIds)).size
    if (pages > MAX_PAGES) {
      const perPage = Math.max(1, Math.round((board.categories.reduce((n, c) => n + c.frameIds.length, 0)) / pages))
      throw new Error(`This board would be ${pages} pages, and Claude reads at most ${MAX_PAGES} pages of a PDF. Remove about ${Math.ceil((pages - MAX_PAGES) * perPage)} frames from the categories (a page holds roughly ${perPage}), or delete a category, then export again. Nothing was saved.`)
    }
    await writeFile(path, pdf)
    const bytes = statSync(path).size
    const result = { path, pages, bytes, goal: board.goal.trim(), categories: board.categories.length, frames, warning: bytes > WARN_BYTES ? `The file is ${(bytes / 1048576).toFixed(0)} MB. Claude’s chat takes files up to about 30 MB, so remove some frames if the upload is refused.` : undefined, at: Date.now() }
    saveExport(boardId, result) // kept with the board, so reopening it shows this path and the matching prompt
    return { boardId, name: board.name, ...result }
  } finally {
    if (!win.isDestroyed()) win.destroy()
    rmSync(dir, { recursive: true, force: true })
  }
}
