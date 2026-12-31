import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  normalizeExamGroup,
  normalizeExamStatus,
  gradeMcq,
  evaluatePassStatus,
} from '../middle-worker/src/exam.js';
import {
  normalizeCustomDeliveryZones,
  normalizeVariantDeliveryZones,
} from '../shared/productVariants.js';
import {
  normalizeDeliveryZone,
  normalizeDeliveryFees,
  deliveryFeeFor,
  resolveDeliveryZoneLabel,
  computeOrderBreakdown,
} from '../shared/orderPricing.js';
import { normalizeSiteSettings } from '../shared/sectionStore.js';

test('exam status and pass_marks normalize cleanly with safe defaults', () => {
  assert.equal(normalizeExamStatus('draft'), 'draft');
  assert.equal(normalizeExamStatus('published'), 'published');
  assert.equal(normalizeExamStatus(undefined), 'published');
  assert.equal(normalizeExamStatus('invalid', 'draft'), 'draft');

  const g = normalizeExamGroup({
    id: 'ex-1',
    title: 'Physics Quiz 1',
    mode: 'mcq',
    duration_mins: 20,
    pass_marks: 12.5,
    status: 'draft',
    questions: [
      { id: 'q1', text: '2+2?', options: ['3', '4', '5', '6'], correct_index: 1, marks: 10 },
    ],
  });
  assert.equal(g.pass_marks, 12.5);
  assert.equal(g.status, 'draft');

  const legacy = normalizeExamGroup({
    id: 'ex-legacy',
    title: 'Legacy Quiz',
    mode: 'mcq',
    questions: [
      { id: 'q1', text: '1+1?', options: ['1', '2', '3', '4'], correct_index: 1, marks: 1 },
    ],
  });
  assert.equal(legacy.status, 'published');
  assert.equal(legacy.pass_marks, 0);
});

test('gradeMcq and evaluatePassStatus compute pass/fail/pending/not_attempted accurately', () => {
  const qs = [
    { id: 'q1', text: 'Q1', options: ['A', 'B', 'C', 'D'], correct_index: 0, marks: 5, negative: 1 },
    { id: 'q2', text: 'Q2', options: ['A', 'B', 'C', 'D'], correct_index: 2, marks: 5, negative: 1 },
  ];
  const passResult = gradeMcq(qs, [0, 2], { passMarks: 6 });
  assert.equal(passResult.total_marks, 10);
  assert.equal(passResult.pass_marks, 6);
  assert.equal(passResult.passed, true);

  const failResult = gradeMcq(qs, [0, 0], { passMarks: 6 });
  assert.equal(failResult.total_marks, 4);
  assert.equal(failResult.pass_marks, 6);
  assert.equal(failResult.passed, false);

  const exam = { mode: 'mcq', pass_marks: 6 };
  assert.equal(evaluatePassStatus(null, exam), 'not_attempted');
  assert.equal(evaluatePassStatus({ total_marks: 8, status: 'graded' }, exam), 'pass');
  assert.equal(evaluatePassStatus({ total_marks: 4, status: 'graded' }, exam), 'fail');
  assert.equal(evaluatePassStatus({ total_marks: 0, status: 'pending' }, { mode: 'offline', pass_marks: 6 }), 'pending');
  assert.equal(evaluatePassStatus({ total_marks: 8, status: 'graded' }, { mode: 'mcq', pass_marks: 0 }), 'completed');
});

test('custom delivery zones normalize safely and never override built-in BD keys', () => {
  const clean = normalizeCustomDeliveryZones([
    { label: 'United Kingdom', fee: 1850 },
    { key: 'inside_dhaka', label: 'Inside Dhaka Fake', fee: 999 },
    { label: '  ', fee: 100 },
    { label: 'USA Express', fee: 2400 },
  ]);
  assert.equal(clean.length, 2);
  assert.equal(clean[0].label, 'United Kingdom');
  assert.equal(clean[0].fee, 1850);
  assert.equal(clean[0].key, 'united_kingdom');
  assert.equal(clean[1].label, 'USA Express');
  assert.equal(clean[1].fee, 2400);

  const dzWithoutCustom = normalizeVariantDeliveryZones({ inside_dhaka: 70, sub_dhaka: 100, outside_dhaka: 120 });
  assert.equal('custom_zones' in dzWithoutCustom, false);

  const dzWithCustom = normalizeVariantDeliveryZones({
    inside_dhaka: 70,
    sub_dhaka: 100,
    outside_dhaka: 120,
    custom_zones: [{ label: 'Malaysia', fee: 1200 }],
  });
  assert.equal(dzWithCustom.custom_zones.length, 1);
  assert.equal(dzWithCustom.custom_zones[0].key, 'malaysia');
});

test('orderPricing charges exact server-stored fee for custom international zones', () => {
  const fees = normalizeDeliveryFees({
    inside_dhaka: 70,
    sub_dhaka: 100,
    outside_dhaka: 130,
    custom_zones: [{ key: 'uk', label: 'United Kingdom', fee: 1950 }],
  });
  assert.equal(normalizeDeliveryZone('uk', fees.custom_zones), 'uk');
  assert.equal(normalizeDeliveryZone('unknown_zone', fees.custom_zones), '');
  assert.equal(deliveryFeeFor({ productType: 'physical_full_payment', deliveryZone: 'uk', deliveryFees: fees }), 1950);
  assert.equal(deliveryFeeFor({ productType: 'physical_full_payment', deliveryZone: 'outside_dhaka', deliveryFees: fees }), 130);
  assert.equal(resolveDeliveryZoneLabel('uk', fees.custom_zones), 'United Kingdom');

  const breakdown = computeOrderBreakdown({
    productCategory: 'ecommerce',
    productType: 'physical_full_payment',
    productPrice: 1000,
    deliveryZone: 'uk',
    deliveryFees: fees,
    advanceAmount: 0,
  });
  assert.equal(breakdown.product_price, 1000);
  assert.equal(breakdown.delivery_fee, 1950);
  assert.equal(breakdown.total_amount, 2950);
  assert.equal(breakdown.payable_amount, 2950);
  assert.equal(breakdown.delivery_zone, 'uk');
  assert.equal(breakdown.delivery_zone_label, 'United Kingdom');
});

test('sectionStore persists edtech_carousel setting cleanly', () => {
  const off = normalizeSiteSettings({ post_style: 'seamless' });
  assert.equal(off.edtech_carousel, false);
  const on = normalizeSiteSettings({ post_style: 'boxed', edtech_carousel: true });
  assert.equal(on.edtech_carousel, true);
  assert.equal(on.post_style, 'boxed');
});

test('generated nocode-client-worker contains live countdown, /account/results, carousel, and slide animations', () => {
  const src = fs.readFileSync(new URL('../nocode-client-worker/src/index.js', import.meta.url), 'utf8');
  assert.ok(src.includes('Live class has not started yet'), 'waiting state message present');
  assert.ok(src.includes('updateLiveCountdowns'), 'countdown interval present');
  assert.ok(src.includes('live_id='), 'multi live class join param present');
  assert.ok(src.includes('/account/results'), 'student results page route present');
  assert.ok(src.includes('grid-carousel'), 'edtech carousel CSS class present');
  assert.ok(src.includes('sa-card-slide-left'), 'slide-left card animation CSS present');
  assert.ok(src.includes('sa-card-slide-right'), 'slide-right card animation CSS present');
  assert.ok(src.includes('sa-anim-slide-left'), 'slide-left text animation CSS present');
  assert.ok(src.includes('sa-anim-slide-right'), 'slide-right text animation CSS present');
});
