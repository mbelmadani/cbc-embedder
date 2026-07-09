const CBC_ORIGIN = 'https://www.cbc.ca';
const SITE_NAME = 'CBC News';
const THEME_COLOR = '#CC0000';

const CRAWLER_UA =
  /Discordbot|Twitterbot|facebookexternalhit|Slackbot|TelegramBot|LinkedInBot|WhatsApp|Applebot|bingbot|Googlebot/i;

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === '/' || url.pathname === '/favicon.ico') {
      return landingPage(url.origin);
    }

    const cbcUrl = `${CBC_ORIGIN}${url.pathname}${url.search}`;
    const userAgent = request.headers.get('User-Agent') || '';

    if (!isCrawler(userAgent)) {
      return Response.redirect(cbcUrl, 302);
    }

    try {
      const meta = await fetchCbcMeta(cbcUrl);
      return embedResponse(cbcUrl, meta);
    } catch {
      return Response.redirect(cbcUrl, 302);
    }
  },
};

function isCrawler(userAgent) {
  return CRAWLER_UA.test(userAgent);
}

async function fetchCbcMeta(cbcUrl) {
  const response = await fetch(cbcUrl, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-CA,en;q=0.9',
    },
    redirect: 'follow',
    cf: { cacheTtl: 3600, cacheEverything: true },
  });

  if (!response.ok) {
    throw new Error(`CBC returned ${response.status}`);
  }

  const html = await response.text();
  return parseMeta(html, cbcUrl);
}

function parseMeta(html, pageUrl) {
  const title =
    getMetaContent(html, 'og:title') ||
    getTagContent(html, 'title') ||
    'CBC News';

  const description =
    getMetaContent(html, 'og:description') ||
    getMetaContent(html, 'description') ||
    '';

  let image =
    getMetaContent(html, 'og:image') ||
    getMetaContent(html, 'og:image:url') ||
    getMetaContent(html, 'twitter:image') ||
    '';

  image = absolutizeUrl(image, pageUrl);

  return { title, description, image };
}

function getMetaContent(html, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [
    new RegExp(
      `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']*)["']`,
      'i',
    ),
    new RegExp(
      `<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${escaped}["']`,
      'i',
    ),
  ];

  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match?.[1]) {
      return decodeHtmlEntities(match[1].trim());
    }
  }

  return null;
}

function getTagContent(html, tag) {
  const match = html.match(new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`, 'i'));
  return match?.[1] ? decodeHtmlEntities(match[1].trim()) : null;
}

function absolutizeUrl(value, base) {
  if (!value) return '';
  try {
    return new URL(value, base).href;
  } catch {
    return value;
  }
}

function decodeHtmlEntities(value) {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

function escapeHtml(value) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function embedResponse(cbcUrl, meta) {
  const title = escapeHtml(meta.title);
  const description = escapeHtml(meta.description);
  const image = escapeHtml(meta.image);
  const url = escapeHtml(cbcUrl);

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${title}</title>
  <meta name="description" content="${description}">
  <meta property="og:type" content="article">
  <meta property="og:site_name" content="${SITE_NAME}">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${description}">
  <meta property="og:url" content="${url}">
  ${image ? `<meta property="og:image" content="${image}">` : ''}
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${title}">
  <meta name="twitter:description" content="${description}">
  ${image ? `<meta name="twitter:image" content="${image}">` : ''}
  <meta name="theme-color" content="${THEME_COLOR}">
  <link rel="canonical" href="${url}">
  <meta http-equiv="refresh" content="0;url=${url}">
</head>
<body>
  <p><a href="${url}">${title}</a></p>
</body>
</html>`;

  return new Response(html, {
    headers: {
      'Content-Type': 'text/html;charset=UTF-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}

function landingPage(origin) {
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>FxCBC — Better CBC embeds for Discord</title>
  <meta name="description" content="Fix CBC.ca link previews on Discord. Replace www.cbc.ca with this domain in any CBC link.">
  <meta property="og:title" content="FxCBC — Better CBC embeds for Discord">
  <meta property="og:description" content="Replace www.cbc.ca with this worker URL to get rich link previews on Discord.">
  <meta name="theme-color" content="${THEME_COLOR}">
  <style>
    body { font-family: system-ui, sans-serif; max-width: 40rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.5; }
    code { background: #f4f4f4; padding: 0.15rem 0.35rem; border-radius: 4px; }
    .example { background: #f9f9f9; border-left: 4px solid ${THEME_COLOR}; padding: 1rem; margin: 1rem 0; }
  </style>
</head>
<body>
  <h1>FxCBC</h1>
  <p>Better link previews for <strong>CBC.ca</strong> on Discord and other chat apps.</p>
  <h2>Usage</h2>
  <p>Replace <code>www.cbc.ca</code> with <code>${origin.replace(/^https:\/\//, '')}</code> in any CBC link:</p>
  <div class="example">
    <p><strong>Before:</strong><br><code>https://www.cbc.ca/news/canada/toronto/article-9.7258589</code></p>
    <p><strong>After:</strong><br><code>${origin}/news/canada/toronto/article-9.7258589</code></p>
  </div>
  <p>Discord's crawler reads Open Graph tags from this proxy. Clicking the link redirects you to the real CBC article.</p>
</body>
</html>`;

  return new Response(html, {
    headers: { 'Content-Type': 'text/html;charset=UTF-8' },
  });
}
