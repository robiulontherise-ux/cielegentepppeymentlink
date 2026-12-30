const BRAND_PREFIX = 'brand:';
const BRAND_REQUEST_PREFIX = 'brand-request:';
const BRAND_NAME_MAX = 80;
const LOGO_MAX_BYTES = 2 * 1024 * 1024;
const LOGO_TYPES = new Map([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

async function readJson(request) {
  try {
    const body = await request.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  } catch {
    return {};
  }
}

function isUuid(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function stringField(value, max = 2048) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function booleanField(value) {
  return value === true;
}

function getBrandKey(clientId, brandId) {
  return `${BRAND_PREFIX}${clientId}:${brandId}`;
}

const CUSTOM_DOMAIN_LOCK_MESSAGE = 'Disconnect the custom domain in My Site → Custom Domain before changing the primary URL or deleting this brand.';

function getBrandRequestKey(clientId, requestId) {
  return `${BRAND_REQUEST_PREFIX}${clientId}:${requestId}`;
}

function normalizeDomainForCompare(value) {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!raw) return '';
  return raw
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .replace(/\/+$/, '')
    .split('/')[0]
    .split('?')[0]
    .split(':')[0]
    .trim();
}

async function readKvJsonSafe(kv, keyName) {
  if (!kv || typeof kv.get !== 'function') return null;
  try {
    const raw = await kv.get(keyName, 'json');
    if (raw && typeof raw === 'object') return raw;
    if (typeof raw === 'string') {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    }
    return null;
  } catch {
    return null;
  }
}

// authworker binds BRAND_KV + SOCIAL_AGENT_WEBSITE_SERVICE_KV (see worker/wrangler.toml).
async function getConnectedCustomDomain(env, clientId, brandId, brandRecord) {
  const siteKv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  const [settingsDoc, domainDoc] = await Promise.all([
    readKvJsonSafe(siteKv, `section:site:${clientId}:${brandId}:settings`),
    readKvJsonSafe(siteKv, `section:site:${clientId}:${brandId}:domain`),
  ]);
  const candidates = [
    settingsDoc?.domain,
    domainDoc?.hostname,
    brandRecord?.custom_domain,
    brandRecord?.hostname,
  ];
  for (const candidate of candidates) {
    const clean = normalizeDomainForCompare(candidate);
    if (clean) return clean;
  }
  return '';
}

function publicLogoUrl(key, env) {
  const base = stringField(env.BRAND_LOGO_PUBLIC_BASE_URL, 500).replace(/\/+$/, '');
  if (!base) return '';
  const encodedKey = key.split('/').map((part) => encodeURIComponent(part)).join('/');
  return `${base}/${encodedKey}`;
}

export function getQueue(env, serial) {
  const n = Number(serial);
  if (!Number.isInteger(n) || n < 1) return null;
  const suffix = String((n - 1) % 10).padStart(2, '0');
  return env?.[`BRAND_QUEUE_${suffix}`] || null;
}

function normalizeRedirectLinks(body) {
  const input = body.redirect_links && typeof body.redirect_links === 'object' ? body.redirect_links : {};
  const personalApi = booleanField(body.personal_api);
  return {
    allow_telegram: booleanField(body.allow_telegram ?? input.allow_telegram),
    allow_tally: booleanField(body.allow_tally ?? input.allow_tally),
    allow_facebook: booleanField(body.allow_facebook ?? input.allow_facebook),
    allow_drive: booleanField(body.allow_drive ?? input.allow_drive),
    allow_whatsapp: booleanField(body.allow_whatsapp ?? input.allow_whatsapp),
    allow_youtube: booleanField(body.allow_youtube ?? input.allow_youtube),
    verify_trx_id: personalApi && booleanField(body.verify_trx_id ?? input.verify_trx_id),
    verify_phone: personalApi && booleanField(body.verify_phone ?? input.verify_phone),
    support_phone: stringField(body.support_phone, 80),
    whatsapp_number: stringField(body.whatsapp_number, 80),
    whatsapp_username: stringField(body.whatsapp_username, 100),
    support_page_url: stringField(body.support_page_url),
    facebook_page_url: stringField(body.facebook_page_url),
    telegram_number: stringField(body.telegram_number, 80),
    telegram_username: stringField(body.telegram_username, 100),
  };
}

function validateBrand(body) {
  const name = stringField(body.name, BRAND_NAME_MAX);
  if (!name) return { error: 'Please enter a Brand Name.' };
  if (typeof body.name !== 'string' || body.name.trim().length > BRAND_NAME_MAX) {
    return { error: `Brand Name must be ${BRAND_NAME_MAX} characters or fewer.` };
  }
  const personalApi = booleanField(body.personal_api);
  const redirectLinks = normalizeRedirectLinks(body);
  if (personalApi && !redirectLinks.verify_trx_id && !redirectLinks.verify_phone) {
    return { error: 'Select at least one Personal MFS verification method.' };
  }
  const websiteUrl = stringField(body.website_url);
  const supportEmail = stringField(body.support_email, 254);
  if (supportEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(supportEmail)) {
    return { error: 'Enter a valid support email address.' };
  }
  return {
    fields: {
      name,
      website_url: websiteUrl,
      support_email: supportEmail,
      personal_api: personalApi,
      merchant_api: booleanField(body.merchant_api),
      international_api: booleanField(body.international_api),
      redirect_links: redirectLinks,
    },
  };
}

function randomToken(byteLength = 32) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function saveLogo(logoValue, env, brandUniqueCode, previous = null) {
  const value = typeof logoValue === 'string' ? logoValue.trim() : '';
  if (!value) return { logo_url: '', logo_key: null, previousKey: previous?.logo_key || null };
  if (previous?.logo_key && (
    value === previous.logo_url
    || value === publicLogoUrl(previous.logo_key, env)
    || value.startsWith('/api/brands/')
  )) {
    return {
      logo_url: publicLogoUrl(previous.logo_key, env) || previous.logo_url,
      logo_key: previous.logo_key,
      previousKey: null,
    };
  }
  if (!value.startsWith('data:')) {
    let parsed;
    try { parsed = new URL(value); } catch { return { error: 'Enter a valid logo URL or upload a JPG, PNG, or WebP image.' }; }
    if (!['http:', 'https:'].includes(parsed.protocol)) return { error: 'Logo URLs must use HTTP or HTTPS.' };
    return { logo_url: value, logo_key: null, previousKey: previous?.logo_key || null };
  }

  const match = value.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) return { error: 'Upload a JPG, PNG, or WebP logo.' };
  const mimeType = match[1].toLowerCase();
  const extension = LOGO_TYPES.get(mimeType);
  if (!extension) return { error: 'Upload a JPG, PNG, or WebP logo.' };
  let bytes;
  try {
    const binary = atob(match[2]);
    if (!binary.length || binary.length > LOGO_MAX_BYTES) return { error: 'Brand logos must be 2 MB or smaller.' };
    bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  } catch {
    return { error: 'The uploaded logo is invalid.' };
  }
  if (!env.BRAND_LOGOS) return { error: 'Brand logo storage is not configured.' };
  if (!publicLogoUrl('health-check', env)) return { error: 'The public Brand logo domain is not configured.' };
  const key = previous?.logo_key || `brands/${brandUniqueCode}/logo`;
  await env.BRAND_LOGOS.put(key, bytes, {
    httpMetadata: { contentType: mimeType, cacheControl: 'public, max-age=0, must-revalidate' },
  });
  return { logo_url: publicLogoUrl(key, env), logo_key: key, previousKey: null };
}

function clientBrand(record) {
  if (!record) return null;
  const links = record.redirect_links || {};
  return {
    id: record.id,
    request_id: record.request_id || null,
    user_id: record.client_id,
    name: record.name,
    logo_url: record.logo_url || '',
    support_email: record.support_email || '',
    support_phone: links.support_phone || '',
    whatsapp_number: links.whatsapp_number || '',
    whatsapp_username: links.whatsapp_username || '',
    support_page_url: links.support_page_url || '',
    facebook_page_url: links.facebook_page_url || '',
    telegram_number: links.telegram_number || '',
    telegram_username: links.telegram_username || '',
    website_url: record.website_url || '',
    custom_domain: record.custom_domain || '',
    hostname: record.hostname || '',
    api_key: record.api_key,
    webhook_secret: record.webhook_secret,
    redirect_links: links,
    personal_api: Boolean(record.personal_api),
    merchant_api: Boolean(record.merchant_api),
    international_api: Boolean(record.international_api),
    serial: record.serial,
    brand_code: record.brand_code,
    brand_unique_code: record.brand_unique_code,
    version: record.version,
    status: record.status,
    created_at: record.created_at,
    updated_at: record.updated_at,
    db_id: record.db_id || null,
    error: record.status === 'failed' ? (record.error || 'Unable to save this brand to the database.') : undefined,
  };
}

async function readBrand(env, clientId, brandId) {
  return env.BRAND_KV.get(getBrandKey(clientId, brandId), 'json');
}

// Exported so `/api/app/bootstrap` can reuse the exact same Brand list (no duplicate
// KV scan / no second source of truth).
export async function listBrands(env, clientId) {
  async function readPrefix(prefix) {
    const keys = [];
    let cursor;
    while (true) {
      const options = { prefix, limit: 1000 };
      if (cursor) options.cursor = cursor;
      const page = await env.BRAND_KV.list(options);
      keys.push(...page.keys.map((entry) => entry.name));
      if (page.list_complete || !page.cursor) break;
      cursor = page.cursor;
    }
    return Promise.all(keys.map((key) => env.BRAND_KV.get(key, 'json')));
  }
  const [storedBrands, pendingRequests] = await Promise.all([
    readPrefix(`${BRAND_PREFIX}${clientId}:`),
    readPrefix(`${BRAND_REQUEST_PREFIX}${clientId}:`),
  ]);
  return [...storedBrands, ...pendingRequests.filter((record) => record?.status !== 'completed')]
    .filter((brand) => brand?.client_id === clientId)
    .sort((a, b) => Number(b.serial || 0) - Number(a.serial || 0))
    .map(clientBrand);
}

async function createBrand(request, env, clientId) {
  if (!env.BRAND_KV || !env.BRAND_ALLOCATOR || !env.BRAND_LOGOS) {
    return json({ message: 'Brand storage is not fully configured.' }, 503);
  }
  const body = await readJson(request);
  const validated = validateBrand(body);
  if (validated.error) return json({ message: validated.error }, 400);
  const brands = await listBrands(env, clientId);
  if (brands.some((brand) => brand.name.trim().toLowerCase() === validated.fields.name.toLowerCase())) {
    return json({ message: 'A brand with this name already exists.' }, 409);
  }

  const allocator = env.BRAND_ALLOCATOR.get(env.BRAND_ALLOCATOR.idFromName('brand-allocator'));
  const allocation = await allocator.allocateBrand();
  const serial = Number(allocation?.serial);
  const brandCode = typeof allocation?.brand_code === 'string' ? allocation.brand_code : '';
  const brandUniqueCode = typeof allocation?.brand_unique_code === 'string' ? allocation.brand_unique_code : '';
  if (
    !Number.isInteger(serial)
    || serial < 1
    || !/^\d{6}$/.test(brandCode)
    || brandUniqueCode !== `${serial}-${brandCode}`
  ) {
    return json({ message: 'Unable to allocate a valid Brand identifier.' }, 503);
  }
  const logo = await saveLogo(body.logo_url, env, brandUniqueCode);
  if (logo.error) return json({ message: logo.error }, 400);
  const requestId = crypto.randomUUID();
  const now = new Date().toISOString();
  const record = {
    ...validated.fields,
    ...logo,
    id: null,
    request_id: requestId,
    client_id: clientId,
    api_key: `pk_live_${randomToken(32)}`,
    webhook_secret: `whsec_${randomToken(32)}`,
    serial,
    brand_code: brandCode,
    brand_unique_code: brandUniqueCode,
    version: 1,
    status: 'processing',
    created_at: now,
    updated_at: now,
    db_id: null,
    error: null,
  };
  delete record.previousKey;
  const key = getBrandRequestKey(clientId, requestId);
  await env.BRAND_KV.put(key, JSON.stringify(record));
  const queue = getQueue(env, serial);
  if (!queue) {
    const failed = { ...record, status: 'failed', error: 'Brand queue is not configured.' };
    await env.BRAND_KV.put(key, JSON.stringify(failed));
    return json({ message: 'Brand queue is not configured.', brand: clientBrand(failed) }, 503);
  }
  try {
    await queue.send({ type: 'brand.create', client_id: clientId, request_id: requestId, version: 1, queued_at: now });
  } catch (error) {
    console.error('brand queue send failed', error);
    const failed = { ...record, status: 'failed', error: 'Unable to enqueue this brand for database creation.' };
    await env.BRAND_KV.put(key, JSON.stringify(failed));
    return json({ message: failed.error, brand: clientBrand(failed) }, 503);
  }
  return json({ ok: true, brand: clientBrand(record) }, 202);
}

async function updateBrand(request, env, clientId, brandId) {
  if (!env.BRAND_KV || !isUuid(brandId)) return json({ message: 'Brand not found.' }, 404);
  const key = getBrandKey(clientId, brandId);
  const current = await env.BRAND_KV.get(key, 'json');
  if (!current || current.client_id !== clientId) return json({ message: 'Brand not found.' }, 404);
  if (current.status === 'processing') return json({ message: 'Wait for Brand creation to finish before editing.' }, 409);

  const body = await readJson(request);
  const validated = validateBrand(body);
  if (validated.error) return json({ message: validated.error }, 400);
  if (normalizeDomainForCompare(current.website_url) !== normalizeDomainForCompare(validated.fields.website_url)) {
    const connectedDomain = await getConnectedCustomDomain(env, clientId, brandId, current);
    if (connectedDomain) {
      return json({
        message: CUSTOM_DOMAIN_LOCK_MESSAGE,
        code: 'custom_domain_connected',
        custom_domain: connectedDomain,
      }, 409);
    }
  }
  const duplicate = (await listBrands(env, clientId)).some(
    (brand) => brand.id !== brandId && brand.name.trim().toLowerCase() === validated.fields.name.toLowerCase(),
  );
  if (duplicate) return json({ message: 'A brand with this name already exists.' }, 409);

  const logo = await saveLogo(body.logo_url, env, current.brand_unique_code, current);
  if (logo.error) return json({ message: logo.error }, 400);
  const next = {
    ...current,
    ...validated.fields,
    logo_url: logo.logo_url,
    logo_key: logo.logo_key,
    version: Number(current.version || 1) + 1,
    status: current.status === 'failed' ? 'failed' : 'completed',
    updated_at: new Date().toISOString(),
    error: current.status === 'failed' ? current.error : null,
  };
  await env.BRAND_KV.put(key, JSON.stringify(next));
  if (logo.previousKey && logo.previousKey !== logo.logo_key) {
    await env.BRAND_LOGOS.delete(logo.previousKey).catch(() => {});
  }
  // Intentional: Brand edits are KV-only. Never update public.brands here.
  return json({ ok: true, brand: clientBrand(next) });
}

async function deleteLogoQuietly(env, logoKey) {
  if (!env.BRAND_LOGOS || typeof logoKey !== 'string' || !logoKey.startsWith('brands/')) return;
  await env.BRAND_LOGOS.delete(logoKey).catch(() => {});
}

async function deleteBrandRequest(env, clientId, requestId) {
  if (!env.BRAND_KV || !isUuid(requestId)) return json({ message: 'Brand request not found.' }, 404);
  const key = getBrandRequestKey(clientId, requestId);
  const current = await env.BRAND_KV.get(key, 'json');
  if (!current || current.client_id !== clientId) return json({ message: 'Brand request not found.' }, 404);
  if (current.status === 'processing') {
    return json({ message: 'Wait for Brand creation to finish before deleting.' }, 409);
  }
  if (current.status !== 'failed' && current.id) {
    return json({ message: 'This brand has finished creating. Delete the Brand instead.' }, 409);
  }
  // Intentional: KV-only delete (+ optional R2 logo cleanup). Never run destructive Neon SQL here.
  await env.BRAND_KV.delete(key);
  await deleteLogoQuietly(env, current.logo_key);
  return json({ ok: true, deleted_request_id: requestId });
}

async function deleteBrand(env, clientId, brandId) {
  if (!env.BRAND_KV || !isUuid(brandId)) return json({ message: 'Brand not found.' }, 404);
  const key = getBrandKey(clientId, brandId);
  const current = await env.BRAND_KV.get(key, 'json');
  if (current && current.client_id === clientId) {
    if (current.status === 'processing') {
      return json({ message: 'Wait for Brand creation to finish before deleting.' }, 409);
    }
    const connectedDomain = await getConnectedCustomDomain(env, clientId, brandId, current);
    if (connectedDomain) {
      return json({
        message: CUSTOM_DOMAIN_LOCK_MESSAGE,
        code: 'custom_domain_connected',
        custom_domain: connectedDomain,
      }, 409);
    }
    // Intentional: KV-only delete (+ optional R2 logo cleanup). Never delete Neon rows here.
    await env.BRAND_KV.delete(key);
    await deleteLogoQuietly(env, current.logo_key);
    return json({ ok: true, deleted_id: brandId });
  }
  const requestKey = getBrandRequestKey(clientId, brandId);
  const reqCurrent = await env.BRAND_KV.get(requestKey, 'json');
  if (!reqCurrent || reqCurrent.client_id !== clientId) {
    return json({ message: 'Brand not found.' }, 404);
  }
  if (reqCurrent.status === 'processing') {
    return json({ message: 'Wait for Brand creation to finish before deleting.' }, 409);
  }
  if (reqCurrent.status !== 'failed') {
    return json({ message: 'Brand not found.' }, 404);
  }
  await env.BRAND_KV.delete(requestKey);
  await deleteLogoQuietly(env, reqCurrent.logo_key);
  return json({ ok: true, deleted_id: brandId });
}

async function getLogo(request, env, clientId, brandId) {
  if (!isUuid(brandId) || !env.BRAND_LOGOS) return json({ message: 'Logo not found.' }, 404);
  const record = await readBrand(env, clientId, brandId);
  if (!record?.logo_key) return json({ message: 'Logo not found.' }, 404);
  const object = await env.BRAND_LOGOS.get(record.logo_key);
  if (!object) return json({ message: 'Logo not found.' }, 404);
  const headers = new Headers({ 'cache-control': 'private, no-store, max-age=0', 'x-content-type-options': 'nosniff' });
  object.writeHttpMetadata(headers);
  headers.set('cache-control', 'private, no-store, max-age=0');
  return new Response(object.body, { headers });
}

export async function handleBrandRoutes(request, env, auth) {
  const clientId = auth?.payload?.client_id;
  if (!isUuid(clientId)) return json({ message: 'Authenticated session has no valid client ID.' }, 403);
  if (!env.BRAND_KV || !env.BRAND_ALLOCATOR) return json({ message: 'Brand storage is not configured.' }, 503);

  const url = new URL(request.url);
  if (request.method === 'POST' || request.method === 'PUT') {
    const contentLength = Number(request.headers.get('content-length') || 0);
    if (Number.isFinite(contentLength) && contentLength > 3_000_000) {
      return json({ message: 'Brand request is too large. Logo files must be 2 MB or smaller.' }, 413);
    }
  }
  if (request.method === 'GET' && url.pathname === '/api/brands') {
    try { return json({ ok: true, brands: await listBrands(env, clientId) }); }
    catch (error) { console.error('brand list failed', error); return json({ message: 'Unable to read Brands.' }, 503); }
  }
  if (request.method === 'POST' && url.pathname === '/api/brands') {
    try { return await createBrand(request, env, clientId); }
    catch (error) { console.error('brand create failed', error); return json({ message: 'Unable to create Brand.' }, 503); }
  }
  const requestMatch = url.pathname.match(/^\/api\/brands\/requests\/([0-9a-f-]+)$/i);
  if (requestMatch) {
    if (request.method === 'DELETE') {
      try { return await deleteBrandRequest(env, clientId, requestMatch[1]); }
      catch (error) { console.error('brand request delete failed', error); return json({ message: 'Unable to delete Brand request.' }, 503); }
    }
    return json({ message: 'Method not allowed.' }, 405, { allow: 'DELETE' });
  }
  const match = url.pathname.match(/^\/api\/brands\/([0-9a-f-]+)(?:\/(logo))?$/i);
  if (!match) return json({ message: 'Not found.' }, 404);
  const brandId = match[1];
  if (match[2] === 'logo' && request.method === 'GET') {
    try { return await getLogo(request, env, clientId, brandId); }
    catch (error) { console.error('brand logo read failed', error); return json({ message: 'Unable to read Brand logo.' }, 503); }
  }
  if (!match[2] && request.method === 'PUT') {
    try { return await updateBrand(request, env, clientId, brandId); }
    catch (error) { console.error('brand update failed', error); return json({ message: 'Unable to update Brand.' }, 503); }
  }
  if (!match[2] && request.method === 'DELETE') {
    try { return await deleteBrand(env, clientId, brandId); }
    catch (error) { console.error('brand delete failed', error); return json({ message: 'Unable to delete Brand.' }, 503); }
  }
  return json({ message: 'Method not allowed.' }, 405, { allow: 'GET, POST, PUT, DELETE' });
}
