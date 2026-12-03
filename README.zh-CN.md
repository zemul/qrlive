<p align="center">
  <img src="app/public/favicon.svg" width="72" height="72" alt="qrlive" />
</p>

<h1 align="center">qrlive</h1>

<p align="center">
  基于 Cloudflare 的微信群活码：入口固定不变，群码过期或群满了，在手机上传一张新截图就行。
</p>

<p align="center">
  <a href="#部署">部署</a> ·
  <a href="#使用">使用</a> ·
  <a href="#接口">接口</a> ·
  <a href="#mcp">MCP</a> ·
  <a href="README.md">English</a>
</p>

<p align="center">
  <img src="docs/screenshots/zh/links.png" alt="活码列表" width="32%" />
  <img src="docs/screenshots/zh/upload.png" alt="上传新群码" width="32%" />
  <img src="docs/screenshots/zh/settings.png" alt="提醒设置" width="32%" />
</p>
<p align="center"><sub>后台界面 · 截图使用虚构数据</sub></p>

---

## 部署

只支持 Cloudflare（Workers + D1 + R2 + Cron Trigger），免费套餐就够用。

### 一键部署

1. 点击 [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/zemul/qrlive)，按提示授权，Cloudflare 会自动创建 D1 数据库和 R2 存储桶。
2. 在 Cloudflare 后台 → Workers → `qrlive` → 设置 → 变量和机密，添加机密 `SETUP_TOKEN`（一段足够长的随机字符串）。
3. 打开 `https://qrlive.<你的子域>.workers.dev`，输入 `SETUP_TOKEN`，设置后台密码。

### 从源码部署

```bash
git clone https://github.com/zemul/qrlive && cd qrlive
npm install
npx wrangler login
npm run deploy                      # 构建、部署、执行 D1 迁移；D1 和 R2 会自动创建
npx wrangler secret put SETUP_TOKEN # 首次设置密码用
```

### 配置提醒（可选）

用 `npx wrangler secret put <名字>` 或 Cloudflare 后台添加机密。配好的渠道可以在后台「设置」里单独开关、发测试消息。

| 渠道 | 机密 |
| --- | --- |
| Bark | `BARK_URL`，如 `https://api.day.app/<device_key>` |
| Telegram | `TELEGRAM_BOT_TOKEN`、`TELEGRAM_CHAT_ID` |
| 邮件 | `EMAIL_API_KEY`、`EMAIL_FROM`、`EMAIL_TO`（逗号分隔），可选 `EMAIL_API_URL` |

邮件走通用 HTTP 接口：`POST EMAIL_API_URL`，`Authorization: Bearer EMAIL_API_KEY`，JSON 正文 `{from, to, subject, text}`。默认地址是 Resend（`https://api.resend.com/emails`），其他兼容这种格式的服务也能用。

`wrangler.jsonc` 里的变量：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `TIMEZONE` | `Asia/Shanghai` | 按天统计、提醒时间用的时区 |
| `REMINDER_HOUR` | `10` | 每天几点发提醒汇总 |
| `LANG` | `zh` | 提醒消息语言，`zh` 或 `en` |

### 本地开发

```bash
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev            # 构建后台并启动 wrangler dev，打开 http://localhost:8787
npm test
```

## 使用

1. **建活码**：后台「活码」→「新建活码」，填名称和短名（如 `ai`）。对外的入口就固定是这个短名。
2. **加群**：在活码下「加一个群」，可以加多个，按上下顺序排。
3. **上传群码**：在群下点「上传新码」，下面几种方式任选：
   - **选择截图**：在微信里打开群二维码截图，再从相册选这张图。
   - **粘贴截图**：电脑上直接按 Cmd/Ctrl+V；手机上长按「粘贴区域」选「粘贴」，或点「从剪贴板粘贴」（浏览器不支持读取剪贴板时这个按钮不显示）。
   - **拖拽**：把截图拖进上传框。
   - **粘贴链接**：在输入框里粘贴 `https://weixin.qq.com/g/…`，不需要截图。这种群码在 R2 里没有原图，后台会标成「通过链接添加」。

   截图会先在浏览器里识别二维码。不管哪种方式，都只接受微信群码链接（`weixin.qq.com/g/…`），其他二维码或链接直接拒绝；过期时间都是上传时间加 7 天。识别出的链接、群名、上传时间和过期时间存进 D1，原截图存进 R2，只有后台能看。
4. **自动选群**：对外总是展示排在最前面的「在用且没过期」的群。群满了，点「标记已满」，马上换到下一个群；群码过期会自动跳过，传了新码就恢复。
5. **提醒**：Cron 每小时跑一次。
   - 每天 `REMINDER_HOUR` 点（默认北京时间 10:00）发一条汇总：群码剩不到 1 天、已经过期还没换、在用但还没上传群码的群。过期没换的每天都会催，直到换了新码，或者把群标成已满 / 停用。
   - 某个活码一个可用的群都没有了，会立即提醒（标记已满、删群、上传后马上检查，Cron 每小时也会检查），每次断档只发一次。
6. **统计**：每个群显示今天、7 天、累计的展示次数；接口和二维码图片被取的次数也按天记录。只记次数，不记访客信息。

## 接口

在后台「接口 Token」里生成 Token。只读 Token 可以调用下面两个接口；读写 Token 另外能在 MCP 里改东西。

### 取当前群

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
    "name": "AI 交流 3 群",
    "url": "https://weixin.qq.com/g/AbCdEf…",
    "uploaded_at": "2026-12-01T02:00:00.000Z",
    "expires_at": "2026-12-08T02:00:00.000Z"
  }
}
```

没有可用的群时 `available` 为 `false`，`group` 为 `null`。调用方拿到 `url` 后自己生成二维码即可（内容就是群码原本的链接，微信扫出来一样）。每次调用按天计入「接口调用」。

### 上报展示

```http
POST /api/v1/links/<slug>/view
Authorization: Bearer <token>
Content-Type: application/json

{"group_id": 3}
```

在用户真正打开弹窗时调一次。`group_id` 可选，不传就记到当前群。

### 备用：二维码图片和页面（无需登录）

- `GET /g/<slug>.png`：Worker 用当前群链接重新生成的二维码 PNG。没有可用群时返回占位图（HTTP 404）。
- `GET /g/<slug>`：手机页面，显示群码、群名和「长按识别二维码进群」。

> workers.dev 在国内可能打不开，这两个地址主要用来自测和备用。正式接入建议由自己的服务器调用 `/current` 接口，再把二维码发给用户。

## MCP

`/mcp`，Streamable HTTP，Bearer Token 鉴权（在「接口 Token」里生成；只读 Token 只能看到只读工具）。

```bash
claude mcp add --transport http qrlive https://qrlive.<子域>.workers.dev/mcp --header "Authorization: Bearer <token>"
```

| 工具 | 说明 |
| --- | --- |
| `list_links` | 列出活码和群：状态、顺序、当前链接、过期时间、正在展示哪个群 |
| `get_stats` | 某个活码的展示统计（按群、按天） |
| `set_group_status` | 把群标成 `full`（已满）、`disabled`（停用）或 `active`（在用） |
| `reorder_groups` | 调整群的顺序 |
| `upload_qr` | 设置新群码：传 `url`（群链接，最省事），或 `image_base64`（PNG/JPEG 截图，服务端识别），两个都传时必须一致；校验和后台一样 |

服务端识别大截图比较耗 CPU，Workers 免费套餐下可能超时；直接传 `url` 就没有这个问题，或者把截图裁到只剩二维码。

## 技术

TypeScript · [Hono](https://hono.dev) · React + Vite · Cloudflare D1 / R2 / Cron Triggers · 浏览器端用 [jsQR](https://github.com/cozmo/jsQR) 识别二维码，Worker 端用纯 JS 生成二维码 PNG。

## 许可

MIT
