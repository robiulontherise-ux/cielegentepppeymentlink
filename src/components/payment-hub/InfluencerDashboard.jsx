import { useCallback, useEffect, useState } from 'react';
import { BadgePercent, Loader2, RefreshCw, Save } from 'lucide-react';
import { showToast } from './uiBridge';
import { fetchInfluencerDashboard, updateInfluencerCoupon } from './accessClient';

function money(currency, value) {
  const numeric = Number(value) || 0;
  return `${currency || 'BDT'} ${numeric.toFixed(2).replace(/\.00$/, '')}`;
}

export default function InfluencerDashboard() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [data, setData] = useState(null);
  const [codes, setCodes] = useState({});
  const [savingId, setSavingId] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    const result = await fetchInfluencerDashboard();
    setLoading(false);
    if (!result.ok) {
      setError(result.data.message || 'This account is not an active influencer.');
      setData(null);
      return;
    }
    setError('');
    setData(result.data);
    const next = {};
    for (const coupon of result.data.coupons || []) next[coupon.id] = coupon.code || '';
    setCodes(next);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveCode(coupon) {
    setSavingId(coupon.id);
    const result = await updateInfluencerCoupon(String(codes[coupon.id] || '').toUpperCase());
    setSavingId('');
    if (!result.ok) {
      showToast(result.data.message || result.data.error || 'Could not save the coupon code.', 'error');
      return;
    }
    showToast('Coupon code updated.', 'success');
    await load();
  }

  if (loading) {
    return (
      <section className="mt-6 flex items-center gap-2 rounded-2xl border border-slate-800 bg-slate-950/60 p-6 text-sm text-slate-400">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading influencer dashboard…
      </section>
    );
  }

  if (error || !data) {
    return (
      <section className="mt-6 rounded-2xl border border-amber-500/20 bg-amber-500/5 p-6 text-sm text-amber-100">
        {error || 'This account has no influencer access.'}
      </section>
    );
  }

  const stats = data.stats || {};
  const currency = data.coupons?.[0]?.currency || 'BDT';

  return (
    <section className="mt-6 rounded-2xl border border-violet-500/20 bg-slate-950/60 p-5 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="rounded-xl bg-violet-500/10 p-2.5 text-violet-200"><BadgePercent className="h-5 w-5" /></span>
          <div>
            <h2 className="text-lg font-bold text-white">Influencer Dashboard</h2>
            <p className="text-sm text-slate-400">10% buyer discount · 40% commission · quota is set only by an admin.</p>
          </div>
        </div>
        <button type="button" onClick={() => void load()} className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-300">
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </header>

      <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
          <p className="text-xs uppercase tracking-wide text-slate-500">Buyers</p>
          <p className="mt-1 text-2xl font-bold text-white">{Number(stats.buyers) || 0}</p>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
          <p className="text-xs uppercase tracking-wide text-slate-500">Gross / Net sales</p>
          <p className="mt-1 text-lg font-bold text-white">{money(currency, stats.gross_sales)}</p>
          <p className="text-sm text-slate-400">Net {money(currency, stats.net_sales)}</p>
        </div>
        <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-4">
          <p className="text-xs uppercase tracking-wide text-emerald-200/70">Commission earned (40%)</p>
          <p className="mt-1 text-2xl font-bold text-emerald-200">{money(currency, stats.commission_earned)}</p>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
          <p className="text-xs uppercase tracking-wide text-slate-500">Coupon uses</p>
          <p className="mt-1 text-2xl font-bold text-white">{Number(stats.used_count) || 0}</p>
          <p className="text-sm text-slate-400">{Number(stats.remaining_uses) || 0} remaining</p>
        </div>
      </div>

      <div className="mt-5 space-y-3">
        {(data.coupons || []).map((coupon) => (
          <article key={coupon.id} className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex-1 text-sm text-slate-300">Coupon code
                <input
                  value={codes[coupon.id] || ''}
                  onChange={(event) => setCodes((current) => ({ ...current, [coupon.id]: event.target.value.toUpperCase() }))}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 font-mono text-white"
                />
              </label>
              <button
                type="button"
                onClick={() => void saveCode(coupon)}
                disabled={savingId === coupon.id}
                className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-violet-500 disabled:opacity-50"
              >
                {savingId === coupon.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save code
              </button>
            </div>
            <div className="mt-3 grid gap-2 text-sm text-slate-400 sm:grid-cols-4">
              <p>Discount: <span className="text-white">{coupon.discount_pct}%</span> (admin only)</p>
              <p>Commission: <span className="text-white">{coupon.commission_pct}%</span> (admin only)</p>
              <p>Quota: <span className="text-white">{coupon.max_uses === null ? 'blocked' : coupon.max_uses}</span> (admin only)</p>
              <p>Used: <span className="text-white">{coupon.used_count} / {coupon.max_uses === null ? '∞' : coupon.max_uses}</span> · {coupon.status}</p>
            </div>
          </article>
        ))}
        {(data.coupons || []).length === 0 && (
          <p className="rounded-lg border border-slate-800 bg-slate-900/40 p-4 text-sm text-slate-400">
            No coupon is assigned to this email yet. Ask an admin to add you with a coupon code and quota.
          </p>
        )}
      </div>
    </section>
  );
}
