// Pure view-model helpers for TeleSales role routing and Self-Service Dashboard.
// Unit-testable with plain `node --test` (no React or browser globals required).

export const REVOKED_MESSAGE = 'Your TeleSales access is no longer active.';

export const ALLOWED_TELESALES_ACTIONS = Object.freeze([
  ['verify_manual', 'Manually verify payment'],
  ['cancel_invoice', 'Cancel eligible order'],
  ['mark_failed', 'Mark payment failed'],
  ['confirm_full_cod', 'Confirm Full COD order'],
]);

export const INVOICE_FIELD_LABELS = Object.freeze({
  invoice_number: 'Invoice #',
  product_name: 'Product',
  product_type: 'Type',
  customer_name: 'Customer',
  customer_phone: 'Phone',
  customer_email: 'Email',
  customer_address: 'Address',
  sender_number: 'Sender #',
  gateway_used: 'Gateway',
  trx_id: 'Trx ID',
  amount: 'Amount',
  total_amount: 'Total',
  product_price: 'Price',
  status: 'Status',
  created_at: 'Date',
  is_full_cod: 'Full COD',
  advance_amount: 'Advance',
  tele_sales_cod_status: 'COD Status',
  authenticity_type: 'Authenticity',
});

export function fieldHeading(key) {
  return INVOICE_FIELD_LABELS[key] || String(key || '').replaceAll('_', ' ');
}

export function actionLabel(key) {
  return ALLOWED_TELESALES_ACTIONS.find(([id]) => id === key)?.[1] || String(key || '');
}

// Strict monotonic access_version check: ignore older payloads.
export function shouldApplyAccessVersion(currentVersion, incomingVersion) {
  const current = Number(currentVersion) || 0;
  const incoming = Number(incomingVersion);
  if (!Number.isFinite(incoming) || incoming <= 0) return true;
  return incoming >= current;
}

// Derives visible table columns strictly from actual keys returned by the backend
// (never guessing or CSS-hiding unauthorized columns).
export function deriveVisibleInvoiceFields(invoices = []) {
  const seen = new Set();
  for (const row of Array.isArray(invoices) ? invoices : []) {
    if (!row || typeof row !== 'object') continue;
    for (const key of Object.keys(row)) {
      if (key === 'id') continue;
      seen.add(key);
    }
  }
  const ordered = Object.keys(INVOICE_FIELD_LABELS).filter((key) => seen.has(key));
  for (const key of seen) {
    if (!ordered.includes(key)) ordered.push(key);
  }
  return ordered;
}

export function allowedActionButtons(allowedActions = []) {
  const set = new Set(Array.isArray(allowedActions) ? allowedActions : []);
  return ALLOWED_TELESALES_ACTIONS.filter(([key]) => set.has(key));
}

export function isRevokedResponse(result) {
  if (!result || typeof result !== 'object') return false;
  if (result.status === 403) return true;
  if (result.data?.revoked === true) return true;
  if (result.data?.access?.status === 'revoked') return true;
  return false;
}

export function isOwnerLikeAccess(access) {
  if (!access || typeof access !== 'object') return false;
  const grantedBy = String(access.granted_by_email || '').trim().toLowerCase();
  const member = String(access.member_email || '').trim().toLowerCase();
  return Boolean(!access.id && grantedBy && member && grantedBy === member);
}

// Resolves which Tele Sales Access view to render:
//   'manager'   -> Super Admin / brand owner / authorised Sub-Admin
//   'telesales' -> Granted TeleSales operator (Self-Service Dashboard)
//   'revoked'   -> Explicitly revoked TeleSales access
//   'denied'    -> Teacher / Influencer / ungranted role
export function resolveTeleSalesRoute({ meData, accessResult } = {}) {
  const roleKey = String(meData?.role?.role || '').trim().toLowerCase();
  const permissions = Array.isArray(meData?.permissions) ? meData.permissions : [];

  if (roleKey === 'super_admin') return { view: 'manager', access: accessResult?.data?.access || null };
  if (roleKey === 'teacher' || roleKey === 'influencer') return { view: 'denied', access: null };

  if (accessResult?.ok && accessResult.data?.access) {
    const access = accessResult.data.access;
    if (access.status === 'revoked') return { view: 'revoked', access };
    if (isOwnerLikeAccess(access)) return { view: 'manager', access };
    if (roleKey === 'sub_admin' && (permissions.includes('invoices.view') || permissions.includes('invoices.audit'))) {
      return { view: 'manager', access };
    }
    if (access.status === 'active') return { view: 'telesales', access };
  }

  if (roleKey === 'sub_admin' && (permissions.includes('invoices.view') || permissions.includes('invoices.audit'))) {
    return { view: 'manager', access: null };
  }
  if (accessResult && isRevokedResponse(accessResult) && accessResult.data?.revoked === true) {
    return { view: 'revoked', access: null };
  }
  if (meData?.revoked === true) {
    return { view: 'revoked', access: null };
  }
  return { view: 'denied', access: null };
}

export function formatInvoiceValue(key, value) {
  if (value === null || value === undefined || value === '') return '—';
  if (key === 'created_at') {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
  }
  if (key === 'is_full_cod') return value ? 'Yes' : 'No';
  return String(value);
}

export function filterInvoicesClientSide(invoices = [], { search = '', statusFilter = '', dateFilter = '' } = {}) {
  const q = String(search || '').trim().toLowerCase();
  const statusWanted = String(statusFilter || '').trim().toLowerCase();
  const dateWanted = String(dateFilter || '').trim();
  return (Array.isArray(invoices) ? invoices : []).filter((row) => {
    if (!row || typeof row !== 'object') return false;
    if (statusWanted && String(row.status || '').toLowerCase() !== statusWanted) return false;
    if (dateWanted && row.created_at) {
      const iso = String(row.created_at).slice(0, 10);
      if (iso !== dateWanted) return false;
    } else if (dateWanted && !row.created_at) {
      return false;
    }
    if (!q) return true;
    return Object.values(row).some((val) => val !== null && val !== undefined && String(val).toLowerCase().includes(q));
  });
}
