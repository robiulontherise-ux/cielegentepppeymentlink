// Pure RBAC rules for accessmaintainworker (no DB / no Cloudflare imports, so it
// is unit-testable with plain `node --test`).
//
// The server is the only source of truth. There is NO `platform_roles` table and
// no hardcoded admin email: the role comes from the columns/tables that already
// exist in `neondb`, so nothing is duplicated.
//
//   super_admin -> public.profiles.is_super_admin
//   sub_admin   -> public.profiles.is_sub_admin + public.profiles.permissions (8 keys,
//                  mirrored into public.profile_admin_permissions in the same txn)
//   teacher     -> public.brand_memberships.membership_role = 'teacher' (brand scoped)
//   influencer  -> public.influencer_profiles (status = 'active')
//
// `roleFromProfile()` turns one `profiles` row (plus the two EXISTS flags) into the
// exact same shape `roleView()` returns, so every caller keeps working unchanged.

export const ROLE_KEYS = Object.freeze(['super_admin', 'sub_admin', 'teacher', 'influencer']);
export const ROLE_STATUSES = Object.freeze(['active', 'suspended']);
export const TEACHER_ROLE = 'teacher';


// Exact Sub-Admin button/section keys from the production dashboard.
export const PERMISSION_KEYS = Object.freeze([
  'pricing.edit',
  'pricing.visibility',
  'qr.manage',
  'influencers.manage',
  'coupons.quota',
  'subadmins.manage',
  'invoices.view',
  'invoices.audit',
  // Live support queue + payment reports (Reports tab, Pause / Unpause a brand).
  // A Super Admin can grant it to a specific Admin / Sub-Admin.
  'support_calls.manage',
]);

// All 18 invoice fields from the repo + `authenticity_type` for gadget orders.
export const INVOICE_FIELDS = Object.freeze([
  'invoice_number',
  'product_name',
  'product_type',
  'customer_name',
  'customer_phone',
  'customer_email',
  'customer_address',
  'sender_number',
  'gateway_used',
  'trx_id',
  'amount',
  'total_amount',
  'product_price',
  'status',
  'created_at',
  'is_full_cod',
  'advance_amount',
  'tele_sales_cod_status',
  'authenticity_type',
]);

// The 4 invoice action buttons.
export const INVOICE_ACTIONS = Object.freeze([
  'verify_manual',
  'cancel_invoice',
  'mark_failed',
  'confirm_full_cod',
]);

export const TELESALES_PAGE_ACCESS = Object.freeze(['none', 'view', 'edit']);
export const TELESALES_STATUSES = Object.freeze(['active', 'suspended', 'revoked']);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(value) {
  if (typeof value !== 'string') return '';
  const email = value.trim().toLowerCase();
  return email.length <= 200 && EMAIL_RE.test(email) ? email : '';
}

function uniqueKnown(list, allowed) {
  const out = [];
  for (const value of Array.isArray(list) ? list : []) {
    const key = typeof value === 'string' ? value.trim() : '';
    if (allowed.includes(key) && !out.includes(key)) out.push(key);
  }
  return out;
}

export function normalizePermissions(list) {
  return uniqueKnown(list, PERMISSION_KEYS);
}

export function normalizeInvoiceFields(list) {
  return uniqueKnown(list, INVOICE_FIELDS);
}

export function normalizeInvoiceActions(list) {
  return uniqueKnown(list, INVOICE_ACTIONS);
}

export function normalizePageAccess(value) {
  const page = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return TELESALES_PAGE_ACCESS.includes(page) ? page : '';
}

// Validates an admin-supplied role row. Returns `{ ok, error, value }`.
export function normalizeRoleInput({ email, role, status = 'active', permissions = [] } = {}) {
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail) return { ok: false, error: 'invalid_email', value: null };
  const normalizedRole = typeof role === 'string' ? role.trim().toLowerCase() : '';
  if (!ROLE_KEYS.includes(normalizedRole)) return { ok: false, error: 'invalid_role', value: null };
  const normalizedStatus = String(status || 'active').trim().toLowerCase();
  if (!ROLE_STATUSES.includes(normalizedStatus)) return { ok: false, error: 'invalid_status', value: null };
  return {
    ok: true,
    error: '',
    value: {
      email: normalizedEmail,
      role: normalizedRole,
      status: normalizedStatus,
      // A super admin always has every permission; storing the list keeps the UI honest.
      permissions: normalizedRole === 'super_admin' ? [...PERMISSION_KEYS] : normalizePermissions(permissions),
    },
  };
}

export function roleView(row) {
  if (!row || typeof row !== 'object') return null;
  const email = normalizeEmail(row.email);
  const role = ROLE_KEYS.includes(row.role) ? row.role : '';
  if (!email || !role) return null;
  return {
    email,
    role,
    status: row.status === 'suspended' ? 'suspended' : 'active',
    permissions: role === 'super_admin' ? [...PERMISSION_KEYS] : normalizePermissions(row.permissions),
    granted_by_email: normalizeEmail(row.granted_by_email || ''),
    created_at: row.created_at || '',
    updated_at: row.updated_at || '',
  };
}

export function isActiveRole(row) {
  const view = roleView(row);
  return Boolean(view) && view.status === 'active';
}

// Super Admin bypasses the button list; a Sub-Admin needs the exact key.
export function hasPermission(row, permissionKey) {
  const view = roleView(row);
  if (!view || view.status !== 'active') return false;
  if (view.role === 'super_admin') return true;
  if (view.role !== 'sub_admin') return false;
  return view.permissions.includes(permissionKey);
}

export function isSuperAdmin(row) {
  const view = roleView(row);
  return Boolean(view) && view.status === 'active' && view.role === 'super_admin';
}

export function isInfluencer(row) {
  const view = roleView(row);
  return Boolean(view) && view.status === 'active' && view.role === 'influencer';
}

// `profiles` row -> the role view used everywhere else. Precedence:
// super_admin > sub_admin > teacher > influencer. A teacher therefore never
// inherits an influencer dashboard and an influencer never sees the admin panel.
// `is_teacher` / `is_influencer` are the EXISTS flags computed in store.js.
export function roleFromProfile(profile) {
  if (!profile || typeof profile !== 'object') return null;
  const email = normalizeEmail(profile.email);
  if (!email) return null;
  const role = profile.is_super_admin === true
    ? 'super_admin'
    : profile.is_sub_admin === true
      ? 'sub_admin'
      : profile.is_teacher === true
        ? TEACHER_ROLE
        : profile.is_influencer === true
          ? 'influencer'
          : '';
  if (!role) return null;
  return roleView({
    email,
    role,
    status: profile.status === 'suspended' ? 'suspended' : 'active',
    permissions: role === 'super_admin'
      ? [...PERMISSION_KEYS]
      : (role === 'sub_admin' ? profile.permissions : []),
    granted_by_email: profile.granted_by_email || '',
    created_at: profile.created_at || '',
    updated_at: profile.updated_at || '',
  });
}

export function isTeacher(row) {
  const view = roleView(row);
  return Boolean(view) && view.status === 'active' && view.role === TEACHER_ROLE;
}

// Teachers and influencers never see money: no invoice, payment or order route.
export function canSeePayments(row) {
  const view = roleView(row);
  return Boolean(view) && view.status === 'active'
    && (view.role === 'super_admin' || view.role === 'sub_admin');
}

// Teacher view: brand scoped EdTech access only (live class + syllabus).
export function teacherAccessView({ email, brands = [], classes = [] } = {}) {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  return {
    email: normalized,
    role: TEACHER_ROLE,
    can_see_payments: false,
    can_see_invoices: false,
    can_see_orders: false,
    brands: Array.isArray(brands) ? brands : [],
    classes: Array.isArray(classes) ? classes : [],
  };
}


// ---------- TeleSales access ----------

export function normalizeTelesalesGrant({ pageAccess = 'none', allowedFields = [], allowedActions = [] } = {}) {
  const page = normalizePageAccess(pageAccess);
  if (!page) return { ok: false, error: 'invalid_page_access', value: null };
  const fields = normalizeInvoiceFields(allowedFields);
  const actions = normalizeInvoiceActions(allowedActions);
  // An action button always needs at least one visible field, otherwise the
  // teammate cannot even see the invoice they are acting on.
  if (actions.length && page === 'none' && !fields.length) {
    return { ok: false, error: 'field_required_for_actions', value: null };
  }
  return { ok: true, error: '', value: { page_access: page, allowed_fields: fields, allowed_actions: actions } };
}

export function telesalesAccessView(row) {
  if (!row || typeof row !== 'object') return null;
  return {
    id: row.id || '',
    brand_id: row.brand_id || '',
    member_email: normalizeEmail(row.member_email),
    page_access: normalizePageAccess(row.page_access) || 'none',
    allowed_fields: normalizeInvoiceFields(row.allowed_fields),
    allowed_actions: normalizeInvoiceActions(row.allowed_actions),
    status: TELESALES_STATUSES.includes(row.status) ? row.status : 'active',
    granted_by_email: normalizeEmail(row.granted_by_email || ''),
    updated_at: row.updated_at || '',
  };
}

export function canViewInvoicePage(access) {
  const view = telesalesAccessView(access);
  return Boolean(view) && view.status === 'active' && (view.page_access === 'view' || view.page_access === 'edit');
}

export function canTelesalesAction(access, actionKey) {
  const view = telesalesAccessView(access);
  if (!view || view.status !== 'active') return false;
  if (!INVOICE_ACTIONS.includes(actionKey)) return false;
  return view.allowed_actions.includes(actionKey);
}

// Returns ONLY the permitted fields. `id` is always included (needed to open a
// call log / fire an action) and is not personal data.
export function filterInvoiceFields(invoice, access) {
  if (!invoice || typeof invoice !== 'object') return {};
  const view = telesalesAccessView(access);
  const out = { id: invoice.id || '' };
  if (!view || view.status !== 'active') return out;
  const fullPage = view.page_access === 'view' || view.page_access === 'edit';
  const allowed = fullPage ? INVOICE_FIELDS : view.allowed_fields;
  for (const key of allowed) {
    if (!(key in invoice)) continue;
    out[key] = invoice[key];
  }
  return out;
}

// Admin-only coupon fields an Influencer can never change.
export const INFLUENCER_ADMIN_ONLY_FIELDS = Object.freeze(['max_uses', 'discount_pct', 'commission_pct', 'used_count']);

export function influencerAdminOnlyFieldsPresent(body) {
  if (!body || typeof body !== 'object') return [];
  return INFLUENCER_ADMIN_ONLY_FIELDS.filter((key) => Object.prototype.hasOwnProperty.call(body, key));
}

export default {
  ROLE_KEYS,
  ROLE_STATUSES,
  TEACHER_ROLE,
  PERMISSION_KEYS,
  INVOICE_FIELDS,
  INVOICE_ACTIONS,
  normalizeEmail,
  normalizePermissions,
  normalizeInvoiceFields,
  normalizeInvoiceActions,
  normalizePageAccess,
  normalizeRoleInput,
  roleView,
  roleFromProfile,
  isActiveRole,
  hasPermission,
  isSuperAdmin,
  isInfluencer,
  isTeacher,
  canSeePayments,
  teacherAccessView,
  normalizeTelesalesGrant,
  telesalesAccessView,
  canViewInvoicePage,
  canTelesalesAction,
  filterInvoiceFields,
  influencerAdminOnlyFieldsPresent,
};
