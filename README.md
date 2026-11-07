# qt-chat

**Your own private ChatGPT-style app for a self-hosted AI model.**

qt-chat is a team chat app for an AI model you host yourself (built for Qwen, served with llama.cpp or vLLM). It
runs as one server next to the model: people sign in with invite-only accounts, their chats are saved on the server and
follow them across devices, and replies keep generating even if they close the tab. It can think out loud, read
images and documents, search the web, run Python, and plug into VS Code with personal API keys. The model server's
key never leaves the server.

> **Running it for a team?** See [docs/SERVER.md](docs/SERVER.md): hosting, adding people, API keys, backups.

- 💬 Streaming chat with a **Stop** button
- 🧠 **Thinking** mode: watch the model reason before it answers
- 🖼️ **Images** (up to 4) and **documents**: PDF, Word, text and code files
- 🌐 **Web search** with cited sources, through a private search engine on your computer
- 🐍 **Python**: calculations, data analysis and charts, run in your browser
- 📏 **Context meter**: see how full a chat is, and summarise old messages to keep going
- 🗂️ Conversations sidebar with search, rename, delete, and export to Markdown or JSON
- 🧑‍💻 Works in **VS Code** through the free Continue extension
- 🌙 Dark theme first, plus light and system themes, and keyboard shortcuts

---

## Contents

1. [What you need](#1-what-you-need)
2. [Install and run](#2-install-and-run)
3. [Connecting to a model server](#3-connecting-to-a-model-server)
4. [How to use qt-chat](#4-how-to-use-qt-chat)
5. [Web search setup](#5-web-search-setup)
6. [Using it in VS Code](#6-using-it-in-vs-code)
7. [Troubleshooting](#7-troubleshooting)
8. [Privacy and security](#8-privacy-and-security)
9. [Sharing qt-chat with someone](#9-sharing-qt-chat-with-someone)
10. [Limits at a glance](#10-limits-at-a-glance)
11. [For developers](#11-for-developers)

---

## 1. What you need

| What | Why | How to get it |
| --- | --- | --- |
| **A computer** | The app runs on it | Tested on macOS. Linux should work. On Windows, use WSL (not tested). |
| **Node.js 22.6 or newer** | Runs the app | `brew install node` on a Mac, or download from [nodejs.org](https://nodejs.org) |
| **A model server URL and API key** | The AI itself | Ask whoever runs the server, or see [section 3](#3-connecting-to-a-model-server) |
| **Chrome, Edge, Safari or Firefox** | Shows the app | Any recent version |
| *Optional:* **uv** | Only for web search | `brew install uv`, see [section 5](#5-web-search-setup) |

To check your Node version, run `node -v` in Terminal. It should print `v22.6.0` or higher.

> **New to the terminal?** On a Mac, press <kbd>⌘ Space</kbd>, type **Terminal**, and press <kbd>Enter</kbd>.
> If `brew` isn't installed, get it from [brew.sh](https://brew.sh) first.

---

## 2. Install and run

### First time

1. **Get the code and install the building blocks** (a minute or two):

   ```bash
   git clone https://github.com/pratyushkjena/qwentucky-chat.git && cd qwentucky-chat
   npm install
   ```

2. **Settings.** Copy the example file and fill it in:

   ```bash
   cp .env.example .env
   ```

   | Setting | What it is |
   | --- | --- |
   | `MODEL_BASE_URL` | The model server, **ending in `/v1`**, e.g. `http://127.0.0.1:8000/v1` |
   | `MODEL_API_KEY` | The model server's key. If it has none, write any word, e.g. `none`. |
   | `SESSION_SECRET` | A long random string that signs sign-in cookies: `openssl rand -hex 32` |
   | `PUBLIC_URL` | The address people open, e.g. `https://chat.example.com` (for local use, `http://127.0.0.1:8787`) |
   | `DATABASE_PATH` | *Optional.* Where chats are stored (default `data/qt-chat.db`). |
   | `MODEL_NAME` | *Optional.* Which model to use. Leave it out and qt-chat uses whatever the server serves. |

   The old names `QWEN_BASE_URL`, `QWEN_API_KEY` and `QWEN_MODEL` still work.

3. **Create your admin account** (prints a password; change it under Account after signing in):

   ```bash
   npm run create-admin -- --email you@example.com --name "Your Name"
   ```

4. **Build and start:**

   ```bash
   npm run build
   npm start
   ```

   Open `PUBLIC_URL` (by default **http://127.0.0.1:8787**) and sign in. Invite other people from
   **your name → Account → Admin**.

### Developing

`npm run dev` runs the API server (port 8787, restarts on changes) and Vite (port 5173, hot reload) together. Open
**http://127.0.0.1:5173**, and add `TRUSTED_ORIGINS=http://127.0.0.1:5173` to `.env` so sign-in works from there.
After changing `server/db/schema.ts`, run `npm run db:generate` to write a migration; it's applied on the next start.

---

## 3. Connecting to a model server

qt-chat doesn't run the AI model itself. It connects to a server over the **OpenAI-compatible API**, which almost
every model server supports.

### What the server needs

| App feature | Server requirement |
| --- | --- |
| Chat, streaming, Stop | `POST /v1/chat/completions` with streaming (**required**) |
| Model detection, **Test connection** | `GET /v1/models` (**required**) |
| Thinking panel | A reasoning parser, so the reasoning arrives in `reasoning` or `reasoning_content` |
| Thinking on/off switch | Support for `chat_template_kwargs.enable_thinking` (Qwen 3 models on vLLM) |
| 🌐 Search and 🐍 Python | Tool calling |
| Images | A vision model, with at least 4 images allowed per request |
| Exact context meter | vLLM's `/tokenize` endpoint. Without it, the meter estimates instead. |
| Speed and token stats | `stream_options.include_usage` |

### Recommended: vLLM

On the machine with the GPU:

```bash
vllm serve <your-model> \
  --api-key YOUR_KEY \
  --reasoning-parser qwen3 \
  --enable-auto-tool-choice --tool-call-parser qwen3_xml \
  --limit-mm-per-prompt '{"image":4}' \
  --max-model-len 131072
```

Then put that machine's address (plus `/v1`) and `YOUR_KEY` in `.env`.

### Other servers

Ollama (`http://localhost:11434/v1`), LM Studio (`http://localhost:1234/v1`), llama.cpp's `llama-server` and hosted
APIs such as OpenRouter also speak this API, so basic chat works with them. Thinking, tools and images depend on what
that server and model support.

### When the server address changes

Free Cloudflare tunnels (`…trycloudflare.com`) get a **new address every time they restart**. When that happens you'll
see **"Model server unreachable"** and a red **Offline** dot. To fix it, either:

- **In the app:** go to **Settings → Base URL**, paste the new address (with or without `/v1`), and click **Save**.
  The app writes it to `.env` and tests the connection.
- **Or in the file:** edit `QWEN_BASE_URL` in `.env`.

Either way there's no need to restart. The API key can only be changed in `.env`.

---

## 4. How to use qt-chat

### Chatting

Type in the box at the bottom and press <kbd>Enter</kbd>. Use <kbd>Shift+Enter</kbd> for a new line. The answer
streams in as it's written. Press the **■** button or <kbd>Esc</kbd> to stop it; this also stops the server working on it.

Answers support formatting, tables, code with syntax highlighting and a **Copy** button, and maths
(`$x^2$`, `$$\int f(x)\,dx$$`, `\(…\)`, `\[…\]`).

### The three switches under the message box

| Switch | What it does | When to use it |
| --- | --- | --- |
| 🧠 **Thinking** | The model reasons step by step first. Its reasoning streams into a **Thinking…** box, which folds away when the answer starts; click it to read the reasoning again. | Maths, logic, planning, tricky questions. Turn it off for fast, simple replies. |
| 🌐 **Search** | The model can search the web and read pages, then answers with **links to its sources**. A list above the answer shows every search and page; click one to see the results. | News, prices, recent events, anything after the model's training. |
| 🐍 **Python** | The model writes and runs Python in your browser and shows the results and charts. **Show code** reveals the code. | Calculations, statistics, analysing a CSV file, plotting. |

The switches apply to your next message. Set their defaults in **Settings**. The model decides on its own when a
search or Python run is actually needed, so having them on doesn't slow down simple questions.

### Attaching pictures and files

Click **📎**, **paste** (<kbd>⌘V</kbd>), or **drag files** onto the chat. Click a thumbnail to preview it; click ✕ to remove it.

- **Pictures** (PNG, JPEG, WebP, GIF): up to **4 per message**. Large pictures are shrunk automatically. Ask things like
  "what's in this photo?", "read the text in this screenshot" or "what's wrong with this chart?".
- **Documents:** **PDF**, **Word (.docx)**, and text or code files (`.txt`, `.md`, `.csv`, `.json`, `.py`, …). The
  text is pulled out on your computer and sent with your message, and each file shows an estimated size in tokens.
- **Scanned PDFs** are pictures of pages with no text inside. Take screenshots of the pages and attach those instead.
- With **Python** on, attached files are also available to the code, so "make a chart from the CSV I attached" works.

The server accepts at most **4 pictures per request across the whole chat**. Older pictures are dimmed and replaced by a
short note, so the model only sees the 4 newest.

### Managing conversations

- **New chat:** the **New chat** button or <kbd>⌘K</kbd>.
- **Search:** the search box at the top of the sidebar looks through titles and messages.
- **Rename / Delete:** hover over a chat in the sidebar. New chats are titled automatically from your first message.
- **Export:** the menu in the chat header saves the chat as **Markdown** (easy to read, reasoning folded in) or
  **JSON** (complete data).

Chats are saved in **this browser on this computer**. Another browser, a private window, or clearing site data
won't show them, so export the ones you want to keep.

### Message actions

Hover over a message:

- **Copy:** copies the text.
- **Regenerate** (latest answer): asks again for a new answer.
- **Edit** (your messages): change the message and resend. Everything after it is replaced.

Under each answer you'll see its speed (**tokens/second**), token counts and thinking time. Hover over them for
details. A `~` means an estimate, because the answer was stopped early.

### System prompt: giving the model instructions

A system prompt is a standing instruction for a chat, e.g. *"You are a patient maths tutor. Answer in simple English."*

- **For one chat:** click **System prompt** in the chat header.
- **For all new chats:** **Settings → Default system prompt**.

### The context meter (the ring at the top right)

The model can only take in a limited amount of text at once (131,072 tokens, roughly 90,000 words), and every message
re-sends the whole chat. The ring shows how full the current chat is:

- **Under 75%:** all good.
- **At 75%:** a banner offers **Summarise older messages**. The model writes compact notes covering everything except
  the last 4 messages, and those notes replace the old messages. The old messages stay on screen, faded, with
  **Show summary** and **Undo**.
- **At 100%:** sending is blocked until you summarise, or you can start a new chat.

### Settings

| Setting | What it does |
| --- | --- |
| **Base URL** + **Save** / **Test connection** | Where the model server is, and a check that it answers |
| **Thinking / Search / Python by default** | Which switches start on in new messages. Also shows whether the search engine is running. |
| **Temperature / top_p** (separately for thinking on and off) | Creativity. The defaults are the model maker's recommended values: 0.6 / 0.95 with thinking and 0.7 / 0.8 without. |
| **max_tokens** | Longest answer allowed (default 4096). Raise it if long answers get cut off. |
| **Default system prompt** | Instructions added to every new chat |
| **Theme** | Dark, light, or follow your computer |

### Keyboard shortcuts

| Keys | Action |
| --- | --- |
| <kbd>Enter</kbd> | Send |
| <kbd>Shift+Enter</kbd> | New line |
| <kbd>⌘K</kbd> (<kbd>Ctrl+K</kbd> on Windows and Linux) | New chat |
| <kbd>Esc</kbd> | Stop the answer, or close a dialog |

---

## 5. Web search setup

Web search uses [SearXNG](https://github.com/searxng/searxng), a free, open-source search engine that collects results
from Google, Bing, DuckDuckGo, Wikipedia and others. It is installed **inside this folder** and only reachable from your
computer. No account or API key is needed.

One-time setup:

```bash
brew install uv          # a Python tool manager (Linux: see docs.astral.sh/uv)
npm run search:setup     # downloads SearXNG into ./searxng (about 150 MB)
```

After that, `npm run dev` starts the search engine automatically. **Settings** shows whether it's running.
Run `npm run search:setup` again any time to update it.

Good to know:

- If a search engine temporarily blocks SearXNG, the model is told which engines failed and usually rephrases the
  search. Its log is in `searxng/searxng.log`.
- The model can only open **public web pages**. It can't reach your computer, your home network or private addresses,
  so a malicious page can't trick it into reading local things. PDFs linked from web pages can't be read.
- To use a SearXNG server somewhere else instead, set `SEARXNG_URL` in `.env`. It must have the JSON format enabled.

---

## 6. Using it in VS Code

You can use the same model for coding in VS Code with the free **Continue** extension.

1. Install [VS Code](https://code.visualstudio.com) (`brew install --cask visual-studio-code`).
2. In VS Code, open **Extensions** (<kbd>⌘⇧X</kbd>), search **Continue**, and install it.
3. Create the file `~/.continue/config.yaml` with:

   ```yaml
   name: qt-chat
   version: 1.0.0
   schema: v1
   models:
     - name: Qwen 3.8 (fast)
       provider: openai
       model: qwen3.8-27b-obliterated        # your server's model id
       apiBase: http://127.0.0.1:5173/api    # qt-chat's local proxy
       apiKey: handled-by-local-proxy        # the real key stays in .env
       roles: [chat, edit, apply]
       capabilities: [tool_use, image_input]
       defaultCompletionOptions:
         contextLength: 131072
         maxTokens: 4096
         temperature: 0.7
         topP: 0.8
       requestOptions:
         extraBodyProperties:
           chat_template_kwargs:
             enable_thinking: false
     - name: Qwen 3.8 (thinking)
       provider: openai
       model: qwen3.8-27b-obliterated
       apiBase: http://127.0.0.1:5173/api
       apiKey: handled-by-local-proxy
       roles: [chat]
       capabilities: [tool_use, image_input]
       defaultCompletionOptions:
         contextLength: 131072
         maxTokens: 8192
         temperature: 0.6
         topP: 0.95
   ```

4. Make sure **`npm run dev` is running**, because VS Code goes through qt-chat to reach the model. A server address
   changed in qt-chat's Settings applies to VS Code too.

How to use it:

- **Chat:** <kbd>⌘L</kbd> opens the Continue panel. Pick a model at the bottom. Select code first to ask about it.
- **Edit code:** select code, press <kbd>⌘I</kbd>, and describe the change, e.g. "add error handling".
- **Add context:** type `@` to include files, folders or the whole codebase.
- **Agent mode:** lets the model read and edit files itself. It asks before each change.

Use **fast** for everyday work and **thinking** for hard problems.

---

## 7. Troubleshooting

| What you see | What it means | What to do |
| --- | --- | --- |
| **"Model server unreachable"** / red **Offline** dot | The model server is down, or its address changed | Check the server. If it has a new address, paste it into **Settings → Base URL → Save**. |
| **"API key rejected (401)"** | The key in `.env` is wrong | Fix `QWEN_API_KEY` in `.env`. No restart needed. |
| **"Configuration problem"** (QWEN_API_KEY is not set) | The key line is missing or empty | Add it to `.env`. Use `none` if the server has no key. |
| **"Local proxy not responding"** / the page won't load | `npm run dev` isn't running | Run `npm run dev` in the project folder and keep the window open. |
| `npm: command not found` | Node.js isn't installed | `brew install node`, then reopen Terminal |
| Errors mentioning `--experimental-strip-types` or `.ts` files | Node is too old | Update to Node 22.6 or newer |
| Port 5173 already in use | qt-chat is already running in another window | Use that one, or close it first |
| 🌐 Search shows a yellow dot / "search engine not running" | SearXNG isn't installed or didn't start | `npm run search:setup`, then restart `npm run dev`. See `searxng/searxng.log`. |
| A search finds nothing | Public engines are temporarily throttling SearXNG | Try again in a few minutes, or rephrase |
| Python is slow the first time | It downloads about 15 MB once | Wait. Later runs are fast because the browser caches it. |
| Python "timed out after 90s" | A run took over 90 seconds | Ask for a simpler or smaller computation |
| PDF "has no selectable text" | It's a scanned PDF | Attach screenshots of the pages instead |
| Older pictures look dimmed | Server limit: 4 pictures per request | Only the 4 newest are sent. Start a new chat for a fresh set. |
| Answers stop mid-sentence | They hit `max_tokens` | Raise **max_tokens** in Settings, or say "continue" |
| "This chat no longer fits in the context" | The context window is full | Click **Summarise older messages**, or start a new chat |
| A PDF or Word file fails with "Outdated Optimize Dep" | The app was started before `npm install` finished | Stop `npm run dev` and start it again |
| My chats are gone | Different browser, private window, or cleared site data | Chats live in one browser. Use **Export** to back them up. |

---

## 8. Privacy and security

- **Your API key stays on your computer.** It's only in `.env`, and a small local proxy adds it to requests. The web
  page never sees it. `.env` is excluded from git, and the app saves it as readable only by your user account.
- **Only your computer can open the app.** It listens on `127.0.0.1`, so other devices on your Wi-Fi can't reach it,
  and it rejects requests from other websites so they can't use your key through it.
- **Your chats are stored in your browser** (IndexedDB), not in the cloud. They go to the model server only when you
  send a message.
- **What leaves your computer:**
  - Messages, attachments and tool results go to **your model server**.
  - Search queries go to public search engines through SearXNG.
  - Python downloads its runtime from `cdn.jsdelivr.net` the first time.
- **Python runs in a browser sandbox.** It can't see files on your computer, only the ones you attach to the chat.
- **For whoever runs the model server:** protect it with `--api-key`. If it's on the public internet, put a reverse
  proxy in front that only allows `/v1/*`, because vLLM's other endpoints (such as `/tokenize` and `/invocations`)
  don't check the key.

---

## 9. Sharing qt-chat with someone

Each person runs their own copy on their own computer. To share it:

1. **Send the code without your secrets or downloaded files.** From the folder that contains `qt-chat`, run:

   ```bash
   zip -r qt-chat.zip qt-chat -x 'qt-chat/node_modules/*' 'qt-chat/.env' \
     'qt-chat/searxng/src/*' 'qt-chat/searxng/.venv/*' 'qt-chat/searxng/settings.yml' \
     'qt-chat/dist*' '*.log' '*.DS_Store'
   ```

2. **Send the server address and key separately**, through a private message and never in the zip or a public repo.
3. They follow [section 2](#2-install-and-run).

> ⚠️ **Never share your `.env` file.** It contains the key to the model server. If it leaks, ask the server owner to
> change the key.

---

## 10. Limits at a glance

| Thing | Limit |
| --- | --- |
| Context (chat memory) | 131,072 tokens, with a summarise option at 75% |
| Answer length | `max_tokens`, 4096 by default (adjustable) |
| Pictures | 4 per message, and 4 per request across the whole chat |
| Picture size | Shrunk automatically above 2048 px or 3 MB |
| Web page text read | 12,000 characters per page |
| Search results per search | 8 |
| Tool rounds per answer (searches and Python runs) | 8 |
| Python run time | 90 s per run (240 s for the very first, which includes the download) |

---

## 11. For developers

### Scripts

```bash
npm run dev           # app + local proxy at http://127.0.0.1:5173 (opens the browser)
npm run build         # type-check + production build into dist/
npm run preview       # serve the build (proxy included) at http://127.0.0.1:4173
npm run typecheck     # TypeScript check only
npm run test:stream   # streaming-parser tests, offline and against the real server
npm run test:stream -- --proxy http://127.0.0.1:5173   # the same, through the running proxy
npm run search:setup  # install or update the local SearXNG search engine
```

`npm run test:stream` runs TypeScript directly, so it needs Node 23.6+ (or Node 22.6+ with
`--experimental-strip-types`).

### How it works

```
                   ┌──────────────── your computer ────────────────┐
 browser (React) ──┤ /api/*        ─▶ local proxy ── + API key ──▶ │──▶ model server  (QWEN_BASE_URL)
                   │ /local/config ─▶ read / update .env           │
                   │ /local/tokenize ─▶ exact token counts         │──▶ model server  /tokenize
                   │ /local/tools/web_search ─▶ SearXNG :8888      │──▶ public search engines
                   │ /local/tools/fetch_page ─▶ page reader        │──▶ public web pages
                   │ Python ─▶ Pyodide in a Web Worker (browser)   │
                   └───────────────────────────────────────────────┘
```

- The **local proxy** is a Vite plugin, so `npm run dev` runs both the app and the proxy. It re-reads `.env` on every
  request, picks the model from `/v1/models` (cached for 60 s), streams responses straight through, and turns server
  errors into clear messages: `auth` (401/403), `down` (502–504, 520–530 or network), `config` and so on.
- **Tool use runs in the browser:** the model asks for a tool, the app runs it (on the proxy for web tools, in a Web
  Worker for Python), sends the result back, and repeats for up to 8 rounds.
- **The model never sees earlier reasoning.** Previous answers are sent back as their final text only.

### Project layout

```
qt-chat/
├── .env / .env.example     server address + key (.env is secret and git-ignored)
├── index.html              page shell
├── vite.config.ts          dev server config + proxy plugin
├── server/                 runs in Node on your computer
│   ├── proxy.ts            /api, /local/* routes, error mapping, origin checks
│   ├── tools.ts            web_search (SearXNG) + fetch_page (with SSRF guards, Readability)
│   └── searxng.ts          starts and stops the local SearXNG
├── src/                    the browser app (React 19 + TypeScript + Tailwind 4)
│   ├── App.tsx             state, sending, streaming + tool loop, shortcuts
│   ├── types.ts            shared types
│   ├── components/         Sidebar, ChatView, Composer, Message, ThinkingPanel, Markdown,
│   │                       Attachments, ToolSteps, ContextMeter, SettingsDialog, icons
│   └── lib/
│       ├── sse.ts          streaming (SSE) parser, shared with the tests
│       ├── api.ts          talks to the proxy, error descriptions
│       ├── attachments.ts  images, PDF/DOCX/text extraction, building API messages
│       ├── tools.ts        tool definitions + instructions for the model
│       ├── python.ts       Python worker manager
│       ├── python.worker.ts Pyodide runtime
│       ├── context.ts      token counting + summarising
│       ├── store.ts        IndexedDB chats + settings
│       ├── export.ts       Markdown / JSON export
│       └── util.ts         small helpers
├── scripts/
│   ├── test-stream.ts      parser + live API tests
│   └── setup-searxng.sh    SearXNG installer
└── searxng/                local search engine (created by search:setup, git-ignored)
```

### Built with

[React](https://react.dev), [Vite](https://vite.dev), [Tailwind CSS](https://tailwindcss.com),
[react-markdown](https://github.com/remarkjs/react-markdown), [KaTeX](https://katex.org),
[highlight.js](https://highlightjs.org), [PDF.js](https://mozilla.github.io/pdf.js/),
[mammoth](https://github.com/mwilliamson/mammoth.js), [Pyodide](https://pyodide.org),
[SearXNG](https://github.com/searxng/searxng), [Mozilla Readability](https://github.com/mozilla/readability),
[idb-keyval](https://github.com/jakearchibald/idb-keyval).
