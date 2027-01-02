import React, { useState, useEffect } from 'react';
import Editor, { Toolbar, BtnBold, BtnItalic, BtnUnderline, BtnStrikeThrough, Separator, BtnNumberedList, BtnBulletList, BtnLink, BtnClearFormatting, BtnStyles } from 'react-simple-wysiwyg';
import ReactMarkdown from 'react-markdown';
import { AdBanner, Category, CustomerFieldConfig, DeliveryZonesConfig, HomepageRow, IconPosition, Post, ProductVariant, SiteSettings } from '../types';
import { ADMIN_EMAIL } from '../lib/supabaseClient';
import { showConfirm } from '../../components/my-site/siteBridge';
import {
  NcAdminReviewItem,
  ncDeleteReview,
  ncGetSite,
  ncIsSiteConfigured,
  ncListCourses,
  ncListReviews,
  ncModerateReview,
  ncPublishPost,
  ncUploadFile,
} from '../lib/nocodeAdmin';
import { uploadEditorImage } from '../lib/r2Storage';
import { deleteBrandCoupon, listBrandCoupons, saveBrandCoupon } from '../../lib/siteStore';
import { resolveFaviconUrl } from '../lib/faviconHelper';
import {
  BUTTON_ANIMATION_OPTIONS,
  ButtonAnimationId,
  CARD_ANIMATION_OPTIONS,
  CARD_ASPECT_OPTIONS,
  CardActionMode,
  CardAnimationId,
  CardAspectId,
  CardFitId,
  TEXT_ANIMATION_OPTIONS,
  TextAnimationId,
  buildBuyButtonBlockHtml,
  buildVideoButtonBlockHtml,
  buildVideoDetailsBlockHtml,
  cardAnimationClass,
  clampVideoRadius,
  getVideoEmbedUrl,
  isDirectVideoUrl,
  normalizeButtonAnimation,
  normalizeCardActionMode,
  normalizeCardAnimation,
  normalizeCardAspect,
  normalizeCardFit,
  resolveCardActionLabel,
  resolveSiteKind,
  safeHttpsUrl,
  sanitizePreviewHtml,
} from '../lib/mediaUtils';
import MediaHelper from './MediaHelper';
import ShapeShifterUploader from '../../components/my-site/ShapeShifterUploader';
import EdTechCoursesPanel from './EdTechCoursesPanel';
import { useLanguage } from '../../context/LanguageContext.jsx';
import { 
  ShieldCheck, Box, UploadCloud, FolderGit2,  
  Plus, 
  Edit3, 
  Trash2, 
  Eye, 
  Save, 
  Layers, 
  FileText, 
  Image as ImageIcon, 
  Send, 
  Check, 
  ArrowLeft, 
  Sparkles,
  Link,
  Tag,
  Clock,
  BookOpen,
  DollarSign,
  AlertCircle,
  Maximize2,
  Minimize2,
  HelpCircle,
  X,
  Search,
  Globe,
  GraduationCap,
  Copy,
  Video,
  ChevronDown,
  EyeOff,
  AlignLeft,
  AlignCenter,
  AlignRight,
  ShoppingCart,
  Monitor,
  Smartphone,
  MessageSquare,
  Star,
} from 'lucide-react';

// Prompt 6 — AI Post & Page Designer lives INSIDE this Admin Panel's
// new-post / edit-post editor (never a standalone dashboard tab). The
// helpers below mirror worker/shared/designerCore.js exactly: the same
// social-domain allowlist, the same code-safety rules (no <script>,
// javascript:, data:text/html, on*= handlers, unscoped global CSS or
// non-social <iframe>/links), the same safe block schema and the same
// credit costs (35 full generation / 12 single-block regeneration).
// Generated content always lands as a DRAFT in this form — publishing
// only happens when the merchant clicks Publish (inline confirm).
const DESIGNER_BASE = '/api/site/write/designer';
const DESIGNER_CREDIT_FULL = 35;
const DESIGNER_CREDIT_BLOCK = 12;
const DESIGNER_BLOCK_TYPES = [
  'hero', 'feature_grid', 'testimonial', 'pricing', 'faq', 'cta',
  'product_showcase', 'course_showcase', 'post_body', 'custom_safe_code',
] as const;
const DESIGNER_SOCIAL_HOSTS = [
  'facebook.com', 'fb.com', 'fb.watch', 'youtube.com', 'youtu.be', 'rumble.com',
  'instagram.com', 't.me', 'telegram.me', 'x.com', 'twitter.com', 'linkedin.com',
];

type DesignerBlock = {
  id: string;
  type: string;
  placement: string;
  category: string;
  columns: number;
  heading: string;
  subheading: string;
  body: string;
  image_url: string;
  image_alt: string;
  cta_label: string;
  cta_url: string;
  items: string[];
  links: Array<{ label?: string; url?: string }>;
  code: string;
  item_slugs: string[];
  faqs: Array<{ q: string; a: string }>;
  author: string;
  role: string;
  rating: number;
  price: number;
  currency: string;
};

function designerIsSocialHost(hostname: string): boolean {
  const host = String(hostname || '').toLowerCase().replace(/^www\./, '');
  return DESIGNER_SOCIAL_HOSTS.some((allowed) => host === allowed || host.endsWith('.' + allowed));
}

function designerValidateLink(value: unknown, field: string): { code: string; message: string } | null {
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (/^(javascript:|data:text\/html|vbscript:)/i.test(raw)) {
    return { code: 'unsafe_link_scheme', message: `Unsafe link scheme in ${field}: only https social links or internal paths are allowed.` };
  }
  if (raw.startsWith('#') || raw.startsWith('?') || raw.startsWith('/') || /^(mailto|tel):/i.test(raw)) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(raw)) return null;
  try {
    const parsed = new URL(raw.startsWith('//') ? `https:${raw}` : raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { code: 'unsafe_link_scheme', message: `Unsafe link scheme in ${field}.` };
    }
    if (designerIsSocialHost(parsed.hostname)) return null;
    return {
      code: 'non_social_link',
      message: `Non-social external link blocked in ${field}: ${parsed.hostname}. Only social platform links (Facebook, YouTube, Rumble, Instagram, Telegram, X, LinkedIn…) or internal brand paths are allowed inside a post.`,
    };
  } catch {
    return { code: 'invalid_link', message: `Invalid link in ${field}.` };
  }
}

function designerValidateCode(code: unknown): { code: string; message: string } | null {
  const source = String(code || '');
  if (!source.trim()) return null;
  const forbidden = ['script', 'style', 'object', 'embed', 'form', 'input', 'button', 'select', 'textarea', 'base', 'link', 'meta', 'title', 'frame', 'frameset', 'applet'];
  for (const tag of forbidden) {
    if (new RegExp(`<\\s*${tag}(\\s|>|/)`, 'i').test(source)) {
      return { code: 'forbidden_tag', message: `Forbidden <${tag}> tag: scripts, forms and page-level tags are not allowed inside a post block.` };
    }
  }
  if (/javascript\s*:/i.test(source)) return { code: 'unsafe_scheme', message: 'javascript: URLs are forbidden.' };
  if (/data\s*:\s*text\/html/i.test(source)) return { code: 'unsafe_scheme', message: 'data:text/html URLs are forbidden.' };
  const handler = source.match(/\bon[a-z]+\s*=/i);
  if (handler) return { code: 'inline_handler', message: `Inline event handler "${handler[0].replace(/\s*=\s*$/, '')}" is forbidden: remove all on*= attributes.` };
  if (/\bsrcdoc\s*=/i.test(source)) return { code: 'forbidden_attribute', message: 'srcdoc attribute is forbidden.' };
  const iframeRe = /<\s*iframe\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`>]+))/gi;
  let iframe: RegExpExecArray | null;
  let sawSocialIframe = false;
  while ((iframe = iframeRe.exec(source)) !== null) {
    const src = (iframe[1] ?? iframe[2] ?? iframe[3] ?? '').trim();
    let host = '';
    try { host = new URL(src.startsWith('//') ? `https:${src}` : src).hostname; } catch { host = ''; }
    if (!host || !designerIsSocialHost(host)) {
      return { code: 'non_social_iframe', message: `Non-social <iframe> blocked${host ? ` (${host})` : ''}: only allowlisted social embeds are allowed.` };
    }
    sawSocialIframe = true;
  }
  if (/<\s*iframe\b/i.test(source) && !sawSocialIframe) {
    return { code: 'non_social_iframe', message: 'Blocked <iframe> without an allowlisted social src.' };
  }
  if (/(?:^|[,{]\s*)(html|body|\*|:root)\s*[,{]/i.test(source) || /^\s*(html|body|\*|:root)\s*\{/i.test(source)) {
    return { code: 'unscoped_global_css', message: 'Unscoped global CSS selector: html / body / * / :root overrides are not allowed. Scope every rule inside the post container.' };
  }
  const hrefRe = /\b(?:href|src|action|poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`>]+))/gi;
  let href: RegExpExecArray | null;
  while ((href = hrefRe.exec(source)) !== null) {
    const verdict = designerValidateLink((href[1] ?? href[2] ?? href[3] ?? '').trim(), 'custom_safe_code');
    if (verdict) return verdict;
  }
  return null;
}

function checkDesignerRedAlert(blocks: DesignerBlock[], codeModeContent?: string): { code: string; message: string } | null {
  for (const block of blocks || []) {
    const linkChecks = [
      { value: block.body, field: `${block.type}.body` },
      { value: block.cta_url, field: `${block.type}.cta_url` },
      ...(Array.isArray(block.links) ? block.links.map((link, i) => ({ value: link?.url, field: `${block.type}.links[${i}].url` })) : []),
    ];
    for (const check of linkChecks) {
      const urls = String(check.value || '').match(/\b(?:https?:\/\/|www\.)[^\s<>"')]+/gi) || [];
      for (const url of urls) {
        const verdict = designerValidateLink(url, check.field);
        if (verdict) return verdict;
      }
      if (/^(https?:)?\/\//i.test(String(check.value || '').trim()) || String(check.value || '').trim().startsWith('/')) {
        const verdict = designerValidateLink(String(check.value).trim(), check.field);
        if (verdict) return verdict;
      }
    }
    if (block.type === 'custom_safe_code') {
      const verdict = designerValidateCode(block.code);
      if (verdict) return verdict;
    }
  }
  if (typeof codeModeContent === 'string' && codeModeContent.trim()) {
    return designerValidateCode(codeModeContent);
  }
  return null;
}

function designerEmptyBlock(type = 'post_body'): DesignerBlock {
  return {
    id: `block-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    type, placement: 'middle', category: 'general', columns: 3,
    heading: '', subheading: '', body: '', image_url: '', image_alt: '',
    cta_label: '', cta_url: '', items: [], links: [], code: '',
    item_slugs: [], faqs: [], author: '', role: '', rating: 0, price: 0, currency: 'BDT',
  };
}

function designerNormalizeBlock(raw: any): DesignerBlock {
  const base = designerEmptyBlock(String(raw?.type || 'post_body'));
  return {
    ...base,
    id: String(raw?.id || base.id),
    placement: ['top', 'middle', 'bottom'].includes(raw?.placement) ? raw.placement : 'middle',
    category: String(raw?.category || 'general'),
    columns: Math.min(4, Math.max(1, Number(raw?.columns) || 3)),
    heading: String(raw?.heading || ''),
    subheading: String(raw?.subheading || ''),
    body: String(raw?.body || ''),
    image_url: String(raw?.image_url || ''),
    image_alt: String(raw?.image_alt || ''),
    cta_label: String(raw?.cta_label || ''),
    cta_url: String(raw?.cta_url || ''),
    items: Array.isArray(raw?.items) ? raw.items.map((item: any) => String(item)) : [],
    links: Array.isArray(raw?.links) ? raw.links : [],
    code: String(raw?.code || ''),
    item_slugs: Array.isArray(raw?.item_slugs) ? raw.item_slugs.map((s: any) => String(s)) : [],
    faqs: Array.isArray(raw?.faqs) ? raw.faqs.map((f: any) => ({ q: String(f?.q || ''), a: String(f?.a || '') })) : [],
    author: String(raw?.author || ''),
    role: String(raw?.role || ''),
    rating: Number(raw?.rating) || 0,
    price: Number(raw?.price) || 0,
    currency: String(raw?.currency || 'BDT'),
  };
}

async function designerApi(path: string, options: { method?: string; body?: any } = {}): Promise<any> {
  const response = await fetch(`${DESIGNER_BASE}${path}`, {
    method: options.method || 'GET',
    credentials: 'same-origin',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'x-requested-with': 'sa-section' },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || data.ok === false) {
    const error: any = new Error(data?.message || data?.error || 'Request failed.');
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

interface AdminPanelProps {
  categories: Category[];
  posts: Post[];
  siteSettings?: SiteSettings | null;
  brandLogoUrl?: string;
  onNavigateBrands?: () => void;
  onSaveSiteSettings?: (settings: SiteSettings) => Promise<{ redeployed?: boolean; redeploy_error?: string } | void>;
  onSaveCategory: (category: Category) => Promise<void>;
  onSaveCategories?: (categories: Category[]) => Promise<void>;
  onDeleteCategory: (categoryId: string) => Promise<void>;
  onSavePost: (post: Post) => Promise<void>;
  onDeletePost: (postId: string) => Promise<void>;
  // Called after a successful No-Code Middle Worker publish so the parent can refresh local state
  // without writing to Supabase.
  onPostPublished?: (post: Post) => void;
  onBackToSite: () => void;
  onNavigateUpload?: () => void;
  userEmail: string;
  disableExternalEffects?: boolean;
}

export const AdminPanel: React.FC<AdminPanelProps> = ({
  categories,
  posts,
  siteSettings,
  brandLogoUrl,
  onNavigateBrands,
  onSaveSiteSettings,
  onSaveCategory,
  onSaveCategories,
  onDeleteCategory,
  onSavePost,
  onDeletePost,
  onPostPublished,
  onBackToSite,
  onNavigateUpload,
  userEmail,
  disableExternalEffects = false,
}) => {
  const { tGuide } = useLanguage();
  const [activeTab, setActiveTab] = useState<'posts' | 'pages' | 'categories' | 'courses' | 'reviews' | 'new-post' | 'edit-post' | 'site-settings' | 'apps'>('posts');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [editingPost, setEditingPost] = useState<Post | null>(null);
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // State for Site Settings — single Brand logo source of truth (no duplicate uploaders).
  const effectiveBrandLogo = (brandLogoUrl || siteSettings?.brand_logo_url || siteSettings?.site_logo || '').trim();
  const [siteName, setSiteName] = useState(siteSettings?.site_name || '');
  const [tagline, setTagline] = useState(siteSettings?.tagline || '');
  const [siteLogo, setSiteLogo] = useState(effectiveBrandLogo);
  const [showLogo, setShowLogo] = useState<boolean>(siteSettings?.show_logo !== false);
  const [showFavicon, setShowFavicon] = useState<boolean>(siteSettings?.show_favicon !== false);
  const [logoPosition, setLogoPosition] = useState<'left' | 'center' | 'right'>(
    siteSettings?.logo_position === 'center' || siteSettings?.logo_position === 'right'
      ? siteSettings.logo_position
      : 'left'
  );
  const [accountIconPosition, setAccountIconPosition] = useState<'left' | 'center' | 'right'>(
    siteSettings?.account_icon_position === 'center' || siteSettings?.account_icon_position === 'left'
      ? siteSettings.account_icon_position
      : 'right'
  );
  const [accountIconColor, setAccountIconColor] = useState(siteSettings?.account_icon_color || '');
  const [accountIconBgColor, setAccountIconBgColor] = useState(siteSettings?.account_icon_bg_color || '');
  const [showHeroHeading, setShowHeroHeading] = useState<boolean>(siteSettings?.show_hero_heading === true);
  const [siteNameBold, setSiteNameBold] = useState<boolean>(siteSettings?.site_name_bold !== false);
  const [showSiteName, setShowSiteName] = useState<boolean>(siteSettings?.show_site_name !== false);
  const [siteNameMode, setSiteNameMode] = useState<'solid' | 'gradient'>(
    siteSettings?.site_name_mode === 'gradient' ? 'gradient' : 'solid'
  );
  const [siteNameGradientStops, setSiteNameGradientStops] = useState<string>(
    Array.isArray(siteSettings?.site_name_gradient?.stops) && siteSettings.site_name_gradient.stops.length >= 2
      ? siteSettings.site_name_gradient.stops.join(', ')
      : '#34d399, #38bdf8'
  );
  const [siteNameGradientAngle, setSiteNameGradientAngle] = useState<number>(
    Number(siteSettings?.site_name_gradient?.angle ?? 90)
  );
  const [siteNameFontStyle, setSiteNameFontStyle] = useState<'sans' | 'geometric' | 'display' | 'serif' | 'mono'>(
    siteSettings?.site_name_font_style && ['sans', 'geometric', 'display', 'serif', 'mono'].includes(siteSettings.site_name_font_style)
      ? siteSettings.site_name_font_style
      : 'sans'
  );
  const [noticeEnabled, setNoticeEnabled] = useState<boolean>(siteSettings?.notice_enabled === true);
  const [noticeMode, setNoticeMode] = useState<'text' | 'image' | 'both'>(
    siteSettings?.notice_mode === 'image' || siteSettings?.notice_mode === 'both' ? siteSettings.notice_mode : 'text'
  );
  const [noticeText, setNoticeText] = useState(siteSettings?.notice_text || '');
  const [noticeLink, setNoticeLink] = useState(siteSettings?.notice_link || '');
  const [noticeImageUrl, setNoticeImageUrl] = useState(siteSettings?.notice_image_url || '');
  const [noticeImageWidth, setNoticeImageWidth] = useState<number>(Number(siteSettings?.notice_image_width) || 120);
  const [noticeImageHeight, setNoticeImageHeight] = useState<number>(Number(siteSettings?.notice_image_height) || 32);
  const [noticeUploadingImage, setNoticeUploadingImage] = useState(false);
  const [noticePreviewOpen, setNoticePreviewOpen] = useState(false);
  const [noticePreviewDevice, setNoticePreviewDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [noticeDirection, setNoticeDirection] = useState<'left' | 'right'>(
    siteSettings?.notice_direction === 'right' ? 'right' : 'left'
  );
  const [noticeSpeed, setNoticeSpeed] = useState<'slow' | 'normal' | 'fast'>(
    siteSettings?.notice_speed === 'slow' || siteSettings?.notice_speed === 'fast' ? siteSettings.notice_speed : 'normal'
  );
  const [noticeBgColor, setNoticeBgColor] = useState(siteSettings?.notice_bg_color || '#0f172a');
  const [noticeTextColor, setNoticeTextColor] = useState(siteSettings?.notice_text_color || '#f8fafc');
  const [noticeSize, setNoticeSize] = useState(siteSettings?.notice_size || 'normal');
  const [noticeFontSize, setNoticeFontSize] = useState<number>(
    Number(siteSettings?.notice_font_size)
      || (siteSettings?.notice_size === 'small' ? 12 : siteSettings?.notice_size === 'large' ? 17 : 14)
  );
  const [noticeBold, setNoticeBold] = useState<boolean>(siteSettings?.notice_bold === true);
  const [noticeFontWeight, setNoticeFontWeight] = useState<400 | 500 | 600 | 700 | 800>(
    [400, 500, 600, 700, 800].includes(Number(siteSettings?.notice_font_weight))
      ? (Number(siteSettings!.notice_font_weight) as 400 | 500 | 600 | 700 | 800)
      : (siteSettings?.notice_bold ? 700 : 500)
  );
  const [noticeFontStyle, setNoticeFontStyle] = useState<'sans' | 'geometric' | 'display' | 'serif' | 'mono'>(
    siteSettings?.notice_font_style && ['sans', 'geometric', 'display', 'serif', 'mono'].includes(siteSettings.notice_font_style)
      ? siteSettings.notice_font_style
      : 'sans'
  );
  const [categoryDisplayMode, setCategoryDisplayMode] = useState<'text' | 'icon' | 'image' | 'icon_text' | 'image_text'>(
    siteSettings?.category_display_mode && ['text', 'icon', 'image', 'icon_text', 'image_text'].includes(siteSettings.category_display_mode)
      ? siteSettings.category_display_mode
      : 'text'
  );
  const [categoryDesktopMax, setCategoryDesktopMax] = useState<number>(
    Math.max(1, Math.trunc(Number(siteSettings?.category_desktop_max) || 8))
  );
  const [categoryMobileMax, setCategoryMobileMax] = useState<number>(
    Number.isFinite(Number(siteSettings?.category_mobile_max))
      ? Math.max(0, Math.trunc(Number(siteSettings!.category_mobile_max)))
      : 3
  );
  const [categoryShowNamesDesktop, setCategoryShowNamesDesktop] = useState<boolean>(
    siteSettings?.category_show_names_desktop !== false
  );
  const [categoryShowNamesMobile, setCategoryShowNamesMobile] = useState<boolean>(
    siteSettings?.category_show_names_mobile !== false
  );
  const [categoryTextColor, setCategoryTextColor] = useState<string>(
    siteSettings?.category_text_color || ''
  );
  const [categoryFontSize, setCategoryFontSize] = useState<number>(
    Math.max(12, Math.min(20, Math.trunc(Number(siteSettings?.category_font_size) || 14)))
  );
  const [categoryIconPosition, setCategoryIconPosition] = useState<IconPosition>(
    (['top', 'bottom', 'left', 'right'].includes(String(siteSettings?.category_icon_position || ''))
      ? siteSettings!.category_icon_position
      : 'left') as IconPosition
  );
  const [categoryIconSize, setCategoryIconSize] = useState<number>(
    Math.max(12, Math.min(48, Math.round(Number(siteSettings?.category_icon_size) || 18)))
  );
  const [catPreviewMode, setCatPreviewMode] = useState<'desktop' | 'mobile'>('desktop');
  const [adBannersEnabled, setAdBannersEnabled] = useState<boolean>(
    siteSettings?.ad_banners_enabled === true
  );
  const [adBanners, setAdBanners] = useState<AdBanner[]>(
    Array.isArray(siteSettings?.ad_banners) ? siteSettings!.ad_banners! : []
  );
  const [adBannersDirection, setAdBannersDirection] = useState<'ltr' | 'rtl'>(
    siteSettings?.ad_banners_direction === 'rtl' ? 'rtl' : 'ltr'
  );
  const [adBannersIntervalSec, setAdBannersIntervalSec] = useState<2 | 3 | 5 | 7 | 10>(
    ([2, 3, 5, 7, 10].includes(Number(siteSettings?.ad_banners_interval_sec))
      ? Number(siteSettings!.ad_banners_interval_sec)
      : 5) as 2 | 3 | 5 | 7 | 10
  );
  const [adBannersPauseOnHover, setAdBannersPauseOnHover] = useState<boolean>(
    siteSettings?.ad_banners_pause_on_hover !== false
  );
  const [adBannerUploadingIdx, setAdBannerUploadingIdx] = useState<number | null>(null);
  const [adBannerUploadError, setAdBannerUploadError] = useState<string>('');
  const [featuredCategoriesEnabled, setFeaturedCategoriesEnabled] = useState<boolean>(
    siteSettings?.featured_categories_enabled !== false
  );
  const [featuredCategoriesTitle, setFeaturedCategoriesTitle] = useState<string>(
    siteSettings?.featured_categories_title || 'Featured Categories'
  );
  const [featuredCategoriesAutoSlide, setFeaturedCategoriesAutoSlide] = useState<boolean>(
    siteSettings?.featured_categories_auto_slide === true
  );
  const [homepageRows, setHomepageRows] = useState<HomepageRow[]>(
    Array.isArray(siteSettings?.homepage_rows) ? siteSettings!.homepage_rows! : []
  );
  const [editingRowId, setEditingRowId] = useState<string | null>(null);
  const [rowPickerQuery, setRowPickerQuery] = useState('');
  const [rowPickerCat, setRowPickerCat] = useState('');
  const [isSavingRows, setIsSavingRows] = useState(false);
  const [postStyle, setPostStyle] = useState<'seamless' | 'boxed'>(
    siteSettings?.post_style === 'boxed' ? 'boxed' : 'seamless'
  );
  const [edtechCarousel, setEdtechCarousel] = useState<boolean>(
    siteSettings?.edtech_carousel === true
  );
  const [footerNote, setFooterNote] = useState(siteSettings?.footer_note || '');
  const [primaryColor, setPrimaryColor] = useState(siteSettings?.primary_color || '#10b981');
  const [bgColor, setBgColor] = useState(siteSettings?.bg_color || '#050505');
  const [headerBgColor, setHeaderBgColor] = useState(siteSettings?.header_bg_color || '');
  const [footerBgColor, setFooterBgColor] = useState(siteSettings?.footer_bg_color || '');
  const [cardBgColor, setCardBgColor] = useState(siteSettings?.card_bg_color || '#111113');
  const [textColor, setTextColor] = useState(siteSettings?.text_color || '#f4f4f5');
  const [btnTextColor, setBtnTextColor] = useState(siteSettings?.btn_text_color || '#050505');
  const [bgMode, setBgMode] = useState<'solid' | 'linear' | 'radial'>(
    siteSettings?.bg_mode === 'linear' || siteSettings?.bg_mode === 'radial' ? siteSettings.bg_mode : 'solid'
  );
  const [bgGradientStops, setBgGradientStops] = useState<string>(
    Array.isArray(siteSettings?.bg_gradient_stops) && siteSettings.bg_gradient_stops.length >= 2
      ? siteSettings.bg_gradient_stops.join(', ')
      : '#050505, #0f172a'
  );
  const [bgGradientAngle, setBgGradientAngle] = useState<number>(Number(siteSettings?.bg_gradient_angle ?? 135));
  const [headerBgMode, setHeaderBgMode] = useState<'solid' | 'linear' | 'radial'>(
    siteSettings?.header_bg_mode === 'linear' || siteSettings?.header_bg_mode === 'radial' ? siteSettings.header_bg_mode : 'solid'
  );
  const [headerBgGradientStops, setHeaderBgGradientStops] = useState<string>(
    Array.isArray(siteSettings?.header_bg_gradient_stops) ? siteSettings.header_bg_gradient_stops.join(', ') : ''
  );
  const [headerBgGradientAngle, setHeaderBgGradientAngle] = useState<number>(Number(siteSettings?.header_bg_gradient_angle ?? 90));
  const [footerBgMode, setFooterBgMode] = useState<'solid' | 'linear' | 'radial'>(
    siteSettings?.footer_bg_mode === 'linear' || siteSettings?.footer_bg_mode === 'radial' ? siteSettings.footer_bg_mode : 'solid'
  );
  const [footerBgGradientStops, setFooterBgGradientStops] = useState<string>(
    Array.isArray(siteSettings?.footer_bg_gradient_stops) ? siteSettings.footer_bg_gradient_stops.join(', ') : ''
  );
  const [footerBgGradientAngle, setFooterBgGradientAngle] = useState<number>(Number(siteSettings?.footer_bg_gradient_angle ?? 90));
  const [customThemeCss, setCustomThemeCss] = useState<string>(siteSettings?.custom_theme_css || '');
  const [textSize, setTextSize] = useState(siteSettings?.text_size || 'normal');
  const [mobileCols, setMobileCols] = useState<number>(Number(siteSettings?.mobile_cols) || 2);
  const [desktopCols, setDesktopCols] = useState<number>(Number(siteSettings?.desktop_cols) || 3);
  const [siteNameColor, setSiteNameColor] = useState(siteSettings?.site_name_color || '');
  const [siteNameSize, setSiteNameSize] = useState(siteSettings?.site_name_size || 'normal');
  const [showDefaultHome, setShowDefaultHome] = useState(siteSettings?.show_default_home || false);
  const [defaultHomeContent, setDefaultHomeContent] = useState(siteSettings?.default_home_content || '');
  const [defaultHomeFormatType, setDefaultHomeFormatType] = useState(siteSettings?.default_home_format_type || 'standard');
  const [footerButtons, setFooterButtons] = useState<Array<{ label: string; url_or_page: string; is_external?: boolean }>>(siteSettings?.footer_buttons || []);

  // Client-owned (brand) coupons — BRAND_KV only (`coupons:{brand}`), never Neon.
  const [brandCoupons, setBrandCoupons] = useState<Array<any>>([]);
  const [couponForm, setCouponForm] = useState({
    code: '',
    type: 'percent',
    value: '',
    expires_at: '',
    max_uses: '',
  });
  const [couponBusy, setCouponBusy] = useState('');

  // Real-time synchronization of browser tab title and favicon in Admin CMS
  useEffect(() => {
    if (siteName?.trim()) {
      document.title = siteName.trim();
      try {
        localStorage.setItem('mysite_cached_title', siteName.trim());
      } catch (e) {}

      const faviconUrl = resolveFaviconUrl({
        siteFavicon: '',
        siteLogo: showFavicon ? siteLogo : '',
        siteName,
        primaryColor,
      });

      let iconLink: HTMLLinkElement | null = document.querySelector("link[id='app-favicon'], link[rel*='icon']");
      if (!iconLink) {
        iconLink = document.createElement('link');
        iconLink.id = 'app-favicon';
        iconLink.rel = 'icon';
        document.head.appendChild(iconLink);
      }
      iconLink.href = faviconUrl;

      let appleIconLink: HTMLLinkElement | null = document.querySelector("link[id='app-apple-favicon'], link[rel='apple-touch-icon']");
      if (!appleIconLink) {
        appleIconLink = document.createElement('link');
        appleIconLink.id = 'app-apple-favicon';
        appleIconLink.rel = 'apple-touch-icon';
        document.head.appendChild(appleIconLink);
      }
      appleIconLink.href = faviconUrl;

      try {
        localStorage.setItem('mysite_cached_logo', faviconUrl);
      } catch (e) {}
    }
  }, [siteName, siteLogo, showFavicon, primaryColor]);

  // Form State for Post Creation / Edit
  const [postTitle, setPostTitle] = useState('');
  const [postSlug, setPostSlug] = useState('');
  const [postCategory, setPostCategory] = useState('');
  const [postThumbnail, setPostThumbnail] = useState('');
  
  // Custom Display Options
  const [showSettingsPanel, setShowSettingsPanel] = useState(false);
  const [showSeoPanel, setShowSeoPanel] = useState(false);
  const [showProductPanel, setShowProductPanel] = useState(false);
  const [showDetailsBtn, setShowDetailsBtn] = useState(false);
  const [cardAspect, setCardAspect] = useState<CardAspectId>('4:3');
  const [cardFit, setCardFit] = useState<CardFitId>('cover');
  const [showCardTitle, setShowCardTitle] = useState(true);
  const [cardActionMode, setCardActionMode] = useState<CardActionMode>('none');
  const [cardActionLabel, setCardActionLabel] = useState('');
  const [showShareBtn, setShowShareBtn] = useState(true);
  const [showThumbnail, setShowThumbnail] = useState(true);
  const [showFullPost, setShowFullPost] = useState(false);
  const [showAsLanding, setShowAsLanding] = useState(false);
  const [isCustomPage, setIsCustomPage] = useState(false);
  const [isEditingPage, setIsEditingPage] = useState(false);
  const [postStatus, setPostStatus] = useState<'published' | 'draft'>('published');
  const [showOnHome, setShowOnHome] = useState(true);
  const [homepagePlacement, setHomepagePlacement] = useState<'below_banner' | 'below_grid'>('below_grid');
  const [showViews, setShowViews] = useState(true);
  const [togglingPostId, setTogglingPostId] = useState<string | null>(null);
  const [availableCourses, setAvailableCourses] = useState<Array<{ course_id: string; title?: string; state?: string; status?: string }>>([]);
  const [availableCoursesError, setAvailableCoursesError] = useState<string | null>(null);
  const [customCourseIdMode, setCustomCourseIdMode] = useState(false);
  const [productType, setProductType] = useState<'physical' | 'digital' | 'just_form' | 'gadget'>('physical');
  const [paymentMode, setPaymentMode] = useState<'full_advance' | 'partial_advance' | 'full_cod'>('full_advance');
  const [productCategoryTag, setProductCategoryTag] = useState<string>('general');
  const [customCategoryTags, setCustomCategoryTags] = useState<string[]>(() => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage.getItem('sa_custom_product_categories') : '';
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string' && x.trim()) : [];
    } catch {
      return [];
    }
  });
  const [addingCustomCat, setAddingCustomCat] = useState(false);
  const [newCustomCatName, setNewCustomCatName] = useState('');
  // Optional single-post / product coupon strictly scoped to this post's link_id
  const [postCouponCode, setPostCouponCode] = useState('');
  const [postCouponType, setPostCouponType] = useState<'percent' | 'fixed'>('percent');
  const [postCouponValue, setPostCouponValue] = useState('');
  const [postCouponMaxUses, setPostCouponMaxUses] = useState('');
  const [postCouponExpiresAt, setPostCouponExpiresAt] = useState('');
  const [digitalSettings, setDigitalSettings] = useState<any>({ buttons: [] });
  // Inventory (3 ON/OFF controls) — completely separate from the courier settings.
  const [productStock, setProductStock] = useState<number>(-1);
  const [stockAutoDecrement, setStockAutoDecrement] = useState(true);
  const [stockBlockWhenZero, setStockBlockWhenZero] = useState(true);
  const [lowStockAlert, setLowStockAlert] = useState(true);
  const [lowStockThreshold, setLowStockThreshold] = useState<number>(5);
  // Gadget authenticity (mandatory when product category is "gadget").
  const [authenticityType, setAuthenticityType] = useState<'original' | 'master_copy' | 'copy' | ''>('');
  // KV post serial (1..n inside the category) + optional EdTech course_id link.
  const [postSerial, setPostSerial] = useState<number | ''>('');
  const [courseId, setCourseId] = useState('');
  const [postPrice, setPostPrice] = useState<number>(0);
  const [syncToSocialAgent, setSyncToSocialAgent] = useState(true);
  const [postVideoUrl, setPostVideoUrl] = useState('');
  const [postVideoThumbnail, setPostVideoThumbnail] = useState('');
  const [postVideoRadius, setPostVideoRadius] = useState<number>(0);
  const [insideImages, setInsideImages] = useState<string[]>([]);
  const [textAnimChoice, setTextAnimChoice] = useState<TextAnimationId>('none');
  const [cardAnimation, setCardAnimation] = useState<CardAnimationId>('none');
  const [dragBlockIdx, setDragBlockIdx] = useState<number | null>(null);
  const [previewDevice, setPreviewDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [hiddenEditorBlocks, setHiddenEditorBlocks] = useState<Record<number, boolean>>({});
  const [showVideoDetailsBuilder, setShowVideoDetailsBuilder] = useState(false);
  const [vdAsButton, setVdAsButton] = useState(false);
  const [vdLabel, setVdLabel] = useState('Watch Video & Details');
  const [vdBtnColor, setVdBtnColor] = useState('#10b981');
  const [vdBtnSize, setVdBtnSize] = useState<'sm' | 'md' | 'lg'>('md');
  const [vdBtnAnim, setVdBtnAnim] = useState<ButtonAnimationId>('none');
  const [vdDetails, setVdDetails] = useState('');
  const [vdVideoUrl, setVdVideoUrl] = useState('');
  // + Buy Now / Enroll Now inline CTA button block builder
  const [showBuyBtnBuilder, setShowBuyBtnBuilder] = useState(false);
  const [buyBtnLabel, setBuyBtnLabel] = useState('');
  const [buyBtnColor, setBuyBtnColor] = useState('#10b981');
  const [buyBtnSize, setBuyBtnSize] = useState<'sm' | 'md' | 'lg'>('md');
  const [buyBtnAnim, setBuyBtnAnim] = useState<ButtonAnimationId>('none');
  const [buyBtnAlign, setBuyBtnAlign] = useState<'left' | 'center' | 'right'>('left');
  const [lastCroppedVariant, setLastCroppedVariant] = useState<{ idx: number; url: string; label: string } | null>(null);
  // Phase 3 Multi-Variant Product Gallery, BD + International Delivery Zones & Customer Fields (1 main link_id).
  const [showVariantsPanel, setShowVariantsPanel] = useState(false);
  const [edtechAskOptionalInfo, setEdtechAskOptionalInfo] = useState(false);
  const [sliderIntervalMs, setSliderIntervalMs] = useState<number>(3000);
  const [soldBadge, setSoldBadge] = useState('');
  const [stockStatus, setStockStatus] = useState<'in_stock' | 'low_stock' | 'out_of_stock'>('in_stock');
  const [showTrustAccordion, setShowTrustAccordion] = useState(true);
  const [productDetailsText, setProductDetailsText] = useState('');
  const [trustPointsText, setTrustPointsText] = useState('');
  const [orderInstructionsText, setOrderInstructionsText] = useState('');
  const [orderVideoUrl, setOrderVideoUrl] = useState('');
  const [advanceAmount, setAdvanceAmount] = useState<number>(0);
  const [deliveryZones, setDeliveryZones] = useState<DeliveryZonesConfig>({ inside_dhaka: 70, sub_dhaka: 100, outside_dhaka: 120, custom_zones: [] });
  const [variantsList, setVariantsList] = useState<ProductVariant[]>([]);
  const [expandedVariantIdx, setExpandedVariantIdx] = useState<number | null>(null);
  const [customerFieldsList, setCustomerFieldsList] = useState<CustomerFieldConfig[]>([
    { name: 'customer_name', label: 'Your name', type: 'text', required: true, placeholder: 'Full name' },
    { name: 'customer_phone', label: 'Phone number', type: 'tel', required: true, placeholder: '01XXXXXXXXX' },
    { name: 'customer_address', label: 'Delivery address', type: 'textarea', required: true, placeholder: 'House, road, area, district' },
  ]);
  const [uploadingVariantIdx, setUploadingVariantIdx] = useState<number | null>(null);
  const [croppingVariantIdx, setCroppingVariantIdx] = useState<number | null>(null);
  const [provisionedSiteType, setProvisionedSiteType] = useState<string>('');
  const [isUploading, setIsUploading] = useState(false);
  const [editorCursorPos, setEditorCursorPos] = useState<number | null>(null);

  // SEO & Social Meta States
  const [seoTitle, setSeoTitle] = useState('');
  const [seoDescription, setSeoDescription] = useState('');
  const [seoKeywords, setSeoKeywords] = useState('');
  const [reviewsEnabled, setReviewsEnabled] = useState(true);
  // Brand-scoped Verified Reviews moderation tab state
  const [adminReviews, setAdminReviews] = useState<NcAdminReviewItem[]>([]);
  const [reviewCounts, setReviewCounts] = useState<{ total: number; approved: number; pending: number; hidden: number }>({
    total: 0,
    approved: 0,
    pending: 0,
    hidden: 0,
  });
  const [reviewModeration, setReviewModeration] = useState<'auto' | 'approve_first'>('auto');
  const [reviewFilterStatus, setReviewFilterStatus] = useState<string>('');
  const [reviewFilterTarget, setReviewFilterTarget] = useState<string>('');
  const [reviewTargets, setReviewTargets] = useState<Array<{ target_type: string; target_id: string; title: string; reviews_enabled: boolean; count: number }>>([]);
  const [reviewSubscription, setReviewSubscription] = useState<{ active: boolean; state: string; reason?: string; price_bdt?: number; price_usd?: number } | null>(null);
  const [loadingReviews, setLoadingReviews] = useState(false);
  const [reviewBusyId, setReviewBusyId] = useState<string | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [activeGuideModal, setActiveGuideModal] = useState<null | {
    title: string;
    subtitle: string;
    whyNeeded: string;
    howToWrite: string;
    examples: string[];
    tips: string;
  }>(null);

  const guideDictionary = {
    overview: {
      title: 'Google ও সোশ্যাল মিডিয়া SEO গাইডলাইন',
      subtitle: 'কীভাবে আপনার পোস্টটি গুগলের প্রথম পাতায় আনবেন',
      whyNeeded: 'সঠিক এসইও (Search Engine Optimization) ছাড়া গুগল বা ফেসবুকে মানুষ সার্চ করলে আপনার সাইটের পোস্ট খুঁজে পাবে না। ভালো টাইটেল ও ডেসক্রিপশন থাকলে সার্চে আসা মানুষদের লিংকে ক্লিক করার সম্ভাবনা ৩০০% বেড়ে যায়।',
      howToWrite: '১. আকর্ষণীয় ও পরিষ্কার টাইটেল দিন (৫০-৬০ অক্ষরের মধ্যে)।\n২. মেটা ডেসক্রিপশনে প্রোডাক্টের দাম, ছাড় এবং প্রধান সুবিধা সংক্ষেপে তুলে ধরুন (১২০-১৫০ অক্ষরের মধ্যে)।\n৩. কাস্টমার যেসব শব্দ লিখে সার্চ দেয় সেগুলো কি-ওয়ার্ড হিসেবে কমা দিয়ে লিখুন।',
      examples: [
        'টাইটেল: T500 Smart Watch - Best Price in BD | Free Delivery',
        'ডেসক্রিপশন: অরিজিনাল T500 ওয়াটারপ্রুফ স্মার্ট ওয়াচ কিনুন আকর্ষণীয় অফারে। ৭ দিনের রিপ্লেসমেন্ট এবং দ্রুত ক্যাশ অন ডেলিভারি!',
        'কি-ওয়ার্ডস: smart watch price bd, t500 watch, waterproof smartwatch'
      ],
      tips: 'পাবলিক পোস্টগুলো স্বয়ংক্রিয়ভাবে গুগলে ইনডেক্স হয়। কেবলমাত্র প্রাইভেট/লিংক-অনলি কাস্টম পেজগুলো সার্চ ইঞ্জিনে দেখানো হয় না।'
    },
    seoTitle: {
      title: 'গুগল সার্চ টাইটেল (SEO Title) গাইডলাইন',
      subtitle: 'গুগল সার্চে নীল রঙের যে প্রধান শিরোনামটি ভেসে ওঠে',
      whyNeeded: 'গুগল সার্চে মানুষ যখন কিছু খোঁজে, তখন সবার আগে এই বড় নীল লেখাটি তাদের চোখে পড়ে। এটি দেখেই মানুষ সিদ্ধান্ত নেয় তারা ভেতরে ক্লিক করবে কি না।',
      howToWrite: 'প্রধান কি-ওয়ার্ড দিয়ে শুরু করুন। ৫০ থেকে ৬০ অক্ষরের মধ্যে রাখুন যাতে গুগলের সার্চ রেজাল্টে টাইটেল কেটে না যায় (ডট ডট না হয়)। ব্র্যান্ডের নাম শেষে যুক্ত করুন।',
      examples: [
        'T500 Smart Watch - 40% Discount in BD | Social Agent Store',
        'Complete Science Course - Structured Lessons & Mock Exams',
        'Organic Honey 500g - 100% Pure & Lab Tested'
      ],
      tips: 'টাইটেল ফাঁকা রাখলে স্বয়ংক্রিয়ভাবে পোস্টের সাধারণ টাইটেলটিই গুগল ব্যবহার করবে।'
    },
    seoDescription: {
      title: 'গুগল মেটা ডেসক্রিপশন (Meta Description / Snippet) গাইডলাইন',
      subtitle: 'সার্চ রেজাল্টের নিচে যে ২ লাইন সারাংশ লেখা থাকে',
      whyNeeded: 'এটি আপনার প্রোডাক্ট বা পোস্টের একটি বিজ্ঞাপন স্লোগানের মতো কাজ করে। এটি পড়ে কাস্টমার সাথে সাথে বুঝতে পারে এই পেজে ঢুকলে সে কী সুবিধা পাবে।',
      howToWrite: '১২০ থেকে ১৬০ অক্ষরের মধ্যে লিখুন। প্রোডাক্টের অফার, সুবিধা, দাম বা অ্যাকশন নেওয়ার আহ্বান (Call to Action যেমন: এখনই অর্ডার করুন) লিখুন।',
      examples: [
        'মাত্র ৯৯০ টাকায় পান অরিজিনাল ওয়াটারপ্রুফ স্মার্ট ওয়াচ। সাথে ৭ দিনের গ্যারান্টি ও ফ্রি ক্যাশ অন ডেলিভারি সুবিধা। স্টক সীমিত, এখনই অর্ডার করুন!',
        'সম্পূর্ণ সিলেবাস, লাইভ ক্লাস ও মক এক্সামসহ আপনার পছন্দের কোর্সটি শুরু করতে আজই এনরোল করুন।'
      ],
      tips: '💡 অটো-স্নাইপেট সুবিধা: আপনি যদি ব্যস্ত থাকেন এবং এই ফিল্ডটি ফাঁকা রেখে পোস্ট পাবলিশ করেন, আমাদের সিস্টেম স্বয়ংক্রিয়ভাবে আপনার পোস্টের কন্টেন্টের প্রথম ১০০-১২০টি ফ্রেশ অক্ষর নিয়ে গুগলের উপযোগী ডেসক্রিপশন তৈরি করে দেবে!'
    },
    seoKeywords: {
      title: 'ফোকাস কি-ওয়ার্ডস ও ট্যাগ (Keywords / Tags) গাইডলাইন',
      subtitle: 'সার্চ বটদের আপনার পোস্টের বিষয়বস্তু সহজে বোঝাতে',
      whyNeeded: 'গুগল সার্চ বট যখন আপনার পেজটি ইনডেক্স করে, তখন এই কি-ওয়ার্ডগুলো পড়ে সে পেজটির মূল বিষয়বস্তু ক্যাটাগরি অনুযায়ী সাজিয়ে নেয়।',
      howToWrite: 'মানুষ যেসব শব্দ গুগলে লিখে সার্চ করতে পারে সেগুলো কমা ( , ) দিয়ে আলাদা করে লিখুন। খুব বেশি শব্দ না দিয়ে প্রধান ৩ থেকে ৫টি প্রাসঙ্গিক কি-ওয়ার্ড দিন।',
      examples: [
        'smart watch bd, t500 smartwatch price, bluetooth watch, men watch online',
        'buet math, admission test tips, engineering question bank'
      ],
      tips: 'কি-ওয়ার্ডের সাথে মূল কন্টেন্টের সামঞ্জস্য থাকা জরুরি।'
    }
  };

  const extractSnippet = (contentStr: string) => {
    if (!contentStr) return '';
    const clean = contentStr
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/[#*`_~\[\]()!]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return clean.length > 120 ? clean.substring(0, 117) + '...' : clean;
  };

  const parseHexStops = (raw: string): string[] =>
    String(raw || '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^#[0-9a-fA-F]{3,8}$/.test(s))
      .slice(0, 3);

  const buildGradientPreview = (mode: 'solid' | 'linear' | 'radial', stopsRaw: string, angle: number, fallbackHex: string): string => {
    const stops = parseHexStops(stopsRaw);
    const deg = Math.max(0, Math.min(360, Math.round(Number(angle) || 0)));
    if (mode === 'linear' && stops.length >= 2) return `linear-gradient(${deg}deg, ${stops.join(', ')})`;
    if (mode === 'radial' && stops.length >= 2) return `radial-gradient(circle at center, ${stops.join(', ')})`;
    return /^#[0-9a-fA-F]{3,8}$/.test(fallbackHex || '') ? fallbackHex : '#050505';
  };

  const THEME_PRESETS = [
    { id: 'dark-emerald', label: 'Dark Emerald', primaryColor: '#10b981', bgColor: '#050505', headerBgColor: '#09090b', footerBgColor: '#09090b', cardBgColor: '#111113', textColor: '#f4f4f5', btnTextColor: '#050505', bgMode: 'solid' as const, bgGradientStops: '#050505, #0f172a', bgGradientAngle: 135 },
    { id: 'midnight-ocean', label: 'Midnight Ocean', primaryColor: '#38bdf8', bgColor: '#061638', headerBgColor: '#071b45', footerBgColor: '#061638', cardBgColor: '#0b2556', textColor: '#f0f9ff', btnTextColor: '#061638', bgMode: 'linear' as const, bgGradientStops: '#061638, #0a2558, #0b3474', bgGradientAngle: 135 },
    { id: 'royal-purple', label: 'Royal Purple', primaryColor: '#a855f7', bgColor: '#0f0720', headerBgColor: '#160b2e', footerBgColor: '#0f0720', cardBgColor: '#1e103d', textColor: '#f5f3ff', btnTextColor: '#0f0720', bgMode: 'radial' as const, bgGradientStops: '#2e1065, #0f0720', bgGradientAngle: 135 },
    { id: 'warm-sunset', label: 'Warm Sunset', primaryColor: '#fb923c', bgColor: '#1c1017', headerBgColor: '#24131c', footerBgColor: '#1c1017', cardBgColor: '#2c1822', textColor: '#fff7ed', btnTextColor: '#1c1017', bgMode: 'linear' as const, bgGradientStops: '#1c1017, #3b1d2a, #4a2511', bgGradientAngle: 135 },
    { id: 'clean-light', label: 'Clean Light', primaryColor: '#2563eb', bgColor: '#f8fafc', headerBgColor: '#ffffff', footerBgColor: '#f1f5f9', cardBgColor: '#ffffff', textColor: '#0f172a', btnTextColor: '#ffffff', bgMode: 'solid' as const, bgGradientStops: '#f8fafc, #e2e8f0', bgGradientAngle: 135 },
  ];

  const applyThemePreset = (preset: (typeof THEME_PRESETS)[number]) => {
    setPrimaryColor(preset.primaryColor);
    setBgColor(preset.bgColor);
    setHeaderBgColor(preset.headerBgColor);
    setFooterBgColor(preset.footerBgColor);
    setCardBgColor(preset.cardBgColor);
    setTextColor(preset.textColor);
    setBtnTextColor(preset.btnTextColor);
    setBgMode(preset.bgMode);
    setBgGradientStops(preset.bgGradientStops);
    setBgGradientAngle(preset.bgGradientAngle);
  };

  useEffect(() => {
    const nextLogo = (brandLogoUrl || siteSettings?.brand_logo_url || siteSettings?.site_logo || '').trim();
    if (nextLogo) setSiteLogo(nextLogo);
    if (siteSettings) {
      setSiteName(siteSettings.site_name || '');
      setTagline(siteSettings.tagline || '');
      setSiteLogo(nextLogo);
      setShowLogo(siteSettings.show_logo !== false);
      setShowFavicon(siteSettings.show_favicon !== false);
      setLogoPosition(
        siteSettings.logo_position === 'center' || siteSettings.logo_position === 'right'
          ? siteSettings.logo_position
          : 'left'
      );
      setAccountIconPosition(
        siteSettings.account_icon_position === 'center' || siteSettings.account_icon_position === 'left'
          ? siteSettings.account_icon_position
          : 'right'
      );
      setAccountIconColor(siteSettings.account_icon_color || '');
      setAccountIconBgColor(siteSettings.account_icon_bg_color || '');
      setShowHeroHeading(siteSettings.show_hero_heading === true);
      setSiteNameBold(siteSettings.site_name_bold !== false);
      setShowSiteName(siteSettings.show_site_name !== false);
      setSiteNameMode(siteSettings.site_name_mode === 'gradient' ? 'gradient' : 'solid');
      setSiteNameGradientStops(
        Array.isArray(siteSettings.site_name_gradient?.stops) && siteSettings.site_name_gradient.stops.length >= 2
          ? siteSettings.site_name_gradient.stops.join(', ')
          : '#34d399, #38bdf8'
      );
      setSiteNameGradientAngle(Number(siteSettings.site_name_gradient?.angle ?? 90));
      setSiteNameFontStyle(
        siteSettings.site_name_font_style && ['sans', 'geometric', 'display', 'serif', 'mono'].includes(siteSettings.site_name_font_style)
          ? siteSettings.site_name_font_style
          : 'sans'
      );
      setNoticeEnabled(siteSettings.notice_enabled === true);
      setNoticeMode(siteSettings.notice_mode === 'image' || siteSettings.notice_mode === 'both' ? siteSettings.notice_mode : 'text');
      setNoticeText(siteSettings.notice_text || '');
      setNoticeLink(siteSettings.notice_link || '');
      setNoticeImageUrl(siteSettings.notice_image_url || '');
      setNoticeImageWidth(Number(siteSettings.notice_image_width) || 120);
      setNoticeImageHeight(Number(siteSettings.notice_image_height) || 32);
      setNoticeDirection(siteSettings.notice_direction === 'right' ? 'right' : 'left');
      setNoticeSpeed(siteSettings.notice_speed === 'slow' || siteSettings.notice_speed === 'fast' ? siteSettings.notice_speed : 'normal');
      setNoticeBgColor(siteSettings.notice_bg_color || '#0f172a');
      setNoticeTextColor(siteSettings.notice_text_color || '#f8fafc');
      setNoticeSize(siteSettings.notice_size || 'normal');
      setNoticeFontSize(Number(siteSettings.notice_font_size) || (siteSettings.notice_size === 'small' ? 12 : siteSettings.notice_size === 'large' ? 17 : 14));
      setNoticeBold(siteSettings.notice_bold === true);
      setNoticeFontWeight(
        [400, 500, 600, 700, 800].includes(Number(siteSettings.notice_font_weight))
          ? (Number(siteSettings.notice_font_weight) as 400 | 500 | 600 | 700 | 800)
          : (siteSettings.notice_bold ? 700 : 500)
      );
      setNoticeFontStyle(
        siteSettings.notice_font_style && ['sans', 'geometric', 'display', 'serif', 'mono'].includes(siteSettings.notice_font_style)
          ? siteSettings.notice_font_style
          : 'sans'
      );
      setCategoryDisplayMode(
        siteSettings.category_display_mode && ['text', 'icon', 'image', 'icon_text', 'image_text'].includes(siteSettings.category_display_mode)
          ? siteSettings.category_display_mode
          : 'text'
      );
      setCategoryDesktopMax(Math.max(1, Math.trunc(Number(siteSettings.category_desktop_max) || 8)));
      setCategoryMobileMax(
        Number.isFinite(Number(siteSettings.category_mobile_max))
          ? Math.max(0, Math.trunc(Number(siteSettings.category_mobile_max)))
          : 3
      );
      setCategoryShowNamesDesktop(siteSettings.category_show_names_desktop !== false);
      setCategoryShowNamesMobile(siteSettings.category_show_names_mobile !== false);
      setCategoryTextColor(siteSettings.category_text_color || '');
      setCategoryFontSize(Math.max(12, Math.min(20, Math.trunc(Number(siteSettings.category_font_size) || 14))));
      setCategoryIconPosition(
        (['top', 'bottom', 'left', 'right'].includes(String(siteSettings.category_icon_position || ''))
          ? siteSettings.category_icon_position
          : 'left') as IconPosition
      );
      setCategoryIconSize(Math.max(12, Math.min(48, Math.round(Number(siteSettings.category_icon_size) || 18))));
      setAdBannersEnabled(siteSettings.ad_banners_enabled === true);
      setAdBanners(Array.isArray(siteSettings.ad_banners) ? siteSettings.ad_banners : []);
      setAdBannersDirection(siteSettings.ad_banners_direction === 'rtl' ? 'rtl' : 'ltr');
      setAdBannersIntervalSec(
        ([2, 3, 5, 7, 10].includes(Number(siteSettings.ad_banners_interval_sec))
          ? Number(siteSettings.ad_banners_interval_sec)
          : 5) as 2 | 3 | 5 | 7 | 10
      );
      setAdBannersPauseOnHover(siteSettings.ad_banners_pause_on_hover !== false);
      setFeaturedCategoriesEnabled(siteSettings.featured_categories_enabled !== false);
      setFeaturedCategoriesTitle(siteSettings.featured_categories_title || 'Featured Categories');
      setFeaturedCategoriesAutoSlide(siteSettings.featured_categories_auto_slide === true);
      setHomepageRows(Array.isArray(siteSettings.homepage_rows) ? siteSettings.homepage_rows : []);
      setPostStyle(siteSettings.post_style === 'boxed' ? 'boxed' : 'seamless');
      setEdtechCarousel(siteSettings.edtech_carousel === true);
      setFooterNote(siteSettings.footer_note || '');
      setPrimaryColor(siteSettings.primary_color || '#10b981');
      setBgColor(siteSettings.bg_color || '#050505');
      setHeaderBgColor(siteSettings.header_bg_color || '');
      setFooterBgColor(siteSettings.footer_bg_color || '');
      setCardBgColor(siteSettings.card_bg_color || '#111113');
      setTextColor(siteSettings.text_color || '#f4f4f5');
      setBtnTextColor(siteSettings.btn_text_color || '#050505');
      const resolvedBgMode = siteSettings.page_bg_mode || siteSettings.bg_mode;
      setBgMode(resolvedBgMode === 'linear' || resolvedBgMode === 'radial' ? resolvedBgMode : 'solid');
      const bgStopsSrc = siteSettings.page_gradient?.stops?.length ? siteSettings.page_gradient.stops : siteSettings.bg_gradient_stops;
      setBgGradientStops(
        Array.isArray(bgStopsSrc) && bgStopsSrc.length >= 2
          ? bgStopsSrc.join(', ')
          : '#050505, #0f172a'
      );
      setBgGradientAngle(Number(siteSettings.page_gradient?.angle ?? siteSettings.bg_gradient_angle ?? 135));
      setHeaderBgMode(siteSettings.header_bg_mode === 'linear' || siteSettings.header_bg_mode === 'radial' ? siteSettings.header_bg_mode : 'solid');
      const hdrStopsSrc = siteSettings.header_gradient?.stops?.length ? siteSettings.header_gradient.stops : siteSettings.header_bg_gradient_stops;
      setHeaderBgGradientStops(Array.isArray(hdrStopsSrc) ? hdrStopsSrc.join(', ') : '');
      setHeaderBgGradientAngle(Number(siteSettings.header_gradient?.angle ?? siteSettings.header_bg_gradient_angle ?? 90));
      setFooterBgMode(siteSettings.footer_bg_mode === 'linear' || siteSettings.footer_bg_mode === 'radial' ? siteSettings.footer_bg_mode : 'solid');
      const ftrStopsSrc = siteSettings.footer_gradient?.stops?.length ? siteSettings.footer_gradient.stops : siteSettings.footer_bg_gradient_stops;
      setFooterBgGradientStops(Array.isArray(ftrStopsSrc) ? ftrStopsSrc.join(', ') : '');
      setFooterBgGradientAngle(Number(siteSettings.footer_gradient?.angle ?? siteSettings.footer_bg_gradient_angle ?? 90));
      setCustomThemeCss(siteSettings.custom_theme_css || '');
      setTextSize(siteSettings.text_size || 'normal');
      setMobileCols(Number(siteSettings.mobile_cols) || 2);
      setDesktopCols(Number(siteSettings.desktop_cols) || 3);
      setSiteNameColor(siteSettings.site_name_color || '');
      setSiteNameSize(siteSettings.site_name_size || 'normal');
      setShowDefaultHome(siteSettings.show_default_home || false);
      setDefaultHomeContent(siteSettings.default_home_content || '');
      setFooterButtons(siteSettings.footer_buttons || []);
    }
  }, [siteSettings, brandLogoUrl]);

  const [saveFeedback, setSaveFeedback] = useState<{ type: 'success' | 'warning' | 'error'; message: string } | null>(null);
  const [isSavingSettings, setIsSavingSettings] = useState(false);

  const buildSettingsPayload = (overrides: Partial<SiteSettings> = {}): SiteSettings => {
    const parsedBgStops = parseHexStops(bgGradientStops);
    const parsedBgAngle = Math.max(0, Math.min(360, Math.round(Number(bgGradientAngle) || 0)));
    const parsedHdrStops = parseHexStops(headerBgGradientStops);
    const parsedHdrAngle = Math.max(0, Math.min(360, Math.round(Number(headerBgGradientAngle) || 0)));
    const parsedFtrStops = parseHexStops(footerBgGradientStops);
    const parsedFtrAngle = Math.max(0, Math.min(360, Math.round(Number(footerBgGradientAngle) || 0)));
    const parsedNameStops = parseHexStops(siteNameGradientStops);
    const parsedNameAngle = Math.max(0, Math.min(360, Math.round(Number(siteNameGradientAngle) || 0)));
    const resolvedSocialLinks = (Array.isArray(footerButtons) ? footerButtons : [])
      .map((btn) => ({ label: String(btn?.label || '').trim(), url: String(btn?.url_or_page || '').trim() }))
      .filter((item) => item.label && item.url);

    return {
      ...(siteSettings || {}),
      id: siteSettings?.id || 'default',
      site_name: siteName.trim(),
      tagline: tagline.trim(),
      site_logo: effectiveBrandLogo,
      brand_logo_url: effectiveBrandLogo,
      site_favicon: '',
      show_logo: showLogo,
      show_favicon: showFavicon,
      logo_position: logoPosition,
      account_icon_position: accountIconPosition,
      account_icon_color: accountIconColor.trim(),
      account_icon_bg_color: accountIconBgColor.trim(),
      site_name_bold: siteNameBold,
      show_site_name: showSiteName,
      show_hero_heading: showHeroHeading,
      site_name_color: siteNameColor,
      site_name_mode: siteNameMode,
      site_name_gradient: { stops: parsedNameStops, angle: parsedNameAngle },
      site_name_size: siteNameSize,
      site_name_font_style: siteNameFontStyle,
      notice_enabled: noticeEnabled,
      notice_mode: noticeMode,
      notice_text: noticeText.trim(),
      notice_link: /^https:\/\//i.test(noticeLink.trim()) ? noticeLink.trim() : '',
      notice_image_url: /^https:\/\//i.test(noticeImageUrl.trim()) ? noticeImageUrl.trim() : '',
      notice_image_width: Math.max(16, Math.min(1200, Math.round(Number(noticeImageWidth) || 120))),
      notice_image_height: Math.max(16, Math.min(160, Math.round(Number(noticeImageHeight) || 32))),
      notice_direction: noticeDirection,
      notice_speed: noticeSpeed,
      notice_bg_color: noticeBgColor,
      notice_text_color: noticeTextColor,
      notice_size: noticeSize,
      notice_font_size: Math.max(10, Math.min(28, Math.round(Number(noticeFontSize) || 14))),
      notice_bold: noticeFontWeight >= 600,
      notice_font_weight: noticeFontWeight,
      notice_font_style: noticeFontStyle,
      category_display_mode: categoryDisplayMode,
      category_desktop_max: Math.max(1, Math.round(Number(categoryDesktopMax) || 8)),
      category_mobile_max: Math.max(0, Number.isFinite(Number(categoryMobileMax)) ? Math.round(Number(categoryMobileMax)) : 3),
      category_show_names_desktop: categoryShowNamesDesktop,
      category_show_names_mobile: categoryShowNamesMobile,
      category_text_color: /^#[0-9a-fA-F]{3,8}$/.test(categoryTextColor.trim()) ? categoryTextColor.trim() : '',
      category_font_size: Math.max(12, Math.min(20, Math.round(Number(categoryFontSize) || 14))),
      category_icon_position: categoryIconPosition,
      category_icon_size: Math.max(12, Math.min(48, Math.round(Number(categoryIconSize) || 18))),
      ad_banners_enabled: adBannersEnabled,
      ad_banners: adBanners
        .filter((b) => b && /^https:\/\//i.test(String(b.image_url || '').trim()))
        .map((b, idx) => ({
          id: b.id || `banner_${idx + 1}`,
          image_url: String(b.image_url || '').trim(),
          link_url: /^https:\/\//i.test(String(b.link_url || '').trim()) ? String(b.link_url || '').trim() : '',
          alt: String(b.alt || '').trim().slice(0, 120),
          order_index: idx + 1,
        })),
      ad_banners_direction: adBannersDirection,
      ad_banners_interval_sec: adBannersIntervalSec,
      ad_banners_pause_on_hover: adBannersPauseOnHover,
      featured_categories_enabled: featuredCategoriesEnabled,
      featured_categories_title: featuredCategoriesTitle.trim().slice(0, 80) || 'Featured Categories',
      featured_categories_auto_slide: featuredCategoriesAutoSlide,
      homepage_rows: homepageRows.map((row, idx) => ({
        id: String(row.id || `row_${idx + 1}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || `row_${idx + 1}`,
        title: String(row.title || '').trim().slice(0, 100),
        post_ids: Array.isArray(row.post_ids) ? row.post_ids.filter(Boolean).slice(0, 60) : [],
        mode: row.mode === 'slider' ? 'slider' : 'grid',
        auto_slide: row.auto_slide === true,
        interval_sec: ([3, 5, 7].includes(Number(row.interval_sec)) ? Number(row.interval_sec) : 5) as 3 | 5 | 7,
        enabled: row.enabled !== false,
      })),
      post_style: postStyle,
      edtech_carousel: edtechCarousel,
      primary_color: primaryColor,
      bg_color: bgColor,
      page_bg_mode: bgMode,
      page_gradient: { stops: parsedBgStops, angle: parsedBgAngle },
      bg_mode: bgMode,
      bg_gradient_stops: parsedBgStops,
      bg_gradient_angle: parsedBgAngle,
      header_bg_color: headerBgColor.trim(),
      header_bg_mode: headerBgMode,
      header_gradient: { stops: parsedHdrStops, angle: parsedHdrAngle },
      header_bg_gradient_stops: parsedHdrStops,
      header_bg_gradient_angle: parsedHdrAngle,
      card_bg_color: cardBgColor,
      footer_bg_color: footerBgColor.trim(),
      footer_bg_mode: footerBgMode,
      footer_gradient: { stops: parsedFtrStops, angle: parsedFtrAngle },
      footer_bg_gradient_stops: parsedFtrStops,
      footer_bg_gradient_angle: parsedFtrAngle,
      text_color: textColor,
      btn_text_color: btnTextColor,
      custom_theme_css: customThemeCss,
      footer_note: footerNote.trim(),
      social_links: resolvedSocialLinks,
      text_size: textSize,
      mobile_cols: mobileCols as 1 | 2 | 3,
      desktop_cols: desktopCols as 2 | 3 | 4 | 5 | 6,
      show_default_home: showDefaultHome,
      default_home_content: defaultHomeFormatType === 'code' && !defaultHomeContent.startsWith('<!-- CODE:')
        ? `<!-- CODE:live_html -->
${defaultHomeContent}`
        : defaultHomeContent,
      default_home_format_type: defaultHomeFormatType as 'standard' | 'code',
      footer_buttons: footerButtons,
      ...overrides,
    };
  };

  const handleSaveSettingsSubmit = async () => {
    if (!onSaveSiteSettings) return;
    setIsSavingSettings(true);
    setSaveFeedback(null);
    try {
      const result = await onSaveSiteSettings(buildSettingsPayload());
      if (result && result.redeploy_error) {
        const msg = `Saved to settings, but live site redeploy failed: ${result.redeploy_error}`;
        setSaveFeedback({ type: 'warning', message: msg });
        showNotice(msg);
      } else if (result && result.redeployed) {
        const msg = 'Settings saved and live site redeployed successfully!';
        setSaveFeedback({ type: 'success', message: msg });
        showNotice(msg);
      } else {
        const msg = 'Settings saved!';
        setSaveFeedback({ type: 'success', message: msg });
        showNotice(msg);
      }
    } catch (err: any) {
      const msg = 'Error saving: ' + (err?.message || 'Unknown error');
      setSaveFeedback({ type: 'error', message: msg });
      showNotice(msg);
    } finally {
      setIsSavingSettings(false);
    }
  };

  // -------------------------------------------------------------------------
  // Client-owned (brand) coupons — BRAND_KV `coupons:{brand}` (no Neon)
  // -------------------------------------------------------------------------
  const couponBrandId = siteSettings?.brand_id || '';

  const loadCoupons = async () => {
    if (!couponBrandId) return;
    try {
      const result = await listBrandCoupons({ brandId: couponBrandId });
      setBrandCoupons(result.coupons || []);
    } catch (err: any) {
      showNotice('Coupons could not be loaded: ' + (err?.message || 'storage unavailable'));
    }
  };

  useEffect(() => {
    void loadCoupons();
    // Reload only when the brand changes; loadCoupons is stable for this screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [couponBrandId]);

  const handleSaveCoupon = async () => {
    if (!couponBrandId) {
      showNotice('Create the brand/site first, then add coupons.');
      return;
    }
    const code = couponForm.code.trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(code)) {
      showNotice('Use 3-32 letters, digits, _ or - for the coupon code.');
      return;
    }
    const value = Number(couponForm.value);
    if (!(value > 0)) {
      showNotice('Enter a discount value above 0.');
      return;
    }
    setCouponBusy('save');
    try {
      const result = await saveBrandCoupon({
        code,
        type: couponForm.type,
        value,
        expires_at: couponForm.expires_at.trim(),
        max_uses: couponForm.max_uses === '' ? 0 : Number(couponForm.max_uses),
        enabled: true,
      }, { brandId: couponBrandId });
      setBrandCoupons(result.coupons || []);
      setCouponForm({ code: '', type: 'percent', value: '', expires_at: '', max_uses: '' });
      showNotice(`Coupon ${code} saved (coupons:${result.brand || ''}).`);
    } catch (err: any) {
      showNotice('Coupon save failed: ' + (err?.message || 'storage unavailable'));
    } finally {
      setCouponBusy('');
    }
  };

  const handleToggleCoupon = async (coupon: any) => {
    if (!couponBrandId) return;
    setCouponBusy(coupon.code);
    try {
      const result = await saveBrandCoupon({
        code: coupon.code,
        type: coupon.type,
        value: coupon.value,
        expires_at: coupon.expires_at || '',
        max_uses: coupon.max_uses,
        enabled: coupon.status === 'off',
      }, { brandId: couponBrandId });
      setBrandCoupons(result.coupons || []);
      showNotice(coupon.status === 'off' ? 'Coupon enabled.' : 'Coupon disabled.');
    } catch (err: any) {
      showNotice(err?.message || 'Could not update the coupon.');
    } finally {
      setCouponBusy('');
    }
  };

  const handleDeleteCoupon = async (code: string) => {
    if (!couponBrandId) return;
    if (!(await showConfirm(`Delete coupon ${code}?`))) return;
    setCouponBusy(code);
    try {
      const result = await deleteBrandCoupon(code, { brandId: couponBrandId });
      setBrandCoupons(result.coupons || []);
      showNotice('Coupon deleted.');
    } catch (err: any) {
      showNotice(err?.message || 'Could not delete the coupon.');
    } finally {
      setCouponBusy('');
    }
  };

  // Brand Logo is managed exclusively in My Section -> Brands (single source of truth).

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>, isContentImage = false) => {
    if (disableExternalEffects) {
      showNotice('Image uploads are disabled in shared mode. Paste an existing image URL instead.');
      return;
    }
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      setIsUploading(true);
      // No-Code sites store media in the Middle Worker R2 bucket (no Supabase Storage).
      const ncSite = siteSettings as any;
      if (ncIsSiteConfigured(ncSite)) {
        const result = await ncUploadFile(ncSite, file);
        const uploadedUrl = result.data?.url || '';
        if (result.ok && uploadedUrl) {
          if (isContentImage) {
            const imageMarkdown = `
<img src="${uploadedUrl}" alt="Uploaded Image" style="max-width: 100%; border-radius: 8px;" />
`;
            setPostContent(prev => prev + '<br/>' + imageMarkdown + '<br/>');
            showNotice('Image uploaded and added to content!');
          } else {
            setPostThumbnail(uploadedUrl);
            showNotice('Thumbnail uploaded!');
          }
          return;
        }
        // 404/503 -> this brand has no No-Code site yet; fall back to Supabase Storage.
        if (result.status !== 404 && result.status !== 503) {
          showNotice(result.data?.message || 'Upload failed.');
          return;
        }
      }
      const fileExt = file.name.split('.').pop();
      const fileName = `${Math.random().toString(36).substring(2, 15)}_${Date.now()}.${fileExt}`;
      void fileName;
      const { url: imageUrl } = await uploadEditorImage(file, 'posts', siteSettings as any);
      if (!imageUrl) throw new Error('The image upload returned no URL.');

      if (isContentImage) {
        const imageMarkdown = `
<img src="${imageUrl}" alt="Uploaded Image" style="max-width: 100%; border-radius: 8px;" />
`;
        if (isLiveCode) {
          const textarea = document.getElementById('code-editor-textarea') as HTMLTextAreaElement;
          if (textarea) {
            const start = textarea.selectionStart;
            const end = textarea.selectionEnd;
            const before = postContent.substring(0, start);
            const after = postContent.substring(end);
            setPostContent(before + imageMarkdown + after);
            setTimeout(() => {
              textarea.selectionStart = textarea.selectionEnd = start + imageMarkdown.length;
              textarea.focus();
            }, 0);
          } else {
            setPostContent(prev => prev + imageMarkdown);
          }
        } else {
           // Rich text editor insertion
           setPostContent(prev => prev + '<br/>' + imageMarkdown + '<br/>');
        }
        showNotice('Image added to content!');
      } else {
        setPostThumbnail(imageUrl);
        showNotice('Thumbnail uploaded!');
      }
    } catch (err: any) {
      console.error('Error uploading image:', err);
      showNotice('Error uploading image: ' + err.message);
    } finally {
      setIsUploading(false);
    }
  };
  const [postContent, setPostContent] = useState('');
  const [editorMode, setEditorMode] = useState<'manual' | 'ai' | 'code'>('manual');
  const [isLiveCode, setIsLiveCode] = useState(false);
  const [codeLanguage, setCodeLanguage] = useState('live_html');
  const switchEditorMode = (nextMode: 'manual' | 'ai' | 'code') => {
    setEditorMode(nextMode);
    setIsLiveCode(nextMode === 'code');
  };

  // Prompt 6 — AI Designer state (inside the new-post / edit-post editor).
  // Everything here edits THIS post form; generation lands as a draft in
  // the form fields and is never auto-published.
  const [designerPrompt, setDesignerPrompt] = useState('');
  const [designerBlocks, setDesignerBlocks] = useState<DesignerBlock[]>([]);
  const [designerSeo, setDesignerSeo] = useState<any>(null);
  const [designerShape, setDesignerShape] = useState<any>({ shape: 'none', radius_pct: 0 });
  const [designerBusy, setDesignerBusy] = useState(false);
  const [designerNote, setDesignerNote] = useState('');
  const [designerPreviewMode, setDesignerPreviewMode] = useState<'desktop' | 'mobile'>('desktop');
  const [designerKind, setDesignerKind] = useState<'ecommerce' | 'edtech'>('ecommerce');
  const [designerBootstrap, setDesignerBootstrap] = useState<any>(null);
  const [confirmPublishPost, setConfirmPublishPost] = useState(false);
  const [showThumbnailShaper, setShowThumbnailShaper] = useState(false);
  const [draggedBlockId, setDraggedBlockId] = useState<string | null>(null);

  // The site-write-worker's designer routes are tenant-scoped by brand_id
  // (assertBrandOwned). In the No-Code bridge siteSettings carries the
  // brand's UUID as brand_id; brand_unique_code is the storefront code.
  const designerBrandId = String((siteSettings as any)?.brand_id || '').trim();
  const designerSiteKind: 'ecommerce' | 'edtech' = resolveSiteKind((siteSettings as any)?.site_type, provisionedSiteType);
  const designerSiteRef = {
    brand_unique_code: (siteSettings as any)?.brand_unique_code || '',
    subdomain: (siteSettings as any)?.subdomain || '',
    domain: (siteSettings as any)?.custom_domain || (siteSettings as any)?.domain || '',
    site_type: designerSiteKind,
  };

  // Authoritative site_type lookup from provisioned No-Code site when siteSettings lacks it.
  useEffect(() => {
    const brandCode = String((siteSettings as any)?.brand_unique_code || '').trim();
    const rawType = String((siteSettings as any)?.site_type || '').trim().toLowerCase();
    if (!brandCode || rawType) return;
    let active = true;
    ncGetSite(brandCode)
      .then((res) => {
        if (!active) return;
        const foundType = String(res.data?.site?.site_type || '').trim().toLowerCase();
        if (res.ok && foundType) setProvisionedSiteType(foundType);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [(siteSettings as any)?.brand_unique_code, (siteSettings as any)?.site_type]);

  // Never leave a pure ecommerce site stranded on the private courses tab.
  useEffect(() => {
    if (activeTab === 'courses' && designerSiteKind !== 'edtech') {
      setActiveTab('posts');
    }
  }, [activeTab, designerSiteKind]);

  const loadAdminReviews = async (statusFilter = reviewFilterStatus, targetFilter = reviewFilterTarget) => {
    const ncSite = siteSettings as any;
    if (!ncIsSiteConfigured(ncSite)) {
      setAdminReviews([]);
      setReviewError('No No-Code site is configured for this brand yet.');
      return;
    }
    setLoadingReviews(true);
    setReviewError(null);
    try {
      const params: { status?: string; target_type?: string; target_id?: string } = {};
      if (statusFilter) params.status = statusFilter;
      if (targetFilter) {
        const sep = targetFilter.indexOf(':');
        if (sep > 0) {
          params.target_type = targetFilter.slice(0, sep);
          params.target_id = targetFilter.slice(sep + 1);
        }
      }
      const res = await ncListReviews(ncSite, Object.keys(params).length > 0 ? params : undefined);
      if (!res.ok) {
        setReviewError(res.data?.message || `Failed to load reviews (HTTP ${res.status}).`);
        return;
      }
      setAdminReviews(Array.isArray(res.data?.reviews) ? res.data.reviews : []);
      if (res.data?.counts) setReviewCounts(res.data.counts);
      if (Array.isArray(res.data?.targets)) setReviewTargets(res.data.targets);
      if (res.data?.subscription) setReviewSubscription(res.data.subscription);
      if (res.data?.moderation === 'approve_first' || res.data?.moderation === 'auto') {
        setReviewModeration(res.data.moderation);
      }
    } catch (err: any) {
      setReviewError(err?.message || 'Failed to load reviews.');
    } finally {
      setLoadingReviews(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'reviews') {
      void loadAdminReviews(reviewFilterStatus, reviewFilterTarget);
    }
  }, [activeTab, reviewFilterStatus, reviewFilterTarget]);

  const handleSaveReviewModeration = async (nextMode: 'auto' | 'approve_first') => {
    const ncSite = siteSettings as any;
    if (!ncIsSiteConfigured(ncSite)) return;
    setReviewBusyId('__moderation__');
    setReviewError(null);
    try {
      const res = await ncModerateReview(ncSite, { moderation: nextMode });
      if (!res.ok) {
        setReviewError(res.data?.message || 'Failed to update review moderation setting.');
        return;
      }
      setReviewModeration(nextMode);
      showNotice(nextMode === 'approve_first'
        ? 'Reviews will wait for your approval before appearing publicly.'
        : 'Verified reviews will auto-publish immediately.');
    } catch (err: any) {
      setReviewError(err?.message || 'Failed to update review moderation setting.');
    } finally {
      setReviewBusyId(null);
    }
  };

  const handleReviewAction = async (reviewId: string, action: 'approve' | 'hide' | 'delete') => {
    const ncSite = siteSettings as any;
    if (!ncIsSiteConfigured(ncSite)) return;
    setReviewBusyId(reviewId);
    setReviewError(null);
    try {
      const res = action === 'delete'
        ? await ncDeleteReview(ncSite, reviewId)
        : await ncModerateReview(ncSite, { id: reviewId, action });
      if (!res.ok) {
        setReviewError(res.data?.message || `Failed to ${action} review.`);
        return;
      }
      await loadAdminReviews(reviewFilterStatus);
      showNotice(action === 'delete' ? 'Review deleted.' : action === 'approve' ? 'Review approved.' : 'Review hidden.');
    } catch (err: any) {
      setReviewError(err?.message || `Failed to ${action} review.`);
    } finally {
      setReviewBusyId(null);
    }
  };

  // Keep EdTech Course ID dropdown synced with independent courses created in Courses & Videos.
  useEffect(() => {
    if (designerSiteKind !== 'edtech') return;
    if (!ncIsSiteConfigured(designerSiteRef)) return;
    let active = true;
    setAvailableCoursesError(null);
    ncListCourses(designerSiteRef)
      .then((res) => {
        if (!active) return;
        if (!res.ok) {
          setAvailableCoursesError(
            res.data?.message || res.data?.error || `Could not load courses (HTTP ${res.status || 'error'}).`,
          );
          return;
        }
        const list = Array.isArray((res.data as any)?.courses) ? (res.data as any).courses : [];
        setAvailableCourses(list);
        setAvailableCoursesError(null);
      })
      .catch((err: any) => {
        if (!active) return;
        setAvailableCoursesError(err?.message || 'Could not load courses. Please retry.');
      });
    return () => { active = false; };
  }, [designerSiteKind, designerSiteRef.brand_unique_code, designerSiteRef.subdomain, designerSiteRef.domain, activeTab]);

  const designerRedAlert = checkDesignerRedAlert(designerBlocks, isLiveCode ? postContent : undefined);

  const resetDesignerState = () => {
    setDesignerPrompt('');
    setDesignerBlocks([]);
    setDesignerSeo(null);
    setDesignerShape({ shape: 'none', radius_pct: 0 });
    setDesignerBusy(false);
    setDesignerNote('');
    setDesignerPreviewMode('desktop');
    setDesignerKind(designerSiteKind);
    setConfirmPublishPost(false);
    setShowThumbnailShaper(false);
    setDraggedBlockId(null);
  };

  const patchDesignerBlock = (id: string, patch: Partial<DesignerBlock>) => {
    setDesignerBlocks((current) => current.map((block) => (block.id === id ? { ...block, ...patch } : block)));
  };

  const moveDesignerBlock = (index: number, direction: -1 | 1) => {
    setDesignerBlocks((current) => {
      const next = [...current];
      const target = index + direction;
      if (target < 0 || target >= next.length) return current;
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  };

  // Bootstrap the designer for this brand (composer gating + saved draft).
  const loadDesignerBootstrap = async () => {
    if (!designerBrandId) return;
    try {
      const data = await designerApi(`/bootstrap?brand_id=${encodeURIComponent(designerBrandId)}`);
      setDesignerBootstrap(data);
      if (data.site_kind) setDesignerKind(data.site_kind === 'edtech' ? 'edtech' : 'ecommerce');
      if (data.draft && Array.isArray(data.draft.blocks) && data.draft.blocks.length && !designerBlocks.length) {
        applyDesignerDraft(data.draft, { silent: true });
      }
    } catch {
      // Bootstrap is best-effort: the editor still works fully offline/local.
      setDesignerBootstrap(null);
    }
  };

  // Apply a server draft (generation result / example / rollback) into THIS
  // post form as a DRAFT — title, slug, summary, SEO, blocks, shape, thumb.
  const applyDesignerDraft = (draft: any, opts: { silent?: boolean } = {}) => {
    if (!draft || typeof draft !== 'object') return;
    const blocks = Array.isArray(draft.blocks) ? draft.blocks.map(designerNormalizeBlock) : [];
    setDesignerBlocks(blocks);
    if (draft.seo) setDesignerSeo(draft.seo);
    if (draft.shape) setDesignerShape(draft.shape);
    if (draft.site_kind) setDesignerKind(draft.site_kind === 'edtech' ? 'edtech' : 'ecommerce');
    if (draft.title) {
      setPostTitle(String(draft.title));
      const slug = String(draft.seo?.slug || String(draft.title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, ''));
      if (slug && !editingPost) setPostSlug(slug);
    }
    if (draft.summary) setSeoDescription(String(draft.summary).slice(0, 180));
    if (draft.seo?.meta_title) setSeoTitle(String(draft.seo.meta_title));
    if (draft.seo?.meta_description) setSeoDescription(String(draft.seo.meta_description));
    if (Array.isArray(draft.keywords) && draft.keywords.length) setSeoKeywords(draft.keywords.join(', '));
    if (draft.thumbnail) setPostThumbnail(String(draft.thumbnail));
    if (draft.category && categories.length) {
      const match = categories.find((c) => c.slug === draft.category || c.id === draft.category);
      if (match) setPostCategory(match.id);
    }
    if (blocks.length) {
      const bodyText = blocks
        .map((block) => [block.heading, block.body].filter(Boolean).join('\n'))
        .filter(Boolean)
        .join('\n\n');
      if (bodyText && !isLiveCode) setPostContent(bodyText);
    }
    if (!opts.silent) showNotice('AI draft applied to this post as a Draft — review it, then click Publish when ready. Nothing was auto-published.');
  };

  const designerDraftPayload = () => ({
    title: postTitle.trim(),
    summary: seoDescription.trim(),
    category: categories.find((c) => c.id === postCategory)?.slug || 'general',
    site_kind: designerKind,
    thumbnail: postThumbnail.trim(),
    keywords: seoKeywords.split(',').map((k) => k.trim()).filter(Boolean),
    blocks: designerBlocks,
    shape: designerShape,
  });

  // Form State for Category Creation / Edit
  const [catName, setCatName] = useState('');
  const [catSlug, setCatSlug] = useState('');
  const [catOrder, setCatOrder] = useState(1);
  const [catDesc, setCatDesc] = useState('');
  const [catParentId, setCatParentId] = useState<string | null>(null);
  const [catDisplayMode, setCatDisplayMode] = useState<'' | 'text' | 'icon' | 'image' | 'icon_text' | 'image_text'>('');
  const [catIconName, setCatIconName] = useState('');
  const [catIconImage, setCatIconImage] = useState('');
  const [catCustomBadge, setCatCustomBadge] = useState('');
  const [catFeatured, setCatFeatured] = useState(false);
  const [catFeaturedOrder, setCatFeaturedOrder] = useState(1);
  const [catFeaturedImage, setCatFeaturedImage] = useState('');
  const [catFeaturedShowName, setCatFeaturedShowName] = useState(true);
  const [catFeaturedDisplayMode, setCatFeaturedDisplayMode] = useState<'icon' | 'icon_text' | 'image' | 'image_text'>('icon_text');
  const [catFeaturedTextColor, setCatFeaturedTextColor] = useState('');
  const [catFeaturedTextSize, setCatFeaturedTextSize] = useState<'small' | 'normal' | 'large'>('normal');
  const [catFeaturedTextBold, setCatFeaturedTextBold] = useState(false);
  const [catFormError, setCatFormError] = useState('');
  const [catUploadingField, setCatUploadingField] = useState<'icon' | 'featured' | null>(null);
  // Separate "Make Featured / Edit Featured" modal state (linked strictly to an existing category).
  const [featuredModalCat, setFeaturedModalCat] = useState<Category | null>(null);
  const [featLabel, setFeatLabel] = useState('');
  const [featOrder, setFeatOrder] = useState(1);
  const [featDisplayMode, setFeatDisplayMode] = useState<'icon' | 'icon_text' | 'image' | 'image_text'>('image_text');
  const [featImage, setFeatImage] = useState('');
  const [featIconPosition, setFeatIconPosition] = useState<IconPosition>('top');
  const [featIconSize, setFeatIconSize] = useState(64);
  const [featTextColor, setFeatTextColor] = useState('');
  const [featTextSize, setFeatTextSize] = useState<'small' | 'normal' | 'large'>('normal');
  const [featTextBold, setFeatTextBold] = useState(false);
  const [featModalError, setFeatModalError] = useState('');
  const [featUploading, setFeatUploading] = useState(false);

  const showNotice = (msg: string) => {
    setStatusNotice(msg);
    setTimeout(() => setStatusNotice(null), 3500);
  };

  // ---- Prompt 6 AI Designer actions (inside new-post / edit-post) ----
  // Full generation = 35 credits, single-block regeneration = 12 credits.
  // The durable 4-step Cloudflare Workflow saves the result as a DRAFT;
  // this form then polls the bootstrap route and applies it locally.
  // Nothing here ever publishes by itself.
  const handleDesignerGenerate = async (singleBlockId = '') => {
    if (!designerBrandId) {
      showNotice('AI generation needs this site\'s brand — open the editor from a configured Website Builder site.');
      return;
    }
    if (designerRedAlert) {
      showNotice(designerRedAlert.message);
      return;
    }
    setDesignerBusy(true);
    setDesignerNote(singleBlockId ? 'Regenerating this block (12 credits)…' : 'Generating your post draft (35 credits)…');
    try {
      const mediaRefs: string[] = [];
      if (postThumbnail.trim()) mediaRefs.push(`Cover Thumbnail URL: ${postThumbnail.trim()}`);
      insideImages.forEach((imgUrl, idx) => {
        if (imgUrl.trim()) mediaRefs.push(`Inside Image ${idx + 1} URL: ${imgUrl.trim()}`);
      });
      if (postVideoUrl.trim()) mediaRefs.push(`Video URL: ${postVideoUrl.trim()}`);
      if (postVideoThumbnail.trim() && postVideoThumbnail.trim() !== postThumbnail.trim()) {
        mediaRefs.push(`Video Thumbnail URL: ${postVideoThumbnail.trim()}`);
      }
      const enrichedPrompt = mediaRefs.length
        ? `${designerPrompt.trim()}\n\nAttached media URLs (use these exact URLs where appropriate):\n${mediaRefs.join('\n')}`.trim()
        : designerPrompt;
      const data = await designerApi('/generate', {
        method: 'POST',
        body: {
          brand_id: designerBrandId,
          site_kind: designerKind,
          prompt: enrichedPrompt,
          title: postTitle.trim(),
          thumbnail: postThumbnail.trim() || undefined,
          inside_images: insideImages.length ? insideImages : undefined,
          video_url: postVideoUrl.trim() || undefined,
          video_thumbnail: postVideoThumbnail.trim() || undefined,
          language: 'en',
          category: categories.find((c) => c.id === postCategory)?.slug || 'general',
          block_id: singleBlockId,
        },
      });
      showNotice(`AI generation started (${data.credits_cost} credits). The draft will appear in this editor shortly — it is never auto-published.`);
      // Poll the bootstrap draft until the workflow's validation-draft-save
      // step lands (bounded, so the editor never spins forever).
      const startedAt = Date.now();
      const poll = async (): Promise<void> => {
        if (Date.now() - startedAt > 90000) {
          setDesignerNote('Generation is still running in the background — click “Load saved AI draft” in a moment.');
          setDesignerBusy(false);
          return;
        }
        try {
          const boot = await designerApi(`/bootstrap?brand_id=${encodeURIComponent(designerBrandId)}`);
          setDesignerBootstrap(boot);
          const updated = boot.draft?.updated_at ? Date.parse(boot.draft.updated_at) : 0;
          if (boot.draft && updated >= startedAt - 5000) {
            applyDesignerDraft(boot.draft);
            setDesignerNote('AI draft applied — review it below, then Publish when ready.');
            setDesignerBusy(false);
            return;
          }
        } catch { /* keep polling */ }
        window.setTimeout(() => { void poll(); }, 4000);
      };
      window.setTimeout(() => { void poll(); }, 4000);
    } catch (error: any) {
      showNotice(error?.message || 'Generation could not start.');
      setDesignerNote('');
      setDesignerBusy(false);
    }
  };

  const handleDesignerSaveDraft = async () => {
    if (!designerBrandId) {
      showNotice('Save Draft needs this site\'s brand id.');
      return;
    }
    if (designerRedAlert) {
      showNotice(designerRedAlert.message);
      return;
    }
    setDesignerBusy(true);
    try {
      const data = await designerApi('/draft', {
        method: 'POST',
        body: { brand_id: designerBrandId, site_kind: designerKind, draft: designerDraftPayload() },
      });
      if (data.draft) applyDesignerDraft(data.draft, { silent: true });
      showNotice(data.valid ? 'AI draft saved for this brand.' : `Draft saved with a warning: ${data.red_alert?.message || 'validation issue'}`);
    } catch (error: any) {
      showNotice(error?.message || 'Could not save the AI draft.');
    } finally {
      setDesignerBusy(false);
    }
  };

  const handleDesignerPublish = async () => {
    if (!designerBrandId) {
      showNotice('Publish needs this site\'s brand id.');
      return;
    }
    if (designerRedAlert) {
      showNotice(designerRedAlert.message);
      setConfirmPublishPost(false);
      return;
    }
    setDesignerBusy(true);
    try {
      const data = await designerApi('/publish', {
        method: 'POST',
        body: { brand_id: designerBrandId, draft: designerDraftPayload() },
      });
      showNotice(`Published: ${data.post?.slug || 'post'} is live on your No-Code site.`);
      setConfirmPublishPost(false);
      await loadDesignerBootstrap();
      setActiveTab(isCustomPage ? 'pages' : 'posts');
    } catch (error: any) {
      showNotice(error?.message || 'Publish was blocked.');
      setConfirmPublishPost(false);
    } finally {
      setDesignerBusy(false);
    }
  };

  const handleDesignerRollback = async () => {
    if (!designerBrandId) return;
    setDesignerBusy(true);
    try {
      const data = await designerApi('/rollback', { method: 'POST', body: { brand_id: designerBrandId } });
      if (data.draft) applyDesignerDraft(data.draft, { silent: true });
      showNotice('Rolled back to the previous published version.');
      await loadDesignerBootstrap();
    } catch (error: any) {
      showNotice(error?.message || 'Rollback failed.');
    } finally {
      setDesignerBusy(false);
    }
  };

  const handleDesignerLoadExample = async (kind: 'ecommerce' | 'edtech') => {
    if (!designerBrandId) {
      showNotice('Examples need this site\'s brand id.');
      return;
    }
    setDesignerBusy(true);
    try {
      const data = await designerApi('/load-example', { method: 'POST', body: { brand_id: designerBrandId, site_kind: kind } });
      if (data.draft) applyDesignerDraft(data.draft);
    } catch (error: any) {
      showNotice(error?.message || 'Could not load the example.');
    } finally {
      setDesignerBusy(false);
    }
  };

  const handleStartNewPost = (isPage = false) => {
    setEditingPost(null);
    setPostTitle('');
    setPostSlug('');
    setPostCategory(categories[0]?.id || '');
    setPostThumbnail('');
    setInsideImages([]);
    setShowVideoDetailsBuilder(false);
    setVdLabel('Watch Video & Details');
    setVdDetails('');
    setVdVideoUrl('');
    setShowDetailsBtn(false);
    setCardAspect('4:3');
    setCardFit('cover');
    setShowCardTitle(true);
    setCardActionMode('none');
    setCardActionLabel('');
    setShowShareBtn(true);
    setShowThumbnail(true);
    setShowFullPost(false);
    setShowAsLanding(false);
    setIsEditingPage(isPage);
    setIsCustomPage(isPage);
    setPostStatus('published');
    setShowOnHome(!isPage);
    setHomepagePlacement('below_grid');
    setShowViews(true);
    setCustomCourseIdMode(false);
    setSeoTitle('');
    setSeoDescription('');
    setSeoKeywords('');
    setReviewsEnabled(true);
    setProductType(designerSiteKind === 'edtech' ? 'digital' : 'physical');
    setPaymentMode('full_advance');
    setProductCategoryTag('general');
    setDigitalSettings({ buttons: [] });
    setProductStock(-1);
    setStockAutoDecrement(true);
    setStockBlockWhenZero(true);
    setLowStockAlert(true);
    setLowStockThreshold(5);
    setAuthenticityType('');
    setPostSerial('');
    setCourseId('');
    setPostPrice(0);
    setSyncToSocialAgent(true);
    setPostVideoUrl('');
    setPostVideoThumbnail('');
    setPostVideoRadius(0);
    setCardAnimation('none');
    setDragBlockIdx(null);
    setHiddenEditorBlocks({});
    setPreviewDevice('desktop');
    setEdtechAskOptionalInfo(false);
    setVdAsButton(false);
    setVdBtnColor('#10b981');
    setVdBtnSize('md');
    setVdBtnAnim('none');
    setShowBuyBtnBuilder(false);
    setBuyBtnLabel(designerSiteKind === 'edtech' ? 'Enroll Now' : 'Buy Now');
    setBuyBtnColor('#10b981');
    setBuyBtnSize('md');
    setBuyBtnAnim('none');
    setBuyBtnAlign('left');
    setLastCroppedVariant(null);
    setShowSettingsPanel(false);
    setShowSeoPanel(false);
    setShowProductPanel(false);
    setShowVariantsPanel(false);
    setSliderIntervalMs(3000);
    setSoldBadge('');
    setStockStatus('in_stock');
    setShowTrustAccordion(true);
    setProductDetailsText('');
    setTrustPointsText('');
    setOrderInstructionsText('');
    setOrderVideoUrl('');
    setAdvanceAmount(0);
    setDeliveryZones({ inside_dhaka: 70, sub_dhaka: 100, outside_dhaka: 120, custom_zones: [] });
    setVariantsList([]);
    setExpandedVariantIdx(null);
    setAddingCustomCat(false);
    setNewCustomCatName('');
    setPostCouponCode('');
    setPostCouponType('percent');
    setPostCouponValue('');
    setPostCouponMaxUses('');
    setPostCouponExpiresAt('');
    setCustomerFieldsList(
      designerSiteKind === 'edtech'
        ? [
            { name: 'customer_name', label: 'Your name (optional)', type: 'text', required: false, placeholder: 'Full name' },
            { name: 'customer_phone', label: 'Phone number (optional)', type: 'tel', required: false, placeholder: '01XXXXXXXXX' },
            { name: 'customer_email', label: 'Email (optional)', type: 'email', required: false, placeholder: 'student@example.com' },
          ]
        : [
            { name: 'customer_name', label: 'Your name', type: 'text', required: true, placeholder: 'Full name' },
            { name: 'customer_phone', label: 'Phone number', type: 'tel', required: true, placeholder: '01XXXXXXXXX' },
            { name: 'customer_address', label: 'Delivery address', type: 'textarea', required: true, placeholder: 'House, road, area, district' },
          ],
    );
    setShowThumbnailShaper(false);
    setPostContent(`# New Admission Module

Write comprehensive lecture notes, problem sets, and key insights here.

##  Key Highlights
- Concept 1
- Concept 2

##  Practice Exercises
1. Problem statement
`);
    resetDesignerState();
    switchEditorMode('manual');
    void loadDesignerBootstrap();
    setActiveTab('new-post');
  };

  const handleEditPost = (p: Post) => {
    setEditingPost(p);
    const cleanTitle = (p.title && !['untitled', 'untitled post'].includes(p.title.trim().toLowerCase())) ? p.title : '';
    setPostTitle(cleanTitle);
    setPostSlug(p.slug);
    setPostCategory(p.category_id);
    setPostThumbnail(p.thumbnail);
    setPostContent(p.content);
    const editingAsPage = Boolean(p.is_custom_page) || activeTab === 'pages';
    setIsEditingPage(editingAsPage);
    const loadedPrivate = editingAsPage ? Boolean(p.is_private ?? (p as any).is_hidden ?? true) : false;
    setIsCustomPage(loadedPrivate);
    setPostStatus(p.status === 'draft' ? 'draft' : 'published');
    setShowOnHome(editingAsPage && loadedPrivate ? false : p.show_on_home !== false);
    setHomepagePlacement(p.homepage_placement === 'below_banner' ? 'below_banner' : 'below_grid');
    setShowViews(p.show_views !== false);
    setCustomCourseIdMode(false);
    setSeoTitle(p.seo_title || (p as any).seoTitle || cleanTitle);
    setSeoDescription(p.seo_description || (p as any).seoDescription || p.summary || '');
    setSeoKeywords(Array.isArray(p.tags) ? p.tags.join(', ') : (p.tags || ''));
    setReviewsEnabled(p.reviews_enabled !== false);
    const editCardAny: any = p as any;
    const restoredActionMode = editCardAny.card_action_mode
      ? normalizeCardActionMode(editCardAny.card_action_mode)
      : (p.show_details_btn === true ? 'custom' : 'none');
    setCardAspect(normalizeCardAspect(editCardAny.card_aspect));
    setCardFit(normalizeCardFit(editCardAny.card_fit));
    setShowCardTitle(editCardAny.show_card_title !== false);
    setCardActionMode(restoredActionMode);
    setCardActionLabel(String(editCardAny.card_action_label || (p.show_details_btn === true && !editCardAny.card_action_mode ? 'View Details' : '')));
    setShowDetailsBtn(restoredActionMode !== 'none');
    setShowShareBtn(p.show_share_btn ?? true);
    setShowThumbnail(p.show_thumbnail ?? true);
    setShowFullPost(p.show_full_post ?? false);
    setShowAsLanding(p.show_as_landing ?? false);
    setShowSettingsPanel(false);
    setShowSeoPanel(false);
    setShowProductPanel(false);
    setShowThumbnailShaper(false);
    const legacyType = p.product_type || 'physical';
    const editAnyEarly: any = p as any;
    setProductType(legacyType);
    setProductCategoryTag(
      String(editAnyEarly.product_category_tag || (legacyType === 'gadget' ? 'gadget' : 'general')).toLowerCase()
    );
    const savedPm = String(editAnyEarly.payment_mode || '').toLowerCase();
    if (savedPm === 'full_advance' || savedPm === 'partial_advance' || savedPm === 'full_cod') {
      setPaymentMode(savedPm);
    } else if (legacyType === 'just_form') {
      setPaymentMode('full_cod');
    } else if (Number(editAnyEarly.advance_amount) > 0) {
      setPaymentMode('partial_advance');
    } else {
      setPaymentMode('full_advance');
    }
    setDigitalSettings(p.digital_settings || { buttons: [] });
    setProductStock(typeof p.stock === 'number' ? p.stock : -1);
    setStockAutoDecrement(p.stock_auto_decrement !== false);
    setStockBlockWhenZero(p.stock_block_when_zero !== false);
    setLowStockAlert(p.low_stock_alert !== false);
    setLowStockThreshold(typeof p.low_stock_threshold === 'number' && p.low_stock_threshold > 0 ? p.low_stock_threshold : 5);
    setAuthenticityType(p.authenticity_type === 'original' || p.authenticity_type === 'master_copy' || p.authenticity_type === 'copy' ? p.authenticity_type : '');
    setPostSerial(typeof p.serial === 'number' ? p.serial : '');
    setCourseId(p.course_id || '');
    setPostPrice(typeof p.price === 'number' ? p.price : 0);
    const editAny: any = p as any;
    const savedSync = editAny.sync_to_social_agent ?? editAny.digital_settings?.sync_to_social_agent;
    setSyncToSocialAgent(savedSync !== false);
    setPostVideoUrl(String(editAny.video_url ?? editAny.digital_settings?.video_url ?? ''));
    setPostVideoThumbnail(String(editAny.video_thumbnail ?? editAny.digital_settings?.video_thumbnail ?? ''));
    setPostVideoRadius(clampVideoRadius(editAny.video_radius ?? editAny.digital_settings?.video_radius ?? 0));
    setInsideImages([]);
    setCardAnimation(normalizeCardAnimation(editAny.card_animation ?? editAny.digital_settings?.card_animation));
    setExpandedVariantIdx(null);
    setShowVideoDetailsBuilder(false);
    setVdAsButton(false);
    setVdBtnColor('#10b981');
    setVdBtnSize('md');
    setVdBtnAnim('none');
    setVdVideoUrl('');
    setShowBuyBtnBuilder(false);
    setBuyBtnLabel(p.course_id || designerSiteKind === 'edtech' ? 'Enroll Now' : 'Buy Now');
    setBuyBtnColor('#10b981');
    setBuyBtnSize('md');
    setBuyBtnAnim('none');
    setBuyBtnAlign('left');
    setLastCroppedVariant(null);
    setSliderIntervalMs(typeof editAny.slider_interval_ms === 'number' ? editAny.slider_interval_ms : 3000);
    setSoldBadge(String(editAny.sold_badge || ''));
    setStockStatus(editAny.stock_status === 'low_stock' || editAny.stock_status === 'out_of_stock' ? editAny.stock_status : 'in_stock');
    setShowTrustAccordion(editAny.show_trust_accordion !== false);
    setProductDetailsText(String(editAny.product_details || ''));
    setTrustPointsText(Array.isArray(editAny.trust_points) ? editAny.trust_points.join('\n') : String(editAny.trust_points || ''));
    setOrderInstructionsText(String(editAny.order_instructions || ''));
    setOrderVideoUrl(String(editAny.order_video_url || ''));
    setAdvanceAmount(Number(editAny.advance_amount) || 0);
    setDeliveryZones({
      inside_dhaka: Number(editAny.delivery_zones?.inside_dhaka ?? 70),
      sub_dhaka: Number(editAny.delivery_zones?.sub_dhaka ?? 100),
      outside_dhaka: Number(editAny.delivery_zones?.outside_dhaka ?? 120),
      custom_zones: Array.isArray(editAny.delivery_zones?.custom_zones)
        ? editAny.delivery_zones.custom_zones.map((z: any) => ({
            ...(z?.key ? { key: String(z.key) } : {}),
            label: String(z?.label || ''),
            fee: Math.max(0, Number(z?.fee) || 0),
          }))
        : [],
    });
    setVariantsList(Array.isArray(editAny.variants) ? editAny.variants.map((v: any) => ({
      id: String(v?.id || ''),
      label: String(v?.label || ''),
      image_url: String(v?.image_url || ''),
      price: v?.price !== undefined && v?.price !== null && v?.price !== '' ? Number(v.price) : undefined,
      sizes: Array.isArray(v?.sizes) ? v.sizes.map((s: any) => ({
        size: String(typeof s === 'string' ? s : s?.size || ''),
        ...(s && typeof s === 'object' && s.price_override !== undefined && s.price_override !== '' ? { price_override: Number(s.price_override) } : {}),
        ...(s && typeof s === 'object' && s.stock !== undefined && s.stock !== '' ? { stock: Number(s.stock) } : {}),
      })) : [],
    })) : []);
    const savedPostCoupon = editAny.post_coupon;
    setPostCouponCode(String(savedPostCoupon?.code || ''));
    setPostCouponType(savedPostCoupon?.type === 'fixed' ? 'fixed' : 'percent');
    setPostCouponValue(savedPostCoupon?.value ? String(savedPostCoupon.value) : '');
    setPostCouponMaxUses(savedPostCoupon?.max_uses ? String(savedPostCoupon.max_uses) : '');
    setPostCouponExpiresAt(String(savedPostCoupon?.expires_at || ''));
    setAddingCustomCat(false);
    setNewCustomCatName('');
    const isCourseLikePost = legacyType === 'digital' || Boolean(p.course_id) || designerSiteKind === 'edtech';
    setCustomerFieldsList(
      Array.isArray(editAny.customer_fields) && editAny.customer_fields.length > 0
        ? editAny.customer_fields.map((f: any) => ({
            name: String(f?.name || ''),
            label: String(f?.label || f?.name || ''),
            type: (['text', 'email', 'tel', 'number', 'textarea', 'select'].includes(f?.type) ? f.type : 'text') as CustomerFieldConfig['type'],
            required: f?.required === true,
            placeholder: String(f?.placeholder || ''),
            options: Array.isArray(f?.options) ? f.options.map(String) : undefined,
          }))
        : isCourseLikePost
          ? [
              { name: 'customer_name', label: 'Your name (optional)', type: 'text', required: false, placeholder: 'Full name' },
              { name: 'customer_phone', label: 'Phone number (optional)', type: 'tel', required: false, placeholder: '01XXXXXXXXX' },
              { name: 'customer_email', label: 'Email (optional)', type: 'email', required: false, placeholder: 'student@example.com' },
            ]
          : [
              { name: 'customer_name', label: 'Your name', type: 'text', required: true, placeholder: 'Full name' },
              { name: 'customer_phone', label: 'Phone number', type: 'tel', required: true, placeholder: '01XXXXXXXXX' },
              { name: 'customer_address', label: 'Delivery address', type: 'textarea', required: true, placeholder: 'House, road, area, district' },
            ],
    );
    setShowVariantsPanel(Array.isArray(editAny.variants) && editAny.variants.length > 0);
    // Prompt 6: restore structured designer blocks/shape when this post
    // was published by the AI Designer (stored on the Post record).
    const anyPost: any = p as any;
    const savedBlocks = Array.isArray(anyPost.design_blocks) ? anyPost.design_blocks : anyPost.digital_settings?.design_blocks;
    resetDesignerState();
    if (Array.isArray(savedBlocks) && savedBlocks.length) {
      setDesignerBlocks(savedBlocks.map(designerNormalizeBlock));
    }
    const savedShape = anyPost.shape || anyPost.digital_settings?.shape;
    if (savedShape && typeof savedShape === 'object') setDesignerShape(savedShape);
    const savedSeo = anyPost.design_seo || anyPost.digital_settings?.design_seo;
    if (savedSeo && typeof savedSeo === 'object') setDesignerSeo(savedSeo);
    if (savedBlocks?.length && p.product_type === 'digital') setDesignerKind('edtech');
    switchEditorMode(p.format_type === 'code' ? 'code' : (Array.isArray(savedBlocks) && savedBlocks.length ? 'ai' : 'manual'));
    void loadDesignerBootstrap();
    setActiveTab('edit-post');
  };

  const handleAutoSlug = (title: string) => {
    const slug = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    setPostSlug(slug);
  };

  const handleSavePostForm = async (e: React.FormEvent) => {
    e.preventDefault();
    // Prompt 6 safety gate: a RED ALERT (unsafe code / non-social external
    // link) blocks Save & Publish immediately — in Code mode AND in the
    // Normal-mode designer blocks. The server re-validates on publish.
    if (designerRedAlert) {
      showNotice(`Blocked — ${designerRedAlert.message}`);
      return;
    }
    if (!postContent.trim()) {
      showNotice('Please provide content before publishing.');
      return;
    }
    const candidateSlug = postSlug.trim().toLowerCase();
    if (!editingPost && candidateSlug) {
      const existingSameSlug = posts.find((p) => String(p.slug || '').trim().toLowerCase() === candidateSlug);
      if (existingSameSlug) {
        showNotice(`Duplicate slug "${candidateSlug}" — already used by "${existingSameSlug.title || existingSameSlug.slug}" in this brand.`);
        return;
      }
    }

    const isPhysicalFlow = productType !== 'digital';
    const isGadgetCategory = isPhysicalFlow && productCategoryTag === 'gadget';
    const effectiveProductType: 'physical' | 'digital' | 'just_form' | 'gadget' = !isPhysicalFlow
      ? 'digital'
      : (isGadgetCategory ? 'gadget' : (paymentMode === 'full_cod' ? 'just_form' : 'physical'));

    // Gadget products must always declare Original / Master Copy / Copy before publishing.
    if (isGadgetCategory && !authenticityType) {
      showNotice('Gadget প্রোডাক্টে Original / Master Copy / Copy অবশ্যই নির্বাচন করতে হবে।');
      return;
    }
    // E-commerce physical/gadget products must carry a stock number (0 = out of stock,
    // -1 = unlimited). EdTech digital/course posts use the same field as a seat count.
    if (isPhysicalFlow && (productStock === '' || Number.isNaN(Number(productStock)))) {
      showNotice('স্টক (Stock) সংখ্যা দিন — ০ মানে স্টক শেষ, -১ মানে আনলিমিটেড।');
      return;
    }
    // Video thumbnail is optional — use explicit video poster or cover thumbnail if set.
    const trimmedVideoUrl = postVideoUrl.trim();
    const effectiveVideoThumb = safeHttpsUrl(postVideoThumbnail) || safeHttpsUrl(postThumbnail);
    const clampedVideoRadius = clampVideoRadius(postVideoRadius);

    // Normal mode with designer blocks: serialize the structured blocks
    // into the post body so every storefront (incl. plain-text fallback)
    // shows the full design, while design_blocks carries the structure.
    const blocksBodyText = !isLiveCode && designerBlocks.length
      ? designerBlocks
        .map((block) => [block.heading, block.subheading, block.body].filter(Boolean).join('\n'))
        .filter(Boolean)
        .join('\n\n')
      : '';
    const effectiveContent = blocksBodyText && blocksBodyText.trim() !== postContent.trim()
      ? `${postContent.trim()}\n\n${blocksBodyText}`
      : postContent;

    const finalContent = isLiveCode
      ? `<!-- CODE:${codeLanguage || 'live_html'} -->
${effectiveContent}`
      : effectiveContent;

    // Calculate effective SEO summary and tags
    const effectiveSummary = seoDescription.trim() || extractSnippet(postContent);
    const tagsArray = seoKeywords
      .split(',')
      .map(t => t.trim())
      .filter(Boolean);

    // Validate category exists in categories array or set to null
    const validCategory = categories.find((c) => c.id === postCategory)?.id
      || (!isEditingPage && categories.length > 0 ? categories[0].id : null);

    const cleanTitle = (!postTitle || ['untitled', 'untitled post'].includes(postTitle.trim().toLowerCase())) ? '' : postTitle.trim();

    const newOrUpdatedPost: Post = {
      id: editingPost?.id || `post_${Date.now()}`,
      title: cleanTitle,
      slug: postSlug.trim() || `post-${Date.now()}`,
      content: finalContent,
      category_id: validCategory as any,
      thumbnail: postThumbnail.trim(),
      created_at: editingPost?.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
      views_count: editingPost?.views_count || 1,
      format_type: isLiveCode ? 'code' : 'standard',
      code_language: isLiveCode ? (codeLanguage || 'live_html') : undefined,
      is_custom_page: isEditingPage,
      is_private: isEditingPage ? isCustomPage : false,
      is_hidden: isEditingPage ? isCustomPage : false,
      show_on_home: isEditingPage ? (isCustomPage || showAsLanding ? false : showOnHome) : showOnHome,
      homepage_placement: homepagePlacement,
      product_type: effectiveProductType,
      product_category_tag: isPhysicalFlow ? productCategoryTag : undefined,
      payment_mode: isPhysicalFlow ? paymentMode : 'full_advance',
      digital_settings: {
        ...(digitalSettings || { buttons: [] }),
        sync_to_social_agent: syncToSocialAgent,
        ...(trimmedVideoUrl ? { video_url: trimmedVideoUrl } : { video_url: undefined }),
        ...(effectiveVideoThumb ? { video_thumbnail: effectiveVideoThumb } : { video_thumbnail: undefined }),
        video_radius: clampedVideoRadius,
      },
      // Ready-to-wire Social Agent catalog / paylink sync flag + promo video metadata.
      sync_to_social_agent: syncToSocialAgent,
      ...(trimmedVideoUrl ? { video_url: trimmedVideoUrl } : {}),
      ...(effectiveVideoThumb && trimmedVideoUrl ? { video_thumbnail: effectiveVideoThumb } : {}),
      video_radius: clampedVideoRadius,
      // Prompt 6 structured designer fields (same names the backend
      // mirror + storefront renderer consume). Kept as extra keys via
      // the typed cast below so older Post consumers stay untouched.
      ...(designerBlocks.length ? {
        design_blocks: designerBlocks,
        design_seo: designerSeo || undefined,
        shape: designerShape,
      } as any : {}),
      // Inventory (3 ON/OFF controls) — kept apart from the courier settings.
      stock: Number(productStock),
      stock_auto_decrement: stockAutoDecrement,
      stock_block_when_zero: stockBlockWhenZero,
      low_stock_alert: lowStockAlert,
      low_stock_threshold: Math.max(1, Number(lowStockThreshold) || 5),
      // Gadget authenticity badge (mandatory when product category is "gadget").
      authenticity_type: isGadgetCategory ? authenticityType : undefined,
      show_details_btn: cardActionMode !== 'none',
      card_aspect: cardAspect,
      card_fit: cardFit,
      show_card_title: showCardTitle,
      card_action_mode: cardActionMode,
      card_action_label: cardActionMode === 'custom' ? cardActionLabel.trim().slice(0, 40) : '',
      show_share_btn: showShareBtn,
      show_thumbnail: showThumbnail,
      show_full_post: showFullPost,
      show_as_landing: showAsLanding,
      summary: effectiveSummary,
      tags: tagsArray,
      // No-Code KV fields (serial / course link / price / explicit SEO columns)
      serial: typeof postSerial === 'number' && postSerial > 0 ? postSerial : undefined,
      course_id: courseId.trim() || undefined,
      post_coupon: (() => {
        const cleanCode = postCouponCode.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
        const val = Number(postCouponValue);
        if (!cleanCode || !(val > 0)) return undefined;
        return {
          code: cleanCode,
          type: postCouponType,
          value: postCouponType === 'percent' ? Math.min(val, 100) : val,
          max_uses: postCouponMaxUses === '' ? 0 : Math.max(0, Math.trunc(Number(postCouponMaxUses) || 0)),
          expires_at: postCouponExpiresAt.trim(),
        };
      })(),
      price: Number(postPrice) || 0,
      seo_title: seoTitle.trim(),
      seo_description: effectiveSummary,
      seo_keywords: tagsArray,
      status: postStatus,
      show_views: showViews,
      reviews_enabled: reviewsEnabled,
      slider_interval_ms: sliderIntervalMs,
      card_animation: cardAnimation,
      sold_badge: soldBadge.trim() || undefined,
      stock_status: stockStatus,
      show_trust_accordion: showTrustAccordion,
      product_details: productDetailsText.trim() || undefined,
      trust_points: trustPointsText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
      order_instructions: orderInstructionsText.trim() || undefined,
      order_video_url: safeHttpsUrl(orderVideoUrl) || undefined,
      advance_amount: paymentMode === 'partial_advance' ? Math.max(0, Number(advanceAmount) || 0) : (paymentMode === 'full_cod' ? 0 : Math.max(0, Number(advanceAmount) || 0)),
      delivery_zones: {
        inside_dhaka: Math.max(0, Number(deliveryZones.inside_dhaka) || 0),
        sub_dhaka: Math.max(0, Number(deliveryZones.sub_dhaka) || 0),
        outside_dhaka: Math.max(0, Number(deliveryZones.outside_dhaka) || 0),
        ...(() => {
          const cleanCustom = (Array.isArray(deliveryZones.custom_zones) ? deliveryZones.custom_zones : [])
            .map((z) => ({
              label: String(z?.label || '').trim().slice(0, 60),
              fee: Math.max(0, Number(z?.fee) || 0),
              ...(z?.key ? { key: String(z.key).trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_') } : {}),
            }))
            .filter((z) => z.label.length > 0);
          return cleanCustom.length > 0 ? { custom_zones: cleanCustom } : {};
        })(),
      },
      variants: variantsList
        .filter((v) => v.label.trim())
        .map((v, idx) => ({
          id: (v.id.trim() || v.label.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || `v-${idx + 1}`).slice(0, 48),
          label: v.label.trim(),
          image_url: safeHttpsUrl(v.image_url) || '',
          ...(v.price !== undefined && Number.isFinite(Number(v.price)) ? { price: Math.max(0, Number(v.price)) } : {}),
          sizes: (Array.isArray(v.sizes) ? v.sizes : [])
            .filter((s) => String(s.size || '').trim())
            .map((s) => ({
              size: String(s.size).trim(),
              ...(s.price_override !== undefined && Number.isFinite(Number(s.price_override)) ? { price_override: Math.max(0, Number(s.price_override)) } : {}),
              ...(s.stock !== undefined && Number.isFinite(Number(s.stock)) ? { stock: Math.trunc(Number(s.stock)) } : {}),
            })),
        })),
      customer_fields: customerFieldsList
        .filter((f) => f.name.trim() && f.label.trim())
        .map((f) => ({
          name: f.name.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_'),
          label: f.label.trim(),
          type: f.type,
          required: Boolean(f.required),
          ...(f.placeholder ? { placeholder: f.placeholder } : {}),
          ...(f.type === 'select' && Array.isArray(f.options) && f.options.length ? { options: f.options } : {}),
        })),
    } as Post;

    // ---- No-Code Middle Worker publish (JWT + R2 thumbnail + serial), Supabase is the fallback ----
    const ncSite = siteSettings as any;
    if (ncIsSiteConfigured(ncSite)) {
      const categorySlug = categories.find((c) => c.id === postCategory)?.slug || 'general';
      try {
        const result = await ncPublishPost(
          ncSite,
          {
            slug: newOrUpdatedPost.slug,
            title: cleanTitle || newOrUpdatedPost.slug,
            body: finalContent,
            category: categorySlug,
            price: Number(postPrice) || 0,
            thumb_url: newOrUpdatedPost.thumbnail,
            product_type: effectiveProductType,
            product_category_tag: isPhysicalFlow ? productCategoryTag : undefined,
            payment_mode: isPhysicalFlow ? paymentMode : 'full_advance',
            stock: Number(productStock),
            stock_auto_decrement: stockAutoDecrement,
            stock_block_when_zero: stockBlockWhenZero,
            low_stock_alert: lowStockAlert,
            low_stock_threshold: Math.max(1, Number(lowStockThreshold) || 5),
            authenticity_type: isGadgetCategory ? authenticityType : '',
            seoTitle: seoTitle.trim(),
            seoDescription: effectiveSummary,
            seoKeywords: tagsArray,
            og_image: newOrUpdatedPost.thumbnail,
            isHidden: isEditingPage ? isCustomPage : false,
            is_private: isEditingPage ? isCustomPage : false,
            is_custom_page: isEditingPage,
            show_as_landing: isEditingPage ? showAsLanding : false,
            homepage_placement: homepagePlacement,
            status: postStatus,
            show_on_home: isEditingPage ? (isCustomPage || showAsLanding ? false : showOnHome) : showOnHome,
            show_views: showViews,
            reviews_enabled: reviewsEnabled,
            serial: typeof postSerial === 'number' && postSerial > 0 ? postSerial : undefined,
            course_id: courseId.trim(),
            sync_to_social_agent: syncToSocialAgent,
            video_url: trimmedVideoUrl || undefined,
            video_thumbnail: trimmedVideoUrl && effectiveVideoThumb ? effectiveVideoThumb : undefined,
            video_radius: clampedVideoRadius,
            card_animation: cardAnimation,
            card_aspect: cardAspect,
            card_fit: cardFit,
            show_card_title: showCardTitle,
            card_action_mode: cardActionMode,
            card_action_label: cardActionMode === 'custom' ? cardActionLabel.trim().slice(0, 40) : '',
            advance_amount: newOrUpdatedPost.advance_amount,
            slider_interval_ms: newOrUpdatedPost.slider_interval_ms,
            sold_badge: newOrUpdatedPost.sold_badge,
            stock_status: newOrUpdatedPost.stock_status,
            show_trust_accordion: newOrUpdatedPost.show_trust_accordion,
            product_details: newOrUpdatedPost.product_details,
            trust_points: newOrUpdatedPost.trust_points,
            order_instructions: newOrUpdatedPost.order_instructions,
            order_video_url: newOrUpdatedPost.order_video_url,
            delivery_zones: newOrUpdatedPost.delivery_zones,
            variants: newOrUpdatedPost.variants,
            customer_fields: newOrUpdatedPost.customer_fields,
            post_coupon: (newOrUpdatedPost as any).post_coupon || null,
          },
          editingPost
            ? { category: (editingPost as any).category_slug || categorySlug, slug: editingPost.slug }
            : null,
        );
        if (!result.ok) {
          if (result.status === 404) {
            // No No-Code site exists for this brand yet -> keep the Supabase path working.
            await onSavePost(newOrUpdatedPost);
            showNotice('Saved — no No-Code site was found for this brand yet.');
            setActiveTab(isCustomPage ? 'pages' : 'posts');
            return;
          }
          showNotice(result.data?.message || 'No-Code publish failed.');
          return;
        }
        const savedPost: Post = {
          ...newOrUpdatedPost,
          serial: typeof result.data?.serial === 'number' ? result.data.serial : newOrUpdatedPost.serial,
          course_id: result.data?.post?.course_id !== undefined ? (result.data.post.course_id || undefined) : newOrUpdatedPost.course_id,
          status: result.data?.post?.status === 'draft' ? 'draft' : postStatus,
          show_on_home: result.data?.post?.show_on_home !== undefined ? result.data.post.show_on_home !== false : showOnHome,
          show_views: result.data?.post?.show_views !== undefined ? result.data.post.show_views !== false : showViews,
          reviews_enabled: result.data?.post?.reviews_enabled !== undefined ? result.data.post.reviews_enabled !== false : reviewsEnabled,
          views_count: typeof result.data?.post?.views_count === 'number' ? result.data.post.views_count : newOrUpdatedPost.views_count,
        };
        onPostPublished?.(savedPost);
        showNotice(
          postStatus === 'draft'
            ? (isCustomPage ? 'Page saved as Draft (hidden from visitors).' : 'Post saved as Draft (unpublished).')
            : (isCustomPage
              ? (editingPost ? 'Hidden page updated on your No-Code site!' : 'Hidden page published to your No-Code site!')
              : (editingPost ? 'Post updated on your No-Code site!' : 'Post published to your No-Code site!')),
        );
        setActiveTab(isCustomPage ? 'pages' : 'posts');
        return;
      } catch (error: any) {
        showNotice('No-Code publish failed: ' + (error?.message || 'unknown error'));
        return;
      }
    }

    await onSavePost(newOrUpdatedPost);
    showNotice(
      postStatus === 'draft'
        ? (isCustomPage ? 'Page saved as Draft.' : 'Post saved as Draft.')
        : (isCustomPage
          ? (editingPost ? 'Custom Page updated successfully!' : 'New Page published successfully!')
          : (editingPost ? 'Post updated successfully!' : 'New post published successfully!')),
    );
    setActiveTab(isCustomPage ? 'pages' : 'posts');
  };

  const handleTogglePostField = async (post: Post, patch: { status?: 'published' | 'draft'; show_on_home?: boolean }) => {
    setTogglingPostId(post.id);
    const nextStatus: 'published' | 'draft' = patch.status ?? (post.status === 'draft' ? 'published' : 'draft');
    const nextShowOnHome: boolean = patch.show_on_home !== undefined ? patch.show_on_home : (post.show_on_home !== false);
    const updatedPost: Post = {
      ...post,
      status: nextStatus,
      show_on_home: nextShowOnHome,
    };
    const ncSite = siteSettings as any;
    const categorySlug = (post as any).category_slug || categories.find((c) => c.id === post.category_id)?.slug || 'general';
    try {
      if (ncIsSiteConfigured(ncSite)) {
        const result = await ncPublishPost(
          ncSite,
          {
            slug: post.slug,
            title: post.title || post.slug,
            body: post.content,
            category: categorySlug,
            price: Number(post.price) || 0,
            thumb_url: post.thumbnail,
            product_type: post.product_type || 'digital',
            isHidden: Boolean(post.is_custom_page && (post as any).is_hidden !== false),
            is_custom_page: Boolean(post.is_custom_page),
            status: nextStatus,
            show_on_home: nextShowOnHome,
            course_id: post.course_id || undefined,
            serial: typeof post.serial === 'number' && post.serial > 0 ? post.serial : undefined,
          },
          { category: categorySlug, slug: post.slug },
        );
        if (!result.ok && result.status !== 404) {
          showNotice(result.data?.message || 'Failed to update post visibility.');
          return;
        }
        if (result.status === 404) {
          await onSavePost(updatedPost);
        } else {
          onPostPublished?.(updatedPost);
        }
      } else {
        await onSavePost(updatedPost);
      }
      if (patch.status !== undefined) {
        showNotice(nextStatus === 'draft' ? `"${post.title || post.slug}" unpublished (Draft).` : `"${post.title || post.slug}" published!`);
      } else {
        showNotice(nextShowOnHome ? `"${post.title || post.slug}" is now shown on Home.` : `"${post.title || post.slug}" set to Landing Only.`);
      }
    } catch (error: any) {
      showNotice('Update failed: ' + (error?.message || 'unknown error'));
    } finally {
      setTogglingPostId(null);
    }
  };

  const resetCategoryForm = () => {
    setEditingCategory(null);
    setCatName('');
    setCatSlug('');
    setCatOrder(categories.filter((c) => !c.parent_id).length + 1);
    setCatDesc('');
    setCatParentId(null);
    setCatDisplayMode('');
    setCatIconName('');
    setCatIconImage('');
    setCatCustomBadge('');
    setCatFeatured(false);
    setCatFeaturedOrder(1);
    setCatFeaturedImage('');
    setCatFeaturedShowName(true);
    setCatFeaturedDisplayMode('icon_text');
    setCatFeaturedTextColor('');
    setCatFeaturedTextSize('normal');
    setCatFeaturedTextBold(false);
    setCatFormError('');
  };

  // Shared 16:9 Ad Banner upload handler (fixes missing ncSite reference & reads res.data.url).
  const handleUploadAdBanner = async (idx: number, file: File) => {
    const ncSite = siteSettings as any;
    if (!siteSettings || !ncIsSiteConfigured(ncSite)) {
      setAdBannerUploadError('Banner upload requires a connected site. Paste a safe https:// image URL instead.');
      return;
    }
    setAdBannerUploadingIdx(idx);
    setAdBannerUploadError('');
    try {
      const up = await ncUploadFile(ncSite, file);
      const uploadedUrl = String((up?.data as any)?.url || '').trim();
      if (up.ok && /^https:\/\//i.test(uploadedUrl)) {
        setAdBanners((prev) => prev.map((b, i) => (i === idx ? { ...b, image_url: uploadedUrl } : b)));
        setAdBannersEnabled(true);
        showNotice('16:9 banner uploaded! Click Save to publish it to your live site.');
      } else {
        setAdBannerUploadError((up?.data as any)?.message || 'Banner upload failed. Use a JPG, PNG, or WebP image (max 3 MB) or paste an https:// URL.');
      }
    } catch (err: any) {
      setAdBannerUploadError(err?.message || 'Banner upload failed. Please try again.');
    } finally {
      setAdBannerUploadingIdx(null);
    }
  };

  // Single shared 16:9 Ad Banner editor used in both Categories (Step 2) and Settings (4b).
  const renderAdBannerEditor = (heading: string, showSaveButton = false) => (
    <div className="space-y-3 rounded-xl bg-slate-800/40 border border-slate-700/60 p-3.5 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="text-xs font-bold text-white block">{heading}</span>
          <span className="text-[11px] text-slate-400">
            Displays directly below the Top Category Bar at a fixed 16:9 ratio. Add unlimited posters; auto-hides when OFF or empty.
          </span>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={adBannersEnabled}
              onChange={(e) => setAdBannersEnabled(e.target.checked)}
              className="w-4 h-4 accent-emerald-500"
            />
            <span>Enabled</span>
          </label>
          {showSaveButton && onSaveSiteSettings && (
            <button
              type="button"
              disabled={isSavingSettings}
              onClick={handleSaveSettingsSubmit}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
            >
              <Save className="w-3 h-3" />
              <span>{isSavingSettings ? 'Saving...' : 'Save Banners'}</span>
            </button>
          )}
        </div>
      </div>

      {!adBannersEnabled && adBanners.length > 0 && (
        <div className="rounded-lg bg-amber-500/10 border border-amber-500/30 px-3 py-1.5 text-[11px] text-amber-200">
          Turn <strong>Enabled</strong> ON so your uploaded banners show on the live site.
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        <div>
          <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">Slide Direction</label>
          <select
            value={adBannersDirection}
            onChange={(e) => setAdBannersDirection(e.target.value === 'rtl' ? 'rtl' : 'ltr')}
            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100"
          >
            <option value="ltr">Left &rarr; Right</option>
            <option value="rtl">Right &rarr; Left</option>
          </select>
        </div>
        <div>
          <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">Auto-Slide Timer</label>
          <select
            value={adBannersIntervalSec}
            onChange={(e) => setAdBannersIntervalSec(Number(e.target.value) as 2 | 3 | 5 | 7 | 10)}
            className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100"
          >
            <option value={2}>2 seconds</option>
            <option value={3}>3 seconds</option>
            <option value={5}>5 seconds</option>
            <option value={7}>7 seconds</option>
            <option value={10}>10 seconds</option>
          </select>
        </div>
        <label className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 cursor-pointer self-end h-[34px]">
          <span className="text-xs text-slate-200">Pause on Hover</span>
          <input
            type="checkbox"
            checked={adBannersPauseOnHover}
            onChange={(e) => setAdBannersPauseOnHover(e.target.checked)}
            className="w-4 h-4 accent-emerald-500"
          />
        </label>
      </div>

      {adBannerUploadError && (
        <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-[11px] text-rose-200">
          {adBannerUploadError}
        </div>
      )}

      <div className="space-y-2.5">
        {adBanners.map((banner, idx) => (
          <div key={banner.id || idx} className="rounded-lg bg-slate-900 border border-slate-800 p-2.5 space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
              <div className="sm:col-span-5">
                <input
                  type="url"
                  value={banner.image_url}
                  onChange={(e) => {
                    const next = adBanners.slice();
                    next[idx] = { ...banner, image_url: e.target.value };
                    setAdBanners(next);
                  }}
                  placeholder="https://... (16:9 image URL)"
                  className="w-full px-2.5 py-1.5 rounded bg-slate-950 border border-slate-700 text-xs text-slate-100"
                />
              </div>
              <div className="sm:col-span-4">
                <input
                  type="url"
                  value={banner.link_url || ''}
                  onChange={(e) => {
                    const next = adBanners.slice();
                    next[idx] = { ...banner, link_url: e.target.value };
                    setAdBanners(next);
                  }}
                  placeholder="Optional click link (https://...)"
                  className="w-full px-2.5 py-1.5 rounded bg-slate-950 border border-slate-700 text-xs text-slate-100"
                />
              </div>
              <div className="sm:col-span-3 flex items-center justify-end gap-1">
                <label className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 cursor-pointer whitespace-nowrap">
                  {adBannerUploadingIdx === idx ? 'Uploading...' : 'Upload'}
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    disabled={adBannerUploadingIdx !== null}
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (file) await handleUploadAdBanner(idx, file);
                    }}
                  />
                </label>
                <button
                  type="button"
                  disabled={idx === 0}
                  onClick={() => {
                    const next = adBanners.slice();
                    [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                    setAdBanners(next);
                  }}
                  className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 disabled:opacity-40 cursor-pointer"
                  title="Move Up"
                >
                  &uarr;
                </button>
                <button
                  type="button"
                  disabled={idx === adBanners.length - 1}
                  onClick={() => {
                    const next = adBanners.slice();
                    [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
                    setAdBanners(next);
                  }}
                  className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200 disabled:opacity-40 cursor-pointer"
                  title="Move Down"
                >
                  &darr;
                </button>
                <button
                  type="button"
                  onClick={() => setAdBanners(adBanners.filter((_, i) => i !== idx))}
                  className="px-2 py-1 rounded bg-rose-900/50 hover:bg-rose-800 text-[11px] text-rose-200 cursor-pointer"
                  title="Remove Banner"
                >
                  &times;
                </button>
              </div>
            </div>
            {banner.image_url && /^https:\/\//i.test(banner.image_url.trim()) && (
              <div className="w-full max-w-[260px] rounded-lg overflow-hidden border border-slate-700 bg-slate-950" style={{ aspectRatio: '16 / 9' }}>
                <img
                  src={banner.image_url.trim()}
                  alt={banner.alt || `Banner ${idx + 1}`}
                  className="w-full h-full object-cover"
                />
              </div>
            )}
          </div>
        ))}
        <button
          type="button"
          onClick={() => {
            setAdBannerUploadError('');
            setAdBanners((prev) => [
              ...prev,
              { id: `banner_${Date.now()}_${prev.length + 1}`, image_url: '', link_url: '', alt: '', order_index: prev.length + 1 },
            ]);
            if (adBanners.length === 0) setAdBannersEnabled(true);
          }}
          className="px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-xs font-semibold text-emerald-200 cursor-pointer"
        >
          + Add 16:9 Banner
        </button>
      </div>
    </div>
  );

  const handleUploadCategoryAsset = async (field: 'icon' | 'featured', file: File) => {
    if (!siteSettings || !ncIsSiteConfigured(siteSettings as any)) {
      setCatFormError('Image upload requires a connected site. Paste a safe https:// URL instead.');
      return;
    }
    setCatUploadingField(field);
    setCatFormError('');
    try {
      const up = await ncUploadFile(siteSettings as any, file);
      const url = String((up?.data as any)?.url || '');
      if (up.ok && /^https:\/\//i.test(url)) {
        if (field === 'icon') setCatIconImage(url);
        else setCatFeaturedImage(url);
        showNotice('Image uploaded!');
      } else {
        setCatFormError((up?.data as any)?.message || 'Upload failed. Paste an https:// URL.');
      }
    } catch (err: any) {
      setCatFormError(err?.message || 'Upload failed.');
    } finally {
      setCatUploadingField(null);
    }
  };

  const handleSaveCategoryForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setCatFormError('');
    if (!catName.trim()) {
      setCatFormError('Category name is required.');
      return;
    }
    const cleanDesc = catDesc.trim();
    if (catDesc.length > 500) {
      setCatFormError('SEO Description cannot exceed 500 characters.');
      return;
    }
    // Require non-empty SEO description on new categories (keep legacy blank records editable cleanly).
    const isNew = !editingCategory;
    if (isNew && !cleanDesc) {
      setCatFormError('SEO Description is required for new categories (up to 500 characters).');
      return;
    }
    if (editingCategory && editingCategory.description?.trim() && !cleanDesc) {
      setCatFormError('SEO Description cannot be cleared once set.');
      return;
    }

    const newCat: Category = {
      id: editingCategory?.id || `cat-${Date.now()}`,
      name: catName.trim(),
      slug: (catSlug.trim() || catName.toLowerCase().replace(/[^a-z0-9]+/g, '-')).replace(/^-+|-+$/g, ''),
      order_index: Math.max(1, Number(catOrder) || 1),
      description: cleanDesc.slice(0, 500),
      icon_name: catIconName.trim() || undefined,
      icon_image: catIconImage.trim() || undefined,
      custom_badge: catCustomBadge.trim() || undefined,
      parent_id: catParentId || null,
      display_mode: catDisplayMode || undefined,
      // Preserve existing featured configuration on edits; keep new categories clean & uncoupled.
      featured: editingCategory ? editingCategory.featured === true : false,
      featured_order: editingCategory ? Math.max(1, Math.min(999, Math.round(Number(editingCategory.featured_order) || 1))) : 1,
      featured_image: editingCategory?.featured_image || undefined,
      featured_show_name: editingCategory ? editingCategory.featured_show_name !== false : true,
      featured_display_mode: editingCategory?.featured_display_mode,
      featured_text_color: editingCategory?.featured_text_color || undefined,
      featured_text_size: editingCategory?.featured_text_size || 'normal',
      featured_text_bold: editingCategory ? editingCategory.featured_text_bold === true : false,
      featured_label: editingCategory?.featured_label || undefined,
      featured_icon_position: editingCategory?.featured_icon_position || 'top',
      featured_icon_size: editingCategory?.featured_icon_size || 64,
    };

    await onSaveCategory(newCat);
    resetCategoryForm();
    showNotice(editingCategory ? 'Category updated!' : 'Category created!');
  };

  const openFeaturedModal = (cat: Category) => {
    setFeaturedModalCat(cat);
    setFeatLabel(cat.featured_label || cat.name || '');
    setFeatOrder(Math.max(1, Number(cat.featured_order) || 1));
    const derivedMode: 'icon' | 'icon_text' | 'image' | 'image_text' =
      cat.featured_display_mode && ['icon', 'icon_text', 'image', 'image_text'].includes(cat.featured_display_mode)
        ? cat.featured_display_mode
        : ((cat.featured_image || cat.icon_image)
          ? (cat.featured_show_name !== false ? 'image_text' : 'image')
          : (cat.featured_show_name !== false ? 'icon_text' : 'icon'));
    setFeatDisplayMode(derivedMode);
    setFeatImage(cat.featured_image || '');
    setFeatIconPosition(
      (['top', 'bottom', 'left', 'right'].includes(String(cat.featured_icon_position || ''))
        ? cat.featured_icon_position
        : 'top') as IconPosition
    );
    setFeatIconSize(Math.max(24, Math.min(120, Math.round(Number(cat.featured_icon_size) || 64))));
    setFeatTextColor(cat.featured_text_color || '');
    setFeatTextSize(cat.featured_text_size || 'normal');
    setFeatTextBold(cat.featured_text_bold === true);
    setFeatModalError('');
  };

  const handleUploadFeaturedModalImage = async (file: File) => {
    if (!siteSettings || !ncIsSiteConfigured(siteSettings as any)) {
      setFeatModalError('Image upload requires a connected site. Paste a safe https:// URL instead.');
      return;
    }
    setFeatUploading(true);
    setFeatModalError('');
    try {
      const up = await ncUploadFile(siteSettings as any, file);
      const url = String((up?.data as any)?.url || '');
      if (up.ok && /^https:\/\//i.test(url)) {
        setFeatImage(url);
        showNotice('Featured image uploaded!');
      } else {
        setFeatModalError((up?.data as any)?.message || 'Upload failed. Paste an https:// URL.');
      }
    } catch (err: any) {
      setFeatModalError(err?.message || 'Upload failed.');
    } finally {
      setFeatUploading(false);
    }
  };

  const handleSaveFeaturedModal = async () => {
    if (!featuredModalCat) return;
    setFeatModalError('');
    const cleanImg = featImage.trim();
    if (cleanImg && !/^https:\/\//i.test(cleanImg)) {
      setFeatModalError('Featured image URL must start with https://');
      return;
    }
    const cleanLabel = featLabel.trim().slice(0, 80);
    const updated: Category = {
      ...featuredModalCat,
      featured: true,
      featured_label: cleanLabel && cleanLabel !== featuredModalCat.name ? cleanLabel : undefined,
      featured_order: Math.max(1, Math.min(999, Math.round(Number(featOrder) || 1))),
      featured_display_mode: featDisplayMode,
      featured_show_name: featDisplayMode === 'icon_text' || featDisplayMode === 'image_text',
      featured_image: cleanImg || undefined,
      featured_icon_position: featIconPosition,
      featured_icon_size: Math.max(24, Math.min(120, Math.round(Number(featIconSize) || 64))),
      featured_text_color: /^#[0-9a-fA-F]{3,8}$/.test(featTextColor.trim()) ? featTextColor.trim() : undefined,
      featured_text_size: featTextSize,
      featured_text_bold: featTextBold,
    };
    await onSaveCategory(updated);
    setFeaturedModalCat(null);
    showNotice(`"${featuredModalCat.name}" updated in Featured Categories!`);
  };

  const handleRemoveFeatured = async () => {
    if (!featuredModalCat) return;
    const updated: Category = {
      ...featuredModalCat,
      featured: false,
    };
    await onSaveCategory(updated);
    setFeaturedModalCat(null);
    showNotice(`"${featuredModalCat.name}" removed from Featured Categories.`);
  };

  const handleSaveHomepageRows = async (rowsOverride?: HomepageRow[]) => {
    if (!onSaveSiteSettings) return;
    setIsSavingRows(true);
    try {
      const targetRows = rowsOverride ?? homepageRows;
      await onSaveSiteSettings(buildSettingsPayload({
        homepage_rows: targetRows.map((row, idx) => ({
          id: String(row.id || `row_${idx + 1}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || `row_${idx + 1}`,
          title: String(row.title || '').trim().slice(0, 100),
          post_ids: Array.isArray(row.post_ids) ? row.post_ids.filter(Boolean).slice(0, 60) : [],
          mode: row.mode === 'slider' ? 'slider' : 'grid',
          auto_slide: row.auto_slide === true,
          interval_sec: ([3, 5, 7].includes(Number(row.interval_sec)) ? Number(row.interval_sec) : 5) as 3 | 5 | 7,
          enabled: row.enabled !== false,
        })),
      }));
      showNotice('Homepage rows saved!');
    } catch (err: any) {
      showNotice('Failed to save homepage rows: ' + (err?.message || 'Unknown error'));
    } finally {
      setIsSavingRows(false);
    }
  };

  // Moves a root category left/right WITH all of its sub-categories coupled underneath it,
  // or moves a sub-category within its parent group.
  const handleMoveCategory = async (cat: Category, dir: -1 | 1) => {
    const roots = categories
      .filter((c) => !c.parent_id)
      .slice()
      .sort((a, b) => (Number(a.order_index) || 999) - (Number(b.order_index) || 999));
    const kidsOf = (pid: string) =>
      categories
        .filter((c) => c.parent_id === pid)
        .slice()
        .sort((a, b) => (Number(a.order_index) || 999) - (Number(b.order_index) || 999));

    let nextOrdered: Category[] = [];
    if (!cat.parent_id) {
      const idx = roots.findIndex((r) => r.id === cat.id);
      const targetIdx = idx + dir;
      if (idx < 0 || targetIdx < 0 || targetIdx >= roots.length) return;
      const moved = roots.slice();
      const [item] = moved.splice(idx, 1);
      moved.splice(targetIdx, 0, item);
      for (const r of moved) {
        nextOrdered.push(r, ...kidsOf(r.id));
      }
    } else {
      const pid = cat.parent_id;
      const siblings = kidsOf(pid);
      const idx = siblings.findIndex((s) => s.id === cat.id);
      const targetIdx = idx + dir;
      if (idx < 0 || targetIdx < 0 || targetIdx >= siblings.length) return;
      const moved = siblings.slice();
      const [item] = moved.splice(idx, 1);
      moved.splice(targetIdx, 0, item);
      for (const r of roots) {
        nextOrdered.push(r, ...(r.id === pid ? moved : kidsOf(r.id)));
      }
    }
    const reindexed = nextOrdered.map((c, i) => ({ ...c, order_index: i + 1 }));
    if (onSaveCategories) {
      await onSaveCategories(reindexed);
    } else {
      for (const c of reindexed) await onSaveCategory(c);
    }
    showNotice('Category order updated.');
  };

  return (
    <div className={isFullscreen ? "fixed inset-0 z-[99999] overflow-y-auto bg-slate-950" : "min-h-screen bg-slate-950 text-slate-100 pb-16"}>
      {/* Top Admin Header */}
      <div className="border-b border-slate-800 bg-slate-900/90 sticky top-0 z-30 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3.5 flex items-center justify-between flex-wrap gap-3">
          <div className="flex items-center gap-3">
            <button
              onClick={onBackToSite}
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors"
              title="Return to Student Portal"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <button
              onClick={() => setIsFullscreen(!isFullscreen)}
              className={`p-1.5 rounded-lg transition-colors ${isFullscreen ? 'bg-indigo-600 text-white' : 'bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white'}`}
              title="Toggle Fullscreen Editor"
            >
              {isFullscreen ? <Minimize2 className="w-5 h-5" /> : <Maximize2 className="w-5 h-5" />}
            </button>
            <div className="h-6 w-px bg-slate-700 mx-1"></div>

            <div className="flex items-center gap-2">
              <span className="p-1.5 rounded-lg bg-purple-600/20 text-purple-400 border border-purple-500/30">
                <ShieldCheck className="w-5 h-5" />
              </span>
              <div>
                <h1 className="text-base sm:text-lg font-black text-white flex items-center gap-2">
                  Admin CMS Studio
                  <span className="text-[10px] px-2 py-0.5 rounded bg-purple-500/20 text-purple-300 border border-purple-500/30">
                    Live Sync
                  </span>
                </h1>
                <p className="text-xs text-slate-400">
                  Authenticated Admin: <strong className="text-purple-300">{userEmail || ADMIN_EMAIL}</strong>
                </p>
                {(() => {
                  const normalizeHost = (val: any) => String(val || '').trim().toLowerCase().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
                  const rawCustom = normalizeHost((siteSettings as any)?.custom_domain || siteSettings?.domain);
                  const rawSub = normalizeHost(siteSettings?.subdomain);
                  const customHost = rawCustom && !rawCustom.includes(' ') ? rawCustom : '';
                  const subHost = rawSub && !rawSub.includes(' ')
                    ? (rawSub.includes('.') ? rawSub : `${rawSub}.socialagent.site`)
                    : '';
                  if (!customHost && !subHost) return null;
                  if (customHost) {
                    return (
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px]">
                        <a
                          href={`https://${customHost}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 font-medium text-emerald-300 hover:text-emerald-200 underline-offset-2 hover:underline"
                        >
                          <Globe className="w-3.5 h-3.5 shrink-0" />
                          <span>https://{customHost} &#8599;</span>
                          <span className="text-[10px] font-semibold uppercase tracking-wide text-emerald-400/90">Live</span>
                        </a>
                        {subHost && subHost !== customHost && (
                          <span className="text-slate-500">
                            Subdomain: {subHost}
                          </span>
                        )}
                      </div>
                    );
                  }
                  return (
                    <div className="mt-1 text-[11px]">
                      <a
                        href={`https://${subHost}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 font-medium text-cyan-300 hover:text-cyan-200 underline-offset-2 hover:underline"
                      >
                        <Globe className="w-3.5 h-3.5 shrink-0" />
                        <span>https://{subHost} &#8599;</span>
                      </a>
                    </div>
                  );
                })()}
              </div>
            </div>
          </div>
          {/* Tab Navigation */}
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            <button
              onClick={() => setActiveTab('posts')}
              title="Public — visible to all visitors, sales pages & promo videos"
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all whitespace-nowrap cursor-pointer ${
                activeTab === 'posts'
                  ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-600/30'
                  : 'bg-slate-800 text-slate-300 hover:text-white'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Posts ({posts.filter(p => !p.is_custom_page).length})</span>
            </button>
            <button
              onClick={() => setActiveTab('pages')}
              title="Hidden custom pages accessible via direct link"
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all whitespace-nowrap cursor-pointer ${
                activeTab === 'pages'
                  ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-600/30'
                  : 'bg-slate-800 text-slate-300 hover:text-white'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Pages ({posts.filter(p => p.is_custom_page).length})</span>
            </button>
            <button
              onClick={() => setActiveTab('categories')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all whitespace-nowrap cursor-pointer ${
                activeTab === 'categories'
                  ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-600/30'
                  : 'bg-slate-800 text-slate-300 hover:text-white'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Categories</span>
            </button>
            {designerSiteKind === 'edtech' && (
              <button
                onClick={() => setActiveTab('courses')}
                title="Private — only paid students can access inside /account/courses"
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all whitespace-nowrap cursor-pointer ${
                  activeTab === 'courses'
                    ? 'bg-emerald-600 text-white shadow-sm shadow-emerald-600/30'
                    : 'bg-slate-800 text-slate-300 hover:text-white'
                }`}
              >
                <GraduationCap className="w-3.5 h-3.5" />
                <span>Courses &amp; Videos</span>
                <span className="text-[9px] font-bold uppercase px-1 py-0.5 rounded bg-black/25 text-emerald-100">Private</span>
              </button>
            )}
            <button
              onClick={() => setActiveTab('reviews')}
              title="Moderate verified customer and student reviews"
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all whitespace-nowrap cursor-pointer ${
                activeTab === 'reviews'
                  ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-600/30'
                  : 'bg-slate-800 text-slate-300 hover:text-white'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>Reviews</span>
            </button>
            <button
              onClick={() => setActiveTab('site-settings')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all whitespace-nowrap ${
                activeTab === 'site-settings'
                  ? 'bg-indigo-600 text-white shadow-sm shadow-indigo-600/30'
                  : 'bg-slate-800 text-slate-300 hover:text-white'
              }`}
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
              <span>Settings</span>
            </button>
          </div>
        </div>
      </div>

      {/* Status Notice Toast */}
      {statusNotice && (
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 mt-4">
          <div className="p-3 rounded-xl bg-emerald-500/20 border border-emerald-500/30 text-emerald-300 text-xs font-semibold flex items-center justify-between animate-in fade-in slide-in-from-top-2">
            <span className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-emerald-400" />
              {statusNotice}
            </span>
            <button onClick={() => setStatusNotice(null)} className="text-emerald-400 hover:text-emerald-200">
              
            </button>
          </div>
        </div>
      )}

      {/* Main Admin Workspace */}
      {/* DEBUG: Active Tab is {activeTab} */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6">
        {/* TAB 1: POSTS LIST */}
        {activeTab === 'posts' && (
          <div>
            <div className="flex items-center justify-between mb-4 flex-wrap gap-4">
              <div>
                <h2 className="text-lg font-bold text-white flex items-center gap-2">
                  <span>Posts</span>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">Public</span>
                </h2>
                <p className="text-xs text-slate-400">
                  Public — visible to all visitors, sales pages &amp; promo videos.
                </p>
              </div>
              <button
                onClick={() => handleStartNewPost(false)}
                className="px-3.5 py-2 rounded-xl text-xs font-bold bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white flex items-center gap-1.5 shadow-md shadow-emerald-600/20 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Create New Post</span>
              </button>
            </div>

            <div className="grid gap-3">
              {posts.filter(p => !p.is_custom_page).length === 0 && (
                <div className="p-8 text-center text-slate-400 bg-slate-900 border border-slate-800 rounded-2xl">
                  No published posts found. Create your first post!
                </div>
              )}
              {posts.filter(p => !p.is_custom_page).map((post) => {
                const categoryObj = categories.find((c) => c.id === post.category_id);
                return (
                  <div
                    key={post.id}
                    className="p-4 rounded-xl bg-slate-900 border border-slate-800 hover:border-slate-700 flex flex-col md:flex-row md:items-center justify-between gap-4 transition-all"
                  >
                    <div className="flex items-start gap-3.5">
                      <img
                        src={post.thumbnail}
                        alt={post.title}
                        className="w-16 h-16 sm:w-20 sm:h-20 rounded-lg object-cover border border-slate-800 shrink-0 bg-slate-950"
                        referrerPolicy="no-referrer"
                      />
                      <div>
                        <div className="flex items-center gap-2 mb-1 flex-wrap">
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                            {categoryObj?.name || 'Uncategorized'}
                          </span>
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded border ${
                              post.status === 'draft'
                                ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                                : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                            }`}
                          >
                            {post.status === 'draft' ? 'Draft' : 'Published'}
                          </span>
                          {post.show_on_home === false && (
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                              Landing Only
                            </span>
                          )}
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700" title={post.show_views === false ? 'View counter hidden on storefront' : 'Storefront views'}>
                            &#128065; {Number(post.views_count) || 0} views{post.show_views === false ? ' (hidden)' : ''}
                          </span>
                          <span className="text-[10px] text-slate-500">
                            {new Date(post.created_at).toLocaleDateString()}
                          </span>
                        </div>

                        <h3 className="text-sm sm:text-base font-bold text-white line-clamp-1">
                          {post.title && !['untitled', 'untitled post'].includes(post.title.trim().toLowerCase()) ? (
                            post.title
                          ) : (
                            <span className="text-slate-500 italic font-normal">No Title (Direct / Landing Page)</span>
                          )}
                        </h3>
                        
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0 self-end md:self-center">
                      <button
                        type="button"
                        disabled={togglingPostId === post.id}
                        onClick={() => void handleTogglePostField(post, { show_on_home: post.show_on_home === false })}
                        className={`p-2 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 ${
                          post.show_on_home === false
                            ? 'bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/30'
                            : 'bg-slate-800 hover:bg-slate-700 text-slate-300'
                        }`}
                        title={post.show_on_home === false ? 'Show on Home Page' : 'Hide from Home (Landing Page Only)'}
                      >
                        <Globe className="w-3.5 h-3.5" />
                        <span>{post.show_on_home === false ? 'Landing Only' : 'Home: On'}</span>
                      </button>
                      <button
                        onClick={() => {
                          navigator.clipboard.writeText(window.location.origin + '/#post/' + post.slug);
                          showNotice('Link copied!');
                        }}
                        className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                        title="Copy Link"
                      >
                        <Link className="w-3.5 h-3.5 text-slate-400" />
                        <span>Copy Link</span>
                      </button>
                      <button
                        type="button"
                        disabled={togglingPostId === post.id}
                        onClick={() => void handleTogglePostField(post, { status: post.status === 'draft' ? 'published' : 'draft' })}
                        className={`p-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 ${
                          post.status === 'draft'
                            ? 'bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30'
                            : 'bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30'
                        }`}
                        title={post.status === 'draft' ? 'Publish Post' : 'Unpublish Post (Set as Draft)'}
                      >
                        {post.status === 'draft' ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                        <span>{post.status === 'draft' ? 'Publish' : 'Unpublish'}</span>
                      </button>
                      <button
                        onClick={() => handleEditPost(post)}
                        className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                        title="Edit Post"
                      >
                        <Edit3 className="w-3.5 h-3.5 text-indigo-400" />
                        <span>Edit</span>
                      </button>

                      <button
                        onClick={async () => {
                          if (await showConfirm(`Are you sure you want to delete "${post.title}"?`)) {
                            onDeletePost(post.id);
                            showNotice('Post deleted.');
                          }
                        }}
                        className="p-2 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-400 text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                        title="Delete Post"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Delete</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* CUSTOM HOMEPAGE ROWS BUILDER */}
            <div className="mt-8 rounded-2xl bg-slate-900 border border-slate-800 p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="text-base font-bold text-white">Homepage Rows</h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Curate custom titled rows mixing posts from any category. Category pages still show their own posts normally.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const newRow: HomepageRow = {
                        id: `row_${Date.now()}`,
                        title: `Row ${homepageRows.length + 1}`,
                        post_ids: [],
                        mode: 'grid',
                        auto_slide: false,
                        interval_sec: 5,
                        enabled: true,
                      };
                      setHomepageRows((prev) => [...prev, newRow]);
                      setEditingRowId(newRow.id);
                    }}
                    className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Row</span>
                  </button>
                  {onSaveSiteSettings && (
                    <button
                      type="button"
                      disabled={isSavingRows}
                      onClick={() => void handleSaveHomepageRows()}
                      className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{isSavingRows ? 'Saving...' : 'Save Rows'}</span>
                    </button>
                  )}
                </div>
              </div>

              {homepageRows.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-700 p-6 text-center text-xs text-slate-400">
                  No custom rows yet. Homepage shows the standard posts grid until you add a row above.
                </div>
              ) : (
                <div className="space-y-3">
                  {homepageRows.map((row, rowIdx) => {
                    const isOpen = editingRowId === row.id;
                    const publicPostsList = posts.filter((p) => !p.is_custom_page && p.status !== 'draft');
                    const pickedPosts = row.post_ids
                      .map((pid) => publicPostsList.find((p) => p.id === pid))
                      .filter(Boolean) as Post[];
                    const availablePosts = publicPostsList.filter((p) => {
                      if (row.post_ids.includes(p.id)) return false;
                      if (rowPickerCat && p.category_id !== rowPickerCat) return false;
                      if (rowPickerQuery.trim()) {
                        const q = rowPickerQuery.toLowerCase();
                        return (p.title || '').toLowerCase().includes(q) || (p.slug || '').toLowerCase().includes(q);
                      }
                      return true;
                    });
                    const moveRow = (dir: -1 | 1) => {
                      const nextIdx = rowIdx + dir;
                      if (nextIdx < 0 || nextIdx >= homepageRows.length) return;
                      const next = homepageRows.slice();
                      const [moved] = next.splice(rowIdx, 1);
                      next.splice(nextIdx, 0, moved);
                      setHomepageRows(next);
                    };
                    const movePostInRow = (pIdx: number, dir: -1 | 1) => {
                      const target = pIdx + dir;
                      if (target < 0 || target >= row.post_ids.length) return;
                      const nextIds = row.post_ids.slice();
                      const [moved] = nextIds.splice(pIdx, 1);
                      nextIds.splice(target, 0, moved);
                      setHomepageRows((prev) => prev.map((r) => r.id === row.id ? { ...r, post_ids: nextIds } : r));
                    };
                    return (
                      <div key={row.id} className="rounded-xl bg-slate-950 border border-slate-800 p-4 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0 flex-1">
                            <input
                              type="text"
                              maxLength={100}
                              value={row.title}
                              onChange={(e) => setHomepageRows((prev) => prev.map((r) => r.id === row.id ? { ...r, title: e.target.value } : r))}
                              placeholder="Row title (e.g. Trending Now)"
                              className="max-w-xs px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs font-semibold text-white"
                            />
                            <span className="text-[11px] text-slate-400 shrink-0">{row.post_ids.length} selected</span>
                            <span className={`text-[10px] font-semibold px-2 py-0.5 rounded border shrink-0 ${row.mode === 'slider' ? 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30' : 'bg-slate-800 text-slate-300 border-slate-700'}`}>
                              {row.mode === 'slider' ? 'Slider' : 'Grid'}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            <label className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-[11px] text-slate-300 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={row.enabled !== false}
                                onChange={(e) => setHomepageRows((prev) => prev.map((r) => r.id === row.id ? { ...r, enabled: e.target.checked } : r))}
                                className="accent-emerald-500 w-3.5 h-3.5"
                              />
                              <span>Enabled</span>
                            </label>
                            <button
                              type="button"
                              disabled={rowIdx === 0}
                              onClick={() => moveRow(-1)}
                              className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 disabled:opacity-30 cursor-pointer"
                              title="Move row up"
                            >
                              &uarr;
                            </button>
                            <button
                              type="button"
                              disabled={rowIdx === homepageRows.length - 1}
                              onClick={() => moveRow(1)}
                              className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 disabled:opacity-30 cursor-pointer"
                              title="Move row down"
                            >
                              &darr;
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingRowId(isOpen ? null : row.id)}
                              className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-indigo-300 font-semibold cursor-pointer"
                            >
                              {isOpen ? 'Close' : 'Pick Posts'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setHomepageRows((prev) => prev.filter((r) => r.id !== row.id));
                                if (editingRowId === row.id) setEditingRowId(null);
                              }}
                              className="p-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-400 cursor-pointer"
                              title="Delete Row"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                          <div>
                            <label className="block text-[10px] text-slate-400 mb-1">Display Mode</label>
                            <select
                              value={row.mode}
                              onChange={(e) => setHomepageRows((prev) => prev.map((r) => r.id === row.id ? { ...r, mode: e.target.value === 'slider' ? 'slider' : 'grid' } : r))}
                              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100"
                            >
                              <option value="grid">Grid (Responsive Rows)</option>
                              <option value="slider">Slider (Horizontal Carousel)</option>
                            </select>
                          </div>
                          <label className={`flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 cursor-pointer self-end h-[34px] ${row.mode !== 'slider' ? 'opacity-50' : ''}`}>
                            <span className="text-xs text-slate-200">Auto-Slide</span>
                            <input
                              type="checkbox"
                              disabled={row.mode !== 'slider'}
                              checked={row.auto_slide === true}
                              onChange={(e) => setHomepageRows((prev) => prev.map((r) => r.id === row.id ? { ...r, auto_slide: e.target.checked } : r))}
                              className="accent-emerald-500 w-3.5 h-3.5"
                            />
                          </label>
                          <div>
                            <label className="block text-[10px] text-slate-400 mb-1">Slide Interval</label>
                            <select
                              disabled={row.mode !== 'slider'}
                              value={row.interval_sec || 5}
                              onChange={(e) => setHomepageRows((prev) => prev.map((r) => r.id === row.id ? { ...r, interval_sec: Number(e.target.value) as 3 | 5 | 7 } : r))}
                              className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100 disabled:opacity-50"
                            >
                              <option value={3}>3 seconds</option>
                              <option value={5}>5 seconds</option>
                              <option value={7}>7 seconds</option>
                            </select>
                          </div>
                        </div>

                        {pickedPosts.length > 0 && (
                          <div className="space-y-1.5">
                            <span className="text-[10px] font-semibold text-slate-400 block">Selected Order</span>
                            <div className="flex flex-wrap gap-2">
                              {pickedPosts.map((pp, pIdx) => (
                                <div key={pp.id} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-200 max-w-full">
                                  <span className="text-[10px] text-slate-500 tabular-nums">{pIdx + 1}.</span>
                                  <span className="truncate max-w-[160px]">{pp.title || pp.slug}</span>
                                  <button type="button" disabled={pIdx === 0} onClick={() => movePostInRow(pIdx, -1)} className="text-slate-400 hover:text-white disabled:opacity-30 cursor-pointer" title="Move left">&larr;</button>
                                  <button type="button" disabled={pIdx === pickedPosts.length - 1} onClick={() => movePostInRow(pIdx, 1)} className="text-slate-400 hover:text-white disabled:opacity-30 cursor-pointer" title="Move right">&rarr;</button>
                                  <button
                                    type="button"
                                    onClick={() => setHomepageRows((prev) => prev.map((r) => r.id === row.id ? { ...r, post_ids: r.post_ids.filter((id) => id !== pp.id) } : r))}
                                    className="text-rose-400 hover:text-rose-300 cursor-pointer"
                                    title="Remove from row"
                                  >
                                    <X className="w-3 h-3" />
                                  </button>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {isOpen && (
                          <div className="rounded-lg bg-slate-900/70 border border-slate-800 p-3 space-y-2.5">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <input
                                type="text"
                                value={rowPickerQuery}
                                onChange={(e) => setRowPickerQuery(e.target.value)}
                                placeholder="Search posts to add..."
                                className="px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-100"
                              />
                              <select
                                value={rowPickerCat}
                                onChange={(e) => setRowPickerCat(e.target.value)}
                                className="px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-100"
                              >
                                <option value="">All Categories</option>
                                {categories.map((c) => (
                                  <option key={c.id} value={c.id}>{c.name}</option>
                                ))}
                              </select>
                            </div>
                            {availablePosts.length === 0 ? (
                              <p className="text-[11px] text-slate-500">No more matching posts to add.</p>
                            ) : (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-48 overflow-y-auto pr-1">
                                {availablePosts.map((ap) => {
                                  const catLabel = categories.find((c) => c.id === ap.category_id)?.name || 'Uncategorized';
                                  return (
                                    <button
                                      key={ap.id}
                                      type="button"
                                      onClick={() => setHomepageRows((prev) => prev.map((r) => r.id === row.id ? { ...r, post_ids: [...r.post_ids, ap.id] } : r))}
                                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-800 text-left text-xs text-slate-200 cursor-pointer"
                                    >
                                      <span className="truncate min-w-0">
                                        <span className="font-medium">{ap.title || ap.slug}</span>
                                        <span className="text-[10px] text-slate-500 ml-1.5">{catLabel}</span>
                                      </span>
                                      <Plus className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

                {/* TAB 2: PAGES LIST */}
        {activeTab === 'pages' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between mb-4 flex-wrap gap-4">
              <div>
                <h2 className="text-xl font-bold text-white">Manage Custom Pages</h2>
                <p className="text-xs text-slate-400">Hidden pages that do not appear in feeds. Share via direct link.</p>
              </div>
              <button
                onClick={() => handleStartNewPost(true)}
                className="px-3.5 py-2 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-500 text-white flex items-center gap-1.5 shadow-md shadow-indigo-600/20 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Create Custom Page</span>
              </button>
            </div>
            {posts.filter(p => p.is_custom_page).length === 0 && (
              <div className="p-8 text-center text-slate-400 bg-slate-900 border border-slate-800 rounded-2xl">
                No custom pages found. Create a hidden or standalone page!
              </div>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {posts.filter(p => p.is_custom_page).map((post) => (
                <div key={post.id} className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col justify-between group hover:border-slate-700 transition-colors">
                  <div className="space-y-3">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-800 text-slate-300">
                        Page
                      </span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded border ${
                          post.status === 'draft'
                            ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                            : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                        }`}
                      >
                        {post.status === 'draft' ? 'Draft' : 'Published'}
                      </span>
                      {post.show_on_home === false && (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                          Landing Only
                        </span>
                      )}
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                        &#128065; {Number(post.views_count) || 0} views
                      </span>
                      <span className="text-[10px] text-slate-500 font-medium">
                        {new Date(post.created_at).toLocaleDateString()}
                      </span>
                    </div>
                    <h3 className="text-sm sm:text-base font-bold text-white line-clamp-1">
                      {post.title && !['untitled', 'untitled post'].includes(post.title.trim().toLowerCase()) ? (
                        post.title
                      ) : (
                        <span className="text-slate-500 italic font-normal">No Title (Custom Page)</span>
                      )}
                    </h3>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0 self-end md:self-center mt-4">
                    <button
                      onClick={() => {
                        navigator.clipboard.writeText(window.location.origin + '/#post/' + post.slug);
                        showNotice('Page Link copied!');
                      }}
                      className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                      title="Copy Link"
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-slate-400"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg>
                      <span>Copy Link</span>
                    </button>
                    <button
                      type="button"
                      disabled={togglingPostId === post.id}
                      onClick={() => void handleTogglePostField(post, { status: post.status === 'draft' ? 'published' : 'draft' })}
                      className={`p-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 ${
                        post.status === 'draft'
                          ? 'bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30'
                          : 'bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30'
                      }`}
                    >
                      {post.status === 'draft' ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                      <span>{post.status === 'draft' ? 'Publish' : 'Unpublish'}</span>
                    </button>
                    <button
                      onClick={() => handleEditPost(post)}
                      className="p-2 rounded-lg bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-400 text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>Edit</span>
                    </button>
                    <button
                      onClick={async () => {
                        if (await showConfirm(`Are you sure you want to delete page "${post.title}"?`)) {
                          onDeletePost(post.id);
                          showNotice('Page deleted.');
                        }
                      }}
                      className="p-2 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-400 text-xs font-medium flex items-center justify-center transition-colors cursor-pointer"
                      title="Delete Page"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB 2: DYNAMIC NAVBAR CATEGORY MANAGER */}
        {activeTab === 'categories' && (
          <div className="space-y-6">
            {/* 1. ADD NEW CATEGORY (CLEAN, AT THE TOP — NO FEATURED FIELDS) */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <div>
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <Layers className="w-4 h-4 text-indigo-400" />
                    {editingCategory ? 'Edit Category' : 'Add New Category'}
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Create categories with essentials only. Use &ldquo;Make Featured&rdquo; on any existing category below to highlight it on your homepage.
                  </p>
                </div>
              </div>

              <form onSubmit={handleSaveCategoryForm} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">Category Name *</label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. Organic Honey, Gadgets"
                      value={catName}
                      onChange={(e) => {
                        setCatName(e.target.value);
                        if (!editingCategory) {
                          setCatSlug(e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''));
                        }
                      }}
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 text-xs focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">URL Slug *</label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. organic-honey"
                      value={catSlug}
                      onChange={(e) => setCatSlug(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 text-xs font-mono focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">Parent Category</label>
                    <select
                      value={catParentId || ''}
                      onChange={(e) => setCatParentId(e.target.value || null)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 text-xs focus:ring-2 focus:ring-indigo-500"
                    >
                      <option value="">None (Main Category)</option>
                      {categories.filter((c) => !c.parent_id && c.id !== editingCategory?.id).map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">Display Order</label>
                    <input
                      type="number"
                      min="1"
                      max="99"
                      value={catOrder}
                      onChange={(e) => setCatOrder(Number(e.target.value))}
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 text-xs focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">Icon / Emoji (Optional)</label>
                    <input
                      type="text"
                      maxLength={40}
                      placeholder="e.g. 🍯 or ★"
                      value={catIconName}
                      onChange={(e) => setCatIconName(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 text-xs"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium text-slate-300 mb-1">Icon / Image URL (Optional)</label>
                    <div className="flex gap-2">
                      <input
                        type="url"
                        placeholder="https://example.com/category-icon.png"
                        value={catIconImage}
                        onChange={(e) => setCatIconImage(e.target.value)}
                        className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 text-xs focus:ring-2 focus:ring-indigo-500"
                      />
                      <label className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer shrink-0 whitespace-nowrap">
                        {catUploadingField === 'icon' ? 'Uploading...' : 'Upload'}
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) handleUploadCategoryAsset('icon', f);
                            e.target.value = '';
                          }}
                        />
                      </label>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-300 mb-1">Top Bar Mode</label>
                    <select
                      value={catDisplayMode}
                      onChange={(e) => setCatDisplayMode(e.target.value as any)}
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 text-xs"
                    >
                      <option value="">Default ({categoryDisplayMode})</option>
                      <option value="text">Text only</option>
                      <option value="icon">Icon only</option>
                      <option value="image">Image only</option>
                      <option value="icon_text">Icon + Text</option>
                      <option value="image_text">Image + Text</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
                  <div className="lg:col-span-9">
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <label className="text-xs font-medium text-slate-200">
                        SEO Description <span className="text-amber-300">*</span>
                      </label>
                      <span className={`text-[11px] tabular-nums ${catDesc.length >= 480 ? 'text-amber-300 font-semibold' : 'text-slate-400'}`}>
                        {catDesc.length} / 500
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 mb-1.5">Required for SEO &amp; search rankings</p>
                    <textarea
                      rows={2}
                      maxLength={500}
                      required={!editingCategory}
                      placeholder="Write a clear summary of products or courses in this category for visitors and search engines..."
                      value={catDesc}
                      onChange={(e) => setCatDesc(e.target.value.slice(0, 500))}
                      className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 text-xs leading-relaxed focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                  <div className="lg:col-span-3 flex flex-col justify-between gap-2">
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1">Badge Tag (Optional)</label>
                      <input
                        type="text"
                        maxLength={24}
                        placeholder="e.g. HOT, NEW"
                        value={catCustomBadge}
                        onChange={(e) => setCatCustomBadge(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 text-xs"
                      />
                    </div>
                    <div className="flex gap-2">
                      {editingCategory && (
                        <button
                          type="button"
                          onClick={resetCategoryForm}
                          className="px-3 py-2 rounded-xl bg-slate-800 text-slate-300 text-xs font-medium hover:bg-slate-700 cursor-pointer"
                        >
                          Cancel
                        </button>
                      )}
                      <button
                        type="submit"
                        className="flex-1 py-2 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shadow-md shadow-indigo-600/20 flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Save className="w-3.5 h-3.5" />
                        <span>{editingCategory ? 'Update Category' : 'Add Category'}</span>
                      </button>
                    </div>
                  </div>
                </div>

                {catFormError && (
                  <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-xs text-rose-200">
                    {catFormError}
                  </div>
                )}
              </form>
            </div>

            {/* 2. EXISTING CATEGORIES LIST (DIRECTLY BELOW, WITH SEPARATE "MAKE FEATURED" ACTION) */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-white">Active Categories ({categories.length})</h3>
                <span className="text-xs text-slate-400">Move Left/Right keeps sub-categories attached</span>
              </div>

              {(() => {
                const roots = categories
                  .filter((c) => !c.parent_id)
                  .slice()
                  .sort((a, b) => (Number(a.order_index) || 999) - (Number(b.order_index) || 999));
                const populateEdit = (cat: Category) => {
                  setEditingCategory(cat);
                  setCatName(cat.name);
                  setCatSlug(cat.slug);
                  setCatOrder(cat.order_index);
                  setCatDesc(cat.description || '');
                  setCatParentId(cat.parent_id || null);
                  setCatDisplayMode(cat.display_mode || '');
                  setCatIconName(cat.icon_name || '');
                  setCatIconImage(cat.icon_image || '');
                  setCatCustomBadge(cat.custom_badge || '');
                  setCatFormError('');
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                };
                if (roots.length === 0) {
                  return (
                    <div className="rounded-xl border border-dashed border-slate-700 p-8 text-center text-xs text-slate-400">
                      No categories yet. Add your first category above.
                    </div>
                  );
                }
                return roots.map((cat, rootIdx) => {
                  const subs = categories
                    .filter((s) => s.parent_id === cat.id)
                    .slice()
                    .sort((a, b) => (Number(a.order_index) || 999) - (Number(b.order_index) || 999));
                  return (
                    <div key={cat.id} className="rounded-xl bg-slate-900 border border-slate-800 p-4 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          {cat.icon_image ? (
                            <img src={cat.icon_image} alt={cat.name} className="w-9 h-9 rounded-lg object-cover bg-slate-950 border border-slate-800 shrink-0" />
                          ) : (
                            <span className="w-9 h-9 rounded-lg bg-indigo-500/20 text-indigo-300 text-xs font-bold flex items-center justify-center shrink-0 tabular-nums">
                              {cat.icon_name || cat.order_index}
                            </span>
                          )}
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 mb-0.5 flex-wrap">
                              <h4 className="text-sm font-bold text-white truncate">{cat.name}</h4>
                              {cat.featured && (
                                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                  Featured #{cat.featured_order || 1}
                                </span>
                              )}
                              {cat.display_mode && (
                                <span className="text-[10px] text-sky-300 bg-sky-500/10 px-1.5 py-0.5 rounded border border-sky-500/20">
                                  {cat.display_mode}
                                </span>
                              )}
                              {cat.custom_badge && (
                                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">
                                  {cat.custom_badge}
                                </span>
                              )}
                              <span className="text-[10px] font-mono text-slate-400 bg-slate-950 px-1.5 py-0.5 rounded border border-slate-800">
                                /{cat.slug}
                              </span>
                            </div>
                            <p className="text-xs text-slate-400 line-clamp-2">{cat.description || 'No SEO description yet.'}</p>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => openFeaturedModal(cat)}
                            className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1 border cursor-pointer ${
                              cat.featured
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/25'
                                : 'bg-slate-800 text-slate-200 border-slate-700 hover:border-emerald-500/50 hover:text-emerald-300'
                            }`}
                          >
                            <Star className={`w-3.5 h-3.5 ${cat.featured ? 'fill-emerald-400' : ''}`} />
                            <span>{cat.featured ? 'Edit Featured' : 'Make Featured'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={rootIdx === 0}
                            onClick={() => handleMoveCategory(cat, -1)}
                            className="px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs disabled:opacity-30 cursor-pointer"
                            title="Move Left (moves sub-categories together)"
                          >
                            &larr;
                          </button>
                          <button
                            type="button"
                            disabled={rootIdx === roots.length - 1}
                            onClick={() => handleMoveCategory(cat, 1)}
                            className="px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs disabled:opacity-30 cursor-pointer"
                            title="Move Right (moves sub-categories together)"
                          >
                            &rarr;
                          </button>
                          <button
                            type="button"
                            onClick={() => populateEdit(cat)}
                            className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs cursor-pointer"
                            title="Edit Category"
                          >
                            <Edit3 className="w-3.5 h-3.5 text-indigo-400" />
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              if (await showConfirm(`Delete category "${cat.name}"? Posts in this category will become uncategorized.`)) {
                                onDeleteCategory(cat.id);
                                showNotice('Category removed.');
                              }
                            }}
                            className="p-2 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-400 text-xs cursor-pointer"
                            title="Delete Category"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {subs.length > 0 && (
                        <div className="pl-6 ml-4 border-l border-slate-800 space-y-2 pt-1">
                          {subs.map((sub, subIdx) => (
                            <div key={sub.id} className="flex items-center justify-between gap-2 rounded-lg bg-slate-950/60 border border-slate-800/80 px-3 py-2">
                              <div className="min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-xs font-semibold text-slate-200">{sub.name}</span>
                                  {sub.featured && (
                                    <span className="text-[9px] font-bold px-1 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                                      Featured #{sub.featured_order || 1}
                                    </span>
                                  )}
                                  <span className="text-[10px] font-mono text-slate-500">/{sub.slug}</span>
                                </div>
                                {sub.description && <p className="text-[11px] text-slate-500 truncate">{sub.description}</p>}
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  disabled={subIdx === 0}
                                  onClick={() => handleMoveCategory(sub, -1)}
                                  className="px-1.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] disabled:opacity-30 cursor-pointer"
                                  title="Move Left"
                                >
                                  &larr;
                                </button>
                                <button
                                  type="button"
                                  disabled={subIdx === subs.length - 1}
                                  onClick={() => handleMoveCategory(sub, 1)}
                                  className="px-1.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] disabled:opacity-30 cursor-pointer"
                                  title="Move Right"
                                >
                                  &rarr;
                                </button>
                                <button
                                  type="button"
                                  onClick={() => populateEdit(sub)}
                                  className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-indigo-400 cursor-pointer"
                                  title="Edit Sub-category"
                                >
                                  <Edit3 className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    if (await showConfirm(`Delete sub-category "${sub.name}"?`)) {
                                      onDeleteCategory(sub.id);
                                      showNotice('Sub-category removed.');
                                    }
                                  }}
                                  className="p-1.5 rounded bg-red-500/10 hover:bg-red-500/20 text-red-400 cursor-pointer"
                                  title="Delete Sub-category"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                });
              })()}
            </div>

            {/* Step 1 — Top Category Bar */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold text-white">Step 1 &mdash; Top Category Bar</h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Displays below the Header. Control icon position, size, text color, and responsive limits.
                  </p>
                </div>
                {onSaveSiteSettings && (
                  <button
                    type="button"
                    disabled={isSavingSettings}
                    onClick={handleSaveSettingsSubmit}
                    className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{isSavingSettings ? 'Saving...' : 'Save Settings'}</span>
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-slate-300 mb-1">Default Display Mode</label>
                  <select
                    value={categoryDisplayMode}
                    onChange={(e) => setCategoryDisplayMode(e.target.value as any)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 text-xs"
                  >
                    <option value="text">Text only</option>
                    <option value="icon">Icon only</option>
                    <option value="image">Image only</option>
                    <option value="icon_text">Icon + Text</option>
                    <option value="image_text">Image + Text</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-300 mb-1">Icon / Image Position</label>
                  <select
                    value={categoryIconPosition}
                    onChange={(e) => setCategoryIconPosition(e.target.value as IconPosition)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 text-xs"
                  >
                    <option value="left">Left (Side-by-Side)</option>
                    <option value="right">Right (Side-by-Side)</option>
                    <option value="top">Top (Above Text)</option>
                    <option value="bottom">Bottom (Below Text)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-300 mb-1">Icon / Image Size ({categoryIconSize}px)</label>
                  <input
                    type="range"
                    min={12}
                    max={48}
                    step={1}
                    value={categoryIconSize}
                    onChange={(e) => setCategoryIconSize(Math.max(12, Math.min(48, Number(e.target.value) || 18)))}
                    className="w-full accent-indigo-500 mt-2 cursor-pointer"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-300 mb-1">Category Font Size ({categoryFontSize}px)</label>
                  <select
                    value={categoryFontSize}
                    onChange={(e) => setCategoryFontSize(Math.max(12, Math.min(20, Number(e.target.value) || 14)))}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 text-xs"
                  >
                    {[12, 13, 14, 15, 16, 17, 18, 19, 20].map((px) => (
                      <option key={px} value={px}>{px}px</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-slate-300 mb-1">Desktop Max Visible</label>
                  <input
                    type="number"
                    min={1}
                    value={categoryDesktopMax}
                    onChange={(e) => setCategoryDesktopMax(Math.max(1, Math.trunc(Number(e.target.value) || 1)))}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 text-xs"
                  />
                  <p className="text-[10px] text-slate-500 mt-0.5">Extra items slide with arrows.</p>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-300 mb-1">Mobile Max Visible</label>
                  <input
                    type="number"
                    min={0}
                    value={categoryMobileMax}
                    onChange={(e) => {
                      const raw = e.target.value;
                      if (raw === '') { setCategoryMobileMax(0); return; }
                      setCategoryMobileMax(Math.max(0, Math.trunc(Number(raw) || 0)));
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 text-xs"
                  />
                  <p className="text-[10px] text-slate-500 mt-0.5">0 keeps all categories inside the &equiv; drawer.</p>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-300 mb-1">Category Text Color</label>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      value={/^#[0-9a-fA-F]{6}$/.test(categoryTextColor) ? categoryTextColor : '#f4f4f5'}
                      onChange={(e) => setCategoryTextColor(e.target.value)}
                      className="w-9 h-[38px] rounded-lg bg-slate-950 border border-slate-800 p-0.5 cursor-pointer shrink-0"
                    />
                    <input
                      type="text"
                      value={categoryTextColor}
                      onChange={(e) => setCategoryTextColor(e.target.value)}
                      placeholder="Theme default"
                      className="flex-1 min-w-0 px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-slate-100"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 cursor-pointer">
                  <span>
                    <span className="text-xs font-medium text-slate-200 block">Show Text Name on Desktop</span>
                    <span className="text-[10px] text-slate-500">Turn OFF for compact icon/image pills on larger screens.</span>
                  </span>
                  <input
                    type="checkbox"
                    checked={categoryShowNamesDesktop}
                    onChange={(e) => setCategoryShowNamesDesktop(e.target.checked)}
                    className="w-4 h-4 accent-indigo-500 cursor-pointer shrink-0"
                  />
                </label>
                <label className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 cursor-pointer">
                  <span>
                    <span className="text-xs font-medium text-slate-200 block">Show Text Name on Mobile</span>
                    <span className="text-[10px] text-slate-500">Turn OFF to show only icons or thumbnails on phone screens.</span>
                  </span>
                  <input
                    type="checkbox"
                    checked={categoryShowNamesMobile}
                    onChange={(e) => setCategoryShowNamesMobile(e.target.checked)}
                    className="w-4 h-4 accent-indigo-500 cursor-pointer shrink-0"
                  />
                </label>
              </div>

              {/* Live Preview (Desktop | Mobile) */}
              {(() => {
                const rootPreviewCats = categories
                  .filter((c) => !c.parent_id)
                  .slice()
                  .sort((a, b) => (Number(a.order_index) || 999) - (Number(b.order_index) || 999));
                const maxVis = catPreviewMode === 'desktop' ? Math.max(1, categoryDesktopMax) : Math.max(0, categoryMobileMax);
                const visibleCats = rootPreviewCats.slice(0, maxVis);
                const overflowCount = Math.max(0, rootPreviewCats.length - visibleCats.length);
                const showNameNow = catPreviewMode === 'desktop' ? categoryShowNamesDesktop : categoryShowNamesMobile;
                const flexDirCls =
                  categoryIconPosition === 'top' ? 'flex-col' :
                  categoryIconPosition === 'bottom' ? 'flex-col-reverse' :
                  categoryIconPosition === 'right' ? 'flex-row-reverse' : 'flex-row';
                return (
                  <div className="rounded-xl bg-slate-950 border border-slate-800 p-3.5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-slate-300">Live Preview</span>
                      <div className="inline-flex rounded-lg bg-slate-900 border border-slate-800 p-0.5">
                        <button
                          type="button"
                          onClick={() => setCatPreviewMode('desktop')}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${catPreviewMode === 'desktop' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-200'}`}
                        >
                          Desktop Preview
                        </button>
                        <button
                          type="button"
                          onClick={() => setCatPreviewMode('mobile')}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${catPreviewMode === 'mobile' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-slate-200'}`}
                        >
                          Mobile Preview
                        </button>
                      </div>
                    </div>
                    <div
                      className={`rounded-lg border border-slate-800 bg-slate-900/90 px-3 py-2 flex items-center gap-2 overflow-x-auto ${catPreviewMode === 'mobile' ? 'max-w-[390px]' : 'w-full'}`}
                    >
                      {catPreviewMode === 'mobile' && (
                        <span className="w-8 h-8 rounded-lg border border-slate-700 bg-slate-950 text-slate-200 flex items-center justify-center text-sm shrink-0" title="Category drawer">
                          &equiv;
                        </span>
                      )}
                      {rootPreviewCats.length === 0 ? (
                        <span className="text-[11px] text-slate-500">Create a category above to preview your Category Bar.</span>
                      ) : maxVis === 0 ? (
                        <span className="text-[11px] text-slate-400">All {rootPreviewCats.length} categories fold into the left &equiv; drawer on mobile.</span>
                      ) : (
                        <>
                          {visibleCats.map((cat) => {
                            const mode = cat.display_mode || categoryDisplayMode || 'text';
                            const showImg = Boolean(cat.icon_image) && (mode === 'image' || mode === 'image_text' || (!cat.icon_name && (mode === 'icon' || mode === 'icon_text')));
                            const showIco = !showImg && Boolean(cat.icon_name) && (mode === 'icon' || mode === 'icon_text');
                            const wantsText = mode === 'text' || mode === 'icon_text' || mode === 'image_text' || (!showImg && !showIco);
                            return (
                              <span
                                key={cat.id}
                                className={`inline-flex ${flexDirCls} items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-950 whitespace-nowrap shrink-0`}
                                style={{
                                  fontSize: `${categoryFontSize}px`,
                                  color: /^#[0-9a-fA-F]{3,8}$/.test(categoryTextColor) ? categoryTextColor : '#e2e8f0',
                                }}
                              >
                                {showImg && <img src={cat.icon_image} alt="" className="rounded object-cover shrink-0" style={{ width: `${categoryIconSize}px`, height: `${categoryIconSize}px` }} />}
                                {showIco && <span className="leading-none shrink-0" style={{ fontSize: `${categoryIconSize}px` }}>{cat.icon_name}</span>}
                                {wantsText && showNameNow && <span>{cat.name}</span>}
                                {!showNameNow && !showImg && !showIco && <span>{cat.name.charAt(0).toUpperCase()}</span>}
                              </span>
                            );
                          })}
                          {overflowCount > 0 && (
                            <span className="text-[10px] font-semibold px-2 py-1 rounded bg-slate-800 text-slate-300 shrink-0">
                              {catPreviewMode === 'desktop' ? `+${overflowCount} slide →` : `+${overflowCount} in ≡`}
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* Step 2 — Single Shared 16:9 Ad Banner Slider */}
            {renderAdBannerEditor('Step 2 — Ad Banner Slider (16:9 Posters)', true)}

            {/* Step 3 — Featured Categories Carousel Global Settings */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
              <div>
                <h3 className="text-sm font-bold text-white">Step 3 &mdash; Featured Categories Carousel</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Displays below the Ad Banner. Use &ldquo;Make Featured&rdquo; on any category above to configure its card label, icon position, and size.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 cursor-pointer h-[40px]">
                  <span className="text-xs text-slate-200">Show Featured Categories</span>
                  <input
                    type="checkbox"
                    checked={featuredCategoriesEnabled}
                    onChange={(e) => setFeaturedCategoriesEnabled(e.target.checked)}
                    className="w-4 h-4 accent-emerald-500 cursor-pointer"
                  />
                </label>
                <div>
                  <input
                    type="text"
                    maxLength={80}
                    value={featuredCategoriesTitle}
                    onChange={(e) => setFeaturedCategoriesTitle(e.target.value)}
                    placeholder="Section Title (e.g. Featured Categories)"
                    className="w-full h-[40px] px-3 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100"
                  />
                </div>
                <label className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 cursor-pointer h-[40px]">
                  <span className="text-xs text-slate-200">Auto-Slide Featured Cards</span>
                  <input
                    type="checkbox"
                    checked={featuredCategoriesAutoSlide}
                    onChange={(e) => setFeaturedCategoriesAutoSlide(e.target.checked)}
                    className="w-4 h-4 accent-emerald-500 cursor-pointer"
                  />
                </label>
              </div>
            </div>

            {/* Separate Make Featured / Edit Featured Modal */}
            {featuredModalCat && (
              <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={`Featured settings for ${featuredModalCat.name}`}>
                <div className="w-full max-w-lg rounded-2xl bg-slate-900 border border-slate-700 shadow-2xl p-5 space-y-4 max-h-[90vh] overflow-y-auto">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="text-base font-bold text-white flex items-center gap-2">
                        <Star className="w-4 h-4 text-emerald-400 fill-emerald-400" />
                        <span>{featuredModalCat.featured ? 'Edit Featured Category' : 'Make Category Featured'}</span>
                      </h3>
                      <p className="text-xs text-slate-400 mt-0.5">Linked to: <strong className="text-slate-200">{featuredModalCat.name}</strong> (/{featuredModalCat.slug})</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setFeaturedModalCat(null)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                      aria-label="Close modal"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] text-slate-300 mb-1">Featured Label / Name</label>
                      <input
                        type="text"
                        maxLength={80}
                        value={featLabel}
                        onChange={(e) => setFeatLabel(e.target.value)}
                        placeholder={featuredModalCat.name}
                        className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-300 mb-1">Featured Order</label>
                      <input
                        type="number"
                        min={1}
                        max={999}
                        value={featOrder}
                        onChange={(e) => setFeatOrder(Math.max(1, Number(e.target.value) || 1))}
                        className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-100"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] text-slate-300 mb-1">Featured Display Mode</label>
                      <select
                        value={featDisplayMode}
                        onChange={(e) => setFeatDisplayMode(e.target.value as any)}
                        className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-100"
                      >
                        <option value="image_text">Image + Name</option>
                        <option value="icon_text">Icon + Name</option>
                        <option value="image">Image only</option>
                        <option value="icon">Icon only</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-300 mb-1">Icon / Image Position</label>
                      <select
                        value={featIconPosition}
                        onChange={(e) => setFeatIconPosition(e.target.value as IconPosition)}
                        className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-100"
                      >
                        <option value="top">Top (Above Text)</option>
                        <option value="bottom">Bottom (Below Text)</option>
                        <option value="left">Left (Side-by-Side)</option>
                        <option value="right">Right (Side-by-Side)</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] text-slate-300 mb-1">Icon / Image Size ({featIconSize}px)</label>
                    <input
                      type="range"
                      min={24}
                      max={120}
                      step={2}
                      value={featIconSize}
                      onChange={(e) => setFeatIconSize(Math.max(24, Math.min(120, Number(e.target.value) || 64)))}
                      className="w-full accent-emerald-500 cursor-pointer"
                    />
                  </div>

                  {(featDisplayMode === 'image' || featDisplayMode === 'image_text') && (
                    <div>
                      <label className="block text-[11px] text-slate-300 mb-1">Featured Image URL (https://)</label>
                      <div className="flex gap-2">
                        <input
                          type="url"
                          placeholder="https://example.com/featured-card.png"
                          value={featImage}
                          onChange={(e) => setFeatImage(e.target.value)}
                          className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-100"
                        />
                        <label className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold cursor-pointer shrink-0">
                          {featUploading ? 'Uploading...' : 'Upload'}
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (f) void handleUploadFeaturedModalImage(f);
                              e.target.value = '';
                            }}
                          />
                        </label>
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-3 gap-2.5">
                    <div>
                      <label className="block text-[10px] text-slate-400 mb-1">Name Color</label>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="color"
                          value={/^#[0-9a-fA-F]{6}$/.test(featTextColor) ? featTextColor : '#f1f5f9'}
                          onChange={(e) => setFeatTextColor(e.target.value)}
                          className="w-8 h-[34px] rounded bg-slate-950 border border-slate-800 p-0.5 cursor-pointer shrink-0"
                        />
                        <input
                          type="text"
                          placeholder="#f1f5f9"
                          value={featTextColor}
                          onChange={(e) => setFeatTextColor(e.target.value)}
                          className="flex-1 min-w-0 px-2 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono text-slate-100"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="block text-[10px] text-slate-400 mb-1">Font Size</label>
                      <select
                        value={featTextSize}
                        onChange={(e) => setFeatTextSize(e.target.value as any)}
                        className="w-full px-2 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-100 h-[34px]"
                      >
                        <option value="small">Small</option>
                        <option value="normal">Normal</option>
                        <option value="large">Large</option>
                      </select>
                    </div>
                    <label className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 cursor-pointer self-end h-[34px]">
                      <span className="text-xs text-slate-200">Bold</span>
                      <input
                        type="checkbox"
                        checked={featTextBold}
                        onChange={(e) => setFeatTextBold(e.target.checked)}
                        className="w-3.5 h-3.5 accent-emerald-500 cursor-pointer"
                      />
                    </label>
                  </div>

                  {/* Live Card Preview */}
                  <div className="rounded-xl bg-slate-950 border border-slate-800 p-3 flex flex-col items-center gap-2">
                    <span className="text-[10px] text-slate-400 self-start">Featured Card Preview</span>
                    {(() => {
                      const previewImg = featImage || featuredModalCat.icon_image || '';
                      const isImg = (featDisplayMode === 'image' || featDisplayMode === 'image_text') && Boolean(previewImg);
                      const showName = featDisplayMode === 'icon_text' || featDisplayMode === 'image_text';
                      const dirCls =
                        featIconPosition === 'top' ? 'flex-col' :
                        featIconPosition === 'bottom' ? 'flex-col-reverse' :
                        featIconPosition === 'right' ? 'flex-row-reverse' : 'flex-row';
                      return (
                        <div className={`inline-flex ${dirCls} items-center justify-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-700`}>
                          <div
                            className={`flex items-center justify-center bg-slate-800 overflow-hidden shrink-0 ${isImg ? 'rounded-xl' : 'rounded-full'}`}
                            style={{ width: `${featIconSize}px`, height: `${featIconSize}px` }}
                          >
                            {isImg ? (
                              <img src={previewImg} alt="" className="w-full h-full object-cover" />
                            ) : (
                              <span style={{ fontSize: `${Math.max(16, Math.round(featIconSize * 0.45))}px` }}>
                                {featuredModalCat.icon_name || featuredModalCat.name.charAt(0).toUpperCase()}
                              </span>
                            )}
                          </div>
                          {showName && (
                            <span
                              style={{
                                color: /^#[0-9a-fA-F]{3,8}$/.test(featTextColor) ? featTextColor : '#f1f5f9',
                                fontWeight: featTextBold ? 700 : 500,
                                fontSize: featTextSize === 'small' ? '12px' : (featTextSize === 'large' ? '16px' : '14px'),
                              }}
                            >
                              {featLabel.trim() || featuredModalCat.name}
                            </span>
                          )}
                        </div>
                      );
                    })()}
                  </div>

                  {featModalError && (
                    <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-3 py-2 text-xs text-rose-200">
                      {featModalError}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    {featuredModalCat.featured ? (
                      <button
                        type="button"
                        onClick={() => void handleRemoveFeatured()}
                        className="px-3 py-2 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-300 text-xs font-semibold cursor-pointer"
                      >
                        Remove from Featured
                      </button>
                    ) : <span />}
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setFeaturedModalCat(null)}
                        className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSaveFeaturedModal()}
                        className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                      >
                        <Save className="w-3.5 h-3.5" />
                        <span>Save Featured</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB: COURSES & VIDEOS (EdTech) */}
        {activeTab === 'courses' && designerSiteKind === 'edtech' && (
          <EdTechCoursesPanel
            siteSettings={siteSettings}
            onNotice={(msg) => setStatusNotice(msg)}
            onCoursesChanged={(nextCourses) => {
              setAvailableCourses(nextCourses);
              setAvailableCoursesError(null);
            }}
          />
        )}

        {/* TAB: VERIFIED REVIEWS MODERATION */}
        {activeTab === 'reviews' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4 bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5">
              <div>
                <h2 className="text-lg font-bold text-white flex items-center gap-2">
                  <MessageSquare className="w-5 h-5 text-emerald-400" />
                  <span>Reviews Moderation</span>
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  Only logged-in customers/students with a verified paid invoice can submit reviews. Emails and phone numbers are never shown publicly.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="text-[11px] font-semibold text-slate-300">Default Mode:</label>
                <select
                  value={reviewModeration}
                  disabled={reviewBusyId === '__moderation__'}
                  onChange={(e) => void handleSaveReviewModeration(e.target.value === 'approve_first' ? 'approve_first' : 'auto')}
                  className="px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-100"
                >
                  <option value="auto">Auto Publish</option>
                  <option value="approve_first">Approve First</option>
                </select>
                <select
                  aria-label="Filter by Post, Course, or Page"
                  value={reviewFilterTarget}
                  onChange={(e) => setReviewFilterTarget(e.target.value)}
                  className="px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-100 max-w-[220px]"
                >
                  <option value="">All Posts / Courses / Pages</option>
                  {reviewTargets.map((t) => (
                    <option key={`${t.target_type}:${t.target_id}`} value={`${t.target_type}:${t.target_id}`}>
                      [{t.target_type}] {t.title} ({t.count})
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Filter by review status"
                  value={reviewFilterStatus}
                  onChange={(e) => setReviewFilterStatus(e.target.value)}
                  className="px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-100"
                >
                  <option value="">All ({reviewCounts.total})</option>
                  <option value="pending">Pending ({reviewCounts.pending})</option>
                  <option value="approved">Approved ({reviewCounts.approved})</option>
                  <option value="hidden">Hidden ({reviewCounts.hidden})</option>
                </select>
                <button
                  type="button"
                  onClick={() => void loadAdminReviews(reviewFilterStatus, reviewFilterTarget)}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-100 cursor-pointer"
                >
                  Refresh
                </button>
              </div>
            </div>

            {reviewSubscription && !reviewSubscription.active && (
              <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/35 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="text-xs font-bold text-amber-200">
                    Enable / Renew Verified Reviews (৳{reviewSubscription.price_bdt ?? 250} / ${reviewSubscription.price_usd ?? 2} per month)
                  </div>
                  <div className="text-[11px] text-amber-100/80">
                    Your existing review history is preserved safely below in read-only mode. Renew in Service &amp; Billing to show reviews publicly and accept new verified submissions.
                  </div>
                </div>
                <a
                  href="/dashboard?tab=billing"
                  className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold whitespace-nowrap"
                >
                  Enable / Renew Verified Reviews
                </a>
              </div>
            )}

            {reviewError && (
              <div className="p-3 rounded-xl bg-red-500/15 border border-red-500/30 text-xs text-red-200">
                {reviewError}
              </div>
            )}

            {loadingReviews ? (
              <div className="p-8 text-center rounded-2xl bg-slate-900 border border-slate-800 text-xs text-slate-400">
                Loading reviews...
              </div>
            ) : adminReviews.length === 0 ? (
              <div className="p-8 text-center rounded-2xl bg-slate-900 border border-slate-800 text-xs text-slate-400">
                No verified reviews found for this filter yet.
              </div>
            ) : (
              <div className="space-y-3">
                {adminReviews.map((rev) => (
                  <div
                    key={rev.id}
                    className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col gap-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-white">{rev.reviewer_name || 'Verified Buyer'}</span>
                          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-400">
                            <Star className="w-3.5 h-3.5 fill-amber-400" />
                            {rev.rating}/5
                          </span>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                            Verified Purchase
                          </span>
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            rev.status === 'approved'
                              ? 'bg-emerald-500/20 text-emerald-200'
                              : rev.status === 'hidden'
                              ? 'bg-slate-700 text-slate-300'
                              : 'bg-amber-500/20 text-amber-200'
                          }`}>
                            {rev.status}
                          </span>
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            rev.target_reviews_enabled === false
                              ? 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                              : 'bg-sky-500/15 text-sky-300 border border-sky-500/30'
                          }`}>
                            Item Reviews {rev.target_reviews_enabled === false ? 'OFF' : 'ON'}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-2">
                          <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 uppercase text-[10px] font-bold">{rev.target_type}</span>
                          <span className="text-slate-200 font-medium">{rev.target_title || rev.target_id}</span>
                          <span className="font-mono text-slate-500">({rev.target_id})</span>
                          <span>•</span>
                          <span className="font-mono">Invoice: {rev.invoice_id}</span>
                          {rev.created_at && (
                            <>
                              <span>•</span>
                              <span>{new Date(rev.created_at).toLocaleDateString()}</span>
                            </>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {rev.status !== 'approved' && (
                          <button
                            type="button"
                            disabled={reviewBusyId === rev.id}
                            onClick={() => void handleReviewAction(rev.id, 'approve')}
                            className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-semibold text-white cursor-pointer"
                          >
                            Approve
                          </button>
                        )}
                        {rev.status !== 'hidden' && (
                          <button
                            type="button"
                            disabled={reviewBusyId === rev.id}
                            onClick={() => void handleReviewAction(rev.id, 'hide')}
                            className="px-2.5 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 disabled:opacity-50 text-xs font-semibold text-white cursor-pointer"
                          >
                            Hide
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={reviewBusyId === rev.id}
                          onClick={() => void handleReviewAction(rev.id, 'delete')}
                          className="px-2.5 py-1.5 rounded-lg bg-red-600/80 hover:bg-red-500 disabled:opacity-50 text-xs font-semibold text-white cursor-pointer"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                    <p className="text-xs text-slate-200 whitespace-pre-wrap leading-relaxed bg-slate-950/60 border border-slate-800 rounded-xl p-3">
                      {rev.comment}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

                {/* TAB: APP HOSTING (BaaS) */}
        {activeTab === 'apps' && (
          <div className="space-y-6">
            {/* Content has been moved to the WebsiteBuilderHub upload section */}
          </div>
        )}

        {/* TAB 5: SITE SETTINGS */}
        {activeTab === 'site-settings' && (() => {
          const nameStopsList = parseHexStops(siteNameGradientStops);
          const previewNameGradient = siteNameMode === 'gradient' && nameStopsList.length >= 2
            ? `linear-gradient(${Math.max(0, Math.min(360, Math.round(Number(siteNameGradientAngle) || 0)))}deg, ${nameStopsList.join(', ')})`
            : '';
          const PREVIEW_FONTS: Record<string, string> = {
            sans: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
            geometric: "'Avenir Next', 'Montserrat', 'Century Gothic', 'Trebuchet MS', sans-serif",
            display: "'Impact', 'Arial Black', 'Franklin Gothic Heavy', system-ui, sans-serif",
            serif: "Georgia, 'Times New Roman', Cambria, serif",
            mono: "ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace",
          };
          return (
          <div className="grid lg:grid-cols-2 gap-6">
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 h-fit space-y-4">
              <div>
                <h3 className="text-lg font-bold text-white flex items-center gap-2">
                  <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-indigo-400"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
                  Site Design &amp; Settings
                </h3>
                <p className="text-xs text-slate-400 mt-1">Ordered top-to-bottom as your site renders. Preview every change live before saving.</p>
              </div>

              {/* LIVE MINIATURE SITE PREVIEW */}
              <div className="space-y-1.5">
                <span className="block text-[10px] font-semibold uppercase tracking-wider text-indigo-300">Live Site Preview</span>
                <div className="rounded-xl overflow-hidden border border-slate-700/80 shadow-xl">
                  <div
                    className={`relative flex items-center justify-between h-12 px-3 border-b border-white/10 ${
                      logoPosition === 'right' ? 'flex-row-reverse' : ''
                    }`}
                    style={{
                      background: buildGradientPreview(headerBgMode, headerBgGradientStops, headerBgGradientAngle, headerBgColor || bgColor),
                      color: textColor,
                    }}
                  >
                    <div
                      className={`flex items-center gap-2 shrink-0 ${
                        logoPosition === 'center' ? 'absolute left-1/2 -translate-x-1/2' : ''
                      }`}
                    >
                      {showLogo && effectiveBrandLogo && (
                        <img src={effectiveBrandLogo} alt="Brand logo preview" className="h-6 w-6 object-cover rounded" />
                      )}
                      {showSiteName && (
                        <span
                          className={`${siteNameBold ? 'font-black' : 'font-normal'} tracking-tight whitespace-nowrap ${
                            siteNameSize === 'small' ? 'text-xs' : siteNameSize === 'large' ? 'text-base' : 'text-sm'
                          }`}
                          style={previewNameGradient ? {
                            fontFamily: PREVIEW_FONTS[siteNameFontStyle] || PREVIEW_FONTS.sans,
                            backgroundImage: previewNameGradient,
                            WebkitBackgroundClip: 'text',
                            backgroundClip: 'text',
                            WebkitTextFillColor: 'transparent',
                            color: 'transparent',
                          } : {
                            fontFamily: PREVIEW_FONTS[siteNameFontStyle] || PREVIEW_FONTS.sans,
                            color: siteNameColor || textColor,
                          }}
                        >
                          {siteName.trim() || 'Preview'}
                        </span>
                      )}
                    </div>
                    <div
                      className={`w-7 h-7 rounded-full border flex items-center justify-center ${
                        accountIconPosition === 'center'
                          ? 'absolute left-1/2 -translate-x-1/2'
                          : accountIconPosition === 'left'
                            ? 'order-first mr-auto'
                            : 'ml-auto'
                      }`}
                      style={{
                        color: accountIconColor || textColor,
                        backgroundColor: accountIconBgColor || 'transparent',
                        borderColor: accountIconBgColor || 'transparent',
                      }}
                      title="Account"
                    >
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                        <circle cx="12" cy="12" r="10" />
                        <circle cx="12" cy="9.2" r="3.2" />
                        <path d="M6.2 18.6a6.4 6.4 0 0 1 11.6 0" />
                      </svg>
                    </div>
                  </div>
                  {noticeEnabled && (
                    ((noticeMode === 'text' || noticeMode === 'both') && noticeText.trim())
                    || ((noticeMode === 'image' || noticeMode === 'both') && /^https:\/\//i.test(noticeImageUrl.trim()))
                  ) && (
                    <div
                      className="px-3 py-1.5 whitespace-nowrap overflow-hidden border-b border-white/10 flex items-center justify-center gap-2"
                      style={{
                        backgroundColor: noticeBgColor || '#0f172a',
                        color: noticeTextColor || '#f8fafc',
                        fontFamily: PREVIEW_FONTS[noticeFontStyle] || PREVIEW_FONTS.sans,
                        fontSize: `${Math.max(10, Math.min(28, Number(noticeFontSize) || 14))}px`,
                        fontWeight: noticeFontWeight,
                      }}
                    >
                      {(noticeMode === 'image' || noticeMode === 'both') && /^https:\/\//i.test(noticeImageUrl.trim()) && (
                        <img
                          src={noticeImageUrl.trim()}
                          alt={noticeText.trim() || 'Announcement'}
                          style={{ maxWidth: `${Math.min(180, Number(noticeImageWidth) || 120)}px`, height: `${Math.min(40, Number(noticeImageHeight) || 32)}px` }}
                          className="object-contain shrink-0"
                        />
                      )}
                      {(noticeMode === 'text' || noticeMode === 'both') && noticeText.trim() && (
                        <span>{noticeText.trim()}</span>
                      )}
                    </div>
                  )}
                  <div
                    className="p-3.5"
                    style={{
                      background: buildGradientPreview(bgMode, bgGradientStops, bgGradientAngle, bgColor),
                      color: textColor,
                    }}
                  >
                    <div
                      className={postStyle === 'boxed' ? 'rounded-lg p-3 border border-white/10' : 'p-1'}
                      style={{ background: postStyle === 'boxed' ? cardBgColor : 'transparent' }}
                    >
                      <div className="h-10 rounded-lg bg-white/10 mb-2" />
                      <div className="text-xs font-semibold mb-1.5">
                        {postStyle === 'boxed' ? 'Boxed Card Post' : 'Seamless Flat Post'} ({desktopCols} cols)
                      </div>
                      <span
                        className="inline-block px-3 py-1 rounded-md text-[11px] font-bold"
                        style={{ background: primaryColor, color: btnTextColor }}
                      >
                        View Details
                      </span>
                    </div>
                  </div>
                  <div
                    className="px-3 py-2 text-[10px] border-t border-white/10 opacity-85"
                    style={{
                      background: buildGradientPreview(footerBgMode, footerBgGradientStops, footerBgGradientAngle, footerBgColor || bgColor),
                      color: textColor,
                    }}
                  >
                    {footerNote.trim() || 'Footer preview'}
                  </div>
                </div>
              </div>

              {/* 1. LOGO */}
              <div className="space-y-3 rounded-xl bg-slate-800/40 border border-slate-700/60 p-3.5">
                <div className="text-xs font-bold text-white">1. Logo</div>
                {effectiveBrandLogo ? (
                  <div className="flex items-center gap-3 p-2.5 rounded-lg bg-slate-900/70 border border-slate-700/70">
                    <img src={effectiveBrandLogo} alt="Brand logo" className="w-11 h-11 rounded-lg object-cover border border-slate-700 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-emerald-300">Single Brand logo synced</p>
                      <p className="text-[11px] text-slate-400 truncate">{effectiveBrandLogo}</p>
                    </div>
                  </div>
                ) : (
                  <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 space-y-2">
                    <p className="text-xs text-amber-200 leading-relaxed">
                      Please upload your logo in My Section &rarr; Brands. That single logo is used automatically on Checkout, your website header, and as your browser/Google Search favicon.
                    </p>
                    {onNavigateBrands && (
                      <button
                        type="button"
                        onClick={onNavigateBrands}
                        className="px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-100 text-[11px] font-semibold"
                      >
                        Go to Brands
                      </button>
                    )}
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-900/60 border border-slate-700/70 cursor-pointer">
                    <span className="text-xs text-slate-200">Show Logo</span>
                    <input type="checkbox" checked={showLogo} onChange={(e) => setShowLogo(e.target.checked)} className="w-4 h-4 accent-indigo-500 cursor-pointer" />
                  </label>
                  <label className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-900/60 border border-slate-700/70 cursor-pointer">
                    <span className="text-xs text-slate-200">Use as Favicon</span>
                    <input type="checkbox" checked={showFavicon} onChange={(e) => setShowFavicon(e.target.checked)} className="w-4 h-4 accent-indigo-500 cursor-pointer" />
                  </label>
                </div>
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">Logo Position</label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(['left', 'center', 'right'] as const).map((pos) => (
                      <button
                        key={pos}
                        type="button"
                        onClick={() => setLogoPosition(pos)}
                        className={`px-2 py-1.5 rounded-lg text-xs font-semibold capitalize border transition-colors ${
                          logoPosition === pos ? 'bg-indigo-600 text-white border-indigo-400' : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-800'
                        }`}
                      >
                        {pos}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* 2. WEBSITE NAME */}
              <div className="space-y-3 rounded-xl bg-slate-800/40 border border-slate-700/60 p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-white">2. Website Name</span>
                  <div className="flex gap-1">
                    {(['solid', 'gradient'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setSiteNameMode(m)}
                        className={`px-2 py-1 rounded text-[10px] font-semibold border ${siteNameMode === m ? 'bg-indigo-600 text-white border-indigo-400' : 'bg-slate-900 text-slate-400 border-slate-700'}`}
                      >
                        {m === 'solid' ? 'Solid' : 'Gradient'}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={siteName}
                    onChange={(e) => setSiteName(e.target.value)}
                    className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-slate-100 text-xs"
                    placeholder="Independent from Brand name"
                  />
                  {siteName && (
                    <button type="button" onClick={() => setSiteName('')} className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-700 text-slate-400 hover:text-white text-xs border border-slate-700">
                      Clear
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <label className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-900/60 border border-slate-700/70 cursor-pointer">
                    <span className="text-xs text-slate-200">Show Name</span>
                    <input type="checkbox" checked={showSiteName} onChange={(e) => setShowSiteName(e.target.checked)} className="w-4 h-4 accent-indigo-500 cursor-pointer" />
                  </label>
                  <label className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-slate-900/60 border border-slate-700/70 cursor-pointer ${!showSiteName ? 'opacity-50' : ''}`}>
                    <span className="text-xs text-slate-200">Bold</span>
                    <input type="checkbox" checked={siteNameBold} onChange={(e) => setSiteNameBold(e.target.checked)} disabled={!showSiteName} className="w-4 h-4 accent-indigo-500 cursor-pointer" />
                  </label>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[10px] text-slate-400 mb-1">Size</label>
                    <select value={siteNameSize} onChange={(e) => setSiteNameSize(e.target.value)} className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100">
                      <option value="small">Small</option>
                      <option value="normal">Normal</option>
                      <option value="large">Large</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-400 mb-1">Font Style</label>
                    <select value={siteNameFontStyle} onChange={(e) => setSiteNameFontStyle(e.target.value as any)} className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100">
                      <option value="sans">Sans</option>
                      <option value="geometric">Geometric</option>
                      <option value="display">Display</option>
                      <option value="serif">Serif</option>
                      <option value="mono">Mono</option>
                    </select>
                  </div>
                </div>
                {siteNameMode === 'solid' ? (
                  <div>
                    <label className="block text-[10px] text-slate-400 mb-1">Solid Text Color</label>
                    <div className="flex items-center gap-2">
                      <input type="color" value={/^#[0-9a-fA-F]{6}$/.test(siteNameColor) ? siteNameColor : '#ffffff'} onChange={(e) => setSiteNameColor(e.target.value)} className="w-8 h-8 rounded border-0 bg-transparent cursor-pointer shrink-0" />
                      <input type="text" value={siteNameColor} onChange={(e) => setSiteNameColor(e.target.value)} placeholder="#ffffff" className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100" />
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                    <input type="text" value={siteNameGradientStops} onChange={(e) => setSiteNameGradientStops(e.target.value)} placeholder="#34d399, #38bdf8" className="sm:col-span-9 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100" />
                    <input type="number" min={0} max={360} value={siteNameGradientAngle} onChange={(e) => setSiteNameGradientAngle(Number(e.target.value))} title="Angle (deg)" className="sm:col-span-3 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100" />
                  </div>
                )}
              </div>

              {/* 3. ACCOUNT ICON */}
              <div className="space-y-3 rounded-xl bg-slate-800/40 border border-slate-700/60 p-3.5">
                <div className="text-xs font-bold text-white">3. Account Icon</div>
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">Position</label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(['left', 'center', 'right'] as const).map((pos) => (
                      <button
                        key={pos}
                        type="button"
                        onClick={() => setAccountIconPosition(pos)}
                        className={`px-2 py-1.5 rounded-lg text-xs font-semibold capitalize border transition-colors ${
                          accountIconPosition === pos ? 'bg-indigo-600 text-white border-indigo-400' : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-800'
                        }`}
                      >
                        {pos}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[10px] text-slate-400 mb-1">Icon Color</label>
                    <div className="flex items-center gap-2">
                      <input type="color" value={/^#[0-9a-fA-F]{6}$/.test(accountIconColor) ? accountIconColor : (textColor || '#f4f4f5')} onChange={(e) => setAccountIconColor(e.target.value)} className="w-8 h-8 rounded border-0 bg-transparent cursor-pointer shrink-0" />
                      <input type="text" value={accountIconColor} onChange={(e) => setAccountIconColor(e.target.value)} placeholder="Inherits text" className="flex-1 min-w-0 px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100" />
                      {accountIconColor && <button type="button" onClick={() => setAccountIconColor('')} className="text-[10px] text-slate-400 hover:text-white">×</button>}
                    </div>
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-400 mb-1">Border / Background Color</label>
                    <div className="flex items-center gap-2">
                      <input type="color" value={/^#[0-9a-fA-F]{6}$/.test(accountIconBgColor) ? accountIconBgColor : '#1e293b'} onChange={(e) => setAccountIconBgColor(e.target.value)} className="w-8 h-8 rounded border-0 bg-transparent cursor-pointer shrink-0" />
                      <input type="text" value={accountIconBgColor} onChange={(e) => setAccountIconBgColor(e.target.value)} placeholder="Transparent" className="flex-1 min-w-0 px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100" />
                      {accountIconBgColor && <button type="button" onClick={() => setAccountIconBgColor('')} className="text-[10px] text-slate-400 hover:text-white">×</button>}
                    </div>
                  </div>
                </div>
              </div>

              {/* 4. NOTICE / MARQUEE BAR */}
              <div className="space-y-3 rounded-xl bg-slate-800/40 border border-slate-700/60 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="text-xs font-bold text-white">4. Notice / Marquee Bar</span>
                    <p className="text-[10px] text-slate-400">Renders above the Category Bar; auto-collapses (0px) when OFF or empty.</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setNoticePreviewOpen((v) => !v)}
                      className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-700 text-cyan-300 border border-slate-700 text-[11px] font-semibold cursor-pointer"
                    >
                      {noticePreviewOpen ? 'Hide Preview' : 'Live Preview'}
                    </button>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <span className="text-[11px] text-slate-300">{noticeEnabled ? 'ON' : 'OFF'}</span>
                      <input type="checkbox" checked={noticeEnabled} onChange={(e) => setNoticeEnabled(e.target.checked)} className="w-4 h-4 accent-indigo-500 cursor-pointer" />
                    </label>
                  </div>
                </div>

                {/* Mode selector */}
                <div className="grid grid-cols-3 gap-2">
                  {([
                    ['text', 'Text only'],
                    ['image', 'Image only'],
                    ['both', 'Text + Image'],
                  ] as const).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setNoticeMode(val)}
                      className={`py-1.5 rounded-lg text-[11px] font-semibold border cursor-pointer ${
                        noticeMode === val
                          ? 'bg-indigo-600/20 border-indigo-400 text-indigo-200'
                          : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {(noticeMode === 'text' || noticeMode === 'both') && (
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={noticeText}
                      onChange={(e) => setNoticeText(e.target.value)}
                      placeholder="Announcement text (empty = bar hidden)"
                      className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100"
                    />
                    {noticeText && (
                      <button type="button" onClick={() => setNoticeText('')} className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-700 text-slate-400 hover:text-white text-xs border border-slate-700 cursor-pointer">
                        Clear
                      </button>
                    )}
                  </div>
                )}

                {(noticeMode === 'image' || noticeMode === 'both') && (
                  <div className="space-y-2.5">
                    <div className="flex gap-2">
                      <input
                        type="url"
                        value={noticeImageUrl}
                        onChange={(e) => setNoticeImageUrl(e.target.value)}
                        placeholder="Image URL (https:// only)"
                        className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100"
                      />
                      <label className="px-3 py-2 rounded-lg bg-slate-700 hover:bg-slate-600 text-slate-100 text-xs font-semibold cursor-pointer shrink-0">
                        {noticeUploadingImage ? 'Uploading...' : 'Upload'}
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={async (e) => {
                            const f = e.target.files?.[0];
                            e.target.value = '';
                            if (!f || !siteSettings || !ncIsSiteConfigured(siteSettings as any)) return;
                            setNoticeUploadingImage(true);
                            try {
                              const up = await ncUploadFile(siteSettings as any, f);
                              const url = String((up?.data as any)?.url || '');
                              if (up.ok && /^https:\/\//i.test(url)) {
                                setNoticeImageUrl(url);
                                showNotice('Notice image uploaded!');
                              }
                            } finally {
                              setNoticeUploadingImage(false);
                            }
                          }}
                        />
                      </label>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <div className="flex justify-between text-[10px] text-slate-400 mb-1">
                          <span>Image Width</span>
                          <span className="tabular-nums">{noticeImageWidth}px</span>
                        </div>
                        <input
                          type="range"
                          min={24}
                          max={600}
                          value={Math.min(600, Math.max(24, noticeImageWidth))}
                          onChange={(e) => setNoticeImageWidth(Number(e.target.value))}
                          className="w-full accent-indigo-500"
                        />
                      </div>
                      <div>
                        <div className="flex justify-between text-[10px] text-slate-400 mb-1">
                          <span>Image Height</span>
                          <span className="tabular-nums">{noticeImageHeight}px</span>
                        </div>
                        <input
                          type="range"
                          min={16}
                          max={120}
                          value={Math.min(120, Math.max(16, noticeImageHeight))}
                          onChange={(e) => setNoticeImageHeight(Number(e.target.value))}
                          className="w-full accent-indigo-500"
                        />
                      </div>
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">Optional Link (https:// only)</label>
                  <input
                    type="url"
                    value={noticeLink}
                    onChange={(e) => setNoticeLink(e.target.value)}
                    placeholder="https://example.com/offer"
                    className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100"
                  />
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div>
                    <label className="block text-[10px] text-slate-400 mb-1">Font Weight</label>
                    <select
                      value={noticeFontWeight}
                      onChange={(e) => {
                        const w = Number(e.target.value) as 400 | 500 | 600 | 700 | 800;
                        setNoticeFontWeight(w);
                        setNoticeBold(w >= 600);
                      }}
                      className="w-full px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100"
                    >
                      <option value={400}>400 (Regular)</option>
                      <option value={500}>500 (Medium)</option>
                      <option value={600}>600 (Semibold)</option>
                      <option value={700}>700 (Bold)</option>
                      <option value={800}>800 (Extrabold)</option>
                    </select>
                  </div>
                  <div>
                    <div className="flex justify-between text-[10px] text-slate-400 mb-1">
                      <span>Font Size</span>
                      <span className="tabular-nums">{noticeFontSize}px</span>
                    </div>
                    <input
                      type="range"
                      min={10}
                      max={28}
                      value={noticeFontSize}
                      onChange={(e) => setNoticeFontSize(Number(e.target.value))}
                      className="w-full accent-indigo-500 mt-1.5"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-400 mb-1">Direction</label>
                    <select value={noticeDirection} onChange={(e) => setNoticeDirection(e.target.value as 'left' | 'right')} className="w-full px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100">
                      <option value="left">Right &rarr; Left</option>
                      <option value="right">Left &rarr; Right</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-400 mb-1">Speed</label>
                    <select value={noticeSpeed} onChange={(e) => setNoticeSpeed(e.target.value as 'slow' | 'normal' | 'fast')} className="w-full px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100">
                      <option value="slow">Slow</option>
                      <option value="normal">Normal</option>
                      <option value="fast">Fast</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[10px] text-slate-400 mb-1">Background Color</label>
                    <div className="flex items-center gap-2">
                      <input type="color" value={/^#[0-9a-fA-F]{6}$/.test(noticeBgColor) ? noticeBgColor : '#0f172a'} onChange={(e) => setNoticeBgColor(e.target.value)} className="w-8 h-8 rounded border-0 bg-transparent cursor-pointer shrink-0" />
                      <input type="text" value={noticeBgColor} onChange={(e) => setNoticeBgColor(e.target.value)} placeholder="#0f172a" className="flex-1 min-w-0 px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100" />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-400 mb-1">Text Color</label>
                    <div className="flex items-center gap-2">
                      <input type="color" value={/^#[0-9a-fA-F]{6}$/.test(noticeTextColor) ? noticeTextColor : '#f8fafc'} onChange={(e) => setNoticeTextColor(e.target.value)} className="w-8 h-8 rounded border-0 bg-transparent cursor-pointer shrink-0" />
                      <input type="text" value={noticeTextColor} onChange={(e) => setNoticeTextColor(e.target.value)} placeholder="#f8fafc" className="flex-1 min-w-0 px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100" />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-400 mb-1">Font Style</label>
                    <select value={noticeFontStyle} onChange={(e) => setNoticeFontStyle(e.target.value as any)} className="w-full px-2.5 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100">
                      <option value="sans">Sans</option>
                      <option value="geometric">Geometric</option>
                      <option value="display">Display</option>
                      <option value="serif">Serif</option>
                      <option value="mono">Mono</option>
                    </select>
                  </div>
                </div>

                {/* Live Desktop / Mobile Preview inside Notice Bar Editor */}
                {noticePreviewOpen && (
                  <div className="rounded-xl bg-slate-950 border border-slate-700 p-3 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-slate-300">Notice Bar Preview</span>
                      <div className="inline-flex rounded-lg border border-slate-700 overflow-hidden text-[11px]">
                        <button
                          type="button"
                          onClick={() => setNoticePreviewDevice('desktop')}
                          className={`px-2.5 py-1 cursor-pointer ${noticePreviewDevice === 'desktop' ? 'bg-indigo-600 text-white' : 'bg-slate-900 text-slate-400'}`}
                        >
                          Desktop
                        </button>
                        <button
                          type="button"
                          onClick={() => setNoticePreviewDevice('mobile')}
                          className={`px-2.5 py-1 cursor-pointer ${noticePreviewDevice === 'mobile' ? 'bg-indigo-600 text-white' : 'bg-slate-900 text-slate-400'}`}
                        >
                          Mobile
                        </button>
                      </div>
                    </div>
                    <div className={`mx-auto rounded-lg overflow-hidden border border-slate-800 ${noticePreviewDevice === 'mobile' ? 'max-w-[360px]' : 'w-full'}`}>
                      <div className="px-3 py-1.5 bg-slate-900 text-[10px] text-slate-400 border-b border-slate-800">Header (Logo &amp; Actions)</div>
                      {noticeEnabled && (
                        ((noticeMode === 'text' || noticeMode === 'both') && noticeText.trim())
                        || ((noticeMode === 'image' || noticeMode === 'both') && /^https:\/\//i.test(noticeImageUrl.trim()))
                      ) ? (
                        <div
                          className="px-3 py-1.5 flex items-center justify-center gap-2 overflow-hidden whitespace-nowrap"
                          style={{
                            backgroundColor: noticeBgColor || '#0f172a',
                            color: noticeTextColor || '#f8fafc',
                            fontFamily: PREVIEW_FONTS[noticeFontStyle] || PREVIEW_FONTS.sans,
                            fontSize: `${noticeFontSize}px`,
                            fontWeight: noticeFontWeight,
                          }}
                        >
                          {(noticeMode === 'image' || noticeMode === 'both') && /^https:\/\//i.test(noticeImageUrl.trim()) && (
                            <img
                              src={noticeImageUrl.trim()}
                              alt=""
                              style={{ maxWidth: `${noticeImageWidth}px`, height: `${noticeImageHeight}px` }}
                              className="object-contain shrink-0"
                            />
                          )}
                          {(noticeMode === 'text' || noticeMode === 'both') && noticeText.trim() && (
                            <span>{noticeText.trim()}</span>
                          )}
                        </div>
                      ) : (
                        <div className="px-3 py-1 text-[10px] text-slate-500 italic bg-slate-950">(Collapsed — 0px height on live site)</div>
                      )}
                      <div className="px-3 py-1.5 bg-slate-900/60 text-[10px] text-slate-400 border-t border-slate-800 flex items-center gap-2">
                        {noticePreviewDevice === 'mobile' && <span>&equiv;</span>}
                        <span>Category 1</span>
                        <span>Category 2</span>
                        <span>Category 3</span>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* 5. LAYOUT & THEME */}
              <div className="space-y-3 rounded-xl bg-slate-800/40 border border-slate-700/60 p-3.5">
                <div>
                  <div className="text-xs font-bold text-white">5. Layout &amp; Theme</div>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Configure card style, grid columns per row, and theme colors. Curate custom sliding rows inside the Posts tab.
                  </p>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[10px] text-slate-400 mb-1">Post / Card Style</label>
                    <select value={postStyle} onChange={(e) => setPostStyle(e.target.value as 'seamless' | 'boxed')} className="w-full px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100">
                      <option value="seamless">Seamless (Flat)</option>
                      <option value="boxed">Boxed (Card)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-400 mb-1">Desktop Columns per Row</label>
                    <select value={desktopCols} onChange={(e) => setDesktopCols(Number(e.target.value))} className="w-full px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100">
                      {[2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} / row</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-400 mb-1">Mobile Columns per Row</label>
                    <select value={mobileCols} onChange={(e) => setMobileCols(Number(e.target.value))} className="w-full px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100">
                      {[1, 2].map((n) => <option key={n} value={n}>{n} / row</option>)}
                    </select>
                  </div>
                </div>

                {/* Quick Theme Presets */}
                <div className="flex flex-wrap gap-1.5">
                  {THEME_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => applyThemePreset(preset)}
                      className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 hover:border-indigo-400 text-[11px] font-medium text-slate-200"
                    >
                      <span className="w-2.5 h-2.5 rounded-full border border-white/20" style={{ background: preset.primaryColor }} />
                      {preset.label}
                    </button>
                  ))}
                </div>

                {/* Full Page Background */}
                <div className="space-y-2 pt-1 border-t border-slate-700/50">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-slate-200">Full Page Background</span>
                    <div className="flex gap-1">
                      {(['solid', 'linear', 'radial'] as const).map((m) => (
                        <button key={m} type="button" onClick={() => setBgMode(m)} className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${bgMode === m ? 'bg-indigo-600 text-white border-indigo-400' : 'bg-slate-900 text-slate-400 border-slate-700'}`}>
                          {m === 'solid' ? 'Solid' : m === 'linear' ? 'Linear' : 'Radial'}
                        </button>
                      ))}
                    </div>
                  </div>
                  {bgMode === 'solid' ? (
                    <div className="flex items-center gap-2">
                      <input type="color" value={/^#[0-9a-fA-F]{6}$/.test(bgColor) ? bgColor : '#050505'} onChange={(e) => setBgColor(e.target.value)} className="w-8 h-8 rounded border-0 bg-transparent cursor-pointer shrink-0" />
                      <input type="text" value={bgColor} onChange={(e) => setBgColor(e.target.value)} placeholder="#050505" className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100" />
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                      <input type="text" value={bgGradientStops} onChange={(e) => setBgGradientStops(e.target.value)} placeholder="#050505, #0f172a, #1e293b" className="sm:col-span-9 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100" />
                      <input type="number" min={0} max={360} value={bgGradientAngle} onChange={(e) => setBgGradientAngle(Number(e.target.value))} title="Angle (deg)" className="sm:col-span-3 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100" />
                    </div>
                  )}
                </div>

                {/* Header Bar */}
                <div className="space-y-2 pt-2 border-t border-slate-700/50">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-slate-200">Header Bar</span>
                    <div className="flex gap-1">
                      {(['solid', 'linear', 'radial'] as const).map((m) => (
                        <button key={m} type="button" onClick={() => setHeaderBgMode(m)} className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${headerBgMode === m ? 'bg-indigo-600 text-white border-indigo-400' : 'bg-slate-900 text-slate-400 border-slate-700'}`}>
                          {m === 'solid' ? 'Solid' : m === 'linear' ? 'Linear' : 'Radial'}
                        </button>
                      ))}
                    </div>
                  </div>
                  {headerBgMode === 'solid' ? (
                    <div className="flex items-center gap-2">
                      <input type="color" value={/^#[0-9a-fA-F]{6}$/.test(headerBgColor) ? headerBgColor : (bgColor || '#050505')} onChange={(e) => setHeaderBgColor(e.target.value)} className="w-8 h-8 rounded border-0 bg-transparent cursor-pointer shrink-0" />
                      <input type="text" value={headerBgColor} onChange={(e) => setHeaderBgColor(e.target.value)} placeholder="Inherits page bg" className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100" />
                      {headerBgColor && <button type="button" onClick={() => setHeaderBgColor('')} className="text-[10px] text-slate-400 hover:text-white px-1.5">Clear</button>}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                      <input type="text" value={headerBgGradientStops} onChange={(e) => setHeaderBgGradientStops(e.target.value)} placeholder="#0b1120, #1e293b" className="sm:col-span-9 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100" />
                      <input type="number" min={0} max={360} value={headerBgGradientAngle} onChange={(e) => setHeaderBgGradientAngle(Number(e.target.value))} title="Angle (deg)" className="sm:col-span-3 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100" />
                    </div>
                  )}
                </div>

                {/* Cards & Accent Colors */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-slate-700/50">
                  {[
                    { label: 'Boxed Card Background', val: cardBgColor, set: setCardBgColor, fallback: '#111113' },
                    { label: 'Primary Accent Color', val: primaryColor, set: setPrimaryColor, fallback: '#10b981' },
                    { label: 'Body Text Color', val: textColor, set: setTextColor, fallback: '#f4f4f5' },
                    { label: 'Button Text Color', val: btnTextColor, set: setBtnTextColor, fallback: '#050505' },
                  ].map((item) => (
                    <div key={item.label}>
                      <label className="block text-[10px] text-slate-400 mb-1">{item.label}</label>
                      <div className="flex items-center gap-2">
                        <input type="color" value={/^#[0-9a-fA-F]{6}$/.test(item.val) ? item.val : item.fallback} onChange={(e) => item.set(e.target.value)} className="w-8 h-8 rounded border-0 bg-transparent cursor-pointer shrink-0" />
                        <input type="text" value={item.val} onChange={(e) => item.set(e.target.value)} placeholder={item.fallback} className="flex-1 min-w-0 px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100" />
                      </div>
                    </div>
                  ))}
                </div>

                {/* Safe Custom Theme Code */}
                <div className="pt-2 border-t border-slate-700/50">
                  <label className="block text-[10px] text-slate-400 mb-1">Custom Theme Code (Safe CSS Overrides)</label>
                  <textarea
                    rows={2}
                    value={customThemeCss}
                    onChange={(e) => setCustomThemeCss(e.target.value)}
                    placeholder="--primary:#22c55e; --radius-card:18px;"
                    className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100"
                  />
                  <p className="text-[10px] text-slate-400 mt-1">
                    Strictly sanitized: HTML tags, @import, javascript:, expression(), and non-HTTPS url() values are stripped automatically.
                  </p>
                </div>
              </div>

              {/* 6. FOOTER */}
              <div className="space-y-3 rounded-xl bg-slate-800/40 border border-slate-700/60 p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-white">6. Footer</span>
                  <div className="flex gap-1">
                    {(['solid', 'linear', 'radial'] as const).map((m) => (
                      <button key={m} type="button" onClick={() => setFooterBgMode(m)} className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${footerBgMode === m ? 'bg-indigo-600 text-white border-indigo-400' : 'bg-slate-900 text-slate-400 border-slate-700'}`}>
                        {m === 'solid' ? 'Solid' : m === 'linear' ? 'Linear' : 'Radial'}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">Footer Text / Note</label>
                  <input type="text" value={footerNote} onChange={(e) => setFooterNote(e.target.value)} placeholder="© Your Brand" className="w-full px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100" />
                </div>
                {footerBgMode === 'solid' ? (
                  <div className="flex items-center gap-2">
                    <input type="color" value={/^#[0-9a-fA-F]{6}$/.test(footerBgColor) ? footerBgColor : (bgColor || '#050505')} onChange={(e) => setFooterBgColor(e.target.value)} className="w-8 h-8 rounded border-0 bg-transparent cursor-pointer shrink-0" />
                    <input type="text" value={footerBgColor} onChange={(e) => setFooterBgColor(e.target.value)} placeholder="Inherits page bg" className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100" />
                    {footerBgColor && <button type="button" onClick={() => setFooterBgColor('')} className="text-[10px] text-slate-400 hover:text-white px-1.5">Clear</button>}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                    <input type="text" value={footerBgGradientStops} onChange={(e) => setFooterBgGradientStops(e.target.value)} placeholder="#0b1120, #1e293b" className="sm:col-span-9 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-slate-100" />
                    <input type="number" min={0} max={360} value={footerBgGradientAngle} onChange={(e) => setFooterBgGradientAngle(Number(e.target.value))} title="Angle (deg)" className="sm:col-span-3 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100" />
                  </div>
                )}
              </div>

              {saveFeedback && (
                <div className={`p-3 rounded-xl text-xs border ${
                  saveFeedback.type === 'success'
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                    : saveFeedback.type === 'warning'
                      ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                      : 'bg-red-500/10 border-red-500/30 text-red-200'
                }`}>
                  {saveFeedback.message}
                </div>
              )}

              <button
                type="button"
                disabled={isSavingSettings}
                onClick={handleSaveSettingsSubmit}
                className="w-full py-2.5 mt-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white rounded-xl text-sm font-bold shadow-md shadow-indigo-500/20"
              >
                {isSavingSettings ? 'Saving & Redeploying…' : 'Save & Redeploy Site Settings'}
              </button>
            </div>

            {/* Brand (client-owned) coupons — BRAND_KV `coupons:{brand}`, never Neon */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 h-fit space-y-4">
              <div>
                <h3 className="text-lg font-bold text-white flex items-center gap-2">
                  <Tag className="w-4 h-4 text-emerald-400" />
                  স্টোর / কোর্স কুপন (Store Coupons)
                </h3>
                <p className="text-xs text-slate-400 mt-1">
                  আপনার নিজের ব্র্যান্ডের কুপন — <span className="font-mono">coupons:{couponBrandId || 'brand'}</span>।
                  চেকআউটে সার্ভার-সাইডে ভ্যালিডেট হয়।
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">Coupon Code</label>
                  <input
                    type="text"
                    value={couponForm.code}
                    onChange={(e) => setCouponForm((c) => ({ ...c, code: e.target.value.toUpperCase() }))}
                    placeholder="SAVE10"
                    className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-100 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">Type</label>
                  <select
                    value={couponForm.type}
                    onChange={(e) => setCouponForm((c) => ({ ...c, type: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-100 text-sm"
                  >
                    <option value="percent">Percent (%)</option>
                    <option value="flat">Flat (৳)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">Value</label>
                  <input
                    type="number"
                    min="1"
                    value={couponForm.value}
                    onChange={(e) => setCouponForm((c) => ({ ...c, value: e.target.value }))}
                    placeholder="10"
                    className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-100 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">Max Uses (0 = unlimited)</label>
                  <input
                    type="number"
                    min="0"
                    value={couponForm.max_uses}
                    onChange={(e) => setCouponForm((c) => ({ ...c, max_uses: e.target.value }))}
                    placeholder="0"
                    className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-100 text-sm"
                  />
                </div>
                <div className="col-span-2">
                  <label className="block text-xs font-medium text-slate-300 mb-1">Expires At (optional)</label>
                  <input
                    type="datetime-local"
                    value={couponForm.expires_at}
                    onChange={(e) => setCouponForm((c) => ({ ...c, expires_at: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-100 text-sm"
                  />
                </div>
              </div>

              <button
                type="button"
                onClick={() => void handleSaveCoupon()}
                disabled={couponBusy === 'save'}
                className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-sm font-bold disabled:opacity-50"
              >
                {couponBusy === 'save' ? 'Saving…' : 'Save Coupon'}
              </button>

              <div className="space-y-2" id="brand-coupon-list">
                {brandCoupons.map((coupon: any) => (
                  <div key={coupon.code} className="rounded-xl border border-slate-800 bg-slate-950 p-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div>
                        <p className="font-mono font-bold text-white text-sm">{coupon.code}</p>
                        <p className="text-[11px] text-slate-400">
                          {coupon.type === 'percent' ? `${coupon.value}% off` : `৳${coupon.value} off`}
                          {' · '}used {coupon.used_count}{Number(coupon.max_uses) > 0 ? ` / ${coupon.max_uses}` : ' / ∞'}
                          {coupon.expires_at ? ` · expires ${coupon.expires_at}` : ''}
                          {' · '}
                          <span className={coupon.status === 'off' ? 'text-red-400' : 'text-emerald-400'}>
                            {coupon.status === 'off' ? 'OFF' : 'ON'}
                          </span>
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleToggleCoupon(coupon)}
                          disabled={couponBusy === coupon.code}
                          className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold disabled:opacity-50"
                        >
                          {coupon.status === 'off' ? 'Turn ON' : 'Turn OFF'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteCoupon(coupon.code)}
                          disabled={couponBusy === coupon.code}
                          className="p-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-400 disabled:opacity-50"
                          title="Delete coupon"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
                {brandCoupons.length === 0 && (
                  <p className="text-xs text-slate-500 border border-dashed border-slate-800 rounded-xl p-3">
                    কোনো কুপন নেই। উপরে কোড, টাইপ ও ভ্যালু দিয়ে সেভ করুন।
                  </p>
                )}
              </div>
            </div>

            {/* Custom Footer Links & Policy Pages */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 lg:col-span-2 space-y-5 shadow-xl">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3 flex-wrap gap-2">
                <div>
                  <h3 className="text-base font-bold text-white flex items-center gap-2">
                    <Link className="w-4 h-4 text-cyan-400" />
                    ফুটার বাটন ও পলিসি লিংক (Footer Buttons & Policy Links)
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    ওয়েবসাইটের নিচে Privacy Policy, Refund Policy, Terms, বা কাস্টম প্লেলিস্ট/লিংক বাটন যুক্ত করুন।
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setFooterButtons(prev => [...prev, { label: 'Privacy Policy', url_or_page: '' }]);
                  }}
                  className="px-3.5 py-1.5 rounded-xl bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-400 border border-cyan-500/20 text-xs font-bold flex items-center gap-1.5 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>+ বাটন যুক্ত করুন</span>
                </button>
              </div>

              {footerButtons.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500 border border-dashed border-slate-800 rounded-xl">
                  কোনো কাস্টম ফুটার লিংক যুক্ত করা হয়নি। উপরে <strong>"+ বাটন যুক্ত করুন"</strong> বাটনে ক্লিক করে Privacy Policy, Refund Policy বা কাস্টম লিংক যুক্ত করুন।
                </div>
              ) : (
                <div className="space-y-3">
                  {footerButtons.map((btn, idx) => (
                    <div key={idx} className="flex flex-col sm:flex-row items-start sm:items-center gap-3 p-3.5 rounded-xl bg-slate-950 border border-slate-800">
                      <div className="flex-1 w-full">
                        <label className="text-[11px] font-bold text-slate-400 block mb-1">বাটনের নাম (Label)</label>
                        <input
                          type="text"
                          value={btn.label}
                          onChange={(e) => {
                            const updated = [...footerButtons];
                            updated[idx].label = e.target.value;
                            setFooterButtons(updated);
                          }}
                          placeholder="যেমন: Privacy Policy বা Refund Policy"
                          className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-slate-200 text-xs focus:ring-1 focus:ring-cyan-500"
                        />
                      </div>

                      <div className="flex-1 w-full">
                        <label className="text-[11px] font-bold text-slate-400 block mb-1">লিংক বা কাস্টম পেজ</label>
                        <div className="flex gap-2">
                          <select
                            value={btn.url_or_page.startsWith('#post/') ? btn.url_or_page : ''}
                            onChange={(e) => {
                              if (e.target.value) {
                                const updated = [...footerButtons];
                                updated[idx].url_or_page = e.target.value;
                                setFooterButtons(updated);
                              }
                            }}
                            className="flex-1 px-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-slate-200 text-xs focus:ring-1 focus:ring-cyan-500"
                          >
                            <option value="">কাস্টম পেজ থেকে বাছুন...</option>
                            {posts.filter(p => p.is_custom_page).map(page => (
                              <option key={page.id} value={`#post/${page.slug}`}>
                                📄 {page.title || page.slug}
                              </option>
                            ))}
                          </select>
                          <input
                            type="text"
                            placeholder="বা সরাসরি URL লিখুন"
                            value={btn.url_or_page}
                            onChange={(e) => {
                              const updated = [...footerButtons];
                              updated[idx].url_or_page = e.target.value;
                              setFooterButtons(updated);
                            }}
                            className="flex-1 px-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-slate-200 text-xs focus:ring-1 focus:ring-cyan-500"
                          />
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          setFooterButtons(prev => prev.filter((_, i) => i !== idx));
                        }}
                        className="sm:mt-5 p-2 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-400 text-xs transition-colors"
                        title="Remove Button"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  onClick={handleSaveSettingsSubmit}
                  className="px-5 py-2.5 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white font-bold text-xs shadow-md shadow-cyan-600/20 flex items-center gap-1.5 transition-all cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>ফুটার সেটিংস সেভ করুন</span>
                </button>
              </div>
            </div>
          </div>
          );
        })()}

        {/* TAB 3 & 4: CREATE / EDIT POST WITH MARKDOWN STUDIO */}
        {(activeTab === 'new-post' || activeTab === 'edit-post') && (
          <form onSubmit={handleSavePostForm} className="space-y-6">
            <div className="flex items-center justify-between pb-4 border-b border-slate-800">
              <div>
                <h2 className="text-xl font-bold text-white">
                  {activeTab === 'new-post' ? 'Create New Post / Module' : `Edit: ${editingPost?.title}`}
                </h2>
                <p className="text-xs text-slate-400">
                  Rich Markdown, thumbnails, pricing & SEO sync to your No-Code site — synced instantly.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  className={`px-5 py-2 rounded-xl text-white text-xs font-bold shadow-md flex items-center gap-1.5 cursor-pointer ${
                    postStatus === 'draft'
                      ? 'bg-amber-600 hover:bg-amber-500 shadow-amber-600/25'
                      : 'bg-gradient-to-r from-indigo-600 to-indigo-700 hover:from-indigo-500 hover:to-indigo-600 shadow-indigo-600/30'
                  }`}
                >
                  <Save className="w-4 h-4" />
                  <span>
                    {postStatus === 'draft'
                      ? 'Save as Draft'
                      : (ncIsSiteConfigured(siteSettings as any) ? 'Publish to No-Code Site' : 'Publish')}
                  </span>
                </button>
              </div>
            </div>

            {/* 1. COMPACT SHARED TOP ROW (Title, Slug, Category, Price, Course ID [EdTech], Sync) */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3 shadow-sm">
              <div className="grid gap-3 md:grid-cols-12">
                <div className="md:col-span-3">
                  <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                    Title
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Smart Watch T500"
                    value={postTitle}
                    onChange={(e) => {
                      setPostTitle(e.target.value);
                      if (!editingPost) handleAutoSlug(e.target.value || `post-${Date.now()}`);
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-slate-100 text-xs focus:ring-2 focus:ring-indigo-500"
                  />
                  <p className="mt-1 text-[10px] text-slate-400 leading-snug">
                    Used for URL/slug, payment link, and optional card title.
                  </p>
                </div>

                <div className={designerSiteKind === 'edtech' ? 'md:col-span-3' : 'md:col-span-4'}>
                  <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                    Slug <span className="text-rose-400">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. smart-watch-t500"
                    value={postSlug}
                    onChange={(e) => setPostSlug(e.target.value)}
                    className={`w-full px-3 py-2 rounded-xl bg-slate-950 border text-slate-100 text-xs font-mono focus:ring-2 focus:ring-indigo-500 ${
                      (() => {
                        const normalized = postSlug.trim().toLowerCase();
                        return normalized && posts.some((p) => p.id !== editingPost?.id && String(p.slug || '').trim().toLowerCase() === normalized);
                      })()
                        ? 'border-amber-500/70'
                        : 'border-slate-700'
                    }`}
                  />
                  <p className="mt-1 text-[10px] text-slate-400 leading-snug">
                    Must be unique within this website/brand.
                  </p>
                  {(() => {
                    const normalized = postSlug.trim().toLowerCase();
                    const duplicate = normalized
                      ? posts.find((p) => p.id !== editingPost?.id && String(p.slug || '').trim().toLowerCase() === normalized)
                      : null;
                    if (!duplicate) return null;
                    return (
                      <p className="mt-1 text-[11px] text-amber-300 flex items-center gap-1">
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                        <span>Duplicate slug — used by &ldquo;{duplicate.title || duplicate.slug}&rdquo;.</span>
                      </p>
                    );
                  })()}
                </div>

                <div className="md:col-span-2">
                  <label className="block text-[11px] font-semibold text-slate-300 mb-1">Category</label>
                  <select
                    value={postCategory}
                    onChange={(e) => setPostCategory(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-slate-100 text-xs focus:ring-2 focus:ring-indigo-500"
                  >
                    {categories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.name}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-[10px] text-slate-400 leading-snug">
                    Assign a category (managed in the Categories tab) so students/buyers can browse posts by category.
                  </p>
                </div>

                <div className="md:col-span-2">
                  <label className="block text-[11px] font-semibold text-slate-300 mb-1">Price (0 = Free)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={postPrice}
                    onChange={(e) => setPostPrice(Number(e.target.value) || 0)}
                    className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-slate-100 text-xs focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                {designerSiteKind === 'edtech' ? (
                  <div className="md:col-span-2">
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-[11px] font-semibold text-slate-300">Linked Course</label>
                      <button
                        type="button"
                        onClick={() => setCustomCourseIdMode((v) => !v)}
                        className="text-[10px] text-indigo-300 hover:text-indigo-200 cursor-pointer"
                      >
                        {customCourseIdMode ? 'Use dropdown' : 'Custom ID'}
                      </button>
                    </div>
                    {customCourseIdMode ? (
                      <input
                        type="text"
                        placeholder="math-101"
                        value={courseId}
                        onChange={(e) => setCourseId(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '-'))}
                        className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-slate-100 text-xs font-mono focus:ring-2 focus:ring-indigo-500"
                      />
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <select
                          value={courseId}
                          onChange={(e) => setCourseId(e.target.value)}
                          className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-700 text-slate-100 text-xs focus:ring-2 focus:ring-indigo-500"
                        >
                          <option value="">No linked course</option>
                          {availableCourses.map((c) => (
                            <option key={c.course_id} value={c.course_id}>
                              {(c.title || c.course_id)} ({c.course_id}){(c.state === 'archived' || c.status === 'archived') ? ' [archived]' : ''}
                            </option>
                          ))}
                          {courseId && !availableCourses.some((c) => c.course_id === courseId) && (
                            <option value={courseId}>{courseId} (custom)</option>
                          )}
                        </select>
                        <button
                          type="button"
                          onClick={() => setActiveTab('courses')}
                          title="Manage Courses & Videos"
                          className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-emerald-300 shrink-0 cursor-pointer"
                        >
                          <GraduationCap className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                    {availableCoursesError && (
                      <p role="alert" className="mt-1.5 text-[11px] text-red-400 leading-snug">
                        {availableCoursesError}
                      </p>
                    )}
                    <p className="mt-1.5 text-[11px] text-slate-400 leading-snug">
                      Upload course videos, schedule live classes, and create exams in <strong className="text-emerald-300">Courses &amp; Videos</strong> — link the course here to publish its post/sales page.
                    </p>
                  </div>
                ) : (
                  <div className="md:col-span-1">
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1">Serial</label>
                    <input
                      type="number"
                      min="1"
                      placeholder="auto"
                      value={postSerial}
                      onChange={(e) => setPostSerial(e.target.value === '' ? '' : Math.max(1, Number(e.target.value) || 1))}
                      className="w-full px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-700 text-slate-100 text-xs focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-800/80">
                <div className="flex items-center gap-2">
                  <label className="text-[11px] font-semibold text-slate-300">Status:</label>
                  <select
                    value={postStatus}
                    onChange={(e) => setPostStatus(e.target.value === 'draft' ? 'draft' : 'published')}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-100 focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="published">Published (Live)</option>
                    <option value="draft">Draft (Unpublished)</option>
                  </select>
                </div>
                <label className={`flex items-center gap-2 px-3 py-1.5 rounded-xl border ${isEditingPage && isCustomPage ? 'bg-slate-900/50 border-slate-700/60 opacity-50 cursor-not-allowed' : 'bg-cyan-500/10 border-cyan-500/25 cursor-pointer'}`}>
                  <input
                    type="checkbox"
                    disabled={isEditingPage && isCustomPage}
                    checked={isEditingPage && isCustomPage ? false : showOnHome}
                    onChange={(e) => setShowOnHome(e.target.checked)}
                    className="w-4 h-4 accent-cyan-500 rounded"
                  />
                  <span className="text-xs font-semibold text-cyan-200 whitespace-nowrap">
                    Show Card on Home ({!(isEditingPage && isCustomPage) && showOnHome ? 'Card Mode' : 'Hidden from Home'})
                  </span>
                </label>
                <label className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-800 border border-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showViews}
                    onChange={(e) => setShowViews(e.target.checked)}
                    className="w-4 h-4 accent-indigo-500 rounded"
                  />
                  <span className="text-xs font-semibold text-slate-200 whitespace-nowrap">
                    Show Views Counter
                  </span>
                </label>
                <label className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={reviewsEnabled}
                    onChange={(e) => setReviewsEnabled(e.target.checked)}
                    className="w-4 h-4 accent-emerald-500 rounded"
                  />
                  <span className="text-xs font-semibold text-emerald-200 whitespace-nowrap">
                    Enable Verified Reviews &amp; Comments ({reviewsEnabled ? 'ON' : 'OFF'})
                  </span>
                </label>
                {isEditingPage && (
                  <label className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-indigo-500/15 border border-indigo-500/40 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={isCustomPage}
                      onChange={(e) => {
                        const nextPrivate = e.target.checked;
                        setIsCustomPage(nextPrivate);
                        if (nextPrivate) setShowOnHome(false);
                      }}
                      className="w-4 h-4 accent-indigo-500 rounded"
                    />
                    <span className="text-xs font-semibold text-indigo-200 whitespace-nowrap">
                      Make it Private
                    </span>
                  </label>
                )}
                {isEditingPage && (
                  <label className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-cyan-500/10 border border-cyan-500/30 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={showAsLanding}
                      onChange={(e) => {
                        const nextLanding = e.target.checked;
                        setShowAsLanding(nextLanding);
                        if (nextLanding) setShowOnHome(false);
                      }}
                      className="w-4 h-4 accent-cyan-500 rounded"
                    />
                    <span className="text-xs font-semibold text-cyan-200 whitespace-nowrap">
                      Standalone Landing Page (Full-Width, Hidden from Home)
                    </span>
                  </label>
                )}
                {isEditingPage && !isCustomPage && showOnHome && !showAsLanding && (
                  <div className="flex items-center gap-2">
                    <label className="text-[11px] font-semibold text-slate-300 whitespace-nowrap">Homepage Placement:</label>
                    <select
                      value={homepagePlacement}
                      onChange={(e) => setHomepagePlacement(e.target.value === 'below_banner' ? 'below_banner' : 'below_grid')}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-emerald-500/40 text-xs text-slate-100"
                    >
                      <option value="below_banner">Below Ad Banner</option>
                      <option value="below_grid">Below Products Grid</option>
                    </select>
                  </div>
                )}
                {isEditingPage && isCustomPage && (
                  <span className="text-[11px] text-indigo-300/90">
                    Private page — direct URL only; never shown on Home or navigation.
                  </span>
                )}
                {postStatus === 'draft' && (
                  <span className="text-[11px] text-amber-300/90">
                    Unpublished — hidden from homepage, categories, sitemap, and direct visitor URLs (404).
                  </span>
                )}
              </div>

              {/* Clean Card Display Controls */}
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 pt-2 border-t border-slate-800/80">
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                    Card Aspect Ratio
                  </label>
                  <select
                    value={cardAspect}
                    onChange={(e) => {
                      const next = normalizeCardAspect(e.target.value);
                      setCardAspect(next);
                      if (next === 'auto') setCardFit('contain');
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-100"
                  >
                    {CARD_ASPECT_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>{opt.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                    Thumbnail Fit
                  </label>
                  <select
                    value={cardFit}
                    onChange={(e) => setCardFit(normalizeCardFit(e.target.value))}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-100"
                  >
                    <option value="cover">Cover (fill frame)</option>
                    <option value="contain">Contain (no crop)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1">
                    Card Action Button
                  </label>
                  <select
                    value={cardActionMode}
                    onChange={(e) => {
                      const next = normalizeCardActionMode(e.target.value);
                      setCardActionMode(next);
                      setShowDetailsBtn(next !== 'none');
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-100"
                  >
                    <option value="none">None (click card to open)</option>
                    <option value="buy_now">Buy Now</option>
                    <option value="enroll_now">Enroll Now</option>
                    <option value="custom">Custom Button Text</option>
                  </select>
                </div>
                <div className="flex flex-col justify-end">
                  {cardActionMode === 'custom' ? (
                    <input
                      type="text"
                      maxLength={40}
                      placeholder="Custom button label..."
                      value={cardActionLabel}
                      onChange={(e) => setCardActionLabel(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-emerald-500/50 text-xs text-slate-100"
                    />
                  ) : (
                    <label className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700/80 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={showCardTitle}
                        onChange={(e) => setShowCardTitle(e.target.checked)}
                        className="w-3.5 h-3.5 accent-indigo-500 rounded"
                      />
                      <span className="text-[11px] text-slate-200 leading-tight">
                        Show Title on Card <span className="text-slate-400">(optional card title)</span>
                      </span>
                    </label>
                  )}
                </div>
                {cardActionMode === 'custom' && (
                  <label className="flex items-center gap-2 sm:col-span-2 lg:col-span-4 text-[11px] text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={showCardTitle}
                      onChange={(e) => setShowCardTitle(e.target.checked)}
                      className="w-3.5 h-3.5 accent-indigo-500 rounded"
                    />
                    <span>Show Title on Card <span className="text-slate-400">(Optional card title — reuses top Title)</span></span>
                  </label>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
                <span className="text-[11px] text-slate-400">
                  Public — auto-syncs as a Payment Link &amp; catalog item when enabled.
                </span>
                <label className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-indigo-500/10 border border-indigo-500/25 cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={syncToSocialAgent}
                    onChange={(e) => setSyncToSocialAgent(e.target.checked)}
                    className="w-4 h-4 accent-indigo-500 rounded"
                  />
                  <span className="text-xs font-semibold text-indigo-200 whitespace-nowrap">
                    Sync to Social Agent
                  </span>
                </label>
              </div>
              {syncToSocialAgent && (
                <p className="text-[11px] text-indigo-200/75">
                  Keep enabled so Social Agent / Web Agent uses this automatically as your catalog item — no duplicate Payment Link needed.
                </p>
              )}
            </div>

            {/* 2B. SEO & GOOGLE SEARCH PREVIEW — Collapsed by default */}
            <div className="bg-slate-800/50 rounded-xl border border-slate-700/50 overflow-hidden">
              <button
                type="button"
                onClick={() => setShowSeoPanel((v) => !v)}
                className="w-full flex items-center justify-between p-4 bg-slate-800/80 hover:bg-slate-750 transition-colors cursor-pointer text-left focus:outline-none"
              >
                <div className="flex items-center gap-2 flex-wrap">
                  <Sparkles className="w-4 h-4 text-blue-400 shrink-0" />
                  <span className="text-sm font-bold text-slate-200">SEO &amp; Google Search Preview</span>
                  {isEditingPage && isCustomPage ? (
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30">
                      No-Index (Hidden Page)
                    </span>
                  ) : (
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                      Auto-Index Active
                    </span>
                  )}
                </div>
                <ChevronDown className={`w-4 h-4 text-slate-400 transition-transform shrink-0 ${showSeoPanel ? 'rotate-180' : ''}`} />
              </button>

              {showSeoPanel && (
                <div className="p-4 border-t border-slate-700/50 bg-slate-900/60">
                  {isEditingPage && isCustomPage ? (
                    <div className="p-4 rounded-xl bg-slate-900/90 border border-amber-500/30 text-amber-300">
                      <div className="flex items-start gap-3">
                        <div className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/20 shrink-0">
                          <ShieldCheck className="w-5 h-5 text-amber-400" />
                        </div>
                        <div>
                          <h4 className="text-sm font-bold text-amber-200">🔒 কাস্টম হিডেন পেজ (Auto No-Index সক্রিয়)</h4>
                          <p className="text-xs text-slate-300 mt-1 leading-relaxed">
                            এই পেজটি একটি গোপন বা কাস্টম পেজ হিসেবে চিহ্নিত। এটি ওয়েবসাইটের পাবলিক ফিডে থাকবে না এবং আমাদের Social Agent Server SEO Engine স্বয়ংক্রিয়ভাবে <code className="px-1.5 py-0.5 rounded bg-slate-800 text-amber-300 font-mono text-[11px]">&lt;meta name="robots" content="noindex, nofollow" /&gt;</code> ট্যাগ যুক্ত করে দেবে। ফলে কোনো সার্চ ইঞ্জিন (Google, Bing) এটি ইনডেক্স বা পাবলিক সার্চে আনবে না।
                          </p>
                          <p className="text-[11px] text-slate-400 mt-1.5">
                            💡 আপনি যদি এটিকে গুগলে র‍্যাঙ্ক করাতে চান এবং সার্চে প্রদর্শন করতে চান, তবে ওপরের ডিসপ্লে সেটিংস থেকে <strong>"Hidden / Link-Only Page (Private)"</strong> অপশনটির টিক তুলে দিন।
                          </p>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-5">
                      <div className="flex items-center justify-between border-b border-slate-800 pb-3 flex-wrap gap-2">
                        <p className="text-xs text-slate-400">
                          {tGuide(
                            'গুগল ও সোশ্যাল মিডিয়ায় কাস্টমাররা আপনার এই পোস্টটি ঠিক কেমন দেখবে তা নিয়ন্ত্রণ করুন।',
                            'Control how this post appears to customers on Google and social media.',
                          )}
                        </p>
                        <button
                          type="button"
                          onClick={() => setActiveGuideModal(guideDictionary.overview)}
                          className="text-xs font-semibold text-indigo-400 hover:text-indigo-300 flex items-center gap-1.5 cursor-pointer bg-indigo-500/10 px-3 py-1.5 rounded-lg border border-indigo-500/20 transition-colors hover:bg-indigo-500/20"
                        >
                          <BookOpen className="w-3.5 h-3.5" />
                          <span>SEO Guide</span>
                        </button>
                      </div>

                      <div className="grid md:grid-cols-2 gap-5">
                        {/* Left Column: Form Inputs */}
                        <div className="space-y-4">
                          {/* 1. SEO Meta Title */}
                          <div>
                            <div className="flex items-center justify-between mb-1.5">
                              <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                                <span>গুগল সার্চ টাইটেল (SEO Title)</span>
                                <button
                                  type="button"
                                  onClick={() => setActiveGuideModal(guideDictionary.seoTitle)}
                                  className="text-indigo-400 hover:text-indigo-300 p-0.5 rounded hover:bg-slate-800 cursor-pointer"
                                  title="কীভাবে লিখবেন তা দেখুন"
                                >
                                  <HelpCircle className="w-3.5 h-3.5" />
                                </button>
                              </label>
                              <span className={`text-[10px] ${seoTitle.length > 60 ? 'text-amber-400' : 'text-slate-500'}`}>
                                {seoTitle.length}/60 অক্ষর
                              </span>
                            </div>
                            <input
                              type="text"
                              placeholder={postTitle || "যেমন: T500 Smart Watch - 40% Off in Bangladesh"}
                              value={seoTitle}
                              onChange={(e) => setSeoTitle(e.target.value)}
                              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 text-xs focus:ring-2 focus:ring-indigo-500"
                            />
                            <p className="text-[11px] text-slate-500 mt-1">
                              {tGuide(
                                'ফাঁকা রাখলে স্বয়ংক্রিয়ভাবে মূল পোস্টের টাইটেলটি ব্যবহৃত হবে।',
                                'Leave blank to automatically use the main post title.',
                              )}
                            </p>
                          </div>

                          {/* 2. Meta Description */}
                          <div>
                            <div className="flex items-center justify-between mb-1.5">
                              <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                                <span>গুগল মেটা ডেসক্রিপশন (Meta Description)</span>
                                <button
                                  type="button"
                                  onClick={() => setActiveGuideModal(guideDictionary.seoDescription)}
                                  className="text-indigo-400 hover:text-indigo-300 p-0.5 rounded hover:bg-slate-800 cursor-pointer"
                                  title="কীভাবে লিখবেন তা দেখুন"
                                >
                                  <HelpCircle className="w-3.5 h-3.5" />
                                </button>
                              </label>
                              <span className={`text-[10px] ${seoDescription.length > 160 ? 'text-amber-400' : 'text-slate-500'}`}>
                                {seoDescription.length}/160 অক্ষর
                              </span>
                            </div>
                            <textarea
                              rows={3}
                              placeholder="যেমন: অরিজিনাল T500 স্মার্ট ওয়াচ পান মাত্র ৯৯০ টাকায়। ৭ দিনের রিপ্লেসমেন্ট ওয়ারেন্টি ও সারাদেশে ক্যাশ অন ডেলিভারি সুবিধা..."
                              value={seoDescription}
                              onChange={(e) => setSeoDescription(e.target.value)}
                              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 text-xs focus:ring-2 focus:ring-indigo-500"
                            />
                            <div className="flex items-center gap-1.5 mt-1.5 text-[11px] text-emerald-400/90">
                              <Sparkles className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                              <span>
                                {tGuide(
                                  'খালি রাখলে কন্টেন্টের প্রথম ১০০ অক্ষর স্বয়ংক্রিয়ভাবে ডেসক্রিপশন হিসেবে যুক্ত হবে।',
                                  'Leave blank to automatically use the first 100 characters of the content.',
                                )}
                              </span>
                            </div>
                          </div>

                          {/* 3. Keywords / Tags */}
                          <div>
                            <div className="flex items-center justify-between mb-1.5">
                              <label className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                                <span>ফোকাস কি-ওয়ার্ডস ও ট্যাগ (Keywords / Tags)</span>
                                <button
                                  type="button"
                                  onClick={() => setActiveGuideModal(guideDictionary.seoKeywords)}
                                  className="text-indigo-400 hover:text-indigo-300 p-0.5 rounded hover:bg-slate-800 cursor-pointer"
                                  title="কীভাবে লিখবেন তা দেখুন"
                                >
                                  <HelpCircle className="w-3.5 h-3.5" />
                                </button>
                              </label>
                            </div>
                            <input
                              type="text"
                              placeholder="smart watch, t500, online shopping, social agent"
                              value={seoKeywords}
                              onChange={(e) => setSeoKeywords(e.target.value)}
                              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 text-xs font-mono focus:ring-2 focus:ring-indigo-500"
                            />
                            <p className="text-[11px] text-slate-500 mt-1">
                              {tGuide(
                                'শব্দগুলোর মাঝে কমা ( , ) ব্যবহার করে কি-ওয়ার্ড লিখুন।',
                                'Separate keywords using commas ( , ).',
                              )}
                            </p>
                          </div>
                        </div>

                        {/* Right Column: Real-Time Live Google Search Simulator Preview */}
                        <div className="flex flex-col">
                          <div className="flex items-center justify-between mb-2">
                            <span className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
                              <Eye className="w-3.5 h-3.5 text-blue-400" />
                              <span>গুগল সার্চে যেমন দেখাবে (Google Search Live Preview)</span>
                            </span>
                            <span className="text-[10px] px-2 py-0.5 rounded bg-slate-800 text-slate-400 border border-slate-700">
                              Live Simulator
                            </span>
                          </div>

                          {(() => {
                            const effectiveBrandName = (siteName || siteSettings?.site_name || '').trim() || 'My Site';
                            const brandInitial = effectiveBrandName.charAt(0).toUpperCase() || 'S';

                            const previewBaseUrl = (() => {
                              const customRaw = String((siteSettings as any)?.custom_domain || siteSettings?.domain || '').toLowerCase().trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
                              if (customRaw) return `https://${customRaw}`;
                              if (siteSettings?.subdomain?.trim()) {
                                const s = siteSettings.subdomain.toLowerCase().trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
                                return `https://${s.includes('.') ? s : `${s}.socialagent.site`}`;
                              }
                              if (siteName?.trim()) {
                                const slug = siteName.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
                                return `https://${slug || 'site'}.socialagent.site`;
                              }
                              if (siteSettings?.site_name?.trim()) {
                                const slug = siteSettings.site_name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
                                return `https://${slug || 'site'}.socialagent.site`;
                              }
                              return 'https://mysite.socialagent.site';
                            })();

                            const effectivePostSlug = (postSlug || '').trim() || (postTitle ? postTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') : 'your-post-slug');

                            return (
                              <div className="p-4 rounded-xl bg-white text-slate-900 border border-slate-200 shadow-md flex-1 flex flex-col justify-center font-sans">
                                {/* Favicon + Breadcrumb URL */}
                                <div className="flex items-center gap-2 mb-1.5">
                                  <div className="w-6 h-6 rounded-full bg-slate-100 border border-slate-300 flex items-center justify-center overflow-hidden shrink-0">
                                    {siteLogo ? (
                                      <img src={siteLogo} alt="" className="w-full h-full object-cover" />
                                    ) : (
                                      <span className="text-[11px] font-bold text-indigo-600">{brandInitial}</span>
                                    )}
                                  </div>
                                  <div className="overflow-hidden text-[12px] leading-tight text-slate-700">
                                    <div className="font-medium text-slate-900 truncate">{effectiveBrandName}</div>
                                    <div className="text-[11px] text-slate-500 truncate flex items-center gap-1 font-mono">
                                      <span>{previewBaseUrl}</span>
                                      <span>›</span>
                                      <span>post</span>
                                      <span>›</span>
                                      <span>{effectivePostSlug}</span>
                                    </div>
                                  </div>
                                </div>

                                {/* Title */}
                                <h4 className="text-base sm:text-lg font-medium text-[#1a0dab] hover:underline cursor-pointer line-clamp-1 leading-snug">
                                  {seoTitle.trim() || postTitle.trim() || "পোস্টের আকর্ষণীয় শিরোনাম এখানে দেখতে পাবেন"}
                                </h4>

                                {/* Snippet / Description */}
                                <p className="text-xs text-[#4d5156] mt-1 line-clamp-2 leading-relaxed">
                                  {seoDescription.trim() || extractSnippet(postContent) || "এখানে আপনার পোস্ট বা প্রোডাক্টের সংক্ষিপ্ত বিবরণ দেখা যাবে, যা পড়ে গুগলের কাস্টমাররা লিংকে ক্লিক করবে..."}
                                </p>

                                {/* Simulated Rich Snippet for Product */}
                                {productType && productType !== 'just_form' && (
                                  <div className="mt-2 pt-2 border-t border-slate-100 flex items-center gap-3 text-[11px] text-emerald-700 font-medium">
                                    <span>✓ ইন স্টক (In stock)</span>
                                    <span>•</span>
                                    <span>দ্রুত হোম ডেলিভারি</span>
                                  </div>
                                )}
                              </div>
                            );
                          })()}

                          <p className="text-[11px] text-slate-400 mt-2 text-center">
                            💡 এটি ড্যাশবোর্ডের লাইভ প্রিভিউ। পোস্ট পাবলিশ হলে গুগলের সার্চ রেজাল্টেও মানুষ ঠিক এভাবেই দেখতে পাবে।
                          </p>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* 3-Mode Content Creator */}
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <label className="text-xs font-bold text-slate-200 block mb-2">
                    Creation Mode
                  </label>
                  <div
                    role="tablist"
                    aria-label="Post and page creation modes"
                    className="inline-flex rounded-xl border border-slate-700 bg-slate-900 p-1 gap-1"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={editorMode === 'manual'}
                      onClick={() => switchEditorMode('manual')}
                      className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                        editorMode === 'manual'
                          ? 'bg-indigo-600 text-white shadow-sm'
                          : 'text-slate-300 hover:text-white hover:bg-slate-800'
                      }`}
                    >
                      <FileText className="w-3.5 h-3.5" />
                      <span>Manual (Visual Editor)</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={editorMode === 'ai'}
                      onClick={() => switchEditorMode('ai')}
                      className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                        editorMode === 'ai'
                          ? 'bg-emerald-600 text-white shadow-sm'
                          : 'text-slate-300 hover:text-white hover:bg-slate-800'
                      }`}
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>Post by AI</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={editorMode === 'code'}
                      onClick={() => switchEditorMode('code')}
                      className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                        editorMode === 'code'
                          ? 'bg-cyan-600 text-white shadow-sm'
                          : 'text-slate-300 hover:text-white hover:bg-slate-800'
                      }`}
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="16 18 22 12 16 6"></polyline><polyline points="8 6 2 12 8 18"></polyline></svg>
                      <span>Custom Code (HTML)</span>
                    </button>
                  </div>
                </div>
                {/* Mode tabs only — Media Upload & Link Helper now lives cleanly inside each mode */}
              </div>

              {(() => {
                const insertMediaSnippet = (snippet: string, notice: string) => {
                  if (editorMode === 'code') {
                    const textarea = document.getElementById('code-editor-textarea') as HTMLTextAreaElement | null;
                    if (textarea) {
                      const start = textarea.selectionStart ?? postContent.length;
                      const end = textarea.selectionEnd ?? postContent.length;
                      const next = postContent.substring(0, start) + snippet + postContent.substring(end);
                      setPostContent(next);
                      window.setTimeout(() => {
                        textarea.selectionStart = textarea.selectionEnd = start + snippet.length;
                        textarea.focus();
                      }, 0);
                    } else {
                      setPostContent((prev) => prev + snippet);
                    }
                  } else {
                    const cleanSnippet = snippet.trim();
                    setPostContent((prev) => {
                      const base = prev.trimEnd();
                      return base ? `${base}\n\n${cleanSnippet}\n\n` : `${cleanSnippet}\n\n`;
                    });
                  }
                  showNotice(notice);
                };

                const unifiedMediaHelper = (accent: 'indigo' | 'emerald' | 'cyan') => (
                  <MediaHelper
                    mode={editorMode}
                    accent={accent}
                    site={designerSiteRef}
                    siteKind={designerSiteKind}
                    disableExternalEffects={disableExternalEffects}
                    thumbnail={postThumbnail}
                    onThumbnailChange={setPostThumbnail}
                    insideImages={insideImages}
                    onInsideImagesChange={setInsideImages}
                    videoUrl={postVideoUrl}
                    onVideoUrlChange={setPostVideoUrl}
                    videoThumbnail={postVideoThumbnail}
                    onVideoThumbnailChange={setPostVideoThumbnail}
                    videoRadius={postVideoRadius}
                    onVideoRadiusChange={setPostVideoRadius}
                    shape={designerShape}
                    onShapeChange={setDesignerShape}
                    onInsertHtml={insertMediaSnippet}
                    cardAspect={cardAspect}
                    onUseAutoFit={() => {
                      setCardAspect('auto');
                      setCardFit('contain');
                      showNotice('Card Aspect Ratio switched to Auto / Fit to avoid side-clipping.');
                    }}
                    onCroppedInsideImage={(oldUrl, newUrl) => {
                      const safeNew = safeHttpsUrl(newUrl);
                      if (!safeNew) return;
                      if (editorMode === 'ai') {
                        showNotice('Cropped PNG saved. Copy its URL from Inside Image.');
                        return;
                      }
                      setPostContent((prev) => {
                        if (oldUrl && prev.includes(oldUrl)) {
                          return prev.split(oldUrl).join(safeNew);
                        }
                        const snippet = `<img src="${safeNew}" alt="Cropped image" style="width:100%;max-width:100%;height:auto;border-radius:12px;display:block;margin:12px auto;" />`;
                        const base = prev.trimEnd();
                        return base ? `${base}\n\n${snippet}\n\n` : `${snippet}\n\n`;
                      });
                      showNotice('Cropped transparent PNG inserted into Visual Editor & Preview.');
                    }}
                    onNotice={showNotice}
                  />
                );

                return (
                  <>
                    {/* MODE 1: MANUAL (CLEAN WYSIWYG + TOP FORMATTING BAR + LIVE OUTPUT PREVIEW) */}
                    {editorMode === 'manual' && (
                      <div className="space-y-4">
                        {unifiedMediaHelper('indigo')}
                        <div className="bg-slate-100 rounded-xl overflow-hidden border border-slate-800 text-slate-900 shadow-xl">
                          {/* Compact Top Formatting Bar: Alignment, Text Color, Text Animation, Card Animation, Buy/Enroll Button, Video/Details */}
                          <div className="bg-slate-200 border-b border-slate-300 px-3.5 py-2 text-xs font-bold text-slate-700 flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[11px] font-bold uppercase tracking-wide text-slate-600">Visual Editor</span>
                            <div className="flex flex-wrap items-center gap-2">
                              <div className="inline-flex items-center rounded-md border border-slate-300 bg-white overflow-hidden" role="group" aria-label="Text alignment">
                                <button
                                  type="button"
                                  onClick={() => document.execCommand('justifyLeft', false)}
                                  title="Align Left"
                                  className="px-1.5 py-1 hover:bg-slate-100 text-slate-700 cursor-pointer"
                                >
                                  <AlignLeft className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => document.execCommand('justifyCenter', false)}
                                  title="Align Center"
                                  className="px-1.5 py-1 hover:bg-slate-100 text-slate-700 border-x border-slate-300 cursor-pointer"
                                >
                                  <AlignCenter className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => document.execCommand('justifyRight', false)}
                                  title="Align Right"
                                  className="px-1.5 py-1 hover:bg-slate-100 text-slate-700 cursor-pointer"
                                >
                                  <AlignRight className="w-3.5 h-3.5" />
                                </button>
                              </div>
                              <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-700" title="Apply text color to selected text">
                                <span>Text Color</span>
                                <input
                                  type="color"
                                  onChange={(e) => document.execCommand('foreColor', false, e.target.value)}
                                  className="w-6 h-6 p-0 border border-slate-300 rounded cursor-pointer bg-white"
                                />
                              </label>
                              <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-700">
                                <span>Give Animation</span>
                                <select
                                  value={textAnimChoice}
                                  onChange={(e) => setTextAnimChoice(e.target.value as TextAnimationId)}
                                  className="text-[11px] border border-slate-300 rounded-md px-1.5 py-1 bg-white text-slate-800"
                                >
                                  {TEXT_ANIMATION_OPTIONS.map((opt) => (
                                    <option key={opt.id} value={opt.id}>{opt.label}</option>
                                  ))}
                                </select>
                              </label>
                              <button
                                type="button"
                                onClick={() => {
                                  const opt = TEXT_ANIMATION_OPTIONS.find((item) => item.id === textAnimChoice);
                                  if (!opt || !opt.className) {
                                    showNotice('Choose an animation style first.');
                                    return;
                                  }
                                  const selected = typeof window !== 'undefined' ? String(window.getSelection?.() || '').trim() : '';
                                  const text = selected || 'Animated highlight text';
                                  insertMediaSnippet(`<span class="${opt.className}">${text.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</span>`, `${opt.label} animation applied.`);
                                }}
                                className="px-2.5 py-1 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold cursor-pointer"
                              >
                                Apply
                              </button>
                              <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-700" title="How the post card appears/hovers on the home grid">
                                <span>Card Anim</span>
                                <select
                                  value={cardAnimation}
                                  onChange={(e) => setCardAnimation(normalizeCardAnimation(e.target.value))}
                                  className="text-[11px] border border-slate-300 rounded-md px-1.5 py-1 bg-white text-slate-800"
                                >
                                  {CARD_ANIMATION_OPTIONS.map((opt) => (
                                    <option key={opt.id} value={opt.id}>{opt.label}</option>
                                  ))}
                                </select>
                              </label>
                              <button
                                type="button"
                                onClick={() => {
                                  setBuyBtnLabel((prev) => prev || (courseId.trim() || designerSiteKind === 'edtech' ? 'Enroll Now' : 'Buy Now'));
                                  setShowBuyBtnBuilder((v) => !v);
                                  setShowVideoDetailsBuilder(false);
                                }}
                                className="px-2.5 py-1 rounded-md bg-emerald-700 hover:bg-emerald-600 text-white text-[11px] font-semibold cursor-pointer flex items-center gap-1"
                              >
                                <ShoppingCart className="w-3 h-3" />
                                <span>+ Buy / Enroll</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setVdVideoUrl((prev) => prev || postVideoUrl || '');
                                  setShowVideoDetailsBuilder((v) => !v);
                                  setShowBuyBtnBuilder(false);
                                }}
                                className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-white text-[11px] font-semibold cursor-pointer flex items-center gap-1"
                              >
                                <Video className="w-3 h-3" />
                                <span>+ Video / Details</span>
                              </button>
                            </div>
                          </div>
                          {showBuyBtnBuilder && (
                            <div className="bg-slate-900 border-b border-slate-700 p-3.5 text-slate-100 space-y-2.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-bold text-emerald-300">Insert Buy Now / Enroll Now Button</span>
                                <button
                                  type="button"
                                  onClick={() => setShowBuyBtnBuilder(false)}
                                  className="text-slate-400 hover:text-white cursor-pointer"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                              <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-2.5 items-center text-[11px]">
                                <input
                                  type="text"
                                  maxLength={60}
                                  value={buyBtnLabel}
                                  onChange={(e) => setBuyBtnLabel(e.target.value)}
                                  placeholder="Button text (e.g. Enroll Now)"
                                  className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-100 lg:col-span-2"
                                />
                                <label className="inline-flex items-center gap-1.5 text-slate-300">
                                  <span>Color</span>
                                  <input
                                    type="color"
                                    value={buyBtnColor}
                                    onChange={(e) => setBuyBtnColor(e.target.value)}
                                    className="w-6 h-6 p-0 rounded border border-slate-700 bg-slate-950 cursor-pointer"
                                  />
                                </label>
                                <select
                                  value={buyBtnSize}
                                  onChange={(e) => setBuyBtnSize(e.target.value as 'sm' | 'md' | 'lg')}
                                  className="px-2 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-100"
                                >
                                  <option value="sm">Size: Small</option>
                                  <option value="md">Size: Medium</option>
                                  <option value="lg">Size: Large</option>
                                </select>
                                <select
                                  value={buyBtnAnim}
                                  onChange={(e) => setBuyBtnAnim(normalizeButtonAnimation(e.target.value))}
                                  className="px-2 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-100"
                                >
                                  {BUTTON_ANIMATION_OPTIONS.map((opt) => (
                                    <option key={opt.id} value={opt.id}>Anim: {opt.label}</option>
                                  ))}
                                </select>
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                                <div className="flex items-center gap-2 text-slate-300">
                                  <span>Align:</span>
                                  {(['left', 'center', 'right'] as const).map((al) => (
                                    <button
                                      key={al}
                                      type="button"
                                      onClick={() => setBuyBtnAlign(al)}
                                      className={`px-2 py-0.5 rounded border text-[10px] font-bold capitalize cursor-pointer ${
                                        buyBtnAlign === al
                                          ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-200'
                                          : 'bg-slate-800 border-slate-700 text-slate-300'
                                      }`}
                                    >
                                      {al}
                                    </button>
                                  ))}
                                </div>
                                <span className="text-[10px] text-slate-400">
                                  {courseId.trim()
                                    ? `Links to /account/course/${courseId.trim()} (login-gated)`
                                    : safeHttpsUrl(editingPost?.pay_url)
                                      ? 'Wired to this post’s real Payment Link'
                                      : 'Auto-links to this post’s checkout / Payment Link when published'}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const catSlug = categories.find((c) => c.id === postCategory)?.slug || 'general';
                                    const realHref = courseId.trim()
                                      ? `/account/course/${encodeURIComponent(courseId.trim())}`
                                      : safeHttpsUrl(editingPost?.pay_url)
                                        || (postSlug.trim() ? `/category/${encodeURIComponent(catSlug)}/${encodeURIComponent(postSlug.trim())}#sa-vx-form` : '#sa-vx-form');
                                    const btnHtml = buildBuyButtonBlockHtml({
                                      label: buyBtnLabel.trim() || (courseId.trim() || designerSiteKind === 'edtech' ? 'Enroll Now' : 'Buy Now'),
                                      href: realHref,
                                      color: buyBtnColor,
                                      size: buyBtnSize,
                                      animation: buyBtnAnim,
                                      align: buyBtnAlign,
                                    });
                                    insertMediaSnippet(btnHtml, 'Buy / Enroll button inserted.');
                                    setShowBuyBtnBuilder(false);
                                  }}
                                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold cursor-pointer"
                                >
                                  Insert Button
                                </button>
                              </div>
                            </div>
                          )}
                          {showVideoDetailsBuilder && (
                            <div className="bg-slate-900 border-b border-slate-700 p-3.5 text-slate-100 space-y-2.5">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-xs font-bold text-cyan-300">Insert Video / Details Block</span>
                                <div className="flex items-center gap-3">
                                  <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-200 cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={vdAsButton}
                                      onChange={(e) => setVdAsButton(e.target.checked)}
                                      className="accent-emerald-500"
                                    />
                                    <span>Display as Button</span>
                                  </label>
                                  <button
                                    type="button"
                                    onClick={() => setShowVideoDetailsBuilder(false)}
                                    className="text-slate-400 hover:text-white cursor-pointer"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                              <div className="grid sm:grid-cols-2 gap-2.5">
                                <input
                                  type="text"
                                  value={vdLabel}
                                  onChange={(e) => setVdLabel(e.target.value)}
                                  placeholder={vdAsButton ? 'Button text (e.g. Watch Demo)' : 'Title (e.g. Watch Video & Details)'}
                                  className="px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-100"
                                />
                                <input
                                  type="url"
                                  value={vdVideoUrl}
                                  onChange={(e) => setVdVideoUrl(e.target.value)}
                                  placeholder="Video URL (uploaded MP4/WebM or YouTube/Vimeo)"
                                  className="px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-100"
                                />
                              </div>
                              {vdAsButton ? (
                                <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-300">
                                  <label className="inline-flex items-center gap-1.5">
                                    <span>Button Color</span>
                                    <input
                                      type="color"
                                      value={vdBtnColor}
                                      onChange={(e) => setVdBtnColor(e.target.value)}
                                      className="w-6 h-6 p-0 rounded border border-slate-700 bg-slate-950 cursor-pointer"
                                    />
                                  </label>
                                  <label className="inline-flex items-center gap-1.5">
                                    <span>Button Size</span>
                                    <select
                                      value={vdBtnSize}
                                      onChange={(e) => setVdBtnSize(e.target.value as 'sm' | 'md' | 'lg')}
                                      className="px-2 py-1 rounded bg-slate-950 border border-slate-700 text-slate-100"
                                    >
                                      <option value="sm">Small (sm)</option>
                                      <option value="md">Medium (md)</option>
                                      <option value="lg">Large (lg)</option>
                                    </select>
                                  </label>
                                  <label className="inline-flex items-center gap-1.5">
                                    <span>Button Animation</span>
                                    <select
                                      value={vdBtnAnim}
                                      onChange={(e) => setVdBtnAnim(normalizeButtonAnimation(e.target.value))}
                                      className="px-2 py-1 rounded bg-slate-950 border border-slate-700 text-slate-100"
                                    >
                                      {BUTTON_ANIMATION_OPTIONS.map((opt) => (
                                        <option key={opt.id} value={opt.id}>{opt.label}</option>
                                      ))}
                                    </select>
                                  </label>
                                </div>
                              ) : (
                                <textarea
                                  rows={2}
                                  value={vdDetails}
                                  onChange={(e) => setVdDetails(e.target.value)}
                                  placeholder="Optional short description or details revealed when clicked..."
                                  className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-100"
                                />
                              )}
                              <div className="flex justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => setShowVideoDetailsBuilder(false)}
                                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold cursor-pointer"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const targetVid = vdVideoUrl || postVideoUrl;
                                    if (vdAsButton) {
                                      const btnHtml = buildVideoButtonBlockHtml({
                                        label: vdLabel || 'Watch Video',
                                        color: vdBtnColor,
                                        size: vdBtnSize,
                                        animation: vdBtnAnim,
                                        videoUrl: targetVid,
                                        posterUrl: safeHttpsUrl(postVideoThumbnail) || safeHttpsUrl(postThumbnail),
                                        radius: postVideoRadius,
                                      });
                                      if (!btnHtml) {
                                        showNotice('Add a valid https:// video URL first.');
                                        return;
                                      }
                                      insertMediaSnippet(`\n${btnHtml}\n`, 'Video button inserted.');
                                    } else {
                                      const block = buildVideoDetailsBlockHtml({
                                        label: vdLabel,
                                        details: vdDetails,
                                        videoUrl: targetVid,
                                        posterUrl: safeHttpsUrl(postVideoThumbnail) || safeHttpsUrl(postThumbnail),
                                        radius: postVideoRadius,
                                      });
                                      insertMediaSnippet(`\n${block}\n`, 'Video / Details button block inserted.');
                                    }
                                    setShowVideoDetailsBuilder(false);
                                  }}
                                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold cursor-pointer"
                                >
                                  {vdAsButton ? 'Insert Video Button' : 'Insert Block'}
                                </button>
                              </div>
                            </div>
                          )}
                          {(() => {
                            const rawBlocksForHide = postContent
                              .split(/\n{2,}|(?=<(?:img|video|details|div\s+class="sa-(?:video-embed|buy-btn-wrap)")[^>]*>)/i)
                              .map((s) => s.trim())
                              .filter(Boolean);
                            const hideSelectors = rawBlocksForHide
                              .map((blk, bi) => {
                                if (!hiddenEditorBlocks[bi] || !/<img\b/i.test(blk)) return '';
                                const srcMatch = /<img[^>]+src=["']([^"']+)["']/i.exec(blk);
                                const safeSrc = srcMatch ? safeHttpsUrl(srcMatch[1]) : '';
                                if (!safeSrc) return '';
                                const escaped = safeSrc.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
                                return `.sa-editor-wrap img[src="${escaped}"]{display:none!important;}`;
                              })
                              .filter(Boolean)
                              .join('');
                            return hideSelectors ? <style>{hideSelectors}</style> : null;
                          })()}
                          <div className="sa-editor-wrap">
                          <Editor
                            value={postContent}
                            onChange={(e) => setPostContent(e.target.value)}
                            className="w-full p-5 font-sans text-sm leading-relaxed focus:outline-none min-h-[300px] [&_img]:max-w-full [&_img]:h-auto [&_img]:rounded-xl [&_img]:my-2 [&_img]:block [&_video]:max-w-full [&_video]:rounded-xl"
                            style={{ minHeight: '300px' }}
                          >
                            <Toolbar>
                              <BtnBold />
                              <BtnItalic />
                              <BtnUnderline />
                              <BtnStrikeThrough />
                              <Separator />
                              <select
                                onChange={(e) => document.execCommand('fontSize', false, e.target.value)}
                                className="text-xs border border-slate-300 rounded px-1 bg-white text-slate-700 h-6"
                                title="Text Size"
                              >
                                <option value="">Size</option>
                                <option value="2">Small</option>
                                <option value="3">Normal</option>
                                <option value="4">Medium</option>
                                <option value="5">Large</option>
                                <option value="6">X-Large</option>
                                <option value="7">Huge</option>
                              </select>
                              <Separator />
                              <BtnNumberedList />
                              <BtnBulletList />
                              <BtnLink />
                              <BtnClearFormatting />
                              <BtnStyles />
                            </Toolbar>
                          </Editor>
                          </div>
                        </div>

                        {/* Reorderable Content Blocks (Size/Zoom 20–100%, Hide in Editor, Text Font Size/Offset/Color, Align, Move Up/Down, Drag-and-Drop, Animate) */}
                        {(() => {
                          const rawBlocks = postContent
                            .split(/\n{2,}|(?=<(?:img|video|details|div\s+class="sa-(?:video-embed|buy-btn-wrap)")[^>]*>)/i)
                            .map((s) => s.trim())
                            .filter(Boolean);
                          if (rawBlocks.length === 0) return null;
                          const commitReorder = (nextBlocks: string[]) => {
                            setPostContent(nextBlocks.join('\n\n'));
                          };
                          const moveBlock = (from: number, to: number) => {
                            if (to < 0 || to >= rawBlocks.length || from === to) return;
                            const next = [...rawBlocks];
                            const [item] = next.splice(from, 1);
                            next.splice(to, 0, item);
                            commitReorder(next);
                            setHiddenEditorBlocks((prev) => {
                              const updated: Record<number, boolean> = {};
                              const keys = rawBlocks.map((_, i) => Boolean(prev[i]));
                              const [moved] = keys.splice(from, 1);
                              keys.splice(to, 0, moved);
                              keys.forEach((v, i) => { if (v) updated[i] = true; });
                              return updated;
                            });
                          };
                          const unwrapAnim = (html: string): { animClass: string; inner: string } => {
                            const m = /^<(?:div|span)\s+class="(sa-anim-[a-z-]+)">([\s\S]*)<\/(?:div|span)>$/i.exec(html.trim());
                            return m ? { animClass: m[1], inner: m[2] } : { animClass: '', inner: html };
                          };
                          const applyAnimToBlock = (idx: number) => {
                            const opt = TEXT_ANIMATION_OPTIONS.find((item) => item.id === textAnimChoice);
                            const next = [...rawBlocks];
                            const { inner } = unwrapAnim(next[idx]);
                            next[idx] = opt && opt.className
                              ? `<div class="${opt.className}">${inner}</div>`
                              : inner;
                            commitReorder(next);
                            showNotice(opt && opt.className ? `Applied ${opt.label} to block ${idx + 1}.` : `Cleared animation on block ${idx + 1}.`);
                          };
                          const updateImageBlockStyle = (idx: number, opts: { widthPct?: number; align?: 'left' | 'center' | 'right' }) => {
                            const next = [...rawBlocks];
                            const blk = next[idx];
                            const styleMatch = /style=["']([^"']*)["']/i.exec(blk);
                            const existingStyle = styleMatch ? styleMatch[1] : '';
                            const curWidthMatch = /(?:^|;)\s*width\s*:\s*(\d+)%/i.exec(existingStyle);
                            const widthPct = Math.max(20, Math.min(100, Math.round(opts.widthPct ?? (curWidthMatch ? Number(curWidthMatch[1]) : 100))));
                            const curMargin = /(?:^|;)\s*margin\s*:\s*([^;]+)/i.exec(existingStyle)?.[1]?.trim() || '12px auto';
                            const detectedAlign: 'left' | 'center' | 'right' = curMargin.includes('auto 12px 0') || curMargin === '12px auto 12px 0'
                              ? 'left'
                              : curMargin.includes('0 12px auto') || curMargin === '12px 0 12px auto'
                                ? 'right'
                                : 'center';
                            const align = opts.align ?? detectedAlign;
                            const marginRule = align === 'left' ? '12px auto 12px 0' : align === 'right' ? '12px 0 12px auto' : '12px auto';
                            const newStyle = `width:${widthPct}%;max-width:100%;height:auto;border-radius:12px;display:block;margin:${marginRule};`;
                            next[idx] = styleMatch
                              ? blk.replace(/style=["'][^"']*["']/i, `style="${newStyle}"`)
                              : blk.replace(/<img\b/i, `<img style="${newStyle}"`);
                            commitReorder(next);
                          };
                          const parseTextBlockStyle = (blk: string) => {
                            const outerAnim = unwrapAnim(blk);
                            const target = outerAnim.inner;
                            const wrapMatch = /^<div\s+data-sa-tb="1"\s+style="([^"]*)">([\s\S]*)<\/div>$/i.exec(target.trim());
                            const legacyAlignMatch = !wrapMatch ? /^<div\s+style="text-align:(left|center|right);">([\s\S]*)<\/div>$/i.exec(target.trim()) : null;
                            const styleStr = wrapMatch ? wrapMatch[1] : '';
                            const rawInner = wrapMatch ? wrapMatch[2] : (legacyAlignMatch ? legacyAlignMatch[2] : target);
                            const innerAnim = unwrapAnim(rawInner);
                            const animClass = outerAnim.animClass || innerAnim.animClass;
                            const inner = innerAnim.inner;
                            const alignMatch = /text-align\s*:\s*(left|center|right)/i.exec(styleStr);
                            const align: 'left' | 'center' | 'right' = alignMatch
                              ? (alignMatch[1].toLowerCase() as 'left' | 'center' | 'right')
                              : (legacyAlignMatch ? (legacyAlignMatch[1].toLowerCase() as 'left' | 'center' | 'right') : 'left');
                            const sizeMatch = /font-size\s*:\s*(\d+(?:\.\d+)?)px/i.exec(styleStr);
                            const fontSize = sizeMatch ? Math.max(12, Math.min(64, Math.round(Number(sizeMatch[1])))) : 16;
                            const offsetMatch = /padding-(?:left|right)\s*:\s*(\d+)%/i.exec(styleStr);
                            const offsetPct = offsetMatch ? Math.max(0, Math.min(60, Number(offsetMatch[1]))) : 0;
                            const colorMatch = /(?:^|;)\s*color\s*:\s*(#[0-9a-fA-F]{3,6})/i.exec(styleStr);
                            const color = colorMatch ? colorMatch[1] : '';
                            return { inner, animClass, align, fontSize, offsetPct, color, hasCustomSize: Boolean(sizeMatch) };
                          };
                          const stripOverridingFontSizes = (html: string) =>
                            html
                              .replace(/\s+size=["'][1-7]["']/gi, '')
                              .replace(/\b(font-size|line-height)\s*:\s*[^;"']+;?/gi, '')
                              .replace(/\s+style=["']\s*["']/gi, '');
                          const updateTextBlockStyle = (
                            idx: number,
                            patch: { align?: 'left' | 'center' | 'right'; fontSize?: number; offsetPct?: number; color?: string },
                          ) => {
                            const next = [...rawBlocks];
                            const cur = parseTextBlockStyle(next[idx]);
                            const align = patch.align ?? cur.align;
                            const fontSize = patch.fontSize !== undefined ? Math.max(12, Math.min(64, Math.round(patch.fontSize))) : (cur.hasCustomSize ? cur.fontSize : 0);
                            const offsetPct = patch.offsetPct !== undefined ? Math.max(0, Math.min(60, Math.round(patch.offsetPct))) : cur.offsetPct;
                            const color = patch.color !== undefined ? patch.color : cur.color;
                            const rules: string[] = [`text-align:${align}`];
                            if (fontSize > 0) rules.push(`font-size:${fontSize}px;line-height:1.35`);
                            if (offsetPct > 0) rules.push(align === 'right' ? `padding-right:${offsetPct}%` : `padding-left:${offsetPct}%`);
                            if (color && /^#[0-9a-fA-F]{3,6}$/.test(color)) rules.push(`color:${color}`);
                            const cleanedInner = patch.fontSize !== undefined ? stripOverridingFontSizes(cur.inner) : cur.inner;
                            const wrappedTb = `<div data-sa-tb="1" style="${rules.join(';')};">${cleanedInner}</div>`;
                            next[idx] = cur.animClass ? `<div class="${cur.animClass}">${wrappedTb}</div>` : wrappedTb;
                            commitReorder(next);
                          };
                          return (
                            <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-3 space-y-2">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-[11px] font-bold text-slate-200">Blocks: Size, Position, Hide &amp; Order ({rawBlocks.length})</span>
                                <span className="text-[10px] text-slate-400">Drag or ↑/↓ · Image controls on header bar · Text size 12px–64px</span>
                              </div>
                              <div className="space-y-1.5 max-h-96 overflow-y-auto pr-1">
                                {rawBlocks.map((blk, bi) => {
                                  const isImg = /<img\b/i.test(blk);
                                  const isBuyBtn = /sa-buy-btn-wrap/i.test(blk);
                                  const isVid = /<(?:video|iframe)\b/i.test(blk) || /sa-video-btn-details/i.test(blk);
                                  const isHiddenInEditor = Boolean(hiddenEditorBlocks[bi]);
                                  const plain = blk.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
                                  const label = isBuyBtn ? (plain || 'Buy / Enroll button') : isVid ? 'Video block' : isImg ? 'Image block' : (plain.slice(0, 60) || 'Text block');
                                  const imgStyleStr = isImg ? (/style=["']([^"']*)["']/i.exec(blk)?.[1] || '') : '';
                                  const imgWidthMatch = isImg ? /(?:^|;)\s*width\s*:\s*(\d+)%/i.exec(imgStyleStr) : null;
                                  const imgWidthPct = imgWidthMatch ? Math.max(20, Math.min(100, Number(imgWidthMatch[1]))) : 100;
                                  const imgAlign: 'left' | 'center' | 'right' = imgStyleStr.includes('12px auto 12px 0') || imgStyleStr.includes('auto 12px 0')
                                    ? 'left'
                                    : imgStyleStr.includes('12px 0 12px auto') || imgStyleStr.includes('0 12px auto')
                                      ? 'right'
                                      : 'center';
                                  const tbStyle = !isImg && !isVid && !isBuyBtn ? parseTextBlockStyle(blk) : null;

                                  if (isImg) {
                                    const srcMatch = /<img[^>]+src=["']([^"']+)["']/i.exec(blk);
                                    const safeThumbSrc = srcMatch ? safeHttpsUrl(srcMatch[1]) : '';
                                    return (
                                      <div
                                        key={bi}
                                        draggable
                                        onDragStart={() => setDragBlockIdx(bi)}
                                        onDragOver={(ev) => ev.preventDefault()}
                                        onDrop={() => {
                                          if (dragBlockIdx !== null) moveBlock(dragBlockIdx, bi);
                                          setDragBlockIdx(null);
                                        }}
                                        onDragEnd={() => setDragBlockIdx(null)}
                                        className={`rounded-lg border overflow-hidden cursor-grab active:cursor-grabbing ${
                                          dragBlockIdx === bi ? 'border-indigo-500 bg-indigo-500/15' : 'border-emerald-500/30 bg-slate-950/90'
                                        }`}
                                      >
                                        {/* Unmistakable Image Header Bar */}
                                        <div className="flex flex-wrap items-center justify-between gap-1.5 px-2.5 py-1.5 bg-slate-900 border-b border-slate-800">
                                          <div className="flex items-center gap-1.5 min-w-0">
                                            <span className="font-mono text-[10px] text-slate-500">{bi + 1}.</span>
                                            <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-emerald-500/15 text-emerald-300 shrink-0">Image</span>
                                            <span className="text-[10px] font-mono text-emerald-300">{imgWidthPct}%</span>
                                            {isHiddenInEditor && <span className="text-[10px] text-slate-400 italic">(hidden in editor)</span>}
                                          </div>
                                          <div className="flex flex-wrap items-center gap-1 shrink-0">
                                            <button type="button" disabled={bi === 0} onClick={() => moveBlock(bi, bi - 1)} className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-white text-[10px] font-bold cursor-pointer disabled:opacity-35" aria-label="Move image up" title="Move Up">↑</button>
                                            <button type="button" disabled={bi === rawBlocks.length - 1} onClick={() => moveBlock(bi, bi + 1)} className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-white text-[10px] font-bold cursor-pointer disabled:opacity-35" aria-label="Move image down" title="Move Down">↓</button>
                                            <button type="button" onClick={() => updateImageBlockStyle(bi, { align: 'left' })} className={`px-1.5 py-0.5 rounded text-[10px] font-bold cursor-pointer ${imgAlign === 'left' ? 'bg-emerald-600 text-white' : 'bg-slate-800 hover:bg-slate-700 text-slate-200'}`} title="Align Left">L</button>
                                            <button type="button" onClick={() => updateImageBlockStyle(bi, { align: 'center' })} className={`px-1.5 py-0.5 rounded text-[10px] font-bold cursor-pointer ${imgAlign === 'center' ? 'bg-emerald-600 text-white' : 'bg-slate-800 hover:bg-slate-700 text-slate-200'}`} title="Align Center">C</button>
                                            <button type="button" onClick={() => updateImageBlockStyle(bi, { align: 'right' })} className={`px-1.5 py-0.5 rounded text-[10px] font-bold cursor-pointer ${imgAlign === 'right' ? 'bg-emerald-600 text-white' : 'bg-slate-800 hover:bg-slate-700 text-slate-200'}`} title="Align Right">R</button>
                                            <button type="button" onClick={() => updateImageBlockStyle(bi, { widthPct: imgWidthPct - 5 })} className="w-5 h-5 rounded bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold leading-none cursor-pointer" aria-label="Zoom image out" title="Zoom out (-5%)">−</button>
                                            <button type="button" onClick={() => updateImageBlockStyle(bi, { widthPct: imgWidthPct + 5 })} className="w-5 h-5 rounded bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold leading-none cursor-pointer" aria-label="Zoom image in" title="Zoom in (+5%)">+</button>
                                            <button
                                              type="button"
                                              onClick={() => setHiddenEditorBlocks((prev) => ({ ...prev, [bi]: !prev[bi] }))}
                                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold cursor-pointer ${
                                                isHiddenInEditor
                                                  ? 'bg-emerald-600/25 text-emerald-200 border border-emerald-500/40'
                                                  : 'bg-slate-800 hover:bg-slate-700 text-slate-100'
                                              }`}
                                              title="Hides image only inside editor — always visible on Live Preview & live post"
                                              aria-label={isHiddenInEditor ? 'Show in Editor' : 'Hide in Editor'}
                                            >
                                              {isHiddenInEditor ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                                              <span>{isHiddenInEditor ? 'Show' : 'Hide'}</span>
                                            </button>
                                          </div>
                                        </div>
                                        <div className="flex items-center gap-2.5 px-2.5 py-2">
                                          {!isHiddenInEditor && safeThumbSrc && (
                                            <img src={safeThumbSrc} alt="" className="w-10 h-8 rounded object-contain bg-slate-900 border border-slate-700 shrink-0" />
                                          )}
                                          <input
                                            type="range"
                                            min={20}
                                            max={100}
                                            step={5}
                                            value={imgWidthPct}
                                            onChange={(ev) => updateImageBlockStyle(bi, { widthPct: Number(ev.target.value) })}
                                            className="flex-1 max-w-[160px] accent-emerald-500 cursor-pointer"
                                            aria-label="Image width percent"
                                          />
                                          <button
                                            type="button"
                                            onClick={() => applyAnimToBlock(bi)}
                                            className="ml-auto px-1.5 py-0.5 rounded bg-indigo-600/20 hover:bg-indigo-600/35 text-indigo-300 text-[10px] font-semibold cursor-pointer shrink-0"
                                            title="Apply selected Give Animation style to this block"
                                          >
                                            Animate
                                          </button>
                                        </div>
                                      </div>
                                    );
                                  }

                                  return (
                                    <div
                                      key={bi}
                                      draggable
                                      onDragStart={() => setDragBlockIdx(bi)}
                                      onDragOver={(ev) => ev.preventDefault()}
                                      onDrop={() => {
                                        if (dragBlockIdx !== null) moveBlock(dragBlockIdx, bi);
                                        setDragBlockIdx(null);
                                      }}
                                      onDragEnd={() => setDragBlockIdx(null)}
                                      className={`flex flex-wrap items-center gap-2 px-2.5 py-1.5 rounded-lg border text-[11px] cursor-grab active:cursor-grabbing ${
                                        dragBlockIdx === bi ? 'border-indigo-500 bg-indigo-500/15' : 'border-slate-800 bg-slate-950/80'
                                      }`}
                                    >
                                      <span className="font-mono text-[10px] text-slate-500 w-5">{bi + 1}.</span>
                                      <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase shrink-0 ${
                                        isBuyBtn ? 'bg-amber-500/15 text-amber-300' : isVid ? 'bg-cyan-500/15 text-cyan-300' : 'bg-slate-800 text-slate-300'
                                      }`}>
                                        {isBuyBtn ? 'CTA' : isVid ? 'Video' : 'Text'}
                                      </span>
                                      <span className={`truncate flex-1 min-w-[90px] ${isHiddenInEditor ? 'text-slate-500 italic' : 'text-slate-200'}`}>
                                        {label}{isHiddenInEditor ? ' (hidden in editor)' : ''}
                                      </span>
                                      {tbStyle && (
                                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                                          <div className="flex items-center gap-0.5" title="Text font size (12px–64px)">
                                            <button
                                              type="button"
                                              onClick={() => updateTextBlockStyle(bi, { fontSize: tbStyle.fontSize - 2 })}
                                              className="w-5 h-5 rounded bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-bold leading-none cursor-pointer"
                                              aria-label="Decrease text size"
                                            >
                                              −
                                            </button>
                                            <input
                                              type="range"
                                              min={12}
                                              max={64}
                                              step={1}
                                              value={tbStyle.fontSize}
                                              onChange={(ev) => updateTextBlockStyle(bi, { fontSize: Number(ev.target.value) })}
                                              className="w-14 accent-indigo-500 cursor-pointer"
                                              aria-label="Text font size"
                                            />
                                            <button
                                              type="button"
                                              onClick={() => updateTextBlockStyle(bi, { fontSize: tbStyle.fontSize + 2 })}
                                              className="w-5 h-5 rounded bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-bold leading-none cursor-pointer"
                                              aria-label="Increase text size"
                                            >
                                              +
                                            </button>
                                            <span className="text-[10px] font-mono text-indigo-300 w-7 text-center">{tbStyle.fontSize}px</span>
                                          </div>
                                          <div className="flex items-center gap-1" title="Horizontal offset (0%–60%)">
                                            <span className="text-[9px] text-slate-400">Move</span>
                                            <input
                                              type="range"
                                              min={0}
                                              max={60}
                                              step={2}
                                              value={tbStyle.offsetPct}
                                              onChange={(ev) => updateTextBlockStyle(bi, { offsetPct: Number(ev.target.value) })}
                                              className="w-12 accent-cyan-500 cursor-pointer"
                                              aria-label="Horizontal offset percent"
                                            />
                                            <span className="text-[10px] font-mono text-cyan-300 w-7">{tbStyle.offsetPct}%</span>
                                          </div>
                                          <input
                                            type="color"
                                            value={tbStyle.color || '#f1f5f9'}
                                            onChange={(ev) => updateTextBlockStyle(bi, { color: ev.target.value })}
                                            className="w-5 h-5 p-0 border border-slate-700 rounded cursor-pointer bg-slate-900"
                                            title="Text color"
                                            aria-label="Text block color"
                                          />
                                          <div className="flex items-center gap-0.5">
                                            <button type="button" onClick={() => updateTextBlockStyle(bi, { align: 'left' })} className={`px-1 py-0.5 rounded text-[9px] font-bold cursor-pointer ${tbStyle.align === 'left' ? 'bg-indigo-600 text-white' : 'bg-slate-800 hover:bg-slate-700 text-slate-200'}`} title="Align Left">L</button>
                                            <button type="button" onClick={() => updateTextBlockStyle(bi, { align: 'center' })} className={`px-1 py-0.5 rounded text-[9px] font-bold cursor-pointer ${tbStyle.align === 'center' ? 'bg-indigo-600 text-white' : 'bg-slate-800 hover:bg-slate-700 text-slate-200'}`} title="Align Center">C</button>
                                            <button type="button" onClick={() => updateTextBlockStyle(bi, { align: 'right' })} className={`px-1 py-0.5 rounded text-[9px] font-bold cursor-pointer ${tbStyle.align === 'right' ? 'bg-indigo-600 text-white' : 'bg-slate-800 hover:bg-slate-700 text-slate-200'}`} title="Align Right">R</button>
                                          </div>
                                        </div>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => applyAnimToBlock(bi)}
                                        className="px-1.5 py-0.5 rounded bg-indigo-600/20 hover:bg-indigo-600/35 text-indigo-300 text-[10px] font-semibold cursor-pointer shrink-0"
                                        title="Apply selected Give Animation style to this block"
                                      >
                                        Animate
                                      </button>
                                      <button
                                        type="button"
                                        disabled={bi === 0}
                                        onClick={() => moveBlock(bi, bi - 1)}
                                        className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] font-bold cursor-pointer disabled:opacity-35"
                                        aria-label="Move block up"
                                      >
                                        ↑
                                      </button>
                                      <button
                                        type="button"
                                        disabled={bi === rawBlocks.length - 1}
                                        onClick={() => moveBlock(bi, bi + 1)}
                                        className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] font-bold cursor-pointer disabled:opacity-35"
                                        aria-label="Move block down"
                                      >
                                        ↓
                                      </button>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })()}

                        {productType !== 'digital' && (
                          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-slate-900/70 border border-slate-800 text-[11px] text-slate-300">
                            <span>
                              Selling a physical product? Upload multiple images in <strong>1. Product / Inside Images</strong> above, and add variants/sizes below.
                            </span>
                            <button
                              type="button"
                              onClick={() => setShowVariantsPanel(true)}
                              className="px-2.5 py-1 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/35 text-emerald-300 font-semibold cursor-pointer shrink-0"
                            >
                              Open Variants &amp; Sizes ({variantsList.length})
                            </button>
                          </div>
                        )}

                        {/* Live Output Preview (Card Preview + Full Post Preview) */}
                        <div className="rounded-xl border border-slate-700/80 bg-slate-950/90 p-4 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
                              <Eye className="w-3.5 h-3.5 text-emerald-400" />
                              <span>Live Output Preview</span>
                            </span>
                            <div className="flex items-center gap-2">
                              <div className="inline-flex rounded-lg border border-slate-700 bg-slate-900 p-0.5 text-[11px] font-bold">
                                <button
                                  type="button"
                                  onClick={() => setPreviewDevice('desktop')}
                                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md cursor-pointer transition-colors ${
                                    previewDevice === 'desktop' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
                                  }`}
                                >
                                  <Monitor className="w-3.5 h-3.5" />
                                  <span>Desktop</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPreviewDevice('mobile')}
                                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md cursor-pointer transition-colors ${
                                    previewDevice === 'mobile' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
                                  }`}
                                >
                                  <Smartphone className="w-3.5 h-3.5" />
                                  <span>Mobile (390px)</span>
                                </button>
                              </div>
                            </div>
                          </div>
                          <div className={previewDevice === 'mobile'
                            ? 'max-w-[390px] w-full mx-auto rounded-2xl border-2 border-slate-600 bg-slate-950 p-3 space-y-4 shadow-2xl'
                            : 'grid grid-cols-1 lg:grid-cols-12 gap-4 items-start'}
                          >
                            {/* Home Grid Card Preview — STRICTLY uses Thumbnail slot only (never Inside Images!) */}
                            <div className={previewDevice === 'mobile' ? 'space-y-1.5' : 'lg:col-span-4 space-y-1.5'}>
                              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                                Card Preview {showOnHome ? `(${cardAspect})` : '(Hidden on Home)'} {cardAnimation !== 'none' ? `· ${CARD_ANIMATION_OPTIONS.find((o) => o.id === cardAnimation)?.label}` : ''}
                              </div>
                              {!showOnHome ? (
                                <div className="rounded-xl border border-dashed border-slate-700 bg-slate-900/50 p-4 text-center text-[11px] text-slate-400">
                                  Direct Post / Category List Only — no home card shown.
                                </div>
                              ) : (
                                <div
                                  key={`card-prev-${cardAnimation}-${cardAspect}-${cardFit}`}
                                  className={`rounded-xl border border-slate-800 bg-slate-900 overflow-hidden ${cardAnimationClass(cardAnimation)}`}
                                >
                                  <div
                                    className={`${
                                      cardAspect === '1:1'
                                        ? 'aspect-square'
                                        : cardAspect === '4:5'
                                          ? 'aspect-[4/5]'
                                          : cardAspect === 'auto'
                                            ? 'aspect-auto min-h-[120px]'
                                            : 'aspect-[4/3]'
                                    } bg-slate-950 overflow-hidden flex items-center justify-center`}
                                  >
                                    {(() => {
                                      const cardImg = safeHttpsUrl(postThumbnail);
                                      const isContain = cardAspect === 'auto' || cardFit === 'contain';
                                      return cardImg ? (
                                        <img
                                          src={cardImg}
                                          alt={postTitle || 'Card cover thumbnail'}
                                          className={`sa-card-media w-full ${cardAspect === 'auto' ? 'h-auto' : 'h-full'} ${isContain ? 'object-contain' : 'object-cover'}`}
                                        />
                                      ) : (
                                        <div className="flex flex-col items-center justify-center gap-1 py-6 px-3 text-center">
                                          <ImageIcon className="w-6 h-6 text-slate-600" />
                                          <span className="text-[10px] font-medium text-slate-500">
                                            No cover thumbnail
                                          </span>
                                        </div>
                                      );
                                    })()}
                                  </div>
                                  {(() => {
                                    const actionLabel = resolveCardActionLabel(cardActionMode, cardActionLabel);
                                    const hasTitle = showCardTitle && Boolean(postTitle.trim());
                                    if (!hasTitle && !actionLabel && !(Number(postPrice) > 0)) return null;
                                    return (
                                      <div className="p-3 space-y-1.5">
                                        {hasTitle && (
                                          <div className="text-xs font-bold text-slate-100 line-clamp-2">
                                            {postTitle}
                                          </div>
                                        )}
                                        <div className="text-xs font-semibold text-emerald-400">
                                          {Number(postPrice) > 0 ? `৳${postPrice}` : 'Free'}
                                        </div>
                                        {actionLabel && (
                                          <div className="inline-flex px-2.5 py-1 rounded-md bg-emerald-600/20 text-emerald-300 border border-emerald-500/30 text-[10px] font-bold">
                                            {actionLabel}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })()}
                                </div>
                              )}
                            </div>

                            {/* Full Post Preview */}
                            <div className={previewDevice === 'mobile' ? 'space-y-1.5' : 'lg:col-span-8 space-y-1.5'}>
                              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                                Full Post Preview {previewDevice === 'mobile' ? '(390px Phone)' : '(Desktop)'}
                              </div>
                              <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 space-y-3 max-h-[380px] overflow-y-auto text-slate-100">
                                {!postContent.trim() && (
                                  <h4 className="text-base font-bold text-white">
                                    {postTitle || 'Your Post Title'}
                                  </h4>
                                )}
                                {safeHttpsUrl(postVideoUrl) && (
                                  <div className="space-y-1.5">
                                    {isDirectVideoUrl(postVideoUrl) ? (
                                      <video
                                        controls
                                        playsInline
                                        preload="metadata"
                                        poster={safeHttpsUrl(postVideoThumbnail) || safeHttpsUrl(postThumbnail) || undefined}
                                        src={safeHttpsUrl(postVideoUrl)}
                                        style={{ borderRadius: `${clampVideoRadius(postVideoRadius)}px` }}
                                        className="w-full max-h-56 bg-black block"
                                      />
                                    ) : getVideoEmbedUrl(postVideoUrl) ? (
                                      <div
                                        className="relative w-full aspect-video overflow-hidden bg-black"
                                        style={{ borderRadius: `${clampVideoRadius(postVideoRadius) || 12}px` }}
                                      >
                                        <iframe
                                          src={getVideoEmbedUrl(postVideoUrl)}
                                          title="Video preview"
                                          className="absolute inset-0 w-full h-full border-0"
                                          loading="lazy"
                                          allowFullScreen
                                          referrerPolicy="strict-origin-when-cross-origin"
                                        />
                                      </div>
                                    ) : null}
                                    <label className="flex items-center gap-2 text-[10px] text-slate-400">
                                      <span>Video Corners:</span>
                                      <input
                                        type="range"
                                        min={0}
                                        max={40}
                                        step={1}
                                        value={clampVideoRadius(postVideoRadius)}
                                        onChange={(e) => setPostVideoRadius(clampVideoRadius(e.target.value))}
                                        className="w-36 accent-cyan-500 cursor-pointer"
                                      />
                                      <span className="font-mono text-cyan-300">{clampVideoRadius(postVideoRadius)}px</span>
                                    </label>
                                  </div>
                                )}
                                {postContent.trim() ? (
                                  <div
                                    className="text-sm leading-relaxed space-y-2 [&_img]:max-w-full [&_img]:h-auto [&_img]:rounded-lg [&_video]:max-w-full [&_details]:border [&_details]:border-slate-700 [&_details]:rounded-lg [&_details]:p-2.5 [&_summary]:cursor-pointer [&_summary]:font-bold [&_a]:underline"
                                    dangerouslySetInnerHTML={{ __html: sanitizePreviewHtml(postContent) }}
                                  />
                                ) : (
                                  <p className="text-xs text-slate-500 italic">
                                    Start writing or insert an image, video, or animated button to preview it here.
                                  </p>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    )}

              {/* MODE 2: POST BY AI (UNIFIED COMMAND BAR + IMAGE URL + BLOCKS & PREVIEW) */}
              {editorMode === 'ai' && (
                <div className="rounded-2xl border border-emerald-500/30 bg-slate-900/90 p-5 space-y-5 shadow-xl">
                  {/* AI Command Bar */}
                  <div className="space-y-3">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Sparkles className="w-4 h-4 text-emerald-400" />
                      <h3 className="text-sm font-bold text-white">AI Design Command Bar</h3>
                      <span className="text-[11px] font-medium text-emerald-300">
                        {designerSiteKind === 'edtech' ? 'EdTech site' : 'E-commerce site'} · DeepSeek 20 RPM
                      </span>
                      <span className="text-[11px] text-slate-400">
                        Full {DESIGNER_CREDIT_FULL} credits · Single block {DESIGNER_CREDIT_BLOCK} credits · Saves as Draft first
                      </span>
                    </div>
                    <p className="text-[11px] text-cyan-300/90">
                      Upload images/videos in Media Helper first to get permanent links (or paste external YouTube/social video links). Add an optional poster thumbnail on EdTech sites.
                    </p>
                    <textarea
                      value={designerPrompt}
                      onChange={(e) => setDesignerPrompt(e.target.value)}
                      rows={3}
                      placeholder="Describe the post you want — e.g. “A product page for a waterproof smart watch with price, features and FAQ” or “An online course page with syllabus and enrollment button”…"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-slate-100 text-sm focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                    />
                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        disabled={designerBusy || Boolean(designerRedAlert)}
                        onClick={() => void handleDesignerGenerate('')}
                        className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                      >
                        {designerBusy ? 'Working…' : `Generate full post (${DESIGNER_CREDIT_FULL} credits)`}
                      </button>
                      <button
                        type="button"
                        disabled={designerBusy || Boolean(designerRedAlert)}
                        onClick={() => void handleDesignerSaveDraft()}
                        className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold border border-slate-700 disabled:opacity-50 cursor-pointer"
                      >
                        Save Draft
                      </button>
                      <button
                        type="button"
                        disabled={designerBusy}
                        onClick={() => void loadDesignerBootstrap()}
                        className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold border border-slate-700 disabled:opacity-50 cursor-pointer"
                      >
                        Load saved AI draft
                      </button>
                      <button
                        type="button"
                        disabled={designerBusy || !designerBootstrap?.has_published}
                        onClick={() => void handleDesignerRollback()}
                        className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold border border-slate-700 disabled:opacity-50 cursor-pointer"
                      >
                        Rollback
                      </button>
                      {!confirmPublishPost ? (
                        <button
                          type="button"
                          disabled={designerBusy || Boolean(designerRedAlert)}
                          onClick={() => setConfirmPublishPost(true)}
                          className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-900 text-xs font-bold disabled:opacity-50 cursor-pointer"
                        >
                          Publish AI draft…
                        </button>
                      ) : (
                        <>
                          <span className="text-xs text-slate-300">Publish this AI draft live?</span>
                          <button
                            type="button"
                            disabled={designerBusy}
                            onClick={() => void handleDesignerPublish()}
                            className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                          >
                            Yes, publish
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmPublishPost(false)}
                            className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold border border-slate-700 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </>
                      )}
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[11px] text-slate-400">Built-in examples (fully editable):</span>
                      {designerSiteKind === 'edtech' ? (
                        <>
                          <button type="button" disabled={designerBusy} onClick={() => void handleDesignerLoadExample('edtech')} className="px-3 py-1.5 rounded-lg bg-emerald-600/20 text-emerald-300 border border-emerald-500/30 text-[11px] font-bold disabled:opacity-50 cursor-pointer">
                            EdTech example
                          </button>
                          <button type="button" disabled={designerBusy} onClick={() => void handleDesignerLoadExample('ecommerce')} className="px-3 py-1.5 rounded-lg bg-slate-800 text-slate-200 border border-slate-700 text-[11px] font-bold disabled:opacity-50 cursor-pointer">
                            E-commerce post
                          </button>
                          <span className="text-[11px] text-slate-500">EdTech composer is primary for this site; use the side button for shop-style posts.</span>
                        </>
                      ) : (
                        <button type="button" disabled={designerBusy} onClick={() => void handleDesignerLoadExample('ecommerce')} className="px-3 py-1.5 rounded-lg bg-emerald-600/20 text-emerald-300 border border-emerald-500/30 text-[11px] font-bold disabled:opacity-50 cursor-pointer">
                          E-commerce example
                        </button>
                      )}
                    </div>
                    {designerNote && <p className="text-[11px] text-emerald-300">{designerNote}</p>}
                    {designerRedAlert && (
                      <div role="alert" className="p-3 rounded-xl bg-red-500/15 border border-red-500/50 text-red-300 text-xs">
                        <strong>Blocked — fix this before Save/Publish:</strong> {designerRedAlert.message}
                        <span className="block text-[10px] opacity-80 mt-1">Code: {designerRedAlert.code}</span>
                      </div>
                    )}
                  </div>

                  {/* Unified Media Helper (passed with AI prompt) */}
                  <div className="pt-4 border-t border-slate-800">
                    {unifiedMediaHelper('emerald')}
                  </div>

                  {/* AI Design Blocks & Previews */}
                  <div className="pt-4 border-t border-slate-800 space-y-3">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-bold text-white">AI Design Blocks</span>
                      <span className="text-[11px] text-slate-400">Drag the ⠿ handle or use ↑ ↓ to reorder · placement top / middle / bottom · items-per-row</span>
                      <span className="ml-auto flex gap-1.5">
                        <button type="button" onClick={() => setDesignerPreviewMode('desktop')} className={`px-3 py-1 rounded-lg text-[11px] font-bold border cursor-pointer ${designerPreviewMode === 'desktop' ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-slate-950 text-slate-300 border-slate-700 hover:border-slate-500'}`}>Desktop</button>
                        <button type="button" onClick={() => setDesignerPreviewMode('mobile')} className={`px-3 py-1 rounded-lg text-[11px] font-bold border cursor-pointer ${designerPreviewMode === 'mobile' ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-slate-950 text-slate-300 border-slate-700 hover:border-slate-500'}`}>Mobile</button>
                      </span>
                    </div>
                    {designerBlocks.length === 0 && (
                      <div className="rounded-xl border border-dashed border-slate-700 bg-slate-950/60 p-6 text-center text-xs text-slate-400">
                        No AI blocks yet. Describe your post above and click <strong className="text-emerald-300">Generate full post</strong>, load an example, or click <strong className="text-slate-200">+ Add block</strong>.
                      </div>
                    )}
                    {designerBlocks.map((block, index) => (
                      <div
                        key={block.id}
                        draggable
                        onDragStart={(e) => { setDraggedBlockId(block.id); e.dataTransfer.effectAllowed = 'move'; }}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => {
                          e.preventDefault();
                          if (!draggedBlockId || draggedBlockId === block.id) return;
                          setDesignerBlocks((current) => {
                            const next = [...current];
                            const from = next.findIndex((entry) => entry.id === draggedBlockId);
                            const to = next.findIndex((entry) => entry.id === block.id);
                            if (from < 0 || to < 0) return current;
                            const [moved] = next.splice(from, 1);
                            next.splice(to, 0, moved);
                            return next;
                          });
                          setDraggedBlockId(null);
                        }}
                        onDragEnd={() => setDraggedBlockId(null)}
                        className="rounded-xl border border-slate-700 bg-slate-950/80 p-4 space-y-3"
                      >
                        <div className="flex items-center gap-2 flex-wrap">
                          <span title="Drag to reorder" className="cursor-grab text-slate-500 select-none px-1">⠿</span>
                          <select value={block.type} onChange={(e) => patchDesignerBlock(block.id, { type: e.target.value })} className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100">
                            {DESIGNER_BLOCK_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
                          </select>
                          <select value={block.placement || 'middle'} onChange={(e) => patchDesignerBlock(block.id, { placement: e.target.value })} className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100" aria-label="Block placement">
                            <option value="top">top</option><option value="middle">middle</option><option value="bottom">bottom</option>
                          </select>
                          <label className="text-[11px] text-slate-400">Cols
                            <input type="number" min="1" max="4" value={block.columns || 3} onChange={(e) => patchDesignerBlock(block.id, { columns: Number(e.target.value) })} className="w-14 ml-1.5 px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100" aria-label="Items per row" />
                          </label>
                          <label className="text-[11px] text-slate-400">Category
                            <input value={block.category || 'general'} onChange={(e) => patchDesignerBlock(block.id, { category: e.target.value })} className="w-28 ml-1.5 px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100" />
                          </label>
                          <span className="ml-auto flex gap-1.5">
                            <button type="button" onClick={() => moveDesignerBlock(index, -1)} className="px-2.5 py-1 rounded-lg bg-slate-800 border border-slate-700 text-xs font-bold text-slate-200 cursor-pointer hover:bg-slate-700" title="Move up">↑</button>
                            <button type="button" onClick={() => moveDesignerBlock(index, 1)} className="px-2.5 py-1 rounded-lg bg-slate-800 border border-slate-700 text-xs font-bold text-slate-200 cursor-pointer hover:bg-slate-700" title="Move down">↓</button>
                            <button type="button" disabled={designerBusy || Boolean(designerRedAlert)} onClick={() => void handleDesignerGenerate(block.id)} className="px-2.5 py-1 rounded-lg bg-emerald-600/20 border border-emerald-500/40 text-emerald-300 text-xs font-bold disabled:opacity-50 cursor-pointer hover:bg-emerald-600/30">Regenerate ({DESIGNER_CREDIT_BLOCK})</button>
                            <button type="button" onClick={() => setDesignerBlocks((current) => current.filter((entry) => entry.id !== block.id))} className="px-2.5 py-1 rounded-lg bg-red-500/15 border border-red-500/40 text-red-300 text-xs font-bold cursor-pointer hover:bg-red-500/25">Delete</button>
                          </span>
                        </div>
                        <input value={block.heading || ''} onChange={(e) => patchDesignerBlock(block.id, { heading: e.target.value })} placeholder="Heading" className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none" />
                        <textarea value={block.body || ''} onChange={(e) => patchDesignerBlock(block.id, { body: e.target.value })} placeholder="Body text (links must be social or internal /…)" rows={3} className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-sm text-slate-100 focus:border-emerald-500 focus:outline-none" />
                        {block.type === 'custom_safe_code' && (
                          <textarea value={block.code || ''} onChange={(e) => patchDesignerBlock(block.id, { code: e.target.value })} placeholder="Custom HTML/CSS/Tailwind (sandboxed — no script, no on*=, no global CSS)" rows={4} className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-slate-100 font-mono text-xs focus:border-emerald-500 focus:outline-none" />
                        )}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <input value={block.cta_label || ''} onChange={(e) => patchDesignerBlock(block.id, { cta_label: e.target.value })} placeholder="Button label" className="px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none" />
                          <input value={block.cta_url || ''} onChange={(e) => patchDesignerBlock(block.id, { cta_url: e.target.value })} placeholder="Button link (social or /internal)" className="px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none" />
                        </div>
                        {(block.type === 'product_showcase' || block.type === 'course_showcase') && (
                          <input value={(block.item_slugs || []).join(', ')} onChange={(e) => patchDesignerBlock(block.id, { item_slugs: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} placeholder="Item slugs (comma separated, from your catalog)" className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none" />
                        )}
                        {block.type === 'pricing' && (
                          <div className="grid grid-cols-2 gap-2.5">
                            <input type="number" value={block.price || 0} onChange={(e) => patchDesignerBlock(block.id, { price: Number(e.target.value) })} placeholder="Price" className="px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none" />
                            <input value={block.currency || 'BDT'} onChange={(e) => patchDesignerBlock(block.id, { currency: e.target.value })} placeholder="Currency" className="px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none" />
                          </div>
                        )}
                        {block.type === 'testimonial' && (
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                            <input value={block.author || ''} onChange={(e) => patchDesignerBlock(block.id, { author: e.target.value })} placeholder="Author" className="px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none" />
                            <input value={block.role || ''} onChange={(e) => patchDesignerBlock(block.id, { role: e.target.value })} placeholder="Role" className="px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none" />
                            <input type="number" min="0" max="5" step="0.5" value={block.rating || 0} onChange={(e) => patchDesignerBlock(block.id, { rating: Number(e.target.value) })} placeholder="Rating 0–5" className="px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none" />
                          </div>
                        )}
                        {/* Per-block live preview (escaped text rendering) */}
                        <div className={`rounded-lg border border-slate-200 bg-white p-3.5 ${designerPreviewMode === 'mobile' ? 'max-w-[390px] mx-auto' : ''}`}>
                          {block.image_url && <img src={block.image_url} alt={block.image_alt || block.heading || ''} className="w-full max-h-44 object-cover rounded-lg mb-2" />}
                          {block.heading && <p className="font-bold text-slate-900 text-sm">{block.heading}</p>}
                          {block.body && <p className="text-slate-600 text-xs whitespace-pre-wrap">{block.body}</p>}
                          {block.type === 'testimonial' && Number(block.rating) > 0 && (
                            <p className="text-amber-500 text-xs">{'★'.repeat(Math.max(0, Math.min(5, Math.round(Number(block.rating) || 0))))} {block.author ? `— ${block.author}` : ''}</p>
                          )}
                          {block.type === 'pricing' && Number(block.price) > 0 && <p className="font-extrabold text-slate-900 text-sm">{block.price} {block.currency || 'BDT'}</p>}
                          {block.type === 'faq' && Array.isArray(block.faqs) && block.faqs.map((faq, i) => (
                            <p key={i} className="text-xs text-slate-700"><strong>{faq.q}</strong> — {faq.a}</p>
                          ))}
                          {Array.isArray(block.items) && block.items.length > 0 && (
                            <div className="grid gap-1.5 mt-1" style={{ gridTemplateColumns: `repeat(${designerPreviewMode === 'mobile' ? 1 : Math.min(4, Math.max(1, Number(block.columns) || 3))},1fr)` }}>
                              {block.items.map((item, i) => <div key={i} className="rounded bg-slate-100 px-2 py-1.5 text-[11px] text-slate-700">{item}</div>)}
                            </div>
                          )}
                          {block.cta_url && <span className="inline-block mt-2 px-3 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-bold">{block.cta_label || 'Learn more'}</span>}
                        </div>
                      </div>
                    ))}
                    <div className="flex items-center justify-between gap-3 flex-wrap">
                      <button
                        type="button"
                        onClick={() => setDesignerBlocks((current) => [...current, designerEmptyBlock()])}
                        className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-bold border border-slate-700 cursor-pointer"
                      >
                        + Add block
                      </button>
                      {designerBlocks.length > 0 && (
                        <p className="text-[11px] text-slate-400">
                          SEO: {designerSeo?.meta_title || seoTitle || postTitle || '—'} · JSON-LD {designerSeo ? (designerSeo.json_ld_valid ? `valid (${designerSeo.json_ld_type})` : 'pending') : 'generated on publish'}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* MODE 3: CUSTOM CODE (HTML + MEDIA URL HELPER + LIVE SANDBOX PREVIEW) */}
              {editorMode === 'code' && (
                <div className="space-y-3">
                  {unifiedMediaHelper('cyan')}
                  <div className="bg-cyan-500/10 border border-cyan-500/30 rounded-lg px-3.5 py-2.5 text-[11px] text-cyan-100 leading-relaxed">
                    Preparing HTML/CSS with another AI or by hand? Upload your images and videos here first to get permanent links (or use external YouTube/social video links). Add an optional thumbnail if you want a poster image.
                  </div>
                  <div className="bg-amber-500/10 border border-amber-500/30 rounded-lg px-3.5 py-2.5 text-[11px] text-amber-100 leading-relaxed">
                    Do not hardcode fake prices or payment links in your HTML — your <strong>Buy Now</strong> button, multi-variant / size selector, and checked <strong>Customer Order Fields</strong> auto-attach from the post settings below.
                  </div>
                  <div className="bg-slate-800 p-3.5 rounded-lg border border-slate-700 space-y-1">
                    <div className="text-xs font-bold text-cyan-300 flex items-center gap-2">
                      <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="16 18 22 12 16 6"></polyline><polyline points="8 6 2 12 8 18"></polyline></svg>
                      All Languages Supported (Live Code Mode)
                    </div>
                    <p className="text-[11px] text-slate-400">
                      Paste <strong>HTML / CSS / Tailwind</strong> here. The live preview updates on the right automatically. Unsafe code (<strong>&lt;script&gt;</strong>, <strong>javascript:</strong>, <strong>data:text/html</strong>, <strong>on*=</strong>, unscoped global CSS, non-social iframes/links) is blocked instantly with a red alert — Save &amp; Publish stay disabled until it is fixed. Social links (Facebook, YouTube, Instagram, Telegram…) and internal paths are allowed.
                    </p>
                  </div>
                  {designerRedAlert && (
                    <div role="alert" className="p-3.5 rounded-lg bg-red-500/15 border border-red-500/60 text-red-300 text-xs">
                      <strong>Blocked — unsafe code:</strong> {designerRedAlert.message}
                      <span className="block text-[10px] opacity-80 mt-1">Code: {designerRedAlert.code} · Save &amp; Publish are blocked until this is fixed.</span>
                    </div>
                  )}
                  <div className="grid lg:grid-cols-2 gap-4">
                    <div className="flex flex-col">
                      <div className="bg-slate-800 px-3 py-1.5 text-[11px] font-bold text-slate-300 border border-b-0 border-slate-700 rounded-t-xl">
                        Code Editor (HTML / CSS / Tailwind)
                      </div>
                      <textarea
                        id="code-editor-textarea"
                        rows={18}
                        value={postContent}
                        onChange={(e) => setPostContent(e.target.value)}
                        placeholder="Paste your HTML, CSS or Tailwind code here (no <script>, no on*= handlers, no non-social external links)..."
                        className="w-full flex-1 p-4 rounded-b-xl bg-slate-900 border border-slate-800 text-slate-100 font-mono text-xs leading-relaxed focus:ring-2 focus:ring-cyan-500"
                        style={{ minHeight: '420px' }}
                      />
                    </div>
                    <div className="flex flex-col bg-slate-900 rounded-xl overflow-hidden border border-slate-800 shadow-xl">
                      <div className="bg-slate-800/80 border-b border-slate-700 px-3.5 py-1.5 text-xs font-bold text-slate-300 flex items-center justify-between">
                        <span className="flex items-center gap-1.5">
                          <Eye className="w-3.5 h-3.5 text-cyan-400" />
                          লাইভ প্রিভিউ (Real-Time Live Rendering)
                        </span>
                        <span className="text-[10px] px-2 py-0.5 rounded bg-cyan-500/10 text-cyan-400 border border-cyan-500/20 font-mono">
                          Live Sandbox
                        </span>
                      </div>
                      <div className="flex-1 bg-white relative overflow-hidden min-h-[420px]">
                        <iframe
                          srcDoc={designerRedAlert ? '<div style="padding:40px;text-align:center;color:#b91c1c;font-family:sans-serif;font-weight:bold;">Blocked — unsafe code. Fix the red alert above to preview.</div>' : (postContent || '<div style="padding:40px;text-align:center;color:#888;font-family:sans-serif;">কন্টেন্ট বা কোড লিখলে এখানে রিয়েল-টাইম প্রিভিউ ভেসে উঠবে...</div>')}
                          className="w-full h-full border-none"
                          style={{ minHeight: '420px' }}
                          title="Live Code Preview"
                          sandbox=""
                        />
                      </div>
                    </div>
                  </div>
                </div>
              )}
                  </>
                );
              })()}
            </div>


              {!isCustomPage && (
              <div className="bg-slate-900 border border-slate-800 rounded-xl shadow-lg mt-6 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowProductPanel((v) => !v)}
                  className="w-full flex items-center justify-between gap-3 p-4 bg-slate-800/80 hover:bg-slate-800 transition-colors cursor-pointer text-left focus:outline-none"
                >
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <DollarSign className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span className="text-sm font-bold text-slate-100">Payment &amp; Product-Type Settings</span>
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-slate-900 text-slate-300 border border-slate-700 capitalize">
                      {productType === 'just_form' ? '100% COD' : productType === 'digital' ? 'Digital / Course' : productType}
                    </span>
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                      {Number(postPrice) > 0 ? `Price: ${postPrice}` : 'Free'}
                    </span>
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-slate-900 text-slate-400 border border-slate-700">
                      {Number(productStock) === -1 ? 'Unlimited Stock' : `Stock: ${productStock}`}
                    </span>
                  </div>
                  <ChevronDown className={`w-4 h-4 text-slate-400 transition-transform shrink-0 ${showProductPanel ? 'rotate-180' : ''}`} />
                </button>

                {showProductPanel && (
                <div className="p-5 space-y-5 border-t border-slate-800">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                      Price (0 = Free)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={postPrice}
                      onChange={(e) => setPostPrice(Number(e.target.value) || 0)}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 text-sm focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="text-xs font-bold text-slate-300">What are you selling?</div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {designerSiteKind === 'edtech' ? (
                      <>
                        <button
                          type="button"
                          onClick={() => setProductType('digital')}
                          className={`p-4 rounded-xl border text-left transition-all cursor-pointer ${productType === 'digital' ? 'border-fuchsia-500 bg-fuchsia-500/10' : 'border-slate-800 bg-slate-950 hover:border-slate-700'}`}
                        >
                          <h4 className="font-semibold text-slate-100 text-sm">Course / Digital</h4>
                          <p className="text-[11px] text-fuchsia-300/90 mt-1">Remember to pick/link the matching course in Settings above.</p>
                        </button>
                        <button
                          type="button"
                          onClick={() => setProductType(productCategoryTag === 'gadget' ? 'gadget' : (paymentMode === 'full_cod' ? 'just_form' : 'physical'))}
                          className={`p-4 rounded-xl border text-left transition-all cursor-pointer ${productType !== 'digital' ? 'border-cyan-500 bg-cyan-500/10' : 'border-slate-800 bg-slate-950 hover:border-slate-700'}`}
                        >
                          <h4 className="font-semibold text-slate-200 text-sm">Physical Product</h4>
                          <p className="text-[11px] text-slate-400 mt-1">Printed books, kits, gadgets, or shipped merchandise.</p>
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => setProductType(productCategoryTag === 'gadget' ? 'gadget' : (paymentMode === 'full_cod' ? 'just_form' : 'physical'))}
                          className={`p-4 rounded-xl border text-left transition-all cursor-pointer ${productType !== 'digital' ? 'border-cyan-500 bg-cyan-500/10' : 'border-slate-800 bg-slate-950 hover:border-slate-700'}`}
                        >
                          <h4 className="font-semibold text-slate-200 text-sm">Physical Product</h4>
                          <p className="text-[11px] text-slate-400 mt-1">Apparel, gadgets, beauty, books, or any shipped item.</p>
                        </button>
                        <button
                          type="button"
                          onClick={() => setProductType('digital')}
                          className={`p-4 rounded-xl border text-left transition-all cursor-pointer ${productType === 'digital' ? 'border-fuchsia-500 bg-fuchsia-500/10' : 'border-slate-800 bg-slate-950 hover:border-slate-700'}`}
                        >
                          <h4 className="font-semibold text-slate-200 text-sm">Digital / Course</h4>
                          <p className="text-[11px] text-slate-400 mt-1">Instant digital delivery or course enrollment.</p>
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {productType !== 'digital' && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-800">
                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                        Payment Mode <span className="text-rose-400">*</span>
                      </label>
                      <select
                        value={paymentMode}
                        onChange={(e) => {
                          const pm = e.target.value as 'full_advance' | 'partial_advance' | 'full_cod';
                          setPaymentMode(pm);
                          if (productCategoryTag !== 'gadget') {
                            setProductType(pm === 'full_cod' ? 'just_form' : 'physical');
                          }
                        }}
                        className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 text-sm focus:ring-2 focus:ring-emerald-500"
                      >
                        <option value="full_advance">Full Advance</option>
                        <option value="partial_advance">Partial Advance (Advance + COD)</option>
                        <option value="full_cod">Full COD</option>
                      </select>
                      {paymentMode === 'partial_advance' && (
                        <div className="mt-2">
                          <label className="block text-[11px] text-slate-400 mb-1">Advance Amount (৳)</label>
                          <input
                            type="number"
                            min="0"
                            value={advanceAmount}
                            onChange={(e) => setAdvanceAmount(Math.max(0, Number(e.target.value) || 0))}
                            className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-100"
                          />
                        </div>
                      )}
                    </div>
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <label className="text-xs font-semibold text-slate-300">
                          Product Category <span className="text-rose-400">*</span>
                        </label>
                        <button
                          type="button"
                          onClick={() => setAddingCustomCat((v) => !v)}
                          className="text-[11px] font-semibold text-cyan-300 hover:text-cyan-200 cursor-pointer"
                        >
                          {addingCustomCat ? 'Cancel' : '+ Custom Category'}
                        </button>
                      </div>
                      {addingCustomCat ? (
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            placeholder="e.g. Home Decor"
                            value={newCustomCatName}
                            onChange={(e) => setNewCustomCatName(e.target.value)}
                            className="flex-1 px-3 py-2 rounded-xl bg-slate-950 border border-cyan-500/50 text-slate-100 text-xs focus:ring-2 focus:ring-cyan-500"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              const slugVal = newCustomCatName.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
                              if (!slugVal) return;
                              setCustomCategoryTags((prev) => {
                                const next = prev.includes(slugVal) ? prev : [...prev, slugVal];
                                try { window.localStorage.setItem('sa_custom_product_categories', JSON.stringify(next)); } catch {}
                                return next;
                              });
                              setProductCategoryTag(slugVal);
                              setProductType(slugVal === 'gadget' ? 'gadget' : (paymentMode === 'full_cod' ? 'just_form' : 'physical'));
                              setNewCustomCatName('');
                              setAddingCustomCat(false);
                              showNotice(`Added custom category "${slugVal}".`);
                            }}
                            className="px-3 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold cursor-pointer"
                          >
                            Add
                          </button>
                        </div>
                      ) : (
                        <select
                          value={productCategoryTag}
                          onChange={(e) => {
                            const cat = e.target.value;
                            setProductCategoryTag(cat);
                            if (cat === 'gadget') {
                              setProductType('gadget');
                            } else {
                              setProductType(paymentMode === 'full_cod' ? 'just_form' : 'physical');
                            }
                          }}
                          className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-slate-100 text-sm focus:ring-2 focus:ring-cyan-500"
                        >
                          <option value="general">General</option>
                          <option value="fashion">Fashion &amp; Apparel</option>
                          <option value="gadget">Gadget (Electronics)</option>
                          <option value="beauty">Beauty &amp; Care</option>
                          <option value="books">Books &amp; Stationery</option>
                          {customCategoryTags.map((tag) => (
                            <option key={tag} value={tag}>
                              {tag.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())}
                            </option>
                          ))}
                          {productCategoryTag && !['general', 'fashion', 'gadget', 'beauty', 'books', 'other', ...customCategoryTags].includes(productCategoryTag) && (
                            <option value={productCategoryTag}>
                              {productCategoryTag.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())}
                            </option>
                          )}
                          <option value="other">Other</option>
                        </select>
                      )}
                      <p className="text-[11px] text-slate-500 mt-1">
                        Category is kept separate from Payment Mode.
                      </p>
                    </div>
                  </div>
                )}

                {/* Gadget authenticity — mandatory declaration + warning note when Gadget category is selected */}
                {productType !== 'digital' && productCategoryTag === 'gadget' && (
                  <div className="border-t border-slate-800 pt-6 space-y-4">
                    <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30">
                      <p className="text-xs font-bold text-amber-300">⚠️ Gadget Authenticity Declaration</p>
                      <p className="text-[11px] text-amber-200/90 mt-1 leading-relaxed">
                        Gadget প্রোডাক্টে Original / Master Copy / Copy পরিষ্কারভাবে উল্লেখ করা বাধ্যতামূলক। উল্লেখ ছাড়া কপি বিক্রি করে কাস্টমার রিপোর্ট করলে সার্ভিস বন্ধ (suspend) করা হতে পারে।
                      </p>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                        Authenticity <span className="text-rose-400">*</span>
                      </label>
                      <select
                        value={authenticityType}
                        onChange={(e) => setAuthenticityType(e.target.value as any)}
                        className="w-full md:w-72 bg-slate-900 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-slate-100 focus:border-amber-500 focus:ring-1 focus:ring-amber-500"
                      >
                        <option value="">— Select Original / Master Copy / Copy —</option>
                        <option value="original">Original</option>
                        <option value="master_copy">Master Copy</option>
                        <option value="copy">Copy</option>
                      </select>
                      <p className="text-[11px] text-slate-500 mt-1">
                        This badge is shown on the product card and the checkout summary, so buyers always see it before ordering.
                      </p>
                    </div>
                  </div>
                )}

                {/* Inventory (3 ON/OFF controls) — separate from Courier settings */}
                {productType !== 'digital' && (
                  <div className="border-t border-slate-800 pt-6 space-y-4">
                    <div>
                      <h4 className="font-semibold text-slate-200 text-sm flex items-center gap-2">
                        Inventory
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-slate-800 text-slate-400 border border-slate-700">
                          Separate from Courier
                        </span>
                      </h4>
                      <p className="text-[11px] text-slate-500 mt-1">
                        স্টক ও ইনভেন্টরি সেটিংস কুরিয়ার সেটিংস থেকে সম্পূর্ণ আলাদা।
                      </p>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                          Stock (-1 = unlimited, 0 = out of stock) <span className="text-rose-400">*</span>
                        </label>
                        <input
                          type="number"
                          min="-1"
                          value={productStock}
                          onChange={(e) => setProductStock(e.target.value === '' ? ('' as any) : Math.trunc(Number(e.target.value)))}
                          className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-slate-100 focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                          Low-stock threshold (units)
                        </label>
                        <input
                          type="number"
                          min="1"
                          value={lowStockThreshold}
                          onChange={(e) => setLowStockThreshold(Math.max(1, Number(e.target.value) || 1))}
                          className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-slate-100 focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500"
                        />
                      </div>
                    </div>
                    <div className="space-y-2.5">
                      <label className="flex items-center justify-between p-3 bg-slate-950 border border-slate-800 rounded-xl cursor-pointer">
                        <div>
                          <p className="text-xs font-semibold text-white">1. Auto-reduce stock on order confirm / markPaid</p>
                          <p className="text-[11px] text-slate-500">stock_auto_decrement</p>
                        </div>
                        <input type="checkbox" checked={stockAutoDecrement} onChange={(e) => setStockAutoDecrement(e.target.checked)} className="w-4 h-4 accent-cyan-500" />
                      </label>
                      <label className="flex items-center justify-between p-3 bg-slate-950 border border-slate-800 rounded-xl cursor-pointer">
                        <div>
                          <p className="text-xs font-semibold text-white">2. Block checkout / mark Out of Stock at 0</p>
                          <p className="text-[11px] text-slate-500">stock_block_when_zero</p>
                        </div>
                        <input type="checkbox" checked={stockBlockWhenZero} onChange={(e) => setStockBlockWhenZero(e.target.checked)} className="w-4 h-4 accent-cyan-500" />
                      </label>
                      <label className="flex items-center justify-between p-3 bg-slate-950 border border-slate-800 rounded-xl cursor-pointer">
                        <div>
                          <p className="text-xs font-semibold text-white">3. Low-stock alert (dashboard + Telegram)</p>
                          <p className="text-[11px] text-slate-500">low_stock_alert · fires at ≤ {lowStockThreshold || 5} units</p>
                        </div>
                        <input type="checkbox" checked={lowStockAlert} onChange={(e) => setLowStockAlert(e.target.checked)} className="w-4 h-4 accent-cyan-500" />
                      </label>
                    </div>
                  </div>
                )}

                {/* EdTech seat count — optional, blank maps to unlimited (-1) */}
                {productType === 'digital' && (
                  <div className="border-t border-slate-800 pt-6 space-y-3">
                    <h4 className="font-semibold text-slate-200 text-sm">Max Seats (optional — leave blank for unlimited)</h4>
                    <p className="text-[11px] text-slate-400">
                      Leave empty for unlimited enrollment. Enter a number (e.g. 100) to cap total seats.
                    </p>
                    <input
                      type="number"
                      min="1"
                      placeholder="Unlimited"
                      value={Number(productStock) > 0 ? productStock : ''}
                      onChange={(e) => setProductStock(e.target.value === '' ? -1 : Math.max(1, Math.trunc(Number(e.target.value))))}
                      className="w-full md:w-56 bg-slate-900 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-slate-100 focus:border-fuchsia-500 focus:ring-1 focus:ring-fuchsia-500"
                    />
                  </div>
                )}

                {/* Optional Single-Post / Product Coupon strictly scoped to this post's link_id */}
                <div className="border-t border-slate-800 pt-5 space-y-3">
                  <div>
                    <h4 className="font-semibold text-slate-200 text-sm flex items-center gap-2">
                      <Tag className="w-4 h-4 text-emerald-400" />
                      <span>Single-Post / Product Coupon (optional)</span>
                    </h4>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Strictly valid ONLY for this post&apos;s Payment Link (<span className="font-mono">{(editingPost as any)?.link_id || postSlug || 'link_id'}</span>). Enforced server-side alongside your Global Store Coupons.
                    </p>
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-5 gap-2.5">
                    <input
                      type="text"
                      placeholder="CODE (e.g. SAVE20)"
                      value={postCouponCode}
                      onChange={(e) => setPostCouponCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ''))}
                      className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100 font-mono"
                    />
                    <select
                      value={postCouponType}
                      onChange={(e) => setPostCouponType(e.target.value === 'fixed' ? 'fixed' : 'percent')}
                      className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100"
                    >
                      <option value="percent">Percent (%)</option>
                      <option value="fixed">Flat (৳)</option>
                    </select>
                    <input
                      type="number"
                      min="1"
                      placeholder="Value"
                      value={postCouponValue}
                      onChange={(e) => setPostCouponValue(e.target.value)}
                      className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100"
                    />
                    <input
                      type="number"
                      min="0"
                      placeholder="Max uses (0=∞)"
                      value={postCouponMaxUses}
                      onChange={(e) => setPostCouponMaxUses(e.target.value)}
                      className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100"
                    />
                    <input
                      type="datetime-local"
                      value={postCouponExpiresAt}
                      onChange={(e) => setPostCouponExpiresAt(e.target.value)}
                      className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100 col-span-2 md:col-span-1"
                    />
                  </div>
                </div>

                {productType === 'digital' && (
                  <div className="border-t border-slate-800 pt-6">
                    <div className="flex justify-between items-center mb-4">
                      <div>
                        <h4 className="font-semibold text-slate-200 text-sm">Dynamic Access Buttons</h4>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          const btns = digitalSettings.buttons || [];
                          setDigitalSettings({ ...digitalSettings, buttons: [...btns, { label: 'Take Exam', page_id: '' }] });
                        }}
                        className="text-xs px-3 py-1.5 bg-fuchsia-500/10 text-fuchsia-400 font-semibold rounded hover:bg-fuchsia-500/20 transition-colors"
                      >
                        + Add Button
                      </button>
                    </div>
                    
                    <div className="space-y-3">
                      {(digitalSettings.buttons || []).map((btn: any, index: number) => (
                        <div key={index} className="flex flex-col sm:flex-row items-start sm:items-center gap-3 bg-slate-950 p-4 rounded-xl border border-slate-800">
                          <div className="flex-1">
                            <label className="text-xs text-slate-400 block mb-1">Button Label</label>
                            <input 
                              type="text" 
                              value={btn.label}
                              onChange={(e) => {
                                const newBtns = [...(digitalSettings.buttons || [])];
                                newBtns[index].label = e.target.value;
                                setDigitalSettings({ ...digitalSettings, buttons: newBtns });
                              }}
                              className="w-full bg-slate-900 border border-slate-800 rounded-lg text-sm px-3 py-2 text-slate-200 focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500" 
                            />
                          </div>
                          <div className="flex-1">
                            <label className="text-xs text-slate-400 block mb-1">Link to Secret Page</label>
                            <select 
                              value={btn.page_id}
                              onChange={(e) => {
                                const newBtns = [...(digitalSettings.buttons || [])];
                                newBtns[index].page_id = e.target.value;
                                setDigitalSettings({ ...digitalSettings, buttons: newBtns });
                              }}
                              className="w-full bg-slate-900 border border-slate-800 rounded-lg text-sm px-3 py-2 text-slate-200 focus:border-cyan-500 focus:ring-1 focus:ring-cyan-500"
                            >
                              <option value="">Select a page...</option>
                              {posts.filter(p => p.is_custom_page).map(page => (
                                <option key={page.id} value={page.id}>{page.title}</option>
                              ))}
                            </select>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              const newBtns = [...(digitalSettings.buttons || [])];
                              newBtns.splice(index, 1);
                              setDigitalSettings({ ...digitalSettings, buttons: newBtns });
                            }}
                            className="mt-6 p-2 bg-red-500/10 hover:bg-red-500/20 text-red-400 text-sm font-semibold rounded-lg"
                            title="Remove Button"
                          >
                            Remove
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                </div>
                )}
              </div>
            )}

            {/* Customer Order Fields (Checkout Form) — ALWAYS visible inside Post Editor */}
            {!isCustomPage && (() => {
              const isEdtechCheckout = productType === 'digital' || designerSiteKind === 'edtech';
              const hasField = (name: string) => customerFieldsList.some((f) => f.name === name);
              const togglePresetField = (preset: CustomerFieldConfig) => {
                setCustomerFieldsList((prev) => (
                  prev.some((f) => f.name === preset.name)
                    ? prev.filter((f) => f.name !== preset.name)
                    : [...prev, preset]
                ));
              };
              const isDirectEdtech = isEdtechCheckout && !edtechAskOptionalInfo && customerFieldsList.length === 0;
              return (
                <div className="mt-6 bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="p-2 rounded-xl bg-cyan-500/10 text-cyan-400 border border-cyan-500/20">
                        <ShoppingCart className="w-4 h-4" />
                      </div>
                      <div>
                        <h4 className="text-sm font-bold text-slate-100">
                          Customer Order Fields (Checkout Form)
                        </h4>
                        <p className="text-[11px] text-slate-400">
                          Buyers fill in these selected fields on the checkout page before paying; all values save onto the Invoice.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (isEdtechCheckout) setEdtechAskOptionalInfo(true);
                        setCustomerFieldsList((prev) => [
                          ...prev,
                          { name: `custom_${prev.length + 1}`, label: '', type: 'text', required: false, placeholder: '' },
                        ]);
                      }}
                      className="px-2.5 py-1 rounded-lg bg-cyan-600/20 hover:bg-cyan-600/35 border border-cyan-500/35 text-xs font-semibold text-cyan-200 cursor-pointer"
                    >
                      + Custom Field
                    </button>
                  </div>

                  {isEdtechCheckout ? (
                    <div className="space-y-3">
                      <label className="flex items-center gap-2.5 p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-100 font-semibold">
                        <input type="checkbox" checked readOnly disabled className="accent-emerald-500 w-4 h-4" />
                        <span>Require Student Login before Checkout</span>
                        <span className="ml-auto text-[10px] font-mono text-emerald-300">ON (Auto-attached to /account/courses)</span>
                      </label>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setEdtechAskOptionalInfo(false);
                            setCustomerFieldsList([]);
                          }}
                          className={`px-3 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                            isDirectEdtech
                              ? 'bg-emerald-600 border-emerald-500 text-white'
                              : 'bg-slate-950 border-slate-700 text-slate-300 hover:border-slate-500'
                          }`}
                        >
                          Direct Buy Now (no extra form)
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEdtechAskOptionalInfo(true);
                            setCustomerFieldsList((prev) => (
                              prev.length > 0
                                ? prev.filter((f) => f.name !== 'customer_address')
                                : [
                                    { name: 'customer_name', label: 'Student Name', type: 'text', required: false, placeholder: 'Full name' },
                                    { name: 'customer_phone', label: 'Phone number', type: 'tel', required: false, placeholder: '01XXXXXXXXX' },
                                  ]
                            ));
                          }}
                          className={`px-3 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                            !isDirectEdtech
                              ? 'bg-cyan-600 border-cyan-500 text-white'
                              : 'bg-slate-950 border-slate-700 text-slate-300 hover:border-slate-500'
                          }`}
                        >
                          Ask Optional Info
                        </button>
                      </div>
                      {!isDirectEdtech && (
                        <div className="flex flex-wrap gap-2">
                          {[
                            { name: 'customer_name', label: 'Student Name', type: 'text' as const, required: false, placeholder: 'Full name' },
                            { name: 'customer_phone', label: 'Phone number', type: 'tel' as const, required: false, placeholder: '01XXXXXXXXX' },
                            { name: 'customer_email', label: 'Email address', type: 'email' as const, required: false, placeholder: 'student@example.com' },
                          ].map((preset) => (
                            <label key={preset.name} className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-200 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={hasField(preset.name)}
                                onChange={() => togglePresetField(preset)}
                                className="accent-cyan-500"
                              />
                              <span>{preset.label}</span>
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {[
                        { name: 'customer_name', label: 'Name', type: 'text' as const, required: true, placeholder: 'Full name' },
                        { name: 'customer_phone', label: 'Phone', type: 'tel' as const, required: true, placeholder: '01XXXXXXXXX' },
                        { name: 'customer_address', label: 'Address', type: 'textarea' as const, required: true, placeholder: 'House, road, area, district' },
                        { name: 'customer_email', label: 'Email (optional)', type: 'email' as const, required: false, placeholder: 'buyer@example.com' },
                      ].map((preset) => (
                        <label key={preset.name} className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs text-slate-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={hasField(preset.name)}
                            onChange={() => togglePresetField(preset)}
                            className="accent-emerald-500"
                          />
                          <span>{preset.label}{preset.required ? ' *' : ''}</span>
                        </label>
                      ))}
                    </div>
                  )}

                  {customerFieldsList.length > 0 && (
                    <div className="space-y-2">
                      {customerFieldsList.map((cf, fi) => (
                        <div key={fi} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center bg-slate-950 p-2.5 rounded-xl border border-slate-800">
                          <input
                            type="text"
                            placeholder="field_name"
                            value={cf.name}
                            onChange={(e) => {
                              const next = [...customerFieldsList];
                              next[fi] = { ...next[fi], name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') };
                              setCustomerFieldsList(next);
                            }}
                            className="sm:col-span-3 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100 font-mono"
                          />
                          <input
                            type="text"
                            placeholder="Label"
                            value={cf.label}
                            onChange={(e) => {
                              const next = [...customerFieldsList];
                              next[fi] = { ...next[fi], label: e.target.value };
                              setCustomerFieldsList(next);
                            }}
                            className="sm:col-span-3 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100"
                          />
                          <select
                            value={cf.type}
                            onChange={(e) => {
                              const next = [...customerFieldsList];
                              next[fi] = { ...next[fi], type: e.target.value as CustomerFieldConfig['type'] };
                              setCustomerFieldsList(next);
                            }}
                            className="sm:col-span-2 px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100"
                          >
                            <option value="text">Text</option>
                            <option value="tel">Phone</option>
                            <option value="email">Email</option>
                            <option value="textarea">Address/Area</option>
                            <option value="number">Number</option>
                          </select>
                          <label className="sm:col-span-2 flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={cf.required}
                              onChange={(e) => {
                                const next = [...customerFieldsList];
                                next[fi] = { ...next[fi], required: e.target.checked };
                                setCustomerFieldsList(next);
                              }}
                              className="accent-emerald-500"
                            />
                            Required
                          </label>
                          <div className="sm:col-span-2 flex justify-end">
                            <button
                              type="button"
                              onClick={() => setCustomerFieldsList((prev) => prev.filter((_, i) => i !== fi))}
                              className="text-[11px] text-rose-300 hover:text-rose-200 cursor-pointer"
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Phase 3: Multi-Variant Product Gallery & BD Delivery */}
            {!isCustomPage && (
              <div className="mt-6 bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowVariantsPanel(!showVariantsPanel)}
                  className="w-full px-5 py-4 flex items-center justify-between text-left hover:bg-slate-800/40 transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-xl bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                      <Box className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-sm font-bold text-slate-100">
                        Multi-Variant Product Gallery &amp; BD Delivery
                        {variantsList.length > 0 && (
                          <span className="ml-2 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300">
                            {variantsList.length} variant{variantsList.length === 1 ? '' : 's'}
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-400">
                        1 main payment link handles all colors, sizes, mini-cart items &amp; delivery zones.
                      </p>
                    </div>
                  </div>
                  <ChevronDown className={`w-4 h-4 text-slate-400 transition-transform shrink-0 ${showVariantsPanel ? 'rotate-180' : ''}`} />
                </button>

                {showVariantsPanel && (
                  <div className="px-5 pb-5 pt-2 border-t border-slate-800 space-y-5">
                    {(editingPost as any)?.link_id && (
                      <div className="text-[11px] text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-xl px-3 py-2 font-mono">
                        Main Link ID: {(editingPost as any).link_id} — shared across every variant &amp; size below.
                      </div>
                    )}

                    {/* Top Showcase Controls */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-300 mb-1">Auto-Slide Speed</label>
                        <select
                          value={sliderIntervalMs}
                          onChange={(e) => setSliderIntervalMs(Number(e.target.value) || 0)}
                          className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100"
                        >
                          <option value={0}>Off (manual)</option>
                          <option value={1000}>1 second</option>
                          <option value={2000}>2 seconds</option>
                          <option value={3000}>3 seconds</option>
                          <option value={5000}>5 seconds</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-300 mb-1">Sold Badge (optional)</label>
                        <input
                          type="text"
                          placeholder="e.g. Sold 50+"
                          value={soldBadge}
                          onChange={(e) => setSoldBadge(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-300 mb-1">Stock Status</label>
                        <select
                          value={stockStatus}
                          onChange={(e) => setStockStatus(e.target.value as 'in_stock' | 'low_stock' | 'out_of_stock')}
                          className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100"
                        >
                          <option value="in_stock">In Stock</option>
                          <option value="low_stock">Low Stock</option>
                          <option value="out_of_stock">Out of Stock</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-300 mb-1">Advance Amount (0 = none)</label>
                        <input
                          type="number"
                          min="0"
                          step="1"
                          value={advanceAmount}
                          onChange={(e) => setAdvanceAmount(Math.max(0, Number(e.target.value) || 0))}
                          className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100"
                        />
                      </div>
                    </div>

                    {/* BD + International Custom Delivery Zones */}
                    <div className="space-y-3 border-t border-slate-800 pt-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h4 className="text-xs font-bold text-slate-200 uppercase tracking-wider">Delivery Zones — BD &amp; Custom (৳)</h4>
                        <button
                          type="button"
                          onClick={() => {
                            const existing = Array.isArray(deliveryZones.custom_zones) ? deliveryZones.custom_zones : [];
                            setDeliveryZones({
                              ...deliveryZones,
                              custom_zones: [...existing, { label: '', fee: 0 }],
                            });
                          }}
                          className="text-xs font-semibold text-cyan-300 hover:text-cyan-200 cursor-pointer"
                        >
                          + Add Zone
                        </button>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-[11px] text-slate-400 mb-1">Inside Dhaka</label>
                          <input
                            type="number"
                            min="0"
                            value={deliveryZones.inside_dhaka}
                            onChange={(e) => setDeliveryZones({ ...deliveryZones, inside_dhaka: Math.max(0, Number(e.target.value) || 0) })}
                            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-slate-400 mb-1">Sub-Dhaka</label>
                          <input
                            type="number"
                            min="0"
                            value={deliveryZones.sub_dhaka}
                            onChange={(e) => setDeliveryZones({ ...deliveryZones, sub_dhaka: Math.max(0, Number(e.target.value) || 0) })}
                            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-slate-400 mb-1">Outside Dhaka</label>
                          <input
                            type="number"
                            min="0"
                            value={deliveryZones.outside_dhaka}
                            onChange={(e) => setDeliveryZones({ ...deliveryZones, outside_dhaka: Math.max(0, Number(e.target.value) || 0) })}
                            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100"
                          />
                        </div>
                      </div>
                      {Array.isArray(deliveryZones.custom_zones) && deliveryZones.custom_zones.length > 0 && (
                        <div className="space-y-2 pt-1">
                          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Custom / International Zones</div>
                          {deliveryZones.custom_zones.map((cz, zi) => (
                            <div key={zi} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center bg-slate-950 p-2 rounded-xl border border-slate-800">
                              <input
                                type="text"
                                placeholder="Zone / Country name (e.g. UK, USA, Chattogram Express)"
                                value={cz.label}
                                onChange={(e) => {
                                  const next = [...(deliveryZones.custom_zones || [])];
                                  next[zi] = { ...next[zi], label: e.target.value };
                                  setDeliveryZones({ ...deliveryZones, custom_zones: next });
                                }}
                                className="sm:col-span-7 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100"
                              />
                              <input
                                type="number"
                                min="0"
                                placeholder="Fee"
                                value={cz.fee}
                                onChange={(e) => {
                                  const next = [...(deliveryZones.custom_zones || [])];
                                  next[zi] = { ...next[zi], fee: Math.max(0, Number(e.target.value) || 0) };
                                  setDeliveryZones({ ...deliveryZones, custom_zones: next });
                                }}
                                className="sm:col-span-3 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100"
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  const next = (deliveryZones.custom_zones || []).filter((_, i) => i !== zi);
                                  setDeliveryZones({ ...deliveryZones, custom_zones: next });
                                }}
                                className="sm:col-span-2 text-[11px] text-rose-300 hover:text-rose-200 cursor-pointer text-right pr-1"
                              >
                                Remove
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Variants Builder — Clean Collapsible Product / Variant Cards */}
                    <div className="space-y-3 border-t border-slate-800 pt-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="space-y-0.5">
                          <h4 className="text-xs font-bold text-slate-200 uppercase tracking-wider">Products &amp; Variants</h4>
                          <p className="text-[11px] text-slate-400">
                            Buyers can pick multiple items &amp; sizes with <span className="font-mono text-emerald-300">− [ 1 ] +</span> steppers and see a live total before checkout.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            const nextIdx = variantsList.length;
                            setVariantsList((prev) => [
                              ...prev,
                              {
                                id: `variant-${prev.length + 1}`,
                                label: '',
                                image_url: '',
                                sizes: [{ size: 'S' }, { size: 'M' }, { size: 'L' }, { size: 'XL' }],
                              },
                            ]);
                            setExpandedVariantIdx(nextIdx);
                          }}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer shrink-0"
                        >
                          + Add Product / Variant
                        </button>
                      </div>

                      {variantsList.length === 0 ? (
                        <div className="py-5 px-4 rounded-xl border border-dashed border-slate-800 bg-slate-950/60 text-center text-[11px] text-slate-400">
                          No variants added yet. Click <strong className="text-slate-200">+ Add Product / Variant</strong> to add colors, designs, sizes, and per-item stock.
                        </div>
                      ) : (
                        <div className="space-y-2.5">
                          {variantsList.map((variant, vi) => {
                            const isOpen = expandedVariantIdx === vi;
                            const sizesList = Array.isArray(variant.sizes) ? variant.sizes : [];
                            const sizesLabel = sizesList.map((s) => s.size).filter(Boolean).join(', ') || 'No sizes';
                            const knownStocks = sizesList.map((s) => s.stock).filter((st): st is number => typeof st === 'number' && Number.isFinite(st));
                            const totalStockLabel = knownStocks.length > 0
                              ? `Stock: ${knownStocks.reduce((sum, n) => sum + Math.max(0, n), 0)}`
                              : 'Stock: Open';
                            const displayPrice = variant.price !== undefined && Number.isFinite(Number(variant.price))
                              ? `৳${variant.price}`
                              : (Number(postPrice) > 0 ? `৳${postPrice} (base)` : 'Base price');
                            return (
                              <div key={vi} className="rounded-xl bg-slate-950 border border-slate-800 overflow-hidden">
                                {/* Collapsible Variant Card Header */}
                                <div className="px-3.5 py-2.5 flex items-center gap-3 hover:bg-slate-900/60 transition-colors">
                                  <button
                                    type="button"
                                    onClick={() => setExpandedVariantIdx((prev) => (prev === vi ? null : vi))}
                                    className="flex-1 min-w-0 flex items-center gap-3 text-left cursor-pointer"
                                  >
                                    {variant.image_url && safeHttpsUrl(variant.image_url) ? (
                                      <img src={variant.image_url} alt={variant.label || `Variant ${vi + 1}`} className="w-10 h-10 rounded-lg object-cover border border-slate-700 shrink-0" />
                                    ) : (
                                      <div className="w-10 h-10 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-center text-slate-500 shrink-0">
                                        <Box className="w-4 h-4" />
                                      </div>
                                    )}
                                    <div className="min-w-0 flex-1">
                                      <div className="text-xs font-bold text-slate-100 truncate">
                                        {variant.label.trim() || `Variant #${vi + 1}`}
                                      </div>
                                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-400">
                                        <span className="text-emerald-400 font-semibold">{displayPrice}</span>
                                        <span>· {totalStockLabel}</span>
                                        <span className="truncate">· Sizes: {sizesLabel}</span>
                                      </div>
                                    </div>
                                    <ChevronDown className={`w-4 h-4 text-slate-400 transition-transform shrink-0 ${isOpen ? 'rotate-180' : ''}`} />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setVariantsList((prev) => prev.filter((_, i) => i !== vi));
                                      setExpandedVariantIdx((prev) => (prev === vi ? null : (prev !== null && prev > vi ? prev - 1 : prev)));
                                      if (croppingVariantIdx === vi) setCroppingVariantIdx(null);
                                    }}
                                    className="px-2 py-1 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 text-[11px] font-semibold cursor-pointer shrink-0"
                                    title="Remove variant"
                                  >
                                    Remove
                                  </button>
                                </div>

                                {/* Expanded Variant Editor */}
                                {isOpen && (
                                  <div className="px-3.5 pb-3.5 pt-2.5 border-t border-slate-800/80 space-y-3">
                                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                                      <div className="sm:col-span-5">
                                        <label className="block text-[11px] font-medium text-slate-300 mb-1">Name</label>
                                        <input
                                          type="text"
                                          placeholder="e.g. Navy Blue Cotton Panjabi"
                                          value={variant.label}
                                          onChange={(e) => {
                                            const next = [...variantsList];
                                            next[vi] = {
                                              ...next[vi],
                                              label: e.target.value,
                                              id: next[vi].id && !next[vi].id.startsWith('variant-')
                                                ? next[vi].id
                                                : e.target.value.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || `variant-${vi + 1}`,
                                            };
                                            setVariantsList(next);
                                          }}
                                          className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100"
                                        />
                                      </div>
                                      <div className="sm:col-span-3">
                                        <label className="block text-[11px] font-medium text-slate-300 mb-1">Price (blank = base)</label>
                                        <input
                                          type="number"
                                          min="0"
                                          placeholder={String(postPrice || 0)}
                                          value={variant.price ?? ''}
                                          onChange={(e) => {
                                            const next = [...variantsList];
                                            next[vi] = { ...next[vi], price: e.target.value === '' ? undefined : Math.max(0, Number(e.target.value) || 0) };
                                            setVariantsList(next);
                                          }}
                                          className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100"
                                        />
                                      </div>
                                      <div className="sm:col-span-4">
                                        <label className="block text-[11px] font-medium text-slate-300 mb-1">Sizes (e.g. S, M, L, XL)</label>
                                        <input
                                          type="text"
                                          placeholder="S, M, L, XL"
                                          value={sizesList.map((s) => s.size).filter(Boolean).join(', ')}
                                          onChange={(e) => {
                                            const labels = e.target.value.split(',').map((s) => s.trim()).filter(Boolean);
                                            const next = [...variantsList];
                                            const existingByLabel = new Map(sizesList.map((s) => [s.size.toLowerCase(), s]));
                                            next[vi] = {
                                              ...next[vi],
                                              sizes: labels.map((lbl) => existingByLabel.get(lbl.toLowerCase()) || { size: lbl }),
                                            };
                                            setVariantsList(next);
                                          }}
                                          className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100"
                                        />
                                      </div>
                                    </div>

                                    {/* Variant Image + Upload + Crop toggle */}
                                    <div className="space-y-2">
                                      <label className="block text-[11px] font-medium text-slate-300">Variant Image</label>
                                      <div className="flex flex-wrap gap-2">
                                        <input
                                          type="url"
                                          placeholder="https://... (or click Upload)"
                                          value={variant.image_url}
                                          onChange={(e) => {
                                            const next = [...variantsList];
                                            next[vi] = { ...next[vi], image_url: e.target.value };
                                            setVariantsList(next);
                                          }}
                                          className="flex-1 min-w-[180px] px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-xs text-slate-100 font-mono"
                                        />
                                        {ncIsSiteConfigured(siteSettings as any) && (
                                          <label className="px-3 py-2 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-300 border border-indigo-500/30 text-[11px] font-semibold cursor-pointer shrink-0">
                                            {uploadingVariantIdx === vi ? 'Uploading...' : 'Upload'}
                                            <input
                                              type="file"
                                              accept="image/jpeg,image/png,image/webp"
                                              className="hidden"
                                              onChange={async (e) => {
                                                const file = e.target.files?.[0];
                                                if (!file) return;
                                                setUploadingVariantIdx(vi);
                                                try {
                                                  const up = await ncUploadFile(siteSettings as any, file);
                                                  if (up.ok && up.data?.url) {
                                                    const next = [...variantsList];
                                                    next[vi] = { ...next[vi], image_url: up.data.url };
                                                    setVariantsList(next);
                                                  } else {
                                                    showNotice(up.data?.message || 'Variant image upload failed.');
                                                  }
                                                } finally {
                                                  setUploadingVariantIdx(null);
                                                  e.target.value = '';
                                                }
                                              }}
                                            />
                                          </label>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() => setCroppingVariantIdx((prev) => (prev === vi ? null : vi))}
                                          className={`px-3 py-2 rounded-lg border text-[11px] font-semibold cursor-pointer shrink-0 ${
                                            croppingVariantIdx === vi
                                              ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                                              : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700'
                                          }`}
                                        >
                                          {croppingVariantIdx === vi ? 'Close Crop' : 'Crop'}
                                        </button>
                                      </div>
                                      {croppingVariantIdx === vi && (
                                        <div className="pt-2">
                                          <ShapeShifterUploader
                                            site={siteSettings as any}
                                            folder="variants"
                                            initialImageUrl={safeHttpsUrl(variant.image_url)}
                                            onUploaded={({ url }: any) => {
                                              if (!url || String(url).startsWith('data:')) {
                                                showNotice('Shape preview updated. Configure storage to save cropped variant PNGs.');
                                                return;
                                              }
                                              const prevUrl = variantsList[vi]?.image_url || '';
                                              setVariantsList((prev) => prev.map((item, idx) => (idx === vi ? { ...item, image_url: url } : item)));
                                              setLastCroppedVariant({ idx: vi, url, label: variant.label || `Variant ${vi + 1}` });
                                              if (prevUrl && postContent.includes(prevUrl)) {
                                                setPostContent((prev) => prev.split(prevUrl).join(url));
                                              }
                                              setCroppingVariantIdx(null);
                                              showNotice('Cropped variant PNG saved — click "Insert into Post" to place it inside the post body.');
                                            }}
                                          />
                                        </div>
                                      )}
                                      {lastCroppedVariant && lastCroppedVariant.idx === vi && safeHttpsUrl(lastCroppedVariant.url) && (
                                        <div className="pt-1 flex items-center gap-2">
                                          <button
                                            type="button"
                                            onClick={() => {
                                              const safeUrl = safeHttpsUrl(lastCroppedVariant.url);
                                              if (!safeUrl) return;
                                              const snippet = `<img src="${safeUrl}" alt="${lastCroppedVariant.label.replace(/"/g, '&quot;')}" style="width:100%;max-width:100%;height:auto;border-radius:12px;display:block;margin:12px auto;" />`;
                                              setPostContent((prev) => {
                                                const base = prev.trimEnd();
                                                return base ? `${base}\n\n${snippet}\n\n` : `${snippet}\n\n`;
                                              });
                                              setLastCroppedVariant(null);
                                              showNotice('Cropped variant PNG inserted into Visual Editor & Full Post Preview.');
                                            }}
                                            className="px-2.5 py-1 rounded-md bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/35 text-emerald-300 text-[10px] font-bold cursor-pointer"
                                          >
                                            Insert into Post
                                          </button>
                                        </div>
                                      )}
                                    </div>

                                    {/* Per-size Stock & Optional Price Override */}
                                    <div className="space-y-1.5 pt-2 border-t border-slate-800/80">
                                      <div className="flex items-center justify-between">
                                        <span className="text-[11px] font-medium text-slate-400">Stock &amp; price per size (optional)</span>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            const next = [...variantsList];
                                            next[vi] = { ...next[vi], sizes: [...sizesList, { size: '' }] };
                                            setVariantsList(next);
                                          }}
                                          className="text-[11px] font-semibold text-cyan-300 hover:text-cyan-200 cursor-pointer"
                                        >
                                          + Add Size Row
                                        </button>
                                      </div>
                                      <div className="flex flex-wrap gap-2">
                                        {sizesList.map((sz, si) => (
                                          <div key={si} className="flex items-center gap-1.5 px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-800">
                                            <input
                                              type="text"
                                              placeholder="Size"
                                              value={sz.size}
                                              onChange={(e) => {
                                                const next = [...variantsList];
                                                const nextSizes = [...next[vi].sizes];
                                                nextSizes[si] = { ...nextSizes[si], size: e.target.value };
                                                next[vi] = { ...next[vi], sizes: nextSizes };
                                                setVariantsList(next);
                                              }}
                                              className="w-14 px-1.5 py-1 rounded bg-slate-950 border border-slate-700 text-[11px] text-slate-100"
                                            />
                                            <input
                                              type="number"
                                              min="0"
                                              placeholder="Price"
                                              value={sz.price_override ?? ''}
                                              onChange={(e) => {
                                                const next = [...variantsList];
                                                const nextSizes = [...next[vi].sizes];
                                                nextSizes[si] = { ...nextSizes[si], price_override: e.target.value === '' ? undefined : Math.max(0, Number(e.target.value) || 0) };
                                                next[vi] = { ...next[vi], sizes: nextSizes };
                                                setVariantsList(next);
                                              }}
                                              className="w-16 px-1.5 py-1 rounded bg-slate-950 border border-slate-700 text-[11px] text-slate-100"
                                            />
                                            <input
                                              type="number"
                                              min="-1"
                                              placeholder="Stock"
                                              value={sz.stock ?? ''}
                                              onChange={(e) => {
                                                const next = [...variantsList];
                                                const nextSizes = [...next[vi].sizes];
                                                nextSizes[si] = { ...nextSizes[si], stock: e.target.value === '' ? undefined : Math.trunc(Number(e.target.value)) };
                                                next[vi] = { ...next[vi], sizes: nextSizes };
                                                setVariantsList(next);
                                              }}
                                              className="w-14 px-1.5 py-1 rounded bg-slate-950 border border-slate-700 text-[11px] text-slate-100"
                                            />
                                            <button
                                              type="button"
                                              onClick={() => {
                                                const next = [...variantsList];
                                                next[vi] = { ...next[vi], sizes: next[vi].sizes.filter((_, idx) => idx !== si) };
                                                setVariantsList(next);
                                              }}
                                              className="text-rose-400 hover:text-rose-300 text-xs px-1 cursor-pointer"
                                              title="Remove size"
                                            >
                                              ×
                                            </button>
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* Accordions */}
                    <div className="space-y-3 border-t border-slate-800 pt-4">
                      <div className="flex items-center justify-between">
                        <h4 className="text-xs font-bold text-slate-200 uppercase tracking-wider">Storefront Accordions</h4>
                        <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={showTrustAccordion}
                            onChange={(e) => setShowTrustAccordion(e.target.checked)}
                            className="accent-emerald-500"
                          />
                          Show &ldquo;Why Trust Us&rdquo;
                        </label>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] text-slate-400 mb-1">Product Details</label>
                          <textarea
                            rows={3}
                            placeholder="100% Cotton Oxford Fabric, GSM 180..."
                            value={productDetailsText}
                            onChange={(e) => setProductDetailsText(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-slate-400 mb-1">Trust Points (one per line)</label>
                          <textarea
                            rows={3}
                            placeholder={'Cash on delivery available\n7-day easy exchange\nVerified quality check'}
                            value={trustPointsText}
                            onChange={(e) => setTrustPointsText(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-slate-400 mb-1">Order Instructions</label>
                          <textarea
                            rows={2}
                            placeholder="Pick color & size, add multiple items, select delivery zone..."
                            value={orderInstructionsText}
                            onChange={(e) => setOrderInstructionsText(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] text-slate-400 mb-1">Order Video URL (https://)</label>
                          <input
                            type="url"
                            placeholder="https://..."
                            value={orderVideoUrl}
                            onChange={(e) => setOrderVideoUrl(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-700 text-xs text-slate-100 font-mono"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </form>
        )}
      </div>

      {/* Interactive SEO Guide Modal */}
      {activeGuideModal && (
        <div className="fixed inset-0 z-[999999] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-2xl relative">
            <button
              onClick={() => setActiveGuideModal(null)}
              className="absolute top-4 right-4 p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-start gap-3">
              <div className="p-2.5 rounded-xl bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 shrink-0">
                <BookOpen className="w-5 h-5" />
              </div>
              <div className="pr-8">
                <h3 className="text-base font-bold text-white leading-snug">{activeGuideModal.title}</h3>
                <p className="text-xs text-indigo-300 mt-0.5">{activeGuideModal.subtitle}</p>
              </div>
            </div>

            <div className="space-y-3.5 text-xs text-slate-300">
              {/* Why needed */}
              <div className="p-3 rounded-xl bg-slate-950/80 border border-slate-800 space-y-1">
                <span className="text-[11px] font-bold text-indigo-400 uppercase tracking-wider block">
                  🎯 কেন এটি পূরণ করবেন?
                </span>
                <p className="leading-relaxed text-slate-300">{activeGuideModal.whyNeeded}</p>
              </div>

              {/* How to write */}
              <div className="p-3 rounded-xl bg-slate-950/80 border border-slate-800 space-y-1">
                <span className="text-[11px] font-bold text-emerald-400 uppercase tracking-wider block">
                  ✍️ কীভাবে লিখবেন?
                </span>
                <p className="leading-relaxed text-slate-300 whitespace-pre-line">{activeGuideModal.howToWrite}</p>
              </div>

              {/* Examples */}
              {activeGuideModal.examples && activeGuideModal.examples.length > 0 && (
                <div className="p-3 rounded-xl bg-slate-950/80 border border-slate-800 space-y-1.5">
                  <span className="text-[11px] font-bold text-amber-400 uppercase tracking-wider block">
                    🌟 বাস্তব উদাহরণ (Examples)
                  </span>
                  <div className="space-y-1">
                    {activeGuideModal.examples.map((ex, i) => (
                      <div key={i} className="p-1.5 rounded bg-slate-900 border border-slate-800 font-mono text-[11px] text-slate-200">
                        {ex}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Tips */}
              <div className="p-3 rounded-xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-200 text-[11px] leading-relaxed flex items-start gap-2">
                <Sparkles className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
                <div>
                  <strong>প্রো-টিপস:</strong> {activeGuideModal.tips}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setActiveGuideModal(null)}
              className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs shadow-md shadow-indigo-600/30 transition-all cursor-pointer"
            >
              বুঝেছি, ধন্যবাদ!
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminPanel;
