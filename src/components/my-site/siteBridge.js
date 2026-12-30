import { generateSecureToken } from '../my-section/shared';
import { setPaymentHubUser, showConfirm, showToast } from '../payment-hub/uiBridge';
import { resolveOwnerId } from '../../lib/siteStore';

export { showConfirm, showToast };

let activeUserEmail = '';
let activeUserId = 'local-owner';

export function setSiteSectionUser(user) {
  activeUserEmail = (user?.email || '').trim().toLowerCase();
  activeUserId = resolveOwnerId(user) || 'local-owner';
  setPaymentHubUser(user);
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

function matchesOrClause(row, expr) {
  const clauses = String(expr || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!clauses.length) return true;
  return clauses.some((clause) => {
    const firstDot = clause.indexOf('.');
    if (firstDot === -1) return false;
    const secondDot = clause.indexOf('.', firstDot + 1);
    if (secondDot === -1) return false;
    const col = clause.slice(0, firstDot);
    const op = clause.slice(firstDot + 1, secondDot);
    const rawVal = clause.slice(secondDot + 1);
    const val = row?.[col];
    if (op === 'eq') return String(val ?? '') === String(rawVal);
    if (op === 'neq') return String(val ?? '') !== String(rawVal);
    if (op === 'is') {
      if (rawVal === 'null') return val === null || val === undefined;
      if (rawVal === 'true') return val === true;
      if (rawVal === 'false') return val === false;
      return String(val ?? '') === rawVal;
    }
    if (op === 'ilike') {
      return String(val ?? '').toLowerCase().includes(rawVal.replace(/%/g, '').toLowerCase());
    }
    return false;
  });
}

function matchesFilters(row, filters) {
  return filters.every((f) => {
    if (f.op === 'or') return matchesOrClause(row, f.val);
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
    if (f.op === 'gt') return val > f.val;
    if (f.op === 'lte') return val <= f.val;
    if (f.op === 'lt') return val < f.val;
    if (f.op === 'is') {
      if (f.val === null) return val === null || val === undefined;
      return val === f.val;
    }
    if (f.op === 'not') {
      if (f.subOp === 'is' && f.val === null) return val !== null && val !== undefined;
      if (f.subOp === 'eq') return String(val ?? '') !== String(f.val ?? '');
      return true;
    }
    return true;
  });
}

function createQueryBuilder(table) {
  let op = 'select';
  let payload = null;
  let options = {};
  const filters = [];
  const orders = [];
  let limitCount = null;
  let wantSingle = false;
  let wantMaybeSingle = false;

  function execute() {
    const db = readDb();
    const rows = [...getTableRows(db, table)];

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
      if (wantSingle || wantMaybeSingle) return { data: inserted[0] ?? null, error: null };
      return { data: inserted, error: null };
    }

    if (op === 'upsert') {
      const items = Array.isArray(payload) ? payload : [payload];
      const conflictCols = (options?.onConflict || 'id')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const updated = [];
      const nextRows = [...rows];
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
      if (wantSingle || wantMaybeSingle) return { data: updated[0] ?? null, error: null };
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
      if (wantSingle || wantMaybeSingle) return { data: updated[0] ?? null, error: null };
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
    gt(col, val) {
      filters.push({ op: 'gt', col, val });
      return builder;
    },
    lte(col, val) {
      filters.push({ op: 'lte', col, val });
      return builder;
    },
    lt(col, val) {
      filters.push({ op: 'lt', col, val });
      return builder;
    },
    is(col, val) {
      filters.push({ op: 'is', col, val });
      return builder;
    },
    not(col, subOp, val) {
      filters.push({ op: 'not', col, subOp, val });
      return builder;
    },
    or(expr) {
      filters.push({ op: 'or', val: expr });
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

const memoryFiles = new Map();

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Unable to read file.'));
    reader.readAsDataURL(file);
  });
}

export const supabase = {
  from(table) {
    return createQueryBuilder(table);
  },
  auth: {
    async getUser() {
      return {
        data: { user: { id: activeUserId, email: activeUserEmail } },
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
      return { data: { ok: true, local: true, success: true }, error: null };
    },
  },
  storage: {
    from(bucket) {
      return {
        async upload(path, file) {
          try {
            const url = file instanceof Blob ? await fileToDataUrl(file) : String(file || '');
            memoryFiles.set(`${bucket}:${path}`, url);
            return { data: { path }, error: null };
          } catch (error) {
            return { data: null, error };
          }
        },
        getPublicUrl(path) {
          return {
            data: { publicUrl: memoryFiles.get(`${bucket}:${path}`) || '' },
          };
        },
        async remove(paths = []) {
          paths.forEach((p) => memoryFiles.delete(`${bucket}:${p}`));
          return { data: paths, error: null };
        },
      };
    },
  },
  async rpc(name) {
    if (name === 'has_dashboard_page_access') {
      return { data: true, error: null };
    }
    return { data: null, error: null };
  },
};
