// Top of the sidebar, shared by chat (/) and qt-work (/work): collapse button, wordmark, a Chat | Code switch,
// and a large "New" button. Laid out like claude.ai's sidebar, styled like mission hardware.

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
      className={`grid h-9 w-10 place-items-center transition-colors ${active ? 'bg-fg text-bg' : 'text-muted hover:bg-surface-2 hover:text-fg'}`}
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
            className="grid size-9 shrink-0 place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-fg"
          >
            <SidebarIcon width={20} height={20} />
          </button>
        )}
        <span className="min-w-0 flex-1 truncate font-display text-[20px] leading-none font-semibold tracking-[0.22em] text-fg">QWENTUCKY</span>
        <nav className="flex shrink-0 items-center border border-line" aria-label="Switch between chat and code">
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
        className="flex h-11 w-full items-center gap-2.5 border border-fg/60 px-3.5 text-[13px] font-semibold tracking-[0.2em] text-fg uppercase transition-colors hover:bg-fg hover:text-bg"
      >
        <PlusIcon width={16} height={16} />
        {newLabel}
        {shortcut && <kbd className="ml-auto font-mono text-[11px] font-normal tracking-normal opacity-70">{shortcut}</kbd>}
      </button>
    </div>
  )
}
