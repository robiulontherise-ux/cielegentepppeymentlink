import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  CreditCard,
  Globe,
  Layers,
  LayoutTemplate,
  ReceiptText,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Zap,
} from 'lucide-react';
import EdTechMediaPricing from '../EdTechMediaPricing.jsx';
import {
  EDTECH_EXAM_RATES,
  NOCODE_WEBSITE_FEATURES,
  PLATFORM_SERVICES,
  SOCIAL_AGENT_PLANS,
  USD_TO_BDT,
  bdtToUsd,
  formatBdt,
  formatUsd,
  roundPlainBdt,
  usdToBdt,
} from '../../lib/pricingCatalog.js';
import {
  billingUrl,
  cancelBillingInvoice,
  createExamWalletTopupInvoice,
  createLiveTopupInvoice,
  createServiceInvoice,
  fetchBillingInvoices,
  fetchBillingPricing,
  fetchBillingServices,
} from './billingClient';
import {
  brandOptionKey,
  brandOptionLabel,
  brandOptionValue,
  isBrandFailed,
  isBrandProcessing,
} from '../../lib/brandSelection';
import { useLanguage } from '../../context/LanguageContext.jsx';
import NotificationsCourierControls from './NotificationsCourierControls.jsx';

const SERVICE_ICONS = {
  social_bot_base: Bot,
  digital_social_base: Sparkles,
  order_mode_full_cod: ShieldCheck,
  order_mode_payment_link: CreditCard,
  social_capi: TrendingUp,
  extra_ai_credits_3k: Zap,
  extra_notify_credits_1k: Zap,
  extra_courier_credits_500: Layers,
  ai_ad_guard: ShieldCheck,
  site_payment: CreditCard,
  nocode_website: LayoutTemplate,
  web_ai_agent_widget: Bot,
  cname_edge_cache: Globe,
  site_capi: TrendingUp,
  extra_capi_events_100k: TrendingUp,
  courier: ShieldCheck,
  notifications: Zap,
};

const CATEGORY_ADDONS = {
  ecommerce: {
    baseId: 'social_bot_base',
    orderModeIds: ['order_mode_full_cod', 'order_mode_payment_link'],
    socialAddonIds: ['courier', 'extra_courier_credits_500', 'notifications', 'extra_notify_credits_1k', 'social_capi', 'extra_ai_credits_3k', 'ai_ad_guard'],
    siteAddonIds: ['nocode_website', 'site_payment', 'web_ai_agent_widget', 'cname_edge_cache', 'site_capi', 'extra_capi_events_100k'],
  },
  digital: {
    baseId: 'digital_social_base',
    orderModeIds: [],
    socialAddonIds: ['order_mode_payment_link', 'courier', 'extra_courier_credits_500', 'notifications', 'extra_notify_credits_1k', 'social_capi', 'extra_ai_credits_3k', 'ai_ad_guard'],
    siteAddonIds: ['nocode_website', 'site_payment', 'web_ai_agent_widget', 'cname_edge_cache', 'site_capi', 'extra_capi_events_100k'],
  },
};

const SERVICE_COPY = {
  social_bot_base: {
    bn: 'Unlimited channels, ৩,০০০ AI reply credits / 30 days ও smart product catalog',
    en: 'Unlimited connected channels, 3,000 AI reply credits per 30-day cycle, and smart product catalog',
  },
  digital_social_base: {
    bn: 'Unlimited channels, ৩,০০০ AI reply credits / 30 days, catalog এবং Telegram automation (one-time invite links), PDF files, Google Drive links ও digital download links (Payment Link-এর সাথে ফ্রি)',
    en: 'Unlimited connected channels, 3,000 AI reply credits per 30-day cycle, catalog, plus Telegram automation (one-time invite links), PDF files, Google Drive links, and digital download links (included free with Payment Link)',
  },
  order_mode_full_cod: {
    bn: 'শুধু নাম-ঠিকানা নিয়ে multi-variant cart ও Full COD order নেওয়া',
    en: 'Collect multi-variant cart and Full COD orders using only name and address',
  },
  order_mode_payment_link: {
    bn: 'Advance / delivery charge + Full COD, courier automation, clickable PDF invoice ও /report support. Custom Website API Calls Supported — Turn on Payment Link to connect your own custom website via API calls; your brand API key saves securely and enables checkout & order integration.',
    en: 'Advance / delivery charge + Full COD, courier automation, clickable PDF invoice, and /report support. Custom Website API Calls Supported — Turn on Payment Link to connect your own custom website via API calls; your brand API key saves securely and enables checkout & order integration.',
  },
  social_capi: {
    bn: 'Unlimited channels · 100,000 event credits / 30 days (সক্রিয় Social Bot Automation আবশ্যক)',
    en: 'Unlimited channels · 100,000 event credits per 30-day cycle (requires active Social Bot Automation)',
  },
  extra_ai_credits_3k: {
    bn: 'Top-up pack: অতিরিক্ত ৩,০০০ AI reply credits',
    en: 'Top-up pack: +3,000 AI reply credits',
  },
  extra_notify_credits_1k: {
    bn: 'Top-up pack: অতিরিক্ত ১,০০০ notification credits (Email / WhatsApp / Telegram)',
    en: 'Top-up pack: +1,000 notification credits (Email / WhatsApp / Telegram)',
  },
  extra_courier_credits_500: {
    bn: 'Top-up pack: অতিরিক্ত ৫০০ physical courier booking credits',
    en: 'Top-up pack: +500 physical courier booking credits',
  },
  ai_ad_guard: {
    bn: '৬-ঘণ্টা অন্তর ads audit ও তাৎক্ষণিক সতর্কবার্তা',
    en: '6-hour ads audit with instant alerts',
  },
  nocode_website: {
    bn: 'Free subdomain, custom domain readiness ও built-in CMS-সহ দ্রুত storefront',
    en: 'Embedded fast storefront with free subdomain, custom domain readiness & built-in CMS',
  },
  site_payment: {
    bn: 'Payment Link বা custom-website API checkout, Personal MFS ও local gateway flow, clickable PDF invoice ও /report support',
    en: 'Payment Link or custom-website API checkout, Personal MFS, local gateway flow, clickable PDF invoice, and /report support',
  },
  web_ai_agent_widget: {
    bn: 'Unlimited channels · No-Code সাইট ও Custom Website-এ embeddable AI chat widget (AI reply credits অনুযায়ী)',
    en: 'Unlimited channels · Embeddable AI chat widget for No-Code and custom websites (billed by AI reply credits)',
  },
  cname_edge_cache: {
    bn: 'Custom domain caching ও দ্রুত page load',
    en: 'Custom domain caching and faster page loads',
  },
  site_capi: {
    bn: 'Unlimited channels · 100,000 event credits / 30 days — website purchase server-side tracking (CNAME Edge Cache আবশ্যক)',
    en: 'Unlimited channels · 100,000 event credits per 30-day cycle — website purchase server-side tracking (requires CNAME Edge Cache)',
  },
  extra_capi_events_100k: {
    bn: 'Top-up pack: মাসিক CAPI কোটায় অতিরিক্ত 100,000 event credits',
    en: 'Top-up pack: +100,000 extra CAPI event credits per 30-day cycle',
  },
  courier: {
    bn: '৫০০ booking credits / 30 days — প্রতি physical অর্ডার বুকিংয়ে ১ credit কাটে (courses ও digital বাদ)',
    en: '500 booking credits per 30-day cycle (1 credit per physical courier booking; courses & digital items excluded)',
  },
  notifications: {
    bn: '১,০০০ message credits / 30 days — Email / WhatsApp / Telegram প্রতি কনফার্মেশনে ১ credit কাটে (মেয়াদ শেষ হলে কোনো মেসেজ/ইমেইল যায় না)',
    en: '1,000 message credits per 30-day cycle (1 credit per confirmation across Email, WhatsApp & Telegram; unused monthly credits expire after 30 days)',
  },
};

const CATEGORY_SERVICE_COPY = {
  ecommerce: {
    order_mode_payment_link: {
      bn: 'Advance / delivery charge + Full COD, courier automation, clickable PDF invoice ও /report support. Custom Website API Calls Supported — আপনার brand API key নিরাপদে save থাকে এবং checkout ও order integration চালু করে।',
      en: 'Advance / delivery charge + Full COD, courier automation, clickable PDF invoice, and /report support. Custom Website API Calls Supported — your brand API key saves securely and enables checkout & order integration.',
    },
    site_payment: {
      bn: 'Payment Link বা custom-website API checkout, Personal MFS ও local gateway flow, clickable PDF invoice ও /report support. Custom Website API Calls Supported.',
      en: 'Payment Link or custom-website API checkout, Personal MFS, local gateway flow, clickable PDF invoice, and /report support. Custom Website API Calls Supported.',
    },
    ai_ad_guard: {
      bn: '৬-ঘণ্টা অন্তর ads audit ও তাৎক্ষণিক সতর্কবার্তা',
      en: '6-hour ads audit with instant alerts',
    },
  },
  digital: {
    order_mode_payment_link: {
      bn: 'Payment Link (Full Pay + Buyer Protection) — Telegram automation (one-time invite links), PDF files, Google Drive ও digital download links ফ্রি। Custom Website API Calls Supported — আপনার brand API key নিরাপদে save থাকে এবং checkout ও order integration চালু করে।',
      en: 'Payment Link (Full Pay + Buyer Protection) — includes Telegram automation (one-time invite links), PDF files, Google Drive links, and digital download links free. Custom Website API Calls Supported — your brand API key saves securely and enables checkout & order integration.',
    },
    site_payment: {
      bn: 'Payment Link বা custom-website API payment integration, Personal MFS ও local gateway flow — Telegram automation (one-time invite links), PDF files, Google Drive ও digital download links ফ্রি। Custom Website API Calls Supported.',
      en: 'Payment Link or custom-website API payment integration, Personal MFS, and local gateway flow — includes Telegram automation (one-time invite links), PDF files, Google Drive links, and digital download links free. Custom Website API Calls Supported.',
    },
    ai_ad_guard: {
      bn: '৬-ঘণ্টা অন্তর ads audit ও Telegram সতর্কবার্তা',
      en: '6-hour ads audit with Telegram alerts',
    },
  },
};

const SERVICE_FEATURES = {
  nocode_website: NOCODE_WEBSITE_FEATURES,
};

function formatDate(iso) {
  if (!iso) return '—';
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return '—';
  return new Date(parsed).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function resolveDualPrice(rawAmount, currency = 'BDT', priceUsdHint = undefined, priceBdtHint = undefined) {
  const curr = String(currency || 'BDT').toUpperCase();
  const num = Number(rawAmount) || 0;
  const hasUsdHint = priceUsdHint !== undefined && priceUsdHint !== null && Number.isFinite(Number(priceUsdHint));
  const hasBdtHint = priceBdtHint !== undefined && priceBdtHint !== null && Number.isFinite(Number(priceBdtHint));
  if (hasUsdHint && hasBdtHint) {
    return {
      usd: Math.max(0, Number(priceUsdHint)),
      bdt: roundPlainBdt(priceBdtHint),
    };
  }
  if (curr === 'USD') {
    const usd = Math.max(0, num);
    return { usd, bdt: usdToBdt(usd) };
  }
  const bdt = roundPlainBdt(num);
  return { usd: bdtToUsd(bdt), bdt };
}

function formatDualPrice(itemOrAmount, currency = 'BDT', priceUsdHint = undefined, priceBdtHint = undefined) {
  const isObj = itemOrAmount && typeof itemOrAmount === 'object';
  const dual = isObj
    ? resolveDualPrice(itemOrAmount.price, itemOrAmount.currency, itemOrAmount.priceUsd, itemOrAmount.priceBdt)
    : resolveDualPrice(itemOrAmount, currency, priceUsdHint, priceBdtHint);
  if (dual.bdt <= 0 && dual.usd <= 0) return 'FREE (৳0 / $0.00)';
  return `${formatBdt(dual.bdt)} (${formatUsd(dual.usd)})`;
}

function priceInBdt(amount, currency, priceBdtHint = undefined) {
  if (priceBdtHint !== undefined && priceBdtHint !== null && Number.isFinite(Number(priceBdtHint))) {
    return roundPlainBdt(priceBdtHint);
  }
  const num = Number(amount) || 0;
  return String(currency || 'BDT').toUpperCase() === 'USD' ? usdToBdt(num) : roundPlainBdt(num);
}

function priceInUsd(amount, currency, priceUsdHint = undefined) {
  if (priceUsdHint !== undefined && priceUsdHint !== null && Number.isFinite(Number(priceUsdHint))) {
    return Math.max(0, Number(priceUsdHint));
  }
  const num = Number(amount) || 0;
  return String(currency || 'BDT').toUpperCase() === 'USD' ? Math.max(0, num) : bdtToUsd(roundPlainBdt(num));
}

export default function ServiceBillingTab({
  brands = [],
  selectedBrandId = '',
  setSelectedBrandId,
  showToast,
}) {
  const { t, tGuide, guideDir } = useLanguage();
  const [category, setCategory] = useState('ecommerce');
  const [orderModeId, setOrderModeId] = useState('');
  const [selectedAddonIds, setSelectedAddonIds] = useState(() => {
    try {
      const addon = new URLSearchParams(window.location.search).get('addon') || '';
      return addon && PLATFORM_SERVICES.some((s) => s.id === addon) ? [addon] : [];
    } catch {
      return [];
    }
  });
  const [edTechEstimate] = useState(null);

  const [billingView, setBillingView] = useState('plans');
  const [invoices, setInvoices] = useState([]);
  const [serviceStates, setServiceStates] = useState([]);
  const [serverPricingMap, setServerPricingMap] = useState({});
  const [liveClassRate, setLiveClassRate] = useState(null);
  const [liveTopupPackages, setLiveTopupPackages] = useState(null);
  const [serverCurrency, setServerCurrency] = useState('BDT');
  const [billingSource, setBillingSource] = useState('');
  const [billingLoading, setBillingLoading] = useState(false);
  const [billingError, setBillingError] = useState('');
  const [cancellingInvoice, setCancellingInvoice] = useState('');
  const [creatingInvoice, setCreatingInvoice] = useState(false);
  const [renewingServiceId, setRenewingServiceId] = useState('');
  const [busyLiveTopup, setBusyLiveTopup] = useState(false);
  const [examTopupAmount, setExamTopupAmount] = useState(10);
  const [busyExamTopup, setBusyExamTopup] = useState(false);
  const [lastTopupLink, setLastTopupLink] = useState(null);

  // Global coupon box (`platform:billing-settings`). OFF = input is never rendered.
  const [showCouponBox, setShowCouponBox] = useState(false);
  // Global Adaptive Streaming flag (`feature:edtech_stream_enabled`, default false).
  const [edtechStreamEnabled, setEdtechStreamEnabled] = useState(false);
  const [couponCode, setCouponCode] = useState('');
  const [couponInfo, setCouponInfo] = useState('');

  const loadBilling = useCallback(async () => {
    setBillingLoading(true);
    setBillingError('');
    try {
      const [invoiceResult, serviceResult] = await Promise.all([
        fetchBillingInvoices(100),
        fetchBillingServices(),
      ]);
      if (invoiceResult.ok && invoiceResult.data?.ok) {
        setInvoices(Array.isArray(invoiceResult.data.invoices) ? invoiceResult.data.invoices : []);
      } else if (invoiceResult.status === 401) {
        setBillingError('Sign in again to view your billing status and invoices.');
      } else {
        setBillingError(invoiceResult.data?.message || 'Invoices are unavailable right now.');
      }
      if (serviceResult.ok && serviceResult.data?.ok) {
        setServiceStates(Array.isArray(serviceResult.data.services) ? serviceResult.data.services : []);
        if (serviceResult.data.currency) setServerCurrency(String(serviceResult.data.currency).toUpperCase());
      }
    } catch {
      setBillingError('The billing service is unreachable right now.');
    } finally {
      setBillingLoading(false);
    }
  }, []);

  useEffect(() => {
    loadBilling();
  }, [loadBilling]);

  useEffect(() => {
    let alive = true;
    fetchBillingPricing()
      .then((result) => {
        if (!alive) return;
        const data = result?.data || {};
        const anyCouponOn = data.show_influencer_coupons === true
          || data.show_admin_coupons === true
          || (data.show_influencer_coupons === undefined && data.show_admin_coupons === undefined && data.show_coupon_box === true);
        setShowCouponBox(anyCouponOn);
        setEdtechStreamEnabled(data.edtech_stream_enabled === true);
        if (data.live_class_rate) setLiveClassRate(data.live_class_rate);
        if (Array.isArray(data.topup?.live) && data.topup.live.length > 0) {
          setLiveTopupPackages(data.topup.live);
        }
        if (data.currency) setServerCurrency(String(data.currency).toUpperCase());
        if (data.source) setBillingSource(String(data.source));
        if (Array.isArray(data.services)) {
          const map = {};
          for (const svc of data.services) {
            const id = String(svc?.id || '').trim().toLowerCase();
            if (id) map[id] = svc;
          }
          setServerPricingMap(map);
        }
      })
      .catch(() => {
        if (alive) setShowCouponBox(false);
      });
    return () => { alive = false; };
  }, []);

  const resolvedCatalog = useMemo(() => {
    const map = {};
    for (const def of PLATFORM_SERVICES) {
      const override = serverPricingMap[def.id];
      const hasOverride = Boolean(override && typeof override === 'object');
      const entryCurrency = hasOverride
        ? String(override.currency || serverCurrency || 'BDT').toUpperCase()
        : String(def.currency || 'BDT').toUpperCase();
      const dual = hasOverride
        ? resolveDualPrice(override.price ?? def.price, entryCurrency, override.price_usd, override.price_bdt)
        : resolveDualPrice(def.price, entryCurrency, def.priceUsd, def.price);
      const available = hasOverride ? override.available !== false && override.visible !== false : def.visible !== false;
      const catCopy = CATEGORY_SERVICE_COPY[category]?.[def.id] || SERVICE_COPY[def.id];
      const rawName = (hasOverride && override.name) || def.name;
      const displayName = category === 'ecommerce' && def.id === 'ai_ad_guard'
        ? 'AI Ad Guard (6-hr audit + alerts)'
        : rawName;
      map[def.id] = {
        id: def.id,
        name: displayName,
        price: dual.bdt,
        priceBdt: dual.bdt,
        priceUsd: dual.usd,
        available,
        days: hasOverride && Number(override.days) ? Number(override.days) : 30,
        currency: 'BDT',
        sourceCurrency: entryCurrency,
        fromServer: hasOverride,
        description: catCopy ? tGuide(catCopy.bn, catCopy.en) : '',
      };
    }
    return map;
  }, [serverPricingMap, serverCurrency, tGuide, category]);

  const activeCategoryConfig = CATEGORY_ADDONS[category] || CATEGORY_ADDONS.ecommerce;
  const activePlanMeta = SOCIAL_AGENT_PLANS[category] || SOCIAL_AGENT_PLANS.ecommerce;

  const selectedServiceItems = useMemo(() => {
    const ids = [];
    if (selectedAddonIds.includes(activeCategoryConfig.baseId)) {
      ids.push(activeCategoryConfig.baseId);
    }
    if (activeCategoryConfig.orderModeIds.includes(orderModeId)) {
      ids.push(orderModeId);
    }
    for (const id of selectedAddonIds) {
      if (
        (activeCategoryConfig.socialAddonIds.includes(id) || activeCategoryConfig.siteAddonIds.includes(id))
        && !ids.includes(id)
      ) {
        ids.push(id);
      }
    }
    return ids
      .map((id) => resolvedCatalog[id])
      .filter((item) => item && item.available);
  }, [activeCategoryConfig, orderModeId, selectedAddonIds, resolvedCatalog]);

  const planTotalBdt = useMemo(
    () => roundPlainBdt(selectedServiceItems.reduce((sum, item) => sum + priceInBdt(item.price, item.currency, item.priceBdt), 0)),
    [selectedServiceItems],
  );
  const planTotalUsd = useMemo(
    () => Math.round(selectedServiceItems.reduce((sum, item) => sum + priceInUsd(item.price, item.currency, item.priceUsd), 0) * 100) / 100,
    [selectedServiceItems],
  );
  const mediaMonthlyUsd = edTechEstimate ? Number(edTechEstimate.totalClientUsd) || 0 : 0;
  const mediaMonthlyBdt = edTechEstimate ? usdToBdt(mediaMonthlyUsd) : 0;
  const combinedBdt = planTotalBdt + mediaMonthlyBdt;
  const combinedUsd = Math.round((planTotalUsd + mediaMonthlyUsd) * 100) / 100;

  const activeBrandId = String(selectedBrandId || '');
  const selectedBrand = brands.find((b) => String(b.id) === activeBrandId) || null;
  const scopedServiceStates = useMemo(() => {
    if (activeBrandId && serviceStates.some((s) => s?.brand_id)) {
      return serviceStates.filter((s) => !s?.brand_id || String(s.brand_id) === activeBrandId);
    }
    return serviceStates;
  }, [activeBrandId, serviceStates]);

  // Show real active, paused, or previously purchased/expiring subscriptions from GET /api/services.
  const myServices = useMemo(
    () => scopedServiceStates.filter((svc) => (
      svc?.status === 'on'
      || svc?.status === 'paused'
      || svc?.state === 'paused'
      || Boolean(svc?.invoice_no)
      || svc?.warning === true
    )),
    [scopedServiceStates],
  );
  const expiringServices = useMemo(
    () => myServices.filter((svc) => svc.warning === true),
    [myServices],
  );
  const hasActiveBasePlan = useMemo(
    () => myServices.some(
      (svc) => (svc.service_id === 'social_bot_base' || svc.service_id === 'digital_social_base') && svc.status === 'on',
    ),
    [myServices],
  );

  function toggleAddon(serviceId) {
    const item = resolvedCatalog[serviceId];
    if (!item || !item.available) return;
    setSelectedAddonIds((current) => {
      if (current.includes(serviceId)) {
        return current.filter((id) => id !== serviceId);
      }
      // Helpful client-side sync: adding Site CAPI also selects CNAME Edge Cache.
      if (serviceId === 'site_capi' && !current.includes('cname_edge_cache')) {
        const cnameItem = resolvedCatalog.cname_edge_cache;
        const cnameActive = myServices.some(
          (svc) => (svc.service_id === 'cname_edge_cache' || svc.service_id === 'custom-domain') && svc.status === 'on',
        );
        if (!cnameActive && cnameItem?.available) {
          showToast('Site CAPI requires CNAME Edge Cache — both have been selected.', 'success');
          return [...current, 'cname_edge_cache', 'site_capi'];
        }
      }
      return [...current, serviceId];
    });
  }

  async function submitInvoice(serviceIds, { renewId = '' } = {}) {
    if (renewId) setRenewingServiceId(renewId);
    else setCreatingInvoice(true);
    try {
      const brandCode = selectedBrand?.unique_code || selectedBrand?.brand_unique_code || '';
      const result = await createServiceInvoice(
        serviceIds,
        showCouponBox ? couponCode : '',
        brandCode ? { brand_code: brandCode } : {},
      );
      if (!result.ok || !result.data?.ok) {
        throw new Error(result.data?.message || 'Unable to create the invoice.');
      }
      const applied = result.data?.coupon;
      if (applied?.code) {
        setCouponInfo(
          `Coupon ${applied.code}: -${formatBdt(roundPlainBdt(applied.discount_amount || 0))} · payable ${formatBdt(roundPlainBdt(applied.net_paid_amount ?? result.data?.invoice?.amount ?? 0))}`,
        );
      } else {
        setCouponInfo('');
      }
      const payUrl = billingUrl(result.data.pay_url);
      setLastTopupLink({
        label: renewId ? `Invoice ${result.data?.invoice?.invoice_no || ''}` : 'Open Invoice Payment Page',
        url: payUrl,
      });
      showToast(
        renewId
          ? `Invoice created for ${renewId}. Opening payment page…`
          : 'Invoice created. Opening the payment page…',
        'success',
      );
      setBillingView('invoices');
      await loadBilling();
      const opened = window.open(payUrl, '_blank', 'noopener,noreferrer');
      if (!opened) window.location.assign(payUrl);
    } catch (error) {
      showToast(error?.message || 'Unable to create the invoice.', 'error');
    } finally {
      setCreatingInvoice(false);
      setRenewingServiceId('');
    }
  }

  async function handleTopUpLiveCredits(selection) {
    const brandCode = selectedBrand?.unique_code || selectedBrand?.brand_unique_code || '';
    if (!brandCode) {
      showToast('Select a brand first to top up Live Class credits.', 'error');
      return;
    }
    const payload = typeof selection === 'object' && selection !== null
      ? {
        ...(selection.mode === 'pack' && selection.package_id
          ? { package_id: selection.package_id }
          : { minutes: selection.minutes }),
        brand_code: brandCode,
      }
      : { package_id: selection, brand_code: brandCode };
    setBusyLiveTopup(true);
    try {
      const result = await createLiveTopupInvoice(payload);
      if (!result.ok || !result.data?.ok) {
        throw new Error(result.data?.message || 'Unable to create Live Class top-up invoice.');
      }
      const payUrl = billingUrl(result.data.pay_url);
      setLastTopupLink({
        label: `Live Credits (${result.data.minutes || ''} min) — ${result.data.invoice_no || ''}`,
        url: payUrl,
      });
      showToast('Live Class top-up invoice created. Opening payment page…', 'success');
      setBillingView('invoices');
      await loadBilling();
      const opened = window.open(payUrl, '_blank', 'noopener,noreferrer');
      if (!opened) window.location.assign(payUrl);
    } catch (error) {
      showToast(error?.message || 'Unable to create Live Class top-up invoice.', 'error');
    } finally {
      setBusyLiveTopup(false);
    }
  }

  async function handleTopUpExamCredits() {
    const brandCode = selectedBrand?.unique_code || selectedBrand?.brand_unique_code || '';
    if (!brandCode) {
      showToast('Select a brand first to top up Exam Credits.', 'error');
      return;
    }
    setBusyExamTopup(true);
    try {
      const result = await createExamWalletTopupInvoice({ amount_usd: Number(examTopupAmount), brand_code: brandCode });
      if (!result.ok || !result.data?.ok) {
        throw new Error(result.data?.message || 'Unable to create Exam Credits top-up invoice.');
      }
      const payUrl = billingUrl(result.data.pay_url);
      setLastTopupLink({
        label: `Exam Credits ($${Number(examTopupAmount).toFixed(2)}) — ${result.data.invoice_no || ''}`,
        url: payUrl,
      });
      showToast('Exam Credits top-up invoice created. Opening payment page…', 'success');
      setBillingView('invoices');
      await loadBilling();
      const opened = window.open(payUrl, '_blank', 'noopener,noreferrer');
      if (!opened) window.location.assign(payUrl);
    } catch (error) {
      showToast(error?.message || 'Unable to create Exam Credits top-up invoice.', 'error');
    } finally {
      setBusyExamTopup(false);
    }
  }

  function handleRequestPlan() {
    if (!selectedServiceItems.length) {
      showToast('Please select at least one available service first.', 'error');
      return;
    }
    void submitInvoice(selectedServiceItems.map((item) => item.id));
  }

  async function handleCancelInvoice(invoiceNo) {
    setCancellingInvoice(invoiceNo);
    try {
      const result = await cancelBillingInvoice(invoiceNo);
      if (!result.ok || !result.data?.ok) {
        throw new Error(result.data?.message || 'Unable to cancel this invoice.');
      }
      showToast(`Invoice ${invoiceNo} cancelled.`, 'success');
      await loadBilling();
    } catch (error) {
      showToast(error?.message || 'Unable to cancel this invoice.', 'error');
    } finally {
      setCancellingInvoice('');
    }
  }

  function renderBuilderToggleRow(serviceId) {
    const item = resolvedCatalog[serviceId];
    if (!item) return null;
    const Icon = SERVICE_ICONS[serviceId] || Zap;
    const features = SERVICE_FEATURES[serviceId] || null;
    const selected = item.available && selectedAddonIds.includes(serviceId);
    return (
      <button
        key={serviceId}
        type="button"
        disabled={!item.available}
        onClick={() => toggleAddon(serviceId)}
        className={`group flex w-full items-start gap-3.5 rounded-xl border p-4 text-left transition-all ${
          features ? 'sm:col-span-2' : ''
        } ${
          !item.available
            ? 'cursor-not-allowed border-slate-800/70 bg-slate-950/40 opacity-50'
            : selected
              ? 'cursor-pointer border-sky-400/70 bg-sky-500/10 shadow-[0_0_0_1px_rgba(56,189,248,0.22)]'
              : 'cursor-pointer border-slate-800 bg-slate-950/60 hover:border-slate-600 hover:bg-slate-900/70'
        }`}
      >
        <span
          className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-[11px] font-bold transition-colors ${
            selected
              ? 'border-sky-300 bg-sky-300 text-slate-950'
              : 'border-slate-600 bg-slate-900 text-transparent group-hover:border-slate-400'
          }`}
          aria-hidden="true"
        >
          <Check className="h-3.5 w-3.5 stroke-[3]" />
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${
                selected ? 'border-sky-400/40 bg-sky-500/15 text-sky-300' : 'border-slate-700/80 bg-slate-900 text-slate-300'
              }`}>
                <Icon className="h-4 w-4" />
              </span>
              <span className="truncate text-sm font-bold text-white">{item.name}</span>
            </div>
            <div className="shrink-0 text-right">
              {item.available ? (
                item.priceBdt === 0 ? (
                  <span className="text-xs font-bold text-emerald-400">FREE</span>
                ) : (
                  <div className="leading-tight">
                    <span className="block text-sm font-extrabold text-sky-200">{formatBdt(item.priceBdt)}</span>
                    <span className="block text-[11px] font-medium text-slate-400">{formatUsd(item.priceUsd)} / {item.days}d</span>
                  </div>
                )
              ) : (
                <span className="text-xs font-semibold text-slate-500">Unavailable</span>
              )}
            </div>
          </div>
          {features ? (
            <ul className="mt-2.5 grid list-none grid-cols-1 gap-1.5 p-0 sm:grid-cols-2">
              {features.map((feat) => (
                <li key={feat} className="flex items-center gap-1.5 text-xs text-slate-300">
                  <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <span>{feat}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">{item.description}</p>
          )}
        </div>
      </button>
    );
  }

  const baseItem = resolvedCatalog[activeCategoryConfig.baseId];
  const BaseIcon = (baseItem && SERVICE_ICONS[baseItem.id]) || Bot;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 pb-8">
      {/* Top Header Bar: Title + Brand Selector + View Switcher */}
      <div className="flex flex-col gap-4 rounded-2xl border border-slate-800 bg-slate-900/70 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="m-0 text-xl font-extrabold tracking-tight text-white sm:text-2xl">
              Service &amp; Billing
            </h2>
            {billingSource === 'kv' && (
              <span className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                Server synced
              </span>
            )}
          </div>
          <p dir={guideDir} className="mt-1 text-xs text-slate-400 sm:text-sm">
            {t('billing.catalogSummary', 'Unified 30-day pricing catalog · transparent BDT & USD billing.')} · 1 USD = ৳{USD_TO_BDT}
          </p>
        </div>

        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
          <div className="flex items-center gap-2 rounded-xl border border-slate-700/80 bg-slate-950/80 px-3 py-1.5">
            <span className="shrink-0 text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Brand
            </span>
            <select
              aria-label="Select Brand"
              value={activeBrandId}
              onChange={(e) => setSelectedBrandId?.(e.target.value)}
              className="min-w-[140px] max-w-[220px] cursor-pointer bg-transparent text-sm font-semibold text-white focus:outline-none"
            >
              <option value="" className="bg-slate-950 text-slate-300">Select a brand</option>
              {brands.map((b, idx) => (
                <option
                  key={brandOptionKey(b, idx)}
                  value={brandOptionValue(b)}
                  disabled={isBrandProcessing(b) || isBrandFailed(b) || !b?.id}
                  className="bg-slate-950 text-white"
                >
                  {brandOptionLabel(b)}
                </option>
              ))}
            </select>
          </div>

          <div
            className="inline-flex rounded-xl border border-slate-700/80 bg-slate-950/80 p-1"
            role="tablist"
            aria-label="Billing views"
          >
            <button
              type="button"
              role="tab"
              aria-selected={billingView === 'plans'}
              onClick={() => setBillingView('plans')}
              className={`cursor-pointer rounded-lg px-3.5 py-1.5 text-xs font-bold transition-all sm:text-sm ${
                billingView === 'plans'
                  ? 'bg-sky-500 text-slate-950 shadow-sm'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Plans
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={billingView === 'invoices'}
              onClick={() => {
                setBillingView('invoices');
                loadBilling();
              }}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-bold transition-all sm:text-sm ${
                billingView === 'invoices'
                  ? 'bg-amber-400 text-slate-950 shadow-sm'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <ReceiptText className="h-3.5 w-3.5" />
              My Invoices
            </button>
          </div>
        </div>
      </div>

      {/* Expiry warning banner */}
      {expiringServices.length > 0 && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-amber-500/45 bg-amber-500/10 px-4 py-3 text-xs text-amber-200 sm:text-sm"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <div>
            <strong className="text-amber-300">Service expiry warning:</strong>{' '}
            {expiringServices.map((service) => (
              service.status === 'paused' || service.state === 'paused'
                ? `${service.name} is paused (${service.days_left || 0}d preserved — renew Social Bot Base to resume)`
                : service.status === 'on'
                  ? `${service.name} expires in ${service.days_left} day(s)`
                  : `${service.name} has expired`
            )).join(' · ')}
            {' '}— click Renew below to keep it active.
          </div>
        </div>
      )}

      {lastTopupLink && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-500/35 bg-sky-500/10 px-4 py-2.5 text-xs text-sky-200">
          <span>Invoice ready: <strong>{lastTopupLink.label}</strong></span>
          <a
            href={lastTopupLink.url}
            target="_blank"
            rel="noopener noreferrer"
            className="rounded-lg bg-sky-400 px-3 py-1 font-bold text-slate-950 transition hover:bg-sky-300"
          >
            Open Payment Page
          </a>
        </div>
      )}

      {billingView === 'plans' ? (
        <>
          {/* Compact My Active Services Strip (full-width balanced grid) */}
          <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 sm:p-5">
            <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="m-0 text-base font-bold text-white">My Active Services</h3>
                <p className="mt-0.5 text-xs text-slate-400">
                  Live subscriptions synced from billing (30-day cycle per service).
                </p>
              </div>
              <button
                type="button"
                onClick={loadBilling}
                disabled={billingLoading}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${billingLoading ? 'animate-spin' : ''}`} />
                {billingLoading ? 'Refreshing…' : 'Refresh'}
              </button>
            </div>

            {billingError && (
              <p role="alert" className="mb-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {billingError}
              </p>
            )}

            {billingLoading && myServices.length === 0 ? (
              <p className="text-xs text-slate-400">Loading active services…</p>
            ) : myServices.length === 0 ? (
              <div className="flex flex-col gap-1 rounded-xl border border-dashed border-slate-700/80 bg-slate-950/50 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="m-0 text-sm font-semibold text-slate-200">No active services yet</p>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Choose <strong className="text-slate-200">F &amp; E-Commerce</strong> or{' '}
                    <strong className="text-slate-200">Digital &amp; Course (EdTech)</strong> below and click{' '}
                    <strong className="text-sky-300">Request this plan</strong> to activate. Recorded Video Storage,
                    Live Class credits, and Exam Credits can also be activated standalone anytime.
                  </p>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {myServices.map((svc) => {
                  const isPaused = svc.status === 'paused' || svc.state === 'paused';
                  const isActive = svc.status === 'on';
                  const isWarn = svc.warning === true;
                  const statusTone = isPaused
                    ? 'border-amber-500/45 bg-amber-500/10 text-amber-200'
                    : !isActive
                      ? 'border-rose-500/35 bg-rose-500/10 text-rose-300'
                      : isWarn
                        ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                        : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300';
                  const badgeLabel = isPaused
                    ? `Paused · ${svc.days_left || 0}d saved`
                    : !isActive
                      ? 'Expired'
                      : isWarn
                        ? `${svc.days_left}d left`
                        : `Active · ${svc.days_left}d`;
                  const needsBaseRenew = svc.service_id === 'social_capi' && !hasActiveBasePlan;
                  return (
                    <div
                      key={svc.service_id}
                      className={`flex flex-col justify-between gap-3 rounded-xl border p-3.5 ${
                        isPaused || isWarn
                          ? 'border-amber-500/40 bg-amber-950/15'
                          : 'border-slate-800 bg-slate-950/65'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5">
                            {isActive && !isWarn ? (
                              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                            ) : (
                              <AlertTriangle className={`h-4 w-4 shrink-0 ${isPaused || isWarn ? 'text-amber-400' : 'text-rose-400'}`} />
                            )}
                            <strong className="truncate text-sm font-bold text-white">
                              {svc.name || svc.service_id}
                            </strong>
                          </div>
                          <span className={`shrink-0 rounded-md border px-2 py-0.5 text-[10px] font-bold ${statusTone}`}>
                            {badgeLabel}
                          </span>
                        </div>
                        <p className="mt-1.5 text-[11px] text-slate-400">
                          {isPaused
                            ? `Paused — renew Social Bot Base to auto-resume (${svc.days_left || 0} days & connections preserved)`
                            : isActive
                              ? `Expires ${formatDate(svc.expires_at)}`
                              : needsBaseRenew
                                ? 'Requires active Social Bot Base before renewing'
                                : 'Renew to restore access'}
                          {svc.invoice_no ? ` · ${svc.invoice_no}` : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={renewingServiceId === svc.service_id || (isPaused || needsBaseRenew)}
                        onClick={() => void submitInvoice([svc.service_id], { renewId: svc.service_id })}
                        className="w-full cursor-pointer rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {isPaused
                          ? 'Renew Base Plan to Resume'
                          : renewingServiceId === svc.service_id
                            ? 'Creating invoice…'
                            : 'Renew'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Segmented Category Switcher matching EmailLogin.jsx */}
          <div className="space-y-2.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" role="tablist" aria-label="Service categories">
              {[
                { key: 'ecommerce', meta: SOCIAL_AGENT_PLANS.ecommerce },
                { key: 'digital', meta: SOCIAL_AGENT_PLANS.digital },
              ].map(({ key, meta }) => {
                const active = category === key;
                return (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      setCategory(key);
                      setOrderModeId('');
                    }}
                    className={`flex min-h-[76px] cursor-pointer flex-col items-start justify-center rounded-xl border px-4 py-3.5 text-left transition-all ${
                      active
                        ? 'border-sky-400/75 bg-sky-500/15 shadow-[0_0_0_1px_rgba(56,189,248,0.2)]'
                        : 'border-slate-800 bg-slate-900/60 hover:border-slate-600 hover:bg-slate-900/90'
                    }`}
                  >
                    <strong className={`text-base font-extrabold ${active ? 'text-white' : 'text-slate-200'}`}>
                      {meta.label}
                    </strong>
                    <span className={`mt-1 text-xs leading-snug ${active ? 'text-sky-200' : 'text-slate-400'}`}>
                      {meta.subtitle}
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="px-1 text-xs text-slate-400 sm:text-sm">{activePlanMeta.audience}</p>
          </div>

          {/* Main 2-Column Plan Builder + Sticky Order Summary */}
          <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
            {/* Left: Builder Shell matching EmailLogin.jsx */}
            <div className="min-w-0 rounded-2xl border border-slate-800 bg-slate-900/65 p-4 sm:p-5">
              {/* Builder header */}
              <div className="mb-4 flex flex-col gap-3 border-b border-slate-800 pb-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-sky-400">
                    Choose your own plan · 1 USD = ৳{USD_TO_BDT}
                  </span>
                  <h3 className="m-0 mt-1 text-xl font-black tracking-tight text-white">
                    {activePlanMeta.label}
                  </h3>
                </div>
                <div className="rounded-xl border border-sky-400/30 bg-sky-500/10 px-3.5 py-2 sm:text-right">
                  <small className="block text-[11px] text-sky-200/80">
                    Monthly total ({formatUsd(combinedUsd)})
                  </small>
                  <strong className="block text-xl font-black text-white">
                    {formatBdt(combinedBdt)}
                  </strong>
                </div>
              </div>

              {/* Site Section (ABOVE Social Section) */}
              <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950/35">
                <div className="border-b border-slate-800 bg-slate-900/90 px-4 py-2.5">
                  <h4 className="m-0 text-sm font-bold text-sky-200">Site Section</h4>
                </div>
                <div className="grid grid-cols-1 gap-3 p-3.5 sm:grid-cols-2">
                  {activeCategoryConfig.siteAddonIds.map((id) => renderBuilderToggleRow(id))}
                </div>
              </div>

              {/* Social Section (BELOW Site Section) */}
              <div className="mt-4 overflow-hidden rounded-xl border border-slate-800 bg-slate-950/35">
                <div className="border-b border-slate-800 bg-slate-900/90 px-4 py-2.5">
                  <h4 className="m-0 text-sm font-bold text-sky-200">Social Section</h4>
                </div>
                <div className="space-y-3 p-3.5">
                  {/* Base Plan (Explicit opt-in toggle — NOT auto-selected) */}
                  {baseItem && (() => {
                    const baseSelected = baseItem.available && selectedAddonIds.includes(baseItem.id);
                    return (
                      <button
                        type="button"
                        disabled={!baseItem.available}
                        aria-pressed={baseSelected}
                        onClick={() => toggleAddon(baseItem.id)}
                        className={`group flex w-full items-start gap-3.5 rounded-xl border p-4 text-left transition-all ${
                          !baseItem.available
                            ? 'cursor-not-allowed border-slate-800/70 bg-slate-950/40 opacity-50'
                            : baseSelected
                              ? 'cursor-pointer border-sky-400/70 bg-sky-500/10 shadow-[0_0_0_1px_rgba(56,189,248,0.22)]'
                              : 'cursor-pointer border-slate-800 bg-slate-950/60 hover:border-slate-600 hover:bg-slate-900/70'
                        }`}
                      >
                        <span
                          className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-[11px] font-bold transition-colors ${
                            baseSelected
                              ? 'border-sky-300 bg-sky-300 text-slate-950'
                              : 'border-slate-600 bg-slate-900 text-transparent group-hover:border-slate-400'
                          }`}
                          aria-hidden="true"
                        >
                          <Check className="h-3.5 w-3.5 stroke-[3]" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${
                                baseSelected ? 'border-sky-400/40 bg-sky-500/15 text-sky-300' : 'border-slate-700/80 bg-slate-900 text-slate-300'
                              }`}>
                                <BaseIcon className="h-4 w-4" />
                              </span>
                              <span className="text-sm font-bold text-white">{baseItem.name}</span>
                              <span className="rounded-md border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-300">
                                Optional
                              </span>
                            </div>
                            <div className="shrink-0 text-right leading-tight">
                              {baseItem.available ? (
                                <>
                                  <span className="block text-sm font-extrabold text-sky-200">{formatBdt(baseItem.priceBdt)}</span>
                                  <span className="block text-[11px] font-medium text-slate-400">{formatUsd(baseItem.priceUsd)} / {baseItem.days}d</span>
                                </>
                              ) : (
                                <span className="text-xs font-semibold text-slate-500">Unavailable</span>
                              )}
                            </div>
                          </div>
                          <p className="mt-1.5 text-xs leading-relaxed text-slate-300">{baseItem.description}</p>
                        </div>
                      </button>
                    );
                  })()}

                  {/* Order Mode (F & E-Commerce) */}
                  {activeCategoryConfig.orderModeIds.length > 0 && (
                    <div className="rounded-xl border border-slate-800/90 bg-slate-950/50 p-3.5">
                      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-baseline gap-2">
                          <span className="text-xs font-bold uppercase tracking-wider text-slate-200">
                            Order Mode
                          </span>
                          <span className="text-[11px] text-slate-400">
                            {tGuide('ঐচ্ছিক — প্রয়োজন হলে ১টি select করুন', 'Optional — select 1 if needed')}
                          </span>
                        </div>
                        {orderModeId && (
                          <button
                            type="button"
                            onClick={() => setOrderModeId('')}
                            className="cursor-pointer text-[11px] font-semibold text-slate-400 hover:text-white"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        {activeCategoryConfig.orderModeIds.map((id) => {
                          const item = resolvedCatalog[id];
                          if (!item) return null;
                          const selected = orderModeId === id;
                          const Icon = SERVICE_ICONS[id] || ShieldCheck;
                          return (
                            <label
                              key={id}
                              className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 transition-all ${
                                !item.available
                                  ? 'cursor-not-allowed border-slate-800 opacity-50'
                                  : selected
                                    ? 'border-sky-400/75 bg-sky-500/12 shadow-[0_0_0_1px_rgba(56,189,248,0.2)]'
                                    : 'border-slate-800 bg-slate-900/50 hover:border-slate-600'
                              }`}
                            >
                              <input
                                type="radio"
                                name="sa-order-mode"
                                disabled={!item.available}
                                checked={selected}
                                onChange={() => setOrderModeId(id)}
                                className="sr-only"
                              />
                              <span
                                className={`mt-0.5 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full border ${
                                  selected ? 'border-sky-300 bg-sky-300' : 'border-slate-600 bg-slate-900'
                                }`}
                                aria-hidden="true"
                              >
                                {selected && <span className="h-2 w-2 rounded-full bg-slate-950" />}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="flex min-w-0 items-center gap-1.5 text-sm font-bold text-white">
                                    <Icon className="h-3.5 w-3.5 shrink-0 text-sky-300" />
                                    <span className="truncate">{item.name}</span>
                                  </span>
                                </div>
                                <p className="mt-1 text-xs leading-relaxed text-slate-400">{item.description}</p>
                                <p className="mt-2 text-xs font-extrabold text-sky-200">
                                  {item.priceBdt === 0
                                    ? 'FREE (৳0 / $0.00)'
                                    : `+ ${formatBdt(item.priceBdt)} (${formatUsd(item.priceUsd)}) / ${item.days}d`}
                                </p>
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Social Add-ons Grid */}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {activeCategoryConfig.socialAddonIds.map((id) => renderBuilderToggleRow(id))}
                  </div>
                </div>
              </div>

              {/* Notifications & Courier (shared brand-scoped settings for both E-commerce and EdTech) */}
              <NotificationsCourierControls
                brandId={activeBrandId}
                brandCode={selectedBrand?.brand_unique_code || selectedBrand?.unique_code || ''}
                brand={selectedBrand}
                serviceStates={scopedServiceStates}
              />
            </div>

            {/* Right: Sticky Order Summary Panel */}
            <aside className="rounded-2xl border border-sky-500/35 bg-gradient-to-b from-slate-900/95 to-slate-950/95 p-5 shadow-xl lg:sticky lg:top-5">
              <p className="m-0 text-[11px] font-bold uppercase tracking-wider text-sky-400">
                {selectedBrand ? `${selectedBrand.name} · ` : ''}
                {activePlanMeta.label}
              </p>
              <h3 className="m-0 mt-1 text-lg font-extrabold text-white">Order Summary</h3>
              <p className="mt-0.5 text-xs text-slate-400">
                {selectedServiceItems.length} service{selectedServiceItems.length === 1 ? '' : 's'} · 30-day cycle
              </p>

              <div className="my-4 rounded-xl border border-slate-800 bg-slate-950/80 p-3.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-xs font-medium text-slate-400">Plan Total</span>
                  <span className="text-xs font-semibold text-sky-300">{formatUsd(planTotalUsd)} / 30d</span>
                </div>
                <div className="mt-1 text-3xl font-black tracking-tight text-white">
                  {formatBdt(planTotalBdt)}
                </div>
              </div>

              {/* Selected line items */}
              <div className="divide-y divide-slate-800/80 border-y border-slate-800">
                {selectedServiceItems.length === 0 ? (
                  <p className="py-3 text-xs text-slate-400">
                    Select only the service(s) you need from Site Section or Social Section.
                  </p>
                ) : selectedServiceItems.map((item) => (
                  <div key={item.id} className="flex items-start justify-between gap-3 py-2.5 text-xs">
                    <span className="min-w-0 font-medium text-slate-200">{item.name}</span>
                    <span className="shrink-0 text-right font-semibold text-slate-300">
                      {item.priceBdt === 0 ? 'FREE' : (
                        <>
                          <span className="block text-white">{formatBdt(item.priceBdt)}</span>
                          <span className="block text-[10px] font-normal text-slate-400">{formatUsd(item.priceUsd)}</span>
                        </>
                      )}
                    </span>
                  </div>
                ))}
              </div>

              {/* Optional server-gated coupon box */}
              {showCouponBox && (
                <div className="mt-4 space-y-1.5">
                  <label htmlFor="sa-coupon" className="block text-xs font-semibold text-slate-300">
                    Coupon code (optional)
                  </label>
                  <input
                    id="sa-coupon"
                    type="text"
                    value={couponCode}
                    onChange={(event) => setCouponCode(event.target.value.toUpperCase())}
                    placeholder="SAVE10"
                    autoComplete="off"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-white placeholder:text-slate-600 focus:border-sky-400 focus:outline-none"
                  />
                  {couponInfo && <p className="text-xs font-medium text-emerald-400">{couponInfo}</p>}
                  <p className="text-[11px] text-slate-500">
                    Discount is validated server-side when generating the invoice.
                  </p>
                </div>
              )}

              <button
                type="button"
                onClick={handleRequestPlan}
                disabled={creatingInvoice || !selectedServiceItems.length}
                className="mt-5 w-full cursor-pointer rounded-xl bg-sky-300 px-4 py-3 text-sm font-extrabold text-slate-950 shadow-lg shadow-sky-500/15 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                {creatingInvoice ? 'Creating invoice…' : `Request this plan · ${formatBdt(planTotalBdt)}`}
              </button>
              <p className="mt-3 text-[11px] leading-relaxed text-slate-500">
                Prices are validated server-side when the invoice is created. Final payable amount always matches active server pricing.
              </p>
            </aside>
          </div>

          <section className="rounded-2xl border border-cyan-500/20 bg-slate-900/65 p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="m-0 text-base font-bold text-white">EdTech Exams &amp; Courses — Evaluation Rates</h3>
                <p className="mt-0.5 text-xs text-slate-400">
                  Live rates synced with platform pricing. Unlimited students on every online MCQ exam.
                </p>
              </div>
              <span className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-bold text-emerald-200">
                {Number(serverPricingMap.edtech_mcq_extra_exam?.free_quota ?? EDTECH_EXAM_RATES.mcqFreeExamsPerMonth)} Free Exams / Month
              </span>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              {[
                {
                  id: 'edtech_mcq_extra_exam',
                  label: 'Online MCQ Quota',
                  detail: 'First 10 exams/mo free · Unlimited students · per extra exam starting #11',
                  usd: Number(serverPricingMap.edtech_mcq_extra_exam?.price_usd ?? EDTECH_EXAM_RATES.mcqExtraExamUsd),
                  bdt: roundPlainBdt(serverPricingMap.edtech_mcq_extra_exam?.price ?? EDTECH_EXAM_RATES.mcqExtraExamBdt),
                  unit: 'extra exam',
                },
                {
                  id: 'edtech_omr_page',
                  label: 'Offline OMR Evaluation',
                  detail: 'Per submitted sheet/page evaluated automatically',
                  usd: Number(serverPricingMap.edtech_omr_page?.price_usd ?? EDTECH_EXAM_RATES.omrPerPageUsd),
                  bdt: roundPlainBdt(serverPricingMap.edtech_omr_page?.price ?? EDTECH_EXAM_RATES.omrPerPageBdt),
                  unit: 'page',
                },
                {
                  id: 'edtech_cq_page',
                  label: 'Offline CQ / Written Evaluation',
                  detail: 'Per submitted written page evaluated',
                  usd: Number(serverPricingMap.edtech_cq_page?.price_usd ?? EDTECH_EXAM_RATES.cqPerPageUsd),
                  bdt: roundPlainBdt(serverPricingMap.edtech_cq_page?.price ?? EDTECH_EXAM_RATES.cqPerPageBdt),
                  unit: 'page',
                },
              ].map((item) => (
                <div key={item.id} className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
                  <p className="text-xs font-bold text-cyan-200">{item.label}</p>
                  <p className="mt-1 text-lg font-extrabold text-white">
                    {formatUsd(item.usd)} <span className="text-xs font-normal text-slate-400">/ {item.unit}</span>
                  </p>
                  <p className="text-[11px] font-semibold text-emerald-300">{formatBdt(item.bdt)} / {item.unit}</p>
                  <p className="mt-1.5 text-[11px] text-slate-400">{item.detail}</p>
                </div>
              ))}
            </div>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold text-slate-300">Top up Exam Credits:</span>
                {[5, 10, 25, 50].map((amt) => (
                  <button
                    key={amt}
                    type="button"
                    onClick={() => setExamTopupAmount(amt)}
                    className={`cursor-pointer rounded-md border px-2.5 py-1 text-xs font-bold transition ${
                      Number(examTopupAmount) === amt
                        ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                        : 'border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    ${amt}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={busyExamTopup}
                onClick={() => void handleTopUpExamCredits()}
                className="cursor-pointer rounded-lg bg-cyan-400 px-4 py-2 text-xs font-extrabold text-slate-950 transition hover:bg-cyan-300 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busyExamTopup ? 'Creating invoice…' : `Top Up Exam Credits ($${Number(examTopupAmount).toFixed(0)})`}
              </button>
            </div>
          </section>

          <EdTechMediaPricing
            variant="billing"
            streamEnabled={edtechStreamEnabled}
            storagePricingMap={serverPricingMap}
            liveRate={liveClassRate}
            livePackages={liveTopupPackages}
            busyStorageId={renewingServiceId}
            busyLiveTopup={busyLiveTopup}
            onBuyStorage={(planId) => void submitInvoice([planId], { renewId: planId })}
            onTopUpLive={(packId) => void handleTopUpLiveCredits(packId)}
          />
        </>
      ) : (
        <section className="rounded-2xl border border-slate-800 bg-slate-900/65 p-4 sm:p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="m-0 text-lg font-bold text-white">My Invoices</h3>
              <p className="mt-0.5 text-xs text-slate-400">
                Every service invoice is kept for 30 days. Pending invoices can be cancelled within 15 minutes.
              </p>
            </div>
            <button
              type="button"
              onClick={loadBilling}
              disabled={billingLoading}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${billingLoading ? 'animate-spin' : ''}`} />
              {billingLoading ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>

          {billingError && (
            <p role="alert" className="mb-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {billingError}
            </p>
          )}

          {billingLoading && invoices.length === 0 && (
            <p className="text-sm text-slate-400">Loading invoices…</p>
          )}

          {!billingLoading && invoices.length === 0 && !billingError && (
            <div className="rounded-xl border border-dashed border-slate-700/80 bg-slate-950/50 px-4 py-6 text-center text-sm text-slate-400">
              No invoices yet. Select services in the Plans tab and click “Request this plan”.
            </div>
          )}

          <div className="space-y-3">
            {invoices.map((invoice) => {
              const badgeClass = invoice.status === 'paid'
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                : invoice.status === 'pending'
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                  : 'border-slate-600 bg-slate-800/70 text-slate-300';
              const deadline = Date.parse(invoice.cancel_deadline || invoice.expires_at || '');
              const minutesLeft = Number.isFinite(deadline)
                ? Math.max(0, Math.ceil((deadline - Date.now()) / 60000))
                : 0;
              return (
                <div
                  key={invoice.invoice_no}
                  className="flex flex-col justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/65 p-4 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <strong className="font-mono text-sm text-white">{invoice.invoice_no}</strong>
                      <span className={`rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${badgeClass}`}>
                        {invoice.status}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-400">
                      {new Date(invoice.created_at).toLocaleString()} · {formatDualPrice(invoice.amount, invoice.currency, invoice.amount_usd, invoice.amount_bdt)}
                      {invoice.kind === 'edtech_topup' ? ' · EdTech top-up' : ''}
                    </p>
                    {Array.isArray(invoice.items) && invoice.items.length > 0 && (
                      <p className="mt-1 text-xs text-slate-300">
                        {invoice.items.map((item) => item.name || item.service_id).join(', ')}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {invoice.status === 'pending' && invoice.pay_url && (
                      <a
                        className="inline-flex items-center justify-center rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white no-underline transition hover:bg-emerald-500"
                        href={billingUrl(invoice.pay_url)}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Pay / View
                      </a>
                    )}
                    {invoice.can_cancel && (
                      <button
                        type="button"
                        onClick={() => handleCancelInvoice(invoice.invoice_no)}
                        disabled={cancellingInvoice === invoice.invoice_no}
                        className="cursor-pointer rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-bold text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
                      >
                        {cancellingInvoice === invoice.invoice_no
                          ? 'Cancelling…'
                          : `Cancel (${minutesLeft}m)`}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
