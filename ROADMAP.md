# qt-chat roadmap

**Goal:** our own Open WebUI, built by us. qt-chat becomes a team AI platform: one place where 10–50 people chat with
our self-hosted model, with accounts, an admin panel, a phone app, and coding agents you can watch and steer from your
phone.

This document is the plan. It records where we are, where we're going, the decisions made, the ones still open, and
what "done" means for each phase.

---

## Contents

1. [Where we are (v0.1)](#1-where-we-are-v01)
2. [Principles](#2-principles)
3. [Target architecture](#3-target-architecture)
4. [Decisions](#4-decisions)
5. [Phase 0: Foundations](#phase-0-foundations)
6. [Phase 1: Server, accounts and synced chats](#phase-1-server-accounts-and-synced-chats)
7. [Phase 2: Admin panel](#phase-2-admin-panel)
8. [Phase 3: Deploy on the GPU server + phone app](#phase-3-deploy-on-the-gpu-server--phone-app)
9. [Phase 4: Coding sessions (qt-runner)](#phase-4-coding-sessions-qt-runner)
10. [Phase 5: Team features](#phase-5-team-features)
11. [Phase 6: Native app (only if needed)](#phase-6-native-app-only-if-needed)
12. [Cross-cutting work](#cross-cutting-work)
13. [Risks](#risks)
14. [Open questions](#open-questions)
15. [Milestone checklist](#milestone-checklist)

---

## 1. Where we are (v0.1)

A single-user app that runs on one computer. See the [README](README.md).

| Area | Status |
| --- | --- |
| Streaming chat, Stop, thinking panel with on/off switch | ✅ |
| Images (4 per request) and documents (PDF, DOCX, text) | ✅ |
| Web search through a private SearXNG + page reader with SSRF guards | ✅ |
| Python in the browser (Pyodide), with charts and attached files | ✅ |
| Context meter with exact token counts, summarise, undo | ✅ |
| Conversations sidebar, export, system prompts, settings | ✅ |
| Local proxy that keeps the API key out of the browser | ✅ |
| VS Code through Continue, using the same proxy | ✅ |
| Accounts, multiple users, sync across devices | ❌ chats live in one browser's IndexedDB |
| Use from a phone or another computer | ❌ the app only listens on 127.0.0.1 |
| Admin controls, limits, usage tracking | ❌ |
| Coding agents | ❌ (Continue in VS Code only) |

**Main limitation:** the "server" is a Vite dev-server plugin, and all state is in the browser. Everything below
starts by fixing that.

---

## 2. Principles

1. **Built for our model, not every model.** Get the details right for Qwen on vLLM (thinking, sampling, image
   limits, tool parser) before going generic.
2. **Secrets stay on the server.** API keys, the model URL and the database never reach the browser or phone.
3. **Secure by default.** Invite-only, least privilege, and every risky feature off unless an admin turns it on.
4. **Nobody runs code on someone else's machine.** Coding agents run on their owner's computer (see Phase 4).
5. **One codebase, every screen.** The same React app on desktop, phone (PWA) and tablet.
6. **Boring, proven tech.** TypeScript end to end, SQLite, a well-known auth library. No hand-rolled crypto.
7. **Ship in usable slices.** Every phase ends with something the team can use, not a half-migrated app.
8. **Runs without root.** The GPU server is shared and we don't have Docker access (yet), so everything must install
   and run as a normal user.

---

## 3. Target architecture

```
                         Cloudflare (DNS, TLS, optional Access gate)
                                       │
 Phone (PWA) ─┐                        │ named tunnel (cloudflared, outbound only)
 Browser     ─┼── https://chat.<domain> ┤
 VS Code     ─┘                        ▼
                    ┌──────────── GPU server (cvitrk) ─────────────┐
                    │                                              │
                    │  qt-chat server (Node + Hono)                │
                    │   ├─ serves the built React app (SPA + PWA)  │
                    │   ├─ /api/auth/*     accounts, sessions      │
                    │   ├─ /api/chats/*    chats, messages, files  │
                    │   ├─ /api/generate   streaming, tool loop    │──▶ vLLM at http://127.0.0.1:8000
                    │   ├─ /api/admin/*    users, limits, usage    │      (local only, never public)
                    │   ├─ /api/runner/*   WebSocket relay         │──▶ SearXNG at 127.0.0.1:8888
                    │   └─ /v1/*           OpenAI-compatible API    │
                    │                      with per-user keys      │
                    │  SQLite database + files/ (uploads)          │
                    └──────────────────────────────────────────────┘
                                       ▲
                                       │ outbound WebSocket
                    ┌──────────────────┴───────────────┐
                    │ qt-runner on a teammate's laptop │
                    │ (OpenCode / Qwen Code in a repo) │
                    └──────────────────────────────────┘
```

Key changes from today:

- **A real server** replaces the Vite plugin, and runs in production as one Node process.
- **The database** holds users, chats, usage and settings, so every device sees the same chats.
- **Generation runs on the server.** Closing the browser doesn't kill a reply, and a phone can reconnect and pick up
  a stream that's still running.
- **The model is reached on localhost.** The public Cloudflare quick tunnel to vLLM goes away, which also closes the
  hole where `/tokenize` and `/invocations` work without a key.
- **Per-user API keys** on `/v1/*` let teammates use the model from VS Code and scripts, with their usage tracked
  and limited like chat.

---

## 4. Decisions

| Topic | Decision | Notes |
| --- | --- | --- |
| Hosting | **The GPU server** (`cvitrk`) | Always on, and right next to the model |
| Audience | **Team, 10–50 people** | Invite-only accounts |
| Remote access | **Own domain + Cloudflare named tunnel** (recommended) | Tailscale is awkward for 50 people. Optionally add Cloudflare Access (an email-code gate, free for up to 50 users) in front. |
| Coding agents | **Run on each user's own computer**, via `qt-runner` (recommended) | No shared-machine risk. The server only relays. |
| Language | TypeScript everywhere | One language for the app, server and runner |
| Server framework | Hono on Node | Small, fast, good streaming and WebSocket support |
| Database | SQLite (WAL mode) + Drizzle ORM and migrations | One file, easy backups. Postgres later only if needed. |
| Auth | Better Auth (email + password, passkeys, admin plugin) | Proven library; no hand-rolled session or crypto code |
| Phone | PWA first | Native app only if the PWA can't do something we need |
| Process manager | `systemd --user` (or pm2) | No root needed |
| Containers | Optional, not required | `docker ps` → permission denied, see [Phase 3](#phase-3-deploy-on-the-gpu-server--phone-app) |

---

## Phase 0: Foundations

*Goal: a safe base to build on.*

- [x] Git repository, `.env` and secrets ignored
- [x] Push to GitHub (`pratyushkjena/qwentucky-chat`, private)
- [ ] GitHub Actions CI: install, typecheck, build, and the offline streaming-parser tests on every push
- [ ] Branches: `main` always works, feature branches with pull requests
- [ ] Split `scripts/test-stream.ts` into offline tests (in CI) and live tests (run by hand)
- [ ] Add a `CONTRIBUTING.md`: setup, code style, how to run tests
- [ ] Decide the license (private and internal for now)

**Done when:** every push runs CI, and anyone on the team can clone the repo and run it using the README.

---

## Phase 1: Server, accounts and synced chats

*Goal: qt-chat works with logins, and chats follow you across devices. Built and tested on the Mac first.*

> **Status (2026-11-07): done and live on the GPU server.** Built directly on the server (`phase-1`
> branch). Differences from the plan below: the public address is an ngrok tunnel (the campus firewall blocks
> Cloudflare's port 7844); summarise and the context meter still go through the model passthrough from the browser;
> the model's own key is accepted on `/v1` as a legacy admin key. Hosting guide: [docs/SERVER.md](docs/SERVER.md).
> Not done: email-based password reset (needs SMTP); auto-start services are written (`deploy/`) but need
> installing by hand.

### 1.1 Standalone server

- Move `server/proxy.ts`, `server/tools.ts` and `server/searxng.ts` out of the Vite plugin and into a Hono app
  (`server/index.ts`).
- Development: Vite serves the frontend and proxies `/api` to the Hono server. Production: Hono serves `dist/` and the API.
- Configuration via `.env`: `MODEL_BASE_URL`, `MODEL_API_KEY`, `DATABASE_PATH`, `PUBLIC_URL`, `SESSION_SECRET`,
  `SEARXNG_URL`. The old `QWEN_*` names keep working as aliases.
- Health endpoint `/healthz` for monitoring.

### 1.2 Database (SQLite + Drizzle)

| Table | Holds |
| --- | --- |
| `users` | id, email, name, role (`admin` / `member`), status (`active` / `disabled`), created_at |
| `sessions`, `accounts`, `passkeys` | Managed by Better Auth |
| `invites` | token (hashed), email, role, created_by, expires_at, used_at |
| `conversations` | id, user_id, title, system_prompt, summary (JSON), pinned, archived, timestamps |
| `messages` | id, conversation_id, role, content, reasoning, tool_steps (JSON), stats (JSON), parent_id, timestamps |
| `files` | id, user_id, message_id, kind, name, mime, size, path on disk, extracted text, width/height |
| `usage_events` | user_id, conversation_id, prompt/completion tokens, duration, source (`chat` / `api` / `runner`), at |
| `api_keys` | user_id, name, hash, prefix, last_used_at, revoked_at |
| `settings` | global key → value (model URL, defaults, feature flags) |
| `user_settings` | user_id → preferences (theme, default toggles, sampling) |
| `audit_log` | actor, action, target, details, ip, at |

- Uploaded files go on disk under `data/files/<user>/<id>`, never in the database. Documents keep their extracted
  text for re-sending.
- `parent_id` on messages leaves room for branching later (keeping old versions after edit or regenerate).
- Nightly backup: `sqlite3 .backup` plus the files folder, keeping 14 days.

### 1.3 Accounts

- **Invite-only:** an admin creates an invite link (single use, expires in 7 days, carries a role). There is no public sign-up.
- **First run:** `npm run create-admin` creates the first admin from the command line.
- Email + password (hashed by Better Auth), plus **passkeys** for Face ID / Touch ID / Windows Hello.
- Sessions in secure, httpOnly, SameSite cookies. The session list shows "signed in on iPhone, Chrome on Mac…" with
  a sign-out button for each.
- Login rate limiting and lockout after repeated failures.
- **Password reset:** without an email service, an admin generates a one-time reset link. Email resets come later,
  if we add SMTP.

### 1.4 Generation moves to the server

- The browser sends `POST /api/chats/:id/messages`. The server builds the prompt (system prompt, summary, image
  limit, no old reasoning), calls vLLM, and **saves the reply as it streams**.
- The browser receives the stream over SSE. If it disconnects, generation continues, and reopening the chat (on any
  device) **resumes the live stream** and then shows the saved result.
- Stop works from any device (`POST /api/generations/:id/stop`).
- **Tool loop:** web search and page fetching run on the server. Python stays in the browser (Pyodide) for now: the
  server pauses the reply and asks the open client to run the code. Python on the server needs a sandbox (gVisor,
  Firecracker or containers), which is an open question.
- The exact context meter (`/tokenize`) and summarise move server-side unchanged.

### 1.5 Frontend changes

- A login page, invite acceptance page, and account page (password, passkeys, sessions, API keys).
- `src/lib/store.ts` switches from IndexedDB to the API, with local caching for speed. Optimistic updates keep it
  fast.
- **Importer:** on first login, the app finds chats in the browser's old IndexedDB and offers to upload them (plus
  JSON import from Export files).

### 1.6 Per-user API keys (`/v1/*`)

- Each user can create keys in their account page. The server checks the key, enforces that user's limits, logs usage,
  and forwards the request to vLLM.
- VS Code (Continue) then points at `https://chat.<domain>/v1` with a personal key, so teammates don't need the app
  running locally.

**Done when:** two people log in on two browsers, each sees only their own chats, a chat started on the Mac shows up
(still streaming) on a second device, and old IndexedDB chats import cleanly.

---

## Phase 2: Admin panel

*Goal: you control who uses what, and how much.*

| Section | Features |
| --- | --- |
| **Dashboard** | Active users today, messages and tokens over time, tokens/s, model server health (up/down, queue, GPU memory if vLLM exposes it), recent errors |
| **Users** | List, search, invite, change role, disable/enable, reset password (link), sign out all sessions, delete (with data export) |
| **Permissions** | Per user or per group: Search, Python, image upload, API keys, coding sessions, max context, max tokens per reply |
| **Limits** | Tokens per day, requests per minute, concurrent generations per user, max upload size; a global concurrency cap to protect the GPU |
| **Usage** | Per-user and per-day tables and charts, CSV export |
| **Model** | Base URL, key, test connection, default sampling, default system prompt, which models are visible |
| **Search** | SearXNG status, enable/disable, engine list |
| **Sessions** | Live generations and coding sessions, with force-stop |
| **Audit log** | Logins, invites, role changes, settings changes, admin actions; filterable |
| **Announcements** | A banner for everyone, e.g. "Model restarting at 18:00 IST (12:30 UTC)" |

- **Fair queueing:** when the GPU is busy, requests queue per user (round-robin), so one heavy user can't starve the
  rest. The UI shows "Queued, 2 ahead of you".
- **Groups** (optional, at the end of the phase) for permissions by team.
- Admin pages are only served to admins, and every admin API checks the role on the server.

**Done when:** an admin can invite someone, cap them at N tokens per day, see their usage, disable Python for them,
and force-stop their generation, with each action in the audit log.

---

## Phase 3: Deploy on the GPU server + phone app

*Goal: the team uses it at `https://chat.<domain>` from any device.*

### 3.1 Server setup (no root needed)

`docker ps` on `cvitrk` currently returns *permission denied*, so the plan doesn't depend on Docker.

- **Node** via `fnm` or `nvm` in the home directory. **SearXNG** via `uv` (the same `npm run search:setup` script).
- **qt-chat** built with `npm run build`, run with `node server/index.js` under `systemd --user` (with
  `loginctl enable-linger` so it survives logout; this needs the admin once) or **pm2** if linger isn't allowed.
- **cloudflared** (a single binary, no root) running a **named tunnel** to `127.0.0.1:<port>`. A named tunnel's
  address doesn't change like the quick tunnel's does.
- **vLLM** is reached at `http://127.0.0.1:8000`. Remove its public quick tunnel once qt-chat is live.
- `deploy.sh`: `git pull`, `npm ci`, `npm run build`, run migrations, restart the service, then check `/healthz`.
- Logs go to journald or pm2, with log rotation.

**Docker (optional):** we administer `cvitrk`, so run `sudo usermod -aG docker pratyush.jena` and log out and back
in. Docker group membership is effectively root, so only add trusted accounts. Containers mainly help with sandboxed
server-side Python (Phase 5).

**Before going live:** check that the network `cvitrk` sits on allows an outbound Cloudflare tunnel and a public
service (some institute networks have rules about this).

### 3.2 Domain and access

- Buy a domain (about $10/year at Cloudflare Registrar) and point it at the named tunnel: `chat.<domain>`.
- TLS is handled by Cloudflare.
- **Optional extra gate:** Cloudflare Access with email one-time codes for an allowlist (free for up to 50 users),
  so strangers never see the login page.
- Security headers: CSP, HSTS, frame-ancestors, a strict CORS allowlist. The Origin checks stay.

### 3.3 Phone app (PWA)

- A responsive layout: collapsible sidebar, bottom composer, large touch targets, safe-area insets.
- A web app manifest and icons, so it installs to the home screen ("Add to Home Screen" on iPhone, "Install app" on
  Android) and opens full-screen.
- A service worker caches the app shell, so it loads instantly and shows recent chats offline (read-only).
- **Push notifications** (Web Push with VAPID keys): "reply ready" for long answers, admin alerts, and coding-agent
  approvals (Phase 4). On iPhone these need the app installed on the home screen (iOS 16.4 or later).
- Camera button for photos, paste and share-sheet support for files.

**Done when:** a teammate on an iPhone and one on Android install the app from `chat.<domain>`, log in with a
passkey, chat with images, and get a push notification when a reply finishes.

---

## Phase 4: Coding sessions (qt-runner)

*Goal: start a coding agent on your laptop, then watch, guide and approve it from your phone.*

### How it works

1. A teammate installs `qt-runner` on their own computer (`npx qt-runner` or a single binary).
2. They **pair** it once: the app shows a code, they type `qt-runner pair ABCD-1234`, and the runner stores a
   device token.
3. The runner keeps an **outbound** WebSocket open to the qt-chat server, so no ports open on the laptop and it works
   behind any Wi-Fi.
4. In the app (desktop or phone) they pick their device and an **allowed project folder**, then start a session.
5. The runner starts the agent in that folder and streams everything back: messages, file diffs, commands, output.
6. When the agent wants to edit a file or run a command, the user gets an **approval request** (push notification on
   the phone) with the diff or command and **Approve / Deny / Always allow this**.
7. Sessions keep running when the phone is closed. Reopening shows the full history and the live state.

### Agent engine

- **First choice: our own agent, `qwentucky-code`** (see below). The runner starts it with `qt-code serve` and uses its
  HTTP + SSE API, so we get structured events (messages, diffs, tool calls, permission requests) and own both ends.
- **Second choice: OpenCode** in server mode (MIT, HTTP API with an event stream and permission system), if our fork
  stalls.
- **Fallback: any CLI agent in a terminal** (Aider, etc.) through a PTY, shown with xterm.js. It's less structured,
  but works with any tool.
- The agent talks to the model through qt-chat's `/v1` with the user's own API key, so usage and limits apply.

### Our agent: qwentucky-code (a fork of Qwen Code)

[Qwen Code](https://github.com/QwenLM/qwen-code) is a TypeScript coding agent (Apache-2.0; started from Gemini CLI,
independent since v0.1) with a headless mode (`-p`), a daemon with an HTTP + SSE API (`serve`), and a TypeScript SDK.
We fork it and make it ours.

**qt-work (2026-11-11):** remote control of terminal sessions is built: `qt --remote` mirrors a session to `/work`
in the web app (live transcript, prompts, images, approvals), using qt-code's dual output and an outbound HTTPS
bridge instead of a separate runner. Starting new sessions from the web (the `qt-code work` background service)
is the next step. See `docs/qt-code.md`.

**Status (2026-11-11):** steps 1–4 and 6 built and tested against a test server: fork on Qwen Code v0.27.2,
`qt-code login` pairing (`/device`), agent concurrency gate and `agent` usage source. Spike result: tool calls,
reasoning and subagents work on the 27B model; heavy thinking makes multi-step turns slow (~40 tok/s), so
tuning thinking for subagents is next. See `docs/qt-code.md`.

- **Names:** repo and npm package `qwentucky-code`; commands `qt-code` and the short alias `qt`. Requires Node 22+.
- **Fork hygiene:** keep an `upstream` remote and merge about monthly. Keep our changes small and in few files
  (branding, defaults, a provider module) so merges stay cheap. Keep `LICENSE` and `NOTICE`, and note our changes.

Steps:

1. **Spike (before forking):** run stock Qwen Code against qt-chat's `/v1` with a personal API key. Check tool-call
   parsing through llama-server (`--jinja`), that `reasoning_content` (`--think deepseek`) is handled and doesn't leak,
   behaviour within the shared 131k KV pool, and whether the 27B model finishes a real multi-step edit. Whatever
   breaks becomes the fork's to-do list.
2. **Fork and rebrand:** repo, binary names, config folder (`~/.qwentucky-code`), banner.
3. **Make it ours:**
   - `qt-code login`: pairing code → personal API key from qt-chat (same flow as runner pairing). No env vars.
   - Default provider is qt-chat `/v1`, model `qwen3.8-27b`; works right after install.
   - Hide Qwen-account sign-in; telemetry off by default; nothing goes to outside services.
   - Tuned for our model: shorter system prompt, Qwen sampling defaults, compression threshold, tool-output limits.
   - Send `X-Client: qwentucky-code` so the admin dashboard can split agent usage from chat usage.
4. **Distribute:** `npm i -g github:pratyushkjena/qwentucky-code` (or a release tarball) first; single binary later.
   Document in `docs/qt-code.md`.
5. **Runner integration:** qt-runner starts `qt-code serve` on loopback only, with `QWEN_SERVER_TOKEN` and
   `--require-auth` (without them any local process can run code through it), and relays its SSE events over the
   outbound WebSocket. Its permission requests become the approve/deny cards and push notifications.
6. **Protect GPU capacity:** agent sessions use much more context than chat, and the 4 slots share one KV pool. Add
   a per-user and global concurrency limit for agent traffic, possibly a dedicated slot.

### Safety model

- Code only ever runs on the **user's own machine**, never on the GPU server or anyone else's computer.
- Only folders the user allowed in the runner's config can be used.
- Admins decide who may use coding sessions (Phase 2 permissions).
- Approvals are required by default for file writes and commands. "Always allow" is per session, per command
  pattern.
- Every session is logged: who, which device, which folder, which commands. A kill switch is available from the phone
  and the admin panel.
- Device tokens can be revoked at any time.

### UI

- Sessions list: device, project, status (running / waiting for approval / done / error).
- Session view: chat with the agent, file-change cards with diffs, command cards with output, approve and deny
  buttons, Stop.
- Phone: a compact layout, with push notifications for "needs approval", "finished" and "error".

**Done when:** you start a session on your Mac from your phone, ask it to fix a bug in a repo, approve its edit from
the lock-screen notification, and see the passing test run.

---

## Phase 5: Team features

Pick based on what the team asks for most.

| Feature | Description | Needs |
| --- | --- | --- |
| **Knowledge bases** | Upload document collections (handbooks, papers, code docs) and chat across them with citations | An embedding model on vLLM (e.g. a small Qwen embedding model), `sqlite-vec` for vector search, chunking, re-ranking |
| **Shared prompts and assistants** | Reusable system prompts and assistant presets ("Paper reviewer", "SQL helper"), shared with the team | — |
| **Chat sharing** | A read-only link to a chat, visible to logged-in teammates | — |
| **Folders, tags, pins, archive** | Organise lots of chats | — |
| **Branching** | Keep every version after edit or regenerate, and switch between them | `parent_id` (already in the schema) |
| **Multiple models** | A model picker if we serve more than one, with per-model defaults | — |
| **Voice** | Speak your message and hear the reply | Whisper for speech-to-text, plus a TTS model |
| **Server-side Python** | Python that keeps running with the phone closed, with real packages | A sandbox (gVisor, nsjail or containers) |
| **Memory** | Opt-in facts the assistant remembers about each user | Careful privacy controls |
| **Search improvements** | More sources (arXiv, GitHub, Scholar), caching, a domain allowlist | — |

---

## Phase 6: Native app (only if needed)

Only build this if the PWA falls short, e.g. if iOS push is unreliable, or we need background tasks or deeper
share-sheet integration.

- **Expo / React Native**, reusing the TypeScript API client and types.
- Internal distribution via TestFlight (iOS) and an APK or Play internal testing (Android).

---

## Cross-cutting work

### Security checklist

- [ ] Secrets only in `.env` on the server (`chmod 600`), never in git, the browser or logs
- [ ] Passwords and API keys hashed; API keys shown once
- [ ] Every API route checks the session and the user's permissions on the server
- [ ] CSRF protection (SameSite cookies + Origin checks), CSP and security headers
- [ ] Rate limits on login, generation and uploads
- [ ] File uploads: size limits, type checks, stored outside the web root, served with `Content-Disposition`
- [ ] The SSRF guards on `fetch_page` are kept and tested
- [ ] vLLM is only reachable on localhost; its public tunnel is removed
- [ ] Dependency updates (Dependabot) and `npm audit` in CI
- [ ] Backups tested by actually restoring them

### Responsible use

- The model is an "abliterated" build (safety training removed). As a team service, publish a short **usage policy**,
  keep the audit log, and let admins review flagged usage.
- Be clear with users about what is logged: usage counts always; message content is stored for their chat history,
  and admins can't read it unless we decide otherwise. **Decide this before launch.**

### Testing

- Unit tests (Vitest): SSE parser, prompt building, image limits, tool-argument parsing, permissions.
- API tests: auth flows, access control (user A can't read user B's chats), limits.
- End-to-end tests (Playwright): login, chat, attachments, search, admin actions, mobile viewport.
- Live smoke test against the real model after each deploy.

### Observability

- Structured logs (pino) with request IDs.
- Metrics: request counts, latency, time to first token, tokens/s, queue length, errors. Shown in the admin
  dashboard first, with Prometheus or Grafana later if needed.
- Alerts (push notification to admins) when the model server is down or the error rate spikes.

### Documentation

- `README.md`: users and setup (exists).
- `ROADMAP.md`: this file.
- `docs/deploy.md`: GPU server deployment, written in Phase 3.
- `docs/admin.md`: admin guide, written in Phase 2.
- `docs/runner.md`: installing and pairing qt-runner, written in Phase 4.

---

## Risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Shared or institute server rules forbid public services | Can't deploy there | Ask first; fallback is a small VPS running qt-chat that reaches the GPU over a private tunnel |
| No root or Docker on the GPU server | Some tools unavailable | The plan is designed to run as a normal user |
| One GPU, many users | Slow replies at peak times | Fair queue, per-user limits, concurrency cap, "queued" status in the UI |
| The model server restarts or moves | Downtime | Health checks, admin alerts, the model URL editable in the admin panel |
| Coding agents doing damage | Lost work on someone's laptop | Runs only on the owner's machine, folder allowlist, approvals, git-friendly diffs |
| Account takeover | Data exposure | Passkeys, rate limits, session management, optional Cloudflare Access gate |
| Data loss | Lost chats | Nightly backups with tested restores; users can export |
| A 27B model is weaker than frontier models at long agent tasks | Disappointing coding sessions | Set expectations, keep tasks focused, make the model swappable |
| Scope creep | Nothing ships | Phases are independent and usable; finish one before starting the next |

---

## Open questions

1. **Domain name:** which one, and who owns or pays for it?
2. ~~**The GPU server:** who administers `cvitrk`?~~ **Answered:** we do. Next: add the deploy user to the `docker`
   group and run `loginctl enable-linger` (see [3.1](#31-server-setup-no-root-needed)).
3. **Privacy:** can admins read users' chats? (Recommendation: no, only usage numbers.)
4. **Retention:** keep chats forever, or auto-delete after N months?
5. **Server-side Python:** is it worth a sandbox, or is browser Python enough?
6. **Branding:** is "qt-chat" the final name, or should we rename the GitHub repo (`qwentucky-chat`) to match?
7. **Who else contributes code,** and do we want pull-request reviews?

---

## Milestone checklist

- [ ] **M0:** repo on GitHub, CI green
- [ ] **M1:** server + SQLite + login working locally; chats synced across two browsers
- [ ] **M1.5:** server-side generation with resumable streams; IndexedDB import
- [ ] **M2:** admin panel: users, invites, permissions, limits, usage, audit log
- [ ] **M3:** live at `https://chat.<domain>` on the GPU server, vLLM on localhost only
- [ ] **M3.5:** PWA installable on iPhone and Android with push notifications
- [ ] **M4:** qt-runner: pair, start a session from the phone, approve, finish
- [ ] **M5:** the first team feature (likely knowledge bases)
