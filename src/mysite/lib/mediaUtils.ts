// Shared helpers for EdTech/E-commerce site kind resolution and safe promo video formatting.

const EDTECH_SITE_TYPE_ALIASES = new Set(['edtech', 'digital', 'course', 'courses', 'lms']);

/**
 * Resolves whether a site is 'edtech' or 'ecommerce'.
 * Checks the authoritative provisioned No-Code site type first (when present),
 * then falls back to siteSettings.site_type (recognizing both 'edtech' and 'digital').
 */
export function resolveSiteKind(
  settingsSiteType?: string | null,
  provisionedSiteType?: string | null,
): 'ecommerce' | 'edtech' {
  const prov = String(provisionedSiteType || '').trim().toLowerCase();
  if (EDTECH_SITE_TYPE_ALIASES.has(prov)) return 'edtech';
  const stored = String(settingsSiteType || '').trim().toLowerCase();
  if (EDTECH_SITE_TYPE_ALIASES.has(stored)) return 'edtech';
  if (prov === 'ecommerce') return 'ecommerce';
  return 'ecommerce';
}

/** Clamps a promo video corner roundness value to a safe integer in [0, 40]. */
export function clampVideoRadius(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.max(0, Math.min(40, Math.round(num)));
}

/** Accepts only valid https:// URLs. Rejects http:, javascript:, data:, etc. */
export function safeHttpsUrl(value: unknown): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' ? parsed.toString() : '';
  } catch {
    return '';
  }
}

/** Returns true for direct MP4/WebM promo video URLs (not YouTube/social pages). */
export function isDirectVideoUrl(value: unknown): boolean {
  const safe = safeHttpsUrl(value);
  if (!safe) return false;
  try {
    const parsed = new URL(safe);
    const path = parsed.pathname.toLowerCase();
    return path.endsWith('.mp4') || path.endsWith('.webm') || path.includes('/videos/');
  } catch {
    return false;
  }
}

/** Escapes HTML attribute/text characters for generated snippets. */
function escapeAttr(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Builds a clean, sanitized HTML snippet for a promo video or external video link. */
export function buildVideoInsertHtml(
  videoUrl: string,
  posterUrl = '',
  radius = 0,
): string {
  const safeVideo = safeHttpsUrl(videoUrl);
  if (!safeVideo) return '';
  if (isDirectVideoUrl(safeVideo)) {
    const safePoster = safeHttpsUrl(posterUrl);
    const r = clampVideoRadius(radius);
    const posterAttr = safePoster ? ` poster="${escapeAttr(safePoster)}"` : '';
    return `<video controls preload="metadata"${posterAttr} style="width:100%;max-width:100%;border-radius:${r}px;display:block;" src="${escapeAttr(safeVideo)}"></video>`;
  }
  return `<p><a href="${escapeAttr(safeVideo)}" target="_blank" rel="noopener noreferrer">${escapeAttr(safeVideo)}</a></p>`;
}
