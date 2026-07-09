const CBC_ORIGIN = 'https://www.cbc.ca';
const SITE_NAME = 'CBC News';
const THEME_COLOR = '#CC0000';
const THEPLATFORM_FEED =
  'https://link.theplatform.com/s/ExhSPC/media/guid/2655402169';

const CRAWLER_UA =
  /Discordbot|Twitterbot|facebookexternalhit|Slackbot|TelegramBot|LinkedInBot|WhatsApp|Applebot|bingbot|Googlebot/i;

const PLAYER_PATH =
  /^\/player\/play\/(?:video\/)?(?<id>(?:\d\.)?\d+)\/?$/;

const FETCH_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/json',
  'Accept-Language': 'en-CA,en;q=0.9',
};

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
      const meta = await fetchCbcMeta(cbcUrl, url.pathname);
      return embedResponse(cbcUrl, meta);
    } catch {
      return Response.redirect(cbcUrl, 302);
    }
  },
};

function isCrawler(userAgent) {
  return CRAWLER_UA.test(userAgent);
}

function isPlayerPath(pathname) {
  return PLAYER_PATH.test(pathname);
}

function getPlayerId(pathname) {
  return pathname.match(PLAYER_PATH)?.groups?.id || null;
}

async function fetchCbcMeta(cbcUrl, pathname) {
  const playerId = getPlayerId(pathname);
  const fetchUrl = playerId
    ? `${CBC_ORIGIN}/player/play/${playerId}`
    : cbcUrl;

  const html = await fetchHtml(fetchUrl);
  let meta = parseMeta(html, cbcUrl);
  const state = extractInitialState(html);

  if (state) {
    meta = mergeMeta(meta, await enrichFromInitialState(state, playerId));
  }

  if (!playerId) {
    meta = mergeMeta(meta, await enrichFromEmbeddedPlayers(html, state));
  }

  return meta;
}

async function fetchHtml(url) {
  const response = await fetch(url, {
    headers: FETCH_HEADERS,
    redirect: 'follow',
    cf: { cacheTtl: 3600, cacheEverything: true },
  });

  if (!response.ok) {
    throw new Error(`CBC returned ${response.status}`);
  }

  return response.text();
}

async function enrichFromInitialState(state, playerId) {
  const clip = state?.video?.currentClip;
  if (!clip) return null;

  const title = clip.title || null;
  const description = stripText(clip.description);
  const image = normalizeCbcImage(clip.image?.url);
  const mediaId = clip.mediaId ? String(clip.mediaId) : null;
  const video = await resolveClipVideo(clip, playerId || mediaId, mediaId);

  return {
    title,
    description,
    image: video?.thumbnail || image,
    video,
  };
}

async function enrichFromEmbeddedPlayers(html, state) {
  const mediaIds = collectEmbeddedMediaIds(html, state);
  if (!mediaIds.length) return null;

  for (const mediaId of mediaIds) {
    try {
      const playerHtml = await fetchHtml(`${CBC_ORIGIN}/player/play/${mediaId}`);
      const playerState = extractInitialState(playerHtml);
      if (!playerState?.video?.currentClip) continue;

      const enriched = await enrichFromInitialState(playerState, mediaId);
      if (enriched?.image || enriched?.video?.url) {
        return enriched;
      }
    } catch {
      // Try the next embedded clip.
    }
  }

  return null;
}

function collectEmbeddedMediaIds(html, state) {
  const ids = new Set();

  for (const init of findCaffeineInits(html)) {
    if (init.mediaId) ids.add(String(init.mediaId));
    if (init.clipId) ids.add(String(init.clipId));
  }

  for (const match of html.matchAll(/mediaId=(\d+)/gi)) {
    ids.add(match[1]);
  }

  for (const match of html.matchAll(/\/player\/play\/(?:video\/)?((?:\d\.)?\d+)/gi)) {
    ids.add(match[1]);
  }

  walkNodes(traversePath(state, 'detail', 'content', 'body'), (node) => {
    if (node?.type === 'polopoly_media' && node.content?.sourceId) {
      ids.add(String(node.content.sourceId));
    }
  });

  return [...ids];
}

function findCaffeineInits(html) {
  const inits = [];
  const pattern = /CBC\.APP\.Caffeine\.initInstance\(({[\s\S]*?})\);/g;

  for (const match of html.matchAll(pattern)) {
    try {
      inits.push(JSON.parse(jsToJson(match[1])));
    } catch {
      // Ignore malformed init blocks.
    }
  }

  return inits;
}

async function resolveClipVideo(clip, displayId, mediaId) {
  const thumbnail = normalizeCbcImage(clip.image?.url);
  const assets = clip.media?.assets || [];

  for (const asset of assets) {
    if (asset.type !== 'medianet' || !asset.key) continue;

    try {
      const assetData = await fetchJson(asset.key);
      const mp4Url = pickMp4FromAsset(assetData);
      if (mp4Url) {
        return buildVideoMeta({
          url: mp4Url,
          thumbnail,
          width: clip.media?.width,
          height: clip.media?.height,
        });
      }
    } catch {
      // Fall through to ThePlatform lookup.
    }
  }

  if (mediaId) {
    const platformUrl = await fetchThePlatformMp4(mediaId);
    if (platformUrl) {
      return buildVideoMeta({
        url: platformUrl,
        thumbnail,
        width: clip.media?.width,
        height: clip.media?.height,
      });
    }
  }

  if (displayId?.includes('.')) {
    return thumbnail ? { thumbnail, url: null, type: null, width: '', height: '' } : null;
  }

  return null;
}

function buildVideoMeta({ url, thumbnail, width, height }) {
  return {
    url,
    type: guessVideoType(url),
    width: width ? String(width) : '',
    height: height ? String(height) : '',
    thumbnail,
  };
}

function pickMp4FromAsset(assetData) {
  const direct = assetData?.url || assetData?.downloadUrl;
  if (typeof direct === 'string' && /\.mp4/i.test(direct)) {
    return direct;
  }

  if (typeof direct === 'string' && /\.m3u8/i.test(direct)) {
    const base = direct.match(/^(https?:\/\/[^?#]+\/)/i)?.[1];
    if (base) {
      return `${base.replace(/\/$/, '')}.mp4`;
    }
  }

  return null;
}

async function fetchThePlatformMp4(mediaId) {
  const url = `${THEPLATFORM_FEED}/${mediaId}?mbr=true&formats=MPEG4,FLV,MP3`;
  const response = await fetch(url, {
    headers: FETCH_HEADERS,
    cf: { cacheTtl: 3600, cacheEverything: true },
  });

  if (!response.ok) return null;

  const xml = await response.text();
  const patterns = [
    /type="video\/mp4"[^>]*url="([^"]+)"/i,
    /url="([^"]+\.mp4[^"]*)"[^>]*type="video\/mp4"/i,
    /<media:content[^>]+type="video\/mp4"[^>]+url="([^"]+)"/i,
  ];

  for (const pattern of patterns) {
    const match = xml.match(pattern);
    if (match?.[1]) {
      return decodeHtmlEntities(match[1]);
    }
  }

  return null;
}

async function fetchJson(url) {
  const response = await fetch(url, {
    headers: FETCH_HEADERS,
    cf: { cacheTtl: 3600, cacheEverything: true },
  });

  if (!response.ok) {
    throw new Error(`JSON fetch failed: ${response.status}`);
  }

  return response.json();
}

function parseMeta(html, pageUrl) {
  const jsonLd = parseJsonLd(html);

  const title =
    getMetaContent(html, 'og:title') ||
    jsonLd.title ||
    getTagContent(html, 'title') ||
    'CBC News';

  const description =
    getMetaContent(html, 'og:description') ||
    getMetaContent(html, 'description') ||
    jsonLd.description ||
    '';

  let image =
    getMetaContent(html, 'og:image') ||
    getMetaContent(html, 'og:image:url') ||
    getMetaContent(html, 'og:image:secure_url') ||
    getMetaContent(html, 'twitter:image') ||
    jsonLd.image ||
    jsonLd.video?.thumbnail ||
    pickBestCbcImage(html) ||
    '';

  image = absolutizeUrl(image, pageUrl);

  const videoUrl =
    getMetaContent(html, 'og:video:secure_url') ||
    getMetaContent(html, 'og:video:url') ||
    getMetaContent(html, 'og:video') ||
    jsonLd.video?.url ||
    findDirectVideoUrl(html);

  const video = videoUrl
    ? buildVideoMeta({
        url: absolutizeUrl(videoUrl, pageUrl),
        thumbnail: image,
        width: getMetaContent(html, 'og:video:width') || jsonLd.video?.width,
        height: getMetaContent(html, 'og:video:height') || jsonLd.video?.height,
      })
    : null;

  if (video?.thumbnail && !getMetaContent(html, 'og:image')) {
    image = video.thumbnail;
  }

  return { title, description, image, video };
}

function mergeMeta(base, extra) {
  if (!extra) return base;

  return {
    title: extra.title || base.title,
    description: extra.description || base.description,
    image: pickPreferredImage(base.image, extra.image),
    video: extra.video?.url ? extra.video : base.video || extra.video,
  };
}

function pickPreferredImage(current, candidate) {
  if (!candidate) return current;
  if (!current) return candidate;
  return scoreCbcImage(candidate) > scoreCbcImage(current) ? candidate : current;
}

function scoreCbcImage(url) {
  if (!url) return 0;
  const resize = url.match(/Resize=(\d+)/i)?.[1];
  if (resize) return Number(resize);
  if (/1920|1280|620/.test(url)) return 620;
  if (/author|profile|avatar/i.test(url)) return 10;
  return 100;
}

function pickBestCbcImage(html) {
  const images = [
    ...(html.match(/https:\/\/i\.cbc\.ca\/ais\/[^"'\s<>]+/gi) || []),
  ].map((url) => normalizeCbcImage(url));

  if (!images.length) return null;

  return images.sort((a, b) => scoreCbcImage(b) - scoreCbcImage(a))[0];
}

function normalizeCbcImage(url) {
  if (!url) return '';
  return decodeHtmlEntities(url);
}

function extractInitialState(html) {
  const match = html.match(/window\.__INITIAL_STATE__\s*=\s*({[\s\S]*?})\s*;/);
  if (!match?.[1]) return null;

  try {
    return JSON.parse(jsToJson(match[1]));
  } catch {
    return null;
  }
}

function jsToJson(text) {
  return text
    .replace(/,\s*([}\]])/g, '$1')
    .replace(/:\s*undefined/g, ':null')
    .replace(/([\{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, '$1"$2":');
}

function parseJsonLd(html) {
  const result = { title: null, description: null, image: null, video: null };
  const scripts = html.match(
    /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  );
  if (!scripts) return result;

  for (const block of scripts) {
    const match = block.match(/>([\s\S]*?)<\/script>/i);
    if (!match?.[1]) continue;

    try {
      collectJsonLd(JSON.parse(match[1].trim()), result);
    } catch {
      // Ignore invalid JSON-LD blocks.
    }
  }

  return result;
}

function collectJsonLd(data, result) {
  const items = Array.isArray(data) ? data : [data];

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;

    if (Array.isArray(item['@graph'])) {
      collectJsonLd(item['@graph'], result);
    }

    const type = item['@type'];
    const types = Array.isArray(type) ? type : type ? [type] : [];

    if (types.includes('NewsArticle') || types.includes('Article')) {
      result.title ||= item.headline || item.name;
      result.description ||= item.description;
      result.image ||= firstUrl(item.image);
    }

    if (types.includes('VideoObject')) {
      result.video = {
        url: item.contentUrl || item.embedUrl || result.video?.url || null,
        thumbnail: firstUrl(item.thumbnailUrl) || result.video?.thumbnail || null,
        type: item.encodingFormat || result.video?.type || null,
        width: item.width ? String(item.width) : result.video?.width || '',
        height: item.height ? String(item.height) : result.video?.height || '',
      };
      result.title ||= item.name;
      result.description ||= item.description;
      result.image ||= firstUrl(item.thumbnailUrl);
    }
  }
}

function firstUrl(value) {
  if (!value) return null;
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return firstUrl(value[0]);
  if (typeof value === 'object') return value.url || value.contentUrl || null;
  return null;
}

function walkNodes(value, visit) {
  if (Array.isArray(value)) {
    for (const item of value) walkNodes(item, visit);
    return;
  }

  if (!value || typeof value !== 'object') return;

  visit(value);

  for (const nested of Object.values(value)) {
    walkNodes(nested, visit);
  }
}

function traversePath(root, ...path) {
  let current = root;
  for (const key of path) {
    if (!current || typeof current !== 'object') return null;
    current = current[key];
  }
  return current;
}

function findDirectVideoUrl(html) {
  const patterns = [
    /"(?:contentUrl|videoUrl|mp4Url)"\s*:\s*"(https:[^"]+\.mp4[^"]*)"/i,
    /"(https:[^"]+\.mp4(?:\?[^"]*)?)"/i,
  ];

  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match?.[1]) {
      return decodeHtmlEntities(match[1]);
    }
  }

  return null;
}

function guessVideoType(url) {
  if (/\.m3u8/i.test(url)) return 'application/x-mpegURL';
  if (/\.webm/i.test(url)) return 'video/webm';
  return 'video/mp4';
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

function stripText(value) {
  if (typeof value !== 'string') return '';
  return value.trim();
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
  const video = meta.video;
  const ogType = video?.url ? 'video.other' : 'article';
  const twitterCard = video?.url ? 'player' : 'summary_large_image';

  const videoTags = video?.url
    ? `
  <meta property="og:video" content="${escapeHtml(video.url)}">
  <meta property="og:video:url" content="${escapeHtml(video.url)}">
  <meta property="og:video:secure_url" content="${escapeHtml(video.url)}">
  <meta property="og:video:type" content="${escapeHtml(video.type)}">
  ${video.width ? `<meta property="og:video:width" content="${escapeHtml(video.width)}">` : ''}
  ${video.height ? `<meta property="og:video:height" content="${escapeHtml(video.height)}">` : ''}
  <meta name="twitter:player" content="${url}">
  ${video.width ? `<meta name="twitter:player:width" content="${escapeHtml(video.width)}">` : ''}
  ${video.height ? `<meta name="twitter:player:height" content="${escapeHtml(video.height)}">` : ''}
  <meta name="twitter:player:stream" content="${escapeHtml(video.url)}">
  <meta name="twitter:player:stream:content_type" content="${escapeHtml(video.type)}">`
    : '';

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${title}</title>
  <meta name="description" content="${description}">
  <meta property="og:type" content="${ogType}">
  <meta property="og:site_name" content="${SITE_NAME}">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${description}">
  <meta property="og:url" content="${url}">
  ${image ? `<meta property="og:image" content="${image}">` : ''}
  ${videoTags}
  <meta name="twitter:card" content="${twitterCard}">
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
  const host = origin.replace(/^https:\/\//, '');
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
  <p>Replace <code>www.cbc.ca</code> with <code>${host}</code> in any CBC link:</p>
  <div class="example">
    <p><strong>News article:</strong><br><code>${origin}/news/canada/toronto/article-9.7258589</code></p>
    <p><strong>Player video:</strong><br><code>${origin}/player/play/video/9.7259274</code></p>
  </div>
  <p>Works for news pages and CBC player links. Discord reads Open Graph tags from this proxy; clicking the link redirects to CBC.</p>
</body>
</html>`;

  return new Response(html, {
    headers: { 'Content-Type': 'text/html;charset=UTF-8' },
  });
}
