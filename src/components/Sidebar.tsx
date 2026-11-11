import { useMemo, useState } from 'react'
import type { Conversation, CurrentUser } from '../types'
import { groupByDate } from '../lib/util'
import { CheckIcon, PencilIcon, PlusIcon, SearchIcon, SettingsIcon, TerminalIcon, TrashIcon, XIcon } from './icons'

export type ConnectionState = { status: 'checking' } | { status: 'ok'; model: string } | { status: 'error'; message: string }

interface Props {
  conversations: Conversation[]
  activeId: string | null
  streamingIds: Set<string>
  connection: ConnectionState
  onSelect: (id: string) => void
  onNew: () => void
  onRename: (id: string, title: string) => void
  onDelete: (id: string) => void
  onOpenSettings: () => void
  user: CurrentUser
  onOpenAccount: () => void
  /** Chats found in this browser's old local storage, offered for import. */
  importCount: number
  onImport: () => void
  /** Changes not yet saved to the server. */
  unsaved: boolean
}

function matches(c: Conversation, q: string) {
  if (c.title.toLowerCase().includes(q)) return true
  return c.messages.some((m) => m.content.toLowerCase().includes(q) || m.attachments?.some((a) => a.name.toLowerCase().includes(q)))
}

function Item({
  c,
  active,
  streaming,
  onSelect,
  onRename,
  onDelete,
}: {
  c: Conversation
  active: boolean
  streaming: boolean
  onSelect: () => void
  onRename: (title: string) => void
  onDelete: () => void
}) {
  const [mode, setMode] = useState<'view' | 'rename' | 'confirm'>('view')
  const [draft, setDraft] = useState(c.title)

  if (mode === 'rename') {
    const commit = () => {
      if (draft.trim()) onRename(draft.trim())
      setMode('view')
    }
    return (
      <div className="flex items-center gap-1 rounded-lg bg-surface-2 px-2 py-1.5">
        <input
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onFocus={(e) => e.target.select()}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit()
            if (e.key === 'Escape') {
              e.stopPropagation()
              setMode('view')
            }
          }}
          className="min-w-0 flex-1 bg-transparent text-sm outline-none"
        />
      </div>
    )
  }

  return (
    <div
      className={`group relative flex items-center rounded-lg text-sm ${
        active ? 'bg-surface-2 text-fg' : 'text-muted hover:bg-surface hover:text-fg'
      }`}
    >
      <button type="button" onClick={onSelect} className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-2 text-left" title={c.title}>
        {streaming && <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-accent" />}
        <span className="truncate">{c.title}</span>
      </button>
      {mode === 'confirm' ? (
        <div className="flex shrink-0 items-center gap-0.5 pr-1.5">
          <span className="mr-1 text-xs text-danger">Delete?</span>
          <button type="button" aria-label="Confirm delete" onClick={onDelete} className="rounded p-1 text-danger hover:bg-danger/15">
            <CheckIcon width={14} height={14} />
          </button>
          <button type="button" aria-label="Cancel" onClick={() => setMode('view')} className="rounded p-1 hover:bg-surface-3">
            <XIcon width={14} height={14} />
          </button>
        </div>
      ) : (
        <div className="hidden shrink-0 items-center gap-0.5 pr-1.5 group-focus-within:flex group-hover:flex">
          <button
            type="button"
            aria-label="Rename"
            title="Rename"
            onClick={() => {
              setDraft(c.title)
              setMode('rename')
            }}
            className="rounded p-1 text-faint hover:bg-surface-3 hover:text-fg"
          >
            <PencilIcon width={14} height={14} />
          </button>
          <button
            type="button"
            aria-label="Delete"
            title="Delete"
            onClick={() => setMode('confirm')}
            className="rounded p-1 text-faint hover:bg-surface-3 hover:text-danger"
          >
            <TrashIcon width={14} height={14} />
          </button>
        </div>
      )}
    </div>
  )
}

export function Sidebar(props: Props) {
  const { conversations, activeId, streamingIds, connection } = props
  const [query, setQuery] = useState('')
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase()
    return groupByDate(q ? conversations.filter((c) => matches(c, q)) : conversations)
  }, [conversations, query])

  return (
    <aside className="flex h-full w-72 shrink-0 flex-col border-r border-line bg-sidebar">
      <div className="flex items-center gap-2 px-3 pt-3 pb-2">
        <div className="grid size-7 place-items-center rounded-lg bg-accent-strong text-sm font-bold text-accent-fg">Q</div>
        <span className="font-semibold">qt-chat</span>
      </div>

      <div className="space-y-2 px-3 pb-2">
        <button
          type="button"
          onClick={props.onNew}
          className="flex w-full items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm hover:bg-surface"
        >
          <PlusIcon /> New chat
          <kbd className="ml-auto rounded border border-line px-1.5 text-[11px] text-faint">⌘K</kbd>
        </button>
        <label className="flex items-center gap-2 rounded-lg bg-surface px-3 py-2 text-sm focus-within:ring-1 focus-within:ring-accent/60">
          <SearchIcon className="text-faint" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setQuery('')
            }}
            placeholder="Search chats"
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-faint"
          />
        </label>
      </div>

      <nav className="flex-1 overflow-y-auto px-2 pb-2">
        {groups.length === 0 && (
          <p className="px-3 py-6 text-center text-sm text-faint">{query ? 'No matching chats' : 'No chats yet'}</p>
        )}
        {groups.map((g) => (
          <div key={g.label} className="mb-2">
            <div className="px-2.5 pt-3 pb-1 text-[11px] font-medium tracking-wide text-faint uppercase">{g.label}</div>
            {g.items.map((c) => (
              <Item
                key={c.id}
                c={c}
                active={c.id === activeId}
                streaming={streamingIds.has(c.id)}
                onSelect={() => props.onSelect(c.id)}
                onRename={(t) => props.onRename(c.id, t)}
                onDelete={() => props.onDelete(c.id)}
              />
            ))}
          </div>
        ))}
      </nav>

      {props.importCount > 0 && (
        <div className="mx-2 mb-2 rounded-lg border border-accent/40 bg-surface/70 p-2.5 text-xs text-muted">
          {props.importCount} chat{props.importCount === 1 ? '' : 's'} from before accounts are still only in this browser.
          <button type="button" onClick={props.onImport} className="mt-1.5 block font-medium text-accent hover:underline">
            Import to my account
          </button>
        </div>
      )}

      <div className="border-t border-line p-2">
        <a
          href="/work"
          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm text-muted hover:bg-surface hover:text-fg"
        >
          <TerminalIcon className="size-5 shrink-0" />
          <span>qt-work</span>
          <span className="ml-auto text-[11px] text-faint">coding sessions</span>
        </a>
        {props.user.role === 'admin' && (
          <a
            href="/admin"
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm text-muted hover:bg-surface hover:text-fg"
          >
            <svg viewBox="0 0 20 20" className="size-5 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.6} aria-hidden>
              <path d="M3.5 16.5v-5M8.5 16.5v-9M13.5 16.5v-6.5M16.5 16.5h-13" strokeLinecap="round" />
            </svg>
            <span>Admin dashboard</span>
          </a>
        )}
        <button
          type="button"
          onClick={props.onOpenAccount}
          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm text-muted hover:bg-surface hover:text-fg"
          title={props.user.email}
        >
          <span className="grid size-5 shrink-0 place-items-center rounded-full bg-surface-3 text-[11px] font-semibold text-fg">
            {(props.user.name || props.user.email).slice(0, 1).toUpperCase()}
          </span>
          <span className="truncate">{props.user.name || props.user.email}</span>
          {props.user.role === 'admin' && <span className="rounded border border-line px-1 text-[10px] text-faint">admin</span>}
          {props.unsaved && (
            <span className="ml-auto text-xs text-warning" title="Some changes haven't reached the server yet. Retrying.">
              Saving…
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={props.onOpenSettings}
          className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm text-muted hover:bg-surface hover:text-fg"
        >
          <SettingsIcon />
          <span>Settings</span>
          <span className="ml-auto flex min-w-0 items-center gap-1.5 text-xs" title={connection.status === 'error' ? connection.message : undefined}>
            <span
              className={`size-2 shrink-0 rounded-full ${
                connection.status === 'ok' ? 'bg-success' : connection.status === 'error' ? 'bg-danger' : 'animate-pulse bg-faint'
              }`}
            />
            <span className="truncate">
              {connection.status === 'ok' ? 'Connected' : connection.status === 'error' ? 'Offline' : 'Checking…'}
            </span>
          </span>
        </button>
      </div>
    </aside>
  )
}
