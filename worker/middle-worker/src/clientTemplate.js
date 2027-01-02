// Generates the self-contained JavaScript source for a No-Code Client Worker.
// Pure HTML + CSS + browser JS — zero React/TS build step required on deploy.
//
// Everything the visitor sees lives INSIDE the Client Worker: Login button, Order Access
// button, categories (add / remove / reorder), footer social links, colour + size settings
// (validated CSS variables only, never raw CSS) and the smooth CSS animations.
// Only the posts are stored in KV: `posts_index:{brand}` (serial + position) and
// `post:{brand}:{slug}` for every single post.
//
// `worker/nocode-client-worker/src/index.js` is generated from this module by
// `node worker/scripts/build-client-template.mjs` so both stay byte-identical.

export const DEFAULT_CATEGORIES = Object.freeze([]);

// Client-side invoice PDF generator (shared with checkoutworker's Complete page).
import { INVOICE_PDF_SCRIPT } from '../../shared/invoicePdfScript.js';

export const DEFAULT_DESIGN = Object.freeze({
  siteName: '',
  tagline: '',
  logoUrl: '',
  faviconUrl: '',
  showLogo: true,
  showFavicon: true,
  logoPosition: 'left',
  accountIconPosition: 'right',
  accountIconColor: '',
  accountIconBgColor: '',
  showSiteName: true,
  showHeroHeading: false,
  siteNameBold: true,
  siteNameColor: '',
  siteNameMode: 'solid',
  siteNameGradientStops: [],
  siteNameGradientAngle: 90,
  siteNameSize: 'normal',
  siteNameFontStyle: 'sans',
  noticeEnabled: false,
  noticeMode: 'text',
  noticeText: '',
  noticeLink: '',
  noticeImageUrl: '',
  noticeImageWidth: 120,
  noticeImageHeight: 32,
  noticeDirection: 'left',
  noticeSpeed: 'normal',
  noticeBgColor: '#0f172a',
  noticeTextColor: '#f8fafc',
  noticeSize: 'normal',
  noticeFontSize: 14,
  noticeBold: false,
  noticeFontWeight: 500,
  noticeFontStyle: 'sans',
  categoryDisplayMode: 'text',
  categoryDesktopMax: 8,
  categoryMobileMax: 3,
  categoryShowNamesDesktop: true,
  categoryShowNamesMobile: true,
  categoryTextColor: '',
  categoryFontSize: 14,
  categoryIconPosition: 'left',
  categoryIconSize: 18,
  adBannersEnabled: false,
  adBanners: [],
  adBannersDirection: 'ltr',
  adBannersIntervalSec: 5,
  adBannersPauseOnHover: true,
  featuredCategoriesEnabled: true,
  featuredCategoriesTitle: 'Featured Categories',
  featuredCategoriesAutoSlide: false,
  homepageRows: [],
  postStyle: 'seamless',
  edtechCarousel: false,
  footerNote: '',
  primaryColor: '#10b981',
  bgColor: '#050505',
  headerBgColor: '',
  footerBgColor: '',
  cardBgColor: '#111113',
  textColor: '#f4f4f5',
  btnTextColor: '#050505',
  bgMode: 'solid',
  bgGradientStops: ['#050505', '#0f172a'],
  bgGradientAngle: 135,
  headerBgMode: 'solid',
  headerBgGradientStops: [],
  headerBgGradientAngle: 90,
  footerBgMode: 'solid',
  footerBgGradientStops: [],
  footerBgGradientAngle: 90,
  customThemeCss: '',
  btnRadius: '10px',
  cardRadius: '14px',
  btnSize: 'md',
  textSize: 'md',
  cardSize: 'md',
  // Product grid columns: mobile 1-3 (default 2), desktop 2-6 (default 3).
  mobileCols: 2,
  desktopCols: 3,
  orderAccessLabel: 'Order Access',
  orderAccessUrl: '',
  orderAccessEnabled: false,
  reviewsModeration: 'auto',
  socialLinks: [],
  categories: DEFAULT_CATEGORIES,
});

const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const RADIUS_RE = /^\d{1,2}px$/;
const SIZE_VALUES = new Set(['sm', 'md', 'lg']);
const BG_MODE_VALUES = new Set(['solid', 'linear', 'radial']);
const FONT_STYLE_STACKS = Object.freeze({
  sans: "system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",
  geometric: "'Avenir Next','Montserrat','Century Gothic','Trebuchet MS',sans-serif",
  display: "'Impact','Arial Black','Franklin Gothic Heavy',system-ui,sans-serif",
  serif: "Georgia,'Times New Roman',Cambria,serif",
  mono: "ui-monospace,'SFMono-Regular',Menlo,Consolas,monospace",
});
const NOTICE_SPEED_SECONDS = Object.freeze({
  slow: '28s',
  normal: '18s',
  fast: '10s',
});
const CATEGORY_ID_RE = /^[a-z0-9_-]{1,40}$/;
const NOTICE_MODE_VALUES = new Set(['text', 'image', 'both']);
const NOTICE_WEIGHT_VALUES = new Set([400, 500, 600, 700, 800]);
const CATEGORY_DISPLAY_MODES = new Set(['text', 'icon', 'image', 'icon_text', 'image_text']);
const FEATURED_DISPLAY_MODES = new Set(['icon', 'icon_text', 'image', 'image_text']);
const FEATURED_TEXT_SIZES = new Set(['small', 'normal', 'large']);
const ICON_POSITIONS = new Set(['top', 'bottom', 'left', 'right']);
const HOMEPAGE_ROW_INTERVALS = [3, 5, 7];
const AD_BANNER_INTERVALS = [2, 3, 5, 7, 10];
const UNSAFE_CSS_RE = /(@import\b|@charset\b|@namespace\b|@document\b|javascript\s*:|vbscript\s*:|expression\s*\(|-moz-binding\s*:|behavior\s*:|progid\s*:|data\s*:\s*(?:text\/html|application\/))/i;

function safeHttpsOnlyUrl(val) {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') return parsed.toString().slice(0, 500);
  } catch {
    return '';
  }
  return '';
}

function clampInt(val, min, max, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  const n = Math.trunc(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function safeNoticeModeValue(val, fb = 'text') {
  const norm = typeof val === 'string' ? val.trim().toLowerCase() : '';
  return NOTICE_MODE_VALUES.has(norm) ? norm : fb;
}

function safeNoticeWeightValue(val, fb = 500) {
  const n = Math.trunc(Number(val));
  return NOTICE_WEIGHT_VALUES.has(n) ? n : fb;
}

function safeCategoryDisplayModeValue(val, fb = 'text') {
  const norm = typeof val === 'string' ? val.trim().toLowerCase() : '';
  return CATEGORY_DISPLAY_MODES.has(norm) ? norm : fb;
}

function safeFeaturedTextSizeValue(val, fb = 'normal') {
  const norm = typeof val === 'string' ? val.trim().toLowerCase() : '';
  return FEATURED_TEXT_SIZES.has(norm) ? norm : fb;
}

function safeIconPosValue(val, fb = 'left') {
  const norm = typeof val === 'string' ? val.trim().toLowerCase() : '';
  return ICON_POSITIONS.has(norm) ? norm : fb;
}

export function sanitizeHomepageRows(input = []) {
  const list = Array.isArray(input) ? input : [];
  const out = [];
  const seen = new Set();
  for (let i = 0; i < Math.min(list.length, 30); i += 1) {
    const raw = list[i];
    if (!raw || typeof raw !== 'object') continue;
    const rawId = String(raw.id || `row_${i + 1}`).trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
    const id = rawId && !seen.has(rawId) ? rawId : `row_${i + 1}_${out.length + 1}`;
    seen.add(id);
    const title = String(raw.title || '').trim().slice(0, 100);
    const postIds = [];
    const seenPosts = new Set();
    if (Array.isArray(raw.post_ids ?? raw.postIds)) {
      const src = raw.post_ids ?? raw.postIds;
      for (let j = 0; j < src.length && postIds.length < 60; j += 1) {
        const pid = String(src[j] || '').trim().slice(0, 120);
        if (!pid || seenPosts.has(pid)) continue;
        seenPosts.add(pid);
        postIds.push(pid);
      }
    }
    const mode = String(raw.mode || 'grid').trim().toLowerCase() === 'slider' ? 'slider' : 'grid';
    const rawAuto = raw.auto_slide ?? raw.autoSlide;
    const autoSlide = rawAuto === true || rawAuto === 'true' || rawAuto === 1 || rawAuto === '1';
    const rawIv = Math.trunc(Number(raw.interval_sec ?? raw.intervalSec));
    const intervalSec = HOMEPAGE_ROW_INTERVALS.includes(rawIv) ? rawIv : 5;
    const rawEnabled = raw.enabled;
    const enabled = !(rawEnabled === false || rawEnabled === 'false' || rawEnabled === 0 || rawEnabled === '0');
    out.push({
      id,
      title,
      post_ids: postIds,
      mode,
      auto_slide: autoSlide,
      interval_sec: intervalSec,
      enabled,
    });
  }
  return out;
}

function safeHref(val) {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed.slice(0, 500);
  if (trimmed.startsWith('#')) return trimmed.slice(0, 500);
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.toString().slice(0, 500);
  } catch {
    return '';
  }
  return '';
}

function safeAssetUrl(val) {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed.slice(0, 500);
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.toString().slice(0, 500);
  } catch {
    return '';
  }
  return '';
}

export function resolveAbsoluteFaviconUrl(val, originOrHost = '') {
  const safe = safeAssetUrl(val);
  if (!safe) return '';
  let baseOrigin = '';
  const rawBase = String(originOrHost || '').trim();
  if (rawBase) {
    try {
      const parsedBase = new URL(rawBase.includes('://') ? rawBase : `https://${rawBase}`);
      if (parsedBase.hostname) {
        const isLocal = parsedBase.hostname === 'localhost' || parsedBase.hostname === '127.0.0.1';
        const protocol = isLocal ? parsedBase.protocol : 'https:';
        baseOrigin = `${protocol}//${parsedBase.host}`;
      }
    } catch {
      baseOrigin = '';
    }
  }
  if (safe.startsWith('/')) {
    return baseOrigin ? `${baseOrigin}${safe}`.slice(0, 500) : safe;
  }
  try {
    const parsed = new URL(safe);
    const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (!isLocal && parsed.protocol === 'http:') parsed.protocol = 'https:';
    return parsed.toString().slice(0, 500);
  } catch {
    return '';
  }
}

export function resolveSiteTitle(design = {}, hostname = '') {
  const site = String((design && design.siteName) || '').trim();
  if (site) return site;
  const host = String(hostname || '').trim().toLowerCase().replace(/:\d+$/, '');
  if (!host) return '';
  const suffix = '.socialagent.site';
  if (host.endsWith(suffix)) {
    const prefix = host.slice(0, -suffix.length);
    if (prefix) return prefix;
  }
  return host;
}

export function sanitizeGradientStops(raw, fallback = []) {
  const list = Array.isArray(raw)
    ? raw
    : (typeof raw === 'string' && raw.trim() ? raw.split(',') : fallback);
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    const hex = String(item || '').trim().toLowerCase();
    if (HEX_COLOR_RE.test(hex)) out.push(hex);
    if (out.length >= 3) break;
  }
  return out;
}

export function buildGradientCss(mode, stops, angle, fallbackColor = '') {
  const cleanMode = BG_MODE_VALUES.has(mode) ? mode : 'solid';
  const cleanStops = sanitizeGradientStops(stops, []);
  const numeric = Number(angle);
  const cleanAngle = Number.isFinite(numeric) ? Math.max(0, Math.min(360, Math.round(numeric))) : 135;
  if (cleanMode === 'linear' && cleanStops.length >= 2) {
    return `linear-gradient(${cleanAngle}deg, ${cleanStops.join(', ')})`;
  }
  if (cleanMode === 'radial' && cleanStops.length >= 2) {
    return `radial-gradient(circle at center, ${cleanStops.join(', ')})`;
  }
  return typeof fallbackColor === 'string' && HEX_COLOR_RE.test(fallbackColor.trim())
    ? fallbackColor.trim().toLowerCase()
    : '';
}

export function sanitizeCustomThemeCss(raw) {
  if (typeof raw !== 'string') return '';
  let css = raw.replace(/\0/g, '').slice(0, 4000);
  // Strip CSS comments so obfuscated tokens like expr/*x*/ession( cannot sneak past checks.
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  // Strip any HTML tag brackets to make </style> or <script> breakout impossible.
  css = css.replace(/[<>]/g, '');
  // Drop dangerous at-rules line-by-line or up to semicolon.
  css = css.replace(/@(?:import|charset|namespace|document)\b[^;{}]*;?/gi, '');
  // Filter every url(...) to safe https:// URLs only (disallow http:, data:, javascript:, //).
  css = css.replace(/url\s*\(([^)]*)\)/gi, (_match, inner) => {
    const cleaned = String(inner || '').trim().replace(/^["']|["']$/g, '').trim();
    if (!cleaned || /[\s"'\\]/.test(cleaned)) return 'none';
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol === 'https:') return `url("${parsed.toString()}")`;
    } catch {
      return 'none';
    }
    return 'none';
  });
  const sanitizeDecls = (block) => String(block || '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => {
      if (!part) return false;
      const colonIdx = part.indexOf(':');
      if (colonIdx <= 0) return false;
      const prop = part.slice(0, colonIdx).trim();
      const val = part.slice(colonIdx + 1).trim();
      if (!prop || !val) return false;
      if (!/^(?:--[a-z0-9_-]+|[a-z-]+)$/i.test(prop)) return false;
      if (UNSAFE_CSS_RE.test(part)) return false;
      if (/[{}]/.test(part)) return false;
      return true;
    })
    .join(';');

  if (!css.includes('{') && !css.includes('}')) {
    return sanitizeDecls(css);
  }
  const rules = [];
  const blockRe = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = blockRe.exec(css)) !== null) {
    const sel = String(match[1] || '').trim().replace(/\s+/g, ' ');
    if (!sel || UNSAFE_CSS_RE.test(sel) || sel.startsWith('@')) continue;
    const decls = sanitizeDecls(match[2]);
    if (decls) rules.push(`${sel}{${decls}}`);
  }
  return rules.join('');
}

export function sanitizeAdBanners(input = []) {
  const list = Array.isArray(input) ? input : [];
  const out = [];
  const seen = new Set();
  for (let i = 0; i < list.length; i += 1) {
    const raw = list[i];
    if (!raw || typeof raw !== 'object') continue;
    const imageUrl = safeHttpsOnlyUrl(raw.image_url ?? raw.imageUrl ?? '');
    if (!imageUrl) continue;
    const rawId = String(raw.id || `banner_${i + 1}`).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 48);
    const id = rawId && !seen.has(rawId) ? rawId : `banner_${i + 1}_${out.length + 1}`;
    seen.add(id);
    const linkUrl = safeHttpsOnlyUrl(raw.link_url ?? raw.linkUrl ?? '');
    const alt = String(raw.alt || '').trim().slice(0, 120);
    const rawOrder = Number(raw.order_index ?? raw.order);
    const orderIndex = Number.isFinite(rawOrder) && rawOrder >= 1 ? Math.trunc(rawOrder) : i + 1;
    out.push({
      id,
      image_url: imageUrl,
      ...(linkUrl ? { link_url: linkUrl } : {}),
      ...(alt ? { alt } : {}),
      order_index: orderIndex,
    });
  }
  return out.sort((a, b) => a.order_index - b.order_index).map((item, idx) => ({ ...item, order_index: idx + 1 }));
}

export function sanitizeCategories(input = []) {
  const list = Array.isArray(input) ? input : [];
  const seen = new Set();
  const rawClean = [];
  const cleanId = (val) => String(val || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40);
  const parseCatBool = (val, fb) => {
    if (val === undefined || val === null || val === '') return fb;
    if (val === false || val === 'false' || val === 0 || val === '0') return false;
    if (val === true || val === 'true' || val === 1 || val === '1') return true;
    return fb;
  };
  for (let i = 0; i < list.slice(0, 50).length; i += 1) {
    const raw = list[i];
    const id = cleanId(raw?.id || raw?.slug);
    const name = String(raw?.name || '').trim().slice(0, 60);
    if (!id || !name || !CATEGORY_ID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    const slug = cleanId(raw?.slug || id) || id;
    const rawParent = raw?.parent_id ? cleanId(raw.parent_id) : '';
    const rawOrder = Number(raw?.order_index ?? raw?.order);
    const orderIndex = Number.isFinite(rawOrder) && rawOrder >= 1 ? Math.trunc(rawOrder) : i + 1;
    const description = String(raw?.description || '').trim().slice(0, 500);
    const displayModeRaw = typeof raw?.display_mode === 'string' ? raw.display_mode.trim().toLowerCase() : '';
    const displayMode = CATEGORY_DISPLAY_MODES.has(displayModeRaw) ? displayModeRaw : '';
    const iconName = String(raw?.icon_name || '').trim().slice(0, 40);
    const iconImage = safeAssetUrl(raw?.icon_image || '');
    const customBadge = String(raw?.custom_badge || '').trim().slice(0, 24);
    const featured = parseCatBool(raw?.featured, false);
    const featuredOrder = clampInt(raw?.featured_order, 1, 999, 99);
    const featuredImage = safeAssetUrl(raw?.featured_image || '');
    const featuredShowName = parseCatBool(raw?.featured_show_name, true);
    const rawFeatMode = typeof raw?.featured_display_mode === 'string' ? raw.featured_display_mode.trim().toLowerCase() : '';
    const featuredDisplayMode = FEATURED_DISPLAY_MODES.has(rawFeatMode)
      ? rawFeatMode
      : (featuredImage
        ? (featuredShowName ? 'image_text' : 'image')
        : (featuredShowName ? 'icon_text' : 'icon'));
    const resolvedFeaturedShowName = FEATURED_DISPLAY_MODES.has(rawFeatMode)
      ? (featuredDisplayMode === 'icon_text' || featuredDisplayMode === 'image_text')
      : featuredShowName;
    const rawFeatColor = typeof raw?.featured_text_color === 'string' ? raw.featured_text_color.trim() : '';
    const featuredTextColor = rawFeatColor && HEX_COLOR_RE.test(rawFeatColor) ? rawFeatColor.toLowerCase() : '';
    const featuredTextSize = safeFeaturedTextSizeValue(raw?.featured_text_size, 'normal');
    const featuredTextBold = parseCatBool(raw?.featured_text_bold, false);
    const featuredLabel = String(raw?.featured_label ?? raw?.featuredLabel ?? '').trim().slice(0, 80);
    const featuredIconPosition = safeIconPosValue(raw?.featured_icon_position ?? raw?.featuredIconPosition, 'top');
    const featuredIconSize = clampInt(raw?.featured_icon_size ?? raw?.featuredIconSize, 24, 120, 64);
    const item = {
      id,
      name,
      slug,
      order_index: orderIndex,
      parent_id: rawParent && rawParent !== id ? rawParent : null,
      description,
      ...(displayMode ? { display_mode: displayMode } : {}),
      ...(iconName ? { icon_name: iconName } : {}),
      ...(iconImage ? { icon_image: iconImage } : {}),
      ...(customBadge ? { custom_badge: customBadge } : {}),
      featured,
      featured_order: featuredOrder,
      ...(featuredImage ? { featured_image: featuredImage } : {}),
      featured_show_name: resolvedFeaturedShowName,
      featured_display_mode: featuredDisplayMode,
      ...(featuredTextColor ? { featured_text_color: featuredTextColor } : {}),
      featured_text_size: featuredTextSize,
      featured_text_bold: featuredTextBold,
      ...(featuredLabel ? { featured_label: featuredLabel } : {}),
      featured_icon_position: featuredIconPosition,
      featured_icon_size: featuredIconSize,
    };
    rawClean.push(item);
  }
  const byId = new Map(rawClean.map((c) => [c.id, c]));
  // Prevent orphan parents and multi-level cycles (promote invalid parents to root).
  for (const cat of rawClean) {
    if (cat.parent_id && (!byId.has(cat.parent_id) || cat.parent_id === cat.id)) {
      cat.parent_id = null;
    } else if (cat.parent_id) {
      const parent = byId.get(cat.parent_id);
      if (parent && parent.parent_id) {
        cat.parent_id = parent.parent_id === cat.id ? null : parent.parent_id;
      }
    }
  }
  // Sort deterministically: roots by order_index, each root followed immediately by its children.
  const roots = rawClean.filter((c) => !c.parent_id).sort((a, b) => a.order_index - b.order_index);
  const childrenByParent = new Map();
  for (const c of rawClean) {
    if (!c.parent_id) continue;
    const arr = childrenByParent.get(c.parent_id) || [];
    arr.push(c);
    childrenByParent.set(c.parent_id, arr);
  }
  const ordered = [];
  for (const root of roots) {
    ordered.push(root);
    const kids = (childrenByParent.get(root.id) || []).sort((a, b) => a.order_index - b.order_index);
    for (const kid of kids) ordered.push(kid);
  }
  return ordered;
}

export function sanitizeDesign(input = {}, fallback = DEFAULT_DESIGN) {
  const safeHex = (val, fb) => (typeof val === 'string' && HEX_COLOR_RE.test(val.trim()) ? val.trim().toLowerCase() : fb);
  const safeOptionalHex = (val, fb) => {
    if (val === undefined || val === null) return fb;
    if (typeof val !== 'string') return fb;
    const trimmed = val.trim();
    if (trimmed === '') return '';
    return HEX_COLOR_RE.test(trimmed) ? trimmed.toLowerCase() : fb;
  };
  const safeRadius = (val, fb) => (typeof val === 'string' && RADIUS_RE.test(val.trim()) ? val.trim() : fb);
  const safeSize = (val, fb) => (typeof val === 'string' && SIZE_VALUES.has(val) ? val : fb);
  const safeMode = (val, fb) => {
    const norm = typeof val === 'string' ? val.trim().toLowerCase() : '';
    return BG_MODE_VALUES.has(norm) ? norm : (BG_MODE_VALUES.has(fb) ? fb : 'solid');
  };
  const safeAngle = (val, fb) => {
    if (val === undefined || val === null || val === '') return fb;
    const numeric = Number(val);
    return Number.isFinite(numeric) ? Math.max(0, Math.min(360, Math.round(numeric))) : fb;
  };
  const safeCols = (val, fb, allowed) => {
    const numeric = Math.trunc(Number(val));
    return allowed.includes(numeric) ? numeric : fb;
  };
  const safeText = (val, fb, max = 120) => {
    if (typeof val !== 'string') return fb;
    const trimmed = val.trim();
    return trimmed ? trimmed.slice(0, max) : fb;
  };
  // Explicitly passing "" clears a text field instead of restoring the old fallback.
  const safeClearableText = (val, fb, max = 120) => {
    if (val === undefined || val === null || typeof val !== 'string') return fb;
    return val.trim().slice(0, max);
  };
  const safeLinkList = (rawList, fallbackList, max) => {
    const source = Array.isArray(rawList) ? rawList : (Array.isArray(fallbackList) ? fallbackList : []);
    return source
      .slice(0, max)
      .map((item) => ({ label: safeText(item?.label, '', 40), url: safeHref(item?.url) }))
      .filter((item) => item.label && item.url);
  };

  const categories = sanitizeCategories(
    Array.isArray(input.categories) ? input.categories : fallback.categories,
  );

  const parseBool = (val, fb) => {
    if (val === undefined || val === null || val === '') return fb;
    if (val === false || val === 'false' || val === 0 || val === '0') return false;
    if (val === true || val === 'true' || val === 1 || val === '1') return true;
    return fb;
  };
  const safePosition = (val, fb) => {
    const norm = typeof val === 'string' ? val.trim().toLowerCase() : '';
    return norm === 'center' || norm === 'right' || norm === 'left' ? norm : fb;
  };
  const safeBrandNameSize = (val, fb) => {
    const norm = typeof val === 'string' ? val.trim().toLowerCase() : '';
    return norm === 'small' || norm === 'normal' || norm === 'large' ? norm : fb;
  };

  const pickBranding = (snakeKey, camelKey) => (
    input[snakeKey] !== undefined ? input[snakeKey] : input[camelKey]
  );
  const safeNameMode = (val, fb) => {
    const norm = typeof val === 'string' ? val.trim().toLowerCase() : '';
    return norm === 'gradient' || norm === 'solid' ? norm : (fb === 'gradient' ? 'gradient' : 'solid');
  };
  const pickGradientStops = (specObj, snakeKey, camelKey, fb) => {
    const direct = pickBranding(snakeKey, camelKey);
    if (direct !== undefined) return sanitizeGradientStops(direct, []);
    if (specObj && typeof specObj === 'object' && specObj.stops !== undefined) {
      return sanitizeGradientStops(specObj.stops, []);
    }
    return sanitizeGradientStops(fb, []);
  };
  const pickGradientAngle = (specObj, snakeKey, camelKey, fb) => {
    const direct = pickBranding(snakeKey, camelKey);
    if (direct !== undefined && direct !== null && direct !== '') return safeAngle(direct, fb);
    if (specObj && typeof specObj === 'object' && specObj.angle !== undefined) return safeAngle(specObj.angle, fb);
    return safeAngle(undefined, fb);
  };
  const rawNameColor = pickBranding('site_name_color', 'siteNameColor');
  const nextNameColor = rawNameColor === '' ? '' : safeHex(rawNameColor, fallback.siteNameColor || '');
  const rawBgSpec = input.page_gradient ?? input.bg_gradient;
  const rawHeaderSpec = input.header_gradient ?? input.header_bg_gradient;
  const rawFooterSpec = input.footer_gradient ?? input.footer_bg_gradient;
  const rawNameSpec = input.site_name_gradient ?? input.siteNameGradient;
  const rawCustomCss = pickBranding('custom_theme_css', 'customThemeCss');
  const rawBgMode = input.page_bg_mode !== undefined ? input.page_bg_mode : pickBranding('bg_mode', 'bgMode');

  const safeFontStyle = (val, fb = 'sans') => {
    const norm = typeof val === 'string' ? val.trim().toLowerCase() : '';
    return Object.prototype.hasOwnProperty.call(FONT_STYLE_STACKS, norm) ? norm : fb;
  };
  const safePostStyle = (val, fb = 'seamless') => {
    const norm = typeof val === 'string' ? val.trim().toLowerCase() : '';
    return norm === 'boxed' || norm === 'seamless' ? norm : fb;
  };
  const safeNoticeDir = (val, fb = 'left') => {
    const norm = typeof val === 'string' ? val.trim().toLowerCase() : '';
    return norm === 'right' || norm === 'left' ? norm : fb;
  };
  const safeNoticeSpeed = (val, fb = 'normal') => {
    const norm = typeof val === 'string' ? val.trim().toLowerCase() : '';
    return norm === 'slow' || norm === 'fast' || norm === 'normal' ? norm : fb;
  };
  const rawAcctColor = pickBranding('account_icon_color', 'accountIconColor');
  const nextAcctColor = rawAcctColor === '' ? '' : safeHex(rawAcctColor, fallback.accountIconColor || '');
  const rawAcctBg = pickBranding('account_icon_bg_color', 'accountIconBgColor');
  const nextAcctBg = rawAcctBg === '' ? '' : safeHex(rawAcctBg, fallback.accountIconBgColor || '');

  return {
    siteName: safeClearableText(input.siteName, fallback.siteName, 80),
    tagline: safeClearableText(input.tagline, fallback.tagline, 160),
    logoUrl: safeAssetUrl(pickBranding('site_logo', 'logoUrl') ?? fallback.logoUrl),
    faviconUrl: safeAssetUrl(pickBranding('site_favicon', 'faviconUrl') ?? fallback.faviconUrl),
    showLogo: parseBool(pickBranding('show_logo', 'showLogo'), fallback.showLogo !== false),
    showFavicon: parseBool(pickBranding('show_favicon', 'showFavicon'), fallback.showFavicon !== false),
    logoPosition: safePosition(pickBranding('logo_position', 'logoPosition'), fallback.logoPosition || 'left'),
    accountIconPosition: safePosition(
      pickBranding('account_icon_position', 'accountIconPosition'),
      fallback.accountIconPosition || 'right',
    ),
    accountIconColor: nextAcctColor,
    accountIconBgColor: nextAcctBg,
    showSiteName: parseBool(pickBranding('show_site_name', 'showSiteName'), fallback.showSiteName !== false),
    showHeroHeading: parseBool(pickBranding('show_hero_heading', 'showHeroHeading'), fallback.showHeroHeading === true),
    siteNameBold: parseBool(pickBranding('site_name_bold', 'siteNameBold'), fallback.siteNameBold !== false),
    siteNameColor: nextNameColor,
    siteNameMode: safeNameMode(pickBranding('site_name_mode', 'siteNameMode'), fallback.siteNameMode || 'solid'),
    siteNameGradientStops: pickGradientStops(rawNameSpec, 'site_name_gradient_stops', 'siteNameGradientStops', fallback.siteNameGradientStops || []),
    siteNameGradientAngle: pickGradientAngle(rawNameSpec, 'site_name_gradient_angle', 'siteNameGradientAngle', fallback.siteNameGradientAngle ?? 90),
    siteNameSize: safeBrandNameSize(pickBranding('site_name_size', 'siteNameSize'), fallback.siteNameSize || 'normal'),
    siteNameFontStyle: safeFontStyle(pickBranding('site_name_font_style', 'siteNameFontStyle'), fallback.siteNameFontStyle || 'sans'),
    noticeEnabled: parseBool(pickBranding('notice_enabled', 'noticeEnabled'), fallback.noticeEnabled === true),
    noticeMode: safeNoticeModeValue(pickBranding('notice_mode', 'noticeMode'), fallback.noticeMode || 'text'),
    noticeText: safeClearableText(pickBranding('notice_text', 'noticeText'), fallback.noticeText || '', 300),
    noticeLink: safeHttpsOnlyUrl(pickBranding('notice_link', 'noticeLink') ?? fallback.noticeLink ?? ''),
    noticeImageUrl: safeHttpsOnlyUrl(pickBranding('notice_image_url', 'noticeImageUrl') ?? fallback.noticeImageUrl ?? ''),
    noticeImageWidth: clampInt(pickBranding('notice_image_width', 'noticeImageWidth'), 16, 1200, fallback.noticeImageWidth ?? 120),
    noticeImageHeight: clampInt(pickBranding('notice_image_height', 'noticeImageHeight'), 16, 160, fallback.noticeImageHeight ?? 32),
    noticeDirection: safeNoticeDir(pickBranding('notice_direction', 'noticeDirection'), fallback.noticeDirection || 'left'),
    noticeSpeed: safeNoticeSpeed(pickBranding('notice_speed', 'noticeSpeed'), fallback.noticeSpeed || 'normal'),
    noticeBgColor: safeHex(pickBranding('notice_bg_color', 'noticeBgColor'), fallback.noticeBgColor || '#0f172a'),
    noticeTextColor: safeHex(pickBranding('notice_text_color', 'noticeTextColor'), fallback.noticeTextColor || '#f8fafc'),
    noticeSize: safeBrandNameSize(pickBranding('notice_size', 'noticeSize'), fallback.noticeSize || 'normal'),
    noticeFontSize: clampInt(
      pickBranding('notice_font_size', 'noticeFontSize'),
      10,
      28,
      fallback.noticeFontSize ?? (fallback.noticeSize === 'small' ? 12 : (fallback.noticeSize === 'large' ? 17 : 14)),
    ),
    noticeBold: parseBool(pickBranding('notice_bold', 'noticeBold'), fallback.noticeBold === true),
    noticeFontWeight: safeNoticeWeightValue(
      pickBranding('notice_font_weight', 'noticeFontWeight'),
      parseBool(pickBranding('notice_bold', 'noticeBold'), fallback.noticeBold === true) ? 700 : (fallback.noticeFontWeight ?? 500),
    ),
    noticeFontStyle: safeFontStyle(pickBranding('notice_font_style', 'noticeFontStyle'), fallback.noticeFontStyle || 'sans'),
    categoryDisplayMode: safeCategoryDisplayModeValue(
      pickBranding('category_display_mode', 'categoryDisplayMode'),
      fallback.categoryDisplayMode || 'text',
    ),
    categoryDesktopMax: (() => {
      const raw = pickBranding('category_desktop_max', 'categoryDesktopMax');
      if (raw === undefined || raw === null || raw === '') return Math.max(1, Math.trunc(Number(fallback.categoryDesktopMax) || 8));
      const n = Math.trunc(Number(raw));
      return Number.isFinite(n) && n >= 1 ? n : Math.max(1, Math.trunc(Number(fallback.categoryDesktopMax) || 8));
    })(),
    categoryMobileMax: (() => {
      const raw = pickBranding('category_mobile_max', 'categoryMobileMax');
      if (raw === undefined || raw === null || raw === '') {
        return Number.isFinite(Number(fallback.categoryMobileMax)) ? Math.max(0, Math.trunc(Number(fallback.categoryMobileMax))) : 3;
      }
      const n = Math.trunc(Number(raw));
      return Number.isFinite(n) && n >= 0 ? n : 3;
    })(),
    categoryShowNamesDesktop: parseBool(
      pickBranding('category_show_names_desktop', 'categoryShowNamesDesktop'),
      fallback.categoryShowNamesDesktop !== false,
    ),
    categoryShowNamesMobile: parseBool(
      pickBranding('category_show_names_mobile', 'categoryShowNamesMobile'),
      fallback.categoryShowNamesMobile !== false,
    ),
    categoryTextColor: safeOptionalHex(
      pickBranding('category_text_color', 'categoryTextColor'),
      fallback.categoryTextColor || '',
    ),
    categoryFontSize: clampInt(
      pickBranding('category_font_size', 'categoryFontSize'),
      12,
      20,
      fallback.categoryFontSize ?? 14,
    ),
    categoryIconPosition: safeIconPosValue(
      pickBranding('category_icon_position', 'categoryIconPosition'),
      fallback.categoryIconPosition || 'left',
    ),
    categoryIconSize: clampInt(
      pickBranding('category_icon_size', 'categoryIconSize'),
      12,
      48,
      fallback.categoryIconSize ?? 18,
    ),
    adBannersEnabled: parseBool(
      pickBranding('ad_banners_enabled', 'adBannersEnabled'),
      fallback.adBannersEnabled === true,
    ),
    adBanners: sanitizeAdBanners(
      pickBranding('ad_banners', 'adBanners') !== undefined
        ? pickBranding('ad_banners', 'adBanners')
        : (fallback.adBanners || []),
    ),
    adBannersDirection: (() => {
      const raw = String(pickBranding('ad_banners_direction', 'adBannersDirection') ?? fallback.adBannersDirection ?? 'ltr').trim().toLowerCase();
      return (raw === 'rtl' || raw === 'right-to-left' || raw === 'right') ? 'rtl' : 'ltr';
    })(),
    adBannersIntervalSec: (() => {
      const n = Math.trunc(Number(pickBranding('ad_banners_interval_sec', 'adBannersIntervalSec')));
      return AD_BANNER_INTERVALS.includes(n) ? n : (AD_BANNER_INTERVALS.includes(Number(fallback.adBannersIntervalSec)) ? Number(fallback.adBannersIntervalSec) : 5);
    })(),
    adBannersPauseOnHover: parseBool(
      pickBranding('ad_banners_pause_on_hover', 'adBannersPauseOnHover'),
      fallback.adBannersPauseOnHover !== false,
    ),
    featuredCategoriesEnabled: parseBool(
      pickBranding('featured_categories_enabled', 'featuredCategoriesEnabled'),
      fallback.featuredCategoriesEnabled !== false,
    ),
    featuredCategoriesTitle: safeClearableText(
      pickBranding('featured_categories_title', 'featuredCategoriesTitle'),
      fallback.featuredCategoriesTitle || 'Featured Categories',
      80,
    ) || 'Featured Categories',
    featuredCategoriesAutoSlide: parseBool(
      pickBranding('featured_categories_auto_slide', 'featuredCategoriesAutoSlide'),
      fallback.featuredCategoriesAutoSlide === true,
    ),
    homepageRows: sanitizeHomepageRows(
      pickBranding('homepage_rows', 'homepageRows') !== undefined
        ? pickBranding('homepage_rows', 'homepageRows')
        : (fallback.homepageRows || []),
    ),
    postStyle: safePostStyle(pickBranding('post_style', 'postStyle'), fallback.postStyle || 'seamless'),
    edtechCarousel: parseBool(pickBranding('edtech_carousel', 'edtechCarousel'), fallback.edtechCarousel === true),
    footerNote: safeClearableText(input.footerNote, fallback.footerNote, 120),
    primaryColor: safeHex(pickBranding('primary_color', 'primaryColor'), fallback.primaryColor),
    bgColor: safeHex(pickBranding('bg_color', 'bgColor'), fallback.bgColor),
    headerBgColor: safeOptionalHex(pickBranding('header_bg_color', 'headerBgColor'), fallback.headerBgColor || ''),
    footerBgColor: safeOptionalHex(pickBranding('footer_bg_color', 'footerBgColor'), fallback.footerBgColor || ''),
    cardBgColor: safeHex(pickBranding('card_bg_color', 'cardBgColor'), fallback.cardBgColor),
    textColor: safeHex(pickBranding('text_color', 'textColor'), fallback.textColor),
    btnTextColor: safeHex(pickBranding('btn_text_color', 'btnTextColor'), fallback.btnTextColor),
    bgMode: safeMode(rawBgMode === 'gradient' ? 'linear' : rawBgMode, fallback.bgMode || 'solid'),
    bgGradientStops: pickGradientStops(rawBgSpec, 'bg_gradient_stops', 'bgGradientStops', fallback.bgGradientStops || ['#050505', '#0f172a']),
    bgGradientAngle: pickGradientAngle(rawBgSpec, 'bg_gradient_angle', 'bgGradientAngle', fallback.bgGradientAngle ?? 135),
    headerBgMode: safeMode((pickBranding('header_bg_mode', 'headerBgMode') === 'gradient') ? 'linear' : pickBranding('header_bg_mode', 'headerBgMode'), fallback.headerBgMode || 'solid'),
    headerBgGradientStops: pickGradientStops(rawHeaderSpec, 'header_bg_gradient_stops', 'headerBgGradientStops', fallback.headerBgGradientStops || []),
    headerBgGradientAngle: pickGradientAngle(rawHeaderSpec, 'header_bg_gradient_angle', 'headerBgGradientAngle', fallback.headerBgGradientAngle ?? 90),
    footerBgMode: safeMode((pickBranding('footer_bg_mode', 'footerBgMode') === 'gradient') ? 'linear' : pickBranding('footer_bg_mode', 'footerBgMode'), fallback.footerBgMode || 'solid'),
    footerBgGradientStops: pickGradientStops(rawFooterSpec, 'footer_bg_gradient_stops', 'footerBgGradientStops', fallback.footerBgGradientStops || []),
    footerBgGradientAngle: pickGradientAngle(rawFooterSpec, 'footer_bg_gradient_angle', 'footerBgGradientAngle', fallback.footerBgGradientAngle ?? 90),
    customThemeCss: rawCustomCss !== undefined
      ? sanitizeCustomThemeCss(rawCustomCss)
      : sanitizeCustomThemeCss(fallback.customThemeCss || ''),
    btnRadius: safeRadius(input.btnRadius, fallback.btnRadius),
    cardRadius: safeRadius(input.cardRadius, fallback.cardRadius),
    btnSize: safeSize(input.btnSize, fallback.btnSize),
    textSize: safeSize(input.textSize, fallback.textSize),
    cardSize: safeSize(input.cardSize, fallback.cardSize),
    mobileCols: safeCols(input.mobileCols, fallback.mobileCols || 2, [1, 2, 3]),
    desktopCols: safeCols(input.desktopCols, fallback.desktopCols || 3, [2, 3, 4, 5, 6]),
    orderAccessLabel: safeClearableText(input.orderAccessLabel, fallback.orderAccessLabel, 40),
    orderAccessUrl: safeHref(input.orderAccessUrl ?? fallback.orderAccessUrl),
    orderAccessEnabled: input.orderAccessEnabled === undefined
      ? fallback.orderAccessEnabled === true
      : !(input.orderAccessEnabled === false || input.orderAccessEnabled === 'false' || input.orderAccessEnabled === 0 || input.orderAccessEnabled === '0'),
    reviewsModeration: String(pickBranding('reviews_moderation', 'reviewsModeration') ?? fallback.reviewsModeration ?? 'auto').trim().toLowerCase() === 'approve_first'
      ? 'approve_first'
      : 'auto',
    socialLinks: safeLinkList(input.socialLinks, fallback.socialLinks, 8),
    categories,
  };
}

export function buildClientWorkerSource(embeddedConfig = {}) {
  const design = sanitizeDesign(embeddedConfig.design || {});
  const embeddedJson = JSON.stringify({ design });
  const adminPartsJson = JSON.stringify([RUNTIME_ADMIN_SCRIPT, RUNTIME_ADMIN_SCRIPT_B]);
  const header = [
    '// Auto-generated No-Code Client Worker (self-contained HTML/CSS/JS).',
    '// Regenerate with: node worker/scripts/build-client-template.mjs',
    '',
  ].join('\n');
  return header + RUNTIME_SOURCE_ALL
    .replace('__EMBEDDED_SITE__', () => embeddedJson)
    .replace('__ADMIN_PARTS__', () => adminPartsJson)
    .replace('__INVOICE_PDF_JSON__', () => JSON.stringify(INVOICE_PDF_SCRIPT));
}

const RUNTIME_SOURCE = String.raw`// Auto-generated No-Code Client Worker (self-contained HTML/CSS/JS)
const EMBEDDED_SITE = __EMBEDDED_SITE__;
// Client-side invoice PDF generator (no server dependency, no secrets).
const INVOICE_PDF_SCRIPT_TEXT = __INVOICE_PDF_JSON__;
const CACHE_TTL_SECONDS = 300;
const SESSION_COOKIE = 'nc_session';
const BUTTON_PADDING = { sm: '6px 12px', md: '9px 16px', lg: '12px 22px' };
const BUTTON_FONT = { sm: '0.84rem', md: '0.92rem', lg: '1rem' };
const TEXT_FONT = { sm: '0.94rem', md: '1rem', lg: '1.08rem' };
const CARD_MIN = { sm: '220px', md: '260px', lg: '320px' };
const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const RADIUS_RE = /^\d{1,2}px$/;
const UNSAFE_CSS_RE = /(@import\b|@charset\b|@namespace\b|@document\b|javascript\s*:|vbscript\s*:|expression\s*\(|-moz-binding\s*:|behavior\s*:|progid\s*:|data\s*:\s*(?:text\/html|application\/))/i;

// Fixed dashboard buttons per site_type (deployed as the SITE_TYPE binding by the Middle Worker).
const ACCOUNT_BUTTONS = {
  ecommerce: [
    { id: 'orders', label: 'Orders', href: '/account/orders' },
    { id: 'wishlist', label: 'Wishlist', href: '/account/wishlist' },
    { id: 'access', label: 'Access', href: '/account/access' },
  ],
  edtech: [
    { id: 'courses', label: 'My Courses', href: '/account/courses' },
    { id: 'groups', label: 'Groups', href: '/account/groups' },
    { id: 'orders', label: 'Orders', href: '/account/orders' },
    { id: 'access', label: 'Access', href: '/account/access' },
    { id: 'exams', label: 'Exams', href: '/account/exams' },
    { id: 'results', label: 'Results', href: '/account/results' },
  ],
};

function getSiteType(env) {
  const raw = String((env && env.SITE_TYPE) || '').trim().toLowerCase();
  return raw === 'edtech' ? 'edtech' : 'ecommerce';
}

function accountButtons(env) {
  return ACCOUNT_BUTTONS[getSiteType(env)];
}

// Display-only JWT payload reader for the header menu label and Admin Panel visibility.
// Never used for authorization — every protected API re-verifies the JWT on the Middle Worker.
function decodeSessionInfo(token) {
  const empty = { label: '', isAdminEligible: false, isOwner: false };
  if (!token) return empty;
  let raw = String(token);
  try { raw = decodeURIComponent(raw); } catch (e) { /* keep raw */ }
  const parts = raw.split('.');
  if (parts.length !== 3) {
    return { label: 'My Account', isAdminEligible: false, isOwner: false };
  }
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 ? '='.repeat(4 - (b64.length % 4)) : '';
    const payload = JSON.parse(atob(b64 + pad));
    if (!payload || typeof payload !== 'object') {
      return { label: 'My Account', isAdminEligible: false, isOwner: false };
    }
    const name = typeof payload.telegram_name === 'string' ? payload.telegram_name.trim() : '';
    const email = typeof payload.email === 'string'
      ? payload.email.trim()
      : (typeof payload.sub === 'string' ? payload.sub.trim() : '');
    const isSyntheticTg = email.indexOf('telegram-') === 0 && email.indexOf('@users.invalid') > 0;
    const label = name || (!isSyntheticTg ? email : 'Telegram Account') || 'My Account';
    // Never grant admin visibility from client-decoded JWT claims alone; server verifies ownership.
    return { label: label.slice(0, 64), isAdminEligible: false, isOwner: false };
  } catch (e) {
    return { label: 'My Account', isAdminEligible: false, isOwner: false };
  }
}

function escXml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeUrl(value) {
  const raw = String(value === null || value === undefined ? '' : value).trim();
  if (!raw) return '#';
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
  if (raw.startsWith('#')) return raw;
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
  } catch (e) {}
  return '#';
}

function safeHttpOrRelativeUrl(value) {
  const raw = String(value === null || value === undefined ? '' : value).trim();
  if (!raw) return '';
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw.slice(0, 500);
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString().slice(0, 500);
  } catch (e) {}
  return '';
}

function timingSafeEqualText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i += 1) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

function htmlResponse(html, status = 200, extraHeaders = {}) {
  return new Response(html, {
    status,
    headers: Object.assign({
      'content-type': 'text/html; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
    }, extraHeaders),
  });
}

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: Object.assign({
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    }, extraHeaders),
  });
}

function readCookie(request, name) {
  const cookieHeader = request.headers.get('cookie') || '';
  const parts = cookieHeader.split(';');
  for (let i = 0; i < parts.length; i += 1) {
    const trimmed = parts[i].trim();
    if (trimmed.startsWith(name + '=')) return trimmed.slice(name.length + 1).trim();
  }
  return '';
}

// Only same-platform https destinations are allowed as post-login redirects. Used by
// the hosted checkout (checkout.socialagent.site/pay/...) to receive the customer
// back with a #ct= session token in the fragment (never in a query string).
function safeNextRedirect(raw) {
  if (!raw) return '';
  try {
    const target = new URL(raw);
    if (target.protocol !== 'https:') return '';
    const host = target.hostname.toLowerCase();
    if (host !== 'checkout.socialagent.site' && host.slice(-17) !== '.socialagent.site') return '';
    return target.toString();
  } catch (e) {
    return '';
  }
}

function getMiddleBase(env) {
  return String(env.MIDDLE_WORKER_URL || '').replace(/\/+$/, '');
}

function resolvePublicOrigin(request, requestUrl) {
  const fallback = requestUrl && requestUrl.origin ? requestUrl.origin : '';
  if (!request || !request.headers) return fallback;
  if (request.headers.get('x-social-agent-gateway') !== '1') return fallback;
  const rawHost = String(request.headers.get('x-forwarded-host') || '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
  if (!rawHost || rawHost.length > 253 || !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(rawHost)) return fallback;
  if (rawHost === 'localhost' || rawHost.endsWith('.localhost') || rawHost.endsWith('.local') || rawHost.endsWith('.internal')) return fallback;
  const rawProto = String(request.headers.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
  const proto = rawProto === 'http' || rawProto === 'https' ? rawProto : (requestUrl && requestUrl.protocol === 'http:' ? 'http' : 'https');
  try {
    return new URL(proto + '://' + rawHost).origin;
  } catch (e) {
    return fallback;
  }
}

function getLoginLink(env, requestUrl, publicOrigin) {
  const origin = publicOrigin || (requestUrl && requestUrl.origin ? requestUrl.origin : '');
  return origin + '/login';
}

const NC_AUTH_PROXY_PATHS = new Set([
  '/api/auth/nc/login',
  '/api/auth/nc/signup/request-code',
  '/api/auth/nc/signup/verify-code',
  '/api/auth/nc/signup/set-password',
  '/api/auth/nc/password/forgot',
  '/api/auth/nc/password/verify-code',
  '/api/auth/nc/password/reset',
  '/api/auth/nc/telegram/request-link',
  '/api/auth/nc/telegram/verify',
]);

function resolveAuthReturnTo(rawReturnTo, requestUrl, publicOrigin) {
  const origin = publicOrigin || (requestUrl && requestUrl.origin ? requestUrl.origin : '');
  const fallback = origin + '/auth/callback';
  const raw = String(rawReturnTo || '').trim();
  if (!raw) return fallback;
  try {
    const parsed = new URL(raw);
    if (parsed.origin !== origin) return fallback;
    if (parsed.pathname !== '/auth/callback') return fallback;
    const next = parsed.searchParams.get('next') || '';
    return next ? fallback + '?next=' + encodeURIComponent(next) : fallback;
  } catch (e) {
    return fallback;
  }
}

function copySetCookies(fromHeaders, toHeaders) {
  if (!fromHeaders || !toHeaders) return;
  if (typeof fromHeaders.getSetCookie === 'function') {
    const list = fromHeaders.getSetCookie();
    if (Array.isArray(list) && list.length) {
      for (let i = 0; i < list.length; i += 1) {
        if (list[i]) toHeaders.append('set-cookie', list[i]);
      }
      return;
    }
  }
  const single = fromHeaders.get('set-cookie');
  if (single) toHeaders.append('set-cookie', single);
}

function authOriginOf(env) {
  const exchange = getExchangeUrl(env);
  if (exchange) {
    try { return new URL(exchange).origin; } catch (e) { /* fall through */ }
  }
  const base = String(env.AUTH_LOGIN_URL || '').trim();
  if (!base) return '';
  try { return new URL(base).origin; } catch (e) { return ''; }
}

function getExchangeUrl(env) {
  if (typeof env.AUTH_EXCHANGE_URL === 'string' && env.AUTH_EXCHANGE_URL.trim()) {
    return env.AUTH_EXCHANGE_URL.trim();
  }
  const base = String(env.AUTH_LOGIN_URL || '').trim();
  if (!base) return '';
  try {
    return new URL(base).origin + '/api/auth/nc/exchange';
  } catch (e) {
    return '';
  }
}

function pick(value, fallback) {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function resolveAbsoluteFaviconUrl(value, originOrHost) {
  const safe = safeHttpOrRelativeUrl(value);
  if (!safe) return '';
  let baseOrigin = '';
  const rawBase = String(originOrHost || '').trim();
  if (rawBase) {
    try {
      const parsedBase = new URL(rawBase.indexOf('://') >= 0 ? rawBase : 'https://' + rawBase);
      if (parsedBase.hostname) {
        const isLocal = parsedBase.hostname === 'localhost' || parsedBase.hostname === '127.0.0.1';
        baseOrigin = (isLocal ? parsedBase.protocol : 'https:') + '//' + parsedBase.host;
      }
    } catch (e) { baseOrigin = ''; }
  }
  if (safe.startsWith('/')) {
    return baseOrigin ? (baseOrigin + safe).slice(0, 500) : safe;
  }
  try {
    const u = new URL(safe);
    const isLocal = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    if (!isLocal && u.protocol === 'http:') u.protocol = 'https:';
    return u.toString().slice(0, 500);
  } catch (e) {
    return '';
  }
}

function sanitizeGradientStopsLocal(raw, fallback) {
  const list = Array.isArray(raw)
    ? raw
    : (typeof raw === 'string' && raw.trim() ? raw.split(',') : fallback);
  if (!Array.isArray(list)) return [];
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const hex = String(list[i] || '').trim().toLowerCase();
    if (HEX_COLOR_RE.test(hex)) out.push(hex);
    if (out.length >= 3) break;
  }
  return out;
}

function buildGradientCssLocal(mode, stops, angle, fallbackColor) {
  const cleanMode = mode === 'linear' || mode === 'radial' ? mode : 'solid';
  const cleanStops = sanitizeGradientStopsLocal(stops, []);
  const numeric = Number(angle);
  const cleanAngle = Number.isFinite(numeric) ? Math.max(0, Math.min(360, Math.round(numeric))) : 135;
  if (cleanMode === 'linear' && cleanStops.length >= 2) {
    return 'linear-gradient(' + cleanAngle + 'deg, ' + cleanStops.join(', ') + ')';
  }
  if (cleanMode === 'radial' && cleanStops.length >= 2) {
    return 'radial-gradient(circle at center, ' + cleanStops.join(', ') + ')';
  }
  return typeof fallbackColor === 'string' && HEX_COLOR_RE.test(fallbackColor.trim())
    ? fallbackColor.trim().toLowerCase()
    : '';
}

function sanitizeCustomThemeCssLocal(raw) {
  if (typeof raw !== 'string') return '';
  let css = raw.replace(/\0/g, '').slice(0, 4000);
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  css = css.replace(/[<>]/g, '');
  css = css.replace(/@(?:import|charset|namespace|document)\b[^;{}]*;?/gi, '');
  css = css.replace(/url\s*\(([^)]*)\)/gi, function (_m, inner) {
    const cleaned = String(inner || '').trim().replace(/^["']|["']$/g, '').trim();
    if (!cleaned || /[\s"'\\]/.test(cleaned)) return 'none';
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol === 'https:') return 'url("' + parsed.toString() + '")';
    } catch (e) { return 'none'; }
    return 'none';
  });
  function cleanDecls(block) {
    return String(block || '')
      .split(';')
      .map(function (part) { return part.trim(); })
      .filter(function (part) {
        if (!part) return false;
        const idx = part.indexOf(':');
        if (idx <= 0) return false;
        const prop = part.slice(0, idx).trim();
        const val = part.slice(idx + 1).trim();
        if (!prop || !val) return false;
        if (!/^(?:--[a-z0-9_-]+|[a-z-]+)$/i.test(prop)) return false;
        if (UNSAFE_CSS_RE.test(part)) return false;
        if (/[{}]/.test(part)) return false;
        return true;
      })
      .join(';');
  }
  if (css.indexOf('{') < 0 && css.indexOf('}') < 0) return cleanDecls(css);
  const rules = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(css)) !== null) {
    const sel = String(m[1] || '').trim().replace(/\s+/g, ' ');
    if (!sel || UNSAFE_CSS_RE.test(sel) || sel.charAt(0) === '@') continue;
    const decls = cleanDecls(m[2]);
    if (decls) rules.push(sel + '{' + decls + '}');
  }
  return rules.join('');
}

// Every colour/radius/size is re-validated here, so a bad stored value can never inject CSS.
function getThemeDesign(env) {
  const d = EMBEDDED_SITE.design || {};
  const safeColor = (val, fb) => (typeof val === 'string' && HEX_COLOR_RE.test(val) ? val : fb);
  const safeOptColor = (val) => (typeof val === 'string' && HEX_COLOR_RE.test(val.trim()) ? val.trim().toLowerCase() : '');
  const safeRadius = (val, fb) => (typeof val === 'string' && RADIUS_RE.test(val) ? val : fb);
  const safeSize = (val, fb) => (val === 'sm' || val === 'md' || val === 'lg' ? val : fb);
  const safeMode = (val) => {
    const norm = typeof val === 'string' ? val.trim().toLowerCase() : '';
    return norm === 'linear' || norm === 'radial' ? norm : 'solid';
  };
  const safeAngle = (val, fb) => {
    const numeric = Number(val);
    return Number.isFinite(numeric) ? Math.max(0, Math.min(360, Math.round(numeric))) : fb;
  };
  const safeCols = (val, fb, allowed) => {
    const numeric = Math.trunc(Number(val));
    return allowed.includes(numeric) ? numeric : fb;
  };
  const parseBool = (val, fb) => {
    if (val === undefined || val === null || val === '') return fb;
    if (val === false || val === 'false' || val === 0 || val === '0') return false;
    if (val === true || val === 'true' || val === 1 || val === '1') return true;
    return fb;
  };
  const safePosition = (val, fb) => {
    const norm = typeof val === 'string' ? val.trim().toLowerCase() : '';
    return norm === 'center' || norm === 'right' || norm === 'left' ? norm : fb;
  };
  const safeBrandNameSize = (val) => {
    const norm = typeof val === 'string' ? val.trim().toLowerCase() : '';
    return norm === 'small' || norm === 'large' ? norm : 'normal';
  };
  const safeFontStyleLocal = (val) => {
    const norm = typeof val === 'string' ? val.trim().toLowerCase() : '';
    return norm === 'geometric' || norm === 'display' || norm === 'serif' || norm === 'mono' ? norm : 'sans';
  };
  const safePostStyleLocal = (val) => {
    const norm = typeof val === 'string' ? val.trim().toLowerCase() : '';
    return norm === 'boxed' ? 'boxed' : 'seamless';
  };
  const safeNoticeDirLocal = (val) => (String(val || '').trim().toLowerCase() === 'right' ? 'right' : 'left');
  const safeNoticeSpeedLocal = (val) => {
    const norm = typeof val === 'string' ? val.trim().toLowerCase() : '';
    return norm === 'slow' || norm === 'fast' ? norm : 'normal';
  };
  const links = Array.isArray(d.socialLinks) ? d.socialLinks : [];
  return {
    siteName: pick(env.SITE_NAME, d.siteName || ''),
    tagline: pick(env.SITE_TAGLINE, d.tagline || ''),
    logoUrl: safeHttpOrRelativeUrl(pick(env.LOGO_URL, d.logoUrl || d.site_logo || '')),
    faviconUrl: safeHttpOrRelativeUrl(d.faviconUrl || d.site_favicon || ''),
    showLogo: parseBool(d.showLogo ?? d.show_logo, true),
    showFavicon: parseBool(d.showFavicon ?? d.show_favicon, true),
    logoPosition: safePosition(d.logoPosition ?? d.logo_position, 'left'),
    accountIconPosition: safePosition(d.accountIconPosition ?? d.account_icon_position, 'right'),
    accountIconColor: safeOptColor(d.accountIconColor ?? d.account_icon_color),
    accountIconBgColor: safeOptColor(d.accountIconBgColor ?? d.account_icon_bg_color),
    showSiteName: parseBool(d.showSiteName ?? d.show_site_name, true),
    showHeroHeading: parseBool(d.showHeroHeading ?? d.show_hero_heading, false),
    siteNameBold: parseBool(d.siteNameBold ?? d.site_name_bold, true),
    siteNameColor: safeColor(
      typeof (d.siteNameColor ?? d.site_name_color) === 'string'
        ? String(d.siteNameColor ?? d.site_name_color).trim()
        : '',
      ''
    ),
    siteNameMode: String(d.siteNameMode ?? d.site_name_mode ?? 'solid').trim().toLowerCase() === 'gradient' ? 'gradient' : 'solid',
    siteNameGradientStops: sanitizeGradientStopsLocal(
      d.siteNameGradientStops ?? d.site_name_gradient_stops ?? (d.siteNameGradient && d.siteNameGradient.stops) ?? (d.site_name_gradient && d.site_name_gradient.stops),
      []
    ),
    siteNameGradientAngle: safeAngle(
      d.siteNameGradientAngle ?? d.site_name_gradient_angle ?? (d.siteNameGradient && d.siteNameGradient.angle) ?? (d.site_name_gradient && d.site_name_gradient.angle),
      90
    ),
    siteNameSize: safeBrandNameSize(d.siteNameSize ?? d.site_name_size),
    siteNameFontStyle: safeFontStyleLocal(d.siteNameFontStyle ?? d.site_name_font_style),
    noticeEnabled: parseBool(d.noticeEnabled ?? d.notice_enabled, false),
    noticeMode: (['text', 'image', 'both'].includes(String(d.noticeMode ?? d.notice_mode ?? 'text').toLowerCase()) ? String(d.noticeMode ?? d.notice_mode).toLowerCase() : 'text'),
    noticeText: String(d.noticeText ?? d.notice_text ?? '').trim().slice(0, 300),
    noticeLink: (function(u){ try { var p = new URL(String(u || '').trim()); return p.protocol === 'https:' ? p.toString().slice(0, 500) : ''; } catch(e) { return ''; } })(d.noticeLink ?? d.notice_link ?? ''),
    noticeImageUrl: (function(u){ try { var p = new URL(String(u || '').trim()); return p.protocol === 'https:' ? p.toString().slice(0, 500) : ''; } catch(e) { return ''; } })(d.noticeImageUrl ?? d.notice_image_url ?? ''),
    noticeImageWidth: Math.max(16, Math.min(1200, Math.trunc(Number(d.noticeImageWidth ?? d.notice_image_width) || 120))),
    noticeImageHeight: Math.max(16, Math.min(160, Math.trunc(Number(d.noticeImageHeight ?? d.notice_image_height) || 32))),
    noticeDirection: safeNoticeDirLocal(d.noticeDirection ?? d.notice_direction),
    noticeSpeed: safeNoticeSpeedLocal(d.noticeSpeed ?? d.notice_speed),
    noticeBgColor: safeColor(d.noticeBgColor ?? d.notice_bg_color, '#0f172a'),
    noticeTextColor: safeColor(d.noticeTextColor ?? d.notice_text_color, '#f8fafc'),
    noticeSize: safeBrandNameSize(d.noticeSize ?? d.notice_size),
    noticeFontSize: Math.max(10, Math.min(28, Math.trunc(Number(d.noticeFontSize ?? d.notice_font_size) || ((d.noticeSize ?? d.notice_size) === 'small' ? 12 : ((d.noticeSize ?? d.notice_size) === 'large' ? 17 : 14))))),
    noticeBold: parseBool(d.noticeBold ?? d.notice_bold, false),
    noticeFontWeight: ([400, 500, 600, 700, 800].includes(Math.trunc(Number(d.noticeFontWeight ?? d.notice_font_weight))) ? Math.trunc(Number(d.noticeFontWeight ?? d.notice_font_weight)) : (parseBool(d.noticeBold ?? d.notice_bold, false) ? 700 : 500)),
    noticeFontStyle: safeFontStyleLocal(d.noticeFontStyle ?? d.notice_font_style),
    categoryDisplayMode: (['text', 'icon', 'image', 'icon_text', 'image_text'].includes(String(d.categoryDisplayMode ?? d.category_display_mode ?? 'text').toLowerCase()) ? String(d.categoryDisplayMode ?? d.category_display_mode).toLowerCase() : 'text'),
    categoryDesktopMax: (function(v){ var n = Math.trunc(Number(v)); return Number.isFinite(n) && n >= 1 ? n : 8; })(d.categoryDesktopMax ?? d.category_desktop_max),
    categoryMobileMax: (function(v){ var n = Math.trunc(Number(v)); return Number.isFinite(n) && v !== '' && v !== undefined && v !== null && n >= 0 ? n : 3; })(d.categoryMobileMax ?? d.category_mobile_max),
    categoryShowNamesDesktop: parseBool(d.categoryShowNamesDesktop ?? d.category_show_names_desktop, true),
    categoryShowNamesMobile: parseBool(d.categoryShowNamesMobile ?? d.category_show_names_mobile, true),
    categoryTextColor: safeOptColor(d.categoryTextColor ?? d.category_text_color),
    categoryFontSize: Math.max(12, Math.min(20, Math.trunc(Number(d.categoryFontSize ?? d.category_font_size) || 14))),
    categoryIconPosition: (function(v){ var s = String(v || 'left').trim().toLowerCase(); return ['top', 'bottom', 'left', 'right'].includes(s) ? s : 'left'; })(d.categoryIconPosition ?? d.category_icon_position),
    categoryIconSize: Math.max(12, Math.min(48, Math.trunc(Number(d.categoryIconSize ?? d.category_icon_size) || 18))),
    adBannersEnabled: parseBool(d.adBannersEnabled ?? d.ad_banners_enabled, false),
    adBanners: (function(arr){
      if (!Array.isArray(arr)) return [];
      var out = [];
      for (var i = 0; i < arr.length; i++) {
        var r = arr[i];
        if (!r || typeof r !== 'object') continue;
        var img = '';
        try { var p = new URL(String(r.image_url ?? r.imageUrl ?? '').trim()); if (p.protocol === 'https:') img = p.toString().slice(0, 500); } catch(e) {}
        if (!img) continue;
        var lnk = '';
        try { var q = new URL(String(r.link_url ?? r.linkUrl ?? '').trim()); if (q.protocol === 'https:') lnk = q.toString().slice(0, 500); } catch(e) {}
        out.push({
          id: String(r.id || ('banner_' + (i + 1))).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || ('banner_' + (i + 1)),
          image_url: img,
          link_url: lnk,
          alt: String(r.alt || '').trim().slice(0, 120),
          order_index: Number.isFinite(Number(r.order_index ?? r.order)) && Number(r.order_index ?? r.order) >= 1 ? Math.trunc(Number(r.order_index ?? r.order)) : (i + 1),
        });
      }
      return out.sort(function(a, b){ return a.order_index - b.order_index; });
    })(d.adBanners ?? d.ad_banners),
    adBannersDirection: (function(v){ var s = String(v || 'ltr').trim().toLowerCase(); return (s === 'rtl' || s === 'right-to-left' || s === 'right') ? 'rtl' : 'ltr'; })(d.adBannersDirection ?? d.ad_banners_direction),
    adBannersIntervalSec: (function(v){ var n = Math.trunc(Number(v)); return [2, 3, 5, 7, 10].includes(n) ? n : 5; })(d.adBannersIntervalSec ?? d.ad_banners_interval_sec),
    adBannersPauseOnHover: parseBool(d.adBannersPauseOnHover ?? d.ad_banners_pause_on_hover, true),
    featuredCategoriesEnabled: parseBool(d.featuredCategoriesEnabled ?? d.featured_categories_enabled, true),
    featuredCategoriesTitle: String(d.featuredCategoriesTitle ?? d.featured_categories_title ?? 'Featured Categories').trim().slice(0, 80) || 'Featured Categories',
    featuredCategoriesAutoSlide: parseBool(d.featuredCategoriesAutoSlide ?? d.featured_categories_auto_slide, false),
    homepageRows: (function(arr){
      if (!Array.isArray(arr)) return [];
      var out = [];
      var seen = {};
      for (var i = 0; i < Math.min(arr.length, 30); i++) {
        var r = arr[i];
        if (!r || typeof r !== 'object') continue;
        var rid = String(r.id || ('row_' + (i + 1))).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || ('row_' + (i + 1));
        if (seen[rid]) rid = rid + '_' + (i + 1);
        seen[rid] = true;
        var pids = [];
        var srcIds = Array.isArray(r.post_ids) ? r.post_ids : (Array.isArray(r.postIds) ? r.postIds : []);
        for (var j = 0; j < srcIds.length && pids.length < 60; j++) {
          var pid = String(srcIds[j] || '').trim().slice(0, 120);
          if (pid && pids.indexOf(pid) === -1) pids.push(pid);
        }
        var iv = Math.trunc(Number(r.interval_sec ?? r.intervalSec));
        out.push({
          id: rid,
          title: String(r.title || '').trim().slice(0, 100),
          post_ids: pids,
          mode: String(r.mode || 'grid').trim().toLowerCase() === 'slider' ? 'slider' : 'grid',
          auto_slide: parseBool(r.auto_slide ?? r.autoSlide, false),
          interval_sec: [3, 5, 7].includes(iv) ? iv : 5,
          enabled: parseBool(r.enabled, true),
        });
      }
      return out;
    })(d.homepageRows ?? d.homepage_rows),
    postStyle: safePostStyleLocal(d.postStyle ?? d.post_style),
    edtechCarousel: parseBool(d.edtechCarousel ?? d.edtech_carousel, false),
    footerNote: d.footerNote || '',
    primaryColor: safeColor(d.primaryColor, '#10b981'),
    bgColor: safeColor(d.bgColor, '#050505'),
    headerBgColor: safeOptColor(d.headerBgColor ?? d.header_bg_color),
    footerBgColor: safeOptColor(d.footerBgColor ?? d.footer_bg_color),
    cardBgColor: safeColor(d.cardBgColor, '#111113'),
    textColor: safeColor(d.textColor, '#f4f4f5'),
    btnTextColor: safeColor(d.btnTextColor, '#050505'),
    bgMode: safeMode(d.bgMode ?? d.bg_mode ?? d.page_bg_mode),
    bgGradientStops: sanitizeGradientStopsLocal(
      d.bgGradientStops ?? d.bg_gradient_stops ?? (d.page_gradient && d.page_gradient.stops),
      ['#050505', '#0f172a']
    ),
    bgGradientAngle: safeAngle(
      d.bgGradientAngle ?? d.bg_gradient_angle ?? (d.page_gradient && d.page_gradient.angle),
      135
    ),
    headerBgMode: safeMode(d.headerBgMode ?? d.header_bg_mode),
    headerBgGradientStops: sanitizeGradientStopsLocal(
      d.headerBgGradientStops ?? d.header_bg_gradient_stops ?? (d.header_gradient && d.header_gradient.stops),
      []
    ),
    headerBgGradientAngle: safeAngle(
      d.headerBgGradientAngle ?? d.header_bg_gradient_angle ?? (d.header_gradient && d.header_gradient.angle),
      90
    ),
    footerBgMode: safeMode(d.footerBgMode ?? d.footer_bg_mode),
    footerBgGradientStops: sanitizeGradientStopsLocal(
      d.footerBgGradientStops ?? d.footer_bg_gradient_stops ?? (d.footer_gradient && d.footer_gradient.stops),
      []
    ),
    footerBgGradientAngle: safeAngle(
      d.footerBgGradientAngle ?? d.footer_bg_gradient_angle ?? (d.footer_gradient && d.footer_gradient.angle),
      90
    ),
    customThemeCss: sanitizeCustomThemeCssLocal(d.customThemeCss ?? d.custom_theme_css ?? ''),
    btnRadius: safeRadius(d.btnRadius, '10px'),
    cardRadius: safeRadius(d.cardRadius, '14px'),
    btnSize: safeSize(d.btnSize, 'md'),
    textSize: safeSize(d.textSize, 'md'),
    cardSize: safeSize(d.cardSize, 'md'),
    mobileCols: safeCols(d.mobileCols, 2, [1, 2, 3]),
    desktopCols: safeCols(d.desktopCols, 3, [2, 3, 4, 5, 6]),
    orderAccessLabel: d.orderAccessLabel || 'Order Access',
    orderAccessUrl: pick(env.ORDER_ACCESS_URL, d.orderAccessUrl || ''),
    orderAccessEnabled: d.orderAccessEnabled === true,
    socialLinks: links
      .filter((item) => item && item.label && item.url)
      .map((item) => ({ label: String(item.label).slice(0, 40), url: String(item.url).slice(0, 500) })),
    categories: Array.isArray(d.categories) ? d.categories : [],
  };
}

const FONT_STACKS_RUNTIME = {
  sans: "system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",
  geometric: "'Avenir Next','Montserrat','Century Gothic','Trebuchet MS',sans-serif",
  display: "'Impact','Arial Black','Franklin Gothic Heavy',system-ui,sans-serif",
  serif: "Georgia,'Times New Roman',Cambria,serif",
  mono: "ui-monospace,'SFMono-Regular',Menlo,Consolas,monospace",
};

function fontStackFor(styleKey) {
  const k = String(styleKey || 'sans').trim().toLowerCase();
  return FONT_STACKS_RUNTIME[k] || FONT_STACKS_RUNTIME.sans;
}

function themeVars(design) {
  const pageBg = buildGradientCssLocal(design.bgMode, design.bgGradientStops, design.bgGradientAngle, design.bgColor) || design.bgColor;
  const headerBg = buildGradientCssLocal(design.headerBgMode, design.headerBgGradientStops, design.headerBgGradientAngle, design.headerBgColor || '') || design.headerBgColor || design.bgColor;
  const footerBg = buildGradientCssLocal(design.footerBgMode, design.footerBgGradientStops, design.footerBgGradientAngle, design.footerBgColor || '') || design.footerBgColor || design.bgColor;
  const acctColor = HEX_COLOR_RE.test(design.accountIconColor || '') ? design.accountIconColor : '';
  const acctBg = HEX_COLOR_RE.test(design.accountIconBgColor || '') ? design.accountIconBgColor : '';
  return ':root{'
    + '--primary:' + design.primaryColor + ';'
    + '--bg:' + design.bgColor + ';'
    + '--bg-paint:' + pageBg + ';'
    + '--header-bg:' + headerBg + ';'
    + '--footer-bg:' + footerBg + ';'
    + '--card:' + design.cardBgColor + ';'
    + '--text:' + design.textColor + ';'
    + '--btn-text:' + design.btnTextColor + ';'
    + (acctColor ? '--acct-icon-color:' + acctColor + ';' : '')
    + (acctBg ? '--acct-icon-bg:' + acctBg + ';--acct-icon-border:' + acctBg + ';' : '')
    + '--radius-btn:' + design.btnRadius + ';'
    + '--radius-card:' + design.cardRadius + ';'
    + '--btn-padding:' + BUTTON_PADDING[design.btnSize] + ';'
    + '--btn-font:' + BUTTON_FONT[design.btnSize] + ';'
    + '--font-base:' + TEXT_FONT[design.textSize] + ';'
    + '--card-min:' + CARD_MIN[design.cardSize] + ';'
    + '--cols-mobile:' + design.mobileCols + ';'
    + '--cols-desktop:' + design.desktopCols + ';'
    + '}';
}

function customThemeCssBlock(design) {
  const safe = sanitizeCustomThemeCssLocal(design && design.customThemeCss);
  if (!safe) return '';
  return safe.indexOf('{') >= 0 ? safe : ':root{' + safe + '}';
}
`;
const RUNTIME_SOURCE_DATA = String.raw`
async function readBrandKvJson(env, key, fallback) {
  const kv = env && env.BRAND_KV;
  if (!kv || !key || typeof kv.get !== 'function') return fallback;
  try {
    const raw = await kv.get(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed !== undefined && parsed !== null ? parsed : fallback;
  } catch (e) {
    return fallback;
  }
}

async function readPostsFromBrandKv(env, requestedCategory, includeHidden) {
  const brand = String((env && env.BRAND_UNIQUE_CODE) || '').trim();
  if (!brand || !(env && env.BRAND_KV)) return null;
  const rawCats = await readBrandKvJson(env, 'posts_cats:' + brand, []);
  const categories = Array.isArray(rawCats) ? rawCats : [];
  let rows = [];
  if (requestedCategory) {
    const catList = await readBrandKvJson(env, 'posts_index:' + brand + ':' + requestedCategory, []);
    rows = Array.isArray(catList) ? catList : [];
  } else if (categories.length) {
    const seen = {};
    for (let i = 0; i < categories.length; i += 1) {
      const cat = String(categories[i] || '').trim().toLowerCase() || 'general';
      const list = await readBrandKvJson(env, 'posts_index:' + brand + ':' + cat, []);
      if (!Array.isArray(list)) continue;
      for (let j = 0; j < list.length; j += 1) {
        const item = list[j];
        if (!item || !item.slug) continue;
        const k = (item.category || cat) + ':' + item.slug;
        if (seen[k]) continue;
        seen[k] = true;
        rows.push(Object.assign({}, item, { category: item.category || cat }));
      }
    }
  } else {
    const legacy = await readBrandKvJson(env, 'posts_index:' + brand, []);
    rows = Array.isArray(legacy) ? legacy : [];
  }
  const posts = includeHidden ? sortPosts(rows) : publicPosts(rows);
  return { ok: true, category: requestedCategory || '', categories: categories, posts: posts };
}

async function readSinglePostFromBrandKv(env, category, slug) {
  const brand = String((env && env.BRAND_UNIQUE_CODE) || '').trim();
  if (!brand || !slug || !(env && env.BRAND_KV)) return null;
  let post = null;
  if (category) {
    post = await readBrandKvJson(env, 'post:' + brand + ':' + category + ':' + slug, null);
  }
  if (!post) {
    const rawCats = await readBrandKvJson(env, 'posts_cats:' + brand, []);
    const categories = Array.isArray(rawCats) ? rawCats : [];
    for (let i = 0; i < categories.length; i += 1) {
      const cat = String(categories[i] || '').trim().toLowerCase() || 'general';
      post = await readBrandKvJson(env, 'post:' + brand + ':' + cat + ':' + slug, null);
      if (post) break;
    }
  }
  if (!post) post = await readBrandKvJson(env, 'post:' + brand + ':' + slug, null);
  return post ? { ok: true, post: post } : null;
}

async function readBrandFromKv(env) {
  const brand = String((env && env.BRAND_UNIQUE_CODE) || '').trim();
  if (!brand || !(env && env.BRAND_KV)) return null;
  const record = await readBrandKvJson(env, 'brand:' + brand, null);
  if (!record || typeof record !== 'object') return null;
  return {
    ok: true,
    brand: {
      brand_unique_code: brand,
      site_type: getSiteType(env),
      name: record.name || record.site_name || brand,
      logo_url: record.logo_url || '',
    },
  };
}

async function readFromBrandKvFallback(env, path) {
  if (!(env && env.BRAND_KV) || !(env && env.BRAND_UNIQUE_CODE)) return null;
  try {
    const parsed = new URL(path, 'https://cache.internal');
    if (parsed.pathname === '/api/nc/v1/posts') {
      const cat = String(parsed.searchParams.get('category') || '').trim().toLowerCase();
      const includeHidden = parsed.searchParams.get('include_hidden') === '1';
      return await readPostsFromBrandKv(env, cat, includeHidden);
    }
    if (parsed.pathname.indexOf('/api/nc/v1/posts/') === 0) {
      const parts = parsed.pathname.slice('/api/nc/v1/posts/'.length).split('/').filter(Boolean);
      if (parts.length === 2) return await readSinglePostFromBrandKv(env, decodeURIComponent(parts[0]).toLowerCase(), decodeURIComponent(parts[1]).toLowerCase());
      if (parts.length === 1) return await readSinglePostFromBrandKv(env, '', decodeURIComponent(parts[0]).toLowerCase());
    }
    if (parsed.pathname === '/api/nc/v1/brand') {
      return await readBrandFromKv(env);
    }
  } catch (e) {}
  return null;
}

async function fetchMiddleData(env, path, ctx) {
  const base = getMiddleBase(env);
  if (!base || !env.BRAND_UNIQUE_CODE || !env.WORKER_API_KEY) {
    return await readFromBrandKvFallback(env, path);
  }

  const cacheUrl = new URL('/__cache' + path, 'https://cache.internal');
  const cache = caches.default;
  const cached = await cache.match(cacheUrl);
  if (cached) {
    try { return await cached.json(); } catch (e) {}
  }

  let upstream = null;
  try {
    upstream = await fetch(base + path, {
      headers: {
        'x-brand-code': env.BRAND_UNIQUE_CODE,
        'x-worker-key': env.WORKER_API_KEY,
        accept: 'application/json',
      },
    });
  } catch (e) {
    upstream = null;
  }
  if (!upstream || !upstream.ok) {
    return await readFromBrandKvFallback(env, path);
  }
  const payload = await upstream.json();
  const toCache = new Response(JSON.stringify(payload), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=' + CACHE_TTL_SECONDS,
    },
  });
  if (ctx && ctx.waitUntil) ctx.waitUntil(cache.put(cacheUrl, toCache));
  else await cache.put(cacheUrl, toCache);
  return payload;
}

async function purgeCaches(paths) {
  const list = paths || ['/api/nc/v1/posts', '/api/nc/v1/brand'];
  const cache = caches.default;
  for (const p of list) {
    await cache.delete(new URL('/__cache' + p, 'https://cache.internal'));
  }
}

// posts_index rows are serial ordered; hidden posts are never rendered in the public feed.
function postSerial(post) {
  const raw = post && post.serial !== undefined && post.serial !== null
    ? post.serial
    : (post ? (post.position !== undefined && post.position !== null ? post.position : post.order) : null);
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : Number.MAX_SAFE_INTEGER;
}

function sortPosts(posts) {
  const list = Array.isArray(posts) ? posts.slice() : [];
  return list.sort((a, b) => {
    const na = postSerial(a);
    const nb = postSerial(b);
    if (na !== nb) return na - nb;
    return String(a && a.slug ? a.slug : '').localeCompare(String(b && b.slug ? b.slug : ''));
  });
}

function publicPosts(posts) {
  return sortPosts(posts).filter((post) => (
    post
    && !(post.is_custom_page === true && (post.isHidden === true || post.is_private === true))
    && !(post.isHidden === true && post.is_custom_page !== false)
    && String(post.status || 'published').toLowerCase() !== 'draft'
    && post.show_on_home !== false
  ));
}

function postThumb(post) {
  return (post && (post.thumb_url || post.thumb || post.og_image)) || '';
}

function postType(post) {
  return (post && (post.type || post.product_type)) || 'digital';
}

// Gadget authenticity badge — shown on the product card and the product/checkout page so a
// buyer always sees Original / Master Copy / Copy before ordering.
const AUTHENTICITY_LABELS = { original: 'Original', master_copy: 'Master Copy', copy: 'Copy' };

function authenticityBadge(post) {
  const type = String((post && (post.type || post.product_type)) || '').trim().toLowerCase();
  if (type !== 'gadget') return '';
  const label = AUTHENTICITY_LABELS[String((post && post.authenticity_type) || '').trim().toLowerCase()];
  if (!label) return '';
  return '<span class="auth-badge" title="Authenticity declaration">' + escHtml(label) + '</span>';
}

function stockBadge(post) {
  const stock = Number(post && post.stock);
  if (!Number.isFinite(stock) || stock < 0) return '';
  if (stock === 0) return '<span class="stock-badge out">Out of Stock</span>';
  if (stock <= 5) return '<span class="stock-badge low">Only ' + escHtml(stock) + ' left</span>';
  return '';
}

// Review/rating display — the SAME style as the existing post cards
// (authenticity + stock badges, then price). Designer posts carry the
// rating fields; older posts simply omit it.
function ratingBadge(post) {
  const rating = Number(post && post.rating);
  if (!Number.isFinite(rating) || rating <= 0) return '';
  const count = Number(post && post.rating_count);
  const stars = '★★★★★'.slice(0, Math.max(0, Math.min(5, Math.round(rating))));
  const label = rating.toFixed(1) + (Number.isFinite(count) && count > 0 ? ' (' + escHtml(count) + ')' : '');
  return '<span class="rating-badge" title="Customer rating"><span aria-hidden="true">' + stars + '</span> ' + escHtml(label) + '</span>';
}

function viewsBadge(post, forceShow) {
  if (!post || post.show_views === false) return '';
  const raw = Number(post.views_count);
  const count = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
  if (!forceShow && count <= 0) return '';
  const unit = count === 1 ? 'view' : 'views';
  const slugAttr = forceShow && post.slug ? ' data-sa-views-slug="' + escHtml(String(post.slug)) + '"' : '';
  return '<span class="views-badge" title="Total views"' + slugAttr + '><span aria-hidden="true">&#128065;</span> <span data-sa-views-num>' + escHtml(String(count)) + '</span> ' + unit + '</span>';
}

// Prompt 6 — shared SAFE block renderer. The Designer Studio preview and the
// published No-Code storefront render the exact same HTML from
// the post design_blocks. Every value is escaped, every href goes through
// safeUrl, and custom_safe_code is inserted ONLY after the server-side
// validator has approved it (script/handlers/global CSS never reach here).
// Showcase blocks render catalog links from the post index data the caller
// passes in catalogBySlug — prices/ratings are never invented here.
function designerShapeStyle(post) {
  const shape = post && post.shape && typeof post.shape === 'object' ? post.shape : null;
  if (!shape) return '';
  if (shape.shape === 'circle') return 'border-radius:50%;clip-path:circle(50% at 50% 50%);object-fit:cover;';
  const pct = Number(shape.radius_pct);
  if (shape.shape === 'round' && Number.isFinite(pct) && pct > 0) {
    return 'border-radius:' + Math.min(50, pct) + '%;object-fit:cover;';
  }
  return '';
}

function designerBlockHtml(block, catalogBySlug) {
  if (!block || typeof block !== 'object') return '';
  const type = String(block.type || 'post_body');
  const heading = block.heading ? '<h2>' + escHtml(block.heading) + '</h2>' : '';
  const sub = block.subheading ? '<p class="muted">' + escHtml(block.subheading) + '</p>' : '';
  const body = block.body ? '<div style="white-space:pre-wrap">' + escHtml(block.body) + '</div>' : '';
  const cta = block.cta_url
    ? '<div class="row" style="margin-top:12px"><a class="btn-primary" href="' + escHtml(safeUrl(block.cta_url)) + '" target="_blank" rel="noopener noreferrer">' + escHtml(block.cta_label || 'Learn more') + '</a></div>'
    : '';
  const img = block.image_url
    ? '<img src="' + escHtml(safeUrl(block.image_url)) + '" alt="' + escHtml(block.image_alt || block.heading || '') + '" loading="lazy" style="max-width:100%;' + designerShapeStyle({ shape: block.shape }) + '" />'
    : '';
  if (type === 'hero') return '<section class="p6-hero">' + img + heading + sub + body + cta + '</section>';
  if (type === 'feature_grid') {
    const cols = Math.min(4, Math.max(1, Number(block.columns) || 3));
    const items = (Array.isArray(block.items) ? block.items : []).map((item) => '<div class="p6-feature">' + escHtml(item) + '</div>').join('');
    return '<section class="p6-section">' + heading + sub + '<div class="p6-grid" style="--p6-cols:' + cols + '">' + items + '</div>' + body + '</section>';
  }
  if (type === 'testimonial') {
    const stars = '★★★★★'.slice(0, Math.max(0, Math.min(5, Math.round(Number(block.rating) || 0))));
    const who = block.author ? '<div class="muted">' + escHtml(block.author) + (block.role ? ' — ' + escHtml(block.role) : '') + '</div>' : '';
    return '<section class="p6-section"><blockquote>' + escHtml(block.body || '') + '</blockquote>' + (stars ? '<div class="rating-badge">' + stars + '</div>' : '') + who + '</section>';
  }
  if (type === 'pricing') {
    const price = Number(block.price) > 0 ? '<p class="price">' + escHtml(block.price) + ' ' + escHtml(block.currency || 'BDT') + '</p>' : '';
    return '<section class="p6-section">' + heading + price + body + cta + '</section>';
  }
  if (type === 'faq') {
    const faqs = (Array.isArray(block.faqs) ? block.faqs : []).map((faq) => '<details><summary>' + escHtml(faq.q || '') + '</summary><p>' + escHtml(faq.a || '') + '</p></details>').join('');
    return '<section class="p6-section">' + heading + faqs + '</section>';
  }
  if (type === 'cta') return '<section class="p6-cta">' + heading + sub + body + cta + '</section>';
  if (type === 'product_showcase' || type === 'course_showcase') {
    const cols = Math.min(4, Math.max(1, Number(block.columns) || 3));
    const slugs = Array.isArray(block.item_slugs) ? block.item_slugs : [];
    const cards = slugs.map((slug) => {
      const item = catalogBySlug && catalogBySlug[slug] ? catalogBySlug[slug] : null;
      if (!item) return '';
      return '<a class="card" href="' + escHtml(postHref(item)) + '"><div class="card-body"><h3>' + escHtml(item.title || slug) + '</h3>'
        + ratingBadge(item)
        + (Number(item.price) > 0 ? '<div class="price">' + escHtml(item.price) + '</div>' : '') + '</div></a>';
    }).join('');
    return '<section class="p6-section">' + heading + sub + '<div class="p6-grid" style="--p6-cols:' + cols + '">' + cards + '</div></section>';
  }
  if (type === 'custom_safe_code') {
    // Server-validated sandboxed markup. Rendered inside an isolated
    // container class; the validator already rejected script/handlers/
    // global CSS/non-social iframes before this record was published.
    return '<section class="p6-safe">' + String(block.code || '') + '</section>';
  }
  return '<section class="p6-section">' + img + heading + sub + body + cta + '</section>';
}

function renderDesignBlocks(post, catalogBySlug) {
  const blocks = post && Array.isArray(post.design_blocks) ? post.design_blocks : [];
  if (!blocks.length) return '';
  const rank = { top: 0, middle: 1, bottom: 2 };
  const ordered = blocks.map((block, index) => ({ block: block, index: index }))
    .sort((a, b) => ((rank[a.block && a.block.placement] !== undefined ? rank[a.block.placement] : 1) - (rank[b.block && b.block.placement] !== undefined ? rank[b.block.placement] : 1)) || a.index - b.index)
    .map((entry) => entry.block);
  return ordered.map((block) => designerBlockHtml(block, catalogBySlug || {})).join('');
}

function postHref(post) {
  return '/category/' + encodeURIComponent((post && post.category) || 'general')
    + '/' + encodeURIComponent((post && post.slug) || '');
}

function renderCardHtml(post, index) {
  // Card cover strictly uses the Thumbnail slot only (never falls back to OG/inside images).
  const cardThumb = (post && (post.thumb_url || post.thumb)) || '';
  const aspect = ['1:1', '4:3', '4:5', 'auto'].includes(String(post.card_aspect || '')) ? String(post.card_aspect) : '4:3';
  const aspectCls = ' thumb-aspect-' + aspect.replace(':', '-');
  const isContain = aspect === 'auto' || String(post.card_fit || '').toLowerCase() === 'contain';
  const fitCls = isContain ? ' thumb-fit-contain' : '';
  const showCardTitle = post.show_card_title !== false && Boolean(post.title);
  const actionMode = ['buy_now', 'enroll_now', 'custom'].includes(String(post.card_action_mode || '').toLowerCase())
    ? String(post.card_action_mode).toLowerCase()
    : 'none';
  const actionLabel = actionMode === 'buy_now'
    ? 'Buy Now'
    : actionMode === 'enroll_now'
      ? 'Enroll Now'
      : actionMode === 'custom'
        ? (String(post.card_action_label || '').trim().slice(0, 40) || 'Open')
        : '';
  const cardAnimMap = {
    'fade-up': ' sa-card-fade-up',
    'slide-left': ' sa-card-slide-left',
    'slide-right': ' sa-card-slide-right',
    'hover-lift': ' sa-card-hover-lift',
    'zoom-soft': ' sa-card-zoom-soft',
    'glow-border': ' sa-card-glow-border',
  };
  const cardAnimCls = cardAnimMap[String(post.card_animation || '').toLowerCase()] || '';
  const badgesHtml = authenticityBadge(post) + stockBadge(post) + ratingBadge(post) + viewsBadge(post, false);
  const priceHtml = Number(post.price) > 0 ? '<div class="price">' + escHtml(post.price) + '</div>' : '';
  const hasBody = showCardTitle || badgesHtml || priceHtml || actionLabel;
  return '<a class="card' + cardAnimCls + '" style="--i:' + index + '" href="' + escHtml(postHref(post)) + '">'
    + '<div class="thumb' + aspectCls + fitCls + '">' + (cardThumb
      ? '<img src="' + escHtml(safeUrl(cardThumb)) + '" alt="' + escHtml(post.title || '') + '" loading="lazy" />'
      : '<span class="thumb-fallback" style="font-size:.82rem">No cover</span>') + '</div>'
    + (hasBody
      ? '<div class="card-body">'
        + (showCardTitle ? '<h3>' + escHtml(post.title) + '</h3>' : '')
        + badgesHtml
        + priceHtml
        + (actionLabel ? '<span class="btn-primary" style="margin-top:auto">' + escHtml(actionLabel) + '</span>' : '')
        + '</div>'
      : '')
    + '</a>';
}

function renderCards(posts, emptyMessage, design) {
  const list = publicPosts(posts);
  if (!list.length) return emptyMessage ? '<div class="empty">' + escHtml(emptyMessage) + '</div>' : '';
  const styleClass = (design && design.postStyle === 'boxed') ? 'grid-boxed' : 'grid-seamless';
  const carouselClass = (design && design.edtechCarousel === true) ? ' grid-carousel' : '';
  return '<div class="grid ' + styleClass + carouselClass + '">' + list.map((post, index) => renderCardHtml(post, index)).join('') + '</div>';
}

function resolveSiteTitleLocal(design, hostname) {
  const site = String((design && design.siteName) || '').trim();
  if (site) return site;
  const host = String(hostname || '').trim().toLowerCase().replace(/:\d+$/, '');
  if (!host) return '';
  const suffix = '.socialagent.site';
  if (host.endsWith(suffix)) {
    const prefix = host.slice(0, -suffix.length);
    if (prefix) return prefix;
  }
  return host;
}

function withSiteTitle(label, design, hostname) {
  const site = resolveSiteTitleLocal(design, hostname);
  const base = String(label || '').trim();
  if (base && site) return base + ' — ' + site;
  if (base) return base;
  return site;
}

function stripPlainExcerpt(raw, maxLen) {
  const limit = Number.isFinite(Number(maxLen)) ? Math.max(10, Math.floor(Number(maxLen))) : 160;
  const text = String(raw === null || raw === undefined ? '' : raw)
    .replace(/<\s*(script|style)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[#*_\x60>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  return text.length > limit ? text.slice(0, limit).trim() : text;
}

function serializeJsonLdSafe(data) {
  if (!data || typeof data !== 'object') return '';
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function renderStarsText(rating) {
  const n = Math.max(0, Math.min(5, Math.round(Number(rating) || 0)));
  return '★★★★★'.slice(0, n) + '☆☆☆☆☆'.slice(0, 5 - n);
}

function renderReviewsSection(opts) {
  if (!opts || opts.enabled === false) return '';
  const targetType = opts.targetType === 'course' ? 'course' : (opts.targetType === 'page' ? 'page' : 'post');
  const targetId = String(opts.targetId || '').trim().toLowerCase();
  if (!targetId) return '';
  const reviews = Array.isArray(opts.reviews) ? opts.reviews : [];
  const count = Number.isFinite(Number(opts.reviewCount)) ? Math.max(0, Math.floor(Number(opts.reviewCount))) : reviews.length;
  const avg = Number.isFinite(Number(opts.averageRating)) ? Number(opts.averageRating) : 0;
  const authed = Boolean(opts.sessionToken);
  const loginHref = String(opts.loginHref || '/login');
  const listHtml = reviews.length
    ? reviews.map((r) => {
      const stars = renderStarsText(r.rating);
      const dateStr = r.created_at ? String(r.created_at).slice(0, 10) : '';
      return '<article class="sa-rev-card">'
        + '<div class="sa-rev-head">'
        + '<div class="sa-rev-who"><strong>' + escHtml(r.reviewer_name || 'Verified Customer') + '</strong>'
        + ' <span class="sa-rev-verified">&#10003; Verified Purchase</span></div>'
        + '<span class="sa-rev-stars" aria-label="' + escHtml(String(r.rating || 5)) + ' out of 5 stars">' + stars + '</span>'
        + '</div>'
        + '<p class="sa-rev-body">' + escHtml(String(r.comment || '')) + '</p>'
        + (dateStr ? '<div class="sa-rev-date">' + escHtml(dateStr) + '</div>' : '')
        + '</article>';
    }).join('')
    : '<p class="muted" id="saRevEmpty">No verified reviews yet. Be the first verified buyer to leave a review.</p>';
  const summaryHtml = count > 0
    ? '<span class="sa-rev-avg">&#9733; ' + escHtml(avg.toFixed(1)) + '</span> <span class="muted">(' + escHtml(String(count)) + ' verified ' + (count === 1 ? 'review' : 'reviews') + ')</span>'
    : '<span class="muted">Verified Purchase Reviews</span>';
  const formHtml = authed
    ? '<form class="sa-rev-form" id="saRevForm">'
      + '<div class="sa-rev-grid">'
      + '<div><label for="saRevRating">Rating (1-5)</label><select id="saRevRating" name="rating" required>'
      + '<option value="5">5 ★ — Excellent</option><option value="4">4 ★ — Good</option><option value="3">3 ★ — Average</option>'
      + '<option value="2">2 ★ — Poor</option><option value="1">1 ★ — Bad</option></select></div>'
      + '<div><label for="saRevInvoice">Paid Invoice ID *</label><input id="saRevInvoice" name="invoice_id" placeholder="INV-..." required maxlength="80" /></div>'
      + '<div><label for="saRevName">Display Name (public)</label><input id="saRevName" name="reviewer_name" placeholder="Your first name" maxlength="60" /></div>'
      + '</div>'
      + '<div style="margin-top:8px"><label for="saRevComment">Your Review *</label>'
      + '<textarea id="saRevComment" name="comment" rows="3" maxlength="1000" required placeholder="Share your honest experience with this purchase..."></textarea></div>'
      + '<div class="row" style="margin-top:10px;justify-content:space-between">'
      + '<button type="submit" class="btn-primary" id="saRevSubmit">Submit Verified Review</button>'
      + '<span class="muted" style="font-size:.78rem">Only paid invoices for this item are accepted. No email or phone is shown publicly.</span>'
      + '</div>'
      + '<div class="sa-rev-msg" id="saRevMsg" aria-live="polite"></div>'
      + '</form>'
    : '<div class="sa-rev-signin"><span class="muted">Bought this item? Sign in with your account and paid Invoice ID to post a Verified Purchase review.</span> '
      + '<a class="btn-ghost" href="' + escHtml(safeUrl(loginHref)) + '">Sign In to Review</a></div>';
  const scriptHtml = '<script>(function(){'
    + 'var sec=document.getElementById("sa-reviews");if(!sec)return;'
    + 'var tt=' + JSON.stringify(targetType) + ',tid=' + JSON.stringify(targetId) + ';'
    + 'var list=document.getElementById("saRevList"),sum=document.getElementById("saRevSum");'
    + 'function esc(v){return String(v===null||v===undefined?"":v).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/\'/g,"&#39;");}'
    + 'function stars(n){var k=Math.max(0,Math.min(5,Math.round(Number(n)||0)));return "★★★★★".slice(0,k)+"☆☆☆☆☆".slice(0,5-k);}'
    + 'function renderList(data){if(!list||!data)return;'
    + 'if(sum&&data.review_count>0){sum.innerHTML="<span class=\\"sa-rev-avg\\">&#9733; "+esc(Number(data.average_rating||0).toFixed(1))+"</span> <span class=\\"muted\\">("+esc(String(data.review_count))+" verified "+(data.review_count===1?"review":"reviews")+")</span>";}'
    + 'var arr=Array.isArray(data.reviews)?data.reviews:[];'
    + 'if(!arr.length)return;'
    + 'list.innerHTML=arr.map(function(r){var d=r.created_at?String(r.created_at).slice(0,10):"";'
    + 'return "<article class=\\"sa-rev-card\\"><div class=\\"sa-rev-head\\"><div class=\\"sa-rev-who\\"><strong>"+esc(r.reviewer_name||"Verified Customer")+"</strong> <span class=\\"sa-rev-verified\\">&#10003; Verified Purchase</span></div><span class=\\"sa-rev-stars\\">"+stars(r.rating)+"</span></div><p class=\\"sa-rev-body\\">"+esc(r.comment||"")+"</p>"+(d?"<div class=\\"sa-rev-date\\">"+esc(d)+"</div>":"")+"</article>";}).join("");}'
    + 'fetch("/__sa_reviews?target_type="+encodeURIComponent(tt)+"&target_id="+encodeURIComponent(tid),{credentials:"same-origin"})'
    + '.then(function(r){return r.ok?r.json():null;}).then(function(d){if(d&&d.ok){if(d.reviews_enabled===false){sec.hidden=true;return;}renderList(d);}}).catch(function(){});'
    + 'var form=document.getElementById("saRevForm"),msg=document.getElementById("saRevMsg"),btn=document.getElementById("saRevSubmit");'
    + 'if(form){form.addEventListener("submit",function(e){e.preventDefault();if(msg){msg.textContent="Verifying invoice & submitting...";msg.className="sa-rev-msg";}if(btn)btn.disabled=true;'
    + 'var payload={target_type:tt,target_id:tid,rating:Number(form.rating.value||5),invoice_id:String(form.invoice_id.value||"").trim(),reviewer_name:String(form.reviewer_name.value||"").trim(),comment:String(form.comment.value||"").trim()};'
    + 'fetch("/__sa_reviews",{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json","x-requested-with":"sa-reviews"},body:JSON.stringify(payload)})'
    + '.then(function(r){return r.json().catch(function(){return {};}).then(function(d){return {ok:r.ok,status:r.status,d:d||{}};});})'
    + '.then(function(res){if(btn)btn.disabled=false;if(!res.ok){if(msg){msg.textContent=res.d.message||"Could not submit review.";msg.className="sa-rev-msg err";}return;}'
    + 'form.reset();if(msg){msg.textContent=res.d.message||"Review submitted!";msg.className="sa-rev-msg ok";}'
    + 'fetch("/__sa_reviews?target_type="+encodeURIComponent(tt)+"&target_id="+encodeURIComponent(tid),{credentials:"same-origin"}).then(function(r){return r.ok?r.json():null;}).then(function(d){if(d&&d.ok)renderList(d);}).catch(function(){});})'
    + '.catch(function(){if(btn)btn.disabled=false;if(msg){msg.textContent="Network error. Please try again.";msg.className="sa-rev-msg err";}});});}'
    + '})();</script>';
  return '<section class="sa-reviews" id="sa-reviews" data-target-type="' + escHtml(targetType) + '" data-target-id="' + escHtml(targetId) + '">'
    + '<div class="sa-rev-top"><h2>Verified Reviews &amp; Comments</h2><div id="saRevSum">' + summaryHtml + '</div></div>'
    + formHtml
    + '<div class="sa-rev-list" id="saRevList">' + listHtml + '</div>'
    + scriptHtml
    + '</section>';
}

// SSR SEO meta tags: hidden / private posts & pages always get noindex, nofollow.
function buildMeta(options) {
  const design = options.design;
  const post = options.post || null;
  const noindex = Boolean(options.noindex) || Boolean(post && (post.isHidden === true || post.is_private === true));
  const resolvedSite = resolveSiteTitleLocal(design, options.hostname || '');
  const title = options.title || (post && post.title) || resolvedSite || '';
  const ogTitle = options.ogTitle || (post && (post.seoTitle || post.title)) || title;
  const rawDescription = options.description
    || (post && (post.seoDescription || stripPlainExcerpt(post.body || post.description || '', 160)))
    || design.tagline
    || '';
  const description = stripPlainExcerpt(rawDescription, 160);
  const keywords = Array.isArray(options.keywords)
    ? options.keywords.join(', ')
    : String(options.keywords || (post && Array.isArray(post.seoKeywords) ? post.seoKeywords.join(', ') : '') || '').slice(0, 240);
  const rawShowFav = design.showFavicon ?? design.show_favicon;
  const allowFavicon = !(rawShowFav === false || rawShowFav === 'false' || rawShowFav === 0 || rawShowFav === '0');
  const fallbackLogo = allowFavicon
    ? resolveAbsoluteFaviconUrl(design.logoUrl || design.site_logo || '', options.origin || options.hostname || '')
    : '';
  const ogImage = options.ogImage || (post && (post.og_image || postThumb(post))) || fallbackLogo || '';
  const ogType = ['product', 'article', 'website'].includes(String(options.ogType || '').toLowerCase())
    ? String(options.ogType).toLowerCase()
    : 'website';
  return {
    title: title,
    ogTitle: ogTitle,
    description: description,
    keywords: keywords,
    ogImage: ogImage,
    ogType: ogType,
    noindex: noindex,
    canonical: options.canonical || '',
    jsonLd: options.jsonLd || null,
  };
}
`;


const RUNTIME_SOURCE_LAYOUT_A = String.raw`
function renderLayout(options) {
  const design = options.design;
  const title = options.title;
  const body = options.body;
  const loginHref = options.loginHref;
  const activeUser = Boolean(options.activeUser);
  const activeCat = options.activeCat || '';
  const siteType = options.siteType === 'edtech' ? 'edtech' : 'ecommerce';
  const meta = buildMeta({
    design: design,
    title: title,
    post: options.post || null,
    description: options.description,
    keywords: options.keywords,
    ogImage: options.ogImage,
    ogType: options.ogType,
    noindex: options.noindex,
    canonical: options.canonical,
    jsonLd: options.jsonLd,
    hostname: options.hostname || '',
    origin: options.origin || '',
  });

  const safeLogoUrl = safeHttpOrRelativeUrl(design.logoUrl || design.site_logo || '');
  const rawShowLogo = design.showLogo ?? design.show_logo;
  const showLogo = !(rawShowLogo === false || rawShowLogo === 'false' || rawShowLogo === 0 || rawShowLogo === '0');
  const rawShowFavicon = design.showFavicon ?? design.show_favicon;
  const showFavicon = !(rawShowFavicon === false || rawShowFavicon === 'false' || rawShowFavicon === 0 || rawShowFavicon === '0');
  const faviconOrigin = options.origin || options.hostname || '';
  const rawFavicon = safeHttpOrRelativeUrl(design.faviconUrl || design.site_favicon || '') || safeLogoUrl || '';
  const faviconUrl = showFavicon ? resolveAbsoluteFaviconUrl(rawFavicon, faviconOrigin) : '';
  const rawLogoPos = String(design.logoPosition ?? design.logo_position ?? 'left').trim().toLowerCase();
  const logoPosition = rawLogoPos === 'center' || rawLogoPos === 'right' ? rawLogoPos : 'left';
  const rawAcctPos = String(design.accountIconPosition ?? design.account_icon_position ?? 'right').trim().toLowerCase();
  const accountIconPosition = rawAcctPos === 'center' || rawAcctPos === 'left' ? rawAcctPos : 'right';
  const navPosClass = (logoPosition === 'center' ? ' nav-center' : (logoPosition === 'right' ? ' nav-right' : ''))
    + (accountIconPosition === 'left' ? ' acct-pos-left' : (accountIconPosition === 'center' ? ' acct-pos-center' : ''));
  const trimmedSiteName = String(design.siteName || '').trim();
  const rawShowName = design.showSiteName ?? design.show_site_name;
  const showSiteNamePref = !(rawShowName === false || rawShowName === 'false' || rawShowName === 0 || rawShowName === '0');
  const showSiteName = Boolean(trimmedSiteName) && (showSiteNamePref || !safeLogoUrl);
  const rawBold = design.siteNameBold ?? design.site_name_bold;
  const siteNameBold = !(rawBold === false || rawBold === 'false' || rawBold === 0 || rawBold === '0');
  const rawNameColor = String(design.siteNameColor ?? design.site_name_color ?? '').trim();
  const siteNameColor = HEX_COLOR_RE.test(rawNameColor) ? rawNameColor : '';
  const rawNameMode = String(design.siteNameMode ?? design.site_name_mode ?? 'solid').trim().toLowerCase();
  const nameStops = sanitizeGradientStopsLocal(design.siteNameGradientStops ?? design.site_name_gradient_stops, []);
  const nameAngle = Number.isFinite(Number(design.siteNameGradientAngle ?? design.site_name_gradient_angle))
    ? Math.max(0, Math.min(360, Math.round(Number(design.siteNameGradientAngle ?? design.site_name_gradient_angle))))
    : 90;
  const isGradientName = rawNameMode === 'gradient' && nameStops.length >= 2;
  const rawNameSize = String(design.siteNameSize ?? design.site_name_size ?? 'normal').trim().toLowerCase();
  const siteNameFontSize = rawNameSize === 'small' ? '0.95rem' : (rawNameSize === 'large' ? '1.35rem' : '1.1rem');
  const siteNameFontFamily = fontStackFor(design.siteNameFontStyle ?? design.site_name_font_style);
  const brandNameStyle = 'font-weight:' + (siteNameBold ? '700' : '400')
    + ';font-size:' + siteNameFontSize
    + ';font-family:' + siteNameFontFamily
    + (isGradientName
      ? ';background:linear-gradient(' + nameAngle + 'deg,' + nameStops.join(',') + ');-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;color:transparent'
      : (siteNameColor ? ';color:' + siteNameColor : ''));

  const logoHtml = (safeLogoUrl && showLogo)
    ? '<img src="' + escHtml(safeLogoUrl) + '" alt="' + escHtml(trimmedSiteName) + '" class="brand-logo" />'
    : '';
  const brandNameHtml = showSiteName
    ? '<span class="brand-name" style="' + escHtml(brandNameStyle) + '">' + escHtml(trimmedSiteName) + '</span>'
    : '';
  const brandHtml = (logoHtml || brandNameHtml)
    ? '<a class="brand" href="/">' + logoHtml + brandNameHtml + '</a>'
    : '<span class="brand-spacer" aria-hidden="true"></span>';

  const orderHtml = design.orderAccessEnabled && design.orderAccessUrl
    ? '<a class="btn-ghost" href="' + escHtml(safeUrl(design.orderAccessUrl)) + '" rel="noopener">' + escHtml(design.orderAccessLabel) + '</a>'
    : '';

  const safeLoginHref = String(loginHref || '');
  const signupHref = safeLoginHref + (safeLoginHref.indexOf('?') >= 0 ? '&' : '?') + 'tab=signup';
  const info = options.userInfo || { label: 'My Account', isAdminEligible: false, isOwner: false };
  const userLabel = String(info.label || 'My Account').slice(0, 64);
  const showAdminInMenu = Boolean(info.isOwner === true);
  const menuButtons = ACCOUNT_BUTTONS[siteType] || ACCOUNT_BUTTONS.ecommerce;
  const menuLinksHtml = menuButtons.map((button) => (
    '<a class="acct-menu-item" role="menuitem" href="' + button.href + '">' + escHtml(button.label) + '</a>'
  )).join('');
  const authHeaderAction = activeUser
    ? '<div class="acct-menu-wrap" data-acct-menu>'
      + '<button type="button" class="acct-icon-btn" id="ncAcctBtn" aria-label="Account menu" title="Account" aria-expanded="false" aria-haspopup="menu" aria-controls="ncAcctMenu">'
      + '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
      + '<circle cx="12" cy="12" r="10"></circle>'
      + '<circle cx="12" cy="9.2" r="3.2"></circle>'
      + '<path d="M6.2 18.6a6.4 6.4 0 0 1 11.6 0"></path>'
      + '</svg></button>'
      + '<div class="acct-dropdown" id="ncAcctMenu" role="menu" hidden>'
      + '<div class="acct-menu-head">'
      + '<span class="acct-menu-user">' + escHtml(userLabel) + '</span>'
      + '<button type="button" class="acct-menu-close" id="ncAcctClose" aria-label="Close account menu" title="Close">'
      + '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">'
      + '<path d="M18 6L6 18M6 6l12 12"></path></svg></button></div>'
      + '<a class="acct-menu-item" role="menuitem" href="/account">Dashboard</a>'
      + menuLinksHtml
      + (showAdminInMenu ? '<a class="acct-menu-item" role="menuitem" href="/admin">Admin Panel</a>' : '')
      + '<div class="acct-menu-sep" role="separator"></div>'
      + '<a class="acct-menu-item acct-menu-logout" role="menuitem" href="/logout">Logout</a>'
      + '</div></div>'
    : '<a class="auth-pill-btn" data-nc-auth-open="signin" href="' + escHtml(safeUrl(safeLoginHref)) + '">Sign In</a>'
      + '<a class="auth-pill-btn" data-nc-auth-open="signup" href="' + escHtml(safeUrl(signupHref)) + '">Sign Up</a>';
  const authModalHtml = (!activeUser && !options.hideAuthModal)
    ? renderBrandedAuthUi({
        design: design,
        initialTab: 'signin',
        inlineModal: true,
        returnTo: (options.origin || '') + '/auth/callback',
        brandCode: options.brandCode || '',
      })
    : '';
  const authMenuScript = activeUser
    ? '<script>(function(){'
      + 'var w=document.querySelector("[data-acct-menu]");if(!w)return;'
      + 'var b=document.getElementById("ncAcctBtn"),m=document.getElementById("ncAcctMenu"),c=document.getElementById("ncAcctClose");'
      + 'if(!b||!m)return;'
      + 'function set(open){m.hidden=!open;b.setAttribute("aria-expanded",open?"true":"false");}'
      + 'b.addEventListener("click",function(e){e.stopPropagation();set(m.hidden);});'
      + 'if(c)c.addEventListener("click",function(e){e.stopPropagation();set(false);b.focus();});'
      + 'document.addEventListener("click",function(e){if(!m.hidden&&!w.contains(e.target))set(false);});'
      + 'document.addEventListener("keydown",function(e){if(e.key==="Escape"&&!m.hidden){set(false);b.focus();}});'
      + '})();</script>'
    : '';

  const socialHtml = design.socialLinks
    .map((item) => '<a class="social-link" href="' + escHtml(safeUrl(item.url)) + '" rel="noopener noreferrer">' + escHtml(item.label) + '</a>')
    .join('');

  const allCats = Array.isArray(design.categories) ? design.categories : [];
  const rootCats = allCats.filter((c) => c && !c.parent_id).sort((a, b) => (Number(a.order_index) || 999) - (Number(b.order_index) || 999));
  const subMap = {};
  for (let ci = 0; ci < allCats.length; ci += 1) {
    const sc = allCats[ci];
    if (sc && sc.parent_id) {
      if (!subMap[sc.parent_id]) subMap[sc.parent_id] = [];
      subMap[sc.parent_id].push(sc);
    }
  }
  const catDesktopMax = Math.max(1, Math.trunc(Number(design.categoryDesktopMax) || 8));
  const catMobileMax = Math.max(0, Number.isFinite(Number(design.categoryMobileMax)) ? Math.trunc(Number(design.categoryMobileMax)) : 3);
  const catGlobalMode = String(design.categoryDisplayMode || 'text').toLowerCase();
  const catShowDesktop = design.categoryShowNamesDesktop !== false;
  const catShowMobile = design.categoryShowNamesMobile !== false;
  const catTextColor = /^#[0-9a-fA-F]{3,8}$/.test(String(design.categoryTextColor || '')) ? String(design.categoryTextColor) : '';
  const catFontSize = Math.max(12, Math.min(20, Math.trunc(Number(design.categoryFontSize) || 14)));
  const catIconPos = ['top', 'bottom', 'left', 'right'].includes(String(design.categoryIconPosition || 'left').toLowerCase())
    ? String(design.categoryIconPosition).toLowerCase()
    : 'left';
  const catIconSize = Math.max(12, Math.min(48, Math.trunc(Number(design.categoryIconSize) || 18)));
  const catVarStyle = '--cat-font-size:' + catFontSize + 'px' + (catTextColor ? ';--cat-color:' + catTextColor : '') + ';--cat-icon-size:' + catIconSize + 'px';
  const renderCatInner = (cat) => {
    const mode = ['text', 'icon', 'image', 'icon_text', 'image_text'].includes(String(cat.display_mode || '').toLowerCase())
      ? String(cat.display_mode).toLowerCase()
      : catGlobalMode;
    const imgUrl = safeHttpOrRelativeUrl(cat.icon_image || '');
    const iconTxt = String(cat.icon_name || '').trim();
    const hasImg = Boolean(imgUrl);
    const hasIcon = Boolean(iconTxt) && !/^[A-Za-z]+Open$|^BookOpen$/.test(iconTxt);
    let media = '';
    let showText = true;
    if (mode === 'image' && hasImg) {
      media = '<img class="cat-img" src="' + escHtml(imgUrl) + '" alt="' + escHtml(cat.name) + '" />';
      showText = false;
    } else if (mode === 'image_text' && hasImg) {
      media = '<img class="cat-img" src="' + escHtml(imgUrl) + '" alt="" />';
      showText = true;
    } else if (mode === 'icon' && hasIcon) {
      media = '<span class="cat-ico" aria-hidden="true">' + escHtml(iconTxt) + '</span>';
      showText = false;
    } else if (mode === 'icon_text' && hasIcon) {
      media = '<span class="cat-ico" aria-hidden="true">' + escHtml(iconTxt) + '</span>';
      showText = true;
    } else if (hasImg && (mode === 'icon' || mode === 'icon_text')) {
      media = '<img class="cat-img" src="' + escHtml(imgUrl) + '" alt="" />';
      showText = mode === 'icon_text';
    }
    const labelCls = 'cat-label' + (!catShowDesktop ? ' hide-dt' : '') + (!catShowMobile ? ' hide-mb' : '');
    const labelHtml = (showText || (!media)) ? '<span class="' + labelCls + '">' + escHtml(cat.name) + '</span>' : '';
    const badgeHtml = cat.custom_badge ? '<span class="cat-badge">' + escHtml(cat.custom_badge) + '</span>' : '';
    return media + labelHtml + badgeHtml;
  };
  const catsHtml = rootCats.length
    ? '<div class="cat-bar-shell' + (catMobileMax === 0 ? ' mob-zero' : '') + (catIconPos !== 'left' ? ' cat-pos-' + catIconPos : '') + '" data-dt-max="' + catDesktopMax + '" data-mb-max="' + catMobileMax + '" data-icon-pos="' + catIconPos + '" style="' + catVarStyle + '">'
      + '<button type="button" class="cat-drawer-btn" id="ncCatDrawerBtn" aria-label="Open categories menu" aria-expanded="false" aria-controls="ncCatDrawer">&#9776;</button>'
      + '<div class="cat-scroll-wrap">'
      + (rootCats.length > catDesktopMax ? '<button type="button" class="cat-arrow cat-prev" id="ncCatPrev" aria-label="Scroll categories left">&#8249;</button>' : '')
      + '<nav class="cats" id="ncCatNav" aria-label="Categories" style="--cat-dt-max:' + catDesktopMax + ';--cat-mb-max:' + catMobileMax + '">'
      + rootCats.map((cat, idx) => {
        const subs = (subMap[cat.id] || []).sort((a, b) => (Number(a.order_index) || 999) - (Number(b.order_index) || 999));
        const isActive = activeCat === cat.id || subs.some((s) => s.id === activeCat);
        const mobVisCls = idx >= catMobileMax ? ' cat-mob-overflow' : '';
        const dtVisCls = idx >= catDesktopMax ? ' cat-dt-overflow' : '';
        const dropHtml = subs.length
          ? '<div class="cat-drop" role="menu">'
            + subs.map((s) => '<a class="cat-drop-item' + (activeCat === s.id ? ' active' : '') + '" role="menuitem" href="/category/' + encodeURIComponent(s.id) + '">'
              + renderCatInner(s) + '</a>').join('')
            + '</div>'
          : '';
        return '<div class="cat-item' + (subs.length ? ' has-sub' : '') + mobVisCls + dtVisCls + '">'
          + '<a class="cat' + (isActive ? ' active' : '') + '" href="/category/' + encodeURIComponent(cat.id) + '">'
          + renderCatInner(cat) + (subs.length ? '<span class="cat-caret" aria-hidden="true">&#9662;</span>' : '')
          + '</a>' + dropHtml + '</div>';
      }).join('')
      + '</nav>'
      + (rootCats.length > catDesktopMax ? '<button type="button" class="cat-arrow cat-next" id="ncCatNext" aria-label="Scroll categories right">&#8250;</button>' : '')
      + '</div></div>'
      + '<div class="cat-drawer-backdrop" id="ncCatDrawerBackdrop" hidden></div>'
      + '<aside class="cat-drawer" id="ncCatDrawer" aria-label="All Categories" hidden>'
      + '<div class="cat-drawer-head"><strong>Categories</strong><button type="button" id="ncCatDrawerClose" class="cat-drawer-close" aria-label="Close categories">&times;</button></div>'
      + '<div class="cat-drawer-list">'
      + rootCats.map((cat) => {
        const subs = (subMap[cat.id] || []).sort((a, b) => (Number(a.order_index) || 999) - (Number(b.order_index) || 999));
        if (!subs.length) {
          return '<a class="cat-drawer-link' + (activeCat === cat.id ? ' active' : '') + '" href="/category/' + encodeURIComponent(cat.id) + '">' + renderCatInner(cat) + '</a>';
        }
        return '<details class="cat-drawer-group"' + (activeCat === cat.id || subs.some((s) => s.id === activeCat) ? ' open' : '') + '>'
          + '<summary class="cat-drawer-summary"><a href="/category/' + encodeURIComponent(cat.id) + '">' + renderCatInner(cat) + '</a><span class="cat-caret" aria-hidden="true">&#9662;</span></summary>'
          + '<div class="cat-drawer-subs">'
          + subs.map((s) => '<a class="cat-drawer-sub' + (activeCat === s.id ? ' active' : '') + '" href="/category/' + encodeURIComponent(s.id) + '">' + renderCatInner(s) + '</a>').join('')
          + '</div></details>';
      }).join('')
      + '</div></aside>'
    : '';
  const catBarScript = rootCats.length
    ? '<script>(function(){'
      + 'var nav=document.getElementById("ncCatNav"),prev=document.getElementById("ncCatPrev"),next=document.getElementById("ncCatNext");'
      + 'if(nav&&prev)prev.addEventListener("click",function(){nav.scrollBy({left:-260,behavior:"smooth"});});'
      + 'if(nav&&next)next.addEventListener("click",function(){nav.scrollBy({left:260,behavior:"smooth"});});'
      + 'var btn=document.getElementById("ncCatDrawerBtn"),dr=document.getElementById("ncCatDrawer"),bd=document.getElementById("ncCatDrawerBackdrop"),cl=document.getElementById("ncCatDrawerClose");'
      + 'function setDr(open){if(!dr||!bd||!btn)return;dr.hidden=!open;bd.hidden=!open;btn.setAttribute("aria-expanded",open?"true":"false");document.body.style.overflow=open?"hidden":"";}'
      + 'if(btn)btn.addEventListener("click",function(){setDr(dr.hidden);});'
      + 'if(cl)cl.addEventListener("click",function(){setDr(false);});'
      + 'if(bd)bd.addEventListener("click",function(){setDr(false);});'
      + 'document.addEventListener("keydown",function(e){if(e.key==="Escape"&&dr&&!dr.hidden)setDr(false);});'
      + 'var items=document.querySelectorAll(".cat-item.has-sub");'
      + 'function placeDrop(it){var d=it.querySelector(".cat-drop");if(!d)return;var r=it.getBoundingClientRect();var left=Math.max(8,Math.min(r.left,window.innerWidth-Math.max(196,d.offsetWidth||196)-8));d.style.left=left+"px";d.style.top=(r.bottom+4)+"px";}'
      + 'function closeDrops(except){items.forEach(function(o){if(o!==except)o.classList.remove("open");});}'
      + 'items.forEach(function(it){'
      + 'it.addEventListener("mouseenter",function(){if(window.innerWidth>640){placeDrop(it);}});'
      + 'it.addEventListener("focusin",function(){if(window.innerWidth>640){placeDrop(it);}});'
      + 'var a=it.querySelector(".cat");if(!a)return;'
      + 'a.addEventListener("click",function(){if(window.innerWidth>640){closeDrops(it);placeDrop(it);}});'
      + '});'
      + 'if(nav)nav.addEventListener("scroll",function(){closeDrops();},{passive:true});'
      + 'window.addEventListener("resize",function(){closeDrops();});'
      + 'document.addEventListener("click",function(e){if(!e.target||!e.target.closest||!e.target.closest(".cat-item.has-sub"))closeDrops();});'
      + '})();</script>'
    : '';

  return '<!doctype html><html lang="en"><head><meta charset="utf-8" />'
    + '<meta name="viewport" content="width=device-width,initial-scale=1" />'
    + '<title>' + escHtml(meta.title) + '</title>'
    + '<meta name="description" content="' + escHtml(meta.description) + '" />'
    + (meta.keywords ? '<meta name="keywords" content="' + escHtml(meta.keywords) + '" />' : '')
    + (meta.noindex
      ? '<meta name="robots" content="noindex, nofollow" />'
      : '<meta name="robots" content="index, follow" />')
    + (trimmedSiteName ? '<meta property="og:site_name" content="' + escHtml(trimmedSiteName) + '" />' : '')
    + '<meta property="og:title" content="' + escHtml(meta.ogTitle) + '" />'
    + '<meta property="og:description" content="' + escHtml(meta.description) + '" />'
    + (meta.ogImage ? '<meta property="og:image" content="' + escHtml(safeUrl(meta.ogImage)) + '" />' : '')
    + (meta.canonical ? '<meta property="og:url" content="' + escHtml(safeUrl(meta.canonical)) + '" />' : '')
    + '<meta property="og:type" content="' + escHtml(meta.ogType || 'website') + '" />'
    + '<meta name="twitter:card" content="summary_large_image" />'
    + '<meta name="twitter:title" content="' + escHtml(meta.ogTitle) + '" />'
    + '<meta name="twitter:description" content="' + escHtml(meta.description) + '" />'
    + (meta.ogImage ? '<meta name="twitter:image" content="' + escHtml(safeUrl(meta.ogImage)) + '" />' : '')
    + (meta.canonical ? '<link rel="canonical" href="' + escHtml(safeUrl(meta.canonical)) + '" />' : '')
    + (meta.jsonLd ? '<script type="application/ld+json">' + serializeJsonLdSafe(meta.jsonLd) + '</script>' : '')
    + (faviconUrl
      ? '<link rel="icon" href="' + escHtml(faviconUrl) + '" />'
        + '<link rel="shortcut icon" href="' + escHtml(faviconUrl) + '" />'
        + '<link rel="apple-touch-icon" href="' + escHtml(faviconUrl) + '" />'
      : '')
    + '<style>'
    + themeVars(design)
    + '*{box-sizing:border-box}'
    + 'body{margin:0;background:var(--bg);background-image:var(--bg-paint);background-attachment:fixed;color:var(--text);font-size:var(--font-base);font-family:system-ui,-apple-system,sans-serif;line-height:1.55;min-height:100vh;display:flex;flex-direction:column}'
    + 'a{color:inherit;text-decoration:none}.wrap{width:100%;max-width:1120px;margin:0 auto;padding:0 20px}'
    + 'header{border-bottom:1px solid rgba(255,255,255,.08);padding:16px 0;position:sticky;top:0;background:var(--header-bg);z-index:5}'
    + '.nav{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;position:relative}'
    + '.nav-right{flex-direction:row-reverse}'
    + '.nav .row{margin-left:auto}'
    + '.nav-right .row{margin-left:0;margin-right:auto}'
    + '.acct-pos-left .row{order:-1;margin-left:0;margin-right:auto}'
    + '.acct-pos-left.nav-right .row{order:0;margin-left:auto;margin-right:0}'
    + '@media (min-width:641px){.nav-center .brand{position:absolute;left:50%;transform:translateX(-50%)}.nav-center .row{margin-left:auto}.acct-pos-center:not(.nav-center) .row{position:absolute;left:50%;transform:translateX(-50%);margin-left:0;margin-right:0}.acct-pos-center.nav-center .brand{position:static;transform:none}.acct-pos-center.nav-center .row{margin-left:0;margin-right:0}}'
    + '.brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:1.1rem}'
    + '.brand-spacer{display:inline-block;min-height:1px}'
    + '.brand-logo{width:34px;height:34px;border-radius:calc(var(--radius-btn) / 2);object-fit:cover}'
    + '.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}'
    + 'main{flex:1 0 auto;padding:32px 0}'
    + '.hero{margin-bottom:26px;animation:nc-fade-up .45s cubic-bezier(.22,.61,.36,1) both}'
    + '.hero h1{margin:0 0 8px;font-size:clamp(1.6rem,3vw,2.4rem)}.hero p{margin:0;opacity:.75}'
    + '.cat-bar-shell{display:flex;align-items:center;gap:8px;margin-bottom:20px;position:relative;z-index:25}'
    + '.cat-scroll-wrap{display:flex;align-items:center;gap:6px;flex:1;min-width:0;position:relative}'
    + '.cats{display:flex;align-items:center;gap:8px;flex-wrap:nowrap;overflow-x:auto;scroll-snap-type:x proximity;-webkit-overflow-scrolling:touch;scrollbar-width:none;flex:1;min-width:0;padding:4px 0}'
    + '.cats::-webkit-scrollbar{display:none}'
    + '.cat-item{position:relative;flex:0 0 auto;scroll-snap-align:start}'
    + '.cat{display:inline-flex;flex-direction:row;align-items:center;justify-content:center;gap:6px;padding:7px 14px;border-radius:var(--radius-btn);border:1px solid rgba(255,255,255,.12);font-size:var(--cat-font-size,.9rem);color:var(--cat-color,inherit);opacity:.88;white-space:nowrap;transition:color .2s ease,border-color .2s ease,transform .2s ease,opacity .2s ease}'
    + '.cat-pos-top .cat{flex-direction:column;gap:4px;padding:8px 12px}'
    + '.cat-pos-bottom .cat{flex-direction:column-reverse;gap:4px;padding:8px 12px}'
    + '.cat-pos-right .cat{flex-direction:row-reverse}'
    + '.cat:hover,.cat-item:hover>.cat{transform:translateY(-1px);border-color:var(--primary);color:var(--primary);opacity:1}'
    + '.cat.active{border-color:var(--primary);color:var(--primary);opacity:1}'
    + '.cat-img{width:var(--cat-icon-size,18px);height:var(--cat-icon-size,18px);border-radius:4px;object-fit:cover;flex-shrink:0}'
    + '.cat-ico{font-size:var(--cat-icon-size,18px);line-height:1;flex-shrink:0;display:inline-flex;align-items:center;justify-content:center}'
    + '.cat-badge{font-size:.62rem;font-weight:700;padding:1px 5px;border-radius:4px;background:rgba(245,158,11,.2);color:#fcd34d;border:1px solid rgba(245,158,11,.35)}'
    + '.cat-caret{font-size:.7rem;opacity:.65;margin-left:2px}'
    + '.cat-drop{display:none;position:fixed;left:0;top:0;min-width:190px;padding:6px;border-radius:10px;background:var(--card);border:1px solid rgba(255,255,255,.14);box-shadow:0 14px 32px rgba(0,0,0,.4);z-index:80;flex-direction:column;gap:2px}'
    + '.cat-item.has-sub:hover .cat-drop,.cat-item.has-sub:focus-within .cat-drop,.cat-item.has-sub.open .cat-drop{display:flex}'
    + '.cat-drop-item{display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:7px;font-size:var(--cat-font-size,.86rem);color:var(--cat-color,var(--text));text-decoration:none;white-space:nowrap}'
    + '.cat-drop-item:hover,.cat-drop-item.active{background:rgba(255,255,255,.08);color:var(--primary)}'
    + '.cat-arrow{width:28px;height:28px;border-radius:999px;border:1px solid rgba(255,255,255,.16);background:var(--card);color:var(--text);font-size:1.1rem;line-height:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;flex-shrink:0}'
    + '.cat-arrow:hover{border-color:var(--primary);color:var(--primary)}'
    + '.cat-drawer-btn{display:none;width:36px;height:36px;border-radius:8px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.05);color:var(--text);font-size:1.15rem;align-items:center;justify-content:center;cursor:pointer;flex-shrink:0}'
    + '.cat-drawer-backdrop{position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9990}'
    + '.cat-drawer-backdrop[hidden]{display:none}'
    + '.cat-drawer{position:fixed;top:0;left:0;bottom:0;width:min(300px,84vw);background:var(--card);border-right:1px solid rgba(255,255,255,.14);z-index:9991;display:flex;flex-direction:column;padding:16px;overflow-y:auto;box-shadow:12px 0 36px rgba(0,0,0,.45)}'
    + '.cat-drawer[hidden]{display:none}'
    + '.cat-drawer-head{display:flex;align-items:center;justify-content:space-between;padding-bottom:12px;margin-bottom:10px;border-bottom:1px solid rgba(255,255,255,.12)}'
    + '.cat-drawer-close{background:transparent;border:0;color:var(--text);font-size:1.5rem;line-height:1;cursor:pointer;padding:2px 6px}'
    + '.cat-drawer-list{display:flex;flex-direction:column;gap:4px}'
    + '.cat-drawer-link,.cat-drawer-summary{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;border-radius:8px;font-size:.92rem;color:var(--text);text-decoration:none;cursor:pointer;list-style:none}'
    + '.cat-drawer-summary::-webkit-details-marker{display:none}'
    + '.cat-drawer-summary a{display:flex;align-items:center;gap:6px;flex:1;color:inherit;text-decoration:none}'
    + '.cat-drawer-link:hover,.cat-drawer-summary:hover,.cat-drawer-link.active{background:rgba(255,255,255,.08);color:var(--primary)}'
    + '.cat-drawer-subs{display:flex;flex-direction:column;gap:2px;padding:2px 0 6px 18px}'
    + '.cat-drawer-sub{display:flex;align-items:center;gap:6px;padding:7px 10px;border-radius:7px;font-size:.86rem;color:var(--text);opacity:.88;text-decoration:none}'
    + '.cat-drawer-sub:hover,.cat-drawer-sub.active{background:rgba(255,255,255,.08);color:var(--primary);opacity:1}'
    + '.hide-dt{display:none}'
    + '@media (min-width:641px){.hide-mb{display:inline}.cat-mob-overflow{display:block}}'
    + '@media (max-width:640px){.hide-dt{display:inline}.hide-mb{display:none}.cat-drawer-btn{display:inline-flex}.cat-arrow,.cat-drop{display:none!important}.cat-mob-overflow{display:none}.cat-bar-shell.mob-zero .cat-scroll-wrap{display:none}}'
    + '.ad-banner-shell{position:relative;width:100%;aspect-ratio:16/9;overflow:hidden;border-radius:var(--radius-card);background:rgba(255,255,255,.04);margin-bottom:22px}'
    + '.ad-banner-track{display:flex;width:100%;height:100%;transition:transform .45s cubic-bezier(.22,.61,.36,1)}'
    + '.ad-banner-slide{flex:0 0 100%;width:100%;height:100%;display:block}'
    + '.ad-banner-slide img{width:100%;height:100%;object-fit:cover;display:block}'
    + '.ad-banner-btn{position:absolute;top:50%;transform:translateY(-50%);width:36px;height:36px;border-radius:999px;border:1px solid rgba(255,255,255,.25);background:rgba(0,0,0,.48);color:#fff;font-size:1.35rem;line-height:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;z-index:4}'
    + '.ad-banner-btn:hover{background:rgba(0,0,0,.72)}'
    + '.ad-banner-prev{left:12px}.ad-banner-next{right:12px}'
    + '.ad-banner-dots{position:absolute;left:0;right:0;bottom:10px;display:flex;justify-content:center;gap:7px;z-index:4}'
    + '.ad-banner-dot{width:8px;height:8px;border-radius:999px;border:0;padding:0;background:rgba(255,255,255,.45);cursor:pointer;transition:transform .2s ease,background .2s ease}'
    + '.ad-banner-dot.active{background:#fff;transform:scale(1.25)}'
    + '.feat-cats{margin-bottom:24px;position:relative}'
    + '.feat-cats-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px}'
    + '.feat-cats-head h2{margin:0;font-size:1.15rem;font-weight:700}'
    + '.feat-cats-arrows{display:flex;gap:6px}'
    + '.feat-cats-track{display:flex;gap:12px;overflow-x:auto;scroll-snap-type:x proximity;-webkit-overflow-scrolling:touch;scrollbar-width:none;padding:2px 0}'
    + '.feat-cats-track::-webkit-scrollbar{display:none}'
    + '.feat-cat-card{flex:0 0 auto;min-width:clamp(88px,22vw,122px);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:10px 10px;border-radius:12px;background:var(--card);border:1px solid rgba(255,255,255,.08);text-align:center;scroll-snap-align:start;transition:border-color .2s ease,transform .2s ease}'
    + '.feat-cat-card[data-icon-pos="bottom"]{flex-direction:column-reverse}'
    + '.feat-cat-card[data-icon-pos="left"]{flex-direction:row;min-width:140px;padding:10px 14px}'
    + '.feat-cat-card[data-icon-pos="right"]{flex-direction:row-reverse;min-width:140px;padding:10px 14px}'
    + '.feat-cat-card:hover{border-color:var(--primary);transform:translateY(-2px)}'
    + '.feat-cat-media{width:var(--feat-icon-size,64px);height:var(--feat-icon-size,64px);border-radius:14px;overflow:hidden;display:flex;align-items:center;justify-content:center;background:rgba(255,255,255,.06);font-size:calc(var(--feat-icon-size,64px) * 0.45);line-height:1;flex-shrink:0}'
    + '.feat-cat-media.is-icon{border-radius:999px}'
    + '.feat-cat-media img{width:100%;height:100%;object-fit:cover;display:block}'
    + '.feat-cat-name{line-height:1.25;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--cat-font-size,.88rem);color:var(--cat-color,inherit)}'
    + '.hrow-section{margin-bottom:30px}'
    + '.hrow-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px}'
    + '.hrow-head h2{margin:0;font-size:1.18rem;font-weight:700}'
    + '.hrow-arrows{display:flex;gap:6px;flex-shrink:0}'
    + '.hrow-track{display:flex;gap:18px;overflow-x:auto;scroll-snap-type:x mandatory;-webkit-overflow-scrolling:touch;scrollbar-width:none;padding:2px 0 6px}'
    + '.hrow-track::-webkit-scrollbar{display:none}'
    + '.hrow-track .card{flex:0 0 calc((100% - (var(--cols-desktop,3) - 1) * 18px) / var(--cols-desktop,3));scroll-snap-align:start;min-width:0}'
    + '@media (max-width:640px){.hrow-track{gap:14px}.hrow-track .card{flex:0 0 calc((100% - (var(--cols-mobile,2) - 1) * 14px) / var(--cols-mobile,2))}}'
    + '.home-page-slot{display:grid;gap:16px;margin:20px 0}'
    + '.home-page-card{display:block;padding:16px 18px;border-radius:var(--radius-card);background:var(--card);border:1px solid rgba(255,255,255,.1);transition:border-color .2s ease}'
    + '.home-page-card:hover{border-color:var(--primary)}'
    + '.sa-reviews{margin-top:26px;padding:18px;border-radius:var(--radius-card);background:var(--card);border:1px solid rgba(255,255,255,.1)}'
    + '.sa-rev-top{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px}'
    + '.sa-rev-top h2{margin:0;font-size:1.15rem}'
    + '.sa-rev-avg{font-weight:700;color:#fbbf24}'
    + '.sa-rev-form{padding:14px;border-radius:12px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);margin-bottom:16px}'
    + '.sa-rev-form label{display:block;font-size:.8rem;opacity:.8;margin-bottom:4px}'
    + '.sa-rev-form input,.sa-rev-form select,.sa-rev-form textarea{width:100%;box-sizing:border-box;background:rgba(0,0,0,.22);color:var(--text);border:1px solid rgba(255,255,255,.18);border-radius:8px;padding:8px 10px;font:inherit}'
    + '.sa-rev-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px}'
    + '.sa-rev-signin{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:12px;border-radius:10px;background:rgba(255,255,255,.04);border:1px dashed rgba(255,255,255,.16);margin-bottom:16px}'
    + '.sa-rev-list{display:flex;flex-direction:column;gap:10px}'
    + '.sa-rev-card{padding:12px 14px;border-radius:10px;background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.08)}'
    + '.sa-rev-head{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}'
    + '.sa-rev-who{display:flex;align-items:center;gap:8px;flex-wrap:wrap}'
    + '.sa-rev-verified{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;font-size:.72rem;font-weight:700;background:rgba(16,185,129,.18);color:#6ee7b7;border:1px solid rgba(16,185,129,.35)}'
    + '.sa-rev-stars{color:#fbbf24;letter-spacing:1px;font-size:.9rem}'
    + '.sa-rev-body{margin:8px 0 4px;white-space:pre-wrap;overflow-wrap:anywhere}'
    + '.sa-rev-date{font-size:.75rem;opacity:.55}'
    + '.sa-rev-msg{margin-top:8px;font-size:.84rem;min-height:1.1em}'
    + '.sa-rev-msg.ok{color:#6ee7b7}.sa-rev-msg.err{color:#fca5a5}'
    + '.grid{display:grid;grid-template-columns:repeat(var(--cols-mobile,2),minmax(0,1fr));gap:18px}'
    + '.card{background:transparent;border:0;border-radius:var(--radius-card);overflow:hidden;display:flex;flex-direction:column;'
    + 'animation:nc-fade-up .42s cubic-bezier(.22,.61,.36,1) both;animation-delay:calc(var(--i,0) * 45ms);'
    + 'transition:transform .25s ease,box-shadow .25s ease,border-color .25s ease}'
    + '.grid-boxed .card{background:var(--card);border:1px solid rgba(255,255,255,.08)}'
    + '.grid-boxed .card:hover{transform:translateY(-4px);box-shadow:0 18px 34px rgba(0,0,0,.28);border-color:var(--primary)}'
    + '.grid-seamless .card{background:transparent;border:0;border-radius:0;overflow:visible}'
    + '.grid-seamless .card:hover{transform:translateY(-3px)}'
    + '.grid-seamless .card:hover .thumb img{transform:scale(1.03)}'
    + '.thumb{width:100%;aspect-ratio:16/10;overflow:hidden;background:rgba(255,255,255,.04);display:flex;align-items:center;justify-content:center}'
    + '.thumb.thumb-aspect-1-1{aspect-ratio:1/1}'
    + '.thumb.thumb-aspect-4-3{aspect-ratio:4/3}'
    + '.thumb.thumb-aspect-4-5{aspect-ratio:4/5}'
    + '.thumb.thumb-aspect-auto{aspect-ratio:auto;min-height:120px}'
    + '.grid-seamless .thumb{border-radius:var(--radius-card)}'
    + '.thumb img{width:100%;height:100%;object-fit:cover;display:block;transition:transform .3s ease}'
    + '.thumb.thumb-aspect-auto img,.thumb.thumb-fit-contain img{object-fit:contain}'
    + '.thumb.thumb-aspect-auto img{height:auto}'
    + '.thumb-fallback{font-size:2rem;font-weight:700;color:var(--primary);opacity:.6}'
    + '.card img{width:100%;height:100%;object-fit:cover;display:block}'
    + '.card-body{padding:16px;display:flex;flex-direction:column;gap:8px;flex:1}'
    + '.grid-seamless .card-body{padding:12px 2px 6px}'
    + '.card h3{margin:0;font-size:1.05rem}.price{color:var(--primary);font-weight:700}'
    // Gadget authenticity + stock badges (always visible before checkout).
    + '.auth-badge{align-self:flex-start;display:inline-block;font-size:.68rem;font-weight:800;letter-spacing:.04em;text-transform:uppercase;padding:2px 8px;border-radius:999px;background:rgba(245,158,11,.16);color:#fbbf24;border:1px solid rgba(245,158,11,.35)}'
    + '.stock-badge{align-self:flex-start;display:inline-block;font-size:.68rem;font-weight:700;padding:2px 8px;border-radius:999px}'
    + '.stock-badge.low{background:rgba(245,158,11,.12);color:#fbbf24;border:1px solid rgba(245,158,11,.3)}'
    + '.stock-badge.out{background:rgba(239,68,68,.14);color:#f87171;border:1px solid rgba(239,68,68,.35)}'
    // Review/rating badge — same pill style as the badges above.
    + '.rating-badge{align-self:flex-start;display:inline-block;font-size:.72rem;font-weight:700;padding:2px 8px;border-radius:999px;background:rgba(16,185,129,.12);color:#34d399;border:1px solid rgba(16,185,129,.3)}'
    // Prompt 6 Designer safe blocks — fully scoped under .post-box, no global selectors.
    + '.post-box .p6-hero,.post-box .p6-section,.post-box .p6-cta{margin:0 0 22px}'
    + '.post-box .p6-hero h2,.post-box .p6-section h2,.post-box .p6-cta h2{margin:0 0 8px;font-size:1.35rem}'
    + '.post-box .p6-grid{display:grid;grid-template-columns:repeat(var(--p6-cols,3),minmax(0,1fr));gap:14px;margin-top:12px}'
    + '.post-box .p6-feature{background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);border-radius:var(--radius-card);padding:14px;font-size:.92rem}'
    + '.post-box .p6-safe{margin:0 0 22px;overflow:hidden}'
    + '.post-box .p6-safe *{max-width:100%}'
    + '@media (max-width:640px){.post-box .p6-grid{grid-template-columns:repeat(1,minmax(0,1fr))}}'
    // Desktop/mobile responsive grid driven by the mobile_cols / desktop_cols settings.
    + '@media (max-width:640px){.wrap{padding:0 14px}.grid{grid-template-columns:repeat(var(--cols-mobile,2),minmax(0,1fr));gap:14px}.card-body{padding:13px}main{padding:22px 0}}'
    + '@media (min-width:641px){.grid{grid-template-columns:repeat(var(--cols-desktop,3),minmax(0,1fr))}}'
`;

const RUNTIME_SOURCE_LAYOUT_B = String.raw`
    + '.btn-primary{display:inline-flex;align-items:center;justify-content:center;background:var(--primary);color:var(--btn-text);border:0;border-radius:var(--radius-btn);padding:var(--btn-padding);font-weight:600;font-size:var(--btn-font);cursor:pointer;transition:transform .2s ease,filter .2s ease}'
    + '.btn-primary:hover{transform:translateY(-1px);filter:brightness(1.06)}'
    + '.btn-ghost{display:inline-flex;align-items:center;justify-content:center;border:1px solid rgba(255,255,255,.16);color:var(--text);border-radius:var(--radius-btn);padding:var(--btn-padding);font-size:var(--btn-font);background:transparent;cursor:pointer;transition:border-color .2s ease,transform .2s ease}'
    + '.btn-ghost:hover{border-color:var(--primary);transform:translateY(-1px)}'
    + '.auth-pill-btn{display:inline-flex;align-items:center;justify-content:center;min-width:78px;height:34px;padding:0 14px;border:1px solid rgba(179,216,255,.34);border-radius:999px;color:#d6e7ff;background:rgba(8,31,75,.28);font-size:12px;font-weight:700;transition:.15s;white-space:nowrap;cursor:pointer;text-decoration:none}'
    + '.auth-pill-btn:hover,.auth-pill-btn:focus-visible{border-color:#a9d0ff;color:#071b45;background:#cde5ff}'
    + '@media (max-width:600px){.auth-pill-btn{min-width:68px;height:31px;padding:0 11px;font-size:11px}}'
    + '.btn-sm{padding:6px 12px;font-size:.82rem}'
    + 'footer{border-top:1px solid rgba(255,255,255,.08);padding:22px 0;margin-top:auto;flex-shrink:0;position:static;background:var(--footer-bg)}'
    + '.foot{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}'
    + '.foot-links{display:flex;gap:10px;flex-wrap:wrap;align-items:center}'
    + '.social-link{font-size:.9rem;opacity:.8;border-bottom:1px solid transparent;transition:opacity .2s ease,border-color .2s ease}'
    + '.social-link:hover{opacity:1;border-color:var(--primary)}'
    + '.post-box{background:var(--card);border:1px solid rgba(255,255,255,.08);border-radius:var(--radius-card);padding:24px;max-width:780px;animation:nc-fade-up .45s cubic-bezier(.22,.61,.36,1) both}'
    + '.post-cover{width:100%;max-height:380px;object-fit:cover;border-radius:calc(var(--radius-card) / 1.6);margin-bottom:18px}'
    + '.post-video{width:100%;max-width:100%;display:block;margin-bottom:18px;background:#000;object-fit:contain}'
    + '.post-ext-video{margin:0 0 18px;padding:12px 14px;border:1px solid rgba(255,255,255,.12);border-radius:var(--radius-card);background:rgba(255,255,255,.03)}'
    + '.post-ext-video a{color:var(--primary);text-decoration:underline;word-break:break-all}'
    + '.sa-video-embed{position:relative;width:100%;aspect-ratio:16/9;overflow:hidden;border-radius:calc(var(--radius-card) / 1.4);background:#000;margin-bottom:10px}'
    + '.sa-video-embed iframe{position:absolute;inset:0;width:100%;height:100%;border:0}'
    + '.sa-video-details{margin:14px 0;border:1px solid rgba(255,255,255,.14);border-radius:var(--radius-card);background:rgba(255,255,255,.03);overflow:hidden}'
    + '.sa-video-details summary{cursor:pointer;padding:11px 16px;font-weight:700;font-size:.92rem;list-style:none;display:flex;align-items:center;justify-content:space-between;gap:10px}'
    + '.sa-video-details summary::-webkit-details-marker{display:none}'
    + '.sa-video-details summary::after{content:"\\25BE";opacity:.75;transition:transform .2s ease}'
    + '.sa-video-details[open] summary::after{transform:rotate(180deg)}'
    + '.sa-video-details-body{padding:0 16px 16px;border-top:1px solid rgba(255,255,255,.08);display:flex;flex-direction:column;gap:10px;font-size:.9rem;line-height:1.55}'
    + '@keyframes sa-fade-in{from{opacity:0}to{opacity:1}}'
    + '@keyframes sa-slide-up{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:translateY(0)}}'
    + '@keyframes sa-slide-left{from{opacity:0;transform:translateX(26px)}to{opacity:1;transform:translateX(0)}}'
    + '@keyframes sa-slide-right{from{opacity:0;transform:translateX(-26px)}to{opacity:1;transform:translateX(0)}}'
    + '@keyframes sa-soft-pulse{0%,100%{opacity:1}50%{opacity:.62}}'
    + '@keyframes sa-shimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}'
    + '@keyframes sa-text-glow-kf{0%,100%{text-shadow:0 0 0 rgba(52,211,153,0)}50%{text-shadow:0 0 14px rgba(52,211,153,.85),0 0 26px rgba(56,189,248,.55)}}'
    + '@keyframes sa-wave-kf{0%,100%{transform:translateY(0) rotate(0deg)}25%{transform:translateY(-5px) rotate(-1.2deg)}75%{transform:translateY(4px) rotate(1.2deg)}}'
    + '.sa-anim-fade{animation:sa-fade-in .7s ease both}'
    + '.sa-anim-slide-up{animation:sa-slide-up .65s cubic-bezier(.22,.61,.36,1) both}'
    + '.sa-anim-slide-left{animation:sa-slide-left .65s cubic-bezier(.22,.61,.36,1) both;display:inline-block}'
    + '.sa-anim-slide-right{animation:sa-slide-right .65s cubic-bezier(.22,.61,.36,1) both;display:inline-block}'
    + '.sa-anim-pulse{animation:sa-soft-pulse 2.4s ease-in-out infinite}'
    + '.sa-anim-shimmer{background-image:linear-gradient(90deg,currentColor 0%,#34d399 45%,#38bdf8 55%,currentColor 100%);background-size:220% auto;-webkit-background-clip:text;background-clip:text;color:transparent;animation:sa-shimmer 3.6s linear infinite}'
    + '.sa-anim-glow{animation:sa-text-glow-kf 2.1s ease-in-out infinite}'
    + '.sa-anim-wave{display:inline-block;animation:sa-wave-kf 2.2s ease-in-out infinite;transform-origin:center}'
    + '.post-box [data-sa-tb="1"] p,.post-box [data-sa-tb="1"] div,.post-box [data-sa-tb="1"] span,.post-box [data-sa-tb="1"] font{font-size:inherit;line-height:inherit}'
    + '.sa-card-fade-up{animation:sa-slide-up .55s cubic-bezier(.22,.61,.36,1) both}'
    + '.sa-card-slide-left{animation:sa-slide-left .55s cubic-bezier(.22,.61,.36,1) both}'
    + '.sa-card-slide-right{animation:sa-slide-right .55s cubic-bezier(.22,.61,.36,1) both}'
    + '.sa-card-hover-lift{transition:transform .24s ease,box-shadow .24s ease}.sa-card-hover-lift:hover{transform:translateY(-6px);box-shadow:0 16px 32px -12px rgba(0,0,0,.45)}'
    + '.sa-card-zoom-soft .thumb img{transition:transform .35s ease}.sa-card-zoom-soft:hover .thumb img{transform:scale(1.05)}'
    + '.sa-card-glow-border{transition:border-color .25s ease,box-shadow .25s ease}.sa-card-glow-border:hover{border-color:rgba(52,211,153,.65);box-shadow:0 0 0 1px rgba(52,211,153,.35),0 10px 28px -10px rgba(16,185,129,.3)}'
    + '.grid.grid-carousel{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;gap:14px;padding-bottom:10px;-webkit-overflow-scrolling:touch}'
    + '.grid.grid-carousel>.card{flex:0 0 min(290px,82vw);scroll-snap-align:start}'
    + '.sa-video-btn-details{margin:12px 0;display:block}'
    + '.sa-video-btn-details summary{display:inline-flex;align-items:center;gap:8px;cursor:pointer;list-style:none;font-weight:700;border-radius:10px;border:0}'
    + '.sa-video-btn-details summary::-webkit-details-marker{display:none}'
    + '.sa-video-btn-body{margin-top:10px;border-radius:12px;overflow:hidden;border:1px solid rgba(255,255,255,.12);padding:8px;background:rgba(0,0,0,.22)}'
    + '@keyframes sa-btn-glow-kf{0%,100%{box-shadow:0 0 0 0 rgba(16,185,129,.45)}50%{box-shadow:0 0 18px 4px rgba(16,185,129,.65)}}'
    + '@keyframes sa-btn-bounce-kf{0%,100%{transform:translateY(0)}50%{transform:translateY(-4px)}}'
    + '.sa-btn-pulse{animation:sa-soft-pulse 1.9s ease-in-out infinite}'
    + '.sa-btn-glow{animation:sa-btn-glow-kf 2s ease-in-out infinite}'
    + '.sa-btn-bounce{animation:sa-btn-bounce-kf 1.4s ease-in-out infinite}'
    + '.sa-btn-shimmer{position:relative;overflow:hidden;background-image:linear-gradient(110deg,rgba(255,255,255,0) 35%,rgba(255,255,255,.38) 50%,rgba(255,255,255,0) 65%);background-size:220% 100%;animation:sa-shimmer 2.4s linear infinite}'
    + '.sa-buy-btn-wrap{margin:14px 0}.sa-buy-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;text-decoration:none;font-weight:700;border-radius:10px;border:0;cursor:pointer}'
    + '.live-item{padding:12px;border:1px solid rgba(255,255,255,.1);border-radius:12px;margin-top:10px;background:rgba(255,255,255,.02)}'
    + '.live-countdown{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.86rem;padding:4px 10px;border-radius:8px;background:rgba(56,189,248,.14);color:#7dd3fc;font-weight:700}'
    + '.live-wait-note{margin:6px 0 0;font-size:.86rem;opacity:.85}'
    + '@media (prefers-reduced-motion:reduce){.sa-anim-fade,.sa-anim-slide-up,.sa-anim-slide-left,.sa-anim-slide-right,.sa-anim-pulse,.sa-anim-shimmer,.sa-anim-glow,.sa-anim-wave,.sa-card-fade-up,.sa-card-slide-left,.sa-card-slide-right,.sa-card-hover-lift,.sa-card-zoom-soft .thumb img,.sa-card-glow-border,.sa-btn-pulse,.sa-btn-glow,.sa-btn-bounce,.sa-btn-shimmer{animation:none!important;transition:none!important;transform:none!important}}'
    + '.vx-wrap{margin:16px 0 22px;display:flex;flex-direction:column;gap:16px}'
    + '.vx-gallery{position:relative;overflow:hidden;border-radius:var(--radius-card);border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.02)}'
    + '.vx-track{display:flex;transition:transform .42s cubic-bezier(.22,.61,.36,1);will-change:transform}'
    + '.vx-slide{min-width:100%;aspect-ratio:4/3;max-height:420px;display:flex;align-items:center;justify-content:center;background:transparent;position:relative;padding:8px}'
    + '.vx-slide img{max-width:100%;max-height:100%;width:auto;height:auto;object-fit:contain;display:block}'
    + '.vx-slide-cap{position:absolute;left:12px;bottom:12px;padding:4px 10px;border-radius:999px;background:rgba(0,0,0,.68);color:#fff;font-size:.78rem;font-weight:700}'
    + '.vx-dots{display:flex;justify-content:center;gap:6px;padding:10px}'
    + '.vx-dot{width:9px;height:9px;border-radius:999px;border:0;background:rgba(255,255,255,.28);cursor:pointer;padding:0;transition:all .2s ease}'
    + '.vx-dot.active{width:24px;background:var(--primary)}'
    + '.vx-thumbs{display:flex;gap:8px;flex-wrap:wrap}'
    + '.vx-thumb{border:2px solid transparent;border-radius:10px;padding:2px;background:rgba(255,255,255,.04);cursor:pointer;display:flex;align-items:center;gap:7px;color:var(--text);font-size:.82rem;font-weight:600;padding-right:10px}'
    + '.vx-thumb img{width:40px;height:40px;object-fit:contain;border-radius:7px;display:block}'
    + '.vx-thumb.active{border-color:var(--primary);background:rgba(255,255,255,.09)}'
    + '.vx-badges{display:flex;gap:8px;flex-wrap:wrap;align-items:center}'
    + '.vx-badge{display:inline-flex;align-items:center;padding:3px 10px;border-radius:999px;font-size:.75rem;font-weight:700;background:rgba(255,255,255,.09);color:var(--text)}'
    + '.vx-badge.sold{background:rgba(245,158,11,.18);color:#fbbf24}'
    + '.vx-badge.in_stock{background:rgba(16,185,129,.18);color:#34d399}'
    + '.vx-badge.low_stock{background:rgba(249,115,22,.18);color:#fb923c}'
    + '.vx-badge.out_of_stock{background:rgba(244,63,94,.18);color:#fb7185}'
    + '.vx-price-row{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}'
    + '.vx-price{font-size:1.55rem;font-weight:800;color:var(--primary)}'
    + '.vx-sizes{display:flex;gap:8px;flex-wrap:wrap}'
    + '.vx-size{border:1px solid rgba(255,255,255,.2);background:rgba(255,255,255,.04);color:var(--text);border-radius:9px;padding:7px 14px;font-size:.86rem;font-weight:700;cursor:pointer}'
    + '.vx-size.active{border-color:var(--primary);background:var(--primary);color:var(--btn-text)}'
    + '.vx-size:disabled{opacity:.38;cursor:not-allowed;text-decoration:line-through}'
    + '.vx-qty-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}'
    + '.vx-stepper{display:inline-flex;align-items:center;border:1px solid rgba(255,255,255,.2);border-radius:9px;overflow:hidden}'
    + '.vx-stepper button{border:0;background:rgba(255,255,255,.06);color:var(--text);padding:7px 12px;font-weight:700;cursor:pointer}'
    + '.vx-stepper span{padding:0 12px;font-weight:700;min-width:34px;text-align:center}'
    + '.vx-cart{border:1px solid rgba(255,255,255,.14);border-radius:var(--radius-card);padding:14px;background:rgba(255,255,255,.03);display:flex;flex-direction:column;gap:10px}'
    + '.vx-cart-item{display:flex;align-items:center;gap:10px;padding:8px 0;border-top:1px solid rgba(255,255,255,.08)}'
    + '.vx-cart-item:first-child{border-top:0;padding-top:0}'
    + '.vx-cart-item img{width:42px;height:42px;border-radius:7px;object-fit:cover;flex-shrink:0}'
    + '.vx-cart-meta{flex:1;min-width:0;font-size:.85rem}'
    + '.vx-cart-meta strong{display:block}'
    + '.vx-zones{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px}'
    + '.vx-zone{border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.03);color:var(--text);border-radius:10px;padding:9px 10px;text-align:left;cursor:pointer;font-size:.82rem}'
    + '.vx-zone strong{display:block;font-size:.9rem}'
    + '.vx-zone.active{border-color:var(--primary);background:rgba(16,185,129,.12)}'
    + '.vx-summary{border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:12px;background:rgba(0,0,0,.18);display:flex;flex-direction:column;gap:6px;font-size:.9rem}'
    + '.vx-sum-row{display:flex;justify-content:space-between;gap:10px}'
    + '.vx-sum-row.cod{font-weight:800;color:#fbbf24;border-top:1px solid rgba(255,255,255,.1);padding-top:6px;margin-top:2px}'
    + '.vx-acc{border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:10px 14px;background:rgba(255,255,255,.02)}'
    + '.vx-acc summary{cursor:pointer;font-weight:700;font-size:.92rem}'
    + '.vx-acc-body{margin-top:8px;font-size:.88rem;line-height:1.6;opacity:.92;white-space:pre-wrap}'
    + '.vx-form{display:flex;flex-direction:column;gap:10px;border:1px solid rgba(255,255,255,.14);border-radius:var(--radius-card);padding:14px;background:rgba(255,255,255,.03)}'
    + '.vx-err{color:#fb7185;font-size:.85rem;font-weight:600}'
    + '.order-items-mini{display:flex;flex-direction:column;gap:6px;margin-top:8px}'
    + '.order-item-mini{display:flex;align-items:center;gap:8px;font-size:.82rem}'
    + '.order-item-mini img{width:34px;height:34px;border-radius:6px;object-fit:cover}'
    + '.views-badge{display:inline-flex;align-items:center;gap:4px;font-size:.76rem;font-weight:600;padding:2px 8px;border-radius:999px;background:rgba(148,163,184,.12);color:var(--text);opacity:.86;border:1px solid rgba(148,163,184,.25);margin-right:6px}'
    + '.post-meta-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:8px 0 12px}'
    + '.wishlist-btn{display:inline-flex;align-items:center;gap:6px;border:1px solid rgba(255,255,255,.22);background:rgba(255,255,255,.04);color:var(--text);border-radius:999px;padding:6px 14px;font-size:.86rem;font-weight:600;cursor:pointer;transition:border-color .15s,background .15s,color .15s}'
    + '.wishlist-btn:hover{border-color:#fb7185;color:#fda4af}'
    + '.wishlist-btn.saved{border-color:#fb7185;background:rgba(251,113,133,.14);color:#fb7185}'
    + '.wishlist-btn .heart-ico{font-size:1.05rem;line-height:1}'
    + '.wishlist-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:16px}'
    + '.wishlist-card{border:1px solid rgba(255,255,255,.14);border-radius:var(--radius-card);background:rgba(255,255,255,.03);overflow:hidden;display:flex;flex-direction:column}'
    + '.wishlist-card img{width:100%;height:170px;object-fit:cover;background:rgba(0,0,0,.2)}'
    + '.wishlist-card-body{padding:14px;display:flex;flex-direction:column;gap:8px;flex:1}'
    + '.wishlist-card-actions{display:flex;gap:8px;margin-top:auto;flex-wrap:wrap}'
    + '.vx-multi-box{border:1px solid rgba(255,255,255,.14);border-radius:var(--radius-card);padding:12px;background:rgba(255,255,255,.02);display:flex;flex-direction:column;gap:8px}'
    + '.vx-multi-row{display:flex;align-items:center;gap:10px;padding:8px;border:1px solid rgba(255,255,255,.09);border-radius:9px;background:rgba(255,255,255,.02);flex-wrap:wrap}'
    + '.vx-multi-row.selected{border-color:var(--primary);background:rgba(16,185,129,.08)}'
    + '.vx-multi-check{width:18px;height:18px;accent-color:var(--primary);cursor:pointer;flex-shrink:0}'
    + '.vx-multi-thumb{width:40px;height:40px;border-radius:6px;object-fit:cover;flex-shrink:0}'
    + '.vx-multi-info{flex:1;min-width:130px;font-size:.86rem}'
    + '.vx-multi-info strong{display:block}'
    + '.vx-inline-step{display:inline-flex;align-items:center;border:1px solid rgba(255,255,255,.2);border-radius:8px;overflow:hidden;flex-shrink:0}'
    + '.vx-inline-step button{border:0;background:rgba(255,255,255,.06);color:var(--text);padding:4px 10px;font-weight:700;cursor:pointer;font-size:.9rem}'
    + '.vx-inline-step span{padding:0 9px;font-weight:700;min-width:26px;text-align:center;font-size:.86rem}'
    + '.vx-action-row{display:flex;gap:10px;flex-wrap:wrap}'
    + '.vx-action-row .btn-primary,.vx-action-row .btn-ghost{flex:1;min-width:140px;text-align:center}'
    + '.muted{opacity:.7;font-size:.9rem}'
    + '.empty{padding:40px 20px;border:1px dashed rgba(255,255,255,.16);border-radius:var(--radius-card);text-align:center;opacity:.75;animation:nc-fade-in .4s ease both}'
    + 'input,textarea,select{width:100%;background:rgba(255,255,255,.04);color:var(--text);border:1px solid rgba(255,255,255,.15);border-radius:calc(var(--radius-btn) / 1.4);padding:9px 12px;font:inherit}'
    + 'label{display:block;font-size:.86rem;opacity:.8;margin-bottom:6px}.field{margin-bottom:14px}'
    // /account dashboard + course access page
    + '.acct-nav{display:flex;gap:10px;flex-wrap:wrap;margin:0 0 22px;align-items:center}'
    + '.acct-btn{padding:10px 16px;border-radius:var(--radius-btn);border:1px solid rgba(255,255,255,.14);font-weight:600;font-size:var(--btn-font)}'
    + '.acct-btn:hover,.acct-btn.active{border-color:var(--primary);color:var(--primary)}'
    + '.acct-home{opacity:.78;border-style:dashed}'
    + '.acct-menu-wrap{position:relative;display:inline-flex;align-items:center}'
    + '.acct-icon-btn{width:38px;height:38px;border-radius:999px;border:1px solid var(--acct-icon-border,transparent);background:var(--acct-icon-bg,transparent);color:var(--acct-icon-color,var(--text));opacity:.95;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0;transition:opacity .18s ease,color .18s ease,background .18s ease,border-color .18s ease}'
    + '.acct-icon-btn:hover,.acct-icon-btn[aria-expanded="true"]{opacity:1;filter:brightness(1.08)}'
    + '.acct-icon-btn:focus-visible{outline:2px solid var(--primary);outline-offset:2px}'
    + '.acct-dropdown{position:absolute;top:calc(100% + 10px);right:0;width:min(260px,calc(100vw - 24px));background:var(--card);border:1px solid rgba(255,255,255,.14);border-radius:var(--radius-card);padding:8px;box-shadow:0 20px 44px rgba(0,0,0,.42);z-index:50;display:flex;flex-direction:column;gap:2px;animation:nc-fade-up .18s ease both}'
    + '.acct-dropdown[hidden]{display:none}'
    + '.nav-right .acct-dropdown,.acct-pos-left .acct-dropdown{right:auto;left:0}'
    + '.acct-pos-left.nav-right .acct-dropdown{left:auto;right:0}'
    + '@media (min-width:641px){.acct-pos-center:not(.nav-center) .acct-dropdown{left:50%;right:auto;transform:translateX(-50%)}}'
    + '.acct-menu-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px 10px;border-bottom:1px solid rgba(255,255,255,.1);margin-bottom:4px}'
    + '.acct-menu-user{font-size:.82rem;font-weight:700;opacity:.85;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
    + '.acct-menu-close{width:26px;height:26px;border-radius:999px;border:0;background:transparent;color:var(--text);opacity:.65;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0;flex-shrink:0}'
    + '.acct-menu-close:hover{opacity:1;background:rgba(255,255,255,.1)}'
    + '.acct-menu-item{display:flex;align-items:center;padding:9px 10px;border-radius:calc(var(--radius-btn) / 1.2);font-size:.9rem;font-weight:500;color:var(--text);transition:background .15s ease,color .15s ease}'
    + '.acct-menu-item:hover,.acct-menu-item:focus-visible{background:rgba(255,255,255,.08);color:var(--primary);outline:none}'
    + '.acct-menu-sep{height:1px;background:rgba(255,255,255,.1);margin:4px 6px}'
    + '.acct-menu-logout{color:#fca5a5}'
    + '.acct-menu-logout:hover,.acct-menu-logout:focus-visible{color:#fecaca;background:rgba(239,68,68,.14)}'
    + '@media (max-width:640px){.acct-dropdown{position:fixed;top:68px;right:12px;left:auto;width:min(280px,calc(100vw - 24px))}.nav-right .acct-dropdown,.acct-pos-left .acct-dropdown{right:auto;left:12px}.acct-pos-left.nav-right .acct-dropdown{left:auto;right:12px}}'
    + '.course-video{width:100%;aspect-ratio:16/9;border:0;border-radius:var(--radius-card);background:#000;display:block;margin-bottom:6px}'
    + '.panel{background:var(--card);border:1px solid rgba(255,255,255,.1);border-radius:var(--radius-card);padding:18px;margin-bottom:16px}'
    + '.panel h2{margin:0 0 10px;font-size:1.05rem}'
    + '.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px}'
    + '.hint{font-size:.8rem;opacity:.65;margin:6px 0 0}'
    + '.pill{display:inline-block;padding:3px 10px;border-radius:999px;background:rgba(255,255,255,.08);font-size:.75rem}'
    + '.badge-complete{display:inline-block;font-size:.7rem;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:#052e1b;background:#10b981;border-radius:999px;padding:2px 9px}'
    + '.invoice-card{border:1px solid rgba(255,255,255,.12);border-radius:var(--radius-card);padding:14px;margin-bottom:12px;background:var(--card)}'
    + '.quota-bar{height:10px;border-radius:999px;background:rgba(255,255,255,.12);overflow:hidden;margin:6px 0}'
    + '.quota-bar span{display:block;height:100%;background:var(--primary);width:0}'
    + '.lp-wrap{margin:6px 0 8px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}'
    + '.lp-bar{flex:1;min-width:120px;height:6px;border-radius:999px;background:rgba(255,255,255,.12);overflow:hidden}'
    + '.lp-bar span{display:block;height:100%;background:#10b981;width:0;transition:width .25s ease}'
    + '.lp-meta{font-size:.74rem;opacity:.75}'
    + '.lp-done{display:inline-flex;align-items:center;gap:3px;font-size:.72rem;font-weight:700;padding:2px 8px;border-radius:999px;background:rgba(16,185,129,.18);color:#6ee7b7;border:1px solid rgba(16,185,129,.35)}'
    + '.cur-item{border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:10px;margin-bottom:10px;background:rgba(255,255,255,.03)}'
    + '.cur-item[draggable="true"]{cursor:grab}'
    + '.cur-lesson{border:1px solid rgba(255,255,255,.14);border-radius:10px;padding:12px;margin-top:10px;background:rgba(255,255,255,.02)}'
    + '.cur-lesson input,.cur-item input{font-size:.82rem}'
    + '.ed-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,280px),1fr));gap:14px;align-items:stretch}'
    + '.ed-card{display:flex;flex-direction:column;gap:8px;background:var(--card);border:1px solid rgba(255,255,255,.12);border-radius:var(--radius-card);padding:16px;min-width:0;box-sizing:border-box}'
    + '.ed-card h3{margin:0;font-size:1rem;line-height:1.35}'
    + '.ed-card-foot{margin-top:auto;padding-top:8px;display:flex;gap:8px;flex-wrap:wrap;align-items:center}'
    + '.live-item{display:flex;flex-direction:column;gap:8px;border:1px solid rgba(255,255,255,.12);border-radius:var(--radius-card);padding:15px;background:rgba(255,255,255,.03);min-width:0;box-sizing:border-box}'
    + '.live-item p{margin:0}'
    + '.kpi-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:12px;margin-bottom:16px}'
    + '.kpi-card{display:flex;flex-direction:column;gap:4px;background:var(--card);border:1px solid rgba(255,255,255,.12);border-radius:var(--radius-card);padding:14px 16px;min-width:0}'
    + '.kpi-label{font-size:.72rem;text-transform:uppercase;letter-spacing:.05em;opacity:.7;font-weight:700}'
    + '.kpi-val{font-size:1.45rem;font-weight:800;line-height:1.2;font-variant-numeric:tabular-nums}'
    + '.kpi-sub{font-size:.74rem;opacity:.65}'
    + '.num{font-variant-numeric:tabular-nums}'
    + '.pill-row{display:flex;flex-wrap:wrap;gap:6px;align-items:center}'
    + '.pill-ok{background:rgba(16,185,129,.16);color:#10b981;border:1px solid rgba(16,185,129,.35)}'
    + '.pill-bad{background:rgba(244,63,94,.16);color:#f43f5e;border:1px solid rgba(244,63,94,.35)}'
    + '.pill-warn{background:rgba(245,158,11,.16);color:#f59e0b;border:1px solid rgba(245,158,11,.35)}'
    + '.pill-info{background:rgba(56,189,248,.16);color:#0ea5e9;border:1px solid rgba(56,189,248,.35)}'
    + '.pill-muted{background:rgba(148,163,184,.14);opacity:.85;border:1px solid rgba(148,163,184,.28)}'
    + '.filter-bar{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin-bottom:14px;align-items:end}'
    + '.filter-bar label{display:block;font-size:.74rem;font-weight:600;opacity:.75;margin-bottom:4px}'
    + '.filter-bar select{width:100%;box-sizing:border-box;background:var(--card);color:var(--text);border:1px solid rgba(255,255,255,.18);border-radius:calc(var(--radius-btn) / 1.3);padding:8px 10px;font:inherit;font-size:.86rem}'
    + '.pg-bar{display:flex;gap:8px;align-items:center;justify-content:center;flex-wrap:wrap;margin-top:12px}'
    + '.pg-btn{padding:6px 12px;border-radius:8px;border:1px solid rgba(255,255,255,.18);background:transparent;color:var(--text);cursor:pointer;font-size:.82rem}'
    + '.pg-btn:disabled{opacity:.4;cursor:not-allowed}'
    + '.pg-btn.active{background:var(--primary);color:var(--btn-text);border-color:transparent;font-weight:700}'
    + '.chart-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,260px),1fr));gap:14px;margin-bottom:16px}'
    + '.chart-card{background:var(--card);border:1px solid rgba(255,255,255,.12);border-radius:var(--radius-card);padding:16px;display:flex;flex-direction:column;gap:10px;min-width:0}'
    + '.chart-card h3{margin:0;font-size:.94rem}'
    + '.legend-row{display:flex;flex-wrap:wrap;gap:10px;font-size:.78rem}'
    + '.legend-dot{display:inline-block;width:9px;height:9px;border-radius:999px;margin-right:5px;vertical-align:middle}'
    + '.lb-table-wrap{overflow-x:auto;border:1px solid rgba(255,255,255,.12);border-radius:var(--radius-card)}'
    + '.lb-table{width:100%;border-collapse:collapse;font-size:.86rem;min-width:440px}'
    + '.lb-table th,.lb-table td{padding:10px 12px;text-align:left;border-bottom:1px solid rgba(255,255,255,.08)}'
    + '.lb-table th{font-size:.72rem;text-transform:uppercase;letter-spacing:.05em;opacity:.7;font-weight:700}'
    + '.lb-table tr:last-child td{border-bottom:0}'
    + '.lb-table tr.is-me{background:rgba(56,189,248,.12);font-weight:700}'
    + '.as-panel{margin-top:16px;border:1px solid rgba(255,255,255,.18);border-radius:var(--radius-card);background:var(--card);padding:18px}'
    + '.as-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;border-bottom:1px solid rgba(255,255,255,.12);padding-bottom:12px;margin-bottom:14px}'
    + '.as-head h3{margin:0;font-size:1.1rem}'
    + '.as-items{display:flex;flex-direction:column;gap:10px}'
    + '.as-item{border:1px solid rgba(255,255,255,.12);border-left-width:4px;border-radius:10px;padding:12px 14px;background:rgba(255,255,255,.02)}'
    + '.as-item.st-correct{border-left-color:#10b981;background:rgba(16,185,129,.06)}'
    + '.as-item.st-wrong{border-left-color:#f43f5e;background:rgba(244,63,94,.07)}'
    + '.as-item.st-skipped{border-left-color:#f59e0b;background:rgba(245,158,11,.06)}'
    + '.as-item.st-partial{border-left-color:#0ea5e9;background:rgba(56,189,248,.06)}'
    + '.as-ans-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;margin-top:8px;font-size:.84rem}'
    + '.as-note{margin-top:8px;font-size:.82rem;opacity:.85;padding-top:6px;border-top:1px dashed rgba(255,255,255,.14)}'
    + '@media (max-width:420px){.panel,.ed-card,.kpi-card,.chart-card,.as-panel{padding:12px}.kpi-val{font-size:1.25rem}}'
    + '@media print{body.printing-sheet *{visibility:hidden!important}body.printing-sheet #answerSheetPrintArea,body.printing-sheet #answerSheetPrintArea *{visibility:visible!important}body.printing-sheet #answerSheetPrintArea{position:absolute;left:0;top:0;width:100%;background:#fff!important;color:#111!important;border:0!important;box-shadow:none!important;padding:16px!important}body.printing-sheet .no-print{display:none!important}body.printing-sheet .as-item{break-inside:avoid;border-color:#cbd5e1!important;background:#fff!important;color:#111!important}body.printing-sheet .as-item.st-correct{border-left-color:#059669!important;background:#ecfdf5!important}body.printing-sheet .as-item.st-wrong{border-left-color:#e11d48!important;background:#fff1f2!important}body.printing-sheet .as-item.st-skipped{border-left-color:#d97706!important;background:#fffbeb!important}body.printing-sheet .pill{border:1px solid #94a3b8!important;color:#111!important;background:#f8fafc!important}}'
    + '.notice-bar{width:100%;overflow:hidden;white-space:nowrap;border-bottom:1px solid rgba(255,255,255,.08);padding:7px 0;position:relative}'
    + '.notice-track{display:inline-flex;align-items:center;min-width:100%;will-change:transform}'
    + '.notice-track.dir-left{animation:nc-marquee-left var(--notice-dur,18s) linear infinite}'
    + '.notice-track.dir-right{animation:nc-marquee-right var(--notice-dur,18s) linear infinite}'
    + '.notice-bar:hover .notice-track{animation-play-state:paused}'
    + '.notice-item{display:inline-block;padding:0 40px}'
    + '@keyframes nc-marquee-left{from{transform:translateX(0)}to{transform:translateX(-50%)}}'
    + '@keyframes nc-marquee-right{from{transform:translateX(-50%)}to{transform:translateX(0)}}'
    + '@keyframes nc-fade-up{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}'
    + '@keyframes nc-fade-in{from{opacity:0}to{opacity:1}}'
    + '@media (prefers-reduced-motion: reduce){*{animation:none!important;transition:none!important;scroll-behavior:auto!important}}'
    + customThemeCssBlock(design)
    + '</style></head><body class="post-style-' + (design.postStyle === 'boxed' ? 'boxed' : 'seamless') + '">'
    + '<header><div class="wrap nav' + navPosClass + '">' + brandHtml
    + '<nav class="row">' + orderHtml + authHeaderAction + '</nav></div></header>'
    + ((() => {
      if (!design.noticeEnabled) return '';
      const mode = ['text', 'image', 'both'].includes(String(design.noticeMode || 'text').toLowerCase()) ? String(design.noticeMode).toLowerCase() : 'text';
      const nt = String(design.noticeText || '').trim();
      const rawImg = String(design.noticeImageUrl || '').trim();
      let safeImg = '';
      try { const p = new URL(rawImg); if (p.protocol === 'https:') safeImg = p.toString(); } catch (e) {}
      const rawLink = String(design.noticeLink || '').trim();
      let safeLnk = '';
      try { const p = new URL(rawLink); if (p.protocol === 'https:') safeLnk = p.toString(); } catch (e) {}
      const showText = (mode === 'text' || mode === 'both') && Boolean(nt);
      const showImg = (mode === 'image' || mode === 'both') && Boolean(safeImg);
      if (!showText && !showImg) return '';
      const dir = design.noticeDirection === 'right' ? 'right' : 'left';
      const dur = design.noticeSpeed === 'slow' ? '28s' : (design.noticeSpeed === 'fast' ? '10s' : '18s');
      const nBg = HEX_COLOR_RE.test(design.noticeBgColor || '') ? design.noticeBgColor : '#0f172a';
      const nColor = HEX_COLOR_RE.test(design.noticeTextColor || '') ? design.noticeTextColor : '#f8fafc';
      const nSizePx = Math.max(10, Math.min(28, Math.trunc(Number(design.noticeFontSize) || (design.noticeSize === 'small' ? 12 : (design.noticeSize === 'large' ? 17 : 14)))));
      const nWeight = [400, 500, 600, 700, 800].includes(Math.trunc(Number(design.noticeFontWeight))) ? Math.trunc(Number(design.noticeFontWeight)) : (design.noticeBold ? 700 : 500);
      const nFont = fontStackFor(design.noticeFontStyle);
      const imgW = Math.max(16, Math.min(1200, Math.trunc(Number(design.noticeImageWidth) || 120)));
      const imgH = Math.max(16, Math.min(160, Math.trunc(Number(design.noticeImageHeight) || 32)));
      const imgHtml = showImg ? '<img class="notice-img" src="' + escHtml(safeImg) + '" alt="' + escHtml(nt || 'Announcement') + '" style="max-width:' + imgW + 'px;height:' + imgH + 'px;object-fit:contain;vertical-align:middle" />' : '';
      const txtHtml = showText ? '<span>' + escHtml(nt) + '</span>' : '';
      const inner = imgHtml + (showImg && showText ? ' ' : '') + txtHtml;
      const itemContent = safeLnk ? '<a href="' + escHtml(safeLnk) + '" rel="noopener noreferrer" style="color:inherit;text-decoration:none;display:inline-flex;align-items:center;gap:10px">' + inner + '</a>' : '<span style="display:inline-flex;align-items:center;gap:10px">' + inner + '</span>';
      const item = '<span class="notice-item">' + itemContent + '</span>';
      return '<div class="notice-bar" role="region" aria-label="Announcement" style="background:' + nBg + ';color:' + nColor + ';font-size:' + nSizePx + 'px;font-weight:' + nWeight + ';font-family:' + escHtml(nFont) + ';--notice-dur:' + dur + '">'
        + '<div class="notice-track dir-' + dir + '">' + item + item + item + item + '</div></div>';
    })())
    + '<main><div class="wrap">' + catsHtml + body + '</div></main>'
    + ((String(design.footerNote || '').trim() || socialHtml)
      ? '<footer><div class="wrap foot">'
        + (String(design.footerNote || '').trim() ? '<span class="muted">' + escHtml(String(design.footerNote).trim()) + '</span>' : '<span></span>')
        + (socialHtml ? '<div class="foot-links">' + socialHtml + '</div>' : '')
        + '</div></footer>'
      : '')
    + authModalHtml
    + authMenuScript
    + catBarScript
    + '</body></html>';
}

function renderBrandedAuthUi(opts) {
  const o = opts || {};
  const design = o.design || {};
  const inlineModal = Boolean(o.inlineModal);
  const startTab = o.initialTab === 'signup' ? 'signup' : (o.initialTab === 'forgot' ? 'forgot' : 'signin');
  const siteName = String(design.siteName || '').trim().slice(0, 80);
  const logoUrl = safeHttpOrRelativeUrl(design.logoUrl || design.site_logo || '');
  const returnTo = String(o.returnTo || '/auth/callback');
  const brandCode = String(o.brandCode || '');
  const hideCls = (name) => (startTab === name ? '' : ' nc-auth-hide');
  const cfg = JSON.stringify({ brand: brandCode, returnTo: returnTo, initialTab: startTab, inlineModal: inlineModal })
    .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
  const brandHead = (logoUrl || siteName)
    ? '<div class="nc-auth-brand">'
      + (logoUrl ? '<img class="nc-auth-logo" src="' + escHtml(logoUrl) + '" alt="' + escHtml(siteName || 'Site logo') + '" />' : '')
      + (siteName ? '<span class="nc-auth-brand-name">' + escHtml(siteName) + '</span>' : '')
      + '</div>'
    : '';
  const closeHtml = inlineModal
    ? '<button type="button" class="nc-auth-close" id="ncAuthClose" aria-label="Close sign in"><span>Close</span><span aria-hidden="true">&times;</span></button>'
    : '<a class="nc-auth-close" href="/" aria-label="Back to website"><span>Back</span><span aria-hidden="true">&times;</span></a>';
  const wrapStart = inlineModal
    ? '<div id="ncAuthOverlay" class="nc-auth-overlay nc-auth-hide" role="dialog" aria-modal="true" aria-labelledby="ncAuthHeading">'
    : '<div class="nc-auth-page-wrap">';
  const wrapEnd = '</div>';
  return '<style>'
    + '.nc-auth-hide{display:none!important}'
    + '.nc-auth-overlay{position:fixed;inset:0;z-index:9990;display:grid;place-items:center;padding:18px;background:rgba(3,10,28,.78);backdrop-filter:blur(8px)}'
    + '.nc-auth-page-wrap{display:grid;place-items:center;padding:24px 12px}'
    + '.nc-auth-box{position:relative;width:min(380px,calc(100vw - 28px));padding:20px 22px 22px;border:1px solid rgba(177,211,251,.3);border-radius:12px;background:rgba(5,24,61,.98);color:#f3f8ff;box-shadow:0 20px 48px rgba(0,0,0,.45);text-align:left}'
    + '.nc-auth-brand{display:flex;align-items:center;gap:10px;margin-bottom:12px;padding-bottom:10px;border-bottom:1px solid rgba(177,211,251,.16)}'
    + '.nc-auth-logo{width:34px;height:34px;border-radius:8px;object-fit:cover;flex-shrink:0;background:rgba(255,255,255,.08)}'
    + '.nc-auth-brand-name{font-size:14px;font-weight:800;color:#f3f8ff;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
    + '.nc-auth-top{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:8px}'
    + '.nc-auth-kicker{margin:0;color:#9ccaff;font-size:11px;font-weight:800;letter-spacing:.14em;text-transform:uppercase}'
    + '.nc-auth-close{display:inline-flex;align-items:center;gap:4px;padding:5px 11px;border:1px solid rgba(248,113,113,.65);border-radius:999px;color:#fee2e2;background:rgba(185,28,28,.35);font-size:11px;font-weight:700;cursor:pointer;text-decoration:none}'
    + '.nc-auth-close:hover{background:rgba(220,38,38,.65);color:#fff}'
    + '.nc-auth-box h2{margin:0;color:#f3f8ff;font-size:24px;line-height:1.12;letter-spacing:-.03em}'
    + '.nc-auth-intro{margin:8px 0 16px;color:#aac3e4;font-size:12px;line-height:1.5}'
    + '.nc-auth-tabs{display:flex;gap:6px;margin-bottom:14px}'
    + '.nc-auth-tab{flex:1;padding:7px 10px;border:1px solid rgba(177,211,251,.25);border-radius:8px;background:rgba(255,255,255,.04);color:#c7defa;font-size:12px;font-weight:700;cursor:pointer}'
    + '.nc-auth-tab.active{background:#cde5ff;color:#071b45;border-color:#cde5ff}'
    + '.nc-auth-box form{display:flex;flex-direction:column;gap:9px}'
    + '.nc-auth-box label{color:#d9e9ff;font-size:12px;font-weight:700}'
    + '.nc-auth-box input{width:100%;height:42px;border:1px solid rgba(177,211,251,.3);border-radius:8px;padding:0 12px;color:#f3f8ff;background:rgba(4,19,52,.45);outline:none;font:inherit}'
    + '.nc-auth-box input:focus{border-color:#92c4ff;box-shadow:0 0 0 3px rgba(112,174,255,.15)}'
    + '.nc-auth-primary{width:100%;min-height:42px;margin-top:4px;border:0;border-radius:8px;color:#071b45;background:#cde5ff;font-size:12px;font-weight:800;cursor:pointer}'
    + '.nc-auth-primary:disabled{opacity:.6;cursor:wait}'
    + '.nc-auth-text{align-self:center;margin-top:2px;padding:4px 8px;border:0;color:#abd0fa;background:transparent;font-size:11px;font-weight:700;cursor:pointer}'
    + '.nc-auth-divider{display:flex;align-items:center;gap:8px;margin:14px 0 0;color:#7e9cc4;font-size:10px;letter-spacing:.08em;text-transform:uppercase}'
    + '.nc-auth-divider::before,.nc-auth-divider::after{content:"";flex:1;height:1px;background:rgba(177,211,251,.22)}'
    + '.nc-auth-tg{width:100%;display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:43px;padding:0 14px;margin-top:10px;border:1px solid rgba(112,174,255,.45);border-radius:8px;color:#dcebff;background:rgba(112,174,255,.12);font-size:12px;font-weight:800;cursor:pointer}'
    + '.nc-auth-tg:disabled{opacity:.6;cursor:wait}'
    + '.nc-auth-tg-open{width:100%;min-height:39px;margin-top:8px;display:inline-flex;align-items:center;justify-content:center;border:1px solid rgba(112,174,255,.5);border-radius:8px;color:#dcebff;background:rgba(42,171,238,.18);font-size:12px;font-weight:700;text-decoration:none}'
    + '.nc-auth-msg{min-height:20px;margin:12px 0 0;font-size:11px;line-height:1.45;text-align:center}'
    + '.nc-auth-msg.err{color:#ffadad}.nc-auth-msg.ok{color:#a6e5c7}'
    + '</style>'
    + wrapStart
    + '<div class="nc-auth-box">'
    + brandHead
    + '<div class="nc-auth-top"><p class="nc-auth-kicker" id="ncAuthKicker">' + (startTab === 'signup' ? 'Create your account' : (startTab === 'forgot' ? 'Reset password' : 'Welcome back')) + '</p>' + closeHtml + '</div>'
    + '<h2 id="ncAuthHeading">' + (startTab === 'signup' ? 'Join ' + escHtml(siteName || 'us') : (startTab === 'forgot' ? 'Forgot your password?' : 'Sign in to continue')) + '</h2>'
    + '<p class="nc-auth-intro" id="ncAuthIntro">' + (startTab === 'signup' ? 'Use your email to receive a verification code.' : (startTab === 'forgot' ? 'Enter your email to receive a password reset code.' : 'Sign in with your email, password, or Telegram.')) + '</p>'
    + '<div class="nc-auth-tabs">'
    + '<button type="button" class="nc-auth-tab' + (startTab === 'signin' ? ' active' : '') + '" data-nc-tab="signin">Sign In</button>'
    + '<button type="button" class="nc-auth-tab' + (startTab === 'signup' ? ' active' : '') + '" data-nc-tab="signup">Sign Up</button>'
    + '</div>'
    + '<section id="ncTabSignin" class="' + hideCls('signin').trim() + '">'
    + '<form id="ncSigninForm">'
    + '<label for="ncSigninEmail">Email address</label><input id="ncSigninEmail" type="email" autocomplete="email" required placeholder="you@example.com" />'
    + '<label for="ncSigninPass">Password</label><input id="ncSigninPass" type="password" autocomplete="current-password" required placeholder="Enter your password" />'
    + '<button class="nc-auth-primary" type="submit">Sign In</button>'
    + '<button class="nc-auth-text" type="button" data-nc-tab="forgot">Forgot password?</button>'
    + '</form></section>'
    + '<section id="ncTabSignup" class="' + hideCls('signup').trim() + '">'
    + '<form id="ncSignupEmailForm"><label for="ncSignupEmail">Email address</label><input id="ncSignupEmail" type="email" autocomplete="email" required placeholder="you@example.com" /><button class="nc-auth-primary" type="submit">Get code</button></form>'
    + '<form id="ncSignupCodeForm" class="nc-auth-hide"><label for="ncSignupCode">Verification code</label><input id="ncSignupCode" inputmode="numeric" maxlength="6" autocomplete="one-time-code" required placeholder="000000" /><button class="nc-auth-primary" type="submit">Verify code</button><button class="nc-auth-text" type="button" id="ncSignupDiff">Use a different email</button></form>'
    + '<form id="ncSignupPassForm" class="nc-auth-hide"><label for="ncSignupPass">Password</label><input id="ncSignupPass" type="password" autocomplete="new-password" required minlength="8" placeholder="At least 8 characters" /><label for="ncSignupConf">Confirm password</label><input id="ncSignupConf" type="password" autocomplete="new-password" required minlength="8" placeholder="Re-enter your password" /><button class="nc-auth-primary" type="submit">Save password &amp; sign in</button></form>'
    + '</section>'
    + '<section id="ncTabForgot" class="' + hideCls('forgot').trim() + '">'
    + '<form id="ncForgotEmailForm"><label for="ncForgotEmail">Email address</label><input id="ncForgotEmail" type="email" autocomplete="email" required placeholder="you@example.com" /><button class="nc-auth-primary" type="submit">Send reset code</button><button class="nc-auth-text" type="button" data-nc-tab="signin">Back to Sign In</button></form>'
    + '<form id="ncForgotCodeForm" class="nc-auth-hide"><label for="ncForgotCode">Verification code</label><input id="ncForgotCode" inputmode="numeric" maxlength="6" autocomplete="one-time-code" required placeholder="000000" /><button class="nc-auth-primary" type="submit">Verify code</button><button class="nc-auth-text" type="button" id="ncForgotDiff">Use a different email</button></form>'
    + '<form id="ncForgotPassForm" class="nc-auth-hide"><label for="ncForgotPass">New password</label><input id="ncForgotPass" type="password" autocomplete="new-password" required minlength="8" placeholder="At least 8 characters" /><label for="ncForgotConf">Confirm new password</label><input id="ncForgotConf" type="password" autocomplete="new-password" required minlength="8" placeholder="Re-enter your password" /><button class="nc-auth-primary" type="submit">Update password &amp; sign in</button></form>'
    + '</section>'
    + '<div id="ncTgBlock" class="' + (startTab === 'forgot' ? 'nc-auth-hide' : '') + '">'
    + '<div class="nc-auth-divider"><span>or</span></div>'
    + '<button id="ncTgStartBtn" class="nc-auth-tg" type="button"><svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21.9 4.6c.3-1.2-.8-2.1-1.9-1.7L2.9 9.5c-1.2.5-1.1 2.2.1 2.5l4.4 1.4 1.7 5.3c.3 1 1.6 1.2 2.3.4l2.5-2.6 4.7 3.5c.9.7 2.2.2 2.4-.9l3-14.5zM8.8 12.6l8.6-5.4c.2-.1.4.2.2.3l-7.1 6.4-.3 3.2-1.4-4.5z"/></svg><span>Continue with Telegram</span></button>'
    + '<a id="ncTgOpenLink" class="nc-auth-tg-open nc-auth-hide" href="#" target="_blank" rel="noopener noreferrer">Open the Telegram bot again</a>'
    + '</div>'
    + '<p id="ncAuthMsg" class="nc-auth-msg" role="status" aria-live="polite"></p>'
    + '</div>'
    + wrapEnd
    + '<script>(function(){'
    + 'var CFG=' + cfg + ';'
    + 'var overlay=document.getElementById("ncAuthOverlay");'
    + 'var closeBtn=document.getElementById("ncAuthClose");'
    + 'var msg=document.getElementById("ncAuthMsg");'
    + 'var kicker=document.getElementById("ncAuthKicker");'
    + 'var heading=document.getElementById("ncAuthHeading");'
    + 'var intro=document.getElementById("ncAuthIntro");'
    + 'var tgBlock=document.getElementById("ncTgBlock");'
    + 'var tgBtn=document.getElementById("ncTgStartBtn");'
    + 'var tgOpen=document.getElementById("ncTgOpenLink");'
    + 'var isMob=/Android|iPhone|iPad|iPod/i.test(navigator.userAgent||"");'
    + 'var tgKey="nc_tg_pending:"+(CFG.brand||"")+":"+(CFG.returnTo||"");'
    + 'var st={signupEmail:"",signupToken:"",forgotEmail:"",forgotToken:"",tgChallengeId:"",tgLoginUrl:"",tgTimer:null,tgTries:0,tgBusy:false,tgDone:false};'
    + 'function show(t,ok){if(!msg)return;msg.textContent=t||"";msg.className=t?(ok?"nc-auth-msg ok":"nc-auth-msg err"):"nc-auth-msg";}'
    + 'function saveTg(id,url,exp){try{sessionStorage.setItem(tgKey,JSON.stringify({id:id,url:url,exp:Number(exp)||(Date.now()+290000)}));}catch(e){}}'
    + 'function clearTg(){try{sessionStorage.removeItem(tgKey);}catch(e){}}'
    + 'function loadTg(){try{var r=sessionStorage.getItem(tgKey);if(!r)return null;var p=JSON.parse(r);if(!p||!p.id||!p.url||p.url.indexOf("https://t.me/")!==0)return null;if(p.exp&&p.exp<=Date.now()){clearTg();return null;}return p;}catch(e){return null;}}'
    + 'function setTgLabel(l){var s=tgBtn&&tgBtn.querySelector("span");if(s)s.textContent=l;}'
    + 'function stopPoll(){if(st.tgTimer){clearInterval(st.tgTimer);st.tgTimer=null;}st.tgTries=0;}'
    + 'function resetTg(){stopPoll();clearTg();st.tgChallengeId="";st.tgLoginUrl="";st.tgBusy=false;st.tgDone=false;if(tgOpen){tgOpen.classList.add("nc-auth-hide");tgOpen.setAttribute("href","#");}if(tgBtn){tgBtn.disabled=false;setTgLabel("Continue with Telegram");}}'
    + 'function step(pre,n){var m={1:"EmailForm",2:"CodeForm",3:"PassForm"};for(var i=1;i<=3;i++){var el=document.getElementById(pre+m[i]);if(el)el.classList.toggle("nc-auth-hide",i!==n);}}'
    + 'function switchTab(t){var map={signin:"ncTabSignin",signup:"ncTabSignup",forgot:"ncTabForgot"};for(var k in map){var el=document.getElementById(map[k]);if(el)el.classList.toggle("nc-auth-hide",k!==t);}var btns=document.querySelectorAll("[data-nc-tab]");for(var j=0;j<btns.length;j++){if(btns[j].classList.contains("nc-auth-tab"))btns[j].classList.toggle("active",btns[j].getAttribute("data-nc-tab")===t);}if(tgBlock)tgBlock.classList.toggle("nc-auth-hide",t==="forgot");if(kicker)kicker.textContent=t==="signup"?"Create your account":(t==="forgot"?"Reset password":"Welcome back");if(heading)heading.textContent=t==="signup"?"Create your account":(t==="forgot"?"Forgot your password?":"Sign in to continue");if(intro)intro.textContent=t==="signup"?"Use your email to receive a verification code.":(t==="forgot"?"Enter your email to receive a password reset code.":"Sign in with your email, password, or Telegram.");show("",true);}'
    + 'function openModal(t){if(!overlay)return;switchTab(t||"signin");overlay.classList.remove("nc-auth-hide");}'
    + 'function closeModal(){if(!overlay)return;overlay.classList.add("nc-auth-hide");}'
    + 'var openers=document.querySelectorAll("[data-nc-auth-open]");for(var a=0;a<openers.length;a++){openers[a].addEventListener("click",function(e){if(!overlay)return;e.preventDefault();openModal(e.currentTarget.getAttribute("data-nc-auth-open"));});}'
    + 'if(closeBtn&&overlay)closeBtn.addEventListener("click",closeModal);'
    + 'if(overlay)overlay.addEventListener("click",function(e){if(e.target===overlay)closeModal();});'
    + 'document.addEventListener("keydown",function(e){if(e.key==="Escape"&&overlay&&!overlay.classList.contains("nc-auth-hide"))closeModal();});'
    + 'var tbtns=document.querySelectorAll("[data-nc-tab]");for(var b=0;b<tbtns.length;b++){tbtns[b].addEventListener("click",function(e){switchTab(e.currentTarget.getAttribute("data-nc-tab"));});}'
    + 'function post(p,body){return fetch(p,{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json","accept":"application/json"},body:JSON.stringify(body)}).then(function(r){return r.text().then(function(txt){var d={},nonJson=false;if(txt){try{var parsed=JSON.parse(txt);if(parsed&&typeof parsed==="object")d=parsed;else nonJson=true;}catch(e){nonJson=true;}}return {ok:r.ok,status:r.status,data:d,nonJson:nonJson};});});}'
    + 'function finish(r){if(r.ok&&r.data.redirect_url){st.tgDone=true;stopPoll();clearTg();show("Success — redirecting...",true);location.href=r.data.redirect_url;return true;}return false;}'
    + 'function fail(r,fb){var base=(r.data&&r.data.message)||fb||"Something went wrong. Please try again.";var code=(r.data&&(r.data.error||r.data.code||r.data.state))||(r.nonJson?("NON_JSON_"+r.status):(!r.ok?("HTTP_"+r.status):""));if(code&&base.indexOf(String(code))===-1){base=base+" [code: "+code+"]";}show(base,false);}'
    + 'var sf=document.getElementById("ncSigninForm");if(sf)sf.addEventListener("submit",function(e){e.preventDefault();show("Signing in...",true);post("/api/auth/nc/login",{brand_unique_code:CFG.brand,return_to:CFG.returnTo,email:document.getElementById("ncSigninEmail").value.trim(),password:document.getElementById("ncSigninPass").value}).then(function(r){if(!finish(r))fail(r,"Unable to sign in.");});});'
    + 'var sue=document.getElementById("ncSignupEmailForm");if(sue)sue.addEventListener("submit",function(e){e.preventDefault();show("Sending code...",true);var em=document.getElementById("ncSignupEmail").value.trim();post("/api/auth/nc/signup/request-code",{brand_unique_code:CFG.brand,return_to:CFG.returnTo,email:em}).then(function(r){if(r.ok){st.signupEmail=em;step("ncSignup",2);show("Verification code sent to your email.",true);return;}if(r.data.code==="ACCOUNT_EXISTS"){document.getElementById("ncSigninEmail").value=em;switchTab("signin");show("This email already has an account — please sign in.",false);return;}fail(r,"Unable to send the verification code.");});});'
    + 'var suc=document.getElementById("ncSignupCodeForm");if(suc)suc.addEventListener("submit",function(e){e.preventDefault();show("Verifying...",true);post("/api/auth/nc/signup/verify-code",{brand_unique_code:CFG.brand,return_to:CFG.returnTo,email:st.signupEmail,code:document.getElementById("ncSignupCode").value.trim()}).then(function(r){if(r.ok&&r.data.setupToken){st.signupToken=r.data.setupToken;step("ncSignup",3);show("Email confirmed — choose your password.",true);return;}fail(r,"The verification code is invalid or expired.");});});'
    + 'var sup=document.getElementById("ncSignupPassForm");if(sup)sup.addEventListener("submit",function(e){e.preventDefault();show("Creating your account...",true);post("/api/auth/nc/signup/set-password",{brand_unique_code:CFG.brand,return_to:CFG.returnTo,email:st.signupEmail,setupToken:st.signupToken,password:document.getElementById("ncSignupPass").value,confirmPassword:document.getElementById("ncSignupConf").value}).then(function(r){if(!finish(r))fail(r,"Unable to create the account.");});});'
    + 'var fe=document.getElementById("ncForgotEmailForm");if(fe)fe.addEventListener("submit",function(e){e.preventDefault();show("Sending reset code...",true);var em=document.getElementById("ncForgotEmail").value.trim();post("/api/auth/nc/password/forgot",{brand_unique_code:CFG.brand,return_to:CFG.returnTo,email:em}).then(function(r){if(r.ok){st.forgotEmail=em;step("ncForgot",2);show("If that email is registered, a reset code is on its way.",true);return;}fail(r,"Unable to send the reset code.");});});'
    + 'var fc=document.getElementById("ncForgotCodeForm");if(fc)fc.addEventListener("submit",function(e){e.preventDefault();show("Verifying...",true);post("/api/auth/nc/password/verify-code",{brand_unique_code:CFG.brand,return_to:CFG.returnTo,email:st.forgotEmail,code:document.getElementById("ncForgotCode").value.trim()}).then(function(r){if(r.ok&&r.data.setupToken){st.forgotToken=r.data.setupToken;step("ncForgot",3);show("Code verified — choose a new password.",true);return;}fail(r,"The reset code is invalid or expired.");});});'
    + 'var fp=document.getElementById("ncForgotPassForm");if(fp)fp.addEventListener("submit",function(e){e.preventDefault();show("Resetting your password...",true);post("/api/auth/nc/password/reset",{brand_unique_code:CFG.brand,return_to:CFG.returnTo,email:st.forgotEmail,setupToken:st.forgotToken,password:document.getElementById("ncForgotPass").value,confirmPassword:document.getElementById("ncForgotConf").value}).then(function(r){if(!finish(r))fail(r,"Unable to reset the password.");});});'
    + 'var sde=document.getElementById("ncSignupDiff");if(sde)sde.addEventListener("click",function(){step("ncSignup",1);show("",true);});'
    + 'var fde=document.getElementById("ncForgotDiff");if(fde)fde.addEventListener("click",function(){step("ncForgot",1);show("",true);});'
    + 'function checkTg(manual){if(st.tgDone||st.tgBusy)return;if(!st.tgChallengeId){if(manual)show("Request a Telegram login link first.",false);return;}st.tgBusy=true;if(manual&&tgBtn){tgBtn.disabled=true;setTgLabel("Verifying...");show("Checking Telegram confirmation...",true);}post("/api/auth/nc/telegram/verify",{brand_unique_code:CFG.brand,return_to:CFG.returnTo,challenge_id:st.tgChallengeId}).then(function(r){st.tgBusy=false;if(st.tgDone)return;if(r.ok&&r.data.status==="pending"){if(manual){if(tgBtn)tgBtn.disabled=false;setTgLabel("I clicked Start — Verify & Sign In");var ps=(r.data&&(r.data.state||r.data.status))||"pending";var ls=r.data&&r.data.last_webhook_status?String(r.data.last_webhook_status):"none";var lr=r.data&&r.data.last_webhook_reason?String(r.data.last_webhook_reason):"no_webhook_hit_yet";show((r.data&&r.data.message)||("Not confirmed yet — open the Telegram bot, tap Start, then click Verify & Sign In again. [state: "+ps+" | webhook: "+ls+" ("+lr+")]"),true);}return;}if(r.ok&&r.data.redirect_url){finish(r);return;}var dg=(r.data&&(r.data.state||r.data.error))||("HTTP_"+r.status);if(r.status===401||r.status===410){resetTg();show(((r.data&&r.data.message)||"Your Telegram login link expired. Please request a new one.")+" [state: "+dg+"]",false);return;}if(manual){if(tgBtn)tgBtn.disabled=false;setTgLabel("I clicked Start — Verify & Sign In");show(((r.data&&r.data.message)||"Telegram verification failed.")+" [state: "+dg+"]",false);}}).catch(function(){st.tgBusy=false;if(manual&&!st.tgDone){if(tgBtn)tgBtn.disabled=false;setTgLabel("I clicked Start — Verify & Sign In");show("Unable to reach the server. Please try again.",false);}});}'
    + 'function startPoll(){stopPoll();st.tgTimer=setInterval(function(){st.tgTries+=1;if(st.tgTries>40){resetTg();show("Telegram confirmation timed out. Please try again.",false);return;}checkTg(false);},3000);}'
    + 'function activateTg(id,url,exp){st.tgChallengeId=id;st.tgLoginUrl=url;saveTg(id,url,exp);if(tgOpen){tgOpen.setAttribute("href",url);tgOpen.classList.remove("nc-auth-hide");}if(tgBtn)tgBtn.disabled=false;setTgLabel("I clicked Start — Verify & Sign In");}'
    + 'var saved=loadTg();if(saved){activateTg(saved.id,saved.url,saved.exp);if(overlay)openModal("signin");show("Returned from Telegram? Click \\"I clicked Start — Verify & Sign In\\" to continue.",true);startPoll();}'
    + 'if(tgBtn)tgBtn.addEventListener("click",function(){if(st.tgChallengeId){checkTg(true);return;}tgBtn.disabled=true;show("Creating your Telegram login link...",true);post("/api/auth/nc/telegram/request-link",{brand_unique_code:CFG.brand,return_to:CFG.returnTo}).then(function(r){var lu=r.data&&typeof r.data.login_url==="string"?r.data.login_url:"";var ci=r.data&&typeof r.data.challenge_id==="string"?r.data.challenge_id:"";if(r.ok&&ci&&lu.indexOf("https://t.me/")===0){activateTg(ci,lu,r.data.expires_at);startPoll();show("Telegram opened. Tap Start in the bot, then click \\"I clicked Start — Verify & Sign In\\".",true);if(isMob){location.href=lu;}else{try{window.open(lu,"_blank","noopener,noreferrer");}catch(e){}}return;}resetTg();var dg=(r.data&&(r.data.error||r.data.code||r.data.state))||(r.nonJson?("NON_JSON_"+r.status):(r.ok?"INVALID_LINK_SHAPE":("HTTP_"+r.status)));var msgTxt=(r.data&&r.data.message)||"Telegram login is unavailable right now.";if(dg&&msgTxt.indexOf(String(dg))===-1){msgTxt=msgTxt+" [code: "+dg+"]";}show(msgTxt,false);}).catch(function(){resetTg();show("Unable to reach the server. Please try again. [code: NETWORK_ERROR]",false);});});'
    + '})();</script>';
}
`;

const RUNTIME_SOURCE_ADMIN_A = String.raw`
function adminColorRow(name, label, value) {
  const hex = escHtml(value);
  return '<div><label>' + escHtml(label) + '</label><div class="color-row">'
    + '<input type="color" data-pick="' + name + '" value="' + hex + '" />'
    + '<input type="text" name="' + name + '" data-hex="' + name + '" value="' + hex + '" /></div></div>';
}

function adminSizeSelect(name, label, value) {
  const sizes = [['sm', 'Small'], ['md', 'Medium'], ['lg', 'Large']];
  return '<div><label>' + escHtml(label) + '</label><select name="' + name + '">'
    + sizes.map((pair) => '<option value="' + pair[0] + '"' + (value === pair[0] ? ' selected' : '') + '>' + pair[1] + '</option>').join('')
    + '</select></div>';
}

function renderAdminHtml(options) {
  const design = options.design;
  const posts = options.posts || [];
  const loginHref = options.loginHref;
  const bgStops = Array.isArray(design.bgGradientStops) && design.bgGradientStops.length ? design.bgGradientStops : [design.bgColor || '#050505', '#0f172a'];
  const headerStops = Array.isArray(design.headerBgGradientStops) ? design.headerBgGradientStops : [];
  const footerStops = Array.isArray(design.footerBgGradientStops) ? design.footerBgGradientStops : [];

  return '<!doctype html><html lang="en"><head><meta charset="utf-8" />'
    + '<meta name="viewport" content="width=device-width,initial-scale=1" />'
    + '<meta name="robots" content="noindex, nofollow" />'
    + '<title>' + escHtml(withSiteTitle('Admin', design, options.hostname || '')) + '</title>'
    + '<style>'
    + themeVars(design)
    + 'body{margin:0;background:var(--bg);background-image:var(--bg-paint);color:var(--text);font-family:system-ui,-apple-system,sans-serif;padding:24px;font-size:.95rem}'
    + '.wrap{max-width:960px;margin:0 auto}'
    + '.top{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:20px}'
    + '.panel{background:var(--card);border:1px solid rgba(255,255,255,.1);border-radius:var(--radius-card);padding:20px;margin-bottom:20px}'
    + 'h1,h2{margin:0 0 12px}h1{font-size:1.3rem}h2{font-size:1.05rem}'
    + '.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px}'
    + 'label{display:block;font-size:.82rem;opacity:.75;margin-bottom:6px}'
    + 'input,textarea,select{width:100%;box-sizing:border-box;background:rgba(255,255,255,.05);color:var(--text);border:1px solid rgba(255,255,255,.16);border-radius:calc(var(--radius-btn) / 1.4);padding:9px 12px;font:inherit}'
    + '.color-row{display:flex;gap:8px;align-items:center}.color-row input[type=color]{width:52px;height:40px;padding:2px;cursor:pointer}'
    + '.btn{background:var(--primary);color:var(--btn-text);border:0;border-radius:var(--radius-btn);padding:var(--btn-padding);font-weight:600;font-size:var(--btn-font);cursor:pointer}'
    + '.btn-ghost{background:transparent;color:var(--text);border:1px solid rgba(255,255,255,.18);border-radius:var(--radius-btn);padding:6px 12px;cursor:pointer;text-decoration:none;font-size:.84rem;display:inline-block}'
    + '.row-item{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:9px 0;border-bottom:1px solid rgba(255,255,255,.08);flex-wrap:wrap}'
    + '.row-item:last-child{border-bottom:0}'
    + '.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}'
    + '.muted{opacity:.6;font-size:.82rem}'
    + '.item-fields{display:flex;gap:8px;flex:1;min-width:220px}'
    + '.item-fields input{font-size:.86rem}'
    + '.msg{margin-top:10px;font-size:.86rem;color:#6ee7b7;min-height:1.1em}'
    + '.hint{font-size:.78rem;opacity:.6;margin:0 0 10px}'
    + '@media (prefers-reduced-motion: reduce){*{animation:none!important;transition:none!important}}'
    + '</style></head><body><div class="wrap">'
    + '<div class="top"><h1>Admin Panel</h1><div class="row"><a class="btn-ghost" href="/">View Site</a>'
    + '<a class="btn-ghost" href="' + escHtml(safeUrl(loginHref)) + '">Re-login</a>'
    + '<a class="btn-ghost" href="/logout">Logout</a></div></div>'
    + '<p class="hint">Saving any panel redeploys this Client Worker with the new settings embedded. Posts stay in KV.</p>'
`;

const RUNTIME_SOURCE_ADMIN_B = String.raw`
    + '<div class="panel"><h2>Site Settings, Branding &amp; Theme</h2><form id="designForm">'
    + '<div id="themeLivePreview" style="margin-bottom:14px;border:1px solid rgba(255,255,255,.16);border-radius:12px;overflow:hidden">'
    + '<div id="lpHeader" style="padding:10px 14px;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid rgba(255,255,255,.08)">'
    + '<span id="lpBrandWrap" style="display:inline-flex;align-items:center;gap:8px">'
    + (design.logoUrl ? '<img id="lpLogo" src="' + escHtml(design.logoUrl) + '" alt="Brand logo" style="width:24px;height:24px;border-radius:6px;object-fit:cover' + (design.showLogo === false ? ';display:none' : '') + '" />' : '')
    + '<span id="lpBrand" style="font-weight:700;font-size:.95rem">' + escHtml(design.siteName || 'Preview') + '</span></span>'
    + '<span id="lpAcct" style="display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:999px" aria-hidden="true">'
    + '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="9.2" r="3.2"/><path d="M6.2 18.6a6.4 6.4 0 0 1 11.6 0"/></svg>'
    + '</span></div>'
    + '<div id="lpNotice" style="display:none;padding:5px 12px;font-size:.78rem;white-space:nowrap;overflow:hidden;border-bottom:1px solid rgba(255,255,255,.08)"></div>'
    + '<div id="lpBody" style="padding:14px"><div id="lpCard" style="padding:12px;border-radius:10px">'
    + '<div style="font-weight:600;margin-bottom:6px">Live Theme Preview</div>'
    + '<span id="lpBtn" style="display:inline-block;padding:6px 12px;border-radius:8px;font-weight:600;font-size:.82rem">Primary Button</span>'
    + '</div></div>'
    + '<div id="lpFooter" style="padding:8px 14px;font-size:.76rem;opacity:.75;border-top:1px solid rgba(255,255,255,.08)">Footer preview</div></div>'

    + '<div style="margin-bottom:12px;padding:12px;border:1px solid rgba(255,255,255,.12);border-radius:10px;background:rgba(255,255,255,.03)">'
    + '<div style="font-weight:600;margin-bottom:8px">1. Logo &amp; Favicon</div>'
    + (design.logoUrl
      ? '<div class="row" style="margin-bottom:8px"><img src="' + escHtml(design.logoUrl) + '" alt="Brand logo" style="width:44px;height:44px;border-radius:8px;object-fit:cover;border:1px solid rgba(255,255,255,.15)" />'
        + '<span class="muted" style="word-break:break-all">' + escHtml(design.logoUrl) + '</span></div>'
      : '<p class="hint" style="color:#fcd34d;opacity:1;margin:0 0 8px">Please upload your logo in My Section &rarr; Brands. That single logo is used automatically on Checkout, your website header, and as your browser/Google Search favicon.</p>')
    + '<div class="grid2">'
    + '<div><label>Show Logo on Website Header</label><select name="showLogo">'
    + '<option value="true"' + (design.showLogo !== false ? ' selected' : '') + '>ON — Shown in header</option>'
    + '<option value="false"' + (design.showLogo === false ? ' selected' : '') + '>OFF — Hidden in header</option></select></div>'
    + '<div><label>Use Brand Logo as Favicon (Browser Tab &amp; Google Search)</label><select name="showFavicon">'
    + '<option value="true"' + (design.showFavicon !== false ? ' selected' : '') + '>ON — Used as favicon</option>'
    + '<option value="false"' + (design.showFavicon === false ? ' selected' : '') + '>OFF — Do not emit favicon</option></select></div>'
    + '<div><label>Logo Position</label><select name="logoPosition">'
    + '<option value="left"' + (design.logoPosition !== 'center' && design.logoPosition !== 'right' ? ' selected' : '') + '>Left</option>'
    + '<option value="center"' + (design.logoPosition === 'center' ? ' selected' : '') + '>Center</option>'
    + '<option value="right"' + (design.logoPosition === 'right' ? ' selected' : '') + '>Right</option></select></div>'
    + '</div></div>'

    + '<div style="margin-bottom:12px;padding:12px;border:1px solid rgba(255,255,255,.12);border-radius:10px"><div style="font-weight:600;margin-bottom:8px">2. Website Name</div><div class="grid2">'
    + '<div><label>Site name <button type="button" class="btn-ghost" data-clear-input="siteName" style="padding:1px 7px;font-size:.72rem;margin-left:6px">Clear</button></label><input name="siteName" value="' + escHtml(design.siteName) + '" placeholder="Independent from Brand name" /></div>'
    + '<div><label>Show Website Name</label><select name="showSiteName">'
    + '<option value="true"' + (design.showSiteName !== false ? ' selected' : '') + '>Shown</option>'
    + '<option value="false"' + (design.showSiteName === false ? ' selected' : '') + '>Hidden</option></select></div>'
    + '<div><label>Text Mode</label><select name="siteNameMode">'
    + '<option value="solid"' + (design.siteNameMode !== 'gradient' ? ' selected' : '') + '>Solid Color</option>'
    + '<option value="gradient"' + (design.siteNameMode === 'gradient' ? ' selected' : '') + '>Gradient Text</option></select></div>'
    + adminColorRow('siteNameColor', 'Solid Color', design.siteNameColor || design.textColor || '#ffffff')
    + '<div><label>Gradient Stops (2–3 hex)</label><input name="siteNameGradientStops" value="' + escHtml((Array.isArray(design.siteNameGradientStops) ? design.siteNameGradientStops : []).join(', ')) + '" placeholder="#34d399, #38bdf8" /></div>'
    + '<div><label>Gradient Angle (deg)</label><input name="siteNameGradientAngle" type="number" min="0" max="360" value="' + escHtml(design.siteNameGradientAngle ?? 90) + '" /></div>'
    + '<div><label>Bold</label><select name="siteNameBold">'
    + '<option value="true"' + (design.siteNameBold !== false ? ' selected' : '') + '>Bold</option>'
    + '<option value="false"' + (design.siteNameBold === false ? ' selected' : '') + '>Normal</option></select></div>'
    + '<div><label>Text Size</label><select name="siteNameSize">'
    + '<option value="small"' + (design.siteNameSize === 'small' ? ' selected' : '') + '>Small</option>'
    + '<option value="normal"' + (design.siteNameSize !== 'small' && design.siteNameSize !== 'large' ? ' selected' : '') + '>Normal</option>'
    + '<option value="large"' + (design.siteNameSize === 'large' ? ' selected' : '') + '>Large</option></select></div>'
    + '<div><label>Font Style</label><select name="siteNameFontStyle">'
    + ['sans', 'geometric', 'display', 'serif', 'mono'].map((fs) => '<option value="' + fs + '"' + ((design.siteNameFontStyle || 'sans') === fs ? ' selected' : '') + '>' + fs.charAt(0).toUpperCase() + fs.slice(1) + '</option>').join('')
    + '</select></div>'
    + '</div></div>'

    + '<div style="margin-bottom:12px;padding:12px;border:1px solid rgba(255,255,255,.12);border-radius:10px"><div style="font-weight:600;margin-bottom:8px">3. Account Icon</div><div class="grid2">'
    + '<div><label>Account Icon Position</label><select name="accountIconPosition">'
    + '<option value="right"' + (design.accountIconPosition !== 'left' && design.accountIconPosition !== 'center' ? ' selected' : '') + '>Right (default)</option>'
    + '<option value="center"' + (design.accountIconPosition === 'center' ? ' selected' : '') + '>Center</option>'
    + '<option value="left"' + (design.accountIconPosition === 'left' ? ' selected' : '') + '>Left</option></select></div>'
    + adminColorRow('accountIconColor', 'Icon Color', design.accountIconColor || design.textColor || '#f4f4f5')
    + adminColorRow('accountIconBgColor', 'Border / Background Color', design.accountIconBgColor || '')
    + '</div></div>'

    + '<div style="margin-bottom:12px;padding:12px;border:1px solid rgba(255,255,255,.12);border-radius:10px"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;font-weight:600"><span>4. Notice / Marquee Bar</span><span class="muted" style="font-size:.74rem">Auto-collapses when empty or OFF</span></div><div class="grid2">'
    + '<div><label>Enable Notice Bar</label><select name="noticeEnabled">'
    + '<option value="false"' + (design.noticeEnabled !== true ? ' selected' : '') + '>OFF (Hidden)</option>'
    + '<option value="true"' + (design.noticeEnabled === true ? ' selected' : '') + '>ON (Above Category Bar)</option></select></div>'
    + '<div><label>Notice Mode</label><select name="noticeMode">'
    + '<option value="text"' + ((design.noticeMode || 'text') === 'text' ? ' selected' : '') + '>Text only</option>'
    + '<option value="image"' + (design.noticeMode === 'image' ? ' selected' : '') + '>Image only</option>'
    + '<option value="both"' + (design.noticeMode === 'both' ? ' selected' : '') + '>Text + Image</option></select></div>'
    + '<div><label>Notice Text <button type="button" class="btn-ghost" data-clear-input="noticeText" style="padding:1px 7px;font-size:.72rem;margin-left:6px">Clear</button></label><input name="noticeText" value="' + escHtml(design.noticeText || '') + '" placeholder="Empty = bar hidden" /></div>'
    + '<div><label>Optional Link (https:// only)</label><input name="noticeLink" type="url" value="' + escHtml(design.noticeLink || '') + '" placeholder="https://example.com/offer" /></div>'
    + '<div><label>Image URL (https:// only)</label><input name="noticeImageUrl" type="url" value="' + escHtml(design.noticeImageUrl || '') + '" placeholder="https://.../banner.png" /></div>'
    + '<div><label>Image Width (px)</label><input name="noticeImageWidth" type="number" min="16" max="1200" value="' + (Number(design.noticeImageWidth) || 120) + '" /></div>'
    + '<div><label>Image Height (px)</label><input name="noticeImageHeight" type="number" min="16" max="160" value="' + (Number(design.noticeImageHeight) || 32) + '" /></div>'
    + '<div><label>Font Size (px)</label><input name="noticeFontSize" type="number" min="10" max="28" value="' + (Number(design.noticeFontSize) || 14) + '" /></div>'
    + '<div><label>Font Weight</label><select name="noticeFontWeight">'
    + [400, 500, 600, 700, 800].map((w) => '<option value="' + w + '"' + ((Number(design.noticeFontWeight) || (design.noticeBold ? 700 : 500)) === w ? ' selected' : '') + '>' + w + '</option>').join('')
    + '</select></div>'
    + '<div><label>Direction</label><select name="noticeDirection">'
    + '<option value="left"' + (design.noticeDirection !== 'right' ? ' selected' : '') + '>Right &rarr; Left</option>'
    + '<option value="right"' + (design.noticeDirection === 'right' ? ' selected' : '') + '>Left &rarr; Right</option></select></div>'
    + '<div><label>Speed</label><select name="noticeSpeed">'
    + '<option value="slow"' + (design.noticeSpeed === 'slow' ? ' selected' : '') + '>Slow</option>'
    + '<option value="normal"' + (design.noticeSpeed !== 'slow' && design.noticeSpeed !== 'fast' ? ' selected' : '') + '>Normal</option>'
    + '<option value="fast"' + (design.noticeSpeed === 'fast' ? ' selected' : '') + '>Fast</option></select></div>'
    + adminColorRow('noticeBgColor', 'Background Color', design.noticeBgColor || '#0f172a')
    + adminColorRow('noticeTextColor', 'Text Color', design.noticeTextColor || '#f8fafc')
    + '<div><label>Font Style</label><select name="noticeFontStyle">'
    + ['sans', 'geometric', 'display', 'serif', 'mono'].map((fs) => '<option value="' + fs + '"' + ((design.noticeFontStyle || 'sans') === fs ? ' selected' : '') + '>' + fs.charAt(0).toUpperCase() + fs.slice(1) + '</option>').join('')
    + '</select></div>'
    + '</div></div>'

    + '<div style="margin-bottom:12px;padding:12px;border:1px solid rgba(255,255,255,.12);border-radius:10px"><div style="font-weight:600;margin-bottom:8px">4b. Category Bar Layout</div><div class="grid2">'
    + '<div><label>Default Display Mode</label><select name="categoryDisplayMode">'
    + [['text', 'Text only'], ['icon', 'Icon only'], ['image', 'Image only'], ['icon_text', 'Icon + Text'], ['image_text', 'Image + Text']].map((p) => '<option value="' + p[0] + '"' + ((design.categoryDisplayMode || 'text') === p[0] ? ' selected' : '') + '>' + p[1] + '</option>').join('')
    + '</select></div>'
    + '<div><label>Desktop Max Visible (1–10)</label><input name="categoryDesktopMax" type="number" min="1" max="10" value="' + Math.max(1, Math.min(10, Number(design.categoryDesktopMax) || 8)) + '" /></div>'
    + '<div><label>Mobile Max Visible (0–4; 0 = Drawer only)</label><input name="categoryMobileMax" type="number" min="0" max="4" value="' + Math.max(0, Math.min(4, Number.isFinite(Number(design.categoryMobileMax)) ? Number(design.categoryMobileMax) : 3)) + '" /></div>'
    + '<div><label>Show Names on Desktop</label><select name="categoryShowNamesDesktop">'
    + '<option value="true"' + (design.categoryShowNamesDesktop !== false ? ' selected' : '') + '>ON</option>'
    + '<option value="false"' + (design.categoryShowNamesDesktop === false ? ' selected' : '') + '>OFF</option></select></div>'
    + '<div><label>Show Names on Mobile</label><select name="categoryShowNamesMobile">'
    + '<option value="true"' + (design.categoryShowNamesMobile !== false ? ' selected' : '') + '>ON</option>'
    + '<option value="false"' + (design.categoryShowNamesMobile === false ? ' selected' : '') + '>OFF</option></select></div>'
    + '</div></div>'

    + '<div style="margin-bottom:12px;padding:12px;border:1px solid rgba(255,255,255,.12);border-radius:10px"><div style="font-weight:600;margin-bottom:8px">5. Layout &amp; Theme</div>'
    + '<div style="margin-bottom:10px"><label>Theme Preset</label><div class="row" id="themePresets">'
    + '<button type="button" class="btn-ghost" data-preset="dark-emerald">Dark Emerald</button>'
    + '<button type="button" class="btn-ghost" data-preset="midnight-ocean">Midnight Ocean</button>'
    + '<button type="button" class="btn-ghost" data-preset="royal-purple">Royal Purple</button>'
    + '<button type="button" class="btn-ghost" data-preset="warm-sunset">Warm Sunset</button>'
    + '<button type="button" class="btn-ghost" data-preset="clean-light">Clean Light</button>'
    + '</div></div>'
    + '<div class="grid2" style="margin-bottom:10px">'
    + '<div><label>Post Style</label><select name="postStyle">'
    + '<option value="seamless"' + (design.postStyle !== 'boxed' ? ' selected' : '') + '>Seamless (Flat &amp; Borderless)</option>'
    + '<option value="boxed"' + (design.postStyle === 'boxed' ? ' selected' : '') + '>Boxed (Card Frame)</option></select></div>'
    + '<div><label>Grid columns — desktop</label><select name="desktopCols">'
    + [2, 3, 4, 5, 6].map((cols) => '<option value="' + cols + '"' + (design.desktopCols === cols ? ' selected' : '') + '>' + cols + ' per row</option>').join('')
    + '</select></div>'
    + '<div><label>Grid columns — mobile</label><select name="mobileCols">'
    + [1, 2, 3].map((cols) => '<option value="' + cols + '"' + (design.mobileCols === cols ? ' selected' : '') + '>' + cols + ' per row</option>').join('')
    + '</select></div>'
    + '<div><label>Show Hero Heading on Home</label><select name="showHeroHeading">'
    + '<option value="false"' + (design.showHeroHeading !== true ? ' selected' : '') + '>OFF (No duplicate heading)</option>'
    + '<option value="true"' + (design.showHeroHeading === true ? ' selected' : '') + '>ON (Show site name hero)</option></select></div>'
    + '<div><label>Horizontal Carousel Row (Slide Left/Right)</label><select name="edtechCarousel">'
    + '<option value="false"' + (design.edtechCarousel !== true ? ' selected' : '') + '>OFF (Standard Grid)</option>'
    + '<option value="true"' + (design.edtechCarousel === true ? ' selected' : '') + '>ON (Smooth Horizontal Slide Row)</option></select></div>'
    + '<div><label>Tagline <button type="button" class="btn-ghost" data-clear-input="tagline" style="padding:1px 7px;font-size:.72rem;margin-left:6px">Clear</button></label><input name="tagline" value="' + escHtml(design.tagline) + '" placeholder="Optional" /></div>'
    + '</div>'
    + '<div style="margin-bottom:10px;padding:10px;border:1px solid rgba(255,255,255,.08);border-radius:8px"><div style="font-weight:600;margin-bottom:6px;font-size:.88rem">Full Page Background</div><div class="grid2">'
    + '<div><label>Mode</label><select name="bgMode">'
    + '<option value="solid"' + (design.bgMode === 'solid' ? ' selected' : '') + '>Solid Colour</option>'
    + '<option value="linear"' + (design.bgMode === 'linear' ? ' selected' : '') + '>Linear Gradient</option>'
    + '<option value="radial"' + (design.bgMode === 'radial' ? ' selected' : '') + '>Radial Gradient</option></select></div>'
    + adminColorRow('bgColor', 'Solid Colour', design.bgColor)
    + '<div><label>Gradient Stops (2–3 hex)</label><input name="bgGradientStops" value="' + escHtml(bgStops.join(', ')) + '" placeholder="#050505, #0f172a, #1e293b" /></div>'
    + '<div><label>Gradient Angle (deg)</label><input name="bgGradientAngle" type="number" min="0" max="360" value="' + escHtml(design.bgGradientAngle ?? 135) + '" /></div>'
    + '</div></div>'
    + '<div style="margin-bottom:10px;padding:10px;border:1px solid rgba(255,255,255,.08);border-radius:8px"><div style="font-weight:600;margin-bottom:6px;font-size:.88rem">Header Bar</div><div class="grid2">'
    + '<div><label>Mode</label><select name="headerBgMode">'
    + '<option value="solid"' + (design.headerBgMode === 'solid' ? ' selected' : '') + '>Solid Colour</option>'
    + '<option value="linear"' + (design.headerBgMode === 'linear' ? ' selected' : '') + '>Linear Gradient</option>'
    + '<option value="radial"' + (design.headerBgMode === 'radial' ? ' selected' : '') + '>Radial Gradient</option></select></div>'
    + adminColorRow('headerBgColor', 'Solid Colour', design.headerBgColor || design.bgColor)
    + '<div><label>Gradient Stops (2–3 hex)</label><input name="headerBgGradientStops" value="' + escHtml(headerStops.join(', ')) + '" placeholder="#0b1120, #1e293b" /></div>'
    + '<div><label>Gradient Angle (deg)</label><input name="headerBgGradientAngle" type="number" min="0" max="360" value="' + escHtml(design.headerBgGradientAngle ?? 90) + '" /></div>'
    + '</div></div>'
    + '<div style="margin-bottom:10px;padding:10px;border:1px solid rgba(255,255,255,.08);border-radius:8px"><div style="font-weight:600;margin-bottom:6px;font-size:.88rem">Cards &amp; Accents</div><div class="grid2">'
    + adminColorRow('cardBgColor', 'Card Solid Background', design.cardBgColor)
    + adminColorRow('primaryColor', 'Primary Accent', design.primaryColor)
    + adminColorRow('textColor', 'Body Text Color', design.textColor)
    + adminColorRow('btnTextColor', 'Button Text Color', design.btnTextColor)
    + '</div></div>'
    + '<div class="grid2">'
    + '<div><label>Button radius</label><input name="btnRadius" value="' + escHtml(design.btnRadius) + '" placeholder="10px" /></div>'
    + '<div><label>Card radius</label><input name="cardRadius" value="' + escHtml(design.cardRadius) + '" placeholder="14px" /></div>'
    + adminSizeSelect('btnSize', 'Button size', design.btnSize)
    + adminSizeSelect('textSize', 'Text size', design.textSize)
    + adminSizeSelect('cardSize', 'Card size', design.cardSize)
    + '<div><label>Order Access label</label><input name="orderAccessLabel" value="' + escHtml(design.orderAccessLabel) + '" /></div>'
    + '<div><label>Order Access URL</label><input name="orderAccessUrl" value="' + escHtml(design.orderAccessUrl) + '" placeholder="https://..." /></div>'
    + '<div><label>Order Access button</label><select name="orderAccessEnabled">'
    + '<option value="true"' + (design.orderAccessEnabled ? ' selected' : '') + '>Shown</option>'
    + '<option value="false"' + (design.orderAccessEnabled ? '' : ' selected') + '>Hidden</option></select></div>'
    + '</div>'
    + '<div style="margin-top:10px"><label>Custom Theme Code (CSS variables / safe rules only)</label>'
    + '<textarea name="customThemeCss" rows="3" placeholder="--primary:#22c55e; --radius-card:18px;">' + escHtml(design.customThemeCss || '') + '</textarea>'
    + '<p class="hint" style="margin:4px 0 0">Strictly sanitized: script/HTML tags, @import, javascript:, expression(), and non-HTTPS url() values are stripped automatically.</p></div>'
    + '</div>'

    + '<div style="margin-bottom:12px;padding:12px;border:1px solid rgba(255,255,255,.12);border-radius:10px"><div style="font-weight:600;margin-bottom:8px">6. Footer Bar</div><div class="grid2">'
    + '<div><label>Footer note <button type="button" class="btn-ghost" data-clear-input="footerNote" style="padding:1px 7px;font-size:.72rem;margin-left:6px">Clear</button></label><input name="footerNote" value="' + escHtml(design.footerNote) + '" placeholder="Optional" /></div>'
    + '<div><label>Mode</label><select name="footerBgMode">'
    + '<option value="solid"' + (design.footerBgMode === 'solid' ? ' selected' : '') + '>Solid Colour</option>'
    + '<option value="linear"' + (design.footerBgMode === 'linear' ? ' selected' : '') + '>Linear Gradient</option>'
    + '<option value="radial"' + (design.footerBgMode === 'radial' ? ' selected' : '') + '>Radial Gradient</option></select></div>'
    + adminColorRow('footerBgColor', 'Solid Colour', design.footerBgColor || design.bgColor)
    + '<div><label>Gradient Stops (2–3 hex)</label><input name="footerBgGradientStops" value="' + escHtml(footerStops.join(', ')) + '" placeholder="#0b1120, #1e293b" /></div>'
    + '<div><label>Gradient Angle (deg)</label><input name="footerBgGradientAngle" type="number" min="0" max="360" value="' + escHtml(design.footerBgGradientAngle ?? 90) + '" /></div>'
    + '</div></div>'
    + '<div style="margin-top:14px"><button class="btn" type="submit">Save Design</button>'
    + '<div class="msg" id="designMsg"></div></div></form></div>'

    + '<div class="panel"><h2>Categories (add / remove / reorder)</h2>'
    + '<p class="hint">Categories are embedded in this Worker, so saving redeploys it. Posts stay in KV.</p>'
    + '<div id="catList"></div>'
    + '<div class="row" style="margin-top:12px"><button class="btn" type="button" onclick="addCategory()">Add Category</button>'
    + '<button class="btn-ghost" type="button" onclick="saveCategories()">Save Categories</button></div>'
    + '<div class="msg" id="catMsg"></div></div>'

    + '<div class="panel"><h2>Footer Social Links (add / remove / reorder)</h2><div id="socialList"></div>'
    + '<div class="row" style="margin-top:12px"><button class="btn" type="button" onclick="addSocial()">Add Link</button>'
    + '<button class="btn-ghost" type="button" onclick="saveSocial()">Save Links</button></div>'
    + '<div class="msg" id="socialMsg"></div></div>'

    + '<div class="panel"><h2>Site Status</h2>'
    + '<p class="hint">When the site is OFF every No-Code login is blocked at the authworker.</p>'
    + '<div class="row"><button class="btn" type="button" onclick="setStatus(\'on\')">Turn ON</button>'
    + '<button class="btn-ghost" type="button" onclick="setStatus(\'off\')">Turn OFF</button></div>'
    + '<div class="msg" id="statusMsg"></div></div>'

    + '<div class="panel"><h2>Add / Update Post</h2><form id="postForm"><div class="grid2">'
    + '<div><label>Title</label><input name="title" required /></div>'
    + '<div><label>Slug</label><input name="slug" placeholder="my-product" required /></div>'
    + '<div><label>Price</label><input name="price" type="number" step="0.01" value="0" /></div>'
    + '<div><label>Stock (-1 = unlimited)</label><input name="stock" type="number" min="-1" value="-1" /></div>'
    + '<div><label>1) Auto decrement on paid</label><select name="stock_auto_decrement"><option value="true">ON</option><option value="false">OFF</option></select></div>'
    + '<div><label>2) Block when stock = 0</label><select name="stock_block_when_zero"><option value="true">ON</option><option value="false">OFF</option></select></div>'
    + '<div><label>3) Low-stock alert</label><select name="low_stock_alert"><option value="true">ON</option><option value="false">OFF</option></select></div>'
    + '<div><label>Low-stock threshold (units)</label><input name="low_stock_threshold" type="number" min="1" value="5" /></div>'
    + '<div><label>Gadget authenticity (gadget products only)</label><select name="authenticity_type">'
    + '<option value="">— not a gadget —</option><option value="original">Original</option>'
    + '<option value="master_copy">Master Copy</option><option value="copy">Copy</option></select></div>'
    + '<div><label>Auto courier: Full COD</label><select name="courier_full_cod"><option value="false">OFF</option><option value="true">ON</option></select></div>'
    + '<div><label>Auto courier: Partial COD</label><select name="courier_partial_cod"><option value="false">OFF</option><option value="true">ON</option></select></div>'
    + '<div><label>Auto courier: Prepaid</label><select name="courier_prepaid"><option value="false">OFF</option><option value="true">ON</option></select></div>'
    + '<div><label>Category</label><select name="category">'
    + design.categories.map((cat) => '<option value="' + escHtml(cat.id) + '">' + escHtml(cat.name) + '</option>').join('')
    + '<option value="general">General</option></select></div>'
    + '<div><label>Thumbnail URL</label><input name="thumb" placeholder="https://..." /></div>'
    + '<div><label>Serial (KV order — empty = auto max+1)</label><input name="serial" type="number" min="1" placeholder="auto" /></div>'
    + '<div><label>Visibility</label><select name="isHidden">'
    + '<option value="false">Public (index, follow)</option>'
    + '<option value="true">Hidden (noindex, nofollow)</option></select></div>'
    + '<div><label>Publish Status</label><select name="status">'
    + '<option value="published">Published</option>'
    + '<option value="draft">Draft (Unpublished)</option></select></div>'
    + '<div><label>Show on Home Page</label><select name="show_on_home">'
    + '<option value="true">Show on Home &amp; Category Grids</option>'
    + '<option value="false">Landing Page Only (Direct URL)</option></select></div>'
    + '<div><label>Course ID (EdTech — links /account/course/:id)</label><input name="course_id" placeholder="math-101" /></div>'
    + '<div><label>Verified Reviews &amp; Comments</label><select name="reviews_enabled"><option value="true">ON (Verified Buyers)</option><option value="false">OFF</option></select></div>'
    + '<div><label>SEO Title (optional, 60 chars)</label><input name="seoTitle" maxlength="70" placeholder="Custom search title" /></div>'
    + '<div><label>SEO Description (optional, 160 chars)</label><input name="seoDescription" maxlength="160" placeholder="Custom search description" /></div>'
    + '</div><div style="margin-top:10px"><label>Content</label><textarea name="body" rows="4" required></textarea></div>'
    + '<div style="margin-top:12px"><button class="btn" type="submit">Save Post</button>'
    + '<div class="msg" id="postMsg"></div></div></form></div>'

    + '<div class="panel"><h2>Verified Reviews Moderation</h2>'
    + '<div class="row" style="margin-bottom:10px"><label style="margin:0">New Reviews Mode:</label>'
    + '<select id="revModMode" style="width:auto;min-width:180px">'
    + '<option value="auto"' + (design.reviewsModeration === 'approve_first' ? '' : ' selected') + '>Auto Publish</option>'
    + '<option value="approve_first"' + (design.reviewsModeration === 'approve_first' ? ' selected' : '') + '>Approve First</option></select>'
    + '<button class="btn-ghost" type="button" onclick="saveRevModeration()">Save Mode</button>'
    + '<button class="btn-ghost" type="button" onclick="loadAdminReviews()">Refresh</button></div>'
    + '<div id="revAdminList" class="hint">Loading reviews...</div>'
    + '<div class="msg" id="revAdminMsg"></div></div>'

    + '<div class="panel"><h2>Posts Serial Order (' + posts.length + ')</h2><div id="postList">'
    + posts.map((post, index) => {
      const isDraft = String(post.status || 'published').toLowerCase() === 'draft';
      const isLandingOnly = post.show_on_home === false;
      const statusBadge = isDraft
        ? ' <span class="pill" style="background:rgba(245,158,11,.18);color:#fcd34d">Draft</span>'
        : ' <span class="pill" style="background:rgba(16,185,129,.18);color:#6ee7b7">Published</span>';
      const homeBadge = isLandingOnly
        ? ' <span class="pill" style="background:rgba(6,182,212,.18);color:#67e8f9">Landing Only</span>'
        : '';
      return '<div class="row-item"><span>#' + (index + 1) + ' — ' + escHtml(post.title)
        + ' <span class="muted">(' + escHtml(post.slug) + ')</span>' + statusBadge + homeBadge + '</span><span class="row">'
        + '<button class="btn-ghost" type="button" onclick="togglePostStatus(' + index + ')">' + (isDraft ? 'Publish' : 'Unpublish') + '</button>'
        + '<button class="btn-ghost" type="button" onclick="toggleShowOnHome(' + index + ')">' + (isLandingOnly ? 'Show Home' : 'Landing Only') + '</button>'
        + '<button class="btn-ghost" type="button" onclick="movePost(' + index + ',-1)">Up</button>'
        + '<button class="btn-ghost" type="button" onclick="movePost(' + index + ',1)">Down</button>'
        + '<button class="btn-ghost" type="button" onclick="deletePost(' + index + ')">Delete</button>'
        + '</span></div>';
    }).join('')
    + '</div><div class="msg" id="orderMsg"></div></div>'
`;
const RUNTIME_ADMIN_SCRIPT = String.raw`
var CATS = __CATEGORIES__;
var SOCIALS = __SOCIALS__;
var ORDER_SLUGS = __SLUGS__;
var POSTS_META = __POSTS_META__;

function esc(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function adminFetch(path, method, body) {
  var init = {
    method: method || 'POST',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'nc-admin' },
    credentials: 'same-origin',
  };
  if (body !== undefined && body !== null) init.body = JSON.stringify(body);
  return fetch('/admin/api/' + path, init).then(function (res) {
    return res.json().catch(function () { return {}; }).then(function (data) {
      return { ok: res.ok, data: data || {} };
    });
  });
}

function say(id, text) {
  var el = document.getElementById(id);
  if (el) el.textContent = text;
}

function bindColor(pickId, hexId) {
  var pick = document.querySelector('[data-pick="' + pickId + '"]');
  var hex = document.querySelector('[data-hex="' + hexId + '"]');
  if (!pick || !hex) return;
  pick.addEventListener('input', function () { hex.value = pick.value; });
  hex.addEventListener('input', function () {
    if (/^#[0-9a-fA-F]{6}$/.test(hex.value)) pick.value = hex.value;
  });
}

bindColor('primaryColor', 'primaryColor');
bindColor('bgColor', 'bgColor');
bindColor('headerBgColor', 'headerBgColor');
bindColor('footerBgColor', 'footerBgColor');
bindColor('cardBgColor', 'cardBgColor');
bindColor('textColor', 'textColor');
bindColor('btnTextColor', 'btnTextColor');

var PRESETS = {
  'dark-emerald': { primaryColor: '#10b981', bgColor: '#050505', headerBgColor: '#09090b', footerBgColor: '#09090b', cardBgColor: '#111113', textColor: '#f4f4f5', btnTextColor: '#050505', bgMode: 'solid', bgGradientStops: '#050505, #0f172a', bgGradientAngle: 135 },
  'midnight-ocean': { primaryColor: '#38bdf8', bgColor: '#061638', headerBgColor: '#071b45', footerBgColor: '#061638', cardBgColor: '#0b2556', textColor: '#f0f9ff', btnTextColor: '#061638', bgMode: 'linear', bgGradientStops: '#061638, #0a2558, #0b3474', bgGradientAngle: 135 },
  'royal-purple': { primaryColor: '#a855f7', bgColor: '#0f0720', headerBgColor: '#160b2e', footerBgColor: '#0f0720', cardBgColor: '#1e103d', textColor: '#f5f3ff', btnTextColor: '#0f0720', bgMode: 'radial', bgGradientStops: '#2e1065, #0f0720', bgGradientAngle: 135 },
  'warm-sunset': { primaryColor: '#fb923c', bgColor: '#1c1017', headerBgColor: '#24131c', footerBgColor: '#1c1017', cardBgColor: '#2c1822', textColor: '#fff7ed', btnTextColor: '#1c1017', bgMode: 'linear', bgGradientStops: '#1c1017, #3b1d2a, #4a2511', bgGradientAngle: 135 },
  'clean-light': { primaryColor: '#2563eb', bgColor: '#f8fafc', headerBgColor: '#ffffff', footerBgColor: '#f1f5f9', cardBgColor: '#ffffff', textColor: '#0f172a', btnTextColor: '#ffffff', bgMode: 'solid', bgGradientStops: '#f8fafc, #e2e8f0', bgGradientAngle: 135 }
};

function gradCss(mode, stopsRaw, angle, fallbackHex) {
  var stops = String(stopsRaw || '').split(',').map(function (s) { return s.trim(); }).filter(function (s) { return /^#[0-9a-fA-F]{3,8}$/.test(s); }).slice(0, 3);
  var deg = Math.max(0, Math.min(360, Math.round(Number(angle) || 0)));
  if (mode === 'linear' && stops.length >= 2) return 'linear-gradient(' + deg + 'deg, ' + stops.join(', ') + ')';
  if (mode === 'radial' && stops.length >= 2) return 'radial-gradient(circle at center, ' + stops.join(', ') + ')';
  return /^#[0-9a-fA-F]{3,8}$/.test(fallbackHex || '') ? fallbackHex : '#050505';
}

function updateThemePreview() {
  var form = document.getElementById('designForm');
  if (!form) return;
  var lpBody = document.getElementById('lpBody');
  var lpHeader = document.getElementById('lpHeader');
  var lpFooter = document.getElementById('lpFooter');
  var lpCard = document.getElementById('lpCard');
  var lpBtn = document.getElementById('lpBtn');
  var lpBrand = document.getElementById('lpBrand');
  var lpAcct = document.getElementById('lpAcct');
  var bgPaint = gradCss(form.bgMode.value, form.bgGradientStops.value, form.bgGradientAngle.value, form.bgColor.value);
  var hdrPaint = gradCss(form.headerBgMode.value, form.headerBgGradientStops.value, form.headerBgGradientAngle.value, form.headerBgColor.value || form.bgColor.value);
  var ftrPaint = gradCss(form.footerBgMode.value, form.footerBgGradientStops.value, form.footerBgGradientAngle.value, form.footerBgColor.value || form.bgColor.value);
  if (lpBody) { lpBody.style.background = bgPaint; lpBody.style.color = form.textColor.value || '#f4f4f5'; }
  var lpFonts = {
    sans: "system-ui,-apple-system,'Segoe UI',Roboto,sans-serif",
    geometric: "'Avenir Next','Montserrat','Century Gothic','Trebuchet MS',sans-serif",
    display: "'Impact','Arial Black','Franklin Gothic Heavy',system-ui,sans-serif",
    serif: "Georgia,'Times New Roman',Cambria,serif",
    mono: "ui-monospace,'SFMono-Regular',Menlo,Consolas,monospace"
  };
  if (lpHeader) {
    lpHeader.style.background = hdrPaint;
    lpHeader.style.color = form.textColor.value || '#f4f4f5';
    lpHeader.style.position = 'relative';
    lpHeader.style.justifyContent = 'space-between';
    var acctPos = form.accountIconPosition ? form.accountIconPosition.value : 'right';
    if (lpAcct) {
      if (form.accountIconColor && form.accountIconColor.value) lpAcct.style.color = form.accountIconColor.value;
      else lpAcct.style.color = form.textColor.value || '#f4f4f5';
      if (form.accountIconBgColor && form.accountIconBgColor.value) {
        lpAcct.style.background = form.accountIconBgColor.value;
        lpAcct.style.border = '1px solid ' + form.accountIconBgColor.value;
      } else {
        lpAcct.style.background = 'transparent';
        lpAcct.style.border = '1px solid transparent';
      }
      if (acctPos === 'center') {
        lpAcct.style.order = '0';
        lpAcct.style.position = 'absolute';
        lpAcct.style.left = '50%';
        lpAcct.style.transform = 'translateX(-50%)';
      } else {
        lpAcct.style.position = 'static';
        lpAcct.style.left = '';
        lpAcct.style.transform = '';
        lpAcct.style.order = acctPos === 'left' ? '-1' : '0';
      }
    }
  }
  var lpNotice = document.getElementById('lpNotice');
  if (lpNotice) {
    var nt = form.noticeText ? form.noticeText.value.trim() : '';
    var nMode = form.noticeMode ? form.noticeMode.value : 'text';
    var nImg = form.noticeImageUrl ? form.noticeImageUrl.value.trim() : '';
    var nImgOk = /^https:\/\//i.test(nImg);
    var ne = form.noticeEnabled && form.noticeEnabled.value === 'true';
    var showT = (nMode === 'text' || nMode === 'both') && Boolean(nt);
    var showI = (nMode === 'image' || nMode === 'both') && nImgOk;
    if (ne && (showT || showI)) {
      lpNotice.style.display = 'flex';
      lpNotice.style.alignItems = 'center';
      lpNotice.style.gap = '8px';
      lpNotice.textContent = showT ? nt : '[Image Notice]';
      lpNotice.style.background = (form.noticeBgColor && form.noticeBgColor.value) || '#0f172a';
      lpNotice.style.color = (form.noticeTextColor && form.noticeTextColor.value) || '#f8fafc';
      lpNotice.style.fontWeight = (form.noticeFontWeight && form.noticeFontWeight.value) || '500';
      var nszPx = form.noticeFontSize ? Math.max(10, Math.min(28, Number(form.noticeFontSize.value) || 14)) : 14;
      lpNotice.style.fontSize = nszPx + 'px';
      lpNotice.style.fontFamily = lpFonts[(form.noticeFontStyle && form.noticeFontStyle.value) || 'sans'] || lpFonts.sans;
    } else {
      lpNotice.style.display = 'none';
    }
  }
  if (lpFooter) { lpFooter.style.background = ftrPaint; lpFooter.style.color = form.textColor.value || '#f4f4f5'; lpFooter.textContent = (form.footerNote && form.footerNote.value.trim()) || 'Footer preview'; }
  if (lpCard) {
    var pStyle = form.postStyle ? form.postStyle.value : 'seamless';
    if (pStyle === 'boxed') {
      lpCard.style.background = form.cardBgColor.value || '#111113';
      lpCard.style.border = '1px solid rgba(255,255,255,.12)';
      lpCard.style.borderRadius = form.cardRadius.value || '10px';
    } else {
      lpCard.style.background = 'transparent';
      lpCard.style.border = '0';
      lpCard.style.borderRadius = '0';
    }
  }
  if (lpBtn) { lpBtn.style.background = form.primaryColor.value || '#10b981'; lpBtn.style.color = form.btnTextColor.value || '#050505'; lpBtn.style.borderRadius = form.btnRadius.value || '8px'; }
  if (lpBrand) {
    lpBrand.textContent = form.siteName.value.trim() || 'Preview';
    lpBrand.style.display = (form.showSiteName && form.showSiteName.value === 'false') ? 'none' : '';
    lpBrand.style.fontWeight = (form.siteNameBold && form.siteNameBold.value === 'false') ? '400' : '700';
    var sz = form.siteNameSize ? form.siteNameSize.value : 'normal';
    lpBrand.style.fontSize = sz === 'small' ? '.84rem' : (sz === 'large' ? '1.15rem' : '.95rem');
    lpBrand.style.fontFamily = lpFonts[(form.siteNameFontStyle && form.siteNameFontStyle.value) || 'sans'] || lpFonts.sans;
    if (form.siteNameMode && form.siteNameMode.value === 'gradient') {
      var nGrad = gradCss('linear', form.siteNameGradientStops ? form.siteNameGradientStops.value : '', form.siteNameGradientAngle ? form.siteNameGradientAngle.value : 90, form.siteNameColor ? form.siteNameColor.value : '#ffffff');
      if (nGrad.indexOf('gradient') >= 0) {
        lpBrand.style.backgroundImage = nGrad;
        lpBrand.style.webkitBackgroundClip = 'text';
        lpBrand.style.backgroundClip = 'text';
        lpBrand.style.webkitTextFillColor = 'transparent';
        lpBrand.style.color = 'transparent';
      } else {
        lpBrand.style.backgroundImage = '';
        lpBrand.style.webkitTextFillColor = '';
        lpBrand.style.color = form.siteNameColor ? form.siteNameColor.value : '#ffffff';
      }
    } else {
      lpBrand.style.backgroundImage = '';
      lpBrand.style.webkitTextFillColor = '';
      lpBrand.style.color = (form.siteNameColor && form.siteNameColor.value) ? form.siteNameColor.value : (form.textColor.value || '#ffffff');
    }
  }
  var lpLogo = document.getElementById('lpLogo');
  if (lpLogo && form.showLogo) {
    lpLogo.style.display = form.showLogo.value === 'false' ? 'none' : '';
  }
}

document.querySelectorAll('[data-preset]').forEach(function (btn) {
  btn.addEventListener('click', function () {
    var p = PRESETS[btn.getAttribute('data-preset')];
    var form = document.getElementById('designForm');
    if (!p || !form) return;
    Object.keys(p).forEach(function (k) {
      if (form[k]) form[k].value = p[k];
      var pick = document.querySelector('[data-pick="' + k + '"]');
      if (pick && /^#[0-9a-fA-F]{6}$/.test(String(p[k]))) pick.value = p[k];
    });
    updateThemePreview();
  });
});

var df = document.getElementById('designForm');
if (df) {
  df.addEventListener('input', updateThemePreview);
  df.addEventListener('change', updateThemePreview);
  updateThemePreview();
}

function renderCategories() {
  var host = document.getElementById('catList');
  if (!host) return;
  if (!CATS.length) {
    host.innerHTML = '<p class="hint">No categories yet — the home page shows every post.</p>';
    return;
  }
  host.innerHTML = CATS.map(function (cat, index) {
    return '<div class="row-item"><span class="item-fields">'
      + '<input value="' + esc(cat.id) + '" placeholder="id (a-z0-9-)" data-cat-id="' + index + '" />'
      + '<input value="' + esc(cat.name) + '" placeholder="Display name" data-cat-name="' + index + '" />'
      + '</span><span class="row">'
      + '<button class="btn-ghost" type="button" onclick="moveCategory(' + index + ',-1)">Up</button>'
      + '<button class="btn-ghost" type="button" onclick="moveCategory(' + index + ',1)">Down</button>'
      + '<button class="btn-ghost" type="button" onclick="removeCategory(' + index + ')">Remove</button>'
      + '</span></div>';
  }).join('');
  var ids = host.querySelectorAll('[data-cat-id]');
  for (var i = 0; i < ids.length; i += 1) {
    ids[i].addEventListener('input', function (event) {
      CATS[Number(event.target.getAttribute('data-cat-id'))].id = event.target.value;
    });
  }
  var names = host.querySelectorAll('[data-cat-name]');
  for (var j = 0; j < names.length; j += 1) {
    names[j].addEventListener('input', function (event) {
      CATS[Number(event.target.getAttribute('data-cat-name'))].name = event.target.value;
    });
  }
}

function addCategory() {
  CATS.push({ id: '', name: '' });
  renderCategories();
}
function removeCategory(index) {
  CATS.splice(index, 1);
  renderCategories();
}
function moveCategory(index, direction) {
  var next = index + direction;
  if (next < 0 || next >= CATS.length) return;
  var moved = CATS.splice(index, 1)[0];
  CATS.splice(next, 0, moved);
  renderCategories();
}
function saveCategories() {
  say('catMsg', 'Saving...');
  adminFetch('categories', 'POST', { categories: CATS }).then(function (result) {
    say('catMsg', result.ok ? 'Saved — redeploying this Worker...' : (result.data.message || 'Failed.'));
    if (result.ok) setTimeout(function () { location.reload(); }, 1500);
  });
}

function renderSocials() {
  var host = document.getElementById('socialList');
  if (!host) return;
  if (!SOCIALS.length) {
    host.innerHTML = '<p class="hint">No social links yet.</p>';
    return;
  }
  host.innerHTML = SOCIALS.map(function (item, index) {
    return '<div class="row-item"><span class="item-fields">'
      + '<input value="' + esc(item.label) + '" placeholder="Label" data-social-label="' + index + '" />'
      + '<input value="' + esc(item.url) + '" placeholder="https://..." data-social-url="' + index + '" />'
      + '</span><span class="row">'
      + '<button class="btn-ghost" type="button" onclick="moveSocial(' + index + ',-1)">Up</button>'
      + '<button class="btn-ghost" type="button" onclick="moveSocial(' + index + ',1)">Down</button>'
      + '<button class="btn-ghost" type="button" onclick="removeSocial(' + index + ')">Remove</button>'
      + '</span></div>';
  }).join('');
  var labels = host.querySelectorAll('[data-social-label]');
  for (var i = 0; i < labels.length; i += 1) {
    labels[i].addEventListener('input', function (event) {
      SOCIALS[Number(event.target.getAttribute('data-social-label'))].label = event.target.value;
    });
  }
  var urls = host.querySelectorAll('[data-social-url]');
  for (var j = 0; j < urls.length; j += 1) {
    urls[j].addEventListener('input', function (event) {
      SOCIALS[Number(event.target.getAttribute('data-social-url'))].url = event.target.value;
    });
  }
}

function addSocial() {
  SOCIALS.push({ label: '', url: '' });
  renderSocials();
}
function removeSocial(index) {
  SOCIALS.splice(index, 1);
  renderSocials();
}
function moveSocial(index, direction) {
  var next = index + direction;
  if (next < 0 || next >= SOCIALS.length) return;
  var moved = SOCIALS.splice(index, 1)[0];
  SOCIALS.splice(next, 0, moved);
  renderSocials();
}
function saveSocial() {
  say('socialMsg', 'Saving...');
  adminFetch('social', 'POST', { socialLinks: SOCIALS }).then(function (result) {
    say('socialMsg', result.ok ? 'Saved — redeploying this Worker...' : (result.data.message || 'Failed.'));
    if (result.ok) setTimeout(function () { location.reload(); }, 1500);
  });
}
`;

const RUNTIME_ADMIN_SCRIPT_B = String.raw`
document.querySelectorAll('[data-clear-input]').forEach(function (btn) {
  btn.addEventListener('click', function () {
    var name = btn.getAttribute('data-clear-input');
    var input = document.querySelector('#designForm [name="' + name + '"]');
    if (input) input.value = '';
  });
});

document.getElementById('designForm').addEventListener('submit', function (event) {
  event.preventDefault();
  say('designMsg', 'Saving...');
  var payload = {};
  new FormData(event.target).forEach(function (value, key) { payload[key] = value; });
  payload.orderAccessEnabled = payload.orderAccessEnabled !== 'false';
  payload.showLogo = payload.showLogo !== 'false';
  payload.showFavicon = payload.showFavicon !== 'false';
  payload.showSiteName = payload.showSiteName !== 'false';
  payload.showHeroHeading = payload.showHeroHeading === 'true';
  payload.siteNameBold = payload.siteNameBold !== 'false';
  payload.noticeEnabled = payload.noticeEnabled === 'true';
  payload.noticeFontWeight = Number(payload.noticeFontWeight) || 500;
  payload.noticeBold = payload.noticeFontWeight >= 600;
  payload.noticeFontSize = Number(payload.noticeFontSize) || 14;
  payload.noticeImageWidth = Number(payload.noticeImageWidth) || 120;
  payload.noticeImageHeight = Number(payload.noticeImageHeight) || 32;
  payload.categoryDesktopMax = Math.max(1, Math.min(10, Number(payload.categoryDesktopMax) || 8));
  payload.categoryMobileMax = Math.max(0, Math.min(4, Number(payload.categoryMobileMax)));
  payload.categoryShowNamesDesktop = payload.categoryShowNamesDesktop !== 'false';
  payload.categoryShowNamesMobile = payload.categoryShowNamesMobile !== 'false';
  payload.siteNameGradientStops = String(payload.siteNameGradientStops || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 3);
  payload.siteNameGradientAngle = Number(payload.siteNameGradientAngle) || 0;
  payload.bgGradientStops = String(payload.bgGradientStops || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 3);
  payload.headerBgGradientStops = String(payload.headerBgGradientStops || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 3);
  payload.footerBgGradientStops = String(payload.footerBgGradientStops || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 3);
  payload.bgGradientAngle = Number(payload.bgGradientAngle) || 0;
  payload.headerBgGradientAngle = Number(payload.headerBgGradientAngle) || 0;
  payload.footerBgGradientAngle = Number(payload.footerBgGradientAngle) || 0;
  adminFetch('design', 'POST', payload).then(function (result) {
    say('designMsg', result.ok ? 'Saved — redeploying this Worker...' : (result.data.message || 'Failed.'));
    if (result.ok) setTimeout(function () { location.reload(); }, 1500);
  });
});

document.getElementById('postForm').addEventListener('submit', function (event) {
  event.preventDefault();
  say('postMsg', 'Saving...');
  var payload = {};
  new FormData(event.target).forEach(function (value, key) { payload[key] = value; });
  adminFetch('posts', 'POST', payload).then(function (result) {
    say('postMsg', result.ok ? 'Saved!' : (result.data.message || 'Failed.'));
    if (result.ok) setTimeout(function () { location.reload(); }, 900);
  });
});

function movePost(index, direction) {
  var next = index + direction;
  if (next < 0 || next >= ORDER_SLUGS.length) return;
  var moved = ORDER_SLUGS.splice(index, 1)[0];
  ORDER_SLUGS.splice(next, 0, moved);
  say('orderMsg', 'Saving order...');
  adminFetch('posts/reorder', 'PATCH', { slugs: ORDER_SLUGS }).then(function (result) {
    say('orderMsg', result.ok ? 'Order saved!' : (result.data.message || 'Failed.'));
    if (result.ok) setTimeout(function () { location.reload(); }, 700);
  });
}

function togglePostStatus(index) {
  var meta = POSTS_META[index];
  if (!meta || !meta.slug) return;
  var next = String(meta.status || 'published').toLowerCase() === 'draft' ? 'published' : 'draft';
  say('orderMsg', next === 'published' ? 'Publishing...' : 'Unpublishing...');
  var path = 'posts/' + encodeURIComponent(meta.category || 'general') + '/' + encodeURIComponent(meta.slug);
  adminFetch(path, 'PUT', { status: next }).then(function (result) {
    say('orderMsg', result.ok ? ('Status updated: ' + next) : (result.data.message || 'Failed.'));
    if (result.ok) setTimeout(function () { location.reload(); }, 600);
  });
}

function toggleShowOnHome(index) {
  var meta = POSTS_META[index];
  if (!meta || !meta.slug) return;
  var next = meta.show_on_home === false;
  say('orderMsg', 'Updating home visibility...');
  var path = 'posts/' + encodeURIComponent(meta.category || 'general') + '/' + encodeURIComponent(meta.slug);
  adminFetch(path, 'PUT', { show_on_home: next }).then(function (result) {
    say('orderMsg', result.ok ? (next ? 'Shown on home page.' : 'Set as Landing Page Only.') : (result.data.message || 'Failed.'));
    if (result.ok) setTimeout(function () { location.reload(); }, 600);
  });
}

function deletePost(index) {
  var slug = ORDER_SLUGS[index];
  if (!slug || !confirm('Delete post "' + slug + '"?')) return;
  adminFetch('posts/' + encodeURIComponent(slug), 'DELETE').then(function (result) {
    say('orderMsg', result.ok ? 'Deleted!' : (result.data.message || 'Failed.'));
    if (result.ok) setTimeout(function () { location.reload(); }, 700);
  });
}

function setStatus(status) {
  say('statusMsg', 'Saving...');
  adminFetch('status', 'POST', { status: status }).then(function (result) {
    say('statusMsg', result.ok ? 'Site is now ' + status.toUpperCase() : (result.data.message || 'Failed.'));
  });
}


function loadAdminReviews() {
  var host = document.getElementById('revAdminList');
  if (!host) return;
  adminFetch('reviews', 'GET').then(function (res) {
    if (!res.ok || !res.data || !res.data.ok) {
      host.innerHTML = '<p class="hint">Unable to load reviews.</p>';
      return;
    }
    var sel = document.getElementById('revModMode');
    if (sel && res.data.moderation) sel.value = res.data.moderation;
    var rows = Array.isArray(res.data.reviews) ? res.data.reviews : [];
    if (!rows.length) {
      host.innerHTML = '<p class="hint">No verified reviews submitted yet.</p>';
      return;
    }
    host.innerHTML = rows.map(function (r) {
      return '<div class="row-item" style="align-items:flex-start"><div>'
        + '<strong>' + esc(r.reviewer_name || 'Verified Customer') + '</strong> '
        + '<span class="muted">★ ' + esc(String(r.rating)) + ' · ' + esc(r.target_type) + '/' + esc(r.target_id)
        + ' · INV: ' + esc(r.invoice_id || '') + ' · <b>' + esc(r.status || 'pending') + '</b></span>'
        + '<div style="margin-top:4px;white-space:pre-wrap">' + esc(r.comment || '') + '</div></div>'
        + '<span class="row">'
        + (r.status !== 'approved' ? '<button class="btn-ghost" type="button" onclick="moderateRev(\'' + esc(r.id) + '\',\'approve\')">Approve</button>' : '')
        + (r.status !== 'hidden' ? '<button class="btn-ghost" type="button" onclick="moderateRev(\'' + esc(r.id) + '\',\'hide\')">Hide</button>' : '')
        + '<button class="btn-ghost" type="button" onclick="moderateRev(\'' + esc(r.id) + '\',\'delete\')">Delete</button>'
        + '</span></div>';
    }).join('');
  });
}

function saveRevModeration() {
  var sel = document.getElementById('revModMode');
  if (!sel) return;
  say('revAdminMsg', 'Saving...');
  adminFetch('reviews/moderate', 'POST', { moderation: sel.value }).then(function (res) {
    say('revAdminMsg', res.ok ? 'Moderation mode saved.' : (res.data.message || 'Failed.'));
  });
}

function moderateRev(id, action) {
  if (action === 'delete' && !confirm('Delete this review permanently?')) return;
  say('revAdminMsg', 'Updating...');
  adminFetch('reviews/moderate', 'POST', { id: id, action: action }).then(function (res) {
    say('revAdminMsg', res.ok ? ('Review ' + action + ' complete.') : (res.data.message || 'Failed.'));
    if (res.ok) loadAdminReviews();
  });
}

renderCategories();
renderSocials();
loadAdminReviews();
`;

const RUNTIME_SOURCE_ADMIN_C = String.raw`
    + '<script>' + buildAdminScript(design, posts) + '</script>'
    + '</div></body></html>';
}

// The two admin script halves are injected at build time as JSON string literals.
const ADMIN_PARTS = __ADMIN_PARTS__;

function buildAdminScript(design, posts) {
  return (ADMIN_PARTS[0] + ADMIN_PARTS[1])
    .replace('__CATEGORIES__', function () { return JSON.stringify(design.categories || []); })
    .replace('__SOCIALS__', function () { return JSON.stringify(design.socialLinks || []); })
    .replace('__SLUGS__', function () {
      return JSON.stringify((posts || []).map(function (post) { return post.slug; }));
    })
    .replace('__POSTS_META__', function () {
      return JSON.stringify((posts || []).map(function (post) {
        return {
          slug: post.slug,
          category: post.category || 'general',
          status: String(post.status || 'published').toLowerCase() === 'draft' ? 'draft' : 'published',
          show_on_home: post.show_on_home !== false,
        };
      }));
    });
}
`;


const RUNTIME_SOURCE_ACCOUNT = String.raw`
// ---------- /account dashboard (fixed buttons per site_type) ----------

function renderAccountNav(siteType, activePath) {
  const buttons = ACCOUNT_BUTTONS[siteType === 'edtech' ? 'edtech' : 'ecommerce'];
  return '<nav class="acct-nav" aria-label="Account dashboard">' + buttons.map((button) => (
    '<a class="acct-btn' + (activePath === button.href ? ' active' : '') + '" href="' + button.href + '">'
    + escHtml(button.label) + '</a>'
  )).join('')
    + '<a class="acct-btn acct-home" href="/">Back to Home</a></nav>';
}

function renderAccountPage(options) {
  const design = options.design;
  return renderLayout({
    title: withSiteTitle(options.title || 'My Account', design, options.hostname || ''),
    hostname: options.hostname || '',
    origin: options.origin || '',
    design: design,
    loginHref: options.loginHref,
    activeUser: true,
    userInfo: options.userInfo,
    siteType: options.siteType,
    noindex: true,
    body: '<section class="hero"><h1>' + escHtml(options.title || 'My Account') + '</h1></section>'
      + renderAccountNav(options.siteType, options.activePath || '/account')
      + options.body,
  });
}

const ACCOUNT_PLACEHOLDERS = {
  '/account/orders': 'No orders yet.',
  '/account/wishlist': 'No saved items yet.',
  '/account/access': 'No access yet. Active course or product access will appear here.',
};

function renderWishlistPage(options) {
  const items = Array.isArray(options.items) ? options.items : [];
  let body = '';
  if (!items.length) {
    body = '<div class="empty">No saved items yet.</div>';
  } else {
    body = '<div class="wishlist-grid" id="sa-wishlist-grid">' + items.map((it) => {
      const slug = String((it && it.slug) || '').trim().toLowerCase();
      const cat = String((it && it.category) || 'general').trim().toLowerCase();
      const href = '/category/' + encodeURIComponent(cat) + '/' + encodeURIComponent(slug);
      const thumb = safeUrl(it && it.thumb_url);
      const price = Number(it && it.price) || 0;
      const oos = Boolean(it && it.out_of_stock);
      return '<div class="wishlist-card" data-wl-card="' + escHtml(slug) + '">'
        + (thumb ? '<img src="' + escHtml(thumb) + '" alt="' + escHtml((it && it.title) || slug) + '" loading="lazy" />' : '')
        + '<div class="wishlist-card-body">'
        + '<strong>' + escHtml((it && it.title) || slug) + '</strong>'
        + (price > 0 ? '<div class="price">৳' + escHtml(String(price)) + '</div>' : '<div class="muted">See options</div>')
        + (oos ? '<span class="muted" style="color:#fb7185;font-size:.8rem">Out of Stock</span>' : '')
        + '<div class="wishlist-card-actions">'
        + '<a class="btn-primary btn-sm" href="' + escHtml(href) + '">' + (oos ? 'View Product' : 'Move to Cart / Buy Now') + '</a>'
        + '<button type="button" class="btn-ghost btn-sm" data-wl-remove="' + escHtml(slug) + '">Remove</button>'
        + '</div></div></div>';
    }).join('') + '</div>'
    + '<script>(function(){'
    + 'document.querySelectorAll("[data-wl-remove]").forEach(function(btn){'
    + 'btn.addEventListener("click",function(){'
    + 'var slug=btn.getAttribute("data-wl-remove");if(!slug)return;btn.disabled=true;'
    + 'fetch("/__sa_wishlist?slug="+encodeURIComponent(slug),{method:"DELETE",credentials:"same-origin"})'
    + '.then(function(r){if(!r.ok)throw new Error("err");'
    + 'var card=document.querySelector("[data-wl-card=\\""+slug+"\\"]");if(card)card.remove();'
    + 'var grid=document.getElementById("sa-wishlist-grid");'
    + 'if(grid&&!grid.children.length){grid.outerHTML="<div class=\\"empty\\">No saved items yet.</div>";}'
    + '}).catch(function(){btn.disabled=false;});'
    + '});});})();</script>';
  }
  return renderAccountPage({
    design: options.design,
    loginHref: options.loginHref,
    siteType: options.siteType,
    userInfo: options.userInfo,
    hostname: options.hostname || '',
    origin: options.origin || '',
    title: 'Wishlist',
    activePath: '/account/wishlist',
    body: body,
  });
}

function renderAccountHome(design, loginHref, siteType, userInfo, hostname, origin) {
  const cards = ACCOUNT_BUTTONS[siteType].map((button) => (
    '<a class="panel" href="' + button.href + '"><h2>' + escHtml(button.label) + '</h2>'
    + '<p class="muted">' + escHtml(ACCOUNT_PLACEHOLDERS[button.href] || 'Open ' + button.label) + '</p></a>'
  )).join('');
  const showAdmin = Boolean(userInfo && userInfo.isOwner === true);
  return renderAccountPage({
    design: design,
    loginHref: loginHref,
    siteType: siteType,
    userInfo: userInfo,
    hostname: hostname || '',
    origin: origin || '',
    title: 'My Account',
    activePath: '/account',
    body: '<div class="grid2">' + cards + '</div>'
      + (showAdmin ? '<p class="hint" style="margin-top:18px"><a class="btn-ghost btn-sm" href="/admin">Open Admin Panel</a></p>' : ''),
  });
}


// ---------- My Courses (4 tabs) + rich student exam UI ----------
// Tabs are driven ONLY by backend flags: state / archived / can_join_live /
// can_start_exam. The live join URL and the exam PDF are never rendered as raw
// links for students — the join opens after an explicit tap only when
// can_join_live is true, and the PDF opens in a protected in-page viewer.

function courseStateView(options) {
  const sv = (options && options.stateView) || {};
  const state = String(sv.state || 'active');
  return {
    state: state,
    archived: sv.archived === true || state === 'archived',
    can_join_live: sv.can_join_live === true,
    can_start_exam: sv.can_start_exam === true,
  };
}

function renderMyCoursesPage(options) {
  const design = options.design;
  const initialTab = (options && ['recorded', 'live', 'exams', 'archive'].indexOf(options.initialTab) >= 0) ? options.initialTab : 'recorded';
  const activePath = (options && options.activePath) || (initialTab === 'exams' ? '/account/exams' : '/account/courses');
  const pageTitle = initialTab === 'exams' ? 'Exams' : (initialTab === 'live' ? 'Live Classes' : 'My Courses');
  const btnCls = function (tab) { return tab === initialTab ? 'btn-primary' : 'btn-ghost'; };
  const body = '<section class="hero"><h1>' + escHtml(pageTitle) + '</h1>'
    + '<p>Recorded classes, live classes, exams and your archive — all in one place.</p></section>'
    + renderAccountNav(options.siteType, activePath)
    + '<div class="panel"><div class="row" role="tablist" aria-label="My Courses tabs" style="margin-bottom:10px">'
    + '<button type="button" class="' + btnCls('recorded') + '" data-courses-tab="recorded">Recorded Classes</button>'
    + '<button type="button" class="' + btnCls('live') + '" data-courses-tab="live">Live Classes</button>'
    + '<button type="button" class="' + btnCls('exams') + '" data-courses-tab="exams">Exams</button>'
    + '<button type="button" class="' + btnCls('archive') + '" data-courses-tab="archive">Archive</button>'
    + '</div><div id="coursesMsg" class="hint" style="margin-bottom:12px">Loading...</div>'
    + '<div id="coursesList" class="ed-grid"></div></div>'
    + buildMyCoursesScript(initialTab);
  return renderLayout({
    title: withSiteTitle(pageTitle, design, options.hostname || ''),
    hostname: options.hostname || '',
    origin: options.origin || '',
    design: design,
    loginHref: options.loginHref,
    activeUser: true,
    userInfo: options.userInfo,
    siteType: options.siteType,
    noindex: true,
    body: body,
  });
}

function buildMyCoursesScript(initialTab) {
  const safeTab = ['recorded', 'live', 'exams', 'archive'].indexOf(initialTab) >= 0 ? initialTab : 'recorded';
  return '<script>(function(){'
    + 'var listEl=document.getElementById("coursesList"),msgEl=document.getElementById("coursesMsg");'
    + 'var courses=[];var activeTab=' + JSON.stringify(safeTab) + ';'
    + 'function emptyMsg(){return activeTab==="exams"?"No exams yet. Available course exams will appear here.":"No courses yet. Purchased courses will appear here.";}'
    + 'function esc(v){return String(v===null||v===undefined?"":v).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");}'
    + 'function card(c){'
    + 'var href="/account/course/"+encodeURIComponent(c.course_id);'
    + 'var live=c.live||{};var exams=Array.isArray(c.exams)?c.exams:[];'
    + 'var stateCls=c.archived?"pill-muted":"pill-ok";'
    + 'var examHtml=exams.length?exams.slice(0,4).map(function(e){return "<span class=\\"pill num\\">"+esc(e.title)+" ("+Number(e.duration_mins||0)+"m)</span>";}).join("")+(exams.length>4?"<span class=\\"pill pill-muted\\">+"+(exams.length-4)+" more</span>":""):"<span class=\\"pill pill-muted\\">No exam published yet</span>";'
    + 'return "<article class=\\"ed-card\\"><h3>"+esc(c.title||c.course_id)+"</h3>"'
    + '+"<div class=\\"pill-row\\"><span class=\\"pill pill-info num\\">Recorded: "+Number(c.lessons_count||0)+"</span>"'
    + '+"<span class=\\"pill "+stateCls+"\\">"+(c.archived?"Archived":esc(c.state||"Active"))+"</span></div>"'
    + '+"<p class=\\"hint\\">Live: "+(live.scheduled?esc(live.schedule_at||"Scheduled"):"Not scheduled")+"</p>"'
    + '+"<div class=\\"pill-row\\">"+examHtml+"</div>"'
    + '+"<div class=\\"ed-card-foot\\"><a class=\\"btn-primary\\" href=\\""+href+"\\">Open Course</a>"'
    + '+(c.can_join_live&&live.scheduled?"<button type=\\"button\\" class=\\"btn-ghost\\" data-join-live data-course=\\""+encodeURIComponent(c.course_id)+"\\">Join Live</button>":"")'
    + '+"</div></article>";}'
    + 'function render(){'
    + 'var rows=courses.filter(function(c){'
    + 'if(activeTab==="archive")return c.archived===true||c.state==="archived";'
    + 'if(c.archived===true||c.state==="archived")return false;'
    + 'if(activeTab==="live")return !!(c.live&&c.live.scheduled);'
    + 'if(activeTab==="exams")return Array.isArray(c.exams)&&c.exams.length>0;'
    + 'return true;});'
    + 'if(!rows.length){listEl.className="";listEl.innerHTML="<div class=\\"empty\\">"+emptyMsg()+"</div>";return;}'
    + 'listEl.className="ed-grid";'
    + 'listEl.innerHTML=rows.map(card).join("");'
    + 'listEl.querySelectorAll("[data-join-live]").forEach(function(btn){btn.addEventListener("click",function(){'
    + 'window.location.href="/account/course/"+btn.getAttribute("data-course");});});}'
    + 'document.querySelectorAll("[data-courses-tab]").forEach(function(btn){btn.addEventListener("click",function(){'
    + 'activeTab=btn.getAttribute("data-courses-tab");'
    + 'document.querySelectorAll("[data-courses-tab]").forEach(function(b){b.className=b===btn?"btn-primary":"btn-ghost";});render();});});'
    + 'fetch("/account/api/courses",{credentials:"same-origin",headers:{"x-requested-with":"nc-courses"}})'
    + '.then(function(r){return r.json().catch(function(){return {};}).then(function(d){return {ok:r.ok,status:r.status,data:d||{}};});})'
    + '.then(function(r){if(!r.ok||!r.data||r.data.ok!==true){courses=[];msgEl.textContent="";listEl.className="";listEl.innerHTML="<div class=\\"empty\\">"+emptyMsg()+"</div>";return;}'
    + 'courses=Array.isArray(r.data.courses)?r.data.courses:[];msgEl.textContent=courses.length?courses.length+" course(s)":"";render();})'
    + '.catch(function(){courses=[];msgEl.textContent="";listEl.className="";listEl.innerHTML="<div class=\\"empty\\">"+emptyMsg()+"</div>";});'
    + '})();</script>';
}

function examTypeBadgeText(exam) {
  var t = String((exam && exam.exam_type) || ((exam && exam.mode === 'offline') ? 'offline_cq' : 'online_mcq')).toLowerCase();
  if (t === 'offline_omr') return 'Offline OMR MCQ';
  if (t === 'offline_cq') return 'Offline CQ / Written';
  return 'Online MCQ';
}

function renderExamPanel(course, stateView) {
  var cid = course.course_id || '';
  var exams = Array.isArray(course.exams) ? course.exams : [];
  var legacy = course.exam && typeof course.exam === 'object' ? course.exam : {};
  var hasLegacyPdf = Boolean(legacy.pdf_url);
  var canStart = stateView.can_start_exam && !stateView.archived;
  var rows = exams.map(function (exam) {
    var typeLabel = examTypeBadgeText(exam);
    var negLabel = exam.negative_rule_label && exam.negative_rule_label !== 'None' ? exam.negative_rule_label : '';
    return '<article class="ed-card"><h3>' + escHtml(exam.title || exam.id) + '</h3>'
      + '<div class="pill-row"><span class="pill pill-info">' + escHtml(typeLabel) + '</span>'
      + '<span class="pill num">' + Number(exam.duration_mins || 0) + 'm</span>'
      + (exam.mode === 'offline' && Number(exam.upload_grace_min || 0) > 0 ? '<span class="pill num">+' + Number(exam.upload_grace_min) + 'm upload</span>' : '')
      + (negLabel ? '<span class="pill pill-bad">' + escHtml(negLabel) + '</span>' : '')
      + (exam.has_pdf ? '<span class="pill pill-ok">Question PDF</span>' : '')
      + '</div>'
      + '<div class="ed-card-foot">'
      + (canStart ? '<button type="button" class="btn-primary" data-exam-start data-exam-id="' + escHtml(exam.id) + '">Start Exam</button>' : '<button type="button" class="btn-ghost" disabled>' + (stateView.archived ? 'Exams closed' : 'Not available') + '</button>')
      + (exam.has_pdf ? '<button type="button" class="btn-ghost" id="examPdfBtn-' + escHtml(exam.id) + '" data-exam-pdf data-exam-id="' + escHtml(exam.id) + '">View PDF</button>' : '')
      + '<button type="button" class="btn-ghost" data-exam-result data-exam-id="' + escHtml(exam.id) + '">My Result</button>'
      + '<button type="button" class="btn-ghost" data-exam-report-toggle data-exam-id="' + escHtml(exam.id) + '">Request Recheck</button>'
      + '</div><div class="hint" id="examMsg-' + escHtml(exam.id) + '"></div>'
      + '<div id="examReportBox-' + escHtml(exam.id) + '" hidden><label>Why should this mark be rechecked?<textarea id="examReportReason-' + escHtml(exam.id) + '" rows="3" style="width:100%"></textarea></label><p class="row"><button type="button" class="btn-primary" data-exam-report-submit data-exam-id="' + escHtml(exam.id) + '">Submit Request</button></p></div>'
      + '<div class="hint" id="examReportMsg-' + escHtml(exam.id) + '"></div>'
      + '<div id="examRunner-' + escHtml(exam.id) + '"></div></article>';
  }).join('');
  if (!rows && hasLegacyPdf) {
    rows = '<article class="ed-card"><div class="ed-card-foot"><button type="button" class="btn-ghost" data-legacy-pdf>View Exam PDF</button></div></article>';
  }
  if (!rows) rows = '<div class="empty">Exam paper will be published by the teacher.</div>';
  return '<div class="panel"><h2>Exams</h2>'
    + (stateView.archived ? '<p class="hint">This course is archived. Recordings and old results stay readable; new exams are closed.</p>' : '')
    + '<div class="ed-grid">' + rows + '</div>'
    + '<div id="examPdfModal" hidden style="margin-top:14px">'
    + '<div class="hint" id="examPdfWatermark"></div>'
    + '<iframe id="examPdfFrame" title="Exam PDF" style="width:100%;height:70vh;border:1px solid rgba(255,255,255,.18);border-radius:10px"></iframe>'
    + '<p class="row" style="margin-top:8px"><button type="button" class="btn-ghost" id="examPdfClose">Close PDF</button></p></div>'
    + '<div id="examWarnModal" hidden role="alertdialog" aria-label="Exam time warning">'
    + '<p id="examWarnText"></p><p class="row"><button type="button" class="btn-primary" id="examWarnOk">I understand</button></p></div>'
    + '</div>'
    + buildExamScript(course.course_id || cid);
}

function buildExamScript(courseId) {
  var safeId = String(courseId || '').replace(/[^a-z0-9_-]/gi, '');
  return '<script>(function(){'
    + 'var COURSE_ID=' + JSON.stringify(safeId) + ';'
    + 'var timer=null,deadlineAt=0,graceDeadlineAt=0,activeExamId="",activeMode="mcq",warned={};'
    + 'function esc(v){return String(v===null||v===undefined?"":v).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");}'
    + 'function say(id,text){var el=document.getElementById(id);if(el)el.textContent=text;}'
    + 'function fmt(sec){sec=Math.max(0,Math.floor(sec));var m=Math.floor(sec/60),s=sec%60;return m+"m "+(s<10?"0":"")+s+"s";}'
    + 'function postJson(path,payload){return fetch(path,{method:"POST",headers:{"content-type":"application/json","x-requested-with":"nc-exam"},credentials:"same-origin",body:JSON.stringify(payload||{})}).then(function(res){return res.json().catch(function(){return {};}).then(function(data){return {ok:res.ok,status:res.status,data:data||{}};});});}'
    + 'function getJson(path){return fetch(path,{credentials:"same-origin",headers:{"x-requested-with":"nc-exam"}}).then(function(res){return res.json().catch(function(){return {};}).then(function(data){return {ok:res.ok,status:res.status,data:data||{}};});});}'
    + 'function hidePdf(examId,msg){var m=document.getElementById("examPdfModal"),f=document.getElementById("examPdfFrame"),b=document.getElementById("examPdfBtn-"+examId);if(m)m.hidden=true;if(f)f.removeAttribute("src");if(b){b.hidden=true;b.disabled=true;}if(msg)say("examMsg-"+examId,msg);}'
    + 'function showWarn(mins){var m=document.getElementById("examWarnModal"),t=document.getElementById("examWarnText");if(!m||!t)return;t.textContent="Only "+mins+" minute(s) left. Please finish soon.";m.hidden=false;}'
    + 'var warnOk=document.getElementById("examWarnOk");if(warnOk)warnOk.addEventListener("click",function(){var m=document.getElementById("examWarnModal");if(m)m.hidden=true;});'
    + 'function tick(runnerId){var el=document.getElementById(runnerId+"-timer");if(!el)return;var now=Date.now();var mainLeft=Math.floor((deadlineAt-now)/1000);'
    + 'if(mainLeft>0){el.textContent="Exam time left: "+fmt(mainLeft);[30,15,1].forEach(function(mins){if(mainLeft<=mins*60&&mainLeft>(mins-1)*60&&!warned[mins]){warned[mins]=true;showWarn(mins);}});return;}'
    + 'if(activeMode==="offline"){hidePdf(activeExamId,"Exam time is over. Question PDF is now hidden — upload your answer sheet before extra upload time ends.");'
    + 'var upWrap=document.getElementById(runnerId+"-upload-wrap");if(upWrap)upWrap.hidden=false;'
    + 'var graceLeft=Math.floor((graceDeadlineAt-now)/1000);'
    + 'if(graceLeft>0){el.textContent="Extra Upload Time left: "+fmt(graceLeft);return;}'
    + 'el.textContent="Upload window closed";if(timer){clearInterval(timer);timer=null;}var sb=document.getElementById(runnerId+"-submit");if(sb)sb.disabled=true;say(runnerId+"-msg","Extra upload time has ended.");return;}'
    + 'if(timer){clearInterval(timer);timer=null;}say(runnerId+"-msg","Time is up. Submitting your exam...");var b=document.getElementById(runnerId+"-submit");if(b)b.click();}'
    + 'function openPdf(examId){var modal=document.getElementById("examPdfModal"),frame=document.getElementById("examPdfFrame"),wm=document.getElementById("examPdfWatermark");'
    + 'if(!modal||!frame)return;var pdfUrl="/account/api/course/"+encodeURIComponent(COURSE_ID)+"/exam-pdf?exam_id="+encodeURIComponent(examId);'
    + 'fetch(pdfUrl,{credentials:"same-origin",headers:{"x-requested-with":"nc-exam"}}).then(function(res){'
    + 'if(!res.ok){return res.json().catch(function(){return {};}).then(function(d){hidePdf(examId,(d&&d.message)||"Question PDF is locked or expired.");return null;});}'
    + 'return res.blob();}).then(function(blob){if(!blob)return;var objUrl=URL.createObjectURL(blob);frame.src=objUrl;'
    + 'if(wm)wm.textContent="Student copy — "+COURSE_ID+" / "+examId+" (private, do not share)";modal.hidden=false;'
    + 'modal.oncontextmenu=function(e){e.preventDefault();};}).catch(function(){say("examMsg-"+examId,"Could not load private exam PDF.");});}'
    + 'var closeBtn=document.getElementById("examPdfClose");if(closeBtn)closeBtn.addEventListener("click",function(){var m=document.getElementById("examPdfModal"),f=document.getElementById("examPdfFrame");if(m)m.hidden=true;if(f)f.removeAttribute("src");});'
    + 'document.querySelectorAll("[data-exam-pdf]").forEach(function(btn){btn.addEventListener("click",function(){openPdf(btn.getAttribute("data-exam-id"));});});'
    + 'document.querySelectorAll("[data-legacy-pdf]").forEach(function(btn){btn.addEventListener("click",function(){openPdf("");});});'
    + 'document.querySelectorAll("[data-exam-result]").forEach(function(btn){btn.addEventListener("click",function(){var examId=btn.getAttribute("data-exam-id");'
    + 'getJson("/account/api/exams/result?course_id="+encodeURIComponent(COURSE_ID)+"&exam_id="+encodeURIComponent(examId)).then(function(r){'
    + 'var a=r.data&&r.data.attempt;var scoresOk=r.data&&r.data.scores_released!==false;'
    + 'if(!a){say("examMsg-"+examId,(r.data&&r.data.message)||"No result yet.");return;}'
    + 'if(!scoresOk){say("examMsg-"+examId,"Submitted! Scores will be released once published by your teacher.");return;}'
    + 'say("examMsg-"+examId,"Latest: "+(a.status||"")+" — "+(a.total_marks!==undefined&&a.total_marks!==null?a.total_marks:"—")+" / "+(a.max_marks||"—")+" · Open Results tab for full Answer Sheet.");'
    + 'var reps=(r.data&&Array.isArray(r.data.reports))?r.data.reports:[];if(reps.length){say("examReportMsg-"+examId,reps.map(function(rep){return "Recheck: "+(rep.status||"pending")+" — final mark: "+(rep.final_mark!==undefined&&rep.final_mark!==null?rep.final_mark:(rep.ai_mark!==undefined?rep.ai_mark:"-"))+(rep.teacher_feedback?(" | Teacher: "+rep.teacher_feedback):"");}).join(" · "));}'
    + '});});});'
    + 'document.querySelectorAll("[data-exam-report-toggle]").forEach(function(btn){btn.addEventListener("click",function(){var box=document.getElementById("examReportBox-"+btn.getAttribute("data-exam-id"));if(box)box.hidden=!box.hidden;});});'
    + 'document.querySelectorAll("[data-exam-report-submit]").forEach(function(btn){btn.addEventListener("click",function(){var examId=btn.getAttribute("data-exam-id");var ta=document.getElementById("examReportReason-"+examId);var reason=ta?String(ta.value||"").trim():"";'
    + 'if(!reason){say("examReportMsg-"+examId,"Please write why this mark should be rechecked.");return;}'
    + 'say("examReportMsg-"+examId,"Sending request...");'
    + 'postJson("/account/api/exams/report",{course_id:COURSE_ID,exam_id:examId,reason:reason}).then(function(r){'
    + 'say("examReportMsg-"+examId,r.ok?"Request sent to your teacher. Status: pending.":((r.data&&r.data.message)||"Could not send the request."));'
    + 'if(r.ok&&ta)ta.value="";});});});'
    + 'document.querySelectorAll("[data-exam-start]").forEach(function(btn){btn.addEventListener("click",function(){'
    + 'var examId=btn.getAttribute("data-exam-id");var runnerId="examRunner-"+examId;var box=document.getElementById(runnerId);if(!box)return;'
    + 'say("examMsg-"+examId,"Starting exam...");'
    + 'postJson("/account/api/exams/start",{course_id:COURSE_ID,exam_id:examId}).then(function(r){'
    + 'if(!r.ok||!r.data||r.data.ok!==true){say("examMsg-"+examId,(r.data&&r.data.message)||"Could not start the exam.");return;}'
    + 'var exam=r.data.exam||{};var ts=r.data.time_state||{};activeExamId=examId;activeMode=exam.mode||"mcq";'
    + 'deadlineAt=Number(ts.deadline_at)||0;graceDeadlineAt=Number(ts.grace_deadline_at)||deadlineAt;warned={};'
    + 'if(!deadlineAt&&Number(ts.seconds_left)>0){deadlineAt=Date.now()+Number(ts.seconds_left)*1000;if(!graceDeadlineAt)graceDeadlineAt=deadlineAt;}'
    + 'var wm=document.getElementById("examPdfWatermark");if(wm&&r.data.student_email)wm.textContent="Student: "+r.data.student_email;'
    + 'var html="<div class=\\"panel\\" style=\\"margin-top:10px\\"><p class=\\"pill-row\\"><span class=\\"pill pill-warn num\\" id=\\""+runnerId+"-timer\\">Time left: --</span>"+(exam.negative_rule_label&&exam.negative_rule_label!=="None"?"<span class=\\"pill pill-bad\\">Negative: "+esc(exam.negative_rule_label)+"</span>":"")+"</p>";'
    + 'if(exam.mode==="offline"){var isLive=ts.phase==="live";var label=exam.exam_type==="offline_omr"?"OMR MCQ answer sheet":"written answer sheet";'
    + 'html+="<div id=\\""+runnerId+"-upload-wrap\\"><p class=\\"hint\\">Upload clear photos or PDF of your "+label+" (up to 10 files). When exam duration ends, the question PDF auto-hides and extra upload time begins.</p><input type=file id=\\""+runnerId+"-files\\" accept=\\"image/*,application/pdf\\" multiple></div>";'
    + 'if(isLive&&r.data.pdf_available){openPdf(examId);}else if(!isLive){hidePdf(examId,"Exam time is over. Upload your answer sheet before extra upload time ends.");}}'
    + 'else{var qs=Array.isArray(exam.questions)?exam.questions:[];qs.forEach(function(q,qi){html+="<div style=\\"margin:12px 0\\"><p style=\\"margin:0 0 6px\\"><strong>Q"+(qi+1)+". "+esc(q.text)+"</strong></p>";(q.options||[]).forEach(function(opt,oi){html+="<label style=\\"display:flex;gap:8px;align-items:center;margin:4px 0\\"><input type=\\"radio\\" name=\\"q-"+qi+"\\" value=\\""+oi+"\\"> "+esc(opt)+"</label>";});html+="</div>";});}'
    + 'html+="<p class=\\"row\\"><button type=\\"button\\" class=\\"btn-primary\\" id=\\""+runnerId+"-submit\\">Submit Exam</button></p><div class=\\"hint\\" id=\\""+runnerId+"-msg\\"></div></div>";'
    + 'box.innerHTML=html;if(deadlineAt||graceDeadlineAt){tick(runnerId);if(timer)clearInterval(timer);timer=setInterval(function(){tick(runnerId);},1000);}'
    + 'var submit=document.getElementById(runnerId+"-submit");submit.addEventListener("click",function(){'
    + 'if(timer){clearInterval(timer);timer=null;}say(runnerId+"-msg","Submitting...");'
    + 'if(exam.mode==="offline"){var input=document.getElementById(runnerId+"-files");var files=input&&input.files?Array.prototype.slice.call(input.files):[];'
    + 'if(!files.length){say(runnerId+"-msg","Please choose at least one photo or PDF of your answer sheet.");if(deadlineAt||graceDeadlineAt){timer=setInterval(function(){tick(runnerId);},1000);}return;}'
    + 'Promise.all(files.slice(0,10).map(function(f){return new Promise(function(res,rej){var rd=new FileReader();rd.onloadend=function(){res(String(rd.result||""));};rd.onerror=rej;rd.readAsDataURL(f);});}))'
    + '.then(function(images){return postJson("/account/api/exams/submit",{course_id:COURSE_ID,exam_id:examId,image_base64:images});})'
    + '.then(function(sr){if(sr.ok){hidePdf(examId,"Submitted! Answer sheet saved securely.");say(runnerId+"-msg",sr.data&&sr.data.ai_eval_queued?"Submitted! Your answer sheet was uploaded securely and queued for evaluation.":"Submitted! Answer sheet saved securely for teacher review.");}else{say(runnerId+"-msg","Submit failed: "+((sr.data&&sr.data.message)||"HTTP "+sr.status));}});}'
    + 'else{var answers=[];(exam.questions||[]).forEach(function(q,qi){var picked=document.querySelector("input[name=q-"+qi+"]:checked");answers.push(picked?Number(picked.value):null);});'
    + 'postJson("/account/api/exams/submit",{course_id:COURSE_ID,exam_id:examId,answers:answers}).then(function(sr){'
    + 'if(!sr.ok){say(runnerId+"-msg","Submit failed: "+((sr.data&&sr.data.message)||"HTTP "+sr.status));return;}'
    + 'if(sr.data&&sr.data.scores_released===false){say(runnerId+"-msg","Submitted! Your score and answer sheet will appear in Results once released by your teacher.");return;}'
    + 'var g=sr.data&&sr.data.grade;var a=sr.data&&sr.data.attempt;'
    + 'var negTxt=(g&&Number(g.negative_deducted)>0)?(" · Neg: -"+g.negative_deducted):"";'
    + 'say(runnerId+"-msg","Submitted! Score: "+(g?g.total_marks+" / "+g.max_marks+" ("+g.correct+" correct"+negTxt+")":"")+" "+(a&&a.attempt?"Attempt #"+a.attempt:"")+" — View detailed Answer Sheet in My Results.");});}'
    + '});});});});'
    + '})();</script>';
}

// ---------- /account/course/:course_id (hidden access page) ----------

// ---------- /account/orders (invoice info + Complete badge + PDF) ----------

function orderInvoice(order, brandCode) {
  const paid = String(order.status || '').toLowerCase() === 'paid';
  const amount = Number(order.amount) || 0;
  const deliveryCharge = Number(order.delivery_charge ?? order.delivery_fee ?? 0) || 0;
  const codDue = order.cod_due !== undefined && order.cod_due !== null ? Math.max(0, Number(order.cod_due) || 0) : 0;
  const advanceAmount = Number(order.advance_amount) || 0;
  return {
    invoice_no: order.invoice_id || order.order_id || '',
    status: order.status || 'pending',
    brand_unique_code: brandCode || '',
    currency: order.currency || '',
    amount,
    product_name: order.product_name || order.item_type || 'Order',
    product_price: Number(order.product_price ?? amount) || amount,
    delivery_zone: order.delivery_zone || '',
    delivery_fee: deliveryCharge,
    delivery_charge: deliveryCharge,
    order_items: Array.isArray(order.order_items) ? order.order_items : [],
    coupon_discount: 0,
    payable_amount: amount,
    advance_amount: advanceAmount,
    cod_due: codDue,
    customer_address: order.customer_address || '',
    created_at: order.created_at || '',
    paid_at: paid ? (order.created_at || '') : '',
  };
}

function renderOrdersPage(options) {
  const design = options.design;
  const orders = Array.isArray(options.orders) ? options.orders.slice().reverse() : [];
  const cards = orders.map((order) => {
    const invoice = orderInvoice(order, options.brandCode);
    const paid = invoice.status === 'paid';
    const status = String(order.status || invoice.status || 'pending').toLowerCase();
    // Customer Cancel is only offered while the order is still pending (never paid/verified).
    const cancellable = status === 'pending';
    const autoCancelled = String(order.cancel_reason || '') === 'auto_15m_timeout';
    const live = order.join_live_class && typeof order.join_live_class === 'object' ? order.join_live_class : null;
    // Never render the raw join_url on the Orders page: join only through the
    // gated live-join endpoint (server re-checks access) when the order has a
    // course and live joining is allowed; disabled button otherwise.
    const canJoinLive = order.course_id && (live?.can_join_live === true || live?.mode === 'live');
    const joinLiveHtml = canJoinLive
      ? '<a class="btn-primary" href="/account/api/course/' + encodeURIComponent(order.course_id) + '/live-join">Join Live Class</a>'
      : (live && live.mode === 'clean_setup'
        ? '<button class="btn-ghost" type="button" disabled>Join Live Class (not started)</button>'
        : '');
    const itemsMini = Array.isArray(invoice.order_items) && invoice.order_items.length
      ? '<div class="order-items-mini">' + invoice.order_items.map((it) => {
        const img = safeUrl(it && it.image_url ? String(it.image_url) : '');
        const validImg = img && img.indexOf('https://') === 0 ? img : '';
        const lbl = String((it && (it.variant_label || it.label || it.variant_id)) || 'Item');
        const sz = it && it.size ? (' (' + escHtml(String(it.size)) + ')') : '';
        const q = Math.max(1, Number(it && it.qty) || 1);
        return '<div class="order-item-mini">'
          + (validImg ? '<img src="' + escHtml(validImg) + '" alt="' + escHtml(lbl) + '" />' : '')
          + '<span>' + escHtml(lbl) + sz + ' × ' + q + '</span></div>';
      }).join('') + '</div>'
      : '';
    const codText = invoice.cod_due > 0
      ? ' · COD due: ' + escHtml(String(invoice.cod_due)) + ' ' + escHtml(invoice.currency)
      : (paid ? ' · COD due: 0' : '');
    return '<div class="invoice-card"><div class="row" style="justify-content:space-between;align-items:flex-start">'
      + '<div><strong>' + escHtml(invoice.invoice_no) + '</strong> '
      + (paid ? '<span class="badge-complete">Complete</span>' : '<span class="pill">' + escHtml(invoice.status) + '</span>')
      + (autoCancelled ? ' <span class="pill">Auto-cancelled (15 min)</span>' : '')
      + '<p class="muted">' + escHtml(invoice.product_name) + ' · ' + escHtml(String(invoice.amount)) + ' ' + escHtml(invoice.currency)
      + (invoice.delivery_zone ? ' · ' + escHtml(String(invoice.delivery_zone).replace(/_/g, ' ')) : '')
      + codText
      + ' · ' + escHtml(invoice.created_at) + '</p>'
      + itemsMini
      + '</div>'
      + '<div class="row">'
      + (order.course_id ? '<a class="btn-primary" href="/account/course/' + encodeURIComponent(order.course_id) + '">Open course</a>' : '')
      + joinLiveHtml
      + '<button class="btn-ghost" type="button" data-invoice-pdf="' + escHtml(encodeURIComponent(JSON.stringify(invoice))) + '">Invoice PDF</button>'
      + (cancellable ? '<button class="btn-ghost" type="button" data-cancel-order="' + escHtml(order.order_id || order.invoice_id || '') + '">Cancel order</button>' : '')
      + '</div></div></div>';
  }).join('');
  const body = '<div class="panel"><h2>Orders &amp; Invoices</h2>'
    + '<p class="hint">Every order shows its invoice. A paid invoice gets the green Complete badge and a client-side PDF download.'
    + ' An unpaid order is cancelled automatically after 15 minutes; you can also cancel it yourself while it is pending.</p></div>'
    + (cards || '<div class="empty">No orders yet.</div>')
    + '<script>' + INVOICE_PDF_SCRIPT_TEXT + '</script>'
    + '<script>(function(){var buttons=document.querySelectorAll("[data-invoice-pdf]");'
    + 'for(var i=0;i<buttons.length;i++){buttons[i].addEventListener("click",function(e){'
    + 'var raw=e.currentTarget.getAttribute("data-invoice-pdf");'
    + 'try{window.saDownloadInvoicePdf(JSON.parse(decodeURIComponent(raw)));}catch(err){}'
    + '});}})();'
    + '(function(){var btns=document.querySelectorAll("[data-cancel-order]");'
    + 'for(var i=0;i<btns.length;i++){btns[i].addEventListener("click",function(e){'
    + 'var id=e.currentTarget.getAttribute("data-cancel-order");if(!id)return;'
    + 'if(!window.confirm("Cancel this order?"))return;e.currentTarget.disabled=true;'
    + 'fetch("/account/api/orders/cancel",{method:"POST",headers:{"content-type":"application/json","x-requested-with":"nc-account"},credentials:"same-origin",body:JSON.stringify({order_id:id})})'
    + '.then(function(r){return r.json().catch(function(){return {};});})'
    + '.then(function(d){if(d&&d.ok){window.location.reload();}else{window.alert((d&&d.message)||"This order can not be cancelled.");e.currentTarget.disabled=false;}})'
    + '.catch(function(){e.currentTarget.disabled=false;});'
    + '});}})();</script>';
  return renderAccountPage({
    design: design,
    loginHref: options.loginHref,
    siteType: options.siteType,
    userInfo: options.userInfo,
    hostname: options.hostname || '',
    origin: options.origin || '',
    title: 'Orders',
    activePath: '/account/orders',
    body: body,
  });
}

function renderLockedPage(design, loginHref, siteType, message, userInfo, hostname, origin) {
  return renderLayout({
    title: withSiteTitle('Locked', design, hostname || ''),
    hostname: hostname || '',
    origin: origin || '',
    design: design,
    loginHref: loginHref,
    activeUser: true,
    userInfo: userInfo,
    siteType: siteType,
    noindex: true,
    body: '<div class="empty"><h1>Locked</h1>'
      + '<p>' + escHtml(message || 'This course is not active for your account yet.') + '</p>'
      + '<p class="muted">Please complete your purchase or contact support to unlock this course.</p>'
      + '<p><a class="btn-ghost" href="/account/access">My Access</a> <a class="btn-ghost" href="/">Back to Home</a></p></div>',
  });
}

function renderCourseVideo(course, progressMap) {
  const pm = progressMap && typeof progressMap === 'object' ? progressMap : {};
  const row = pm['course-video'] || null;
  const pct = row ? Math.min(100, Math.max(0, Number(row.percent) || 0)) : 0;
  const done = Boolean(row && row.completed === true);
  const progressBar = '<div class="lp-wrap" data-progress-for="course-video">'
    + '<div class="lp-bar"><span style="width:' + pct + '%" data-progress-fill></span></div>'
    + '<span class="lp-meta" data-progress-text>' + pct + '% watched</span>'
    + '<span class="lp-done" data-progress-done' + (done ? '' : ' hidden') + '>Completed &#10003;</span>'
    + '</div>';
  const streamRef = course.video_playback_token || course.video_uid;
  const preferR2 = course.edtech_stream_enabled === false;
  const privateSrc = resolvePrivateVideoSrc(course, course.course_id);
  if (!preferR2 && streamRef) {
    return progressBar + '<iframe class="course-video" data-stream-lesson="course-video" src="https://iframe.videodelivery.net/' + encodeURIComponent(streamRef)
      + '" allow="autoplay; fullscreen; encrypted-media" title="Course video"></iframe>';
  }
  if (privateSrc) {
    return progressBar + '<video class="course-video" data-video-lesson="course-video" controls playsinline preload="metadata" src="' + escHtml(privateSrc) + '"></video>';
  }
  if (streamRef) {
    return progressBar + '<iframe class="course-video" data-stream-lesson="course-video" src="https://iframe.videodelivery.net/' + encodeURIComponent(streamRef)
      + '" allow="autoplay; fullscreen; encrypted-media" title="Course video"></iframe>';
  }
  return '<div class="empty">Video will be added by the teacher.</div>';
}

function renderCurriculumEditor(course) {
  const display = course.display || {};
  const lessonsPerPage = Number(display.lessons_per_page) > 0 ? Number(display.lessons_per_page) : 10;
  const subjectsPerPage = Number(display.subjects_per_page) > 0 ? Number(display.subjects_per_page) : 10;
  return '<div class="panel" id="curriculumPanel"><h2>Curriculum — Class → Subject → Serial Lessons</h2>'
    + '<p class="hint">Drag a subject or a lesson to reorder it. Items per page is saved with the course.</p>'
    + '<div class="grid2">'
    + '<div><label>Class</label><input id="curClass" value="' + escHtml(course.class_name || '') + '" placeholder="Class 9" /></div>'
    + '<div><label>Subject (main)</label><input id="curSubject" value="' + escHtml(course.subject || '') + '" placeholder="Mathematics" /></div>'
    + '<div><label>Lessons per page</label><input id="curLessonsPerPage" type="number" min="1" max="100" value="' + lessonsPerPage + '" /></div>'
    + '<div><label>Subjects per page</label><input id="curSubjectsPerPage" type="number" min="1" max="100" value="' + subjectsPerPage + '" /></div>'
    + '</div>'
    + '<div id="curriculumList" style="margin-top:12px"></div>'
    + '<div class="row" style="margin-top:10px"><button class="btn-ghost" type="button" id="addSubject">Add Subject</button>'
    + '<button class="btn-primary" type="button" id="saveCurriculum">Save curriculum</button>'
    + '<span class="hint" id="curriculumMsg"></span></div></div>';
}

function renderQuotaCard() {
  return '<div class="panel" id="quotaPanel"><h2>Video &amp; Live Class Top-Up</h2>'
    + '<p class="hint">This wallet is separate from Billing &amp; Services. Prices are loaded from the server.</p>'
    + '<div class="grid2">'
    + '<div><strong>Video storage / delivery</strong><div class="quota-bar"><span id="videoBar"></span></div><p class="hint" id="videoText">Loading…</p></div>'
    + '<div><strong>Live class minutes</strong><div class="quota-bar"><span id="liveBar"></span></div><p class="hint" id="liveText">Loading…</p></div>'
    + '</div>'
    + '<div style="margin-top:10px"><strong>Private file storage</strong><div class="quota-bar"><span id="r2Bar"></span></div><p class="hint" id="r2Text">Loading…</p></div>'
    + '<div class="row" id="topupButtons" style="margin-top:12px"></div>'
    + '<p class="hint" id="quotaMsg"></p></div>';
}

function renderCourseAdminPanel(course) {
  const live = course.live_class || {};
  const exam = course.exam || {};
  const telegram = course.telegram || {};
  const id = escHtml(course.course_id);
  return '<div class="panel"><h2>Admin — Course connect</h2>'
    + '<p class="hint">Configure video, live class schedule, exam timing, and 1-time community invite link.</p>'
    + '<form data-course-form="1" data-course-id="' + id + '"><div class="grid2">'
    + '<div><label>Video ID</label><input name="video_uid" value="' + escHtml(course.video_uid || '') + '" placeholder="video-id" /></div>'
    + '<div><label>Video URL (fallback)</label><input name="video_url" value="' + escHtml(course.video_url || '') + '" placeholder="https://..." /></div>'
    + '<div><label>Thumbnail URL</label><input name="thumb_url" value="' + escHtml(course.thumb_url || '') + '" placeholder="https://..." /></div>'
    + '<div><label>Video serial</label><input name="video_serial" type="number" min="1" value="' + Number(course.video_serial || 1) + '" /></div>'
    + '<div><label>Live class title</label><input name="live_title" value="' + escHtml(live.title || '') + '" /></div>'
    + '<div><label>Live schedule</label><input name="live_schedule_at" value="' + escHtml(live.schedule_at || '') + '" placeholder="2026-01-05 20:00" /></div>'
    + '<div><label>Live join URL</label><input name="live_join_url" value="' + escHtml(live.join_url || '') + '" placeholder="https://..." /></div>'
    + '<div><label>Exam window (hours)</label><input name="exam_window" type="number" min="0" value="' + Number(exam.available_window_hours || 24) + '" /></div>'
    + '<div><label>Exam duration (mins)</label><input name="exam_duration" type="number" min="0" value="' + Number(exam.duration_mins || 60) + '" /></div>'
    + '<div><label>Exam grace (mins)</label><input name="exam_grace" type="number" min="0" value="' + Number(exam.grace_mins || 5) + '" /></div>'
    + '<div><label>Telegram 1-time invite link</label><input name="telegram_invite" value="' + escHtml(telegram.invite_link || '') + '" placeholder="https://t.me/+..." /></div>'
    + '</div><div class="row" style="margin-top:12px"><button class="btn-primary" type="submit">Save course</button>'
    + '<span class="hint" id="courseMsg"></span></div></form>'
    + '<form data-exam-upload="1" data-course-id="' + id + '" style="margin-top:14px">'
    + '<label>Exam PDF upload (max 10 MB)</label>'
    + '<div class="row"><input type="file" name="file" accept="application/pdf" />'
    + '<button class="btn-ghost" type="submit">Upload exam PDF</button></div>'
    + '<span class="hint" id="examMsg">' + (exam.pdf_url ? 'Current: ' + escHtml(exam.pdf_url) : 'No exam PDF yet.') + '</span>'
    + '</form></div>'
    + renderCurriculumEditor(course)
    + renderQuotaCard();
}

function resolvePrivateVideoSrc(item, courseId) {
  if (!item || typeof item !== 'object') return '';
  if (item.video_r2_key && courseId) {
    return '/account/api/course/' + encodeURIComponent(courseId) + '/media?key=' + encodeURIComponent(item.video_r2_key);
  }
  const rawUrl = String(item.video_url || '').trim();
  if (rawUrl.startsWith('/api/nc/v1/account/course/')) {
    return rawUrl.replace('/api/nc/v1/account/course/', '/account/api/course/');
  }
  return rawUrl ? safeUrl(rawUrl) : '';
}

function lessonVideoHtml(lesson, courseId, streamEnabled) {
  const lid = escHtml(String((lesson && lesson.id) || '').toLowerCase());
  const durSecs = Math.max(0, Math.floor((Number(lesson && lesson.duration_mins) || 0) * 60));
  const streamRef = lesson.video_playback_token || lesson.video_uid;
  const preferR2 = streamEnabled === false;
  const privateSrc = resolvePrivateVideoSrc(lesson, courseId);
  if (!preferR2 && streamRef) {
    return '<iframe class="course-video" data-stream-lesson="' + lid + '" data-duration-secs="' + durSecs + '" src="https://iframe.videodelivery.net/' + encodeURIComponent(streamRef)
      + '" allow="autoplay; fullscreen; encrypted-media" title="Lesson video"></iframe>';
  }
  if (privateSrc) {
    return '<video class="course-video" data-video-lesson="' + lid + '" data-duration-secs="' + durSecs + '" controls playsinline preload="metadata" src="' + escHtml(privateSrc) + '"></video>';
  }
  if (streamRef) {
    return '<iframe class="course-video" data-stream-lesson="' + lid + '" data-duration-secs="' + durSecs + '" src="https://iframe.videodelivery.net/' + encodeURIComponent(streamRef)
      + '" allow="autoplay; fullscreen; encrypted-media" title="Lesson video"></iframe>';
  }
  return '';
}

// Class -> Subject -> Serial Lessons (student view, paginated cleanly by lessons_per_page).
function renderCurriculum(course, progressMap) {
  const subjects = Array.isArray(course.subjects) ? course.subjects : [];
  if (!subjects.length) return '';
  const pm = progressMap && typeof progressMap === 'object' ? progressMap : {};
  const display = course.display || {};
  const perPage = Math.max(Number(display.lessons_per_page) || 10, 1);
  const courseIdEnc = encodeURIComponent(course.course_id || '');
  return '<div class="panel"><h2>' + escHtml(course.class_name || 'Course curriculum') + '</h2>'
    + subjects.map((subject, sIdx) => {
      const lessons = Array.isArray(subject.lessons) ? subject.lessons : [];
      const totalPages = Math.max(1, Math.ceil(lessons.length / perPage));
      return '<div class="cur-item" data-cur-subject="' + sIdx + '" data-per-page="' + perPage + '"><h3>#' + Number(subject.serial || 0) + ' · ' + escHtml(subject.name) + '</h3>'
        + lessons.map((lesson, lIdx) => {
          const lidKey = String((lesson && lesson.id) || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
          const pRow = lidKey && pm[lidKey] ? pm[lidKey] : null;
          const pct = pRow ? Math.min(100, Math.max(0, Number(pRow.percent) || 0)) : 0;
          const done = Boolean(pRow && pRow.completed === true);
          const hasVideo = Boolean(lesson.video_playback_token || lesson.video_uid || lesson.video_r2_key || lesson.video_url);
          const privateNotesHref = lesson.notes_key
            ? '/account/api/course/' + courseIdEnc + '/media?key=' + encodeURIComponent(lesson.notes_key)
            : '';
          const notesHtml = privateNotesHref
            ? '<p class="row"><a class="btn-ghost" href="' + escHtml(privateNotesHref) + '" target="_blank" rel="noopener noreferrer">View Notes / PDF'
              + (lesson.notes_name ? ' (' + escHtml(lesson.notes_name) + ')' : '') + '</a>'
              + '<a class="btn-ghost" href="' + escHtml(privateNotesHref + '&download=1') + '">Download PDF</a></p>'
            : (lesson.notes_url ? '<p><a class="btn-ghost" href="' + escHtml(safeUrl(lesson.notes_url)) + '" target="_blank" rel="noopener noreferrer">Notes / PDF</a></p>' : '');
          const progressHtml = hasVideo && lidKey
            ? '<div class="lp-wrap" data-progress-for="' + escHtml(lidKey) + '">'
              + '<div class="lp-bar"><span style="width:' + pct + '%" data-progress-fill></span></div>'
              + '<span class="lp-meta num" data-progress-text>' + pct + '% watched</span>'
              + '<span class="lp-done" data-progress-done' + (done ? '' : ' hidden') + '>Completed &#10003;</span>'
              + '</div>'
            : '';
          const pageNo = Math.floor(lIdx / perPage) + 1;
          return '<div class="cur-lesson" data-cur-page="' + pageNo + '"' + (pageNo > 1 ? ' hidden' : '') + '><p class="pill-row"><span class="pill num">#' + Number(lesson.serial || 0) + '</span>'
            + '<strong>' + escHtml(lesson.title) + '</strong>'
            + (lesson.type === 'live' ? '<span class="pill pill-info">Live</span>' : '<span class="pill">Video</span>')
            + (done ? '<span class="lp-done" data-title-done="' + escHtml(lidKey) + '">Completed &#10003;</span>' : '') + '</p>'
            + progressHtml
            + (lesson.thumb_url ? '<img class="post-cover" style="max-height:150px" src="' + escHtml(safeUrl(lesson.thumb_url)) + '" alt="" />' : '')
            + lessonVideoHtml(lesson, course.course_id || '', course.edtech_stream_enabled)
            + notesHtml
            + (lesson.type === 'live' && lesson.live && (lesson.live.join_url || lesson.live.live_id || lesson.id)
              ? '<p class="row"><a class="btn-primary" href="' + escHtml('/account/api/course/' + courseIdEnc + '/live-join?live_id=' + encodeURIComponent(lesson.live.live_id || lesson.id || '')) + '" target="_blank" rel="noopener noreferrer">Join live</a>'
                + '<span class="pill">' + escHtml(lesson.live.schedule_at || '') + '</span></p>'
              : '')
            + '</div>';
        }).join('')
        + (totalPages > 1
          ? '<div class="pg-bar" data-cur-pager="' + sIdx + '" data-total-pages="' + totalPages + '">'
            + '<button type="button" class="pg-btn" data-cur-prev="' + sIdx + '" disabled>Prev</button>'
            + '<span class="hint num" data-cur-info="' + sIdx + '">Page 1 / ' + totalPages + '</span>'
            + '<button type="button" class="pg-btn" data-cur-next="' + sIdx + '">Next</button></div>'
          : '')
        + '</div>';
    }).join('')
    + '</div>'
    + '<script>(function(){document.querySelectorAll("[data-cur-pager]").forEach(function(bar){'
    + 'var sIdx=bar.getAttribute("data-cur-pager"),total=Number(bar.getAttribute("data-total-pages"))||1,page=1;'
    + 'var box=document.querySelector("[data-cur-subject=\\""+sIdx+"\\"]");if(!box)return;'
    + 'var prev=bar.querySelector("[data-cur-prev]"),next=bar.querySelector("[data-cur-next]"),info=bar.querySelector("[data-cur-info]");'
    + 'function paint(){box.querySelectorAll("[data-cur-page]").forEach(function(el){el.hidden=Number(el.getAttribute("data-cur-page"))!==page;});'
    + 'if(info)info.textContent="Page "+page+" / "+total;if(prev)prev.disabled=page<=1;if(next)next.disabled=page>=total;}'
    + 'if(prev)prev.addEventListener("click",function(){if(page>1){page--;paint();}});'
    + 'if(next)next.addEventListener("click",function(){if(page<total){page++;paint();}});'
    + '});})();</script>';
}

function renderCoursePage(options) {
  const design = options.design;
  const course = options.course || {};
  const admin = options.admin === true;
  const stateView = courseStateView(options);
  const live = course.live_class || {};
  const exam = course.exam || {};
  const telegram = course.telegram || {};
  const schedule = live.schedule_at
    ? '<span class="pill">' + escHtml(live.schedule_at) + '</span>'
    : '<span class="pill">Not scheduled</span>';
  // Controlled join: the raw meeting URL is never rendered for students. The button
  // only appears when the backend flag can_join_live is true; tapping it reveals the
  // link for that single navigation (admin preview keeps the direct link).
  const joinHtml = admin && live.join_url
    ? '<a class="btn-primary" href="' + escHtml(safeUrl(live.join_url)) + '" target="_blank" rel="noopener noreferrer">Join Live Class (admin)</a>'
    : (stateView.can_join_live && live.join_url
      ? '<button class="btn-primary" type="button" data-join-live-btn>Join Live Class</button>'
      : '<button class="btn-ghost" type="button" disabled>' + (stateView.archived ? 'Live classes closed (archived)' : 'Join Live Class (not available yet)') + '</button>');
  const liveList = Array.isArray(course.live_classes) && course.live_classes.length > 0
    ? course.live_classes
    : ((live.title || live.schedule_at || live.join_url || live.has_join || live.replay_url)
        ? [{ id: 'live-1', subject_id: '', title: live.title || 'Live Class', schedule_at: live.schedule_at || '', join_url: live.join_url || '', has_join: Boolean(live.has_join || live.join_url), replay_url: live.replay_url || '', placeholder: live.placeholder || '' }]
        : []);
  const subjectNameById = {};
  (Array.isArray(course.subjects) ? course.subjects : []).forEach((subj) => {
    if (subj && subj.id) subjectNameById[String(subj.id)] = String(subj.name || subj.id);
  });
  const liveItemsHtml = liveList.length
    ? '<div class="ed-grid">' + liveList.map((entry, idx) => {
        const lid = String(entry.id || ('live-' + (idx + 1)));
        const subjLabel = entry.subject_id && subjectNameById[entry.subject_id] ? subjectNameById[entry.subject_id] : '';
        const hasJoin = Boolean(entry.join_url || entry.has_join);
        const safeReplay = entry.replay_url ? safeUrl(entry.replay_url) : '';
        const joinControl = admin && entry.join_url
          ? '<a class="btn-primary" href="' + escHtml(safeUrl(entry.join_url)) + '" target="_blank" rel="noopener noreferrer">Join Live (admin)</a>'
          : (stateView.can_join_live && hasJoin
            ? '<button class="btn-primary" type="button" data-join-live-btn data-live-id="' + escHtml(lid) + '">Join Live Class</button>'
            : '<button class="btn-ghost" type="button" disabled>' + (stateView.archived ? 'Live classes closed (archived)' : 'Join Live Class (not available yet)') + '</button>');
        const replayControl = safeReplay
          ? '<a class="btn-ghost" href="' + escHtml(safeReplay) + '" target="_blank" rel="noopener noreferrer">Watch Replay</a>'
          : '';
        return '<article class="live-item" data-live-card data-schedule="' + escHtml(entry.schedule_at || '') + '">'
          + '<h3 style="margin:0;font-size:1rem">' + escHtml(entry.title || ('Live Session #' + (idx + 1))) + '</h3>'
          + '<div class="pill-row">'
          + (subjLabel ? '<span class="pill pill-info">' + escHtml(subjLabel) + '</span>' : '')
          + (entry.schedule_at ? '<span class="pill num" data-live-local-time="' + escHtml(entry.schedule_at) + '">' + escHtml(entry.schedule_at) + '</span>' : '<span class="pill pill-muted">Not scheduled</span>')
          + '<span class="pill pill-warn num" data-live-countdown hidden></span>'
          + '</div>'
          + '<p class="hint" data-live-wait hidden>Live class has not started yet — please wait here.</p>'
          + (entry.placeholder ? '<p class="hint">' + escHtml(entry.placeholder) + '</p>' : '')
          + '<div class="ed-card-foot" data-live-actions>' + joinControl + replayControl + '</div>'
          + '</article>';
      }).join('') + '</div>'
    : '<p class="row">' + schedule + joinHtml + '</p><p class="hint">' + escHtml(live.placeholder || 'Live class link and schedule are set by the teacher.') + '</p>';
  const deliv = course.deliverables && typeof course.deliverables === 'object' ? course.deliverables : {};
  const delivHasTg = Boolean(deliv.has_telegram_group || deliv.telegram_group_id || telegram.invite_link);
  const delivFiles = Array.isArray(deliv.study_files) ? deliv.study_files.filter((f) => f && (f.download_url || (f.url && /^https:\/\//i.test(String(f.url))))) : [];
  const delivLinks = Array.isArray(deliv.resource_links) ? deliv.resource_links.filter((l) => l && /^https:\/\//i.test(String(l.url || ''))) : [];
  const telegramBlock = delivHasTg
    ? '<div class="ed-card" style="padding:14px">'
      + '<h3 style="margin:0 0 4px;font-size:.95rem">Private Telegram Group</h3>'
      + '<p class="hint" style="margin:0 0 8px">Single-use personal link — do not share.</p>'
      + (admin
        ? '<span class="pill">member_limit: 1 · ' + (deliv.telegram_group_id ? 'Auto-invite active' : 'Manual link') + '</span>'
        : (telegram.tg_used === true && !deliv.has_telegram_group
          ? '<span class="pill">Invite already used</span>'
          : '<div class="ed-card-foot" style="padding-top:0"><button class="btn-primary" type="button" id="tgBtn">Get My One-Time Invite Link</button></div><div class="hint" id="tgMsg" style="margin-top:6px"></div>'))
      + '</div>'
    : '';
  const filesBlock = delivFiles.length
    ? '<div class="ed-card" style="padding:14px">'
      + '<h3 style="margin:0 0 6px;font-size:.95rem">Private PDF &amp; Study Files</h3>'
      + '<div style="display:flex;flex-direction:column;gap:8px">'
      + delivFiles.map((f) => {
          const href = f.download_url ? String(f.download_url) : safeUrl(f.url);
          return '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">'
            + '<span style="font-size:.88rem;min-width:0;overflow-wrap:anywhere">' + escHtml(f.label || 'Study File') + '</span>'
            + '<a class="btn-ghost" href="' + escHtml(href) + '"' + (f.download_url ? '' : ' target="_blank" rel="noopener noreferrer"') + '>Download</a>'
            + '</div>';
        }).join('')
      + '</div></div>'
    : '';
  const linksBlock = delivLinks.length
    ? '<div class="ed-card" style="padding:14px">'
      + '<h3 style="margin:0 0 6px;font-size:.95rem">Resource Links</h3>'
      + '<div style="display:flex;flex-direction:column;gap:8px">'
      + delivLinks.map((l) => (
          '<a class="btn-ghost" style="justify-content:flex-start" href="' + escHtml(safeUrl(l.url)) + '" target="_blank" rel="noopener noreferrer">' + escHtml(l.label || l.url) + '</a>'
        )).join('')
      + '</div></div>'
    : '';
  const deliverablesHtml = (telegramBlock || filesBlock || linksBlock)
    ? '<div class="ed-grid">' + telegramBlock + filesBlock + linksBlock + '</div>'
    : '<p class="hint">No extra access deliverables configured for this course yet.</p>';

  const progressMap = options.progress && typeof options.progress === 'object' ? options.progress : {};
  const progressSummary = options.progressSummary && typeof options.progressSummary === 'object' ? options.progressSummary : {};
  const courseChat = options.courseChat && typeof options.courseChat === 'object' ? options.courseChat : {};
  const chatEnabled = courseChat.enabled === true;
  const chatStudentsCanChat = courseChat.students_can_chat !== false;
  const chatGroupName = String(courseChat.group_name || course.title || 'Course Group').trim();
  const chatPostCount = Number(courseChat.post_count || 0);
  const chatNoticePreview = String(courseChat.pinned_notice || '').trim();
  const chatCardHtml = (chatEnabled || admin)
    ? '<div class="panel" id="cgChatCard">'
      + '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">'
      + '<div><h2 style="margin:0 0 4px">' + escHtml(chatGroupName) + '</h2>'
      + '<p class="hint" style="margin:0">'
      + (chatEnabled
        ? (chatStudentsCanChat ? (chatPostCount + ' post' + (chatPostCount === 1 ? '' : 's') + ' · Display names only.') : 'Notice-only mode — read announcements from your instructor.')
        : 'Currently turned off for students (instructor preview).')
      + '</p>'
      + (chatNoticePreview ? '<p style="margin:6px 0 0;font-size:.82rem;color:#fcd34d">Notice: ' + escHtml(chatNoticePreview) + '</p>' : '')
      + '</div>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap">'
      + '<a class="btn-ghost" href="/account/groups">All Groups</a>'
      + '<button class="btn-primary" type="button" id="cgOpenBtn">Open Group</button>'
      + '</div>'
      + '</div></div>'
      + renderCourseGroupChatModal(course.course_id, chatGroupName, admin)
    : '<div class="panel"><h2>Course Group</h2><p class="hint" style="margin:0">Course group is currently turned off by the instructor.</p></div>';
  const doneCount = Number(progressSummary.completed_count || 0);
  const body = '<section class="hero"><h1>' + escHtml(course.title || ('Course ' + (course.course_id || ''))) + '</h1>'
    + '<p>' + (admin ? 'Admin preview — students only see this after an active access entry.' : 'Your course access is active.')
    + (doneCount > 0 ? ' · <span class="lp-done">' + doneCount + ' completed &#10003;</span>' : '') + '</p></section>'
    + renderAccountNav(options.siteType, '/account/access')
    + renderCurriculum(course, progressMap)
    + '<div class="panel"><h2>Class video</h2>' + renderCourseVideo(course, progressMap) + '</div>'
    + '<div class="panel"><h2>Live Classes (' + liveList.length + ')</h2>' + liveItemsHtml + '</div>'
    + chatCardHtml
    + renderExamPanel(course, stateView)
    + '<div class="panel"><h2>Course Access Deliverables</h2>' + deliverablesHtml + '</div>'
    + (course.reviews_enabled !== false
      ? renderReviewsSection({
          targetType: 'course',
          targetId: course.course_id,
          reviews: [],
          averageRating: 0,
          reviewCount: 0,
          enabled: true,
          sessionToken: '1',
          loginHref: options.loginHref,
        })
      : '')
    + (admin ? renderCourseAdminPanel(course) : '')
    + buildCourseScript(course, progressMap);

  return renderLayout({
    title: withSiteTitle(course.title || ('Course ' + (course.course_id || '')), design, options.hostname || ''),
    hostname: options.hostname || '',
    origin: options.origin || '',
    design: design,
    loginHref: options.loginHref,
    activeUser: true,
    userInfo: options.userInfo,
    siteType: options.siteType,
    noindex: true,
    body: '<p style="margin:0 0 12px"><a class="acct-btn acct-home" href="/">Back to Home</a></p>' + body,
  });
}
// Self-contained white-labeled Facebook Group–style Course Community modal.
// Never prefills email or numeric ID; validates https:// avatars & renders all user content strictly via textContent.
function renderCourseGroupChatModal(courseId, groupName, isAdmin, opts) {
  const safeCourseId = String(courseId || '').replace(/[^a-z0-9_-]/gi, '');
  const safeTitle = escHtml(groupName || 'Course Group');
  const allowSwitchCourse = opts && opts.allowSwitchCourse === true;
  return '<div id="cgModal" hidden style="position:fixed;inset:0;z-index:9999;background:rgba(2,6,23,.84);display:none;align-items:center;justify-content:center;padding:12px">'
    + '<div style="width:100%;max-width:680px;height:88vh;max-height:780px;background:#0f172a;color:#e2e8f0;border:1px solid #334155;border-radius:16px;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 24px 48px rgba(0,0,0,.5)">'
    + '<div style="padding:12px 16px;border-bottom:1px solid #1e293b;display:flex;align-items:center;justify-content:space-between;gap:10px;background:#020617">'
    + '<div style="min-width:0"><div id="cgTitle" style="font-weight:700;font-size:.96rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + safeTitle + '</div>'
    + '<div id="cgSub" style="font-size:.72rem;color:#94a3b8">' + (isAdmin ? 'Instructor view' : 'Display name &amp; avatar only · Private course group') + '</div></div>'
    + '<div style="display:flex;gap:6px;align-items:center">'
    + '<button id="cgProfileBtn" type="button" hidden style="border:1px solid #334155;background:#1e293b;color:#cbd5e1;border-radius:8px;padding:6px 10px;cursor:pointer;font-size:.76rem">Profile</button>'
    + '<button id="cgCloseBtn" type="button" aria-label="Close course group" style="border:1px solid #334155;background:#1e293b;color:#e2e8f0;border-radius:8px;padding:6px 10px;cursor:pointer;font-size:.82rem">Close</button>'
    + '</div></div>'
    + '<div id="cgNameGate" style="padding:20px;display:flex;flex-direction:column;gap:10px;flex:1;justify-content:center;max-width:440px;width:100%;margin:0 auto">'
    + '<h3 style="margin:0;font-size:1.02rem">Set your Group Profile</h3>'
    + '<p style="margin:0;font-size:.8rem;color:#94a3b8">Choose a public display name and optional profile picture (https:// link). Never enter your email address or phone/ID number.</p>'
    + '<label style="font-size:.75rem;color:#cbd5e1">Display Name *</label>'
    + '<input id="cgNameInput" type="text" maxlength="40" autocomplete="off" placeholder="e.g. Ayesha R." style="padding:10px 12px;border-radius:10px;border:1px solid #334155;background:#020617;color:#fff;font-size:.9rem" />'
    + '<label style="font-size:.75rem;color:#cbd5e1">Profile Picture URL (optional, https:// only)</label>'
    + '<input id="cgAvatarInput" type="url" maxlength="500" autocomplete="off" placeholder="https://example.com/avatar.jpg" style="padding:10px 12px;border-radius:10px;border:1px solid #334155;background:#020617;color:#fff;font-size:.86rem" />'
    + '<div id="cgNameErr" style="font-size:.78rem;color:#fda4af;min-height:1em"></div>'
    + '<button id="cgJoinBtn" type="button" class="btn-primary" style="width:100%">Save &amp; Enter Group</button>'
    + '</div>'
    + '<div id="cgRoom" hidden style="display:none;flex-direction:column;flex:1;min-height:0">'
    + '<div id="cgPinned" hidden style="padding:10px 14px;background:rgba(245,158,11,.15);border-bottom:1px solid rgba(245,158,11,.38);font-size:.82rem;color:#fef3c7;white-space:pre-wrap;word-break:break-word"></div>'
    + '<div id="cgNoticeBanner" hidden style="padding:8px 14px;background:rgba(56,189,248,.12);border-bottom:1px solid rgba(56,189,248,.28);font-size:.78rem;color:#bae6fd">Notice-only mode: only the instructor can post or comment right now.</div>'
    + '<div id="cgErr" hidden style="padding:8px 14px;background:rgba(244,63,94,.14);border-bottom:1px solid rgba(244,63,94,.3);font-size:.78rem;color:#fecdd3"></div>'
    + '<form id="cgForm" style="padding:12px 14px;border-bottom:1px solid #1e293b;background:#020617;display:flex;flex-direction:column;gap:8px">'
    + '<textarea id="cgMsgInput" rows="2" maxlength="2000" placeholder="Ask a question or share an update with the group..." style="width:100%;padding:9px 11px;border-radius:10px;border:1px solid #334155;background:#0f172a;color:#fff;font-size:.86rem;resize:none;box-sizing:border-box"></textarea>'
    + '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px">'
    + '<span id="cgCount" style="font-size:.7rem;color:#64748b">0/2000</span>'
    + '<button id="cgSendBtn" type="submit" class="btn-primary">Post</button>'
    + '</div></form>'
    + '<div id="cgList" style="flex:1;overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:12px;background:#0b1220"></div>'
    + '</div></div></div>'
    + '<script>(function(){'
    + 'var CID=' + JSON.stringify(safeCourseId) + ';var IS_ADMIN=' + (isAdmin ? 'true' : 'false') + ';var ALLOW_SWITCH=' + (allowSwitchCourse ? 'true' : 'false') + ';'
    + 'var openBtn=document.getElementById("cgOpenBtn");var modal=document.getElementById("cgModal");var closeBtn=document.getElementById("cgCloseBtn");var profileBtn=document.getElementById("cgProfileBtn");'
    + 'if(!modal)return;if(!openBtn&&!ALLOW_SWITCH)return;'
    + 'var gate=document.getElementById("cgNameGate");var nameInput=document.getElementById("cgNameInput");var avatarInput=document.getElementById("cgAvatarInput");var nameErr=document.getElementById("cgNameErr");var joinBtn=document.getElementById("cgJoinBtn");'
    + 'var room=document.getElementById("cgRoom");var titleEl=document.getElementById("cgTitle");var pinnedEl=document.getElementById("cgPinned");var noticeEl=document.getElementById("cgNoticeBanner");'
    + 'var errEl=document.getElementById("cgErr");var listEl=document.getElementById("cgList");var form=document.getElementById("cgForm");var msgInput=document.getElementById("cgMsgInput");var countEl=document.getElementById("cgCount");var sendBtn=document.getElementById("cgSendBtn");'
    + 'var displayName="";var avatarUrl="";var ws=null;var pollTimer=null;var retryTimer=null;var isOpen=false;var posts=[];var expanded={};var studentsCanChat=true;var isMuted=false;'
    + 'function dec(v){return String(v||"").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,"\\"").replace(/&#39;/g,"\'").replace(/&amp;/g,"&");}'
    + 'function safeAv(v){var s=String(v||"").trim();if(!s||s.length>500)return"";try{var u=new URL(s);if(u.protocol!=="https:"||u.username||u.password)return"";return u.toString();}catch(e){return"";}}'
    + 'function initials(n){var p=String(n||"M").trim().split(/\\s+/).filter(Boolean);if(!p.length)return"M";if(p.length===1)return p[0].slice(0,2).toUpperCase();return(p[0][0]+p[1][0]).toUpperCase();}'
    + 'function mkAvatar(n,url,isT,sm){var sUrl=safeAv(url);var sz=sm?"28px":"36px";if(sUrl){var im=document.createElement("img");im.src=sUrl;im.alt="";im.style.cssText="width:"+sz+";height:"+sz+";border-radius:999px;object-fit:cover;flex-shrink:0;border:1px solid "+(isT?"#2dd4bf":"#475569");im.onerror=function(){var fb=mkAvatar(n,"",isT,sm);if(im.parentNode)im.parentNode.replaceChild(fb,im);};return im;}var d=document.createElement("div");d.textContent=initials(dec(n));d.style.cssText="width:"+sz+";height:"+sz+";border-radius:999px;display:flex;align-items:center;justify-content:center;font-weight:700;flex-shrink:0;font-size:"+(sm?"10px":"12px")+";background:"+(isT?"rgba(20,184,166,.22)":"#1e293b")+";color:"+(isT?"#99f6e4":"#e2e8f0")+";border:1px solid "+(isT?"rgba(45,212,191,.45)":"#334155");return d;}'
    + 'function showErr(t){if(!errEl)return;if(t){errEl.textContent=t;errEl.hidden=false;}else{errEl.textContent="";errEl.hidden=true;}}'
    + 'function validName(v){var s=String(v||"").trim();if(!s)return"Please enter a display name.";if(s.length>40)return"Display name must be 40 characters or fewer.";if(s.indexOf("@")>=0)return"Do not use an email address as your display name.";if(/[<>]/.test(s))return"Display name cannot contain < or >.";if(/^\\+?\\d{6,}$/.test(s.replace(/[\\s-]/g,"")))return"Do not use a phone number or ID as your display name.";if(/[\\u0000-\\u001F\\u007F]/.test(s))return"Unsupported characters in display name.";return"";}'
    + 'function validAvatar(v){var s=String(v||"").trim();if(!s)return"";if(!safeAv(s))return"Profile picture URL must start with https://";return"";}'
    + 'function updateComposer(){var locked=!IS_ADMIN&&(!studentsCanChat||isMuted);if(noticeEl)noticeEl.hidden=studentsCanChat||IS_ADMIN;if(msgInput){msgInput.disabled=locked;msgInput.placeholder=isMuted?"You have been muted by the instructor.":(locked?"Notice-only mode":"Ask a question or share an update...");}if(sendBtn)sendBtn.disabled=locked;}'
    + 'function applySettings(s){if(!s)return;if(s.group_name&&titleEl)titleEl.textContent=dec(s.group_name);studentsCanChat=s.students_can_chat!==false;var p=dec(s.pinned_notice||"").trim();if(pinnedEl){if(p){pinnedEl.textContent="Notice Board: "+p;pinnedEl.hidden=false;}else{pinnedEl.textContent="";pinnedEl.hidden=true;}}updateComposer();}'
    + 'function fmtTime(iso){try{var d=new Date(iso);if(!isFinite(d.getTime()))return"";return d.toLocaleString([],{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"});}catch(e){return"";}}'
    + 'function apiBase(){return"/account/api/course/"+encodeURIComponent(CID)+"/chat";}'
    + 'function postAction(payload){return fetch(apiBase(),{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json","x-requested-with":"nc-course"},body:JSON.stringify(payload||{})}).then(function(r){return r.json().catch(function(){return{};}).then(function(d){return{ok:r.ok,status:r.status,data:d||{}};});});}'
    + 'function renderPosts(){if(!listEl)return;listEl.innerHTML="";if(!posts.length){var emp=document.createElement("div");emp.textContent="No posts yet. Be the first to ask a question or share an update!";emp.style.cssText="text-align:center;color:#94a3b8;font-size:.84rem;margin:auto;padding:24px";listEl.appendChild(emp);return;}var ordered=posts.slice().reverse();var locked=!IS_ADMIN&&(!studentsCanChat||isMuted);ordered.forEach(function(m){var isT=m.sender_role==="teacher";var card=document.createElement("article");card.style.cssText="padding:12px 14px;border-radius:12px;display:flex;flex-direction:column;gap:10px;border:1px solid "+(m.is_notice?"rgba(245,158,11,.45)":(isT?"rgba(20,184,166,.4)":"#1e293b"))+";background:"+(m.is_notice?"rgba(245,158,11,.10)":(isT?"rgba(20,184,166,.08)":"#111827"));'
    + 'var head=document.createElement("div");head.style.cssText="display:flex;align-items:center;gap:10px";head.appendChild(mkAvatar(m.display_name,m.avatar_url,isT,false));var meta=document.createElement("div");meta.style.cssText="min-width:0;flex:1";var row1=document.createElement("div");row1.style.cssText="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:.82rem";var nm=document.createElement("strong");nm.style.color="#f8fafc";nm.textContent=dec(m.display_name||"Member");row1.appendChild(nm);if(isT){var b=document.createElement("span");b.textContent="Instructor";b.style.cssText="padding:1px 6px;border-radius:6px;background:rgba(20,184,166,.22);color:#5eead4;font-size:.66rem;font-weight:700";row1.appendChild(b);}if(m.is_notice){var nb=document.createElement("span");nb.textContent="Notice";nb.style.cssText="padding:1px 6px;border-radius:6px;background:rgba(245,158,11,.22);color:#fcd34d;font-size:.66rem;font-weight:700";row1.appendChild(nb);}var tm=document.createElement("div");tm.textContent=fmtTime(m.created_at);tm.style.cssText="color:#64748b;font-size:.7rem";meta.appendChild(row1);meta.appendChild(tm);head.appendChild(meta);'
    + 'var body=document.createElement("div");body.style.cssText="font-size:.88rem;color:#e2e8f0;white-space:pre-wrap;word-break:break-word;line-height:1.5";body.textContent=dec(m.text||"");'
    + 'var bar=document.createElement("div");bar.style.cssText="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-top:8px;border-top:1px solid #1e293b";'
    + 'var rc=m.reaction_counts||{like:0,love:0};var myR=m.my_reaction||"";'
    + 'var likeBtn=document.createElement("button");likeBtn.type="button";likeBtn.disabled=!IS_ADMIN&&isMuted;likeBtn.textContent="\\ud83d\\udc4d Like ("+(rc.like||0)+")";likeBtn.style.cssText="padding:5px 10px;border-radius:8px;font-size:.75rem;font-weight:600;cursor:pointer;border:1px solid "+(myR==="like"?"#38bdf8":"#334155")+";background:"+(myR==="like"?"rgba(56,189,248,.2)":"#020617")+";color:"+(myR==="like"?"#7dd3fc":"#cbd5e1");'
    + 'likeBtn.onclick=function(){postAction({action:"react",post_id:m.id,reaction:"like"}).then(function(res){if(!res.ok){showErr(res.data.message||"Could not react.");return;}m.reaction_counts=res.data.reaction_counts||m.reaction_counts;m.my_reaction=res.data.my_reaction||"";renderPosts();});};'
    + 'var loveBtn=document.createElement("button");loveBtn.type="button";loveBtn.disabled=!IS_ADMIN&&isMuted;loveBtn.textContent="\\u2764\\ufe0f Love ("+(rc.love||0)+")";loveBtn.style.cssText="padding:5px 10px;border-radius:8px;font-size:.75rem;font-weight:600;cursor:pointer;border:1px solid "+(myR==="love"?"#fb7185":"#334155")+";background:"+(myR==="love"?"rgba(244,63,94,.2)":"#020617")+";color:"+(myR==="love"?"#fda4af":"#cbd5e1");'
    + 'loveBtn.onclick=function(){postAction({action:"react",post_id:m.id,reaction:"love"}).then(function(res){if(!res.ok){showErr(res.data.message||"Could not react.");return;}m.reaction_counts=res.data.reaction_counts||m.reaction_counts;m.my_reaction=res.data.my_reaction||"";renderPosts();});};'
    + 'var comments=Array.isArray(m.comments)?m.comments:[];var cBtn=document.createElement("button");cBtn.type="button";cBtn.textContent=comments.length+" Comment"+(comments.length===1?"":"s");cBtn.style.cssText="margin-left:auto;padding:5px 10px;border-radius:8px;font-size:.75rem;font-weight:600;cursor:pointer;border:1px solid #334155;background:#020617;color:#cbd5e1";cBtn.onclick=function(){expanded[m.id]=!expanded[m.id];renderPosts();};'
    + 'bar.appendChild(likeBtn);bar.appendChild(loveBtn);bar.appendChild(cBtn);card.appendChild(head);card.appendChild(body);card.appendChild(bar);'
    + 'if(expanded[m.id]){var thread=document.createElement("div");thread.style.cssText="display:flex;flex-direction:column;gap:8px;padding-top:6px;border-top:1px solid rgba(30,41,59,.7)";if(!comments.length){var nc=document.createElement("div");nc.textContent="No comments yet.";nc.style.cssText="font-size:.74rem;color:#64748b";thread.appendChild(nc);}else{comments.forEach(function(c){var ct=c.sender_role==="teacher";var crow=document.createElement("div");crow.style.cssText="display:flex;align-items:flex-start;gap:8px;padding-left:8px;border-left:2px solid #334155";crow.appendChild(mkAvatar(c.display_name,c.avatar_url,ct,true));var cb=document.createElement("div");cb.style.cssText="flex:1;min-width:0;background:#020617;border:1px solid #1e293b;border-radius:10px;padding:6px 10px";var ch=document.createElement("div");ch.style.cssText="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:.74rem";var cn=document.createElement("strong");cn.style.color="#f8fafc";cn.textContent=dec(c.display_name||"Member");ch.appendChild(cn);if(ct){var cbdg=document.createElement("span");cbdg.textContent="Instructor";cbdg.style.cssText="padding:0 5px;border-radius:5px;background:rgba(20,184,166,.22);color:#5eead4;font-size:.62rem;font-weight:700";ch.appendChild(cbdg);}var ctm=document.createElement("span");ctm.textContent=fmtTime(c.created_at);ctm.style.cssText="color:#64748b;font-size:.66rem";ch.appendChild(ctm);var ctxt=document.createElement("div");ctxt.textContent=dec(c.text||"");ctxt.style.cssText="font-size:.8rem;color:#e2e8f0;white-space:pre-wrap;word-break:break-word;margin-top:2px";cb.appendChild(ch);cb.appendChild(ctxt);crow.appendChild(cb);thread.appendChild(crow);});}'
    + 'if(!locked){var cform=document.createElement("form");cform.style.cssText="display:flex;gap:6px;margin-top:2px";var cin=document.createElement("input");cin.type="text";cin.maxLength=1000;cin.placeholder="Write a comment...";cin.style.cssText="flex:1;padding:7px 10px;border-radius:8px;border:1px solid #334155;background:#020617;color:#fff;font-size:.8rem";var csb=document.createElement("button");csb.type="submit";csb.textContent="Reply";csb.className="btn-primary";csb.style.cssText="padding:6px 12px;font-size:.78rem";cform.appendChild(cin);cform.appendChild(csb);cform.onsubmit=function(ev){ev.preventDefault();var t=String(cin.value||"").trim();if(!t)return;csb.disabled=true;postAction({action:"add_comment",post_id:m.id,text:t,display_name:displayName,avatar_url:avatarUrl}).then(function(res){csb.disabled=false;if(!res.ok){showErr(res.data.message||"Could not add comment.");return;}if(res.data.comment){m.comments=Array.isArray(m.comments)?m.comments:[];if(!m.comments.some(function(x){return x.id===res.data.comment.id;}))m.comments.push(res.data.comment);}renderPosts();}).catch(function(){csb.disabled=false;});};thread.appendChild(cform);}'
    + 'card.appendChild(thread);}listEl.appendChild(card);});}'
    + 'function upsertPost(m){if(!m||!m.id)return;var found=posts.some(function(x){return x.id===m.id;});if(!found)posts.push(m);if(posts.length>500)posts=posts.slice(-500);renderPosts();}'
    + 'function loadHttp(){return fetch(apiBase(),{method:"GET",credentials:"same-origin",headers:{"accept":"application/json"}}).then(function(r){return r.json().catch(function(){return{};}).then(function(d){return{ok:r.ok,status:r.status,data:d||{}};});}).then(function(res){if(!res.ok){showErr(res.data.message||"Course group is currently unavailable.");return false;}showErr("");if(typeof res.data.is_muted==="boolean")isMuted=res.data.is_muted;if(res.data.my_profile&&!displayName&&res.data.my_profile.display_name){displayName=dec(res.data.my_profile.display_name);avatarUrl=res.data.my_profile.avatar_url||"";}applySettings(res.data.settings);if(Array.isArray(res.data.messages)){posts=res.data.messages;renderPosts();}return true;}).catch(function(){showErr("Could not reach the group service.");return false;});}'
    + 'function startPoll(){if(pollTimer)return;pollTimer=setInterval(function(){if(isOpen&&!document.hidden)loadHttp();},6000);}'
    + 'function stopLive(){if(pollTimer){clearInterval(pollTimer);pollTimer=null;}if(retryTimer){clearTimeout(retryTimer);retryTimer=null;}if(ws){try{ws.close();}catch(e){}ws=null;}}'
    + 'function connectWs(){if(!isOpen)return;try{var proto=location.protocol==="https:"?"wss://":"ws://";var url=proto+location.host+apiBase()+"/ws?display_name="+encodeURIComponent(displayName)+(avatarUrl?"&avatar_url="+encodeURIComponent(avatarUrl):"");ws=new WebSocket(url);ws.onmessage=function(ev){try{var d=JSON.parse(String(ev.data||"{}"));if(d.type==="chat:init"){showErr("");if(typeof d.is_muted==="boolean")isMuted=d.is_muted;applySettings(d.settings);posts=Array.isArray(d.messages)?d.messages:[];renderPosts();}else if(d.type==="chat:message"){upsertPost(d.message);}else if(d.type==="chat:deleted"){posts=posts.filter(function(x){return x.id!==d.message_id;});renderPosts();}else if(d.type==="chat:reaction"&&d.post_id){posts.forEach(function(x){if(x.id===d.post_id){if(d.reaction_counts)x.reaction_counts=d.reaction_counts;if(d.my_reaction!==undefined)x.my_reaction=d.my_reaction;}});renderPosts();}else if(d.type==="chat:comment"&&d.post_id&&d.comment){posts.forEach(function(x){if(x.id===d.post_id){x.comments=Array.isArray(x.comments)?x.comments:[];if(!x.comments.some(function(c){return c.id===d.comment.id;}))x.comments.push(d.comment);}});renderPosts();}else if(d.type==="chat:comment_deleted"&&d.post_id&&d.comment_id){posts.forEach(function(x){if(x.id===d.post_id){x.comments=(Array.isArray(x.comments)?x.comments:[]).filter(function(c){return c.id!==d.comment_id;});}});renderPosts();}else if(d.type==="chat:settings"){applySettings(d.settings);}else if(d.type==="chat:muted"){isMuted=d.is_muted===true;updateComposer();renderPosts();}else if(d.type==="chat:disabled"){showErr(d.message||"Course group is currently turned off by the instructor.");}else if(d.type==="chat:error"&&d.message){showErr(d.message);}}catch(e){}};ws.onerror=function(){startPoll();};ws.onclose=function(){if(!isOpen)return;startPoll();retryTimer=setTimeout(connectWs,4000);};}catch(e){startPoll();}}'
    + 'function enterRoom(){gate.hidden=true;gate.style.display="none";room.hidden=false;room.style.display="flex";if(profileBtn)profileBtn.hidden=false;loadHttp();connectWs();}'
    + 'function openModalFor(cid,title){if(cid){stopLive();CID=cid;posts=[];expanded={};}if(title&&titleEl)titleEl.textContent=title;isOpen=true;modal.hidden=false;modal.style.display="flex";if(IS_ADMIN&&!displayName)displayName="Instructor";if(displayName)enterRoom();else{gate.hidden=false;gate.style.display="flex";room.hidden=true;room.style.display="none";if(profileBtn)profileBtn.hidden=true;nameErr.textContent="";if(nameInput){nameInput.value=displayName;nameInput.focus();}if(avatarInput)avatarInput.value=avatarUrl;}}'
    + 'window.__openCourseGroup=openModalFor;'
    + 'if(openBtn)openBtn.addEventListener("click",function(){openModalFor(CID,"");});'
    + 'if(profileBtn)profileBtn.addEventListener("click",function(){stopLive();gate.hidden=false;gate.style.display="flex";room.hidden=true;room.style.display="none";profileBtn.hidden=true;if(nameInput)nameInput.value=displayName;if(avatarInput)avatarInput.value=avatarUrl;nameErr.textContent="";});'
    + 'closeBtn.addEventListener("click",function(){isOpen=false;stopLive();modal.hidden=true;modal.style.display="none";});'
    + 'joinBtn.addEventListener("click",function(){var err=validName(nameInput.value)||validAvatar(avatarInput?avatarInput.value:"");if(err){nameErr.textContent=err;return;}nameErr.textContent="";displayName=String(nameInput.value).trim();avatarUrl=avatarInput?String(avatarInput.value).trim():"";postAction({action:"update_profile",display_name:displayName,avatar_url:avatarUrl}).finally(function(){enterRoom();});});'
    + 'nameInput.addEventListener("keydown",function(e){if(e.key==="Enter"){e.preventDefault();joinBtn.click();}});'
    + 'if(msgInput&&countEl)msgInput.addEventListener("input",function(){countEl.textContent=String((msgInput.value||"").length)+"/2000";});'
    + 'form.addEventListener("submit",function(e){e.preventDefault();var txt=String(msgInput.value||"").trim();if(!txt)return;sendBtn.disabled=true;showErr("");postAction({action:"send_message",text:txt,display_name:displayName,avatar_url:avatarUrl}).then(function(res){sendBtn.disabled=false;if(!res.ok){showErr(res.data.message||"Could not publish post.");return;}msgInput.value="";if(countEl)countEl.textContent="0/2000";if(res.data.message)upsertPost(res.data.message);}).catch(function(){sendBtn.disabled=false;showErr("Network error while publishing post.");});});'
    + '})();</script>';
}

// Student /account/groups page: lists every enrolled course's community group separately.
function renderGroupsPage(options) {
  const design = options.design;
  const siteType = options.siteType || 'edtech';
  const body = '<section class="hero"><h1>Course Groups</h1>'
    + '<p>Every enrolled course has its own private community group with announcements, posts, reactions, and replies.</p></section>'
    + renderAccountNav(siteType, '/account/groups')
    + '<div class="panel"><div id="grpMsg" class="hint" style="margin-bottom:10px">Loading your course groups...</div>'
    + '<div id="grpGrid" class="ed-grid"></div></div>'
    + renderCourseGroupChatModal('', 'Course Group', Boolean(options.userInfo && options.userInfo.isOwner), { allowSwitchCourse: true })
    + '<script>(function(){'
    + 'var msg=document.getElementById("grpMsg"),grid=document.getElementById("grpGrid");'
    + 'function esc(v){return String(v===null||v===undefined?"":v).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");}'
    + 'fetch("/account/api/groups",{credentials:"same-origin",headers:{"x-requested-with":"nc-groups"}})'
    + '.then(function(r){return r.json().catch(function(){return{};}).then(function(d){return{ok:r.ok,data:d||{}};});})'
    + '.then(function(res){if(!res.ok||!res.data||!res.data.ok){msg.textContent="";grid.className="";grid.innerHTML="<div class=\\"empty\\">Could not load course groups right now.</div>";return;}'
    + 'var list=Array.isArray(res.data.groups)?res.data.groups:[];'
    + 'if(!list.length){msg.textContent="";grid.className="";grid.innerHTML="<div class=\\"empty\\">You do not have any enrolled courses with groups yet.</div>";return;}'
    + 'msg.textContent=list.length+" course group"+(list.length===1?"":"s");'
    + 'grid.className="ed-grid";'
    + 'grid.innerHTML=list.map(function(g,idx){var active=g.enabled===true;'
    + 'var badge=active?(g.students_can_chat!==false?"<span class=\\"pill pill-ok\\">Active</span>":"<span class=\\"pill pill-info\\">Notice-Only</span>"):"<span class=\\"pill pill-muted\\">Off</span>";'
    + 'var notice=g.pinned_notice?"<div style=\\"margin-top:6px;padding:6px 8px;border-radius:8px;background:rgba(245,158,11,.12);border:1px solid rgba(245,158,11,.28);color:#fde68a;font-size:.76rem\\">Notice: "+esc(g.pinned_notice)+"</div>":"";'
    + 'var btn=(active||g.admin)?"<button type=\\"button\\" class=\\"btn-primary\\" data-open-grp=\\""+idx+"\\">Open Group</button>":"<span class=\\"hint\\">Turned off by instructor</span>";'
    + 'return "<article class=\\"ed-card\\"><h3>"+esc(g.group_name||g.course_title)+"</h3>"'
    + '+"<p class=\\"hint\\" style=\\"margin:0\\">Course: "+esc(g.course_title||g.course_id)+"</p>"'
    + '+"<div class=\\"pill-row\\">"+badge+"<span class=\\"pill num\\">"+esc(String(g.post_count||0))+" post"+((g.post_count||0)===1?"":"s")+"</span></div>"'
    + '+notice'
    + '+"<div class=\\"ed-card-foot\\" style=\\"margin-top:10px\\">"+btn+" <a class=\\"btn-ghost\\" href=\\"/account/course/"+encodeURIComponent(g.course_id)+"\\">Open Course</a></div></article>";}).join("");'
    + 'grid.querySelectorAll("[data-open-grp]").forEach(function(b){b.addEventListener("click",function(){var g=list[Number(b.getAttribute("data-open-grp"))];if(g&&window.__openCourseGroup)window.__openCourseGroup(g.course_id,g.group_name||g.course_title);});});})'
    + '.catch(function(){msg.textContent="";grid.className="";grid.innerHTML="<div class=\\"empty\\">Could not load course groups right now.</div>";});'
    + '})();</script>';
  return renderLayout({
    title: withSiteTitle('Course Groups', design, options.hostname || ''),
    hostname: options.hostname || '',
    origin: options.origin || '',
    design: design,
    loginHref: options.loginHref,
    activeUser: true,
    userInfo: options.userInfo,
    siteType: siteType,
    noindex: true,
    body: body,
  });
}
// Inline browser JS for the course page: 1-time Telegram claim + admin connect forms.
// Every call goes through this Worker's /admin/api/* or /account/api/* proxy, so the
// WORKER_API_KEY and the session JWT never reach the browser script.
function buildCourseScript(course, progressMap) {
  const courseId = course && course.course_id ? course.course_id : '';
  const safeId = String(courseId).replace(/[^a-z0-9_-]/gi, '');
  const progressJson = JSON.stringify(progressMap && typeof progressMap === 'object' ? progressMap : {}).replace(/</g, '\\u003c');
  const curriculumJson = JSON.stringify({
    class_name: (course && course.class_name) || '',
    subject: (course && course.subject) || '',
    subjects: Array.isArray(course && course.subjects) ? course.subjects : [],
    display: (course && course.display) || { lessons_per_page: 10, subjects_per_page: 10 },
  }).replace(/</g, '\\u003c');
  return '<script>(function(){'
    + 'var COURSE_ID = ' + JSON.stringify(safeId) + ';'
    + 'var PROGRESS_MAP = ' + progressJson + ';'
    + 'var CURRICULUM = ' + curriculumJson + ';'
    + 'function say(id, text){var el=document.getElementById(id);if(el)el.textContent=text;}'
    + 'function postJson(path, payload, keepalive){return fetch(path,{method:"POST",keepalive:Boolean(keepalive),headers:{"content-type":"application/json","x-requested-with":"nc-course"},credentials:"same-origin",body:JSON.stringify(payload||{})}).then(function(res){return res.json().catch(function(){return {};}).then(function(data){return {ok:res.ok,data:data||{}};});});}'
    + 'function paintProgress(lessonId, p){if(!lessonId||!p)return;PROGRESS_MAP[lessonId]=p;var wrap=document.querySelector("[data-progress-for=\\""+lessonId+"\\"]");if(!wrap)return;var pct=Math.min(100,Math.max(0,Number(p.percent)||0));var fill=wrap.querySelector("[data-progress-fill]");var txt=wrap.querySelector("[data-progress-text]");var done=wrap.querySelector("[data-progress-done]");if(fill)fill.style.width=pct+"%";if(txt)txt.textContent=pct+"% watched";if(done)done.hidden=p.completed!==true;}'
    + 'function sendProgress(lessonId, watchedSec, durationSec, posSec, ended, keepalive){if(!lessonId)return;postJson("/account/api/course/"+encodeURIComponent(COURSE_ID)+"/progress",{lesson_id:lessonId,watched_seconds:Math.floor(watchedSec||0),duration_seconds:Math.floor(durationSec||0),position_seconds:Math.floor(posSec||0),ended:ended===true},keepalive).then(function(r){if(r.ok&&r.data&&r.data.progress)paintProgress(lessonId,r.data.progress);}).catch(function(){});}'
    + 'document.querySelectorAll("video[data-video-lesson]").forEach(function(vid){var lid=vid.getAttribute("data-video-lesson")||"";if(!lid)return;var lastSent=0;var bestWatched=Number((PROGRESS_MAP[lid]||{}).watched_seconds)||0;var durFallback=Number(vid.getAttribute("data-duration-secs"))||0;function ping(force,ended){var now=Date.now();if(!force&&now-lastSent<20000)return;var dur=(isFinite(vid.duration)&&vid.duration>0)?vid.duration:durFallback;var cur=Math.max(0,vid.currentTime||0);if(cur>bestWatched)bestWatched=Math.min(bestWatched+35,cur);lastSent=now;sendProgress(lid,bestWatched,dur,cur,ended,ended);}vid.addEventListener("timeupdate",function(){if(!vid.paused)ping(false,false);});vid.addEventListener("pause",function(){ping(true,false);});vid.addEventListener("ended",function(){var dur=(isFinite(vid.duration)&&vid.duration>0)?vid.duration:durFallback;if(dur>0)bestWatched=dur;ping(true,true);});});'
    + 'var streamFrames=document.querySelectorAll("iframe[data-stream-lesson]");'
    + 'if(streamFrames.length){var activeStreamId=streamFrames[0].getAttribute("data-stream-lesson")||"";var streamDur=Number(streamFrames[0].getAttribute("data-duration-secs"))||0;var streamWatched=Number((PROGRESS_MAP[activeStreamId]||{}).watched_seconds)||0;streamFrames.forEach(function(fr){fr.addEventListener("mouseenter",function(){activeStreamId=fr.getAttribute("data-stream-lesson")||activeStreamId;streamDur=Number(fr.getAttribute("data-duration-secs"))||0;streamWatched=Number((PROGRESS_MAP[activeStreamId]||{}).watched_seconds)||0;});});setInterval(function(){if(document.hidden||!activeStreamId)return;streamWatched+=25;sendProgress(activeStreamId,streamWatched,streamDur,streamWatched,false,false);},25000);}'
    + 'var activeLiveId="";var liveBeatTimer=null;'
    + 'function pingLive(liveId,evt,keepalive){if(!liveId)return;postJson("/account/api/course/"+encodeURIComponent(COURSE_ID)+"/live-attendance",{live_class_id:liveId,event:evt},keepalive).catch(function(){});}'
    + 'function parseScheduleTs(raw){var s=String(raw||"").trim();if(!s)return NaN;var norm=/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2})?$/.test(s)?s:s.replace(" ","T");var t=Date.parse(norm);return isFinite(t)?t:NaN;}'
    + 'function fmtLocalTime(raw){var ts=parseScheduleTs(raw);if(!isFinite(ts))return String(raw||"");try{return new Date(ts).toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"});}catch(e){return String(raw||"");}}'
    + 'document.querySelectorAll("[data-live-local-time]").forEach(function(el){var raw=el.getAttribute("data-live-local-time")||"";if(raw)el.textContent=fmtLocalTime(raw);});'
    + 'function fmtCountdown(ms){var sec=Math.max(0,Math.floor(ms/1000));var d=Math.floor(sec/86400);var h=Math.floor((sec%86400)/3600);var m=Math.floor((sec%3600)/60);var s=sec%60;var p=[];if(d>0)p.push(d+"d");p.push((h<10&&d>0?"0":"")+h+"h");p.push((m<10?"0":"")+m+"m");p.push((s<10?"0":"")+s+"s");return p.join(" ");}'
    + 'function updateLiveCountdowns(){var cards=document.querySelectorAll("[data-live-card]");var now=Date.now();cards.forEach(function(card){var raw=card.getAttribute("data-schedule")||"";var ts=parseScheduleTs(raw);var cd=card.querySelector("[data-live-countdown]");var wt=card.querySelector("[data-live-wait]");var jb=card.querySelector("[data-join-live-btn]");if(!isFinite(ts)){if(cd)cd.hidden=true;if(wt)wt.hidden=true;return;}var diff=ts-now;if(diff>0){if(cd){cd.hidden=false;cd.textContent="Starts in "+fmtCountdown(diff);}if(wt)wt.hidden=false;if(jb)jb.hidden=true;}else{if(cd){cd.hidden=false;cd.textContent="Live now";}if(wt)wt.hidden=true;if(jb)jb.hidden=false;}});}'
    + 'updateLiveCountdowns();setInterval(updateLiveCountdowns,1000);'
    + 'var joinBtns=document.querySelectorAll("[data-join-live-btn]");'
    + 'joinBtns.forEach(function(btn){btn.addEventListener("click",function(){var lid=btn.getAttribute("data-live-id")||"live-1";activeLiveId=lid;pingLive(lid,"join",true);if(!liveBeatTimer){liveBeatTimer=setInterval(function(){if(!document.hidden&&activeLiveId)pingLive(activeLiveId,"heartbeat",false);},45000);}btn.textContent="Opening live class...";btn.disabled=true;var qs=lid?"?live_id="+encodeURIComponent(lid):"";window.location.href="/account/api/course/"+encodeURIComponent(COURSE_ID)+"/live-join"+qs;});});'
    + 'window.addEventListener("pagehide",function(){if(activeLiveId)pingLive(activeLiveId,"leave",true);});'
    + 'var tg=document.getElementById("tgBtn");'
    + 'if(tg){tg.addEventListener("click",function(){tg.disabled=true;say("tgMsg","Generating your personal one-time link...");'
    + 'postJson("/account/api/course/"+encodeURIComponent(COURSE_ID)+"/telegram",{}).then(function(r){'
    + 'tg.disabled=false;var link=r.ok&&r.data&&typeof r.data.invite_link==="string"?r.data.invite_link:"";'
    + 'if(link&&link.indexOf("https://")===0){var m=el("tgMsg");if(m){m.innerHTML="Single-use personal link — do not share: <a class=\\"btn-ghost\\" style=\\"margin-left:6px\\" href=\\""+esc2(link)+"\\" target=\\"_blank\\" rel=\\"noopener noreferrer\\">Open Telegram Invite</a>";}}'
    + 'else{say("tgMsg",(r.data&&r.data.message)||"Invite unavailable right now.");}}).catch(function(){tg.disabled=false;say("tgMsg","Could not reach the server. Please try again.");});});}'
    + 'var form=document.querySelector("[data-course-form]");'
    + 'if(form){form.addEventListener("submit",function(event){event.preventDefault();'
    + 'var payload={course_id:COURSE_ID,'
    + 'video_uid:form.video_uid.value,video_url:form.video_url.value,thumb_url:form.thumb_url.value,'
    + 'video_serial:form.video_serial.value,'
    + 'live_class:{title:form.live_title.value,schedule_at:form.live_schedule_at.value,join_url:form.live_join_url.value},'
    + 'exam:{available_window_hours:form.exam_window.value,duration_mins:form.exam_duration.value,grace_mins:form.exam_grace.value},'
    + 'telegram:{invite_link:form.telegram_invite.value}};'
    + 'say("courseMsg","Saving...");'
    + 'postJson("/admin/api/courses/"+encodeURIComponent(COURSE_ID),payload).then(function(r){'
    + 'say("courseMsg",r.ok?"Saved!":"Failed: "+(r.data.message||"unknown"));'
    + 'if(r.ok)setTimeout(function(){location.reload();},700);});});}'
    + 'var upload=document.querySelector("[data-exam-upload]");'
    + 'if(upload){upload.addEventListener("submit",function(event){event.preventDefault();'
    + 'var file=upload.file.files[0];if(!file){say("examMsg","Choose a PDF first.");return;}'
    + 'var body=new FormData();body.append("file",file);say("examMsg","Uploading...");'
    + 'fetch("/admin/api/upload",{method:"POST",headers:{"x-requested-with":"nc-course"},credentials:"same-origin",body:body})'
    + '.then(function(res){return res.json().catch(function(){return {};}).then(function(data){return {ok:res.ok,data:data||{}};});})'
    + '.then(function(r){if(!r.ok){say("examMsg",r.data.message||"Upload failed.");return null;}'
    + 'return postJson("/admin/api/courses/"+encodeURIComponent(COURSE_ID),{course_id:COURSE_ID,exam:{pdf_url:r.data.url,pdf_key:r.data.key}});})'
    + '.then(function(saved){if(!saved)return;say("examMsg",saved.ok?"Exam PDF saved!":"Save failed: "+(saved.data.message||"unknown"));'
    + 'if(saved.ok)setTimeout(function(){location.reload();},700);});});}'
    + 'function esc2(v){return String(v===null||v===undefined?"":v).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");}'
    + 'function el(id){return document.getElementById(id);}'
    + 'var dragState=null;'
    + 'function lessonHtml(subject,sIdx,lesson,lIdx){'
    + 'return "<div class=\\"cur-lesson\\" draggable=\\"true\\" data-lesson=\\""+sIdx+"-"+lIdx+"\\">"'
    + '+ "<div class=\\"row\\"><input data-f=\\"title\\" data-s=\\""+sIdx+"\\" data-l=\\""+lIdx+"\\" value=\\""+esc2(lesson.title)+"\\" placeholder=\\"Lesson title\\" />"'
    + '+ "<select data-f=\\"type\\" data-s=\\""+sIdx+"\\" data-l=\\""+lIdx+"\\"><option value=\\"video\\""+(lesson.type==="live"?"":" selected")+">Video</option><option value=\\"live\\""+(lesson.type==="live"?" selected":"")+">Live</option></select>"'
    + '+ "<input data-f=\\"duration_mins\\" data-s=\\""+sIdx+"\\" data-l=\\""+lIdx+"\\" type=\\"number\\" min=\\"0\\" value=\\""+(Number(lesson.duration_mins)||0)+"\\" style=\\"max-width:90px\\" />"'
    + '+ "<button class=\\"btn-ghost\\" type=\\"button\\" data-act=\\"remove-lesson\\" data-s=\\""+sIdx+"\\" data-l=\\""+lIdx+"\\">Remove</button></div>"'
    + '+ "<div class=\\"row\\" style=\\"margin-top:6px\\"><input data-f=\\"video_uid\\" data-s=\\""+sIdx+"\\" data-l=\\""+lIdx+"\\" value=\\""+esc2(lesson.video_uid)+"\\" placeholder=\\"Stream video UID\\" />"'
    + '+ "<input data-f=\\"video_url\\" data-s=\\""+sIdx+"\\" data-l=\\""+lIdx+"\\" value=\\""+esc2(lesson.video_url)+"\\" placeholder=\\"Video URL (R2)\\" /></div>"'
    + '+ "<div class=\\"row\\" style=\\"margin-top:6px\\"><input data-f=\\"thumb_url\\" data-s=\\""+sIdx+"\\" data-l=\\""+lIdx+"\\" value=\\""+esc2(lesson.thumb_url)+"\\" placeholder=\\"Thumbnail URL (R2)\\" />"'
    + '+ "<input data-f=\\"notes_url\\" data-s=\\""+sIdx+"\\" data-l=\\""+lIdx+"\\" value=\\""+esc2(lesson.notes_url)+"\\" placeholder=\\"Notes / PDF URL (R2)\\" /></div>"'
    + '+ "<div class=\\"row\\" style=\\"margin-top:6px\\"><input data-f=\\"live_join_url\\" data-s=\\""+sIdx+"\\" data-l=\\""+lIdx+"\\" value=\\""+esc2(lesson.live?lesson.live.join_url:"")+"\\" placeholder=\\"Live join URL (RealtimeKit)\\" />"'
    + '+ "<input data-f=\\"live_schedule_at\\" data-s=\\""+sIdx+"\\" data-l=\\""+lIdx+"\\" value=\\""+esc2(lesson.live?lesson.live.schedule_at:"")+"\\" placeholder=\\"Live schedule\\" /></div>"'
    + '+ "<div class=\\"row\\" style=\\"margin-top:6px\\"><input type=\\"file\\" accept=\\"image/*\\" data-upload=\\"thumb\\" data-s=\\""+sIdx+"\\" data-l=\\""+lIdx+"\\" />"'
    + '+ "<input type=\\"file\\" accept=\\"application/pdf\\" data-upload=\\"notes\\" data-s=\\""+sIdx+"\\" data-l=\\""+lIdx+"\\" />"'
    + '+ "<button class=\\"btn-ghost\\" type=\\"button\\" data-act=\\"stream\\" data-s=\\""+sIdx+"\\" data-l=\\""+lIdx+"\\">Stream upload</button>"'
    + '+ "<button class=\\"btn-ghost\\" type=\\"button\\" data-act=\\"live\\" data-s=\\""+sIdx+"\\" data-l=\\""+lIdx+"\\">Create live room</button>"'
    + '+ "<span class=\\"hint\\" data-msg=\\""+sIdx+"-"+lIdx+"\\"></span></div></div>";'
    + '}'
    + 'function subjectHtml(subject,sIdx){'
    + 'return "<div class=\\"cur-item\\" draggable=\\"true\\" data-subject=\\""+sIdx+"\\"><div class=\\"row\\"><input data-sf=\\"name\\" data-s=\\""+sIdx+"\\" value=\\""+esc2(subject.name)+"\\" placeholder=\\"Subject name\\" />"'
    + '+ "<span class=\\"pill\\">#"+Number(sIdx+1)+"</span>"'
    + '+ "<button class=\\"btn-ghost\\" type=\\"button\\" data-act=\\"add-lesson\\" data-s=\\""+sIdx+"\\">Add lesson</button>"'
    + '+ "<button class=\\"btn-ghost\\" type=\\"button\\" data-act=\\"remove-subject\\" data-s=\\""+sIdx+"\\">Remove</button></div>"'
    + '+ ((subject.lessons||[]).map(function(lesson,lIdx){return lessonHtml(subject,sIdx,lesson,lIdx);}).join(""))+"</div>";'
    + '}'
    + 'function renderCurriculumEditor(){var host=el("curriculumList");if(!host)return;host.innerHTML=(CURRICULUM.subjects||[]).map(subjectHtml).join("")||"<p class=\\"hint\\">No subjects yet. Add one to start the serial curriculum.</p>";bindEditor();}'
    + 'function bindDrag(){'
    + 'var subs=document.querySelectorAll("#curriculumList [data-subject]");'
    + 'for(var i=0;i<subs.length;i++){subs[i].addEventListener("dragstart",function(e){dragState={kind:"subject",s:Number(e.currentTarget.getAttribute("data-subject"))};e.dataTransfer.effectAllowed="move";});'
    + 'subs[i].addEventListener("dragover",function(e){e.preventDefault();});'
    + 'subs[i].addEventListener("drop",function(e){e.preventDefault();if(!dragState||dragState.kind!=="subject")return;var target=Number(e.currentTarget.getAttribute("data-subject"));var moved=CURRICULUM.subjects.splice(dragState.s,1)[0];CURRICULUM.subjects.splice(target,0,moved);dragState=null;saveOrder("subjects");renderCurriculumEditor();});}'
    + 'var lessons=document.querySelectorAll("#curriculumList [data-lesson]");'
    + 'for(var j=0;j<lessons.length;j++){lessons[j].addEventListener("dragstart",function(e){var parts=e.currentTarget.getAttribute("data-lesson").split("-");dragState={kind:"lesson",s:Number(parts[0]),l:Number(parts[1])};e.dataTransfer.effectAllowed="move";e.stopPropagation();});'
    + 'lessons[j].addEventListener("dragover",function(e){e.preventDefault();});'
    + 'lessons[j].addEventListener("drop",function(e){e.preventDefault();e.stopPropagation();if(!dragState||dragState.kind!=="lesson")return;var parts=e.currentTarget.getAttribute("data-lesson").split("-");var targetS=Number(parts[0]);var targetL=Number(parts[1]);if(targetS!==dragState.s)return;var list=CURRICULUM.subjects[targetS].lessons;var moved=list.splice(dragState.l,1)[0];list.splice(targetL,0,moved);var subjectId=CURRICULUM.subjects[targetS].id;dragState=null;saveOrder("lessons",subjectId);renderCurriculumEditor();});}'
    + '}'
    + 'function bindEditor(){'
    + 'var inputs=document.querySelectorAll("#curriculumList [data-f]");'
    + 'for(var i=0;i<inputs.length;i++){inputs[i].addEventListener("input",function(e){var t=e.target;var s=Number(t.getAttribute("data-s"));var l=Number(t.getAttribute("data-l"));var f=t.getAttribute("data-f");var lesson=CURRICULUM.subjects[s].lessons[l];if(f==="live_join_url"){lesson.live=lesson.live||{};lesson.live.join_url=t.value;}else if(f==="live_schedule_at"){lesson.live=lesson.live||{};lesson.live.schedule_at=t.value;}else if(f==="duration_mins"){lesson.duration_mins=Number(t.value)||0;}else{lesson[f]=t.value;}});}'
    + 'var names=document.querySelectorAll("#curriculumList [data-sf]");'
    + 'for(var j=0;j<names.length;j++){names[j].addEventListener("input",function(e){CURRICULUM.subjects[Number(e.target.getAttribute("data-s"))].name=e.target.value;});}'
    + 'var acts=document.querySelectorAll("#curriculumList [data-act]");'
    + 'for(var k=0;k<acts.length;k++){acts[k].addEventListener("click",function(e){handleAct(e.currentTarget);});}'
    + 'var ups=document.querySelectorAll("#curriculumList [data-upload]");'
    + 'for(var m=0;m<ups.length;m++){ups[m].addEventListener("change",function(e){uploadAsset(e.target);});}'
    + 'bindDrag();'
    + '}'
    + 'function handleAct(button){var act=button.getAttribute("data-act");var s=Number(button.getAttribute("data-s"));var l=Number(button.getAttribute("data-l"));'
    + 'if(act==="add-lesson"){CURRICULUM.subjects[s].lessons=CURRICULUM.subjects[s].lessons||[];CURRICULUM.subjects[s].lessons.push({id:"lesson-"+(Date.now().toString(36)),title:"New lesson",type:"video",serial:CURRICULUM.subjects[s].lessons.length+1});renderCurriculumEditor();}'
    + 'else if(act==="remove-lesson"){CURRICULUM.subjects[s].lessons.splice(l,1);renderCurriculumEditor();}'
    + 'else if(act==="remove-subject"){if(window.confirm("Remove this subject?")){CURRICULUM.subjects.splice(s,1);renderCurriculumEditor();}}'
    + 'else if(act==="stream"){streamUpload(s,l);}'
    + 'else if(act==="live"){createLiveRoom(s,l);}'
    + '}'
    + 'function msg(s,l,text){var node=document.querySelector("[data-msg=\\""+s+"-"+l+"\\"]");if(node)node.textContent=text;}'
    + 'function streamUpload(s,l){msg(s,l,"Creating Stream upload...");postJson("/admin/api/stream/direct-upload",{course_id:COURSE_ID,name:CURRICULUM.subjects[s].lessons[l].title}).then(function(r){if(!r.ok){msg(s,l,r.data.message||"Upload unavailable.");return;}if(!r.data.configured){msg(s,l,r.data.message||"Adaptive Streaming is currently unavailable. Please use Direct Upload or try again later.");return;}if(!r.data.upload_url){msg(s,l,"No upload URL returned.");return;}var input=document.createElement("input");input.type="file";input.accept="video/*";input.onchange=function(){var file=input.files[0];if(!file)return;msg(s,l,"Uploading video...");fetch(r.data.upload_url,{method:"POST",body:file}).then(function(){CURRICULUM.subjects[s].lessons[l].video_uid=r.data.uid;CURRICULUM.subjects[s].lessons[l].video_signed=r.data.signed_playback===true;renderCurriculumEditor();msg(s,l,"Video uploaded. Save curriculum.");}).catch(function(){msg(s,l,"Video upload failed.");});};input.click();});}'
    + 'function createLiveRoom(s,l){msg(s,l,"Creating live room...");postJson("/admin/api/live/room",{course_id:COURSE_ID,title:CURRICULUM.subjects[s].lessons[l].title,duration_mins:CURRICULUM.subjects[s].lessons[l].duration_mins||60,defer_billing:true,billing_mode:"actual"}).then(function(r){if(!r.ok){msg(s,l,r.data.message||"Live room unavailable.");return;}if(!r.data.configured){msg(s,l,r.data.message||"Add RealtimeKit env vars.");return;}var lesson=CURRICULUM.subjects[s].lessons[l];lesson.type="live";lesson.live=lesson.live||{};lesson.live.join_url=r.data.join_url||"";lesson.live.room_id=r.data.meeting_id||"";renderCurriculumEditor();msg(s,l,"Live room ready. Save curriculum.");});}'
    + 'function uploadAsset(input){var s=Number(input.getAttribute("data-s"));var l=Number(input.getAttribute("data-l"));var kind=input.getAttribute("data-upload");var file=input.files[0];if(!file)return;msg(s,l,"Uploading "+kind+"...");var lesson=CURRICULUM.subjects[s].lessons[l];var body=new FormData();if(kind==="notes"){body.append("notes",file);body.append("course_id",COURSE_ID);body.append("lesson_id",lesson.id||"");fetch("/admin/api/edtech/media-upload",{method:"POST",headers:{"x-requested-with":"nc-course"},credentials:"same-origin",body:body}).then(function(res){return res.json().catch(function(){return {};}).then(function(data){return {ok:res.ok,data:data||{}};});}).then(function(r){if(!r.ok){msg(s,l,r.data.message||"Upload failed.");return;}lesson.notes_key=r.data.notes_key||r.data.notes_r2_key||"";lesson.notes_name=r.data.notes_name||file.name||"notes.pdf";lesson.notes_url="";renderCurriculumEditor();msg(s,l,"Private PDF/notes uploaded. Save curriculum.");});return;}body.append("file",file);body.append("course_id",COURSE_ID);body.append("kind",kind);fetch("/admin/api/upload",{method:"POST",headers:{"x-requested-with":"nc-course"},credentials:"same-origin",body:body}).then(function(res){return res.json().catch(function(){return {};}).then(function(data){return {ok:res.ok,data:data||{}};});}).then(function(r){if(!r.ok){msg(s,l,r.data.message||"Upload failed.");return;}lesson.thumb_url=r.data.url;renderCurriculumEditor();msg(s,l,"Uploaded. Save curriculum.");});}'
    + 'function saveOrder(kind,subjectId){var payload=kind==="subjects"?{subjects:CURRICULUM.subjects.map(function(s){return s.id;})}:{subject_id:subjectId,lessons:(CURRICULUM.subjects.filter(function(s){return s.id===subjectId;})[0].lessons||[]).map(function(l){return l.id;})};postJson("/admin/api/courses/"+encodeURIComponent(COURSE_ID)+"/reorder",payload).then(function(r){say("curriculumMsg",r.ok?"Order saved.":(r.data.message||"Order save failed."));});}'
    + 'function saveCurriculum(){var payload={course_id:COURSE_ID,class_name:el("curClass").value,subject:el("curSubject").value,subjects:CURRICULUM.subjects,display:{lessons_per_page:el("curLessonsPerPage").value,subjects_per_page:el("curSubjectsPerPage").value}};say("curriculumMsg","Saving...");postJson("/admin/api/courses/"+encodeURIComponent(COURSE_ID),payload).then(function(r){say("curriculumMsg",r.ok?"Saved!":(r.data.message||"Save failed."));if(r.ok)setTimeout(function(){location.reload();},700);});}'
    + 'if(el("curriculumList")){el("addSubject").addEventListener("click",function(){CURRICULUM.subjects=CURRICULUM.subjects||[];CURRICULUM.subjects.push({id:"subject-"+(Date.now().toString(36)),name:"New subject",serial:CURRICULUM.subjects.length+1,lessons:[]});renderCurriculumEditor();});el("saveCurriculum").addEventListener("click",saveCurriculum);renderCurriculumEditor();}'
    + 'function renderQuota(q){if(!q)return;if(el("videoBar"))el("videoBar").style.width=q.video_percent+"%";if(el("liveBar"))el("liveBar").style.width=q.live_percent+"%";if(el("r2Bar"))el("r2Bar").style.width=(q.r2_percent||0)+"%";if(el("videoText"))el("videoText").textContent=q.video_left+" of "+q.video_total+" minutes left"+(q.video_exhausted?" — Top-Up required":"");if(el("liveText"))el("liveText").textContent=q.live_left+" of "+q.live_total+" minutes left"+(q.live_exhausted?" — Top-Up required":"");if(el("r2Text"))el("r2Text").textContent="Used: "+(Number(q.r2_gb_used||0)).toFixed(2)+" GB / "+(Number(q.r2_gb_total||0)).toFixed(2)+" GB"+(q.r2_exhausted?" — Upgrade required":"");var host=el("topupButtons");if(!host)return;host.innerHTML="";var groups=[["video",q.packages.video],["live",q.packages.live]];for(var g=0;g<groups.length;g++){for(var i=0;i<groups[g][1].length;i++){var pack=groups[g][1][i];var button=document.createElement("button");button.type="button";button.className="btn-ghost";button.textContent=pack.name+" — "+pack.price;button.setAttribute("data-topup-kind",groups[g][0]);button.setAttribute("data-topup-id",pack.id);button.addEventListener("click",function(e){topup(e.currentTarget.getAttribute("data-topup-kind"),e.currentTarget.getAttribute("data-topup-id"));});host.appendChild(button);}}}'
    + 'function refreshQuota(){fetch("/admin/api/edtech/quota",{headers:{"x-requested-with":"nc-course"},credentials:"same-origin"}).then(function(res){return res.json().catch(function(){return {};}).then(function(data){return {ok:res.ok,data:data||{}};});}).then(function(r){if(!r.ok||!r.data.ok){say("quotaMsg",r.data.message||"Quota unavailable.");return;}renderQuota(r.data.quota);});}'
    + 'function topup(kind,packageId){say("quotaMsg","Creating top-up invoice...");postJson("/admin/api/edtech/topup",{kind:kind,package_id:packageId}).then(function(r){if(r.ok&&r.data.pay_url){var base=r.data.billing_base||"";window.open(base+r.data.pay_url,"_blank","noopener");say("quotaMsg","Top-up invoice "+r.data.invoice_no+" created.");}else{say("quotaMsg",r.data.message||"Top-up unavailable.");}});}'
    + 'if(el("quotaPanel")){refreshQuota();}'
    + '})();</script>';



}
`;

const RUNTIME_SOURCE_MAIN_A = String.raw`
export default {
  async fetch(request, env, ctx) {
    const response = await handleSiteRequest(request, env, ctx);
    return withAgentWidget(response, request, env);
  },
};

async function verifySiteOwner(env, sessionToken) {
  if (!sessionToken) return false;
  const middleBase = getMiddleBase(env);
  if (!middleBase || !env || !env.BRAND_UNIQUE_CODE) return false;
  let bearer = String(sessionToken);
  try { bearer = decodeURIComponent(bearer); } catch (e) { /* keep raw */ }
  try {
    const res = await fetch(middleBase + '/api/nc/v1/admin/session', {
      method: 'GET',
      headers: {
        authorization: 'Bearer ' + bearer,
        'x-brand-code': String(env.BRAND_UNIQUE_CODE || ''),
        'x-worker-key': String(env.WORKER_API_KEY || ''),
        accept: 'application/json',
      },
    });
    if (!res || !res.ok) return false;
    const data = await res.json().catch(() => null);
    return Boolean(data && data.ok === true && data.owner === true);
  } catch (e) {
    return false;
  }
}

async function handleSiteRequest(request, env, ctx) {
  const url = new URL(request.url);
  const publicOrigin = resolvePublicOrigin(request, url);
  const publicHost = (() => { try { return new URL(publicOrigin).hostname; } catch (e) { return url.hostname; } })();
  const design = getThemeDesign(env);
  const loginHref = getLoginLink(env, url, publicOrigin);
  const sessionToken = readCookie(request, SESSION_COOKIE);
  const sessionInfo = decodeSessionInfo(sessionToken);

  // Same-origin AI widget proxy (the browser never talks to the AI worker directly).
  if (request.method === 'POST' && (url.pathname === '/__sa_ai/message' || url.pathname === '/__sa_ai/voice')) {
    return handleAgentProxy(request, env, url);
  }

  // Same-origin storefront views counter proxy (forwards viewer headers for bot/prefetch filtering).
  if (request.method === 'POST' && url.pathname === '/__sa_views') {
    const body = await request.json().catch(() => ({}));
    const slug = String((body && body.slug) || '').trim().toLowerCase();
    if (!slug) return jsonResponse({ ok: false, message: 'slug required' }, 400);
    const middleBase = getMiddleBase(env);
    if (!middleBase || !env.BRAND_UNIQUE_CODE || !env.WORKER_API_KEY) {
      return jsonResponse({ ok: false, counted: false }, 200);
    }
    const res = await fetch(middleBase + '/api/nc/v1/views', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-brand-code': env.BRAND_UNIQUE_CODE,
        'x-worker-key': env.WORKER_API_KEY,
        'x-sa-viewer-ip': request.headers.get('cf-connecting-ip') || '',
        'x-sa-viewer-ua': request.headers.get('user-agent') || '',
        'x-sa-purpose': request.headers.get('sec-purpose') || request.headers.get('purpose') || request.headers.get('x-moz') || '',
      },
      body: JSON.stringify({ slug: slug }),
    }).catch(() => null);
    if (!res) return jsonResponse({ ok: false, counted: false }, 200);
    const data = await res.json().catch(() => ({}));
    return jsonResponse(data, res.status);
  }

  // Same-origin Verified Reviews proxy (public GET, authenticated fail-closed POST).
  if (url.pathname === '/__sa_reviews' && (request.method === 'GET' || request.method === 'POST')) {
    const middleBase = getMiddleBase(env);
    if (!middleBase || !env.BRAND_UNIQUE_CODE) {
      return jsonResponse({ ok: false, message: 'Reviews service unavailable.' }, 503);
    }
    if (request.method === 'GET') {
      const targetUrl = middleBase + '/api/nc/v1/reviews' + (url.search || '');
      const headers = { 'x-brand-code': env.BRAND_UNIQUE_CODE, accept: 'application/json' };
      if (env.WORKER_API_KEY) headers['x-worker-key'] = env.WORKER_API_KEY;
      const res = await fetch(targetUrl, { method: 'GET', headers: headers }).catch(() => null);
      if (!res) return jsonResponse({ ok: false, message: 'Reviews service unavailable.' }, 502);
      const data = await res.json().catch(() => ({}));
      return jsonResponse(data, res.status);
    }
    if (!sessionToken) {
      return jsonResponse({ ok: false, error: 'auth_required', message: 'Please sign in to submit a verified review.', login_url: loginHref }, 401);
    }
    const reqOrigin = request.headers.get('origin');
    if (reqOrigin && reqOrigin !== publicOrigin && reqOrigin !== url.origin) {
      return jsonResponse({ ok: false, message: 'Origin mismatch.' }, 403);
    }
    if (!request.headers.get('x-requested-with')) {
      return jsonResponse({ ok: false, message: 'Missing header.' }, 403);
    }
    const rawBody = await request.text().catch(() => '{}');
    const res = await fetch(middleBase + '/api/nc/v1/reviews', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + decodeURIComponent(sessionToken),
        'x-brand-code': env.BRAND_UNIQUE_CODE,
        'x-sa-viewer-ip': request.headers.get('cf-connecting-ip') || '',
        accept: 'application/json',
      },
      body: rawBody,
    }).catch(() => null);
    if (!res) return jsonResponse({ ok: false, message: 'Reviews service unavailable.' }, 502);
    const data = await res.json().catch(() => ({}));
    return jsonResponse(data, res.status);
  }

  // Same-origin authenticated Wishlist proxy (strictly E-Commerce ONLY).
  if (url.pathname === '/__sa_wishlist' && (request.method === 'GET' || request.method === 'POST' || request.method === 'DELETE')) {
    const currentSiteType = getSiteType(env);
    if (currentSiteType !== 'ecommerce') {
      return jsonResponse({ ok: false, error: 'wishlist_ecommerce_only', message: 'Wishlist is available only for e-commerce stores.' }, 403);
    }
    if (!sessionToken) {
      return jsonResponse({ ok: false, error: 'auth_required', login_url: loginHref }, 401);
    }
    const middleBase = getMiddleBase(env);
    if (!middleBase || !env.BRAND_UNIQUE_CODE) {
      return jsonResponse({ ok: false, message: 'Wishlist unavailable.' }, 503);
    }
    const targetUrl = middleBase + '/api/nc/v1/account/wishlist' + (url.search || '');
    const init = {
      method: request.method,
      headers: {
        authorization: 'Bearer ' + decodeURIComponent(sessionToken),
        'x-brand-code': env.BRAND_UNIQUE_CODE,
        accept: 'application/json',
      },
    };
    if (request.method === 'POST' || request.method === 'DELETE') {
      const text = await request.text().catch(() => '');
      if (text) {
        init.headers['content-type'] = 'application/json';
        init.body = text;
      }
    }
    const res = await fetch(targetUrl, init).catch(() => null);
    if (!res) return jsonResponse({ ok: false, message: 'Wishlist unavailable.' }, 502);
    const data = await res.json().catch(() => ({}));
    return jsonResponse(data, res.status);
  }

    // Cache purge uses this Worker's own WORKER_API_KEY (no shared/derived secrets).
    if (request.method === 'POST' && url.pathname === '/__purge') {
      const providedKey = request.headers.get('x-worker-key') || '';
      if (!env.WORKER_API_KEY || !timingSafeEqualText(providedKey, env.WORKER_API_KEY)) {
        return jsonResponse({ message: 'Unauthorized' }, 401);
      }
      await purgeCaches();
      return jsonResponse({ ok: true });
    }

    // Same-origin auth proxy: keeps Telegram flow cookie first-party on the tenant origin.
    if (request.method === 'POST' && NC_AUTH_PROXY_PATHS.has(url.pathname)) {
      const origin = request.headers.get('origin');
      if (origin && origin !== publicOrigin && origin !== url.origin) {
        return jsonResponse({ ok: false, error: 'ORIGIN_MISMATCH', message: 'Origin mismatch.' }, 403);
      }
      const authOrigin = authOriginOf(env);
      const hasAuthService = Boolean(env.AUTH_WORKER && typeof env.AUTH_WORKER.fetch === 'function');
      if ((!authOrigin && !hasAuthService) || !env.BRAND_UNIQUE_CODE) {
        return jsonResponse({ ok: false, error: 'AUTH_NOT_CONFIGURED', message: 'Sign in service is not configured.' }, 503);
      }
      const effectiveAuthOrigin = authOrigin || 'https://auth.internal';
      let payload = {};
      try {
        const parsed = await request.json();
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed;
      } catch (e) {
        payload = {};
      }
      payload.brand_unique_code = String(env.BRAND_UNIQUE_CODE).trim();
      payload.return_to = resolveAuthReturnTo(payload.return_to, url, publicOrigin);
      const upHeaders = new Headers({
        'content-type': 'application/json',
        accept: 'application/json',
        'x-requested-with': 'nc-auth-proxy',
        origin: effectiveAuthOrigin,
      });
      const cookieHdr = request.headers.get('cookie');
      if (cookieHdr) upHeaders.set('cookie', cookieHdr);
      const clientIp = request.headers.get('cf-connecting-ip');
      if (clientIp) upHeaders.set('cf-connecting-ip', clientIp);
      const uaHdr = request.headers.get('user-agent');
      if (uaHdr) upHeaders.set('user-agent', uaHdr);
      const upstreamInit = {
        method: 'POST',
        headers: upHeaders,
        body: JSON.stringify(payload),
      };
      const upstreamUrl = effectiveAuthOrigin + url.pathname;
      let upstream;
      try {
        upstream = hasAuthService
          ? await env.AUTH_WORKER.fetch(new Request(upstreamUrl, upstreamInit))
          : await fetch(upstreamUrl, upstreamInit);
      } catch (e) {
        return jsonResponse({
          ok: false,
          error: 'AUTH_UPSTREAM_UNREACHABLE',
          message: 'Sign-in service is temporarily unreachable. Please try again. [code: AUTH_UPSTREAM_UNREACHABLE]',
        }, 502);
      }
      const upstreamText = await upstream.text();
      let isValidJson = false;
      if (upstreamText) {
        try {
          const parsedUp = JSON.parse(upstreamText);
          isValidJson = Boolean(parsedUp && typeof parsedUp === 'object');
        } catch (e) {
          isValidJson = false;
        }
      }
      if (!isValidJson) {
        const code = 'AUTH_UPSTREAM_HTTP_' + upstream.status;
        return jsonResponse({
          ok: false,
          error: code,
          message: 'Sign-in service returned an unexpected response. [code: ' + code + ']',
        }, upstream.status >= 400 ? upstream.status : 502);
      }
      const respHeaders = new Headers({
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
      copySetCookies(upstream.headers, respHeaders);
      return new Response(upstreamText, {
        status: upstream.status,
        headers: respHeaders,
      });
    }

    if (url.pathname === '/login') {
      const rawTab = String(url.searchParams.get('tab') || '').trim().toLowerCase();
      const initialTab = rawTab === 'signup' ? 'signup' : (rawTab === 'forgot' ? 'forgot' : 'signin');
      const nextParam = url.searchParams.get('next') || '';
      const loginReturnTo = publicOrigin + '/auth/callback' + (nextParam ? '?next=' + encodeURIComponent(nextParam) : '');
      return htmlResponse(renderLayout({
        title: withSiteTitle(initialTab === 'signup' ? 'Sign Up' : (initialTab === 'forgot' ? 'Reset Password' : 'Sign In'), design, publicHost),
        hostname: publicHost,
        origin: publicOrigin,
        design: design,
        loginHref: loginHref,
        activeUser: Boolean(sessionToken),
        userInfo: sessionInfo,
        siteType: getSiteType(env),
        hideAuthModal: true,
        brandCode: String(env.BRAND_UNIQUE_CODE || ''),
        body: renderBrandedAuthUi({
          design: design,
          initialTab: initialTab,
          inlineModal: false,
          returnTo: loginReturnTo,
          brandCode: String(env.BRAND_UNIQUE_CODE || ''),
        }),
      }), 200, { 'cache-control': 'no-store' });
    }

    if (url.pathname === '/auth/callback') {
      const code = url.searchParams.get('code') || '';
      const next = url.searchParams.get('next') || '';
      const selfReturnTo = publicOrigin + '/auth/callback' + (next ? '?next=' + encodeURIComponent(next) : '');
      const exchangeUrl = getExchangeUrl(env);
      const hasAuthService = Boolean(env.AUTH_WORKER && typeof env.AUTH_WORKER.fetch === 'function');
      if (!code || (!exchangeUrl && !hasAuthService) || !env.BRAND_UNIQUE_CODE) return Response.redirect(loginHref, 302);
      const exchangeTarget = exchangeUrl || 'https://auth.internal/api/auth/nc/exchange';
      const exchangeInit = {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          code: code,
          brand_unique_code: env.BRAND_UNIQUE_CODE,
          return_to: selfReturnTo,
        }),
      };
      let res;
      try {
        res = hasAuthService
          ? await env.AUTH_WORKER.fetch(new Request(exchangeTarget, exchangeInit))
          : await fetch(exchangeTarget, exchangeInit);
      } catch (e) {
        return Response.redirect(loginHref, 302);
      }
      if (!res.ok) return Response.redirect(loginHref, 302);
      const data = await res.json().catch(() => ({}));
      if (!data || !data.token) return Response.redirect(loginHref, 302);
      const cookie = SESSION_COOKIE + '=' + encodeURIComponent(data.token) + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000';
      const safeNext = safeNextRedirect(next);
      const location = safeNext ? safeNext + '#ct=' + encodeURIComponent(data.token) : '/account';
      return new Response(null, { status: 302, headers: { location: location, 'set-cookie': cookie } });
    }

    if (url.pathname === '/logout') {
      const cookie = SESSION_COOKIE + '=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0';
      return new Response(null, { status: 302, headers: { location: '/', 'set-cookie': cookie } });
    }

    // Admin mutations are proxied server-side so WORKER_API_KEY never reaches the browser.
    if (url.pathname.startsWith('/admin/api/')) {
      if (!sessionToken) return jsonResponse({ message: 'Please sign in first.' }, 401);
      const origin = request.headers.get('origin');
      if (origin && origin !== publicOrigin && origin !== url.origin) return jsonResponse({ message: 'Origin mismatch.' }, 403);
      if (!request.headers.get('x-requested-with')) return jsonResponse({ message: 'Missing header.' }, 403);
      const middleBase = getMiddleBase(env);
      if (!middleBase) return jsonResponse({ message: 'Service temporarily unavailable.' }, 503);
      const subPath = url.pathname.replace('/admin/api/', '/api/nc/v1/admin/') + (url.search || '');
      const contentType = request.headers.get('content-type') || 'application/json';
      const isMultipart = contentType.toLowerCase().indexOf('multipart/form-data') === 0;
      try {
        const upstream = await fetch(middleBase + subPath, {
          method: request.method,
          headers: {
            'content-type': contentType,
            authorization: 'Bearer ' + decodeURIComponent(sessionToken),
            'x-brand-code': env.BRAND_UNIQUE_CODE || '',
            'x-worker-key': env.WORKER_API_KEY || '',
          },
          // Multipart (thumbnail / exam PDF) is streamed through untouched; JSON is text.
          body: request.method === 'GET' ? undefined : (isMultipart ? request.body : await request.text()),
        });
        return new Response(await upstream.text(), {
          status: upstream.status,
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        });
      } catch (e) {
        return jsonResponse({ message: 'Service temporarily unavailable.' }, 502);
      }
    }

    // Customer orders (invoice info + Complete badge + client-side PDF).
    if (url.pathname === '/account/api/orders') {
      if (!sessionToken) return jsonResponse({ message: 'Please sign in first.' }, 401);
      if (!request.headers.get('x-requested-with')) return jsonResponse({ message: 'Missing header.' }, 403);
      const middleBase = getMiddleBase(env);
      if (!middleBase) return jsonResponse({ ok: true, orders: [] }, 200);
      try {
        const upstream = await fetch(middleBase + '/api/nc/v1/account/orders', {
          method: 'GET',
          headers: {
            authorization: 'Bearer ' + decodeURIComponent(sessionToken),
            'x-brand-code': env.BRAND_UNIQUE_CODE || '',
            accept: 'application/json',
          },
        });
        if (upstream.status === 401 || upstream.status === 403) {
          return new Response(await upstream.text(), {
            status: upstream.status,
            headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
          });
        }
        if (upstream.status === 404 || !upstream.ok) return jsonResponse({ ok: true, orders: [] }, 200);
        const data = await upstream.json().catch(() => null);
        if (!data || typeof data !== 'object') return jsonResponse({ ok: true, orders: [] }, 200);
        return jsonResponse({ ok: true, orders: Array.isArray(data.orders) ? data.orders : [] }, 200);
      } catch (e) {
        return jsonResponse({ ok: true, orders: [] }, 200);
      }
    }

    // Customer-side account API (1-time Telegram invite) — same JWT, no WORKER_API_KEY exposed.
    // Manual order Cancel (customer-write-worker -> CustomerStateObject + InvoiceStoreObject).
    // The customer's own JWT is forwarded; the Worker enforces the 15-minute / paid rules.
    if (url.pathname === '/account/api/orders/cancel') {
      if (!sessionToken) return jsonResponse({ message: 'Please sign in first.' }, 401);
      if (!request.headers.get('x-requested-with')) return jsonResponse({ message: 'Missing header.' }, 403);
      const payload = await request.text();
      let parsed = {};
      try { parsed = JSON.parse(payload || '{}'); } catch (e) { parsed = {}; }
      const target = 'https://socialagent.site/api/customer/write/orders/cancel';
      try {
        const upstream = await fetch(target, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-requested-with': 'sa-section',
            authorization: 'Bearer ' + decodeURIComponent(sessionToken),
          },
          body: JSON.stringify({
            brand_id: env.BRAND_UNIQUE_CODE || '',
            brand_unique_code: env.BRAND_UNIQUE_CODE || '',
            order_id: String((parsed && parsed.order_id) || '').slice(0, 128),
          }),
        });
        return new Response(await upstream.text(), {
          status: upstream.status,
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        });
      } catch (e) {
        return jsonResponse({ ok: false, message: 'Unable to cancel order right now.' }, 502);
      }
    }

    // My Courses list (4-tab UI) — student's own JWT to the Middle Worker.
    if (url.pathname === '/account/api/courses') {
      if (!sessionToken) return jsonResponse({ message: 'Please sign in first.' }, 401);
      if (!request.headers.get('x-requested-with')) return jsonResponse({ message: 'Missing header.' }, 403);
      const middleBase = getMiddleBase(env);
      if (!middleBase) return jsonResponse({ ok: true, courses: [] }, 200);
      try {
        const upstream = await fetch(middleBase + '/api/nc/v1/account/courses', {
          method: 'GET',
          headers: {
            authorization: 'Bearer ' + decodeURIComponent(sessionToken),
            'x-brand-code': env.BRAND_UNIQUE_CODE || '',
            accept: 'application/json',
          },
        });
        if (upstream.status === 401 || upstream.status === 403) {
          return new Response(await upstream.text(), {
            status: upstream.status,
            headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
          });
        }
        if (upstream.status === 404 || !upstream.ok) return jsonResponse({ ok: true, courses: [] }, 200);
        const data = await upstream.json().catch(() => null);
        if (!data || typeof data !== 'object') return jsonResponse({ ok: true, courses: [] }, 200);
        return jsonResponse({
          ok: true,
          admin: data.admin === true,
          courses: Array.isArray(data.courses) ? data.courses : [],
        }, 200);
      } catch (e) {
        return jsonResponse({ ok: true, courses: [] }, 200);
      }
    }

    // Course Groups list — lists every enrolled course's community group separately.
    if (url.pathname === '/account/api/groups') {
      if (!sessionToken) return jsonResponse({ message: 'Please sign in first.' }, 401);
      if (!request.headers.get('x-requested-with')) return jsonResponse({ message: 'Missing header.' }, 403);
      const middleBase = getMiddleBase(env);
      if (!middleBase) return jsonResponse({ ok: true, groups: [] }, 200);
      try {
        const upstream = await fetch(middleBase + '/api/nc/v1/account/groups', {
          method: 'GET',
          headers: {
            authorization: 'Bearer ' + decodeURIComponent(sessionToken),
            'x-brand-code': env.BRAND_UNIQUE_CODE || '',
            accept: 'application/json',
          },
        });
        if (upstream.status === 401 || upstream.status === 403) {
          return new Response(await upstream.text(), {
            status: upstream.status,
            headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
          });
        }
        if (upstream.status === 404 || !upstream.ok) return jsonResponse({ ok: true, groups: [] }, 200);
        const data = await upstream.json().catch(() => null);
        if (!data || typeof data !== 'object') return jsonResponse({ ok: true, groups: [] }, 200);
        return jsonResponse({
          ok: true,
          admin: data.admin === true,
          groups: Array.isArray(data.groups) ? data.groups : [],
        }, 200);
      } catch (e) {
        return jsonResponse({ ok: true, groups: [] }, 200);
      }
    }

    // Student Results summary — proxies score, pass_marks & pass/fail/pending status.
    if (url.pathname === '/account/api/results') {
      if (!sessionToken) return jsonResponse({ message: 'Please sign in first.' }, 401);
      if (!request.headers.get('x-requested-with')) return jsonResponse({ message: 'Missing header.' }, 403);
      const middleBase = getMiddleBase(env);
      if (!middleBase) return jsonResponse({ ok: true, results: [] }, 200);
      try {
        const upstream = await fetch(middleBase + '/api/nc/v1/account/results', {
          method: 'GET',
          headers: {
            authorization: 'Bearer ' + decodeURIComponent(sessionToken),
            'x-brand-code': env.BRAND_UNIQUE_CODE || '',
            accept: 'application/json',
          },
        });
        if (upstream.status === 401 || upstream.status === 403) {
          return new Response(await upstream.text(), {
            status: upstream.status,
            headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
          });
        }
        if (upstream.status === 404 || !upstream.ok) return jsonResponse({ ok: true, results: [], courses: [] }, 200);
        const data = await upstream.json().catch(() => null);
        if (!data || typeof data !== 'object') return jsonResponse({ ok: true, results: [], courses: [] }, 200);
        return jsonResponse({
          ok: true,
          results: Array.isArray(data.results) ? data.results : [],
          courses: Array.isArray(data.courses) ? data.courses : [],
        }, 200);
      } catch (e) {
        return jsonResponse({ ok: true, results: [], courses: [] }, 200);
      }
    }

    // Exam engine (start / submit / result / leaderboard / report) — student's own JWT.
    if (url.pathname.startsWith('/account/api/exams/')) {
      if (!sessionToken) return jsonResponse({ message: 'Please sign in first.' }, 401);
      if (!request.headers.get('x-requested-with')) return jsonResponse({ message: 'Missing header.' }, 403);
      const action = url.pathname.slice('/account/api/exams/'.length);
      if (!/^(start|submit|result|leaderboard|report|reports)$/.test(action)) return jsonResponse({ message: 'Unknown exam action.' }, 404);
      const middleBase = getMiddleBase(env);
      if (!middleBase) {
        return action === 'result' || action === 'reports' || action === 'leaderboard'
          ? jsonResponse({ ok: true, attempt: null, reports: [], leaderboard: [] }, 200)
          : jsonResponse({ ok: false, message: 'Exam service temporarily unavailable.' }, 503);
      }
      try {
        const upstream = await fetch(middleBase + '/api/nc/v1/exams/' + action + url.search, {
          method: request.method,
          headers: {
            'content-type': 'application/json',
            authorization: 'Bearer ' + decodeURIComponent(sessionToken),
            'x-brand-code': env.BRAND_UNIQUE_CODE || '',
          },
          body: request.method === 'GET' ? undefined : await request.text(),
        });
        return new Response(await upstream.text(), {
          status: upstream.status,
          headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
        });
      } catch (e) {
        return action === 'result' || action === 'reports' || action === 'leaderboard'
          ? jsonResponse({ ok: true, attempt: null, reports: [], leaderboard: [] }, 200)
          : jsonResponse({ ok: false, message: 'Exam service temporarily unavailable.' }, 502);
      }
    }

    // Logged-in Web AI history — student's own JWT to authworker (strict ownership there).
    if (url.pathname === '/account/api/web-chat-history') {
      if (!sessionToken) return jsonResponse({ message: 'Please sign in first.' }, 401);
      if (!request.headers.get('x-requested-with')) return jsonResponse({ message: 'Missing header.' }, 403);
      const authBase = authOriginOf(env);
      if (!authBase) return jsonResponse({ message: 'Auth service unavailable.' }, 503);
      const target = request.method === 'GET'
        ? authBase + '/api/auth/nc/web-chat-history?brand=' + encodeURIComponent(env.BRAND_UNIQUE_CODE || '') + url.search.replace(/^\?/, url.search ? '&' : '')
        : authBase + '/api/auth/nc/web-chat-history';
      const upstream = await fetch(target, {
        method: request.method,
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer ' + decodeURIComponent(sessionToken),
        },
        body: request.method === 'GET' ? undefined : await request.text(),
      });
      return new Response(await upstream.text(), {
        status: upstream.status,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      });
    }

    // Per-course Group Chat WebSocket upgrade + HTTP GET fallback (same-origin cookie -> Bearer JWT).
    if (url.pathname.startsWith('/account/api/course/') && (url.pathname.endsWith('/chat/ws') || (url.pathname.endsWith('/chat') && request.method === 'GET'))) {
      if (!sessionToken) return jsonResponse({ message: 'Please sign in first.' }, 401);
      const subPath = url.pathname.replace('/account/api/course/', '/api/nc/v1/account/course/') + url.search;
      const upstreamHeaders = new Headers();
      upstreamHeaders.set('authorization', 'Bearer ' + decodeURIComponent(sessionToken));
      upstreamHeaders.set('x-brand-code', env.BRAND_UNIQUE_CODE || '');
      upstreamHeaders.set('accept', 'application/json');
      if (url.pathname.endsWith('/chat/ws') || (request.headers.get('upgrade') || '').toLowerCase() === 'websocket') {
        upstreamHeaders.set('upgrade', 'websocket');
        const wsResp = await fetch(getMiddleBase(env) + subPath, { method: 'GET', headers: upstreamHeaders });
        return wsResp;
      }
      const chatRes = await fetch(getMiddleBase(env) + subPath, { method: 'GET', headers: upstreamHeaders });
      return new Response(await chatRes.text(), {
        status: chatRes.status,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      });
    }

    // Protected exam PDF (in-page viewer), private lesson media/PDF/notes, deliverable study files, + gated live-join redirect.
    if (url.pathname.startsWith('/account/api/course/') && (url.pathname.endsWith('/exam-pdf') || url.pathname.endsWith('/live-join') || url.pathname.endsWith('/media') || url.pathname.endsWith('/deliverable-file'))) {
      if (!sessionToken) return jsonResponse({ message: 'Please sign in first.' }, 401);
      const subPath = url.pathname.replace('/account/api/course/', '/api/nc/v1/account/course/') + url.search;
      const upstreamHeaders = {
        authorization: 'Bearer ' + decodeURIComponent(sessionToken),
        'x-brand-code': env.BRAND_UNIQUE_CODE || '',
      };
      const rangeHeader = request.headers.get('range');
      if (rangeHeader) upstreamHeaders.range = rangeHeader;
      const originHeader = request.headers.get('origin');
      if (originHeader) upstreamHeaders.origin = originHeader;
      const reqMethod = request.method === 'HEAD' ? 'HEAD' : 'GET';
      const upstream = await fetch(getMiddleBase(env) + subPath, {
        method: reqMethod,
        headers: upstreamHeaders,
        redirect: 'manual',
      });
      const headers = { 'cache-control': 'private, no-store' };
      const ct = upstream.headers.get('content-type');
      if (ct) headers['content-type'] = ct;
      const cl = upstream.headers.get('content-length');
      if (cl) headers['content-length'] = cl;
      const cr = upstream.headers.get('content-range');
      if (cr) headers['content-range'] = cr;
      const ar = upstream.headers.get('accept-ranges');
      if (ar) headers['accept-ranges'] = ar;
      const cd = upstream.headers.get('content-disposition');
      if (cd) headers['content-disposition'] = cd;
      const acao = upstream.headers.get('access-control-allow-origin');
      if (acao) headers['access-control-allow-origin'] = acao;
      const aceh = upstream.headers.get('access-control-expose-headers');
      if (aceh) headers['access-control-expose-headers'] = aceh;
      const xcto = upstream.headers.get('x-content-type-options');
      if (xcto) headers['x-content-type-options'] = xcto;
      const loc = upstream.headers.get('location');
      if (loc) headers.location = loc;
      return new Response(reqMethod === 'HEAD' ? null : upstream.body, { status: upstream.status, headers: headers });
    }

    // Customer-side account API (1-time Telegram invite) — same JWT, no WORKER_API_KEY exposed.
    if (url.pathname.startsWith('/account/api/course/')) {
      if (!sessionToken) return jsonResponse({ message: 'Please sign in first.' }, 401);
      if (!request.headers.get('x-requested-with')) return jsonResponse({ message: 'Missing header.' }, 403);
      const subPath = url.pathname.replace('/account/api/course/', '/api/nc/v1/account/course/');
      const upstream = await fetch(getMiddleBase(env) + subPath, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer ' + decodeURIComponent(sessionToken),
          'x-brand-code': env.BRAND_UNIQUE_CODE || '',
        },
        body: await request.text(),
      });
      return new Response(await upstream.text(), {
        status: upstream.status,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      });
    }
`;
const RUNTIME_SOURCE_MAIN_B = String.raw`
    const siteType = getSiteType(env);

    // ---- sitemap.xml / robots.txt (hidden posts never appear in the sitemap) ----
    if (url.pathname === '/sitemap.xml') {
      const sitemapRes = await fetchMiddleData(env, '/api/nc/v1/sitemap', ctx);
      const posts = (sitemapRes && sitemapRes.posts) || [];
      const cats = (sitemapRes && sitemapRes.categories) || [];
      const entries = ['<url><loc>' + escXml(publicOrigin + '/') + '</loc></url>']
        .concat(cats.map((cat) => '<url><loc>' + escXml(publicOrigin + '/category/' + encodeURIComponent(cat)) + '</loc></url>'))
        .concat(posts.map((post) => '<url><loc>'
          + escXml(publicOrigin + '/category/' + encodeURIComponent(post.category || 'general') + '/' + encodeURIComponent(post.slug))
          + '</loc></url>'));
      const xml = '<?xml version="1.0" encoding="UTF-8"?>'
        + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + entries.join('') + '</urlset>';
      return new Response(xml, {
        headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=300' },
      });
    }

    if (url.pathname === '/robots.txt') {
      const robots = 'User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /account\nSitemap: ' + publicOrigin + '/sitemap.xml\n';
      return new Response(robots, {
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=300' },
      });
    }

    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) {
      if (!sessionToken) return Response.redirect(loginHref, 302);
      const isOwner = await verifySiteOwner(env, sessionToken);
      if (!isOwner) return new Response(null, { status: 302, headers: { location: '/account', 'cache-control': 'no-store' } });
      if (url.pathname !== '/admin' && url.pathname !== '/admin/') {
        return new Response(null, { status: 302, headers: { location: '/admin', 'cache-control': 'no-store' } });
      }
      const postsRes = await fetchMiddleData(env, '/api/nc/v1/posts?include_hidden=1', ctx).catch(() => null);
      return htmlResponse(renderAdminHtml({
        design: design,
        posts: sortPosts(postsRes && postsRes.posts ? postsRes.posts : []),
        loginHref: loginHref,
        hostname: publicHost,
        origin: publicOrigin,
      }), 200, { 'cache-control': 'no-store' });
    }

    // ---- /account dashboard (fixed buttons per site_type) ----
    if (url.pathname === '/account' || url.pathname === '/account/') {
      if (!sessionToken) return Response.redirect(loginHref, 302);
      const isOwner = await verifySiteOwner(env, sessionToken);
      const accountUserInfo = Object.assign({}, sessionInfo, { isAdminEligible: isOwner, isOwner: isOwner });
      return htmlResponse(renderAccountHome(design, loginHref, siteType, accountUserInfo, publicHost, publicOrigin), 200, { 'cache-control': 'no-store' });
    }

    if (url.pathname === '/account/orders') {
      if (!sessionToken) return Response.redirect(loginHref, 302);
      let orders = [];
      const middleBase = getMiddleBase(env);
      if (middleBase) {
        try {
          const ordersRes = await fetch(middleBase + '/api/nc/v1/account/orders', {
            headers: {
              authorization: 'Bearer ' + decodeURIComponent(sessionToken),
              'x-brand-code': env.BRAND_UNIQUE_CODE || '',
              accept: 'application/json',
            },
          });
          if (ordersRes.status === 401) return Response.redirect(loginHref, 302);
          if (ordersRes.ok) {
            const ordersData = await ordersRes.json().catch(() => ({}));
            orders = ordersData && Array.isArray(ordersData.orders) ? ordersData.orders : [];
          }
        } catch (e) {
          orders = [];
        }
      }
      return htmlResponse(renderOrdersPage({
        design: design,
        loginHref: loginHref,
        siteType: siteType,
        userInfo: sessionInfo,
        hostname: publicHost,
        origin: publicOrigin,
        brandCode: env.BRAND_UNIQUE_CODE || '',
        orders: orders,
      }), 200, { 'cache-control': 'no-store' });
    }

    if (url.pathname === '/account/wishlist') {
      if (siteType !== 'ecommerce') return new Response('Not found', { status: 404 });
      if (!sessionToken) return Response.redirect(loginHref, 302);
      let items = [];
      const middleBase = getMiddleBase(env);
      if (middleBase) {
        try {
          const wlRes = await fetch(middleBase + '/api/nc/v1/account/wishlist', {
            headers: {
              authorization: 'Bearer ' + decodeURIComponent(sessionToken),
              'x-brand-code': env.BRAND_UNIQUE_CODE || '',
              accept: 'application/json',
            },
          }).catch(() => null);
          const wlData = wlRes && wlRes.ok ? await wlRes.json().catch(() => ({})) : {};
          items = wlData && Array.isArray(wlData.items) ? wlData.items : [];
        } catch (e) {
          items = [];
        }
      }
      return htmlResponse(renderWishlistPage({
        design: design,
        loginHref: loginHref,
        siteType: siteType,
        userInfo: sessionInfo,
        hostname: publicHost,
        origin: publicOrigin,
        items: items,
      }), 200, { 'cache-control': 'no-store' });
    }

    // ---- Student Results Hub (/account/results): 2 sections (My Results + Leaderboard & Analytics) ----
    if (url.pathname === '/account/results') {
      if (!sessionToken) return Response.redirect(loginHref, 302);
      const body = '<section class="hero"><h1>Results &amp; Analytics</h1><p>Track exam marks, negative deductions, detailed answer sheets, and course rankings.</p></section>'
        + renderAccountNav(siteType, '/account/results')
        + '<div class="panel no-print">'
        + '<div class="row" role="tablist" aria-label="Results sections">'
        + '<button type="button" class="btn-primary" id="tabMyResults">My Results</button>'
        + '<button type="button" class="btn-ghost" id="tabLeaderboard">Leaderboard &amp; Analytics</button>'
        + '</div></div>'
        // Section 1: My Results
        + '<section id="secMyResults" class="no-print">'
        + '<div class="panel">'
        + '<div class="filter-bar">'
        + '<div><label for="resCourseFilter">Course</label><select id="resCourseFilter"><option value="">All Courses</option></select></div>'
        + '<div><label for="resSubjectFilter">Subject</label><select id="resSubjectFilter"><option value="">All Subjects</option></select></div>'
        + '</div>'
        + '<div class="kpi-grid" id="resSummary">'
        + '<div class="kpi-card"><span class="kpi-label">Exams Taken</span><span class="kpi-val" id="kpiTaken">0</span><span class="kpi-sub" id="kpiTakenSub">Across courses</span></div>'
        + '<div class="kpi-card"><span class="kpi-label">Average Score</span><span class="kpi-val" id="kpiAvg">0%</span><span class="kpi-sub">Released results</span></div>'
        + '<div class="kpi-card"><span class="kpi-label">Best Score</span><span class="kpi-val" id="kpiBest">0%</span><span class="kpi-sub">Personal high</span></div>'
        + '<div class="kpi-card"><span class="kpi-label">Negative Marks</span><span class="kpi-val" id="kpiNeg">0</span><span class="kpi-sub">Total deducted</span></div>'
        + '</div>'
        + '<div id="resultsMsg" class="hint" style="margin-bottom:10px">Loading results...</div>'
        + '<div id="resultsList" class="ed-grid"></div>'
        + '</div></section>'
        // Printable Answer Sheet Container (visible during print)
        + '<div id="answerSheetPrintArea" hidden></div>'
        // Section 2: Leaderboard & Analytics
        + '<section id="secLeaderboard" hidden class="no-print">'
        + '<div class="panel">'
        + '<div class="filter-bar">'
        + '<div><label for="lbCourseSelect">Course</label><select id="lbCourseSelect"><option value="">Select Course</option></select></div>'
        + '<div><label for="lbModeSelect">Ranking View</label><select id="lbModeSelect"><option value="course">Full Course Leaderboard</option><option value="subject">Subject-Wise Leaderboard</option></select></div>'
        + '<div id="lbSubjectWrap" hidden><label for="lbSubjectSelect">Subject</label><select id="lbSubjectSelect"><option value="">All Subjects</option></select></div>'
        + '</div>'
        + '<div class="chart-grid">'
        + '<div class="chart-card"><h3>Accuracy Breakdown</h3><div id="chartPie"></div></div>'
        + '<div class="chart-card"><h3>Score Trend (%)</h3><div id="chartTrend"></div></div>'
        + '<div class="chart-card"><h3>You vs Class Average vs Top</h3><div id="chartRank"></div></div>'
        + '</div>'
        + '<div id="lbMsg" class="hint" style="margin-bottom:8px">Select a course to view rankings.</div>'
        + '<div id="lbContainer"></div>'
        + '</div></section>'
        + '<script>(function(){'
        + 'var allRows=[],allCourses=[],lbData=null;'
        + 'var tabMine=document.getElementById("tabMyResults"),tabLb=document.getElementById("tabLeaderboard");'
        + 'var secMine=document.getElementById("secMyResults"),secLb=document.getElementById("secLeaderboard");'
        + 'var cf=document.getElementById("resCourseFilter"),sf=document.getElementById("resSubjectFilter");'
        + 'var list=document.getElementById("resultsList"),msg=document.getElementById("resultsMsg");'
        + 'var sheetArea=document.getElementById("answerSheetPrintArea");'
        + 'var lbCourse=document.getElementById("lbCourseSelect"),lbMode=document.getElementById("lbModeSelect"),lbSubjWrap=document.getElementById("lbSubjectWrap"),lbSubj=document.getElementById("lbSubjectSelect");'
        + 'var lbMsg=document.getElementById("lbMsg"),lbBox=document.getElementById("lbContainer");'
        + 'function esc(v){return String(v===null||v===undefined?"":v).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/\x27/g,"&#39;");}'
        + 'function examBadge(r){var t=String(r.exam_type||"").toLowerCase();if(t==="offline_omr")return "Offline OMR";if(t==="offline_cq")return "Offline CQ";return "Online MCQ";}'
        + 'function statusBadge(st){if(st==="pass")return {t:"Pass",c:"pill-ok"};if(st==="fail")return {t:"Fail",c:"pill-bad"};if(st==="completed")return {t:"Completed",c:"pill-info"};if(st==="not_attempted")return {t:"Not Attempted",c:"pill-muted"};return {t:"Pending",c:"pill-warn"};}'
        + 'function setTab(which){var isMine=which==="mine";secMine.hidden=!isMine;secLb.hidden=isMine;tabMine.className=isMine?"btn-primary":"btn-ghost";tabLb.className=isMine?"btn-ghost":"btn-primary";if(!isMine)loadLeaderboard();}'
        + 'tabMine.addEventListener("click",function(){setTab("mine");});'
        + 'tabLb.addEventListener("click",function(){setTab("lb");});'
        + 'function populateSubjects(selectEl,courseId,keepEmptyLabel){var prev=selectEl.value;var map={};'
        + 'allCourses.forEach(function(c){if(courseId&&c.course_id!==courseId)return;(c.subjects||[]).forEach(function(s){if(s&&s.id)map[s.id]=s.name||s.id;});});'
        + 'allRows.forEach(function(r){if(courseId&&r.course_id!==courseId)return;if(r.subject_id)map[r.subject_id]=r.subject_name||r.subject_id;});'
        + 'var opts="<option value=\\"\\">"+esc(keepEmptyLabel||"All Subjects")+"</option>";'
        + 'Object.keys(map).forEach(function(k){opts+="<option value=\\""+esc(k)+"\\">"+esc(map[k])+"</option>";});'
        + 'selectEl.innerHTML=opts;if(prev&&map[prev])selectEl.value=prev;}'
        + 'function filteredRows(){var cid=cf.value,sid=sf.value;return allRows.filter(function(r){if(cid&&r.course_id!==cid)return false;if(sid&&r.subject_id!==sid)return false;return true;});}'
        + 'function renderResults(){var rows=filteredRows();'
        + 'var taken=rows.filter(function(r){return r.result_status!=="not_attempted";});'
        + 'var scored=taken.filter(function(r){return r.scores_released!==false&&r.percentage!==null&&r.percentage!==undefined;});'
        + 'var avg=scored.length?Math.round(scored.reduce(function(s,r){return s+(Number(r.percentage)||0);},0)/scored.length):0;'
        + 'var best=scored.length?Math.max.apply(null,scored.map(function(r){return Number(r.percentage)||0;})):0;'
        + 'var neg=scored.reduce(function(s,r){return s+Math.abs(Number(r.negative_deducted)||0);},0);'
        + 'neg=Math.round(neg*100)/100;'
        + 'document.getElementById("kpiTaken").textContent=String(taken.length);'
        + 'document.getElementById("kpiTakenSub").textContent=rows.length+" total exam(s)";'
        + 'document.getElementById("kpiAvg").textContent=avg+"%";'
        + 'document.getElementById("kpiBest").textContent=best+"%";'
        + 'document.getElementById("kpiNeg").textContent=neg>0?("-"+neg):"0";'
        + 'msg.textContent=rows.length?rows.length+" exam(s)":"";'
        + 'if(!rows.length){list.className="";list.innerHTML="<div class=\\"empty\\">No exam results match this filter yet.</div>";return;}'
        + 'list.className="ed-grid";'
        + 'list.innerHTML=rows.map(function(r,idx){var sb=statusBadge(String(r.result_status||"pending").toLowerCase());'
        + 'var scoreTxt=(r.scores_released===false)?"Hidden until released":(r.score===null||r.score===undefined?"—":(r.score+" / "+(r.max_marks||0)));'
        + 'var accTxt=(r.scores_released!==false&&r.percentage!==null&&r.percentage!==undefined)?(r.percentage+"%"):"";'
        + 'var negVal=Math.abs(Number(r.negative_deducted)||0);'
        + 'var meta=[r.course_title||r.course_id];if(r.subject_name)meta.push(r.subject_name);if(Number(r.pass_marks)>0)meta.push("Pass: "+r.pass_marks);'
        + 'var btns="";if(r.has_answer_sheet){btns+="<button type=\\"button\\" class=\\"btn-primary\\" data-view-sheet=\\""+idx+"\\">View Answer Sheet</button>";'
        + 'if(r.answers_released!==false&&r.scores_released!==false)btns+="<button type=\\"button\\" class=\\"btn-ghost\\" data-print-sheet=\\""+idx+"\\">Download PDF</button>";}'
        + 'else{btns+="<a class=\\"btn-ghost\\" href=\\"/account/course/"+encodeURIComponent(r.course_id)+"\\">Open Course</a>";}'
        + 'return "<article class=\\"ed-card\\"><h3>"+esc(r.exam_title)+"</h3>"'
        + '+"<p class=\\"hint\\" style=\\"margin:0\\">"+esc(meta.join(" · "))+"</p>"'
        + '+"<div class=\\"pill-row\\"><span class=\\"pill pill-info\\">"+esc(examBadge(r))+"</span>"'
        + '+"<span class=\\"pill "+sb.c+"\\">"+esc(sb.t)+"</span>"'
        + '+(r.negative_rule_label&&r.negative_rule_label!=="None"?"<span class=\\"pill pill-muted\\">"+esc(r.negative_rule_label)+"</span>":"")'
        + '+"</div>"'
        + '+"<div class=\\"pill-row\\"><span class=\\"pill num\\">Score: "+esc(scoreTxt)+"</span>"'
        + '+(accTxt?"<span class=\\"pill pill-ok num\\">Accuracy: "+esc(accTxt)+"</span>":"")'
        + '+(r.scores_released!==false&&negVal>0?"<span class=\\"pill pill-bad num\\">Neg: -"+esc(negVal)+"</span>":"")'
        + '+"</div>"'
        + '+"<div class=\\"ed-card-foot\\">"+btns+"</div></article>";}).join("");'
        + 'list.querySelectorAll("[data-view-sheet]").forEach(function(b){b.addEventListener("click",function(){openSheet(rows[Number(b.getAttribute("data-view-sheet"))],false);});});'
        + 'list.querySelectorAll("[data-print-sheet]").forEach(function(b){b.addEventListener("click",function(){openSheet(rows[Number(b.getAttribute("data-print-sheet"))],true);});});'
        + 'renderCharts(scored);}'
        + 'function openSheet(row,autoPrint){if(!row)return;sheetArea.hidden=false;sheetArea.innerHTML="<div class=\\"as-panel\\"><p class=\\"hint\\">Loading answer sheet...</p></div>";'
        + 'sheetArea.scrollIntoView({behavior:"smooth",block:"start"});'
        + 'fetch("/account/api/exams/result?course_id="+encodeURIComponent(row.course_id)+"&exam_id="+encodeURIComponent(row.exam_id),{credentials:"same-origin",headers:{"x-requested-with":"nc-results"}})'
        + '.then(function(r){return r.json().catch(function(){return {};});})'
        + '.then(function(d){var sh=d&&d.answer_sheet;if(!sh||!sh.summary){sheetArea.innerHTML="<div class=\\"as-panel\\"><p class=\\"hint\\">Answer sheet is not available yet.</p><button type=\\"button\\" class=\\"btn-ghost\\" id=\\"asCloseBtn\\">Close</button></div>";var c0=document.getElementById("asCloseBtn");if(c0)c0.addEventListener("click",function(){sheetArea.hidden=true;});return;}'
        + 'var s=sh.summary;var items=Array.isArray(sh.items)?sh.items:[];'
        + 'var holdMsg="";if(!s.scores_released)holdMsg="Scores are not released yet. Please check back later.";else if(!s.answers_released)holdMsg="Detailed answer keys are not released yet.";'
        + 'var itemsHtml=s.answers_released?(items.length?items.map(function(it){var st=String(it.status||"skipped").toLowerCase();'
        + 'var stLabel=st==="correct"?"Correct":(st==="wrong"?"Wrong":(st==="partial"?"Partial":"Skipped"));'
        + 'var stCls=st==="correct"?"pill-ok":(st==="wrong"?"pill-bad":(st==="partial"?"pill-info":"pill-warn"));'
        + 'var neg=Number(it.negative_applied)||0;'
        + 'return "<div class=\\"as-item st-"+esc(st)+"\\">"'
        + '+"<div class=\\"row\\" style=\\"justify-content:space-between\\"><strong>Q"+esc(it.number)+". "+esc(it.question_text)+"</strong>"'
        + '+"<div class=\\"pill-row\\"><span class=\\"pill "+stCls+"\\">"+esc(stLabel)+"</span>"'
        + '+"<span class=\\"pill num\\">"+(it.marks_awarded!==null&&it.marks_awarded!==undefined?esc(it.marks_awarded):"0")+(Number(it.max_marks)>0?" / "+esc(it.max_marks):"")+"</span>"'
        + '+(neg>0?"<span class=\\"pill pill-bad num\\">-"+esc(neg)+"</span>":"")'
        + '+"</div></div>"'
        + '+"<div class=\\"as-ans-grid\\"><div><span class=\\"hint\\">Your Answer</span><div><strong>"+esc(it.student_answer||"—")+"</strong></div></div>"'
        + '+(it.ideal_answer?"<div><span class=\\"hint\\">Ideal Answer</span><div><strong>"+esc(it.ideal_answer)+"</strong></div></div>":"")'
        + '+"</div>"'
        + '+(it.mistake_note?"<div class=\\"as-note\\">"+esc(it.mistake_note)+"</div>":"")'
        + '+"</div>";}).join(""):"<div class=\\"empty\\">No per-question breakdown available for this attempt.</div>"):"";'
        + 'var scoreHead=s.scores_released?(esc(s.total_marks)+" / "+esc(s.max_marks)+" ("+esc(s.percentage||0)+"%)"):"Pending release";'
        + 'sheetArea.innerHTML="<div class=\\"as-panel\\">"'
        + '+"<div class=\\"as-head\\"><div><h3>"+esc(s.exam_title)+" — Answer Sheet</h3>"'
        + '+"<p class=\\"hint\\" style=\\"margin:4px 0 0\\">"+esc(s.course_title)+(s.subject_title?" · "+esc(s.subject_title):"")+" · "+esc(s.exam_type_label||"")+" · Student: "+esc(s.student_name||"Student")+"</p></div>"'
        + '+"<div class=\\"row no-print\\"><button type=\\"button\\" class=\\"btn-primary\\" id=\\"asPrintBtn\\">Download PDF / Print Answer Sheet</button>"'
        + '+"<button type=\\"button\\" class=\\"btn-ghost\\" id=\\"asCloseBtn\\">Close</button></div></div>"'
        + '+"<div class=\\"kpi-grid\\">"'
        + '+"<div class=\\"kpi-card\\"><span class=\\"kpi-label\\">Total Score</span><span class=\\"kpi-val\\" style=\\"font-size:1.15rem\\">"+scoreHead+"</span></div>"'
        + '+"<div class=\\"kpi-card\\"><span class=\\"kpi-label\\">Correct / Wrong / Skipped</span><span class=\\"kpi-val\\" style=\\"font-size:1.15rem\\">"+(s.scores_released?(esc(s.correct_count||0)+" / "+esc(s.wrong_count||0)+" / "+esc(s.skipped_count||0)):"—")+"</span></div>"'
        + '+"<div class=\\"kpi-card\\"><span class=\\"kpi-label\\">Negative Deducted</span><span class=\\"kpi-val\\" style=\\"font-size:1.15rem\\">"+(s.scores_released?(Number(s.negative_deducted)>0?("-"+esc(s.negative_deducted)):"0"):"—")+"</span><span class=\\"kpi-sub\\">"+esc(s.negative_rule_label||"None")+"</span></div>"'
        + '+"</div>"'
        + '+(holdMsg?"<div class=\\"empty\\" style=\\"margin-bottom:12px\\">"+esc(holdMsg)+"</div>":"")'
        + '+(s.explanation&&s.answers_released?"<p class=\\"hint\\" style=\\"margin:0 0 12px\\"><strong>Summary:</strong> "+esc(s.explanation)+"</p>":"")'
        + '+"<div class=\\"as-items\\">"+itemsHtml+"</div></div>";'
        + 'var pr=document.getElementById("asPrintBtn");if(pr)pr.addEventListener("click",printSheet);'
        + 'var cl=document.getElementById("asCloseBtn");if(cl)cl.addEventListener("click",function(){sheetArea.hidden=true;});'
        + 'if(autoPrint)setTimeout(printSheet,180);})'
        + '.catch(function(){sheetArea.innerHTML="<div class=\\"as-panel\\"><p class=\\"hint\\">Could not load answer sheet right now.</p></div>";});}'
        + 'function printSheet(){document.body.classList.add("printing-sheet");setTimeout(function(){window.print();setTimeout(function(){document.body.classList.remove("printing-sheet");},400);},60);}'
        + 'function renderCharts(scoredRows){'
        + 'var c=0,w=0,sk=0;scoredRows.forEach(function(r){c+=Number(r.correct_count)||0;w+=Number(r.wrong_count)||0;sk+=Number(r.skipped_count)||0;});'
        + 'var tot=c+w+sk;var pieEl=document.getElementById("chartPie");'
        + 'if(tot<=0){pieEl.innerHTML="<div class=\\"hint\\">Complete an exam to see accuracy distribution.</div>";}else{'
        + 'var R=44,CX=60,CY=60,CIR=2*Math.PI*R;'
        + 'var pC=c/tot*CIR,pW=w/tot*CIR,pS=sk/tot*CIR;'
        + 'pieEl.innerHTML="<svg viewBox=\\"0 0 120 120\\" style=\\"width:132px;height:132px;margin:0 auto;display:block\\" role=\\"img\\" aria-label=\\"Correct, wrong and skipped chart\\">"'
        + '+"<circle cx=\\""+CX+"\\" cy=\\""+CY+"\\" r=\\""+R+"\\" fill=\\"none\\" stroke=\\"rgba(148,163,184,.2)\\" stroke-width=\\"16\\"/>"'
        + '+"<circle cx=\\""+CX+"\\" cy=\\""+CY+"\\" r=\\""+R+"\\" fill=\\"none\\" stroke=\\"#10b981\\" stroke-width=\\"16\\" stroke-dasharray=\\""+pC+" "+CIR+"\\" transform=\\"rotate(-90 "+CX+" "+CY+")\\"/>"'
        + '+"<circle cx=\\""+CX+"\\" cy=\\""+CY+"\\" r=\\""+R+"\\" fill=\\"none\\" stroke=\\"#f43f5e\\" stroke-width=\\"16\\" stroke-dasharray=\\""+pW+" "+CIR+"\\" stroke-dashoffset=\\""+(-pC)+"\\" transform=\\"rotate(-90 "+CX+" "+CY+")\\"/>"'
        + '+"<circle cx=\\""+CX+"\\" cy=\\""+CY+"\\" r=\\""+R+"\\" fill=\\"none\\" stroke=\\"#f59e0b\\" stroke-width=\\"16\\" stroke-dasharray=\\""+pS+" "+CIR+"\\" stroke-dashoffset=\\""+(-(pC+pW))+"\\" transform=\\"rotate(-90 "+CX+" "+CY+")\\"/>"'
        + '+"<text x=\\""+CX+"\\" y=\\""+(CY+5)+"\\" text-anchor=\\"middle\\" fill=\\"currentColor\\" font-size=\\"16\\" font-weight=\\"700\\">"+Math.round(c/tot*100)+"%</text></svg>"'
        + '+"<div class=\\"legend-row\\" style=\\"justify-content:center\\">"'
        + '+"<span><i class=\\"legend-dot\\" style=\\"background:#10b981\\"></i>Correct ("+c+")</span>"'
        + '+"<span><i class=\\"legend-dot\\" style=\\"background:#f43f5e\\"></i>Wrong ("+w+")</span>"'
        + '+"<span><i class=\\"legend-dot\\" style=\\"background:#f59e0b\\"></i>Skipped ("+sk+")</span></div>";}'
        + 'var trEl=document.getElementById("chartTrend");var trend=scoredRows.slice(-8);'
        + 'if(!trend.length){trEl.innerHTML="<div class=\\"hint\\">No released scores yet.</div>";}else{'
        + 'var W=260,H=120,bw=Math.max(14,Math.floor((W-20)/trend.length)-8);'
        + 'var bars=trend.map(function(r,i){var p=Math.min(100,Math.max(0,Number(r.percentage)||0));var bh=Math.max(4,Math.round(p/100*78));var x=12+i*(bw+8);var y=92-bh;'
        + 'return "<rect x=\\""+x+"\\" y=\\""+y+"\\" width=\\""+bw+"\\" height=\\""+bh+"\\" rx=\\"4\\" fill=\\"var(--primary)\\"/>"'
        + '+"<text x=\\""+(x+bw/2)+"\\" y=\\""+(y-4)+"\\" text-anchor=\\"middle\\" fill=\\"currentColor\\" font-size=\\"9\\">"+p+"%</text>"'
        + '+"<text x=\\""+(x+bw/2)+"\\" y=\\"110\\" text-anchor=\\"middle\\" fill=\\"currentColor\\" opacity=\\".7\\" font-size=\\"9\\">E"+(i+1)+"</text>";}).join("");'
        + 'trEl.innerHTML="<svg viewBox=\\"0 0 "+W+" "+H+"\\" style=\\"width:100%;height:132px;display:block\\" role=\\"img\\" aria-label=\\"Score trend chart\\">"+bars+"</svg>";}'
        + 'renderRankChart();}'
        + 'function renderRankChart(){var el=document.getElementById("chartRank");if(!lbData){el.innerHTML="<div class=\\"hint\\">Load a leaderboard to compare scores.</div>";return;}'
        + 'var me=lbData.my_percent!==null&&lbData.my_percent!==undefined?Number(lbData.my_percent):0;'
        + 'var avg=Number(lbData.avg_percent)||0;var top=Number(lbData.top_percent)||0;'
        + 'function rowSvg(lbl,val,col,y){var w=Math.max(2,Math.round(Math.min(100,Math.max(0,val))/100*160));'
        + 'return "<text x=\\"0\\" y=\\""+(y+12)+"\\" fill=\\"currentColor\\" font-size=\\"11\\">"+lbl+"</text>"'
        + '+"<rect x=\\"70\\" y=\\""+y+"\\" width=\\"160\\" height=\\"14\\" rx=\\"7\\" fill=\\"rgba(148,163,184,.2)\\"/>"'
        + '+"<rect x=\\"70\\" y=\\""+y+"\\" width=\\""+w+"\\" height=\\"14\\" rx=\\"7\\" fill=\\""+col+"\\"/>"'
        + '+"<text x=\\"238\\" y=\\""+(y+12)+"\\" fill=\\"currentColor\\" font-size=\\"11\\" font-weight=\\"700\\">"+val+"%</text>";}'
        + 'el.innerHTML="<svg viewBox=\\"0 0 272 100\\" style=\\"width:100%;height:110px;display:block\\" role=\\"img\\" aria-label=\\"Comparison chart\\">"'
        + '+rowSvg("You",me,"#0ea5e9",10)+rowSvg("Class Avg",avg,"#f59e0b",42)+rowSvg("Top Score",top,"#10b981",74)+"</svg>";}'
        + 'function loadLeaderboard(){var cid=lbCourse.value;if(!cid){lbMsg.textContent="Select a course to view rankings.";lbBox.innerHTML="";return;}'
        + 'var mode=lbMode.value;lbSubjWrap.hidden=mode!=="subject";'
        + 'var sid=mode==="subject"?lbSubj.value:"";'
        + 'lbMsg.textContent="Loading leaderboard...";'
        + 'fetch("/account/api/exams/leaderboard?course_id="+encodeURIComponent(cid)+"&mode="+encodeURIComponent(mode)+(sid?"&subject_id="+encodeURIComponent(sid):""),{credentials:"same-origin",headers:{"x-requested-with":"nc-results"}})'
        + '.then(function(r){return r.json().catch(function(){return {};});})'
        + '.then(function(d){if(!d||!d.ok){lbData=null;lbMsg.textContent=(d&&d.message)||"Leaderboard unavailable.";lbBox.innerHTML="";renderRankChart();return;}'
        + 'lbData=d;var rows=Array.isArray(d.leaderboard)?d.leaderboard:[];'
        + 'lbMsg.textContent=rows.length?(rows.length+" ranked student(s)"+(d.my_rank?" · Your Rank: #"+d.my_rank:"")):"No official attempts ranked yet.";'
        + 'renderRankChart();'
        + 'if(!rows.length){lbBox.innerHTML="<div class=\\"empty\\">No ranked attempts yet.</div>";return;}'
        + 'lbBox.innerHTML="<div class=\\"lb-table-wrap\\"><table class=\\"lb-table\\"><thead><tr><th>Rank</th><th>Student</th><th>Exams</th><th>Score</th><th>%</th></tr></thead><tbody>"'
        + '+rows.map(function(row){return "<tr class=\\""+(row.is_me?"is-me":"")+"\\"><td class=\\"num\\">#"+esc(row.rank)+"</td><td>"+esc(row.display_name||"Student")+(row.is_me?" <span class=\\"pill pill-info\\">You</span>":"")+"</td><td class=\\"num\\">"+esc(row.exams_count||1)+"</td><td class=\\"num\\">"+esc(row.total_marks)+" / "+esc(row.max_marks)+"</td><td class=\\"num\\"><strong>"+esc(row.percent)+"%</strong></td></tr>";}).join("")'
        + '+"</tbody></table></div>";})'
        + '.catch(function(){lbData=null;lbMsg.textContent="Could not load leaderboard.";lbBox.innerHTML="";renderRankChart();});}'
        + 'cf.addEventListener("change",function(){populateSubjects(sf,cf.value,"All Subjects");renderResults();});'
        + 'sf.addEventListener("change",renderResults);'
        + 'lbCourse.addEventListener("change",function(){populateSubjects(lbSubj,lbCourse.value,"All Subjects");loadLeaderboard();});'
        + 'lbMode.addEventListener("change",loadLeaderboard);'
        + 'lbSubj.addEventListener("change",loadLeaderboard);'
        + 'fetch("/account/api/results",{credentials:"same-origin",headers:{"x-requested-with":"nc-results"}})'
        + '.then(function(r){return r.json().catch(function(){return {};});})'
        + '.then(function(d){if(!d||!d.ok){msg.textContent="";list.className="";list.innerHTML="<div class=\\"empty\\">No exam results yet. Completed exams will appear here.</div>";return;}'
        + 'allRows=Array.isArray(d.results)?d.results:[];allCourses=Array.isArray(d.courses)?d.courses:[];'
        + 'var cOpts="<option value=\\"\\">All Courses</option>";var lbOpts="<option value=\\"\\">Select Course</option>";'
        + 'var seen={};allCourses.forEach(function(c){if(seen[c.course_id])return;seen[c.course_id]=1;var o="<option value=\\""+esc(c.course_id)+"\\">"+esc(c.title||c.course_id)+"</option>";cOpts+=o;lbOpts+=o;});'
        + 'allRows.forEach(function(r){if(seen[r.course_id])return;seen[r.course_id]=1;var o="<option value=\\""+esc(r.course_id)+"\\">"+esc(r.course_title||r.course_id)+"</option>";cOpts+=o;lbOpts+=o;});'
        + 'cf.innerHTML=cOpts;lbCourse.innerHTML=lbOpts;'
        + 'var firstCid=Object.keys(seen)[0]||"";if(firstCid){lbCourse.value=firstCid;populateSubjects(lbSubj,firstCid,"All Subjects");}'
        + 'populateSubjects(sf,"","All Subjects");renderResults();})'
        + '.catch(function(){msg.textContent="";list.className="";list.innerHTML="<div class=\\"empty\\">No exam results yet. Completed exams will appear here.</div>";});'
        + '})();</script>';
      return htmlResponse(renderLayout({
        title: withSiteTitle('Results & Analytics', design, publicHost),
        hostname: publicHost,
        origin: publicOrigin,
        design: design,
        loginHref: loginHref,
        activeUser: true,
        userInfo: sessionInfo,
        siteType: siteType,
        noindex: true,
        body: body,
      }), 200, { 'cache-control': 'no-store' });
    }

    // ---- Course Groups tab (/account/groups) ----
    if (url.pathname === '/account/groups') {
      if (!sessionToken) return Response.redirect(loginHref, 302);
      return htmlResponse(renderGroupsPage({
        design: design,
        loginHref: loginHref,
        siteType: siteType,
        userInfo: sessionInfo,
        hostname: publicHost,
        origin: publicOrigin,
      }), 200, { 'cache-control': 'no-store' });
    }

    // ---- My Courses (4 tabs) + Exams shortcuts (same real page) ----
    if (url.pathname === '/account/courses' || url.pathname === '/account/classes' || url.pathname === '/account/live-class' || url.pathname === '/account/exams') {
      if (!sessionToken) return Response.redirect(loginHref, 302);
      const initialTab = url.pathname === '/account/exams' ? 'exams' : (url.pathname === '/account/live-class' ? 'live' : 'recorded');
      return htmlResponse(renderMyCoursesPage({
        design: design,
        loginHref: loginHref,
        siteType: siteType,
        userInfo: sessionInfo,
        hostname: publicHost,
        origin: publicOrigin,
        initialTab: initialTab,
        activePath: url.pathname,
      }), 200, { 'cache-control': 'no-store' });
    }

    if (url.pathname.startsWith('/account/') && ACCOUNT_PLACEHOLDERS[url.pathname]) {
      if (!sessionToken) return Response.redirect(loginHref, 302);
      return htmlResponse(renderAccountPage({
        design: design,
        loginHref: loginHref,
        siteType: siteType,
        userInfo: sessionInfo,
        hostname: publicHost,
        origin: publicOrigin,
        title: url.pathname.replace('/account/', '').replace(/-/g, ' ').replace(/\b\w/g, function (c) { return c.toUpperCase(); }),
        activePath: url.pathname,
        body: '<div class="empty">' + escHtml(ACCOUNT_PLACEHOLDERS[url.pathname]) + '</div>',
      }), 200, { 'cache-control': 'no-store' });
    }

    // ---- /account/course/:course_id (hidden access page; DO access_list gate) ----
    if (url.pathname.startsWith('/account/course/')) {
      if (!sessionToken) return Response.redirect(loginHref, 302);
      const courseId = decodeURIComponent(url.pathname.slice('/account/course/'.length)).trim().toLowerCase();
      if (!/^[a-z0-9_-]{1,60}$/.test(courseId)) {
        return htmlResponse(renderLockedPage(design, loginHref, siteType, 'Invalid course id.', sessionInfo, publicHost, publicOrigin), 400);
      }
      const middleBase = getMiddleBase(env);
      if (!middleBase) {
        return htmlResponse(renderLockedPage(design, loginHref, siteType, 'Course service is temporarily unavailable.', sessionInfo, publicHost, publicOrigin), 503);
      }
      let accessRes;
      try {
        accessRes = await fetch(middleBase + '/api/nc/v1/account/course/' + encodeURIComponent(courseId), {
          headers: {
            authorization: 'Bearer ' + decodeURIComponent(sessionToken),
            'x-brand-code': env.BRAND_UNIQUE_CODE || '',
            accept: 'application/json',
          },
        });
      } catch (e) {
        return htmlResponse(renderLockedPage(design, loginHref, siteType, 'Course service is temporarily unavailable.', sessionInfo, publicHost, publicOrigin), 502);
      }
      const accessData = await accessRes.json().catch(() => ({}));
      if (accessRes.status === 401) return Response.redirect(loginHref, 302);
      if (!accessRes.ok || !accessData || accessData.ok !== true) {
        const message = (accessData && accessData.message) || 'This course is locked for your account.';
        return htmlResponse(renderLockedPage(design, loginHref, siteType, message, sessionInfo, publicHost, publicOrigin), accessRes.status === 404 ? 404 : 403);
      }
      return htmlResponse(renderCoursePage({
        design: design,
        loginHref: loginHref,
        siteType: siteType,
        userInfo: sessionInfo,
        hostname: publicHost,
        origin: publicOrigin,
        course: accessData.course || {},
        admin: accessData.admin === true,
        progress: accessData.progress || {},
        progressSummary: accessData.progress_summary || {},
        courseChat: accessData.course_chat || {},
        stateView: {
          state: accessData.state || 'active',
          archived: accessData.archived === true,
          can_join_live: accessData.can_join_live === true,
          can_start_exam: accessData.can_start_exam === true,
        },
      }), 200, { 'cache-control': 'no-store' });
    }

    // ---- public feed: home, /category/:cat, /shop (edtech products) ----
    const feedParts = url.pathname.split('/').filter(Boolean);
    const isCategoryFeed = feedParts[0] === 'category' && feedParts.length === 2;
    if (url.pathname === '/' || isCategoryFeed || url.pathname === '/shop') {
      const isShop = url.pathname === '/shop';
      const selectedCat = isCategoryFeed ? decodeURIComponent(feedParts[1] || '').trim().toLowerCase() : '';
      const postsPath = selectedCat
        ? '/api/nc/v1/posts?category=' + encodeURIComponent(selectedCat)
        : '/api/nc/v1/posts';
      const postsRes = await fetchMiddleData(env, postsPath, ctx);
      const isHomeRoot = url.pathname === '/' && !selectedCat && !isShop;
      const allPublicFeed = publicPosts(postsRes && postsRes.posts ? postsRes.posts : []);
      const publicHomePages = isHomeRoot
        ? allPublicFeed.filter((p) => p.is_custom_page === true && p.isHidden !== true && p.is_private !== true && p.show_as_landing !== true && p.show_on_home !== false)
        : [];
      const pagesBelowBanner = publicHomePages.filter((p) => p.homepage_placement === 'below_banner');
      const pagesBelowGrid = publicHomePages.filter((p) => p.homepage_placement !== 'below_banner');
      let posts = allPublicFeed.filter((p) => p.is_custom_page !== true);
      if (isShop) posts = posts.filter((post) => ['physical', 'digital', 'course', 'just_form'].indexOf(postType(post)) !== -1);

      const adBanners = Array.isArray(design.adBanners) ? design.adBanners.filter((b) => b && /^https:\/\//i.test(String(b.image_url || ''))) : [];
      const adDir = design.adBannersDirection === 'rtl' ? 'rtl' : 'ltr';
      const adIntervalMs = ([2, 3, 5, 7, 10].includes(Number(design.adBannersIntervalSec)) ? Number(design.adBannersIntervalSec) : 5) * 1000;
      const adPauseHover = design.adBannersPauseOnHover !== false;
      const adBannerHtml = (isHomeRoot && design.adBannersEnabled === true && adBanners.length > 0)
        ? '<section class="ad-banner-shell" id="ncAdBanner" data-dir="' + adDir + '" data-interval="' + adIntervalMs + '" data-pause="' + (adPauseHover ? '1' : '0') + '" aria-label="Promotional Banners">'
          + '<div class="ad-banner-track" id="ncAdTrack">'
          + adBanners.map((b, idx) => {
            const img = '<img src="' + escHtml(b.image_url) + '" alt="' + escHtml(b.alt || ('Banner ' + (idx + 1))) + '" loading="' + (idx === 0 ? 'eager' : 'lazy') + '" />';
            return (b.link_url && /^https:\/\//i.test(b.link_url))
              ? '<a class="ad-banner-slide" href="' + escHtml(b.link_url) + '" rel="noopener noreferrer">' + img + '</a>'
              : '<div class="ad-banner-slide">' + img + '</div>';
          }).join('')
          + '</div>'
          + (adBanners.length > 1
            ? '<button type="button" class="ad-banner-btn ad-banner-prev" id="ncAdPrev" aria-label="Previous banner">&#8249;</button>'
              + '<button type="button" class="ad-banner-btn ad-banner-next" id="ncAdNext" aria-label="Next banner">&#8250;</button>'
              + '<div class="ad-banner-dots" id="ncAdDots">'
              + adBanners.map((_, idx) => '<button type="button" class="ad-banner-dot' + (idx === 0 ? ' active' : '') + '" data-idx="' + idx + '" aria-label="Go to banner ' + (idx + 1) + '"></button>').join('')
              + '</div>'
            : '')
          + '</section>'
          + (adBanners.length > 1
            ? '<script>(function(){var sh=document.getElementById("ncAdBanner"),tr=document.getElementById("ncAdTrack"),pr=document.getElementById("ncAdPrev"),nx=document.getElementById("ncAdNext"),dots=document.querySelectorAll("#ncAdDots .ad-banner-dot");if(!sh||!tr)return;var n=' + adBanners.length + ',idx=0,dir=sh.getAttribute("data-dir")==="rtl"?-1:1,iv=parseInt(sh.getAttribute("data-interval"),10)||5000,pause=sh.getAttribute("data-pause")==="1",tm=null,sx=0;'
              + 'function go(i){idx=(i%n+n)%n;tr.style.transform="translateX(-"+(idx*100)+"%)";dots.forEach(function(d,k){d.classList.toggle("active",k===idx);});}'
              + 'function start(){stop();tm=setInterval(function(){go(idx+dir);},iv);}function stop(){if(tm){clearInterval(tm);tm=null;}}'
              + 'if(pr)pr.addEventListener("click",function(){go(idx-1);start();});if(nx)nx.addEventListener("click",function(){go(idx+1);start();});'
              + 'dots.forEach(function(d){d.addEventListener("click",function(){go(parseInt(d.getAttribute("data-idx"),10)||0);start();});});'
              + 'if(pause){sh.addEventListener("mouseenter",stop);sh.addEventListener("mouseleave",start);}'
              + 'sh.addEventListener("touchstart",function(e){sx=e.touches[0].clientX;},{passive:true});'
              + 'sh.addEventListener("touchend",function(e){var dx=e.changedTouches[0].clientX-sx;if(Math.abs(dx)>40){go(idx+(dx<0?1:-1));start();}},{passive:true});'
              + 'start();})();</script>'
            : '')
        : '';

      const featuredCats = isHomeRoot && design.featuredCategoriesEnabled !== false
        ? (Array.isArray(design.categories) ? design.categories : [])
          .filter((c) => c && c.featured === true)
          .slice()
          .sort((a, b) => (Number(a.featured_order) || 99) - (Number(b.featured_order) || 99))
        : [];
      const featCatColor = /^#[0-9a-fA-F]{3,8}$/.test(String(design.categoryTextColor || '')) ? String(design.categoryTextColor) : '';
      const featCatFontPx = Math.max(12, Math.min(20, Math.trunc(Number(design.categoryFontSize) || 14)));
      const featTitle = String(design.featuredCategoriesTitle || 'Featured Categories').trim() || 'Featured Categories';
      const featHtml = (isHomeRoot && design.featuredCategoriesEnabled !== false && featuredCats.length > 0)
        ? '<section class="feat-cats" id="ncFeatCats" data-auto="' + (design.featuredCategoriesAutoSlide === true ? '1' : '0') + '" style="--cat-font-size:' + featCatFontPx + 'px' + (featCatColor ? ';--cat-color:' + featCatColor : '') + '" aria-label="' + escHtml(featTitle) + '">'
          + '<div class="feat-cats-head"><h2>' + escHtml(featTitle) + '</h2>'
          + '<div class="feat-cats-arrows"><button type="button" class="cat-arrow" id="ncFeatPrev" aria-label="Scroll featured categories left">&#8249;</button><button type="button" class="cat-arrow" id="ncFeatNext" aria-label="Scroll featured categories right">&#8250;</button></div></div>'
          + '<div class="feat-cats-track" id="ncFeatTrack">'
          + featuredCats.map((cat) => {
            const img = safeUrl(cat.featured_image || cat.icon_image || '');
            const ico = String(cat.icon_name || '').trim();
            const fMode = ['icon', 'icon_text', 'image', 'image_text'].includes(String(cat.featured_display_mode || ''))
              ? String(cat.featured_display_mode)
              : (img ? (cat.featured_show_name !== false ? 'image_text' : 'image') : (cat.featured_show_name !== false ? 'icon_text' : 'icon'));
            const wantsImg = (fMode === 'image' || fMode === 'image_text') && Boolean(img);
            const wantsName = fMode === 'icon_text' || fMode === 'image_text';
            const fLabel = String(cat.featured_label || cat.name || '').trim() || cat.name;
            const fPos = ['top', 'bottom', 'left', 'right'].includes(String(cat.featured_icon_position || '').toLowerCase())
              ? String(cat.featured_icon_position).toLowerCase()
              : 'top';
            const fIconPx = Math.max(24, Math.min(120, Math.trunc(Number(cat.featured_icon_size) || 64)));
            const fSize = cat.featured_text_size === 'small' ? '0.78rem' : (cat.featured_text_size === 'large' ? '1.05rem' : (featCatFontPx + 'px'));
            const fColor = /^#[0-9a-fA-F]{3,8}$/.test(String(cat.featured_text_color || '')) ? cat.featured_text_color : featCatColor;
            const fWeight = cat.featured_text_bold === true ? '700' : '500';
            const media = wantsImg
              ? '<img src="' + escHtml(img) + '" alt="' + escHtml(fLabel) + '" loading="lazy" />'
              : escHtml(ico || fLabel.charAt(0).toUpperCase());
            return '<a class="feat-cat-card" data-feat-mode="' + fMode + '" data-icon-pos="' + fPos + '" style="--feat-icon-size:' + fIconPx + 'px" href="/category/' + encodeURIComponent(cat.id) + '">'
              + '<div class="feat-cat-media' + (wantsImg ? '' : ' is-icon') + '">' + media + '</div>'
              + (wantsName
                ? '<span class="feat-cat-name" style="font-size:' + fSize + ';font-weight:' + fWeight + (fColor ? ';color:' + fColor : '') + '">' + escHtml(fLabel) + '</span>'
                : '')
              + '</a>';
          }).join('')
          + '</div></section>'
          + '<script>(function(){var sec=document.getElementById("ncFeatCats"),tr=document.getElementById("ncFeatTrack"),pr=document.getElementById("ncFeatPrev"),nx=document.getElementById("ncFeatNext");if(!sec||!tr)return;if(pr)pr.addEventListener("click",function(){tr.scrollBy({left:-260,behavior:"smooth"});});if(nx)nx.addEventListener("click",function(){tr.scrollBy({left:260,behavior:"smooth"});});if(sec.getAttribute("data-auto")==="1"){setInterval(function(){if(tr.scrollLeft+tr.clientWidth>=tr.scrollWidth-4){tr.scrollTo({left:0,behavior:"smooth"});}else{tr.scrollBy({left:160,behavior:"smooth"});}},3500);}})();</script>'
        : '';

      const renderHomePageSlot = (list) => (list.length
        ? '<section class="home-page-slot">' + list.map((pg) => (
          '<a class="home-page-card" href="/category/' + encodeURIComponent(pg.category || 'general') + '/' + encodeURIComponent(pg.slug) + '">'
          + '<strong>' + escHtml(pg.title || pg.slug) + '</strong>'
          + (pg.seoDescription ? '<p class="muted" style="margin:6px 0 0">' + escHtml(pg.seoDescription) + '</p>' : '')
          + '</a>'
        )).join('') + '</section>'
        : '');

      // Custom Homepage Rows (Homepage only; falls back cleanly to standard grid if none active/matching)
      let feedHtml = '';
      if (isHomeRoot && Array.isArray(design.homepageRows) && design.homepageRows.length > 0) {
        const postLookup = new Map();
        for (let i = 0; i < posts.length; i += 1) {
          const p = posts[i];
          if (p.id) postLookup.set(String(p.id), p);
          if (p.slug) postLookup.set(String(p.slug), p);
        }
        const styleClass = design.postStyle === 'boxed' ? 'grid-boxed' : 'grid-seamless';
        const rowHtmlParts = [];
        for (let rIdx = 0; rIdx < design.homepageRows.length; rIdx += 1) {
          const row = design.homepageRows[rIdx];
          if (!row || row.enabled === false) continue;
          const rowPosts = [];
          const seenInRow = new Set();
          const pids = Array.isArray(row.post_ids) ? row.post_ids : [];
          for (let j = 0; j < pids.length; j += 1) {
            const found = postLookup.get(String(pids[j]));
            if (!found) continue;
            const key = String(found.id || found.slug || '');
            if (!key || seenInRow.has(key)) continue;
            seenInRow.add(key);
            rowPosts.push(found);
          }
          if (rowPosts.length === 0) continue;
          const rTitle = String(row.title || '').trim();
          const isSlider = row.mode === 'slider';
          const ivMs = ([3, 5, 7].includes(Number(row.interval_sec)) ? Number(row.interval_sec) : 5) * 1000;
          const safeRowId = 'ncHRow_' + String(row.id || rIdx).replace(/[^a-zA-Z0-9_-]/g, '');
          const headHtml = (rTitle || (isSlider && rowPosts.length > 1))
            ? '<div class="hrow-head">'
              + (rTitle ? '<h2>' + escHtml(rTitle) + '</h2>' : '<span></span>')
              + (isSlider && rowPosts.length > 1
                ? '<div class="hrow-arrows">'
                  + '<button type="button" class="cat-arrow hrow-prev" aria-label="Scroll row left">&#8249;</button>'
                  + '<button type="button" class="cat-arrow hrow-next" aria-label="Scroll row right">&#8250;</button>'
                  + '</div>'
                : '')
              + '</div>'
            : '';
          const bodyRowHtml = isSlider
            ? '<div class="hrow-track ' + styleClass + '">' + rowPosts.map((p, idx) => renderCardHtml(p, idx)).join('') + '</div>'
            : '<div class="grid ' + styleClass + '">' + rowPosts.map((p, idx) => renderCardHtml(p, idx)).join('') + '</div>';
          rowHtmlParts.push(
            '<section class="hrow-section" id="' + safeRowId + '"'
            + (isSlider ? ' data-hrow-slider="1" data-auto="' + (row.auto_slide === true ? '1' : '0') + '" data-interval="' + ivMs + '"' : '')
            + '>' + headHtml + bodyRowHtml + '</section>'
          );
        }
        if (rowHtmlParts.length > 0) {
          feedHtml = rowHtmlParts.join('')
            + '<script>(function(){var secs=document.querySelectorAll("section[data-hrow-slider=\\"1\\"]");secs.forEach(function(sec){var tr=sec.querySelector(".hrow-track"),pr=sec.querySelector(".hrow-prev"),nx=sec.querySelector(".hrow-next");if(!tr)return;var step=function(){return Math.max(200,tr.clientWidth);};if(pr)pr.addEventListener("click",function(){tr.scrollBy({left:-step(),behavior:"smooth"});});if(nx)nx.addEventListener("click",function(){tr.scrollBy({left:step(),behavior:"smooth"});});if(sec.getAttribute("data-auto")==="1"){var iv=parseInt(sec.getAttribute("data-interval"),10)||5000,tm=null;var start=function(){stop();tm=setInterval(function(){if(tr.scrollLeft+tr.clientWidth>=tr.scrollWidth-4){tr.scrollTo({left:0,behavior:"smooth"});}else{tr.scrollBy({left:step(),behavior:"smooth"});}},iv);};var stop=function(){if(tm){clearInterval(tm);tm=null;}};sec.addEventListener("mouseenter",stop);sec.addEventListener("mouseleave",start);start();}});})();</script>';
        }
      }
      if (!feedHtml) {
        feedHtml = renderCards(posts, (isShop || selectedCat) ? 'No posts published yet.' : '', design);
      }

      const matched = design.categories.filter((cat) => cat.id === selectedCat)[0];
      const trimmedSite = String(design.siteName || '').trim();
      const trimmedTag = String(design.tagline || '').trim();
      const heading = isShop
        ? 'Products'
        : (selectedCat ? (matched && matched.name ? matched.name : selectedCat) : (design.showHeroHeading === true ? trimmedSite : ''));
      const hero = (heading || trimmedTag)
        ? '<section class="hero">'
          + (heading ? '<h1>' + escHtml(heading) + '</h1>' : '')
          + (trimmedTag ? '<p>' + escHtml(trimmedTag) + '</p>' : '')
          + '</section>'
        : '';
      const pageTitle = isShop
        ? withSiteTitle('Products', design, publicHost)
        : (selectedCat ? withSiteTitle(heading, design, publicHost) : withSiteTitle('', design, publicHost));
      const categoryDescription = selectedCat && matched && matched.description
        ? stripPlainExcerpt(matched.description, 160)
        : '';
      const categoryJsonLd = selectedCat
        ? {
            '@context': 'https://schema.org',
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: trimmedSite || 'Home', item: publicOrigin + '/' },
              { '@type': 'ListItem', position: 2, name: heading || selectedCat, item: publicOrigin + url.pathname },
            ],
          }
        : null;
      return htmlResponse(renderLayout({
        title: pageTitle,
        description: categoryDescription || undefined,
        hostname: publicHost,
        origin: publicOrigin,
        design: design,
        loginHref: loginHref,
        activeUser: Boolean(sessionToken),
        userInfo: sessionInfo,
        activeCat: selectedCat,
        siteType: siteType,
        ogType: 'website',
        canonical: publicOrigin + url.pathname,
        jsonLd: categoryJsonLd,
        body: adBannerHtml + featHtml + renderHomePageSlot(pagesBelowBanner) + hero + feedHtml + renderHomePageSlot(pagesBelowGrid),
      }));
    }

    // ---- single post: /category/:cat/:slug (new keys) and legacy /post/:slug ----
    if (url.pathname.startsWith('/category/') || url.pathname.startsWith('/post/')) {
      const parts = url.pathname.split('/').filter(Boolean);
      const isLegacy = parts[0] === 'post';
      const category = isLegacy ? '' : decodeURIComponent(parts[1] || '');
      const slug = decodeURIComponent(isLegacy ? (parts[1] || '') : (parts[2] || '')).trim().toLowerCase();
      if (!slug) return new Response('Not found', { status: 404 });
      const postPath = category
        ? '/api/nc/v1/posts/' + encodeURIComponent(category) + '/' + encodeURIComponent(slug)
        : '/api/nc/v1/posts/' + encodeURIComponent(slug);
      const postRes = await fetchMiddleData(env, postPath, ctx);
      const post = postRes && postRes.post ? postRes.post : null;
      if (!post || String(post.status || 'published').toLowerCase() === 'draft') {
        return htmlResponse(renderLayout({
          title: withSiteTitle('Not found', design, publicHost),
          hostname: publicHost,
          origin: publicOrigin,
          design: design,
          loginHref: loginHref,
          activeUser: Boolean(sessionToken),
          userInfo: sessionInfo,
          siteType: siteType,
          noindex: true,
          body: '<div class="empty">Post not found or currently unavailable.</div>',
        }), 404, { 'cache-control': 'no-store' });
      }
      const buttonsHtml = Array.isArray(post.buttons) && post.buttons.length
        ? '<div class="row" style="margin-top:20px">' + post.buttons.map((button) => (
          '<a class="btn-primary" href="' + escHtml(safeUrl(button.url)) + '" target="_blank" rel="noopener noreferrer">' + escHtml(button.label) + '</a>'
        )).join('') + '</div>'
        : '';
      // Course posts require student login before opening checkout/course access so purchased course_id attaches to /account/courses.
      const courseTargetPath = post.course_id ? '/account/course/' + encodeURIComponent(post.course_id) : '';
      const courseLoginHref = (() => {
        if (!courseTargetPath) return loginHref;
        const base = String(loginHref || '/login');
        const sep = base.indexOf('?') >= 0 ? '&' : '?';
        return base + sep + 'return_to=' + encodeURIComponent(publicOrigin + courseTargetPath);
      })();
      const accessHtml = post.course_id
        ? '<div class="row" style="margin-top:16px"><a class="btn-primary" href="'
          + escHtml(sessionToken ? courseTargetPath : safeUrl(courseLoginHref))
          + '">' + (sessionToken ? 'Buy / Access Course' : 'Sign In to Buy / Access Course') + '</a></div>'
        : '';
      const thumb = postThumb(post);
      const clampVideoRadius = (val) => {
        const n = Number(val);
        if (!Number.isFinite(n)) return 0;
        return Math.max(0, Math.min(40, Math.round(n)));
      };
      const safeHttpsOnly = (val) => {
        const raw = String(val === null || val === undefined ? '' : val).trim();
        if (!raw) return '';
        try {
          const parsed = new URL(raw);
          return parsed.protocol === 'https:' ? parsed.toString() : '';
        } catch (e) {
          return '';
        }
      };
      const isDirectVideo = (val) => {
        if (!val) return false;
        try {
          const p = new URL(val).pathname.toLowerCase();
          return p.endsWith('.mp4') || p.endsWith('.webm') || p.indexOf('/videos/') !== -1;
        } catch (e) {
          return false;
        }
      };
      const getSafeVideoEmbedUrl = (val) => {
        if (!val) return '';
        try {
          const u = new URL(val);
          if (u.protocol !== 'https:') return '';
          const h = u.hostname.toLowerCase().replace(/^www\./, '');
          if (h === 'youtu.be') {
            const id = u.pathname.replace(/^\/+/, '').split('/')[0];
            return /^[a-zA-Z0-9_-]{6,20}$/.test(id) ? 'https://www.youtube-nocookie.com/embed/' + id : '';
          }
          if (h === 'youtube.com' || h === 'm.youtube.com') {
            const v = u.searchParams.get('v');
            if (v && /^[a-zA-Z0-9_-]{6,20}$/.test(v)) return 'https://www.youtube-nocookie.com/embed/' + v;
            const em = /^\/(?:embed|shorts|live)\/([a-zA-Z0-9_-]{6,20})/.exec(u.pathname);
            if (em) return 'https://www.youtube-nocookie.com/embed/' + em[1];
          }
          if (h === 'vimeo.com') {
            const vm = /^\/(\d{5,15})/.exec(u.pathname);
            if (vm) return 'https://player.vimeo.com/video/' + vm[1];
          }
          return '';
        } catch (e) {
          return '';
        }
      };
      const promoVideoUrl = safeHttpsOnly(post.video_url);
      const promoIsDirect = isDirectVideo(promoVideoUrl);
      const promoEmbedUrl = !promoIsDirect ? getSafeVideoEmbedUrl(promoVideoUrl) : '';
      const promoPoster = safeHttpsOnly(post.video_thumbnail || thumb);
      const promoRadius = clampVideoRadius(post.video_radius);
      const promoVideoHtml = promoVideoUrl
        ? (promoIsDirect
          ? '<video class="post-video" controls preload="metadata"'
            + (promoPoster ? ' poster="' + escHtml(promoPoster) + '"' : '')
            + ' style="border-radius:' + promoRadius + 'px"'
            + ' src="' + escHtml(promoVideoUrl) + '"></video>'
          : '<div class="post-ext-video"><a href="' + escHtml(promoVideoUrl) + '" target="_blank" rel="noopener noreferrer">' + escHtml(promoVideoUrl) + '</a>'
            + (promoEmbedUrl ? '<div class="sa-video-embed"><iframe src="' + escHtml(promoEmbedUrl) + '" title="Embedded video" loading="lazy" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>' : '')
            + '</div>')
        : '';
      // Prompt 6 showcase blocks reference real catalog rows by slug. Resolve
      // them from the public posts index so cards show real title/price/rating
      // (never invented values). Falls back to an empty map on any failure.
      let catalogBySlug = {};
      if (Array.isArray(post.design_blocks) && post.design_blocks.length) {
        try {
          const catalogRes = await fetchMiddleData(env, '/api/nc/v1/posts', ctx);
          const catalogPosts = catalogRes && Array.isArray(catalogRes.posts) ? catalogRes.posts : [];
          for (const item of catalogPosts) {
            if (item && item.slug) catalogBySlug[String(item.slug)] = item;
          }
        } catch (e) {
          catalogBySlug = {};
        }
      }
      const variantListRaw = Array.isArray(post.variants) ? post.variants : [];
      const hasVariants = variantListRaw.length > 0;
      const safeJsonEmbed = (obj) => JSON.stringify(obj)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
      let variantShowcaseHtml = '';
      if (hasVariants) {
        const cleanVariants = variantListRaw.slice(0, 30).map((v, idx) => ({
          id: String((v && v.id) || ('v-' + (idx + 1))).slice(0, 48),
          label: String((v && v.label) || ('Option ' + (idx + 1))).slice(0, 80),
          image_url: safeHttpsOnly(v && v.image_url),
          price: Number.isFinite(Number(v && v.price)) && Number(v && v.price) >= 0 ? Number(v.price) : (Number(post.price) || 0),
          sizes: Array.isArray(v && v.sizes) ? v.sizes.slice(0, 20).map((s) => (
            typeof s === 'string'
              ? { size: s.slice(0, 24) }
              : {
                  size: String((s && s.size) || '').slice(0, 24),
                  ...(s && s.price_override !== undefined && s.price_override !== null && s.price_override !== '' && Number.isFinite(Number(s.price_override)) ? { price_override: Number(s.price_override) } : {}),
                  ...(s && s.stock !== undefined && s.stock !== null && s.stock !== '' && Number.isFinite(Number(s.stock)) ? { stock: Math.trunc(Number(s.stock)) } : {}),
                }
          )).filter((s) => s.size) : [],
        }));
        const zonesSrc = post.delivery_zones && typeof post.delivery_zones === 'object' ? post.delivery_zones : {};
        const customZones = Array.isArray(zonesSrc.custom_zones)
          ? zonesSrc.custom_zones
              .filter((z) => z && z.key && z.label)
              .slice(0, 20)
              .map((z) => ({
                key: String(z.key).trim().toLowerCase(),
                label: String(z.label).trim().slice(0, 60),
                fee: Number.isFinite(Number(z.fee)) && Number(z.fee) >= 0 ? Number(z.fee) : 0,
              }))
          : [];
        const zones = {
          inside_dhaka: Number.isFinite(Number(zonesSrc.inside_dhaka)) && Number(zonesSrc.inside_dhaka) >= 0 ? Number(zonesSrc.inside_dhaka) : 70,
          sub_dhaka: Number.isFinite(Number(zonesSrc.sub_dhaka)) && Number(zonesSrc.sub_dhaka) >= 0 ? Number(zonesSrc.sub_dhaka) : 100,
          outside_dhaka: Number.isFinite(Number(zonesSrc.outside_dhaka)) && Number(zonesSrc.outside_dhaka) >= 0 ? Number(zonesSrc.outside_dhaka) : 120,
          ...(customZones.length > 0 ? { custom_zones: customZones } : {}),
        };
        const cFields = Array.isArray(post.customer_fields) && post.customer_fields.length
          ? post.customer_fields.slice(0, 16)
          : [
              { name: 'customer_name', label: 'Your name', type: 'text', required: true, placeholder: 'Full name' },
              { name: 'customer_phone', label: 'Phone number', type: 'tel', required: true, placeholder: '01XXXXXXXXX' },
              { name: 'customer_address', label: 'Delivery address', type: 'textarea', required: true, placeholder: 'House, road, area, district' },
            ];
        const stockSt = ['in_stock', 'low_stock', 'out_of_stock'].includes(String(post.stock_status || '')) ? String(post.stock_status) : 'in_stock';
        const stockLbl = stockSt === 'out_of_stock' ? 'Out of Stock' : (stockSt === 'low_stock' ? 'Low Stock' : 'In Stock');
        const soldText = String(post.sold_badge || '').trim().slice(0, 40);
        const orderVideo = safeHttpsOnly(post.order_video_url);
        const trustPoints = Array.isArray(post.trust_points) ? post.trust_points.map((p) => String(p || '').trim()).filter(Boolean) : [];
        const slideInterval = Number(post.slider_interval_ms) || 0;
        const slidesHtml = cleanVariants.map((v, i) => (
          '<div class="vx-slide">'
          + (v.image_url ? '<img src="' + escHtml(v.image_url) + '" alt="' + escHtml(v.label) + '" loading="' + (i === 0 ? 'eager' : 'lazy') + '" />' : '<span class="muted">' + escHtml(v.label) + '</span>')
          + '<span class="vx-slide-cap">' + escHtml(v.label) + '</span></div>'
        )).join('');
        const dotsHtml = cleanVariants.length > 1
          ? '<div class="vx-dots">' + cleanVariants.map((v, i) => '<button type="button" class="vx-dot' + (i === 0 ? ' active' : '') + '" data-vx-slide="' + i + '" aria-label="' + escHtml(v.label) + '"></button>').join('') + '</div>'
          : '';
        const thumbsHtml = '<div class="vx-thumbs">' + cleanVariants.map((v, i) => (
          '<button type="button" class="vx-thumb' + (i === 0 ? ' active' : '') + '" data-vx-pick="' + i + '">'
          + (v.image_url ? '<img src="' + escHtml(v.image_url) + '" alt="" />' : '')
          + '<span>' + escHtml(v.label) + '</span></button>'
        )).join('') + '</div>';
        const fieldsHtml = cFields.map((f) => {
          const fname = escHtml(String(f.name || '').replace(/[^a-z0-9_]/gi, '_'));
          const flabel = escHtml(String(f.label || f.name || 'Field'));
          const fph = f.placeholder ? ' placeholder="' + escHtml(String(f.placeholder)) + '"' : '';
          const req = f.required ? ' required' : '';
          if (f.type === 'textarea') {
            return '<div class="field"><label for="vxf-' + fname + '">' + flabel + (f.required ? ' *' : '') + '</label><textarea id="vxf-' + fname + '" name="' + fname + '"' + fph + req + '></textarea></div>';
          }
          const t = ['email', 'tel', 'number'].includes(String(f.type || '')) ? String(f.type) : 'text';
          return '<div class="field"><label for="vxf-' + fname + '">' + flabel + (f.required ? ' *' : '') + '</label><input id="vxf-' + fname + '" type="' + t + '" name="' + fname + '"' + fph + req + ' /></div>';
        }).join('');
        const accParts = [];
        if (post.product_details) {
          accParts.push('<details class="vx-acc" open><summary>Product Details</summary><div class="vx-acc-body">' + escHtml(String(post.product_details)) + '</div></details>');
        }
        if (post.show_trust_accordion !== false && trustPoints.length) {
          accParts.push('<details class="vx-acc"><summary>Why Trust Us</summary><ul class="vx-acc-body" style="padding-left:18px;margin:8px 0 0">' + trustPoints.map((tp) => '<li>' + escHtml(tp) + '</li>').join('') + '</ul></details>');
        }
        if (post.order_instructions) {
          accParts.push('<details class="vx-acc"><summary>Order Instructions</summary><div class="vx-acc-body">' + escHtml(String(post.order_instructions)) + '</div></details>');
        }
        if (orderVideo) {
          accParts.push('<details class="vx-acc"><summary>Watch Order Video</summary><div class="vx-acc-body"><a class="btn-ghost" href="' + escHtml(orderVideo) + '" target="_blank" rel="noopener noreferrer">Open Video Guide</a></div></details>');
        }
        const safePayUrl = safeHttpsOnly(post.pay_url || '');
        const vxConfig = {
          base_price: Number(post.price) || 0,
          advance_amount: String(post.product_type || '') === 'physical_advance' ? (Number(post.advance_amount) || 0) : 0,
          slider_interval_ms: slideInterval,
          delivery_zones: zones,
          variants: cleanVariants,
          link_id: String(post.link_id || ''),
          pay_url: safePayUrl,
          stock_status: stockSt,
          currency: 'BDT',
        };
        variantShowcaseHtml = '<section class="vx-wrap" id="sa-vx-root">'
          + '<div class="vx-gallery" id="sa-vx-gallery"><div class="vx-track" id="sa-vx-track">' + slidesHtml + '</div>' + dotsHtml + '</div>'
          + thumbsHtml
          + '<div class="vx-badges">'
          + (soldText ? '<span class="vx-badge sold">' + escHtml(soldText) + '</span>' : '')
          + '<span class="vx-badge ' + escHtml(stockSt) + '">' + escHtml(stockLbl) + '</span>'
          + '</div>'
          + '<div class="vx-price-row"><span class="vx-price" id="sa-vx-unit-price">৳' + escHtml(String(cleanVariants[0].price)) + '</span><span class="muted" id="sa-vx-active-label">' + escHtml(cleanVariants[0].label) + '</span></div>'
          + '<div id="sa-vx-size-wrap"><div class="muted" style="margin-bottom:6px;font-weight:600">Select Size</div><div class="vx-sizes" id="sa-vx-sizes"></div></div>'
          + '<div class="vx-qty-row">'
          + '<div class="vx-stepper"><button type="button" id="sa-vx-dec" aria-label="Decrease quantity">&minus;</button><span id="sa-vx-qty">1</span><button type="button" id="sa-vx-inc" aria-label="Increase quantity">+</button></div>'
          + '<button type="button" class="btn-ghost" id="sa-vx-add">+ Add to Cart</button>'
          + '</div>'
          + '<div class="vx-multi-box" id="sa-vx-multi-box"><strong>Select Multiple Variants / Sizes</strong><div id="sa-vx-multi-list" class="muted"></div></div>'
          + '<div class="vx-cart" id="sa-vx-cart-box"><strong>Order Items</strong><div id="sa-vx-cart-list" class="muted">Pick a variant &amp; size, or tick items above to add multiple.</div></div>'
          + '<div><div class="muted" style="margin-bottom:6px;font-weight:600">Select Delivery Zone</div><div class="vx-zones" id="sa-vx-zones">'
          + '<button type="button" class="vx-zone active" data-vx-zone="inside_dhaka">Inside Dhaka<strong>৳' + escHtml(String(zones.inside_dhaka)) + '</strong></button>'
          + '<button type="button" class="vx-zone" data-vx-zone="sub_dhaka">Sub-Dhaka<strong>৳' + escHtml(String(zones.sub_dhaka)) + '</strong></button>'
          + '<button type="button" class="vx-zone" data-vx-zone="outside_dhaka">Outside Dhaka<strong>৳' + escHtml(String(zones.outside_dhaka)) + '</strong></button>'
          + customZones.map((cz) => '<button type="button" class="vx-zone" data-vx-zone="' + escHtml(cz.key) + '">' + escHtml(cz.label) + '<strong>৳' + escHtml(String(cz.fee)) + '</strong></button>').join('')
          + '</div></div>'
          + '<div class="vx-summary" id="sa-vx-summary">'
          + '<div class="vx-sum-row"><span>Item Subtotal</span><strong id="sa-vx-items-total">৳0</strong></div>'
          + '<div class="vx-sum-row"><span>Delivery Charge</span><strong id="sa-vx-delivery-fee">৳' + escHtml(String(zones.inside_dhaka)) + '</strong></div>'
          + '<div class="vx-sum-row"><span>Advance</span><strong id="sa-vx-advance">৳0</strong></div>'
          + '<div class="vx-sum-row cod"><span>COD Due</span><strong id="sa-vx-cod-due">৳0</strong></div>'
          + '</div>'
          + accParts.join('')
          + '<form class="vx-form" id="sa-vx-form" novalidate>'
          + '<strong>Order Now</strong>'
          + fieldsHtml
          + '<div class="vx-err" id="sa-vx-err" hidden></div>'
          + '<div class="vx-action-row">'
          + '<button type="button" class="btn-ghost" id="sa-vx-add-bottom">Add to Cart</button>'
          + '<button type="submit" class="btn-primary" id="sa-vx-submit"' + (stockSt === 'out_of_stock' ? ' disabled' : '') + '>' + (stockSt === 'out_of_stock' ? 'Out of Stock' : 'Order Now') + '</button>'
          + '</div>'
          + '</form>'
          + '<script type="application/json" id="sa-variant-data">' + safeJsonEmbed(vxConfig) + '</script>'
          + '<script>(function(){'
          + 'var cfg=JSON.parse(document.getElementById("sa-variant-data").textContent||"{}");'
          + 'var vs=Array.isArray(cfg.variants)?cfg.variants:[];if(!vs.length)return;'
          + 'var idx=0,sizeIdx=0,qty=1,zone="inside_dhaka",cart=[],timer=null,paused=false;'
          + 'var track=document.getElementById("sa-vx-track"),gallery=document.getElementById("sa-vx-gallery");'
          + 'var sizesBox=document.getElementById("sa-vx-sizes"),sizeWrap=document.getElementById("sa-vx-size-wrap");'
          + 'var priceEl=document.getElementById("sa-vx-unit-price"),lblEl=document.getElementById("sa-vx-active-label");'
          + 'var qtyEl=document.getElementById("sa-vx-qty"),cartEl=document.getElementById("sa-vx-cart-list"),multiEl=document.getElementById("sa-vx-multi-list");'
          + 'var errEl=document.getElementById("sa-vx-err");'
          + 'function fmt(n){return "\\u09f3"+String(Math.round((Number(n)||0)*100)/100);}'
          + 'function unitPrice(v,s){if(s&&typeof s.price_override==="number"&&isFinite(s.price_override))return s.price_override;return Number(v.price||cfg.base_price||0);}'
          + 'function activeSize(v){return (v.sizes&&v.sizes.length)?(v.sizes[sizeIdx]||v.sizes[0]):null;}'
          + 'function cartIndex(vid,sz){for(var k=0;k<cart.length;k++){if(cart[k].variant_id===vid&&cart[k].size===(sz||""))return k;}return -1;}'
          + 'function setActive(i,manual){idx=(i+vs.length)%vs.length;sizeIdx=0;if(track)track.style.transform="translateX(-"+(idx*100)+"%)";'
          + 'document.querySelectorAll("[data-vx-slide]").forEach(function(d){d.classList.toggle("active",Number(d.getAttribute("data-vx-slide"))===idx);});'
          + 'document.querySelectorAll("[data-vx-pick]").forEach(function(t){t.classList.toggle("active",Number(t.getAttribute("data-vx-pick"))===idx);});'
          + 'renderSelection();if(manual)resetTimer();}'
          + 'function renderSelection(){var v=vs[idx];if(!v)return;var s=activeSize(v);'
          + 'if(priceEl)priceEl.textContent=fmt(unitPrice(v,s));if(lblEl)lblEl.textContent=v.label+(s?(" · "+s.size):"");'
          + 'if(sizesBox){while(sizesBox.firstChild)sizesBox.removeChild(sizesBox.firstChild);'
          + 'if(!v.sizes||!v.sizes.length){if(sizeWrap)sizeWrap.hidden=true;}else{if(sizeWrap)sizeWrap.hidden=false;'
          + 'v.sizes.forEach(function(sz,si){var b=document.createElement("button");b.type="button";'
          + 'b.className="vx-size"+(si===sizeIdx?" active":"");b.textContent=sz.size;'
          + 'if(sz.stock===0)b.disabled=true;b.addEventListener("click",function(){sizeIdx=si;renderSelection();});'
          + 'sizesBox.appendChild(b);});}}renderSummary();}'
          + 'function buildCatalogRows(){var rows=[];vs.forEach(function(v){if(v.sizes&&v.sizes.length){v.sizes.forEach(function(s){if(s.stock===0)return;rows.push({variant_id:v.id,label:v.label,image_url:v.image_url||"",size:s.size,unit_price:unitPrice(v,s)});});}else{rows.push({variant_id:v.id,label:v.label,image_url:v.image_url||"",size:"",unit_price:unitPrice(v,null)});}});return rows;}'
          + 'function renderMultiList(){if(!multiEl)return;while(multiEl.firstChild)multiEl.removeChild(multiEl.firstChild);'
          + 'var rows=buildCatalogRows();'
          + 'var multiBox=document.getElementById("sa-vx-multi-box");if(multiBox)multiBox.hidden=rows.length<2;'
          + 'rows.forEach(function(r){var ci=cartIndex(r.variant_id,r.size);var selected=ci>=0;var itemQty=selected?cart[ci].qty:1;'
          + 'var el=document.createElement("div");el.className="vx-multi-row"+(selected?" selected":"");'
          + 'var cb=document.createElement("input");cb.type="checkbox";cb.className="vx-multi-check";cb.checked=selected;cb.setAttribute("aria-label","Select "+r.label+(r.size?" "+r.size:""));'
          + 'cb.addEventListener("change",function(){var fi=cartIndex(r.variant_id,r.size);if(cb.checked){if(fi<0)cart.push({variant_id:r.variant_id,label:r.label,image_url:r.image_url,size:r.size,qty:1,unit_price:r.unit_price});}else if(fi>=0){cart.splice(fi,1);}renderCart();});el.appendChild(cb);'
          + 'if(r.image_url){var im=document.createElement("img");im.src=r.image_url;im.alt=r.label;im.className="vx-multi-thumb";el.appendChild(im);}'
          + 'var info=document.createElement("div");info.className="vx-multi-info";'
          + 'var st=document.createElement("strong");st.textContent=r.label+(r.size?(" · Size "+r.size):"");info.appendChild(st);'
          + 'var pr=document.createElement("span");pr.className="muted";pr.textContent=fmt(r.unit_price);info.appendChild(pr);el.appendChild(info);'
          + 'var step=document.createElement("div");step.className="vx-inline-step";'
          + 'var dec=document.createElement("button");dec.type="button";dec.textContent="\\u2212";dec.setAttribute("aria-label","Decrease quantity");'
          + 'var qv=document.createElement("span");qv.textContent=String(itemQty);'
          + 'var inc=document.createElement("button");inc.type="button";inc.textContent="+";inc.setAttribute("aria-label","Increase quantity");'
          + 'dec.addEventListener("click",function(){var fi=cartIndex(r.variant_id,r.size);if(fi>=0){if(cart[fi].qty>1){cart[fi].qty-=1;}else{cart.splice(fi,1);}renderCart();}});'
          + 'inc.addEventListener("click",function(){var fi=cartIndex(r.variant_id,r.size);if(fi>=0){cart[fi].qty=Math.min(99,cart[fi].qty+1);}else{cart.push({variant_id:r.variant_id,label:r.label,image_url:r.image_url,size:r.size,qty:1,unit_price:r.unit_price});}renderCart();});'
          + 'step.appendChild(dec);step.appendChild(qv);step.appendChild(inc);el.appendChild(step);multiEl.appendChild(el);});}'
          + 'function currentSelectionItem(){var v=vs[idx];var s=activeSize(v);return {variant_id:v.id,label:v.label,image_url:v.image_url||"",size:s?s.size:"",qty:qty,unit_price:unitPrice(v,s)};}'
          + 'function addCurrentToCart(){var it=currentSelectionItem();var found=cartIndex(it.variant_id,it.size);'
          + 'if(found>=0){cart[found].qty=Math.min(99,cart[found].qty+it.qty);}else{cart.push(it);}qty=1;if(qtyEl)qtyEl.textContent="1";renderCart();}'
          + 'function effectiveItems(){return cart.length?cart:[currentSelectionItem()];}'
          + 'function renderCart(){if(!cartEl)return;while(cartEl.firstChild)cartEl.removeChild(cartEl.firstChild);'
          + 'if(!cart.length){var p=document.createElement("div");p.className="muted";p.textContent="Selected item will be ordered automatically, or tick/add multiple items above.";cartEl.appendChild(p);renderMultiList();renderSummary();return;}'
          + 'cart.forEach(function(it,ci){var row=document.createElement("div");row.className="vx-cart-item";'
          + 'if(it.image_url){var im=document.createElement("img");im.src=it.image_url;im.alt=it.label;row.appendChild(im);}'
          + 'var m=document.createElement("div");m.className="vx-cart-meta";'
          + 'var st=document.createElement("strong");st.textContent=it.label+(it.size?(" · Size "+it.size):"");m.appendChild(st);'
          + 'var sub=document.createElement("span");sub.className="muted";sub.textContent=it.qty+" × "+fmt(it.unit_price)+" = "+fmt(it.qty*it.unit_price);m.appendChild(sub);row.appendChild(m);'
          + 'var step=document.createElement("div");step.className="vx-inline-step";'
          + 'var dec=document.createElement("button");dec.type="button";dec.textContent="\\u2212";'
          + 'var qv=document.createElement("span");qv.textContent=String(it.qty);'
          + 'var inc=document.createElement("button");inc.type="button";inc.textContent="+";'
          + 'dec.addEventListener("click",function(){if(cart[ci].qty>1){cart[ci].qty-=1;}else{cart.splice(ci,1);}renderCart();});'
          + 'inc.addEventListener("click",function(){cart[ci].qty=Math.min(99,cart[ci].qty+1);renderCart();});'
          + 'step.appendChild(dec);step.appendChild(qv);step.appendChild(inc);row.appendChild(step);'
          + 'var rm=document.createElement("button");rm.type="button";rm.className="btn-ghost btn-sm";rm.textContent="Remove";'
          + 'rm.addEventListener("click",function(){cart.splice(ci,1);renderCart();});row.appendChild(rm);cartEl.appendChild(row);});renderMultiList();renderSummary();}'
          + 'function renderSummary(){var items=effectiveItems();var sub=0;items.forEach(function(it){sub+=(Number(it.unit_price)||0)*(Number(it.qty)||1);});'
          + 'var dz=cfg.delivery_zones||{};var fee=Number(dz[zone]);if(!isFinite(fee)){var cz=(dz.custom_zones||[]).find(function(x){return x&&x.key===zone;});fee=cz?Number(cz.fee||0):0;}var adv=Math.min(Number(cfg.advance_amount||0),sub+fee);var due=Math.max(0,sub+fee-adv);'
          + 'document.getElementById("sa-vx-items-total").textContent=fmt(sub);'
          + 'document.getElementById("sa-vx-delivery-fee").textContent=fmt(fee);'
          + 'document.getElementById("sa-vx-advance").textContent=fmt(adv);'
          + 'document.getElementById("sa-vx-cod-due").textContent=fmt(due);}'
          + 'function resetTimer(){if(timer){clearInterval(timer);timer=null;}var ms=Number(cfg.slider_interval_ms)||0;if(ms>0&&vs.length>1){timer=setInterval(function(){if(!paused)setActive(idx+1,false);},ms);}}'
          + 'if(gallery){gallery.addEventListener("mouseenter",function(){paused=true;});gallery.addEventListener("mouseleave",function(){paused=false;});'
          + 'gallery.addEventListener("touchstart",function(){paused=true;},{passive:true});gallery.addEventListener("touchend",function(){paused=false;},{passive:true});}'
          + 'document.querySelectorAll("[data-vx-slide]").forEach(function(b){b.addEventListener("click",function(){setActive(Number(b.getAttribute("data-vx-slide")),true);});});'
          + 'document.querySelectorAll("[data-vx-pick]").forEach(function(b){b.addEventListener("click",function(){setActive(Number(b.getAttribute("data-vx-pick")),true);});});'
          + 'document.getElementById("sa-vx-dec").addEventListener("click",function(){qty=Math.max(1,qty-1);qtyEl.textContent=String(qty);renderSummary();});'
          + 'document.getElementById("sa-vx-inc").addEventListener("click",function(){qty=Math.min(99,qty+1);qtyEl.textContent=String(qty);renderSummary();});'
          + 'document.getElementById("sa-vx-add").addEventListener("click",addCurrentToCart);'
          + 'var addBottom=document.getElementById("sa-vx-add-bottom");if(addBottom)addBottom.addEventListener("click",addCurrentToCart);'
          + 'document.querySelectorAll("[data-vx-zone]").forEach(function(b){b.addEventListener("click",function(){zone=b.getAttribute("data-vx-zone");'
          + 'document.querySelectorAll("[data-vx-zone]").forEach(function(x){x.classList.toggle("active",x===b);});renderSummary();});});'
          + 'function showErr(t){if(!errEl)return;errEl.textContent=t;errEl.hidden=false;}'
          + 'var form=document.getElementById("sa-vx-form");if(form){form.addEventListener("submit",function(ev){ev.preventDefault();if(errEl)errEl.hidden=true;'
          + 'var items=effectiveItems().map(function(it){return {variant_id:it.variant_id,size:it.size||"",qty:it.qty};});'
          + 'var fd={};new FormData(form).forEach(function(v,k){fd[k]=String(v).trim();});'
          + 'var payUrl=String(cfg.pay_url||"");if(!payUrl){showErr("Payment link is not synced yet. Please try again later.");return;}'
          + 'var btn=document.getElementById("sa-vx-submit");if(btn)btn.disabled=true;'
          + 'try{var u=new URL(payUrl);var parts=u.pathname.split("/").filter(Boolean);var bc=parts[1]||"";var lid=parts[2]||cfg.link_id||"";'
          + 'var sig=u.searchParams.get("sig")||"";var ts=u.searchParams.get("ts")||"";'
          + 'var api=u.origin+"/api/invoices";'
          + 'fetch(api,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({brand_unique_code:bc,link_id:lid,sig:sig,ts:ts,delivery_zone:zone,order_items:items,fields:fd})})'
          + '.then(function(r){return r.json().catch(function(){return {};}).then(function(j){return {ok:r.ok,j:j};});})'
          + '.then(function(res){if(res.ok&&res.j&&res.j.web_url){window.location.href=res.j.web_url;return;}'
          + 'if(res.j&&res.j.message){showErr(res.j.message);if(btn)btn.disabled=false;return;}'
          + 'throw new Error("fallback");})'
          + '.catch(function(){u.searchParams.set("zone",zone);u.searchParams.set("cart",JSON.stringify(items));window.location.href=u.toString();});'
          + '}catch(e){showErr("Unable to open checkout.");if(btn)btn.disabled=false;}});}'
          + 'renderSelection();renderCart();resetTimer();})();</script>'
          + '</section>';
      }
      const wishlistBtnHtml = siteType === 'ecommerce'
        ? '<button type="button" class="wishlist-btn" id="sa-wl-btn" data-wl-slug="' + escHtml(String(post.slug || '')) + '" data-wl-category="' + escHtml(String(post.category || 'general')) + '" data-wl-authed="' + (sessionToken ? '1' : '0') + '" data-wl-login="' + escHtml(safeUrl(loginHref)) + '" aria-pressed="false"><span class="heart-ico" aria-hidden="true">&#9825;</span> <span data-wl-label>Save to Wishlist</span></button>'
        : '';
      const viewsBeaconScript = post.show_views !== false && post.slug
        ? '<script>(function(){var s=' + safeJsonEmbed(String(post.slug)) + ';'
          + 'fetch("/__sa_views",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({slug:s})})'
          + '.then(function(r){return r.json().catch(function(){return {};});})'
          + '.then(function(d){if(d&&typeof d.views_count==="number"){var el=document.querySelector("[data-sa-views-slug=\\""+s+"\\"] [data-sa-views-num]");if(el)el.textContent=String(d.views_count);}})'
          + '.catch(function(){});})();</script>'
        : '';
      const wishlistScript = siteType === 'ecommerce'
        ? '<script>(function(){var b=document.getElementById("sa-wl-btn");if(!b)return;'
          + 'var slug=b.getAttribute("data-wl-slug"),cat=b.getAttribute("data-wl-category")||"general",authed=b.getAttribute("data-wl-authed")==="1",login=b.getAttribute("data-wl-login")||"/login";'
          + 'var ico=b.querySelector(".heart-ico"),lbl=b.querySelector("[data-wl-label]"),saved=false;'
          + 'function paint(){b.classList.toggle("saved",saved);b.setAttribute("aria-pressed",saved?"true":"false");if(ico)ico.textContent=saved?"\\u2665":"\\u2661";if(lbl)lbl.textContent=saved?"Saved in Wishlist":"Save to Wishlist";}'
          + 'if(authed){fetch("/__sa_wishlist",{credentials:"same-origin"}).then(function(r){return r.ok?r.json():null;}).then(function(d){if(d&&Array.isArray(d.items)){saved=d.items.some(function(it){return String(it.slug||"").toLowerCase()===String(slug||"").toLowerCase();});paint();}}).catch(function(){});}'
          + 'b.addEventListener("click",function(){if(!authed){window.location.href=login;return;}b.disabled=true;'
          + 'var method=saved?"DELETE":"POST";var url=saved?("/__sa_wishlist?slug="+encodeURIComponent(slug)):"/__sa_wishlist";'
          + 'var opts={method:method,credentials:"same-origin",headers:{"content-type":"application/json"}};'
          + 'if(!saved)opts.body=JSON.stringify({slug:slug,category:cat});'
          + 'fetch(url,opts).then(function(r){if(r.status===401){window.location.href=login;return null;}return r.ok?r.json():null;})'
          + '.then(function(d){if(d&&d.ok){saved=!saved;paint();}b.disabled=false;}).catch(function(){b.disabled=false;});});})();</script>'
        : '';
      const hasRenderedBlocks = Array.isArray(post.design_blocks) && post.design_blocks.length > 0;
      const rawBodyStr = String(post.body || '');
      const hasBodyContent = hasRenderedBlocks || rawBodyStr.trim().length > 0;
      const safePostBodyHtml = (() => {
        if (!rawBodyStr.trim()) return '';
        let html = rawBodyStr
          .replace(/<\s*(script|style|object|embed|applet|form|meta|link|svg|math)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
          .replace(/<\s*(script|style|object|embed|applet|form|meta|link|svg|math)\b[^>]*\/?>/gi, '');
        html = html.replace(/<\s*iframe\b([^>]*)>[\s\S]*?<\s*\/\s*iframe\s*>/gi, (match, attrs) => {
          const srcMatch = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(attrs);
          const src = srcMatch ? srcMatch[1] : '';
          try {
            const parsed = new URL(src);
            const h = parsed.hostname.toLowerCase();
            if (parsed.protocol === 'https:' && (h === 'www.youtube-nocookie.com' || h === 'www.youtube.com' || h === 'player.vimeo.com')) {
              return match;
            }
          } catch (e) {}
          return '';
        });
        html = html.replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
        html = html.replace(/(\b(?:href|src|poster)\s*=\s*["'])\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"']*/gi, '$1#');
        // Bind real course login-gated link or live payment link to inline + Buy / Enroll button blocks.
        const liveBuyHref = post.course_id
          ? (sessionToken ? courseTargetPath : safeUrl(courseLoginHref))
          : (safeHttpsOnly(post.pay_url) || '');
        if (liveBuyHref) {
          html = html.replace(/(<a\b[^>]*\bdata-sa-buy-btn="1"[^>]*\bhref=")[^"]*(")/gi, '$1' + escHtml(liveBuyHref) + '$2');
        }
        return /<[a-z][\s\S]*>/i.test(html) ? html : escHtml(rawBodyStr);
      })();
      const hasInlineImg = /<img\b/i.test(rawBodyStr);
      const isPrivateOrHidden = post.isHidden === true || post.is_private === true;
      const canonicalUrl = publicOrigin + postHref(post);
      const postTargetType = post.is_custom_page === true ? 'page' : 'post';
      const approvedReviews = Array.isArray(post.reviews) ? post.reviews : [];
      const ratingVal = Number(post.rating) || 0;
      const ratingCnt = Math.floor(Number(post.rating_count) || approvedReviews.length || 0);
      const seoMetaDesc = stripPlainExcerpt(post.seoDescription || rawBodyStr || design.tagline || '', 160);
      const seoThumbAbs = safeUrl(post.og_image || thumb || '');
      const isCourseItem = Boolean(post.course_id) || postType(post) === 'course';
      const isArticleItem = post.is_custom_page === true || postType(post) === 'just_form';
      const ogTypeValue = isCourseItem || isArticleItem ? 'article' : 'product';
      const matchedPostCat = (Array.isArray(design.categories) ? design.categories : []).find((c) => c && c.id === post.category);
      const siteBrandName = String(design.siteName || publicHost || 'Store').trim();
      const primarySchema = isCourseItem
        ? {
            '@type': 'Course',
            name: String(post.seoTitle || post.title || ''),
            description: seoMetaDesc,
            url: canonicalUrl,
            ...(seoThumbAbs ? { image: seoThumbAbs } : {}),
            provider: { '@type': 'Organization', name: siteBrandName, sameAs: publicOrigin + '/' },
            ...(Number(post.price) > 0
              ? {
                  offers: {
                    '@type': 'Offer',
                    price: Number(post.price),
                    priceCurrency: 'BDT',
                    availability: 'https://schema.org/InStock',
                    url: canonicalUrl,
                  },
                }
              : {}),
            ...(ratingVal > 0 && ratingCnt > 0
              ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: ratingVal, reviewCount: ratingCnt, bestRating: 5, worstRating: 1 } }
              : {}),
          }
        : (isArticleItem
          ? {
              '@type': 'Article',
              headline: String(post.seoTitle || post.title || ''),
              description: seoMetaDesc,
              url: canonicalUrl,
              mainEntityOfPage: canonicalUrl,
              ...(seoThumbAbs ? { image: seoThumbAbs } : {}),
              publisher: { '@type': 'Organization', name: siteBrandName },
              ...(ratingVal > 0 && ratingCnt > 0
                ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: ratingVal, reviewCount: ratingCnt, bestRating: 5, worstRating: 1 } }
                : {}),
            }
          : {
              '@type': 'Product',
              name: String(post.seoTitle || post.title || ''),
              description: seoMetaDesc,
              url: canonicalUrl,
              ...(seoThumbAbs ? { image: seoThumbAbs } : {}),
              brand: { '@type': 'Brand', name: siteBrandName },
              ...(Number(post.price) > 0
                ? {
                    offers: {
                      '@type': 'Offer',
                      price: Number(post.price),
                      priceCurrency: 'BDT',
                      availability: String(post.stock_status || '') === 'out_of_stock' || Number(post.stock) === 0
                        ? 'https://schema.org/OutOfStock'
                        : 'https://schema.org/InStock',
                      url: canonicalUrl,
                    },
                  }
                : {}),
              ...(ratingVal > 0 && ratingCnt > 0
                ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: ratingVal, reviewCount: ratingCnt, bestRating: 5, worstRating: 1 } }
                : {}),
            });
      const breadcrumbItems = [
        { '@type': 'ListItem', position: 1, name: siteBrandName, item: publicOrigin + '/' },
      ];
      if (post.category && post.category !== 'general') {
        breadcrumbItems.push({
          '@type': 'ListItem',
          position: 2,
          name: (matchedPostCat && matchedPostCat.name) || post.category,
          item: publicOrigin + '/category/' + encodeURIComponent(post.category),
        });
      }
      breadcrumbItems.push({
        '@type': 'ListItem',
        position: breadcrumbItems.length + 1,
        name: String(post.title || post.slug || ''),
        item: canonicalUrl,
      });
      const detailJsonLd = isPrivateOrHidden
        ? null
        : {
            '@context': 'https://schema.org',
            '@graph': [
              primarySchema,
              { '@type': 'BreadcrumbList', itemListElement: breadcrumbItems },
            ],
          };
      const reviewsHtml = post.reviews_enabled !== false
        ? renderReviewsSection({
            targetType: postTargetType,
            targetId: post.slug,
            reviews: approvedReviews,
            averageRating: ratingVal,
            reviewCount: ratingCnt,
            enabled: true,
            sessionToken: sessionToken,
            loginHref: loginHref,
          })
        : '';
      return htmlResponse(renderLayout({
        title: withSiteTitle(post.seoTitle || post.title, design, publicHost),
        description: seoMetaDesc,
        hostname: publicHost,
        origin: publicOrigin,
        design: design,
        loginHref: loginHref,
        activeUser: Boolean(sessionToken),
        userInfo: sessionInfo,
        siteType: siteType,
        post: post,
        ogType: ogTypeValue,
        noindex: isPrivateOrHidden,
        canonical: canonicalUrl,
        jsonLd: detailJsonLd,
        body: '<article class="post-box">'
          + promoVideoHtml
          + (!hasVariants && !promoIsDirect && !hasInlineImg && thumb ? '<img class="post-cover" src="' + escHtml(safeUrl(thumb)) + '" alt="' + escHtml(post.title) + '" />' : '')
          + (!hasBodyContent && post.title ? '<h1>' + escHtml(post.title) + '</h1>' : '')
          + '<div class="post-meta-bar">'
          + authenticityBadge(post)
          + stockBadge(post)
          + ratingBadge(post)
          + viewsBadge(post, true)
          + wishlistBtnHtml
          + '</div>'
          + (!hasVariants && Number(post.price) > 0 ? '<p class="price">' + escHtml(post.price) + '</p>' : '')
          + variantShowcaseHtml
          + (hasRenderedBlocks
            ? renderDesignBlocks(post, catalogBySlug)
            : '<div class="post-rich-body" style="white-space:pre-wrap">' + safePostBodyHtml + '</div>')
          + accessHtml
          + buttonsHtml
          + reviewsHtml
          + viewsBeaconScript
          + wishlistScript
          + '</article>',
      }), 200, { 'cache-control': isPrivateOrHidden ? 'no-store' : 'public, max-age=120' });
    }

    return new Response('Not found', { status: 404 });
}
`;

// ---------------------------------------------------------------------------
// Automatic AI agent widget (no <script> on the customer's side)
//
// On EVERY HTML render this Worker checks BRAND_KV / SOCIAL_AGENT_WEBSITE_SERVICE_KV:
//   * the brand's `agent_web` config (`enabled`, `name`, `color`, `greeting`, `position`)
//   * the request hostname is registered for that brand
//   * the AI service is ON and the wallet has credits (`> 0`)
// Only when ALL conditions are true is the floating widget (Text + Voice + product
// cards) injected before </body>. OFF / 0 credits renders NOTHING.
//
// The widget talks to the same origin (`/__sa_ai/message`, `/__sa_ai/voice`); this Worker
// proxies those to socialagent-ai-worker with its own per-brand `AI_PROXY_SECRET`.
// ---------------------------------------------------------------------------

const RUNTIME_SOURCE_AGENT = String.raw`
const AGENT_CACHE = new Map();
const AGENT_CACHE_MS = 60 * 1000;

async function readKvJsonLocal(kv, key) {
  if (!kv || typeof kv.get !== 'function' || !key) return null;
  try {
    const raw = await kv.get(key);
    if (!raw) return null;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (e) {
    return null;
  }
}

async function agentHostMatches(env, host, brandCode, config, owner, brandId) {
  if (env.SA_AGENT_HOST_ANY === 'true') return true;
  const wanted = String(host || '').trim().toLowerCase();
  if (!wanted || !brandCode) return false;
  const declared = String(config.hostname || config.domain || '').trim().toLowerCase();
  if (declared && declared === wanted) return true;
  const kv = env.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  const scoped = await readKvJsonLocal(kv, 'section:site:hostname:' + wanted);
  if (scoped && String(scoped.brand_unique_code || '') === brandCode) return true;
  if (scoped && String(scoped.brand_id || '') && String(scoped.brand_id) === String(brandId || '')) return true;
  const flat = await readKvJsonLocal(kv, wanted);
  if (flat && String(flat.brand_unique_code || '') === brandCode) return true;
  if (owner && brandId) {
    const settings = await readKvJsonLocal(kv, 'section:site:' + String(owner).toLowerCase() + ':' + brandId + ':settings');
    const domains = [settings && settings.domain, settings && settings.subdomain]
      .map((value) => String(value || '').trim().toLowerCase())
      .filter(Boolean);
    if (domains.indexOf(wanted) !== -1) return true;
  }
  return false;
}

async function hmacHexLocal(secret, text) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(String(secret)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(String(text)));
  const bytes = new Uint8Array(signature);
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

// Signed call to socialagent-ai-worker: service binding when available, otherwise the
// public /api/ai route (the request itself is HMAC-signed, so it is never open).
async function agentProxy(env, path, action, payload) {
  const secret = String(env.AI_PROXY_SECRET || env.HMAC_SECRET || '');
  if (secret.length < 32) return { ok: false, status: 0, error: 'ai_proxy_secret_missing', data: {} };
  const body = JSON.stringify(payload || {});
  const brand = String((payload && payload.brand) || '');
  const ts = String(Math.floor(Date.now() / 1000));
  const signature = await hmacHexLocal(secret, 'ai|' + action + '|' + brand + '|' + ts + '|' + body);
  const headers = {
    'content-type': 'application/json',
    'x-ai-action': action,
    'x-ai-brand': brand,
    'x-ai-timestamp': ts,
    'x-ai-signature': signature,
  };
  try {
    let response = null;
    if (env.AI_WORKER && typeof env.AI_WORKER.fetch === 'function') {
      response = await env.AI_WORKER.fetch(new Request('https://socialagent-ai-worker' + path, {
        method: 'POST',
        headers: headers,
        body: body,
      }));
    } else if (env.AI_WORKER_URL) {
      response = await fetch(String(env.AI_WORKER_URL).replace(/\/+$/, '') + path, {
        method: 'POST',
        headers: headers,
        body: body,
      });
    } else {
      return { ok: false, status: 0, error: 'ai_worker_unavailable', data: {} };
    }
    const data = await response.json().catch(function () { return null; });
    return { ok: response.ok && data && data.ok !== false, status: response.status, error: (data && data.error) || '', data: data || {} };
  } catch (error) {
    return { ok: false, status: 0, error: 'ai_worker_unreachable', data: {} };
  }
}

// Inline widget markup + behaviour (no external <script> on the customer's site).
function agentWidgetScript(cfgJson) {
  return '(function(){var C=' + cfgJson + ';'
    + 'var fab=document.getElementById("sa-ai-fab"),box=document.getElementById("sa-ai-box"),log=document.getElementById("sa-ai-log");'
    + 'if(!fab||!box||window.__saAiOn)return;window.__saAiOn=1;'
    + 'box.querySelector("#sa-ai-top span").textContent=C.name;'
    + 'var hist=[];var guestId="";try{guestId=localStorage.getItem("sa_guest_session")||"";if(!guestId){guestId="g-"+Math.random().toString(36).slice(2)+Date.now().toString(36);localStorage.setItem("sa_guest_session",guestId);}}catch(e){guestId="g-"+Math.random().toString(36).slice(2);}'
    + 'function b(t,w){var d=document.createElement("div");d.className="sa-m "+(w==="u"?"sa-u":"sa-b");d.textContent=t;log.appendChild(d);log.scrollTop=log.scrollHeight;return d;}'
    + 'function av(u,t){var d=document.createElement("div");d.className="sa-m sa-u";var a=document.createElement("audio");a.controls=true;a.src=u;a.style.maxWidth="190px";d.appendChild(a);if(t){var p=document.createElement("div");p.textContent=t;d.appendChild(p);}log.appendChild(d);log.scrollTop=log.scrollHeight;return d;}'
    + 'function cards(ps){if(!ps||!ps.length)return;var h=document.createElement("div");h.className="sa-m sa-b";'
    + 'for(var i=0;i<ps.length;i++){var p=ps[i],c=document.createElement("div");c.className="sa-c";'
    + 'if(p.image){var im=document.createElement("img");im.src=p.image;im.alt=p.name;c.appendChild(im);}'
    + 'var t=document.createElement("div");t.textContent=p.name+(p.price>0?" — "+p.price+" "+(p.currency||"BDT"):"");c.appendChild(t);'
    + 'if(p.authenticity){var bd=document.createElement("small");bd.textContent=p.authenticity;c.appendChild(bd);}'
    + 'if(p.link){var a=document.createElement("a");a.href=p.link;a.target="_blank";a.rel="noopener";a.textContent="Order / Pay";c.appendChild(a);}'
    + 'h.appendChild(c);}log.appendChild(h);log.scrollTop=log.scrollHeight;}'
    + 'function post(path,payload){return fetch(path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)}).then(function(r){return r.json();});}'
    + 'fab.addEventListener("click",function(){box.classList.toggle("on");if(box.classList.contains("on")&&!log.childElementCount)b(C.greeting,"b");});'
    + 'box.querySelector("#sa-ai-x").addEventListener("click",function(){box.classList.remove("on");});'
    + 'document.getElementById("sa-ai-frm").addEventListener("submit",function(e){e.preventDefault();var inp=document.getElementById("sa-ai-in");var t=(inp.value||"").trim();if(!t)return;b(t,"u");inp.value="";'
    + 'post("/__sa_ai/message",{text:t,history:hist.slice(-6),guest_session_id:guestId}).then(function(d){var r=(d&&d.reply)||"দুঃখিত, আবার চেষ্টা করুন।";b(r,"b");hist.push({role:"user",content:t});hist.push({role:"assistant",content:r});if(d&&d.products)cards(d.products);}).catch(function(){b("Network error.","b");});});'
    + 'var rec=null,chunks=[],mic=document.getElementById("sa-ai-mic");'
    + 'mic.addEventListener("click",function(){if(rec&&rec.state==="recording"){rec.stop();return;}'
    + 'if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia){b("Voice not supported.","b");return;}'
    + 'navigator.mediaDevices.getUserMedia({audio:true}).then(function(s){rec=new MediaRecorder(s);chunks=[];'
    + 'rec.ondataavailable=function(e){if(e.data&&e.data.size)chunks.push(e.data);};'
    + 'rec.onstop=function(){mic.classList.remove("rec");s.getTracks().forEach(function(t){t.stop();});'
    + 'var bl=new Blob(chunks,{type:rec.mimeType||"audio/webm"}),rd=new FileReader();'
    + 'rd.onloadend=function(){av(URL.createObjectURL(bl),"🎙️ Voice note…");post("/__sa_ai/voice",{audio_base64:String(rd.result||""),mime_type:bl.type,guest_session_id:guestId}).then(function(d){if(d&&d.transcript)b("“"+d.transcript+"”","u");b((d&&d.reply)||"দুঃখিত, আবার চেষ্টা করুন।","b");if(d&&d.products)cards(d.products);}).catch(function(){b("Network error.","b");});};'
    + 'rd.readAsDataURL(bl);};rec.start();mic.classList.add("rec");}).catch(function(){b("Microphone permission denied.","b");});});'
    + '})();';
}

function renderAgentWidgetHtml(config) {
  const color = HEX_COLOR_RE.test(String(config.color || config.themeColor || ''))
    ? String(config.color || config.themeColor)
    : '#10b981';
  const pos = String(config.position || config.widgetPosition || 'right') === 'left' ? 'left' : 'right';
  const name = String(config.name || config.agentName || 'AI Assistant').slice(0, 40);
  const greeting = String(config.greeting || config.welcomeMessage || 'স্বাগতম! কীভাবে সাহায্য করতে পারি?').slice(0, 200);
  const credits = Number(config.credits || 0);
  const cfg = JSON.stringify({ name: name, color: color, position: pos, greeting: greeting, credits: credits });
  return '<div id="sa-ai-widget" data-credits="' + credits + '"></div>'
    + '<style>'
    + '#sa-ai-fab{position:fixed;bottom:20px;' + pos + ':20px;z-index:2147483000;width:56px;height:56px;border-radius:50%;border:0;background:' + color + ';color:#04120c;font-size:22px;cursor:pointer;box-shadow:0 10px 24px rgba(0,0,0,.3)}'
    + '#sa-ai-box{position:fixed;bottom:88px;' + pos + ':20px;z-index:2147483000;width:min(340px,92vw);max-height:68vh;display:none;flex-direction:column;background:#0b1220;color:#e5e7eb;border:1px solid rgba(255,255,255,.12);border-radius:14px;overflow:hidden;font-family:system-ui,sans-serif}'
    + '#sa-ai-box.on{display:flex}'
    + '#sa-ai-top{padding:10px 12px;background:' + color + ';color:#04120c;font-weight:700;display:flex;justify-content:space-between;font-size:13px}'
    + '#sa-ai-log{flex:1;overflow-y:auto;padding:10px;display:flex;flex-direction:column;gap:6px;font-size:12.5px}'
    + '.sa-m{padding:7px 9px;border-radius:10px;max-width:90%;white-space:pre-wrap}'
    + '.sa-b{background:#131c2e;align-self:flex-start}.sa-u{background:#1d4ed8;color:#fff;align-self:flex-end}'
    + '.sa-c{border:1px solid rgba(255,255,255,.14);border-radius:10px;padding:7px;margin-top:5px;background:#0f172a}'
    + '.sa-c img{width:100%;max-height:110px;object-fit:cover;border-radius:7px}'
    + '.sa-c a{display:inline-block;margin-top:5px;padding:5px 9px;border-radius:8px;background:' + color + ';color:#04120c;font-weight:700;text-decoration:none;font-size:11px}'
    + '#sa-ai-frm{display:flex;gap:5px;padding:8px;border-top:1px solid rgba(255,255,255,.1)}'
    + '#sa-ai-in{flex:1;background:#0f172a;color:#e5e7eb;border:1px solid rgba(255,255,255,.16);border-radius:8px;padding:7px 9px;font:inherit;font-size:12.5px}'
    + '#sa-ai-frm button{border:0;border-radius:8px;padding:7px 9px;background:' + color + ';color:#04120c;font-weight:700;cursor:pointer}'
    + '#sa-ai-mic.rec{background:#ef4444;color:#fff}'
    + '</style>'
    + '<button id="sa-ai-fab" type="button" aria-label="AI Assistant">💬</button>'
    + '<div id="sa-ai-box"><div id="sa-ai-top"><span></span><span id="sa-ai-x" style="cursor:pointer">✕</span></div>'
    + '<div id="sa-ai-log"></div>'
    + '<form id="sa-ai-frm"><input id="sa-ai-in" autocomplete="off" placeholder="মেসেজ লিখুন…" />'
    + '<button type="button" id="sa-ai-mic" title="Voice">🎙️</button><button type="submit">➤</button></form></div>'
    + '<script>' + agentWidgetScript(cfg) + '</script>';
}

// Server-side gate: enabled + hostname match + service ON + credits > 0.
async function loadAgentWidget(env, request) {
  const url = new URL(request.url);
  const publicOrigin = resolvePublicOrigin(request, url);
  const host = (() => { try { return new URL(publicOrigin).hostname.toLowerCase(); } catch (e) { return url.hostname.toLowerCase(); } })();
  const brandCode = String(env.BRAND_UNIQUE_CODE || '');
  if (!brandCode) return '';
  const cacheKey = brandCode + ':' + host;
  const cached = AGENT_CACHE.get(cacheKey);
  if (cached && Date.now() - cached.at < AGENT_CACHE_MS) return cached.html;
  const remember = function (html) {
    AGENT_CACHE.set(cacheKey, { at: Date.now(), html: html });
    return html;
  };

  let owner = String(env.SA_CLIENT_ID || '');
  let brandId = String(env.SA_BRAND_ID || '');
  if ((!owner || !brandId) && env.BRAND_KV) {
    const record = await readKvJsonLocal(env.BRAND_KV, 'brand:' + brandCode);
    if (record) {
      owner = owner || String(record.client_id || '');
      brandId = brandId || String(record.brand_id || record.id || '');
    }
  }
  if (!owner || !brandId) return '';
  const doc = await readKvJsonLocal(
    env.SOCIAL_AGENT_WEBSITE_SERVICE_KV,
    'section:site:' + owner.toLowerCase() + ':' + brandId + ':agent_web',
  );
  const config = doc && doc.config && typeof doc.config === 'object' ? doc.config : {};
  if (config.enabled !== true) return remember('');
  if (!(await agentHostMatches(env, host, brandCode, config, owner, brandId))) return remember('');

  const status = await agentProxy(env, '/internal/ai/credits/status', 'credits_status', {
    brand: brandCode,
    client_id: owner,
    brand_id: brandId,
  });
  if (!status.ok || !status.data || status.data.service_on === false) return remember('');
  const credits = Number(status.data.credits && status.data.credits.credits);
  if (!Number.isFinite(credits) || credits <= 0) return remember('');

  return remember(renderAgentWidgetHtml({
    name: config.name || config.agentName,
    color: config.color || config.themeColor,
    greeting: config.greeting || config.welcomeMessage,
    position: config.position || config.widgetPosition,
    credits: credits,
  }));
}

// Injects the widget into every 200 HTML page (never /admin, never JSON/redirects).
async function withAgentWidget(response, request, env) {
  try {
    if (!response || response.status !== 200 || request.method !== 'GET') return response;
    const url = new URL(request.url);
    if (url.pathname.indexOf('/admin') === 0 || url.pathname.indexOf('/__sa_ai') === 0) return response;
    const type = String(response.headers.get('content-type') || '');
    if (type.indexOf('text/html') === -1) return response;
    const widget = await loadAgentWidget(env, request);
    if (!widget) return response;
    const html = await response.text();
    if (html.indexOf('</body>') === -1) return new Response(html, response);
    return new Response(html.replace('</body>', widget + '</body>'), response);
  } catch (error) {
    return response;
  }
}

// Same-origin proxy used by the widget (never a cross-origin call, never a secret).
var SA_MAX_VOICE_BODY_BYTES = 3 * 1024 * 1024;
var SA_MAX_AUDIO_BYTES = 2 * 1024 * 1024;
var SA_MAX_AUDIO_CHARS = 4 * Math.ceil(SA_MAX_AUDIO_BYTES / 3);

function saGuestSessionId(parsed) {
  var raw = String((parsed && (parsed.guest_session_id || parsed.guestSessionId)) || '').trim();
  return /^[A-Za-z0-9][A-Za-z0-9_.:-]{7,119}$/.test(raw) ? raw : '';
}

// Best-effort logged-in history: the customer's own session JWT goes to authworker,
// which resolves strictly that customer's DO (brand mismatch = 403 there). Guest
// history is stored by the AI worker itself from guest_session_id. Never blocks reply.
async function saAppendLoggedInHistory(env, request, brandCode, turn) {
  try {
    var token = '';
    var authHeader = String(request.headers.get('authorization') || '');
    if (authHeader.indexOf('Bearer ') === 0) token = authHeader.slice(7).trim();
    if (!token) {
      var cookie = String(request.headers.get('cookie') || '');
      var m = cookie.match(/(?:^|;\s*)nc_session=([^;]*)/);
      if (m) token = decodeURIComponent(m[1]);
    }
    if (!token) return;
    var base = authOriginOf(env);
    if (!base) return;
    await fetch(base + '/api/auth/nc/web-chat-history', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
      body: JSON.stringify({
        brand_unique_code: brandCode,
        user_text: String(turn.userText || '').slice(0, 2000),
        assistant_text: String(turn.assistantText || '').slice(0, 2000),
        transcript: String(turn.transcript || '').slice(0, 2000),
      }),
    });
  } catch (e) { /* history is best-effort */ }
}

async function handleAgentProxy(request, env, url) {
  const brandCode = String(env.BRAND_UNIQUE_CODE || '');
  if (!brandCode) return jsonResponse({ ok: false, error: 'missing_brand' }, 400);
  var rawBody = '';
  try { rawBody = await request.text(); } catch (e) { rawBody = ''; }
  var isVoicePath = url.pathname === '/__sa_ai/voice';
  if (rawBody.length > (isVoicePath ? SA_MAX_VOICE_BODY_BYTES : 256 * 1024)) {
    return jsonResponse({ ok: false, error: 'payload_too_large' }, 413);
  }
  var parsed = null;
  try { parsed = JSON.parse(rawBody || 'null'); } catch (e) { parsed = null; }
  if (!parsed || typeof parsed !== 'object') return jsonResponse({ ok: false, error: 'invalid_json' }, 400);

  let owner = String(env.SA_CLIENT_ID || '');
  let brandId = String(env.SA_BRAND_ID || '');
  if ((!owner || !brandId) && env.BRAND_KV) {
    const record = await readKvJsonLocal(env.BRAND_KV, 'brand:' + brandCode);
    if (record) {
      owner = owner || String(record.client_id || '');
      brandId = brandId || String(record.brand_id || record.id || '');
    }
  }
  const doc = owner && brandId
    ? await readKvJsonLocal(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV, 'section:site:' + owner.toLowerCase() + ':' + brandId + ':agent_web')
    : null;
  const config = doc && doc.config ? doc.config : {};
  if (config.enabled !== true) return jsonResponse({ ok: false, error: 'service_disabled' }, 403);
  const proxyPublicOrigin = resolvePublicOrigin(request, url);
  const proxyHost = (() => { try { return new URL(proxyPublicOrigin).hostname.toLowerCase(); } catch (e) { return url.hostname.toLowerCase(); } })();
  if (!(await agentHostMatches(env, proxyHost, brandCode, config, owner, brandId))) {
    return jsonResponse({ ok: false, error: 'domain_not_allowed' }, 403);
  }

  const isVoice = url.pathname === '/__sa_ai/voice';
  const guestSessionId = saGuestSessionId(parsed);
  if (isVoice) {
    const audio = String(parsed.audio_base64 || '').trim();
    if (!audio) return jsonResponse({ ok: false, error: 'missing_audio' }, 400);
    // 2 MiB decoded-audio guard (base64 inflates by ~4/3) — oversized voice is
    // rejected outright instead of being silently truncated.
    const padding = (audio.match(/=+$/) || [''])[0].length;
    const decodedBytes = Math.floor(audio.length * 3 / 4) - padding;
    if (audio.length > SA_MAX_AUDIO_CHARS || decodedBytes > SA_MAX_AUDIO_BYTES) {
      return jsonResponse({ ok: false, error: 'payload_too_large' }, 413);
    }
    const result = await agentProxy(env, '/internal/ai/web/voice', 'web_voice', {
      brand: brandCode, client_id: owner, brand_id: brandId,
      audio_base64: audio,
      mime_type: String(parsed.mime_type || '').slice(0, 80), channel: 'web',
      guest_session_id: guestSessionId,
      store_guest_history: true,
    });
    if (!result.ok) return jsonResponse({ ok: false, error: result.error || 'ai_error' }, result.status >= 400 ? result.status : 502);
    await saAppendLoggedInHistory(env, request, brandCode, { transcript: result.data.transcript || '', assistantText: result.data.reply || '' });
    return jsonResponse({
      ok: true, transcript: result.data.transcript || '', reply: result.data.reply || '',
      products: result.data.products || [], credits: result.data.credits || null,
    });
  }

  const text = String(parsed.text || '').trim().slice(0, 1500);
  if (!text) return jsonResponse({ ok: false, error: 'missing_text' }, 400);
  const result = await agentProxy(env, '/internal/ai/web/message', 'web_message', {
    brand: brandCode, client_id: owner, brand_id: brandId, text: text, channel: 'web',
    history: Array.isArray(parsed.history) ? parsed.history.slice(-8) : [],
    guest_session_id: guestSessionId,
    store_guest_history: true,
  });
  if (!result.ok) return jsonResponse({ ok: false, error: result.error || 'ai_error' }, result.status >= 400 ? result.status : 502);
  await saAppendLoggedInHistory(env, request, brandCode, { userText: text, assistantText: result.data.reply || '' });
  return jsonResponse({
    ok: true, reply: result.data.reply || '', products: result.data.products || [],
    language: result.data.language || '', credits: result.data.credits || null,
  });
}
`;
const RUNTIME_SOURCE_ALL = [
  RUNTIME_SOURCE,
  RUNTIME_SOURCE_DATA,
  RUNTIME_SOURCE_LAYOUT_A,
  RUNTIME_SOURCE_LAYOUT_B,
  RUNTIME_SOURCE_ADMIN_A,
  RUNTIME_SOURCE_ADMIN_B,
  RUNTIME_SOURCE_ADMIN_C,
  RUNTIME_SOURCE_ACCOUNT,
  RUNTIME_SOURCE_MAIN_A,
  RUNTIME_SOURCE_MAIN_B,
  RUNTIME_SOURCE_AGENT,
].join('');
