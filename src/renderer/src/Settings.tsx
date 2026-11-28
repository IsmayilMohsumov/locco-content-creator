import { Check, FolderOpen, X } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { CHAT_MODELS, chatModel, withBest } from '../../shared/models'
import { USD_PER_CREDIT } from '../../shared/prices'
import type { Settings, UsageRow } from '../../shared/types'
import { api, errMsg, fmtCredits } from './lib'
import { VoiceTools } from './Voices'

const input = 'h-10 rounded-xl border border-line bg-bg px-3 font-mono text-[13px] focus:border-fg'

export function SettingsDialog({ settings, onClose, onSaved }: { settings: Settings; onClose: () => void; onSaved: (s: Settings) => void }) {
  const [elevenKey, setElevenKey] = useState('')
  const [claudeKey, setClaudeKey] = useState('')
  const [about, setAbout] = useState(settings.about)
  const [model, setModel] = useState(settings.model)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')

  // Only what you changed is sent, so a blank or untouched field never erases anything that is already saved.
  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    setSaved('')
    const patch = { ...(claudeKey.trim() && { claudeKey }), ...(elevenKey.trim() && { elevenKey }), ...(about !== settings.about && { about }), ...(model !== settings.model && { model }) }
    if (!Object.keys(patch).length) return setSaved('Nothing to save: paste a key or change a setting first.')
    setBusy(true)
    try {
      const next = await api.saveSettings(patch)
      onSaved(next)
      const parts = [claudeKey.trim() && 'Claude key saved', elevenKey.trim() && 'ElevenLabs key saved', (about !== settings.about || model !== settings.model) && 'Preferences saved'].filter(Boolean)
      setSaved(`${parts.join(' · ')}.${claudeKey.trim() ? ' Claude is configured.' : ''}`)
      setClaudeKey('')
      setElevenKey('')
      setAbout(next.about)
      setModel(next.model)
    } catch (err) {
      setError(errMsg(err))
    } finally {
      setBusy(false)
    }
  }

  const link = (href: string, text: string) => (
    <a href={href} target="_blank" rel="noreferrer" className="underline underline-offset-2">
      {text}
    </a>
  )
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm" onMouseDown={onClose}>
      {/* noValidate: nothing in here may silently block Save; the footer stays in view however small the window is. */}
      <form
        noValidate
        onSubmit={submit}
        onMouseDown={(e) => e.stopPropagation()}
        className="flex max-h-full w-full max-w-[520px] flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl"
      >
        <div className="flex shrink-0 items-center justify-between gap-4 px-6 pt-5 pb-3">
          <h2 className="text-lg font-semibold">Settings</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-muted hover:bg-raised hover:text-fg">
            <X size={18} />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 py-3">
          <label className="flex flex-col gap-2">
            <span className="font-medium">Claude API key</span>
            <input
              id="claude-key"
              type="password"
              autoComplete="off"
              value={claudeKey}
              onChange={(e) => setClaudeKey(e.target.value)}
              placeholder={settings.hasClaude ? 'Paste a new key to replace it' : 'Paste your Anthropic key'}
              className={input}
            />
            <span className="text-xs text-muted">
              {settings.hasClaude && (
                <span id="claude-status" className="mr-1 inline-flex items-center gap-1 font-medium text-fg">
                  <Check size={12} /> Configured. Saved, encrypted on this Mac.
                </span>
              )}
              Skill drafting uses the direct Anthropic API and requires this key; it also runs the Claude chat models. Billed to your Anthropic account. Make one at{' '}
              {link('https://platform.claude.com/settings/keys', 'platform.claude.com › API keys')}.
              {settings.hasClaude && (
                <button type="button" className="ml-1 underline underline-offset-2" onClick={async () => onSaved(await api.saveSettings({ claudeKey: null }))}>
                  Remove it
                </button>
              )}
            </span>
          </label>

          <label className="flex flex-col gap-2">
            <span className="font-medium">
              ElevenLabs API key <span className="font-normal text-muted">· optional</span>
            </span>
            <input
              id="eleven-key"
              type="password"
              autoComplete="off"
              value={elevenKey}
              onChange={(e) => setElevenKey(e.target.value)}
              placeholder={settings.hasEleven ? 'Paste a new key to replace it' : 'Paste your ElevenLabs key'}
              className={input}
            />
            <span className="text-xs text-muted">
              {settings.hasEleven && (
                <span id="eleven-status" className="mr-1 inline-flex items-center gap-1 font-medium text-fg">
                  <Check size={12} /> Configured. Saved, encrypted on this Mac.
                </span>
              )}
              For voice generation (also sound effects, music and voice isolation), billed to your ElevenLabs plan. You can add it later. Make one at{' '}
              {link('https://elevenlabs.io/app/settings/api-keys', 'elevenlabs.io › API keys')}.
            </span>
            {settings.hasEleven && (
              <span className="flex items-center gap-2 text-xs text-muted">
                {settings.elevenVoices} voices loaded. Added one on elevenlabs.io? Refresh, or use any voice by its ID:
                <VoiceTools onChange={() => {}} />
              </span>
            )}
          </label>

          <details className="group rounded-xl border border-line px-4 py-3" id="advanced">
            <summary className="cursor-pointer font-medium select-none">Advanced</summary>
            <div className="mt-4 flex flex-col gap-5">
              <label className="flex flex-col gap-2">
                <span className="font-medium">About you</span>
                <textarea
                  id="about"
                  rows={4}
                  value={about}
                  onChange={(e) => setAbout(e.target.value)}
                  placeholder="What locco should always know: your name, work, how you like answers."
                  className="resize-none rounded-xl border border-line bg-bg px-3 py-2.5 leading-relaxed focus:border-fg"
                />
              </label>
              <label className="flex flex-col gap-2">
                <span className="font-medium">Default chat model</span>
                <select id="default-model" value={model} onChange={(e) => setModel(e.target.value)} className="h-10 rounded-xl border border-line bg-bg px-3">
                  {CHAT_MODELS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {withBest(m.label, m.id)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </details>
        </div>

        <div className="flex shrink-0 flex-col gap-2 border-t border-line px-6 py-4">
          {error && <p className="rounded-xl bg-raised px-3 py-2 text-danger">{error}</p>}
          {saved && !error && (
            <p id="settings-saved" className="flex items-center gap-1.5 rounded-xl bg-raised px-3 py-2 font-medium">
              <Check size={14} className="shrink-0" /> {saved}
            </p>
          )}
          <div className="flex items-center justify-between gap-3">
            <button type="button" onClick={() => api.openData()} className="inline-flex items-center gap-2 rounded-lg px-2 py-1.5 text-muted hover:bg-raised hover:text-fg">
              <FolderOpen size={15} /> Open data folder
            </button>
            <div className="flex gap-2">
              <button type="button" onClick={onClose} className="h-9 rounded-full px-4 hover:bg-raised">
                {saved && !error ? 'Close' : 'Cancel'}
              </button>
              <button id="settings-save" type="submit" disabled={busy} className="h-9 rounded-full bg-inverse px-5 font-medium text-on-inverse disabled:opacity-50">
                {busy ? 'Checking…' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      </form>
    </div>
  )
}

const usd = (credits: number) => `$${(credits * USD_PER_CREDIT).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

// Spending over the last 30 days: chat replies, generations and the small extras (prompt improvements, chat summaries).
export function UsageDialog({ credits, lowBalance, onLowBalance, onClose }: {
  credits: number | null
  lowBalance: number
  onLowBalance: (n: number) => void
  onClose: () => void
}) {
  const [rows, setRows] = useState<UsageRow[] | null>(null)
  useEffect(() => void api.usage().then(setRows), [])
  const { days, totals, models } = useMemo(() => {
    const byDay = new Map<string, number>()
    const byModel = new Map<string, number>()
    for (const r of rows ?? []) {
      byDay.set(r.day, (byDay.get(r.day) ?? 0) + r.credits)
      const name = r.source === 'media' ? r.model : chatModel(r.model).id === r.model ? chatModel(r.model).label : r.model
      const label = r.source === 'extra' ? `${name} (prompt help, summaries)` : name
      byModel.set(label, (byModel.get(label) ?? 0) + r.credits)
    }
    const days = Array.from({ length: 30 }, (_, i) => {
      const d = new Date()
      d.setDate(d.getDate() - 29 + i)
      return { key: dayKey(d), label: d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }), credits: byDay.get(dayKey(d)) ?? 0 }
    })
    const sum = (n: number) => days.slice(-n).reduce((a, d) => a + d.credits, 0)
    return {
      days,
      totals: [['Today', sum(1)], ['Last 7 days', sum(7)], ['Last 30 days', sum(30)]] as const,
      models: [...byModel].sort((a, b) => b[1] - a[1]).slice(0, 8),
    }
  }, [rows])
  const peak = Math.max(...days.map((d) => d.credits), 1)

  return (
    <Dialog title="Spending" onClose={onClose}>
      <div className="grid grid-cols-3 gap-3">
        {totals.map(([label, c]) => (
          <div key={label} className="rounded-xl bg-raised px-3 py-2.5">
            <div className="text-xs text-muted">{label}</div>
            <div className="text-lg font-semibold tabular-nums">{usd(c)}</div>
            <div className="text-xs text-faint tabular-nums">{fmtCredits(Math.round(c))} credits</div>
          </div>
        ))}
      </div>
      <div className="flex h-28 items-end gap-[3px]" aria-label="Credits spent per day, last 30 days">
        {days.map((d) => (
          <div key={d.key} title={`${d.label}: ${usd(d.credits)} · ${fmtCredits(Math.round(d.credits))} credits`} className="flex h-full flex-1 items-end">
            <div
              className="w-full rounded-sm bg-muted hover:bg-fg"
              style={{ height: d.credits ? `${Math.max(4, (d.credits / peak) * 100)}%` : '2px', opacity: d.credits ? 1 : 0.3 }}
            />
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-1">
        <span className="font-medium">By model, last 30 days</span>
        {models.map(([name, c]) => (
          <div key={name} className="flex items-center justify-between gap-3 text-[13px]">
            <span className="truncate">{name}</span>
            <span className="shrink-0 text-muted tabular-nums">{usd(c)}</span>
          </div>
        ))}
        {rows && !models.length && <p className="text-[13px] text-muted">Nothing spent in the last 30 days.</p>}
      </div>
      <label className="flex items-center justify-between gap-3 border-t border-line pt-4 text-[13px]">
        <span>
          Warn me when the balance drops below{credits !== null && <span className="text-muted"> (now {fmtCredits(credits)})</span>}
        </span>
        <span className="flex items-center gap-2">
          <input
            id="low-balance"
            type="number"
            min="0"
            step="50"
            value={lowBalance}
            onChange={(e) => onLowBalance(Math.max(0, Number(e.target.value) || 0))}
            className="h-8 w-24 rounded-lg border border-line bg-bg px-2 tabular-nums focus:border-fg"
          />
          credits
        </span>
      </label>
      <a href="https://kie.ai/billing" target="_blank" rel="noreferrer" className="text-[13px] underline underline-offset-2">
        Top up on kie.ai
      </a>
    </Dialog>
  )
}

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    addEventListener('keydown', h)
    return () => removeEventListener('keydown', h)
  }, [onClose])
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6 backdrop-blur-sm" onMouseDown={onClose}>
      <div
        onMouseDown={(e) => e.stopPropagation()}
        className="flex max-h-full w-full max-w-[520px] flex-col gap-5 overflow-y-auto rounded-2xl border border-line bg-surface p-6 shadow-2xl"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-muted hover:bg-raised hover:text-fg">
            <X size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}
