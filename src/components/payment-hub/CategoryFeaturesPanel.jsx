import { useEffect, useState } from 'react';
import { RefreshCw, Save, ShieldCheck } from 'lucide-react';
import { showToast } from './uiBridge';
import { CATEGORY_FEATURE_CATALOG, loadCategoryFeatures, saveCategoryFeatures } from '../../lib/sectionApi';

// Admin Panel -> which buttons / modules the No-Code CUSTOMER PORTAL shows.
//
// Stored in KV `platform:category-features` (SOCIAL_AGENT_WEBSITE_SERVICE_KV) and read by
// `customer-read-worker` on every bootstrap: a disabled feature is never rendered and is
// also hidden from the API response. No Neon, no Supabase.

const FEATURE_LABELS = {
  orders: 'My Orders',
  invoices: 'Invoices',
  order_moderator: 'Order Moderator view',
  cancel_order: 'Cancel Order button',
  courier_tracking: 'Courier Tracking',
  payment_link: 'Payment Link',
  support: 'Support',
  courses: 'My Courses',
  recorded_classes: 'Recorded Classes',
  live_classes: 'Live Classes',
  join_live_class: 'Join Live Class button',
  certificates: 'Certificates',
};

const CATEGORY_LABELS = {
  ecommerce: 'E-Commerce (products / COD)',
  digital: 'Digital / EdTech (courses)',
};

export default function CategoryFeaturesPanel() {
  const [features, setFeatures] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const data = await loadCategoryFeatures();
      setFeatures(data.features);
    } catch (error) {
      showToast(error?.message || 'Category features could not be loaded.', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  function toggle(category, key) {
    setFeatures((current) => ({
      ...(current || {}),
      [category]: { ...(current?.[category] || {}), [key]: !(current?.[category]?.[key] === true) },
    }));
  }

  async function save() {
    setSaving(true);
    try {
      const result = await saveCategoryFeatures(features || {});
      setFeatures(result.features || features);
      showToast('Customer portal category features saved to KV.', 'success');
    } catch (error) {
      showToast(error?.message || 'Category features could not be saved.', 'error');
    } finally {
      setSaving(false);
    }
  }

  if (loading && !features) {
    return (
      <div className="mt-5 flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-950/60 p-4 text-sm text-slate-400">
        <RefreshCw className="h-4 w-4 animate-spin" /> Loading category features…
      </div>
    );
  }

  return (
    <div className="mt-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-cyan-500/20 bg-cyan-500/5 p-4">
        <div className="flex items-start gap-3">
          <span className="rounded-lg bg-cyan-500/10 p-2 text-cyan-200"><ShieldCheck className="h-4 w-4" /></span>
          <div>
            <p className="text-sm font-semibold text-white">Customer Portal buttons (KV `platform:category-features`)</p>
            <p className="text-xs text-slate-400">
              Off = the button is hidden in the customer portal and removed from the API response.
              Stored in KV only — no Neon call.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-300"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Reload
          </button>
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-lg bg-cyan-600 px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
          >
            {saving ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Save
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {Object.entries(CATEGORY_FEATURE_CATALOG).map(([category, keys]) => (
          <div key={category} className="rounded-xl border border-slate-800 bg-slate-950/60 p-4">
            <h4 className="text-sm font-bold text-white">{CATEGORY_LABELS[category] || category}</h4>
            <div className="mt-3 space-y-2">
              {keys.map((key) => {
                const enabled = features?.[category]?.[key] === true;
                return (
                  <label key={key} className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 px-3 py-2">
                    <span className="text-xs font-medium text-slate-200">{FEATURE_LABELS[key] || key}</span>
                    <span className="flex items-center gap-2">
                      <span className={`text-[11px] font-bold ${enabled ? 'text-emerald-400' : 'text-slate-500'}`}>
                        {enabled ? 'ON' : 'OFF'}
                      </span>
                      <input
                        type="checkbox"
                        checked={enabled}
                        onChange={() => toggle(category, key)}
                        className="h-4 w-4 accent-cyan-500"
                      />
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
