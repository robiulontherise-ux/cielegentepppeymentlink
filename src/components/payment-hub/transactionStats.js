// Pure accounting & chart aggregation helpers for invoice-backed Transactions & Analytics.
// Converts stored UTC timestamps to the user's browser local timezone (fallback Asia/Dhaka).
// Zero React or browser-global dependencies so it stays deterministic and testable.

export const PRODUCT_TYPE_ORDER = ['Physical', 'Digital', 'Course / EdTech', 'Full COD', 'Other'];

export const DEFAULT_TIME_ZONE = 'Asia/Dhaka';
const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const COMPLETED_STATUSES = new Set(['paid', 'completed', 'complete', 'success', 'succeeded']);
const FAILED_STATUSES = new Set([
  'failed',
  'cancelled',
  'canceled',
  'expired',
  'cut invoice',
  'cut_invoice',
  'refunded',
  'rejected',
]);

export const getLocalTimeZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_TIME_ZONE;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
};

const formatterCache = new Map();

function getPartsFormatter(timeZone) {
  const safeZone = typeof timeZone === 'string' && timeZone.trim() ? timeZone.trim() : DEFAULT_TIME_ZONE;
  if (formatterCache.has(safeZone)) return formatterCache.get(safeZone);
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: safeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hour12: false,
    });
    formatterCache.set(safeZone, formatter);
    return formatter;
  } catch {
    if (safeZone !== DEFAULT_TIME_ZONE) return getPartsFormatter(DEFAULT_TIME_ZONE);
    return null;
  }
}

export function parseUtcTimestamp(value) {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  // Date-only value -> treat as UTC midnight.
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const d = new Date(`${trimmed}T00:00:00Z`);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  // Naive SQL/ISO timestamp without timezone designator (e.g. "2026-12-29 18:30:00"
  // or "2026-12-29T18:30:00.123") -> assume UTC by appending "Z".
  let normalized = trimmed;
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(trimmed)) {
    normalized = `${trimmed.replace(' ', 'T')}Z`;
  }
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function getDatePartsInTimeZone(value, timeZone = getLocalTimeZone()) {
  const date = parseUtcTimestamp(value);
  if (!date) return null;
  const formatter = getPartsFormatter(timeZone);
  if (formatter) {
    try {
      const parts = formatter.formatToParts(date);
      const year = parts.find((p) => p.type === 'year')?.value || '';
      const month = parts.find((p) => p.type === 'month')?.value || '';
      const day = parts.find((p) => p.type === 'day')?.value || '';
      const rawHour = parts.find((p) => p.type === 'hour')?.value || '0';
      const hour = Number(rawHour) === 24 ? 0 : (Number(rawHour) || 0);
      if (year && month && day) {
        return {
          dateKey: `${year}-${month}-${day}`,
          monthKey: `${year}-${month}`,
          yearKey: year,
          hour: Math.max(0, Math.min(23, hour)),
        };
      }
    } catch {
      // fall through to UTC ISO parts
    }
  }
  const iso = date.toISOString();
  return {
    dateKey: iso.slice(0, 10),
    monthKey: iso.slice(0, 7),
    yearKey: iso.slice(0, 4),
    hour: date.getUTCHours(),
  };
}

export function toLocalDateKey(value, timeZone = getLocalTimeZone()) {
  return getDatePartsInTimeZone(value, timeZone)?.dateKey || '';
}

export function toDhakaDateKey(value, fallbackDate = null) {
  return toLocalDateKey(value, DEFAULT_TIME_ZONE) || (fallbackDate ? toLocalDateKey(fallbackDate, DEFAULT_TIME_ZONE) : '');
}

export function createDefaultPeriodFilter(timeZone = getLocalTimeZone(), now = new Date()) {
  const parts = getDatePartsInTimeZone(now, timeZone) || getDatePartsInTimeZone(new Date(), DEFAULT_TIME_ZONE);
  return {
    mode: 'month',
    date: parts.dateKey,
    month: parts.monthKey,
    year: parts.yearKey,
    fromDate: parts.dateKey,
    toDate: parts.dateKey,
  };
}

export function filterInvoicesByPeriod(invoices = [], filter = null, timeZone = getLocalTimeZone()) {
  const list = Array.isArray(invoices) ? invoices : [];
  if (!filter || !filter.mode || filter.mode === 'all') return list;

  const mode = String(filter.mode);
  const targetDate = String(filter.date || '').trim();
  const targetMonth = String(filter.month || '').trim();
  const targetYear = String(filter.year || '').trim();
  let fromDate = String(filter.fromDate || '').trim();
  let toDate = String(filter.toDate || '').trim();
  if (mode === 'range' && fromDate && toDate && fromDate > toDate) {
    const swap = fromDate;
    fromDate = toDate;
    toDate = swap;
  }

  return list.filter((inv) => {
    if (!inv || typeof inv !== 'object') return false;
    const parts = getDatePartsInTimeZone(inv.created_at, timeZone);
    if (!parts) return false;
    if (mode === 'day') return Boolean(targetDate) && parts.dateKey === targetDate;
    if (mode === 'month') return Boolean(targetMonth) && parts.monthKey === targetMonth;
    if (mode === 'year') return Boolean(targetYear) && parts.yearKey === targetYear;
    if (mode === 'range') {
      if (fromDate && parts.dateKey < fromDate) return false;
      if (toDate && parts.dateKey > toDate) return false;
      return true;
    }
    return true;
  });
}

export function getAvailableYears(invoices = [], timeZone = getLocalTimeZone(), now = new Date()) {
  const currentYear = getDatePartsInTimeZone(now, timeZone)?.yearKey || String(now.getUTCFullYear());
  const years = new Set([currentYear]);
  for (const inv of Array.isArray(invoices) ? invoices : []) {
    const y = getDatePartsInTimeZone(inv?.created_at, timeZone)?.yearKey;
    if (y && /^\d{4}$/.test(y)) years.add(y);
  }
  return Array.from(years).sort((a, b) => b.localeCompare(a));
}

export function formatInvoiceDateTime(value, timeZone = getLocalTimeZone()) {
  const date = parseUtcTimestamp(value);
  if (!date) return '—';
  try {
    return date.toLocaleString('en-US', {
      timeZone,
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return date.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  }
}

export function normalizeStatus(rawStatus) {
  const value = String(rawStatus || '').trim().toLowerCase();
  if (COMPLETED_STATUSES.has(value)) return 'completed';
  if (FAILED_STATUSES.has(value)) return 'failed';
  return 'pending';
}

export function getInvoiceAmount(inv) {
  const amount = Number(inv?.amount);
  const total = Number(inv?.total_amount);
  if (Number.isFinite(amount) && amount > 0) return amount;
  if (Number.isFinite(total) && total > 0) return total;
  if (Number.isFinite(amount) && amount >= 0) return amount;
  if (Number.isFinite(total) && total >= 0) return total;
  return 0;
}

export function classifyProductType(inv) {
  const rawType = String(inv?.product_type || '').trim().toLowerCase();
  if (inv?.is_full_cod === true || rawType.includes('full_cod') || rawType.includes('full cod')) {
    return 'Full COD';
  }
  if (
    rawType.includes('course')
    || rawType.includes('edtech')
    || rawType.includes('lms')
    || rawType.includes('class')
    || rawType.includes('bundle')
  ) {
    return 'Course / EdTech';
  }
  if (rawType.includes('physical') || rawType.includes('advance_cod') || rawType.includes('cod')) {
    return 'Physical';
  }
  if (
    rawType.includes('digital')
    || rawType.includes('ebook')
    || rawType.includes('software')
    || rawType.includes('file')
    || rawType.includes('link')
  ) {
    return 'Digital';
  }
  return 'Other';
}

export function formatBdt(value) {
  const num = Number(value) || 0;
  const hasDecimals = Math.abs(num % 1) > 0.001;
  return `৳ ${num.toLocaleString('en-US', hasDecimals ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 0 })}`;
}

export function resolveInvoiceBrandName(inv, brands = []) {
  const explicit = String(inv?.brand?.name || inv?.brand_name || '').trim();
  if (explicit) return explicit;
  const brandId = String(inv?.brand_id || '').trim();
  if (brandId && Array.isArray(brands)) {
    const match = brands.find((b) => String(b?.id || '') === brandId);
    if (match?.name) return String(match.name).trim();
  }
  return 'Unknown Brand';
}

export function resolveInvoiceProductName(inv) {
  const name = String(inv?.product_name || '').trim();
  if (!name || name.toUpperCase() === 'N/A') return 'Unspecified Product';
  return name;
}

function emptyBucket() {
  return {
    count: 0,
    amount: 0,
    completed: { count: 0, amount: 0 },
    pending: { count: 0, amount: 0 },
    failed: { count: 0, amount: 0 },
  };
}

function addToBucket(bucket, status, amount) {
  bucket.count += 1;
  bucket.amount += amount;
  bucket[status].count += 1;
  bucket[status].amount += amount;
}

function emptySeriesPoint(key, label) {
  return {
    key,
    label,
    count: 0,
    amount: 0,
    completedCount: 0,
    completedAmount: 0,
    pendingCount: 0,
    pendingAmount: 0,
    failedCount: 0,
    failedAmount: 0,
  };
}

function addToSeriesPoint(point, status, amount) {
  point.count += 1;
  point.amount += amount;
  if (status === 'completed') {
    point.completedCount += 1;
    point.completedAmount += amount;
  } else if (status === 'failed') {
    point.failedCount += 1;
    point.failedAmount += amount;
  } else {
    point.pendingCount += 1;
    point.pendingAmount += amount;
  }
}

function shiftDateKey(dateKey, deltaDays) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function shortDateLabel(dateKey) {
  const [, m, d] = dateKey.split('-').map(Number);
  const monthName = MONTH_LABELS[(m || 1) - 1] || '';
  return `${monthName} ${d || ''}`.trim();
}

export function computeTransactionStats(invoices = [], brandsOrTimeZone = [], maybeTimeZone = null, now = new Date()) {
  const list = Array.isArray(invoices) ? invoices : [];
  const brands = Array.isArray(brandsOrTimeZone) ? brandsOrTimeZone : [];
  const timeZone = typeof brandsOrTimeZone === 'string'
    ? brandsOrTimeZone
    : (typeof maybeTimeZone === 'string' ? maybeTimeZone : getLocalTimeZone());
  const refNow = maybeTimeZone instanceof Date ? maybeTimeZone : now;

  const nowParts = getDatePartsInTimeZone(refNow, timeZone) || getDatePartsInTimeZone(new Date(), DEFAULT_TIME_ZONE);
  const todayKey = nowParts.dateKey;
  const thisMonthKey = nowParts.monthKey;
  const thisYearKey = nowParts.yearKey;
  const currentYear = Number(thisYearKey) || refNow.getUTCFullYear();

  const statusTotals = emptyBucket();
  const today = emptyBucket();
  const thisMonth = emptyBucket();
  const thisYear = emptyBucket();

  const brandMap = new Map();
  const productMap = new Map();
  const productTypeMap = new Map();
  for (const type of PRODUCT_TYPE_ORDER) {
    productTypeMap.set(type, {
      productType: type,
      count: 0,
      amount: 0,
      pendingCount: 0,
      pendingAmount: 0,
      completedCount: 0,
      completedAmount: 0,
      failedCount: 0,
      failedAmount: 0,
    });
  }

  // 24-hour local-time buckets (00-23)
  const hourly = [];
  for (let h = 0; h < 24; h += 1) {
    const label = `${String(h).padStart(2, '0')}`;
    hourly.push(emptySeriesPoint(label, `${label}:00`));
  }

  // Last 7 days series in local timezone (oldest -> today)
  const dailyMap = new Map();
  const daily = [];
  for (let offset = -6; offset <= 0; offset += 1) {
    const key = shiftDateKey(todayKey, offset);
    const point = emptySeriesPoint(key, shortDateLabel(key));
    dailyMap.set(key, point);
    daily.push(point);
  }

  // 12 months series for current local year
  const monthlyMap = new Map();
  const monthly = [];
  for (let m = 0; m < 12; m += 1) {
    const key = `${thisYearKey}-${String(m + 1).padStart(2, '0')}`;
    const point = emptySeriesPoint(key, MONTH_LABELS[m]);
    monthlyMap.set(key, point);
    monthly.push(point);
  }

  // Yearly buckets (seed with last 3 years up to current year)
  const yearlyMap = new Map();
  for (let y = currentYear - 2; y <= currentYear; y += 1) {
    const key = String(y);
    yearlyMap.set(key, emptySeriesPoint(key, key));
  }

  for (const inv of list) {
    if (!inv || typeof inv !== 'object') continue;
    const status = normalizeStatus(inv.status);
    const amount = getInvoiceAmount(inv);
    const parts = getDatePartsInTimeZone(inv.created_at, timeZone);
    const dateKey = parts?.dateKey || '';
    const monthKey = parts?.monthKey || '';
    const yearKey = parts?.yearKey || '';

    addToBucket(statusTotals, status, amount);

    if (dateKey && dateKey === todayKey) addToBucket(today, status, amount);
    if (monthKey && monthKey === thisMonthKey) addToBucket(thisMonth, status, amount);
    if (yearKey && yearKey === thisYearKey) addToBucket(thisYear, status, amount);

    // Per brand
    const brandId = String(inv.brand_id || 'unknown').trim() || 'unknown';
    const brandName = resolveInvoiceBrandName(inv, brands);
    if (!brandMap.has(brandId)) {
      brandMap.set(brandId, {
        brandId,
        brandName,
        totalCount: 0,
        totalAmount: 0,
        pendingCount: 0,
        pendingAmount: 0,
        completedCount: 0,
        completedAmount: 0,
        failedCount: 0,
        failedAmount: 0,
      });
    }
    const brandEntry = brandMap.get(brandId);
    brandEntry.totalCount += 1;
    brandEntry.totalAmount += amount;
    brandEntry[`${status}Count`] += 1;
    brandEntry[`${status}Amount`] += amount;

    // Per product
    const productName = resolveInvoiceProductName(inv);
    const productType = classifyProductType(inv);
    const productKey = `${productName.toLowerCase()}::${productType}`;
    if (!productMap.has(productKey)) {
      productMap.set(productKey, {
        key: productKey,
        productName,
        productType,
        totalCount: 0,
        totalAmount: 0,
        pendingCount: 0,
        pendingAmount: 0,
        completedCount: 0,
        completedAmount: 0,
        failedCount: 0,
        failedAmount: 0,
      });
    }
    const productEntry = productMap.get(productKey);
    productEntry.totalCount += 1;
    productEntry.totalAmount += amount;
    productEntry[`${status}Count`] += 1;
    productEntry[`${status}Amount`] += amount;

    // Per product type
    const typeEntry = productTypeMap.get(productType) || productTypeMap.get('Other');
    typeEntry.count += 1;
    typeEntry.amount += amount;
    typeEntry[`${status}Count`] += 1;
    typeEntry[`${status}Amount`] += amount;

    // Series buckets
    if (parts) {
      addToSeriesPoint(hourly[parts.hour], status, amount);
    }
    if (dateKey && dailyMap.has(dateKey)) {
      addToSeriesPoint(dailyMap.get(dateKey), status, amount);
    }
    if (monthKey && monthlyMap.has(monthKey)) {
      addToSeriesPoint(monthlyMap.get(monthKey), status, amount);
    }
    if (yearKey && /^\d{4}$/.test(yearKey)) {
      if (!yearlyMap.has(yearKey)) {
        yearlyMap.set(yearKey, emptySeriesPoint(yearKey, yearKey));
      }
      addToSeriesPoint(yearlyMap.get(yearKey), status, amount);
    }
  }

  const byBrand = Array.from(brandMap.values()).sort(
    (a, b) => b.totalAmount - a.totalAmount || b.totalCount - a.totalCount,
  );
  const byProduct = Array.from(productMap.values()).sort(
    (a, b) => b.totalAmount - a.totalAmount || b.totalCount - a.totalCount,
  );
  const byProductType = PRODUCT_TYPE_ORDER.map((type) => productTypeMap.get(type));
  const yearly = Array.from(yearlyMap.values()).sort((a, b) => a.key.localeCompare(b.key));

  return {
    timeZone,
    totalCount: statusTotals.count,
    totalAmount: statusTotals.amount,
    completed: statusTotals.completed,
    pending: statusTotals.pending,
    failed: statusTotals.failed,
    today,
    thisMonth,
    thisYear,
    byBrand,
    byProduct,
    byProductType,
    series: {
      hourly,
      daily,
      monthly,
      yearly,
    },
  };
}
