// KV + R2 only Middle Worker for the No-Code Website Builder (zero SQL / zero Hyperdrive).
// Automatically rolls over to the next configured Cloudflare $5 Paid account
// (CF_ACCOUNT_1_ID/TOKEN -> CF_ACCOUNT_2_ID/TOKEN -> ...) once ACCOUNT_WORKER_LIMIT (default 400) is reached.

import { DEFAULT_DESIGN, sanitizeDesign, buildClientWorkerSource } from './clientTemplate.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BRAND_CODE_RE = /^[a-zA-Z0-9_-]{3,80}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,98}[a-z0-9]?$/;
const HOSTNAME_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])?$/;
const ZONE_ID_RE = /^[a-f0-9]{32}$/i;
const ACCOUNT_ID_RE = /^[a-f0-9]{32}$/i;
const JWT_ISSUER = 'social-agent';
const UPLOAD_MAX_BYTES = 3 * 1024 * 1024;
const ALLOWED_UPLOAD_TYPES = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const kvKeys = {
  accountCounts: 'nc:account_counts',
  sitesIndex: 'nc:sites_index',
  site: (brand) => `nc:site:${brand}`,
  subdomain: (host) => `nc:subdomain:${host}`,
  ownerSites: (email) => `nc:owner:${email}`,
  postsIndex: (brand) => `posts_index:${brand}`,
  post: (brand, slug) => `post:${brand}:${slug}`,
  categories: (brand) => `categories:${brand}`,
  allowedHost: (host) => `allowed-host:${host}`,
};

function getCorsHeaders(request, env) {
  const origin = request.headers.get('origin') || '';
  if (!origin) return {};
  const allowed = new Set();
  if (typeof env.ALLOWED_ORIGINS === 'string') {
    for (const raw of env.ALLOWED_ORIGINS.split(',')) {
      const candidate = raw.trim();
      if (!candidate) continue;
      try { allowed.add(new URL(candidate).origin); } catch {}
    }
  }
  try { allowed.add(new URL(request.url).origin); } catch {}
  if (allowed.has(origin)) {
    return {
      'access-control-allow-origin': origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-headers': 'authorization,content-type,x-requested-with,x-brand-code,x-worker-key',
      'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
      vary: 'Origin',
    };
  }
  return {};
}

function json(data, status = 200, request = null, env = null, extraHeaders = {}) {
  const cors = request && env ? getCorsHeaders(request, env) : {};
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...cors,
      ...extraHeaders,
    },
  });
}

async function readJson(request) {
  try {
    const body = await request.json();
    return body && typeof body === 'object' ? body : {};
  } catch {
    return {};
  }
}

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function normalizeHostname(value) {
  if (typeof value !== 'string') return '';
  return value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/:\d+$/, '');
}

function bytesToHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function base64UrlEncodeBytes(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecodeToBytes(input) {
  if (typeof input !== 'string' || !/^[A-Za-z0-9_-]+$/.test(input)) return null;
  try {
    const padded = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function timingSafeEqualBytes(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

function timingSafeEqualText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const enc = new TextEncoder();
  return timingSafeEqualBytes(enc.encode(a), enc.encode(b));
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value)));
  return bytesToHex(new Uint8Array(digest));
}

function randomSecret(byteLength = 32) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64UrlEncodeBytes(bytes);
}

function safeHttpsUrl(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed.slice(0, 500);
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.toString().slice(0, 500);
  } catch {
    return '';
  }
  return '';
}

function isSuperAdmin(email, env) {
  if (!email || typeof env.ADMIN_EMAILS !== 'string') return false;
  const admins = env.ADMIN_EMAILS.split(',').map((s) => normalizeEmail(s)).filter(Boolean);
  return admins.includes(normalizeEmail(email));
}

// ---------- KV helpers ----------

async function readJsonKv(env, key, fallback) {
  if (!env.BRAND_KV) throw new Error('BRAND_KV binding is not configured.');
  const raw = await env.BRAND_KV.get(key);
  if (!raw) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

async function writeJsonKv(env, key, value) {
  if (!env.BRAND_KV) throw new Error('BRAND_KV binding is not configured.');
  await env.BRAND_KV.put(key, JSON.stringify(value));
}

// ---------- Multi-account env discovery & 400-worker rollover ----------

function getWorkerLimitPerAccount(env) {
  const parsed = Number(env.ACCOUNT_WORKER_LIMIT);
  if (!Number.isFinite(parsed) || parsed < 1) return 400;
  return Math.min(Math.floor(parsed), 500);
}

function getConfiguredAccounts(env) {
  const accounts = [];
  for (let slot = 1; slot <= 20; slot += 1) {
    const accountId = String(env[`CF_ACCOUNT_${slot}_ID`] || '').trim();
    const apiToken = String(env[`CF_ACCOUNT_${slot}_TOKEN`] || '').trim();
    if (ACCOUNT_ID_RE.test(accountId) && apiToken.length >= 20) {
      accounts.push({ slot: String(slot), accountId, apiToken });
    }
  }
  return accounts;
}

function findAccountBySlot(env, slot) {
  const accounts = getConfiguredAccounts(env);
  return accounts.find((a) => a.slot === String(slot)) || null;
}

async function getAccountCounts(env) {
  const raw = await readJsonKv(env, kvKeys.accountCounts, {});
  return raw && typeof raw === 'object' ? raw : {};
}

async function pickAvailableAccount(env) {
  const limit = getWorkerLimitPerAccount(env);
  const accounts = getConfiguredAccounts(env);
  const counts = await getAccountCounts(env);

  for (const acc of accounts) {
    const used = Math.max(0, Number(counts[acc.slot]) || 0);
    if (used < limit) {
      return { account: acc, used, limit, counts };
    }
  }
  return { account: null, used: 0, limit, counts, accountsCount: accounts.length };
}

// ---------- JWT verification (matches authworker HS256 format) ----------

async function importJwtKey(secret) {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new Error('JWT_Secret must be configured with at least 32 characters.');
  }
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
}

function extractBearerOrCookie(request) {
  const auth = request.headers.get('authorization') || '';
  if (auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return { token, fromCookie: false };
  }
  const cookieHeader = request.headers.get('cookie') || '';
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith('session=')) return { token: trimmed.slice('session='.length).trim(), fromCookie: true };
    if (trimmed.startsWith('nc_session=')) return { token: trimmed.slice('nc_session='.length).trim(), fromCookie: true };
  }
  return { token: '', fromCookie: false };
}

function isOriginAllowed(request, env) {
  const origin = request.headers.get('origin') || '';
  if (!origin) return false;
  try {
    if (origin === new URL(request.url).origin) return true;
  } catch {}
  if (typeof env.ALLOWED_ORIGINS === 'string') {
    for (const raw of env.ALLOWED_ORIGINS.split(',')) {
      const candidate = raw.trim();
      if (!candidate) continue;
      try { if (origin === new URL(candidate).origin) return true; } catch {}
    }
  }
  return false;
}

async function authenticateUser(request, env) {
  const { token, fromCookie } = extractBearerOrCookie(request);
  if (!token) return null;
  const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method);
  if (fromCookie && isMutation && !isOriginAllowed(request, env) && !request.headers.get('x-requested-with')) {
    return null;
  }

  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [hSeg, pSeg, sSeg] = parts;
  const hBytes = base64UrlDecodeToBytes(hSeg);
  const pBytes = base64UrlDecodeToBytes(pSeg);
  const sBytes = base64UrlDecodeToBytes(sSeg);
  if (!hBytes || !pBytes || !sBytes) return null;

  let header;
  let payload;
  try {
    header = JSON.parse(new TextDecoder().decode(hBytes));
    payload = JSON.parse(new TextDecoder().decode(pBytes));
  } catch {
    return null;
  }
  if (header?.alg !== 'HS256' || header?.typ !== 'JWT') return null;

  const key = await importJwtKey(env.JWT_Secret);
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    sBytes,
    new TextEncoder().encode(`${hSeg}.${pSeg}`),
  );
  if (!valid) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (
    payload?.iss !== JWT_ISSUER
    || typeof payload?.sub !== 'string'
    || !EMAIL_RE.test(payload.sub)
    || typeof payload?.exp !== 'number'
    || payload.exp <= nowSec
  ) {
    return null;
  }

  return {
    email: normalizeEmail(payload.sub),
    clientId: payload.client_id ? String(payload.client_id) : '',
    brandCode: payload.brand_unique_code ? String(payload.brand_unique_code) : '',
    isAdmin: isSuperAdmin(payload.sub, env),
  };
}

// ---------- Worker-to-Worker auth (X-Brand-Code + X-Worker-Key) ----------

async function authenticateWorker(request, env) {
  const brandCode = String(request.headers.get('x-brand-code') || '').trim();
  const workerKey = String(request.headers.get('x-worker-key') || '').trim();
  if (!BRAND_CODE_RE.test(brandCode) || workerKey.length < 24) return null;

  const site = await readJsonKv(env, kvKeys.site(brandCode), null);
  if (!site?.worker_key_hash) return null;

  const providedHash = await sha256Hex(workerKey);
  if (!timingSafeEqualText(providedHash, site.worker_key_hash)) return null;

  // Optionally double-check calling origin/hostname when browser or custom header passes it.
  const hostHeader = normalizeHostname(request.headers.get('x-site-host') || '');
  if (hostHeader && HOSTNAME_RE.test(hostHeader)) {
    const mapped = await env.BRAND_KV.get(kvKeys.allowedHost(hostHeader));
    if (mapped !== brandCode) return null;
  }
  return site;
}

// ---------- Cloudflare REST API helpers ----------

async function cfRequest(token, path, options = {}) {
  const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...options,
    headers: {
      authorization: `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    const errMsg = data?.errors?.map((e) => e.message).join('; ') || `Cloudflare API HTTP ${res.status}`;
    throw new Error(errMsg);
  }
  return data.result;
}

async function deriveWorkerPurgeSecret(env, brandCode) {
  if (!env.INTERNAL_AUTH_SECRET || !brandCode) return '';
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(env.INTERNAL_AUTH_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`nc-purge:${brandCode}`));
  return bytesToHex(new Uint8Array(sig));
}

async function deployClientWorkerScript({ env, account, workerName, brandCode, workerKey, design }) {
  const source = buildClientWorkerSource({ design });
  const purgeSecret = await deriveWorkerPurgeSecret(env, brandCode);

  const bindings = [
    { type: 'plain_text', name: 'BRAND_UNIQUE_CODE', text: brandCode },
    { type: 'plain_text', name: 'MIDDLE_WORKER_URL', text: String(env.MIDDLE_WORKER_URL || '') },
    { type: 'plain_text', name: 'AUTH_LOGIN_URL', text: String(env.AUTH_LOGIN_URL || '') },
    { type: 'plain_text', name: 'SITE_NAME', text: design.siteName },
    { type: 'plain_text', name: 'SITE_TAGLINE', text: design.tagline },
    { type: 'plain_text', name: 'LOGO_URL', text: design.logoUrl },
  ];
  if (workerKey) {
    bindings.push({ type: 'secret_text', name: 'WORKER_API_KEY', text: workerKey });
    if (purgeSecret) {
      bindings.push({ type: 'secret_text', name: 'WORKER_PURGE_SECRET', text: purgeSecret });
    }
  }

  const metadata = {
    main_module: 'index.js',
    compatibility_date: '2026-12-22',
    bindings,
    keep_bindings: workerKey ? [] : ['secret_text'],
  };

  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }), 'metadata.json');
  form.append('index.js', new Blob([source], { type: 'application/javascript+module' }), 'index.js');

  await cfRequest(
    account.apiToken,
    `/accounts/${encodeURIComponent(account.accountId)}/workers/scripts/${encodeURIComponent(workerName)}`,
    { method: 'PUT', body: form },
  );
}

async function attachZoneRoute({ cfToken, zoneId, pattern, workerName }) {
  return cfRequest(cfToken, `/zones/${encodeURIComponent(zoneId)}/workers/routes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pattern, script: workerName }),
  });
}

async function deleteZoneRoute({ cfToken, zoneId, routeId }) {
  if (!zoneId || !routeId) return;
  await cfRequest(cfToken, `/zones/${encodeURIComponent(zoneId)}/workers/routes/${encodeURIComponent(routeId)}`, {
    method: 'DELETE',
  });
}

async function attachWorkerCustomDomain({ cfToken, accountId, zoneId, hostname, workerName }) {
  return cfRequest(cfToken, `/accounts/${encodeURIComponent(accountId)}/workers/domains`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      zone_id: zoneId,
      hostname,
      service: workerName,
      environment: 'production',
    }),
  });
}

// SSRF-safe purge: only calls verified KV-stored subdomain over HTTPS with per-worker HMAC secret.
async function purgeClientWorkerCache(site, env) {
  const host = normalizeHostname(site?.subdomain || '');
  if (!host || !HOSTNAME_RE.test(host) || !site?.brand_unique_code) return;
  const purgeSecret = await deriveWorkerPurgeSecret(env, site.brand_unique_code);
  if (!purgeSecret) return;
  try {
    await fetch(`https://${host}/__purge`, {
      method: 'POST',
      headers: { 'x-worker-purge': purgeSecret },
    });
  } catch {
    // Non-blocking: cache TTL expires cleanly even if unreachable.
  }
}

function publicSiteView(site) {
  return {
    brand_unique_code: site.brand_unique_code,
    worker_name: site.worker_name,
    account_slot: site.account_slot,
    subdomain: site.subdomain,
    url: site.subdomain ? `https://${site.subdomain}` : '',
    custom_domains: site.custom_domains || [],
    design_config: site.design_config || DEFAULT_DESIGN,
    created_at: site.created_at,
    last_deployed_at: site.last_deployed_at,
  };
}

// ---------- A. Site Lifecycle (auto-deploys to account with < 400 workers) ----------

async function handleCreateSite(request, env) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);

  const body = await readJson(request);
  const brandCode = String(body.brand_unique_code || '').trim();
  const sub = String(body.subdomain || '').trim().toLowerCase();
  if (!BRAND_CODE_RE.test(brandCode)) {
    return json({ message: 'Valid brand_unique_code is required.' }, 400, request, env);
  }
  if (!SUBDOMAIN_RE.test(sub)) {
    return json({ message: 'Subdomain must be 3-50 lowercase letters, numbers, or hyphens.' }, 400, request, env);
  }

  const rootDomain = String(env.SITE_ROOT_DOMAIN || '').trim().toLowerCase();
  const fullSubdomain = `${sub}.${rootDomain}`;
  if (!HOSTNAME_RE.test(fullSubdomain)) {
    return json({ message: 'SITE_ROOT_DOMAIN is not configured properly.' }, 500, request, env);
  }

  const existing = await readJsonKv(env, kvKeys.site(brandCode), null);
  if (existing) {
    return json({ message: 'A site already exists for this brand.', site: publicSiteView(existing) }, 409, request, env);
  }
  const subOwner = await env.BRAND_KV.get(kvKeys.subdomain(fullSubdomain));
  if (subOwner) {
    return json({ message: 'This subdomain is already taken.' }, 409, request, env);
  }

  const picked = await pickAvailableAccount(env);
  if (!picked.account) {
    return json({
      message: `All configured Cloudflare accounts reached the ${picked.limit}-worker limit. Add CF_ACCOUNT_N_ID and CF_ACCOUNT_N_TOKEN secret to continue.`,
      accounts_configured: picked.accountsCount || 0,
    }, 503, request, env);
  }

  const design = sanitizeDesign(body.design || {}, {
    ...DEFAULT_DESIGN,
    siteName: typeof body.siteName === 'string' && body.siteName.trim() ? body.siteName.trim() : brandCode,
  });

  const workerName = `nc-${brandCode.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 48)}`;
  const workerKey = randomSecret(32);
  const workerKeyHash = await sha256Hex(workerKey);

  // 1. Deploy new No-Code Client Worker straight into the selected account.
  await deployClientWorkerScript({
    env,
    account: picked.account,
    workerName,
    brandCode,
    workerKey,
    design,
  });

  // 2. Attach direct Worker Route for free subdomain on MAIN_ZONE_ID (if configured).
  let mainRouteId = null;
  if (env.MAIN_ZONE_ID && ZONE_ID_RE.test(env.MAIN_ZONE_ID)) {
    const mainAcc = findAccountBySlot(env, '1') || picked.account;
    const rt = await attachZoneRoute({
      cfToken: mainAcc.apiToken,
      zoneId: env.MAIN_ZONE_ID,
      pattern: `${fullSubdomain}/*`,
      workerName,
    });
    mainRouteId = rt?.id || null;
  }

  // 3. Persist minimal site state & initial empty post/category indexes in BRAND_KV.
  const now = new Date().toISOString();
  const siteRecord = {
    brand_unique_code: brandCode,
    owner_email: auth.email,
    account_slot: picked.account.slot,
    cf_account_id: picked.account.accountId,
    worker_name: workerName,
    worker_key_hash: workerKeyHash,
    subdomain: fullSubdomain,
    main_route_id: mainRouteId,
    custom_domains: [],
    domain_routes: {},
    design_config: design,
    created_at: now,
    updated_at: now,
    last_deployed_at: now,
  };

  const nextCounts = { ...picked.counts, [picked.account.slot]: picked.used + 1 };
  const ownerList = await readJsonKv(env, kvKeys.ownerSites(auth.email), []);
  const allList = await readJsonKv(env, kvKeys.sitesIndex, []);

  await Promise.all([
    writeJsonKv(env, kvKeys.site(brandCode), siteRecord),
    writeJsonKv(env, kvKeys.accountCounts, nextCounts),
    env.BRAND_KV.put(kvKeys.subdomain(fullSubdomain), brandCode),
    env.BRAND_KV.put(kvKeys.allowedHost(fullSubdomain), brandCode),
    writeJsonKv(env, kvKeys.postsIndex(brandCode), []),
    writeJsonKv(env, kvKeys.categories(brandCode), []),
    writeJsonKv(env, kvKeys.ownerSites(auth.email), ownerList.includes(brandCode) ? ownerList : [...ownerList, brandCode]),
    writeJsonKv(env, kvKeys.sitesIndex, allList.includes(brandCode) ? allList : [...allList, brandCode]),
  ]);

  return json({ ok: true, site: publicSiteView(siteRecord) }, 201, request, env);
}

async function handleListSites(request, env) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);

  const codes = auth.isAdmin
    ? await readJsonKv(env, kvKeys.sitesIndex, [])
    : await readJsonKv(env, kvKeys.ownerSites(auth.email), []);
  const list = Array.isArray(codes) ? codes : [];
  const sites = (await Promise.all(list.map((c) => readJsonKv(env, kvKeys.site(c), null))))
    .filter(Boolean)
    .map(publicSiteView);
  return json({ ok: true, sites }, 200, request, env);
}

async function handleGetSite(request, env, brandCode) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);
  if (!BRAND_CODE_RE.test(brandCode)) return json({ message: 'Invalid brand code.' }, 400, request, env);

  const site = await readJsonKv(env, kvKeys.site(brandCode), null);
  if (!site) return json({ message: 'Site not found.' }, 404, request, env);
  if (!auth.isAdmin && site.owner_email !== auth.email) return json({ message: 'Forbidden.' }, 403, request, env);
  return json({ ok: true, site: publicSiteView(site) }, 200, request, env);
}

async function handleRedeploySite(request, env, brandCode) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);
  if (!BRAND_CODE_RE.test(brandCode)) return json({ message: 'Invalid brand code.' }, 400, request, env);

  const site = await readJsonKv(env, kvKeys.site(brandCode), null);
  if (!site) return json({ message: 'Site not found.' }, 404, request, env);
  if (!auth.isAdmin && site.owner_email !== auth.email) return json({ message: 'Forbidden.' }, 403, request, env);

  const account = findAccountBySlot(env, site.account_slot);
  if (!account) return json({ message: `Cloudflare account slot ${site.account_slot} is not configured.` }, 503, request, env);

  const design = sanitizeDesign(site.design_config || {});
  await deployClientWorkerScript({
    env,
    account,
    workerName: site.worker_name,
    brandCode,
    workerKey: null,
    design,
  });
  const now = new Date().toISOString();
  await writeJsonKv(env, kvKeys.site(brandCode), { ...site, last_deployed_at: now, updated_at: now });
  return json({ ok: true, brand_unique_code: brandCode }, 200, request, env);
}

async function handleDeleteSite(request, env, brandCode) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);
  if (!BRAND_CODE_RE.test(brandCode)) return json({ message: 'Invalid brand code.' }, 400, request, env);

  const site = await readJsonKv(env, kvKeys.site(brandCode), null);
  if (!site) return json({ message: 'Site not found.' }, 404, request, env);
  if (!auth.isAdmin && site.owner_email !== auth.email) return json({ message: 'Forbidden.' }, 403, request, env);

  const account = findAccountBySlot(env, site.account_slot);
  const mainAcc = findAccountBySlot(env, '1') || account;
  if (mainAcc && site.main_route_id && env.MAIN_ZONE_ID) {
    await deleteZoneRoute({ cfToken: mainAcc.apiToken, zoneId: env.MAIN_ZONE_ID, routeId: site.main_route_id }).catch(() => {});
  }
  if (account && site.domain_routes) {
    for (const [host, meta] of Object.entries(site.domain_routes)) {
      if (meta?.route_id && meta?.zone_id) {
        await deleteZoneRoute({ cfToken: account.apiToken, zoneId: meta.zone_id, routeId: meta.route_id }).catch(() => {});
      }
      await env.BRAND_KV.delete(kvKeys.allowedHost(host)).catch(() => {});
    }
  }
  if (site.subdomain) {
    await Promise.all([
      env.BRAND_KV.delete(kvKeys.subdomain(site.subdomain)).catch(() => {}),
      env.BRAND_KV.delete(kvKeys.allowedHost(site.subdomain)).catch(() => {}),
    ]);
  }

  const counts = await getAccountCounts(env);
  const nextCounts = { ...counts, [site.account_slot]: Math.max(0, (Number(counts[site.account_slot]) || 0) - 1) };
  const ownerList = (await readJsonKv(env, kvKeys.ownerSites(site.owner_email), [])).filter((c) => c !== brandCode);
  const allList = (await readJsonKv(env, kvKeys.sitesIndex, [])).filter((c) => c !== brandCode);

  await Promise.all([
    env.BRAND_KV.delete(kvKeys.site(brandCode)),
    writeJsonKv(env, kvKeys.accountCounts, nextCounts),
    writeJsonKv(env, kvKeys.ownerSites(site.owner_email), ownerList),
    writeJsonKv(env, kvKeys.sitesIndex, allList),
  ]);
  return json({ ok: true, deleted: brandCode }, 200, request, env);
}

// ---------- B. Direct Custom Domain Routing (no Custom Hostname) ----------

async function handleAttachDomain(request, env) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);

  const body = await readJson(request);
  const brandCode = String(body.brand_unique_code || '').trim();
  const hostname = normalizeHostname(body.hostname);
  const zoneId = String(body.cf_zone_id || '').trim();
  const routeType = body.route_type === 'custom_domain' ? 'custom_domain' : 'route';

  if (!BRAND_CODE_RE.test(brandCode) || !HOSTNAME_RE.test(hostname) || !ZONE_ID_RE.test(zoneId)) {
    return json({ message: 'Valid brand_unique_code, hostname, and cf_zone_id are required.' }, 400, request, env);
  }

  const site = await readJsonKv(env, kvKeys.site(brandCode), null);
  if (!site) return json({ message: 'Site not found.' }, 404, request, env);
  if (!auth.isAdmin && site.owner_email !== auth.email) return json({ message: 'Forbidden.' }, 403, request, env);

  const account = findAccountBySlot(env, site.account_slot);
  if (!account) return json({ message: `Cloudflare account slot ${site.account_slot} is not configured.` }, 503, request, env);

  let routeId = null;
  if (routeType === 'custom_domain') {
    const dom = await attachWorkerCustomDomain({
      cfToken: account.apiToken,
      accountId: account.accountId,
      zoneId,
      hostname,
      workerName: site.worker_name,
    });
    routeId = dom?.id || null;
  } else {
    const rt = await attachZoneRoute({
      cfToken: account.apiToken,
      zoneId,
      pattern: `${hostname}/*`,
      workerName: site.worker_name,
    });
    routeId = rt?.id || null;
  }

  const nextDomains = Array.isArray(site.custom_domains) && site.custom_domains.includes(hostname)
    ? site.custom_domains
    : [...(site.custom_domains || []), hostname];
  const nextRoutes = { ...(site.domain_routes || {}), [hostname]: { zone_id: zoneId, route_id: routeId, route_type: routeType } };

  await Promise.all([
    env.BRAND_KV.put(kvKeys.allowedHost(hostname), brandCode),
    writeJsonKv(env, kvKeys.site(brandCode), { ...site, custom_domains: nextDomains, domain_routes: nextRoutes, updated_at: new Date().toISOString() }),
  ]);

  return json({ ok: true, hostname, route_type: routeType, cf_route_id: routeId }, 200, request, env);
}

async function handleDetachDomain(request, env) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);

  const body = await readJson(request);
  const brandCode = String(body.brand_unique_code || '').trim();
  const hostname = normalizeHostname(body.hostname);
  if (!BRAND_CODE_RE.test(brandCode) || !HOSTNAME_RE.test(hostname)) {
    return json({ message: 'Valid brand_unique_code and hostname are required.' }, 400, request, env);
  }

  const site = await readJsonKv(env, kvKeys.site(brandCode), null);
  if (!site) return json({ message: 'Site not found.' }, 404, request, env);
  if (!auth.isAdmin && site.owner_email !== auth.email) return json({ message: 'Forbidden.' }, 403, request, env);

  const meta = site.domain_routes?.[hostname];
  const account = findAccountBySlot(env, site.account_slot);
  if (account && meta?.route_type === 'route' && meta?.route_id && meta?.zone_id) {
    await deleteZoneRoute({ cfToken: account.apiToken, zoneId: meta.zone_id, routeId: meta.route_id }).catch(() => {});
  }

  const nextRoutes = { ...(site.domain_routes || {}) };
  delete nextRoutes[hostname];
  const nextDomains = (site.custom_domains || []).filter((d) => d !== hostname);

  await Promise.all([
    env.BRAND_KV.delete(kvKeys.allowedHost(hostname)),
    writeJsonKv(env, kvKeys.site(brandCode), { ...site, custom_domains: nextDomains, domain_routes: nextRoutes, updated_at: new Date().toISOString() }),
  ]);

  return json({ ok: true, detached: hostname }, 200, request, env);
}

async function handleDomainStatus(request, env, url) {
  const auth = await authenticateUser(request, env);
  if (!auth) return json({ message: 'Authentication required.' }, 401, request, env);
  const brandCode = String(url.searchParams.get('brand_unique_code') || '').trim();
  if (!BRAND_CODE_RE.test(brandCode)) return json({ message: 'Valid brand_unique_code is required.' }, 400, request, env);

  const site = await readJsonKv(env, kvKeys.site(brandCode), null);
  if (!site) return json({ message: 'Site not found.' }, 404, request, env);
  if (!auth.isAdmin && site.owner_email !== auth.email) return json({ message: 'Forbidden.' }, 403, request, env);

  return json({ ok: true, subdomain: site.subdomain, custom_domains: site.custom_domains || [], domain_routes: site.domain_routes || {} }, 200, request, env);
}

// ---------- C. Account Rollover Stats (Super Admin only) ----------

async function handleAccountsStats(request, env) {
  const auth = await authenticateUser(request, env);
  if (!auth?.isAdmin) return json({ message: 'Admin access required.' }, 403, request, env);

  const limit = getWorkerLimitPerAccount(env);
  const accounts = getConfiguredAccounts(env);
  const counts = await getAccountCounts(env);

  const stats = accounts.map((a) => {
    const used = Math.max(0, Number(counts[a.slot]) || 0);
    return {
      slot: a.slot,
      cf_account_id: a.accountId,
      used_workers: used,
      limit,
      remaining: Math.max(0, limit - used),
    };
  });
  return json({
    ok: true,
    needs_next_account: stats.every((s) => s.remaining === 0),
    accounts: stats,
  }, 200, request, env);
}

// ---------- D. Live Site Data API (Client Worker -> Middle Worker, KV + R2) ----------

async function handleWorkerGetPosts(request, env) {
  const site = await authenticateWorker(request, env);
  if (!site) return json({ message: 'Unauthorized worker.' }, 401, request, env);
  const list = await readJsonKv(env, kvKeys.postsIndex(site.brand_unique_code), []);
  const sorted = (Array.isArray(list) ? list : []).sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
  return json({ ok: true, posts: sorted }, 200, request, env);
}

async function handleWorkerGetPost(request, env, slug) {
  const cleanSlug = String(slug || '').trim().toLowerCase();
  if (!SLUG_RE.test(cleanSlug)) return json({ message: 'Invalid slug.' }, 400, request, env);
  const site = await authenticateWorker(request, env);
  if (!site) return json({ message: 'Unauthorized worker.' }, 401, request, env);
  const post = await readJsonKv(env, kvKeys.post(site.brand_unique_code, cleanSlug), null);
  if (!post) return json({ message: 'Post not found.' }, 404, request, env);
  return json({ ok: true, post }, 200, request, env);
}

async function handleWorkerGetCategories(request, env) {
  const site = await authenticateWorker(request, env);
  if (!site) return json({ message: 'Unauthorized worker.' }, 401, request, env);
  const list = await readJsonKv(env, kvKeys.categories(site.brand_unique_code), []);
  const sorted = (Array.isArray(list) ? list : []).sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));
  return json({ ok: true, categories: sorted }, 200, request, env);
}

async function handleWorkerGetBrand(request, env) {
  const site = await authenticateWorker(request, env);
  if (!site) return json({ message: 'Unauthorized worker.' }, 401, request, env);
  return json({
    ok: true,
    brand: {
      brand_unique_code: site.brand_unique_code,
      name: site.design_config?.siteName || site.brand_unique_code,
      logo_url: site.design_config?.logoUrl || '',
      subdomain: site.subdomain || '',
      custom_domains: site.custom_domains || [],
    },
  }, 200, request, env);
}

async function handleVerifyAllowedHost(request, env, url) {
  const host = normalizeHostname(url.searchParams.get('host') || '');
  const brandCode = String(url.searchParams.get('brand') || '').trim();
  if (!HOSTNAME_RE.test(host) || !BRAND_CODE_RE.test(brandCode)) {
    return json({ ok: false, allowed: false }, 400, request, env);
  }
  const mapped = await env.BRAND_KV.get(kvKeys.allowedHost(host));
  return json({ ok: true, allowed: mapped === brandCode }, 200, request, env);
}

// Public R2 media reader (optional fallback when no public R2 custom domain is bound)
async function handleGetPublicMedia(env, objectKey) {
  if (!env.SITE_ASSETS) return new Response('Storage unavailable', { status: 503 });
  if (!objectKey || !objectKey.startsWith('nc-sites/') || objectKey.includes('..')) {
    return new Response('Not found', { status: 404 });
  }
  const obj = await env.SITE_ASSETS.get(objectKey);
  if (!obj) return new Response('Not found', { status: 404 });
  const headers = new Headers({
    'cache-control': 'public, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
  });
  obj.writeHttpMetadata(headers);
  return new Response(obj.body, { headers });
}

// ---------- E. Admin Panel Updates (JWT + Ownership) ----------

async function requireAdminSite(request, env) {
  const auth = await authenticateUser(request, env);
  if (!auth) return { error: json({ message: 'Authentication required.' }, 401, request, env) };

  const brandCode = String(request.headers.get('x-brand-code') || auth.brandCode || '').trim();
  if (!BRAND_CODE_RE.test(brandCode)) {
    return { error: json({ message: 'Valid x-brand-code header is required.' }, 400, request, env) };
  }
  const site = await readJsonKv(env, kvKeys.site(brandCode), null);
  if (!site) return { error: json({ message: 'Site not found.' }, 404, request, env) };
  if (!auth.isAdmin && site.owner_email !== auth.email) {
    return { error: json({ message: 'Forbidden.' }, 403, request, env) };
  }
  return { auth, site, brandCode };
}

async function handleAdminUpdateDesign(request, env) {
  const check = await requireAdminSite(request, env);
  if (check.error) return check.error;

  const account = findAccountBySlot(env, check.site.account_slot);
  if (!account) return json({ message: `Cloudflare account slot ${check.site.account_slot} is not configured.` }, 503, request, env);

  const body = await readJson(request);
  const nextDesign = sanitizeDesign(body, check.site.design_config || DEFAULT_DESIGN);

  await deployClientWorkerScript({
    env,
    account,
    workerName: check.site.worker_name,
    brandCode: check.brandCode,
    workerKey: null,
    design: nextDesign,
  });
  const now = new Date().toISOString();
  await writeJsonKv(env, kvKeys.site(check.brandCode), { ...check.site, design_config: nextDesign, last_deployed_at: now, updated_at: now });
  await purgeClientWorkerCache(check.site, env);
  return json({ ok: true, design: nextDesign }, 200, request, env);
}

async function handleAdminCreatePost(request, env) {
  const check = await requireAdminSite(request, env);
  if (check.error) return check.error;

  const body = await readJson(request);
  const title = String(body.title || '').trim().slice(0, 140);
  const slug = String(body.slug || '').trim().toLowerCase();
  const content = String(body.body || '').slice(0, 100_000);
  const category = String(body.category || 'general').trim().slice(0, 60);
  const price = Math.max(0, Number(body.price) || 0);
  const thumb = safeHttpsUrl(body.thumb || '');
  const productType = body.product_type === 'physical' ? 'physical' : 'digital';
  const buttons = (Array.isArray(body.buttons) ? body.buttons : [])
    .slice(0, 6)
    .map((b) => ({ label: String(b?.label || '').trim().slice(0, 40), url: safeHttpsUrl(b?.url || '') }))
    .filter((b) => b.label && b.url);

  if (!title || !SLUG_RE.test(slug)) {
    return json({ message: 'Valid title and slug (lowercase letters, numbers, hyphens) are required.' }, 400, request, env);
  }

  const postRecord = { slug, title, body: content, category, price, thumb, product_type: productType, buttons, updatedAt: Date.now() };
  const index = await readJsonKv(env, kvKeys.postsIndex(check.brandCode), []);
  const list = Array.isArray(index) ? index : [];
  const maxOrder = list.reduce((m, item) => Math.max(m, Number(item.order) || 0), 0);
  const existingIdx = list.findIndex((item) => item.slug === slug);
  const summary = {
    slug,
    title,
    category,
    price,
    thumb,
    product_type: productType,
    order: existingIdx >= 0 ? list[existingIdx].order : maxOrder + 1,
  };
  if (existingIdx >= 0) list[existingIdx] = summary;
  else list.push(summary);

  await Promise.all([
    writeJsonKv(env, kvKeys.post(check.brandCode, slug), postRecord),
    writeJsonKv(env, kvKeys.postsIndex(check.brandCode), list),
  ]);
  await purgeClientWorkerCache(check.site, env);
  return json({ ok: true, post: postRecord }, 201, request, env);
}

async function handleAdminUpdatePost(request, env, slugParam) {
  const slug = String(slugParam || '').trim().toLowerCase();
  if (!SLUG_RE.test(slug)) return json({ message: 'Invalid slug.' }, 400, request, env);

  const check = await requireAdminSite(request, env);
  if (check.error) return check.error;

  const existing = await readJsonKv(env, kvKeys.post(check.brandCode, slug), null);
  if (!existing) return json({ message: 'Post not found.' }, 404, request, env);

  const body = await readJson(request);
  const nextPost = {
    ...existing,
    title: typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 140) : existing.title,
    body: typeof body.body === 'string' ? body.body.slice(0, 100_000) : existing.body,
    category: typeof body.category === 'string' && body.category.trim() ? body.category.trim().slice(0, 60) : existing.category,
    price: body.price !== undefined ? Math.max(0, Number(body.price) || 0) : existing.price,
    thumb: body.thumb !== undefined ? safeHttpsUrl(body.thumb) : existing.thumb,
    buttons: Array.isArray(body.buttons)
      ? body.buttons.slice(0, 6).map((b) => ({ label: String(b?.label || '').trim().slice(0, 40), url: safeHttpsUrl(b?.url || '') })).filter((b) => b.label && b.url)
      : existing.buttons,
    updatedAt: Date.now(),
  };

  const index = await readJsonKv(env, kvKeys.postsIndex(check.brandCode), []);
  const list = (Array.isArray(index) ? index : []).map((item) => (
    item.slug === slug
      ? { ...item, title: nextPost.title, category: nextPost.category, price: nextPost.price, thumb: nextPost.thumb }
      : item
  ));

  await Promise.all([
    writeJsonKv(env, kvKeys.post(check.brandCode, slug), nextPost),
    writeJsonKv(env, kvKeys.postsIndex(check.brandCode), list),
  ]);
  await purgeClientWorkerCache(check.site, env);
  return json({ ok: true, post: nextPost }, 200, request, env);
}

async function handleAdminDeletePost(request, env, slugParam) {
  const slug = String(slugParam || '').trim().toLowerCase();
  if (!SLUG_RE.test(slug)) return json({ message: 'Invalid slug.' }, 400, request, env);

  const check = await requireAdminSite(request, env);
  if (check.error) return check.error;

  const index = await readJsonKv(env, kvKeys.postsIndex(check.brandCode), []);
  const list = (Array.isArray(index) ? index : []).filter((item) => item.slug !== slug);
  await Promise.all([
    env.BRAND_KV.delete(kvKeys.post(check.brandCode, slug)),
    writeJsonKv(env, kvKeys.postsIndex(check.brandCode), list),
  ]);
  await purgeClientWorkerCache(check.site, env);
  return json({ ok: true, deleted: slug }, 200, request, env);
}

async function handleAdminReorderPosts(request, env) {
  const check = await requireAdminSite(request, env);
  if (check.error) return check.error;

  const body = await readJson(request);
  const orderedSlugs = Array.isArray(body.slugs) ? body.slugs.map((s) => String(s).trim().toLowerCase()) : [];
  const index = await readJsonKv(env, kvKeys.postsIndex(check.brandCode), []);
  const list = Array.isArray(index) ? index : [];
  const orderMap = new Map();
  orderedSlugs.forEach((s, idx) => orderMap.set(s, idx + 1));

  const updated = list
    .map((item, idx) => ({
      ...item,
      order: orderMap.has(item.slug) ? orderMap.get(item.slug) : orderedSlugs.length + idx + 1,
    }))
    .sort((a, b) => a.order - b.order);

  await writeJsonKv(env, kvKeys.postsIndex(check.brandCode), updated);
  await purgeClientWorkerCache(check.site, env);
  return json({ ok: true, posts: updated }, 200, request, env);
}

async function handleAdminSaveCategories(request, env) {
  const check = await requireAdminSite(request, env);
  if (check.error) return check.error;

  const body = await readJson(request);
  const rawCats = Array.isArray(body.categories) ? body.categories : [];
  const categories = rawCats
    .slice(0, 50)
    .map((c, idx) => ({
      id: String(c?.id || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40),
      name: String(c?.name || '').trim().slice(0, 60),
      order: Number.isFinite(Number(c?.order)) ? Number(c.order) : idx + 1,
    }))
    .filter((c) => c.id && c.name)
    .sort((a, b) => a.order - b.order);

  await writeJsonKv(env, kvKeys.categories(check.brandCode), categories);
  await purgeClientWorkerCache(check.site, env);
  return json({ ok: true, categories }, 200, request, env);
}

async function handleAdminUpload(request, env) {
  const check = await requireAdminSite(request, env);
  if (check.error) return check.error;
  if (!env.SITE_ASSETS) return json({ message: 'R2 storage is not configured.' }, 503, request, env);

  let form;
  try { form = await request.formData(); } catch { return json({ message: 'Invalid multipart upload.' }, 400, request, env); }
  const file = form.get('file');
  if (!file || typeof file.arrayBuffer !== 'function') return json({ message: 'Image file is required.' }, 400, request, env);
  if (file.size <= 0 || file.size > UPLOAD_MAX_BYTES) {
    return json({ message: 'Images must be 3 MB or smaller.' }, 413, request, env);
  }
  const ext = ALLOWED_UPLOAD_TYPES[String(file.type || '').toLowerCase()];
  if (!ext) return json({ message: 'Only JPG, PNG, and WebP images are allowed.' }, 415, request, env);

  const objectKey = `nc-sites/${check.brandCode}/${crypto.randomUUID()}.${ext}`;
  await env.SITE_ASSETS.put(objectKey, await file.arrayBuffer(), {
    httpMetadata: { contentType: file.type, cacheControl: 'public, max-age=31536000, immutable' },
  });
  const publicBase = String(env.SITE_ASSETS_PUBLIC_BASE_URL || '').replace(/\/+$/, '');
  const fallbackBase = String(env.MIDDLE_WORKER_URL || '').replace(/\/+$/, '');
  const url = publicBase ? `${publicBase}/${objectKey}` : `${fallbackBase}/api/nc/v1/media/${objectKey}`;
  return json({ ok: true, key: objectKey, url }, 201, request, env);
}

// ---------- Router ----------

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method;

    if (method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: getCorsHeaders(request, env) });
    }
    if (method === 'GET' && pathname === '/api/nc/health') {
      return json({ ok: true, service: 'nocode-middle-worker', storage: 'kv+r2' }, 200, request, env);
    }

    try {
      // A. Site Lifecycle
      if (method === 'POST' && pathname === '/api/nc/sites/create') return await handleCreateSite(request, env);
      if (method === 'GET' && pathname === '/api/nc/sites') return await handleListSites(request, env);
      const siteMatch = pathname.match(/^\/api\/nc\/sites\/([^/]+)$/);
      if (siteMatch && method === 'GET') return await handleGetSite(request, env, decodeURIComponent(siteMatch[1]));
      if (siteMatch && method === 'DELETE') return await handleDeleteSite(request, env, decodeURIComponent(siteMatch[1]));
      const redeployMatch = pathname.match(/^\/api\/nc\/sites\/([^/]+)\/redeploy$/);
      if (redeployMatch && method === 'POST') return await handleRedeploySite(request, env, decodeURIComponent(redeployMatch[1]));

      // B. Domains & Direct Routes
      if (method === 'POST' && pathname === '/api/nc/domains/attach') return await handleAttachDomain(request, env);
      if (method === 'POST' && pathname === '/api/nc/domains/detach') return await handleDetachDomain(request, env);
      if (method === 'GET' && pathname === '/api/nc/domains/status') return await handleDomainStatus(request, env, url);

      // C. Multi-Account 400-worker rollover stats
      if (method === 'GET' && pathname === '/api/nc/accounts/stats') return await handleAccountsStats(request, env);

      // D. Live Site Data API (Client Worker -> Middle Worker, KV + R2)
      if (method === 'GET' && pathname === '/api/nc/v1/posts') return await handleWorkerGetPosts(request, env);
      const postGetMatch = pathname.match(/^\/api\/nc\/v1\/posts\/([^/]+)$/);
      if (postGetMatch && method === 'GET') return await handleWorkerGetPost(request, env, decodeURIComponent(postGetMatch[1]));
      if (method === 'GET' && pathname === '/api/nc/v1/categories') return await handleWorkerGetCategories(request, env);
      if (method === 'GET' && pathname === '/api/nc/v1/brand') return await handleWorkerGetBrand(request, env);
      if (method === 'GET' && pathname === '/api/nc/v1/auth/verify-host') return await handleVerifyAllowedHost(request, env, url);
      if (method === 'GET' && pathname.startsWith('/api/nc/v1/media/')) {
        return await handleGetPublicMedia(env, decodeURIComponent(pathname.slice('/api/nc/v1/media/'.length)));
      }

      // E. Admin Panel Updates
      if (method === 'POST' && pathname === '/api/nc/v1/admin/design') return await handleAdminUpdateDesign(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/admin/posts') return await handleAdminCreatePost(request, env);
      if (method === 'PATCH' && pathname === '/api/nc/v1/admin/posts/reorder') return await handleAdminReorderPosts(request, env);
      const adminPostMatch = pathname.match(/^\/api\/nc\/v1\/admin\/posts\/([^/]+)$/);
      if (adminPostMatch && method === 'PUT') return await handleAdminUpdatePost(request, env, decodeURIComponent(adminPostMatch[1]));
      if (adminPostMatch && method === 'DELETE') return await handleAdminDeletePost(request, env, decodeURIComponent(adminPostMatch[1]));
      if (method === 'POST' && pathname === '/api/nc/v1/admin/categories') return await handleAdminSaveCategories(request, env);
      if (method === 'POST' && pathname === '/api/nc/v1/admin/upload') return await handleAdminUpload(request, env);

      return json({ message: 'Not found.' }, 404, request, env);
    } catch (error) {
      console.error('middle-worker error', error);
      return json({ message: 'Internal server error.' }, 500, request, env);
    }
  },
};
