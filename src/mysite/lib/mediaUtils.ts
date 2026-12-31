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
    return path.endsWith('.mp4') || path.endsWith('.m4v') || path.endsWith('.webm') || path.includes('/videos/');
  } catch {
    return false;
  }
}

/** Returns a safe MIME type for MP4/WebM uploads even when browser reports empty MIME. */
export function resolveVideoMime(file: { type?: string; name?: string }): 'video/mp4' | 'video/webm' | '' {
  const raw = String(file?.type || '').split(';')[0].trim().toLowerCase();
  if (raw === 'video/mp4' || raw === 'video/x-m4v') return 'video/mp4';
  if (raw === 'video/webm') return 'video/webm';
  const name = String(file?.name || '').trim().toLowerCase();
  if (name.endsWith('.mp4') || name.endsWith('.m4v')) return 'video/mp4';
  if (name.endsWith('.webm')) return 'video/webm';
  return '';
}

/** Returns a safe MIME type for JPG/PNG/WebP uploads even when browser reports empty MIME. */
export function resolveImageMime(file: { type?: string; name?: string }): 'image/jpeg' | 'image/png' | 'image/webp' | '' {
  const raw = String(file?.type || '').split(';')[0].trim().toLowerCase();
  if (raw === 'image/jpeg' || raw === 'image/jpg') return 'image/jpeg';
  if (raw === 'image/png') return 'image/png';
  if (raw === 'image/webp') return 'image/webp';
  const name = String(file?.name || '').trim().toLowerCase();
  if (name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'image/jpeg';
  if (name.endsWith('.png')) return 'image/png';
  if (name.endsWith('.webp')) return 'image/webp';
  return '';
}

/** Extracts a safe embeddable iframe URL strictly for YouTube and Vimeo links. */
export function getVideoEmbedUrl(value: unknown): string {
  const safe = safeHttpsUrl(value);
  if (!safe) return '';
  try {
    const parsed = new URL(safe);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'youtu.be') {
      const id = parsed.pathname.replace(/^\/+/, '').split('/')[0] || '';
      return /^[a-zA-Z0-9_-]{6,20}$/.test(id) ? `https://www.youtube-nocookie.com/embed/${id}` : '';
    }
    if (host === 'youtube.com' || host === 'm.youtube.com') {
      const v = parsed.searchParams.get('v') || '';
      if (/^[a-zA-Z0-9_-]{6,20}$/.test(v)) return `https://www.youtube-nocookie.com/embed/${v}`;
      const match = /^\/(?:embed|shorts|live)\/([a-zA-Z0-9_-]{6,20})/.exec(parsed.pathname);
      if (match) return `https://www.youtube-nocookie.com/embed/${match[1]}`;
    }
    if (host === 'vimeo.com') {
      const match = /^\/(\d{5,15})/.exec(parsed.pathname);
      if (match) return `https://player.vimeo.com/video/${match[1]}`;
    }
    return '';
  } catch {
    return '';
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

/** Builds a clean, sanitized HTML snippet for a playable video or safe embed. */
export function buildVideoInsertHtml(
  videoUrl: string,
  posterUrl = '',
  radius = 0,
): string {
  const safeVideo = safeHttpsUrl(videoUrl);
  if (!safeVideo) return '';
  const r = clampVideoRadius(radius);
  if (isDirectVideoUrl(safeVideo)) {
    const safePoster = safeHttpsUrl(posterUrl);
    const posterAttr = safePoster ? ` poster="${escapeAttr(safePoster)}"` : '';
    return `<video controls playsinline preload="metadata"${posterAttr} style="width:100%;max-width:100%;border-radius:${r}px;display:block;background:#000;" src="${escapeAttr(safeVideo)}"></video>`;
  }
  const embedUrl = getVideoEmbedUrl(safeVideo);
  if (embedUrl) {
    return `<div class="sa-video-embed" style="position:relative;width:100%;aspect-ratio:16/9;overflow:hidden;border-radius:${r || 12}px;background:#000;"><iframe src="${escapeAttr(embedUrl)}" title="Embedded video" loading="lazy" allowfullscreen referrerpolicy="strict-origin-when-cross-origin" style="position:absolute;inset:0;width:100%;height:100%;border:0;"></iframe></div>`;
  }
  return `<p><a href="${escapeAttr(safeVideo)}" target="_blank" rel="noopener noreferrer">${escapeAttr(safeVideo)}</a></p>`;
}

/** Allowlisted CSS text animations (no arbitrary JS). */
export const TEXT_ANIMATION_OPTIONS = [
  { id: 'none', label: 'None', className: '' },
  { id: 'slide-left', label: 'Slide Left', className: 'sa-anim-slide-left' },
  { id: 'slide-right', label: 'Slide Right', className: 'sa-anim-slide-right' },
  { id: 'fade', label: 'Fade In', className: 'sa-anim-fade' },
  { id: 'slide-up', label: 'Slide Up', className: 'sa-anim-slide-up' },
  { id: 'pulse', label: 'Soft Pulse', className: 'sa-anim-pulse' },
  { id: 'shimmer', label: 'Color Shimmer', className: 'sa-anim-shimmer' },
] as const;

export type TextAnimationId = (typeof TEXT_ANIMATION_OPTIONS)[number]['id'];

const VIDEO_BUTTON_SIZES: Record<'sm' | 'md' | 'lg', { pad: string; font: string }> = {
  sm: { pad: '7px 14px', font: '12px' },
  md: { pad: '10px 18px', font: '14px' },
  lg: { pad: '13px 24px', font: '16px' },
};

function safeHexColor(value: unknown, fallback = '#10b981'): string {
  const raw = String(value ?? '').trim();
  return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(raw) ? raw : fallback;
}

/** Builds a clean inline video-as-button reveal block (<details>) with custom label, color, and size. */
export function buildVideoButtonBlockHtml(params: {
  label: string;
  color?: string;
  size?: 'sm' | 'md' | 'lg';
  videoUrl: string;
  posterUrl?: string;
  radius?: number;
}): string {
  const label = String(params.label || 'Watch Video').trim().slice(0, 80) || 'Watch Video';
  const color = safeHexColor(params.color, '#10b981');
  const sizeKey: 'sm' | 'md' | 'lg' = params.size === 'sm' || params.size === 'lg' ? params.size : 'md';
  const sz = VIDEO_BUTTON_SIZES[sizeKey];
  const r = clampVideoRadius(params.radius);
  const videoSnippet = buildVideoInsertHtml(params.videoUrl, params.posterUrl || '', r);
  if (!videoSnippet) return '';
  return `<details class="sa-video-btn-details" style="margin:12px 0;"><summary class="sa-video-btn-trigger" style="display:inline-flex;align-items:center;gap:8px;cursor:pointer;list-style:none;background:${color};color:#050505;font-weight:700;font-size:${sz.font};padding:${sz.pad};border-radius:${Math.min(Math.max(r, 8), 999)}px;border:none;">▶ ${escapeAttr(label)}</summary><div class="sa-video-btn-body" style="margin-top:10px;border:1px solid rgba(148,163,184,.28);border-radius:${Math.max(r, 12)}px;padding:10px;background:rgba(15,23,42,.35);">${videoSnippet}</div></details>`;
}

/** Builds a clean semantic <details> video/details reveal block (works safely with zero JS). */
export function buildVideoDetailsBlockHtml(params: {
  label: string;
  details?: string;
  videoUrl?: string;
  posterUrl?: string;
  radius?: number;
}): string {
  const label = String(params.label || 'Watch Video & Details').trim().slice(0, 120);
  const details = String(params.details || '').trim();
  const videoSnippet = params.videoUrl
    ? buildVideoInsertHtml(params.videoUrl, params.posterUrl || '', params.radius || 0)
    : '';
  const bodyParts: string[] = [];
  if (details) {
    bodyParts.push(`<p style="margin:8px 0 0;line-height:1.6;">${escapeAttr(details).replace(/\r?\n/g, '<br/>')}</p>`);
  }
  if (videoSnippet) {
    bodyParts.push(`<div style="margin-top:10px;">${videoSnippet}</div>`);
  }
  if (!bodyParts.length) {
    bodyParts.push('<p style="margin:8px 0 0;opacity:.8;">Details coming soon.</p>');
  }
  return `<details class="sa-video-details" style="border:1px solid rgba(148,163,184,.3);border-radius:12px;padding:10px 14px;margin:12px 0;"><summary style="cursor:pointer;font-weight:700;">${escapeAttr(label)}</summary><div class="sa-video-details-body">${bodyParts.join('')}</div></details>`;
}

/** Allowlisted CSS post card animations (safe, zero JS, respects prefers-reduced-motion). */
export const CARD_ANIMATION_OPTIONS = [
  { id: 'none', label: 'None', className: '' },
  { id: 'fade-up', label: 'Fade Up', className: 'sa-card-fade-up' },
  { id: 'slide-left', label: 'Slide Left', className: 'sa-card-slide-left' },
  { id: 'slide-right', label: 'Slide Right', className: 'sa-card-slide-right' },
  { id: 'hover-lift', label: 'Hover Lift', className: 'sa-card-hover-lift' },
  { id: 'zoom-soft', label: 'Soft Zoom', className: 'sa-card-zoom-soft' },
  { id: 'glow-border', label: 'Glow Border', className: 'sa-card-glow-border' },
] as const;

export type CardAnimationId = (typeof CARD_ANIMATION_OPTIONS)[number]['id'];

const ALLOWED_CARD_ANIM_SET = new Set<string>(CARD_ANIMATION_OPTIONS.map((o) => o.id));

export function normalizeCardAnimation(value: unknown): CardAnimationId {
  const raw = String(value ?? '').trim().toLowerCase();
  return ALLOWED_CARD_ANIM_SET.has(raw) ? (raw as CardAnimationId) : 'none';
}

export function cardAnimationClass(value: unknown): string {
  const id = normalizeCardAnimation(value);
  return CARD_ANIMATION_OPTIONS.find((o) => o.id === id)?.className || '';
}

/** Strips executable markup for safe live preview inside the Manual post editor. */
export function sanitizePreviewHtml(rawHtml: string): string {
  let html = String(rawHtml || '');
  // Strip script/style/object/embed/form elements entirely.
  html = html.replace(/<\s*(script|style|object|embed|applet|form|meta|link)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
  html = html.replace(/<\s*(script|style|object|embed|applet|form|meta|link)\b[^>]*\/?>/gi, '');
  // Allow iframes strictly for youtube-nocookie / youtube / player.vimeo embeds.
  html = html.replace(/<\s*iframe\b([^>]*)>[\s\S]*?<\s*\/\s*iframe\s*>/gi, (match, attrs) => {
    const srcMatch = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(attrs);
    const src = srcMatch ? srcMatch[1] : '';
    try {
      const parsed = new URL(src);
      const h = parsed.hostname.toLowerCase();
      if (parsed.protocol === 'https:' && (h === 'www.youtube-nocookie.com' || h === 'www.youtube.com' || h === 'player.vimeo.com')) {
        return match;
      }
    } catch {
      // drop invalid iframe
    }
    return '';
  });
  // Strip inline event handlers (on*=) and javascript:/vbscript:/data:text/html URIs.
  html = html.replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  html = html.replace(/(\b(?:href|src|poster)\s*=\s*["'])\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"']*/gi, '$1#');
  return html;
}

