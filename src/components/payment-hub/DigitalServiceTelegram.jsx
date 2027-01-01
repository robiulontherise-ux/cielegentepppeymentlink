import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, Calendar, CheckCircle2, ChevronDown, RefreshCw, Send, ShieldCheck, Sparkles } from 'lucide-react';
import { localDataClient as supabase, showToast } from './uiBridge';
import { payApi } from '../../lib/sectionApi';
import {
  brandOptionKey,
  brandOptionLabel,
  brandOptionValue,
  isBrandFailed,
  isBrandProcessing,
  pickReadyBrandId,
} from '../../lib/brandSelection';
import { useLanguage } from '../../context/LanguageContext.jsx';

// Digital Service (Payment Hub) now exposes ONLY Telegram:
//   - one-time joining ON/OFF
//   - Group ID
// Facebook group auto-approval and Google Drive Secure Vault were removed from this page.
//
// Storage: `/api/pay/read|write/digital-telegram` (KV, no Supabase/Neon).

export default function DigitalServiceTelegram({
  brands = [],
  user,
  sharedContext,
  selectedBrandId: sharedBrandId = '',
  setSelectedBrandId: setSharedBrandId,
}) {
  const { t, tGuide, guideDir } = useLanguage();
  const [localBrandId, setLocalBrandId] = useState('');
  const isSharedLocked = Boolean(sharedContext?.brandId);
  const hasSharedBrandSetter = typeof setSharedBrandId === 'function';
  const selectedBrandId = isSharedLocked
    ? String(sharedContext.brandId)
    : (hasSharedBrandSetter ? String(sharedBrandId || '') : localBrandId);
  const setSelectedBrandId = (next) => {
    if (isSharedLocked) return;
    const resolved = typeof next === 'function' ? next(selectedBrandId) : next;
    const value = resolved ? String(resolved) : '';
    setLocalBrandId(value);
    if (hasSharedBrandSetter) setSharedBrandId(value);
  };
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [telegramActive, setTelegramActive] = useState(false);
  const [telegramExpiresAt, setTelegramExpiresAt] = useState(null);
  const [telegramGroupId, setTelegramGroupId] = useState('');
  const isSharedReadOnly = Boolean(sharedContext && !sharedContext.actions?.includes('edit'));

  useEffect(() => {
    if (isSharedLocked) {
      setLocalBrandId(String(sharedContext.brandId));
      return;
    }
    const nextBrandId = pickReadyBrandId(brands, selectedBrandId);
    if (nextBrandId !== selectedBrandId) setSelectedBrandId(nextBrandId);
  }, [brands, selectedBrandId, isSharedLocked, sharedContext?.brandId]);

  useEffect(() => {
    if (selectedBrandId) void loadSettings();
  }, [selectedBrandId, sharedContext?.clientId, sharedContext?.brandId]);

  const currentBrand = useMemo(
    () => brands.find((brand) => brand.id === selectedBrandId) || brands[0] || null,
    [brands, selectedBrandId],
  );

  const formatCleanDate = (value) => {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  };

  async function verifySharedAccess(action) {
    if (!sharedContext) return;
    if (!['digital_service', '*'].includes(sharedContext.pageKey)) {
      throw new Error('This shared access grant is not valid for Digital Service.');
    }
    const { data: allowed, error } = await supabase.rpc('has_dashboard_page_access', {
      p_client_id: sharedContext.clientId,
      p_brand_id: sharedContext.brandId,
      p_page_key: 'digital_service',
      p_action: action,
    });
    if (error) throw error;
    if (allowed !== true) throw new Error(`Active shared ${action} access for Digital Service was not verified.`);
  }

  async function loadSettings() {
    if (!selectedBrandId) return;
    setLoading(true);
    try {
      await verifySharedAccess('view');
      const brandId = sharedContext?.brandId || selectedBrandId;
      const digital = await payApi.getDigitalTelegram(brandId);
      setTelegramActive(Boolean(digital.telegram_active));
      setTelegramExpiresAt(digital.telegram_expires_at || null);
      setTelegramGroupId(digital.telegram_group_id || '');
    } catch (error) {
      showToast(error?.message || 'Digital Service settings could not be loaded.', 'error');
    } finally {
      setLoading(false);
    }
  }

  async function saveTelegram(nextActive = telegramActive) {
    if (isSharedReadOnly) {
      showToast('This shared Digital Service page is view-only.', 'error');
      return;
    }
    if (!selectedBrandId) return;
    setSaving(true);
    try {
      await verifySharedAccess('edit');
      const brandId = sharedContext?.brandId || selectedBrandId;
      const digital = await payApi.saveDigitalTelegram(brandId, {
        telegram_active: nextActive,
        telegram_group_id: telegramGroupId || '',
      });
      setTelegramActive(Boolean(digital.telegram_active));
      setTelegramGroupId(digital.telegram_group_id || '');
      showToast(`Telegram one-time joining ${digital.telegram_active ? 'ON' : 'OFF'}.`, 'success');
    } catch (error) {
      setTelegramActive((value) => !value);
      showToast(error?.message || 'Digital Service settings could not be saved.', 'error');
    } finally {
      setSaving(false);
    }
  }

  const expiryLabel = formatCleanDate(telegramExpiresAt);


  return (
    <div className="max-w-5xl mx-auto space-y-8 animate-in fade-in duration-300">
      <div className="bg-slate-900/60 border border-slate-800 rounded-3xl p-6 sm:p-8 backdrop-blur-xl relative overflow-hidden">
        <div className="absolute top-0 right-0 w-96 h-96 bg-gradient-to-br from-indigo-500/10 via-purple-500/5 to-transparent rounded-full blur-3xl pointer-events-none" />
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6 relative z-10">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-indigo-500/10 border border-indigo-500/20 text-indigo-400 text-xs font-semibold">
              <Sparkles className="w-3.5 h-3.5" />
              <span>Digital Product Delivery Automation</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">Digital Service · Telegram</h1>
            <p dir={guideDir} className="text-xs sm:text-sm text-slate-400 max-w-2xl leading-relaxed">
              {t('telegram.inviteDesc', 'Send a single-use Telegram group invite link (Member Limit = 1) after payment succeeds. Save your Group ID and grant the bot admin + "Invite Users via Link" permission.')}
            </p>
          </div>
          <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-3 sm:p-4 min-w-[260px] space-y-2">
            <label className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-indigo-400" />
              Brand
            </label>
            <div className="relative">
              <select
                value={selectedBrandId}
                onChange={(event) => setSelectedBrandId(event.target.value)}
                className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3.5 py-2 text-xs font-semibold text-white focus:outline-none focus:border-indigo-500 cursor-pointer appearance-none pr-8"
              >
                {brands.map((brand, idx) => (
                  <option
                    key={brandOptionKey(brand, idx)}
                    value={brandOptionValue(brand)}
                    disabled={isBrandProcessing(brand) || isBrandFailed(brand) || !brand?.id}
                  >
                    {brandOptionLabel(brand)}
                  </option>
                ))}
              </select>
              <ChevronDown className="w-4 h-4 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>
          </div>
        </div>
      </div>

      <div className="bg-slate-900/60 border border-slate-800 rounded-3xl p-6 sm:p-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-800">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-2xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center text-blue-400 shrink-0">
              <Send className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-lg font-bold text-white">Telegram One-Time Link Automation</h3>
                {expiryLabel ? (
                  <span className="text-[11px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 px-2.5 py-0.5 rounded-full inline-flex items-center gap-1">
                    <Calendar className="w-3 h-3" /> Expire: {expiryLabel}
                  </span>
                ) : (
                  <span className="text-[11px] font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/30 px-2.5 py-0.5 rounded-full inline-flex items-center gap-1">
                    <AlertCircle className="w-3 h-3" /> Subscription inactive
                  </span>
                )}
              </div>
              <p dir={guideDir} className="text-xs text-slate-400 mt-1">
                {t('telegram.oneTimeNote', 'A single-use invite link (member limit = 1) is generated automatically on payment success.')}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3 self-end sm:self-auto">
            <span className={`text-xs font-bold ${telegramActive ? 'text-emerald-400' : 'text-slate-500'}`}>
              {telegramActive ? 'ACTIVE (ON)' : 'DISABLED (OFF)'}
            </span>
            <label className="relative inline-flex items-center cursor-pointer">
              <input
                type="checkbox"
                checked={telegramActive}
                onChange={() => saveTelegram(!telegramActive)}
                disabled={loading || saving || isSharedReadOnly}
                className="sr-only peer"
              />
              <div className="w-12 h-6 bg-slate-800 rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-500" />
            </label>
          </div>
        </div>

        <div className="space-y-2">
          <label className="block text-xs font-semibold text-slate-300 mb-1.5">Telegram Group ID</label>
          <input
            type="text"
            value={telegramGroupId}
            onChange={(event) => setTelegramGroupId(event.target.value)}
            placeholder="-1001234567890"
            className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2.5 text-white text-sm font-mono focus:outline-none focus:border-blue-500"
          />
          <p dir={guideDir} className="text-[11px] text-slate-500">
            {tGuide('Group ID সেভ করতে “Save” চাপুন। Bot username:', 'Click "Save" to store your Group ID. Bot username:')}{' '}
            <span className="text-blue-300 font-mono">@SocialAgentBot</span>
          </p>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-[11px] text-emerald-300/80 bg-emerald-950/30 border border-emerald-500/20 rounded-xl p-3">
            <CheckCircle2 className="w-4 h-4" />
            Only Telegram is available inside Digital Service.
          </div>
          <button
            type="button"
            onClick={() => saveTelegram(telegramActive)}
            disabled={saving || loading || isSharedReadOnly}
            className="px-5 py-2.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-sm font-bold flex items-center gap-2 disabled:opacity-50"
          >
            {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
            Save
          </button>
        </div>
      </div>
    </div>
  );
}

