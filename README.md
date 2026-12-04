<p align="center">
  <img src="docs/assets/banner.svg" alt="qt-chat: a self-hosted chat app for any OpenAI-compatible model" width="100%">
</p>

# qt-chat

qt-chat is a chat web app that you host yourself. It connects to a model server that has an OpenAI-compatible API. Examples are llama.cpp, vLLM, Ollama, LM Studio and hosted APIs. People sign in with accounts that you create by invitation. The server keeps their chats, so each person sees the same chats on all devices.

The project is also called Qwentucky. You see this name in the user interface.

## Contents

- [Features](#features)
- [Screenshots](#screenshots)
- [Quick start](#quick-start)
- [Connect a model server](#connect-a-model-server)
- [Configuration](#configuration)
- [Web search](#web-search)
- [API keys for editors and scripts](#api-keys-for-editors-and-scripts)
- [Deployment](#deployment)
- [Security model](#security-model)
- [Development](#development)
- [Credits](#credits)
- [License](#license)

## Features

- Streaming replies with a stop button. The server writes the reply, so it continues if you close the tab.
- A thinking panel that shows the reasoning of the model, and a switch to turn thinking on or off.
- Images (up to 4 for each request) and documents: PDF, Word (.docx), text and code files.
- Web search with links to the sources, through a private SearXNG instance.
- Python that runs in the browser (Pyodide), for calculations, data analysis and charts.
- A context meter that shows how full a chat is, and a button that summarizes older messages.
- Chats on the server, with search, rename, delete, and export to Markdown or JSON.
- Accounts by invitation only, with passwords, passkeys, roles and a list of signed-in devices.
- Personal API keys for an OpenAI-compatible `/v1` API. Editors, scripts and coding agents can use it.
- An admin dashboard with usage, prices for each token, monthly statements and an audit log.
- Optional support for qt-code, a coding agent for the terminal. See [docs/qt-code.md](docs/qt-code.md).
- Dark, light and system themes.

## Screenshots

The screenshots show demo data on a test server.

<p align="center">
  <img src="docs/assets/screenshot-chat.png" alt="A chat with a reply that has a table and a code block" width="100%">
</p>

<p align="center">
  <img src="docs/assets/screenshot-home.jpg" alt="The start screen with a NASA photo of the Earth and suggested prompts" width="100%">
</p>

## Quick start

### Requirements

- Linux or macOS. On Windows, use WSL.
- Node.js 20.19 or newer. Node.js 22 LTS is recommended.
- A model server with an OpenAI-compatible API. See [Connect a model server](#connect-a-model-server).
- Optional: [uv](https://docs.astral.sh/uv/) and git, for web search.

### Install and start

1. Get the code and install the packages:

   ```bash
   git clone https://github.com/pratyushkjena/qwentucky-chat.git
   cd qwentucky-chat
   npm ci
   ```

2. Copy the example configuration:

   ```bash
   cp .env.example .env
   ```

3. Make a session secret and put it in `.env` as `SESSION_SECRET`:

   ```bash
   openssl rand -hex 32
   ```

4. In `.env`, set `MODEL_BASE_URL` and `MODEL_API_KEY` for your model server.

5. Make the first admin account. The command shows a password. Change it under **Account** after you sign in.

   ```bash
   npm run create-admin -- --email you@example.com --name "Your Name"
   ```

6. Build the app and start the server:

   ```bash
   npm run build
   npm start
   ```

7. Open http://127.0.0.1:8787 and sign in.

To add more people, open **Admin dashboard**, then **Invites**. For more information, see [docs/SERVER.md](docs/SERVER.md).

## Connect a model server

qt-chat does not run a model. It sends requests to a model server through the OpenAI-compatible API.

### Example: llama.cpp

[llama.cpp](https://github.com/ggml-org/llama.cpp) runs GGUF models on a CPU or a GPU.

1. Start `llama-server` on the same computer as qt-chat:

   ```bash
   llama-server -m /path/to/model.gguf --jinja \
     --host 127.0.0.1 --port 8080 --api-key YOUR_MODEL_KEY
   ```

2. Set these values in `.env`:

   ```ini
   MODEL_BASE_URL=http://127.0.0.1:8080/v1
   MODEL_API_KEY=YOUR_MODEL_KEY
   ```

The `--jinja` option is necessary for tool calls (web search and Python) and for the thinking switch. For images, also give the projector file of the model with `--mmproj`. Use a long random value for the key, for example from `openssl rand -hex 32`.

### Example: a hosted API

You can also use a hosted API, for example [OpenRouter](https://openrouter.ai) or OpenAI. Set these values in `.env`:

```ini
MODEL_BASE_URL=https://openrouter.ai/api/v1
MODEL_API_KEY=your-provider-key
MODEL_NAME=provider/model-id
MODEL_THINKING_SWITCH=none
```

A hosted API lists many models, so set `MODEL_NAME`. `MODEL_THINKING_SWITCH=none` stops the `chat_template_kwargs` field. Some hosted APIs, such as OpenAI, reject this field. For OpenAI, use `MODEL_BASE_URL=https://api.openai.com/v1`.

### Other servers

vLLM (`http://127.0.0.1:8000/v1`), Ollama (`http://127.0.0.1:11434/v1`) and LM Studio (`http://127.0.0.1:1234/v1`) also work. Basic chat works on all of them. The other features need support from the server and the model:

| Feature | What the model server must have |
| --- | --- |
| Chat and stop | `POST /v1/chat/completions` with streaming |
| Automatic model selection | `GET /v1/models`. If it is not available, set `MODEL_NAME`. |
| Thinking panel | Reasoning in the `reasoning` or `reasoning_content` field of the stream |
| Thinking switch | Support for `chat_template_kwargs.enable_thinking` in the chat template of the model |
| Web search and Python | Tool calls |
| Images | A vision model that accepts at least 4 images for each request |
| Exact context meter | The `/tokenize` endpoint of vLLM, or the `/apply-template` and `/tokenize` endpoints of llama.cpp. Other servers get an estimate. |
| Speed and token counts | `stream_options.include_usage` |

If the server does not tell qt-chat the context size, the context meter uses 131,072 tokens.

## Configuration

qt-chat reads its configuration from `.env` in the project folder, and then from environment variables. [.env.example](.env.example) explains each value.

| Variable | Default | Description |
| --- | --- | --- |
| `MODEL_BASE_URL` | none | The address of the model server API, with `/v1` at the end |
| `MODEL_API_KEY` | none | The key of the model server. Browsers never get it. |
| `MODEL_NAME` | first model in `/v1/models` | The model id to use |
| `MODEL_THINKING_SWITCH` | `chat_template_kwargs` | Set it to `none` for an API that rejects unknown fields |
| `PUBLIC_URL` | `http://HOST:PORT` | The address that people open |
| `SESSION_SECRET` | none | A random secret of 32 or more characters. It is necessary. |
| `DATABASE_PATH` | `data/qt-chat.db` | The SQLite database. Uploads go in `files/` next to it. |
| `HOST`, `PORT` | `127.0.0.1`, `8787` | The address and port that the server listens on |
| `TRUSTED_ORIGINS` | none | More origins that can call the API with cookies |
| `SEARXNG_URL` | `http://127.0.0.1:8888` | The SearXNG instance for web search |
| `BACKUP_COPY_DIR`, `BACKUP_COPY_KEEP` | none, `90` | A second folder for backups, and the number of backups to keep there |
| `AGENT_MAX_PER_USER`, `AGENT_MAX_TOTAL`, `AGENT_QUEUE_SECONDS` | `2`, `3`, `300` | Limits for coding agents on `/v1` |
| `QT_CODE_RELEASES_DIR` | `releases/qwentucky-code` | The qt-code releases that the server gives out |

The server reads the `MODEL_*`, `SEARXNG_URL` and `AGENT_*` values again for each request. For the other values, restart the server after a change.

## Web search

Web search uses [SearXNG](https://github.com/searxng/searxng). SearXNG is a metasearch engine. It sends your search to public search engines and collects the results. The setup script installs SearXNG into `./searxng` and makes it listen only on 127.0.0.1. You do not need an account or an API key.

1. Install [uv](https://docs.astral.sh/uv/).
2. Install SearXNG (about 150 MB):

   ```bash
   npm run search:setup
   ```

3. Restart qt-chat. The server starts SearXNG automatically.

To update SearXNG, run `npm run search:setup` again. The log is in `searxng/searxng.log`. To use a different SearXNG server, set `SEARXNG_URL`. That server must have the JSON format on.

The model can open only public web pages. qt-chat blocks requests to private and local addresses. Each search gives up to 8 results. The model reads up to 12,000 characters of each page.

## API keys for editors and scripts

Each person can make personal API keys under **Account**, **API keys**. A key works with the `/v1` API of qt-chat:

- `GET /v1/models`
- `POST /v1/chat/completions`
- `POST /v1/completions`

Use the key with any OpenAI-compatible client. Set the base URL to `https://chat.example.com/v1`, where `chat.example.com` is your `PUBLIC_URL`. The admin dashboard shows the usage of each key.

```bash
curl https://chat.example.com/v1/chat/completions \
  -H "Authorization: Bearer qt-your-key" \
  -H "Content-Type: application/json" \
  -d '{"messages":[{"role":"user","content":"Hello"}]}'
```

If the request has no `model`, qt-chat adds the model that it uses.

## Deployment

The server listens on 127.0.0.1:8787 by default. For access from other computers, do these steps:

1. Set `PUBLIC_URL` to the public HTTPS address.
2. Put a reverse proxy (for example nginx or Caddy) or a tunnel in front of qt-chat.
3. Make the reverse proxy set the `X-Client-IP` header to the address of the client.
4. Turn off response buffering in the reverse proxy, so that replies stream.
5. Run qt-chat as a service, for example with systemd.
6. Make backups with `npm run backup` each night.

[docs/SERVER.md](docs/SERVER.md) has examples for nginx, a tunnel, systemd, backups and updates. It also shows how to add people and how to use the admin dashboard.

To update, run `git pull`, `npm ci` and `npm run build`, then restart the server. The server applies database migrations when it starts.

## Security model

- Accounts are by invitation only. There is no public sign-up page. The first admin comes from `npm run create-admin`.
- Better Auth keeps password hashes and sessions. Session cookies are httpOnly and SameSite. They are also Secure when `PUBLIC_URL` uses HTTPS. A session lasts 30 days.
- Sign-in has a limit of 10 attempts each minute for each IP address. After 10 failures, an account locks for 15 minutes.
- Requests that change data must come from the origin of the app and must use JSON. This gives protection against CSRF.
- The database keeps only SHA-256 hashes of invite tokens and API keys. The app shows a key only one time.
- The key of the model server stays in `.env` on the server. The `/v1` API forwards only `models`, `chat/completions` and `completions`.
- qt-chat also accepts `MODEL_API_KEY` on `/v1` as a key of the first admin, for older clients. Thus, use a long random value, also if your model server has no key.
- qt-chat trusts the `X-Client-IP` header for rate limits and the audit log. Do not expose the port of qt-chat directly. Only a reverse proxy that replaces this header must reach it.
- People cannot see the chats of other people in the app. Chats are not encrypted in the database, so a person with access to the server files can read them.
- The audit log records admin actions, invites, key changes and device approvals.
- Web tools block private and local addresses, so a web page cannot make the server read internal addresses.
- Python runs in a Web Worker in the browser, not on the server. The first run downloads Pyodide from `cdn.jsdelivr.net`.
- Search queries go to public search engines through SearXNG.
- Coding agents such as qt-code run on the computer of each person. They use the `/v1` API with a personal key.

To report a security problem, contact the owner of the repository privately. Do not open a public issue.

## Development

```bash
npm run dev           # API server on port 8787 and Vite on port 5173, with reload
npm run typecheck     # TypeScript check
npm run build         # type check and production build into dist/
npm run db:generate   # write a migration after a change to server/db/schema.ts
npm run test:stream   # stream parser tests and live tests against the model server in .env
```

For `npm run dev`, add `TRUSTED_ORIGINS=http://127.0.0.1:5173` to `.env` and open http://127.0.0.1:5173. `npm run test:stream` needs Node.js 22.18 or newer, and a model server.

| Folder | Contents |
| --- | --- |
| `server/` | The Hono server: accounts, chats, replies, the `/v1` API, web tools and the admin API |
| `server/db/` | The Drizzle schema and the SQLite connection |
| `drizzle/` | Database migrations |
| `src/` | The React app |
| `scripts/` | `create-admin`, `backup`, the SearXNG setup script and the stream tests |
| `docs/` | The operations guide, the qt-code guide and the images in this file |

## Credits

qt-chat uses these open-source projects. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) has the full list with licenses.

- [React](https://react.dev), [Vite](https://vite.dev) and [Tailwind CSS](https://tailwindcss.com) for the app.
- [Hono](https://hono.dev), [Better Auth](https://www.better-auth.com), [Drizzle ORM](https://orm.drizzle.team) and [better-sqlite3](https://github.com/WiseLibs/better-sqlite3) for the server.
- [react-markdown](https://github.com/remarkjs/react-markdown), [KaTeX](https://katex.org) and [highlight.js](https://highlightjs.org) for messages.
- [PDF.js](https://mozilla.github.io/pdf.js/) and [mammoth](https://github.com/mwilliamson/mammoth.js) for documents.
- [Pyodide](https://pyodide.org) for Python in the browser.
- [Mozilla Readability](https://github.com/mozilla/readability) and [linkedom](https://github.com/WebReflection/linkedom) for web pages.
- [SearXNG](https://github.com/searxng/searxng) (AGPL-3.0) for web search. The setup script downloads it. This repository does not contain it.
- [llama.cpp](https://github.com/ggml-org/llama.cpp) and [vLLM](https://github.com/vllm-project/vllm) as example model servers.
- [Qwen Code](https://github.com/QwenLM/qwen-code) (Apache-2.0) by the Qwen team. qt-code is a fork of it.
- Photos on the start screen are from NASA.
- Fonts: Barlow, Barlow Condensed and JetBrains Mono (SIL Open Font License 1.1), through Fontsource.

## License

This repository does not have a license yet.
