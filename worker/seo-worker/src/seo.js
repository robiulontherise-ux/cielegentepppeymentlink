// Social Agent mother-site SEO metadata.
// Pure functions only: the Worker (src/index.js) wires them into HTMLRewriter, and the
// unit tests exercise them directly with hostile input.

import { escapeHtml, normalizeHostname, normalizeUrl, sanitizeText, serializeJsonLd } from './html.js';

export const DEFAULT_SITE_NAME = 'Social Agent';
export const DEFAULT_DESCRIPTION =
  'Social Agent feature builder and account access portal for E-Commerce, Digital & Course businesses.';
export const DEFAULT_KEYWORDS =
  'social agent, ecommerce growth platform, digital product business, online course business, payment link, checkout, marketing automation';

const DEFAULT_MOTHER_HOSTS = ['socialagent.site', 'www.socialagent.site'];
const MAX_TITLE = 70;
const MAX_DESCRIPTION = 300;

// Static, indexable routes of the mother site. Unknown paths still get sensible metadata.
const PAGE_SEO = {
  '/': {
    title: 'Social Agent — E-Commerce & Digital Business Growth Platform',
    description: DEFAULT_DESCRIPTION,
  },
  '/pricing': {
    title: 'Pricing — Social Agent',
    description: 'Simple Social Agent plans for E-Commerce, digital product and online course businesses.',
  },
  '/docs': {
    title: 'Documentation — Social Agent',
    description: 'Integration guides for checkout, custom domains and server-side tracking with Social Agent.',
  },
  '/login': {
    title: 'Log in — Social Agent',
    description: 'Sign in to your Social Agent account.',
    noindex: true,
  },
  '/signup': {
    title: 'Create an account — Social Agent',
    description: 'Create your Social Agent account and start building.',
    noindex: true,
  },
  '/dashboard': { title: 'Dashboard — Social Agent', description: 'Your Social Agent dashboard.', noindex: true },
  '/mysite': { title: 'My Site — Social Agent', description: 'Manage your Social Agent website.', noindex: true },
};

export function motherHosts(env = {}) {
  const hosts = new Set(DEFAULT_MOTHER_HOSTS);
  for (const key of ['MOTHER_HOST', 'MOTHER_WWW_HOST']) {
    const host = normalizeHostname(env?.[key]);
    if (host) hosts.add(host);
  }
  return hosts;
}

export function isPreviewHost(hostname) {
  const host = normalizeHostname(hostname);
  return host.endsWith('.pages.dev');
}

export function normalizePathname(pathname) {
  let path = typeof pathname === 'string' && pathname ? pathname : '/';
  if (!path.startsWith('/')) path = `/${path}`;
  if (path.length > 1) path = path.replace(/\/+$/, '') || '/';
  return path;
}

export function humanizePath(pathname) {
  const path = normalizePathname(pathname);
  if (path === '/') return '';
  let decoded = path.slice(1);
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // keep the raw segment when it is not valid percent-encoding
  }
  return sanitizeText(
    decoded
      .replace(/[/_-]+/g, ' ')
      .replace(/\.(html?|php|aspx?)$/i, '')
      .trim()
      .replace(/\b\w/g, (char) => char.toUpperCase()),
    60,
  );
}

function clamp(value, max) {
  const text = sanitizeText(value, max + 40);
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

export function siteOriginFor(env = {}) {
  const apex = normalizeHostname(env?.MOTHER_HOST) || 'socialagent.site';
  return `https://${apex}`;
}

export function planSeo({ url, env = {}, status = 200 } = {}) {
  const requestUrl = url instanceof URL ? url : new URL(String(url || 'https://socialagent.site/'));
  const host = normalizeHostname(requestUrl.hostname);
  const preview = isPreviewHost(host);
  const siteOrigin = siteOriginFor(env);
  const siteName = sanitizeText(env?.SITE_NAME, 80) || DEFAULT_SITE_NAME;
  const path = normalizePathname(requestUrl.pathname);
  const entry = PAGE_SEO[path] || null;
  const humanized = humanizePath(path);

  const title = clamp(entry?.title || (humanized ? `${humanized} — ${siteName}` : siteName), MAX_TITLE);
  const description = clamp(entry?.description || DEFAULT_DESCRIPTION, MAX_DESCRIPTION);
  const keywords = entry?.keywords || DEFAULT_KEYWORDS;

  const isError = Number(status) >= 400;
  const noindex = preview || isError || entry?.noindex === true;
  const robots = preview
    ? 'noindex, nofollow, noarchive, nosnippet'
    : noindex
      ? 'noindex, follow'
      : 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';

  const canonicalUrl = preview || isError ? '' : `${siteOrigin}${path === '/' ? '/' : path}`;
  const ogImage = normalizeUrl(env?.SEO_OG_IMAGE) || `${siteOrigin}/og-image.png`;

  return {
    hostname: host,
    preview,
    siteName,
    siteOrigin,
    path,
    title,
    description,
    keywords,
    robots,
    noindex,
    canonicalUrl,
    ogImage,
    ogType: entry?.ogType || 'website',
    twitterSite: sanitizeText(env?.SEO_TWITTER_SITE, 40),
    status: Number(status) || 200,
  };
}

export function buildJsonLd(plan) {
  const pageUrl = plan.canonicalUrl || `${plan.siteOrigin}${plan.path === '/' ? '/' : plan.path}`;
  const graph = [
    {
      '@type': 'Organization',
      '@id': `${plan.siteOrigin}/#organization`,
      name: plan.siteName,
      url: `${plan.siteOrigin}/`,
      logo: plan.ogImage,
    },
    {
      '@type': 'WebSite',
      '@id': `${plan.siteOrigin}/#website`,
      url: `${plan.siteOrigin}/`,
      name: plan.siteName,
      description: plan.description,
      publisher: { '@id': `${plan.siteOrigin}/#organization` },
      inLanguage: 'en',
    },
    {
      '@type': 'WebPage',
      '@id': `${pageUrl}#webpage`,
      url: pageUrl,
      name: plan.title,
      description: plan.description,
      isPartOf: { '@id': `${plan.siteOrigin}/#website` },
      inLanguage: 'en',
    },
  ];

  if (plan.path !== '/') {
    graph.push({
      '@type': 'BreadcrumbList',
      '@id': `${pageUrl}#breadcrumb`,
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: plan.siteName, item: `${plan.siteOrigin}/` },
        { '@type': 'ListItem', position: 2, name: humanizePath(plan.path) || plan.siteName, item: pageUrl },
      ],
    });
  }

  return { '@context': 'https://schema.org', '@graph': graph };
}

function metaTag(attribute, name, content) {
  if (!content) return '';
  return `<meta ${attribute}="${escapeHtml(name)}" content="${escapeHtml(content)}">`;
}

// Full <head> block: title, description, keywords, canonical, OpenGraph, Twitter Card and
// Schema.org JSON-LD. Every attribute is escaped and JSON-LD never contains a raw `<`.
export function buildHeadMarkup(plan) {
  const tags = [
    `<title>${escapeHtml(plan.title)}</title>`,
    metaTag('name', 'description', plan.description),
    metaTag('name', 'keywords', plan.keywords),
    metaTag('name', 'robots', plan.robots),
    plan.canonicalUrl ? `<link rel="canonical" href="${escapeHtml(plan.canonicalUrl)}">` : '',
    metaTag('property', 'og:type', plan.ogType),
    metaTag('property', 'og:site_name', plan.siteName),
    metaTag('property', 'og:title', plan.title),
    metaTag('property', 'og:description', plan.description),
    metaTag('property', 'og:url', plan.canonicalUrl || `${plan.siteOrigin}${plan.path}`),
    metaTag('property', 'og:image', plan.ogImage),
    metaTag('property', 'og:image:alt', plan.title),
    metaTag('property', 'og:locale', 'en_US'),
    metaTag('name', 'twitter:card', 'summary_large_image'),
    metaTag('name', 'twitter:title', plan.title),
    metaTag('name', 'twitter:description', plan.description),
    metaTag('name', 'twitter:image', plan.ogImage),
    metaTag('name', 'twitter:site', plan.twitterSite),
    `<script type="application/ld+json" data-social-agent="1">${serializeJsonLd(buildJsonLd(plan))}</script>`,
  ];
  return tags.filter(Boolean).join('\n    ');
}
