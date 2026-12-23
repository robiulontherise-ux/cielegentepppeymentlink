import test from 'node:test';
import assert from 'node:assert/strict';
import { persistCreate } from '../src/index.js';

const CLIENT_ID = '00000000-0000-4000-8000-000000000001';
const REQUEST_ID = '00000000-0000-4000-8000-000000000002';
const DB_ID = '00000000-0000-4000-8000-000000000099';
const BRAND_CODE = '1-000001';

function makeRecord(overrides = {}) {
  return {
    id: null,
    request_id: REQUEST_ID,
    client_id: CLIENT_ID,
    name: 'Brand One',
    logo_url: 'https://brand-assets.socialagent.site/brands/1-000001/logo',
    logo_key: 'brands/1-000001/logo',
    support_email: 'help@example.com',
    api_key: 'pk_live_test',
    webhook_secret: 'whsec_test',
    created_at: '2026-12-23T00:00:00.000Z',
    website_url: 'https://store.example',
    redirect_links: {},
    personal_api: false,
    merchant_api: true,
    international_api: false,
    serial: 1,
    brand_code: '000001',
    brand_unique_code: BRAND_CODE,
    version: 1,
    status: 'processing',
    ...overrides,
  };
}

function makeEnv(record) {
  const values = new Map([[`brand-request:${CLIENT_ID}:${REQUEST_ID}`, JSON.stringify(record)]]);
  const writes = [];
  const env = {
    BRAND_KV: {
      get: async (key, type) => {
        const raw = values.get(key);
        if (!raw) return null;
        return type === 'json' ? JSON.parse(raw) : raw;
      },
      put: async (key, value, options) => {
        writes.push({ key, value: JSON.parse(value), options });
        values.set(key, value);
      },
      delete: async (key) => values.delete(key),
    },
    brandconsumetoneon: { connectionString: 'postgres://new-brand-hyperdrive' },
    values,
    writes,
  };
  Object.defineProperty(env, 'worker to neon', {
    get() { throw new Error('The consumer must use brandconsumetoneon.'); },
  });
  return env;
}

const event = {
  type: 'brand.create',
  client_id: CLIENT_ID,
  request_id: REQUEST_ID,
  version: 1,
};

test('create uses Neon-generated ID and writes the canonical Brand record to KV', async () => {
  const env = makeEnv(makeRecord());
  const calls = [];
  class FakeClient {
    constructor(config) { this.config = config; }
    async connect() { calls.push({ kind: 'connect', connectionString: this.config.connectionString }); }
    async query(sql, params) {
      calls.push({ kind: 'query', sql, params });
      return { rows: [{ id: DB_ID }] };
    }
    async end() { calls.push({ kind: 'end' }); }
  }

  await persistCreate(env, event, FakeClient);

  const insert = calls.find((call) => call.kind === 'query');
  assert.equal(calls[0].connectionString, 'postgres://new-brand-hyperdrive');
  assert.match(insert.sql, /INSERT INTO public\.brands/);
  assert.match(insert.sql, /RETURNING id/);
  assert.doesNotMatch(insert.sql, /\(id\s*,/i);
  assert.equal(insert.params[0], CLIENT_ID);
  assert.equal(insert.params.at(-1), BRAND_CODE);
  const canonical = JSON.parse(env.values.get(`brand:${CLIENT_ID}:${DB_ID}`));
  assert.equal(canonical.id, DB_ID);
  assert.equal(canonical.db_id, DB_ID);
  assert.equal(canonical.client_id, CLIENT_ID);
  assert.equal(canonical.version, 1);
  assert.equal(canonical.status, 'completed');
  const marker = JSON.parse(env.values.get(`brand-request:${CLIENT_ID}:${REQUEST_ID}`));
  assert.equal(marker.id, DB_ID);
  assert.equal(marker.status, 'completed');
});

test('create rejects any Queue or KV version other than 1 before connecting to Neon', async () => {
  const env = makeEnv(makeRecord());
  class NeverConnectClient {
    constructor() { throw new Error('Neon must not be touched for a wrong version.'); }
  }
  await assert.rejects(
    persistCreate(env, { ...event, version: 2 }, NeverConnectClient),
    /event version must be 1/,
  );
  await assert.rejects(
    persistCreate(env, event, NeverConnectClient),
    /Neon must not be touched/,
  );
});

test('Queue retry after an insert conflict resolves by brand_unique_code and writes the existing Neon ID', async () => {
  const env = makeEnv(makeRecord());
  const statements = [];
  class ConflictClient {
    constructor(config) { this.config = config; }
    async connect() {}
    async query(sql, params) {
      statements.push({ sql, params });
      if (/INSERT INTO public\.brands/.test(sql)) return { rows: [] };
      return { rows: [{ id: DB_ID, user_id: CLIENT_ID, brand_unique_code: BRAND_CODE }] };
    }
    async end() {}
  }

  await persistCreate(env, event, ConflictClient);
  assert.equal(statements.length, 2);
  assert.match(statements[1].sql, /WHERE brand_unique_code = \$1/);
  assert.equal(statements[1].params[0], BRAND_CODE);
  assert.equal(JSON.parse(env.values.get(`brand:${CLIENT_ID}:${DB_ID}`)).id, DB_ID);
});
