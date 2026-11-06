export type ErrorKind = 'auth' | 'down' | 'config' | 'upstream' | 'forbidden' | 'proxy' | 'interrupted'

export interface ApiErrorInfo {
  kind: ErrorKind
  status: number
  message: string
  detail?: string
}

export interface MessageStats {
  promptTokens?: number
  completionTokens?: number
  totalTokens?: number
  /** Time from request to first token (reasoning or content). */
  ttftMs?: number
  /** Time spent in the reasoning phase. */
  reasoningMs?: number
  /** Request start to end of stream. */
  durationMs?: number
  /** Decode speed: completion tokens / generation time. */
  tokensPerSec?: number
  /** True when the token count is estimated from stream chunks (e.g. generation stopped before usage arrived). */
  estimated?: boolean
}

export interface ImageAttachment {
  id: string
  kind: 'image'
  name: string
  mime: string
  /** base64 data URL, sent as an OpenAI `image_url` part */
  dataUrl: string
  width: number
  height: number
  size: number
}

export interface DocumentAttachment {
  id: string
  kind: 'document'
  name: string
  mime: string
  /** Extracted plain text, inlined into the prompt */
  text: string
  size: number
  pages?: number
  truncated?: boolean
}

export type Attachment = ImageAttachment | DocumentAttachment

export interface SearchHit {
  title: string
  url: string
  snippet: string
  published?: string
}

/** One web tool call made while answering (shown above the answer). */
export interface ToolStep {
  id: string
  name: string
  args: Record<string, unknown>
  status: 'running' | 'done' | 'error'
  data?: {
    query?: string
    results?: SearchHit[]
    answers?: string[]
    url?: string
    title?: string
    chars?: number
    truncated?: boolean
    // run_python
    code?: string
    stdout?: string
    result?: string
    pyError?: string
    figures?: string[]
    durationMs?: number
  }
  error?: string
}

/** Older messages replaced (for the model) by a summary, to free up context. */
export interface ConversationSummary {
  text: string
  /** Last message covered by the summary; it and everything before it are not sent anymore. */
  upToId: string
  createdAt: number
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  /** User only: images and documents sent with this message. */
  attachments?: Attachment[]
  reasoning?: string
  createdAt: number
  /** Assistant only: whether thinking was enabled for this generation. */
  thinking?: boolean
  /** Assistant only: whether web search tools were offered. */
  webSearch?: boolean
  /** Assistant only: whether the Python tool was offered. */
  python?: boolean
  toolSteps?: ToolStep[]
  stats?: MessageStats
  finishReason?: string
  stopped?: boolean
  error?: ApiErrorInfo
}

export interface Conversation {
  id: string
  title: string
  /** False once the user renames it. */
  autoTitle: boolean
  systemPrompt: string
  messages: ChatMessage[]
  summary?: ConversationSummary
  createdAt: number
  updatedAt: number
  /** Set by the server while it is writing a reply in this conversation. */
  generating?: boolean
}

export interface SamplingParams {
  temperature: number
  topP: number
}

export type Theme = 'dark' | 'light' | 'system'

export interface Settings {
  thinkingDefault: boolean
  webSearchDefault: boolean
  pythonDefault: boolean
  thinkingOn: SamplingParams
  thinkingOff: SamplingParams
  maxTokens: number
  defaultSystemPrompt: string
  theme: Theme
}

export interface ServerConfig {
  baseUrl: string
  model: string
  hasKey: boolean
  envPath?: string
  /** True when the model server is configured on the qt-chat server (not editable from the app). */
  managed?: boolean
  search?: { url: string; available: boolean }
}

/** Signed-in account. */
export interface CurrentUser {
  id: string
  name: string
  email: string
  role: 'admin' | 'member'
}
