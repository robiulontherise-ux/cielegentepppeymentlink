import React, { useEffect, useMemo, useState } from 'react';
import {
  Megaphone, Save, RefreshCw, Play, Pause, FlaskConical, BookOpen, X,
  AlertTriangle, TrendingUp, ShieldCheck, Trash2,
} from 'lucide-react';
import { showToast } from './siteBridge';
import {
  brandOptionKey,
  brandOptionLabel,
  brandOptionValue,
  isBrandFailed,
  isBrandProcessing,
  pickReadyBrandId,
} from '../../lib/brandSelection';
import type { SharedDashboardPageContext } from './types';

interface MetaAdsControlProps {
  user: any;
  brands?: any[];
  selectedBrandId?: string;
  setSelectedBrandId?: (id: string) => void;
  sharedContext?: SharedDashboardPageContext;
}

const CSRF = { 'x-requested-with': 'sa-section' };
const DATE_PRESETS = [
  { id: 'today', label: 'Today' },
  { id: 'last_7d', label: 'Last 7 days' },
  { id: 'last_30d', label: 'Last 30 days' },
];

const GUIDE_STEPS = [
  'business.facebook.com → Business Settings → Users → System Users → Add।',
  'System User-কে Ad Account (act_...) ও Page-এ access দিন।',
  'Generate Token → ads_read + ads_management scope বেছে নিন।',
  'Ad Account ID কপি করুন (act_ দিয়ে শুরু)।',
  'এখানে Ad Account ID ও Token বসিয়ে Save করুন, তারপর Insights Sync চাপুন।',
];

function money(value: any) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return '—';
  return numeric.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

export default function MetaAdsControl({
  user,
  brands = [],
  selectedBrandId: sharedBrandId = '',
  setSelectedBrandId: setSharedBrandId,
  sharedContext,
}: MetaAdsControlProps) {
  const [localBrandId, setLocalBrandId] = useState('');
  const isSharedLocked = Boolean(sharedContext?.brandId);
  const hasSharedBrandSetter = typeof setSharedBrandId === 'function';
  const selectedBrandId = isSharedLocked
    ? String(sharedContext!.brandId)
    : (hasSharedBrandSetter ? String(sharedBrandId || '') : localBrandId);
  const setSelectedBrandId = (next: string | ((prev: string) => string)) => {
    if (isSharedLocked) return;
    const resolved = typeof next === 'function' ? next(selectedBrandId) : next;
    const value = resolved ? String(resolved) : '';
    setLocalBrandId(value);
    if (hasSharedBrandSetter) setSharedBrandId!(value);
  };
  const [state, setState] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [guide, setGuide] = useState(false);
  const [preset, setPreset] = useState('today');
  const [dryRun, setDryRun] = useState<any>(null);
  const [form, setForm] = useState({
    ad_account_id: '',
    access_token: '',
    enabled: false,
    auto_rules: false,
    telegram_alert_enabled: false,
    cooldown_minutes: 60,
    max_spend_without_order: 0,
    max_cpa: 0,
    daily_spend_cap: 0,
    auto_resume_next_day: false,
  });

  const brandId = sharedContext?.brandId || selectedBrandId;
  const canEdit = !sharedContext || (sharedContext.actions || []).includes('edit');
  const config = state?.config || {};
  const insights = state?.insights || null;
  const log = Array.isArray(state?.log) ? state.log : [];

  useEffect(() => {
    if (isSharedLocked) {
      setLocalBrandId(String(sharedContext!.brandId));
      return;
    }
    const nextBrandId = pickReadyBrandId(brands, selectedBrandId);
    if (nextBrandId !== selectedBrandId) setSelectedBrandId(nextBrandId);
  }, [brands, isSharedLocked, sharedContext?.brandId, selectedBrandId]);

  function applyConfig(next: any) {
    setState(next);
    const current = next?.config || {};
    setForm((prev) => ({
      ...prev,
      ad_account_id: current.ad_account_id || '',
      access_token: '',
      enabled: current.enabled === true,
      auto_rules: current.auto_rules === true,
      telegram_alert_enabled: current.telegram_alert_enabled === true,
      cooldown_minutes: current.cooldown_minutes || 60,
      max_spend_without_order: current.max_spend_without_order || 0,
      max_cpa: current.max_cpa || 0,
      daily_spend_cap: current.daily_spend_cap || 0,
      auto_resume_next_day: current.auto_resume_next_day === true,
    }));
  }

  async function load() {
    if (!brandId) return;
    setLoading(true);
    try {
      const response = await fetch(`/api/site/read/meta-ads?brand_id=${encodeURIComponent(brandId)}`, {
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data?.ok === false) throw new Error(data?.message || 'Meta Ads কনফিগ লোড করা যায়নি।');
      applyConfig(data);
    } catch (error: any) {
      showToast(error?.message || 'Meta Ads কনফিগ লোড করা যায়নি।', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [brandId]);

  async function post(path: string, body: any = {}) {
    const response = await fetch(`/api/site/write${path}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', ...CSRF },
      body: JSON.stringify({ brand_id: brandId, ...body }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.ok === false) throw new Error(data?.message || data?.error || 'Request failed.');
    return data;
  }

  async function saveConfig() {
    if (!canEdit) {
      showToast('এই পেজটি শুধু দেখার জন্য।', 'error');
      return;
    }
    setBusy('save');
    try {
      const data = await post('/meta-ads/config', form);
      applyConfig({ ...state, config: data.config });
      showToast('Meta Ads সেটিংস সেভ হয়েছে।', 'success');
    } catch (error: any) {
      showToast(error?.message || 'সেভ করা যায়নি।', 'error');
    } finally {
      setBusy('');
    }
  }

  async function syncInsights() {
    setBusy('insights');
    try {
      const data = await post('/meta-ads/insights', { date_preset: preset });
      setState((current: any) => ({ ...current, insights: data.insights, log: data.log || current?.log || [] }));
      showToast('Insights আপডেট হয়েছে।', 'success');
    } catch (error: any) {
      showToast(error?.message || 'Insights আনা যায়নি।', 'error');
    } finally {
      setBusy('');
    }
  }

  async function toggleObject(item: any, action: 'pause' | 'resume') {
    setBusy(`${action}:${item.id}`);
    try {
      const data = await post(`/meta-ads/${action}`, {
        object_id: item.id,
        object_type: item.object_type,
        name: item.name,
      });
      setState((current: any) => ({ ...current, log: data.log || current?.log || [] }));
      showToast(`${item.name || item.id} ${action === 'pause' ? 'paused' : 'resumed'}।`, 'success');
    } catch (error: any) {
      showToast(error?.message || 'Action ব্যর্থ হয়েছে।', 'error');
    } finally {
      setBusy('');
    }
  }

  async function runDryRun() {
    setBusy('dry');
    try {
      const data = await post('/meta-ads/dry-run', { date_preset: preset });
      setDryRun(data);
      setState((current: any) => ({ ...current, insights: data.insights || current?.insights, config: data.config || current?.config }));
      showToast('Dry run সম্পন্ন — কোনো লাইভ অ্যাড পরিবর্তন হয়নি।', 'success');
    } catch (error: any) {
      showToast(error?.message || 'Dry run ব্যর্থ হয়েছে।', 'error');
    } finally {
      setBusy('');
    }
  }

  async function disconnect() {
    setBusy('disconnect');
    try {
      const data = await post('/meta-ads/disconnect', {});
      applyConfig({ ...state, config: data.config, insights: null, log: [] });
      showToast('Meta Ads কনফিগ মুছে ফেলা হয়েছে।', 'success');
    } catch (error: any) {
      showToast(error?.message || 'ডিসকানেক্ট করা যায়নি।', 'error');
    } finally {
      setBusy('');
    }
  }

  const objects = useMemo(() => {
    const campaigns = (insights?.campaigns || []).map((item: any) => ({ ...item, object_type: 'campaign' }));
    const adsets = (insights?.adsets || []).map((item: any) => ({ ...item, object_type: 'adset' }));
    return [...campaigns, ...adsets];
  }, [insights]);


  return (
    <div className="max-w-5xl space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-white flex items-center gap-2">
            <Megaphone className="w-6 h-6 text-emerald-400" /> Meta Ads Control
          </h2>
          <p className="text-slate-400 text-sm mt-1">
            নিজের Meta Ad Account-এর খরচ, CPA, ROAS দেখুন এবং Campaign/Ad Set Pause-Resume করুন। শুধুমাত্র Meta — TikTok/Google Ads নেই।
          </p>
        </div>
        <div className="flex items-center gap-2">
          {brands.length > 1 && (
            <select
              value={selectedBrandId}
              onChange={(e) => setSelectedBrandId(e.target.value)}
              className="bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white focus:outline-none"
            >
              {brands.map((b: any, idx: number) => (
                <option
                  key={brandOptionKey(b, idx)}
                  value={brandOptionValue(b)}
                  disabled={isBrandProcessing(b) || isBrandFailed(b) || !b?.id}
                  className="bg-slate-900 text-white"
                >
                  {brandOptionLabel(b)}
                </option>
              ))}
            </select>
          )}
          <button type="button" onClick={() => setGuide(true)} className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-300 text-xs font-semibold hover:text-white flex items-center gap-2">
            <BookOpen className="w-3.5 h-3.5" /> Guide
          </button>
        </div>
      </div>

      <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 space-y-4">
        <h3 className="text-base font-bold text-white flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-emerald-400" /> Ad Account (BYOK)
          {loading && <span className="text-[11px] text-slate-500">লোড হচ্ছে…</span>}
        </h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">Ad Account ID</label>
            <input
              type="text"
              value={form.ad_account_id}
              onChange={(e) => setForm((current) => ({ ...current, ad_account_id: e.target.value }))}
              placeholder="act_1234567890"
              className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm focus:outline-none font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5">System User Access Token</label>
            <input
              type="password"
              value={form.access_token}
              onChange={(e) => setForm((current) => ({ ...current, access_token: e.target.value }))}
              placeholder={config.has_access_token ? `••••${config.access_token_last4 || ''}` : 'EAAG...'}
              className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm focus:outline-none font-mono"
            />
            <p className="text-[11px] text-slate-500 mt-1">ads_read + ads_management scope। খালি রাখলে আগের টোকেন অপরিবর্তিত থাকবে।</p>
          </div>
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          <label className="flex items-center justify-between p-3 bg-slate-950 border border-slate-800/80 rounded-xl cursor-pointer">
            <span className="text-xs text-slate-300">Meta Ads Control চালু</span>
            <input type="checkbox" checked={form.enabled} onChange={(e) => setForm((current) => ({ ...current, enabled: e.target.checked }))} className="w-4 h-4 accent-emerald-500" />
          </label>
          <label className="flex items-center justify-between p-3 bg-slate-950 border border-slate-800/80 rounded-xl cursor-pointer">
            <span className="text-xs text-slate-300">Telegram Alert (auto action)</span>
            <input type="checkbox" checked={form.telegram_alert_enabled} onChange={(e) => setForm((current) => ({ ...current, telegram_alert_enabled: e.target.checked }))} className="w-4 h-4 accent-emerald-500" />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={saveConfig} disabled={busy === 'save' || !canEdit} className="px-5 py-2.5 bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-bold rounded-xl text-sm flex items-center gap-2 disabled:opacity-50">
            {busy === 'save' ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Save
          </button>
          <button type="button" onClick={disconnect} disabled={busy === 'disconnect' || !canEdit} className="px-4 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-300 text-xs font-semibold hover:border-rose-500/40 hover:text-rose-300 flex items-center gap-2 disabled:opacity-50">
            <Trash2 className="w-3.5 h-3.5" /> Disconnect
          </button>
          <span className="text-[11px] text-slate-500">টোকেন কখনো ব্রাউজারে ফেরত দেওয়া হয় না।</span>
        </div>
      </div>


      <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 space-y-4">
        <h3 className="text-base font-bold text-white flex items-center gap-2">
          <TrendingUp className="w-4 h-4 text-emerald-400" /> Insights, CPA & ROAS
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          {DATE_PRESETS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setPreset(item.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${preset === item.id ? 'bg-emerald-500 text-slate-950 border-emerald-500' : 'bg-slate-950 text-slate-300 border-slate-800 hover:border-slate-700'}`}
            >
              {item.label}
            </button>
          ))}
          <button type="button" onClick={syncInsights} disabled={busy === 'insights'} className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-2 disabled:opacity-50">
            <RefreshCw className={`w-3.5 h-3.5 ${busy === 'insights' ? 'animate-spin' : ''}`} /> Sync
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
          {[
            { label: 'Spend', value: money(insights?.spend) },
            { label: 'Impressions', value: money(insights?.impressions) },
            { label: 'Clicks', value: money(insights?.clicks) },
            { label: 'CTR', value: insights?.ctr === undefined ? '—' : `${money(insights?.ctr)}%` },
            { label: 'CPC', value: money(insights?.cpc) },
            { label: 'CPM', value: money(insights?.cpm) },
            { label: 'Orders (local)', value: money(insights?.orders) },
            { label: 'Revenue (local)', value: money(insights?.revenue) },
            { label: 'CPA', value: insights?.cpa === null || insights?.cpa === undefined ? '—' : money(insights?.cpa) },
            { label: 'ROAS', value: insights?.roas === null || insights?.roas === undefined ? '—' : money(insights?.roas) },
          ].map((item) => (
            <div key={item.label} className="p-3 bg-slate-950 border border-slate-800/80 rounded-xl">
              <p className="text-[10px] uppercase tracking-wide text-slate-500">{item.label}</p>
              <p className="text-sm font-bold text-white font-mono mt-0.5">{item.value}</p>
            </div>
          ))}
        </div>
        {insights?.fetched_at && <p className="text-[11px] text-slate-500">Snapshot: {insights.fetched_at} · {insights.date_preset}</p>}

        <div className="space-y-2">
          {objects.length === 0 && <p className="text-xs text-slate-500">Sync চাপলে Campaign/Ad Set লিস্ট দেখা যাবে।</p>}
          {objects.map((item: any) => (
            <div key={`${item.object_type}:${item.id}`} className="flex items-center justify-between gap-3 p-3 bg-slate-950 border border-slate-800/80 rounded-xl">
              <div className="min-w-0">
                <p className="text-xs font-semibold text-white truncate">{item.name || item.id}</p>
                <p className="text-[10px] text-slate-500 font-mono">{item.object_type} · {item.id} · {item.status || '—'}</p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button type="button" onClick={() => toggleObject(item, 'pause')} disabled={!canEdit || busy === `pause:${item.id}`} className="px-2.5 py-1.5 rounded-lg bg-rose-500/10 text-rose-300 border border-rose-500/30 text-[11px] font-semibold flex items-center gap-1 disabled:opacity-40">
                  <Pause className="w-3 h-3" /> Pause
                </button>
                <button type="button" onClick={() => toggleObject(item, 'resume')} disabled={!canEdit || busy === `resume:${item.id}`} className="px-2.5 py-1.5 rounded-lg bg-emerald-500/10 text-emerald-300 border border-emerald-500/30 text-[11px] font-semibold flex items-center gap-1 disabled:opacity-40">
                  <Play className="w-3 h-3" /> Resume
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>


      <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 space-y-4">
        <h3 className="text-base font-bold text-white flex items-center gap-2">
          <FlaskConical className="w-4 h-4 text-emerald-400" /> Auto Rules (default OFF)
        </h3>
        <div className="p-3 rounded-xl border border-amber-500/30 bg-amber-500/10 text-[11px] text-amber-200 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>Auto rule চালু করলে learning phase ও COD ডেলিভারি বিলম্বের কারণে ভুল সিদ্ধান্ত হতে পারে। তাই ডিফল্ট বন্ধ — নিজে দেখে-শুনে চালু করুন।</span>
        </div>
        <label className="flex items-center justify-between p-3 bg-slate-950 border border-slate-800/80 rounded-xl cursor-pointer">
          <span className="text-xs text-slate-300">Auto Pause/Resume Rules চালু</span>
          <input type="checkbox" checked={form.auto_rules} onChange={(e) => setForm((current) => ({ ...current, auto_rules: e.target.checked }))} className="w-4 h-4 accent-emerald-500" />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="block text-[11px] font-semibold text-slate-400 mb-1">Max spend without order</label>
            <input type="number" min={0} value={form.max_spend_without_order} onChange={(e) => setForm((current) => ({ ...current, max_spend_without_order: Number(e.target.value) }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white font-mono focus:outline-none" />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-400 mb-1">Max CPA</label>
            <input type="number" min={0} value={form.max_cpa} onChange={(e) => setForm((current) => ({ ...current, max_cpa: Number(e.target.value) }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white font-mono focus:outline-none" />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-400 mb-1">Daily spend cap</label>
            <input type="number" min={0} value={form.daily_spend_cap} onChange={(e) => setForm((current) => ({ ...current, daily_spend_cap: Number(e.target.value) }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white font-mono focus:outline-none" />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-slate-400 mb-1">Cooldown minutes (min 60)</label>
            <input type="number" min={60} value={form.cooldown_minutes} onChange={(e) => setForm((current) => ({ ...current, cooldown_minutes: Number(e.target.value) }))} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-sm text-white font-mono focus:outline-none" />
          </div>
        </div>
        <label className="flex items-center justify-between p-3 bg-slate-950 border border-slate-800/80 rounded-xl cursor-pointer">
          <span className="text-xs text-slate-300">পরের দিন নিজে থেকেই Resume (auto_resume_next_day)</span>
          <input type="checkbox" checked={form.auto_resume_next_day} onChange={(e) => setForm((current) => ({ ...current, auto_resume_next_day: e.target.checked }))} className="w-4 h-4 accent-emerald-500" />
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={saveConfig} disabled={busy === 'save' || !canEdit} className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-slate-950 text-xs font-bold disabled:opacity-50">
            Save Rules
          </button>
          <button type="button" onClick={runDryRun} disabled={busy === 'dry'} className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-2 disabled:opacity-50">
            <FlaskConical className={`w-3.5 h-3.5 ${busy === 'dry' ? 'animate-pulse' : ''}`} /> Dry Run / Test Rules
          </button>
        </div>
        {dryRun && (
          <div className="p-3 bg-slate-950 border border-slate-800/80 rounded-xl text-xs space-y-2">
            <p className="text-slate-300 font-semibold">Dry run — লাইভ অ্যাড পরিবর্তন হয়নি</p>
            {dryRun.cooldown && <p className="text-amber-300">Cooldown চলছে — এই মুহূর্তে কিছু হবে না।</p>}
            {dryRun.would_toggle?.length ? (
              <ul className="space-y-1">
                {dryRun.would_toggle.map((item: any) => (
                  <li key={`${item.object_type}:${item.object_id}`} className="text-slate-400 font-mono">
                    {item.action.toUpperCase()} · {item.object_type} · {item.name || item.object_id} · {item.reason}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-slate-500">এই মুহূর্তে কোনো Campaign/Ad Set পরিবর্তন হবে না।</p>
            )}
          </div>
        )}
      </div>


      <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 space-y-3">
        <h3 className="text-base font-bold text-white">Recent Actions (max 50)</h3>
        {log.length === 0 && <p className="text-xs text-slate-500">এখনো কোনো action নেই।</p>}
        <ul className="space-y-1.5">
          {log.slice(0, 12).map((entry: any, index: number) => (
            <li key={`${entry.object_id}-${index}`} className="text-[11px] text-slate-400 font-mono">
              {entry.at} · {String(entry.action || '').toUpperCase()} · {entry.object_type} {entry.object_id}
              {entry.name ? ` (${entry.name})` : ''} · {entry.result}{entry.reason ? ` · ${entry.reason}` : ''}
            </li>
          ))}
        </ul>
      </div>

      {guide && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4" role="dialog" aria-modal="true">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-lg font-bold text-white flex items-center gap-2">
                <BookOpen className="w-5 h-5 text-emerald-400" /> Meta Ads Guide
              </h3>
              <button type="button" onClick={() => setGuide(false)} className="p-1 rounded-lg text-slate-400 hover:text-white" aria-label="Close guide">
                <X className="w-4 h-4" />
              </button>
            </div>
            <ol className="space-y-2 text-sm text-slate-300 list-decimal pl-5">
              {GUIDE_STEPS.map((step, index) => <li key={index}>{step}</li>)}
            </ol>
            <p className="text-[11px] text-emerald-200 bg-emerald-500/10 border border-emerald-500/30 rounded-lg p-3">
              Trade License বা App Review লাগে না — System User Token-ই যথেষ্ট।
            </p>
            <button type="button" onClick={() => setGuide(false)} className="w-full px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-slate-950 text-sm font-bold">
              বুঝেছি
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

