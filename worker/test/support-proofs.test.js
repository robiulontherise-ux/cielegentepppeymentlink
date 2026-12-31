// support-report-worker: proof file validation (jpg/png/webp/pdf, max 5 MB, no unsafe
// Content-Type) and the auth-gated private R2 read (401 / 403 without a role).

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_PROOF_BYTES,
  detectContentType,
  parseProofDataUrl,
  proofErrorMessage,
  proofKey,
  safeProofName,
} from '../support-report-worker/src/proofs.js';
import { handleRequest } from '../support-report-worker/src/index.js';

const SECRET = 'support-proof-test-secret-at-least-32-chars';

function b64url(input) {
  return Buffer.from(input).toString('base64url');
}

async function signJwt(payload, secret = SECRET) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(payload));
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${header}.${body}`));
  return `${header}.${body}.${Buffer.from(new Uint8Array(signature)).toString('base64url')}`;
}

async function adminToken(email = 'admin@example.com') {
  const now = Math.floor(Date.now() / 1000);
  return signJwt({
    sub: email,
    email,
    iss: 'social-agent',
    iat: now,
    exp: now + 3600,
    jti: `jti-${Math.random().toString(16).slice(2)}`,
  });
}

function dataUrl(contentType, bytes) {
  return `data:${contentType};base64,${Buffer.from(bytes).toString('base64')}`;
}

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d];
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10];
const PDF = [...Buffer.from('%PDF-1.7\n')];
const WEBP = [...Buffer.from('RIFF'), 0x1a, 0x00, 0x00, 0x00, ...Buffer.from('WEBP')];

function makeEnv({ accessAllowed = true } = {}) {
  const kv = new Map();
  return {
    env: {
      JWT_Secret: SECRET,
      HMAC_SECRET: SECRET,
      BRAND_KV: {
        async get(key) {
          return kv.has(key) ? kv.get(key) : null;
        },
        async put(key, value) {
          kv.set(key, String(value));
        },
      },
      DISPUTE_PROOFS: {
        async get() {
          return null;
        },
        async put() {},
        async delete() {},
      },
      ACCESS_WORKER: {
        async fetch() {
          return new Response(JSON.stringify({ ok: true, allowed: accessAllowed, role: accessAllowed ? 'super_admin' : null }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
      },
      REPORT_INDEX: {
        idFromName: (name) => name,
        get: () => ({
          async reportById() {
            return { ok: false, error: 'report_not_found' };
          },
        }),
      },
      REPORT_SHARD: {
        idFromName: (name) => name,
        get: () => ({ async get() { return null; } }),
      },
    },
  };
}


test('only jpg/png/webp/pdf proofs are accepted (magic bytes, max 5 MB)', () => {
  const png = parseProofDataUrl(dataUrl('image/png', PNG));
  assert.equal(png.ok, true);
  assert.equal(png.contentType, 'image/png');
  assert.equal(png.extension, 'png');

  assert.equal(parseProofDataUrl(dataUrl('image/jpeg', JPEG)).ok, true);
  assert.equal(parseProofDataUrl(dataUrl('application/pdf', PDF)).ok, true);
  assert.equal(parseProofDataUrl(dataUrl('image/webp', WEBP)).ok, true);

  // Unsafe / unsupported content types are rejected outright.
  assert.equal(parseProofDataUrl(dataUrl('text/html', Buffer.from('<script>alert(1)</script>'))).ok, false);
  assert.equal(parseProofDataUrl(dataUrl('image/svg+xml', Buffer.from('<svg/>'))).error, 'unsafe_content_type');
  assert.equal(parseProofDataUrl(dataUrl('application/zip', Buffer.from('PK\u0003\u0004'))).ok, false);

  // A declared type that does not match the real bytes is rejected.
  assert.equal(parseProofDataUrl(dataUrl('image/png', JPEG)).error, 'content_type_mismatch');
  assert.equal(parseProofDataUrl('not-a-data-url').error, 'invalid_proof');
});

test('a proof larger than 5 MB is rejected', () => {
  const big = [...PNG, ...new Uint8Array(MAX_PROOF_BYTES + 10)];
  const parsed = parseProofDataUrl(dataUrl('image/png', big));
  assert.equal(parsed.ok, false);
  assert.equal(parsed.error, 'proof_too_large');
  assert.match(proofErrorMessage('proof_too_large'), /5 MB/);
});

test('proof keys are brand/invoice scoped and path-traversal safe', () => {
  const key = proofKey({ brandUniqueCode: 'brand-a', invoiceId: 'PL-2026-ABC', reportId: 'RPT-1', extension: 'png' });
  assert.equal(key, 'dispute-proofs/brand-a/PL-2026-ABC/RPT-1.png');
  const unsafe = proofKey({ brandUniqueCode: '../etc', invoiceId: '../../x', reportId: '../y', extension: 'pdf' });
  assert.equal(unsafe.includes('..'), false);
  assert.equal(safeProofName('../../etc/passwd'), 'passwd');
  assert.equal(detectContentType(PDF), 'application/pdf');
});

test('the proof endpoint is auth-gated: 401 without a session, 403 without the role', async () => {
  const { env } = makeEnv();

  const anonymous = await handleRequest(new Request('https://socialagent.site/api/support/admin/reports/RPT-1/proof'), env);
  assert.equal(anonymous.status, 401);

  const badToken = await handleRequest(new Request('https://socialagent.site/api/support/admin/reports/RPT-1/proof', {
    headers: { authorization: 'Bearer not-a-jwt' },
  }), env);
  assert.equal(badToken.status, 401);

  const deniedEnv = makeEnv({ accessAllowed: false }).env;
  const token = await adminToken();
  const denied = await handleRequest(new Request('https://socialagent.site/api/support/admin/reports/RPT-1/proof', {
    headers: { authorization: `Bearer ${token}` },
  }), deniedEnv);
  assert.equal(denied.status, 403);

  // An approved role reaches the R2 lookup, so a missing report answers 404 (not 401/403).
  const allowed = await handleRequest(new Request('https://socialagent.site/api/support/admin/reports/RPT-1/proof', {
    headers: { authorization: `Bearer ${token}` },
  }), env);
  assert.equal(allowed.status, 404);
});

test('the public report submit rejects an unknown invoice with a generic 403 invoice_not_eligible response', async () => {
  const { env } = makeEnv();
  const response = await handleRequest(new Request('https://socialagent.site/api/support/report', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      invoice_id: 'PL-2026-NOTREAL',
      description: 'Payment taken but no order was created.',
    }),
  }), env);
  assert.equal(response.status, 403);
  const data = await response.json();
  assert.deepEqual(data, {
    ok: false,
    error: 'invoice_not_eligible',
    message: 'Report submission and priority live support are available only for verified paid invoices.',
  });
});
