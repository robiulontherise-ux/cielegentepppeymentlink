// Neon (`public.profiles`) access for the mother client only.
//
// Only authworker talks to Neon, and only on the FIRST login of a mother-client
// account (or when the client regenerates its `hmac_secret`). The No-Code
// customer path never imports this module: customer login, orders, access and
// invoice state live 100% in `NOCODE_AUTH_OBJECT`.
//
// The connection string comes from the `worker to neon` Hyperdrive binding —
// no database URL is ever written to source, logs or responses.

import { Client } from 'pg';

function getConnectionString(env) {
  const hyperdrive = env['worker to neon'];
  const connectionString = hyperdrive?.connectionString;
  if (!connectionString) throw new Error('Neon Hyperdrive binding is not configured.');
  return connectionString;
}

async function withClient(env, run) {
  const client = new Client({ connectionString: getConnectionString(env) });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

// Shared with `src/app/devices.js` (SMS forwarder device rules). Same Hyperdrive
// binding, one short-lived connection per call, no connection string in logs.
export const withNeonClient = withClient;

// First login: create the row (or adopt the secret that already exists) and
// return the identity that must be cached in the Durable Object.
const UPSERT_IDENTITY_SQL = `
  INSERT INTO public.profiles (email, hmac_secret, telegram_chat_id)
  VALUES ($1, $2, $3)
  ON CONFLICT (email) DO UPDATE SET
    hmac_secret = COALESCE(public.profiles.hmac_secret, EXCLUDED.hmac_secret),
    telegram_chat_id = COALESCE(EXCLUDED.telegram_chat_id, public.profiles.telegram_chat_id)
  RETURNING id, hmac_secret, telegram_chat_id
`;

// Regenerate: always overwrite the stored secret.
const ROTATE_SECRET_SQL = `
  UPDATE public.profiles
  SET hmac_secret = $2
  WHERE email = $1
  RETURNING id, hmac_secret, telegram_chat_id
`;

const INSERT_IDENTITY_SQL = `
  INSERT INTO public.profiles (email, hmac_secret, telegram_chat_id)
  VALUES ($1, $2, $3)
  RETURNING id, hmac_secret, telegram_chat_id
`;

// Fallback for a database that has not run migrations/0003 yet.
const LEGACY_UPSERT_SQL = 'INSERT INTO public.profiles (email) VALUES ($1) ON CONFLICT (email) DO NOTHING RETURNING id';
const LEGACY_SELECT_SQL = 'SELECT id FROM public.profiles WHERE email = $1';

function isUndefinedColumn(error) {
  return error?.code === '42703';
}

function toIdentity(row, fallback) {
  return {
    id: row?.id ? String(row.id) : '',
    hmacSecret: row?.hmac_secret || fallback.hmacSecret,
    telegramChatId: row?.telegram_chat_id || fallback.telegramChatId || '',
  };
}

async function legacyIdentity(client, payload) {
  const inserted = await client.query(LEGACY_UPSERT_SQL, [payload.email]);
  if (inserted.rows[0]?.id) return { id: String(inserted.rows[0].id), hmacSecret: payload.hmacSecret, telegramChatId: payload.telegramChatId || '' };
  const existing = await client.query(LEGACY_SELECT_SQL, [payload.email]);
  if (!existing.rows[0]?.id) throw new Error('Unable to resolve the profile ID for this email.');
  return { id: String(existing.rows[0].id), hmacSecret: payload.hmacSecret, telegramChatId: payload.telegramChatId || '' };
}

export async function upsertProfileIdentity(env, { email, hmacSecret, telegramChatId = '' }) {
  const payload = { email, hmacSecret, telegramChatId: telegramChatId || '' };
  try {
    const row = await withClient(env, async (client) => {
      const result = await client.query(UPSERT_IDENTITY_SQL, [email, hmacSecret, telegramChatId || null]);
      return result.rows[0] || null;
    });
    if (!row?.id) throw new Error('Unable to resolve the profile ID for this email.');
    return toIdentity(row, payload);
  } catch (error) {
    if (!isUndefinedColumn(error)) throw error;
    console.warn('profiles.hmac_secret / profiles.telegram_chat_id are missing; run worker/migrations/0003_profiles_client_identity.sql');
    return withClient(env, (client) => legacyIdentity(client, payload));
  }
}

export async function rotateProfileSecret(env, { email, hmacSecret }) {
  const payload = { email, hmacSecret, telegramChatId: '' };
  try {
    const row = await withClient(env, async (client) => {
      const updated = await client.query(ROTATE_SECRET_SQL, [email, hmacSecret]);
      if (updated.rows[0]?.id) return updated.rows[0];
      // No profile row yet (e.g. first-ever login happens after a regenerate):
      // create it with the freshly generated secret.
      const inserted = await client.query(INSERT_IDENTITY_SQL, [email, hmacSecret, null]);
      return inserted.rows[0] || null;
    });
    if (!row?.id) throw new Error('Unable to resolve the profile ID for this email.');
    return { id: String(row.id), hmacSecret: row.hmac_secret || hmacSecret, telegramChatId: row.telegram_chat_id || '' };
  } catch (error) {
    if (!isUndefinedColumn(error)) throw error;
    console.warn('profiles.hmac_secret is missing; run worker/migrations/0003_profiles_client_identity.sql');
    return withClient(env, (client) => legacyIdentity(client, payload));
  }
}
