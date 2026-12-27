import { useCallback, useEffect, useState } from 'react';
import { Loader2, QrCode, RefreshCw, ShieldCheck, Upload } from 'lucide-react';
import { showToast } from './uiBridge';
import CategoryFeaturesPanel from './CategoryFeaturesPanel';
import {
  fetchAccessMe,
  fetchInfluencers,
  fetchMfsProviders,
  fetchPayMethodConfig,
  fetchPlatformPricing,
  fetchSmsRules,
  fetchSubAdmins,
  updateCouponQuota,
  updateMfsProviders,
  updatePayMethodConfig,
  updateServicePrice,
  updateServiceVisibility,
  updateSmsRules,
  uploadPayMethodQr,
  upsertInfluencer,
  upsertSubAdmin,
} from './accessClient';

const TABS = [
  ['pricing', 'PDF Pricing'],
  ['payments', 'QR + Address'],
  ['mfs', 'MFS Providers (ON/OFF + Limits)'],
  ['sms', 'SMS Rules (Country-wise)'],
  ['categories', 'Customer Portal Features'],
  ['influencers', 'Influencers'],
  ['subadmins', 'Sub-Admins'],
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

  const permissions = me?.permissions || [];
  const isSuper = me?.role?.role === 'super_admin';
  const can = (key) => isSuper || permissions.includes(key);

  const loadMe = useCallback(async () => {
    const result = await fetchAccessMe();
    if (result.ok) setMe(result.data);
    else setMe(null);
  }, []);

  const loadPricing = useCallback(async () => {
    const result = await fetchPlatformPricing();
    if (!result.ok) return;
    setPricing(result.data.pricing || null);
    const next = {};
    for (const service of result.data.pricing?.services || []) next[service.id] = service.price;
    setPrices(next);
  }, []);

  const loadPayMethods = useCallback(async () => {
    const result = await fetchPayMethodConfig();
    if (!result.ok) return;
    setPayMethods(Array.isArray(result.data.public) ? result.data.public : []);
    setPlatformBillingBrand(String(result.data.platform_billing_brand_id || ''));
  }, []);

  const loadInfluencers = useCallback(async () => {
    const result = await fetchInfluencers();
    if (!result.ok) return;
    setInfluencers(Array.isArray(result.data.influencers) ? result.data.influencers : []);
  }, []);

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
    if (can('subadmins.manage')) void loadSubAdmins();
  }, [me, loadPricing, loadPayMethods, loadMfsProviders, loadSmsRules, loadInfluencers, loadSubAdmins]);

  async function savePrice(service) {
    setBusy(`price-${service.id}`);
    const result = await updateServicePrice(service.id, Number(prices[service.id]));
    setBusy('');
    if (!result.ok) {
      showToast(result.data.message || 'Could not save the price.', 'error');
      return;
    }
    setPricing(result.data.pricing);
    showToast('Price saved to platform:pricing with a new signature.', 'success');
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

  async function savePayMethod(method, patch) {
    setBusy(`pay-${method.method}`);
    const result = await updatePayMethodConfig({ method: method.method, ...patch });
    setBusy('');
    if (!result.ok) {
      showToast(result.data.message || 'Could not save the payment method.', 'error');
      return;
    }
    setPayMethods(Array.isArray(result.data.public) ? result.data.public : []);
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
    showToast('Real QR image uploaded to R2.', 'success');
  }

  async function addInfluencer() {
    setBusy('influencer-add');
    const payload = {
      email: influencerForm.email,
      code: influencerForm.code,
      discount_pct: Number(influencerForm.discount_pct) || 10,
      commission_pct: Number(influencerForm.commission_pct) || 40,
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
        {TABS.map(([key, label]) => (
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
          <p className="text-sm text-slate-400">
            PDF prices (BDT / month). Saving recomputes the HMAC `pricing_signature`. “Show OFF” hides a service from the
            client catalogue and blocks checkout.
          </p>
          <div className="mt-3 space-y-2">
            {(pricing?.services || []).map((service) => (
              <div key={service.id} className="grid gap-2 rounded-xl border border-slate-800 bg-slate-900/50 p-3 sm:grid-cols-[1fr_auto_auto_auto] sm:items-center">
                <div>
                  <p className="font-semibold text-white">{service.name}</p>
                  <p className="text-xs text-slate-500">{service.id} · {service.category} · {service.visible === false ? 'hidden' : 'visible'}</p>
                </div>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={prices[service.id] ?? service.price}
                  onChange={(event) => setPrices((current) => ({ ...current, [service.id]: event.target.value }))}
                  disabled={!can('pricing.edit')}
                  className="w-28 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white disabled:opacity-50"
                />
                <button
                  type="button"
                  onClick={() => void savePrice(service)}
                  disabled={!can('pricing.edit') || busy === `price-${service.id}`}
                  className="rounded-lg bg-cyan-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-40"
                >
                  {busy === `price-${service.id}` ? 'Saving…' : 'Save price'}
                </button>
                <button
                  type="button"
                  onClick={() => void toggleVisibility(service)}
                  disabled={!can('pricing.visibility') || busy === `visible-${service.id}`}
                  className="rounded-lg border border-slate-600 px-3 py-2 text-xs font-semibold text-slate-200 disabled:opacity-40"
                >
                  {service.visible === false ? 'Show ON' : 'Show OFF'}
                </button>
              </div>
            ))}
          </div>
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
          {payMethods.map((method) => (
            <div key={method.method} className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-semibold text-white">{method.label} <span className="text-xs text-slate-500">({method.method})</span></p>
                  <p className="text-xs text-slate-500">{method.copy_address ? 'QR + Download + Copy Address + Copy Amount' : 'QR + Download only'}</p>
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
            this rule into Neon. The webhook must be the live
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
            {influencers.map((influencer) => (
              <div key={influencer.id || influencer.code} className="rounded-xl border border-slate-800 bg-slate-900/50 p-3">
                <p className="font-semibold text-white">{influencer.influencer_email || '—'} · <span className="font-mono">{influencer.code}</span></p>
                <p className="text-xs text-slate-500">
                  {influencer.discount_pct}% off · {influencer.commission_pct}% commission · used {influencer.used_count}
                  {influencer.max_uses === null ? ' / blocked' : ` / ${influencer.max_uses}`} · {influencer.status} · earned BDT {Number(influencer.commission_earned || 0).toFixed(2)}
                </p>
              </div>
            ))}
            {influencers.length === 0 && <p className="text-sm text-slate-500">No influencer coupons yet.</p>}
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

function PayMethodEditor({ method, disabled, busy, onSave }) {
  const [address, setAddress] = useState(method.address || '');
  const [accountId, setAccountId] = useState(method.account_id || '');
  const [enabled, setEnabled] = useState(method.enabled !== false);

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
      {method.copy_address && (
        <>
          <label className="text-xs text-slate-400">Address / ID
            <input
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              className="mt-1 block w-64 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </label>
          <label className="text-xs text-slate-400">Account ID
            <input
              value={accountId}
              onChange={(event) => setAccountId(event.target.value)}
              className="mt-1 block w-48 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </label>
        </>
      )}
      <button
        type="button"
        onClick={() => onSave(method, { address, account_id: accountId, enabled })}
        disabled={disabled || busy}
        className="rounded-lg bg-cyan-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-40"
      >
        {busy ? 'Saving…' : 'Save method'}
      </button>
    </div>
  );
}
