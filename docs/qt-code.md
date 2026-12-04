# qt-code, the coding agent

`qt-code` (short name `qt`) is a coding agent for the terminal. It uses the model of your qt-chat server. It reads and edits the files of your project and runs commands after you approve them. It can also split work across subagents.

qt-code is a fork of [Qwen Code](https://github.com/QwenLM/qwen-code) by the Qwen team, which has the Apache-2.0 license. The fork is in the [qwentucky-code](https://github.com/pratyushkjena/qwentucky-code) repository. qt-chat does not contain qt-code. A qt-chat server can give out qt-code releases that an admin publishes (see [Publish a release](#publish-a-release)).

qt-code runs on your computer. Only the requests to the model go to the qt-chat server.

In the examples, `https://chat.example.com` is the address of your qt-chat server.

## Install

Run this command on macOS, Linux or WSL. You do not need root access:

```bash
curl -fsSL https://chat.example.com/install.sh | bash
```

The installer puts `qt-code` and `qt` in `~/.local/bin` and adds that folder to your PATH. Then it signs you in. If you do not have Node.js 22 or newer, it downloads a private copy of Node.js for qt-code. It does not change the Node.js of your system.

qt-code keeps its settings in `~/.qwentucky-code`. It does not change a Qwen Code installation.

To update qt-code, run `qt-code update`.

To remove qt-code:

1. Run `rm -rf ~/.local/share/qwentucky-code ~/.local/bin/qt ~/.local/bin/qt-code ~/.qwentucky-code`.
2. In qt-chat, revoke its key under **Account**, **API keys**.

## Sign in

```bash
qt-code login
```

The command shows a link and a code, for example `BCDF-GHJK`. It also opens your browser.

1. Sign in to qt-chat if the page asks.
2. Make sure that the code and the computer name are correct.
3. Click **Approve**.

The terminal then continues without more input.

The sign-in makes a personal API key with the name `qt-code · <your computer>`. You can see it under **Account**, **API keys**. You can revoke it there at any time, for example if you lose a laptop.

| Command | What it does |
| --- | --- |
| `qt-code status` | Shows the server, the account and the model, and does a check of the connection |
| `qt-code update` | Installs the newest release from the server |
| `qt-code logout` | Removes the key from this computer. Revoke the key in qt-chat to disable it. |
| `qt-code login --server https://...` | Signs in to a different qt-chat server |
| `qt-code login --no-browser` | Shows the link but does not open a browser. Use it in SSH sessions. |

## Use it

```bash
cd your-project
qt                                         # interactive session
qt -p "explain what src/server.ts does"    # one question, then exit
```

The commands of Qwen Code also work in qt-code. Examples are `/help`, `/model`, `/agents`, `/memory`, MCP servers and `QWEN.md` project notes. For more information, see the [Qwen Code documentation](https://qwenlm.github.io/qwen-code-docs/).

Subagents, agent teams and parallel workflows are on by default. To turn one off for a session, set `QWEN_CODE_ENABLE_AGENT_TEAM=0` or `QWEN_CODE_ENABLE_WORKFLOWS=0`.

## Permission modes

To change the mode, press **Shift+Tab**, type `/approval-mode <mode>`, or use the mode menu in qt-work.

| Mode | `/approval-mode` | File edits | Shell commands |
| --- | --- | --- | --- |
| Plan | `plan` | No. It reads files and writes a plan. | No |
| Ask (default) | `default` | Asks first | Asks first |
| Accept edits | `auto-edit` | Automatic | Asks first |
| Auto | `auto` | The model decides for each action. This is one more model call for each action. | Same as file edits |
| YOLO | `yolo` | Automatic | Automatic. Use it only in folders that you can lose. |

To change your default mode, set `"tools": { "approvalMode": "auto-edit" }` in `~/.qwentucky-code/settings.json`.

## Context window

qt-code uses a context window of 64,000 tokens. At about 85%, it compresses older history automatically. You can also type `/compress`. A new session starts at about 14,000 tokens for the system prompt, the tool definitions and a project overview. Type `/context` to see the details for your session. Large repositories and long `QWEN.md` files make the start larger.

These settings keep the context small:

- qt-code loads tools that people use rarely only when they are necessary, through `tool_search`. Examples are agent teams, notebooks and image display.
- Background memory agents are off, because each one adds a model call to each turn. `QWEN.md` and `/memory` still work. To turn them on, set `"memory": { "enableManagedAutoMemory": true }` in your settings.
- A subagent gets its own new context window for a large search. It sends back only a summary.

## Control a session from the browser with qt-work

In a `qt` session, type `/remote-control` or `/rc`.

The command shows a link. The session, with all its history, then shows under **qt-work** in the qt-chat sidebar. The address is `/work`. In qt-work you can do these tasks:

- Follow the session live: answers, thinking, tool calls and their output.
- Send messages and slash commands, for example `/compress`, `/approval-mode` or `/quit`.
- Attach up to 4 images.
- Approve or deny file edits and commands.

The terminal also continues to work. The first approval from the terminal or from qt-work is the one that counts.

- Only you can see your sessions. qt-chat writes approvals from qt-work to the audit log.
- Your computer sends all data out over HTTPS. qt-work does not open ports on your computer.
- In Ask mode, qt-code asks before each file edit and shell command. These approvals go to qt-work too.
- `/remote-control off` stops the mirror. The session then moves to **Ended** in qt-work. `/remote-control status` shows the link again.
- To start a session with qt-work on, run `qt --remote` or set `QT_REMOTE=1`.
- Before you turn it on, no data about the session leaves your computer.
- When you close the terminal, the session ends and moves to **Ended**. There you can read or delete it.

qt-work cannot start a new session or stop a running answer. Use the terminal for these tasks.

## Limits for coding agents

A model server often has only a few parallel slots, and chats and agents share them. Thus qt-chat limits coding agents. An agent request is a request with the `X-QT-Client` header or with the User-Agent of a known agent tool.

| Setting in the server `.env` | Default | Meaning |
| --- | --- | --- |
| `AGENT_MAX_PER_USER` | 2 | The number of agent requests that one person can run at the same time |
| `AGENT_MAX_TOTAL` | 3 | The number of agent requests for all people together |
| `AGENT_QUEUE_SECONDS` | 300 | The time that an extra request waits. After this time it gets HTTP 429. |

Extra requests wait in a queue. They do not fail at once. Thus many subagents run a few at a time. The admin dashboard shows agent usage separately from chat and API usage.

## Privacy

qt-code has usage statistics, telemetry and automatic updates from the original project off. Prompts and code go only to the qt-chat server that you signed in to.

## Publish a release

This section is for admins.

The server gives out the installer and the package from `QT_CODE_RELEASES_DIR` (default `./releases/qwentucky-code`, which git ignores):

- `GET /install.sh`, with the `PUBLIC_URL` of this server in it
- `GET /downloads/qwentucky-code/latest.json`
- the `.tgz` package

These files are public. To use qt-code, a person must still sign in.

To publish a new build, run these commands in the qwentucky-code repository:

```bash
npm run build && npm run bundle
node qwentucky/scripts/package.js --publish /path/to/qwentucky-chat/releases/qwentucky-code
```

You do not need to restart qt-chat. The next `install.sh` or `qt-code update` uses the new release. The installer does a check of the SHA-256 in `latest.json`. The command keeps the 3 newest packages.

## How the sign-in works

This section is for admins. The sign-in uses the OAuth device flow (RFC 8628). The code is in `server/routes/device.ts`.

1. `POST /device/code` is public. It returns a secret `device_code` and a short `user_code`. It has a rate limit for each IP address. Codes expire after 10 minutes. The server keeps them only in memory.
2. The person opens `/device` and signs in. The page shows the client name, the computer name and the IP address. The person approves or denies.
3. An approval makes a personal API key. The server writes the approval to the audit log as `device.approve`.
4. The CLI polls `POST /device/token`. This endpoint returns the key one time and then forgets it.
