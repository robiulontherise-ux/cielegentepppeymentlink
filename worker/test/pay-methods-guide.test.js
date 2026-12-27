// Payment-page guide buttons: Bangla QR text is editable (platform:pay-methods ->
// bangla_qr_guide_text), Rizon / RedotPay guides are hardcoded Bangla lines.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_BANGLA_QR_GUIDE,
  HARDCODED_METHOD_GUIDES,
  buildPaymentGuides,
  normalizeBanglaQrGuide,
} from '../shared/supportGuides.js';
import { mergePayMethod, normalizePayMethods, publicPayMethods } from '../shared/payMethods.js';

const RIZON_LINE_1 = 'QR স্ক্যান করুন অথবা ডাউনলোড করে আপনার অ্যাপে আপলোড করুন';
const RIZON_LINE_2 = 'ইউনিক পেমেন্ট অ্যামাউন্ট ১০ মিনিটের মধ্যে পাঠান — Rizon ও RedotPay internal transfer-এ কোনো ট্রান্সফার ফি লাগে না';

test('Bangla QR guide text is editable and defaults to the Bangla line', () => {
  assert.equal(normalizeBanglaQrGuide(''), DEFAULT_BANGLA_QR_GUIDE);
  const custom = normalizeBanglaQrGuide('  QR স্ক্যান করে টাকা পাঠান — কাস্টম লেখা  ');
  assert.equal(custom, 'QR স্ক্যান করে টাকা পাঠান — কাস্টম লেখা');

  const config = normalizePayMethods({ bangla_qr_guide_text: custom });
  assert.equal(config.bangla_qr_guide_text, custom);
  const guides = buildPaymentGuides(config);
  assert.deepEqual(guides.bangla_qr.lines, [custom]);
  assert.equal(guides.bangla_qr.editable, true);
});

test('Rizon and RedotPay guides are hardcoded (not editable)', () => {
  assert.deepEqual(HARDCODED_METHOD_GUIDES.rizon, [RIZON_LINE_1, RIZON_LINE_2]);
  assert.deepEqual(HARDCODED_METHOD_GUIDES.redotpay, [RIZON_LINE_1, RIZON_LINE_2]);
  const guides = buildPaymentGuides({ bangla_qr_guide_text: 'custom' });
  assert.equal(guides.rizon.editable, false);
  assert.equal(guides.redotpay.editable, false);
  assert.deepEqual(guides.rizon.lines, [RIZON_LINE_1, RIZON_LINE_2]);
  assert.deepEqual(guides.redotpay.lines, [RIZON_LINE_1, RIZON_LINE_2]);
});

test('publicPayMethods exposes the guide on every method and keeps the QR-only rules', () => {
  const publicMethods = publicPayMethods({ bangla_qr_guide_text: 'কাস্টম বাংলা QR গাইড' });
  const byMethod = Object.fromEntries(publicMethods.map((entry) => [entry.method, entry]));
  assert.equal(byMethod.bangla_qr.guide.lines[0], 'কাস্টম বাংলা QR গাইড');
  assert.deepEqual(byMethod.rizon.guide.lines, [RIZON_LINE_1, RIZON_LINE_2]);
  assert.deepEqual(byMethod.redotpay.guide.lines, [RIZON_LINE_1, RIZON_LINE_2]);
  // Bangla QR / Nagad never expose an address copy button; Rizon / RedotPay do.
  assert.equal(byMethod.bangla_qr.copy_address, false);
  assert.equal(byMethod.nagad.copy_address, false);
  assert.equal(byMethod.rizon.copy_address, false, 'no address saved yet');
});

test('saving a method keeps the Bangla QR guide text intact', () => {
  const merged = mergePayMethod(
    { bangla_qr_guide_text: 'আগের গাইড' },
    'rizon',
    { address: 'rizon-address', enabled: true },
  );
  assert.equal(merged.ok, true);
  assert.equal(merged.config.bangla_qr_guide_text, 'আগের গাইড');
  assert.equal(merged.config.methods.rizon.address, 'rizon-address');

  const updated = mergePayMethod({}, 'bangla_qr', { bangla_qr_guide_text: 'নতুন গাইড' });
  assert.equal(updated.config.bangla_qr_guide_text, 'নতুন গাইড');
});
