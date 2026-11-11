import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Attachment, ChatMessage, Conversation, ConversationSummary, ServerConfig, Settings } from './types'
import { ApiError, getServerConfig, testConnection } from './lib/api'
import { followGeneration, sendToolResult, startGeneration, stopGeneration, type StreamEnd, type StreamHandlers } from './lib/generation'
import { executeTool, type ToolOptions } from './lib/tools'
import { countContext, liveMessages, summarisable, summarise, type ContextUsage } from './lib/context'
import { warmUpPython } from './lib/python'
import {
  deleteConversation,
  listConversations,
  loadCachedSettings,
  loadConversation,
  loadLegacyConversations,
  loadServerSettings,
  saveSettings,
  syncConversation,
  type SyncPayload,
} from './lib/store'
import { autoTitle, uid } from './lib/util'
import type { CurrentUser } from './types'
import { AccountDialog } from './components/AccountDialog'
import { ChatView } from './components/ChatView'
import type { ComposerHandle } from './components/Composer'
import { SettingsDialog } from './components/SettingsDialog'
import { Sidebar, type ConnectionState } from './components/Sidebar'
import { useTheme } from './lib/theme'


const metaOf = (c: Conversation): NonNullable<SyncPayload['conversation']> => ({
  title: c.title,
  autoTitle: c.autoTitle,
  systemPrompt: c.systemPrompt,
  summary: c.summary,
  createdAt: c.createdAt,
  updatedAt: c.updatedAt,
})

/**
 * Keeps the server in step with local state. `synced` holds the last version of each conversation the server
 * confirmed; every flush sends only what changed since (new/edited messages, removed messages, metadata).
 * Conversations listed but not opened yet have no messages locally, so their messages are never touched.
 */
function useServerSync(conversations: Conversation[], loaded: boolean) {
  const latest = useRef(conversations)
  latest.current = conversations
  const synced = useRef(new Map<string, Conversation>())
  /** Listed from the server but messages not fetched yet. */
  const unloaded = useRef(new Set<string>())
  /** Attachment ids the server already has (sent without their bytes). */
  const knownFiles = useRef(new Set<string>())
  const timer = useRef<number | null>(null)
  const running = useRef(false)
  const again = useRef(false)
  const [unsaved, setUnsaved] = useState(false)

  const remember = useCallback((c: Conversation, withMessages: boolean) => {
    synced.current.set(c.id, c)
    if (withMessages) {
      unloaded.current.delete(c.id)
      for (const m of c.messages) for (const a of m.attachments ?? []) knownFiles.current.add(a.id)
    } else unloaded.current.add(c.id)
  }, [])

  const strip = (m: ChatMessage): ChatMessage =>
    m.attachments?.some((a) => knownFiles.current.has(a.id))
      ? {
          ...m,
          attachments: m.attachments.map((a) =>
            !knownFiles.current.has(a.id) ? a : a.kind === 'image' ? { ...a, dataUrl: '' } : { ...a, text: '' },
          ),
        }
      : m

  /** Changes since the server's last confirmed copy of `c`. */
  const diff = useCallback((c: Conversation): SyncPayload => {
    const prev = synced.current.get(c.id)
    const payload: SyncPayload = { conversation: metaOf(c) }
    if (!unloaded.current.has(c.id)) {
      const before = new Map((prev?.messages ?? []).map((m, i) => [m.id, { m, i }]))
      const upserts = c.messages.flatMap((m, seq) => {
        const b = before.get(m.id)
        return b && b.m === m && b.i === seq ? [] : [{ message: strip(m), seq }]
      })
      const keep = new Set(c.messages.map((m) => m.id))
      const deletes = [...before.keys()].filter((id) => !keep.has(id))
      if (upserts.length) payload.upserts = upserts
      if (deletes.length) payload.deletes = deletes
    }
    return payload
  }, [])

  /** Conversations whose newest message the server is writing right now: it owns them until it's done. */
  const paused = useRef(new Set<string>())

  const flush = useCallback(async () => {
    timer.current = null
    if (running.current) {
      again.current = true
      return
    }
    running.current = true
    let failed = false
    try {
      for (const c of latest.current) {
        const prev = synced.current.get(c.id)
        if (prev === c || paused.current.has(c.id)) continue
        const payload = diff(c)
        try {
          await syncConversation(c.id, payload)
          remember(c, !unloaded.current.has(c.id))
        } catch (e) {
          console.error('Saving conversation failed', e)
          failed = true
        }
      }
    } finally {
      running.current = false
      setUnsaved(failed)
      if (failed) timer.current = window.setTimeout(flush, 5000)
      else if (again.current) {
        again.current = false
        timer.current = window.setTimeout(flush, 0)
      }
    }
  }, [remember, diff])

  useEffect(() => {
    if (loaded && timer.current === null) timer.current = window.setTimeout(flush, 600)
  }, [conversations, loaded, flush])

  // Warn before closing the tab with unsaved changes.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const dirty = latest.current.some((c) => synced.current.get(c.id) !== c)
      if (dirty) {
        flush()
        e.preventDefault()
      }
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [flush])

  const isDirty = useCallback((id: string) => {
    const c = latest.current.find((x) => x.id === id)
    return Boolean(c && synced.current.get(id) !== c)
  }, [])

  const forget = useCallback((id: string) => {
    synced.current.delete(id)
    unloaded.current.delete(id)
  }, [])

  const isUnloaded = useCallback((id: string) => unloaded.current.has(id), [])

  /** Save `c` now (before asking the server to reply to it). Throws if the server refuses. */
  const syncNow = useCallback(
    async (c: Conversation) => {
      await syncConversation(c.id, diff(c))
      remember(c, true)
    },
    [diff, remember],
  )
  const pause = useCallback((id: string) => paused.current.add(id), [])
  const resume = useCallback((id: string) => paused.current.delete(id), [])

  return useMemo(
    () => ({ remember, forget, isDirty, isUnloaded, synced, unsaved, syncNow, pause, resume }),
    [remember, forget, isDirty, isUnloaded, unsaved, syncNow, pause, resume],
  )
}

export default function App({ user, sessionToken, onUserChanged }: { user: CurrentUser; sessionToken?: string; onUserChanged: () => void }) {
  const [settings, setSettings] = useState<Settings>(loadCachedSettings)
  const settingsReady = useRef(false)
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [accountOpen, setAccountOpen] = useState<false | 'profile' | 'import'>(false)
  const [legacyCount, setLegacyCount] = useState(0)
  const [loadingConv, setLoadingConv] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [draftSystemPrompt, setDraftSystemPrompt] = useState(settings.defaultSystemPrompt)
  const [thinking, setThinking] = useState(settings.thinkingDefault)
  const [webSearch, setWebSearch] = useState(settings.webSearchDefault)
  const [python, setPython] = useState(settings.pythonDefault)
  const [usage, setUsage] = useState<ContextUsage | null>(null)
  const [summarising, setSummarising] = useState(false)
  const [summaryError, setSummaryError] = useState<string | null>(null)
  /** convId -> id of the assistant message being streamed */
  const [streaming, setStreaming] = useState<Record<string, string>>({})
  const controllers = useRef(new Map<string, AbortController>())
  const [server, setServer] = useState<ServerConfig | null>(null)
  const [connection, setConnection] = useState<ConnectionState>({ status: 'checking' })
  const [settingsOpen, setSettingsOpen] = useState(false)
  // Phones start with the chat list closed; it then opens over the chat.
  const narrow = () => !window.matchMedia('(min-width: 768px)').matches
  const [sidebarOpen, setSidebarOpen] = useState(() => !narrow())
  const composerRef = useRef<ComposerHandle>(null)

  useTheme(settings.theme)
  const sync = useServerSync(conversations, loaded)

  // Settings follow the account: load the server copy, then save changes back (debounced).
  useEffect(() => {
    loadServerSettings()
      .then((s) => {
        if (s) setSettings(s)
        else saveSettings(settings).catch(() => {}) // first sign-in: keep this browser's settings
      })
      .catch(() => {})
      .finally(() => {
        settingsReady.current = true
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    if (!settingsReady.current) return
    const t = setTimeout(() => saveSettings(settings).catch(console.error), 400)
    return () => clearTimeout(t)
  }, [settings])
  useEffect(() => setThinking(settings.thinkingDefault), [settings.thinkingDefault])
  useEffect(() => setWebSearch(settings.webSearchDefault), [settings.webSearchDefault])
  useEffect(() => setPython(settings.pythonDefault), [settings.pythonDefault])
  useEffect(() => {
    if (python) warmUpPython()
  }, [python])

  const checkConnection = useCallback(async () => {
    try {
      const r = await testConnection()
      setConnection({ status: 'ok', model: r.models[0]?.id ?? '' })
    } catch (e) {
      setConnection({ status: 'error', message: (e as Error).message })
    }
  }, [])

  useEffect(() => {
    listConversations()
      .then((cs) => {
        cs.forEach((c) => sync.remember(c, false))
        setConversations(cs)
      })
      .catch(console.error)
      .finally(() => setLoaded(true))
    loadLegacyConversations().then((cs) => setLegacyCount(cs.length))
    getServerConfig()
      .then(setServer)
      .catch(() => {})
    checkConnection()
  }, [checkConnection])

  // Search engine availability can change after load (SearXNG starts a few seconds after the dev server).
  const refreshServer = useCallback(() => {
    getServerConfig()
      .then(setServer)
      .catch(() => {})
  }, [])
  useEffect(() => {
    if (webSearch) refreshServer()
  }, [webSearch, refreshServer])

  // Re-check when the window regains focus after being offline (e.g. tunnel came back).
  useEffect(() => {
    const onFocus = () => {
      refreshServer()
      if (connection.status === 'error') checkConnection()
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [connection.status, checkConnection, refreshServer])

  const sorted = useMemo(() => [...conversations].sort((a, b) => b.updatedAt - a.updatedAt), [conversations])
  const active = conversations.find((c) => c.id === activeId) ?? null
  const model = (connection.status === 'ok' && connection.model) || server?.model || 'Qwen'
  const streamingIds = useMemo(
    () => new Set([...Object.keys(streaming), ...conversations.filter((c) => c.generating).map((c) => c.id)]),
    [streaming, conversations],
  )

  const toolOpts = useMemo<ToolOptions>(() => ({ search: webSearch, python }), [webSearch, python])

  const updateConv = useCallback((id: string, fn: (c: Conversation) => Conversation) => {
    setConversations((cs) => cs.map((c) => (c.id === id ? fn(c) : c)))
  }, [])

  const streamingRef = useRef(streaming)
  streamingRef.current = streaming
  const convsRef = useRef(conversations)
  convsRef.current = conversations

  /**
   * Show a reply the server is writing: apply its stream to local state, run Python when asked, and reconnect
   * after network drops. `start` begins a new reply; without it we attach to one already in progress.
   */
  const follow = useCallback(
    async (convId: string, assistantId: string, start?: (h: StreamHandlers, signal: AbortSignal) => Promise<StreamEnd>) => {
      if (controllers.current.has(convId)) return
      sync.pause(convId)
      const controller = new AbortController()
      controllers.current.set(convId, controller)
      setStreaming((s) => ({ ...s, [convId]: assistantId }))

      let msg: ChatMessage | null = null
      let raf = 0
      const show = () => {
        if (!msg) return
        const m = { ...msg }
        updateConv(convId, (c) => {
          const i = c.messages.findIndex((x) => x.id === m.id)
          return { ...c, messages: i >= 0 ? c.messages.map((x, j) => (j === i ? m : x)) : [...c.messages, m] }
        })
      }
      // Batch token updates to one render per animation frame.
      const schedule = () => {
        if (!raf)
          raf = requestAnimationFrame(() => {
            raf = 0
            show()
          })
      }
      const handlers: StreamHandlers = {
        snapshot: (m) => {
          msg = { ...m }
          schedule()
        },
        delta: (d) => {
          if (!msg) return
          if (d.r) msg.reasoning = (msg.reasoning ?? '') + d.r
          if (d.c) msg.content += d.c
          schedule()
        },
        patch: (p) => {
          if (!msg) return
          Object.assign(msg, p)
          schedule()
        },
        python: (stepId, code) => {
          // Python runs here (Pyodide); attached files come from this tab's copy of the chat.
          const history = (convsRef.current.find((c) => c.id === convId)?.messages ?? []).filter((m) => m.id !== assistantId)
          executeTool('run_python', { code }, { session: convId, history, signal: controller.signal })
            .then((r) => sendToolResult(convId, stepId, r))
            .catch(() => sendToolResult(convId, stepId, { ok: false, content: 'Stopped' }))
        },
        done: (m) => {
          msg = { ...m }
          cancelAnimationFrame(raf)
          raf = 0
          show()
          if (m.error?.kind === 'down') setConnection({ status: 'error', message: m.error.message })
          else if (!m.error) setConnection({ status: 'ok', model })
        },
      }

      let end: StreamEnd = 'lost'
      let failedToStart: ApiError | null = null
      try {
        end = start ? await start(handlers, controller.signal) : await followGeneration(convId, handlers, controller.signal)
        // Network dropped mid-reply: the server keeps going, so reconnect and catch up.
        for (let attempt = 0; end === 'lost' && attempt < 30 && !controller.signal.aborted; attempt++) {
          await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** attempt, 10_000)))
          end = await followGeneration(convId, handlers, controller.signal)
        }
      } catch (e) {
        if (e instanceof ApiError) failedToStart = e
        else if ((e as Error).name !== 'AbortError') console.error(e)
      }
      cancelAnimationFrame(raf)
      controllers.current.delete(convId)
      setStreaming((s) => {
        const next = { ...s }
        delete next[convId]
        return next
      })

      if (failedToStart) {
        // The server never started this reply: keep the error locally (it's saved like any other message).
        if (failedToStart.kind === 'down' || failedToStart.kind === 'proxy') setConnection({ status: 'error', message: failedToStart.message })
        msg = { id: assistantId, role: 'assistant', content: '', createdAt: Date.now(), error: failedToStart.toInfo() }
        show()
        sync.resume(convId)
        return
      }
      if (controller.signal.aborted) {
        sync.resume(convId)
        return
      }
      // The server's copy is the source of truth for the finished reply.
      try {
        const full = await loadConversation(convId)
        sync.remember(full, true)
        setConversations((cs) => cs.map((c) => (c.id === convId ? full : c)))
      } catch {
        // offline: the next refresh picks it up
      }
      sync.resume(convId)
    },
    [sync, updateConv, model],
  )

  const runCompletion = useCallback(
    async (
      convId: string,
      history: ChatMessage[],
      systemPrompt: string,
      summary: ConversationSummary | undefined,
      useThinking: boolean,
      opts: ToolOptions,
    ) => {
      const sampling = useThinking ? settings.thinkingOn : settings.thinkingOff
      const assistantId = uid()
      const base = convsRef.current.find((c) => c.id === convId)
      const now = Date.now()
      // Save the conversation up to the user's message, then ask the server to reply to it.
      const conv: Conversation = base
        ? { ...base, messages: history, systemPrompt, summary, updatedAt: now }
        : { id: convId, title: autoTitle(history[0]?.content ?? ''), autoTitle: true, systemPrompt, summary, messages: history, createdAt: now, updatedAt: now }
      const placeholder: ChatMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        reasoning: '',
        createdAt: now,
        thinking: useThinking,
        ...(opts.search ? { webSearch: true } : {}),
        ...(opts.python ? { python: true } : {}),
        ...(opts.search || opts.python ? { toolSteps: [] } : {}),
      }
      sync.pause(convId)
      updateConv(convId, () => ({ ...conv, messages: [...history, placeholder] }))
      try {
        await sync.syncNow(conv)
      } catch (e) {
        sync.resume(convId)
        const error = e instanceof ApiError ? e.toInfo() : { kind: 'proxy' as const, status: 0, message: (e as Error).message }
        updateConv(convId, (c) => ({ ...c, messages: c.messages.map((m) => (m.id === assistantId ? { ...m, error } : m)) }))
        return
      }
      sync.resume(convId) // follow() pauses it again for the reply
      await follow(convId, assistantId, (h, signal) =>
        startGeneration(
          convId,
          {
            assistantId,
            thinking: useThinking,
            search: opts.search,
            python: opts.python,
            temperature: sampling.temperature,
            topP: sampling.topP,
            maxTokens: settings.maxTokens,
          },
          h,
          signal,
        ),
      )
    },
    [settings, updateConv, sync, follow],
  )

  // Fetch a conversation's messages the first time it's opened.
  useEffect(() => {
    if (!activeId || !sync.isUnloaded(activeId)) return
    let cancelled = false
    setLoadingConv(activeId)
    loadConversation(activeId)
      .then((full) => {
        if (cancelled) return
        sync.remember(full, true)
        setConversations((cs) => cs.map((c) => (c.id === full.id ? full : c)))
        const last = full.messages.at(-1)
        if (full.generating && last?.role === 'assistant') follow(full.id, last.id)
      })
      .catch(console.error)
      .finally(() => !cancelled && setLoadingConv(null))
    return () => {
      cancelled = true
    }
  }, [activeId, sync, follow])

  // Pick up changes made on other devices: on focus and every 30 s.
  const refreshFromServer = useCallback(async () => {
    let rows: Conversation[]
    try {
      rows = await listConversations()
    } catch {
      return
    }
    const onServer = new Map(rows.map((r) => [r.id, r]))
    const busy = (id: string) => Boolean(streamingRef.current[id]) || sync.isDirty(id)
    // Decide from the latest state (not inside a state updater, which React may run later or twice).
    const current = convsRef.current
    const local = new Map(current.map((c) => [c.id, c]))
    const removed = new Set<string>()
    const metaUpdates = new Map<string, Conversation>()
    const reload: string[] = []
    for (const c of current) {
      const s = onServer.get(c.id)
      if (!s) {
        // Deleted elsewhere (it had been saved before), unless we have unsaved work in it.
        if (sync.synced.current.has(c.id) && !busy(c.id)) removed.add(c.id)
      } else if (!busy(c.id) && s.updatedAt > c.updatedAt) {
        if (sync.isUnloaded(c.id)) metaUpdates.set(c.id, s)
        else reload.push(c.id)
      }
    }
    const added = rows.filter((r) => !local.has(r.id))
    removed.forEach((id) => sync.forget(id))
    metaUpdates.forEach((s) => sync.remember(s, false))
    added.forEach((r) => sync.remember(r, false))
    if (removed.size || metaUpdates.size || added.length) {
      setConversations((cs) => [...cs.filter((c) => !removed.has(c.id)).map((c) => metaUpdates.get(c.id) ?? c), ...added.filter((r) => !cs.some((c) => c.id === r.id))])
      if (activeId && removed.has(activeId)) setActiveId(null)
    }
    for (const id of reload) {
      loadConversation(id)
        .then((full) => {
          if (streamingRef.current[id] || sync.isDirty(id)) return
          sync.remember(full, true)
          setConversations((cs) => cs.map((c) => (c.id === id ? full : c)))
          const last = full.messages.at(-1)
          if (full.generating && last?.role === 'assistant') follow(id, last.id)
        })
        .catch(() => {})
    }
  }, [sync, activeId, follow])
  useEffect(() => {
    if (!loaded) return
    const onFocus = () => refreshFromServer()
    window.addEventListener('focus', onFocus)
    const t = window.setInterval(refreshFromServer, 30_000)
    return () => {
      window.removeEventListener('focus', onFocus)
      window.clearInterval(t)
    }
  }, [loaded, refreshFromServer])


  const send = useCallback(
    (text: string, attachments: Attachment[]) => {
      if (!text.trim() && !attachments.length) return
      const userMsg: ChatMessage = {
        id: uid(),
        role: 'user',
        content: text,
        createdAt: Date.now(),
        ...(attachments.length ? { attachments } : {}),
      }
      const title = autoTitle(text.trim() ? text : attachments.map((a) => a.name).join(', '))
      if (active) {
        if (streaming[active.id] || sync.isUnloaded(active.id)) return
        if (active.autoTitle && active.messages.length === 0) updateConv(active.id, (c) => ({ ...c, title }))
        runCompletion(active.id, [...active.messages, userMsg], active.systemPrompt, active.summary, thinking, toolOpts)
        return
      }
      const now = Date.now()
      const conv: Conversation = {
        id: uid(),
        title,
        autoTitle: true,
        systemPrompt: draftSystemPrompt,
        messages: [],
        createdAt: now,
        updatedAt: now,
      }
      setConversations((cs) => [conv, ...cs])
      setActiveId(conv.id)
      runCompletion(conv.id, [userMsg], conv.systemPrompt, undefined, thinking, toolOpts)
    },
    [active, streaming, draftSystemPrompt, thinking, toolOpts, runCompletion, updateConv, sync],
  )

  const edit = useCallback(
    (msgId: string, text: string) => {
      if (!active || streaming[active.id]) return
      const idx = active.messages.findIndex((m) => m.id === msgId)
      if (idx < 0) return
      const edited: ChatMessage = { ...active.messages[idx], content: text }
      if (idx === 0 && active.autoTitle && text.trim()) updateConv(active.id, (c) => ({ ...c, title: autoTitle(text) }))
      // Editing a message the summary already covers makes the summary stale: drop it.
      const cut = active.summary ? active.messages.findIndex((m) => m.id === active.summary!.upToId) : -1
      const summary = cut >= 0 && idx <= cut ? undefined : active.summary
      if (summary !== active.summary) updateConv(active.id, (c) => ({ ...c, summary: undefined }))
      runCompletion(active.id, [...active.messages.slice(0, idx), edited], active.systemPrompt, summary, thinking, toolOpts)
    },
    [active, streaming, thinking, toolOpts, runCompletion, updateConv],
  )

  const regenerate = useCallback(() => {
    if (!active || streaming[active.id]) return
    const msgs = active.messages
    const history = msgs[msgs.length - 1]?.role === 'assistant' ? msgs.slice(0, -1) : msgs
    if (!history.length) return
    runCompletion(active.id, history, active.systemPrompt, active.summary, thinking, toolOpts)
  }, [active, streaming, thinking, toolOpts, runCompletion])

  // ----- Context meter & summaries -----
  const activeStreaming = active ? Boolean(streaming[active.id]) : false
  useEffect(() => {
    if (!active || !active.messages.length) return setUsage(null)
    if (activeStreaming) return
    const ac = new AbortController()
    const t = setTimeout(() => {
      countContext(active.messages, active.systemPrompt, active.summary, toolOpts, ac.signal)
        .then(setUsage)
        .catch(() => {})
    }, 600)
    return () => {
      clearTimeout(t)
      ac.abort()
    }
  }, [active?.id, active?.messages, active?.systemPrompt, active?.summary, activeStreaming, toolOpts])
  useEffect(() => setSummaryError(null), [activeId])

  const summariseActive = useCallback(async () => {
    if (!active || streaming[active.id] || summarising) return
    const cover = summarisable(active.messages, active.summary)
    if (!cover.length) return setSummaryError('Not enough messages to summarise yet.')
    setSummarising(true)
    setSummaryError(null)
    const ac = new AbortController()
    try {
      const text = await summarise(cover, active.summary, ac.signal)
      const upToId = cover[cover.length - 1].id
      updateConv(active.id, (c) => ({ ...c, summary: { text, upToId, createdAt: Date.now() } }))
    } catch (e) {
      setSummaryError(`Couldn't summarise: ${(e as Error).message}`)
    } finally {
      setSummarising(false)
    }
  }, [active, streaming, summarising, updateConv])

  const undoSummary = useCallback(() => {
    if (active) updateConv(active.id, (c) => ({ ...c, summary: undefined }))
  }, [active, updateConv])

  const stop = useCallback(() => {
    if (activeId) stopGeneration(activeId)
  }, [activeId])

  const newChat = useCallback(() => {
    setActiveId(null)
    setDraftSystemPrompt(settings.defaultSystemPrompt)
    requestAnimationFrame(() => composerRef.current?.focus())
  }, [settings.defaultSystemPrompt])

  const remove = useCallback(
    (id: string) => {
      controllers.current.get(id)?.abort()
      setConversations((cs) => cs.filter((c) => c.id !== id))
      if (id === activeId) setActiveId(null)
      const wasSaved = sync.synced.current.has(id)
      sync.forget(id)
      if (wasSaved) deleteConversation(id).catch(console.error)
    },
    [activeId, sync],
  )

  const select = useCallback((id: string) => {
    setActiveId(id)
    requestAnimationFrame(() => composerRef.current?.focus())
  }, [])

  // Global shortcuts: ⌘K / Ctrl+K new chat, Esc stops generation.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSettingsOpen(false)
        newChat()
      } else if (e.key === 'Escape' && !settingsOpen && activeId && streaming[activeId]) {
        e.preventDefault()
        stop()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [newChat, stop, settingsOpen, activeId, streaming])

  return (
    <div className="flex h-full overflow-hidden">
      {sidebarOpen && (
        <>
        <div aria-hidden className="fixed inset-0 z-30 bg-black/60 md:hidden" onClick={() => setSidebarOpen(false)} />
        <div className="fixed inset-y-0 left-0 z-40 shrink-0 md:static md:z-auto md:h-full">
        <Sidebar
          conversations={sorted}
          activeId={activeId}
          streamingIds={streamingIds}
          connection={connection}
          onSelect={(id) => {
            select(id)
            if (narrow()) setSidebarOpen(false)
          }}
          onNew={() => {
            newChat()
            if (narrow()) setSidebarOpen(false)
          }}
          onRename={(id, title) => updateConv(id, (c) => ({ ...c, title, autoTitle: false }))}
          onDelete={remove}
          onOpenSettings={() => setSettingsOpen(true)}
          user={user}
          onOpenAccount={() => setAccountOpen('profile')}
          importCount={legacyCount}
          onImport={() => setAccountOpen('import')}
          unsaved={sync.unsaved}
          onCollapse={() => setSidebarOpen(false)}
        />
        </div>
        </>
      )}
      <ChatView
        conversation={active}
        draftSystemPrompt={draftSystemPrompt}
        onSystemPromptChange={(text) => (active ? updateConv(active.id, (c) => ({ ...c, systemPrompt: text })) : setDraftSystemPrompt(text))}
        streamingMsgId={active ? (streaming[active.id] ?? null) : null}
        thinking={thinking}
        onToggleThinking={() => setThinking((t) => !t)}
        webSearch={webSearch}
        onToggleWebSearch={() => setWebSearch((w) => !w)}
        python={python}
        onTogglePython={() => setPython((p) => !p)}
        usage={usage}
        summarising={summarising}
        summaryError={summaryError}
        canSummarise={active ? summarisable(active.messages, active.summary).length > 0 : false}
        summarisedCount={active?.summary ? active.messages.length - liveMessages(active.messages, active.summary).length : 0}
        onSummarise={summariseActive}
        onUndoSummary={undoSummary}
        searchAvailable={server?.search?.available ?? false}
        onSend={send}
        onStop={stop}
        onEdit={edit}
        onRegenerate={regenerate}
        onOpenSettings={() => setSettingsOpen(true)}
        onToggleSidebar={() => setSidebarOpen((o) => !o)}
        model={model}
        maxTokens={settings.maxTokens}
        connection={connection}
        composerRef={composerRef}
      />
      {settingsOpen && (
        <SettingsDialog
          settings={settings}
          onChange={setSettings}
          server={server}
          onServerChange={setServer}
          onTested={(r) => setConnection(r.ok ? { status: 'ok', model: r.model } : { status: 'error', message: r.message })}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {loadingConv && loadingConv === activeId && (
        <div className="pointer-events-none fixed top-4 left-1/2 z-40 -translate-x-1/2 rounded-full border border-line bg-surface px-3 py-1 text-xs text-muted shadow">
          Loading chat…
        </div>
      )}
      {accountOpen && (
        <AccountDialog
          user={user}
          sessionToken={sessionToken}
          initialTab={accountOpen}
          onImported={() => {
            refreshFromServer()
            loadLegacyConversations().then((cs) => setLegacyCount(cs.length))
          }}
          onRenamed={onUserChanged}
          onClose={() => setAccountOpen(false)}
        />
      )}
    </div>
  )
}
