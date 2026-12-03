<p align="center">
  <img src="app/public/favicon.svg" width="72" height="72" alt="qrlive" />
</p>

<h1 align="center">qrlive</h1>

<p align="center">
  WeChat group live QR codes on Cloudflare. One fixed entry point — when a group QR expires or the group fills up, upload a new screenshot from your phone.
</p>

<p align="center">
  <a href="#deploy">Deploy</a> ·
  <a href="#usage">Usage</a> ·
  <a href="#api">API</a> ·
  <a href="#mcp">MCP</a> ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img src="docs/screenshots/en/links.png" alt="Live codes" width="32%" />
  <img src="docs/screenshots/en/upload.png" alt="Upload a new group QR" width="32%" />
  <img src="docs/screenshots/en/settings.png" alt="Reminder settings" width="32%" />
</p>
<p align="center"><sub>Admin UI · Fictional demo data</sub></p>

---

WeChat group QR codes expire after 7 days, and a group stops accepting QR joins once it is full. qrlive keeps one stable entry per "live code", serves the first usable group in the order you choose, and reminds you before codes expire.

## Deploy

Cloudflare only (Workers + D1 + R2 + Cron Triggers). The free plan is enough.

### One click

1. Click [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/zemul/qrlive). Cloudflare creates the D1 database and R2 bucket for you.
2. In the Cloudflare dashboard → Workers → `qrlive` → Settings → Variables and Secrets, add a secret `SETUP_TOKEN` (a long random string).
3. Open `https://qrlive.<your-subdomain>.workers.dev`, enter the `SETUP_TOKEN` and choose an admin password.

### From source

```bash
git clone https://github.com/zemul/qrlive && cd qrlive
npm install
npx wrangler login
npm run deploy                      # build, deploy, apply D1 migrations; D1 and R2 are created automatically
npx wrangler secret put SETUP_TOKEN # used once to set the password
```

### Reminders (optional)

Add secrets with `npx wrangler secret put <NAME>` or in the dashboard. Configured channels can be switched on/off and tested from **Settings** in the admin.

| Channel | Secrets |
| --- | --- |
| Bark | `BARK_URL`, e.g. `https://api.day.app/<device_key>` |
| Telegram | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` |
| Email | `EMAIL_API_KEY`, `EMAIL_FROM`, `EMAIL_TO` (comma separated), optional `EMAIL_API_URL` |

Email uses a generic HTTP API: `POST EMAIL_API_URL` with `Authorization: Bearer EMAIL_API_KEY` and a JSON body `{from, to, subject, text}`. The default URL is Resend (`https://api.resend.com/emails`); any service accepting the same shape works.

Variables in `wrangler.jsonc`:

| Variable | Default | Meaning |
| --- | --- | --- |
| `TIMEZONE` | `Asia/Shanghai` | Time zone for daily stats and the reminder hour |
| `REMINDER_HOUR` | `10` | Local hour for the daily reminder digest |
| `LANG` | `zh` | Reminder language, `zh` or `en` |

### Local development

```bash
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev            # builds the admin and starts wrangler dev on http://localhost:8787
npm test
```

## Usage

1. **Create a live code** under **Live codes → New live code**, with a name and a slug such as `ai`. The slug is your fixed entry point.
2. **Add groups** to it. Their order is the serving priority.
3. **Upload a group QR**: tap **Upload QR** on a group and use any of these:
   - **Choose a screenshot**: open the group QR in WeChat, take a screenshot, pick it from your photos.
   - **Paste a screenshot**: press Cmd/Ctrl+V on a computer; on a phone, long-press the paste area and choose Paste, or tap **Paste from clipboard** (hidden when the browser cannot read the clipboard).
   - **Drag and drop** the screenshot onto the upload box.
   - **Paste the link**: put `https://weixin.qq.com/g/…` in the text field, no screenshot needed. There is no original image in R2 for these, and the admin marks them **Added from a link**.

   Screenshots are decoded in the browser first. Every method accepts only WeChat group links (`weixin.qq.com/g/…`) and rejects anything else, and every code expires 7 days after upload. The link, group name, upload time and expiry go to D1; the original screenshot goes to R2 and is visible only in the admin.
4. **Automatic selection**: the first group that is *active and not expired* is served. Tap **Mark full** when a group fills up and the next one takes over. Expired codes are skipped until you upload a new one.
5. **Reminders**: the cron runs hourly.
   - At `REMINDER_HOUR` (default 10:00 Beijing time) a daily digest lists codes with less than a day left, expired codes that were not replaced, and active groups without a code. Expired codes are nagged every day until replaced, or until the group is marked full or disabled.
   - When a live code has no usable group left you are alerted immediately (checked right after you mark full / delete / upload, and on every cron run), once per outage.
6. **Stats**: views today / 7 days / total per group, plus a daily count of API and PNG fetches. Only counts — no visitor data.

## API

Create tokens under **API tokens**. Read-only tokens can call the endpoints below; read/write tokens can additionally change things over MCP.

### Current group

```http
GET /api/v1/links/<slug>/current
Authorization: Bearer <token>
```

```json
{
  "slug": "ai",
  "available": true,
  "group": {
    "id": 3,
    "name": "AI Chat #3",
    "url": "https://weixin.qq.com/g/AbCdEf…",
    "uploaded_at": "2026-12-01T02:00:00.000Z",
    "expires_at": "2026-12-08T02:00:00.000Z"
  }
}
```

With no usable group, `available` is `false` and `group` is `null`. Render `url` as a QR code on your side — it is the exact link from the original WeChat code. Every call counts as an API fetch for the day.

### Report a view

```http
POST /api/v1/links/<slug>/view
Authorization: Bearer <token>
Content-Type: application/json

{"group_id": 3}
```

Call it once when the user actually opens your popup. `group_id` is optional; it defaults to the current group.

### Fallback: QR image and page (no auth)

- `GET /g/<slug>.png` — QR PNG re-rendered by the Worker from the current link. Returns a placeholder (HTTP 404) when no group is available.
- `GET /g/<slug>` — mobile page with the QR, group name and "long-press to join".

> workers.dev may be unreachable from mainland China, so these two are mainly for self-testing and as a fallback. For production, call `/current` from your own server and show the QR to users from there.

## MCP

`/mcp`, Streamable HTTP, Bearer token auth (create one under **API tokens**; read-only tokens only see read-only tools).

```bash
claude mcp add --transport http qrlive https://qrlive.<subdomain>.workers.dev/mcp --header "Authorization: Bearer <token>"
```

| Tool | What it does |
| --- | --- |
| `list_links` | Live codes and their groups: status, order, current link, expiry, which group is served |
| `get_stats` | View statistics for a live code (per group and per day) |
| `set_group_status` | Mark a group `full`, `disabled` or `active` |
| `reorder_groups` | Change the group order |
| `upload_qr` | Set a new group QR: pass `url` (the group link, cheapest) or `image_base64` (PNG/JPEG screenshot, decoded server-side); if both are given they must match. Same checks as the admin |

Decoding large screenshots on the server is CPU-heavy and may exceed the Workers free-plan limit; pass `url` instead, or crop to the QR code.

## Stack

TypeScript · [Hono](https://hono.dev) · React + Vite · Cloudflare D1 / R2 / Cron Triggers · QR decoding in the browser with [jsQR](https://github.com/cozmo/jsQR); QR PNGs rendered in the Worker in pure JS.

## License

MIT
