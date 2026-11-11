# qt-code: the Qwentucky coding agent

`qt-code` (or just `qt`) is a coding agent for your terminal, like Claude Code or Codex, that runs on our own
self-hosted model. It's our fork of [Qwen Code](https://github.com/QwenLM/qwen-code), kept in the
`qwentucky-code` repository.

It reads and edits files in your project, runs commands (with your approval), and can split work across
subagents and agent teams. The code runs on **your** computer; only model requests go to the server.

## Install

One line, on macOS, Linux or WSL (no root needed):

```bash
curl -fsSL https://stole-napped-railway.ngrok-free.dev/install.sh | bash
```

It installs `qt-code` and `qt` into `~/.local/bin`, adds that to your PATH, and signs you in. If you don't have
Node.js 22 or newer it downloads a private copy for qt-code (your system's Node isn't touched). Upgrade any time
with `qt-code update`.

Installing doesn't touch a stock `qwen` install: qt-code keeps its own settings in `~/.qwentucky-code`.

To uninstall: `rm -rf ~/.local/share/qwentucky-code ~/.local/bin/qt ~/.local/bin/qt-code ~/.qwentucky-code`
(and revoke its key under **Account → API keys**).

## Sign in

```bash
qt-code login
```

It prints a link and a code like `BCDF-GHJK` and opens your browser. Sign in to qwentucky-chat if asked, check
that the code and computer name match, and press **Approve**. The terminal finishes by itself.

Behind the scenes this creates a personal API key named `qt-code · <your computer>`. You'll see it under
**Account → API keys**, and you can revoke it there at any time (do that if a laptop is lost).

Other commands:

| Command | What it does |
| --- | --- |
| `qt-code status` | Shows the server, account and model, and checks the connection |
| `qt-code update` | Installs the latest release from the server |
| `qt-code logout` | Forgets the key on this computer (revoke it in the web app to disable it) |
| `qt-code login --server https://…` | Signs in to a different qwentucky-chat server |
| `qt-code login --no-browser` | Prints the link instead of opening a browser (SSH sessions) |

## Use it

```bash
cd your-project
qt            # interactive
qt -p "explain what src/server.ts does"   # one-off, prints the answer and exits
```

Everything from Qwen Code works: `/help`, `/model`, `/agents`, `/memory`, MCP servers, `QWEN.md` project
notes, and so on. See the [Qwen Code docs](https://qwenlm.github.io/qwen-code-docs/) for details.

**Multi-agent features are on by default:** subagents, agent teams and parallel workflows. To turn one off for a
session, set `QWEN_CODE_ENABLE_AGENT_TEAM=0` or `QWEN_CODE_ENABLE_WORKFLOWS=0`.

## Permission modes

Like Claude Code, qt-code has levels of permission. Switch with **Shift+Tab**, `/approval-mode <mode>`, or the
mode menu under the message box in qt-work:

| Mode | `/approval-mode` | File edits | Shell commands |
| --- | --- | --- | --- |
| Plan | `plan` | No (read-only analysis and a plan) | No |
| **Ask** (our default) | `default` | Asks first | Asks first |
| Accept edits | `auto-edit` | Automatic | Asks first |
| Auto | `auto` | The model judges each action (an extra model call each time) | Same |
| YOLO | `yolo` | Automatic | Automatic; use only in throwaway folders |

To change the default for yourself, set `"tools": { "approvalMode": "auto-edit" }` in
`~/.qwentucky-code/settings.json`.

## Context window

qt-code works within a 64k-token window and compacts older history automatically at about 85% (or run
`/compress`). A fresh session starts at roughly 14k tokens (system prompt, tool definitions, project overview);
`/context` shows the breakdown for your session. Large repositories and long `QWEN.md` files add to it.

To keep the window small, qt-code ships with:

- Rarely used tools (agent teams, notebooks, artifacts, image display, …) loaded on demand through `tool_search`
  instead of described in every request. They still work when asked for.
- Background memory agents (automatic memory extraction, consolidation and skill review) off: they cost an extra
  model call per turn on the shared GPU. `QWEN.md` and `/memory` still work. Turn them on in your settings with
  `"memory": { "enableManagedAutoMemory": true }`.
- Subagents for big searches: each gets its own fresh window and returns only a summary.

## qt-work: drive a session from the browser or your phone

In any `qt` session, type:

```
/remote-control      (or /rc)
```

It prints a link, and the session (including everything so far) shows up under **qt-work** in the web app (sidebar → qt-work, or `/work`). From there you can
follow it live (answers, thinking, tool calls and their output), send messages and slash commands (`/compress`,
`/approval-mode`, `/quit`…), attach up to 4 images, and **Approve** or **Deny** file edits and commands. The
terminal keeps working too; whichever side answers an approval first wins.

- Only you can see your sessions. Approvals made in the web app are written to the audit log.
- Everything goes out from your computer over HTTPS; no ports are opened on it.
- qt-code asks before every file edit and shell command by default ("Ask Permissions"), so approvals reach your
  phone. Switch with Shift+Tab or `/approval-mode` in a session.
- `/remote-control off` stops mirroring (the session moves to **Ended** in qt-work); `/remote-control status`
  shows the link again. To turn it on from the start, run `qt --remote` (or set `QT_REMOTE=1`).
- Until you turn it on, nothing about the session leaves your computer.
- Closing the terminal ends the session; it then moves to **Ended** in qt-work, where you can read or delete it.
- Not yet: starting a brand-new session from the web app, or stopping a running answer from it (use the
  terminal for both).

## Limits and fair use

The model runs on one GPU with a few parallel slots, shared by everyone's chats and agents. So the server limits
coding agents (anything sending `X-QT-Client`, or a known agent CLI's User-Agent):

| Setting (server `.env`) | Default | Meaning |
| --- | --- | --- |
| `AGENT_MAX_PER_USER` | 2 | Agent requests one person can have running at once |
| `AGENT_MAX_TOTAL` | 3 | Agent requests across everyone (leaves a slot for chat) |
| `AGENT_QUEUE_SECONDS` | 300 | How long an extra request waits in line before getting a 429 |

Extra requests wait in line rather than fail, so a swarm of subagents just runs a couple at a time. Agent usage
shows up as **Coding agents (qt-code)** in the admin dashboard, separate from chat and plain API use.

qt-code compresses its conversation at a 64k-token context window (the server's 131k pool is shared), and uses
Qwen's recommended sampling for thinking mode.

## Privacy

qt-code ships with usage statistics, telemetry and upstream auto-update **off**. Prompts and code go only to
the qwentucky-chat server you signed in to.

## Publishing a release (for admins)

The server hands out the installer and package from `QT_CODE_RELEASES_DIR` (default `./releases/qwentucky-code`,
gitignored): `GET /install.sh` (with this server's `PUBLIC_URL` filled in), `GET /downloads/qwentucky-code/latest.json`
and the `.tgz`. All public; using qt-code still needs a sign-in. To publish a new build, in the qwentucky-code repo:

```bash
npm run build && npm run bundle
node qwentucky/scripts/package.js --publish /path/to/qwentucky-chat/releases/qwentucky-code
```

No restart needed: the next `install.sh` or `qt-code update` picks it up. The installer checks the SHA-256 in
`latest.json`, and the three newest packages are kept.

## How sign-in works (for admins)

It's the OAuth device flow (RFC 8628), implemented in `server/routes/device.ts`:

1. `POST /device/code` (public) returns a secret `device_code` and a short `user_code`. Rate-limited per IP;
   codes expire after 10 minutes and are kept only in memory.
2. The person opens `/device`, signs in, sees the client name, computer name and IP, and approves or denies.
   Approving creates a personal API key and is written to the audit log (`device.approve`).
3. `POST /device/token` (polled by the CLI) returns the key exactly once, then forgets it.
