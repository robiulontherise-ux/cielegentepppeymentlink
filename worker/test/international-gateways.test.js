import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  configuredInternationalGatewayIds,
  fromMinorUnits,
  isAllowedGatewayRedirectUrl,
  isInternationalGatewayConfigured,
  publicMerchantConfigSummary,
  sanitizeMerchantConfigWrite,
  toMinorUnits,
  validateRequiredMerchantFields,
} from '../shared/localGateways.js';
import { gatewayList } from '../shared/sectionPay.js';
import {
  STRIPE_SIGNATURE_TOLERANCE_SECONDS,
  initiateInternationalGatewayPayment,
  parseStripeSignatureHeader,
  verifyPayPalCapture,
  verifyPayPalWebhookEvent,
  verifyStripeWebhookEvent,
  verifyStripeWebhookSignature,
} from '../checkout-worker/src/international-gateways.js';

async function hmacSha256Hex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const buf = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function makeMemoryKv(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    async get(key, type) {
      const value = store.get(key);
      if (value === undefined) return null;
      if (type === 'json') return JSON.parse(value);
      return value;
    },
    async put(key, value) {
      store.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    },
    async delete(key) {
      store.delete(key);
    },
    _dump(key) {
      return store.get(key);
    },
  };
}

function makeInvoiceDo(initial = {}) {
  const records = new Map(Object.entries(initial).map(([k, v]) => [k, structuredClone(v)]));
  return {
    idFromName(name) {
      return String(name);
    },
    get(id) {
      return {
        async fetch(request) {
          const url = new URL(request.url);
          if (url.pathname === '/get' && request.method === 'GET') {
            const inv = records.get(String(id));
            if (!inv) return new Response(JSON.stringify({ ok: false, error: 'not_found' }), { status: 404 });
            return new Response(JSON.stringify({ ok: true, invoice: structuredClone(inv) }), { status: 200 });
          }
          if (url.pathname === '/put' && request.method === 'POST') {
            const body = await request.json();
            const record = body?.record || body;
            records.set(String(id), structuredClone(record));
            return new Response(JSON.stringify({ ok: true, invoice: structuredClone(record) }), { status: 200 });
          }
          if (url.pathname === '/mark-paid' && request.method === 'POST') {
            const body = await request.json();
            const current = records.get(String(id));
            if (!current) return new Response(JSON.stringify({ ok: false, error: 'not_found' }), { status: 404 });
            if (current.status === 'paid') {
              return new Response(JSON.stringify({ ok: true, already_paid: true, invoice: structuredClone(current) }), { status: 200 });
            }
            const paidAmount = Number(body.paid_amount ?? current.payable_amount ?? 0);
            const updated = {
              ...current,
              status: 'paid',
              paid_at: new Date().toISOString(),
              paid_amount: paidAmount,
              trx_id: body.trx_id || '',
              payment_provider: body.payment_provider || current.payment_provider || '',
              cod_due: Math.max(0, Number(current.total_amount || 0) - paidAmount),
            };
            records.set(String(id), updated);
            return new Response(JSON.stringify({ ok: true, already_paid: false, invoice: structuredClone(updated) }), { status: 200 });
          }
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        },
      };
    },
  };
}

function makeEnv({ brandRecord, invoice }) {
  const brandCode = brandRecord.brand_unique_code;
  const seed = {
    [`brand:${brandCode}`]: JSON.stringify(brandRecord),
  };
  if (invoice?.invoice_no) {
    seed[`invoice:${brandCode}:${invoice.invoice_no}`] = JSON.stringify(invoice);
  }
  return {
    BRAND_KV: makeMemoryKv(seed),
    INVOICE_STORE: makeInvoiceDo(invoice ? { [invoice.invoice_no]: invoice } : {}),
    APP_URL: 'https://checkout.socialagent.site',
  };
}

describe('International gateway config, masking & currency helpers', () => {
  it('converts standard and zero-decimal currencies accurately', () => {
    assert.equal(toMinorUnits(25.5, 'USD'), 2550);
    assert.equal(fromMinorUnits(2550, 'USD'), 25.5);
    assert.equal(toMinorUnits(1200, 'JPY'), 1200);
    assert.equal(fromMinorUnits(1200, 'JPY'), 1200);
  });

  it('validates required Stripe and PayPal fields and masks secrets on GET summary', () => {
    assert.equal(validateRequiredMerchantFields('stripe', { secret_key: '' }, {}).ok, false);
    assert.equal(validateRequiredMerchantFields('stripe', { secret_key: 'sk_test_1234567890', webhook_secret: 'whsec_test_123' }, {}).ok, true);
    assert.equal(validateRequiredMerchantFields('paypal', { client_id: 'cid_only' }, {}).ok, false);
    assert.equal(validateRequiredMerchantFields('paypal', { client_id: 'cid_12345678', client_secret: 'sec_987654321' }, {}).ok, true);

    const written = sanitizeMerchantConfigWrite({
      stripe: {
        secret_key: 'sk_test_supersecretvalue999',
        webhook_secret: 'whsec_verysecretvalue888',
        mode: 'test',
        sandbox: true,
        active: true,
      },
      paypal: {
        client_id: 'AZ_CLIENT_ID_123456789',
        client_secret: 'EL_SECRET_VALUE_987654321',
        webhook_id: 'WH_PAYPAL_123',
        sandbox: true,
        active: true,
      },
    }, {});

    // Blank update preserves stored secrets!
    const preserved = sanitizeMerchantConfigWrite({
      stripe: { secret_key: '', webhook_secret: '', mode: 'test', sandbox: true },
      paypal: { client_id: '', client_secret: '', webhook_id: '', sandbox: true },
    }, written);

    assert.equal(preserved.stripe.secret_key, 'sk_test_supersecretvalue999');
    assert.equal(preserved.stripe.webhook_secret, 'whsec_verysecretvalue888');
    assert.equal(preserved.paypal.client_id, 'AZ_CLIENT_ID_123456789');
    assert.equal(preserved.paypal.client_secret, 'EL_SECRET_VALUE_987654321');
    assert.equal(preserved.paypal.webhook_id, 'WH_PAYPAL_123');

    assert.equal(isInternationalGatewayConfigured('stripe', preserved.stripe), true);
    assert.equal(isInternationalGatewayConfigured('paypal', preserved.paypal), true);
    assert.deepEqual(configuredInternationalGatewayIds(preserved), ['stripe', 'paypal']);

    const summary = publicMerchantConfigSummary(preserved);
    const serialized = JSON.stringify(summary);
    assert.equal(serialized.includes('sk_test_supersecretvalue999'), false);
    assert.equal(serialized.includes('whsec_verysecretvalue888'), false);
    assert.equal(serialized.includes('EL_SECRET_VALUE_987654321'), false);
    assert.equal(summary.stripe.has_webhook_secret, true);
    assert.equal(summary.stripe.mode, 'test');
    assert.equal(summary.paypal.has_webhook_id, true);
    assert.equal(summary.paypal.sandbox, true);

    const list = gatewayList({ merchant_config: preserved });
    assert.ok(list.some((g) => g.category === 'international' && g.id === 'stripe'));
    assert.ok(list.some((g) => g.category === 'international' && g.id === 'paypal'));
  });

  it('strictly allowlists Stripe and PayPal redirect URLs', () => {
    assert.equal(isAllowedGatewayRedirectUrl('https://checkout.stripe.com/c/pay/cs_test_123', 'stripe', true), true);
    assert.equal(isAllowedGatewayRedirectUrl('https://evil.example/pay', 'stripe', true), false);
    assert.equal(isAllowedGatewayRedirectUrl('https://www.sandbox.paypal.com/checkoutnow?token=abc', 'paypal', true), true);
    assert.equal(isAllowedGatewayRedirectUrl('https://www.paypal.com/checkoutnow?token=abc', 'paypal', false), true);
    assert.equal(isAllowedGatewayRedirectUrl('http://www.paypal.com/checkoutnow?token=abc', 'paypal', false), false);
    assert.equal(isAllowedGatewayRedirectUrl('https://www.paypal.com.evil.test/checkout', 'paypal', false), false);
  });
});

describe('Stripe Checkout Sessions & HMAC webhook verification', () => {
  const brandRecord = {
    brand_unique_code: 'BRD-INTL-1',
    merchant_config: {
      stripe: {
        secret_key: 'sk_test_abc123456',
        webhook_secret: 'whsec_test_secret_789',
        mode: 'test',
        sandbox: true,
        active: true,
      },
    },
  };
  const invoice = {
    invoice_no: 'INV-STRIPE-01',
    brand_unique_code: 'BRD-INTL-1',
    product_name: 'Global SaaS License',
    currency: 'USD',
    total_amount: 49.99,
    payable_amount: 49.99,
    cod_due: 49.99,
    status: 'pending',
    payment_kind: 'prepaid',
  };

  it('creates an official Stripe Checkout Session and rejects untrusted redirect URLs', async () => {
    const seen = [];
    const env = makeEnv({ brandRecord, invoice });
    const result = await initiateInternationalGatewayPayment(env, {
      provider: 'stripe',
      invoice,
      brand: { raw: brandRecord, brand_unique_code: brandRecord.brand_unique_code },
      checkoutOrigin: 'https://checkout.socialagent.site',
      fetchImpl: async (url, init) => {
        seen.push({ url, init });
        return new Response(JSON.stringify({
          id: 'cs_test_session_001',
          url: 'https://checkout.stripe.com/c/pay/cs_test_session_001',
        }), { status: 200 });
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.redirect_url, 'https://checkout.stripe.com/c/pay/cs_test_session_001');
    assert.equal(seen[0].url, 'https://api.stripe.com/v1/checkout/sessions');
    assert.match(seen[0].init.headers.authorization, /^Bearer sk_test_abc123456$/);
    const form = new URLSearchParams(seen[0].init.body);
    assert.equal(form.get('line_items[0][price_data][unit_amount]'), '4999');
    assert.equal(form.get('line_items[0][price_data][currency]'), 'usd');
  });

  it('verifies Stripe-Signature HMAC-SHA256 with timing-safe compare and <=300s replay window', async () => {
    const nowSec = 1700001000;
    const rawBody = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed' });
    const validSig = await hmacSha256Hex('whsec_test_secret_789', `${nowSec}.${rawBody}`);
    const header = `t=${nowSec},v1=${validSig}`;

    assert.equal(parseStripeSignatureHeader(header).timestamp, nowSec);
    assert.equal((await verifyStripeWebhookSignature(rawBody, header, 'whsec_test_secret_789', { nowSec })).ok, true);
    assert.equal(
      (await verifyStripeWebhookSignature(rawBody, `t=${nowSec},v1=${'0'.repeat(64)}`, 'whsec_test_secret_789', { nowSec })).ok,
      false,
    );
    assert.equal(
      (await verifyStripeWebhookSignature(rawBody, header, 'whsec_test_secret_789', { nowSec: nowSec + STRIPE_SIGNATURE_TOLERANCE_SECONDS + 1 })).error,
      'signature_timestamp_expired',
    );
  });

  it('rejects tampered amounts/currencies and marks valid paid events idempotently', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const env = makeEnv({ brandRecord, invoice });

    // Tampered amount
    const tamperedBody = JSON.stringify({
      id: 'evt_tampered',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_bad',
          payment_status: 'paid',
          amount_total: 100, // $1.00 instead of $49.99
          currency: 'usd',
          client_reference_id: 'INV-STRIPE-01',
          metadata: { invoice_no: 'INV-STRIPE-01', brand_unique_code: 'BRD-INTL-1' },
        },
      },
    });
    const tamperedSig = await hmacSha256Hex('whsec_test_secret_789', `${nowSec}.${tamperedBody}`);
    const badRes = await verifyStripeWebhookEvent(env, {
      rawBody: tamperedBody,
      signatureHeader: `t=${nowSec},v1=${tamperedSig}`,
      brandCode: 'BRD-INTL-1',
      nowSec,
    });
    assert.equal(badRes.ok, false);
    assert.equal(badRes.error, 'amount_mismatch');

    // Valid event
    const okBody = JSON.stringify({
      id: 'evt_ok_1',
      type: 'checkout.session.completed',
      data: {
        object: {
          id: 'cs_test_ok_1',
          payment_intent: 'pi_test_999',
          payment_status: 'paid',
          amount_total: 4999,
          currency: 'usd',
          client_reference_id: 'INV-STRIPE-01',
          metadata: { invoice_no: 'INV-STRIPE-01', brand_unique_code: 'BRD-INTL-1' },
        },
      },
    });
    const okSig = await hmacSha256Hex('whsec_test_secret_789', `${nowSec}.${okBody}`);
    const first = await verifyStripeWebhookEvent(env, {
      rawBody: okBody,
      signatureHeader: `t=${nowSec},v1=${okSig}`,
      brandCode: 'BRD-INTL-1',
      nowSec,
    });
    assert.equal(first.ok, true);
    assert.equal(first.already, false);
    assert.equal(first.invoice.status, 'paid');
    assert.equal(first.invoice.cod_due, 0);

    // Duplicate webhook is strictly idempotent
    const duplicate = await verifyStripeWebhookEvent(env, {
      rawBody: okBody,
      signatureHeader: `t=${nowSec},v1=${okSig}`,
      brandCode: 'BRD-INTL-1',
      nowSec,
    });
    assert.equal(duplicate.ok, true);
    assert.equal(duplicate.already, true);
  });
});

describe('PayPal Orders v2 initiation, capture & webhook verification', () => {
  const brandRecord = {
    brand_unique_code: 'BRD-PP-1',
    merchant_config: {
      paypal: {
        client_id: 'AZ_TEST_CLIENT',
        client_secret: 'EL_TEST_SECRET',
        webhook_id: 'WH_TEST_123',
        sandbox: true,
        active: true,
      },
    },
  };
  const invoice = {
    invoice_no: 'INV-PP-01',
    brand_unique_code: 'BRD-PP-1',
    product_name: 'Design Course',
    currency: 'USD',
    total_amount: 35.0,
    payable_amount: 35.0,
    cod_due: 35.0,
    status: 'pending',
    payment_kind: 'prepaid',
  };

  it('creates a PayPal order via OAuth2 and verifies capture amount/currency server-side', async () => {
    const env = makeEnv({ brandRecord, invoice });
    const mockFetch = async (url, init = {}) => {
      if (url.includes('/v1/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: 'pp_tok_123' }), { status: 200 });
      }
      if (url.endsWith('/v2/checkout/orders') && init.method === 'POST') {
        return new Response(JSON.stringify({
          id: 'PAYPAL-ORD-1',
          links: [{ rel: 'approve', href: 'https://www.sandbox.paypal.com/checkoutnow?token=PAYPAL-ORD-1' }],
        }), { status: 201 });
      }
      if (url.includes('/v2/checkout/orders/PAYPAL-ORD-1/capture')) {
        return new Response(JSON.stringify({
          id: 'PAYPAL-ORD-1',
          status: 'COMPLETED',
          purchase_units: [{
            custom_id: 'INV-PP-01',
            payments: {
              captures: [{
                id: 'CAP-PP-99',
                status: 'COMPLETED',
                amount: { currency_code: 'USD', value: '35.00' },
              }],
            },
          }],
        }), { status: 201 });
      }
      if (url.includes('/v1/notifications/verify-webhook-signature')) {
        return new Response(JSON.stringify({ verification_status: 'SUCCESS' }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    };

    const initRes = await initiateInternationalGatewayPayment(env, {
      provider: 'paypal',
      invoice,
      brand: { raw: brandRecord, brand_unique_code: brandRecord.brand_unique_code },
      checkoutOrigin: 'https://checkout.socialagent.site',
      fetchImpl: mockFetch,
    });
    assert.equal(initRes.ok, true);
    assert.equal(initRes.redirect_url, 'https://www.sandbox.paypal.com/checkoutnow?token=PAYPAL-ORD-1');

    const capRes = await verifyPayPalCapture(env, {
      brandCode: 'BRD-PP-1',
      invoiceNo: 'INV-PP-01',
      payload: { token: 'PAYPAL-ORD-1' },
      fetchImpl: mockFetch,
    });
    assert.equal(capRes.ok, true);
    assert.equal(capRes.invoice.status, 'paid');
    assert.equal(capRes.invoice.cod_due, 0);

    // Duplicate webhook stays idempotent
    const whRes = await verifyPayPalWebhookEvent(env, {
      brandCode: 'BRD-PP-1',
      rawBody: JSON.stringify({
        event_type: 'PAYMENT.CAPTURE.COMPLETED',
        resource: {
          custom_id: 'INV-PP-01',
          supplementary_data: { related_ids: { order_id: 'PAYPAL-ORD-1' } },
        },
      }),
      headers: {
        'paypal-auth-algo': 'SHA256withRSA',
        'paypal-cert-url': 'https://api.sandbox.paypal.com/cert.pem',
        'paypal-transmission-id': 'tx-1',
        'paypal-transmission-sig': 'sig-1',
        'paypal-transmission-time': new Date().toISOString(),
      },
      fetchImpl: mockFetch,
    });
    assert.equal(whRes.ok, true);
    assert.equal(whRes.already, true);
  });

  it('rejects tampered PayPal capture amount', async () => {
    const env = makeEnv({ brandRecord, invoice });
    const mockFetch = async (url) => {
      if (url.includes('/v1/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: 'pp_tok_123' }), { status: 200 });
      }
      return new Response(JSON.stringify({
        id: 'PAYPAL-ORD-BAD',
        status: 'COMPLETED',
        purchase_units: [{
          custom_id: 'INV-PP-01',
          payments: {
            captures: [{
              id: 'CAP-BAD',
              status: 'COMPLETED',
              amount: { currency_code: 'USD', value: '5.00' },
            }],
          },
        }],
      }), { status: 201 });
    };
    const res = await verifyPayPalCapture(env, {
      brandCode: 'BRD-PP-1',
      invoiceNo: 'INV-PP-01',
      payload: { token: 'PAYPAL-ORD-BAD' },
      fetchImpl: mockFetch,
    });
    assert.equal(res.ok, false);
    assert.equal(res.error, 'amount_mismatch');
  });
});
