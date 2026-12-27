import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INVOICE_ACTIONS,
  INVOICE_FIELDS,
  PERMISSION_KEYS,
  canTelesalesAction,
  filterInvoiceFields,
  hasPermission,
  influencerAdminOnlyFieldsPresent,
  isInfluencer,
  isSuperAdmin,
  normalizeRoleInput,
  normalizeTelesalesGrant,
  roleView,
} from '../src/rbac.js';

test('permission, field and action keys match the production dashboard', () => {
  assert.deepEqual([...PERMISSION_KEYS], [
    'pricing.edit',
    'pricing.visibility',
    'qr.manage',
    'influencers.manage',
    'coupons.quota',
    'subadmins.manage',
    'invoices.view',
    'invoices.audit',
    'support_calls.manage',
  ]);
  // 18 invoice fields + authenticity_type for gadget orders.
  assert.equal(INVOICE_FIELDS.length, 19);
  assert.ok(INVOICE_FIELDS.includes('authenticity_type'));
  assert.ok(INVOICE_FIELDS.includes('tele_sales_cod_status'));
  assert.deepEqual([...INVOICE_ACTIONS], ['verify_manual', 'cancel_invoice', 'mark_failed', 'confirm_full_cod']);
});

test('super_admin has every permission; sub_admin only the exact keys', () => {
  const superRow = { email: 'admin@example.com', role: 'super_admin', status: 'active', permissions: [] };
  const subRow = { email: 'sub@example.com', role: 'sub_admin', status: 'active', permissions: ['pricing.edit'] };
  assert.equal(isSuperAdmin(superRow), true);
  assert.equal(hasPermission(superRow, 'subadmins.manage'), true);
  assert.equal(hasPermission(subRow, 'pricing.edit'), true);
  assert.equal(hasPermission(subRow, 'qr.manage'), false);
  assert.equal(hasPermission({ ...subRow, status: 'suspended' }, 'pricing.edit'), false);
  assert.equal(hasPermission({ ...subRow, role: 'influencer', permissions: ['pricing.edit'] }, 'pricing.edit'), false);
  assert.equal(isInfluencer({ email: 'inf@example.com', role: 'influencer', status: 'active' }), true);
});

test('normalizeRoleInput validates and filters the permission list', () => {
  assert.equal(normalizeRoleInput({ email: 'bad', role: 'super_admin' }).error, 'invalid_email');
  assert.equal(normalizeRoleInput({ email: 'a@b.co', role: 'root' }).error, 'invalid_role');
  assert.equal(normalizeRoleInput({ email: 'a@b.co', role: 'sub_admin', status: 'nope' }).error, 'invalid_status');
  const superRole = normalizeRoleInput({ email: 'ADMIN@Example.com', role: 'super_admin', permissions: ['bogus'] });
  assert.equal(superRole.value.email, 'admin@example.com');
  assert.deepEqual(superRole.value.permissions, [...PERMISSION_KEYS]);
  const subRole = normalizeRoleInput({ email: 'sub@example.com', role: 'sub_admin', permissions: ['qr.manage', 'bogus', 'qr.manage'] });
  assert.deepEqual(subRole.value.permissions, ['qr.manage']);
  assert.equal(roleView({ email: 'x@y.co', role: 'sub_admin', status: 'active', permissions: ['qr.manage'] }).permissions[0], 'qr.manage');
});

test('TeleSales grant requires a valid page level and fields before actions', () => {
  assert.equal(normalizeTelesalesGrant({ pageAccess: 'root' }).error, 'invalid_page_access');
  assert.equal(
    normalizeTelesalesGrant({ pageAccess: 'none', allowedFields: [], allowedActions: ['verify_manual'] }).error,
    'field_required_for_actions',
  );
  const grant = normalizeTelesalesGrant({
    pageAccess: 'none',
    allowedFields: ['invoice_number', 'bogus', 'invoice_number'],
    allowedActions: ['verify_manual', 'bogus'],
  });
  assert.deepEqual(grant.value.allowed_fields, ['invoice_number']);
  assert.deepEqual(grant.value.allowed_actions, ['verify_manual']);
});

test('filterInvoiceFields returns ONLY the permitted columns', () => {
  const invoice = {
    id: 'inv-1',
    invoice_number: 'INV-1',
    customer_phone: '01700000000',
    trx_id: 'TRX-9',
    amount: 500,
    status: 'pending',
  };
  const fieldAccess = {
    member_email: 'member@example.com',
    page_access: 'none',
    allowed_fields: ['invoice_number', 'amount'],
    allowed_actions: [],
    status: 'active',
  };
  assert.deepEqual(filterInvoiceFields(invoice, fieldAccess), {
    id: 'inv-1',
    invoice_number: 'INV-1',
    amount: 500,
  });

  const pageAccess = { ...fieldAccess, page_access: 'view', allowed_fields: [] };
  const full = filterInvoiceFields(invoice, pageAccess);
  assert.equal(full.customer_phone, '01700000000');
  assert.equal(full.trx_id, 'TRX-9');
  assert.equal('bogus' in full, false);

  const revoked = filterInvoiceFields(invoice, { ...fieldAccess, status: 'revoked' });
  assert.deepEqual(revoked, { id: 'inv-1' });
});

test('canTelesalesAction only allows the exact granted button', () => {
  const access = {
    member_email: 'member@example.com',
    page_access: 'none',
    allowed_fields: ['invoice_number'],
    allowed_actions: ['cancel_invoice'],
    status: 'active',
  };
  assert.equal(canTelesalesAction(access, 'cancel_invoice'), true);
  assert.equal(canTelesalesAction(access, 'verify_manual'), false);
  assert.equal(canTelesalesAction({ ...access, status: 'suspended' }, 'cancel_invoice'), false);
  assert.equal(canTelesalesAction(access, 'drop_table'), false);
});

test('influencerAdminOnlyFieldsPresent flags quota, discount and commission', () => {
  assert.deepEqual(influencerAdminOnlyFieldsPresent({ code: 'SAVE10' }), []);
  assert.deepEqual(
    influencerAdminOnlyFieldsPresent({ code: 'SAVE10', max_uses: 5, discount_pct: 50, commission_pct: 90 }),
    ['max_uses', 'discount_pct', 'commission_pct'],
  );
});
