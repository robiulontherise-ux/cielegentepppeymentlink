import test from 'node:test';
import assert from 'node:assert/strict';

import {
  addPendingInvoice,
  consumeSms,
  createClientMfsState,
  submitTrxId,
} from '../src/client-mfs-core.js';
import { normalizeGateways } from '../../shared/brandStore.js';
import { renderStep2Page } from '../src/pages.js';

const BRAND = '12-000042';
const NOW = Date.parse('2026-12-28T10:00:00.000Z');

test('submitTrxId fails closed on empty, invalid, unknown, underpaid, and replayed TrxIDs', () => {
  let state = consumeSms(createClientMfsState(), {
    brandId: BRAND,
    deviceId: 'd1',
    sms: { provider: 'nagad', sender_phone: '01711111111', amount: 500, trx_id: 'REALTRX99' },
  }, NOW).state;

  state = addPendingInvoice(state, {
    brand_id: BRAND,
    invoice_no: 'INV-1',
    payable_amount: 500,
    verify_phone: true,
    provider: 'nagad',
    sender_phone: '01711111111',
    created_at: NOW,
  }, NOW).state;

  assert.equal(submitTrxId(state, { brandId: BRAND, invoiceNo: 'INV-1', trxId: '', now: NOW }).error, 'invalid_trx_id');
  assert.equal(submitTrxId(state, { brandId: BRAND, invoiceNo: 'INV-1', trxId: 'ab', now: NOW }).error, 'invalid_trx_id');
  assert.equal(submitTrxId(state, { brandId: BRAND, invoiceNo: 'INV-1', trxId: 'FAKETRX01', now: NOW }).error, 'trx_not_found');
  assert.equal(submitTrxId(state, { brandId: BRAND, invoiceNo: 'INV-1', trxId: 'REALTRX99', payableAmount: 600, now: NOW }).error, 'amount_mismatch');

  const ok = submitTrxId(state, { brandId: BRAND, invoiceNo: 'INV-1', trxId: 'realtrx99', now: NOW });
  assert.equal(ok.ok, true);
  assert.equal(ok.matched, true);
  assert.equal(ok.trx_id, 'REALTRX99');

  const replay = submitTrxId(ok.state, { brandId: BRAND, invoiceNo: 'INV-2', trxId: 'REALTRX99', payableAmount: 500, now: NOW + 1000 });
  assert.equal(replay.ok, false);
  assert.equal(replay.error, 'duplicate_trx');
});

test('submitted_trx_id prevents unrelated SMS from settling an invoice by amount alone', () => {
  let state = addPendingInvoice(createClientMfsState(), {
    brand_id: BRAND,
    invoice_no: 'INV-EXACT',
    payable_amount: 300,
    verify_trx_id: true,
    submitted_trx_id: 'EXPECTED123',
    created_at: NOW,
  }, NOW).state;

  const wrong = consumeSms(state, {
    brandId: BRAND,
    deviceId: 'd1',
    sms: { provider: 'bkash', sender_phone: '01722222222', amount: 300, trx_id: 'WRONG999' },
  }, NOW + 5000);
  assert.equal(wrong.matched, false);

  const right = consumeSms(wrong.state, {
    brandId: BRAND,
    deviceId: 'd1',
    sms: { provider: 'bkash', sender_phone: '01722222222', amount: 300, trx_id: 'EXPECTED123' },
  }, NOW + 10000);
  assert.equal(right.matched, true);
  assert.equal(right.invoice_no, 'INV-EXACT');
});

test('normalizeGateways enforces mutual exclusion between Local Gateway and Personal MFS', () => {
  const merchantOnly = normalizeGateways({
    merchant_api: true,
    personal_api: false,
    merchant_provider: 'sslcommerz',
    merchant_config: { sslcommerz: { active: true, store_id: 's1', store_passwd: 'p1' } },
  });
  assert.equal(merchantOnly.some((g) => g.category === 'personal_mfs'), false);
  assert.equal(merchantOnly.some((g) => g.category === 'local_merchant'), true);

  const personalOnly = normalizeGateways({
    merchant_api: false,
    personal_api: true,
    merchant_config: { sslcommerz: { active: true, store_id: 's1', store_passwd: 'p1' } },
  });
  assert.equal(personalOnly.some((g) => g.category === 'personal_mfs'), true);
  assert.equal(personalOnly.some((g) => g.category === 'local_merchant'), false);
});

test('renderStep2Page renders Business Bangla QR with Download QR, 10-min phone session, and hidden backup TrxID', () => {
  const html = renderStep2Page({
    invoice: {
      verify_phone: true,
      verify_trx_id: true,
      public: {
        brand_unique_code: BRAND,
        invoice_no: 'INV-QR-1',
        product_name: 'Test Course',
        product_type: 'digital',
        product_category: 'digital',
        payable_amount: 500,
        currency: 'BDT',
        status: 'pending',
        delivery_hidden: true,
      },
    },
    brand: {
      clientId: 'client-1',
      verifyPhone: true,
      verifyTrxId: true,
      public: {
        badge_enabled: false,
        active_gateways: [{ id: 'bkash', category: 'personal_mfs', name: 'bKash' }],
      },
    },
    mfs: { online: true, devices: [], providers: [] },
    banglaQr: {
      business_bangla_qr: {
        enabled: true,
        qr_image_url: 'https://site-assets.socialagent.site/bangla-qr/12-000042/business_bangla_qr.png',
      },
    },
    webUrl: 'https://checkout.socialagent.site/web/12-000042/INV-QR-1',
    socialUrl: 'https://checkout.socialagent.site/social/12-000042/INV-QR-1',
    initialStep: 'gateways',
    assetsBase: 'https://site-assets.socialagent.site',
    action: { channel: 'web', sig: 'sig', ts: '1700000000' },
  });

  assert.match(html, /Business Bangla QR \(Nagad Business\)/);
  assert.match(html, /id="sa-bqr-download"/);
  assert.match(html, /Start 10-Minute Live Session/);
  assert.match(html, /Scan with Nagad App within 10 minutes/);
  assert.match(html, /id="sa-bqr-backup"[^>]*hidden/);
  assert.match(html, /data-mfs-mode="verify_phone"/);
  assert.match(html, /data-mfs-mode="verify_trx_id"/);
});
