import { Client } from 'pg';

const BRAND_PREFIX = 'brand:';
const MAX_ATTEMPTS = 10;

function getBrandKey(clientId, brandId) {
  return `${BRAND_PREFIX}${clientId}:${brandId}`;
}

async function markFailed(env, record, message) {
  const failed = {
    ...record,
    status: 'failed',
    error: message,
    updated_at: new Date().toISOString(),
  };
  await env.BRAND_KV.put(getBrandKey(record.client_id, record.id), JSON.stringify(failed));
}

async function persistCreate(env, event) {
  if (!event || event.type !== 'brand.create' || !event.client_id || !event.brand_id) {
    throw new Error('Invalid Brand create event.');
  }
  const key = getBrandKey(event.client_id, event.brand_id);
  const record = await env.BRAND_KV.get(key, 'json');
  if (!record || record.client_id !== event.client_id || record.id !== event.brand_id) {
    throw new Error('Brand create event has no matching KV record.');
  }
  if (record.brand_unique_code !== `${record.serial}-${record.brand_code}`) {
    throw new Error('Brand KV record has no valid composite unique code.');
  }
  if (record.status === 'completed' && record.db_id) return;

  const hyperdrive = env['worker to neon'];
  if (!hyperdrive?.connectionString) throw new Error('Neon Hyperdrive binding is unavailable.');
  const client = new Client({ connectionString: hyperdrive.connectionString });
  await client.connect();
  let dbId;
  try {
    const inserted = await client.query(
      `INSERT INTO public.brands
        (id, user_id, name, logo_url, support_email, api_key, webhook_secret, created_at,
         website_url, redirect_links, personal_api, merchant_api, international_api, brand_unique_code)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13, $14)
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [
        record.id,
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
      const existing = await client.query('SELECT id, user_id, brand_unique_code FROM public.brands WHERE id = $1', [record.id]);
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

  const completed = {
    ...record,
    status: 'completed',
    db_id: dbId,
    version: Number(record.version || 1),
    error: null,
    updated_at: new Date().toISOString(),
  };
  await env.BRAND_KV.put(key, JSON.stringify(completed));
}

export default {
  async queue(batch, env) {
    for (const message of batch.messages) {
      let event = message.body;
      let record = null;
      try {
        if (typeof event === 'string') event = JSON.parse(event);
        record = await env.BRAND_KV.get(getBrandKey(event?.client_id, event?.brand_id), 'json');
        await persistCreate(env, event);
        message.ack();
      } catch (error) {
        console.error('brand create consumer failed', error);
        if (record) {
          await markFailed(env, record, 'Unable to save this Brand to the database.');
        }
        if (Number(message.attempts || 1) >= MAX_ATTEMPTS) {
          message.ack();
        } else {
          message.retry({ delaySeconds: Math.min(30 * Number(message.attempts || 1), 300) });
        }
      }
    }
  },
};
