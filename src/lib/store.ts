import { createStore, del, set, values } from 'idb-keyval'
import type { Conversation, Settings } from '../types'

// Conversations live in IndexedDB (one record per chat) since reasoning traces get large.
// Storage names predate the qt-chat rename; changing them would orphan saved chats.
const convStore = createStore('qwen-chat', 'conversations')

export async function loadConversations(): Promise<Conversation[]> {
  try {
    const all = await values<Conversation>(convStore)
    return all.sort((a, b) => b.updatedAt - a.updatedAt)
  } catch (e) {
    console.error('Failed to load conversations', e)
    return []
  }
}

export const saveConversation = (c: Conversation) => set(c.id, c, convStore)
export const deleteConversation = (id: string) => del(id, convStore)

export const DEFAULT_SETTINGS: Settings = {
  thinkingDefault: true,
  webSearchDefault: false,
  pythonDefault: false,
  thinkingOn: { temperature: 0.6, topP: 0.95 },
  thinkingOff: { temperature: 0.7, topP: 0.8 },
  maxTokens: 4096,
  defaultSystemPrompt: '',
  theme: 'dark',
}

const SETTINGS_KEY = 'qwen-chat:settings'

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (raw) {
      const s = JSON.parse(raw)
      return {
        ...DEFAULT_SETTINGS,
        ...s,
        thinkingOn: { ...DEFAULT_SETTINGS.thinkingOn, ...s.thinkingOn },
        thinkingOff: { ...DEFAULT_SETTINGS.thinkingOff, ...s.thinkingOff },
      }
    }
  } catch {
    // ignore corrupt / unavailable storage
  }
  return DEFAULT_SETTINGS
}

export function saveSettings(s: Settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s))
  } catch {
    // ignore
  }
}
