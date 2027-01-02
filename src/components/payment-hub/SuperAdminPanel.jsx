import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Inbox, Loader2, Mail, Paperclip, Printer, QrCode, RefreshCw, Send, ShieldCheck, Upload } from 'lucide-react';
import { showToast } from './uiBridge';
import CategoryFeaturesPanel from './CategoryFeaturesPanel';
import SandboxDeploymentTab from './SandboxDeploymentTab';
import BrandRunningSubscriptionsTab from './BrandRunningSubscriptionsTab';
import {
  adjustAdminEdtechQuota,
  destroyBaileysShard,
  fetchAccessMe,
  fetchAdminCoupons,
  fetchAdminDomainDiagnostic,
  fetchAdminEdtechQuota,
  fetchAdminEdtechQuotaBrands,
  fetchAdminPaymentEmailStatus,
  fetchAdminServicesSummary,
  fetchBaileysAdmin,
  fetchBillingSettings,
  fetchEmailInboxAttachment,
  fetchEmailInboxFolders,
  fetchEmailInboxMessage,
  fetchEmailInboxMessages,
  fetchFreeGrants,
  fetchInfluencers,
  fetchInfluencerPayoutThreads,
  fetchMfsProviders,
  fetchPayMethodConfig,
  fetchPaymentReports,
  fetchPlatformPricing,
  fetchRizonPaymentMailStats,
  fetchRizonPaymentMails,
  fetchSmsRules,
  fetchSubAdmins,
  fetchSupportCallQueue,
  fetchAdminTelegramStatus,
  fetchTelegramDebug,
  fetchTelegramWebhookInfo,
  registerAdminTelegramWebhook,
  answerSupportCall,
  deleteAdminCoupon,
  grantFreeAccess,
  markInfluencerPaymentDone,
  overrideAdminService,
  pauseBrandPayments,
  paymentReportProofUrl,
  reconcileBaileysShards,
  replyEmailInboxMessage,
  resolvePaymentReport,
  revokeFreeAccess,
  sendInfluencerPayoutMessage,
  setEmailInboxRead,
  setSupportPresence,
  toggleServiceGlobal,
  unpauseBrandPayments,
  updateBaileysSettings,
  updateBillingSettings,
  updateCouponQuota,
  updateEdtechStreamFlag,
  updateInfluencerCouponTerms,
  updateMfsProviders,
  updatePayMethodConfig,
  updateServicePrice,
  updateServiceVisibility,
  updateSmsRules,
  uploadPayMethodQr,
  upsertAdminCoupon,
  upsertInfluencer,
  upsertSubAdmin,
} from './accessClient';

const TABS = [
  ['pricing', 'PDF Pricing'],
  ['subscriptions', 'Brand Running Subscriptions'],
  ['payments', 'QR + Address'],
  ['mfs', 'MFS Providers (ON/OFF + Limits)'],
  ['sms', 'SMS Rules (Country-wise)'],
  ['categories', 'Customer Portal Features'],
  ['influencers', 'Influencers'],
  ['payouts', 'Influencer Payout Messages'],
  ['reports', 'Reports (Pause / Unpause)'],
  // Two SEPARATE email Workers, two SEPARATE tabs (never merged).
  ['rizonmail', 'Rizon Payment Mail'],
  ['inbox', 'Email Routing Inbox'],
  ['baileys', 'WhatsApp / Baileys'],
  ['edtech_debug', 'Live Quota & Telegram Debug'],
  ['deployment', 'Deployment'],
  ['subadmins', 'Sub-Admins'],
];

// report@ / info@ / support@ — the only three folders `email-routing-worker` owns.
const INBOX_FOLDER_META = [
  ['report', 'report@socialagent.site'],
  ['info', 'info@socialagent.site'],
  ['support', 'support@socialagent.site'],
];

const MFS_LIMIT_FIELDS = [
  ['daily_amount_limit', 'Daily Amount (৳)'],
  ['daily_count_limit', 'Daily Count'],
  ['monthly_amount_limit', 'Monthly Amount (৳)'],
  ['monthly_count_limit', 'Monthly Count'],
];

function mfsFormFromProviders(doc = {}) {
  const out = {};
  for (const entry of Array.isArray(doc.providers) ? doc.providers : []) {
    if (!entry?.provider) continue;
    out[entry.provider] = {
      provider: entry.provider,
      label: entry.label || entry.provider,
      enabled: entry.enabled === true,
      daily_amount_limit: String(entry.daily_amount_limit ?? 0),
      daily_count_limit: String(entry.daily_count_limit ?? 0),
      monthly_amount_limit: String(entry.monthly_amount_limit ?? 0),
      monthly_count_limit: String(entry.monthly_count_limit ?? 0),
    };
  }
  return out;
}

const SMS_FIELDS = [
  ['sender_number', 'Sender Numbers', 'text'],
  ['text_filter', 'Text Filter (Regex)', 'text'],
  ['headers', 'Headers JSON', 'json'],
  ['json_payload_template', 'Payload Template', 'json'],
  ['webhook_edge_url', 'Webhook Edge URL', 'text'],
  ['heartbeat_edge_url', 'Heartbeat Edge URL', 'text'],
];

function smsFormFromRule(rule = {}) {
  return {
    country: rule.country || 'Bangladesh',
    sender_number: rule.sender_number || '',
    text_filter: rule.text_filter || '',
    headers: rule.headers || '{"Content-Type":"application/json"}',
    json_payload_template: rule.json_payload_template || '',
    webhook_edge_url: rule.webhook_edge_url || 'https://checkout.socialagent.site/api/sms-forwarder',
    heartbeat_edge_url: rule.heartbeat_edge_url || 'https://checkout.socialagent.site/api/sms-forwarder/heartbeat',
    project_url: rule.project_url || 'socialagent.site',
    ws_channel: rule.ws_channel || 'all_devices',
    dashboard_url: rule.dashboard_url || 'https://socialagent.site/dashboard',
  };
}

export default function SuperAdminPanel() {
  const [me, setMe] = useState(null);
  const [tab, setTab] = useState('pricing');
  const [pricing, setPricing] = useState(null);
  const [prices, setPrices] = useState({});
  const [usdPrices, setUsdPrices] = useState({});
  const [payMethods, setPayMethods] = useState([]);
  const [platformBillingBrand, setPlatformBillingBrand] = useState('');
  const [influencers, setInfluencers] = useState([]);
  const [subAdmins, setSubAdmins] = useState([]);
  const [permissionKeys, setPermissionKeys] = useState([]);
  const [smsRules, setSmsRules] = useState(null);
  const [smsForm, setSmsForm] = useState(() => smsFormFromRule({}));
  const [mfsDoc, setMfsDoc] = useState(null);
  const [mfsForm, setMfsForm] = useState({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [influencerForm, setInfluencerForm] = useState({ email: '', code: '', discount_pct: 10, commission_pct: 40, max_uses: '' });
  const [quota, setQuota] = useState({ code: '', max_uses: '' });
  const [subAdminForm, setSubAdminForm] = useState({ email: '', permissions: [], status: 'active' });
  // Separate coupon toggles (`platform:billing-settings`) + Adaptive Streaming flag (`feature:edtech_stream_enabled`).
  const [billingSettings, setBillingSettings] = useState({
    show_coupon_box: true,
    show_influencer_coupons: true,
    show_admin_coupons: true,
    edtech_stream_enabled: false,
  });
  const [couponEdits, setCouponEdits] = useState({});
  // Standalone Admin Custom Text Coupons (NO QR codes) + Free Grants (৳0 / lifetime).
  const [adminCoupons, setAdminCoupons] = useState([]);
  const [adminCouponForm, setAdminCouponForm] = useState({
    code: '',
    discount_pct: '50',
    duration_type: 'n_months',
    duration_months: '5',
    max_uses: '',
    expires_at: '',
    note: '',
  });
  const [freeGrants, setFreeGrants] = useState([]);
  const [freeGrantForm, setFreeGrantForm] = useState({
    target_type: 'brand',
    target_id: '',
    discount_pct: '100',
    duration_type: 'lifetime',
    duration_months: '1',
    note: '',
  });
  const [paymentEmailStatus, setPaymentEmailStatus] = useState(null);
  const [serviceSummaryClient, setServiceSummaryClient] = useState('');
  const [serviceSummary, setServiceSummary] = useState(null);
  const [overrideForm, setOverrideForm] = useState({
    client_id: '',
    service_id: 'courier',
    action: 'extend',
    days: '30',
  });
  // Editable Bangla QR guide (`platform:pay-methods` -> `bangla_qr_guide_text`).
  const [banglaGuide, setBanglaGuide] = useState('');
  // Payment reports (support-report-worker) + per-brand pause state.
  const [reports, setReports] = useState([]);
  const [reportBrands, setReportBrands] = useState({});
  const [reportBrandFilter, setReportBrandFilter] = useState('');
  const [reportsLoading, setReportsLoading] = useState(false);
  // Influencer payout threads (single InfluencerChatObject).
  const [payoutThreads, setPayoutThreads] = useState([]);
  const [payoutDrafts, setPayoutDrafts] = useState({});
  const [payoutReply, setPayoutReply] = useState({});
  // Live support queue (SupportCallHubObject): presence + Waiting / Connected calls.
  const [queue, setQueue] = useState(null);
  // Most recently picked-up call so the admin always sees a direct clickable room link.
  const [pickedCall, setPickedCall] = useState(null);
  // Rizon Payment Mail — read-only list from `rizon-email-worker` (separate Worker).
  const [rizonMails, setRizonMails] = useState([]);
  const [rizonMailStats, setRizonMailStats] = useState(null);
  const [rizonMailLoading, setRizonMailLoading] = useState(false);
  // Email Routing Inbox — report@ / info@ / support@ from `email-routing-worker`.
  const [inboxFolders, setInboxFolders] = useState(null);
  const [inboxFolder, setInboxFolder] = useState('report');
  const [inboxMessages, setInboxMessages] = useState([]);
  const [inboxUnreadOnly, setInboxUnreadOnly] = useState(false);
  const [inboxSelected, setInboxSelected] = useState(null);
  const [inboxLoading, setInboxLoading] = useState(false);
  const [inboxReply, setInboxReply] = useState('');
  const [inboxBusy, setInboxBusy] = useState('');
  // WhatsApp / Baileys Manager (Super Admin only — separate Worker).
  const [baileysState, setBaileysState] = useState(null);
  const [baileysForm, setBaileysForm] = useState({ enabled: false, clients_per_shard: 10, max_shards: 100 });
  const [baileysLoading, setBaileysLoading] = useState(false);
  // Super Admin: EdTech live/video quota & Telegram login diagnostics.
  const [quotaBrand, setQuotaBrand] = useState(() => {
    try {
      return window.localStorage.getItem('sa_edtech_quota_brand') || '';
    } catch {
      return '';
    }
  });
  const [quotaBrands, setQuotaBrands] = useState([]);
  const [quotaData, setQuotaData] = useState(null);
  const [quotaExists, setQuotaExists] = useState(null);
  const [quotaMinutes, setQuotaMinutes] = useState('60');
  const [quotaBusy, setQuotaBusy] = useState('');
  const [quotaFeedback, setQuotaFeedback] = useState(null);
  const [tgDebug, setTgDebug] = useState(null);
  const [tgWebhookInfo, setTgWebhookInfo] = useState(null);
  const [tgBusy, setTgBusy] = useState('');
  const [diagHost, setDiagHost] = useState('');
  const [diagResult, setDiagResult] = useState(null);
  const [diagBusy, setDiagBusy] = useState(false);
  const [diagError, setDiagError] = useState('');

  const permissions = me?.permissions || [];
  const isSuper = me?.role?.role === 'super_admin';
  const can = (key) => isSuper || permissions.includes(key);
  // Email tabs: Super Admin or an approved RBAC role. The Workers enforce the same
  // rule server-side (401 without a session, 403 without the permission).
  const emailView = isSuper
    || permissions.includes('support_calls.manage')
    || permissions.includes('invoices.view')
    || permissions.includes('invoices.audit');
  const emailReply = isSuper || permissions.includes('support_calls.manage');
  // Hide restricted tabs from roles that cannot access them; the server still 403s.
  const visibleTabs = TABS.filter(([key]) => {
    if (key === 'rizonmail' || key === 'inbox') return emailView;
    if (key === 'baileys' || key === 'deployment' || key === 'subscriptions' || key === 'edtech_debug') return isSuper;
    if (key === 'categories') return isSuper || permissions.includes('pricing.edit');
    return true;
  });

  const loadMe = useCallback(async () => {
    const result = await fetchAccessMe();
    if (result.ok) setMe(result.data);
    else setMe(null);
  }, []);

  const loadPricing = useCallback(async () => {
    const result = await fetchPlatformPricing();
    if (!result.ok) return;
    setPricing(result.data.pricing || null);
    const nextBdt = {};
    const nextUsd = {};
    for (const service of result.data.pricing?.services || []) {
      nextBdt[service.id] = service.price;
      nextUsd[service.id] = service.price_usd ?? (Math.round(((Number(service.price) || 0) / 125) * 100) / 100);
    }
    setPrices(nextBdt);
    setUsdPrices(nextUsd);
  }, []);

  const loadPayMethods = useCallback(async () => {
    const result = await fetchPayMethodConfig();
    if (!result.ok) return;
    const rawMap = result.data.methods && typeof result.data.methods === 'object' ? result.data.methods : {};
    const list = Array.isArray(result.data.public) ? result.data.public : [];
    setPayMethods(list.map((entry) => {
      const raw = rawMap[entry.method] || {};
      const supportsAddress = entry.method === 'rizon' || entry.method === 'redotpay';
      return {
        ...entry,
        address: supportsAddress ? String(raw.address ?? entry.address ?? '') : '',
        account_id: supportsAddress ? String(raw.account_id ?? entry.account_id ?? '') : '',
      };
    }));
    setPlatformBillingBrand(String(result.data.platform_billing_brand_id || ''));
    setBanglaGuide(String(result.data.bangla_qr_guide_text || ''));
  }, []);

  const loadReports = useCallback(async (brandOverride) => {
    const query = typeof brandOverride === 'string' ? brandOverride : reportBrandFilter;
    const cleanBrand = String(query || '').trim();
    setReportsLoading(true);
    const result = await fetchPaymentReports(cleanBrand);
    setReportsLoading(false);
    if (!result.ok) return;
    setReports(Array.isArray(result.data.reports) ? result.data.reports : []);
    setReportBrands(result.data.brands && typeof result.data.brands === 'object' ? result.data.brands : {});
  }, [reportBrandFilter]);

  const loadPayoutThreads = useCallback(async () => {
    const result = await fetchInfluencerPayoutThreads();
    if (!result.ok) return;
    setPayoutThreads(Array.isArray(result.data.threads) ? result.data.threads : []);
  }, []);

  const loadInfluencers = useCallback(async () => {
    const result = await fetchInfluencers();
    if (!result.ok) return;
    setInfluencers(Array.isArray(result.data.influencers) ? result.data.influencers : []);
  }, []);

  const loadBillingSettings = useCallback(async () => {
    const result = await fetchBillingSettings();
    if (!result.ok) return;
    setBillingSettings(result.data.billing_settings || {
      show_coupon_box: true,
      show_influencer_coupons: true,
      show_admin_coupons: true,
      edtech_stream_enabled: false,
    });
  }, []);

  const loadAdminCoupons = useCallback(async () => {
    const result = await fetchAdminCoupons();
    if (!result.ok) return;
    setAdminCoupons(Array.isArray(result.data.coupons) ? result.data.coupons : []);
  }, []);

  const loadFreeGrants = useCallback(async () => {
    const result = await fetchFreeGrants();
    if (!result.ok) return;
    setFreeGrants(Array.isArray(result.data.grants) ? result.data.grants : []);
  }, []);

  const loadPaymentEmailStatus = useCallback(async () => {
    const result = await fetchAdminPaymentEmailStatus();
    if (!result.ok) return;
    setPaymentEmailStatus(result.data?.status || result.data || null);
  }, []);

  const loadServicesSummary = useCallback(async (explicitClientId) => {
    const cid = String(explicitClientId ?? serviceSummaryClient).trim();
    const result = await fetchAdminServicesSummary(cid);
    if (!result.ok) return;
    setServiceSummary(result.data || null);
  }, [serviceSummaryClient]);

  const loadSubAdmins = useCallback(async () => {
    const result = await fetchSubAdmins();
    if (!result.ok) return;
    setSubAdmins(Array.isArray(result.data.sub_admins) ? result.data.sub_admins : []);
    setPermissionKeys(Array.isArray(result.data.permission_keys) ? result.data.permission_keys : []);
  }, []);

  const loadSmsRules = useCallback(async () => {
    const result = await fetchSmsRules();
    if (!result.ok) return;
    const doc = result.data.sms_rules || null;
    setSmsRules(doc);
    const rule = doc?.countries?.[doc?.default_country || 'Bangladesh'] || doc?.countries?.Bangladesh;
    setSmsForm(smsFormFromRule(rule || {}));
  }, []);

  const loadMfsProviders = useCallback(async () => {
    const result = await fetchMfsProviders();
    if (!result.ok) return;
    const doc = result.data.providers || null;
    setMfsDoc(doc);
    setMfsForm(mfsFormFromProviders(doc || {}));
  }, []);

  const loadRizonMail = useCallback(async () => {
    setRizonMailLoading(true);
    const [mails, stats] = await Promise.all([fetchRizonPaymentMails(100), fetchRizonPaymentMailStats()]);
    setRizonMailLoading(false);
    if (mails.ok) setRizonMails(Array.isArray(mails.data.messages) ? mails.data.messages : []);
    if (stats.ok) setRizonMailStats(stats.data);
  }, []);

  const loadInboxFolders = useCallback(async () => {
    const result = await fetchEmailInboxFolders();
    if (result.ok) setInboxFolders(result.data);
  }, []);

  const loadInboxMessages = useCallback(async (folder, unreadOnly = false) => {
    setInboxLoading(true);
    const result = await fetchEmailInboxMessages(folder, { limit: 50, unreadOnly });
    setInboxLoading(false);
    if (result.ok) setInboxMessages(Array.isArray(result.data.messages) ? result.data.messages : []);
    else setInboxMessages([]);
  }, []);

  const loadBaileysAdmin = useCallback(async () => {
    setBaileysLoading(true);
    const result = await fetchBaileysAdmin();
    setBaileysLoading(false);
    if (!result.ok) {
      setBaileysState(null);
      return;
    }
    setBaileysState(result.data);
    setBaileysForm({
      enabled: result.data.enabled === true,
      clients_per_shard: Number(result.data.clients_per_shard) || 10,
      max_shards: Number(result.data.max_shards) || 100,
    });
  }, []);

  useEffect(() => {
    void (async () => {
      setLoading(true);
      await loadMe();
      setLoading(false);
    })();
  }, [loadMe]);

  useEffect(() => {
    if (!me?.role) return;
    if (can('pricing.edit') || can('pricing.visibility')) void loadPricing();
    if (can('qr.manage')) void loadPayMethods();
    if (can('qr.manage')) void loadMfsProviders();
    if (can('pricing.edit') || can('pricing.visibility')) void loadSmsRules();
    if (can('influencers.manage')) void loadInfluencers();
    if (can('influencers.manage') || can('pricing.edit')) void loadBillingSettings();
    if (isSuper) {
      void loadAdminCoupons();
      void loadFreeGrants();
      void loadPaymentEmailStatus();
      void loadServicesSummary('');
    }
    if (can('influencers.manage') || can('support_calls.manage')) void loadPayoutThreads();
    if (can('invoices.view') || can('invoices.audit') || can('support_calls.manage')) void loadReports();
    if (can('subadmins.manage')) void loadSubAdmins();
  }, [
    me,
    isSuper,
    loadPricing,
    loadPayMethods,
    loadMfsProviders,
    loadSmsRules,
    loadInfluencers,
    loadBillingSettings,
    loadAdminCoupons,
    loadFreeGrants,
    loadPaymentEmailStatus,
    loadServicesSummary,
    loadPayoutThreads,
    loadReports,
    loadSubAdmins,
  ]);

  // The two email tabs live on two SEPARATE Workers; load them only when the tab is
  // open and the role allows it. The Workers re-check RBAC on every request.
  useEffect(() => {
    if (!me?.role || !emailView) return;
    if (tab === 'rizonmail') void loadRizonMail();
    if (tab === 'inbox') {
      void loadInboxFolders();
      void loadInboxMessages(inboxFolder, inboxUnreadOnly);
    }
  }, [tab, me, emailView, inboxFolder, inboxUnreadOnly, loadRizonMail, loadInboxFolders, loadInboxMessages]);

  useEffect(() => {
    if (!me?.role || !isSuper || tab !== 'baileys') return;
    void loadBaileysAdmin();
  }, [tab, me, isSuper, loadBaileysAdmin]);

  async function saveBaileysSettings() {
    setBusy('baileys-save');
    const result = await updateBaileysSettings({
      enabled: baileysForm.enabled === true,
      clients_per_shard: Number(baileysForm.clients_per_shard) || 10,
      max_shards: Number(baileysForm.max_shards) || 100,
    });
    setBusy('');
    if (!result.ok) {
      showToast(result.data?.error || 'Could not save Baileys settings.', 'error');
      return;
    }
    setBaileysState((prev) => ({ ...(prev || {}), ...result.data }));
    showToast(`WhatsApp Baileys ${result.data.enabled ? 'ENABLED' : 'DISABLED'} (${result.data.clients_per_shard} clients/shard).`, 'success');
    void loadBaileysAdmin();
  }

  async function runBaileysReconcile() {
    setBusy('baileys-reconcile');
    const result = await reconcileBaileysShards();
    setBusy('');
    if (!result.ok) {
      showToast(result.data?.error || 'Could not reconcile shards.', 'error');
      return;
    }
    await loadBaileysAdmin();
    showToast('Shard counts reconciled.', 'success');
  }

  async function forceDestroyBaileysShard(shardIndex, wipeAuth = false) {
    setBusy(`baileys-destroy-${shardIndex}-${wipeAuth ? 'wipe' : 'stop'}`);
    const result = await destroyBaileysShard(shardIndex, wipeAuth);
    setBusy('');
    if (!result.ok) {
      showToast(result.data?.error || 'Could not destroy shard container.', 'error');
      return;
    }
    await loadBaileysAdmin();
    showToast(`Shard ${shardIndex} destroyed${wipeAuth ? ' (auth wiped)' : ' (auth kept)'}.`, 'success');
  }

  async function savePrice(service) {
    setBusy(`price-${service.id}`);
    const nextBdt = Number(prices[service.id]);
    const nextUsdRaw = usdPrices[service.id];
    const nextUsd = nextUsdRaw !== undefined && nextUsdRaw !== '' && Number.isFinite(Number(nextUsdRaw))
      ? Number(nextUsdRaw)
      : undefined;
    const result = await updateServicePrice(service.id, nextBdt, nextUsd);
    setBusy('');
    if (!result.ok) {
      showToast(result.data.message || 'Could not save the price.', 'error');
      return;
    }
    const nextPricing = result.data.pricing;
    setPricing(nextPricing);
    if (nextPricing?.services) {
      const bdtMap = {};
      const usdMap = {};
      for (const s of nextPricing.services) {
        bdtMap[s.id] = s.price;
        usdMap[s.id] = s.price_usd ?? (Math.round(((Number(s.price) || 0) / 125) * 100) / 100);
      }
      setPrices(bdtMap);
      setUsdPrices(usdMap);
    }
    showToast('Price (BDT & USD) saved to live pricing.', 'success');
  }

  function printPricingPdf() {
    const escHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
    const liveRate = pricing?.live_class_rate || { usd_per_participant_min: 0.0022, bdt_per_participant_min: 0.275 };
    const formatLiveBdt = (value) => {
      const n = Number(value ?? 0.275);
      if (!Number.isFinite(n)) return '0.275';
      if (Math.abs(n * 100 - Math.round(n * 100)) < 1e-6) return n.toFixed(2);
      return n.toFixed(3).replace(/0+$/, '');
    };
    const groups = buildPricingCategoryGroups(pricing?.services || []);
    const sectionsHtml = groups.map(({ title, key, items }) => {
      const rows = items.map((svc) => {
        const bdt = Number(prices[svc.id] ?? svc.price ?? 0);
        const usd = Number(usdPrices[svc.id] ?? svc.price_usd ?? (bdt / 125));
        const unit = svc.billing_unit === 'per_extra_exam'
          ? 'per extra exam (10 free/mo)'
          : svc.billing_unit === 'per_page'
            ? 'per page'
            : 'monthly';
        const status = svc.global_enabled === false ? 'Global OFF' : (svc.visible === false ? 'Hidden' : 'Active');
        return `<tr>
          <td><strong>${escHtml(svc.name)}</strong><br><span class="muted">${escHtml(svc.id)}</span></td>
          <td>${escHtml(unit)}</td>
          <td class="num">৳${escHtml(bdt.toLocaleString('en-US'))}</td>
          <td class="num">$${escHtml(usd.toFixed(usd > 0 && usd < 0.1 ? 2 : 2))}</td>
          <td>${escHtml(status)}</td>
        </tr>`;
      }).join('');
      const liveRow = key === 'edtech'
        ? `<tr>
            <td><strong>Live Class Rate</strong><br><span class="muted">live_class_rate</span></td>
            <td>per participant-min</td>
            <td class="num">৳${escHtml(formatLiveBdt(liveRate.bdt_per_participant_min))}</td>
            <td class="num">$${escHtml(Number(liveRate.usd_per_participant_min ?? 0.0022).toFixed(4))}</td>
            <td>Active</td>
          </tr>`
        : '';
      return `<section>
        <h2>${escHtml(title)} <span class="badge">${items.length + (key === 'edtech' ? 1 : 0)}</span></h2>
        <table>
          <thead><tr><th>Service</th><th>Unit</th><th class="num">BDT</th><th class="num">USD</th><th>Status</th></tr></thead>
          <tbody>${rows}${liveRow}</tbody>
        </table>
      </section>`;
    }).join('');
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Platform Pricing</title><style>
      body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#0f172a;padding:24px;line-height:1.4}
      h1{margin:0 0 4px;font-size:22px} .sub{color:#475569;font-size:12px;margin:0 0 20px}
      h2{font-size:14px;text-transform:uppercase;letter-spacing:.05em;color:#0e7490;margin:20px 0 8px}
      .badge{display:inline-block;background:#e0f2fe;color:#0369a1;padding:1px 7px;border-radius:99px;font-size:11px;margin-left:4px}
      table{width:100%;border-collapse:collapse;font-size:12px}
      th,td{border:1px solid #cbd5e1;padding:7px 9px;text-align:left;vertical-align:top}
      th{background:#f1f5f9;font-weight:700} .num{text-align:right;white-space:nowrap} .muted{color:#64748b;font-size:11px}
    </style></head><body>
      <h1>Platform Pricing Schedule</h1>
      <p class="sub">Generated ${escHtml(new Date().toISOString().slice(0, 10))} · 1 USD = 125 BDT · Live configuration</p>
      ${sectionsHtml}
    </body></html>`;
    const frame = document.createElement('iframe');
    frame.style.position = 'fixed';
    frame.style.right = '0';
    frame.style.bottom = '0';
    frame.style.width = '0';
    frame.style.height = '0';
    frame.style.border = '0';
    document.body.appendChild(frame);
    const doc = frame.contentWindow?.document;
    if (doc) {
      doc.open();
      doc.write(html);
      doc.close();
      setTimeout(() => {
        try { frame.contentWindow?.focus(); frame.contentWindow?.print(); } catch { /* ignore */ }
        setTimeout(() => frame.remove(), 1000);
      }, 150);
    } else {
      frame.remove();
    }
  }

  async function toggleVisibility(service) {
    setBusy(`visible-${service.id}`);
    const result = await updateServiceVisibility(service.id, service.visible === false);
    setBusy('');
    if (!result.ok) {
      showToast(result.data.message || 'Could not update visibility.', 'error');
      return;
    }
    setPricing(result.data.pricing);
    showToast(service.visible === false ? 'Service is now visible.' : 'Service hidden from the client catalogue.', 'success');
  }

  async function toggleGlobalService(service) {
    const nextEnabled = service.global_enabled === false;
    setBusy(`global-${service.id}`);
    const result = await toggleServiceGlobal(service.id, nextEnabled);
    setBusy('');
    if (!result.ok) {
      showToast(result.data?.message || result.data?.error || 'Could not update global service state.', 'error');
      return;
    }
    if (result.data?.pricing) setPricing(result.data.pricing);
    else await loadPricing();
    await loadServicesSummary();
    showToast(`${service.name} is now globally ${nextEnabled ? 'ON' : 'OFF'}.`, 'success');
  }

  async function submitServiceOverride() {
    const clientId = String(overrideForm.client_id || serviceSummaryClient || '').trim();
    if (!clientId) {
      showToast('Enter a client account ID first.', 'error');
      return;
    }
    setBusy('service-override');
    const result = await overrideAdminService({
      client_id: clientId,
      service_id: overrideForm.service_id,
      action: overrideForm.action,
      days: Number(overrideForm.days) || 30,
    });
    setBusy('');
    if (!result.ok) {
      showToast(result.data?.message || result.data?.error || 'Could not apply service update.', 'error');
      return;
    }
    setServiceSummaryClient(clientId);
    await loadServicesSummary(clientId);
    showToast(`Updated ${overrideForm.service_id} (${overrideForm.action}) for ${clientId}.`, 'success');
  }

  async function savePayMethod(method, patch) {
    setBusy(`pay-${method.method}`);
    const result = await updatePayMethodConfig({ method: method.method, ...patch });
    setBusy('');
    if (!result.ok) {
      showToast(result.data.message || 'Could not save the payment method.', 'error');
      return;
    }
    const rawMap = result.data.methods && typeof result.data.methods === 'object' ? result.data.methods : {};
    const list = Array.isArray(result.data.public) ? result.data.public : [];
    setPayMethods(list.map((entry) => {
      const raw = rawMap[entry.method] || {};
      const supportsAddress = entry.method === 'rizon' || entry.method === 'redotpay';
      return {
        ...entry,
        address: supportsAddress ? String(raw.address ?? entry.address ?? '') : '',
        account_id: supportsAddress ? String(raw.account_id ?? entry.account_id ?? '') : '',
      };
    }));
    showToast('Payment method saved.', 'success');
  }

  async function savePlatformBillingBrand() {
    setBusy('billing-brand');
    const result = await updatePayMethodConfig({ platform_billing_brand_id: platformBillingBrand.trim() });
    setBusy('');
    if (!result.ok) {
      showToast(result.data.message || 'Could not save the billing brand.', 'error');
      return;
    }
    setPlatformBillingBrand(String(result.data.platform_billing_brand_id || ''));
    showToast('Platform billing brand saved. Its SMS now settles billingworker invoices only.', 'success');
  }

  async function uploadQr(method, file) {
    if (!file) return;
    if (file.size > 300 * 1024) {
      showToast('Upload a QR image under 300 KB.', 'error');
      return;
    }
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    setBusy(`qr-${method}`);
    const result = await uploadPayMethodQr({ method, image_base64: dataUrl });
    setBusy('');
    if (!result.ok) {
      showToast(result.data.message || 'Could not upload the QR image.', 'error');
      return;
    }
    await loadPayMethods();
    showToast('Real QR image uploaded.', 'success');
  }

  async function addInfluencer() {
    const discount = Number(influencerForm.discount_pct) || 10;
    const commission = Number(influencerForm.commission_pct) || 40;
    // Same server-side rule (`discount_pct + commission_pct <= 100`) checked up front.
    if (discount < 0 || commission < 0 || discount + commission > 100) {
      showToast('discount_pct + commission_pct must be 100 or less.', 'error');
      return;
    }
    setBusy('influencer-add');
    const payload = {
      email: influencerForm.email,
      code: influencerForm.code,
      discount_pct: discount,
      commission_pct: commission,
      status: 'active',
    };
    if (String(influencerForm.max_uses).trim() !== '') payload.max_uses = Number(influencerForm.max_uses);
    const result = await upsertInfluencer(payload);
    setBusy('');
    if (!result.ok) {
      showToast(result.data.message || result.data.error || 'Could not save the influencer.', 'error');
      return;
    }
    setInfluencerForm({ email: '', code: '', discount_pct: 10, commission_pct: 40, max_uses: '' });
    await loadInfluencers();
    showToast('Influencer saved by email.', 'success');
  }

  async function saveQuota() {
    setBusy('quota');
    const maxUses = String(quota.max_uses).trim() === '' ? null : Number(quota.max_uses);
    const result = await updateCouponQuota(quota.code, maxUses);
    setBusy('');
    if (!result.ok) {
      showToast(result.data.message || 'Could not update the quota.', 'error');
      return;
    }
    await loadInfluencers();
    showToast('Coupon quota updated (admin only).', 'success');
  }

  // Super Admin: edit `discount_pct`, `commission_pct`, `max_uses` for ONE coupon.
  // The Worker rejects discount_pct + commission_pct > 100 and mirrors `coupon:{CODE}`.
  async function saveCouponTerms(influencer) {
    const draft = couponEdits[influencer.code] || {};
    const discount = Number(draft.discount_pct ?? influencer.discount_pct ?? 0);
    const commission = Number(draft.commission_pct ?? influencer.commission_pct ?? 0);
    if (!Number.isFinite(discount) || !Number.isFinite(commission) || discount < 0 || commission < 0) {
      showToast('Discount and commission must be numbers between 0 and 100.', 'error');
      return;
    }
    if (discount + commission > 100) {
      showToast('discount_pct + commission_pct must be 100 or less.', 'error');
      return;
    }
    const rawQuota = draft.max_uses ?? (influencer.max_uses === null ? '' : influencer.max_uses);
    const maxUses = String(rawQuota).trim() === '' ? null : Math.max(Math.trunc(Number(rawQuota)) || 0, 0);
    setBusy(`terms-${influencer.code}`);
    const result = await updateInfluencerCouponTerms({
      code: influencer.code,
      discount_pct: discount,
      commission_pct: commission,
      max_uses: maxUses,
    });
    setBusy('');
    if (!result.ok) {
      showToast(result.data.message || result.data.error || 'Could not save the coupon terms.', 'error');
      return;
    }
    setCouponEdits((current) => ({ ...current, [influencer.code]: {} }));
    await loadInfluencers();
    showToast(`Coupon ${influencer.code} updated + mirrored to coupon:${influencer.code}.`, 'success');
  }

  // Separate coupon toggles -> `platform:billing-settings`.
  async function toggleCouponSetting(field, next) {
    setBusy(`toggle-${field}`);
    const result = await updateBillingSettings({ [field]: next });
    setBusy('');
    if (!result.ok) {
      showToast(result.data.message || result.data.error || 'Could not update coupon setting.', 'error');
      return;
    }
    setBillingSettings((current) => ({ ...current, ...(result.data.billing_settings || { [field]: next }) }));
    const label = field === 'show_influencer_coupons' ? 'Influencer coupons' : 'Admin coupons';
    showToast(`${label} turned ${next ? 'ON' : 'OFF'}.`, 'success');
  }

  async function saveAdminCoupon() {
    const code = String(adminCouponForm.code || '').trim().toUpperCase();
    if (!code) {
      showToast('Enter a text coupon code.', 'error');
      return;
    }
    setBusy('admin-coupon-save');
    const result = await upsertAdminCoupon({
      code,
      discount_pct: Number(adminCouponForm.discount_pct),
      duration_type: adminCouponForm.duration_type,
      duration_months: adminCouponForm.duration_type === 'n_months' ? Number(adminCouponForm.duration_months) : undefined,
      max_uses: String(adminCouponForm.max_uses).trim() === '' ? null : Number(adminCouponForm.max_uses),
      expires_at: String(adminCouponForm.expires_at || '').trim() || undefined,
      note: String(adminCouponForm.note || '').trim() || undefined,
      status: 'active',
    });
    setBusy('');
    if (!result.ok) {
      showToast(result.data?.message || result.data?.error || 'Could not save admin coupon.', 'error');
      return;
    }
    setAdminCouponForm({ code: '', discount_pct: '50', duration_type: 'n_months', duration_months: '5', max_uses: '', expires_at: '', note: '' });
    await loadAdminCoupons();
    showToast(`Text coupon ${code} saved.`, 'success');
  }

  async function toggleAdminCouponStatus(coupon) {
    setBusy(`admin-coupon-status-${coupon.code}`);
    const nextStatus = coupon.status === 'active' ? 'paused' : 'active';
    const result = await upsertAdminCoupon({ ...coupon, status: nextStatus });
    setBusy('');
    if (!result.ok) {
      showToast(result.data?.message || 'Could not update coupon status.', 'error');
      return;
    }
    await loadAdminCoupons();
    showToast(`Coupon ${coupon.code} is now ${nextStatus}.`, 'success');
  }

  async function removeAdminCoupon(code) {
    setBusy(`admin-coupon-del-${code}`);
    const result = await deleteAdminCoupon(code);
    setBusy('');
    if (!result.ok) {
      showToast(result.data?.message || 'Could not delete admin coupon.', 'error');
      return;
    }
    await loadAdminCoupons();
    showToast(`Coupon ${code} deleted.`, 'success');
  }

  async function saveFreeGrantItem() {
    const targetId = String(freeGrantForm.target_id || '').trim();
    if (!targetId) {
      showToast('Enter a brand code or account email/ID.', 'error');
      return;
    }
    const pct = Math.min(100, Math.max(1, Math.round(Number(freeGrantForm.discount_pct) || 100)));
    setBusy('free-grant-save');
    const result = await grantFreeAccess({
      target_type: freeGrantForm.target_type,
      target_id: targetId,
      discount_pct: pct,
      duration_type: freeGrantForm.duration_type || 'lifetime',
      duration_months: freeGrantForm.duration_type === 'n_months' ? Math.max(1, Math.round(Number(freeGrantForm.duration_months) || 1)) : undefined,
      note: String(freeGrantForm.note || '').trim(),
    });
    setBusy('');
    if (!result.ok) {
      showToast(result.data?.message || result.data?.error || 'Could not save brand grant.', 'error');
      return;
    }
    setFreeGrantForm((current) => ({ ...current, target_id: '', note: '' }));
    await loadFreeGrants();
    showToast(`${pct === 100 ? '100% Free' : `${pct}% discount`} grant saved for ${targetId}.`, 'success');
  }

  async function removeFreeGrantItem(grant) {
    setBusy(`free-grant-del-${grant.target_type}-${grant.target_id}`);
    const result = await revokeFreeAccess(grant.target_type, grant.target_id);
    setBusy('');
    if (!result.ok) {
      showToast(result.data?.message || 'Could not revoke free grant.', 'error');
      return;
    }
    await loadFreeGrants();
    showToast(`Free grant revoked for ${grant.target_id}.`, 'success');
  }
  // Global Adaptive Streaming ON/OFF -> `feature:edtech_stream_enabled` (default OFF).
  async function toggleEdtechStream(next) {
    setBusy('edtech-stream');
    const result = await updateEdtechStreamFlag(next);
    setBusy('');
    if (!result.ok) {
      showToast(result.data.message || result.data.error || 'Could not update Adaptive Streaming flag.', 'error');
      return;
    }
    const enabled = result.data?.edtech_stream_enabled === true || result.data?.billing_settings?.edtech_stream_enabled === true;
    setBillingSettings((current) => ({ ...current, edtech_stream_enabled: enabled }));
    showToast(enabled ? 'Adaptive Streaming (EdTech Video) turned ON.' : 'Adaptive Streaming set to Coming Soon / OFF.', 'success');
  }
  // Editable Bangla QR guide -> `platform:pay-methods.bangla_qr_guide_text`.
  // Rizon / RedotPay guides are hardcoded in the Worker and never editable here.
  async function saveBanglaGuide() {
    setBusy('bangla-guide');
    const result = await updatePayMethodConfig({ bangla_qr_guide_text: banglaGuide });
    setBusy('');
    if (!result.ok) {
      showToast(result.data.message || 'Could not save the Bangla QR guide.', 'error');
      return;
    }
    setBanglaGuide(String(result.data.bangla_qr_guide_text || ''));
    showToast('Bangla QR guide saved to platform:pay-methods.', 'success');
  }

  async function toggleBrandPause(brand, pause) {
    setBusy(`pause-${brand}`);
    const result = pause ? await pauseBrandPayments(brand) : await unpauseBrandPayments(brand);
    setBusy('');
    if (!result.ok) {
      showToast(result.data.message || 'Could not update the brand pause state.', 'error');
      return;
    }
    await loadReports();
    const added = Number(result.data.added_ms) || 0;
    showToast(
      pause
        ? `Brand ${brand} paused. New payments are blocked.`
        : `Brand ${brand} unpaused${added ? ` · ${Math.round(added / 60000)} minute(s) added back to the expiry` : ''}.`,
      'success',
    );
  }

  async function toggleReportResolved(reportId, resolved) {
    setBusy(`resolve-${reportId}`);
    const result = await resolvePaymentReport(reportId, resolved);
    setBusy('');
    if (!result.ok) {
      showToast(result.data.message || 'Could not update the report status.', 'error');
      return;
    }
    const updated = result.data.report;
    setReports((current) => current.map((entry) => (
      entry.report_id === reportId
        ? {
          ...entry,
          status: updated?.status || (resolved ? 'resolved' : 'open'),
          resolved_at: updated?.resolved_at || '',
          resolved_by: updated?.resolved_by || '',
        }
        : entry
    )));
    showToast(resolved ? 'Report marked resolved.' : 'Report reopened.', 'success');
  }

  async function sendPayoutReply(influencerId) {
    const text = String(payoutReply[influencerId] || '').trim();
    if (!text) {
      showToast('Type a message first.', 'error');
      return;
    }
    setBusy(`payout-msg-${influencerId}`);
    const result = await sendInfluencerPayoutMessage({ influencer_id: influencerId, text });
    setBusy('');
    if (!result.ok) {
      showToast(result.data.message || 'Could not send the message.', 'error');
      return;
    }
    setPayoutReply((current) => ({ ...current, [influencerId]: '' }));
    await loadPayoutThreads();
    showToast('Message sent to the influencer thread.', 'success');
  }

  async function markPayoutDone(influencerId) {
    const draft = payoutDrafts[influencerId] || {};
    const amount = Number(draft.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      showToast('Enter the paid amount.', 'error');
      return;
    }
    setBusy(`payout-done-${influencerId}`);
    const result = await markInfluencerPaymentDone({
      influencer_id: influencerId,
      amount,
      currency: String(draft.currency || 'BDT'),
      notes: String(draft.notes || ''),
    });
    setBusy('');
    if (!result.ok) {
      showToast(result.data.message || 'Could not save the payout.', 'error');
      return;
    }
    setPayoutDrafts((current) => ({ ...current, [influencerId]: { amount: '', currency: 'BDT', notes: '' } }));
    await loadPayoutThreads();
    showToast('Payment Done saved to payout_history — the influencer sees it live.', 'success');
  }



  async function saveSubAdmin() {
    setBusy('subadmin-add');
    const result = await upsertSubAdmin(subAdminForm);
    setBusy('');
    if (!result.ok) {
      showToast(result.data.message || 'Could not save the sub-admin.', 'error');
      return;
    }
    setSubAdminForm({ email: '', permissions: [], status: 'active' });
    await loadSubAdmins();
    showToast('Sub-admin permissions saved.', 'success');
  }

  async function saveSmsRule() {
    setBusy('sms-save');
    const result = await updateSmsRules(smsForm);
    setBusy('');
    if (!result.ok) {
      showToast(result.data.message || `Could not save the ${smsForm.country} SMS rule.`, 'error');
      return;
    }
    setSmsRules(result.data.sms_rules || null);
    showToast(`${smsForm.country} SMS rule saved to platform:sms-rules.`, 'success');
  }

  async function saveMfsProvider(providerId) {
    const row = mfsForm[providerId];
    if (!row) return;
    setBusy(`mfs-${providerId}`);
    const payload = { provider: providerId, enabled: row.enabled === true };
    for (const [key] of MFS_LIMIT_FIELDS) payload[key] = Number(row[key]) || 0;
    const result = await updateMfsProviders(payload);
    setBusy('');
    if (!result.ok) {
      showToast(result.data.message || result.data.error || 'Could not save the MFS provider.', 'error');
      return;
    }
    const doc = result.data.providers || null;
    setMfsDoc(doc);
    setMfsForm(mfsFormFromProviders(doc || {}));
    showToast(`${row.label} saved to platform:mfs-providers (live within 60s).`, 'success');
  }

  // Live support queue: opening the Reports tab marks this admin Online (heartbeat every
  // 10s) so customers can actually reach the audio call. Closing the tab / switching away
  // marks the admin Offline. Nothing is stored in Neon.
  useEffect(() => {
    if (tab !== 'reports' || !(isSuper || permissions.includes('support_calls.manage'))) return undefined;
    let active = true;
    const beat = async () => {
      const result = await fetchSupportCallQueue();
      if (active && result.ok) setQueue(result.data);
    };
    void setSupportPresence('online');
    void beat();
    const timer = window.setInterval(() => {
      void setSupportPresence('online');
      void beat();
    }, 10000);
    return () => {
      active = false;
      window.clearInterval(timer);
      void setSupportPresence('offline');
    };
  }, [tab, isSuper, me?.role?.role]);

  async function pickUpCall(callId) {
    setBusy(`answer-${callId}`);
    const result = await answerSupportCall(callId);
    setBusy('');
    if (!result.ok) {
      showToast(result.data.message || 'Could not pick up this call.', 'error');
      return;
    }
    const call = result.data.call || null;
    if (call?.join_url) {
      setPickedCall(call);
    }
    showToast(`Picked up invoice ${call?.invoice_id || ''}. Click Open Audio Room to join.`, 'success');
    const refreshed = await fetchSupportCallQueue();
    if (refreshed.ok) setQueue(refreshed.data);
  }

  async function openInboxMessage(messageKey) {
    setInboxBusy(`open-${messageKey}`);
    const result = await fetchEmailInboxMessage(messageKey, true);
    setInboxBusy('');
    if (!result.ok) {
      showToast(result.data.message || 'Could not open this email.', 'error');
      return;
    }
    setInboxSelected({
      ...result.data.message,
      attachments: Array.isArray(result.data.attachments) ? result.data.attachments : [],
    });
    setInboxReply('');
    setInboxMessages((current) => current.map((entry) => (
      entry.message_key === messageKey ? { ...entry, unread: false } : entry
    )));
    void loadInboxFolders();
  }

  async function toggleInboxUnread(messageKey, unread) {
    setInboxBusy(`read-${messageKey}`);
    const result = await setEmailInboxRead(messageKey, unread);
    setInboxBusy('');
    if (!result.ok) {
      showToast(result.data.message || 'Could not update the read state.', 'error');
      return;
    }
    setInboxMessages((current) => current.map((entry) => (
      entry.message_key === messageKey ? { ...entry, unread } : entry
    )));
    setInboxSelected((current) => (
      current && current.message_key === messageKey ? { ...current, unread } : current
    ));
    void loadInboxFolders();
  }

  async function sendInboxReply() {
    const messageKey = inboxSelected?.message_key;
    if (!messageKey) return;
    const body = String(inboxReply || '').trim();
    if (!body) {
      showToast('Type a reply first.', 'error');
      return;
    }
    setInboxBusy(`reply-${messageKey}`);
    const result = await replyEmailInboxMessage(messageKey, { text: body });
    setInboxBusy('');
    if (!result.ok) {
      showToast(result.data.message || 'Could not send the reply.', 'error');
      return;
    }
    setInboxReply('');
    setInboxSelected((current) => (
      current ? { ...current, replied_at: new Date().toISOString() } : current
    ));
    showToast(`Reply sent from ${result.data.from || ''} with In-Reply-To threading.`, 'success');
    void loadInboxFolders();
  }

  async function downloadInboxAttachment(messageKey, idx, filename) {
    setInboxBusy(`att-${messageKey}-${idx}`);
    const result = await fetchEmailInboxAttachment(messageKey, idx);
    setInboxBusy('');
    if (!result.ok) {
      showToast(result.data?.message || 'Could not download this attachment.', 'error');
      return;
    }
    const blob = await result.response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename || 'attachment';
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  const saveLastQuotaBrand = useCallback((value) => {
    try {
      if (value) window.localStorage.setItem('sa_edtech_quota_brand', value);
    } catch {
      // ignore storage errors
    }
  }, []);

  const loadEdtechQuotaBrands = useCallback(async () => {
    const result = await fetchAdminEdtechQuotaBrands();
    if (result.ok && Array.isArray(result.data?.brands)) {
      setQuotaBrands(result.data.brands);
    }
  }, []);

  useEffect(() => {
    if (tab === 'edtech_debug' && isSuper) {
      void loadEdtechQuotaBrands();
    }
  }, [tab, isSuper, loadEdtechQuotaBrands]);

  async function loadEdtechQuota(explicitBrand) {
    const cleanBrand = String(explicitBrand ?? quotaBrand).trim();
    if (!cleanBrand) {
      const msg = 'Enter or select a brand_unique_code first.';
      setQuotaFeedback({ type: 'error', text: msg });
      showToast(msg, 'error');
      return;
    }
    setQuotaBrand(cleanBrand);
    saveLastQuotaBrand(cleanBrand);
    setQuotaBusy('load');
    setQuotaFeedback(null);
    const result = await fetchAdminEdtechQuota(cleanBrand);
    setQuotaBusy('');
    if (!result.ok) {
      const errMsg = result.data?.message || result.data?.error || 'Could not load EdTech quota.';
      setQuotaFeedback({ type: 'error', text: `Load failed (HTTP ${result.status}): ${errMsg}` });
      showToast(errMsg, 'error');
      return;
    }
    const q = result.data?.quota || null;
    setQuotaData(q);
    setQuotaExists(Boolean(result.data?.exists));
    if (q) {
      const trialText = q.live_trial_granted ? 'yes' : 'no';
      setQuotaFeedback({
        type: 'success',
        text: `Loaded ${q.kv_key} (${q.kv_binding || 'BRAND_KV'}): Live ${q.live_used}/${q.live_total}m (${q.live_remaining}m remaining), Trial used: ${trialText}${result.data?.exists === false ? ' (no KV record yet)' : ''}.`,
      });
    }
  }

  async function applyEdtechQuotaAction(action) {
    const cleanBrand = quotaBrand.trim();
    if (!cleanBrand) {
      const msg = 'Enter or select a brand_unique_code first.';
      setQuotaFeedback({ type: 'error', text: msg });
      showToast(msg, 'error');
      return;
    }
    saveLastQuotaBrand(cleanBrand);
    const payload = { brand_unique_code: cleanBrand, action };
    if (action === 'add_live' || action === 'add_video') {
      const minutes = Number(quotaMinutes);
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 100000) {
        const msg = 'Enter a whole number of minutes (1–100000).';
        setQuotaFeedback({ type: 'error', text: msg });
        showToast(msg, 'error');
        return;
      }
      payload.minutes = minutes;
    }
    setQuotaBusy(action);
    setQuotaFeedback(null);
    const result = await adjustAdminEdtechQuota(payload);
    setQuotaBusy('');
    if (!result.ok) {
      const errMsg = result.data?.message || result.data?.error || 'Could not update EdTech quota.';
      setQuotaFeedback({ type: 'error', text: `Action "${action}" failed (HTTP ${result.status}): ${errMsg}` });
      showToast(errMsg, 'error');
      return;
    }
    const d = result.data || {};
    const q = d.quota || {
      brand: d.brand || cleanBrand,
      kv_key: d.kv_key || `edtech_quota:${cleanBrand}`,
      kv_binding: d.kv_binding || 'BRAND_KV',
      live_total: d.live_total ?? 0,
      live_used: d.live_used ?? 0,
      live_remaining: d.live_remaining ?? 0,
      live_trial_granted: Boolean(d.live_trial_granted),
      live_trial_total: d.live_trial_total ?? 0,
    };
    setQuotaData(q);
    setQuotaExists(true);
    void loadEdtechQuotaBrands();
    const trialText = q.live_trial_granted ? 'yes' : 'no';
    const okMsg = `Saved ${q.kv_key} (${q.kv_binding || 'BRAND_KV'}) — Live ${q.live_used}/${q.live_total}m (${q.live_remaining}m remaining), Trial used: ${trialText}.`;
    setQuotaFeedback({ type: 'success', text: okMsg });
    showToast(okMsg, 'success');
  }

  async function loadTelegramDebug() {
    setTgBusy('debug');
    const result = await fetchTelegramDebug();
    setTgBusy('');
    if (!result.ok) {
      showToast(result.data?.message || 'Could not load Telegram debug status.', 'error');
      return;
    }
    setTgDebug(result.data || null);
  }

  async function runDomainDiagnostic(probe = false) {
    const cleanHost = String(diagHost || '').trim();
    if (!cleanHost) {
      setDiagError('Enter a domain name first (e.g. rsgedu.online).');
      return;
    }
    setDiagBusy(true);
    setDiagError('');
    setDiagResult(null);
    const result = await fetchAdminDomainDiagnostic(cleanHost, { probe });
    setDiagBusy(false);
    if (!result.ok) {
      const msg = result.data?.message || result.data?.error || 'Could not inspect this domain.';
      setDiagError(msg);
      showToast(msg, 'error');
      return;
    }
    setDiagResult(result.data || null);
  }

  async function loadTelegramWebhookInfo() {
    setTgBusy('webhook');
    const result = await fetchAdminTelegramStatus();
    setTgBusy('');
    const d = result.data || {};
    if (typeof d.token_set === 'boolean' || typeof d.webhook_secret_set === 'boolean') {
      setTgDebug({
        ok: Boolean(result.ok),
        bot_username: d.bot_username || '',
        bot_username_set: Boolean(d.bot_username),
        token_set: Boolean(d.token_set),
        webhook_secret_set: Boolean(d.webhook_secret_set),
        last_webhook: d.last_webhook || null,
      });
    }
    if (!result.ok) {
      setTgWebhookInfo({ ok: false, error: d.last_error_message || d.description || d.message || d.error || 'Request failed.' });
      showToast(d.last_error_message || d.description || d.message || 'Could not check Telegram webhook.', 'error');
      return;
    }
    setTgWebhookInfo({
      ...d,
      url: d.webhook_url || d.url || '',
    });
  }

  async function fixTelegramWebhook() {
    setTgBusy('register');
    const result = await registerAdminTelegramWebhook();
    setTgBusy('');
    const d = result.data || {};
    if (!result.ok) {
      setTgWebhookInfo({ ok: false, error: d.description || d.message || d.error || 'Could not register Telegram webhook.' });
      showToast(d.description || d.message || 'Could not register Telegram webhook.', 'error');
      return;
    }
    setTgDebug({
      ok: true,
      bot_username: d.bot_username || '',
      bot_username_set: Boolean(d.bot_username),
      token_set: Boolean(d.token_set),
      webhook_secret_set: Boolean(d.webhook_secret_set),
      last_webhook: d.last_webhook || null,
    });
    setTgWebhookInfo({
      ...d,
      url: d.webhook_url || '',
    });
    showToast(d.description || 'Telegram webhook registered.', 'success');
  }

  if (loading) {
    return (
      <section className="mt-6 flex items-center gap-2 rounded-2xl border border-slate-800 bg-slate-950/60 p-6 text-sm text-slate-400">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading platform access…
      </section>
    );
  }

  return (
    <section className="mt-6 rounded-2xl border border-cyan-500/20 bg-slate-950/60 p-5 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="rounded-xl bg-cyan-500/10 p-2.5 text-cyan-200"><ShieldCheck className="h-5 w-5" /></span>
          <div>
            <h2 className="text-lg font-bold text-white">Platform Admin</h2>
            <p className="text-sm text-slate-400">
              {me.email} · {me.role.role} · {isSuper ? 'all permissions' : `${permissions.length} permission(s)`}
            </p>
          </div>
        </div>
        <button type="button" onClick={() => void loadMe()} className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-300">
          <RefreshCw className="h-3.5 w-3.5" /> Refresh role
        </button>
      </header>

      <div className="mt-4 flex flex-wrap gap-2">
        {visibleTabs.map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`rounded-lg px-3 py-2 text-sm font-semibold ${tab === key ? 'bg-cyan-600 text-white' : 'border border-slate-700 text-slate-300'}`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'pricing' && (
        <div className="mt-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-cyan-500/25 bg-cyan-500/5 p-4">
            <div>
              <p className="text-sm font-bold text-cyan-100">Adaptive Streaming (EdTech Video)</p>
              <p className="text-xs text-cyan-200/75">
                Default OFF (Coming Soon). Direct multi-GB recorded video uploads stay 100% active.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void toggleEdtechStream(!(billingSettings.edtech_stream_enabled === true))}
              disabled={!can('pricing.edit') || busy === 'edtech-stream'}
              className={`rounded-lg px-4 py-2 text-sm font-bold disabled:opacity-40 ${
                billingSettings.edtech_stream_enabled === true
                  ? 'bg-emerald-600 text-white'
                  : 'border border-amber-500/50 bg-amber-500/10 text-amber-200'
              }`}
            >
              {billingSettings.edtech_stream_enabled === true ? 'ON — Adaptive Streaming Active' : 'Coming Soon / OFF'}
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-slate-400">
              All canonical services grouped in <strong>Common</strong>, <strong>E-commerce</strong>, and <strong>EdTech</strong>. Update <strong>BDT</strong> &amp; <strong>USD</strong> prices, <strong>Global ON/OFF</strong>, or <strong>Show/Hide</strong>.
            </p>
            <button
              type="button"
              onClick={() => printPricingPdf()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-2 text-xs font-bold text-cyan-200 hover:bg-cyan-500/20"
            >
              <Printer className="h-3.5 w-3.5" />
              Print / Export PDF Pricing
            </button>
          </div>

          {isSuper && (
            <div className="mt-4 rounded-xl border border-slate-800 bg-slate-900/50 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-bold text-white">Service Status Summary &amp; Manual Control</p>
                  <p className="text-xs text-slate-400">Track active, expiring (≤7 days), expired, lifetime, and disabled services. Renew/extend adds from future expiry date.</p>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    value={serviceSummaryClient}
                    onChange={(event) => {
                      const val = event.target.value;
                      setServiceSummaryClient(val);
                      setOverrideForm((current) => ({ ...current, client_id: val }));
                    }}
                    placeholder="Client ID (optional)"
                    className="w-48 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white"
                  />
                  <button
                    type="button"
                    onClick={() => void loadServicesSummary()}
                    className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-200"
                  >
                    Load
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {[
                  ['Active', serviceSummary?.summary?.active ?? 0, 'text-emerald-300 border-emerald-500/20 bg-emerald-500/5'],
                  ['Expiring (≤7d)', serviceSummary?.summary?.expiring_soon ?? 0, 'text-amber-300 border-amber-500/20 bg-amber-500/5'],
                  ['Expired', serviceSummary?.summary?.expired ?? 0, 'text-rose-300 border-rose-500/20 bg-rose-500/5'],
                  ['Lifetime', serviceSummary?.summary?.lifetime ?? 0, 'text-cyan-300 border-cyan-500/20 bg-cyan-500/5'],
                  ['Disabled', serviceSummary?.summary?.disabled ?? 0, 'text-slate-300 border-slate-600/40 bg-slate-800/40'],
                ].map(([label, count, tone]) => (
                  <div key={label} className={`rounded-lg border px-3 py-2 ${tone}`}>
                    <p className="text-[11px] opacity-80">{label}</p>
                    <p className="text-lg font-bold">{count}</p>
                  </div>
                ))}
              </div>
              <div className="grid gap-2 sm:grid-cols-[1.2fr_1.2fr_1fr_0.7fr_auto]">
                <input
                  value={overrideForm.client_id}
                  onChange={(event) => setOverrideForm((current) => ({ ...current, client_id: event.target.value }))}
                  placeholder="Client account ID"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                />
                <select
                  value={overrideForm.service_id}
                  onChange={(event) => setOverrideForm((current) => ({ ...current, service_id: event.target.value }))}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                >
                  {(pricing?.services || []).map((svc) => (
                    <option key={svc.id} value={svc.id}>{svc.name}</option>
                  ))}
                </select>
                <select
                  value={overrideForm.action}
                  onChange={(event) => setOverrideForm((current) => ({ ...current, action: event.target.value }))}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                >
                  <option value="renew">Renew (+30d / custom)</option>
                  <option value="extend">Extend (+days)</option>
                  <option value="lifetime">Set Lifetime</option>
                  <option value="expire">Expire Now</option>
                </select>
                <input
                  type="number"
                  min="1"
                  max="3650"
                  value={overrideForm.days}
                  onChange={(event) => setOverrideForm((current) => ({ ...current, days: event.target.value }))}
                  disabled={overrideForm.action === 'lifetime' || overrideForm.action === 'expire'}
                  placeholder="Days"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white disabled:opacity-40"
                />
                <button
                  type="button"
                  onClick={() => void submitServiceOverride()}
                  disabled={busy === 'service-override'}
                  className="rounded-lg bg-cyan-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-40"
                >
                  {busy === 'service-override' ? 'Applying…' : 'Apply'}
                </button>
              </div>
            </div>
          )}

          {buildPricingCategoryGroups(pricing?.services || []).map(({ key, title, items }) => {
            const liveRate = pricing?.live_class_rate || { usd_per_participant_min: 0.0022, bdt_per_participant_min: 0.275 };
            const totalCount = items.length + (key === 'edtech' ? 1 : 0);
            return (
              <div key={key} className="mt-6">
                <div className="mb-2 flex items-center gap-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-cyan-300">{title}</h3>
                  <span className="rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-bold text-cyan-200">
                    {totalCount}
                  </span>
                </div>
                <div className="space-y-2">
                  {items.map((service) => {
                    const isGlobalOn = service.global_enabled !== false;
                    return (
                      <div key={service.id} className="grid gap-2 rounded-xl border border-slate-800 bg-slate-900/50 p-3 sm:grid-cols-[1fr_auto_auto_auto_auto_auto] sm:items-center">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="font-semibold text-white">{service.name}</p>
                            <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${isGlobalOn ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/15 text-rose-300'}`}>
                              {isGlobalOn ? 'Global ON' : 'Global OFF'}
                            </span>
                            {service.free_quota > 0 && (
                              <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-cyan-200">
                                {service.free_quota} free/mo
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-500">
                            {service.id} · {service.billing_unit || 'monthly'} · {service.visible === false ? 'hidden' : 'visible'}
                          </p>
                        </div>
                        <label className="text-[10px] font-semibold uppercase text-slate-400">
                          BDT (৳)
                          <input
                            type="number"
                            min="0"
                            step="1"
                            aria-label={`${service.name} BDT price`}
                            value={prices[service.id] ?? service.price}
                            onChange={(event) => setPrices((current) => ({ ...current, [service.id]: event.target.value }))}
                            disabled={!can('pricing.edit')}
                            className="mt-0.5 block w-24 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-white disabled:opacity-50"
                          />
                        </label>
                        <label className="text-[10px] font-semibold uppercase text-slate-400">
                          USD ($)
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            aria-label={`${service.name} USD price`}
                            value={usdPrices[service.id] ?? service.price_usd ?? ''}
                            onChange={(event) => setUsdPrices((current) => ({ ...current, [service.id]: event.target.value }))}
                            disabled={!can('pricing.edit')}
                            className="mt-0.5 block w-24 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-sm text-white disabled:opacity-50"
                          />
                        </label>
                        <button
                          type="button"
                          onClick={() => void savePrice(service)}
                          disabled={!can('pricing.edit') || busy === `price-${service.id}`}
                          className="rounded-lg bg-cyan-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-40 sm:self-end"
                        >
                          {busy === `price-${service.id}` ? 'Saving…' : 'Save price'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void toggleGlobalService(service)}
                          disabled={!can('pricing.edit') || busy === `global-${service.id}`}
                          className={`rounded-lg px-3 py-2 text-xs font-bold disabled:opacity-40 sm:self-end ${
                            isGlobalOn
                              ? 'border border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                              : 'border border-rose-500/40 bg-rose-500/10 text-rose-200'
                          }`}
                        >
                          {isGlobalOn ? 'Global OFF' : 'Global ON'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void toggleVisibility(service)}
                          disabled={!can('pricing.visibility') || busy === `visible-${service.id}`}
                          className="rounded-lg border border-slate-600 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-40 sm:self-end"
                        >
                          {service.visible === false ? 'Show ON' : 'Show OFF'}
                        </button>
                      </div>
                    );
                  })}
                  {key === 'edtech' && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-500/20 bg-cyan-500/5 p-3">
                      <div>
                        <p className="font-semibold text-white">Live Class Rate</p>
                        <p className="text-xs text-slate-400">Metered per participant-minute · Unlimited viewers up to 5,000</p>
                      </div>
                      <span className="font-mono text-sm font-bold text-cyan-200">
                        ${Number(liveRate.usd_per_participant_min ?? 0.0022).toFixed(4)} / ৳{(() => {
                          const n = Number(liveRate.bdt_per_participant_min ?? 0.275);
                          if (!Number.isFinite(n)) return '0.275';
                          return Math.abs(n * 100 - Math.round(n * 100)) < 1e-6 ? n.toFixed(2) : n.toFixed(3).replace(/0+$/, '');
                        })()} / participant-min
                      </span>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
          {pricing?.combos?.length > 0 && (
            <div className="mt-4 rounded-xl border border-slate-800 bg-slate-900/40 p-3 text-sm text-slate-300">
              <p className="font-semibold text-white">Recommended combos (no lock-in)</p>
              <ul className="mt-2 grid gap-1 sm:grid-cols-2">
                {pricing.combos.map((combo) => (
                  <li key={combo.id}>{combo.name} — BDT {combo.price}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {tab === 'payments' && (
        <div className="mt-5 space-y-3">
          {isSuper && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-700/80 bg-slate-900/70 px-4 py-3">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-slate-300">Payment Email Security Status</p>
                <p className="text-[11px] text-slate-500">Read-only verification mode flags (no addresses or credentials exposed).</p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                <span className={`rounded-md border px-2.5 py-1 ${
                  paymentEmailStatus?.admin_payment_test_email_active
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                    : 'border-slate-700 bg-slate-950 text-slate-300'
                }`}>
                  ADMIN_PAYMENT_TEST_EMAIL: {paymentEmailStatus ? (paymentEmailStatus.admin_payment_test_email_active ? 'active' : 'off') : 'checking…'}
                </span>
                <span className={`rounded-md border px-2.5 py-1 ${
                  paymentEmailStatus?.require_email_auth !== false
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                    : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                }`}>
                  REQUIRE_EMAIL_AUTH: {paymentEmailStatus ? (paymentEmailStatus.require_email_auth ? 'enabled (true)' : 'disabled (false)') : 'checking…'}
                </span>
              </div>
            </div>
          )}
          <p className="text-sm text-slate-400">
            Bangla QR / Nagad show the QR + Download only (no address copy). Rizon / RedotPay also show the address/ID
            with Copy Address and the unique-cent Copy Amount. Every method has its own ON/OFF switch; a switched-OFF
            method is hidden from <code>/api/pay-methods</code>.
          </p>
          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
            <p className="font-semibold text-white">Platform Billing Brand</p>
            <p className="mt-1 text-xs text-slate-500">
              The admin’s own <strong>Social Agent Billing</strong> brand. An SMS for this brand goes to
              <code> billingworker /internal/billing/sms-match</code> and can never settle a client’s invoice.
            </p>
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <label className="text-xs text-slate-400">Brand unique code
                <input
                  value={platformBillingBrand}
                  onChange={(event) => setPlatformBillingBrand(event.target.value)}
                  placeholder="12-000001"
                  className="mt-1 block w-64 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-white"
                  disabled={!can('qr.manage')}
                />
              </label>
              <button
                type="button"
                onClick={() => void savePlatformBillingBrand()}
                disabled={!can('qr.manage') || busy === 'billing-brand'}
                className="rounded-lg bg-cyan-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-40"
              >
                {busy === 'billing-brand' ? 'Saving…' : 'Save billing brand'}
              </button>
            </div>
          </div>
          <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-4">
            <p className="font-semibold text-white">Bangla QR Guide (editable)</p>
            <p className="mt-1 text-xs text-slate-400">
              পেমেন্ট পেজের <strong>Bangla QR</strong> Guide বাটনে এই লেখাটি দেখাবে — Storage{' '}
              <span className="font-mono">platform:pay-methods.bangla_qr_guide_text</span>. Rizon ও RedotPay-এর Guide
              হার্ডকোডেড, এখান থেকে বদলানো যায় না।
            </p>
            <textarea
              rows={2}
              value={banglaGuide}
              onChange={(event) => setBanglaGuide(event.target.value)}
              disabled={!can('qr.manage')}
              className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white disabled:opacity-50"
            />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void saveBanglaGuide()}
                disabled={!can('qr.manage') || busy === 'bangla-guide'}
                className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-40"
              >
                {busy === 'bangla-guide' ? 'Saving…' : 'Save Bangla QR guide'}
              </button>
              <span className="text-xs text-slate-500">Live on the payment page immediately (60s cache).</span>
            </div>
          </div>
          {payMethods.map((method) => (
            <div key={method.method} className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-semibold text-white">{method.label} <span className="text-xs text-slate-500">({method.method})</span></p>
                  <p className="text-xs text-slate-500">
                    {method.method === 'rizon'
                      ? 'QR + Copy Address + Copy Amount (no Download QR)'
                      : method.method === 'redotpay'
                        ? 'QR + Download + Copy Address + Copy Amount'
                        : 'QR + Download only (no address)'}
                  </p>
                </div>
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-200">
                  {busy === `qr-${method.method}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />} Upload QR
                  <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(event) => void uploadQr(method.method, event.target.files?.[0])} disabled={!can('qr.manage')} />
                </label>
              </div>
              {method.qr_image_url && (
                <img src={method.qr_image_url} alt={`${method.label} QR`} className="mt-3 h-32 w-32 rounded-lg bg-white p-1 object-contain" />
              )}
              <PayMethodEditor method={method} disabled={!can('qr.manage')} busy={busy === `pay-${method.method}`} onSave={savePayMethod} />
            </div>
          ))}
        </div>
      )}

      {tab === 'mfs' && (
        <div className="mt-5 space-y-3">
          <p className="text-sm text-slate-400">
            10 Bangladesh MFS providers · <code>platform:mfs-providers</code>. Only <strong>enabled</strong> wallets are
            shown to clients (GatewaySettings / DashboardTab / checkout). Limits are BDT + transaction counts per
            <strong> Asia/Dhaka</strong> day and month; 0 = unlimited. The 2nd number of the same provider is used
            automatically as soon as the 1st number reaches any limit, and both full shows <code>limit_reached</code>.
          </p>
          {Object.values(mfsForm).length === 0 && (
            <p className="text-sm text-slate-500">No provider configuration loaded yet.</p>
          )}
          {Object.values(mfsForm).map((row) => (
            <div key={row.provider} className="rounded-xl border border-slate-800 bg-slate-900/50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold text-white">
                  <input
                    type="checkbox"
                    checked={row.enabled}
                    onChange={(event) => setMfsForm((current) => ({
                      ...current,
                      [row.provider]: { ...current[row.provider], enabled: event.target.checked },
                    }))}
                    disabled={!can('qr.manage')}
                    className="accent-cyan-500"
                  />
                  {row.label} <span className="text-xs text-slate-500">({row.provider})</span>
                </label>
                <span className={`rounded-full px-3 py-1 text-xs font-bold ${row.enabled ? 'bg-emerald-500 text-white' : 'bg-slate-700 text-slate-300'}`}>
                  {row.enabled ? 'ENABLED' : 'DISABLED'}
                </span>
              </div>
              <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {MFS_LIMIT_FIELDS.map(([key, label]) => (
                  <label key={key} className="text-xs text-slate-400">
                    {label}
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={row[key]}
                      onChange={(event) => setMfsForm((current) => ({
                        ...current,
                        [row.provider]: { ...current[row.provider], [key]: event.target.value },
                      }))}
                      disabled={!can('qr.manage')}
                      className="mt-1 block w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white disabled:opacity-50"
                    />
                  </label>
                ))}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void saveMfsProvider(row.provider)}
                  disabled={!can('qr.manage') || busy === `mfs-${row.provider}`}
                  className="rounded-lg bg-cyan-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-40"
                >
                  {busy === `mfs-${row.provider}` ? 'Saving…' : 'Save provider'}
                </button>
                <button
                  type="button"
                  onClick={() => void loadMfsProviders()}
                  className="rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-300"
                >
                  Reload
                </button>
                {mfsDoc?.updated_at ? (
                  <span className="text-xs text-slate-500">Updated {mfsDoc.updated_at}</span>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'sms' && (
        <div className="mt-5 space-y-3">
          <p className="text-sm text-slate-400">
            Country-wise SMS forwarder rule (<code>platform:sms-rules</code>). Every new device copies
            this rule into the database. The webhook must be the live
            <code> /api/sms-forwarder</code> URL — an <code>anon_key</code> is never stored.
          </p>
          <div className="grid gap-2 rounded-xl border border-slate-800 bg-slate-900/50 p-4">
            <label className="text-xs text-slate-400">
              Country
              <select
                value={smsForm.country}
                onChange={(event) => {
                  const country = event.target.value;
                  const rule = smsRules?.countries?.[country];
                  setSmsForm(rule ? smsFormFromRule(rule) : (current) => ({ ...current, country }));
                }}
                className="mt-1 block w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              >
                {Object.keys(smsRules?.countries || { Bangladesh: true }).map((country) => (
                  <option key={country} value={country}>{country}</option>
                ))}
              </select>
            </label>
            {SMS_FIELDS.map(([key, label, kind]) => (
              <label key={key} className="text-xs text-slate-400">
                {label}
                {kind === 'json' ? (
                  <textarea
                    rows={3}
                    value={smsForm[key]}
                    onChange={(event) => setSmsForm((current) => ({ ...current, [key]: event.target.value }))}
                    disabled={!can('pricing.edit')}
                    className="mt-1 block w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white disabled:opacity-50"
                  />
                ) : (
                  <input
                    value={smsForm[key]}
                    onChange={(event) => setSmsForm((current) => ({ ...current, [key]: event.target.value }))}
                    disabled={!can('pricing.edit')}
                    className="mt-1 block w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white disabled:opacity-50"
                  />
                )}
              </label>
            ))}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void saveSmsRule()}
                disabled={!can('pricing.edit') || busy === 'sms-save'}
                className="rounded-lg bg-cyan-600 px-3 py-2 text-sm font-bold text-white disabled:opacity-40"
              >
                {busy === 'sms-save' ? 'Saving…' : 'Save SMS rule'}
              </button>
              <button
                type="button"
                onClick={() => void loadSmsRules()}
                className="rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-300"
              >
                Reload
              </button>
              <span className="text-xs text-slate-500">
                {smsRules?.updated_at ? `Updated ${smsRules.updated_at}` : 'Default rule (not saved yet)'}
              </span>
            </div>
          </div>
        </div>
      )}

      {tab === 'categories' && (
        <CategoryFeaturesPanel />
      )}

      {tab === 'influencers' && (
        <div className="mt-5 space-y-4">
          <div className="grid gap-3 md:grid-cols-2">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-4">
              <div>
                <p className="text-sm font-bold text-emerald-100">Influencer Coupons</p>
                <p className="text-xs text-emerald-200/70">OFF হলে ইনফ্লুয়েন্সার কুপন কোড কাজ করবে না।</p>
              </div>
              <button
                type="button"
                onClick={() => void toggleCouponSetting('show_influencer_coupons', !(billingSettings.show_influencer_coupons !== false))}
                disabled={!can('pricing.edit') || busy === 'toggle-show_influencer_coupons'}
                className={`rounded-lg px-4 py-2 text-sm font-bold disabled:opacity-40 ${
                  billingSettings.show_influencer_coupons !== false
                    ? 'bg-emerald-600 text-white'
                    : 'border border-slate-600 text-slate-300'
                }`}
              >
                {billingSettings.show_influencer_coupons !== false ? 'ON — turn OFF' : 'OFF — turn ON'}
              </button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-cyan-500/20 bg-cyan-500/5 p-4">
              <div>
                <p className="text-sm font-bold text-cyan-100">Admin Custom Coupons</p>
                <p className="text-xs text-cyan-200/70">OFF হলে অ্যাডমিন টেক্সট কুপন কোড কাজ করবে না।</p>
              </div>
              <button
                type="button"
                onClick={() => void toggleCouponSetting('show_admin_coupons', !(billingSettings.show_admin_coupons !== false))}
                disabled={!can('pricing.edit') || busy === 'toggle-show_admin_coupons'}
                className={`rounded-lg px-4 py-2 text-sm font-bold disabled:opacity-40 ${
                  billingSettings.show_admin_coupons !== false
                    ? 'bg-cyan-600 text-white'
                    : 'border border-slate-600 text-slate-300'
                }`}
              >
                {billingSettings.show_admin_coupons !== false ? 'ON — turn OFF' : 'OFF — turn ON'}
              </button>
            </div>
          </div>

          {isSuper && (
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="space-y-3 rounded-xl border border-cyan-500/25 bg-slate-900/60 p-4">
                <div>
                  <p className="text-sm font-bold text-cyan-100">Admin Custom Text Coupons (1–100% off)</p>
                  <p className="text-xs text-slate-400">শুধু টেক্সট কুপন কোড (কোনো QR কোড নেই)।</p>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <input
                    value={adminCouponForm.code}
                    onChange={(event) => setAdminCouponForm((current) => ({ ...current, code: event.target.value.toUpperCase() }))}
                    placeholder="LAUNCH50"
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-white"
                  />
                  <input
                    type="number"
                    min="1"
                    max="100"
                    value={adminCouponForm.discount_pct}
                    onChange={(event) => setAdminCouponForm((current) => ({ ...current, discount_pct: event.target.value }))}
                    placeholder="Discount % (1-100)"
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                  />
                  <select
                    value={adminCouponForm.duration_type}
                    onChange={(event) => setAdminCouponForm((current) => ({ ...current, duration_type: event.target.value }))}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                  >
                    <option value="1_month">1 Month</option>
                    <option value="n_months">N Months</option>
                    <option value="lifetime">Lifetime</option>
                  </select>
                  {adminCouponForm.duration_type === 'n_months' ? (
                    <input
                      type="number"
                      min="1"
                      max="120"
                      value={adminCouponForm.duration_months}
                      onChange={(event) => setAdminCouponForm((current) => ({ ...current, duration_months: event.target.value }))}
                      placeholder="Months (e.g. 5)"
                      className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                    />
                  ) : (
                    <input
                      type="number"
                      min="0"
                      value={adminCouponForm.max_uses}
                      onChange={(event) => setAdminCouponForm((current) => ({ ...current, max_uses: event.target.value }))}
                      placeholder="Max uses (empty = unlimited)"
                      className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                    />
                  )}
                  {adminCouponForm.duration_type === 'n_months' && (
                    <input
                      type="number"
                      min="0"
                      value={adminCouponForm.max_uses}
                      onChange={(event) => setAdminCouponForm((current) => ({ ...current, max_uses: event.target.value }))}
                      placeholder="Max uses (empty = unlimited)"
                      className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                    />
                  )}
                  <input
                    type="date"
                    value={adminCouponForm.expires_at}
                    onChange={(event) => setAdminCouponForm((current) => ({ ...current, expires_at: event.target.value }))}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void saveAdminCoupon()}
                  disabled={busy === 'admin-coupon-save'}
                  className="w-full rounded-lg bg-cyan-600 px-3 py-2 text-sm font-bold text-white disabled:opacity-40"
                >
                  {busy === 'admin-coupon-save' ? 'Saving…' : 'Create / Update Text Coupon'}
                </button>
                <div className="space-y-2">
                  {adminCoupons.map((coupon) => (
                    <div key={coupon.code} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2">
                      <div>
                        <p className="font-mono text-sm font-bold text-white">
                          {coupon.code} · {coupon.discount_pct}% off
                        </p>
                        <p className="text-xs text-slate-400">
                          {coupon.duration_type === 'lifetime'
                            ? 'Lifetime'
                            : coupon.duration_type === 'n_months'
                              ? `${coupon.duration_months} months`
                              : '1 month'} · used {coupon.used_count}
                          {coupon.max_uses === null ? ' / ∞' : ` / ${coupon.max_uses}`} · {coupon.status}
                        </p>
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => void toggleAdminCouponStatus(coupon)}
                          disabled={busy === `admin-coupon-status-${coupon.code}`}
                          className="rounded border border-slate-600 px-2 py-1 text-xs font-semibold text-slate-200"
                        >
                          {coupon.status === 'active' ? 'Pause' : 'Activate'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void removeAdminCoupon(coupon.code)}
                          disabled={busy === `admin-coupon-del-${coupon.code}`}
                          className="rounded border border-rose-500/40 px-2 py-1 text-xs font-semibold text-rose-300"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  ))}
                  {adminCoupons.length === 0 && (
                    <p className="text-xs text-slate-500">No admin text coupons yet.</p>
                  )}
                </div>
              </div>

              <div className="space-y-3 rounded-xl border border-emerald-500/25 bg-slate-900/60 p-4">
                <div>
                  <p className="text-sm font-bold text-emerald-100">Brand-Code Free / Discount Grant</p>
                  <p className="text-xs text-slate-400">Grant 100% Free (Lifetime) or a custom % discount (1–100%) directly to a brand code or account.</p>
                </div>
                <div className="grid gap-2 sm:grid-cols-3">
                  <select
                    value={freeGrantForm.target_type}
                    onChange={(event) => setFreeGrantForm((current) => ({ ...current, target_type: event.target.value }))}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                  >
                    <option value="brand">Brand Code</option>
                    <option value="account">Account (email / ID)</option>
                  </select>
                  <input
                    value={freeGrantForm.target_id}
                    onChange={(event) => setFreeGrantForm((current) => ({ ...current, target_id: event.target.value }))}
                    placeholder={freeGrantForm.target_type === 'brand' ? '2-000002' : 'user@example.com'}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white sm:col-span-2"
                  />
                </div>
                <div className="grid gap-2 sm:grid-cols-3">
                  <input
                    type="number"
                    min="1"
                    max="100"
                    value={freeGrantForm.discount_pct}
                    onChange={(event) => setFreeGrantForm((current) => ({ ...current, discount_pct: event.target.value }))}
                    placeholder="Discount % (100 = Free)"
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                  />
                  <select
                    value={freeGrantForm.duration_type}
                    onChange={(event) => setFreeGrantForm((current) => ({ ...current, duration_type: event.target.value }))}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                  >
                    <option value="lifetime">Lifetime</option>
                    <option value="1_month">1 Month</option>
                    <option value="n_months">N Months</option>
                  </select>
                  {freeGrantForm.duration_type === 'n_months' ? (
                    <input
                      type="number"
                      min="1"
                      max="120"
                      value={freeGrantForm.duration_months}
                      onChange={(event) => setFreeGrantForm((current) => ({ ...current, duration_months: event.target.value }))}
                      placeholder="Months"
                      className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                    />
                  ) : (
                    <div className="flex items-center rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs text-slate-400">
                      {Number(freeGrantForm.discount_pct) >= 100 ? '৳0 payable' : `${freeGrantForm.discount_pct || 0}% off`}
                    </div>
                  )}
                </div>
                <input
                  value={freeGrantForm.note}
                  onChange={(event) => setFreeGrantForm((current) => ({ ...current, note: event.target.value }))}
                  placeholder="Reason / note (optional)"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                />
                <button
                  type="button"
                  onClick={() => void saveFreeGrantItem()}
                  disabled={busy === 'free-grant-save'}
                  className="w-full rounded-lg bg-emerald-600 px-3 py-2 text-sm font-bold text-white disabled:opacity-40"
                >
                  {busy === 'free-grant-save'
                    ? 'Saving…'
                    : (Number(freeGrantForm.discount_pct) >= 100 ? 'Grant 100% Free' : `Grant ${freeGrantForm.discount_pct || 0}% Discount`)}
                </button>
                <div className="space-y-2">
                  {freeGrants.map((grant) => {
                    const pct = Number(grant.discount_pct ?? (grant.is_free === false ? 0 : 100));
                    const durLabel = grant.duration_type === '1_month'
                      ? '1 month'
                      : grant.duration_type === 'n_months'
                        ? `${grant.duration_months || 1} months`
                        : 'lifetime';
                    return (
                      <div key={`${grant.target_type}:${grant.target_id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2">
                        <div>
                          <p className="font-mono text-sm font-bold text-emerald-200">
                            [{grant.target_type}] {grant.target_id}
                          </p>
                          <p className="text-xs text-slate-400">
                            {pct >= 100 ? '100% Free (৳0)' : `${pct}% off`} · {durLabel}{grant.note ? ` · ${grant.note}` : ''}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void removeFreeGrantItem(grant)}
                          disabled={busy === `free-grant-del-${grant.target_type}-${grant.target_id}`}
                          className="rounded border border-rose-500/40 px-2 py-1 text-xs font-semibold text-rose-300"
                        >
                          Revoke
                        </button>
                      </div>
                    );
                  })}
                  {freeGrants.length === 0 && (
                    <p className="text-xs text-slate-500">No active brand or account grants.</p>
                  )}
                </div>
              </div>
            </div>
          )}

          <div className="grid gap-2 rounded-xl border border-slate-800 bg-slate-900/50 p-4 sm:grid-cols-2 lg:grid-cols-5">
            <input
              value={influencerForm.email}
              onChange={(event) => setInfluencerForm((current) => ({ ...current, email: event.target.value }))}
              placeholder="influencer@example.com"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
            <input
              value={influencerForm.code}
              onChange={(event) => setInfluencerForm((current) => ({ ...current, code: event.target.value.toUpperCase() }))}
              placeholder="SAVE10"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-white"
            />
            <input
              type="number"
              value={influencerForm.discount_pct}
              onChange={(event) => setInfluencerForm((current) => ({ ...current, discount_pct: event.target.value }))}
              placeholder="Discount %"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
            <input
              type="number"
              value={influencerForm.commission_pct}
              onChange={(event) => setInfluencerForm((current) => ({ ...current, commission_pct: event.target.value }))}
              placeholder="Commission %"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
            <input
              type="number"
              value={influencerForm.max_uses}
              onChange={(event) => setInfluencerForm((current) => ({ ...current, max_uses: event.target.value }))}
              placeholder="Max uses (empty = blocked)"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
            <button
              type="button"
              onClick={() => void addInfluencer()}
              disabled={!can('influencers.manage') || busy === 'influencer-add'}
              className="rounded-lg bg-cyan-600 px-3 py-2 text-sm font-bold text-white disabled:opacity-40 sm:col-span-2 lg:col-span-5"
            >
              {busy === 'influencer-add' ? 'Saving…' : 'Add / update influencer by email'}
            </button>
          </div>

          <div className="grid gap-2 rounded-xl border border-slate-800 bg-slate-900/50 p-4 sm:grid-cols-3">
            <input
              value={quota.code}
              onChange={(event) => setQuota((current) => ({ ...current, code: event.target.value.toUpperCase() }))}
              placeholder="Coupon code"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-white"
            />
            <input
              type="number"
              value={quota.max_uses}
              onChange={(event) => setQuota((current) => ({ ...current, max_uses: event.target.value }))}
              placeholder="Max uses (empty = blocked)"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
            <button
              type="button"
              onClick={() => void saveQuota()}
              disabled={!can('coupons.quota') || busy === 'quota'}
              className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm font-bold text-amber-100 disabled:opacity-40"
            >
              Set quota (admin only)
            </button>
          </div>

          <div className="space-y-2">
            {influencers.map((influencer) => {
              const draft = couponEdits[influencer.code] || {};
              const discount = draft.discount_pct ?? influencer.discount_pct;
              const commission = draft.commission_pct ?? influencer.commission_pct;
              const maxUses = draft.max_uses ?? (influencer.max_uses === null ? '' : influencer.max_uses);
              return (
                <div key={influencer.id || influencer.code} className="rounded-xl border border-slate-800 bg-slate-900/50 p-3">
                  <p className="font-semibold text-white">{influencer.influencer_email || '—'} · <span className="font-mono">{influencer.code}</span></p>
                  <p className="text-xs text-slate-500">
                    {influencer.discount_pct}% off · {influencer.commission_pct}% commission · used {influencer.used_count}
                    {influencer.max_uses === null ? ' / blocked' : ` / ${influencer.max_uses}`} · {influencer.status} · earned BDT {Number(influencer.commission_earned || 0).toFixed(2)}
                  </p>
                  <div className="mt-3 flex flex-wrap items-end gap-2">
                    <label className="text-[11px] text-slate-400">Discount %
                      <input
                        type="number"
                        min="0"
                        max="100"
                        value={discount ?? ''}
                        onChange={(event) => setCouponEdits((current) => ({
                          ...current,
                          [influencer.code]: { ...(current[influencer.code] || {}), discount_pct: event.target.value },
                        }))}
                        disabled={!isSuper}
                        className="mt-1 block w-24 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-white disabled:opacity-50"
                      />
                    </label>
                    <label className="text-[11px] text-slate-400">Commission %
                      <input
                        type="number"
                        min="0"
                        max="100"
                        value={commission ?? ''}
                        onChange={(event) => setCouponEdits((current) => ({
                          ...current,
                          [influencer.code]: { ...(current[influencer.code] || {}), commission_pct: event.target.value },
                        }))}
                        disabled={!isSuper}
                        className="mt-1 block w-24 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-white disabled:opacity-50"
                      />
                    </label>
                    <label className="text-[11px] text-slate-400">Max uses
                      <input
                        type="number"
                        min="0"
                        value={maxUses ?? ''}
                        placeholder="blocked"
                        onChange={(event) => setCouponEdits((current) => ({
                          ...current,
                          [influencer.code]: { ...(current[influencer.code] || {}), max_uses: event.target.value },
                        }))}
                        disabled={!isSuper}
                        className="mt-1 block w-24 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-white disabled:opacity-50"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => void saveCouponTerms(influencer)}
                      disabled={!isSuper || busy === `terms-${influencer.code}`}
                      className="rounded-lg bg-cyan-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-40"
                    >
                      {busy === `terms-${influencer.code}` ? 'Saving…' : 'Save terms + sync'}
                    </button>
                    {!isSuper && <span className="text-[11px] text-amber-300/80">Only a Super Admin can change terms.</span>}
                  </div>
                </div>
              );
            })}
            {influencers.length === 0 && <p className="text-sm text-slate-500">No influencer coupons yet.</p>}
          </div>
        </div>
      )}

      {tab === 'payouts' && (
        <div className="mt-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-violet-500/20 bg-violet-500/5 p-4">
            <div>
              <p className="text-sm font-bold text-violet-100">Influencer Payout Messages</p>
              <p className="text-xs text-violet-200/70">
                একটিই <span className="font-mono">InfluencerChatObject</span> — ২-মুখী চ্যাট + <span className="font-mono">payout_history</span>।
                <strong> Payment Done</strong> শুধু Super Admin চাপতে পারে; তারিখ-সময়, অ্যামাউন্ট ও নোট সেই DO-তে সেভ হয় এবং ইনফ্লুয়েন্সার লাইভ দেখে।
              </p>
            </div>
            <button type="button" onClick={() => void loadPayoutThreads()} className="rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-300">
              <RefreshCw className="h-3.5 w-3.5" /> Reload threads
            </button>
          </div>

          {payoutThreads.length === 0 && (
            <p className="rounded-lg border border-slate-800 bg-slate-900/40 p-4 text-sm text-slate-400">
              No payout message yet. An influencer’s “Request Payout” button creates the thread.
            </p>
          )}

          {payoutThreads.map((thread) => {
            const influencerId = thread.influencer_id;
            const draft = payoutDrafts[influencerId] || { amount: '', currency: 'BDT', notes: '' };
            const history = Array.isArray(thread.payout_history) ? thread.payout_history : [];
            return (
              <article key={influencerId} className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold text-white">{influencerId}</p>
                  <p className="text-xs text-slate-500">{thread.message_count} message(s) · {thread.updated_at || ''}</p>
                </div>
                {thread.last_message && (
                  <p className="mt-2 rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-300">
                    <strong className="text-slate-400">{thread.last_message.from}:</strong> {thread.last_message.text}
                  </p>
                )}
                {history.length > 0 && (
                  <div className="mt-2 space-y-1">
                    {history.map((entry) => (
                      <p key={entry.id} className="text-xs text-emerald-200/80">
                        Paid {entry.currency} {Number(entry.amount).toFixed(2)} · {entry.paid_at} · {entry.notes || 'no note'} · by {entry.by_email}
                      </p>
                    ))}
                  </div>
                )}
                <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_auto]">
                  <input
                    value={payoutReply[influencerId] || ''}
                    onChange={(event) => setPayoutReply((current) => ({ ...current, [influencerId]: event.target.value }))}
                    placeholder="Reply / send address or QR"
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  />
                  <button
                    type="button"
                    onClick={() => void sendPayoutReply(influencerId)}
                    disabled={busy === `payout-msg-${influencerId}`}
                    className="rounded-lg bg-violet-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-40"
                  >
                    {busy === `payout-msg-${influencerId}` ? 'Sending…' : 'Send message'}
                  </button>
                </div>
                <div className="mt-2 grid gap-2 sm:grid-cols-[7rem_6rem_1fr_auto]">
                  <input
                    type="number"
                    min="0"
                    value={draft.amount}
                    onChange={(event) => setPayoutDrafts((current) => ({
                      ...current,
                      [influencerId]: { ...draft, amount: event.target.value },
                    }))}
                    placeholder="Amount"
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  />
                  <input
                    value={draft.currency}
                    onChange={(event) => setPayoutDrafts((current) => ({
                      ...current,
                      [influencerId]: { ...draft, currency: event.target.value.toUpperCase() },
                    }))}
                    placeholder="BDT"
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  />
                  <input
                    value={draft.notes}
                    onChange={(event) => setPayoutDrafts((current) => ({
                      ...current,
                      [influencerId]: { ...draft, notes: event.target.value },
                    }))}
                    placeholder="Notes (TrxID / method)"
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                  />
                  <button
                    type="button"
                    onClick={() => void markPayoutDone(influencerId)}
                    disabled={!isSuper || busy === `payout-done-${influencerId}`}
                    className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-40"
                  >
                    {busy === `payout-done-${influencerId}` ? 'Saving…' : 'Payment Done'}
                  </button>
                </div>
                {!isSuper && <p className="mt-1 text-[11px] text-amber-300/80">Only a Super Admin can mark a payout as paid.</p>}
              </article>
            );
          })}
        </div>
      )}

      {tab === 'reports' && (
        <div className="mt-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/20 bg-amber-500/5 p-4">
            <div>
              <p className="text-sm font-bold text-amber-100">Customer Payment Reports</p>
              <p className="text-xs text-amber-200/70">
                এক ইনভয়েসে সর্বোচ্চ ১টি রিপোর্ট। ৩টি ভিন্ন ইনভয়েসে রিপোর্ট এলে ব্র্যান্ড অটো-পজ হয়; Unpause করলে
                paused সময়টুকু <span className="font-mono">expiry_extension_ms</span>-এ যোগ হয়ে বাকি মেয়াদ অক্ষত থাকে।
                প্রুফ ফাইল প্রাইভেট স্টোরেজ (<span className="font-mono">socialagent-dispute-proofs</span>) থেকে শুধু এই auth-gated লিংকে খোলে।
              </p>
            </div>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void loadReports(reportBrandFilter);
              }}
              className="flex flex-wrap items-center gap-2"
            >
              <input
                type="text"
                value={reportBrandFilter}
                onChange={(event) => setReportBrandFilter(event.target.value)}
                placeholder="Filter by brand code…"
                className="w-44 rounded-lg border border-slate-700 bg-slate-950/60 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
              />
              <button
                type="submit"
                className="rounded-lg bg-amber-600 px-3 py-2 text-xs font-bold text-white"
              >
                Filter
              </button>
              {reportBrandFilter && (
                <button
                  type="button"
                  onClick={() => {
                    setReportBrandFilter('');
                    void loadReports('');
                  }}
                  className="rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-300"
                >
                  Clear
                </button>
              )}
              <button type="button" onClick={() => void loadReports()} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-300">
                <RefreshCw className="h-3.5 w-3.5" /> {reportsLoading ? 'Loading…' : 'Reload reports'}
              </button>
            </form>
          </div>

          <div className="rounded-xl border border-cyan-500/20 bg-cyan-500/5 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-bold text-cyan-100">Live Support Queue (Audio Only)</p>
                <p className="text-xs text-cyan-200/70">
                  এই ট্যাব খোলা থাকলে আপনি <strong>Online</strong> — কাস্টমার “Live Audio Call” চাপলে কল এখানে আসবে।
                  ট্যাব বন্ধ করলে বা অন্য ট্যাবে গেলে আপনি Offline হয়ে যাবেন।
                </p>
              </div>
              <div className="flex flex-wrap gap-2 text-[11px] font-bold">
                <span className="rounded-full bg-emerald-600 px-3 py-1 text-white">Online {Number(queue?.counts?.admins_online) || 0}</span>
                <span className="rounded-full bg-amber-600 px-3 py-1 text-white">Busy {Number(queue?.counts?.admins_busy) || 0}</span>
                <span className="rounded-full bg-slate-700 px-3 py-1 text-slate-200">Waiting {Number(queue?.counts?.waiting) || 0}</span>
                <span className="rounded-full bg-cyan-700 px-3 py-1 text-white">Connected {Number(queue?.counts?.connected) || 0}</span>
              </div>
            </div>

            {(queue?.waiting || []).length > 0 && (
              <div className="mt-3 space-y-2">
                <p className="text-xs font-bold text-amber-200">Waiting calls</p>
                {(queue.waiting || []).map((call) => (
                  <div key={call.call_id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2">
                    <p className="text-xs text-amber-100">
                      <span className="font-mono">{call.invoice_id}</span> · {call.brand_unique_code} · {call.created_at}
                    </p>
                    <button
                      type="button"
                      onClick={() => void pickUpCall(call.call_id)}
                      disabled={busy === `answer-${call.call_id}`}
                      className="rounded-lg bg-amber-600 px-3 py-1.5 text-[11px] font-bold text-white disabled:opacity-40"
                    >
                      {busy === `answer-${call.call_id}` ? 'Connecting…' : 'Pick up'}
                    </button>
                  </div>
                ))}
              </div>
            )}

            {pickedCall?.join_url && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2">
                <p className="text-xs font-semibold text-emerald-100">
                  Ready for invoice <span className="font-mono">{pickedCall.invoice_id}</span>
                </p>
                <a
                  href={pickedCall.join_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white"
                >
                  Open Audio Room
                </a>
              </div>
            )}

            {(queue?.connected || []).length > 0 && (
              <div className="mt-3 space-y-2">
                <p className="text-xs font-bold text-cyan-200">Connected now</p>
                {(queue.connected || []).map((call) => (
                  <div key={call.call_id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-2">
                    <p className="text-[11px] text-cyan-100">
                      <span className="font-mono">{call.invoice_id}</span> ↔ {call.admin_email || 'admin'} (since {call.connected_at})
                    </p>
                    {call.join_url && (
                      <a
                        href={call.join_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="rounded-lg bg-cyan-700 px-3 py-1 text-[11px] font-bold text-white"
                      >
                        Open Audio Room
                      </a>
                    )}
                  </div>
                ))}
              </div>
            )}

            {(queue?.admins || []).length > 0 && (
              <div className="mt-3 flex flex-wrap gap-2">
                {(queue.admins || []).map((admin) => (
                  <span
                    key={admin.email}
                    className={`rounded-full px-3 py-1 text-[11px] font-semibold ${admin.status === 'online'
                      ? 'bg-emerald-600 text-white'
                      : admin.status === 'busy'
                        ? 'bg-amber-600 text-white'
                        : 'bg-slate-700 text-slate-300'}`}
                  >
                    {admin.email} · {admin.status}{admin.call_id ? ` · ${admin.call_id}` : ''}
                  </span>
                ))}
              </div>
            )}
          </div>

          {reports.length === 0 && (
            <p className="rounded-lg border border-slate-800 bg-slate-900/40 p-4 text-sm text-slate-400">
              No payment report yet.
            </p>
          )}

          <div className="space-y-2">
            {reports.map((report) => {
              const brand = report.brand_unique_code;
              const state = reportBrands[brand] || {};
              const paused = state.payment_paused === true;
              const resolved = report.status === 'resolved';
              return (
                <article key={report.report_id} className="rounded-xl border border-slate-800 bg-slate-900/50 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-semibold text-white">{report.invoice_id}</p>
                      <p className="text-xs text-slate-500">
                        {brand} · {report.created_at} · shard {report.shard} · {report.proof ? `${report.proof.type} ${Math.round(Number(report.proof.size || 0) / 1024)} KB` : 'no proof'}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`rounded-full px-3 py-1 text-[11px] font-bold ${resolved ? 'bg-emerald-700 text-white' : 'bg-amber-700/80 text-white'}`}>
                        {resolved ? 'RESOLVED' : 'OPEN'}
                      </span>
                      <span className={`rounded-full px-3 py-1 text-[11px] font-bold ${paused ? 'bg-rose-600 text-white' : 'bg-slate-700 text-slate-200'}`}>
                        {paused ? 'PAYMENT PAUSED' : 'active'}
                      </span>
                      {report.proof && (
                        <a
                          href={paymentReportProofUrl(report.report_id)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="rounded-lg border border-slate-600 px-3 py-1.5 text-xs font-semibold text-slate-200"
                        >
                          View proof
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => void toggleReportResolved(report.report_id, !resolved)}
                        disabled={!can('support_calls.manage') || busy === `resolve-${report.report_id}`}
                        className={`rounded-lg px-3 py-1.5 text-xs font-bold text-white disabled:opacity-40 ${resolved ? 'bg-slate-700' : 'bg-sky-600'}`}
                      >
                        {busy === `resolve-${report.report_id}` ? 'Saving…' : (resolved ? 'Reopen' : 'Mark Resolved')}
                      </button>
                      <button
                        type="button"
                        onClick={() => void toggleBrandPause(brand, !paused)}
                        disabled={!can('support_calls.manage') || busy === `pause-${brand}`}
                        className={`rounded-lg px-3 py-1.5 text-xs font-bold text-white disabled:opacity-40 ${paused ? 'bg-emerald-600' : 'bg-rose-600'}`}
                      >
                        {busy === `pause-${brand}` ? 'Saving…' : (paused ? 'Unpause brand' : 'Pause brand')}
                      </button>
                    </div>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500">
                    distinct reported invoices: {Number(state.distinct_reported_invoices) || 0} · expiry extension:{' '}
                    {Math.round((Number(state.expiry_extension_ms) || 0) / 60000)} min
                    {resolved && report.resolved_at ? ` · resolved ${report.resolved_at}` : ''}
                  </p>
                </article>
              );
            })}
          </div>
        </div>
      )}

      {tab === 'rizonmail' && (
        <div className="mt-5 space-y-3">
          {!emailView && (
            <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">
              Only a Super Admin or an approved RBAC role can open this inbox.
            </p>
          )}
          {emailView && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-500/20 bg-sky-500/5 p-4">
                <div className="flex items-start gap-3">
                  <span className="rounded-xl bg-sky-500/10 p-2 text-sky-200"><Mail className="h-5 w-5" /></span>
                  <div>
                    <p className="text-sm font-bold text-sky-100">Rizon Payment Mail (read-only)</p>
                    <p className="text-xs text-sky-200/70">
                      আলাদা Worker <span className="font-mono">rizon-email-worker</span> · <span className="font-mono">rizon@socialagent.site</span>.
                      পেমেন্ট ভেরিফিকেশন লজিক অপরিবর্তিত — এখানে শুধু সময়, প্রেরক, বিষয় ও ম্যাচ/স্ট্যাটাস দেখা যায়।
                      কোনো সিক্রেট বা সম্পূর্ণ মেইল বডি দেখানো হয় না।
                    </p>
                  </div>
                </div>
                <button type="button" onClick={() => void loadRizonMail()} className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-300">
                  <RefreshCw className="h-3.5 w-3.5" /> {rizonMailLoading ? 'Loading…' : 'Reload mail'}
                </button>
              </div>

              <div className="flex flex-wrap gap-2 text-[11px] font-bold">
                <span className="rounded-full bg-slate-700 px-3 py-1 text-slate-200">Total {Number(rizonMailStats?.total) || 0}</span>
                <span className="rounded-full bg-emerald-600 px-3 py-1 text-white">Matched {Number(rizonMailStats?.statuses?.matched) || 0}</span>
                <span className="rounded-full bg-amber-600 px-3 py-1 text-white">Unmatched {Number(rizonMailStats?.statuses?.unmatched) || 0}</span>
                <span className="rounded-full bg-rose-600 px-3 py-1 text-white">Dropped {Number(rizonMailStats?.statuses?.dropped) || 0}</span>
                <span className="rounded-full bg-slate-700 px-3 py-1 text-slate-300">Errors {Number(rizonMailStats?.statuses?.error) || 0}</span>
              </div>

              {!rizonMailLoading && rizonMails.length === 0 && (
                <p className="rounded-lg border border-slate-800 bg-slate-900/40 p-4 text-sm text-slate-400">
                  No payment mail recorded yet. A new Rizon / RedotPay receipt at <span className="font-mono">rizon@socialagent.site</span> appears here.
                </p>
              )}

              <div className="space-y-2">
                {rizonMails.map((mail) => {
                  const status = String(mail.status || '');
                  const badge = status === 'matched'
                    ? 'bg-emerald-600 text-white'
                    : status === 'unmatched'
                      ? 'bg-amber-600 text-white'
                      : status === 'dropped'
                        ? 'bg-rose-600 text-white'
                        : 'bg-slate-700 text-slate-200';
                  return (
                    <article key={mail.id} className="rounded-xl border border-slate-800 bg-slate-900/50 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="font-semibold text-white">{mail.subject || '(no subject)'}</p>
                          <p className="text-xs text-slate-500">
                            {mail.received_at} · {mail.sender_email} · {mail.method || '—'} · USD {Number(mail.amount || 0).toFixed(2)}
                          </p>
                        </div>
                        <span className={`rounded-full px-3 py-1 text-[11px] font-bold ${badge}`}>{status || 'unknown'}</span>
                      </div>
                      <p className="mt-1 text-[11px] text-slate-500">
                        invoice: {mail.invoice_no || '—'} · reason: {mail.reason || '—'} · HTTP {mail.http_status || 0}
                        {mail.trx_id ? ` · trx ${mail.trx_id}` : ''}
                      </p>
                    </article>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}

      {tab === 'inbox' && (
        <div className="mt-5 space-y-3">
          {!emailView && (
            <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-200">
              Only a Super Admin or an approved RBAC role can open this inbox.
            </p>
          )}
          {emailView && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-cyan-500/20 bg-cyan-500/5 p-4">
                <div className="flex items-start gap-3">
                  <span className="rounded-xl bg-cyan-500/10 p-2 text-cyan-200"><Inbox className="h-5 w-5" /></span>
                  <div>
                    <p className="text-sm font-bold text-cyan-100">Email Routing Inbox</p>
                    <p className="text-xs text-cyan-200/70">
                      আলাদা Worker <span className="font-mono">email-routing-worker</span> · <span className="font-mono">report@</span> / <span className="font-mono">info@</span> / <span className="font-mono">support@socialagent.site</span>.
                      প্রতিটি ঠিকানার আলাদা ফোল্ডার, total + unread। বড় body/attachment প্রাইভেট স্টোরেজে; Reply যায়
                      Email Service দিয়ে <span className="font-mono">In-Reply-To</span> হেডারসহ।
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => { void loadInboxFolders(); void loadInboxMessages(inboxFolder, inboxUnreadOnly); }}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-300"
                >
                  <RefreshCw className="h-3.5 w-3.5" /> Reload inbox
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {INBOX_FOLDER_META.map(([key, address]) => {
                  const info = inboxFolders?.folders?.[key] || { total: 0, unread: 0 };
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => { setInboxFolder(key); setInboxSelected(null); }}
                      className={`rounded-lg px-3 py-2 text-left text-xs font-semibold ${inboxFolder === key ? 'bg-cyan-600 text-white' : 'border border-slate-700 text-slate-300'}`}
                    >
                      <span className="block">{address}</span>
                      <span className="block text-[11px] font-normal opacity-80">
                        {Number(info.total) || 0} total · {Number(info.unread) || 0} unread
                      </span>
                    </button>
                  );
                })}
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-300">
                  <input
                    type="checkbox"
                    checked={inboxUnreadOnly}
                    onChange={(event) => setInboxUnreadOnly(event.target.checked)}
                    className="accent-cyan-500"
                  />
                  Unread only
                </label>
              </div>

              <div className="grid gap-3 lg:grid-cols-[minmax(0,22rem)_1fr]">
                <div className="space-y-1">
                  {inboxLoading && <p className="rounded-lg border border-slate-800 bg-slate-900/40 p-3 text-xs text-slate-400">Loading…</p>}
                  {!inboxLoading && inboxMessages.length === 0 && (
                    <p className="rounded-lg border border-slate-800 bg-slate-900/40 p-3 text-xs text-slate-400">No mail in this folder.</p>
                  )}
                  {inboxMessages.map((mail) => (
                    <button
                      key={mail.message_key}
                      type="button"
                      onClick={() => void openInboxMessage(mail.message_key)}
                      className={`block w-full rounded-lg border px-3 py-2 text-left ${inboxSelected?.message_key === mail.message_key ? 'border-cyan-500/50 bg-cyan-500/10' : 'border-slate-800 bg-slate-900/50'}`}
                    >
                      <p className="truncate text-sm font-semibold text-white">{mail.unread ? '● ' : ''}{mail.subject || '(no subject)'}</p>
                      <p className="truncate text-[11px] text-slate-500">{mail.sender_email} · {mail.received_at}</p>
                      <p className="truncate text-[11px] text-slate-400">{mail.preview}</p>
                    </button>
                  ))}
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
                  {!inboxSelected && <p className="text-sm text-slate-500">Select an email to read it.</p>}
                  {inboxSelected && (
                    <>
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <p className="text-base font-bold text-white">{inboxSelected.subject || '(no subject)'}</p>
                          <p className="text-xs text-slate-500">
                            From {inboxSelected.sender_email} · to {inboxSelected.recipient_email} · {inboxSelected.received_at}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            security: {inboxSelected.security_status} · attachments: {Number(inboxSelected.attachment_count) || 0}
                            {inboxSelected.replied_at ? ` · replied ${inboxSelected.replied_at}` : ''}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void toggleInboxUnread(inboxSelected.message_key, !inboxSelected.unread)}
                            disabled={inboxBusy === `read-${inboxSelected.message_key}`}
                            className="rounded-lg border border-slate-700 px-3 py-1.5 text-[11px] font-semibold text-slate-300 disabled:opacity-40"
                          >
                            {inboxSelected.unread ? 'Mark read' : 'Mark unread'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setInboxSelected(null)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-1.5 text-[11px] font-semibold text-slate-300"
                          >
                            <ArrowLeft className="h-3.5 w-3.5" /> Close
                          </button>
                        </div>
                      </div>
                      <pre className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs text-slate-200">{inboxSelected.body?.text || '(empty body)'}</pre>
                      {inboxSelected.body?.html && (
                        <details className="mt-2">
                          <summary className="cursor-pointer text-xs text-cyan-200">View HTML (sandboxed, scripts disabled)</summary>
                          <iframe title="Email HTML" sandbox="" srcDoc={inboxSelected.body.html} className="mt-2 h-72 w-full rounded-lg border border-slate-800 bg-white" />
                        </details>
                      )}
                      {Array.isArray(inboxSelected.attachments) && inboxSelected.attachments.length > 0 && (
                        <div className="mt-3 flex flex-wrap gap-2">
                          {inboxSelected.attachments.map((attachment) => (
                            <button
                              key={attachment.idx}
                              type="button"
                              onClick={() => void downloadInboxAttachment(inboxSelected.message_key, attachment.idx, attachment.filename)}
                              disabled={inboxBusy === `att-${inboxSelected.message_key}-${attachment.idx}`}
                              className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-200 disabled:opacity-40"
                            >
                              <Paperclip className="h-3.5 w-3.5" />
                              {attachment.filename} ({Math.round((Number(attachment.size) || 0) / 1024)} KB)
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="mt-4 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                        <p className="text-xs font-bold text-white">Reply from {inboxSelected.recipient_email}</p>
                        <p className="text-[11px] text-slate-500">
                          Email Service · In-Reply-To: {inboxSelected.message_id || '—'}
                          {inboxSelected.replied_at ? ` · last reply ${inboxSelected.replied_at}` : ''}
                        </p>
                        <textarea
                          rows={4}
                          value={inboxReply}
                          onChange={(event) => setInboxReply(event.target.value)}
                          disabled={!emailReply}
                          placeholder="Type your reply…"
                          className="mt-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white disabled:opacity-50"
                        />
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void sendInboxReply()}
                            disabled={!emailReply || inboxBusy === `reply-${inboxSelected.message_key}`}
                            className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-40"
                          >
                            <Send className="h-3.5 w-3.5" />
                            {inboxBusy === `reply-${inboxSelected.message_key}` ? 'Sending…' : 'Send reply'}
                          </button>
                          {!emailReply && (
                            <span className="text-[11px] text-amber-300/80">support_calls.manage is required to reply.</span>
                          )}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {tab === 'baileys' && isSuper && (
        <div className="mt-5 space-y-4">
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100">
            <p className="font-bold">Unofficial · Ban Risk</p>
            <p className="mt-1 text-xs text-amber-200/90">
              WhatsApp Baileys is an unofficial bridge running on shared Cloudflare Containers (default 10 clients per shard,
              basic instance, $0 idle when destroyed). Keep OFF until the container image is deployed.
            </p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-bold text-white">WhatsApp / Baileys Manager</h3>
              <button
                type="button"
                onClick={() => void loadBaileysAdmin()}
                disabled={!isSuper || baileysLoading}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-300"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${baileysLoading ? 'animate-spin' : ''}`} /> Refresh
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white">
                <input
                  type="checkbox"
                  checked={baileysForm.enabled}
                  disabled={!isSuper}
                  onChange={(e) => setBaileysForm((cur) => ({ ...cur, enabled: e.target.checked }))}
                  className="accent-emerald-500"
                />
                <span>{baileysForm.enabled ? 'Bridge ON' : 'Bridge OFF'}</span>
              </label>

              <label className="text-xs text-slate-400">
                Clients per Shard (1–50)
                <input
                  type="number"
                  min="1"
                  max="50"
                  disabled={!isSuper}
                  value={baileysForm.clients_per_shard}
                  onChange={(e) => setBaileysForm((cur) => ({ ...cur, clients_per_shard: e.target.value }))}
                  className="mt-1 block w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </label>

              <label className="text-xs text-slate-400">
                Max Shards (1–1000)
                <input
                  type="number"
                  min="1"
                  max="1000"
                  disabled={!isSuper}
                  value={baileysForm.max_shards}
                  onChange={(e) => setBaileysForm((cur) => ({ ...cur, max_shards: e.target.value }))}
                  className="mt-1 block w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </label>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void saveBaileysSettings()}
                disabled={!isSuper || busy === 'baileys-save'}
                className="rounded-lg bg-cyan-600 px-4 py-2 text-xs font-bold text-white disabled:opacity-40"
              >
                {busy === 'baileys-save' ? 'Saving…' : 'Save Baileys Settings'}
              </button>
              <button
                type="button"
                onClick={() => void runBaileysReconcile()}
                disabled={!isSuper || busy === 'baileys-reconcile'}
                className="rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-40"
              >
                {busy === 'baileys-reconcile' ? 'Reconciling…' : 'Reconcile Shards'}
              </button>
            </div>

            <div className="grid gap-2 pt-2 sm:grid-cols-3 text-xs">
              <div className="rounded-lg border border-slate-800 bg-slate-950 p-3">
                <p className="text-slate-400">Total Assigned Clients</p>
                <p className="mt-1 text-lg font-bold text-white">{baileysState?.total_clients ?? 0}</p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-950 p-3">
                <p className="text-slate-400">Active Shards</p>
                <p className="mt-1 text-lg font-bold text-white">{baileysState?.active_shards ?? 0}</p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-950 p-3">
                <p className="text-slate-400">Max Capacity</p>
                <p className="mt-1 text-lg font-bold text-white">
                  {(Number(baileysState?.clients_per_shard) || 10) * (Number(baileysState?.max_shards) || 100)}
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-2">
            {(baileysState?.shards || []).map((shard) => (
              <div key={shard.index} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/50 p-3 text-xs">
                <div>
                  <p className="font-semibold text-white">
                    {shard.name || `baileys-shard-${shard.index}`} · {shard.container_running ? 'container running' : 'stopped ($0 idle)'}
                  </p>
                  <p className="text-slate-400">
                    Active clients: {shard.active_clients ?? shard.active_count ?? 0} · Outgoing queue: {shard.outbox_pending ?? 0} · Incoming queue: {shard.incoming_pending ?? 0}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void forceDestroyBaileysShard(shard.index, false)}
                    disabled={!isSuper || busy === `baileys-destroy-${shard.index}-stop`}
                    className="rounded-lg border border-amber-500/40 px-3 py-1.5 font-semibold text-amber-200 hover:bg-amber-500/10 disabled:opacity-40"
                  >
                    Force Destroy Shard
                  </button>
                  <button
                    type="button"
                    onClick={() => void forceDestroyBaileysShard(shard.index, true)}
                    disabled={!isSuper || busy === `baileys-destroy-${shard.index}-wipe`}
                    className="rounded-lg border border-rose-500/40 px-3 py-1.5 font-semibold text-rose-200 hover:bg-rose-500/10 disabled:opacity-40"
                  >
                    Destroy + Wipe Auth
                  </button>
                </div>
              </div>
            ))}
            {(!baileysState || (baileysState.shards || []).length === 0) && (
              <p className="text-sm text-slate-500">
                {baileysLoading ? 'Loading shards…' : 'No active Baileys shards yet.'}
              </p>
            )}
          </div>
        </div>
      )}

      {tab === 'subscriptions' && isSuper && (
        <BrandRunningSubscriptionsTab />
      )}

      {tab === 'deployment' && isSuper && (
        <SandboxDeploymentTab isSuper={isSuper} />
      )}

      {tab === 'edtech_debug' && isSuper && (
        <div className="mt-5 grid gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 space-y-4">
            <div>
              <h3 className="text-sm font-bold text-white">EdTech Live &amp; Video Quota Inspector</h3>
              <p className="mt-1 text-xs text-slate-400">
                Reads and updates <span className="font-mono">edtech_quota:{'{brand}'}</span> safely (numeric fields only).
              </p>
            </div>
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2">
                <input
                  list="sa-edtech-quota-brands"
                  value={quotaBrand}
                  onChange={(event) => {
                    const nextVal = event.target.value;
                    setQuotaBrand(nextVal);
                    saveLastQuotaBrand(nextVal.trim());
                  }}
                  placeholder="Exact brand_unique_code (case-sensitive)"
                  className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
                <datalist id="sa-edtech-quota-brands">
                  {quotaBrands.map((code) => (
                    <option key={code} value={code} />
                  ))}
                </datalist>
                <button
                  type="button"
                  onClick={() => void loadEdtechQuota()}
                  disabled={quotaBusy === 'load'}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-40"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${quotaBusy === 'load' ? 'animate-spin' : ''}`} />
                  Load Quota
                </button>
              </div>
              {quotaBrands.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="text-slate-400">KV brands:</span>
                  {quotaBrands.slice(0, 12).map((code) => (
                    <button
                      key={code}
                      type="button"
                      onClick={() => void loadEdtechQuota(code)}
                      className={`rounded border px-2 py-0.5 font-mono transition ${
                        quotaBrand.trim() === code
                          ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                          : 'border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500'
                      }`}
                    >
                      {code}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {quotaFeedback && (
              <div
                className={`rounded-lg border px-3 py-2 text-xs font-medium ${
                  quotaFeedback.type === 'success'
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                    : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                }`}
              >
                {quotaFeedback.text}
              </div>
            )}

            {quotaData && (
              <div className="rounded-lg border border-cyan-500/30 bg-slate-950 p-3 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
                  <div>
                    <span className="text-slate-400">Brand: </span>
                    <span className="font-mono font-bold text-white">{quotaData.brand || quotaBrand.trim()}</span>
                  </div>
                  <div className="text-[11px] text-slate-400">
                    KV Key: <span className="font-mono text-cyan-300">{quotaData.kv_key || `edtech_quota:${quotaBrand.trim()}`}</span>
                    {' '}({quotaData.kv_binding || 'BRAND_KV'})
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5">
                    <p className="text-slate-400">Live Used / Total</p>
                    <p className="mt-1 text-sm font-bold text-white">{quotaData.live_used} / {quotaData.live_total}m</p>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5">
                    <p className="text-slate-400">Remaining</p>
                    <p className={`mt-1 text-sm font-bold ${quotaData.live_remaining > 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                      {quotaData.live_remaining}m
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5">
                    <p className="text-slate-400">Trial Used</p>
                    <p className="mt-1 text-sm font-bold text-white">{quotaData.live_trial_granted ? 'yes' : 'no'}</p>
                    <p className="text-[11px] text-slate-400">
                      {quotaExists === false ? 'No KV record yet' : `Cap: ${quotaData.live_trial_total}m`}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5">
                    <p className="text-slate-400">Video Used / Total</p>
                    <p className="mt-1 text-sm font-bold text-white">{quotaData.video_used} / {quotaData.video_total}m</p>
                    <p className="text-[11px] text-cyan-300">{quotaData.video_remaining}m left</p>
                  </div>
                </div>
              </div>
            )}

            <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 space-y-3">
              <div className="flex flex-wrap items-end gap-2">
                <label className="text-xs text-slate-400">
                  Minutes to Add
                  <input
                    type="number"
                    min="1"
                    max="100000"
                    value={quotaMinutes}
                    onChange={(event) => setQuotaMinutes(event.target.value)}
                    className="mt-1 block w-28 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-white"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => void applyEdtechQuotaAction('add_live')}
                  disabled={Boolean(quotaBusy)}
                  className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-40"
                >
                  {quotaBusy === 'add_live' ? 'Adding…' : 'Add Live Minutes'}
                </button>
                <button
                  type="button"
                  onClick={() => void applyEdtechQuotaAction('add_video')}
                  disabled={Boolean(quotaBusy)}
                  className="rounded-lg border border-emerald-500/40 px-3 py-2 text-xs font-semibold text-emerald-200 disabled:opacity-40"
                >
                  {quotaBusy === 'add_video' ? 'Adding…' : 'Add Video Minutes'}
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void applyEdtechQuotaAction('reset_live_used')}
                  disabled={Boolean(quotaBusy)}
                  className="rounded-lg border border-amber-500/40 px-3 py-1.5 text-xs font-semibold text-amber-200 disabled:opacity-40"
                >
                  {quotaBusy === 'reset_live_used' ? 'Resetting…' : 'Reset live_used to 0'}
                </button>
                <button
                  type="button"
                  onClick={() => void applyEdtechQuotaAction('reset_trial')}
                  disabled={Boolean(quotaBusy)}
                  className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-200 disabled:opacity-40"
                >
                  {quotaBusy === 'reset_trial' ? 'Resetting…' : 'Reset Trial Flag'}
                </button>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 space-y-4">
            <div>
              <h3 className="text-sm font-bold text-white">Telegram Login Health</h3>
              <p className="mt-1 text-xs text-slate-400">
                Check webhook delivery status and fix URL or secret mismatches in one click (never exposes tokens or secrets).
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void loadTelegramWebhookInfo()}
                disabled={Boolean(tgBusy)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-40"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${tgBusy === 'webhook' ? 'animate-spin' : ''}`} />
                {tgBusy === 'webhook' ? 'Checking…' : 'Check Telegram Webhook'}
              </button>
              <button
                type="button"
                onClick={() => void fixTelegramWebhook()}
                disabled={Boolean(tgBusy)}
                className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-40"
              >
                {tgBusy === 'register' ? 'Registering…' : 'Fix / Register Telegram Webhook'}
              </button>
              <button
                type="button"
                onClick={() => void loadTelegramDebug()}
                disabled={Boolean(tgBusy)}
                className="rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-40"
              >
                {tgBusy === 'debug' ? 'Checking…' : 'Check Env Booleans'}
              </button>
            </div>

            {tgDebug && (
              <div className="space-y-2 text-xs">
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-lg border border-slate-800 bg-slate-950 p-2.5">
                    <p className="text-slate-400">Bot Token</p>
                    <p className={`mt-0.5 font-bold ${tgDebug.token_set ? 'text-emerald-300' : 'text-rose-300'}`}>
                      {tgDebug.token_set ? 'Set' : 'Missing'}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-950 p-2.5">
                    <p className="text-slate-400">Bot Username</p>
                    <p className={`mt-0.5 font-bold ${tgDebug.bot_username_set ? 'text-emerald-300' : 'text-rose-300'}`}>
                      {tgDebug.bot_username ? `@${tgDebug.bot_username}` : (tgDebug.bot_username_set ? 'Set' : 'Missing')}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-950 p-2.5">
                    <p className="text-slate-400">Webhook Secret</p>
                    <p className={`mt-0.5 font-bold ${tgDebug.webhook_secret_set ? 'text-emerald-300' : 'text-rose-300'}`}>
                      {tgDebug.webhook_secret_set ? 'Set' : 'Missing'}
                    </p>
                  </div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-950 p-3">
                  <p className="text-slate-400">Last Webhook Hit (KV, 1h TTL)</p>
                  {tgDebug.last_webhook ? (
                    <p className="mt-1 font-mono text-[11px] text-cyan-200 break-words">
                      status: {tgDebug.last_webhook.status} · reason: {tgDebug.last_webhook.reason} · at: {tgDebug.last_webhook.at}
                    </p>
                  ) : (
                    <p className="mt-1 text-slate-500">No webhook request recorded in the last hour.</p>
                  )}
                </div>
              </div>
            )}

            {tgWebhookInfo && (
              <div className="rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs space-y-1">
                <p className="font-semibold text-white">Webhook Status</p>
                {tgWebhookInfo.ok ? (
                  <>
                    <p className="font-mono text-[11px] text-slate-200 break-all">URL: {tgWebhookInfo.webhook_url || tgWebhookInfo.url || '(empty)'}</p>
                    <p className="text-slate-300">Pending updates: {tgWebhookInfo.pending_update_count ?? 0}</p>
                    <p className="text-slate-300">
                      Last error: {tgWebhookInfo.last_error_message || 'None'}
                    </p>
                    {tgWebhookInfo.last_error_date && (
                      <p className="text-[11px] text-slate-400">
                        Error time: {new Date(tgWebhookInfo.last_error_date * 1000).toISOString()}
                      </p>
                    )}
                    {tgWebhookInfo.description && (
                      <p className="text-emerald-300">{tgWebhookInfo.description}</p>
                    )}
                  </>
                ) : (
                  <p className="text-rose-300">{tgWebhookInfo.error || 'Could not query Telegram.'}</p>
                )}
              </div>
            )}
          </div>

          <div className="lg:col-span-2 rounded-xl border border-slate-800 bg-slate-900/50 p-4 space-y-3">
            <div>
              <h3 className="text-sm font-bold text-white">Custom Domain Routing Diagnostic</h3>
              <p className="mt-1 text-xs text-slate-400">
                Read-only check returning safe routing metadata only (no secrets, tokens, or customer records).
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                value={diagHost}
                onChange={(event) => setDiagHost(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void runDomainDiagnostic();
                  }
                }}
                placeholder="rsgedu.online"
                className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
              <button
                type="button"
                onClick={() => void runDomainDiagnostic(false)}
                disabled={diagBusy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-40"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${diagBusy ? 'animate-spin' : ''}`} />
                {diagBusy ? 'Checking…' : 'Diagnose Domain'}
              </button>
              <button
                type="button"
                onClick={() => void runDomainDiagnostic(true)}
                disabled={diagBusy}
                className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-2 text-xs font-bold text-cyan-200 disabled:opacity-40"
              >
                Probe Target
              </button>
            </div>
            {diagError && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                {diagError}
              </div>
            )}
            {diagResult && (
              <div className="rounded-lg border border-cyan-500/30 bg-slate-950 p-3 space-y-2.5 text-xs">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                  <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5">
                    <p className="text-slate-400">Host</p>
                    <p className="mt-0.5 font-mono font-bold text-white break-all">{diagResult.host || diagResult.hostname || '—'}</p>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5">
                    <p className="text-slate-400">Target Configured</p>
                    <p className={`mt-0.5 font-bold ${diagResult.has_client_worker_url ? 'text-emerald-300' : (diagResult.has_fallback_subdomain ? 'text-amber-300' : 'text-rose-300')}`}>
                      {diagResult.has_client_worker_url ? 'Yes' : (diagResult.has_fallback_subdomain ? 'Via Subdomain' : 'No')}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5">
                    <p className="text-slate-400">Brand Code</p>
                    <p className="mt-0.5 font-mono font-bold text-white">{diagResult.matched_brand_code || '—'}</p>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5">
                    <p className="text-slate-400">Subdomain</p>
                    <p className="mt-0.5 font-mono font-bold text-white break-all">{diagResult.matched_subdomain || diagResult.subdomain || '—'}</p>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5">
                    <p className="text-slate-400">Site Pool Store</p>
                    <p className={`mt-0.5 font-bold ${diagResult.has_pool_kv_binding ? 'text-emerald-300' : 'text-rose-300'}`}>
                      {diagResult.has_pool_kv_binding ? 'Connected' : 'Missing'}
                    </p>
                  </div>
                </div>
                <p className="text-slate-300">
                  Resolved via: <span className="font-mono text-cyan-300">{diagResult.resolved_via || 'none'}</span>
                  {diagResult.client_worker_url_skip_reason && (
                    <>
                      {' · '}Target check: <span className="font-mono text-amber-200">{diagResult.client_worker_url_skip_reason}</span>
                    </>
                  )}
                  {diagResult.upstream_error_code && (
                    <>
                      {' · '}Probe: <span className="font-mono text-cyan-200">{diagResult.upstream_status ?? 'err'} ({diagResult.upstream_error_code})</span>
                    </>
                  )}
                </p>
                <p className="text-slate-300 break-words">
                  Found keys: <span className="font-mono text-slate-200">{Array.isArray(diagResult.found_keys) && diagResult.found_keys.length ? diagResult.found_keys.join(', ') : '(none)'}</span>
                </p>
                <p className="text-slate-300 break-words">
                  Record fields: <span className="font-mono text-slate-200">{Array.isArray(diagResult.record_field_names) && diagResult.record_field_names.length ? diagResult.record_field_names.join(', ') : '(none)'}</span>
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'subadmins' && (
        <div className="mt-5 space-y-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
            <input
              value={subAdminForm.email}
              onChange={(event) => setSubAdminForm((current) => ({ ...current, email: event.target.value }))}
              placeholder="subadmin@example.com"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {permissionKeys.map((key) => (
                <label key={key} className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-800 px-3 py-2 text-sm text-slate-300">
                  <input
                    type="checkbox"
                    checked={subAdminForm.permissions.includes(key)}
                    onChange={() => setSubAdminForm((current) => ({
                      ...current,
                      permissions: current.permissions.includes(key)
                        ? current.permissions.filter((item) => item !== key)
                        : [...current.permissions, key],
                    }))}
                    className="accent-cyan-500"
                  />
                  {key}
                </label>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void saveSubAdmin()}
              disabled={!can('subadmins.manage') || busy === 'subadmin-add'}
              className="mt-3 rounded-lg bg-cyan-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-40"
            >
              {busy === 'subadmin-add' ? 'Saving…' : 'Save sub-admin permissions'}
            </button>
          </div>
          <div className="space-y-2">
            {subAdmins.map((row) => (
              <div key={row.email} className="rounded-xl border border-slate-800 bg-slate-900/50 p-3">
                <p className="font-semibold text-white">{row.email} · {row.status}</p>
                <p className="text-xs text-slate-500">{(row.permissions || []).join(', ') || 'no permissions'}</p>
              </div>
            ))}
            {subAdmins.length === 0 && <p className="text-sm text-slate-500">No sub-admins yet.</p>}
          </div>
        </div>
      )}
    </section>
  );
}

const COMMON_SERVICE_IDS = new Set([
  'nocode_website',
  'social_bot_base',
  'social_capi',
  'site_capi',
  'extra_capi_events_100k',
  'notifications',
  'extra_notify_credits_1k',
  'verified_reviews',
  'extra_ai_credits_3k',
  'site_payment',
  'web_ai_agent_widget',
  'cname_edge_cache',
  'ai_ad_guard',
  'order_mode_payment_link',
]);
const ECOMMERCE_SERVICE_IDS = new Set(['courier', 'extra_courier_credits_500', 'order_mode_full_cod']);
const EDTECH_SERVICE_IDS = new Set([
  'digital_social_base',
  'edtech_r2_storage_10gb',
  'edtech_r2_storage_50gb',
  'edtech_r2_storage_100gb',
  'edtech_mcq_extra_exam',
  'edtech_omr_page',
  'edtech_cq_page',
  'course_chat',
]);

function resolvePricingCategory(service) {
  const id = String(service?.id || '').toLowerCase();
  if (COMMON_SERVICE_IDS.has(id)) return 'common';
  if (ECOMMERCE_SERVICE_IDS.has(id)) return 'ecommerce';
  if (EDTECH_SERVICE_IDS.has(id)) return 'edtech';
  const cat = String(service?.category || '').toLowerCase();
  if (cat === 'common') return 'common';
  if (cat === 'edtech' || id.startsWith('edtech_')) return 'edtech';
  return 'ecommerce';
}

function buildPricingCategoryGroups(services = []) {
  const canonical = (Array.isArray(services) ? services : []).filter((s) => s && !String(s.id || '').includes('-'));
  const groups = { common: [], ecommerce: [], edtech: [] };
  for (const svc of canonical) {
    groups[resolvePricingCategory(svc)].push(svc);
  }
  return [
    { key: 'common', title: 'Common (Both E-commerce & EdTech)', items: groups.common },
    { key: 'ecommerce', title: 'E-commerce', items: groups.ecommerce },
    { key: 'edtech', title: 'EdTech', items: groups.edtech },
  ];
}

function PayMethodEditor({ method, disabled, busy, onSave }) {
  const [address, setAddress] = useState(method.address || '');
  const [accountId, setAccountId] = useState(method.account_id || '');
  const [enabled, setEnabled] = useState(method.enabled !== false);
  const supportsAddress = method.method === 'rizon' || method.method === 'redotpay';
  const addressLabel = method.method === 'rizon' ? 'Rizon Address / Wallet / Pay ID' : 'Address / ID';

  useEffect(() => {
    setAddress(method.address || '');
    setAccountId(method.account_id || '');
    setEnabled(method.enabled !== false);
  }, [method.address, method.account_id, method.enabled]);

  return (
    <div className="mt-3 flex flex-wrap items-end gap-2">
      <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-200">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => setEnabled(event.target.checked)}
          className="accent-cyan-500"
        />
        {enabled ? 'ON' : 'OFF'}
      </label>
      {supportsAddress && (
        <>
          <label className="text-xs text-slate-400">{addressLabel}
            <input
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              placeholder={method.method === 'rizon' ? 'Enter Rizon wallet / Pay ID' : 'Enter wallet address / ID'}
              className="mt-1 block w-64 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </label>
          <label className="text-xs text-slate-400">Account ID
            <input
              value={accountId}
              onChange={(event) => setAccountId(event.target.value)}
              placeholder="Optional account ID"
              className="mt-1 block w-48 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </label>
        </>
      )}
      <button
        type="button"
        onClick={() => onSave(method, supportsAddress ? { address, account_id: accountId, enabled } : { enabled })}
        disabled={disabled || busy}
        className="rounded-lg bg-cyan-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-40"
      >
        {busy ? 'Saving…' : 'Save method'}
      </button>
    </div>
  );
}
