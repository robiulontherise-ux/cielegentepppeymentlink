import { generateSecureToken } from '../my-section/shared';

const TOAST_EVENT = 'ph-toast';
const CONFIRM_SHOW_EVENT = 'show-confirm';
const CONFIRM_RESP_EVENT = 'confirm-response';

export function showToast(msg, type = 'success') {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(TOAST_EVENT, { detail: { msg, type } }));
}

export function showConfirm(options) {
  return new Promise((resolve) => {
    const handleConfirm = (event) => {
      window.removeEventListener(CONFIRM_RESP_EVENT, handleConfirm);
      resolve(event.detail);
    };
    window.addEventListener(CONFIRM_RESP_EVENT, handleConfirm);
    window.dispatchEvent(new CustomEvent(CONFIRM_SHOW_EVENT, { detail: options }));
  });
}

export async function notifyMerchantWebhook(_brandId, _event, _data) {
  // Local workspace stub — real dispatch runs server-side once Cloudflare Worker endpoint is wired
  return { ok: true, local: true };
}

export async function getSenderBrandStatuses() {
  const db = readDb();
  const brands = getTableRows(db, 'brands');
  const devices = getTableRows(db, 'device_status');
  return brands.map((brand) => {
    const dev = devices.find((d) => String(d.brand_id) === String(brand.id));
    return {
      client_id: activeUserId,
      brand_id: String(brand.id),
      brand_name: brand.name || 'Brand',
      sms_enabled: Boolean(dev?.sms_enabled ?? true),
      sms_country_code: dev?.country || 'BD',
      sim_slot: dev?.sim_slot ?? null,
      is_connected: Boolean(dev?.connected),
    };
  });
}

let activeUserEmail = '';
let activeUserId = 'local-owner';

export function setPaymentHubUser(user) {
  activeUserEmail = (user?.email || '').trim().toLowerCase();
  activeUserId = user?.id || activeUserEmail || 'local-owner';
}

function getStoreKey() {
  return `sa_payment_hub_v1:${activeUserEmail || 'guest'}`;
}

function getSharedBrandsKey() {
  return `sa_my_section_v1:${activeUserEmail || 'guest'}`;
}

function readDb() {
  try {
    const raw = window.localStorage.getItem(getStoreKey());
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeDb(db) {
  try {
    window.localStorage.setItem(getStoreKey(), JSON.stringify(db));
  } catch {
    // Ignore storage quota errors
  }
}

function getTableRows(db, table) {
  if (table === 'brands') {
    try {
      const raw = window.localStorage.getItem(getSharedBrandsKey());
      const parsed = raw ? JSON.parse(raw) : {};
      return Array.isArray(parsed?.brands) ? parsed.brands : [];
    } catch {
      return [];
    }
  }
  return Array.isArray(db[table]) ? db[table] : [];
}

function setTableRows(db, table, rows) {
  if (table === 'brands') {
    try {
      const raw = window.localStorage.getItem(getSharedBrandsKey());
      const parsed = raw ? JSON.parse(raw) : {};
      window.localStorage.setItem(getSharedBrandsKey(), JSON.stringify({ ...parsed, brands: rows }));
    } catch {
      // Ignore storage quota errors
    }
    return;
  }
  db[table] = rows;
  writeDb(db);
}

function normalizeRow(row) {
  const now = new Date().toISOString();
  return {
    id: row.id || generateSecureToken('row_', 8),
    created_at: row.created_at || now,
    updated_at: now,
    ...row,
  };
}

function matchesFilters(row, filters) {
  return filters.every((f) => {
    const val = row?.[f.col];
    if (f.op === 'eq') return String(val ?? '') === String(f.val ?? '');
    if (f.op === 'neq') return String(val ?? '') !== String(f.val ?? '');
    if (f.op === 'in') return Array.isArray(f.val) && f.val.map(String).includes(String(val ?? ''));
    if (f.op === 'match') {
      return Object.entries(f.val || {}).every(([k, v]) => String(row?.[k] ?? '') === String(v ?? ''));
    }
    if (f.op === 'ilike') {
      const needle = String(f.val || '').replace(/%/g, '').toLowerCase();
      return String(val ?? '').toLowerCase().includes(needle);
    }
    if (f.op === 'gte') return val >= f.val;
    if (f.op === 'lte') return val <= f.val;
    if (f.op === 'is') {
      if (f.val === null) return val === null || val === undefined;
      return val === f.val;
    }
    return true;
  });
}

function createQueryBuilder(table) {
  let op = 'select';
  let payload = null;
  let options = {};
  let filters = [];
  let orders = [];
  let limitCount = null;
  let wantSingle = false;
  let wantMaybeSingle = false;

  function execute() {
    const db = readDb();
    let rows = [...getTableRows(db, table)];

    if (op === 'select') {
      let filtered = rows.filter((r) => matchesFilters(r, filters));
      if (orders.length > 0) {
        filtered.sort((a, b) => {
          for (const ord of orders) {
            const av = a?.[ord.col];
            const bv = b?.[ord.col];
            if (av === bv) continue;
            if (av === undefined || av === null) return ord.ascending ? 1 : -1;
            if (bv === undefined || bv === null) return ord.ascending ? -1 : 1;
            if (av < bv) return ord.ascending ? -1 : 1;
            if (av > bv) return ord.ascending ? 1 : -1;
          }
          return 0;
        });
      }
      if (typeof limitCount === 'number') {
        filtered = filtered.slice(0, limitCount);
      }
      if (wantSingle) {
        return { data: filtered[0] ?? null, error: filtered.length ? null : { message: 'Row not found' } };
      }
      if (wantMaybeSingle) {
        return { data: filtered[0] ?? null, error: null };
      }
      return { data: filtered, error: null };
    }

    if (op === 'insert') {
      const items = Array.isArray(payload) ? payload : [payload];
      const inserted = items.map((item) => normalizeRow({ ...item }));
      setTableRows(db, table, [...rows, ...inserted]);
      if (wantSingle || wantMaybeSingle) {
        return { data: inserted[0] ?? null, error: null };
      }
      return { data: inserted, error: null };
    }

    if (op === 'upsert') {
      const items = Array.isArray(payload) ? payload : [payload];
      const conflictCols = (options?.onConflict || 'id')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const updated = [];
      let nextRows = [...rows];
      items.forEach((item) => {
        const idx = nextRows.findIndex((existing) =>
          conflictCols.every((col) => existing?.[col] !== undefined && String(existing[col]) === String(item?.[col])),
        );
        if (idx >= 0) {
          const merged = { ...nextRows[idx], ...item, updated_at: new Date().toISOString() };
          nextRows[idx] = merged;
          updated.push(merged);
        } else {
          const fresh = normalizeRow({ ...item });
          nextRows.push(fresh);
          updated.push(fresh);
        }
      });
      setTableRows(db, table, nextRows);
      if (wantSingle || wantMaybeSingle) {
        return { data: updated[0] ?? null, error: null };
      }
      return { data: updated, error: null };
    }

    if (op === 'update') {
      const updated = [];
      const nextRows = rows.map((r) => {
        if (matchesFilters(r, filters)) {
          const merged = { ...r, ...payload, updated_at: new Date().toISOString() };
          updated.push(merged);
          return merged;
        }
        return r;
      });
      setTableRows(db, table, nextRows);
      if (wantSingle || wantMaybeSingle) {
        return { data: updated[0] ?? null, error: null };
      }
      return { data: updated, error: null };
    }

    if (op === 'delete') {
      const removed = [];
      const nextRows = rows.filter((r) => {
        if (matchesFilters(r, filters)) {
          removed.push(r);
          return false;
        }
        return true;
      });
      setTableRows(db, table, nextRows);
      return { data: removed, error: null };
    }

    return { data: null, error: null };
  }

  const builder = {
    select(_cols = '*') {
      return builder;
    },
    insert(data, opts) {
      op = 'insert';
      payload = data;
      options = opts || {};
      return builder;
    },
    update(data) {
      op = 'update';
      payload = data;
      return builder;
    },
    upsert(data, opts) {
      op = 'upsert';
      payload = data;
      options = opts || {};
      return builder;
    },
    delete() {
      op = 'delete';
      return builder;
    },
    eq(col, val) {
      filters.push({ op: 'eq', col, val });
      return builder;
    },
    neq(col, val) {
      filters.push({ op: 'neq', col, val });
      return builder;
    },
    in(col, val) {
      filters.push({ op: 'in', col, val });
      return builder;
    },
    ilike(col, val) {
      filters.push({ op: 'ilike', col, val });
      return builder;
    },
    gte(col, val) {
      filters.push({ op: 'gte', col, val });
      return builder;
    },
    lte(col, val) {
      filters.push({ op: 'lte', col, val });
      return builder;
    },
    is(col, val) {
      filters.push({ op: 'is', col, val });
      return builder;
    },
    match(obj) {
      filters.push({ op: 'match', val: obj });
      return builder;
    },
    order(col, opts = {}) {
      orders.push({ col, ascending: opts.ascending !== false });
      return builder;
    },
    limit(n) {
      limitCount = n;
      return builder;
    },
    single() {
      wantSingle = true;
      return Promise.resolve(execute());
    },
    maybeSingle() {
      wantMaybeSingle = true;
      return Promise.resolve(execute());
    },
    then(onFulfilled, onRejected) {
      return Promise.resolve(execute()).then(onFulfilled, onRejected);
    },
    catch(onRejected) {
      return Promise.resolve(execute()).catch(onRejected);
    },
  };

  return builder;
}

export const localDataClient = {
  from(table) {
    return createQueryBuilder(table);
  },
  auth: {
    async getUser() {
      return {
        data: {
          user: {
            id: activeUserId,
            email: activeUserEmail,
          },
        },
        error: null,
      };
    },
    async getSession() {
      return {
        data: {
          session: {
            user: { id: activeUserId, email: activeUserEmail },
            access_token: '',
          },
        },
        error: null,
      };
    },
  },
  functions: {
    async invoke(_name, _opts) {
      return { data: { ok: true, local: true }, error: null };
    },
  },
  async rpc(name, params = {}) {
    const db = readDb();
    if (name === 'has_dashboard_page_access') {
      return { data: true, error: null };
    }
    if (name === 'get_shared_dashboard_page_context') {
      return { data: null, error: null };
    }
    if (name === 'list_tele_sales_access') {
      const rows = getTableRows(db, 'tele_sales_access').filter(
        (r) => String(r.brand_id) === String(params.p_brand_id),
      );
      return { data: rows, error: null };
    }
    if (name === 'list_tele_sales_invoice_actions') {
      const rows = getTableRows(db, 'tele_sales_invoice_actions').filter(
        (r) => String(r.brand_id) === String(params.p_brand_id),
      );
      return { data: rows, error: null };
    }
    if (name === 'list_tele_sales_call_logs') {
      const rows = getTableRows(db, 'tele_sales_call_logs').filter(
        (r) => String(r.invoice_id) === String(params.p_invoice_id),
      );
      return { data: rows, error: null };
    }
    if (name === 'grant_tele_sales_invoice_access') {
      const rows = getTableRows(db, 'tele_sales_access');
      const created = {
        id: generateSecureToken('ts_', 8),
        brand_id: params.p_brand_id,
        member_email: params.p_member_email,
        field_keys: params.p_field_keys || [],
        granted_at: new Date().toISOString(),
        status: 'active',
      };
      setTableRows(db, 'tele_sales_access', [...rows, created]);
      return { data: created, error: null };
    }
    if (name === 'revoke_tele_sales_invoice_access') {
      const rows = getTableRows(db, 'tele_sales_access').filter(
        (r) => String(r.id) !== String(params.p_access_id),
      );
      setTableRows(db, 'tele_sales_access', rows);
      return { data: true, error: null };
    }
    if (name === 'grant_tele_sales_invoice_actions') {
      const rows = getTableRows(db, 'tele_sales_invoice_actions');
      const created = {
        id: generateSecureToken('tsa_', 8),
        brand_id: params.p_brand_id,
        member_email: params.p_member_email,
        action_keys: params.p_action_keys || [],
        granted_at: new Date().toISOString(),
        status: 'active',
      };
      setTableRows(db, 'tele_sales_invoice_actions', [...rows, created]);
      return { data: created, error: null };
    }
    if (name === 'revoke_tele_sales_invoice_action') {
      const rows = getTableRows(db, 'tele_sales_invoice_actions').filter(
        (r) => String(r.id) !== String(params.p_access_id),
      );
      setTableRows(db, 'tele_sales_invoice_actions', rows);
      return { data: true, error: null };
    }
    if (name === 'grant_tele_sales_invoice_page_access') {
      const rows = getTableRows(db, 'client_resource_access');
      const created = {
        id: generateSecureToken('tpa_', 8),
        brand_id: params.p_brand_id,
        member_email: params.p_member_email,
        resource_key: 'invoices',
        actions: params.p_actions || ['view'],
        status: 'active',
        created_at: new Date().toISOString(),
      };
      setTableRows(db, 'client_resource_access', [...rows, created]);
      return { data: created, error: null };
    }
    if (name === 'revoke_tele_sales_invoice_page_access') {
      const rows = getTableRows(db, 'client_resource_access').filter(
        (r) => String(r.id) !== String(params.p_access_id),
      );
      setTableRows(db, 'client_resource_access', rows);
      return { data: true, error: null };
    }
    return { data: null, error: null };
  },
};
