# Running qt-chat for a team

How qt-chat is hosted on the GPU server, how to add people, and how to look after it.

## How it fits together

```
 Browser / phone / VS Code
          │  https://<public domain>
          ▼
 ngrok tunnel (outbound only) ──▶ nginx router 127.0.0.1:8091 ──▶ qt-chat server 127.0.0.1:8787
                                    sets X-Client-IP                ├─ the app (dist/)
                                                                    ├─ /api/*  accounts, chats, generation
                                                                    ├─ /v1/*   OpenAI-compatible API (personal keys)
                                                                    ├─ SQLite  data/qt-chat.db + data/files/
                                                                    ├─▶ model server 127.0.0.1:8000 (never public)
                                                                    └─▶ SearXNG 127.0.0.1:8888 (web search)
```

Only qt-chat is reachable from outside. The model server's key stays in `.env` on the server.

## Adding people

Accounts are **invite-only**; there is no public sign-up.

1. Sign in as an admin and open **your name (bottom left) → Account → Admin**.
2. Under **Invite someone**, optionally type their email (the invite then only works for that address) and pick
   **Member** or **Admin**. Click **Create link**.
3. Copy the link and send it to them privately. It works **once** and expires after **7 days**.
4. They open it, enter their name and a password (10+ characters), and are signed in.

Pending invites are listed under the form; **Revoke** cancels one.

**Under People** an admin can:

- **Reset link**: makes a one-time password-reset link (valid 24 h) to send to someone who forgot their password.
  Using it signs them out everywhere.
- **Make admin / Make member**: change their role.
- **Disable / Enable**: a disabled account is signed out everywhere and can't sign in or use its API keys. Their chats
  are kept.

If every admin is locked out, create a new admin on the server:

```bash
cd qwentucky-chat && npm run create-admin -- --email you@example.com --name "Your Name"
```

## What each person gets

- Chats saved on the server, the same on every device. Nobody (admins included) can see anyone else's chats in the app.
- Replies are written by the server: closing the tab doesn't stop them, any device can watch or **Stop** them.
- **Account → Profile → Passkeys**: sign in with Face ID / Touch ID / Windows Hello instead of a password.
  Passkeys are tied to the public domain, so if the address changes, people add them again.
- **Account → Devices**: where they're signed in, with sign-out per device.
- **Account → API keys**: personal keys for VS Code / scripts, with the base URL `https://<public domain>/v1`
  and their last 30 days of usage.
- **Account → Import**: uploads chats left in their browser from before accounts existed, or JSON exports.

## Admin dashboard, pricing and limits

Admins have **Admin dashboard** in the sidebar (or open `/admin`):

- **Overview**: revenue, active people, messages, requests, input/output tokens, each compared with the previous
  period; tokens, revenue, active people and messages per day; top people; usage by source (chat app vs API keys);
  a weekday × hour heatmap; live counts (replies being written, people signed in, storage). Pick 7 / 30 / 90 days or
  12 months at the top right. Days follow your time zone.
- **People**: everyone with chats, messages, requests, tokens, cost and last activity; sortable and searchable. Click
  someone for their daily usage, usage per API key, and actions (reset link, role, disable).
- **Billing**: a statement per person for any calendar month (input/output tokens and cost), with a CSV download.
- **Invites**: create and revoke invite links; earlier invites.
- **Pricing & limits**: the price per 1M input and output tokens (launch prices: $0.15 input, $0.50 output), and an
  optional cap on output tokens per reply that applies in the app and on `/v1`. Changes are logged.

How charging works: every model call made for someone (chat replies including each web-search/Python round, chat
summaries, and `/v1` requests) is recorded with its token counts **and the prices at that moment**, so changing the
price only affects new usage. Nothing is collected automatically: use the monthly statement to invoice people.
People see their own usage, this month's cost and past months under **Account → API keys**.

## Security

- Passwords are hashed by Better Auth; sessions are httpOnly, Secure, SameSite cookies (30 days).
- Sign-in limits: 10 attempts per minute per IP, and 10 failures on one account lock it for 15 minutes.
- Writes must come from the app's own origin as JSON (CSRF protection).
- Invite tokens and API keys are stored only as SHA-256 hashes; keys are shown once.
- `/v1` exposes only `models`, `chat/completions` and `completions`. Nothing else on the model server is reachable.
- Admin actions (invites, roles, disable, reset links, key creation) go to the `audit_log` table.

## Operating it

The pieces (all as your user, no root):

| Piece | Start command | Log |
| --- | --- | --- |
| Model | `serve.sh` | `server.log` |
| qt-chat | `npm start` in `qwentucky-chat/` (or `chat.sh`, which restarts it if it exits) | `chat.log` |
| Router | `nginx -e router/logs/error.log -p router -c router/nginx.conf` | `router/logs/` |
| Tunnel | `ngrok http 127.0.0.1:8091` | `router/ngrok.log` |

**Recommended:** install them as systemd user services so they restart on crashes and come back after a reboot:

```bash
bash /data3/pratyush.jena/misc/chat/deploy/install-services.sh
systemctl --user status 'qt-*'          # check
journalctl --user -u qt-chat -f         # follow the app's log
```

That also installs a **nightly backup** at 03:30 (`npm run backup`): a consistent copy of the database plus the
uploaded files in `data/backups/<time>/` (time in UTC), keeping the last 14. Each backup is also copied, checked, to
`BACKUP_COPY_DIR` in `.env` (here `/archive/pratyush.jena/misc/qwentucky-chat/backups/`, on the separate archive
server, readable only by you), keeping the last 90. If that copy fails the local backup is kept and the job reports
failure (`journalctl --user -u qt-backup`). To restore: stop qt-chat, copy `qt-chat.db` from either place over
`data/qt-chat.db`, extract `files.tar.gz` into `data/`, start it again.

**Updating the app:** `git pull && npm install && npm run build`, then restart qt-chat
(`systemctl --user restart qt-chat`, or kill the node process if you use `chat.sh`). Database migrations run on start.
Replies being written during a restart are marked as interrupted.

## The public address

The free ngrok plan gives one fixed random domain (currently `stole-napped-railway.ngrok-free.dev`). Free accounts
can't choose the name: asking for `qwentucky-chat.ngrok-free.app` fails with "Only paid plans may create endpoints
with custom subdomains". Options for a nicer address:

- **ngrok paid plan:** reserve `qwentucky-chat.ngrok.app`, or bring your own domain. Change the tunnel command to
  `ngrok http 127.0.0.1:8091 --url https://qwentucky-chat.ngrok.app`.
- **Your own domain + Cloudflare Tunnel (free):** needs outbound TCP port 7844 to Cloudflare, which the campus
  firewall currently blocks. Ask the network admins to open it.

After changing the address, set `PUBLIC_URL` in `qwentucky-chat/.env` to it and restart qt-chat (sign-in cookies and
invite links use it). Existing sessions on the old address end, so people sign in again.
