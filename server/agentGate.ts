// Concurrency gate for coding-agent requests on /v1. Each agent request holds a spot until its response finishes
// (or the client goes away). Requests over the limit wait in a FIFO queue instead of failing, so a burst of
// subagents just runs a few at a time; after AGENT_QUEUE_SECONDS they get a 429 with Retry-After.
// In memory: fine for a single-process server.

import { agentLimits } from './config.ts'

interface Waiter {
  userId: string
  grant: (release: () => void) => void
}

const active = new Map<string, number>()
let total = 0
const queue: Waiter[] = []

/** Requests matching this are agents: our fork's header, or a known agent CLI's User-Agent. */
export function isAgentRequest(req: Request): boolean {
  if (req.headers.get('x-qt-client')) return true
  return /qwen-?code|opencode|codex|aider|kilo|cline/i.test(req.headers.get('user-agent') ?? '')
}

function canRun(userId: string) {
  const lim = agentLimits()
  return total < lim.total && (active.get(userId) ?? 0) < lim.perUser
}

function take(userId: string): () => void {
  total++
  active.set(userId, (active.get(userId) ?? 0) + 1)
  let released = false
  return () => {
    if (released) return
    released = true
    total--
    const n = (active.get(userId) ?? 1) - 1
    if (n > 0) active.set(userId, n)
    else active.delete(userId)
    drain()
  }
}

/** Grant waiting requests in order, skipping people who are at their own limit. */
function drain() {
  for (let i = 0; i < queue.length; ) {
    const w = queue[i]
    if (canRun(w.userId)) {
      queue.splice(i, 1)
      w.grant(take(w.userId))
    } else i++
  }
}

/**
 * Wait for a spot. Resolves with a release function, or null if the wait timed out or the client went away.
 * Always call the release function exactly once when the response is done (extra calls are ignored).
 */
export function acquireAgentSlot(userId: string, signal: AbortSignal): Promise<(() => void) | null> {
  if (canRun(userId) && queue.length === 0) return Promise.resolve(take(userId))
  return new Promise((resolve) => {
    let settled = false
    const done = (r: (() => void) | null) => {
      if (settled) {
        r?.()
        return
      }
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      const i = queue.indexOf(waiter)
      if (i >= 0) queue.splice(i, 1)
      resolve(r)
    }
    const waiter: Waiter = { userId, grant: (release) => done(release) }
    const onAbort = () => done(null)
    const timer = setTimeout(() => done(null), agentLimits().queueMs)
    signal.addEventListener('abort', onAbort)
    queue.push(waiter)
    drain()
  })
}

/** For the admin dashboard / debugging. */
export function agentGateStats() {
  const waitingPerUser: Record<string, number> = {}
  for (const w of queue) waitingPerUser[w.userId] = (waitingPerUser[w.userId] ?? 0) + 1
  return { active: total, waiting: queue.length, perUser: Object.fromEntries(active), waitingPerUser, limits: agentLimits() }
}
