export function generateSecureToken(prefix = '', byteLength = 24) {
  const bytes = new Uint8Array(byteLength);
  if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
    window.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}${hex}`;
}

export async function copyToClipboard(text) {
  if (!text) return false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback for iframe/non-secure contexts
  }
  try {
    const textArea = document.createElement('textarea');
    textArea.value = text;
    textArea.style.position = 'fixed';
    textArea.style.left = '-999999px';
    textArea.style.top = '-999999px';
    document.body.appendChild(textArea);
    textArea.focus();
    textArea.select();
    const ok = document.execCommand('copy');
    textArea.remove();
    return ok;
  } catch {
    return false;
  }
}

export function extractDomainHost(rawUrl) {
  if (!rawUrl || !rawUrl.trim()) return '';
  try {
    const normalized = /^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : `https://${rawUrl.trim()}`;
    return new URL(normalized).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

export const SERVICE_BILLING_COUNTRIES = [
  { code: 'BD', name: 'Bangladesh', tier: 'tier3' },
  { code: 'IN', name: 'India', tier: 'tier3' },
  { code: 'PK', name: 'Pakistan', tier: 'tier3' },
  { code: 'NP', name: 'Nepal', tier: 'tier3' },
  { code: 'LK', name: 'Sri Lanka', tier: 'tier3' },
  { code: 'MY', name: 'Malaysia', tier: 'tier3' },
  { code: 'SG', name: 'Singapore', tier: 'tier3' },
  { code: 'ID', name: 'Indonesia', tier: 'tier3' },
  { code: 'PH', name: 'Philippines', tier: 'tier3' },
  { code: 'VN', name: 'Vietnam', tier: 'tier3' },
  { code: 'NG', name: 'Nigeria', tier: 'tier3' },
  { code: 'KE', name: 'Kenya', tier: 'tier3' },
  { code: 'US', name: 'United States', tier: 'tier1' },
  { code: 'GB', name: 'United Kingdom', tier: 'tier1' },
  { code: 'CA', name: 'Canada', tier: 'tier1' },
  { code: 'AU', name: 'Australia', tier: 'tier1' },
  { code: 'DE', name: 'Germany', tier: 'tier1' },
];

export const SERVICE_BILLING_LANGUAGES = [
  { value: 'en', label: 'English' },
  { value: 'bn', label: 'বাংলা (Bengali)' },
];

export const BILLING_FEATURE_COPY = {
  en: {
    'no-code-website': [
      'Create and publish e-commerce, education, blog, or news sites without coding.',
      'publish a landing page and product post from the course seller dashboard.',
    ],
    'custom-domain': [
      'Connect your own domain and build a professional digital identity with faster routing.',
      'your store runs on www.acme.com instead of a platform subdomain.',
    ],
    capi: [
      'Send conversion events server-side for reliable campaign measurement.',
      'a purchase event is sent from the server to the ad platform.',
    ],
    'personal-mfs': [
      'Automate supported personal MFS payment verification.',
      'a personal MFS payment is matched to the website order.',
    ],
    'local-gateway': [
      'Connect local payment methods for regional customers.',
      'a local buyer completes checkout through a regional gateway.',
    ],
    'international-gateway': [
      'Connect international payment methods for customers worldwide.',
      'an overseas buyer completes checkout with a global method.',
    ],
    notifications: [
      'Send payment and order updates to customers and merchants.',
      'payment success triggers a merchant alert and customer update.',
    ],
    courier: [
      'Send confirmed orders into a supported courier workflow automatically.',
      'a confirmed COD order is prepared for courier handoff.',
    ],
    'business-email': [
      'Send and receive professional email on your own branded domain.',
      'sales@acme.com receives inquiries and support@acme.com replies.',
    ],
  },
  bn: {
    'no-code-website': [
      'কোনো কোডিং ছাড়াই ই-কমার্স, এডটেক, ব্লগ বা নিউজ সাইট তৈরি ও publish করুন।',
      'seller dashboard থেকে landing page ও product post publish করুন।',
    ],
    'custom-domain': [
      'নিজস্ব domain connect করে professional digital identity তৈরি করুন।',
      'platform subdomain-এর বদলে আপনার store www.acme.com-এ চলবে।',
    ],
    capi: [
      'Server-side conversion event পাঠিয়ে campaign measurement নির্ভরযোগ্য করুন।',
      'purchase event server থেকে ad platform-এ পাঠানো হবে।',
    ],
    'personal-mfs': [
      'Supported personal MFS payment verification automation করুন।',
      'personal MFS payment website order-এর সঙ্গে match হবে।',
    ],
    'local-gateway': [
      'Regional customer-এর জন্য local payment method connect করুন।',
      'local buyer regional gateway দিয়ে checkout করবে।',
    ],
    'international-gateway': [
      'বিশ্বব্যাপী customer-এর জন্য international payment method connect করুন।',
      'overseas buyer global method দিয়ে checkout করবে।',
    ],
    notifications: [
      'Customer ও merchant-কে payment এবং order update পাঠান।',
      'payment success হলে merchant alert ও customer update যাবে।',
    ],
    courier: [
      'Confirmed order supported courier workflow-এ automatic পাঠান।',
      'confirmed COD order courier handoff-এর জন্য প্রস্তুত হবে।',
    ],
    'business-email': [
      'নিজস্ব branded domain-এ professional email send ও receive করুন।',
      'sales@acme.com inquiry receive করবে এবং support@acme.com reply করবে।',
    ],
  },
};

export const PRICING_CATALOG = {
  nocode: {
    tier3: [
      { id: 'no-code-website', name: 'No-Code Website Builder', price: 5, available: true },
      { id: 'custom-domain', name: 'Custom Domain (2x Speed)', price: 0, available: true },
      { id: 'capi', name: 'Server-Side Tracking (CAPI)', price: 2, available: true },
      { id: 'personal-mfs', name: 'Personal MFS Automation (APK)', price: 2, available: true },
      { id: 'local-gateway', name: 'Local Payment Gateway', price: 2, available: true },
      { id: 'international-gateway', name: 'International Gateway', price: 3, available: true },
      { id: 'notifications', name: 'Notification (Telegram + Email)', price: 2, available: true },
      { id: 'courier', name: 'Courier Auto-Book', price: 2, available: true },
      { id: 'inventory', name: 'Inventory Automation (Stock Hook)', price: 2, available: true },
      { id: 'business-email', name: 'Business Email (Custom Domain)', price: 1, available: true },
    ],
    tier1: [
      { id: 'no-code-website', name: 'No-Code Website Builder', price: 25, available: true },
      { id: 'custom-domain', name: 'Custom Domain (2x Speed)', price: 0, available: true },
      { id: 'capi', name: 'Server-Side Tracking (CAPI)', price: 10, available: true },
      { id: 'personal-mfs', name: 'Personal MFS Automation (APK)', price: 0, available: false },
      { id: 'local-gateway', name: 'Local Payment Gateway', price: 10, available: true },
      { id: 'international-gateway', name: 'International Gateway', price: 15, available: true },
      { id: 'notifications', name: 'Notification (Telegram + Email)', price: 10, available: true },
      { id: 'courier', name: 'Courier Auto-Book', price: 15, available: true },
      { id: 'inventory', name: 'Inventory Automation (Stock Hook)', price: 15, available: true },
      { id: 'business-email', name: 'Business Email', price: 5, available: true },
    ],
  },
  custom: {
    tier3: [
      { id: 'no-code-website', name: 'No-Code Website Builder', price: 0, available: false },
      { id: 'custom-domain', name: 'Custom Domain (2x Speed)', price: 1, available: true },
      { id: 'capi', name: 'Server-Side Tracking (CAPI)', price: 2, available: true },
      { id: 'personal-mfs', name: 'Personal MFS Automation (APK)', price: 2, available: true },
      { id: 'local-gateway', name: 'Local Payment Gateway', price: 2, available: true },
      { id: 'international-gateway', name: 'International Gateway', price: 3, available: true },
      { id: 'notifications', name: 'Notification (Telegram + Email)', price: 2, available: true },
      { id: 'courier', name: 'Courier Auto-Book', price: 2, available: true },
      { id: 'inventory', name: 'Inventory Automation (Stock Hook)', price: 2, available: true },
      { id: 'business-email', name: 'Business Email', price: 1, available: true },
    ],
    tier1: [
      { id: 'no-code-website', name: 'No-Code Website Builder', price: 0, available: false },
      { id: 'custom-domain', name: 'Custom Domain (2x Speed)', price: 5, available: true },
      { id: 'capi', name: 'Server-Side Tracking (CAPI)', price: 10, available: true },
      { id: 'personal-mfs', name: 'Personal MFS Automation (APK)', price: 0, available: false },
      { id: 'local-gateway', name: 'Local Payment Gateway', price: 10, available: true },
      { id: 'international-gateway', name: 'International Gateway', price: 15, available: true },
      { id: 'notifications', name: 'Notification (Telegram + Email)', price: 10, available: true },
      { id: 'courier', name: 'Courier Auto-Book', price: 15, available: true },
      { id: 'inventory', name: 'Inventory Automation (Stock Hook)', price: 15, available: true },
      { id: 'business-email', name: 'Business Email', price: 5, available: true },
    ],
  },
};

export const EMPTY_BRAND_FORM = {
  name: '',
  website_url: '',
  allow_telegram: false,
  allow_tally: false,
  allow_facebook: false,
  allow_whatsapp: false,
  allow_drive: false,
  allow_youtube: false,
  logo_url: '',
  support_email: '',
  support_phone: '',
  whatsapp_number: '',
  whatsapp_username: '',
  support_page_url: '',
  facebook_page_url: '',
  telegram_number: '',
  telegram_username: '',
  verify_trx_id: false,
  verify_phone: false,
  merchant_api: false,
  personal_api: false,
  international_api: false,
};

export const DEFAULT_FORWARDER_SETTINGS = {
  sender_number: 'bKash,Nagad,16216,upay',
  text_filter: '(?:TrxID|TxnID|TxID)[:\\s]*([A-Z0-9]+)',
  webhook_edge_url: 'https://checkout.socialagent.site/api/sms-forwarder',
  headers: JSON.stringify(
    {
      'Content-Type': 'application/json',
      'X-Forwarder-Signature': '{{hmac_sha256}}',
    },
    null,
    2,
  ),
  json_payload_template: JSON.stringify(
    {
      sender: '%from%',
      message: '%text%',
      timestamp: '%timestamp%',
      device_id: '%device_id%',
    },
    null,
    2,
  ),
  project_url: 'socialagent.site',
  ws_channel: 'sms-sync',
};

export function createInitialWorkspaceState(userEmail = '') {
  return {
    owner: userEmail,
    brands: [],
    webhooks: [],
    devices: [],
    gatewayNumbers: [],
    hmacSecret: generateSecureToken('whsec_', 16),
    walletBalance: 0,
    selectedFeatureIds: [],
    pricingMode: 'nocode',
    isYearly: false,
    forwarderSettings: { ...DEFAULT_FORWARDER_SETTINGS },
  };
}
