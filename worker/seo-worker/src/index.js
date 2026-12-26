// seoworker — SEO rendering for the mother site only.
//
// gatewayworker calls this Worker through the `SEO_WORKER` service binding for bot user
// agents on socialagent.site / www.socialagent.site. It fetches the production Pages
// project (mainbdsed.pages.dev) and injects Social Agent metadata with HTMLRewriter:
// title, description, keywords, canonical, OpenGraph, Twitter Card and Schema.org JSON-LD.
// `.pages.dev` hosts are served with `noindex, nofollow`.
//
// The old No-Code Supabase `site_settings` / `posts` queries are gone: no database, no
// Neon, no Email Service, no Marketplace. Custom Website hosts never reach this Worker.

import { normalizeHostname, normalizeUrl, removeElement } from './html.js';
import { buildHeadMarkup, isPreviewHost, motherHosts, planSeo } from './seo.js';

const DEFAULT_PAGES_ORIGIN = 'https://mainbdsed.pages.dev';

const STRIPPED_REQUEST_HEADERS = [
  'host',
  'cf-connecting-ip',
  'cf-connecting-ipv6',
  'cf-ipcountry',
  'cf-ray',
  'cf-visitor',
  'cdn-loop',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
];

const HOP_BY_HOP_HEADERS = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];

export function pagesOriginFor(env = {}) {
  try {
    const parsed = new URL(String(env.MOTHER_SITE_ORIGIN || DEFAULT_PAGES_ORIGIN).trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.origin;
  } catch {
    // fall through
  }
  return DEFAULT_PAGES_ORIGIN;
}

export function isAllowedHost(hostname, env = {}) {
  const host = normalizeHostname(hostname);
  if (!host) return false;
  return motherHosts(env).has(host) || isPreviewHost(host);
}

function textResponse(status, message, headers = {}) {
  return new Response(`${message}\n`, {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex, nofollow',
      ...headers,
    },
  });
}

// robots.txt for the mother site. Bots reach this Worker through gatewayworker, so it
// must publish the SAME policy as public/robots.txt: the public surface is allowed,
// the private application routes are disallowed, and the sitemap is advertised.
const PRIVATE_ROBOTS_PATHS = ['/dashboard', '/admin', '/telesales', '/teacher', '/influencer', '/api/'];

export function robotsResponse(hostname, env = {}) {
  const host = normalizeHostname(hostname);
  const preview = isPreviewHost(host);
  const lines = preview
    ? ['User-agent: *', 'Disallow: /']
    : ['User-agent: *', 'Allow: /', '', ...PRIVATE_ROBOTS_PATHS.map((path) => `Disallow: ${path}`)];
  const sitemap = normalizeUrl(env?.SEO_SITEMAP_URL);
  if (!preview && sitemap) lines.push('', `Sitemap: ${sitemap}`);
  return new Response(`${lines.join('\n')}\n`, {
    status: 200,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'public, max-age=300',
    },
  });
}

class HeadInjector {
  constructor(markup) {
    this.markup = markup;
    this.injected = false;
  }

  element(element) {
    if (this.injected) return;
    this.injected = true;
    element.onEndTag((endTag) => {
      endTag.before(this.markup, { html: true });
    });
  }
}

function rewriteLocation(location, fromOrigin, toOrigin) {
  if (!location) return location;
  try {
    const target = new URL(location, fromOrigin);
    if (target.origin !== new URL(fromOrigin).origin) return location;
    return `${toOrigin}${target.pathname}${target.search}${target.hash}`;
  } catch {
    return location;
  }
}

function isHtmlResponse(response, request) {
  if (request.method === 'HEAD') return false;
  return (response.headers.get('content-type') || '').toLowerCase().includes('text/html');
}

function applySeoRewriter(response, plan) {
  if (typeof HTMLRewriter === 'undefined') return response;
  const markup = buildHeadMarkup(plan);
  return new HTMLRewriter()
    .on('title', removeElement)
    .on('meta[name="description"]', removeElement)
    .on('meta[name="keywords"]', removeElement)
    .on('meta[name="robots"]', removeElement)
    .on('meta[name="googlebot"]', removeElement)
    .on('meta[property^="og:"]', removeElement)
    .on('meta[name^="twitter:"]', removeElement)
    .on('link[rel="canonical"]', removeElement)
    .on('script[type="application/ld+json"][data-social-agent]', removeElement)
    .on('head', new HeadInjector(markup))
    .transform(response);
}

export async function handleRequest(request, env = {}) {
  const url = new URL(request.url);
  const host = normalizeHostname(url.hostname);

  // Mother site (and its Pages preview host) only.
  if (!isAllowedHost(host, env)) {
    return textResponse(404, 'Not found: seoworker only serves the Social Agent mother site.');
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return textResponse(405, 'Method not allowed', { allow: 'GET, HEAD' });
  }
  if (url.pathname === '/robots.txt') {
    return robotsResponse(host, env);
  }

  const pagesOrigin = pagesOriginFor(env);
  const target = new URL(pagesOrigin);
  target.pathname = url.pathname;
  target.search = url.search;

  const headers = new Headers(request.headers);
  for (const name of STRIPPED_REQUEST_HEADERS) headers.delete(name);
  headers.set('x-forwarded-host', host);
  headers.set('x-social-agent-seo', '1');

  let upstream;
  try {
    upstream = await fetch(
      new Request(target.toString(), { method: request.method, headers, redirect: 'manual' }),
    );
  } catch {
    return textResponse(502, 'The main site is temporarily unavailable. Please try again.');
  }

  const preview = isPreviewHost(host);
  const responseHeaders = new Headers(upstream.headers);
  for (const name of HOP_BY_HOP_HEADERS) responseHeaders.delete(name);
  responseHeaders.delete('x-robots-tag');
  responseHeaders.set('x-robots-tag', preview ? 'noindex, nofollow' : 'index, follow');
  responseHeaders.set('x-seo-worker', '1');

  const location = responseHeaders.get('location');
  if (location) {
    responseHeaders.set('location', rewriteLocation(location, pagesOrigin, url.origin));
  }

  const base = new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });

  if (!isHtmlResponse(base, request)) return base;

  const plan = planSeo({ url, env, status: base.status });
  return applySeoRewriter(base, plan);
}

export default {
  fetch(request, env, ctx) {
    return handleRequest(request, env, ctx);
  },
};
