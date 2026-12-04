# Operations guide

This guide is for the person who runs qt-chat for a group. It shows how to run the server as a service, put it behind a reverse proxy, add people, and keep backups. For installation, see the [README](../README.md).

## How the parts connect

```
 Browser, phone, editor or coding agent
          |  https://chat.example.com
          v
 Reverse proxy (nginx, Caddy) or tunnel
          |  sets X-Client-IP
          v
 qt-chat server 127.0.0.1:8787
   - the app (dist/)
   - /api/*   accounts, chats, replies
   - /v1/*    OpenAI-compatible API with personal keys
   - SQLite   data/qt-chat.db and data/files/
   |
   +--> model server, for example 127.0.0.1:8080 (not public)
   +--> SearXNG 127.0.0.1:8888 (web search, optional)
```

Only the reverse proxy is open to other computers. The model server and SearXNG listen on 127.0.0.1. The key of the model server stays in `.env` on the qt-chat server.

## Run qt-chat as a service

Use a systemd user service. Then the server starts again after a crash or a reboot. You do not need root access for these steps.

1. Make the folder for user services:

   ```bash
   mkdir -p ~/.config/systemd/user
   ```

2. Write this text to `~/.config/systemd/user/qt-chat.service`. Change the two paths to your paths:

   ```ini
   [Unit]
   Description=qt-chat
   After=network-online.target

   [Service]
   WorkingDirectory=/path/to/qwentucky-chat
   Environment=PATH=/path/to/node/bin:/usr/bin:/bin
   ExecStart=/usr/bin/env npm start
   Restart=on-failure
   RestartSec=5

   [Install]
   WantedBy=default.target
   ```

3. Start the service:

   ```bash
   systemctl --user daemon-reload
   systemctl --user enable --now qt-chat
   ```

4. Keep user services on when you log out. This command can need an administrator one time:

   ```bash
   loginctl enable-linger "$USER"
   ```

To see the log, run `journalctl --user -u qt-chat -f`.

## Put a reverse proxy in front

The server listens on 127.0.0.1 by default. Do not open its port to other computers. Put a reverse proxy in front of it. The reverse proxy must do these tasks:

- Give HTTPS. Passkeys and secure cookies need HTTPS.
- Set the `X-Client-IP` header to the address of the client. qt-chat uses this header for sign-in rate limits, the audit log and the device sign-in page.
- Replace any `X-Client-IP` header that the client sends. If a client can set this header, it can avoid the rate limits.
- Send streamed replies without buffering.
- Accept request bodies up to 64 MB. Images go in the request body.

This nginx example does these tasks:

```nginx
server {
    listen 443 ssl;
    server_name chat.example.com;
    ssl_certificate     /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;

    client_max_body_size 64m;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Client-IP $remote_addr;
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}
```

### Use a tunnel

A tunnel (for example Cloudflare Tunnel, ngrok or Tailscale Funnel) gives a public HTTPS address without an open port. A tunnel sends the headers of the client to the server. Thus, do not point the tunnel at qt-chat directly. Point it at a local nginx. Then let nginx read the client address from the end of `X-Forwarded-For`, which the tunnel adds:

```nginx
server {
    listen 127.0.0.1:8090;
    client_max_body_size 64m;

    set_real_ip_from 127.0.0.1;
    real_ip_header X-Forwarded-For;
    real_ip_recursive on;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Client-IP $remote_addr;
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}
```

Then start the tunnel to `127.0.0.1:8090`.

### Change the public address

1. Set `PUBLIC_URL` in `.env` to the new address.
2. Restart qt-chat. Sign-in cookies and invite links use this address.

All people must sign in again. Passkeys belong to one domain, so people must also add their passkeys again.

## Add people

Accounts are by invitation only. There is no public sign-up page.

1. Sign in as an admin.
2. Open **Admin dashboard** in the sidebar, then open **Invites**.
3. Optional: type the email address of the person. Then the invite works only for that address.
4. Select **Member** or **Admin**, then click **Create link**.
5. Send the link to the person through a private channel.

An invite link works one time. It expires after 7 days. The person opens the link, types a name and a password of 10 or more characters, and is then signed in. To cancel an invite, click **Revoke**.

An admin can also do these actions for each person:

- Make a password reset link. The link works one time for 24 hours. When the person uses it, all their sessions end.
- Change the role to admin or member.
- Disable or enable the account. A disabled account cannot sign in or use its API keys. The server keeps its chats.

If no admin can sign in, make a new admin on the server:

```bash
npm run create-admin -- --email admin@example.com --name "Admin"
```

## What each person gets

- Chats that the server keeps. The same chats show on all devices. People cannot see the chats of other people in the app. This includes admins.
- Replies that the server writes. If a person closes the tab, the reply continues. Each device can show the reply or stop it.
- Passkeys under **Account**, for Face ID, Touch ID or Windows Hello.
- A list of signed-in devices, with a sign-out button for each device.
- Personal API keys for editors and scripts. The base URL is `https://chat.example.com/v1`. The page also shows the usage of the last 30 days.
- An import page for JSON exports and for chats that an older version kept in the browser.

## Admin dashboard, pricing and limits

Admins see **Admin dashboard** in the sidebar. The address is `/admin`. It has these tabs:

- **Overview**. Cost, active people, messages, requests and tokens for a period, with a comparison to the period before. It also shows usage by source and a chart of use by weekday and hour.
- **Active now**. Replies that the server writes now, and coding agents that run now.
- **qt-code**. Usage of the qt-code coding agent. See [qt-code.md](qt-code.md).
- **People**. Usage and last activity for each person. Click a person for daily usage, usage for each API key, and actions.
- **Billing**. A statement for each person for one calendar month, with a CSV download.
- **Invites**. Create and revoke invite links.
- **Pricing & limits**. The price for 1 million input tokens and 1 million output tokens. An optional limit on output tokens for each reply.

The default prices are 0.15 USD for input and 0.50 USD for output, for each 1 million tokens. Set your own prices or set them to 0.

The server records each model call with its token counts and the prices at that time. Thus, a price change has an effect only on new usage. qt-chat does not collect money. Use the monthly statement to send invoices.

## Back up and restore

`npm run backup` makes a backup in `data/backups/<time>/`. The time is in UTC. A backup has a copy of the database (`qt-chat.db`) and the uploaded files (`files.tar.gz`). The command keeps the 14 newest backups. The database copy is consistent, also while the server runs.

To keep a second copy on a different disk, set `BACKUP_COPY_DIR` in `.env`. The command copies each backup there and does a check of the copy. It keeps the newest `BACKUP_COPY_KEEP` backups (default 90). If the copy fails, the local backup stays and the command exits with status 1.

To make a backup each night, add a systemd timer:

1. Write this text to `~/.config/systemd/user/qt-backup.service`:

   ```ini
   [Unit]
   Description=qt-chat backup

   [Service]
   Type=oneshot
   WorkingDirectory=/path/to/qwentucky-chat
   Environment=PATH=/path/to/node/bin:/usr/bin:/bin
   ExecStart=/usr/bin/env npm run backup
   ```

2. Write this text to `~/.config/systemd/user/qt-backup.timer`:

   ```ini
   [Unit]
   Description=Nightly qt-chat backup

   [Timer]
   OnCalendar=*-*-* 03:30
   Persistent=true

   [Install]
   WantedBy=timers.target
   ```

3. Start the timer:

   ```bash
   systemctl --user daemon-reload
   systemctl --user enable --now qt-backup.timer
   ```

To restore a backup:

1. Stop qt-chat.
2. Copy `qt-chat.db` from the backup to the path in `DATABASE_PATH`.
3. Extract `files.tar.gz` into the folder that holds the database.
4. Start qt-chat.

## Update the app

1. Get the new code and build it:

   ```bash
   git pull
   npm ci
   npm run build
   ```

2. Restart qt-chat, for example with `systemctl --user restart qt-chat`.

The server applies database migrations when it starts. If a reply is in progress during the restart, the server marks it as interrupted.
