// Pure ClientMfsObject state machine (no `cloudflare:workers` import, so it is unit
// testable with plain `node --test`).
//
// One ClientMfsObject per `client_id` (the mother-client Neon profile id). It owns,
// for every brand of that client:
//   - Android forwarder devices (max 2 per brand) and their heartbeats (90s ONLINE)
//   - Personal MFS numbers per device (max 2 per device) with daily/monthly limits
//     that reset automatically when the Asia/Dhaka (UTC+6) date / month changes
//   - pending invoices with either `verify_phone` (10-minute live window) or
//     `verify_trx_id` (24-hour TrxID window)
//   - the 24-hour unmatched SMS buffer used to match payments that arrive BEFORE
//     the invoice was created
//
// The customer path (checkout page, invoice status) never calls Neon; everything
// here is Durable Object storage only.

import {
  acquireQrLock as acquireQrLockInState,
  readQrLock as readQrLockInState,
  releaseQrLock as releaseQrLockInState,
} from '../../shared/banglaQr.js';

export const MFS_ONLINE_WINDOW_MS = 90 * 1000;
export const MAX_DEVICES_PER_BRAND = 2;
export const MAX_NUMBERS_PER_DEVICE = 2;
export const PHONE_VERIFY_WINDOW_MS = 10 * 60 * 1000;
export const TRX_VERIFY_WINDOW_MS = 24 * 60 * 60 * 1000;
export const MAX_PENDING_INVOICES = 200;
export const MAX_SMS_BUFFER = 200;
export const MAX_USED_TRX = 500;
// Brand-wise yearly Personal MFS auto-lock (Bangladesh law: ৳4,00,000 / year for a
// personal MFS account). At ৳3,00,000 the dashboard shows a yellow warning + ONE
// Telegram alert; at ৳4,00,000 ONLY `method_group: 'personal'` is permanently disabled
// (Business Bangla QR + local merchant gateways keep working).
export const PERSONAL_MFS_WARNING_LIMIT = 300000;
export const PERSONAL_MFS_YEARLY_LIMIT = 400000;
export const MAX_COUNTED_PERSONAL_INVOICES = 1000;
// Bangladesh has no DST: Asia/Dhaka is a fixed UTC+6, so the daily/monthly reset is a
// constant offset (no Intl/tz database needed inside a Durable Object).
export const DHAKA_OFFSET_MINUTES = 360;

// Provider limits/counters. Each MFS number tracks BOTH amount and count for the day
// and the month; a number is "full" when any of the four is reached.
export const NUMBER_LIMIT_FIELDS = Object.freeze([
  'daily_amount_limit',
  'daily_count_limit',
  'monthly_amount_limit',
  'monthly_count_limit',
]);
export const NUMBER_USED_FIELDS = Object.freeze([
  'daily_amount_used',
  'daily_count_used',
  'monthly_amount_used',
  'monthly_count_used',
]);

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

// `personal` (7 MFS + Personal Bangla QR) vs `business_qr` (Business Bangla QR only).
// Anything else is '' and is treated as "no yearly bucket".
export const METHOD_GROUPS = Object.freeze(['personal', 'business_qr']);

export function normalizeMethodGroup(value) {
  const key = String(value ?? '').trim().toLowerCase();
  return METHOD_GROUPS.includes(key) ? key : '';
}

export function normalizePhone(value) {
  const digits = String(value ?? '').replace(/\D/g, '');
  return PHONE_RE.test(digits) ? digits : '';
}

export function normalizeId(value, max = 80) {
  const text = String(value ?? '').trim();
  return /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(text) ? text.slice(0, max) : '';
}

// Asia/Dhaka day + month keys. `now` is epoch milliseconds.
export function timezoneDayKey(now = Date.now(), offsetMinutes = DHAKA_OFFSET_MINUTES) {
  return new Date(Number(now) + offsetMinutes * 60 * 1000).toISOString().slice(0, 10);
}

export function timezoneMonthKey(now = Date.now(), offsetMinutes = DHAKA_OFFSET_MINUTES) {
  return new Date(Number(now) + offsetMinutes * 60 * 1000).toISOString().slice(0, 7);
}

export function dayKey(now = Date.now()) {
  return timezoneDayKey(now);
}

export function monthKey(now = Date.now()) {
  return timezoneMonthKey(now);
}

// Asia/Dhaka calendar year (UTC+6) — the reset boundary of `yearly_personal_mfs_total`.
export function yearKey(now = Date.now(), offsetMinutes = DHAKA_OFFSET_MINUTES) {
  return new Date(Number(now) + offsetMinutes * 60 * 1000).toISOString().slice(0, 4);
}

function limitValue(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? Math.trunc(numeric) : 0;
}

function usedValue(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? Math.trunc(numeric) : 0;
}

function amountValue(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? Math.round(numeric * 100) / 100 : 0;
}

// ---------- platform provider limits (`platform:mfs-providers`) ----------

function providerEntry(providers, providerId) {
  const id = normalizeProvider(providerId);
  if (!id || !providers || typeof providers !== 'object') return null;
  const doc = providers.providers && typeof providers.providers === 'object' ? providers.providers : providers;
  const entry = doc[id];
  return entry && typeof entry === 'object' ? entry : null;
}

// Super Admin `platform:mfs-providers` limits are AUTHORITATIVE. Client-submitted or
// legacy per-number stored limits are ignored. 0 means "unlimited".
export function resolveNumberLimits(numberState, providers = null) {
  const entry = providerEntry(providers, numberState?.provider);
  const pick = (key) => limitValue(entry?.[key]);
  return {
    daily_amount_limit: pick('daily_amount_limit'),
    daily_count_limit: pick('daily_count_limit'),
    monthly_amount_limit: pick('monthly_amount_limit'),
    monthly_count_limit: pick('monthly_count_limit'),
  };
}

// A provider switched OFF in the Super Admin panel is hidden from the checkout and can
// never receive a new payment. With no platform document every provider stays enabled.
export function isProviderEnabledFor(providers, providerId) {
  const entry = providerEntry(providers, providerId);
  if (!entry) return true;
  return entry.enabled !== false;
}

export function createClientMfsState() {
  return { brands: {}, qr_locks: {} };
}

function numberStorageKey(numberStates, provider, number) {
  const normProvider = normalizeProvider(provider);
  const normPhone = normalizePhone(number);
  if (!normPhone) return '';
  if (numberStates && typeof numberStates === 'object') {
    for (const [key, entry] of Object.entries(numberStates)) {
      if (!entry || entry.number !== normPhone) continue;
      if (normalizeProvider(entry.provider) === normProvider) return key;
    }
    if (!numberStates[normPhone]) return normPhone;
  }
  return normProvider ? `${normProvider}:${normPhone}` : normPhone;
}

function sanitizeNumberState(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const number = normalizePhone(raw.number);
  if (!number) return null;
  // Client-submitted / stored limit fields are ignored at enforcement time; Super Admin
  // `platform:mfs-providers` is always authoritative. Counters and dedupe keys persist.
  const dailyCountUsed = usedValue(raw.daily_count_used ?? raw.daily_used);
  const monthlyCountUsed = usedValue(raw.monthly_count_used ?? raw.monthly_used);
  return {
    number,
    provider: normalizeProvider(raw.provider),
    slot: Math.min(Math.max(Math.trunc(Number(raw.slot)) || 1, 1), MAX_NUMBERS_PER_DEVICE),
    // Limit fields stay zeroed so clients cannot override Super Admin config.
    daily_amount_limit: 0,
    monthly_amount_limit: 0,
    daily_amount_used: amountValue(raw.daily_amount_used),
    monthly_amount_used: amountValue(raw.monthly_amount_used),
    // Count limits/counters (transactions)
    daily_count_limit: 0,
    monthly_count_limit: 0,
    daily_count_used: dailyCountUsed,
    monthly_count_used: monthlyCountUsed,
    // Legacy mirrors (read by older dashboards + the Android app)
    daily_limit: 0,
    monthly_limit: 0,
    daily_used: dailyCountUsed,
    monthly_used: monthlyCountUsed,
    day_key: typeof raw.day_key === 'string' ? raw.day_key : '',
    month_key: typeof raw.month_key === 'string' ? raw.month_key : '',
    // Compact per-(provider, phone) alert dedupe keys (Asia/Dhaka day / month)
    warn80_day_key: typeof raw.warn80_day_key === 'string' ? raw.warn80_day_key.slice(0, 10) : '',
    warn80_month_key: typeof raw.warn80_month_key === 'string' ? raw.warn80_month_key.slice(0, 7) : '',
    limit100_day_key: typeof raw.limit100_day_key === 'string' ? raw.limit100_day_key.slice(0, 10) : '',
    limit100_month_key: typeof raw.limit100_month_key === 'string' ? raw.limit100_month_key.slice(0, 7) : '',
    updated_at: Number(raw.updated_at) || 0,
  };
}

function sanitizeDeviceState(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const numbers = {};
  if (raw.numbers && typeof raw.numbers === 'object') {
    for (const entry of Object.values(raw.numbers)) {
      const safe = sanitizeNumberState(entry);
      if (!safe) continue;
      const key = numberStorageKey(numbers, safe.provider, safe.number);
      if (key) numbers[key] = safe;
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
    // 'personal' | 'business_qr' — decides the yearly bucket + the permanent-disable rule.
    method_group: normalizeMethodGroup(raw.method_group),
    // When a customer explicitly submits a TrxID, only that exact TrxID may match.
    submitted_trx_id: normalizeTrxId(raw.submitted_trx_id),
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

// ---------- brand-wise yearly Personal MFS ledger ----------
//
// Stored per brand inside this Durable Object (ZERO Neon). `yearly_personal_mfs_total`
// only grows for `method_group: 'personal'` payments; Business Bangla QR and local
// merchant gateways never touch it. The counter rolls over on the Asia/Dhaka new year,
// but `permanently_disabled` survives every rollover (it is a legal lock, not a limit).

function sanitizePersonalMfs(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const counted = Array.isArray(source.counted_invoices)
    ? source.counted_invoices.filter((item) => typeof item === 'string' && item).slice(-MAX_COUNTED_PERSONAL_INVOICES)
    : [];
  return {
    year_key: typeof source.year_key === 'string' ? source.year_key.slice(0, 4) : '',
    yearly_total: amountValue(source.yearly_total),
    warning_alerted_at: Number(source.warning_alerted_at) || 0,
    permanently_disabled: source.permanently_disabled === true,
    disabled_at: typeof source.disabled_at === 'string' ? source.disabled_at.slice(0, 40) : '',
    counted_invoices: counted,
  };
}

// Display view. A new Dhaka year shows 0 without writing storage; the next personal
// payment persists the reset. `permanently_disabled` is never cleared by a year change.
export function personalMfsView(brand, now = Date.now()) {
  const ledger = sanitizePersonalMfs(brand?.personal_mfs);
  const currentYear = yearKey(now);
  const rolledOver = ledger.year_key !== currentYear;
  const total = rolledOver ? 0 : ledger.yearly_total;
  const disabled = ledger.permanently_disabled === true;
  return {
    year_key: currentYear,
    yearly_personal_mfs_total: total,
    yearly_limit: PERSONAL_MFS_YEARLY_LIMIT,
    warning_limit: PERSONAL_MFS_WARNING_LIMIT,
    remaining: Math.max(Math.round((PERSONAL_MFS_YEARLY_LIMIT - total) * 100) / 100, 0),
    warning: !disabled && total >= PERSONAL_MFS_WARNING_LIMIT,
    permanently_disabled: disabled,
    disabled_at: ledger.disabled_at,
    // The personal method group is OFF as soon as the yearly cap is reached.
    personal_disabled: disabled,
  };
}

export function isPersonalMfsDisabled(brand) {
  return brand?.personal_mfs?.permanently_disabled === true;
}

// Adds ONE paid personal invoice to the brand's yearly total. Idempotent by invoice_no,
// so a repeated SMS / webhook can never double count. Returns `warning: true` exactly
// once (the caller sends the single Telegram alert) and `disabled: true` the moment the
// ৳4,00,000 cap is crossed.
export function recordPersonalMfsPayment(state, {
  brandId = '',
  invoiceNo = '',
  amount = 0,
  methodGroup = 'personal',
  now = Date.now(),
} = {}) {
  const { brandId: brand, state: current, brand: currentBrand } = ensureBrand(state, brandId);
  if (!brand) return { ok: false, error: 'invalid_brand', state: current, counted: false };
  const group = normalizeMethodGroup(methodGroup);
  const ledger = sanitizePersonalMfs(currentBrand.personal_mfs);
  const currentYear = yearKey(now);
  const rolledOver = ledger.year_key !== currentYear;
  const base = rolledOver
    ? { ...ledger, year_key: currentYear, yearly_total: 0, warning_alerted_at: 0, counted_invoices: [] }
    : ledger;

  // Only the personal method group counts. business_qr / local gateway -> no-op.
  if (group !== 'personal') {
    return {
      ok: true,
      error: '',
      counted: false,
      state: withBrand(current, brand, { ...currentBrand, personal_mfs: base }),
      personal_mfs: personalMfsView({ ...currentBrand, personal_mfs: base }, now),
      warning: false,
      disabled: base.permanently_disabled === true,
    };
  }

  const invoice = normalizeId(invoiceNo, 128);
  const value = amountValue(amount);
  if (!invoice || value <= 0) return { ok: false, error: 'invalid_payment', state: current, counted: false };
  if (base.counted_invoices.includes(invoice)) {
    return {
      ok: true,
      error: '',
      counted: false,
      state: withBrand(current, brand, { ...currentBrand, personal_mfs: base }),
      personal_mfs: personalMfsView({ ...currentBrand, personal_mfs: base }, now),
      warning: false,
      disabled: base.permanently_disabled === true,
    };
  }

  const total = Math.round((base.yearly_total + value) * 100) / 100;
  const warning = !base.warning_alerted_at && total >= PERSONAL_MFS_WARNING_LIMIT;
  const disabled = base.permanently_disabled === true || total >= PERSONAL_MFS_YEARLY_LIMIT;
  const newlyDisabled = disabled && base.permanently_disabled !== true;
  const nextLedger = {
    ...base,
    yearly_total: total,
    warning_alerted_at: warning ? now : base.warning_alerted_at,
    permanently_disabled: disabled,
    disabled_at: newlyDisabled ? new Date(now).toISOString() : base.disabled_at,
    counted_invoices: [...base.counted_invoices, invoice].slice(-MAX_COUNTED_PERSONAL_INVOICES),
  };
  const nextBrand = { ...currentBrand, personal_mfs: nextLedger };
  return {
    ok: true,
    error: '',
    counted: true,
    state: withBrand(current, brand, nextBrand),
    personal_mfs: personalMfsView(nextBrand, now),
    warning,
    disabled,
    newly_disabled: newlyDisabled,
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
    // Brand-wise yearly Personal MFS ledger (`yearly_personal_mfs_total` etc.).
    personal_mfs: sanitizePersonalMfs(raw?.personal_mfs),
  };
}

export function sanitizeClientMfsState(raw) {
  const base = createClientMfsState();
  if (!raw || typeof raw !== 'object' || !raw.brands || typeof raw.brands !== 'object') {
    return { ...base, qr_locks: sanitizeQrLocks(raw?.qr_locks) };
  }
  const brands = {};
  for (const [brandId, brand] of Object.entries(raw.brands)) {
    const id = normalizeId(brandId);
    if (id) brands[id] = sanitizeBrandState(brand);
  }
  return { brands, qr_locks: sanitizeQrLocks(raw?.qr_locks) };
}

// Before-scan 10-minute locks survive every DO write (the map is small and expired
// entries are dropped on the next acquire).
function sanitizeQrLocks(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, value] of Object.entries(raw)) {
    if (typeof key !== 'string' || !key || !value || typeof value !== 'object') continue;
    const sender = normalizePhone(value.sender_number);
    const type = String(value.qr_type || '');
    if (!sender || !type) continue;
    out[key] = {
      brand_id: normalizeId(value.brand_id),
      qr_type: type,
      sender_number: sender,
      amount: amountValue(value.amount),
      created_at: Number(value.created_at) || 0,
      locked_until: Number(value.locked_until) || 0,
    };
  }
  return out;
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
  return { brands: { ...current.brands, [brandId]: brand }, qr_locks: current.qr_locks };
}


// ---------- devices + numbers (max 2 devices / brand, max 2 numbers / device) ----------

export function normalizeNumberConfigs(rawNumbers) {
  const out = [];
  const seen = new Set();
  for (const entry of Array.isArray(rawNumbers) ? rawNumbers : []) {
    if (!entry || typeof entry !== 'object') continue;
    const number = normalizePhone(entry.number);
    const provider = normalizeProvider(entry.provider);
    const dedupeKey = `${provider}:${number}`;
    if (!number || seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    // Client-submitted daily/monthly limits are stripped/ignored; Super Admin
    // `platform:mfs-providers` is the single authoritative source of truth.
    out.push({
      number,
      provider,
      daily_count_limit: 0,
      monthly_count_limit: 0,
      daily_amount_limit: 0,
      monthly_amount_limit: 0,
      daily_limit: 0,
      monthly_limit: 0,
    });
    if (out.length >= MAX_NUMBERS_PER_DEVICE) break;
  }
  return out;
}

// 1st / 2nd number of the same provider inside ONE brand (across its devices), so the
// auto-failover can switch the checkout to the 2nd number without a DB query.
export function providerNumbers(brand, providerId, now = Date.now()) {
  const provider = normalizeProvider(providerId);
  if (!brand || !provider) return [];
  const rows = [];
  for (const [deviceId, device] of Object.entries(brand.devices || {})) {
    for (const numberState of Object.values(device?.numbers || {})) {
      if (numberState.provider !== provider) continue;
      rows.push({ device_id: deviceId, ...resetNumberCounters(numberState, now) });
    }
  }
  return rows
    .sort((a, b) => (a.slot === b.slot ? String(a.number).localeCompare(String(b.number)) : a.slot - b.slot));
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
    const key = numberStorageKey(numberStates, config.provider, config.number);
    const previous = numberStates[key] || null;
    // Slot 1 / 2 per provider across the brand (the auto-failover order).
    let providerSlots = 0;
    for (const [deviceKey, otherDevice] of Object.entries(currentBrand.devices)) {
      for (const [otherKey, otherState] of Object.entries(otherDevice?.numbers || {})) {
        if (otherState.provider !== config.provider) continue;
        if (deviceKey === device && otherKey === key) continue;
        providerSlots += 1;
      }
    }
    if (!previous) {
      for (const [otherKey, otherState] of Object.entries(numberStates)) {
        if (otherState.provider !== config.provider) continue;
        if (otherKey === key) continue;
        providerSlots += 1;
      }
    }
    numberStates[key] = {
      ...(previous || {
        daily_used: 0,
        monthly_used: 0,
        daily_count_used: 0,
        monthly_count_used: 0,
        daily_amount_used: 0,
        monthly_amount_used: 0,
        day_key: dayKey(now),
        month_key: monthKey(now),
        warn80_day_key: '',
        warn80_month_key: '',
        limit100_day_key: '',
        limit100_month_key: '',
      }),
      ...config,
      slot: previous?.slot || Math.min(providerSlots + 1, MAX_NUMBERS_PER_DEVICE),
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


// Resets the Asia/Dhaka daily + monthly counters (count AND amount) and alert dedupe
// keys when the day/month key rolls.
export function resetNumberCounters(numberState, now = Date.now()) {
  const next = { ...numberState };
  const today = dayKey(now);
  const month = monthKey(now);
  if (next.day_key !== today) {
    next.day_key = today;
    next.daily_used = 0;
    next.daily_count_used = 0;
    next.daily_amount_used = 0;
    next.warn80_day_key = '';
    next.limit100_day_key = '';
  }
  if (next.month_key !== month) {
    next.month_key = month;
    next.monthly_used = 0;
    next.monthly_count_used = 0;
    next.monthly_amount_used = 0;
    next.warn80_month_key = '';
    next.limit100_month_key = '';
  }
  return next;
}

// Which limit (if any) is exhausted for ONE number, using the resolved provider limits.
export function numberLimitStatus(numberState, providers = null, now = Date.now()) {
  const safe = resetNumberCounters(numberState, now);
  const limits = resolveNumberLimits(safe, providers);
  const used = {
    daily_amount_used: amountValue(safe.daily_amount_used),
    daily_count_used: usedValue(safe.daily_count_used),
    monthly_amount_used: amountValue(safe.monthly_amount_used),
    monthly_count_used: usedValue(safe.monthly_count_used),
  };
  const reasons = [];
  if (limits.daily_count_limit > 0 && used.daily_count_used >= limits.daily_count_limit) reasons.push('daily_limit_exceeded');
  if (limits.daily_amount_limit > 0 && used.daily_amount_used >= limits.daily_amount_limit) reasons.push('daily_amount_limit_exceeded');
  if (limits.monthly_count_limit > 0 && used.monthly_count_used >= limits.monthly_count_limit) reasons.push('monthly_limit_exceeded');
  if (limits.monthly_amount_limit > 0 && used.monthly_amount_used >= limits.monthly_amount_limit) reasons.push('monthly_amount_limit_exceeded');
  return {
    number: safe.number,
    provider: safe.provider,
    slot: safe.slot || 1,
    limits,
    used,
    limit_reached: reasons.length > 0,
    reason: reasons[0] || '',
    reasons,
  };
}

// Auto-failover: the 1st number of the provider unless any of its four limits is full,
// then the 2nd number. Both full -> `limit_reached: true` and no number is returned.
export function selectProviderNumber(brand, providerId, { now = Date.now(), providers = null } = {}) {
  const provider = normalizeProvider(providerId);
  if (!provider) {
    return { provider: '', provider_enabled: false, number: '', slot: 0, active_number: '', active_slot: 0, limit_reached: false, reason: 'invalid_provider', numbers: [] };
  }
  const enabled = isProviderEnabledFor(providers, provider);
  // ৳4,00,000 reached -> ONLY the personal method group is permanently off, so no
  // personal number is offered any more (Business Bangla QR keeps working).
  const personalDisabled = isPersonalMfsDisabled(brand);
  const numbers = providerNumbers(brand, provider, now).map((row) => ({
    ...numberLimitStatus(row, providers, now),
    device_id: row.device_id,
  }));
  const active = enabled && !personalDisabled ? numbers.find((row) => !row.limit_reached) || null : null;
  return {
    provider,
    provider_enabled: enabled && !personalDisabled,
    personal_mfs_disabled: personalDisabled,
    number: active?.number || '',
    slot: active?.slot || 0,
    active_number: active?.number || '',
    active_slot: active?.slot || 0,
    limit_reached: enabled && !personalDisabled && numbers.length > 0 && !active,
    reason: personalDisabled
      ? 'personal_mfs_disabled'
      : (!enabled ? 'provider_disabled' : (numbers.length && !active ? 'limit_reached' : '')),
    numbers,
  };
}

export function publicBrandStatus(state, { brandId, now = Date.now(), windowMs = MFS_ONLINE_WINDOW_MS, providers = null } = {}) {
  const { brand } = ensureBrand(state, brandId);
  if (!brand) {
    return { online: false, last_heartbeat_at: 0, devices: [], pending_invoices: 0, providers: [], limit_reached: false };
  }

  // One selection per provider: the 1st number, or the 2nd once a limit is full.
  const providerIds = new Set();
  for (const device of Object.values(brand.devices)) {
    for (const numberState of Object.values(device.numbers || {})) {
      if (numberState.provider) providerIds.add(numberState.provider);
    }
  }
  const selection = {};
  const providerViews = [];
  for (const provider of providerIds) {
    const selected = selectProviderNumber(brand, provider, { now, providers });
    selection[provider] = selected;
    providerViews.push({
      provider,
      provider_enabled: selected.provider_enabled,
      active_number: selected.active_number,
      active_slot: selected.active_slot,
      limit_reached: selected.limit_reached,
      reason: selected.reason,
      total_numbers: selected.numbers.length,
    });
  }

  const devices = Object.entries(brand.devices).map(([deviceId, device]) => ({
    device_id: deviceId,
    online: isMfsOnline(device.last_heartbeat_at, now, windowMs),
    last_heartbeat_at: device.last_heartbeat_at,
    numbers: Object.values(device.numbers).map((numberState) => {
      const status = numberLimitStatus(numberState, providers, now);
      return {
        number: status.number,
        provider: status.provider,
        slot: status.slot,
        provider_enabled: isProviderEnabledFor(providers, status.provider),
        active: selection[status.provider]?.active_number === status.number,
        limit_reached: status.limit_reached,
        limit_reason: status.reason,
        // Amount + count, limit + used — all live from this Durable Object
        daily_amount_limit: status.limits.daily_amount_limit,
        daily_count_limit: status.limits.daily_count_limit,
        monthly_amount_limit: status.limits.monthly_amount_limit,
        monthly_count_limit: status.limits.monthly_count_limit,
        daily_amount_used: status.used.daily_amount_used,
        daily_count_used: status.used.daily_count_used,
        monthly_amount_used: status.used.monthly_amount_used,
        monthly_count_used: status.used.monthly_count_used,
        // Legacy mirrors (older dashboards read these)
        daily_limit: status.limits.daily_count_limit,
        monthly_limit: status.limits.monthly_count_limit,
        daily_used: status.used.daily_count_used,
        monthly_used: status.used.monthly_count_used,
      };
    }),
  }));
  const lastHeartbeat = devices.reduce((max, device) => Math.max(max, device.last_heartbeat_at), 0);
  const enabledProviders = providerViews.filter((entry) => entry.provider_enabled);
  return {
    online: devices.some((device) => device.online),
    last_heartbeat_at: lastHeartbeat,
    devices,
    pending_invoices: brand.pending.length,
    providers: providerViews,
    limit_reached: enabledProviders.length > 0 && enabledProviders.every((entry) => entry.limit_reached),
    // Brand-wise yearly Personal MFS view (`yearly_personal_mfs_total / 400000`).
    personal_mfs: personalMfsView(brand, now),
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
    method_group: invoice?.method_group,
    submitted_trx_id: invoice?.submitted_trx_id,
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
    .filter((sms) => sms.amount >= invoice.payable_amount
      && !brand.used_trx.includes(sms.trx_id)
      && (!invoice.submitted_trx_id || sms.trx_id === invoice.submitted_trx_id))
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


function usagePercent(used, limit) {
  const max = Number(limit) || 0;
  if (max <= 0) return 0;
  return Math.min(Math.round(((Number(used) || 0) / max) * 1000) / 10, 100);
}

// Finds another available number for the SAME provider across ALL devices of the brand.
export function findBackupNumberForProvider(brand, providerId, excludePhone = '', { now = Date.now(), providers = null } = {}) {
  const provider = normalizeProvider(providerId);
  const excluded = normalizePhone(excludePhone);
  if (!brand || !provider || isPersonalMfsDisabled(brand) || !isProviderEnabledFor(providers, provider)) {
    return { hasBackup: false, backupPhone: '' };
  }
  const candidates = providerNumbers(brand, provider, now)
    .filter((row) => row.number !== excluded)
    .map((row) => numberLimitStatus(row, providers, now));
  const available = candidates.find((row) => !row.limit_reached) || null;
  return { hasBackup: Boolean(available), backupPhone: available?.number || '' };
}

function applyNumberLimit(brand, { brandId = '', deviceId, sms, now, providers = null }) {
  const devices = { ...brand.devices };
  const ids = deviceId && devices[deviceId] ? [deviceId] : Object.keys(devices);
  for (const id of ids) {
    const device = devices[id];
    const entries = Object.entries(device?.numbers || {});
    const match = entries.find(([, entry]) => (
      entry?.number === sms.sender_phone
      && (!entry.provider || !sms.provider || entry.provider === sms.provider)
    ));
    if (!match) continue;
    const [entryKey, numberState] = match;
    // A provider switched OFF in Super Admin can never receive a new payment.
    if (!isProviderEnabledFor(providers, numberState.provider)) {
      return { blocked: true, reason: 'provider_disabled', brand, alerts: [] };
    }
    const safe = resetNumberCounters(numberState, now);
    const status = numberLimitStatus(safe, providers, now);
    const withNumber = (value, alerts = []) => ({
      blocked: false,
      reason: '',
      alerts,
      brand: { ...brand, devices: { ...devices, [id]: { ...device, numbers: { ...device.numbers, [entryKey]: value } } } },
    });
    // Any of the four limits (count / amount × day / month) blocks this (provider, phone).
    if (status.limit_reached) {
      const blocked = withNumber(safe, []);
      return { ...blocked, blocked: true, reason: status.reason };
    }
    const dailyCount = status.used.daily_count_used + 1;
    const monthlyCount = status.used.monthly_count_used + 1;
    const updated = {
      ...safe,
      daily_used: dailyCount,
      daily_count_used: dailyCount,
      monthly_used: monthlyCount,
      monthly_count_used: monthlyCount,
      daily_amount_used: Math.round((status.used.daily_amount_used + sms.amount) * 100) / 100,
      monthly_amount_used: Math.round((status.used.monthly_amount_used + sms.amount) * 100) / 100,
      updated_at: now,
    };
    const afterStatus = numberLimitStatus(updated, providers, now);
    const today = dayKey(now);
    const month = monthKey(now);
    const provider = updated.provider || sms.provider;
    const tempBrand = { ...brand, devices: { ...devices, [id]: { ...device, numbers: { ...device.numbers, [entryKey]: updated } } } };
    const backup = findBackupNumberForProvider(tempBrand, provider, updated.number, { now, providers });
    const alerts = [];

    const dailyPct = Math.max(
      usagePercent(afterStatus.used.daily_amount_used, afterStatus.limits.daily_amount_limit),
      usagePercent(afterStatus.used.daily_count_used, afterStatus.limits.daily_count_limit),
    );
    const monthlyPct = Math.max(
      usagePercent(afterStatus.used.monthly_amount_used, afterStatus.limits.monthly_amount_limit),
      usagePercent(afterStatus.used.monthly_count_used, afterStatus.limits.monthly_count_limit),
    );

    if (afterStatus.limit_reached) {
      const dailyFull = afterStatus.reasons.some((r) => r.startsWith('daily_'));
      const monthlyFull = afterStatus.reasons.some((r) => r.startsWith('monthly_'));
      const needDailyAlert = dailyFull && updated.limit100_day_key !== today;
      const needMonthlyAlert = monthlyFull && updated.limit100_month_key !== month;
      if (dailyFull) updated.limit100_day_key = today;
      if (monthlyFull) updated.limit100_month_key = month;
      if (needDailyAlert || needMonthlyAlert) {
        alerts.push({
          threshold: 100,
          period: needMonthlyAlert && !needDailyAlert ? 'monthly' : 'daily',
          provider,
          phone: updated.number,
          brandId,
          maxPercent: 100,
          hasBackup: backup.hasBackup,
          backupPhone: backup.backupPhone,
          reason: afterStatus.reason,
        });
      }
    } else {
      if (dailyPct >= 80 && dailyPct < 100 && updated.warn80_day_key !== today) {
        updated.warn80_day_key = today;
        alerts.push({
          threshold: 80,
          period: 'daily',
          provider,
          phone: updated.number,
          brandId,
          maxPercent: dailyPct,
          hasBackup: backup.hasBackup,
          backupPhone: backup.backupPhone,
          reason: 'daily_warning_80',
        });
      }
      if (monthlyPct >= 80 && monthlyPct < 100 && updated.warn80_month_key !== month) {
        updated.warn80_month_key = month;
        alerts.push({
          threshold: 80,
          period: 'monthly',
          provider,
          phone: updated.number,
          brandId,
          maxPercent: monthlyPct,
          hasBackup: backup.hasBackup,
          backupPhone: backup.backupPhone,
          reason: 'monthly_warning_80',
        });
      }
    }

    return withNumber(updated, alerts);
  }
  return { blocked: false, reason: '', brand, alerts: [] };
}

function matchedResult(state, brandId, brand, { invoice, sms, verifyMode, alerts = [] }) {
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
    alerts,
    state: withBrand(state, brandId, nextBrand),
  };
}

// SMS match order:
//   1. verify_phone — (brand_id, provider, sender_phone, amount >= payable) inside 10 minutes
//   2. verify_trx_id — TrxID once + amount >= payable inside 24 hours
//   3. otherwise buffer the SMS for 24 hours (it can match a later invoice)
export function consumeSms(state, { brandId, deviceId, sms, providers = null }, now = Date.now()) {
  const { brandId: brand, state: current, brand: currentBrand } = ensureBrand(state, brandId);
  if (!brand) return { matched: false, reason: 'invalid_brand', state: current, alerts: [] };
  const trxId = normalizeTrxId(sms?.trx_id ?? sms?.trxId);
  const amount = normalizeAmountValue(sms?.amount);
  if (!trxId) return { matched: false, reason: 'invalid_trx_id', state: current, alerts: [] };
  if (amount === null) return { matched: false, reason: 'invalid_amount', state: current, alerts: [] };

  const parsed = {
    provider: normalizeProvider(sms?.provider),
    sender_phone: normalizePhone(sms?.sender_phone ?? sms?.senderPhone),
    amount,
    trx_id: trxId,
    received_at: now,
  };
  if (currentBrand.used_trx.includes(trxId)) {
    return { matched: false, reason: 'duplicate_trx', state: current, alerts: [] };
  }

  const limited = applyNumberLimit(currentBrand, { brandId: brand, deviceId: normalizeId(deviceId), sms: parsed, now, providers });
  if (limited.blocked) {
    return { matched: false, reason: limited.reason, state: withBrand(current, brand, limited.brand), alerts: [] };
  }
  const workingBrand = limited.brand;
  const alerts = limited.alerts || [];
  // ৳4,00,000 reached -> only `method_group: 'personal'` is permanently disabled. A
  // business_qr invoice (Unlimited) can still be matched by the same SMS forwarder.
  const personalDisabled = isPersonalMfsDisabled(workingBrand);
  const groupAllowed = (item) => !personalDisabled || normalizeMethodGroup(item.method_group) !== 'personal';

  const phoneMatch = workingBrand.pending
    .filter((item) => item.verify_phone
      && groupAllowed(item)
      && now - item.created_at <= PHONE_VERIFY_WINDOW_MS
      && item.payable_amount <= parsed.amount
      && item.provider === parsed.provider
      && item.sender_phone === parsed.sender_phone)
    .sort((a, b) => a.created_at - b.created_at)[0];
  if (phoneMatch) {
    return matchedResult(current, brand, workingBrand, { invoice: phoneMatch, sms: parsed, verifyMode: 'verify_phone', alerts });
  }

  const trxMatch = workingBrand.pending
    .filter((item) => item.verify_trx_id
      && groupAllowed(item)
      && now - item.created_at <= TRX_VERIFY_WINDOW_MS
      && item.payable_amount <= parsed.amount
      && (!item.submitted_trx_id || item.submitted_trx_id === parsed.trx_id))
    .sort((a, b) => a.created_at - b.created_at)[0];
  if (trxMatch) {
    return matchedResult(current, brand, workingBrand, { invoice: trxMatch, sms: parsed, verifyMode: 'verify_trx_id', alerts });
  }

  const buffer = [...workingBrand.sms_buffer, parsed]
    .filter((item) => now - item.received_at <= TRX_VERIFY_WINDOW_MS)
    .slice(-MAX_SMS_BUFFER);
  return {
    matched: false,
    reason: 'no_matching_invoice',
    alerts,
    state: withBrand(current, brand, { ...workingBrand, sms_buffer: buffer }),
  };
}

// Fail-closed customer TrxID submission.
// Only matches an authentic, unused SMS inside the 24-hour buffer whose exact trx_id
// equals the submitted TrxID and whose amount >= payable_amount. Rejects empty,
// malformed, reused, missing, or underpaid TrxIDs without ever settling the invoice.
export function submitTrxId(state, {
  brandId = '',
  invoiceNo = '',
  trxId = '',
  payableAmount = null,
  methodGroup = 'personal',
  now = Date.now(),
} = {}) {
  const { brandId: brand, state: current, brand: currentBrand } = ensureBrand(state, brandId);
  const invNo = normalizeId(invoiceNo, 128);
  const normalizedTrx = normalizeTrxId(trxId);
  if (!brand || !invNo) return { ok: false, matched: false, error: 'invalid_invoice', state: current };
  if (!normalizedTrx) return { ok: false, matched: false, error: 'invalid_trx_id', state: current };
  if (currentBrand.used_trx.includes(normalizedTrx)) {
    return { ok: false, matched: false, error: 'duplicate_trx', state: current };
  }

  const existingPending = currentBrand.pending.find((item) => item.invoice_no === invNo) || null;
  const requiredAmount = payableAmount !== null && payableAmount !== undefined
    ? normalizeAmountValue(payableAmount)
    : (existingPending ? existingPending.payable_amount : null);
  if (requiredAmount === null) {
    return { ok: false, matched: false, error: 'invalid_amount', state: current };
  }
  const group = normalizeMethodGroup(existingPending?.method_group || methodGroup);
  if (isPersonalMfsDisabled(currentBrand) && group === 'personal') {
    return { ok: false, matched: false, error: 'personal_mfs_disabled', state: current };
  }

  const fresh = currentBrand.sms_buffer.filter((sms) => now - sms.received_at <= TRX_VERIFY_WINDOW_MS);
  const exact = fresh.find((sms) => sms.trx_id === normalizedTrx) || null;
  if (!exact) {
    // Bind the pending invoice to this exact TrxID so a later unrelated SMS can never match it.
    if (existingPending) {
      const nextPending = currentBrand.pending.map((item) => (
        item.invoice_no === invNo
          ? { ...item, verify_trx_id: true, submitted_trx_id: normalizedTrx }
          : item
      ));
      return {
        ok: false,
        matched: false,
        error: 'trx_not_found',
        state: withBrand(current, brand, { ...currentBrand, pending: nextPending, sms_buffer: fresh }),
      };
    }
    return { ok: false, matched: false, error: 'trx_not_found', state: current };
  }
  if (exact.amount < requiredAmount) {
    return { ok: false, matched: false, error: 'amount_mismatch', state: current };
  }

  const nextBrand = {
    ...currentBrand,
    pending: removePending(currentBrand, invNo),
    sms_buffer: fresh.filter((sms) => sms.trx_id !== normalizedTrx),
    used_trx: [...currentBrand.used_trx, normalizedTrx].slice(-MAX_USED_TRX),
  };
  return {
    ok: true,
    matched: true,
    reason: 'matched',
    invoice_no: invNo,
    amount: exact.amount,
    trx_id: exact.trx_id,
    sender_phone: exact.sender_phone || '',
    verify_mode: 'verify_trx_id',
    state: withBrand(current, brand, nextBrand),
  };
}

// ---------- Bangla QR: before-scan 10-minute sender-number lock ----------
//
// `(brand_id, qr_type, sender_number)` is locked for 10 minutes. The QR payment
// screen only shows the client's `enabled: true` MFS logos (see publicBanglaQrConfig).
// The lock is a pure state change so `node --test` can drive it without a DO.

export function acquireQrLock(state, {
  brandId = '',
  qrType = '',
  senderNumber = '',
  amount = 0,
  now = Date.now(),
} = {}) {
  const current = sanitizeClientMfsState(state);
  return acquireQrLockInState(current, { brandId, qrType, senderNumber, amount, now });
}

export function readQrLock(state, { brandId = '', qrType = '', senderNumber = '', now = Date.now() } = {}) {
  const current = sanitizeClientMfsState(state);
  return readQrLockInState(current, { brandId, qrType, senderNumber }, now);
}

export function releaseQrLock(state, { brandId = '', qrType = '', senderNumber = '' } = {}) {
  const current = sanitizeClientMfsState(state);
  return releaseQrLockInState(current, { brandId, qrType, senderNumber });
}

