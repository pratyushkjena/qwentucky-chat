import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ApiErrorInfo, Attachment, ChatMessage, Conversation, ConversationSummary, ServerConfig, Settings, ToolStep } from './types'
import { ApiError, getServerConfig, streamChat, testConnection } from './lib/api'
import type { ApiMessage } from './lib/attachments'
import { MAX_TOOL_ROUNDS, executeTool, parseToolArgs, type ToolOptions } from './lib/tools'
import { countContext, liveMessages, prepareRequest, summarisable, summarise, type ContextUsage } from './lib/context'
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


function useTheme(theme: Settings['theme']) {
  useEffect(() => {
    const root = document.documentElement
    const apply = (dark: boolean) => {
      root.classList.toggle('dark', dark)
      root.classList.toggle('light', !dark)
    }
    if (theme !== 'system') return apply(theme === 'dark')
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    apply(mq.matches)
    const onChange = (e: MediaQueryListEvent) => apply(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [theme])
}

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
        if (prev === c) continue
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
  }, [remember])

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

  return useMemo(() => ({ remember, forget, isDirty, isUnloaded, synced, unsaved }), [remember, forget, isDirty, isUnloaded, unsaved])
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
  const [sidebarOpen, setSidebarOpen] = useState(true)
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
  const streamingIds = useMemo(() => new Set(Object.keys(streaming)), [streaming])

  const toolOpts = useMemo<ToolOptions>(() => ({ search: webSearch, python }), [webSearch, python])

  const updateConv = useCallback((id: string, fn: (c: Conversation) => Conversation) => {
    setConversations((cs) => cs.map((c) => (c.id === id ? fn(c) : c)))
  }, [])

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
      })
      .catch(console.error)
      .finally(() => !cancelled && setLoadingConv(null))
    return () => {
      cancelled = true
    }
  }, [activeId, sync])

  // Pick up changes made on other devices: on focus and every 30 s.
  const streamingRef = useRef(streaming)
  streamingRef.current = streaming
  const convsRef = useRef(conversations)
  convsRef.current = conversations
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
        })
        .catch(() => {})
    }
  }, [sync, activeId])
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

  const runCompletion = useCallback(
    async (
      convId: string,
      history: ChatMessage[],
      systemPrompt: string,
      summary: ConversationSummary | undefined,
      useThinking: boolean,
      opts: ToolOptions,
    ) => {
      const useTools = opts.search || opts.python
      const sampling = useThinking ? settings.thinkingOn : settings.thinkingOff
      const assistant: ChatMessage = {
        id: uid(),
        role: 'assistant',
        content: '',
        reasoning: '',
        createdAt: Date.now(),
        thinking: useThinking,
        ...(opts.search ? { webSearch: true } : {}),
        ...(opts.python ? { python: true } : {}),
        ...(useTools ? { toolSteps: [] } : {}),
      }
      updateConv(convId, (c) => ({ ...c, messages: [...history, assistant], updatedAt: Date.now() }))
      const controller = new AbortController()
      controllers.current.set(convId, controller)
      setStreaming((s) => ({ ...s, [convId]: assistant.id }))

      // Earlier turns send only `content` (never reasoning); summarised turns are replaced by the summary;
      // images beyond the server's per-request limit are dropped.
      const prepared = prepareRequest(history, systemPrompt, summary, opts)
      const apiMessages: ApiMessage[] = prepared.messages

      const patch = (p: Partial<ChatMessage>) =>
        updateConv(convId, (c) => ({ ...c, messages: c.messages.map((m) => (m.id === assistant.id ? { ...m, ...p } : m)) }))

      let reasoning = ''
      let content = ''
      const steps: ToolStep[] = []
      let promptTokens: number | undefined
      let completionTokens = 0
      let gotUsage = false
      let finishReason: string | undefined
      let firstAt = 0
      let firstContentAt = 0
      let genMs = 0
      let chunks = 0
      let rounds = 0
      let raf = 0
      let error: ApiErrorInfo | undefined
      let stopped = false
      const t0 = performance.now()
      // Batch token updates to one render per animation frame.
      const schedule = () => {
        if (!raf)
          raf = requestAnimationFrame(() => {
            raf = 0
            patch({ reasoning, content })
          })
      }

      try {
        // Each round streams one model turn; if it asks for tools, run them and go again.
        for (let round = 0; ; round++) {
          rounds = round + 1
          const calls: { id: string; name: string; args: string }[] = []
          let roundContent = ''
          let roundFinish: string | undefined
          let roundFirst = 0
          let roundLast = 0
          let roundReasoningStarted = false
          const stream = streamChat(
            {
              messages: apiMessages,
              thinking: useThinking,
              temperature: sampling.temperature,
              topP: sampling.topP,
              maxTokens: settings.maxTokens,
              ...(prepared.tools
                ? { tools: prepared.tools, toolChoice: round < MAX_TOOL_ROUNDS ? ('auto' as const) : ('none' as const) }
                : {}),
            },
            controller.signal,
          )
          for await (const ev of stream) {
            if (ev.type === 'reasoning' || ev.type === 'content' || ev.type === 'tool_call') {
              const now = performance.now()
              if (!firstAt) firstAt = now
              if (!roundFirst) roundFirst = now
              roundLast = now
              chunks++
            }
            if (ev.type === 'reasoning') {
              if (!roundReasoningStarted && round > 0 && reasoning) reasoning += '\n\n'
              roundReasoningStarted = true
              reasoning += ev.text
              schedule()
            } else if (ev.type === 'content') {
              if (!firstContentAt) firstContentAt = performance.now()
              content += ev.text
              roundContent += ev.text
              schedule()
            } else if (ev.type === 'tool_call') {
              const c = (calls[ev.index] ??= { id: '', name: '', args: '' })
              if (ev.id) c.id = ev.id
              if (ev.name) c.name += ev.name
              if (ev.args) c.args += ev.args
            } else if (ev.type === 'finish') roundFinish = ev.reason
            else if (ev.type === 'usage') {
              gotUsage = true
              promptTokens = ev.usage.prompt_tokens
              completionTokens += ev.usage.completion_tokens
            } else if (ev.type === 'error') error = { kind: 'upstream', status: 0, message: ev.message }
          }
          if (roundFirst) genMs += roundLast - roundFirst

          const toolCalls = calls.filter((c) => c.name)
          if (roundFinish === 'tool_calls' && toolCalls.length && useTools && round < MAX_TOOL_ROUNDS && !error) {
            toolCalls.forEach((c, i) => (c.id ||= `call_${round}_${i}`))
            apiMessages.push({
              role: 'assistant',
              content: roundContent || null,
              tool_calls: toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args || '{}' } })),
            })
            if (content && !content.endsWith('\n\n')) content += '\n\n'
            const roundSteps = toolCalls.map(
              (c): ToolStep => ({ id: c.id, name: c.name, args: parseToolArgs(c.args), status: 'running' }),
            )
            steps.push(...roundSteps)
            patch({ reasoning, content, toolSteps: [...steps] })
            // Run this round's calls in parallel, then hand every result back to the model.
            const results = await Promise.all(
              roundSteps.map(async (step) => {
                const r = await executeTool(step.name, step.args, { session: convId, history, signal: controller.signal })
                Object.assign(step, { status: r.ok ? 'done' : 'error', data: r.data, error: r.ok ? undefined : r.content })
                patch({ toolSteps: steps.map((s) => ({ ...s })) })
                return r
              }),
            )
            roundSteps.forEach((step, i) => apiMessages.push({ role: 'tool', tool_call_id: step.id, content: results[i].content }))
            continue
          }
          finishReason = roundFinish
          break
        }
        if (!finishReason && !error) {
          error = { kind: 'interrupted', status: 0, message: 'The stream ended before the model finished.' }
        }
        setConnection({ status: 'ok', model })
      } catch (e) {
        if (controller.signal.aborted) stopped = true
        else if (e instanceof ApiError) {
          error = e.toInfo()
          if (e.kind === 'down' || e.kind === 'proxy') setConnection({ status: 'error', message: e.message })
        } else error = { kind: 'interrupted', status: 0, message: (e as Error).message || 'Network error' }
      }
      cancelAnimationFrame(raf)

      const end = performance.now()
      const tokens = gotUsage ? completionTokens : chunks || undefined
      patch({
        reasoning,
        content: content.trimEnd(),
        finishReason,
        stopped,
        error,
        ...(useTools
          ? { toolSteps: steps.map((s) => (s.status === 'running' ? { ...s, status: 'error' as const, error: 'Stopped' } : { ...s })) }
          : {}),
        stats:
          firstAt || gotUsage
            ? {
                promptTokens,
                completionTokens: tokens,
                totalTokens: gotUsage && promptTokens != null ? promptTokens + completionTokens : undefined,
                ttftMs: firstAt ? firstAt - t0 : undefined,
                reasoningMs: reasoning ? (firstContentAt || end) - firstAt : undefined,
                durationMs: end - t0,
                tokensPerSec: tokens && tokens > 2 * rounds && genMs > 100 ? (tokens - rounds) / (genMs / 1000) : undefined,
                estimated: !gotUsage && chunks > 0,
              }
            : undefined,
      })
      controllers.current.delete(convId)
      setStreaming((s) => {
        const next = { ...s }
        delete next[convId]
        return next
      })
    },
    [settings, updateConv, model],
  )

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
    if (activeId) controllers.current.get(activeId)?.abort()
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
        <Sidebar
          conversations={sorted}
          activeId={activeId}
          streamingIds={streamingIds}
          connection={connection}
          onSelect={select}
          onNew={newChat}
          onRename={(id, title) => updateConv(id, (c) => ({ ...c, title, autoTitle: false }))}
          onDelete={remove}
          onOpenSettings={() => setSettingsOpen(true)}
          user={user}
          onOpenAccount={() => setAccountOpen('profile')}
          importCount={legacyCount}
          onImport={() => setAccountOpen('import')}
          unsaved={sync.unsaved}
        />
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
