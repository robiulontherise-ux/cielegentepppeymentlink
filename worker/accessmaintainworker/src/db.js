// Hyperdrive (`accessmaintain`) -> Neon access for accessmaintainworker.
//
// The connection string lives ONLY in the Hyperdrive binding. It is never read
// from a var, never written to source, never logged and never returned. Every
// statement is parameterized ($1, $2, ...) — there is no SQL string
// concatenation anywhere in this Worker.

import pg from 'pg';

const { Client } = pg;

export const HYPERDRIVE_BINDING = 'accessmaintain';

export function hyperdriveConnectionString(env) {
  const binding = env?.[HYPERDRIVE_BINDING];
  return typeof binding?.connectionString === 'string' ? binding.connectionString : '';
}

export function dbConfigured(env) {
  return Boolean(hyperdriveConnectionString(env));
}

// `ClientClass` exists so unit tests can inject a fake pg client. Production
// always passes nothing and gets the real `pg` Client.
export async function withDb(env, run, ClientClass) {
  const connectionString = hyperdriveConnectionString(env);
  if (!connectionString) return { ok: false, error: 'db_not_configured', result: null };
  const Ctor = ClientClass || env?.__testDbClient || Client;
  const client = new Ctor({ connectionString });
  try {
    await client.connect();
    const result = await run(client);
    return { ok: true, error: '', result };
  } catch (error) {
    return { ok: false, error: String(error?.message || error), result: null, code: error?.code || '' };
  } finally {
    try {
      await client.end();
    } catch {
      // a closed/broken client must never mask the real error
    }
  }
}

export async function query(env, sql, params = [], ClientClass) {
  const outcome = await withDb(env, (client) => client.query(sql, params), ClientClass);
  if (!outcome.ok) return { ok: false, error: outcome.error, code: outcome.code || '', rows: [] };
  return { ok: true, error: '', rows: Array.isArray(outcome.result?.rows) ? outcome.result.rows : [] };
}

export function isUuid(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim());
}

export function uuidOrNull(value) {
  return isUuid(value) ? value.trim().toLowerCase() : null;
}
