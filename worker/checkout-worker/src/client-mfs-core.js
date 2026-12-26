// Pure ClientMfsObject state machine (no `cloudflare:workers` import, so it is unit
// testable with plain `node --test`).
//
// One ClientMfsObject per `client_id` (the mother-client Neon profile id). It owns,
// for every brand of that client:
//   - Android forwarder devices (max 2 per brand) and their heartbeats (90s ONLINE)
//   - Personal MFS numbers per device (max 2 per device) with daily/monthly limits
//     that reset automatically when the UTC date / month changes
//   - pending invoices with either `verify_phone` (10-minute live window) or
//     `verify_trx_id` (24-hour TrxID window)
//   - the 24-hour unmatched SMS buffer used to match payments that arrive BEFORE
//     the invoice was created
//
// The customer path (checkout page, invoice status) never calls Neon; everything
// here is Durable Object storage only.

export const MFS_ONLINE_WINDOW_MS = 90 * 1000;
export const MAX_DEVICES_PER_BRAND = 2;
export const MAX_NUMBERS_PER_DEVICE = 2;
export const PHONE_VERIFY_WINDOW_MS = 10 * 60 * 1000;
export const TRX_VERIFY_WINDOW_MS = 24 * 60 * 60 * 1000;
export const MAX_PENDING_INVOICES = 200;
export const MAX_SMS_BUFFER = 200;
export const MAX_USED_TRX = 500;

const TRX_RE = /^[A-Z0-9][A-Z0-9_-]{3,63}$/;
const PROVIDER_RE = /^[a-z0-9_]{2,32}$/;
const PHONE_RE = /^[0-9]{6,20}$/;

export function isMfsOnline(lastHeartbeatAt, now = Date.now(), windowMs = MFS_ONLINE_WINDOW_MS) {
  const stamp = Number(lastHeartbeatAt);
  if (!Number.isFinite(stamp) || stamp <= 0) return false;
  return now - stamp >= 0 && now - stamp < windowMs;
}

export function normalizeTrxId(value) {
  const text = String(value ?? '').trim().toUpperCase().replace(/\s+/g, '');
  return TRX_RE.test(text) ? text : '';
}

export function normalizeAmountValue(value) {
  const numeric = typeof value === 'number' ? value : Number(String(value ?? '').replace(/,/g, '').trim());
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return Math.round(numeric * 100) / 100;
}

export function normalizeProvider(value) {
  const id = String(value ?? '').trim().toLowerCase();
  return PROVIDER_RE.test(id) ? id : '';
}

export function normalizePhone(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  return PHONE_RE.test(digits) ? digits : '';
}

export function normalizeId(value, max = 80) {
  const text = String(value ?? '').trim();
  return /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(text) ? text.slice(0, max) : '';
}

export function dayKey(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

export function monthKey(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 7);
}

function limitValue(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? Math.trunc(numeric) : 0;
}

export function createClientMfsState() {
  return { brands: {} };
}

function sanitizeNumberState(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const number = normalizePhone(raw.number);
  if (!number) return null;
  return {
    number,
    provider: normalizeProvider(raw.provider),
    daily_limit: limitValue(raw.daily_limit),
    monthly_limit: limitValue(raw.monthly_limit),
    daily_used: Math.max(0, Math.trunc(Number(raw.daily_used) || 0)),
    monthly_used: Math.max(0, Math.trunc(Number(raw.monthly_used) || 0)),
    day_key: typeof raw.day_key === 'string' ? raw.day_key : '',
    month_key: typeof raw.month_key === 'string' ? raw.month_key : '',
    updated_at: Number(raw.updated_at) || 0,
  };
}

function sanitizeDeviceState(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const numbers = {};
  if (raw.numbers && typeof raw.numbers === 'object') {
    for (const entry of Object.values(raw.numbers)) {
      const safe = sanitizeNumberState(entry);
      if (safe) numbers[safe.number] = safe;
    }
  }
  return {
    last_heartbeat_at: Number(raw.last_heartbeat_at) || 0,
    numbers: Object.fromEntries(Object.entries(numbers).slice(0, MAX_NUMBERS_PER_DEVICE)),
  };
}

function sanitizePending(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const invoiceNo = normalizeId(raw.invoice_no, 128);
  const payable = normalizeAmountValue(raw.payable_amount);
  if (!invoiceNo || payable === null) return null;
  return {
    invoice_no: invoiceNo,
    payable_amount: payable,
    created_at: Number(raw.created_at) || 0,
    verify_phone: raw.verify_phone === true,
    verify_trx_id: raw.verify_trx_id === true,
    provider: normalizeProvider(raw.provider),
    sender_phone: normalizePhone(raw.sender_phone),
  };
}

function sanitizeSms(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const trxId = normalizeTrxId(raw.trx_id);
  const amount = normalizeAmountValue(raw.amount);
  if (!trxId || amount === null) return null;
  return {
    provider: normalizeProvider(raw.provider),
    sender_phone: normalizePhone(raw.sender_phone),
    amount,
    trx_id: trxId,
    received_at: Number(raw.received_at) || 0,
  };
}

function sanitizeBrandState(raw) {
  const devices = {};
  if (raw?.devices && typeof raw.devices === 'object') {
    for (const [deviceId, device] of Object.entries(raw.devices)) {
      const id = normalizeId(deviceId);
      const safe = sanitizeDeviceState(device);
      if (id && safe) devices[id] = safe;
    }
  }
  const phoneLocks = {};
  if (raw?.phone_locks && typeof raw.phone_locks === 'object') {
    for (const [key, value] of Object.entries(raw.phone_locks)) {
      const expiresAt = Number(value);
      if (typeof key === 'string' && key && Number.isFinite(expiresAt) && expiresAt > 0) phoneLocks[key] = expiresAt;
    }
  }
  return {
    devices: Object.fromEntries(Object.entries(devices).slice(0, MAX_DEVICES_PER_BRAND)),
    pending: Array.isArray(raw?.pending) ? raw.pending.map(sanitizePending).filter(Boolean).slice(-MAX_PENDING_INVOICES) : [],
    sms_buffer: Array.isArray(raw?.sms_buffer) ? raw.sms_buffer.map(sanitizeSms).filter(Boolean).slice(-MAX_SMS_BUFFER) : [],
    used_trx: Array.isArray(raw?.used_trx) ? raw.used_trx.filter((item) => typeof item === 'string').slice(-MAX_USED_TRX) : [],
    phone_locks: phoneLocks,
  };
}

export function sanitizeClientMfsState(raw) {
  const base = createClientMfsState();
  if (!raw || typeof raw !== 'object' || !raw.brands || typeof raw.brands !== 'object') return base;
  const brands = {};
  for (const [brandId, brand] of Object.entries(raw.brands)) {
    const id = normalizeId(brandId);
    if (id) brands[id] = sanitizeBrandState(brand);
  }
  return { brands };
}

function ensureBrand(state, brandId) {
  const current = sanitizeClientMfsState(state);
  const id = normalizeId(brandId);
  if (!id) return { brandId: '', state: current, brand: null };
  const brand = current.brands[id] || sanitizeBrandState(null);
  return { brandId: id, state: current, brand };
}

function withBrand(state, brandId, brand) {
  const current = sanitizeClientMfsState(state);
  return { brands: { ...current.brands, [brandId]: brand } };
}


// ---------- devices + numbers (max 2 devices / brand, max 2 numbers / device) ----------

export function normalizeNumberConfigs(rawNumbers) {
  const out = [];
  const seen = new Set();
  for (const entry of Array.isArray(rawNumbers) ? rawNumbers : []) {
    if (!entry || typeof entry !== 'object') continue;
    const number = normalizePhone(entry.number);
    if (!number || seen.has(number)) continue;
    seen.add(number);
    out.push({
      number,
      provider: normalizeProvider(entry.provider),
      daily_limit: limitValue(entry.daily_limit),
      monthly_limit: limitValue(entry.monthly_limit),
    });
    if (out.length >= MAX_NUMBERS_PER_DEVICE) break;
  }
  return out;
}

export function registerDevice(state, { brandId, deviceId, numbers = [] }, now = Date.now()) {
  const { brandId: brand, state: current, brand: currentBrand } = ensureBrand(state, brandId);
  const device = normalizeId(deviceId);
  if (!brand || !device) return { ok: false, error: 'invalid_device', state: current };
  const configs = normalizeNumberConfigs(numbers);
  const known = Boolean(currentBrand.devices[device]);
  if (!known && Object.keys(currentBrand.devices).length >= MAX_DEVICES_PER_BRAND) {
    return { ok: false, error: 'device_limit_reached', state: current };
  }

  const numberStates = { ...(currentBrand.devices[device]?.numbers || {}) };
  for (const config of configs) {
    const previous = numberStates[config.number] || null;
    numberStates[config.number] = {
      ...(previous || { daily_used: 0, monthly_used: 0, day_key: dayKey(now), month_key: monthKey(now) }),
      ...config,
      updated_at: now,
    };
  }
  if (Object.keys(numberStates).length > MAX_NUMBERS_PER_DEVICE) {
    return { ok: false, error: 'number_limit_reached', state: current };
  }

  const nextBrand = {
    ...currentBrand,
    devices: {
      ...currentBrand.devices,
      [device]: {
        last_heartbeat_at: currentBrand.devices[device]?.last_heartbeat_at || 0,
        numbers: numberStates,
      },
    },
  };
  return { ok: true, error: '', state: withBrand(current, brand, nextBrand), device_id: device, numbers: Object.keys(numberStates).length };
}

export function recordHeartbeat(state, { brandId, deviceId }, now = Date.now()) {
  const { brandId: brand, state: current, brand: currentBrand } = ensureBrand(state, brandId);
  const device = normalizeId(deviceId);
  if (!brand || !device) return { ok: false, error: 'invalid_device', state: current, last_heartbeat_at: 0 };
  if (!currentBrand.devices[device] && Object.keys(currentBrand.devices).length >= MAX_DEVICES_PER_BRAND) {
    return { ok: false, error: 'device_limit_reached', state: current, last_heartbeat_at: 0 };
  }
  const nextBrand = {
    ...currentBrand,
    devices: {
      ...currentBrand.devices,
      [device]: {
        last_heartbeat_at: now,
        numbers: currentBrand.devices[device]?.numbers || {},
      },
    },
  };
  return { ok: true, error: '', state: withBrand(current, brand, nextBrand), last_heartbeat_at: now };
}

// Deactivate / delete one device of a brand. Idempotent: removing an unknown device is a
// successful no-op, so the dashboard and the Android app can retry safely.
export function removeDevice(state, { brandId, deviceId }, now = Date.now()) {
  const { brandId: brand, state: current, brand: currentBrand } = ensureBrand(state, brandId);
  const device = normalizeId(deviceId);
  if (!brand || !device) return { ok: false, error: 'invalid_device', state: current, removed: false };
  if (!currentBrand.devices[device]) return { ok: true, error: '', state: current, removed: false, updated_at: now };
  const devices = { ...currentBrand.devices };
  delete devices[device];
  return {
    ok: true,
    error: '',
    removed: true,
    updated_at: now,
    state: withBrand(current, brand, { ...currentBrand, devices }),
  };
}


function resetNumberCounters(numberState, now) {
  const next = { ...numberState };
  const today = dayKey(now);
  const month = monthKey(now);
  if (next.day_key !== today) {
    next.day_key = today;
    next.daily_used = 0;
  }
  if (next.month_key !== month) {
    next.month_key = month;
    next.monthly_used = 0;
  }
  return next;
}

export function publicBrandStatus(state, { brandId, now = Date.now(), windowMs = MFS_ONLINE_WINDOW_MS } = {}) {
  const { brand } = ensureBrand(state, brandId);
  if (!brand) return { online: false, last_heartbeat_at: 0, devices: [], pending_invoices: 0 };
  const devices = Object.entries(brand.devices).map(([deviceId, device]) => ({
    device_id: deviceId,
    online: isMfsOnline(device.last_heartbeat_at, now, windowMs),
    last_heartbeat_at: device.last_heartbeat_at,
    numbers: Object.values(device.numbers).map((number) => {
      const safe = resetNumberCounters(number, now);
      return {
        number: safe.number,
        provider: safe.provider,
        daily_limit: safe.daily_limit,
        monthly_limit: safe.monthly_limit,
        daily_used: safe.daily_used,
        monthly_used: safe.monthly_used,
      };
    }),
  }));
  const lastHeartbeat = devices.reduce((max, device) => Math.max(max, device.last_heartbeat_at), 0);
  return {
    online: devices.some((device) => device.online),
    last_heartbeat_at: lastHeartbeat,
    devices,
    pending_invoices: brand.pending.length,
  };
}

// ---------- pending invoices ----------

function phoneLockKey({ brandId, provider, senderPhone, payableAmount }) {
  return `${brandId}|${provider}|${senderPhone}|${payableAmount}`;
}

export function addPendingInvoice(state, invoice, now = Date.now()) {
  const { brandId, state: current, brand } = ensureBrand(state, invoice?.brand_id || invoice?.brandId);
  const pending = sanitizePending({
    invoice_no: invoice?.invoice_no,
    payable_amount: invoice?.payable_amount,
    created_at: invoice?.created_at || now,
    verify_phone: invoice?.verify_phone === true,
    verify_trx_id: invoice?.verify_trx_id === true,
    provider: invoice?.provider,
    sender_phone: invoice?.sender_phone,
  });
  if (!brandId || !pending) return { ok: false, error: 'invalid_invoice', state: current, matched: null };

  // verify_phone locks (brand, provider, sender_phone, payable_amount) for 10 minutes so
  // two identical live-verify invoices can never race for the same SMS.
  const locks = { ...brand.phone_locks };
  for (const [key, expiresAt] of Object.entries(locks)) {
    if (expiresAt <= now) delete locks[key];
  }
  if (pending.verify_phone) {
    if (!pending.provider || !pending.sender_phone) {
      return { ok: false, error: 'verify_phone_requires_provider_and_sender', state: current, matched: null };
    }
    const key = phoneLockKey({
      brandId,
      provider: pending.provider,
      senderPhone: pending.sender_phone,
      payableAmount: pending.payable_amount,
    });
    if (Number(locks[key]) > now) {
      return { ok: false, error: 'phone_verify_collision', state: current, matched: null };
    }
    locks[key] = now + PHONE_VERIFY_WINDOW_MS;
  }

  const nextPending = brand.pending.filter((item) => item.invoice_no !== pending.invoice_no);
  nextPending.push(pending);
  const nextBrand = { ...brand, pending: nextPending.slice(-MAX_PENDING_INVOICES), phone_locks: locks };
  const nextState = withBrand(current, brandId, nextBrand);

  // A customer may pay BEFORE the invoice exists: try the buffered SMS right away.
  const matched = matchBufferedSms(nextState, { brandId, invoiceNo: pending.invoice_no, now });
  if (matched) {
    return { ok: true, error: '', state: matched.state, matched: matched.result };
  }
  return { ok: true, error: '', state: nextState, matched: null };
}

function removePending(brand, invoiceNo) {
  return brand.pending.filter((item) => item.invoice_no !== invoiceNo);
}

function matchBufferedSms(state, { brandId, invoiceNo, now }) {
  const { brand } = ensureBrand(state, brandId);
  const invoice = brand?.pending.find((item) => item.invoice_no === invoiceNo);
  if (!invoice || !invoice.verify_trx_id) return null;
  const fresh = brand.sms_buffer.filter((sms) => now - sms.received_at <= TRX_VERIFY_WINDOW_MS);
  const match = fresh
    .filter((sms) => sms.amount >= invoice.payable_amount && !brand.used_trx.includes(sms.trx_id))
    .sort((a, b) => a.received_at - b.received_at)[0];
  if (!match) return null;
  const nextBrand = {
    ...brand,
    pending: removePending(brand, invoiceNo),
    sms_buffer: fresh.filter((sms) => sms.trx_id !== match.trx_id),
    used_trx: [...brand.used_trx, match.trx_id].slice(-MAX_USED_TRX),
  };
  return {
    state: withBrand(state, brandId, nextBrand),
    result: {
      matched: true,
      invoice_no: invoiceNo,
      amount: match.amount,
      trx_id: match.trx_id,
      verify_mode: 'verify_trx_id',
      reason: 'matched',
    },
  };
}


function applyNumberLimit(brand, { deviceId, sms, now }) {
  const devices = { ...brand.devices };
  const ids = deviceId && devices[deviceId] ? [deviceId] : Object.keys(devices);
  for (const id of ids) {
    const device = devices[id];
    const numberState = device?.numbers?.[sms.sender_phone];
    if (!numberState) continue;
    if (numberState.provider && sms.provider && numberState.provider !== sms.provider) continue;
    const safe = resetNumberCounters(numberState, now);
    const withNumber = (value) => ({
      blocked: false,
      reason: '',
      brand: { ...brand, devices: { ...devices, [id]: { ...device, numbers: { ...device.numbers, [sms.sender_phone]: value } } } },
    });
    if (safe.daily_limit > 0 && safe.daily_used >= safe.daily_limit) {
      const blocked = withNumber(safe);
      return { ...blocked, blocked: true, reason: 'daily_limit_exceeded' };
    }
    if (safe.monthly_limit > 0 && safe.monthly_used >= safe.monthly_limit) {
      const blocked = withNumber(safe);
      return { ...blocked, blocked: true, reason: 'monthly_limit_exceeded' };
    }
    return withNumber({
      ...safe,
      daily_used: safe.daily_used + 1,
      monthly_used: safe.monthly_used + 1,
      updated_at: now,
    });
  }
  return { blocked: false, reason: '', brand };
}

function matchedResult(state, brandId, brand, { invoice, sms, verifyMode }) {
  const nextBrand = {
    ...brand,
    pending: removePending(brand, invoice.invoice_no),
    sms_buffer: brand.sms_buffer.filter((item) => item.trx_id !== sms.trx_id),
    used_trx: [...brand.used_trx, sms.trx_id].slice(-MAX_USED_TRX),
  };
  return {
    matched: true,
    reason: 'matched',
    invoice_no: invoice.invoice_no,
    amount: sms.amount,
    trx_id: sms.trx_id,
    verify_mode: verifyMode,
    state: withBrand(state, brandId, nextBrand),
  };
}

// SMS match order:
//   1. verify_phone — (brand_id, provider, sender_phone, amount >= payable) inside 10 minutes
//   2. verify_trx_id — TrxID once + amount >= payable inside 24 hours
//   3. otherwise buffer the SMS for 24 hours (it can match a later invoice)
export function consumeSms(state, { brandId, deviceId, sms }, now = Date.now()) {
  const { brandId: brand, state: current, brand: currentBrand } = ensureBrand(state, brandId);
  if (!brand) return { matched: false, reason: 'invalid_brand', state: current };
  const trxId = normalizeTrxId(sms?.trx_id ?? sms?.trxId);
  const amount = normalizeAmountValue(sms?.amount);
  if (!trxId) return { matched: false, reason: 'invalid_trx_id', state: current };
  if (amount === null) return { matched: false, reason: 'invalid_amount', state: current };

  const parsed = {
    provider: normalizeProvider(sms?.provider),
    sender_phone: normalizePhone(sms?.sender_phone ?? sms?.senderPhone),
    amount,
    trx_id: trxId,
    received_at: now,
  };
  if (currentBrand.used_trx.includes(trxId)) {
    return { matched: false, reason: 'duplicate_trx', state: current };
  }

  const limited = applyNumberLimit(currentBrand, { deviceId: normalizeId(deviceId), sms: parsed, now });
  if (limited.blocked) {
    return { matched: false, reason: limited.reason, state: withBrand(current, brand, limited.brand) };
  }
  const workingBrand = limited.brand;

  const phoneMatch = workingBrand.pending
    .filter((item) => item.verify_phone
      && now - item.created_at <= PHONE_VERIFY_WINDOW_MS
      && item.payable_amount <= parsed.amount
      && item.provider === parsed.provider
      && item.sender_phone === parsed.sender_phone)
    .sort((a, b) => a.created_at - b.created_at)[0];
  if (phoneMatch) {
    return matchedResult(current, brand, workingBrand, { invoice: phoneMatch, sms: parsed, verifyMode: 'verify_phone' });
  }

  const trxMatch = workingBrand.pending
    .filter((item) => item.verify_trx_id
      && now - item.created_at <= TRX_VERIFY_WINDOW_MS
      && item.payable_amount <= parsed.amount)
    .sort((a, b) => a.created_at - b.created_at)[0];
  if (trxMatch) {
    return matchedResult(current, brand, workingBrand, { invoice: trxMatch, sms: parsed, verifyMode: 'verify_trx_id' });
  }

  const buffer = [...workingBrand.sms_buffer, parsed]
    .filter((item) => now - item.received_at <= TRX_VERIFY_WINDOW_MS)
    .slice(-MAX_SMS_BUFFER);
  return {
    matched: false,
    reason: 'no_matching_invoice',
    state: withBrand(current, brand, { ...workingBrand, sms_buffer: buffer }),
  };
}

