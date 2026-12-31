import React, { useState, useEffect, useRef } from 'react';
import {
  Globe,
  CheckCircle2,
  Copy,
  RefreshCw,
  AlertCircle,
  ShieldCheck,
  Zap,
  Lock,
  Flame,
  Layers,
  Server,
  Code2,
  ExternalLink,
  Check,
  AlertTriangle,
  Mail,
  HelpCircle,
  Info,
  Unlink
} from 'lucide-react';
import { supabase } from "./siteBridge";
import { showToast } from "./siteBridge";
import { getSiteSettings, saveSiteSettings } from "../../lib/siteStore";
import { brandCodeOf, invokeCustomHostname } from "../../lib/customHostname";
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

interface IntegrateCustomDomainProps {
  user: any;
  brands?: any[];
  selectedBrandId?: string;
  setSelectedBrandId?: (id: string) => void;
  sharedContext?: SharedDashboardPageContext;
}

export default function IntegrateCustomDomain({
  user,
  brands = [],
  selectedBrandId: sharedBrandId = '',
  setSelectedBrandId: setSharedBrandId,
  sharedContext,
}: IntegrateCustomDomainProps) {
  const { tGuide } = useLanguage();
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
  const [currentSubdomain, setCurrentSubdomain] = useState<string>('');
  const [siteType, setSiteType] = useState<string>('');
  const [customDomain, setCustomDomain] = useState<string>('');
  const [originUrl, setOriginUrl] = useState<string>('');
  const [showOriginDetails, setShowOriginDetails] = useState<boolean>(false);
  const [domainStatus, setDomainStatus] = useState<'none' | 'pending_validation' | 'active'>('none');
  const [hostnameId, setHostnameId] = useState<string>('');
  const [sslStatus, setSslStatus] = useState<string>('');
  const [ownershipVerification, setOwnershipVerification] = useState<{ type: string; name: string; value: string } | null>(null);
  const [sslValidationRecords, setSslValidationRecords] = useState<Array<{ txt_name?: string; txt_value?: string; cname?: string; cname_target?: string; http_url?: string; http_body?: string; status?: string }>>([]);
  const [cfNotice, setCfNotice] = useState<{ tone: 'error' | 'warning' | 'info'; message: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [copied, setCopied] = useState<string | false>(false);
  const [activeTab, setActiveTab] = useState<'wordpress' | 'laravel' | 'nocode'>('wordpress');
  const isSharedMode = Boolean(sharedContext);

  // Ref and state for Origin URL 3-line auto-resize and overflow detection
  const originTextareaRef = useRef<HTMLTextAreaElement>(null);
  const [isOriginOverflowing, setIsOriginOverflowing] = useState<boolean>(false);

  // Auto-resize originUrl textarea (1 line = 44px matching Custom Domain, 2 lines = 64px, max 3 lines = 86px)
  // If text exceeds 3 lines, clips with overflow-hidden and shows ellipsis (...) indicator
  useEffect(() => {
    if (originTextareaRef.current) {
      const el = originTextareaRef.current;
      el.style.height = '44px';
      const scrollH = el.scrollHeight;
      if (scrollH <= 44) {
        el.style.height = '44px';
        setIsOriginOverflowing(false);
      } else if (scrollH <= 66) {
        el.style.height = '64px';
        setIsOriginOverflowing(false);
      } else {
        el.style.height = '86px';
        setIsOriginOverflowing(scrollH > 88);
      }
    }
  }, [originUrl]);

  // URL normalizer helper: strips protocol, www, trailing slashes, path, and port
  const normalizeDomain = (url: string): string => {
    if (!url) return '';
    return url
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//i, '')
      .replace(/^www\./i, '')
      .replace(/\/+$/, '')
      .split('/')[0]
      .split(':')[0]
      .trim();
  };

  const verifySharedAccess = async (action: 'view' | 'edit') => {
    if (!sharedContext) return;
    const { data: allowed, error } = await supabase.rpc('has_dashboard_page_access', {
      p_client_id: sharedContext.clientId,
      p_brand_id: sharedContext.brandId,
      p_page_key: 'custom_domain',
      p_action: action
    });
    if (error) throw error;
    if (allowed !== true) throw new Error(`Active shared ${action} access for Custom Domain was not verified.`);
  };

  // Sync brands directly from shared Dashboard state (zero redundant /api/brands fetch).
  useEffect(() => {
    const nextList = Array.isArray(brands) ? brands : [];
    setBrandList(nextList);
    if (isSharedLocked) {
      setLocalBrandId(String(sharedContext!.brandId));
      return;
    }
    const nextBrandId = pickReadyBrandId(nextList, selectedBrandId);
    if (nextBrandId !== selectedBrandId) setSelectedBrandId(nextBrandId);
  }, [brands, isSharedLocked, sharedContext?.brandId, selectedBrandId]);

  useEffect(() => {
    if (selectedBrandId) {
      fetchDomainSettings();
    }
  }, [user, selectedBrandId, sharedContext]);

  const fetchDomainSettings = async () => {
    if (!user || !selectedBrandId) return;
    try {
      setLoading(true);
      if (sharedContext) await verifySharedAccess('view');

      // One KV document per brand (`section:site:{client}:{brand}:settings`).
      const result = await getSiteSettings({
        clientId: sharedContext?.clientId || user.id,
        brandId: sharedContext?.brandId || selectedBrandId,
      });
      const data: any = result.exists ? result.settings : null;

      if (data) {
        setCurrentSubdomain(data.subdomain || '');
        setSiteType(String(data.site_type || '').trim().toLowerCase());
        setCustomDomain(data.domain || '');
        setOriginUrl(data.origin_url || '');
        setDomainStatus(data.domain_status || (data.domain ? 'pending_validation' : 'none'));
        setSslStatus(data.ssl_status || '');
        setHostnameId(data.custom_hostname_id || '');
        if (data.app_type) {
          setActiveTab(data.app_type === 'no_code' ? 'nocode' : (data.app_type as any));
        }
      } else {
        setCustomDomain('');
        setOriginUrl('');
        setCurrentSubdomain('');
        setSiteType('');
        setDomainStatus('none');
        setSslStatus('');
        setHostnameId('');
        setOwnershipVerification(null);
        setSslValidationRecords([]);
      }
    } catch (err) {
      console.error('Error fetching domain settings:', err);
      showToast((err as any)?.message || 'Failed to load custom domain settings.', 'error');
    } finally {
      setLoading(false);
    }
  };

  // Find currently selected brand
  const selectedBrand = brandList.find((b) => b.id === selectedBrandId) || brandList[0];
  const brandPrimaryWebsite = selectedBrand?.website_url || '';
  const cleanBrandWebsite = normalizeDomain(brandPrimaryWebsite);
  const cleanInputDomain = normalizeDomain(customDomain);

  // Exact matching status
  const hasBrandWebsite = Boolean(cleanBrandWebsite);
  const isDomainMatching = hasBrandWebsite && cleanInputDomain === cleanBrandWebsite;

  const handleSaveDomain = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;

    const targetBrandId = sharedContext?.brandId || selectedBrandId;

    if (!selectedBrand) {
      showToast('Please select a Brand first!', 'error');
      return;
    }

    // 100% Matching Rule with Brand's Primary Website
    if (!hasBrandWebsite) {
      showToast(
        `Brand "${selectedBrand.name}" has no Primary Website set! Please configure it first in Your Social Agent > Brands.`,
        'error'
      );
      return;
    }

    if (!cleanInputDomain) {
      showToast('Please enter your custom domain name!', 'error');
      return;
    }

    if (cleanInputDomain !== cleanBrandWebsite) {
      showToast(
        `Domain mismatch! The domain must 100% match the registered Primary Website (${cleanBrandWebsite}) of brand "${selectedBrand.name}"!`,
        'error'
      );
      return;
    }

    try {
      setSaving(true);
      if (sharedContext) {
        await verifySharedAccess('edit');
      }

      // One KV document per brand — the Worker writes the hostname registry
      // (`hostname -> brand_unique_code, mode, client_worker_url`) for gatewayworker.
      const existing = await getSiteSettings({
        clientId: sharedContext?.clientId || user.id,
        brandId: sharedContext?.brandId || selectedBrandId,
      });

      if (!existing.exists && sharedContext) {
        throw new Error('No website settings exist for this client brand yet. The client must initialize the site in Website Builder first.');
      }

      const cleanOrigin = originUrl.trim();
      const autoSub = existing.settings?.subdomain
        || `${(selectedBrand.name || user.id)
          .toLowerCase()
          .replace(/[^a-z0-9]/g, '')
          .slice(0, 10)}.socialagent.site`;

      await saveSiteSettings({
        ...(existing.settings || {}),
        id: existing.settings?.id || targetBrandId || user.id,
        brand_id: targetBrandId || existing.settings?.brand_id || '',
        client_id: sharedContext?.clientId || user.id,
        site_name: existing.settings?.site_name || selectedBrand.name || 'My Store',
        domain: cleanInputDomain,
        origin_url: cleanOrigin || null,
        subdomain: autoSub,
        domain_status: existing.settings?.domain_status || 'pending_validation',
        ...(!sharedContext ? { app_type: activeTab === 'nocode' ? 'no_code' : activeTab } : {}),
      }, {
        brandId: String(targetBrandId || ''),
        clientId: String(sharedContext?.clientId || user.id || ''),
      });

      setCustomDomain(cleanInputDomain);
      setOriginUrl(cleanOrigin);

      let nextDomainStatus: 'none' | 'pending_validation' | 'active' = existing.settings?.domain_status || 'pending_validation';
      let nextSslStatus = existing.settings?.ssl_status || 'pending_validation';
      let nextHostnameId = existing.settings?.custom_hostname_id || '';
      setCfNotice(null);

      if (!sharedContext) {
        // Automated Cloudflare for SaaS Custom Hostname provisioning (Worker, no Supabase edge)
        const { data: edgeRes, error: edgeErr } = await invokeCustomHostname({
          action: 'create',
          brand_unique_code: brandCodeOf(selectedBrand, selectedBrandId),
          domain: cleanInputDomain,
          origin_url: cleanOrigin || '',
        });

        if (edgeErr || !edgeRes?.ok) {
          const isCleanSetup = edgeRes?.state === 'clean_setup';
          const msg = edgeRes?.message || edgeErr?.message || 'Custom Hostname provisioning could not be completed.';
          setCfNotice({
            tone: isCleanSetup ? 'warning' : 'error',
            message: isCleanSetup
              ? `Custom Hostname provisioning is not configured yet: ${msg}`
              : `Domain provisioning error: ${msg}`,
          });
          showToast(msg, 'error');
        } else {
          if (edgeRes.hostname_id) {
            nextHostnameId = edgeRes.hostname_id;
            setHostnameId(edgeRes.hostname_id);
          }
          setOwnershipVerification(edgeRes.ownership_verification || null);
          setSslValidationRecords(Array.isArray(edgeRes.ssl_validation_records) ? edgeRes.ssl_validation_records : []);
          if (edgeRes.is_active || (edgeRes.status === 'active' && edgeRes.ssl_status === 'active')) {
            nextDomainStatus = 'active';
            nextSslStatus = 'active';
            setDomainStatus('active');
            setSslStatus('active');
          } else {
            nextDomainStatus = 'pending_validation';
            nextSslStatus = edgeRes.ssl_status || 'pending_validation';
            setDomainStatus('pending_validation');
            setSslStatus(nextSslStatus);
          }

          await saveSiteSettings({
            ...(existing.settings || {}),
            id: existing.settings?.id || targetBrandId || user.id,
            brand_id: targetBrandId || existing.settings?.brand_id || '',
            client_id: user.id,
            site_name: existing.settings?.site_name || selectedBrand.name || 'My Store',
            domain: cleanInputDomain,
            origin_url: cleanOrigin || null,
            subdomain: autoSub,
            domain_status: nextDomainStatus,
            ssl_status: nextSslStatus,
            custom_hostname_id: nextHostnameId,
            app_type: activeTab === 'nocode' ? 'no_code' : activeTab,
          }, {
            brandId: String(targetBrandId || ''),
            clientId: String(user.id || ''),
          });
        }

        // KV sync for the normal merchant flow.
        try {
          await invokeCustomHostname({
            action: 'sync_brand',
            brand_unique_code: brandCodeOf(selectedBrand, selectedBrandId),
            domain: cleanInputDomain,
            hostname_id: nextHostnameId,
            status: nextDomainStatus,
            ssl_status: nextSslStatus,
            origin_url: cleanOrigin || '',
          });
        } catch (syncErr) {
          console.warn('Cloudflare KV sync note:', syncErr);
        }
      }

      showToast(
        sharedContext
          ? `Custom domain (${cleanInputDomain}) and origin settings saved to the client brand.`
          : `Custom domain (${cleanInputDomain}) and origin settings saved!`,
        'success'
      );
      fetchDomainSettings();
    } catch (err: any) {
      console.error(err);
      showToast(err.message || 'Failed to save domain', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleVerifyDomain = async () => {
    if (!customDomain) {
      showToast('Please save your custom domain first!', 'error');
      return;
    }
    if (sharedContext) {
      showToast('DNS/SSL verification is unavailable in shared mode because this action cannot verify the active grant.', 'error');
      return;
    }

    try {
      setVerifying(true);
      setCfNotice(null);
      const { data: edgeRes, error: edgeErr } = await invokeCustomHostname({
        action: 'verify',
        brand_unique_code: brandCodeOf(selectedBrand, selectedBrandId),
        domain: customDomain,
        hostname_id: hostnameId,
      });

      if (edgeErr || !edgeRes?.ok) {
        const isCleanSetup = edgeRes?.state === 'clean_setup';
        const msg = edgeRes?.message || edgeErr?.message || 'Verification check failed';
        setCfNotice({
          tone: isCleanSetup ? 'warning' : 'error',
          message: msg,
        });
        throw new Error(msg);
      }

      setOwnershipVerification(edgeRes.ownership_verification || null);
      setSslValidationRecords(Array.isArray(edgeRes.ssl_validation_records) ? edgeRes.ssl_validation_records : []);
      const resolvedId = edgeRes.hostname_id || hostnameId;
      if (resolvedId) setHostnameId(resolvedId);

      const isActive = Boolean(edgeRes?.is_active || (edgeRes?.status === 'active' && edgeRes?.ssl_status === 'active'));
      const nextDomainStatus: 'pending_validation' | 'active' = isActive ? 'active' : 'pending_validation';
      const nextSslStatus = isActive ? 'active' : (edgeRes?.ssl_status || 'pending_validation');

      setDomainStatus(nextDomainStatus);
      setSslStatus(nextSslStatus);

      // Persist verified domain & SSL status into site_settings so it survives refresh.
      const existing = await getSiteSettings({
        clientId: user.id,
        brandId: selectedBrandId,
      });
      await saveSiteSettings({
        ...(existing.settings || {}),
        id: existing.settings?.id || selectedBrandId || user.id,
        brand_id: selectedBrandId,
        client_id: user.id,
        site_name: existing.settings?.site_name || selectedBrand?.name || 'My Store',
        domain: customDomain,
        origin_url: originUrl.trim() || existing.settings?.origin_url || null,
        subdomain: existing.settings?.subdomain || currentSubdomain,
        domain_status: nextDomainStatus,
        ssl_status: nextSslStatus,
        custom_hostname_id: resolvedId,
      }, {
        brandId: String(selectedBrandId || ''),
        clientId: String(user.id || ''),
      });

      if (isActive) {
        showToast(`Domain & SSL Active! Your store is securely live on ${customDomain}`, 'success');
      } else {
        showToast(
          `SSL certificate is provisioning (Status: ${nextSslStatus}). Add any DNS validation records shown below and re-verify.`,
          'success'
        );
      }

      try {
        await invokeCustomHostname({
          action: 'sync_brand',
          brand_unique_code: brandCodeOf(selectedBrand, selectedBrandId),
          domain: customDomain,
          hostname_id: resolvedId,
          status: nextDomainStatus,
          ssl_status: nextSslStatus,
          origin_url: originUrl.trim() || '',
        });
      } catch (e) {
        console.warn('KV sync error on verify:', e);
      }

      fetchDomainSettings();
    } catch (err: any) {
      console.error(err);
      showToast(err.message || 'Failed to verify DNS / SSL', 'error');
    } finally {
      setVerifying(false);
    }
  };

  const handleDisconnectDomain = async () => {
    if (!customDomain || !user || !selectedBrandId) return;
    if (sharedContext) {
      showToast('Disconnecting a custom domain is unavailable in shared mode.', 'error');
      return;
    }

    try {
      setDisconnecting(true);
      setCfNotice(null);
      const { data: delRes, error: delErr } = await invokeCustomHostname({
        action: 'delete',
        brand_unique_code: brandCodeOf(selectedBrand, selectedBrandId),
        domain: customDomain,
        hostname_id: hostnameId,
      });

      if (delErr && delRes?.state !== 'clean_setup') {
        throw new Error(delErr.message || delRes?.message || 'Failed to remove custom hostname from the Social Agent cloud network.');
      }

      const existing = await getSiteSettings({
        clientId: user.id,
        brandId: selectedBrandId,
      });

      await saveSiteSettings({
        ...(existing.settings || {}),
        id: existing.settings?.id || selectedBrandId || user.id,
        brand_id: selectedBrandId,
        client_id: user.id,
        site_name: existing.settings?.site_name || selectedBrand?.name || 'My Store',
        domain: '',
        origin_url: null,
        subdomain: existing.settings?.subdomain || currentSubdomain,
        domain_status: 'none',
        ssl_status: '',
        custom_hostname_id: '',
      }, {
        brandId: String(selectedBrandId || ''),
        clientId: String(user.id || ''),
      });

      setCustomDomain('');
      setOriginUrl('');
      setDomainStatus('none');
      setSslStatus('');
      setHostnameId('');
      setOwnershipVerification(null);
      setSslValidationRecords([]);
      setConfirmDisconnect(false);
      showToast('Custom domain disconnected. You can now edit the Brand Primary URL or delete the brand.', 'success');
      fetchDomainSettings();
    } catch (err: any) {
      console.error(err);
      showToast(err.message || 'Failed to disconnect custom domain.', 'error');
    } finally {
      setDisconnecting(false);
    }
  };

  const copyToClipboard = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopied(id);
    showToast('Copied to clipboard!', 'success');
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="max-w-4xl space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-white flex items-center gap-2">
            <Globe className="w-6 h-6 text-emerald-400" />
            Integrate Custom Domain
          </h2>
          <p className="text-slate-400 text-sm mt-1">
            {tGuide(
              'স্বয়ংক্রিয় SSL, দ্রুত edge caching এবং enterprise bot protection-সহ আপনার ব্র্যান্ডের custom domain কানেক্ট করুন।',
              'Connect your branded domain with automatic SSL, high-speed edge caching, and enterprise bot protection.',
            )}
          </p>
        </div>

        {/* Brand Dropdown (Always visible and synced to brands table) */}
        <div className="flex items-center gap-2.5 bg-slate-900 border border-slate-800 px-4 py-2 rounded-2xl shrink-0">
          <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Brand:</span>
          <select
            value={selectedBrandId}
            onChange={(e) => setSelectedBrandId(e.target.value)}
            className="bg-transparent text-sm text-white font-bold focus:outline-none cursor-pointer"
          >
            {brandList.map((b, idx) => (
              <option
                key={brandOptionKey(b, idx)}
                value={brandOptionValue(b)}
                disabled={isBrandProcessing(b) || isBrandFailed(b) || !b?.id}
                className="bg-slate-950 text-white font-medium"
              >
                {brandOptionLabel(b)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Brand Primary Website Banner & Status */}
      <div className="p-4 bg-slate-900/60 border border-slate-800 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
            <Globe className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
                Brand Primary Website (Your Social Agent):
              </span>
              <span className="text-xs font-bold text-white bg-slate-800 px-2 py-0.5 rounded-md">
                {selectedBrand?.name || 'Selected Brand'}
              </span>
            </div>
            <p className="text-sm font-mono text-emerald-400 font-semibold mt-0.5">
              {brandPrimaryWebsite ? (
                brandPrimaryWebsite
              ) : (
                <span className="text-amber-400 flex items-center gap-1 font-sans text-xs">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Not configured in Your Social Agent &gt; Brands. Please enter Primary Website URL first!
                </span>
              )}
            </p>
          </div>
        </div>

        {hasBrandWebsite && (
          <button
            type="button"
            onClick={() => setCustomDomain(cleanBrandWebsite)}
            className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 transition-all flex items-center gap-1.5 self-start sm:self-auto shrink-0"
          >
            <Check className="w-3.5 h-3.5" />
            Auto-fill Brand Website
          </button>
        )}
      </div>

      {/* Enterprise Security & Speed Highlights Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-slate-900/40 border border-slate-800/90 rounded-2xl p-4">
          <div className="w-9 h-9 rounded-xl bg-emerald-500/10 text-emerald-400 flex items-center justify-center mb-2.5">
            <Lock className="w-5 h-5" />
          </div>
          <h4 className="text-sm font-bold text-white mb-1">Free Lifetime SSL</h4>
          <p className="text-xs text-slate-400 leading-relaxed">
            {tGuide(
              'স্বয়ংক্রিয় 256-bit TLS 1.3 সার্টিফিকেট ও ইনস্ট্যান্ট auto-renewal। কোনো paid SSL লাগবে না।',
              'Automated 256-bit TLS 1.3 certificate with instant auto-renewal. No paid SSL needed.',
            )}
          </p>
        </div>

        <div className="bg-slate-900/40 border border-slate-800/90 rounded-2xl p-4">
          <div className="w-9 h-9 rounded-xl bg-blue-500/10 text-blue-400 flex items-center justify-center mb-2.5">
            <Zap className="w-5 h-5" />
          </div>
          <h4 className="text-sm font-bold text-white mb-1">Fast Global Cloud Network</h4>
          <p className="text-xs text-slate-400 leading-relaxed">
            {tGuide(
              'Social Agent-এর গ্লোবাল ও লোকাল ক্লাউড নেটওয়ার্ক ৯৯.৯৯% আপটাইমসহ আপনার স্টোর দ্রুত লোড করায়।',
              "Social Agent's interconnected global and local cloud server network serves your store at lightning speed with 99.99% uptime.",
            )}
          </p>
        </div>

        <div className="bg-slate-900/40 border border-slate-800/90 rounded-2xl p-4">
          <div className="w-9 h-9 rounded-xl bg-amber-500/10 text-amber-400 flex items-center justify-center mb-2.5">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <h4 className="text-sm font-bold text-white mb-1">Free Bot Protection</h4>
          <p className="text-xs text-slate-400 leading-relaxed">
            {tGuide(
              'Built-in WAF ও Bot Fight Mode স্প্যাম অর্ডার, ভুয়া চেকআউট ও ক্ষতিকর স্ক্র্যাপার ব্লক করে।',
              'Built-in WAF & Bot Fight Mode blocks spam orders, fake checkouts, and malicious scrapers.',
            )}
          </p>
        </div>

        <div className="bg-slate-900/40 border border-slate-800/90 rounded-2xl p-4">
          <div className="w-9 h-9 rounded-xl bg-purple-500/10 text-purple-400 flex items-center justify-center mb-2.5">
            <Flame className="w-5 h-5" />
          </div>
          <h4 className="text-sm font-bold text-white mb-1">Full DNS Security</h4>
          <p className="text-xs text-slate-400 leading-relaxed">
            {tGuide(
              'আলাদা DNS সিকিউরিটি সাবস্ক্রিপশন লাগে না। Enterprise Anycast DNS ও DNSSEC সম্পূর্ণ ফ্রি।',
              'No extra DNS security subscription required. Enterprise Anycast DNS & DNSSEC are included free.',
            )}
          </p>
        </div>
      </div>

      {/* Active Subdomain in the same site_settings row */}
      <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-emerald-400 uppercase tracking-wider">
                No-Code Active Subdomain (Same Brand Row)
              </span>
              {siteType && (
                <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-slate-800 text-cyan-300 border border-slate-700">
                  {siteType === 'edtech' ? 'EdTech' : siteType === 'ecommerce' ? 'E-Commerce' : siteType}
                </span>
              )}
            </div>
            <p className="text-lg font-bold text-white mt-1 font-mono">
              {currentSubdomain ? (
                currentSubdomain.includes('.') ? currentSubdomain : `${currentSubdomain}.socialagent.site`
              ) : (
                <span className="text-slate-500 text-sm">Will be linked automatically</span>
              )}
            </p>
            <p className="text-xs text-slate-400 mt-1">
              Custom Domain যুক্ত হলেও এই সাবডোমেনটি আপনার ডাটাবেস রো-তে সুরক্ষিত থাকবে।
            </p>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium border shrink-0 self-start sm:self-auto ${
              isSharedMode
                ? 'bg-amber-500/10 text-amber-300 border-amber-500/20'
                : !customDomain || domainStatus === 'none'
                ? 'bg-slate-800 text-slate-300 border-slate-700'
                : domainStatus === 'active' && (!sslStatus || sslStatus === 'active')
                ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                : 'bg-amber-500/10 text-amber-300 border-amber-500/20'
            }`}
          >
            {isSharedMode ? (
              <AlertTriangle className="w-3.5 h-3.5" />
            ) : domainStatus === 'active' && (!sslStatus || sslStatus === 'active') ? (
              <CheckCircle2 className="w-3.5 h-3.5" />
            ) : (
              <Info className="w-3.5 h-3.5" />
            )}
            {isSharedMode
              ? 'Edge status not verified here'
              : !customDomain || domainStatus === 'none'
              ? 'No custom domain connected'
              : domainStatus === 'active' && (!sslStatus || sslStatus === 'active')
              ? 'Active & SSL Secured'
              : `SSL: ${sslStatus || domainStatus}`}
          </span>
        </div>
      </div>

      {/* Connect Custom Domain Form */}
      <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-2">
          <h3 className="text-lg font-bold text-white">Connect Your Branded Custom Domain</h3>
          {cleanInputDomain && (
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              {isDomainMatching ? (
                <span className="text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-1 rounded-lg flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  100% Matches Brand Website
                </span>
              ) : (
                <span className="text-rose-400 bg-rose-500/10 border border-rose-500/20 px-2.5 py-1 rounded-lg flex items-center gap-1">
                  <AlertCircle className="w-3.5 h-3.5" />
                  Must match: {cleanBrandWebsite || 'Brand Primary URL'}
                </span>
              )}
            </div>
          )}
        </div>

        <p className="text-sm text-slate-400 mb-6">
          Enter your website domain (e.g. <span className="text-slate-300 font-mono">yourbrand.com</span>). Social Agent
          নিরাপত্তা নিশ্চিত করতে এটি অবশ্যই{' '}
          <strong className="text-white">Your Social Agent &gt; Brands</strong>-এর প্রাইমারি ওয়েবসাইটের সাথে ১০০% একই হতে হবে।
        </p>
        {isSharedMode && (
          <div className="mb-5 flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <span>Shared mode can read and save this client brand&apos;s <code className="font-mono">site_settings</code> row after the active grant is revalidated. Automatic domain provisioning, DNS/SSL verification, storage sync, and cache purge are disabled here because the shared grant does not cover them.</span>
          </div>
        )}

        <form onSubmit={handleSaveDomain} className="space-y-4">
          {/* Side-by-Side: Custom Domain & Origin URL with identical width (Equal columns) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 items-start">
            {/* 1. Custom Domain Input */}
            <div className="w-full space-y-1.5 min-w-0">
              <div className="flex items-center justify-between h-5">
                <label className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Custom Domain <span className="text-emerald-400">*</span></span>
                </label>
              </div>
              <input
                type="text"
                value={customDomain}
                onChange={(e) => setCustomDomain(e.target.value)}
                placeholder={cleanBrandWebsite ? cleanBrandWebsite : 'yourbrand.com'}
                title={customDomain || cleanBrandWebsite || 'Custom Domain'}
                className={`w-full h-[44px] bg-slate-950 border ${
                  cleanInputDomain && !isDomainMatching
                    ? 'border-rose-500 focus:border-rose-400 focus:ring-1 focus:ring-rose-500/30'
                    : cleanInputDomain && isDomainMatching
                    ? 'border-emerald-500 focus:border-emerald-400 focus:ring-1 focus:ring-emerald-500/30'
                    : 'border-slate-800 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500/30'
                } rounded-xl px-3.5 text-white placeholder:text-slate-600 focus:outline-none transition-all text-sm font-mono`}
              />
            </div>

            {/* 2. Origin URL Input: Same width as domain, initial height matches domain (44px), up to 3 lines max */}
            <div className="w-full space-y-1.5 min-w-0">
              <div className="flex items-center justify-between h-5">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Server className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <label className="text-xs font-semibold text-slate-300 truncate">Origin URL</label>
                  <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 border border-slate-700/60 shrink-0">
                    ঐচ্ছিক
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowOriginDetails(!showOriginDetails)}
                  className="text-[11px] text-emerald-400 hover:text-emerald-300 flex items-center gap-1 font-medium transition-colors hover:underline cursor-pointer shrink-0 ml-1"
                  title="Origin URL কী এবং কাদের প্রয়োজন বিস্তারিত জানুন"
                >
                  <HelpCircle className="w-3.5 h-3.5" />
                  <span>{showOriginDetails ? 'Hide' : 'Details'}</span>
                </button>
              </div>

              {/* Textarea: identical width (50% equal column), 44px initial height, wraps up to 3 lines, clips and shows ... if >3 lines */}
              <div className="relative">
                <textarea
                  ref={originTextareaRef}
                  rows={1}
                  value={originUrl}
                  onChange={(e) => setOriginUrl(e.target.value)}
                  placeholder="ঐচ্ছিক (নো-কোড ওয়েবসাইটের জন্য লাগবে না)"
                  title={originUrl || 'ঐচ্ছিক (নো-কোড ওয়েবসাইটের জন্য লাগবে না)'}
                  className="w-full h-[44px] min-h-[44px] max-h-[86px] bg-slate-950 border border-slate-800 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500/30 rounded-xl px-3.5 py-2.5 text-white placeholder:text-slate-600 focus:outline-none transition-all text-sm font-mono break-all resize-none overflow-hidden leading-relaxed pr-9"
                />
                {originUrl && (
                  <button
                    type="button"
                    onClick={() => setOriginUrl('')}
                    className="absolute top-2.5 right-2.5 text-slate-500 hover:text-slate-300 text-xs px-1.5 py-0.5 bg-slate-900 rounded border border-slate-800 transition-colors cursor-pointer z-10"
                    title="Clear Origin URL"
                  >
                    ✕
                  </button>
                )}
                {isOriginOverflowing && (
                  <span
                    className="absolute bottom-2 right-2 text-emerald-400 font-black tracking-widest text-xs bg-slate-900/95 px-2 py-0.5 rounded border border-slate-700 shadow-md pointer-events-none select-none z-10"
                    title="URL exceeds 3 lines (view truncated, full value preserved in system)"
                  >
                    ...
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Details / Explanation Box */}
          {showOriginDetails && (
            <div className="p-4 bg-slate-950/80 border border-emerald-500/30 rounded-xl text-xs space-y-3 text-slate-300 animate-in fade-in duration-200">
              <div className="flex items-center justify-between pb-2 border-b border-slate-800">
                <div className="flex items-center gap-2 font-bold text-emerald-400">
                  <Info className="w-4 h-4" />
                  <span>Origin URL কী এবং আপনার ব্র্যান্ডে কখন ব্যবহার করবেন?</span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowOriginDetails(false)}
                  className="text-slate-400 hover:text-white text-xs px-2 py-0.5 rounded hover:bg-slate-800"
                >
                  ✕ বন্ধ করুন
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs leading-relaxed">
                <div className="bg-slate-900/70 p-3 rounded-lg border border-slate-800">
                  <div className="font-semibold text-emerald-400 flex items-center gap-1.5 mb-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    No-Code ওয়েবসাইট (Social Agent হোস্টেড):
                  </div>
                  <p className="text-slate-400">
                    কোনো Origin URL দেওয়ার প্রয়োজন নেই (<strong>সম্পূর্ণ খালি রাখুন</strong>)। Social Agent-এর নিজস্ব হাই-স্পিড ইনফ্রাস্ট্রাকচার থেকেই সরাসরি আপনার ব্র্যান্ডের ওয়েবসাইট লাইভ পরিচালিত হয়।
                  </p>
                </div>

                <div className="bg-slate-900/70 p-3 rounded-lg border border-slate-800">
                  <div className="font-semibold text-emerald-400 flex items-center gap-1.5 mb-1.5">
                    <Server className="w-3.5 h-3.5" />
                    কাস্টম সাইট (WordPress, WooCommerce, Custom Site):
                  </div>
                  <p className="text-slate-400">
                    ক্রেতা বা ভিজিটররা যখন আপনার ব্র্যান্ডের ডোমেইনে (<strong className="text-white">{selectedBrand?.name || 'আপনার ব্র্যান্ড'}</strong>) প্রবেশ করবে, Social Agent সিস্টেম সেই ট্রাফিক আপনার মূল হোস্টিং সার্ভারে পাঠাতে এই <strong>Origin URL</strong> ব্যবহার করে (যেমন: আপনার cPanel হোস্টিং ডোমেইন বা সার্ভার লিংক)।
                  </p>
                </div>
              </div>

              <div className="text-[11px] text-slate-400 bg-slate-900/50 p-2.5 rounded-lg border border-slate-800 flex items-start gap-2">
                <Zap className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>
                  <strong>একত্রে অটো-সিঙ্ক:</strong> আপনি যখন নিচে <strong className="text-white">Save &amp; Connect Domain</strong>-এ ক্লিক করবেন অথবা ডোমেইন ভেরিফাই হবে, তখন ডোমেইনের সাথে এই Origin URL-ও একই সাথে আপনার ব্র্যান্ডের ডাটাবেজ (<code className="text-emerald-400 font-mono">site_settings</code>) এবং সিস্টেমে ফ্রেশভাবে সংরক্ষিত হয়ে যাবে।
                </span>
              </div>
            </div>
          )}

          {/* Form Action Row: Save & Connect Button */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            <div className="text-xs text-slate-400">
              {originUrl ? (
                <span className="flex items-center gap-1.5 text-emerald-300">
                  <Server className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span className="truncate max-w-xs md:max-w-md">Target: <code className="font-mono bg-slate-950 px-1.5 py-0.5 rounded border border-slate-800 text-[11px]">{originUrl}</code></span>
                </span>
              ) : (
                <span className="text-slate-500">
                  Origin URL খালি থাকলে নো-কোড Social Agent ইন্টারনাল রাউটিং সক্রিয় থাকবে।
                </span>
              )}
            </div>

            <button
              type="submit"
              disabled={saving || !isDomainMatching}
              className="px-6 py-3 bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-bold rounded-xl text-sm transition-all shadow-lg shadow-emerald-500/10 flex items-center justify-center gap-2 shrink-0 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
              Save &amp; Connect Domain
            </button>
          </div>

          {/* Validation Notice Box */}
          {cleanInputDomain && !isDomainMatching && (
            <div className="p-3 bg-rose-500/10 border border-rose-500/20 rounded-xl text-xs text-rose-300 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
              <div>
                <strong>ভুল ডোমেইন প্রবেশ করানো হয়েছে:</strong> আপনি দিয়েছেন{' '}
                <code className="font-mono text-white bg-rose-950/80 px-1.5 py-0.5 rounded">
                  {cleanInputDomain}
                </code>
                , কিন্তু <span className="font-bold">{selectedBrand?.name}</span> ব্র্যান্ডের প্রাইমারি ওয়েবসাইট হলো{' '}
                <code className="font-mono text-emerald-400 bg-slate-950 px-1.5 py-0.5 rounded">
                  {cleanBrandWebsite || 'খালি (Not Set)'}
                </code>
                । দুটি ১০০% এক না হলে সেভ করা সম্ভব নয়।
              </div>
            </div>
          )}

          {cfNotice && (
            <div
              className={`p-3 rounded-xl text-xs flex items-start gap-2 border ${
                cfNotice.tone === 'error'
                  ? 'bg-rose-500/10 border-rose-500/30 text-rose-200'
                  : cfNotice.tone === 'warning'
                  ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                  : 'bg-cyan-500/10 border-cyan-500/30 text-cyan-200'
              }`}
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{cfNotice.message}</span>
            </div>
          )}

          {/* Live Domain Status & Actions Card */}
          {customDomain && (
            <div className="mt-5 pt-4 border-t border-slate-800/80 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div
                    className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                      domainStatus === 'active'
                        ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                        : 'bg-amber-500/10 text-amber-400 border border-amber-500/20'
                    }`}
                  >
                    {domainStatus === 'active' ? <ShieldCheck className="w-5 h-5" /> : <AlertCircle className="w-5 h-5" />}
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
                        Social Agent Edge &amp; SSL Status:
                      </span>
                      {domainStatus === 'active' ? (
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Active &amp; TLS 1.3 SSL Live
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs font-bold text-amber-400 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded-full">
                          <RefreshCw className="w-3.5 h-3.5" />
                          {sslStatus ? `Pending (${sslStatus})` : 'DNS / SSL Pending'}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-400 mt-1">
                      {domainStatus === 'active'
                        ? `Your custom domain ${customDomain} is fully secured with TLS 1.3 and routed via Social Agent Enterprise Edge Engine.`
                        : `Add the CNAME (and any TXT/CNAME validation records below), then click Verify to activate your SSL certificate.`}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 self-start sm:self-auto shrink-0">
                  {domainStatus === 'active' ? (
                    <div className="px-3.5 py-2 bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 rounded-xl text-xs font-bold flex items-center gap-1.5 select-none shadow-sm">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Verified &amp; Live</span>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={handleVerifyDomain}
                      disabled={verifying || isSharedMode}
                      className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white border border-slate-700 rounded-xl text-xs font-bold transition-all flex items-center gap-2 disabled:opacity-50 cursor-pointer"
                      title={isSharedMode ? 'Unavailable in shared mode.' : undefined}
                    >
                      {verifying ? <RefreshCw className="w-3.5 h-3.5 animate-spin text-emerald-400" /> : <RefreshCw className="w-3.5 h-3.5 text-emerald-400" />}
                      {verifying ? 'Checking DNS...' : 'Verify DNS & SSL'}
                    </button>
                  )}

                  {!isSharedMode && (
                    <button
                      type="button"
                      onClick={() => setConfirmDisconnect((prev) => !prev)}
                      disabled={disconnecting}
                      className="px-3.5 py-2 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/30 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                    >
                      <Unlink className="w-3.5 h-3.5" />
                      Disconnect Domain
                    </button>
                  )}
                </div>
              </div>

              {confirmDisconnect && !isSharedMode && (
                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-rose-200">
                  <span>
                    Disconnect <code className="font-mono text-white">{customDomain}</code>? This removes the Custom Hostname from the Social Agent interconnected global and local cloud server network and clears the domain route so you can edit the Brand URL or delete the brand.
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setConfirmDisconnect(false)}
                      disabled={disconnecting}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleDisconnectDomain}
                      disabled={disconnecting}
                      className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                    >
                      {disconnecting && <RefreshCw className="w-3 h-3 animate-spin" />}
                      {disconnecting ? 'Disconnecting...' : 'Confirm Disconnect'}
                    </button>
                  </div>
                </div>
              )}

              <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800/80 text-xs text-slate-400 flex items-center gap-2">
                <Info className="w-4 h-4 text-cyan-400 shrink-0" />
                <span>Edge cache purge is managed automatically at the edge when your site content updates. Manual purge is not required.</span>
              </div>
            </div>
          )}
        </form>
      </div>

      {/* CNAME DNS Configuration Guide */}
      <div className="bg-slate-900/30 border border-slate-800/80 rounded-2xl p-6">
        <h3 className="text-sm font-bold text-white uppercase tracking-wider mb-4 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-emerald-400" />
          DNS Records Configuration (Point to Social Agent)
        </h3>
        <p className="text-xs text-slate-400 mb-4 leading-relaxed">
          Log in to your Domain provider (Namecheap, GoDaddy etc.) and add this CNAME record. All SSL
          certificates and bot protection will be provisioned automatically within minutes:
        </p>

        <div className="overflow-x-auto mb-6">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="pb-3 font-semibold">Record Type</th>
                <th className="pb-3 font-semibold">Host / Name</th>
                <th className="pb-3 font-semibold">Value / Target</th>
                <th className="pb-3 font-semibold">TTL</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/50 text-slate-300">
              <tr>
                <td className="py-3 font-mono text-emerald-400 font-bold">CNAME</td>
                <td className="py-3 font-mono">
                  <span className="inline-flex items-center gap-1.5">
                    @
                    <button
                      type="button"
                      onClick={() => copyToClipboard('@', 'cname_host')}
                      className="text-slate-500 hover:text-white p-0.5 rounded hover:bg-slate-800 transition-colors"
                      title="Copy Host"
                    >
                      <Copy className="w-3 h-3" />
                    </button>
                  </span>
                  <span className="text-[11px] text-slate-500 ml-1">(or subdomain)</span>
                </td>
                <td className="py-3 font-mono text-white">
                  <span className="inline-flex items-center gap-1.5">
                    cname.socialagent.site
                    <button
                      type="button"
                      onClick={() => copyToClipboard('cname.socialagent.site', 'cname_val')}
                      className="text-slate-500 hover:text-white p-0.5 rounded hover:bg-slate-800 transition-colors"
                      title="Copy Target"
                    >
                      <Copy className="w-3 h-3" />
                    </button>
                  </span>
                </td>
                <td className="py-3 font-mono text-slate-400">Automatic</td>
              </tr>
            </tbody>
          </table>
        </div>

        {(ownershipVerification || sslValidationRecords.length > 0) && (
          <div className="border-t border-slate-800/80 pt-5 mb-6">
            <h4 className="text-xs font-bold text-amber-300 uppercase tracking-wider mb-3 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-amber-400" />
              Ownership &amp; SSL Validation Records
            </h4>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="pb-2 font-semibold">Purpose</th>
                    <th className="pb-2 font-semibold">Type</th>
                    <th className="pb-2 font-semibold">Name / Host</th>
                    <th className="pb-2 font-semibold">Value / Target</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/50 text-slate-300">
                  {ownershipVerification && (
                    <tr>
                      <td className="py-2.5 text-amber-300 font-semibold">Ownership</td>
                      <td className="py-2.5 font-mono uppercase">{ownershipVerification.type}</td>
                      <td className="py-2.5 font-mono break-all">
                        <span className="inline-flex items-center gap-1.5">
                          {ownershipVerification.name}
                          <button type="button" onClick={() => copyToClipboard(ownershipVerification.name, 'own_name')} className="text-slate-500 hover:text-white p-0.5 rounded hover:bg-slate-800" title="Copy Name">
                            <Copy className="w-3 h-3" />
                          </button>
                        </span>
                      </td>
                      <td className="py-2.5 font-mono break-all text-white">
                        <span className="inline-flex items-center gap-1.5">
                          {ownershipVerification.value}
                          <button type="button" onClick={() => copyToClipboard(ownershipVerification.value, 'own_val')} className="text-slate-500 hover:text-white p-0.5 rounded hover:bg-slate-800" title="Copy Value">
                            <Copy className="w-3 h-3" />
                          </button>
                        </span>
                      </td>
                    </tr>
                  )}
                  {sslValidationRecords.map((rec, idx) => {
                    const isCname = Boolean(rec.cname && rec.cname_target);
                    const recType = isCname ? 'CNAME' : rec.txt_name ? 'TXT' : 'HTTP';
                    const recName = rec.cname || rec.txt_name || rec.http_url || '';
                    const recVal = rec.cname_target || rec.txt_value || rec.http_body || '';
                    return (
                      <tr key={`${recType}-${recName}-${idx}`}>
                        <td className="py-2.5 text-cyan-300 font-semibold">SSL DCV</td>
                        <td className="py-2.5 font-mono">{recType}</td>
                        <td className="py-2.5 font-mono break-all">
                          <span className="inline-flex items-center gap-1.5">
                            {recName}
                            <button type="button" onClick={() => copyToClipboard(recName, `ssl_name_${idx}`)} className="text-slate-500 hover:text-white p-0.5 rounded hover:bg-slate-800" title="Copy Name">
                              <Copy className="w-3 h-3" />
                            </button>
                          </span>
                        </td>
                        <td className="py-2.5 font-mono break-all text-white">
                          <span className="inline-flex items-center gap-1.5">
                            {recVal}
                            <button type="button" onClick={() => copyToClipboard(recVal, `ssl_val_${idx}`)} className="text-slate-500 hover:text-white p-0.5 rounded hover:bg-slate-800" title="Copy Value">
                              <Copy className="w-3 h-3" />
                            </button>
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Social Agent Business Email DNS Records */}
        <div className="border-t border-slate-800/80 pt-5 mt-6">
          <div className="flex items-center justify-between mb-3">
            <h4 className="text-xs font-bold text-white uppercase tracking-wider flex items-center gap-2">
              <Mail className="w-4 h-4 text-emerald-400" />
              Email Records (Required for Business Email)
            </h4>
            <span className="text-[10px] font-semibold text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full">
              Required for Email
            </span>
          </div>
          <p className="text-xs text-slate-400 mb-3 leading-relaxed">
            ইমেইল গ্রহণ (Receive) ও পাঠাতে (Send) আপনার ডোমেইনে এই রেকর্ডগুলো যুক্ত করুন:
          </p>
          <div className="overflow-x-auto mb-4">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="pb-2 font-semibold">Type</th>
                  <th className="pb-2 font-semibold">Host / Name</th>
                  <th className="pb-2 font-semibold">Mail Server / Value</th>
                  <th className="pb-2 font-semibold">Priority</th>
                  <th className="pb-2 font-semibold">TTL</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/50 text-slate-300">
                <tr>
                  <td className="py-2.5 font-mono text-emerald-400 font-bold">MX</td>
                  <td className="py-2.5 font-mono">
                    <span className="inline-flex items-center gap-1.5">
                      @
                      <button
                        type="button"
                        onClick={() => copyToClipboard('@', 'mx_host')}
                        className="text-slate-500 hover:text-white p-0.5 rounded hover:bg-slate-800 transition-colors"
                        title="Copy Host"
                      >
                        <Copy className="w-3 h-3" />
                      </button>
                    </span>
                  </td>
                  <td className="py-2.5 font-mono text-white font-semibold">
                    <span className="inline-flex items-center gap-1.5">
                      mx1.socialagent.site
                      <button
                        type="button"
                        onClick={() => copyToClipboard('mx1.socialagent.site', 'mx_val')}
                        className="text-slate-500 hover:text-white p-0.5 rounded hover:bg-slate-800 transition-colors"
                        title="Copy Target"
                      >
                        <Copy className="w-3 h-3" />
                      </button>
                    </span>
                  </td>
                  <td className="py-2.5 font-mono text-emerald-400 font-bold">
                    <span className="inline-flex items-center gap-1.5">
                      10
                      <button
                        type="button"
                        onClick={() => copyToClipboard('10', 'mx_prio')}
                        className="text-slate-500 hover:text-white p-0.5 rounded hover:bg-slate-800 transition-colors"
                        title="Copy Priority"
                      >
                        <Copy className="w-3 h-3" />
                      </button>
                    </span>
                  </td>
                  <td className="py-2.5 font-mono text-slate-400">Automatic</td>
                </tr>
                <tr>
                  <td className="py-2.5 font-mono text-emerald-400 font-bold">TXT</td>
                  <td className="py-2.5 font-mono">
                    <span className="inline-flex items-center gap-1.5">
                      @
                      <button
                        type="button"
                        onClick={() => copyToClipboard('@', 'txt_host')}
                        className="text-slate-500 hover:text-white p-0.5 rounded hover:bg-slate-800 transition-colors"
                        title="Copy Host"
                      >
                        <Copy className="w-3 h-3" />
                      </button>
                    </span>
                  </td>
                  <td className="py-2.5 font-mono text-slate-300">
                    <span className="inline-flex items-center gap-1.5">
                      v=spf1 include:relay.socialagent.site ~all
                      <button
                        type="button"
                        onClick={() => copyToClipboard('v=spf1 include:relay.socialagent.site ~all', 'txt_val')}
                        className="text-slate-500 hover:text-white p-0.5 rounded hover:bg-slate-800 transition-colors"
                        title="Copy Value"
                      >
                        <Copy className="w-3 h-3" />
                      </button>
                    </span>
                  </td>
                  <td className="py-2.5 font-mono text-slate-500">-</td>
                  <td className="py-2.5 font-mono text-slate-400">Automatic</td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Quick Location Note */}
          <div className="bg-slate-950/70 border border-slate-800/80 rounded-xl p-3 text-[11px] text-slate-300 space-y-1.5">
            <div>
              📌 <strong className="text-white">MX Record:</strong> Namecheap-এর ক্ষেত্রে পেজের নিচে <strong className="text-emerald-400">"Mail Settings"</strong> সেকশনে গিয়ে <strong className="text-white">Custom MX</strong> নির্বাচন করে বসান।
            </div>
            <div>
              📌 <strong className="text-white">CNAME &amp; TXT Record:</strong> সাধারণ <strong className="text-emerald-400">"Host Records"</strong> সেকশনে "Add New Record" ক্লিক করে বসান।
            </div>
          </div>
        </div>

        {/* Platform Specific Integration Tabs */}
        <div className="border-t border-slate-800/80 pt-5">
          <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider block mb-3">
            Supported Website Frameworks:
          </span>
          <div className="flex flex-wrap gap-2 mb-4">
            <button
              onClick={() => setActiveTab('wordpress')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                activeTab === 'wordpress'
                  ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30'
                  : 'bg-slate-950 text-slate-400 border border-slate-800 hover:text-white'
              }`}
            >
              WordPress / WooCommerce
            </button>
            <button
              onClick={() => setActiveTab('laravel')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                activeTab === 'laravel'
                  ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30'
                  : 'bg-slate-950 text-slate-400 border border-slate-800 hover:text-white'
              }`}
            >
              Laravel / PHP / Custom Stack
            </button>
            <button
              onClick={() => setActiveTab('nocode')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                activeTab === 'nocode'
                  ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30'
                  : 'bg-slate-950 text-slate-400 border border-slate-800 hover:text-white'
              }`}
            >
              Social Agent No-Code Website
            </button>
          </div>

          <div className="p-4 bg-slate-950 border border-slate-800/80 rounded-xl text-xs text-slate-300 leading-relaxed">
            {activeTab === 'wordpress' && (
              <p>
                <strong>WordPress / WooCommerce:</strong> You do not need to purchase separate SSL or WAF plugins. Once
                your domain CNAME points to Social Agent, your site benefits from Social Agent Shield DDoS bot protection and fast
                static caching automatically. Install the Social Agent WooCommerce plugin from Payments Hub to enable Dual
                Gateway checkout.
              </p>
            )}
            {activeTab === 'laravel' && (
              <p>
                <strong>Laravel / Custom Backend:</strong> Send checkout requests via REST API with your brand domain. Our
                edge servers protect your checkout URLs and routes from bot attacks, so your server never experiences
                traffic overload during flash sales.
              </p>
            )}
            {activeTab === 'nocode' && (
              <p>
                <strong>Social Agent No-Code Website:</strong> Hosted directly on our global edge network. Subdomain এবং
                Custom Domain উভয়ই আপনার একই ব্র্যান্ড রো-তে সিঙ্ক হয়ে থাকে। কাস্টম ডোমেইন পয়েন্ট করার সাথে সাথে এটি
                অটোমেটিক এসএসএল সার্টিফিকেটসহ লাইভ হয়ে যাবে।
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
