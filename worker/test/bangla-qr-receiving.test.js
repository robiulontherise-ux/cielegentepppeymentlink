import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeBanglaQrConfig,
  receivingNumberGroupConflict,
} from '../shared/banglaQr.js';

test('receiving numbers are normalised and stored per QR group', () => {
  const config = normalizeBanglaQrConfig({
    personal_bangla_qr: { receiving_number: '8801700000000' },
    business_bangla_qr: { receiving_number: '01800000000' },
  });
  assert.equal(config.personal_bangla_qr.receiving_number, '01700000000');
  assert.equal(config.business_bangla_qr.receiving_number, '01800000000');
});

test('the same receiving number can never live in personal and business_qr at once', () => {
  const config = normalizeBanglaQrConfig({
    personal_bangla_qr: { receiving_number: '01700000000' },
  });
  const conflict = receivingNumberGroupConflict(config, {
    qrType: 'business_bangla_qr',
    receivingNumber: '01700000000',
  });
  assert.equal(conflict.conflict, true);
  assert.equal(conflict.error, 'number_in_other_group');
  assert.equal(conflict.other_type, 'personal_bangla_qr');
  assert.equal(conflict.method_group, 'personal');

  // Reverse direction (saving personal while business_qr holds the same number).
  const reverse = receivingNumberGroupConflict(
    normalizeBanglaQrConfig({ business_bangla_qr: { receiving_number: '01700000000' } }),
    { qrType: 'personal_bangla_qr', receivingNumber: '01700000000' },
  );
  assert.equal(reverse.conflict, true);
  assert.equal(reverse.other_type, 'business_bangla_qr');
});

test('different receiving numbers in the two groups are allowed', () => {
  const config = normalizeBanglaQrConfig({
    personal_bangla_qr: { receiving_number: '01700000000' },
  });
  const ok = receivingNumberGroupConflict(config, {
    qrType: 'business_bangla_qr',
    receivingNumber: '01800000000',
  });
  assert.equal(ok.conflict, false);
});

test('an empty receiving number never triggers a conflict', () => {
  const config = normalizeBanglaQrConfig({ personal_bangla_qr: { receiving_number: '01700000000' } });
  assert.equal(receivingNumberGroupConflict(config, { qrType: 'business_bangla_qr', receivingNumber: '' }).conflict, false);
});
