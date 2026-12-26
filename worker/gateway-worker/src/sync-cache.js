// POST /api/internal/sync-cache (mother host only)
//
// Replaces the old hardcoded SUPABASE_URL / SUPABASE_ANON_KEY path. Callers must present a
// valid authworker session JWT (HS256, signed with the same `JWT_Secret`); nothing else is
// trusted. The endpoint only upserts/deletes hostname records in
// SOCIAL_AGENT_WEBSITE_SERVICE_KV — no SQL, no Neon, no external service.

import { json } from './http.js';
import { extractToken, verifyJwt } from './jwt.js';
import { deleteServiceHost, normalizeHostname, upsertServiceHost } from './registry.js';

export const SYNC_CACHE_PATH = '/api/internal/sync-cache';
const MAX_ENTRIES = 200;

function collectEntries(body) {
  if (!body || typeof body !== 'object') return [];
  if (Array.isArray(body.entries)) return body.entries;
  if (Array.isArray(body.sites)) return body.sites;
  if (Array.isArray(body.hosts)) return body.hosts;
  if (body.hostname || body.host) return [body];
  return [];
}

export async function handleSyncCache(request, env = {}) {
  if (request.method !== 'POST') {
    return json({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'POST' });
  }

  const secret = env.JWT_Secret;
  if (typeof secret !== 'string' || secret.length < 32) {
    return json({ ok: false, error: 'jwt_secret_not_configured' }, 503);
  }

  const { token } = extractToken(request);
  const claims = token ? await verifyJwt(token, secret) : null;
  if (!claims) {
    return json({ ok: false, error: 'unauthorized' }, 401, { 'www-authenticate': 'Bearer' });
  }

  if (!env.SOCIAL_AGENT_WEBSITE_SERVICE_KV) {
    return json({ ok: false, error: 'kv_not_configured' }, 503);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: 'invalid_json' }, 400);
  }

  const entries = collectEntries(body);
  if (entries.length === 0) {
    return json({ ok: false, error: 'no_entries' }, 400);
  }
  if (entries.length > MAX_ENTRIES) {
    return json({ ok: false, error: 'too_many_entries', limit: MAX_ENTRIES }, 413);
  }

  let synced = 0;
  let deleted = 0;
  const skipped = [];

  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') {
      skipped.push({ hostname: '', reason: 'invalid_entry' });
      continue;
    }
    const hostname = normalizeHostname(entry.hostname || entry.host);
    if (!hostname) {
      skipped.push({ hostname: '', reason: 'invalid_hostname' });
      continue;
    }

    const action = String(entry.action || entry.op || '').trim().toLowerCase();
    const wantsDelete = entry.delete === true || action === 'delete' || action === 'remove' || entry.status === 'deleted';
    if (wantsDelete) {
      await deleteServiceHost(env, hostname);
      deleted += 1;
      continue;
    }

    const ok = await upsertServiceHost(env, entry);
    if (ok) {
      synced += 1;
    } else {
      skipped.push({ hostname, reason: 'missing_or_invalid_brand_unique_code' });
    }
  }

  return json({ ok: true, synced, deleted, skipped });
}
