import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { UsageRow } from '../shared/types'

// Everything locco keeps lives in ~/Library/Application Support/locco: locco.db, media/ (results), uploads/ (your attachments).
export const dirs = { root: '', media: '', uploads: '', boards: '' }
export let db: DatabaseSync

export function openDb(root: string) {
  Object.assign(dirs, { root, media: join(root, 'media'), uploads: join(root, 'uploads'), boards: join(root, 'Reference Boards') })
  mkdirSync(dirs.media, { recursive: true })
  mkdirSync(dirs.uploads, { recursive: true })
  db = new DatabaseSync(join(root, 'locco.db'))
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT);
    CREATE TABLE IF NOT EXISTS chats (id TEXT PRIMARY KEY, title TEXT, model TEXT, updated_at INTEGER);
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY, chat_id TEXT REFERENCES chats(id) ON DELETE CASCADE, role TEXT, text TEXT, thinking TEXT,
      attachments TEXT, model TEXT, credits REAL, error TEXT, created_at INTEGER);
    CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat_id, created_at);
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY, model_id TEXT, variant TEXT, label TEXT, prompt TEXT, input TEXT, state TEXT, files TEXT,
      credits REAL, error TEXT, created_at INTEGER, completed_at INTEGER);
    CREATE TABLE IF NOT EXISTS uploads (file TEXT PRIMARY KEY, url TEXT, uploaded_at INTEGER);
    -- Which chat an attachment was added in (uploads are stored once by content, so a file can belong to several chats).
    -- A project's skills: board, categories, videos, draft and saved rules live in data (JSON), like series and edits.
    -- A Reel's montage plan (brief, chosen skill, scenes) and a project's reusable visual elements; data is JSON.
    CREATE TABLE IF NOT EXISTS reel_montages (chat_id TEXT PRIMARY KEY, project_id TEXT, data TEXT, updated_at INTEGER);
    CREATE TABLE IF NOT EXISTS ref_boards (id TEXT PRIMARY KEY, name TEXT, goal TEXT, last_export TEXT, created_at INTEGER, updated_at INTEGER);
    CREATE TABLE IF NOT EXISTS ref_videos (id TEXT PRIMARY KEY, data TEXT, added_at INTEGER);
    CREATE TABLE IF NOT EXISTS ref_frames (id TEXT PRIMARY KEY, video_id TEXT, t INTEGER, file TEXT, added_at INTEGER, UNIQUE (video_id, t));
    CREATE TABLE IF NOT EXISTS ref_categories (id TEXT PRIMARY KEY, name TEXT, notes TEXT, created_at INTEGER);
    CREATE TABLE IF NOT EXISTS ref_category_frames (category_id TEXT, frame_id TEXT, PRIMARY KEY (category_id, frame_id));
    CREATE TABLE IF NOT EXISTS reel_scripts (chat_id TEXT PRIMARY KEY, key TEXT, data TEXT, updated_at INTEGER);
    CREATE TABLE IF NOT EXISTS reel_previews (chat_id TEXT PRIMARY KEY, data TEXT, updated_at INTEGER);
    CREATE TABLE IF NOT EXISTS reel_ai_calls (id TEXT PRIMARY KEY, chat_id TEXT, step TEXT, model TEXT, input_tokens INTEGER, output_tokens INTEGER, cache_read INTEGER, cache_write INTEGER, at INTEGER);
    CREATE TABLE IF NOT EXISTS visual_elements (id TEXT PRIMARY KEY, project_id TEXT, data TEXT, updated_at INTEGER);
    CREATE INDEX IF NOT EXISTS visual_elements_project ON visual_elements(project_id);
    CREATE TABLE IF NOT EXISTS skills (id TEXT PRIMARY KEY, project_id TEXT, data TEXT, updated_at INTEGER);
    CREATE INDEX IF NOT EXISTS skills_project ON skills(project_id);
    CREATE TABLE IF NOT EXISTS upload_scopes (file TEXT, scope TEXT, PRIMARY KEY (file, scope));
    CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT, instructions TEXT, files TEXT, created_at INTEGER);
    CREATE TABLE IF NOT EXISTS spend (at INTEGER, model TEXT, credits REAL);
    CREATE TABLE IF NOT EXISTS series (id TEXT PRIMARY KEY, data TEXT, updated_at INTEGER);
    CREATE TABLE IF NOT EXISTS characters (id TEXT PRIMARY KEY, data TEXT, updated_at INTEGER);
    CREATE TABLE IF NOT EXISTS edits (id TEXT PRIMARY KEY, data TEXT, updated_at INTEGER);
    CREATE TABLE IF NOT EXISTS edit_versions (id TEXT PRIMARY KEY, edit_id TEXT, at INTEGER, label TEXT, data TEXT);
  `)
  // Columns added after the first release.
  const addColumn = (table: string, col: string, type: string) => {
    const cols = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name)
    if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`)
  }
  addColumn('messages', 'calls', 'TEXT')
  addColumn('messages', 'agent', 'TEXT')
  addColumn('tasks', 'meta', 'TEXT')
  addColumn('tasks', 'starred', 'INTEGER')
  addColumn('tasks', 'project_id', 'TEXT')
  addColumn('chats', 'pinned', 'INTEGER')
  addColumn('chats', 'project_id', 'TEXT')
  addColumn('chats', 'summary', 'TEXT')
  addColumn('chats', 'kind', 'TEXT') // 'reel' for a Reel's chat
  addColumn('chats', 'summary_upto', 'INTEGER')
  addColumn('series', 'deleted_at', 'INTEGER')
  // Reference Boards: videos and categories belong to a board (a frame belongs to its video's board). Everything saved before boards
  // existed moves into one board, "My Reference Board", with its goal. Safe to run again: the board is created once (fixed id) and only
  // rows with no board yet are assigned to it.
  addColumn('ref_boards', 'folder', 'TEXT') // the board's folder inside Reference Boards, fixed when it is first made (a rename never moves it)
  addColumn('ref_boards', 'video_prompt', 'TEXT') // the idea, skill name and prompt for the board's first video
  addColumn('ref_boards', 'map_preview', 'TEXT') // the board's map preview: idea, validated plan and latest successful video
  addColumn('ref_videos', 'board_id', 'TEXT')
  addColumn('ref_categories', 'board_id', 'TEXT')
  {
    const loose = (db.prepare('SELECT (SELECT count(*) FROM ref_videos WHERE board_id IS NULL) + (SELECT count(*) FROM ref_categories WHERE board_id IS NULL) AS n').get() as { n: number }).n
    const oldGoal = getSetting('refBoardGoal') ?? ''
    if (loose > 0 || (oldGoal && !db.prepare("SELECT 1 FROM ref_boards WHERE id = 'legacy-board'").get())) {
      const now = Date.now()
      db.prepare("INSERT OR IGNORE INTO ref_boards (id, name, goal, created_at, updated_at) VALUES ('legacy-board', 'My Reference Board', ?, ?, ?)").run(oldGoal, now, now)
      db.exec("UPDATE ref_videos SET board_id = 'legacy-board' WHERE board_id IS NULL; UPDATE ref_categories SET board_id = 'legacy-board' WHERE board_id IS NULL")
    }
  }
  // Reference Board frames were stored by whole second; they are milliseconds now (so a frame can be between seconds). Done once.
  if (!getSetting('refFramesMs')) {
    db.exec('UPDATE ref_frames SET t = t * 1000')
    setSetting('refFramesMs', '1')
  }
}

export const getSetting = (k: string) => (db.prepare('SELECT v FROM settings WHERE k = ?').get(k) as { v: string } | undefined)?.v
export const setSetting = (k: string, v: string) => db.prepare('INSERT OR REPLACE INTO settings (k, v) VALUES (?, ?)').run(k, v)

// Credits used outside chat replies and generations (prompt improvements, chat summaries).
export const spend = (model: string, credits: number) => credits > 0 && db.prepare('INSERT INTO spend VALUES (?, ?, ?)').run(Date.now(), model, credits)

export function usage(days = 30): UsageRow[] {
  const since = Date.now() - days * 86_400_000
  const day = (col: string) => `date(${col} / 1000, 'unixepoch', 'localtime')`
  return db.prepare(`
    SELECT ${day('created_at')} AS day, 'chat' AS source, model, SUM(credits) AS credits FROM messages WHERE credits > 0 AND created_at >= ? GROUP BY 1, 3
    UNION ALL SELECT ${day('created_at')}, 'media', label, SUM(credits) FROM tasks WHERE credits > 0 AND created_at >= ? GROUP BY 1, 3
    UNION ALL SELECT ${day('at')}, 'extra', model, SUM(credits) FROM spend WHERE at >= ? GROUP BY 1, 3`).all(since, since, since) as UsageRow[]
}

// A Reel's silent preview goes with the Reel: its saved scene script, its video file and its record of Anthropic calls.
export function dropPreview(chatId: string) {
  const row = db.prepare('SELECT data FROM reel_previews WHERE chat_id = ?').get(chatId) as { data: string } | undefined
  const file = row ? (JSON.parse(row.data) as { file?: string }).file : undefined
  if (file) rmSync(join(dirs.media, basename(file)), { force: true })
  for (const t of ['reel_scripts', 'reel_previews', 'reel_ai_calls']) db.prepare(`DELETE FROM ${t} WHERE chat_id = ?`).run(chatId)
}
