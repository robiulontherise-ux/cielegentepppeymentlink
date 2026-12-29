import { Client } from 'pg';

const BRAND_PREFIX = 'brand:';
const BRAND_REQUEST_PREFIX = 'brand-request:';
const MAX_ATTEMPTS = 10;

function getBrandKey(clientId, brandId) {
  return `${BRAND_PREFIX}${clientId}:${brandId}`;
}

function getBrandRequestKey(clientId, requestId) {
  return `${BRAND_REQUEST_PREFIX}${clientId}:${requestId}`;
}

function requestIdentity(event) {
  return event?.request_id || event?.brand_id || null;
}

async function readEventRecord(env, event) {
  const requestId = requestIdentity(event);
  if (!event?.client_id || !requestId) return { record: null, key: null };
  const requestKey = getBrandRequestKey(event.client_id, requestId);
  const pending = await env.BRAND_KV.get(requestKey, 'json');
  if (pending) return { record: pending, key: requestKey };

  // Drain queued version-1 messages created by the old Worker while moving
  // their correlation UUID to the new request namespace.
  if (!event.request_id && event.brand_id) {
    const legacyKey = getBrandKey(event.client_id, event.brand_id);
    const legacy = await env.BRAND_KV.get(legacyKey, 'json');
    if (legacy) return { record: legacy, key: legacyKey };
  }
  return { record: null, key: requestKey };
}

async function markFailed(env, key, record, message) {
  if (!record || !key) return;
  const failed = {
    ...record,
    status: 'failed',
    error: message,
    updated_at: new Date().toISOString(),
  };
  await env.BRAND_KV.put(key, JSON.stringify(failed));
}

export async function persistCreate(env, event, DatabaseClient = Client) {
  if (!event || event.type !== 'brand.create' || !event.client_id || !requestIdentity(event)) {
    throw new Error('Invalid Brand create event.');
  }
  if (event.version !== 1) throw new Error('Brand create event version must be 1.');

  const { record, key } = await readEventRecord(env, event);
  if (!record || record.client_id !== event.client_id) {
    throw new Error('Brand create event has no matching KV record.');
  }
  if (record.status === 'completed' && record.id) return;
  if (Number(record.version) !== 1) throw new Error('Brand KV create version must be 1.');
  if (event.request_id && record.request_id !== event.request_id) {
    throw new Error('Brand create request ID does not match the KV record.');
  }
  if (!event.request_id && record.id !== event.brand_id) {
    throw new Error('Legacy Brand event ID does not match the KV record.');
  }
  if (record.brand_unique_code !== `${record.serial}-${record.brand_code}`) {
    throw new Error('Brand KV record has no valid composite unique code.');
  }

  const hyperdrive = env.brandconsumetoneon;
  if (!hyperdrive?.connectionString) throw new Error('Brand Neon Hyperdrive binding is unavailable.');
  const client = new DatabaseClient({ connectionString: hyperdrive.connectionString });
  await client.connect();
  let dbId;
  try {
    const inserted = await client.query(
      `INSERT INTO public.brands
        (user_id, name, logo_url, support_email, api_key, webhook_secret, created_at,
         website_url, redirect_links, personal_api, merchant_api, international_api, brand_unique_code)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [
        record.client_id,
        record.name,
        record.logo_url || null,
        record.support_email || null,
        record.api_key,
        record.webhook_secret,
        record.created_at,
        record.website_url || null,
        JSON.stringify(record.redirect_links || {}),
        Boolean(record.personal_api),
        Boolean(record.merchant_api),
        Boolean(record.international_api),
        record.brand_unique_code,
      ],
    );
    if (inserted.rows[0]?.id) {
      dbId = String(inserted.rows[0].id);
    } else {
      const existing = await client.query(
        'SELECT id, user_id, brand_unique_code FROM public.brands WHERE brand_unique_code = $1',
        [record.brand_unique_code],
      );
      if (
        !existing.rows[0]
        || String(existing.rows[0].user_id) !== String(record.client_id)
        || String(existing.rows[0].brand_unique_code) !== String(record.brand_unique_code)
      ) {
        throw new Error('Existing Neon Brand record does not match the queued Brand identity.');
      }
      dbId = String(existing.rows[0].id);
    }
  } finally {
    await client.end();
  }

  const now = new Date().toISOString();
  const completed = {
    ...record,
    id: dbId,
    request_id: requestIdentity(event),
    client_id: record.client_id,
    status: 'completed',
    db_id: dbId,
    version: 1,
    error: null,
    updated_at: now,
  };
  const canonicalKey = getBrandKey(record.client_id, dbId);
  await env.BRAND_KV.put(canonicalKey, JSON.stringify(completed));

  // Keep a compact idempotency marker so Queue redelivery can ack without
  // reinserting, while excluding completed markers from the Brand list.
  const requestKey = getBrandRequestKey(record.client_id, requestIdentity(event));
  await env.BRAND_KV.put(requestKey, JSON.stringify({
    client_id: record.client_id,
    request_id: requestIdentity(event),
    id: dbId,
    status: 'completed',
    version: 1,
    brand_unique_code: record.brand_unique_code,
    updated_at: now,
  }), { expirationTtl: 30 * 24 * 60 * 60 });
  if (key !== requestKey && key !== canonicalKey) await env.BRAND_KV.delete(key);
}

function sanitizeErrorText(value, max = 240) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted-db-url]')
    .replace(/(password|pwd|pass|secret|token|authorization|apikey|api_key)\s*[:=]\s*(['"]?)[^\s"',;]+\2/gi, '$1=[redacted]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/whsec_[A-Za-z0-9]+/gi, 'whsec_[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function summarizeBrandError(error) {
  const code = sanitizeErrorText(error?.code, 32);
  const rawMessage = String(error?.message || '');
  const lower = rawMessage.toLowerCase();

  if (lower.includes('hyperdrive binding is unavailable')) {
    return 'Hyperdrive binding unavailable';
  }
  if (/^[A-Z0-9]{5}$/.test(code)) {
    const column = typeof error?.column === 'string' && /^[a-zA-Z0-9_]+$/.test(error.column) ? error.column : '';
    const constraint = typeof error?.constraint === 'string' && /^[a-zA-Z0-9_]+$/.test(error.constraint) ? error.constraint : '';
    if (column) return `Database error (code ${code}, column ${column})`;
    if (constraint) return `Database error (code ${code}, constraint ${constraint})`;
    return `Database error (code ${code})`;
  }
  if (
    lower.includes('hyperdrive')
    || lower.includes('econnrefused')
    || lower.includes('econnreset')
    || lower.includes('etimedout')
    || lower.includes('enotfound')
    || lower.includes('timeout')
    || lower.includes('connection terminated')
    || lower.includes('connection refused')
    || lower.includes('password authentication failed')
    || lower.includes('ssl')
    || (code && /^E[A-Z]+$/.test(code))
  ) {
    return code ? `Hyperdrive connection failed (${code})` : 'Hyperdrive connection failed';
  }
  return 'Unable to save this Brand to the database.';
}

export default {
  async queue(batch, env) {
    for (const message of batch.messages) {
      let event = message.body;
      let record = null;
      let recordKey = null;
      try {
        if (typeof event === 'string') event = JSON.parse(event);
        const stored = await readEventRecord(env, event);
        record = stored.record;
        recordKey = stored.key;
        await persistCreate(env, event);
        message.ack();
      } catch (error) {
        const sanitizedError = {
          code: sanitizeErrorText(error?.code, 64) || null,
          detail: sanitizeErrorText(error?.detail, 240) || null,
          column: sanitizeErrorText(error?.column, 80) || null,
          constraint: sanitizeErrorText(error?.constraint, 120) || null,
          message: sanitizeErrorText(error?.message, 240) || 'Unknown error',
        };
        const summary = summarizeBrandError(error);
        console.error('brand create consumer failed', sanitizedError);
        await markFailed(env, recordKey, record, summary);
        if (Number(message.attempts || 1) >= MAX_ATTEMPTS) {
          message.ack();
        } else {
          message.retry({ delaySeconds: Math.min(30 * Number(message.attempts || 1), 300) });
        }
      }
    }
  },
};
