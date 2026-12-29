// Shared helpers for the single Dashboard `brands` state and every brand <select>
// dropdown across My Section, My Site, and Payment Hub.
// Pure ES module (zero React / browser-global requirements) so it is unit-testable
// with plain `node --test`.

export function getBrandsCacheKey(userEmail) {
  const safe = String(userEmail || '').trim().toLowerCase();
  return safe ? `sa_brands_cache_v1:${safe}` : '';
}

export function readBrandsCache(userEmail, storage) {
  const store = storage || (typeof window !== 'undefined' ? window.localStorage : null);
  const key = getBrandsCacheKey(userEmail);
  if (!store || !key) return [];
  try {
    const raw = store.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function writeBrandsCache(userEmail, brands, storage) {
  const store = storage || (typeof window !== 'undefined' ? window.localStorage : null);
  const key = getBrandsCacheKey(userEmail);
  if (!store || !key) return;
  try {
    store.setItem(key, JSON.stringify(Array.isArray(brands) ? brands : []));
  } catch {
    // Ignore storage quota errors
  }
}

export function isBrandProcessing(brand) {
  return Boolean(brand) && brand.status === 'processing';
}

export function isBrandFailed(brand) {
  return Boolean(brand) && brand.status === 'failed';
}

export function isBrandSelectable(brand) {
  return Boolean(brand && brand.id && brand.status !== 'processing' && brand.status !== 'failed');
}

export function hasProcessingBrands(brands) {
  return Array.isArray(brands) && brands.some(isBrandProcessing);
}

export function brandOptionKey(brand, index = 0) {
  if (!brand) return `brand-${index}`;
  return String(brand.id || brand.request_id || brand.name || `brand-${index}`);
}

export function brandOptionValue(brand) {
  if (!brand || !brand.id) return '';
  return String(brand.id);
}

export function brandOptionLabel(brand) {
  const name = String(brand?.name || 'Unnamed Brand').trim();
  if (isBrandProcessing(brand)) return `${name} (Creating…)`;
  if (isBrandFailed(brand)) return `${name} (Failed)`;
  return name;
}

// Auto-syncs a selected brand id: keeps the current id if it matches a ready brand,
// otherwise falls back to the first ready (completed, real UUID) brand id.
export function pickReadyBrandId(brands, currentId = '') {
  const list = Array.isArray(brands) ? brands : [];
  const wanted = String(currentId || '');
  if (wanted && list.some((brand) => isBrandSelectable(brand) && String(brand.id) === wanted)) {
    return wanted;
  }
  const firstReady = list.find(isBrandSelectable);
  return firstReady ? String(firstReady.id) : '';
}

function brandIdentityKeys(brand) {
  const keys = [];
  if (brand?.request_id) keys.push(`req:${String(brand.request_id)}`);
  if (brand?.id) keys.push(`id:${String(brand.id)}`);
  if (brand?.name) keys.push(`name:${String(brand.name).trim().toLowerCase()}`);
  return keys;
}

// Detects transitions from `processing` -> `completed` (with real id) or `failed`
// between consecutive polls so the UI can show the green success banner or red error alert.
export function detectBrandTransitions(previousBrands = [], nextBrands = []) {
  const prevList = Array.isArray(previousBrands) ? previousBrands : [];
  const nextList = Array.isArray(nextBrands) ? nextBrands : [];
  const events = [];

  for (const next of nextList) {
    if (!next || next.status === 'processing') continue;
    const keys = brandIdentityKeys(next);
    const prev = prevList.find((item) => {
      if (!item || item.status !== 'processing') return false;
      const itemKeys = brandIdentityKeys(item);
      return keys.some((key) => itemKeys.includes(key));
    });
    if (!prev) continue;
    if (next.status === 'completed' && next.id) {
      events.push({
        type: 'completed',
        brand: next,
        message: 'Brand created successfully!',
      });
    } else if (next.status === 'failed') {
      events.push({
        type: 'failed',
        brand: next,
        message: String(next.error || `Could not create "${next.name || 'your brand'}". Please try again.`),
      });
    }
  }
  return events;
}
