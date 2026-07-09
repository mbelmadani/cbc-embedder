# FxCBC — CBC Discord Embedder

A lightweight [Cloudflare Worker](https://developers.cloudflare.com/workers/) that fixes CBC.ca link previews on Discord (and Slack, Telegram, etc.).

Inspired by [FxEmbed](https://github.com/FxEmbed/FxEmbed) for Twitter/X.

## How it works

1. You post a modified CBC link in Discord
2. Discord's crawler (`Discordbot`) hits **your worker** instead of CBC directly
3. The worker fetches the real CBC page, extracts title/description/image, and returns HTML with Open Graph tags
4. When a human clicks the link, they are redirected to the original CBC article

## Usage

Replace `www.cbc.ca` with your worker URL:

| Original | Embed |
|---|---|
| `https://www.cbc.ca/news/canada/toronto/article-9.7258589` | `https://cbc-embedder.<you>.workers.dev/news/canada/toronto/article-9.7258589` |
| `https://www.cbc.ca/player/play/video/9.7259274` | `https://cbc-embedder.<you>.workers.dev/player/play/video/9.7259274` |

News articles automatically pick up embedded video thumbnails. Player links use CBC's internal video metadata when available.

After deploying, your worker URL will look like `https://cbc-embedder.<subdomain>.workers.dev`.

## Prerequisites

- [Node.js](https://nodejs.org/) (LTS)
- A free [Cloudflare account](https://dash.cloudflare.com/sign-up)

## Deploy

```bash
npm install
npx wrangler login
npm run deploy
```

## Local development

```bash
npm run dev
```

Then test a crawler request:

```bash
curl -A "Discordbot/2.0" http://localhost:8787/news/canada/toronto/economic-impact-toronto-fifa-9.7258589
curl -A "Discordbot/2.0" http://localhost:8787/player/play/video/9.7259274
```

Test a browser redirect:

```bash
curl -I http://localhost:8787/news/canada/toronto/economic-impact-toronto-fifa-9.7258589
```

## Cost

Cloudflare Workers free tier includes **100,000 requests/day** — more than enough for personal use. See [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/).

## Custom domain (optional)

If you own a domain on Cloudflare (e.g. `fxcbc.ca`), add a route in the Cloudflare dashboard pointing to this worker.

## Disclaimer

CBC/Radio-Canada is a trademark of the Canadian Broadcasting Corporation. This project is not affiliated with CBC.
