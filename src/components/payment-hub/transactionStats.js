// Pure accounting & chart aggregation helpers for invoice-backed Transactions & Analytics.
// Zero React or browser-global dependencies so it stays deterministic and testable.

export const PRODUCT_TYPE_ORDER = ['Physical', 'Digital', 'Course / EdTech', 'Full COD', 'Other'];

const DHAKA_TZ = 'Asia/Dhaka';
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

const dhakaDateFormatter = (() => {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: DHAKA_TZ,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    return null;
  }
})();

export function toDhakaDateKey(value, fallbackDate = null) {
  let date = null;
  if (value instanceof Date) {
    date = value;
  } else if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) date = parsed;
    else if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) {
      return value.slice(0, 10);
    }
  }
  if (!date || Number.isNaN(date.getTime())) {
    return fallbackDate ? toDhakaDateKey(fallbackDate) : '';
  }
  if (dhakaDateFormatter) {
    try {
      const parts = dhakaDateFormatter.formatToParts(date);
      const year = parts.find((p) => p.type === 'year')?.value;
      const month = parts.find((p) => p.type === 'month')?.value;
      const day = parts.find((p) => p.type === 'day')?.value;
      if (year && month && day) return `${year}-${month}-${day}`;
    } catch {
      // fall through to ISO UTC date
    }
  }
  return date.toISOString().slice(0, 10);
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

export function computeTransactionStats(invoices = [], brands = [], now = new Date()) {
  const list = Array.isArray(invoices) ? invoices : [];
  const todayKey = toDhakaDateKey(now);
  const thisMonthKey = todayKey.slice(0, 7);
  const thisYearKey = todayKey.slice(0, 4);
  const currentYear = Number(thisYearKey) || now.getUTCFullYear();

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

  // Build last 7 days series (oldest -> today)
  const dailyMap = new Map();
  const daily = [];
  for (let offset = -6; offset <= 0; offset += 1) {
    const key = shiftDateKey(todayKey, offset);
    const point = emptySeriesPoint(key, shortDateLabel(key));
    dailyMap.set(key, point);
    daily.push(point);
  }

  // Build 12 months series for current Asia/Dhaka year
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
    const dateKey = toDhakaDateKey(inv.created_at);
    const monthKey = dateKey ? dateKey.slice(0, 7) : '';
    const yearKey = dateKey ? dateKey.slice(0, 4) : '';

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
      daily,
      monthly,
      yearly,
    },
  };
}
