import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

import {
  DEFAULT_SUCCESS_PAGE,
  buildReportUrl,
  normalizeSuccessPage,
  sanitizeSupportContact,
} from '../shared/successPage.js';
import { INVOICE_PDF_SCRIPT } from '../shared/invoicePdfScript.js';
import { isPaidInvoiceStatus, renderReportPage } from '../shared/reportPage.js';
import { normalizePaymentLink } from '../shared/sectionStore.js';
import { publicPaylink, validatePaylinkPayload } from '../checkout-worker/src/paylink.js';
import { publicInvoice } from '../checkout-worker/src/invoice.js';
import {
  renderClosedPage,
  renderPaidPage,
  renderStep1Page,
  renderStep2Page,
} from '../checkout-worker/src/pages.js';
import { handleRequest as handleCheckoutRequest } from '../checkout-worker/src/index.js';
import {
  handleRequest as handleSupportRequest,
  resetReportRateLimits,
} from '../support-report-worker/src/index.js';

function makeKv(seed = {}) {
  const store = new Map(Object.entries(seed));
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      store.set(key, String(value));
    },
    async delete(key) {
      store.delete(key);
    },
    async list({ prefix = '' } = {}) {
      const keys = [...store.keys()]
        .filter((name) => !prefix || name.startsWith(prefix))
        .map((name) => ({ name }));
      return { keys, list_complete: true };
    },
  };
}

function makeReportIndexStub(existingByInvoice = new Map()) {
  const created = [];
  return {
    created,
    async reportForInvoice({ invoiceId }) {
      const found = existingByInvoice.get(invoiceId);
      return found ? { ok: true, report: found } : { ok: false };
    },
    async submit({ invoiceId, brandUniqueCode, description, proof }) {
      const report = {
        report_id: `RPT-${invoiceId}`,
        invoice_id: invoiceId,
        brand_unique_code: brandUniqueCode,
        description_length: description.length,
        proof,
        created_at: '2026-12-30T10:00:00.000Z',
      };
      existingByInvoice.set(invoiceId, report);
      created.push(report);
      return { ok: true, duplicate: false, report, payment_paused: false, paused_now: false };
    },
  };
}

function makeSupportEnv({ invoices = [], brands = {}, existingReports = new Map() } = {}) {
  const seed = {};
  for (const inv of invoices) {
    seed[`invoice_lookup:${inv.invoice_no}`] = inv.brand_unique_code;
    seed[`invoice:${inv.brand_unique_code}:${inv.invoice_no}`] = JSON.stringify(inv);
  }
  for (const [code, data] of Object.entries(brands)) {
    seed[`brand:${code}`] = JSON.stringify(data);
  }
  const indexStub = makeReportIndexStub(existingReports);
  return {
    env: {
      BRAND_KV: makeKv(seed),
      DISPUTE_PROOFS: {
        async put() {},
        async delete() {},
        async get() { return null; },
      },
      REPORT_INDEX: {
        idFromName: (name) => name,
        get: () => indexStub,
      },
      SUPPORT_BASE_URL: 'https://socialagent.site',
      SUPPORT_CALL_URL: 'https://socialagent.site/api/support-call/page',
    },
    indexStub,
  };
}

function buildPdfString(invoice) {
  const sandbox = {
    window: {},
    Blob: class FakeBlob {},
    URL: { createObjectURL: () => '', revokeObjectURL: () => {} },
    document: { createElement: () => ({ click() {}, remove() {} }), body: { appendChild() {} } },
    setTimeout: () => 0,
  };
  vm.runInNewContext(INVOICE_PDF_SCRIPT, sandbox);
  return sandbox.window.saBuildInvoicePdfString(invoice);
}

test('normalizeSuccessPage strictly validates colors, animations, booleans, and text', () => {
  const clean = normalizeSuccessPage({
    show_brand_info: false,
    heading: '  Hello\u0000 World  ',
    message: 'Order confirmed!',
    accent_color: 'red;}body{display:none}',
    text_color: '#12ABEF',
    bold: 'true',
    animation: 'spin-forever',
  });

  assert.equal(clean.show_brand_info, false);
  assert.equal(clean.heading, 'Hello World');
  assert.equal(clean.message, 'Order confirmed!');
  assert.equal(clean.accent_color, DEFAULT_SUCCESS_PAGE.accent_color);
  assert.equal(clean.text_color, '#12abef');
  assert.equal(clean.bold, true);
  assert.equal(clean.animation, DEFAULT_SUCCESS_PAGE.animation);

  assert.equal(buildReportUrl('PL-20261230-AB12', 'https://socialagent.site'), 'https://socialagent.site/report?invoice=PL-20261230-AB12');
  assert.equal(buildReportUrl('bad id<script>', 'https://socialagent.site'), 'https://socialagent.site/report');
  assert.equal(buildReportUrl('PL-20261230-AB12', 'javascript:alert(1)'), 'https://socialagent.site/report?invoice=PL-20261230-AB12');

  const contact = sanitizeSupportContact({
    support_phone: '+8801712345678',
    support_whatsapp: '8801712345678',
    live_call_url: 'javascript:alert(1)',
  });
  assert.equal(contact.phone, '+8801712345678');
  assert.equal(contact.whatsapp, 'https://wa.me/8801712345678');
  assert.equal(contact.live_call_url, '');
});

test('payment links and publicInvoice persist sanitized success_page and report_url', () => {
  const row = normalizePaymentLink({
    id: 'pl_test01',
    brand_id: 'b1',
    product_name: 'Oxford Shirt',
    price: 1200,
    success_page: {
      show_brand_info: false,
      heading: 'Thanks!',
      message: 'We are packing it.',
      accent_color: '#22c55e',
      text_color: '#f8fafc',
      bold: true,
      animation: 'celebrate',
    },
  });
  assert.equal(row.success_page.animation, 'celebrate');
  assert.equal(row.success_page.show_brand_info, false);

  const validated = validatePaylinkPayload(
    {
      title: 'Oxford Shirt',
      payable_amount: 1200,
      product_type: 'physical_full_payment',
      success_page: {
        show_brand_info: true,
        heading: 'Paid OK',
        accent_color: 'invalid',
        animation: 'slide',
      },
    },
    { brandUniqueCode: 'BR-001', currency: 'BDT' },
  );
  assert.equal(validated.ok, true);
  assert.equal(validated.paylink.success_page.accent_color, '#10b981');
  assert.equal(publicPaylink(validated.paylink).success_page.animation, 'slide');

  const projected = publicInvoice({
    invoice_no: 'PL-20261230-XYZ9',
    order_id: 'PL-20261230-XYZ9',
    brand_unique_code: 'BR-001',
    status: 'paid',
    product_type: 'physical_full_payment',
    product_name: 'Oxford Shirt',
    currency: 'BDT',
    product_price: 1200,
    delivery_fee: 70,
    payable_amount: 1270,
    cod_due: 0,
    success_page: validated.paylink.success_page,
    report_origin: 'https://socialagent.site',
  });
  assert.equal(projected.cod_due, 0);
  assert.equal(projected.report_url, 'https://socialagent.site/report?invoice=PL-20261230-XYZ9');
  assert.equal(projected.success_page.animation, 'slide');
});

test('renderPaidPage escapes XSS, honors show_brand_info, bold, reduced-motion, and shows Report link', () => {
  const html = renderPaidPage({
    invoice: {
      public: {
        invoice_no: 'PL-20261230-SAFE1',
        brand_unique_code: 'BR-001',
        status: 'paid',
        product_type: 'physical_full_payment',
        product_name: 'Oxford Shirt',
        currency: 'BDT',
        product_price: 1200,
        delivery_charge: 70,
        delivery_fee: 70,
        payable_amount: 1270,
        cod_due: 0,
        order_items: [{ variant_label: 'Sky Blue', size: 'L', qty: 1, unit_price: 1200, line_total: 1200 }],
        success_page: {
          show_brand_info: false,
          heading: '<script>alert(1)</script> Thank You',
          message: '<img src=x onerror=alert(2)> Ready!',
          accent_color: '#06b6d4',
          text_color: '#f1f5f9',
          bold: true,
          animation: 'celebrate',
        },
      },
    },
    brand: {
      brandUniqueCode: 'BR-001',
      public: {
        brand_unique_code: 'BR-001',
        name: 'Secret Brand Name',
        logo_url: 'https://cdn.example.com/logo.png',
        badge_enabled: true,
      },
    },
    reportOrigin: 'https://socialagent.site',
  });

  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.doesNotMatch(html, /<img src=x onerror=alert\(2\)>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; Thank You/);
  assert.match(html, /sp-anim-celebrate/);
  assert.match(html, /sp-bold/);
  assert.match(html, /--sp-accent:#06b6d4/);
  assert.match(html, /--sp-text:#f1f5f9/);
  assert.match(html, /@media \(prefers-reduced-motion: reduce\)/);
  assert.doesNotMatch(html, /data-brand-info="1"/, 'brand logo/name hidden when show_brand_info is false');
  assert.match(html, /Download Invoice \(PDF\)/);
  assert.match(html, /href="https:\/\/socialagent\.site\/report\?invoice=PL-20261230-SAFE1"/);
  assert.match(html, /0 \(Prepaid\)/);

  const htmlWithBrand = renderPaidPage({
    invoice: {
      public: {
        invoice_no: 'PL-20261230-SAFE2',
        status: 'paid',
        product_type: 'digital',
        currency: 'BDT',
        payable_amount: 500,
        cod_due: 0,
        success_page: { show_brand_info: true, animation: 'none' },
      },
    },
    brand: {
      brandUniqueCode: 'BR-001',
      public: { name: 'Visible Brand', logo_url: 'https://cdn.example.com/logo.png' },
    },
  });
  assert.match(htmlWithBrand, /data-brand-info="1"/);
  assert.match(htmlWithBrand, /Visible Brand/);
  assert.doesNotMatch(htmlWithBrand, /sp-card sp-anim-/);
});

test('checkout Step 1, Step 2, and Closed pages include Report an Issue footer link', () => {
  const step1 = renderStep1Page({
    paylink: { link_id: 'pl_1', title: 'Item', currency: 'BDT', payable_amount: 100, fields: [] },
    brand: { brandUniqueCode: 'BR-1', public: { name: 'Shop' } },
    signature: { sig: 'abc', ts: '1' },
    reportOrigin: 'https://socialagent.site',
  });
  assert.match(step1, /href="https:\/\/socialagent\.site\/report">Report an Issue<\/a>/);

  const step2 = renderStep2Page({
    invoice: {
      public: {
        invoice_no: 'PL-20261230-S2',
        brand_unique_code: 'BR-1',
        status: 'pending',
        currency: 'BDT',
        product_type: 'digital',
        payable_amount: 100,
      },
    },
    brand: { brandUniqueCode: 'BR-1', public: { name: 'Shop', active_gateways: [] } },
    mfs: {},
    action: { channel: 'web', sig: 'abc', ts: '1' },
    support: { report_origin: 'https://socialagent.site' },
  });
  assert.match(step2, /href="https:\/\/socialagent\.site\/report\?invoice=PL-20261230-S2">Report an Issue<\/a>/);

  const closed = renderClosedPage({
    invoice: { public: { invoice_no: 'PL-20261230-CL1', status: 'expired', currency: 'BDT', payable_amount: 100 } },
    brand: { public: { name: 'Shop' } },
    reportOrigin: 'https://socialagent.site',
  });
  assert.match(closed, /href="https:\/\/socialagent\.site\/report\?invoice=PL-20261230-CL1">Report an Issue<\/a>/);
});

test('PDF 1.4 invoice includes clickable /URI annotation, variant items, delivery zone, advance, and COD Due 0.00 (Prepaid)', () => {
  const prepaidPdf = buildPdfString({
    invoice_no: 'PL-20261230-PDF1',
    status: 'paid',
    currency: 'BDT',
    brand_unique_code: 'BR-001',
    product_name: 'Oxford Shirt',
    product_price: 1200,
    delivery_zone: 'inside_dhaka',
    delivery_charge: 70,
    advance_amount: 0,
    payable_amount: 1270,
    cod_due: 0,
    order_items: [
      { variant_label: 'Navy Oxford', size: 'XL', qty: 2, unit_price: 600, line_total: 1200 },
    ],
    report_url: 'javascript:alert(1)',
  });

  assert.ok(prepaidPdf.startsWith('%PDF-1.4\n'));
  assert.match(prepaidPdf, /\/Annots \[6 0 R\]/);
  assert.match(prepaidPdf, /\/Type \/Annot \/Subtype \/Link/);
  assert.match(prepaidPdf, /\/S \/URI \/URI \(https:\/\/socialagent\.site\/report\?invoice=PL-20261230-PDF1\)/);
  assert.doesNotMatch(prepaidPdf, /javascript:/);
  assert.match(prepaidPdf, /Report an Issue \/ Live Support/);
  assert.match(prepaidPdf, /Navy Oxford \\\(XL\\\) x2 = BDT 1200\.00/);
  assert.match(prepaidPdf, /Delivery \\\(inside dhaka\\\): BDT 70\.00/);
  assert.match(prepaidPdf, /COD Due: BDT 0\.00 \\\(Prepaid\\\)/);

  const partialPdf = buildPdfString({
    invoice_no: 'PL-20261230-PDF2',
    status: 'paid',
    currency: 'BDT',
    product_price: 1200,
    delivery_zone: 'outside_dhaka',
    delivery_charge: 120,
    advance_amount: 200,
    payable_amount: 200,
    cod_due: 1120,
    report_url: 'https://socialagent.site/report?invoice=PL-20261230-PDF2',
  });
  assert.match(partialPdf, /Advance paid: BDT 200\.00/);
  assert.match(partialPdf, /Due on delivery \\\(COD\\\): BDT 1120\.00/);
});

test('/report lookup & submit unlock strictly for paid/completed invoices and leak zero PII', async () => {
  resetReportRateLimits();
  assert.equal(isPaidInvoiceStatus('paid'), true);
  assert.equal(isPaidInvoiceStatus('completed'), true);
  assert.equal(isPaidInvoiceStatus('pending'), false);
  assert.equal(isPaidInvoiceStatus('cancelled'), false);

  const paidInvoice = {
    invoice_no: 'PL-20261230-PAID1',
    brand_unique_code: 'BR-001',
    status: 'paid',
    customer_name: 'Secret Buyer',
    customer_phone: '01700999888',
    customer_email: 'buyer@secret.example',
    customer_address: 'House 12, Secret Road',
    payable_amount: 1200,
  };
  const pendingInvoice = {
    invoice_no: 'PL-20261230-PEND1',
    brand_unique_code: 'BR-001',
    status: 'pending',
    customer_name: 'Unpaid Buyer',
    customer_phone: '01711111111',
  };
  const { env } = makeSupportEnv({
    invoices: [paidInvoice, pendingInvoice],
    brands: {
      'BR-001': {
        support_phone: '+8801712345678',
        support_whatsapp: '8801712345678',
      },
    },
  });

  // Unpaid invoice -> locked, no PII, no support phone.
  const unpaidRes = await handleSupportRequest(
    new Request('https://socialagent.site/api/support/lookup?invoice_id=PL-20261230-PEND1', {
      headers: { 'cf-connecting-ip': '198.51.100.1' },
    }),
    env,
  );
  assert.equal(unpaidRes.status, 200);
  const unpaidText = await unpaidRes.text();
  const unpaidData = JSON.parse(unpaidText);
  assert.equal(unpaidData.eligible, false);
  assert.equal(unpaidData.status, 'locked');
  assert.equal(unpaidData.live_call.eligible, false);
  assert.equal(unpaidData.live_call.url, '');
  assert.doesNotMatch(unpaidText, /Unpaid Buyer|01711111111|8801712345678|BR-001/);

  // Unknown invoice -> exact same locked status/message (no enumeration oracle).
  const missingRes = await handleSupportRequest(
    new Request('https://socialagent.site/api/support/lookup?invoice_id=PL-20261230-NOPE9', {
      headers: { 'cf-connecting-ip': '198.51.100.1' },
    }),
    env,
  );
  const missingData = await missingRes.json();
  assert.deepEqual(missingData, unpaidData);

  // Direct POST to /api/support/report for unpaid invoice -> 403 blocked.
  const blockedPost = await handleSupportRequest(
    new Request('https://socialagent.site/api/support/report', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.2' },
      body: JSON.stringify({
        invoice_id: 'PL-20261230-PEND1',
        description: 'Trying to bypass the paid-only gate on report submit.',
      }),
    }),
    env,
  );
  assert.equal(blockedPost.status, 403);

  // Paid invoice -> unlocked, live call & merchant support contact returned, ZERO buyer PII.
  const paidRes = await handleSupportRequest(
    new Request('https://socialagent.site/api/support/lookup?invoice_id=PL-20261230-PAID1', {
      headers: { 'cf-connecting-ip': '198.51.100.3' },
    }),
    env,
  );
  const paidText = await paidRes.text();
  const paidData = JSON.parse(paidText);
  assert.equal(paidData.eligible, true);
  assert.equal(paidData.status, 'paid');
  assert.equal(paidData.live_call.eligible, true);
  assert.match(paidData.live_call.url, /invoice_id=PL-20261230-PAID1/);
  assert.equal(paidData.support_contact.phone, '+8801712345678');
  assert.equal(paidData.support_contact.whatsapp, 'https://wa.me/8801712345678');
  assert.doesNotMatch(paidText, /Secret Buyer|01700999888|buyer@secret\.example|Secret Road|1200/);

  // Direct POST for paid invoice -> 201 saved and live_call unlocked.
  const okPost = await handleSupportRequest(
    new Request('https://socialagent.site/api/support/report', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.3' },
      body: JSON.stringify({
        invoice_id: 'PL-20261230-PAID1',
        description: 'Product size arrived incorrect, requesting priority support.',
      }),
    }),
    env,
  );
  assert.equal(okPost.status, 201);
  const okData = await okPost.json();
  assert.equal(okData.live_call.eligible, true);
});

test('/api/support/lookup enforces per-IP rate limiting (429 + Retry-After)', async () => {
  resetReportRateLimits();
  const { env } = makeSupportEnv({});
  let lastStatus = 200;
  let retryAfter = '';
  for (let i = 0; i < 21; i += 1) {
    const res = await handleSupportRequest(
      new Request('https://socialagent.site/api/support/lookup?invoice_id=PL-20261230-TEST1', {
        headers: { 'cf-connecting-ip': '203.0.113.77' },
      }),
      env,
    );
    lastStatus = res.status;
    retryAfter = res.headers.get('retry-after') || '';
  }
  assert.equal(lastStatus, 429);
  assert.ok(Number(retryAfter) >= 1);
  resetReportRateLimits();
});

test('GET /report HTML safely pre-fills invoice param on both support-report-worker and checkoutworker', async () => {
  const escapedHtml = renderReportPage({
    prefillInvoice: 'PL-20261230-OK1',
    supportBaseUrl: 'https://socialagent.site',
  });
  assert.match(escapedHtml, /value="PL-20261230-OK1"/);

  const supportRes = await handleSupportRequest(
    new Request('https://socialagent.site/report?invoice=%3Cscript%3Ealert(1)%3C/script%3E'),
    { SUPPORT_BASE_URL: 'https://socialagent.site' },
  );
  assert.equal(supportRes.status, 200);
  const supportHtml = await supportRes.text();
  assert.doesNotMatch(supportHtml, /<script>alert\(1\)<\/script>/);
  assert.match(supportHtml, /Live Call Locked/);

  const checkoutRes = await handleCheckoutRequest(
    new Request('https://checkout.socialagent.site/report?invoice=PL-20261230-CHK1'),
    { SUPPORT_BASE_URL: 'https://socialagent.site' },
  );
  assert.equal(checkoutRes.status, 200);
  const checkoutHtml = await checkoutRes.text();
  assert.match(checkoutHtml, /value="PL-20261230-CHK1"/);
  assert.match(checkoutHtml, /https:\/\/socialagent\.site\/api\/support\/lookup/);
});
