import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ApiErrorInfo, SamplingParams, ServerConfig, Settings, Theme } from '../types'
import { ApiError, describeError, saveBaseUrl, testConnection, type ModelInfo } from '../lib/api'
import { DEFAULT_SETTINGS } from '../lib/store'
import { formatInt } from '../lib/util'
import { AlertIcon, CheckIcon, XIcon } from './icons'

interface Props {
  settings: Settings
  onChange: (s: Settings) => void
  server: ServerConfig | null
  onServerChange: (s: ServerConfig) => void
  /** Called after any connection test so the sidebar status stays in sync. */
  onTested: (result: { ok: true; model: string } | { ok: false; message: string }) => void
  onClose: () => void
}

type TestState =
  | { status: 'idle' }
  | { status: 'running' }
  | { status: 'ok'; models: ModelInfo[]; latencyMs: number }
  | { status: 'error'; error: ApiErrorInfo }

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h3 className="text-xs font-semibold tracking-wide text-faint uppercase">{title}</h3>
      {children}
    </section>
  )
}

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm text-muted">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-faint">{hint}</span>}
    </label>
  )
}

const inputCls =
  'w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-accent/70 placeholder:text-faint'

function NumberInput({
  value,
  onChange,
  min,
  max,
  step,
}: {
  value: number
  onChange: (n: number) => void
  min: number
  max: number
  step: number
}) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  return (
    <input
      type="number"
      inputMode="decimal"
      min={min}
      max={max}
      step={step}
      value={text}
      onChange={(e) => {
        setText(e.target.value)
        const n = Number(e.target.value)
        if (e.target.value !== '' && Number.isFinite(n) && n >= min && n <= max) onChange(n)
      }}
      onBlur={() => setText(String(value))}
      className={`${inputCls} tabular-nums`}
    />
  )
}

function SamplingRow({ label, value, onChange }: { label: string; value: SamplingParams; onChange: (v: SamplingParams) => void }) {
  return (
    <div className="grid grid-cols-[1fr_6.5rem_6.5rem] items-end gap-3">
      <div className="pb-2 text-sm text-muted">{label}</div>
      <Field label="temperature">
        <NumberInput value={value.temperature} min={0} max={2} step={0.05} onChange={(t) => onChange({ ...value, temperature: t })} />
      </Field>
      <Field label="top_p">
        <NumberInput value={value.topP} min={0.01} max={1} step={0.01} onChange={(p) => onChange({ ...value, topP: p })} />
      </Field>
    </div>
  )
}

export function SettingsDialog({ settings, onChange, server, onServerChange, onTested, onClose }: Props) {
  const [baseUrl, setBaseUrl] = useState(server?.baseUrl ?? '')
  const [saveState, setSaveState] = useState<{ status: 'idle' | 'saving' | 'saved' } | { status: 'error'; message: string }>({
    status: 'idle',
  })
  const [test, setTest] = useState<TestState>({ status: 'idle' })
  const dialogRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (server && !baseUrl) setBaseUrl(server.baseUrl)
  }, [server])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const runTest = async () => {
    setTest({ status: 'running' })
    try {
      const r = await testConnection()
      setTest({ status: 'ok', ...r })
      onTested({ ok: true, model: r.models[0]?.id ?? '' })
    } catch (e) {
      const error = e instanceof ApiError ? e.toInfo() : { kind: 'upstream' as const, status: 0, message: String(e) }
      setTest({ status: 'error', error })
      onTested({ ok: false, message: error.message })
    }
  }

  const save = async () => {
    setSaveState({ status: 'saving' })
    try {
      const cfg = await saveBaseUrl(baseUrl)
      onServerChange(cfg)
      setBaseUrl(cfg.baseUrl)
      setSaveState({ status: 'saved' })
      await runTest()
    } catch (e) {
      setSaveState({ status: 'error', message: (e as Error).message })
    }
  }

  const dirty = server ? baseUrl.trim() !== server.baseUrl : Boolean(baseUrl.trim())
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => onChange({ ...settings, [k]: v })

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/55 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-line bg-bg shadow-2xl"
      >
        <header className="flex items-center border-b border-line px-5 py-3.5">
          <h2 id="settings-title" className="font-semibold">
            Settings
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="ml-auto rounded-md p-1.5 text-faint hover:bg-surface hover:text-fg">
            <XIcon />
          </button>
        </header>

        <div className="space-y-7 overflow-y-auto px-5 py-5">
          <Section title="Connection">
            {server?.managed ? (
              <p className="text-sm text-muted">
                The model server is managed by your administrator{server.baseUrl ? <> (<code className="font-mono text-[13px]">{server.baseUrl}</code>)</> : null}.
                Its address and key stay on the server.
              </p>
            ) : (
              <>
            <Field
              label="Base URL"
              hint={
                <>
                  Saved to <code className="font-mono">.env</code> as QWEN_BASE_URL. Quick-tunnel URLs change when the tunnel restarts.
                  A URL without a path gets <code className="font-mono">/v1</code> added.
                </>
              }
            >
              <div className="flex gap-2">
                <input
                  value={baseUrl}
                  onChange={(e) => {
                    setBaseUrl(e.target.value)
                    setSaveState({ status: 'idle' })
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && dirty) save()
                  }}
                  placeholder="https://xxxx.trycloudflare.com/v1"
                  spellCheck={false}
                  className={`${inputCls} font-mono text-[13px]`}
                />
                <button
                  type="button"
                  onClick={save}
                  disabled={!dirty || saveState.status === 'saving'}
                  className="shrink-0 rounded-lg bg-accent-strong px-4 text-sm font-medium text-accent-fg hover:bg-accent disabled:bg-surface-2 disabled:text-faint"
                >
                  {saveState.status === 'saving' ? 'Saving…' : 'Save'}
                </button>
              </div>
            </Field>
            {saveState.status === 'error' && <p className="text-sm text-danger">{saveState.message}</p>}
            {saveState.status === 'saved' && <p className="text-sm text-success">Saved to .env.</p>}

            <div className="flex items-center gap-3 text-sm">
              <span className="text-muted">API key:</span>
              {server?.hasKey ? (
                <span className="flex items-center gap-1 text-success">
                  <CheckIcon width={14} height={14} /> set in .env (kept on the local proxy)
                </span>
              ) : (
                <span className="text-danger">missing. Add QWEN_API_KEY to .env.</span>
              )}
            </div>

              </>
            )}

            <div className="rounded-xl border border-line bg-surface/60 p-3">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={runTest}
                  disabled={test.status === 'running'}
                  className="rounded-lg border border-line bg-surface-2 px-3 py-1.5 text-sm hover:bg-surface-3 disabled:opacity-60"
                >
                  {test.status === 'running' ? 'Testing…' : 'Test connection'}
                </button>
                <span className="text-xs text-faint">GET /v1/models</span>
              </div>
              {test.status === 'ok' && (
                <div className="mt-3 text-sm">
                  <div className="flex items-center gap-1.5 text-success">
                    <CheckIcon width={14} height={14} /> Connected in {test.latencyMs} ms
                  </div>
                  <ul className="mt-1.5 space-y-0.5 text-muted">
                    {test.models.map((m) => (
                      <li key={m.id} className="font-mono text-xs">
                        {m.id}
                        {m.max_model_len ? <span className="text-faint"> · context {formatInt(m.max_model_len)}</span> : null}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {test.status === 'error' && (
                <div className="mt-3 text-sm">
                  <div className="flex items-center gap-1.5 font-medium text-danger">
                    <AlertIcon width={14} height={14} /> {describeError(test.error).title}
                  </div>
                  <div className="mt-1 text-fg/90">{test.error.message}</div>
                  {test.error.detail && <div className="mt-1 font-mono text-xs break-all text-muted">{test.error.detail}</div>}
                  {describeError(test.error).hint && <div className="mt-1.5 text-muted">{describeError(test.error).hint}</div>}
                </div>
              )}
            </div>
          </Section>

          <Section title="Generation">
            <label className="flex items-center justify-between gap-4">
              <span>
                <span className="block text-sm">Thinking on by default</span>
                <span className="block text-xs text-faint">You can still toggle it per message in the composer.</span>
              </span>
              <input
                type="checkbox"
                checked={settings.thinkingDefault}
                onChange={(e) => set('thinkingDefault', e.target.checked)}
                className="size-4 accent-[var(--accent)]"
              />
            </label>
            <label className="flex items-center justify-between gap-4">
              <span>
                <span className="block text-sm">Web search on by default</span>
                <span className="block text-xs text-faint">
                  {server?.search?.available ? (
                    <>Search engine: SearXNG running at {server.search.url}</>
                  ) : (
                    <span className="text-warning">
                      Search engine not running. Run <code className="font-mono">npm run search:setup</code>, then restart{' '}
                      <code className="font-mono">npm run dev</code>.
                    </span>
                  )}
                </span>
              </span>
              <input
                type="checkbox"
                checked={settings.webSearchDefault}
                onChange={(e) => set('webSearchDefault', e.target.checked)}
                className="size-4 accent-[var(--accent)]"
              />
            </label>
            <label className="flex items-center justify-between gap-4">
              <span>
                <span className="block text-sm">Python on by default</span>
                <span className="block text-xs text-faint">
                  Lets the model run Python in your browser (Pyodide). The first run downloads ~15 MB.
                </span>
              </span>
              <input
                type="checkbox"
                checked={settings.pythonDefault}
                onChange={(e) => set('pythonDefault', e.target.checked)}
                className="size-4 accent-[var(--accent)]"
              />
            </label>
            <SamplingRow label="Thinking on" value={settings.thinkingOn} onChange={(v) => set('thinkingOn', v)} />
            <SamplingRow label="Thinking off" value={settings.thinkingOff} onChange={(v) => set('thinkingOff', v)} />
            <div className="grid grid-cols-[1fr_13.5rem] items-end gap-3">
              <div className="pb-2 text-sm text-muted">Max tokens per answer</div>
              <Field label="max_tokens">
                <NumberInput value={settings.maxTokens} min={1} max={131072} step={256} onChange={(n) => set('maxTokens', Math.round(n))} />
              </Field>
            </div>
            <p className="text-xs text-faint">
              Thinking tokens count toward max_tokens. Context window: 131,072 tokens (prompt + answer).
            </p>
            <button
              type="button"
              onClick={() =>
                onChange({
                  ...settings,
                  thinkingOn: DEFAULT_SETTINGS.thinkingOn,
                  thinkingOff: DEFAULT_SETTINGS.thinkingOff,
                  maxTokens: DEFAULT_SETTINGS.maxTokens,
                })
              }
              className="text-xs text-accent hover:underline"
            >
              Reset to recommended values
            </button>
          </Section>

          <Section title="New chats">
            <Field label="Default system prompt" hint="Used for new chats. Each chat's own prompt can be edited from its header.">
              <textarea
                value={settings.defaultSystemPrompt}
                onChange={(e) => set('defaultSystemPrompt', e.target.value)}
                rows={3}
                placeholder="You are a helpful assistant."
                className={`${inputCls} resize-y`}
              />
            </Field>
          </Section>

          <Section title="Appearance">
            <div className="flex gap-1 rounded-lg bg-surface p-1 text-sm">
              {(['dark', 'light', 'system'] as Theme[]).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => set('theme', t)}
                  className={`flex-1 rounded-md py-1.5 capitalize ${settings.theme === t ? 'bg-surface-3 text-fg' : 'text-muted hover:text-fg'}`}
                >
                  {t}
                </button>
              ))}
            </div>
          </Section>
        </div>
      </div>
    </div>
  )
}
