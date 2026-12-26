// Crawler / social-preview detection.
// Bots are the only traffic that may reach `seoworker` (mother site) or get the raw,
// un-injected origin HTML (custom websites, so Yoast/SEO plugins stay intact).

const BOT_UA_RE = new RegExp(
  [
    'googlebot',
    'google-inspectiontool',
    'storebot-google',
    'bingbot',
    'bingpreview',
    'adidxbot',
    'slurp',
    'duckduckbot',
    'baiduspider',
    'yandex',
    'sogou',
    'exabot',
    'facebot',
    'facebookexternalhit',
    'facebookcatalog',
    'twitterbot',
    'linkedinbot',
    'pinterestbot',
    'pinterest/0.',
    'whatsapp',
    'telegrambot',
    'slackbot',
    'discordbot',
    'applebot',
    'semrushbot',
    'ahrefsbot',
    'mj12bot',
    'dotbot',
    'petalbot',
    'bytespider',
    'gptbot',
    'chatgpt-user',
    'oai-searchbot',
    'claudebot',
    'perplexitybot',
    'ccbot',
    'amazonbot',
    'uptimerobot',
    'pingdom',
    'site24x7',
    'statuscake',
    'headlesschrome',
    'lighthouse',
  ].join('|'),
  'i',
);

export function isBotUserAgent(userAgent) {
  if (typeof userAgent !== 'string') return false;
  const ua = userAgent.trim();
  if (!ua) return false;
  return BOT_UA_RE.test(ua);
}

export function isBotRequest(request) {
  if (!request || typeof request.headers?.get !== 'function') return false;
  if (isBotUserAgent(request.headers.get('user-agent') || '')) return true;
  // Chrome "prerender" and Facebook/LinkedIn link previews use this header.
  const purpose = (request.headers.get('x-purpose') || request.headers.get('sec-purpose') || '').toLowerCase();
  return purpose.includes('preview') || purpose.includes('prerender');
}
