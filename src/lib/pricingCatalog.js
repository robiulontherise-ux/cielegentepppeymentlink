/**
 * Unified Social Agent & EdTech Media Pricing Catalog
 * Single source of truth for both landing page (EmailLogin.jsx) and Service & Billing tab.
 *
 * Conversion rule: 1 USD = 125 BDT. Plain BDT rounding rounds UP to the
 * next multiple of 5 (never decimals, never *99): e.g. 499->500, 125.4->130, 125->125.
 */

export const USD_TO_BDT = 125;
export const USD_TO_BDT_RATE = USD_TO_BDT;

export function roundPlainBdt(raw) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return 0;
  // Guard floating-point artifacts like 4.00 * 125 = 500.00000000000006
  const clean = Math.round(value * 1e6) / 1e6;
  return Math.ceil(clean / 5) * 5;
}

export function usdToBdt(usd) {
  const value = Number(usd);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return roundPlainBdt(value * USD_TO_BDT);
}

export function bdtToUsd(bdt) {
  const value = Number(bdt);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round((value / USD_TO_BDT) * 100) / 100;
}

export function formatBdt(amount) {
  return `৳${new Intl.NumberFormat('bn-BD').format(roundPlainBdt(amount))}`;
}

export function formatUsd(amount) {
  const n = Number(amount);
  const safe = Number.isFinite(n) && n > 0 ? n : 0;
  return `$${safe.toFixed(2)}`;
}

// Legacy constant kept only for backwards-compatible imports (no per-channel fee charged).
export const EXTRA_CHANNEL_PRICE_USD = 0;

export const NOCODE_WEBSITE_FEATURES = Object.freeze([
  'Unlimited Visitors',
  'Unlimited Authentication (Email + Telegram Login)',
  'Unlimited Posts',
  'Free Subdomain & Custom Domain Ready',
  'Built-in CMS (embedded fast storefront)',
]);

export const SOCIAL_AGENT_PLANS = {
  ecommerce: {
    label: 'F & E-Commerce',
    subtitle: 'Physical product businesses',
    base: {
      title: 'Social AI Bot (Base)',
      description: 'Unlimited channels, ৩,০০০ AI reply credits / 30 days ও smart product catalog',
      priceUsd: 4.0, // ৳500
    },
    audience:
      'Facebook, website বা inbox থেকে physical product বিক্রি করেন—তাদের জন্য multi-variant cart, order, courier automation, clickable PDF invoice ও /report support এবং TeleSales এক workflow-এ।',
    orderModes: [
      ['cod', 'Full COD Mode', 'শুধু নাম-ঠিকানা নিয়ে multi-variant cart ও Full COD order', 0],
      ['link', 'Payment Link Mode', 'Advance / delivery charge + Full COD, courier automation, clickable PDF invoice ও /report support. Custom Website API Calls Supported — connect your own website securely with your brand API key.', 3.2], // ৳400
    ],
    options: [
      ['socialCapi', 'Social Server-Side CAPI (100K Events / 30 Days)', 'Unlimited channels · 100,000 event credits / 30 days · Requires active Social Bot Automation', 4.8], // ৳600
      ['nocodeWebsite', 'No-Code Website', 'Unlimited Visitors · Unlimited Customer Auth · Unlimited Posts · Free Subdomain & Custom Domain Ready · Built-in CMS', 4.0], // ৳500
      ['sitePayment', 'Site Payment', 'Payment Link বা custom-website API checkout, MFS ও local gateway-ready flow, clickable PDF invoice ও /report support. Custom Website API Calls Supported.', 4.0], // ৳500
      ['cname', 'Site CNAME Edge Cache', 'Custom domain caching ও faster page load', 2.4], // ৳300
      ['siteCapi', 'Site Server-Side CAPI (100K Events / 30 Days)', 'Unlimited channels · 100,000 event credits / 30 days — website purchase event Meta ও TikTok-এ পাঠাবে', 4.8], // ৳600
      ['extraCapiEvents', 'Extra CAPI Events (+100K Credits)', 'মাসিক CAPI কোটায় অতিরিক্ত 100,000 event credits যোগ হবে', 2.4], // ৳300
      ['extraCredits', 'Extra AI Reply Credits (+3,000 Credits)', 'প্রতি pack-এ অতিরিক্ত ৩,০০০ AI reply credits (top-up in Service & Billing)', 1.6], // ৳200
    ],
    sections: [
      ['Site Section', 'No-Code Website, Site Payment (custom-website API checkout), CNAME Edge Cache ও Site CAPI'],
      ['Social Section', 'Social AI Bot (Unlimited Channels), Order Mode (Full COD / Payment Link), Social CAPI ও Extra Credits'],
    ],
  },
  digital: {
    label: 'Digital & Course (EdTech)',
    subtitle: 'Digital product, recorded course & live class businesses',
    base: {
      title: 'Digital Social AI Agent (Base)',
      description: 'Unlimited channels, ৩,০০০ AI reply credits / 30 days, catalog এবং Telegram automation (one-time invite links), PDF files, Google Drive links ও digital download links (Payment Link-এর সাথে ফ্রি)',
      priceUsd: 6.4, // ৳800
    },
    audience:
      'Course, membership, recorded video, live class বা digital product বিক্রি করেন—তাদের জন্য Payment Link, custom-website API payment integration ও paid-only digital delivery (Telegram automation incl. one-time invite links, PDF files, Google Drive links ও download links included free)।',
    orderModes: [
      ['none', 'Base / Without Payment Link', 'Social catalog ও chat-only setup (Payment Link ছাড়া)', 0],
      ['link', 'Payment Link Mode', 'Payment Link + Telegram automation (one-time invite links), PDF files, Google Drive ও digital download links (included free). Custom Website API Calls Supported — connect your own website securely with your brand API key.', 3.2], // ৳400
    ],
    options: [
      ['socialCapi', 'Social Server-Side CAPI (100K Events / 30 Days)', 'Unlimited channels · 100,000 event credits / 30 days · Requires active Social Bot Automation', 4.8], // ৳600
      ['nocodeWebsite', 'No-Code Website', 'Unlimited Visitors · Unlimited Auth (Email + Telegram) · Unlimited Posts · Free Subdomain & Custom Domain Ready · Built-in CMS', 4.0], // ৳500
      ['sitePayment', 'Site Payment', 'Payment Link বা custom-website API payment integration — Telegram automation (one-time invite links), PDF files, Google Drive ও digital download links included free. Custom Website API Calls Supported.', 4.0], // ৳500
      ['cname', 'Site CNAME Edge Cache', 'Custom domain caching ও super-fast load', 2.4], // ৳300
      ['siteCapi', 'Site Server-Side CAPI (100K Events / 30 Days)', 'Unlimited channels · 100,000 event credits / 30 days — website ও course purchase event Meta ও TikTok-এ পাঠাবে', 4.8], // ৳600
      ['extraCapiEvents', 'Extra CAPI Events (+100K Credits)', 'মাসিক CAPI কোটায় অতিরিক্ত 100,000 event credits যোগ হবে', 2.4], // ৳300
      ['extraCredits', 'Extra AI Reply Credits (+3,000 Credits)', 'প্রতি pack-এ অতিরিক্ত ৩,০০০ AI reply credits (top-up in Service & Billing)', 1.6], // ৳200
    ],
    sections: [
      ['Site Section', 'No-Code Website, Site Payment (Payment Link + API integration), Free Digital Delivery (Telegram one-time invites, PDF, Drive, download links), CNAME Edge Cache ও Site CAPI'],
      ['Social Section', 'Digital Social Agent (Unlimited Channels), Payment Link (free digital delivery included), Social CAPI ও Extra Credits'],
    ],
  },
};

export const CLOUDFLARE_MEDIA_RATES = {
  // Cloudflare wholesale cost (USD)
  cf: {
    streamStoragePerMinUsd: 0.005, // $5.00 per 1,000 stored mins / month
    streamDeliveryPerMinUsd: 0.001, // $1.00 per 1,000 watched mins
    liveAvPerParticipantMinUsd: 0.002, // RealtimeKit Audio/Video after 10k free mins/mo
    liveAudioPerParticipantMinUsd: 0.0005, // RealtimeKit Audio-Only after 10k free mins/mo
    liveBroadcastPerViewerMinUsd: 0.001, // Stream Live one-way passive broadcast
    liveRecordExportPerMinUsd: 0.01, // RealtimeKit recording / HLS export after 100 free mins/mo
  },
  // Our platform client rate (USD) — transparent sustainable margin
  client: {
    streamStoragePerMinUsd: 0.01, // $10.00 per 1,000 stored mins / month (2x, 50% margin)
    streamDeliveryPerMinUsd: 0.002, // $2.00 per 1,000 watched mins (৳250 / 1k min, 50% margin)
    liveAvPerParticipantMinUsd: 0.0022, // $2.20 per 1,000 participant-mins (৳0.275/min, 10% markup)
    liveAudioPerParticipantMinUsd: 0.001, // $1.00 per 1,000 participant-mins (50% margin)
    liveBroadcastPerViewerMinUsd: 0.002, // $2.00 per 1,000 viewer-mins (50% margin)
    liveRecordExportPerMinUsd: 0.015, // $15.00 per 1,000 export mins (33% margin)
  },
  freeAllowances: {
    realtimeKitParticipantMinsPerMonth: 10000,
    realtimeKitExportMinsPerMonth: 100,
  },
};

export const EDTECH_STORAGE_PACKS = [
  { id: 'starter', label: 'Starter', mins: 500, hours: '8.3 hrs', cfUsd: 2.5, clientUsd: 5.0 },
  { id: 'growth', label: 'Growth', mins: 1000, hours: '16.6 hrs', cfUsd: 5.0, clientUsd: 10.0 },
  { id: 'pro', label: 'Pro Academy', mins: 3000, hours: '50 hrs', cfUsd: 15.0, clientUsd: 27.0 },
  { id: 'scale', label: 'Scale Institute', mins: 10000, hours: '166 hrs', cfUsd: 50.0, clientUsd: 85.0 },
];

// Unified client-facing Live Class rate (editable from SuperAdmin).
export const LIVE_CLASS_RATE = Object.freeze({
  usdPerParticipantMin: 0.0022,
  bdtPerParticipantMin: 0.275,
  maxViewers: 5000,
  maxSpeakers: 20,
  defaultStudents: 10,
  defaultDurationMins: 60,
});

export const LIVE_TOPUP_MIN_MINUTES = 100;
export const LIVE_TOPUP_MAX_MINUTES = 1000000;

export function computeLiveTopupAmount(minutes, rate = null) {
  const safeMins = Math.max(0, Math.round(Number(minutes) || 0));
  const usdRate = Number.isFinite(Number(rate?.usd_per_participant_min)) && Number(rate?.usd_per_participant_min) > 0
    ? Number(rate.usd_per_participant_min)
    : (Number.isFinite(Number(rate?.usdPerParticipantMin)) && Number(rate?.usdPerParticipantMin) > 0
      ? Number(rate.usdPerParticipantMin)
      : LIVE_CLASS_RATE.usdPerParticipantMin);
  const bdtRate = Number.isFinite(Number(rate?.bdt_per_participant_min)) && Number(rate?.bdt_per_participant_min) > 0
    ? Number(rate.bdt_per_participant_min)
    : (Number.isFinite(Number(rate?.bdtPerParticipantMin)) && Number(rate?.bdtPerParticipantMin) > 0
      ? Number(rate.bdtPerParticipantMin)
      : LIVE_CLASS_RATE.bdtPerParticipantMin);
  return {
    minutes: safeMins,
    usd: Math.round(safeMins * usdRate * 100) / 100,
    bdt: Math.round(safeMins * bdtRate * 1000) / 1000,
  };
}

export const DEFAULT_LIVE_TOPUP_PACKAGES = Object.freeze([
  { id: 'live-600', name: 'Live class 600 min', minutes: 600, price: 1.32, price_bdt: 165 },
  { id: 'live-2000', name: 'Live class 2,000 min', minutes: 2000, price: 4.4, price_bdt: 550 },
  { id: 'live-6000', name: 'Live class 6,000 min', minutes: 6000, price: 13.2, price_bdt: 1650 },
]);

// Recorded Video Upload Storage plans (GB-based).
// Unlimited students, unlimited views, no view limit. 1 USD = 125 BDT.
export const EDTECH_R2_STORAGE_PLANS = [
  {
    id: 'edtech_r2_storage_10gb',
    label: '10 GB',
    name: 'Recorded Video Upload Storage (10 GB)',
    storageGb: 10,
    priceUsd: 16.0,
    priceBdt: usdToBdt(16.0), // ৳2,000
    currency: 'BDT',
    periodDays: 30,
    studentLimit: null,
    summary: 'Unlimited Students · Unlimited Views · No View Limit',
  },
  {
    id: 'edtech_r2_storage_50gb',
    label: '50 GB',
    name: 'Recorded Video Upload Storage (50 GB)',
    storageGb: 50,
    priceUsd: 80.0,
    priceBdt: usdToBdt(80.0), // ৳10,000
    currency: 'BDT',
    periodDays: 30,
    studentLimit: null,
    summary: 'Unlimited Students · Unlimited Views · No View Limit',
  },
  {
    id: 'edtech_r2_storage_100gb',
    label: '100 GB',
    name: 'Recorded Video Upload Storage (100 GB)',
    storageGb: 100,
    priceUsd: 160.0,
    priceBdt: usdToBdt(160.0), // ৳20,000
    currency: 'BDT',
    periodDays: 30,
    studentLimit: null,
    summary: 'Unlimited Students · Unlimited Views · No View Limit',
  },
];

export const EDTECH_LIVE_MODES = [
  {
    id: 'interactive_av',
    label: 'Interactive Video Call (20+ Live)',
    shortLabel: 'A/V Call',
    banglaNote: 'একসাথে ২০+ জন ক্যামেরা/মাইকে কথা, স্ক্রিন শেয়ার ও পোল',
    cfRate: CLOUDFLARE_MEDIA_RATES.cf.liveAvPerParticipantMinUsd,
    clientRate: CLOUDFLARE_MEDIA_RATES.client.liveAvPerParticipantMinUsd,
  },
  {
    id: 'audio_only',
    label: 'Audio-Only Classroom',
    shortLabel: 'Audio Only',
    banglaNote: 'শুধু ভয়েস ক্লাস + স্ক্রিন/পোল — খরচ ৪ গুণ কম',
    cfRate: CLOUDFLARE_MEDIA_RATES.cf.liveAudioPerParticipantMinUsd,
    clientRate: CLOUDFLARE_MEDIA_RATES.client.liveAudioPerParticipantMinUsd,
  },
  {
    id: 'broadcast',
    label: 'Stream Live Broadcast (100s–1,000s)',
    shortLabel: 'Broadcast',
    banglaNote: 'টিচার লাইভ করবেন, শত/হাজার স্টুডেন্ট দেখবে (YouTube Live-এর মতো)',
    cfRate: CLOUDFLARE_MEDIA_RATES.cf.liveBroadcastPerViewerMinUsd,
    clientRate: CLOUDFLARE_MEDIA_RATES.client.liveBroadcastPerViewerMinUsd,
  },
];

export const EDTECH_PRESET_SCENARIOS = [
  {
    name: '20 জন × 60 মিনিট (A/V কল)',
    detail: '২০ জন একসাথে ভিডিও কলে কথা, স্ক্রিন শেয়ার ও পোল',
    mode: 'interactive_av',
    participants: 20,
    durationMins: 60,
  },
  {
    name: '50 জন × 60 মিনিট (Webinar A/V)',
    detail: 'স্টেজে টিচার + Q&A, বাকিদের পোল/চ্যাট ও স্টেজ রিকোয়েস্ট',
    mode: 'interactive_av',
    participants: 50,
    durationMins: 60,
  },
  {
    name: '100 জন × 60 মিনিট (Audio ক্লাস)',
    detail: 'অডিও + চ্যাট + পোল — কম খরচে বড় ব্যাচ',
    mode: 'audio_only',
    participants: 100,
    durationMins: 60,
  },
  {
    name: '500 জন × 60 মিনিট (Stream Live)',
    detail: 'টিচার ব্রডকাস্ট করবেন, ৫০০ জন বাফারিং ছাড়া দেখবে',
    mode: 'broadcast',
    participants: 500,
    durationMins: 60,
  },
];

function findStoragePricing(storageMins) {
  const exact = EDTECH_STORAGE_PACKS.find((p) => p.mins === storageMins);
  if (exact) return { cfUsd: exact.cfUsd, clientUsd: exact.clientUsd };
  return {
    cfUsd: storageMins * CLOUDFLARE_MEDIA_RATES.cf.streamStoragePerMinUsd,
    clientUsd: storageMins * CLOUDFLARE_MEDIA_RATES.client.streamStoragePerMinUsd,
  };
}

export function calculateEdTechCosts({
  storageMins = 1000,
  students = 50,
  watchMinsPerStudent = 120,
  liveSessions = 4,
  liveDurationMins = 60,
  liveParticipants = 20,
  liveMode = 'interactive_av',
  recordLive = false,
} = {}) {
  const safeStorage = Math.max(0, Number(storageMins) || 0);
  const safeStudents = Math.max(0, Number(students) || 0);
  const safeWatchPerStudent = Math.max(0, Number(watchMinsPerStudent) || 0);
  const safeSessions = Math.max(0, Number(liveSessions) || 0);
  const safeDuration = Math.max(0, Number(liveDurationMins) || 0);
  const safeParticipants = Math.max(0, Number(liveParticipants) || 0);

  const storagePricing = findStoragePricing(safeStorage);
  const recordedWatchMins = safeStudents * safeWatchPerStudent;
  const recordedWatchCfUsd = recordedWatchMins * CLOUDFLARE_MEDIA_RATES.cf.streamDeliveryPerMinUsd;
  const recordedWatchClientUsd = recordedWatchMins * CLOUDFLARE_MEDIA_RATES.client.streamDeliveryPerMinUsd;

  const modeObj = EDTECH_LIVE_MODES.find((m) => m.id === liveMode) || EDTECH_LIVE_MODES[0];
  const liveTotalMins = safeSessions * safeDuration;
  const liveParticipantMins = liveTotalMins * safeParticipants;
  const liveCfUsd = liveParticipantMins * modeObj.cfRate;
  const liveClientUsd = liveParticipantMins * modeObj.clientRate;

  const liveRecordCfUsd = recordLive ? liveTotalMins * CLOUDFLARE_MEDIA_RATES.cf.liveRecordExportPerMinUsd : 0;
  const liveRecordClientUsd = recordLive ? liveTotalMins * CLOUDFLARE_MEDIA_RATES.client.liveRecordExportPerMinUsd : 0;

  const totalCfUsd = storagePricing.cfUsd + recordedWatchCfUsd + liveCfUsd + liveRecordCfUsd;
  const totalClientUsd = storagePricing.clientUsd + recordedWatchClientUsd + liveClientUsd + liveRecordClientUsd;
  const profitUsd = Math.max(0, totalClientUsd - totalCfUsd);
  const marginPct = totalClientUsd > 0 ? Math.round((profitUsd / totalClientUsd) * 100) : 0;

  return {
    storageMins: safeStorage,
    recordedStorageCfUsd: storagePricing.cfUsd,
    recordedStorageClientUsd: storagePricing.clientUsd,
    recordedStorageClientBdt: usdToBdt(storagePricing.clientUsd),

    recordedWatchMins,
    recordedWatchCfUsd,
    recordedWatchClientUsd,
    recordedWatchClientBdt: usdToBdt(recordedWatchClientUsd),

    liveMode: modeObj,
    liveTotalMins,
    liveParticipantMins,
    liveCfUsd,
    liveClientUsd,
    liveClientBdt: usdToBdt(liveClientUsd),

    liveRecordCfUsd,
    liveRecordClientUsd,
    liveRecordClientBdt: usdToBdt(liveRecordClientUsd),

    totalCfUsd,
    totalCfBdt: usdToBdt(totalCfUsd),
    totalClientUsd,
    totalClientBdt: usdToBdt(totalClientUsd),
    profitUsd,
    profitBdt: usdToBdt(profitUsd),
    marginPct,
  };
}

// ---------------------------------------------------------------------------
// Plain BDT platform catalogue (Super Admin mirror). The Worker always re-reads
// `platform:pricing` from KV; this list is the browser-side reference only.
// Base prices are USD * 125 rounded to plain multiples of 5 (never *99).
// ---------------------------------------------------------------------------

export const PRICING_CURRENCY = 'BDT';
export const PRICING_PERIOD_DAYS = 30;

export const PLATFORM_SERVICES = [
  { id: 'social_bot_base', name: 'Social Bot Base (Unlimited Channels · 3,000 AI Credits)', price: 500, priceUsd: 4.0, currency: 'BDT', category: 'common', billingUnit: 'monthly_credits', includedCredits: 3000, unlimitedChannels: true, days: 30, visible: true },
  { id: 'order_mode_full_cod', name: 'Full COD Order Mode', price: 0, priceUsd: 0, currency: 'BDT', category: 'ecommerce', visible: true },
  { id: 'order_mode_payment_link', name: 'Payment Link Order Mode', price: 400, priceUsd: 3.2, currency: 'BDT', category: 'common', visible: true },
  { id: 'social_capi', name: 'Social CAPI (100K Events / 30 Days · Unlimited Channels)', price: 600, priceUsd: 4.8, currency: 'BDT', category: 'common', billingUnit: 'monthly_credits', includedCredits: 100000, eventQuota: 100000, unlimitedChannels: true, days: 30, visible: true },
  { id: 'extra_channel', name: 'Extra Channel (Legacy — Channels Unlimited)', price: 0, priceUsd: 0, currency: 'BDT', category: 'common', visible: false, available: false, legacy: true },
  { id: 'extra_ai_credits_3k', name: 'Extra 3K AI Reply Credits (Top-Up Pack)', price: 200, priceUsd: 1.6, currency: 'BDT', category: 'common', billingUnit: 'credit_pack', includedCredits: 3000, days: 30, visible: true },
  { id: 'extra_notify_credits_1k', name: 'Extra 1K Notification Credits (Top-Up Pack)', price: 150, priceUsd: 1.2, currency: 'BDT', category: 'common', billingUnit: 'credit_pack', includedCredits: 1000, days: 30, visible: true },
  { id: 'extra_courier_credits_500', name: 'Extra 500 Courier Credits (Top-Up Pack)', price: 200, priceUsd: 1.6, currency: 'BDT', category: 'ecommerce', billingUnit: 'credit_pack', includedCredits: 500, days: 30, visible: true },
  { id: 'site_payment', name: 'Site Payment', price: 500, priceUsd: 4.0, currency: 'BDT', category: 'common', visible: true },
  { id: 'nocode_website', name: 'No-Code Website', price: 500, priceUsd: 4.0, currency: 'BDT', category: 'common', visible: true, features: [...NOCODE_WEBSITE_FEATURES] },
  { id: 'web_ai_agent_widget', name: 'Web AI Agent Widget (Unlimited Channels)', price: 400, priceUsd: 3.2, currency: 'BDT', category: 'common', billingUnit: 'monthly_credits', includedCredits: 3000, unlimitedChannels: true, days: 30, visible: true },
  { id: 'cname_edge_cache', name: 'CNAME Edge Cache', price: 300, priceUsd: 2.4, currency: 'BDT', category: 'common', visible: true },
  { id: 'site_capi', name: 'Site CAPI (100K Events / 30 Days · Unlimited Channels)', price: 600, priceUsd: 4.8, currency: 'BDT', category: 'common', billingUnit: 'monthly_credits', includedCredits: 100000, eventQuota: 100000, unlimitedChannels: true, days: 30, visible: true },
  { id: 'extra_capi_events_100k', name: 'Extra CAPI Events (+100K Credits / 30 Days)', price: 300, priceUsd: 2.4, currency: 'BDT', category: 'common', billingUnit: 'credit_pack', includedCredits: 100000, eventQuota: 100000, days: 30, visible: true },
  { id: 'ai_ad_guard', name: 'AI Ad Guard (6-hr audit + Telegram alert)', price: 300, priceUsd: 2.4, currency: 'BDT', category: 'common', visible: true },
  { id: 'digital_social_base', name: 'Digital & Course Social Bot Base (Unlimited Channels · 3,000 AI Credits)', price: 800, priceUsd: 6.4, currency: 'BDT', category: 'edtech', billingUnit: 'monthly_credits', includedCredits: 3000, unlimitedChannels: true, days: 30, visible: true },
  { id: 'edtech_r2_storage_10gb', name: 'Recorded Video Upload Storage (10 GB)', price: 2000, priceUsd: 16.0, currency: 'BDT', category: 'edtech', visible: true },
  { id: 'edtech_r2_storage_50gb', name: 'Recorded Video Upload Storage (50 GB)', price: 10000, priceUsd: 80.0, currency: 'BDT', category: 'edtech', visible: true },
  { id: 'edtech_r2_storage_100gb', name: 'Recorded Video Upload Storage (100 GB)', price: 20000, priceUsd: 160.0, currency: 'BDT', category: 'edtech', visible: true },
  { id: 'course_chat', name: 'Course Group Chat (per course)', price: 250, priceUsd: 2.0, currency: 'BDT', category: 'edtech', billingUnit: 'monthly', days: 30, visible: true },
  { id: 'courier', name: 'Courier Automation (500 Booking Credits / 30 Days)', price: 250, priceUsd: 2.0, currency: 'BDT', category: 'ecommerce', billingUnit: 'monthly_credits', includedCredits: 500, unlimitedChannels: true, days: 30, visible: true },
  { id: 'notifications', name: 'Order Notifications (1,000 Credits / 30 Days · Email / WhatsApp / Telegram)', price: 250, priceUsd: 2.0, currency: 'BDT', category: 'common', billingUnit: 'monthly_credits', includedCredits: 1000, unlimitedChannels: true, days: 30, visible: true },
  { id: 'edtech_mcq_extra_exam', name: 'EdTech Online MCQ Quota (10 free exams/mo, $1.00 / extra exam)', price: 125, priceUsd: 1.0, currency: 'BDT', category: 'edtech', billingUnit: 'per_extra_exam', freeQuota: 10, visible: true },
  { id: 'edtech_omr_page', name: 'EdTech Offline OMR Evaluation (per submitted page)', price: 5, priceUsd: 0.02, exactBdt: 2.5, currency: 'BDT', category: 'edtech', billingUnit: 'per_page', visible: true },
  { id: 'edtech_cq_page', name: 'EdTech Offline CQ / Written Evaluation (per submitted page)', price: 10, priceUsd: 0.05, exactBdt: 6.25, currency: 'BDT', category: 'edtech', billingUnit: 'per_page', visible: true },
  { id: 'verified_reviews', name: 'Verified Reviews', price: 250, priceUsd: 2.0, currency: 'BDT', category: 'common', billingUnit: 'monthly', days: 30, visible: true },
];

export const EDTECH_EXAM_RATES = Object.freeze({
  mcqFreeExamsPerMonth: 10,
  mcqExtraExamUsd: 1.0,
  mcqExtraExamBdt: 125,
  omrPerPageUsd: 0.02,
  omrPerPageBdt: 5,
  cqPerPageUsd: 0.05,
  cqPerPageBdt: 10,
});

// 4 recommended combos (no lock-in). Plain multiples of 5 aligned to 1 USD = 125 BDT.
export const PLATFORM_COMBOS = [
  {
    id: 'ecom_recommended',
    name: 'E-Com Recommended',
    price: 2600,
    priceUsd: 20.8,
    includes: ['social_bot_base', 'order_mode_payment_link', 'social_capi', 'site_payment', 'cname_edge_cache', 'site_capi'],
  },
  {
    id: 'ecom_autopilot_pro',
    name: 'E-Com Auto-Pilot Pro',
    price: 2900,
    priceUsd: 23.2,
    includes: ['social_bot_base', 'order_mode_payment_link', 'social_capi', 'site_payment', 'cname_edge_cache', 'site_capi', 'ai_ad_guard', 'web_ai_agent_widget'],
  },
  {
    id: 'digital_recommended',
    name: 'Digital Recommended',
    price: 2500,
    priceUsd: 20.0,
    includes: ['digital_social_base', 'social_capi', 'site_payment', 'cname_edge_cache', 'site_capi'],
  },
  {
    id: 'digital_autopilot_pro',
    name: 'Digital Auto-Pilot Pro',
    price: 2800,
    priceUsd: 22.4,
    includes: ['digital_social_base', 'social_capi', 'site_payment', 'cname_edge_cache', 'site_capi', 'ai_ad_guard', 'web_ai_agent_widget'],
  },
];

// Dependency rules (enforced server-side as well):
//   - Site CAPI requires CNAME Edge Cache.
//   - Social CAPI requires an active Social Bot Base (or Digital Social Base).
//   - Channels are unlimited (no extra_channel requirement).
export const SERVICE_REQUIREMENTS = {
  site_capi: ['cname_edge_cache'],
  social_capi: ['social_bot_base'],
};

export function visibleServices(services = PLATFORM_SERVICES) {
  return (Array.isArray(services) ? services : PLATFORM_SERVICES).filter((service) => service.visible !== false);
}

export function findService(serviceId, services = PLATFORM_SERVICES) {
  const id = String(serviceId || '').trim().toLowerCase();
  return (Array.isArray(services) ? services : PLATFORM_SERVICES).find((service) => service.id === id) || null;
}

export default {
  USD_TO_BDT,
  USD_TO_BDT_RATE,
  roundPlainBdt,
  usdToBdt,
  bdtToUsd,
  PRICING_CURRENCY,
  PRICING_PERIOD_DAYS,
  PLATFORM_SERVICES,
  PLATFORM_COMBOS,
  NOCODE_WEBSITE_FEATURES,
  EDTECH_R2_STORAGE_PLANS,
  LIVE_CLASS_RATE,
  LIVE_TOPUP_MIN_MINUTES,
  LIVE_TOPUP_MAX_MINUTES,
  computeLiveTopupAmount,
  DEFAULT_LIVE_TOPUP_PACKAGES,
  EDTECH_EXAM_RATES,
  SERVICE_REQUIREMENTS,
  visibleServices,
  findService,
};
