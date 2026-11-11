// Top of the sidebar, shared by chat (/) and qt-work (/work): collapse button, wordmark, a Chat | Code switch,
// and a large "New" button. Modelled on claude.ai's sidebar.

import type { ReactNode } from 'react'
import { ChatBubbleIcon, CodeIcon, PlusIcon, SidebarIcon } from './icons'

export type AppMode = 'chat' | 'code'

function ModeLink({ mode, current, href, label, children }: { mode: AppMode; current: AppMode; href: string; label: string; children: ReactNode }) {
  const active = mode === current
  return (
    <a
      href={href}
      aria-label={label}
      aria-current={active ? 'page' : undefined}
      title={label}
      onClick={(e) => active && e.preventDefault()}
      className={`grid h-8 w-10 place-items-center rounded-lg transition-colors ${
        active ? 'border border-line bg-surface-2 text-fg shadow-sm' : 'border border-transparent text-muted hover:text-fg'
      }`}
    >
      {children}
    </a>
  )
}

export function SidebarHeader({
  mode,
  onNew,
  newLabel,
  shortcut,
  onCollapse,
}: {
  mode: AppMode
  onNew: () => void
  newLabel: string
  shortcut?: string
  /** Hides the sidebar; the button is left out when not given. */
  onCollapse?: () => void
}) {
  return (
    <div className="space-y-3 px-3 pt-3 pb-2">
      <div className="flex items-center gap-2">
        {onCollapse && (
          <button
            type="button"
            onClick={onCollapse}
            aria-label="Close sidebar"
            title="Close sidebar"
            className="grid size-8 shrink-0 place-items-center rounded-lg text-muted hover:bg-surface hover:text-fg"
          >
            <SidebarIcon width={20} height={20} />
          </button>
        )}
        <span className="min-w-0 flex-1 truncate font-serif text-[22px] leading-none font-medium tracking-tight text-fg">Qwentucky</span>
        <nav className="flex shrink-0 items-center gap-0.5 rounded-xl border border-line bg-surface p-0.5" aria-label="Switch between chat and code">
          <ModeLink mode="chat" current={mode} href="/" label="Chat">
            <ChatBubbleIcon width={18} height={18} />
          </ModeLink>
          <ModeLink mode="code" current={mode} href="/work" label="Code (qt-work)">
            <CodeIcon width={18} height={18} />
          </ModeLink>
        </nav>
      </div>
      <button
        type="button"
        onClick={onNew}
        className="flex w-full items-center gap-2.5 rounded-xl bg-surface-2 px-3 py-2.5 text-[15px] font-medium text-fg hover:bg-surface-3"
      >
        <PlusIcon width={18} height={18} />
        {newLabel}
        {shortcut && <kbd className="ml-auto rounded border border-line px-1.5 text-[11px] font-normal text-faint">{shortcut}</kbd>}
      </button>
    </div>
  )
}
