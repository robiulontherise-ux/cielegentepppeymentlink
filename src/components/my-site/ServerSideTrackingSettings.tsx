import React, { useState, useEffect } from 'react';
import { Activity, Save, CheckCircle2, RefreshCw, Zap, ShieldCheck, Globe, Building2, AlertCircle, Send } from 'lucide-react';
import { supabase } from "./siteBridge";
import { showToast } from "./siteBridge";
import { getSiteSettings, getTrackingSettings, saveTrackingSettings, testTrackingConnection } from "../../lib/siteStore";
import {
  brandOptionKey,
  brandOptionLabel,
  brandOptionValue,
  isBrandFailed,
  isBrandProcessing,
  pickReadyBrandId,
} from "../../lib/brandSelection";
import type { SharedDashboardPageContext } from "./types";
import { useLanguage } from "../../context/LanguageContext.jsx";

interface CapiQuotaStatus {
  used: number;
  limit: number;
  remaining: number;
  extra_packs?: number;
  month?: string;
  period_days?: number;
  service_active?: boolean;
  service_expired?: boolean;
  exceeded?: boolean;
}

interface CapiTestResult {
  channel: string;
  ok: boolean;
  status: number;
}

interface ServerSideTrackingSettingsProps {
  user: any;
  brands?: any[];
  selectedBrandId?: string;
  setSelectedBrandId?: (id: string) => void;
  sharedContext?: SharedDashboardPageContext;
  onOpenSocialCapiBilling?: () => void;
  mode?: 'social' | 'site';
}

const CHANNEL_LABELS: Record<string, string> = {
  meta: 'Meta',
  ga4: 'GA4',
  tiktok: 'TikTok',
  x: 'X (Twitter)',
  linkedin: 'LinkedIn',
  pinterest: 'Pinterest',
};

export default function ServerSideTrackingSettings({
  user,
  brands = [],
  selectedBrandId: sharedBrandId = '',
  setSelectedBrandId: setSharedBrandId,
  sharedContext,
  onOpenSocialCapiBilling,
  mode = 'site',
}: ServerSideTrackingSettingsProps) {
  const { t, guideDir } = useLanguage();
  const isSocialMode = mode === 'social';
  const [brandList, setBrandList] = useState<any[]>(brands);
  const [localBrandId, setLocalBrandId] = useState<string>('');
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
  const [activeDomain, setActiveDomain] = useState<string>('');
  
  // Meta CAPI
  const [metaPixelId, setMetaPixelId] = useState('');
  const [metaAccessToken, setMetaAccessToken] = useState('');
  const [metaTestCode, setMetaTestCode] = useState('');
  const [metaEnabled, setMetaEnabled] = useState(true);
  const [metaExpiresAt, setMetaExpiresAt] = useState<string | null>(null);
  
  // Google Analytics 4
  const [ga4MeasurementId, setGa4MeasurementId] = useState('');
  const [ga4ApiSecret, setGa4ApiSecret] = useState('');
  const [ga4Enabled, setGa4Enabled] = useState(true);
  const [ga4ExpiresAt, setGa4ExpiresAt] = useState<string | null>(null);

  // TikTok Events API
  const [tiktokPixelId, setTiktokPixelId] = useState('');
  const [tiktokAccessToken, setTiktokAccessToken] = useState('');
  const [tiktokEnabled, setTiktokEnabled] = useState(true);
  const [tiktokExpiresAt, setTiktokExpiresAt] = useState<string | null>(null);

  // Twitter / X CAPI
  const [twitterPixelId, setTwitterPixelId] = useState('');
  const [twitterToken, setTwitterToken] = useState('');
  const [twitterEnabled, setTwitterEnabled] = useState(true);
  const [twitterExpiresAt, setTwitterExpiresAt] = useState<string | null>(null);

  // LinkedIn CAPI
  const [linkedinPartnerId, setLinkedinPartnerId] = useState('');
  const [linkedinAccessToken, setLinkedinAccessToken] = useState('');
  const [linkedinEnabled, setLinkedinEnabled] = useState(true);
  const [linkedinExpiresAt, setLinkedinExpiresAt] = useState<string | null>(null);

  // Pinterest CAPI
  const [pinterestTagId, setPinterestTagId] = useState('');
  const [pinterestAccessToken, setPinterestAccessToken] = useState('');
  const [pinterestAdAccountId, setPinterestAdAccountId] = useState('');
  const [pinterestEnabled, setPinterestEnabled] = useState(true);
  const [pinterestExpiresAt, setPinterestExpiresAt] = useState<string | null>(null);

  const [trackPageView, setTrackPageView] = useState(true);
  const [trackInitiateCheckout, setTrackInitiateCheckout] = useState(true);
  const [trackPurchase, setTrackPurchase] = useState(true);
  
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [quota, setQuota] = useState<CapiQuotaStatus | null>(null);
  const [connectedChannels, setConnectedChannels] = useState<string[]>([]);
  const [testing, setTesting] = useState(false);
  const [testEventName, setTestEventName] = useState<'PageView' | 'Purchase'>('PageView');
  const [testResults, setTestResults] = useState<CapiTestResult[] | null>(null);
  const [testError, setTestError] = useState('');

  const verifySharedAccess = async (action: 'view' | 'edit') => {
    if (!sharedContext) return;
    if (!sharedContext.accessId || (sharedContext.pageKey !== 'server_side_tracking' && sharedContext.pageKey !== '*')) {
      throw new Error('This shared access grant is not valid for Server Side Tracking.');
    }
    const { data: allowed, error } = await supabase.rpc('has_dashboard_page_access', {
      p_client_id: sharedContext.clientId,
      p_brand_id: sharedContext.brandId,
      p_page_key: 'server_side_tracking',
      p_action: action
    });
    if (error) throw error;
    if (allowed !== true) {
      throw new Error(`Active shared ${action} access for Server Side Tracking was not verified.`);
    }
  };

  // Per-platform day limits have been replaced by a single monthly event quota (100K events / 30 days).
  const getPlatformStatusBadge = (enabled: boolean) => (
    enabled
      ? { label: 'Enabled', color: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20' }
      : { label: 'Off', color: 'text-slate-400 bg-slate-800/80 border-slate-700' }
  );

  // Sync brand list directly from shared Dashboard state (zero redundant /api/brands fetch).
  useEffect(() => {
    if (isSharedLocked) {
      setBrandList([sharedContext!.brand]);
      setLocalBrandId(String(sharedContext!.brandId));
      return;
    }
    const nextList = Array.isArray(brands) ? brands : [];
    setBrandList(nextList);
    const nextBrandId = pickReadyBrandId(nextList, selectedBrandId);
    if (nextBrandId !== selectedBrandId) setSelectedBrandId(nextBrandId);
  }, [brands, isSharedLocked, sharedContext, selectedBrandId]);

  // Load tracking data from Supabase server_side_tracking table
  useEffect(() => {
    if (!user && !sharedContext) return;
    loadTrackingConfig();
  }, [user, selectedBrandId, sharedContext]);

  const loadTrackingConfig = async () => {
    try {
      setLoading(true);
      await verifySharedAccess('view');
      const ownerId = sharedContext?.clientId || user?.id;
      const brandId = sharedContext?.brandId || selectedBrandId;
      if (!ownerId || (sharedContext && !brandId)) {
        throw new Error('A valid client and brand are required to load tracking settings.');
      }
      
      // 1. Fetch the brand's site_settings document from KV (domain / subdomain).
      let domainName = '';
      if (brandId) {
        const site = await getSiteSettings({ clientId: ownerId, brandId });
        const siteData: any = site.settings || {};
        domainName = siteData.domain || (siteData.subdomain ? `${siteData.subdomain}` : '');
      }
      setActiveDomain(domainName);

      // 2. Fetch the Server-Side Tracking document (`section:site:{client}:{brand}:tracking_settings`).
      const tracking = await getTrackingSettings({ clientId: ownerId, brandId });
      const data: any = tracking.exists ? tracking.settings : null;
      setQuota(tracking.quota || null);
      setConnectedChannels(Array.isArray(tracking.connected_channels) ? tracking.connected_channels : []);
      setTestResults(null);
      setTestError('');

      if (data) {
        // Meta
        setMetaPixelId(data.meta_pixel_id || '');
        setMetaAccessToken(data.meta_access_token || '');
        setMetaTestCode(data.meta_test_code || '');
        setMetaEnabled(data.meta_enabled !== false);
        setMetaExpiresAt(data.meta_expires_at || null);

        // GA4
        setGa4MeasurementId(data.ga4_measurement_id || '');
        setGa4ApiSecret(data.ga4_api_secret || '');
        setGa4Enabled(data.ga4_enabled !== false);
        setGa4ExpiresAt(data.ga4_expires_at || null);

        // TikTok
        setTiktokPixelId(data.tiktok_pixel_id || '');
        setTiktokAccessToken(data.tiktok_access_token || '');
        setTiktokEnabled(data.tiktok_enabled !== false);
        setTiktokExpiresAt(data.tiktok_expires_at || null);

        // Twitter / X
        setTwitterPixelId(data.twitter_pixel_id || '');
        setTwitterToken(data.twitter_token || '');
        setTwitterEnabled(data.twitter_enabled !== false);
        setTwitterExpiresAt(data.twitter_expires_at || null);

        // LinkedIn
        setLinkedinPartnerId(data.linkedin_partner_id || '');
        setLinkedinAccessToken(data.linkedin_access_token || '');
        setLinkedinEnabled(data.linkedin_enabled !== false);
        setLinkedinExpiresAt(data.linkedin_expires_at || null);

        // Pinterest
        setPinterestTagId(data.pinterest_tag_id || '');
        setPinterestAccessToken(data.pinterest_access_token || '');
        setPinterestAdAccountId(data.pinterest_ad_account_id || '');
        setPinterestEnabled(data.pinterest_enabled !== false);
        setPinterestExpiresAt(data.pinterest_expires_at || null);

        if (data.track_page_view !== undefined) setTrackPageView(data.track_page_view);
        if (data.track_checkout !== undefined) setTrackInitiateCheckout(data.track_checkout);
        if (data.track_purchase !== undefined) setTrackPurchase(data.track_purchase);
      } else {
        // Clear inputs on new brand
        setMetaPixelId('');
        setMetaAccessToken('');
        setMetaTestCode('');
        setMetaEnabled(true);
        setMetaExpiresAt(null);

        setGa4MeasurementId('');
        setGa4ApiSecret('');
        setGa4Enabled(true);
        setGa4ExpiresAt(null);

        setTiktokPixelId('');
        setTiktokAccessToken('');
        setTiktokEnabled(true);
        setTiktokExpiresAt(null);

        setTwitterPixelId('');
        setTwitterToken('');
        setTwitterEnabled(true);
        setTwitterExpiresAt(null);

        setLinkedinPartnerId('');
        setLinkedinAccessToken('');
        setLinkedinEnabled(true);
        setLinkedinExpiresAt(null);

        setPinterestTagId('');
        setPinterestAccessToken('');
        setPinterestAdAccountId('');
        setPinterestEnabled(true);
        setPinterestExpiresAt(null);
      }
    } catch (err) {
      console.error('Failed to load tracking settings:', err);
      showToast((err as any)?.message || 'Failed to load tracking settings.', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const ownerId = sharedContext?.clientId || user?.id;
    const brandId = sharedContext?.brandId || selectedBrandId;
    if (!ownerId || !brandId) {
      showToast('Select a brand before saving tracking settings.', 'error');
      return;
    }
    setSaving(true);

    const payload = {
      client_id: ownerId,
      brand_id: brandId,
      domain: activeDomain || 'default',

      // Meta
      meta_enabled: metaEnabled,
      meta_expires_at: null,
      meta_pixel_id: metaPixelId.trim(),
      meta_access_token: metaAccessToken.trim(),
      meta_test_code: metaTestCode.trim(),

      // GA4
      ga4_enabled: ga4Enabled,
      ga4_expires_at: null,
      ga4_measurement_id: ga4MeasurementId.trim(),
      ga4_api_secret: ga4ApiSecret.trim(),

      // TikTok
      tiktok_enabled: tiktokEnabled,
      tiktok_expires_at: null,
      tiktok_pixel_id: tiktokPixelId.trim(),
      tiktok_access_token: tiktokAccessToken.trim(),

      // Twitter / X
      twitter_enabled: twitterEnabled,
      twitter_expires_at: null,
      twitter_pixel_id: twitterPixelId.trim(),
      twitter_token: twitterToken.trim(),

      // LinkedIn
      linkedin_enabled: linkedinEnabled,
      linkedin_expires_at: null,
      linkedin_partner_id: linkedinPartnerId.trim(),
      linkedin_access_token: linkedinAccessToken.trim(),

      // Pinterest
      pinterest_enabled: pinterestEnabled,
      pinterest_expires_at: null,
      pinterest_tag_id: pinterestTagId.trim(),
      pinterest_access_token: pinterestAccessToken.trim(),
      pinterest_ad_account_id: pinterestAdAccountId.trim(),

      track_page_view: trackPageView,
      track_time_spent: true,
      track_checkout: trackInitiateCheckout,
      track_purchase: trackPurchase,
      updated_at: new Date().toISOString()
    };

    try {
      await verifySharedAccess('edit');
      // 1. Save the Server-Side Tracking document to KV. The Worker mirrors the CAPI
      // channels into the gatewayworker hostname record (`hostname -> record.capi`).
      const saved = await saveTrackingSettings(payload, { brandId, clientId: ownerId });
      if (saved?.quota) setQuota(saved.quota);
      if (Array.isArray(saved?.connected_channels)) setConnectedChannels(saved.connected_channels);

      // 2. Also keep localStorage as a client cache backup
      if (!sharedContext && typeof localStorage !== 'undefined') {
        localStorage.setItem(`mecopay_tracking_config_${ownerId}_${brandId}`, JSON.stringify(payload));
      }

      showToast(
        isSocialMode
          ? 'Social CAPI settings saved! Verified orders and payment links will now fire server-side.'
          : saved?.edge_synced
            ? 'Server-Side Tracking settings saved & synced successfully!'
            : 'Server-Side Tracking settings saved successfully!',
        'success',
      );
    } catch (err: any) {
      console.error('Error saving tracking settings:', err);
      showToast(err.message || 'Failed to save Server-Side Tracking settings.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleTestEvent = async () => {
    const brandId = sharedContext?.brandId || selectedBrandId;
    if (!brandId) {
      showToast('Select a brand before sending a test event.', 'error');
      return;
    }
    setTesting(true);
    setTestError('');
    setTestResults(null);
    try {
      await verifySharedAccess('view');
      const res = await testTrackingConnection({
        brandId,
        eventName: testEventName,
        testEventCode: metaTestCode.trim(),
      });
      if (res?.quota) setQuota(res.quota);
      if (Array.isArray(res?.connected_channels)) setConnectedChannels(res.connected_channels);
      const list = Array.isArray(res?.results) ? res.results : [];
      setTestResults(list);
      const passedCount = list.filter((item: CapiTestResult) => item.ok).length;
      if (passedCount > 0) {
        showToast(`Test ${testEventName} event delivered to ${passedCount} of ${list.length} channel(s).`, 'success');
      } else {
        showToast('Test event reached endpoints but none returned a success status. Check your credentials.', 'error');
      }
    } catch (err: any) {
      const msg = err?.message || 'Failed to send test event.';
      setTestError(msg);
      showToast(msg, 'error');
    } finally {
      setTesting(false);
    }
  };

  // Reusable Platform Header with clean On/Off Toggle (no per-platform day limits)
  const renderPlatformHeader = (
    _platformKey: string,
    name: string,
    icon: React.ReactNode,
    enabled: boolean,
    setEnabled: (val: boolean) => void,
    _expiresAt?: string | null
  ) => {
    const statusInfo = getPlatformStatusBadge(enabled);

    return (
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
        <div className="flex items-center gap-2.5">
          {icon}
          <div>
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              {name}
            </h3>
            <div className="flex flex-wrap items-center gap-2 mt-1">
              <span className={`inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${statusInfo.color}`}>
                {statusInfo.label}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2.5 self-start sm:self-auto">
          <label className="relative inline-flex items-center cursor-pointer select-none">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="sr-only peer"
            />
            <div className="w-11 h-6 bg-slate-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-500"></div>
            <span className="ml-2 text-xs font-semibold text-slate-300">
              {enabled ? 'ON' : 'OFF'}
            </span>
          </label>
        </div>
      </div>
    );
  };

  return (
    <div className="max-w-4xl space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-white flex items-center gap-2">
            <Activity className="w-6 h-6 text-emerald-400" />
            {isSocialMode ? 'Social CAPI (No Custom Domain Required)' : 'Server-Side Tracking (Direct CAPI)'}
          </h2>
          <p className="text-sm text-slate-400 mt-1">
            {isSocialMode
              ? 'Send verified Purchase and checkout conversions straight to your ad platforms from payment links — no CNAME or custom domain needed.'
              : 'Bypass browser ad-blockers and privacy limits with Social Agent Server-Side Tracking Engine.'}
          </p>
        </div>
        {onOpenSocialCapiBilling && (
          <button
            type="button"
            onClick={onOpenSocialCapiBilling}
            className="whitespace-nowrap inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/40 text-indigo-200 text-xs font-bold transition-colors cursor-pointer shrink-0"
          >
            <Zap className="w-3.5 h-3.5 text-indigo-300" />
            <span>Social CAPI Plan &amp; Billing</span>
          </button>
        )}
      </div>

      {/* Calm unified quota notice */}
      <div className="bg-emerald-500/10 border border-emerald-500/25 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 text-xs text-emerald-100 leading-relaxed">
          <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          <span>
            You can connect all tracking platforms together — there is no platform/channel limit. Your limit is the monthly event quota (<strong>100K events / 30 days</strong>, with optional top-up).
          </span>
        </div>
        {onOpenSocialCapiBilling && (
          <button
            type="button"
            onClick={onOpenSocialCapiBilling}
            className="whitespace-nowrap text-[11px] font-bold text-emerald-300 hover:text-emerald-200 underline underline-offset-2 cursor-pointer self-start sm:self-center shrink-0"
          >
            Manage Social CAPI →
          </button>
        )}
      </div>

      {/* Live Monthly Event Quota Card */}
      {quota && (
        <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <h3 className="text-sm font-bold text-white">
                Monthly Event Quota {quota.month ? `(${quota.month})` : ''}
              </h3>
              <span
                className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${
                  quota.service_expired
                    ? 'text-rose-300 bg-rose-500/15 border-rose-500/30'
                    : quota.exceeded
                      ? 'text-amber-300 bg-amber-500/15 border-amber-500/30'
                      : 'text-emerald-300 bg-emerald-500/15 border-emerald-500/30'
                }`}
              >
                {quota.service_expired ? 'Expired' : quota.exceeded ? 'Limit Reached' : 'Active'}
              </span>
            </div>
            <div className="text-xs font-mono text-slate-300">
              <strong className="text-white">{Number(quota.used || 0).toLocaleString()}</strong>
              {' / '}
              {Number(quota.limit || 100000).toLocaleString()} events
              {Number(quota.extra_packs || 0) > 0 && (
                <span className="ml-2 text-indigo-300">
                  (+{Number(quota.extra_packs)} extra pack{Number(quota.extra_packs) > 1 ? 's' : ''})
                </span>
              )}
            </div>
          </div>
          <div className="h-2 w-full rounded-full bg-slate-950 border border-slate-800 overflow-hidden">
            <div
              className={`h-full transition-all ${
                quota.service_expired
                  ? 'bg-rose-500'
                  : quota.exceeded
                    ? 'bg-amber-500'
                    : 'bg-emerald-500'
              }`}
              style={{
                width: `${Math.min(100, Math.round(((Number(quota.used || 0) / Math.max(1, Number(quota.limit || 100000))) * 100)))}%`,
              }}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
            <span>{Number(quota.remaining || 0).toLocaleString()} events remaining this cycle</span>
            {(quota.service_expired || quota.exceeded) && onOpenSocialCapiBilling && (
              <button
                type="button"
                onClick={onOpenSocialCapiBilling}
                className="font-bold text-amber-300 hover:text-amber-200 underline underline-offset-2 cursor-pointer"
              >
                {quota.service_expired ? 'Renew Subscription →' : 'Add +100K Events Pack →'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Brand Selector & Active Domain Card */}
      <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 shadow-xl">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center shrink-0">
            <Building2 className="w-5 h-5 text-indigo-400" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-bold text-white tracking-wide">
                {isSocialMode ? 'Social CAPI Brand Routing' : 'Brand & Store CAPI Routing'}
              </h3>
              <span className="text-[10px] font-semibold text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full">
                Isolated Per Brand
              </span>
            </div>
            <p dir={guideDir} className="text-xs text-slate-400 mt-0.5">
              {isSocialMode
                ? t('capi.directHint', 'CAPI events fire directly from payment links and orders for the selected brand without needing a custom domain.')
                : t('capi.domainHint', 'CAPI events fire matched with the selected brand’s connected custom domain.')}
            </p>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-400 font-medium whitespace-nowrap">Select Brand:</span>
            <select
              value={selectedBrandId}
              onChange={(e) => setSelectedBrandId(e.target.value)}
              className="w-full sm:w-auto bg-slate-950 border border-indigo-500/30 text-white font-semibold text-xs rounded-xl px-3.5 py-2.5 outline-none focus:border-indigo-400 transition-all shadow-inner cursor-pointer"
            >
              {brandList && brandList.length > 0 ? (
                brandList.map((b, idx) => (
                  <option
                    key={brandOptionKey(b, idx)}
                    value={brandOptionValue(b)}
                    disabled={isBrandProcessing(b) || isBrandFailed(b) || !b?.id}
                    className="bg-slate-900 text-white"
                  >
                    {brandOptionLabel(b)}
                  </option>
                ))
              ) : (
                <option value="">Default Brand (Primary)</option>
              )}
            </select>
          </div>

          {/* Connected Custom Domain Badge */}
          <div className="flex items-center gap-2 bg-slate-950/80 border border-slate-800 px-3.5 py-2 rounded-xl">
            <Globe className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
            <span className="text-xs text-slate-400 whitespace-nowrap">
              {isSocialMode ? 'Domain:' : 'Connected Domain:'}
            </span>
            <span className="text-xs font-mono font-bold text-emerald-400 truncate max-w-[160px]">
              {activeDomain && activeDomain !== 'default'
                ? activeDomain
                : isSocialMode
                  ? 'Not required'
                  : 'default'}
            </span>
          </div>
        </div>
      </div>

      {/* Connected Channels & Connection Test */}
      {!loading && (
        <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1.5">
              <h3 className="text-sm font-bold text-white">Connected Channels &amp; Verification</h3>
              <div className="flex flex-wrap items-center gap-1.5">
                {connectedChannels.length > 0 ? (
                  connectedChannels.map((ch) => (
                    <span
                      key={ch}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-300"
                    >
                      <CheckCircle2 className="w-3 h-3" />
                      {CHANNEL_LABELS[ch] || ch}
                    </span>
                  ))
                ) : (
                  <span className="text-xs text-slate-400">
                    No active channels saved yet. Enter credentials below and click Save.
                  </span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <select
                value={testEventName}
                onChange={(e) => setTestEventName(e.target.value as 'PageView' | 'Purchase')}
                className="bg-slate-950 border border-slate-700 text-slate-200 text-xs rounded-xl px-2.5 py-2 outline-none"
                aria-label="Test event type"
              >
                <option value="PageView">PageView</option>
                <option value="Purchase">Purchase</option>
              </select>
              <button
                type="button"
                onClick={handleTestEvent}
                disabled={testing || connectedChannels.length === 0}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white text-xs font-bold disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                {testing ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5 text-emerald-400" />}
                <span>Send Test Event</span>
              </button>
            </div>
          </div>

          {testError && (
            <div className="flex items-center gap-2 text-xs text-rose-300 bg-rose-500/10 border border-rose-500/25 rounded-xl px-3 py-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{testError}</span>
            </div>
          )}

          {testResults && testResults.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-1">
              {testResults.map((res) => (
                <span
                  key={res.channel}
                  className={`inline-flex items-center gap-1.5 text-[11px] font-semibold px-3 py-1 rounded-xl border ${
                    res.ok
                      ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/25'
                      : 'text-rose-300 bg-rose-500/10 border-rose-500/25'
                  }`}
                >
                  {res.ok ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertCircle className="w-3.5 h-3.5" />}
                  <span>
                    {CHANNEL_LABELS[res.channel] || res.channel}: {res.ok ? `OK (${res.status})` : `Failed (${res.status || 'network'})`}
                  </span>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {loading ? (
        <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-8 flex items-center justify-center gap-3 text-slate-400 text-sm">
          <RefreshCw className="w-5 h-5 animate-spin text-emerald-400" />
          Loading tracking credentials...
        </div>
      ) : (
        <form onSubmit={handleSave} className="space-y-6">
          {/* Meta CAPI */}
          <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 space-y-4">
            {renderPlatformHeader(
              'meta',
              'Meta (Facebook) Conversion API (CAPI)',
              <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" fill="none">
                <path d="M12 2C6.477 2 2 6.477 2 12c0 4.991 3.657 9.128 8.438 9.879V14.89h-2.54V12h2.54V9.797c0-2.506 1.492-3.89 3.777-3.89 1.094 0 2.238.195 2.238.195v2.46h-1.26c-1.243 0-1.63.771-1.63 1.562V12h2.773l-.443 2.89h-2.33v6.989C18.343 21.129 22 16.99 22 12c0-5.523-4.477-10-10-10z" fill="#1877F2"/>
              </svg>,
              metaEnabled,
              setMetaEnabled,
              metaExpiresAt
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">Meta Pixel ID</label>
                <input
                  type="text"
                  value={metaPixelId}
                  onChange={(e) => setMetaPixelId(e.target.value)}
                  placeholder="e.g. 123456789012345"
                  className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">Test Event Code (Optional)</label>
                <input
                  type="text"
                  value={metaTestCode}
                  onChange={(e) => setMetaTestCode(e.target.value)}
                  placeholder="e.g. TEST12345"
                  className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">Conversions API Access Token</label>
                <input
                  type="password"
                  value={metaAccessToken}
                  onChange={(e) => setMetaAccessToken(e.target.value)}
                  placeholder="EAAB..."
                  className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Google Analytics 4 */}
          <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 space-y-4">
            {renderPlatformHeader(
              'ga4',
              'Google Analytics 4 (Measurement Protocol)',
              <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24">
                <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/>
                <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
                <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" fill="#FBBC05"/>
                <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" fill="#EA4335"/>
              </svg>,
              ga4Enabled,
              setGa4Enabled,
              ga4ExpiresAt
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">Measurement ID</label>
                <input
                  type="text"
                  value={ga4MeasurementId}
                  onChange={(e) => setGa4MeasurementId(e.target.value)}
                  placeholder="G-XXXXXXXXXX"
                  className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">API Secret</label>
                <input
                  type="password"
                  value={ga4ApiSecret}
                  onChange={(e) => setGa4ApiSecret(e.target.value)}
                  placeholder="Enter GA4 API secret key"
                  className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* TikTok Events API */}
          <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 space-y-4">
            {renderPlatformHeader(
              'tiktok',
              'TikTok Events API',
              <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" fill="#FE2C55">
                <path d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-1.01v8.83c0 1.94-.48 3.86-1.48 5.46-1.57 2.49-4.32 3.98-7.29 3.98-2.69 0-5.18-1.25-6.8-3.35-1.7-2.19-2.2-5.12-1.34-7.8 1.05-3.23 3.92-5.46 7.33-5.59v4.06c-1.74.07-3.26 1.13-3.87 2.75-.68 1.83.1 3.92 1.81 4.88 1.49.83 3.39.56 4.58-.65.65-.67.97-1.58.97-2.52V.02h-.03z"/>
              </svg>,
              tiktokEnabled,
              setTiktokEnabled,
              tiktokExpiresAt
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">TikTok Pixel ID</label>
                <input
                  type="text"
                  value={tiktokPixelId}
                  onChange={(e) => setTiktokPixelId(e.target.value)}
                  placeholder="e.g. CXXXXXXXXXXXXXXX"
                  className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">Access Token</label>
                <input
                  type="password"
                  value={tiktokAccessToken}
                  onChange={(e) => setTiktokAccessToken(e.target.value)}
                  placeholder="Enter TikTok access token"
                  className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Twitter / X Conversions API */}
          <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 space-y-4">
            {renderPlatformHeader(
              'twitter',
              'Twitter / X Conversions API (v12)',
              <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" fill="#FFFFFF">
                <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/>
              </svg>,
              twitterEnabled,
              setTwitterEnabled,
              twitterExpiresAt
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">Pixel Tag ID</label>
                <input
                  type="text"
                  value={twitterPixelId}
                  onChange={(e) => setTwitterPixelId(e.target.value)}
                  placeholder="e.g. o1234"
                  className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">Conversions API Token</label>
                <input
                  type="password"
                  value={twitterToken}
                  onChange={(e) => setTwitterToken(e.target.value)}
                  placeholder="Enter Twitter / X Auth Token"
                  className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* LinkedIn Conversions API */}
          <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 space-y-4">
            {renderPlatformHeader(
              'linkedin',
              'LinkedIn Conversions API (REST v202401)',
              <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" fill="#0A66C2">
                <path d="M19 3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14m-.5 15.5v-5.3a3.26 3.26 0 0 0-3.26-3.26c-.85 0-1.84.52-2.28 1.3v-1.11h-2.79v8.37h2.79v-4.93c0-.77.62-1.4 1.39-1.4a1.4 1.4 0 0 1 1.4 1.4v4.93h2.75M6.88 8.56a1.68 1.68 0 0 0 1.68-1.68c0-.93-.75-1.69-1.68-1.69a1.69 1.69 0 0 0-1.69 1.69c0 .93.76 1.68 1.69 1.68m1.39 9.94v-8.37H5.5v8.37h2.77z"/>
              </svg>,
              linkedinEnabled,
              setLinkedinEnabled,
              linkedinExpiresAt
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">Partner / Conversion ID</label>
                <input
                  type="text"
                  value={linkedinPartnerId}
                  onChange={(e) => setLinkedinPartnerId(e.target.value)}
                  placeholder="e.g. 1234567"
                  className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">OAuth 2.0 Access Token</label>
                <input
                  type="password"
                  value={linkedinAccessToken}
                  onChange={(e) => setLinkedinAccessToken(e.target.value)}
                  placeholder="Enter LinkedIn Access Token"
                  className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Pinterest Conversions API */}
          <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 space-y-4">
            {renderPlatformHeader(
              'pinterest',
              'Pinterest Conversions API (v5)',
              <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" fill="#E60023">
                <path d="M12 0C5.373 0 0 5.372 0 12c0 5.084 3.163 9.426 7.627 11.174-.105-.949-.2-2.405.042-3.441.218-.937 1.407-5.965 1.407-5.965s-.359-.719-.359-1.782c0-1.668.967-2.914 2.171-2.914 1.023 0 1.518.769 1.518 1.69 0 1.029-.655 2.568-.994 3.995-.283 1.194.599 2.169 1.777 2.169 2.133 0 3.772-2.249 3.772-5.495 0-2.873-2.064-4.882-5.012-4.882-3.414 0-5.418 2.561-5.418 5.207 0 1.031.397 2.138.893 2.738.098.119.112.224.083.345-.09.375-.291 1.199-.332 1.357-.053.211-.174.256-.402.155-1.499-.698-2.436-2.889-2.436-4.649 0-3.785 2.75-7.262 7.929-7.262 4.163 0 7.398 2.967 7.398 6.931 0 4.136-2.607 7.464-6.227 7.464-1.216 0-2.359-.631-2.75-1.378l-.748 2.853c-.271 1.043-1.002 2.35-1.492 3.146C9.57 23.812 10.763 24 12 24c6.627 0 12-5.373 12-12 0-6.628-5.373-12-12-12z"/>
              </svg>,
              pinterestEnabled,
              setPinterestEnabled,
              pinterestExpiresAt
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">Tag / Advertiser ID</label>
                <input
                  type="text"
                  value={pinterestTagId}
                  onChange={(e) => setPinterestTagId(e.target.value)}
                  placeholder="e.g. 2612345678901"
                  className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">Ad Account ID (Required for server-side)</label>
                <input
                  type="text"
                  value={pinterestAdAccountId}
                  onChange={(e) => setPinterestAdAccountId(e.target.value)}
                  placeholder="e.g. 549755885175"
                  className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm focus:outline-none"
                />
              </div>

              <div className="sm:col-span-1">
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">API Access Token</label>
                <input
                  type="password"
                  value={pinterestAccessToken}
                  onChange={(e) => setPinterestAccessToken(e.target.value)}
                  placeholder="pina_..."
                  className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Server Tracking Events */}
          <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 space-y-4">
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              Events Dispatched Server-Side
            </h3>

            <div className="space-y-3">
              <label className="flex items-center justify-between p-3.5 bg-slate-950 border border-slate-800/80 rounded-xl cursor-pointer hover:border-slate-700 transition-colors">
                <div>
                  <p className="text-sm font-semibold text-white">PageView / ViewContent</p>
                  <p className="text-xs text-slate-400">Track whenever a customer lands on your store product or checkout page.</p>
                </div>
                <input
                  type="checkbox"
                  checked={trackPageView}
                  onChange={(e) => setTrackPageView(e.target.checked)}
                  className="w-4 h-4 accent-emerald-500 rounded cursor-pointer"
                />
              </label>

              <label className="flex items-center justify-between p-3.5 bg-slate-950 border border-slate-800/80 rounded-xl cursor-pointer hover:border-slate-700 transition-colors">
                <div>
                  <p className="text-sm font-semibold text-white">InitiateCheckout</p>
                  <p className="text-xs text-slate-400">Triggered when customer opens the payment page and selects a gateway.</p>
                </div>
                <input
                  type="checkbox"
                  checked={trackInitiateCheckout}
                  onChange={(e) => setTrackInitiateCheckout(e.target.checked)}
                  className="w-4 h-4 accent-emerald-500 rounded cursor-pointer"
                />
              </label>

              <label className="flex items-center justify-between p-3.5 bg-slate-950 border border-slate-800/80 rounded-xl cursor-pointer hover:border-slate-700 transition-colors">
                <div>
                  <p className="text-sm font-semibold text-white">Purchase / Payment Success</p>
                  <p className="text-xs text-slate-400">Fired automatically on successful payment verification with exact revenue value.</p>
                </div>
                <input
                  type="checkbox"
                  checked={trackPurchase}
                  onChange={(e) => setTrackPurchase(e.target.checked)}
                  className="w-4 h-4 accent-emerald-500 rounded cursor-pointer"
                />
              </label>
            </div>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="px-6 py-3 bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-bold rounded-xl text-sm transition-all shadow-lg shadow-emerald-500/10 flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
          >
            {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            Save Tracking Configuration
          </button>
        </form>
      )}
    </div>
  );
}
