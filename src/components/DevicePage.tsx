// /device: approve a CLI sign-in (`qt-code login`). The CLI shows a code like BCDF-GHJK and opens this page.

import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { api } from '../lib/auth'
import { Card, ErrorText, Field, inputCls, primaryBtn } from './AuthPages'

interface DeviceInfo {
  userCode: string
  clientName: string
  hostname: string
  ip: string
  createdAt: number
}

const secondaryBtn = 'w-full rounded-lg border border-line px-4 py-2 text-sm font-medium text-muted hover:bg-surface-2 disabled:text-faint'

export function DevicePage() {
  const initial = new URLSearchParams(window.location.search).get('code') ?? ''
  const [code, setCode] = useState(initial)
  const [info, setInfo] = useState<DeviceInfo | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<'approved' | 'denied' | null>(null)

  const check = async (c: string) => {
    setBusy(true)
    setError(null)
    try {
      setInfo(await api<DeviceInfo>(`/api/device/${encodeURIComponent(c.trim())}`))
    } catch (err) {
      setError((err as Error).message)
    }
    setBusy(false)
  }

  useEffect(() => {
    if (initial) void check(initial)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const decide = async (action: 'approve' | 'deny') => {
    if (!info) return
    setBusy(true)
    setError(null)
    try {
      await api(`/api/device/${encodeURIComponent(info.userCode)}/${action}`, { body: {} })
      setResult(action === 'approve' ? 'approved' : 'denied')
    } catch (err) {
      setError((err as Error).message)
    }
    setBusy(false)
  }

  if (result === 'approved') {
    return (
      <Card title="Signed in" subtitle={`${info?.clientName} on ${info?.hostname} is signed in. You can close this tab and go back to your terminal.`}>
        <p className="text-sm text-muted">
          It uses a new personal API key, which you can revoke any time under <span className="text-fg">Account → API keys</span>.
        </p>
      </Card>
    )
  }
  if (result === 'denied') {
    return (
      <Card title="Sign-in denied" subtitle="Nothing was signed in. If you didn't start this, you can ignore it.">
        <a href="/" className="text-sm text-accent hover:underline">
          Go to chat
        </a>
      </Card>
    )
  }

  if (info) {
    const mins = Math.max(0, Math.round((Date.now() - info.createdAt) / 60000))
    return (
      <Card title="Sign in a device?" subtitle="Only approve this if you just ran the login command yourself.">
        <dl className="mb-5 space-y-2 rounded-lg border border-line bg-surface p-3 text-sm">
          <Row label="Code" value={<span className="font-mono tracking-wider">{info.userCode}</span>} />
          <Row label="App" value={info.clientName} />
          <Row label="Computer" value={info.hostname} />
          <Row label="From" value={info.ip === 'local' ? 'this server' : info.ip} />
          <Row label="Started" value={mins === 0 ? 'just now' : `${mins} min ago`} />
        </dl>
        <div className="space-y-2">
          <ErrorText text={error} />
          <button className={primaryBtn} disabled={busy} onClick={() => decide('approve')}>
            {busy ? 'Working…' : 'Approve'}
          </button>
          <button className={secondaryBtn} disabled={busy} onClick={() => decide('deny')}>
            Deny
          </button>
        </div>
      </Card>
    )
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void check(code)
  }
  return (
    <Card title="Sign in a device" subtitle="Enter the code shown in your terminal.">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Code">
          <input
            className={`${inputCls} font-mono tracking-widest uppercase`}
            placeholder="BCDF-GHJK"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            required
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </Field>
        <ErrorText text={error} />
        <button className={primaryBtn} disabled={busy}>
          {busy ? 'Checking…' : 'Continue'}
        </button>
      </form>
    </Card>
  )
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-faint">{label}</dt>
      <dd className="truncate text-right">{value}</dd>
    </div>
  )
}
