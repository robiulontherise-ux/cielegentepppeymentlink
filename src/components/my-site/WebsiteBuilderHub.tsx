import React, { useState, useEffect } from 'react';
import { Globe, UploadCloud, ArrowRight, Box, FolderGit2, Loader2, Plus, ShoppingCart, GraduationCap, Lock, AlertCircle, RefreshCw, CheckCircle2, ExternalLink, Trash2 } from 'lucide-react';
import MySiteApp from "../../mysite/App";
import { supabase } from "./siteBridge";
import { getSiteSettings, resolveOwnerId, saveSiteSettings } from "../../lib/siteStore";
import { brandCodeOf } from "../../lib/customHostname";
import { ncCreateSite, ncGetSite, ncRedeploySite } from "../../mysite/lib/nocodeAdmin";
import {
  brandOptionKey,
  brandOptionLabel,
  brandOptionValue,
  isBrandFailed,
  isBrandProcessing,
  pickReadyBrandId,
} from "../../lib/brandSelection";
import type { SharedDashboardPageContext } from "./types";

interface WebsiteBuilderHubProps {
  user: any;
  brands?: any[];
  selectedBrandId?: string;
  setSelectedBrandId?: (id: string) => void;
  sharedContext?: SharedDashboardPageContext;
}

const DEFAULT_EMPTY_BRANDS: any[] = [];

export default function WebsiteBuilderHub({
  user,
  brands: suppliedBrands = DEFAULT_EMPTY_BRANDS,
  selectedBrandId: sharedBrandId = '',
  setSelectedBrandId: setSharedBrandId,
  sharedContext,
}: WebsiteBuilderHubProps) {
  const isSharedMode = Boolean(sharedContext);
  const [activeView, setActiveView] = useState('hub'); // 'hub', 'brand_selection', 'no_code', 'upload'
  const [brands, setBrands] = useState<any[]>(isSharedMode ? [sharedContext!.brand] : suppliedBrands);
  const [localBrandId, setLocalBrandId] = useState('');
  const hasSharedBrandSetter = typeof setSharedBrandId === 'function';
  const selectedBrand = isSharedMode
    ? String(sharedContext!.brandId)
    : (hasSharedBrandSetter ? String(sharedBrandId || '') : localBrandId);
  const setSelectedBrand = (next: string | ((prev: string) => string)) => {
    if (isSharedMode) return;
    const resolved = typeof next === 'function' ? next(selectedBrand) : next;
    const value = resolved ? String(resolved) : '';
    setLocalBrandId(value);
    if (hasSharedBrandSetter) setSharedBrandId!(value);
  };
  const [isLoading, setIsLoading] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [isProvisioning, setIsProvisioning] = useState(false);
  const [isRedeploying, setIsRedeploying] = useState(false);
  const [isClearingBranding, setIsClearingBranding] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const [selectedSiteId, setSelectedSiteId] = useState('');

  // New state for brand logic
  const [brandSiteExists, setBrandSiteExists] = useState(false);
  const [existingSiteSettings, setExistingSiteSettings] = useState<any>(null);
  const [provisionState, setProvisionState] = useState<'unknown' | 'checking' | 'provisioned' | 'unprovisioned'>('unknown');
  const [provisionedUrl, setProvisionedUrl] = useState('');
  const [siteLoadError, setSiteLoadError] = useState('');
  const [createError, setCreateError] = useState('');
  const [subdomain, setSubdomain] = useState('');
  // Site type must be picked before Create/Initialize submits (ecommerce | edtech).
  const [siteType, setSiteType] = useState<'' | 'ecommerce' | 'edtech'>('');

  const normalizedSubdomain = subdomain.trim().toLowerCase();
  const isValidSubdomain = /^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])?$/.test(normalizedSubdomain);
  const subdomainError = subdomain.length > 0 && !isValidSubdomain
    ? 'Use 3–50 lowercase letters, numbers, or hyphens only (cannot start or end with a hyphen).'
    : '';

  const ownerId = resolveOwnerId(user, sharedContext);
  const activeBrandId = String(sharedContext?.brandId || selectedBrand || '').trim();
  const activeBrandObj = brands.find((b: any) => String(b?.id || '') === activeBrandId) || (isSharedMode ? sharedContext?.brand : null);
  const viewStorageKey = ownerId && activeBrandId ? `sa_wb_active_view:${ownerId.toLowerCase()}:${activeBrandId}` : '';

  const extractSubdomainPrefix = (value: any): string => {
    const raw = String(value || '').trim().toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '')
      .replace(/:\d+$/, '');
    if (!raw) return '';
    return raw.split('.')[0].replace(/[^a-z0-9-]/g, '');
  };

  const normalizeProvisionSiteType = (value: any): 'ecommerce' | 'edtech' => {
    const raw = String(value || '').trim().toLowerCase();
    return raw === 'edtech' || raw === 'digital' ? 'edtech' : 'ecommerce';
  };

  const changeActiveView = (nextView: string) => {
    setActiveView(nextView);
    if (!viewStorageKey) return;
    try {
      if (nextView === 'no_code' || nextView === 'brand_selection') {
        window.sessionStorage.setItem(viewStorageKey, nextView);
      } else {
        window.sessionStorage.removeItem(viewStorageKey);
      }
    } catch {
      // ignore storage errors
    }
  };

  const showToast = (message: string, type: 'success' | 'error') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 4000);
  };

  const verifySharedAccess = async (action: 'view' | 'edit') => {
    if (!sharedContext) return;
    if (sharedContext.pageKey !== 'website_builder' && sharedContext.pageKey !== '*') {
      throw new Error('This shared access grant is not valid for Website Builder.');
    }
    const { data: allowed, error } = await supabase.rpc('has_dashboard_page_access', {
      p_client_id: sharedContext.clientId,
      p_brand_id: sharedContext.brandId,
      p_page_key: 'website_builder',
      p_action: action,
    });
    if (error) throw error;
    if (allowed !== true) throw new Error(`Active shared ${action} access for Website Builder was not verified.`);
  };

  // Resolve existing sites created by either the current brand flow or the
  // earlier client-scoped flow, without changing any saved site content.
  useEffect(() => {
    let cancelled = false;
    const findExistingSite = async () => {
      if (!activeBrandId || !ownerId) {
        setBrandSiteExists(false);
        setExistingSiteSettings(null);
        setProvisionState('unknown');
        setProvisionedUrl('');
        setSelectedSiteId('');
        setSiteLoadError('');
        return;
      }

      setSiteLoadError('');
      setCreateError('');
      try {
        await verifySharedAccess('view');
        // One KV document per brand (`section:site:{client}:{brand}:settings`). The Worker
        // also falls back to the legacy client-scoped document, so no extra lookup is needed.
        const result = await getSiteSettings({ clientId: ownerId, brandId: activeBrandId });
        if (cancelled) return;
        const exists = result.exists === true;
        setBrandSiteExists(exists);
        setExistingSiteSettings(exists ? result.settings : null);
        setSelectedSiteId(exists ? String(result.settings?.brand_id || result.settings?.id || activeBrandId) : '');

        if (exists) {
          const fallbackBrandCode = brandCodeOf(activeBrandObj, String(result.settings?.brand_unique_code || ''));
          if (fallbackBrandCode) {
            setProvisionState('checking');
            try {
              const checkRes = await ncGetSite(fallbackBrandCode);
              if (!cancelled) {
                if (checkRes.ok && checkRes.data?.site) {
                  setProvisionState('provisioned');
                  setProvisionedUrl(String(checkRes.data.site.site_url || (checkRes.data.site.subdomain ? `https://${checkRes.data.site.subdomain}` : '')));
                } else if (checkRes.status === 404) {
                  setProvisionState('unprovisioned');
                  setProvisionedUrl('');
                } else {
                  setProvisionState('unknown');
                }
              }
            } catch {
              if (!cancelled) setProvisionState('unknown');
            }
          } else {
            setProvisionState('unknown');
          }
        } else {
          setProvisionState('unknown');
          setProvisionedUrl('');
        }

        if (exists && viewStorageKey) {
          try {
            const savedView = window.sessionStorage.getItem(viewStorageKey);
            if (savedView === 'no_code' || savedView === 'brand_selection') {
              setActiveView((prev) => (prev === 'hub' ? savedView : prev));
            }
          } catch {
            // ignore storage errors
          }
        }
      } catch (error: any) {
        if (cancelled) return;
        const statusLabel = error?.status ? ` (HTTP ${error.status})` : '';
        const message = `Could not check existing site${statusLabel}: ${error?.message || 'Unknown lookup error'}. You can still proceed to create.`;
        setSiteLoadError(message);
      }
    };
    findExistingSite();
    return () => {
      cancelled = true;
    };
  }, [activeBrandId, ownerId, viewStorageKey, sharedContext?.clientId, sharedContext?.brandId, sharedContext?.pageKey, isSharedMode, activeBrandObj?.brand_unique_code]);

  useEffect(() => {
    if (isSharedMode) {
      const nextBrands = suppliedBrands.length > 0 ? suppliedBrands : [sharedContext!.brand];
      setBrands((previous) => previous.length === nextBrands.length && previous[0]?.id === nextBrands[0]?.id ? previous : nextBrands);
      setLocalBrandId(String(sharedContext!.brandId));
      setIsLoading(false);
      return;
    }
    // Consume shared brands state lifted to Dashboard.jsx (no redundant /api/brands fetch).
    const nextBrands = Array.isArray(suppliedBrands) ? suppliedBrands : [];
    setBrands(nextBrands);
    const nextBrandId = pickReadyBrandId(nextBrands, selectedBrand);
    if (nextBrandId !== selectedBrand) setSelectedBrand(nextBrandId);
    setIsLoading(false);
  }, [activeView, isSharedMode, suppliedBrands, sharedContext?.brandId, selectedBrand]);

  const provisionSiteOnEdge = async ({
    brandCode,
    subPrefix,
    provSiteType,
    siteName,
  }: {
    brandCode: string;
    subPrefix: string;
    provSiteType: 'ecommerce' | 'edtech';
    siteName: string;
  }) => {
    const provRes = await ncCreateSite({
      brand_unique_code: brandCode,
      subdomain: subPrefix,
      site_type: provSiteType,
      siteName,
    });

    if (provRes.ok) {
      const site = provRes.data?.site;
      setProvisionState('provisioned');
      setProvisionedUrl(String(site?.site_url || (site?.subdomain ? `https://${site.subdomain}` : `https://${subPrefix}.socialagent.site`)));
      return { ok: true as const, alreadyExists: false, site };
    }

    // HTTP 409 WITH `site` means this brand is already provisioned in NC_POOL_STATE_KV -> safe to proceed.
    if (provRes.status === 409 && provRes.data?.site) {
      const site = provRes.data.site;
      setProvisionState('provisioned');
      setProvisionedUrl(String(site?.site_url || (site?.subdomain ? `https://${site.subdomain}` : `https://${subPrefix}.socialagent.site`)));
      return { ok: true as const, alreadyExists: true, site };
    }

    const statusLabel = provRes.status ? ` (HTTP ${provRes.status})` : '';
    const detail = provRes.data?.message || 'Subdomain is saved in settings — click Activate Subdomain to finish launching it.';
    setProvisionState('unprovisioned');
    return {
      ok: false as const,
      error: `Site provisioning failed${statusLabel}: ${detail}`,
    };
  };

  const handleConfirmCreate = async () => {
    setCreateError('');
    if (isSharedMode) {
      const msg = 'The client must initialize this website in Website Builder before a freelancer can manage it.';
      setCreateError(msg);
      showToast(msg, 'error');
      return;
    }
    const resolvedOwnerId = resolveOwnerId(user, sharedContext);
    const brandId = String(sharedContext?.brandId || selectedBrand || '').trim();
    if (!brandId) {
      const msg = 'Please select a ready brand before creating a website.';
      setCreateError(msg);
      showToast(msg, 'error');
      return;
    }
    if (!resolvedOwnerId) {
      const msg = 'Your account session is missing a user ID. Please sign in again and retry.';
      setCreateError(msg);
      showToast(msg, 'error');
      return;
    }
    const selectedBrandObj = brands.find((b: any) => String(b?.id || '') === brandId);
    const brandCode = brandCodeOf(selectedBrandObj, '');
    if (!brandCode) {
      const msg = 'This brand is missing a brand_unique_code. Wait for brand setup to finish before creating a site.';
      setCreateError(msg);
      showToast(msg, 'error');
      return;
    }
    if (!siteType) {
      const msg = 'Please select a site type (Ecommerce or EdTech) first.';
      setCreateError(msg);
      showToast(msg, 'error');
      return;
    }
    if (!normalizedSubdomain) {
      const msg = 'Please enter a subdomain prefix before clicking Create.';
      setCreateError(msg);
      showToast(msg, 'error');
      return;
    }
    if (!isValidSubdomain) {
      const msg = subdomainError || 'Please enter a valid subdomain prefix (3–50 lowercase letters, numbers, or hyphens).';
      setCreateError(msg);
      showToast(msg, 'error');
      return;
    }

    const siteName = selectedBrandObj?.name || 'My No-Code Site';
    setIsCreating(true);
    try {
      await verifySharedAccess('edit');

      // Re-check before writing: only open the existing site when lookup positively
      // confirms `exists === true`. If lookup fails or returns false, proceed safely.
      let existingCheck: any = null;
      try {
        existingCheck = await getSiteSettings({ clientId: resolvedOwnerId, brandId });
      } catch (lookupErr: any) {
        const statusLabel = lookupErr?.status ? ` (HTTP ${lookupErr.status})` : '';
        console.warn(`Pre-create site lookup failed${statusLabel}; proceeding with create.`, lookupErr);
      }
      if (existingCheck && existingCheck.ok !== false && existingCheck.exists === true && existingCheck.settings) {
        const saved = existingCheck.settings;
        setBrandSiteExists(true);
        setExistingSiteSettings(saved);
        setSelectedSiteId(String(saved?.brand_id || saved?.id || brandId));
        setSiteLoadError('');

        // Confirm edge provisioning before silently opening a potentially dead subdomain.
        const existingCode = brandCodeOf(selectedBrandObj, String(saved?.brand_unique_code || ''));
        const existingSub = extractSubdomainPrefix(saved?.subdomain) || normalizedSubdomain;
        const existingType = normalizeProvisionSiteType(saved?.site_type || siteType);
        const provResult = await provisionSiteOnEdge({
          brandCode: existingCode,
          subPrefix: existingSub,
          provSiteType: existingType,
          siteName: saved?.site_name || siteName,
        });
        if (!provResult.ok) {
          setCreateError(provResult.error);
          showToast(provResult.error, 'error');
          return;
        }
        setCreateError('');
        showToast(
          provResult.alreadyExists
            ? "Opened your existing provisioned website."
            : "Existing brand settings found and subdomain provisioned successfully!",
          "success",
        );
        changeActiveView('no_code');
        return;
      }

      // 1. Save brand-scoped KV settings (`section:site:{client}:{brand}:settings`).
      const created = await saveSiteSettings({
        id: brandId, // brand_id doubles as the site_settings id (1:1)
        client_id: resolvedOwnerId,
        brand_id: brandId,
        brand_unique_code: brandCode,
        owner_email: user?.email || null,
        subdomain: `${normalizedSubdomain}.socialagent.site`,
        project_type: 'create',
        site_type: siteType === 'edtech' ? 'digital' : 'ecommerce',
        site_name: siteName,
        site_logo: '',
        primary_color: '#3b82f6',
        text_size: 'medium',
        show_default_home: true,
        default_home_content: 'Welcome to my site!',
        website_service_active: true,
        website_service_expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        service_status: 'active'
      }, { brandId, clientId: resolvedOwnerId });

      const savedSettings = created?.settings || {
        brand_id: brandId,
        brand_unique_code: brandCode,
        subdomain: `${normalizedSubdomain}.socialagent.site`,
        site_type: siteType === 'edtech' ? 'digital' : 'ecommerce',
        site_name: siteName,
      };
      setBrandSiteExists(true);
      setExistingSiteSettings(savedSettings);
      setSelectedSiteId(String(savedSettings?.brand_id || savedSettings?.id || brandId));
      setSiteLoadError('');

      // 2. Provision the Client Worker, NC_POOL_STATE_KV entry, and zone route via Middle Worker.
      const provResult = await provisionSiteOnEdge({
        brandCode,
        subPrefix: normalizedSubdomain,
        provSiteType: siteType,
        siteName,
      });
      if (!provResult.ok) {
        setCreateError(provResult.error);
        showToast(provResult.error, 'error');
        return;
      }

      setCreateError('');
      showToast(
        provResult.alreadyExists
          ? "Website settings saved (subdomain was already provisioned)."
          : "Website created & subdomain provisioned successfully!",
        "success",
      );
      changeActiveView('no_code');
    } catch (error: any) {
      console.error("Error creating/provisioning site:", error);
      const statusLabel = error?.status ? ` (HTTP ${error.status})` : '';
      const serverMsg = error?.message || 'Unknown storage or network error';
      const msg = `Failed to create & provision website${statusLabel}: ${serverMsg}`;
      setCreateError(msg);
      showToast(msg, "error");
    } finally {
      setIsCreating(false);
    }
  };

  const handleRetryProvision = async () => {
    setCreateError('');
    if (isSharedMode) {
      const msg = 'The client must activate this subdomain from their own account.';
      setCreateError(msg);
      showToast(msg, 'error');
      return;
    }
    const brandId = String(sharedContext?.brandId || selectedBrand || '').trim();
    const selectedBrandObj = brands.find((b: any) => String(b?.id || '') === brandId);
    const brandCode = brandCodeOf(selectedBrandObj, String(existingSiteSettings?.brand_unique_code || ''));
    const subPrefix = extractSubdomainPrefix(existingSiteSettings?.subdomain) || normalizedSubdomain;
    const provSiteType = normalizeProvisionSiteType(existingSiteSettings?.site_type || siteType);
    const siteName = existingSiteSettings?.site_name || selectedBrandObj?.name || brandCode || 'My No-Code Site';

    if (!brandCode) {
      const msg = 'This brand is missing a brand_unique_code and cannot be provisioned yet.';
      setCreateError(msg);
      showToast(msg, 'error');
      return;
    }
    if (!/^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])?$/.test(subPrefix)) {
      const msg = 'Saved subdomain prefix must be 3–50 lowercase letters, numbers, or hyphens before activating.';
      setCreateError(msg);
      showToast(msg, 'error');
      return;
    }

    setIsProvisioning(true);
    try {
      const provResult = await provisionSiteOnEdge({
        brandCode,
        subPrefix,
        provSiteType,
        siteName,
      });
      if (!provResult.ok) {
        setCreateError(provResult.error);
        showToast(provResult.error, 'error');
        return;
      }
      showToast(
        provResult.alreadyExists
          ? `Subdomain ${subPrefix}.socialagent.site is already active!`
          : `Subdomain ${subPrefix}.socialagent.site activated successfully!`,
        'success',
      );
    } catch (error: any) {
      const msg = `Provisioning request failed: ${error?.message || 'Network error'}`;
      setProvisionState('unprovisioned');
      setCreateError(msg);
      showToast(msg, 'error');
    } finally {
      setIsProvisioning(false);
    }
  };

  const handleRedeploySite = async () => {
    setCreateError('');
    if (isSharedMode) {
      const msg = 'The client must update this site template from their own account.';
      setCreateError(msg);
      showToast(msg, 'error');
      return;
    }
    const brandId = String(sharedContext?.brandId || selectedBrand || '').trim();
    const selectedBrandObj = brands.find((b: any) => String(b?.id || '') === brandId);
    const brandCode = brandCodeOf(selectedBrandObj, String(existingSiteSettings?.brand_unique_code || ''));
    if (!brandCode) {
      const msg = 'This brand is missing a brand_unique_code and cannot be updated yet.';
      setCreateError(msg);
      showToast(msg, 'error');
      return;
    }

    setIsRedeploying(true);
    try {
      const res = await ncRedeploySite(brandCode);
      if (!res.ok) {
        const statusLabel = res.status ? ` (HTTP ${res.status})` : '';
        const detail = res.data?.message || 'Unable to update the site template right now.';
        const msg = `Site template update failed${statusLabel}: ${detail}`;
        setCreateError(msg);
        showToast(msg, 'error');
        return;
      }
      const siteUrl = String(res.data?.site?.site_url || '').trim();
      if (siteUrl) setProvisionedUrl(siteUrl);
      showToast('Site template updated successfully!', 'success');
    } catch (error: any) {
      const msg = `Site template update failed: ${error?.message || 'Network error'}`;
      setCreateError(msg);
      showToast(msg, 'error');
    } finally {
      setIsRedeploying(false);
    }
  };

  const handleClearBranding = async () => {
    setCreateError('');
    if (isSharedMode) {
      const msg = 'The client must clear branding and footer from their own account.';
      setCreateError(msg);
      showToast(msg, 'error');
      return;
    }
    const brandId = String(sharedContext?.brandId || selectedBrand || '').trim();
    const selectedBrandObj = brands.find((b: any) => String(b?.id || '') === brandId);
    const brandCode = brandCodeOf(selectedBrandObj, String(existingSiteSettings?.brand_unique_code || ''));
    if (!brandCode) {
      const msg = 'This brand is missing a brand_unique_code and cannot be cleared yet.';
      setCreateError(msg);
      showToast(msg, 'error');
      return;
    }

    setIsClearingBranding(true);
    try {
      const res = await ncRedeploySite(brandCode, { clearBranding: true });
      if (!res.ok) {
        const statusLabel = res.status ? ` (HTTP ${res.status})` : '';
        const detail = res.data?.message || 'Unable to clear branding and footer right now.';
        const msg = `Clear branding failed${statusLabel}: ${detail}`;
        setCreateError(msg);
        showToast(msg, 'error');
        return;
      }
      const siteUrl = String(res.data?.site?.site_url || '').trim();
      if (siteUrl) setProvisionedUrl(siteUrl);
      showToast('Branding & footer cleared and site redeployed cleanly!', 'success');
    } catch (error: any) {
      const msg = `Clear branding failed: ${error?.message || 'Network error'}`;
      setCreateError(msg);
      showToast(msg, 'error');
    } finally {
      setIsClearingBranding(false);
    }
  };

  const handleManageSite = () => {
    changeActiveView('no_code');
  };

  const toastEl = toast && (
    <div className={`fixed top-4 right-4 z-[9999] px-6 py-3 rounded-lg shadow-xl border font-medium flex items-center gap-2 transition-all animate-in fade-in slide-in-from-top-5 ${
      toast.type === 'success'
        ? 'bg-emerald-500 border-emerald-400 text-white shadow-emerald-500/20'
        : 'bg-red-500 border-red-400 text-white shadow-red-500/20'
    }`}>
      <div className={`w-2 h-2 rounded-full bg-white animate-pulse`} />
      {toast.message}
    </div>
  );

  if (activeView === 'no_code') {
    return (
      <div className="w-full bg-slate-950 rounded-2xl relative shadow-2xl border border-slate-800/80 overflow-hidden">
        {toastEl}
        <MySiteApp builderUser={ownerId ? { ...user, id: user?.id || ownerId, client_id: user?.client_id || ownerId } : user} activeSiteId={selectedSiteId || selectedBrand} sharedContext={sharedContext} onNavigateUpload={() => changeActiveView('upload')} onBackToHub={() => changeActiveView('hub')} />
      </div>
    );
  }

  if (activeView === 'brand_selection') {
    return (
      <div className="max-w-2xl mx-auto relative">
        {toastEl}
        <button onClick={() => changeActiveView('hub')} className="text-slate-400 hover:text-white mb-6 flex items-center gap-2">
          &larr; Back to Options
        </button>
        <div className="bg-slate-900 border border-slate-800 p-8 rounded-2xl flex flex-col items-center text-center">
          <Globe className="w-12 h-12 text-cyan-400 mb-4" />
          <h2 className="text-2xl font-bold text-white mb-2">Select Your Brand</h2>
          <p className="text-slate-400 mb-8">
            Choose the brand you want to create this website for. This will link your new No-Code site to your brand settings.
          </p>

          {isLoading ? (
            <div className="flex justify-center p-6"><Loader2 className="w-8 h-8 text-cyan-500 animate-spin" /></div>
          ) : (
            <div className="w-full max-w-md text-left">
              <label className="block text-sm font-medium text-slate-300 mb-2">Select Brand</label>
              <select
                value={selectedBrand}
                onChange={(e) => setSelectedBrand(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 text-white rounded-lg px-4 py-3 focus:outline-none focus:border-cyan-500 transition-colors mb-4"
              >
                {brands.length === 0 && <option value="">No brands found - please create one first</option>}
                {brands.map((brand: any, idx: number) => (
                  <option
                    key={brandOptionKey(brand, idx)}
                    value={brandOptionValue(brand)}
                    disabled={isBrandProcessing(brand) || isBrandFailed(brand) || !brand?.id}
                  >
                    {brandOptionLabel(brand)}
                  </option>
                ))}
              </select>

              {siteLoadError && (
                <div className="bg-amber-500/10 border border-amber-500/30 p-3.5 rounded-xl mb-4 text-amber-200 text-xs flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
                  <span>{siteLoadError}</span>
                </div>
              )}

              {selectedBrand && brandSiteExists && (
                <div className="bg-emerald-500/10 border border-emerald-500/20 p-4 rounded-xl mb-4 text-emerald-400 text-sm flex flex-col gap-2">
                  <div className="flex items-center justify-center gap-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>A website is already created for this brand.</span>
                  </div>
                  {provisionState === 'provisioned' && provisionedUrl && (
                    <a
                      href={provisionedUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs text-cyan-300 hover:text-cyan-200 underline inline-flex items-center justify-center gap-1"
                    >
                      <span>{provisionedUrl}</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                  {provisionState === 'unprovisioned' && (
                    <p className="text-xs text-amber-300 text-center">
                      Subdomain is saved in settings — click Activate Subdomain to finish launching it.
                    </p>
                  )}
                </div>
              )}

              {selectedBrand && !brandSiteExists && (
                <div className="mb-4">
                  <label className="block text-sm font-medium text-slate-300 mb-2">Site Type</label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => setSiteType('ecommerce')}
                      aria-pressed={siteType === 'ecommerce'}
                      className={`text-left p-4 rounded-xl border transition-all ${siteType === 'ecommerce'
                        ? 'border-cyan-500 bg-cyan-500/10 shadow-md shadow-cyan-500/10'
                        : 'border-slate-700 bg-slate-950 hover:border-slate-500'}`}
                    >
                      <div className="flex items-center gap-2 mb-1">
                        <ShoppingCart className={`w-4 h-4 ${siteType === 'ecommerce' ? 'text-cyan-400' : 'text-slate-400'}`} />
                        <span className="text-sm font-bold text-white">Ecommerce</span>
                      </div>
                      <p className="text-[11px] text-slate-400 leading-relaxed">
                        Dashboard buttons: <strong className="text-slate-300">Orders</strong>, <strong className="text-slate-300">Access</strong>.
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() => setSiteType('edtech')}
                      aria-pressed={siteType === 'edtech'}
                      className={`text-left p-4 rounded-xl border transition-all ${siteType === 'edtech'
                        ? 'border-indigo-500 bg-indigo-500/10 shadow-md shadow-indigo-500/10'
                        : 'border-slate-700 bg-slate-950 hover:border-slate-500'}`}
                    >
                      <div className="flex items-center gap-2 mb-1">
                        <GraduationCap className={`w-4 h-4 ${siteType === 'edtech' ? 'text-indigo-400' : 'text-slate-400'}`} />
                        <span className="text-sm font-bold text-white">EdTech</span>
                      </div>
                      <p className="text-[11px] text-slate-400 leading-relaxed">
                        Orders, Access, Classes, Live Class, Exams, Results + a public Products/Shop button.
                      </p>
                    </button>
                  </div>
                  {!siteType && (
                    <p className="text-[11px] text-amber-400 mt-2 flex items-center gap-1">
                      <Lock className="w-3 h-3" /> Select a site type to unlock the Create button.
                    </p>
                  )}
                </div>
              )}

              {selectedBrand && !brandSiteExists && (
                <div className="mb-4">
                  <label className="block text-sm font-medium text-slate-300 mb-2">Subdomain</label>
                  <div className="flex items-center">
                    <input
                      type="text"
                      value={subdomain}
                      onChange={(e) => {
                        setSubdomain(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''));
                        if (createError) setCreateError('');
                      }}
                      placeholder="my-shop"
                      aria-invalid={Boolean(subdomainError)}
                      className={`w-full bg-slate-950 border border-r-0 text-white rounded-l-lg px-4 py-3 focus:outline-none transition-colors ${subdomainError ? 'border-red-500/70 focus:border-red-400' : 'border-slate-700 focus:border-cyan-500'}`}
                    />
                    <div className="bg-slate-800 border border-l-0 border-slate-700 text-slate-400 px-4 py-3 rounded-r-lg whitespace-nowrap">
                      .socialagent.site
                    </div>
                  </div>
                  {subdomainError && (
                    <p className="text-[11px] text-red-400 mt-1.5 flex items-center gap-1">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{subdomainError}</span>
                    </p>
                  )}
                </div>
              )}

              {createError && (
                <div className="bg-red-500/10 border border-red-500/30 p-3.5 rounded-xl mb-4 text-red-300 text-xs flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
                  <span>{createError}</span>
                </div>
              )}

              {brandSiteExists ? (
                <div className="flex flex-col gap-2.5">
                  {!isSharedMode && provisionState !== 'provisioned' && (
                    <button
                      type="button"
                      disabled={isProvisioning || isRedeploying || provisionState === 'checking'}
                      onClick={handleRetryProvision}
                      className="w-full bg-amber-600 hover:bg-amber-500 disabled:opacity-50 disabled:cursor-not-allowed text-white px-6 py-2.5 rounded-lg font-bold transition-all flex justify-center items-center gap-2 text-sm"
                    >
                      {isProvisioning || provisionState === 'checking'
                        ? <Loader2 className="w-4 h-4 animate-spin" />
                        : <RefreshCw className="w-4 h-4" />}
                      {isProvisioning
                        ? 'Provisioning subdomain…'
                        : 'Retry Provision / Activate Subdomain'}
                    </button>
                  )}
                  {!isSharedMode && provisionState === 'provisioned' && (
                    <>
                      <button
                        type="button"
                        disabled={isRedeploying || isClearingBranding || isProvisioning}
                        onClick={handleRedeploySite}
                        className="w-full bg-slate-800 hover:bg-slate-700 border border-slate-600 disabled:opacity-50 disabled:cursor-not-allowed text-cyan-300 px-6 py-2.5 rounded-lg font-bold transition-all flex justify-center items-center gap-2 text-sm"
                      >
                        {isRedeploying
                          ? <Loader2 className="w-4 h-4 animate-spin" />
                          : <RefreshCw className="w-4 h-4" />}
                        {isRedeploying
                          ? 'Updating site template…'
                          : 'Update Site Template / Redeploy'}
                      </button>
                      <button
                        type="button"
                        disabled={isClearingBranding || isRedeploying || isProvisioning}
                        onClick={handleClearBranding}
                        className="w-full bg-slate-900 hover:bg-rose-950/60 border border-rose-500/40 disabled:opacity-50 disabled:cursor-not-allowed text-rose-300 px-6 py-2.5 rounded-lg font-bold transition-all flex justify-center items-center gap-2 text-sm"
                      >
                        {isClearingBranding
                          ? <Loader2 className="w-4 h-4 animate-spin" />
                          : <Trash2 className="w-4 h-4" />}
                        {isClearingBranding
                          ? 'Clearing branding & footer…'
                          : 'Clear Branding & Footer'}
                      </button>
                    </>
                  )}
                  <button
                    onClick={handleManageSite}
                    className="w-full bg-emerald-600 hover:bg-emerald-500 text-white px-6 py-3 rounded-lg font-bold transition-all flex justify-center items-center gap-2"
                  >
                    Manage {brands.find((b: any) => b.id === selectedBrand)?.name || ''} Website
                  </button>
                </div>
              ) : (
                <button
                  disabled={isCreating || !normalizedSubdomain || !isValidSubdomain}
                  onClick={handleConfirmCreate}
                  title={subdomainError || (!normalizedSubdomain ? 'Enter a subdomain prefix first' : undefined)}
                  className="w-full bg-blue-600 hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-blue-600 text-white px-6 py-3 rounded-lg font-bold transition-all flex justify-center items-center gap-2"
                >
                  {isCreating ? <Loader2 className="w-4 h-4 animate-spin" /> : (!siteType ? <Lock className="w-4 h-4" /> : null)}
                  {isCreating ? 'Creating & provisioning your site…' : 'Create & Open Builder'}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (activeView === 'upload') {
    return (
      <div className="max-w-5xl mx-auto">
        <button onClick={() => changeActiveView('hub')} className="text-slate-400 hover:text-white mb-6 flex items-center gap-2">
          &larr; Back to Options
        </button>

        <div className="space-y-6">
            <div className="flex items-center justify-between flex-wrap gap-4">
              <div>
                <h2 className="text-xl font-bold text-white flex items-center gap-2">
                  <Box className="w-5 h-5 text-fuchsia-400" />
                  App Hosting & BaaS (Social Agent Cloud Infrastructure)
                </h2>
                <p className="text-xs text-slate-400 mt-1 max-w-2xl">
                  Allow clients to upload their compiled frontend projects (React, Next.js, HTML/JS ZIP files).
                  They get a unique project ID to connect with your BaaS, and their uploaded files will be served via Social Agent Global Edge Network.
                </p>
              </div>
              <button
                onClick={() => showToast('New App Creation flow will be available soon.', 'info')}
                className="px-4 py-2.5 rounded-xl text-sm font-bold bg-fuchsia-600 hover:bg-fuchsia-500 text-white flex items-center gap-2 shadow-md shadow-fuchsia-600/20 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Create New Project</span>
              </button>
            </div>

            {/* Empty State / Coming Soon Mockup */}
            <div className="grid lg:grid-cols-2 gap-6">

              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 relative overflow-hidden group">
                <div className="absolute top-0 right-0 p-4 opacity-10 pointer-events-none">
                  <FolderGit2 className="w-32 h-32 text-fuchsia-500" />
                </div>

                <h3 className="text-lg font-bold text-white mb-2 relative z-10">Upload Compiled Frontend</h3>
                <p className="text-sm text-slate-400 mb-6 relative z-10 max-w-sm">
                  Clients upload their `dist` or `out` folder as a ZIP file. The system stores it in secure file storage.
                </p>

                <div className="border-2 border-dashed border-slate-700 bg-slate-800/50 rounded-xl p-8 text-center relative z-10 flex flex-col items-center justify-center hover:bg-slate-800/80 hover:border-fuchsia-500/50 transition-all cursor-pointer">
                  <UploadCloud className="w-10 h-10 text-slate-400 mb-3 group-hover:text-fuchsia-400 transition-colors" />
                  <p className="text-sm font-medium text-slate-200">Drag & Drop project ZIP here</p>
                  <p className="text-xs text-slate-500 mt-1">or click to browse</p>

                  <button className="mt-4 px-4 py-2 bg-slate-700 hover:bg-slate-600 text-white rounded-lg text-xs font-semibold transition-colors">
                    Select ZIP File
                  </button>
                </div>
              </div>

              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 flex flex-col">
                <h3 className="text-lg font-bold text-white mb-4">Hosted Projects</h3>

                <div className="flex-1 border border-slate-800 bg-slate-950/50 rounded-xl p-6 flex flex-col items-center justify-center text-center">
                  <Box className="w-12 h-12 text-slate-700 mb-3" />
                  <h4 className="text-slate-300 font-semibold text-sm">No projects hosted yet</h4>
                  <p className="text-xs text-slate-500 max-w-[250px] mt-2">
                    Create a project and generate a Project ID for a client so they can connect their frontend.
                  </p>
                </div>
              </div>

            </div>

            <div className="bg-fuchsia-950/30 border border-fuchsia-900/50 rounded-2xl p-5">
              <h4 className="text-sm font-bold text-fuchsia-300 mb-2">Site Data API (For Clients)</h4>
              <p className="text-xs text-fuchsia-200/70 mb-4">
                Client apps store their data in secure storage through the Site Section service — no database, no keys in the browser.
              </p>
              <div className="bg-slate-950 p-4 rounded-xl border border-slate-800">
                <pre className="text-xs text-slate-300 overflow-x-auto">
{`// Example Client Next.js Connection (same-origin session cookie)
const res = await fetch('/api/site/write/posts', {
  method: 'POST',
  credentials: 'same-origin',
  headers: { 'content-type': 'application/json', 'x-requested-with': 'sa-section' },
  body: JSON.stringify({
    brand_id: 'your-brand-id',
    title: 'Hello',
    slug: 'hello',
    category_slug: 'general'
  })
})
const { row } = await res.json()`}
                </pre>
              </div>
            </div>
          </div>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto relative">
      {toastEl}
      <div className="mb-10">
        <h1 className="text-3xl font-bold text-white mb-3">Website Builder Hub</h1>
        <p className="text-slate-400 max-w-2xl text-lg">
          Build and manage your brand&apos;s storefront with our lightning-fast No-Code builder powered by Social Agent Cloud.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-6">
        {/* No-Code Website Builder */}
        <div
          onClick={() => changeActiveView('brand_selection')}
          className="bg-slate-900 border border-slate-800 p-8 sm:p-10 rounded-2xl cursor-pointer hover:border-cyan-500/50 hover:shadow-[0_0_30px_-5px_rgba(6,182,212,0.15)] transition-all group"
        >
          <div className="w-14 h-14 bg-cyan-500/10 rounded-xl flex items-center justify-center mb-6 group-hover:scale-110 transition-transform">
            <Globe className="w-7 h-7 text-cyan-400" />
          </div>
          <h2 className="text-2xl font-bold text-white mb-3">
            Build No-Code Website
          </h2>
          <p className="text-slate-400 mb-6 max-w-2xl">
            Create a professional storefront in minutes. Zero coding required. Hosted instantly on our global Social Agent Edge Network for infinite scalability.
          </p>
          <div className="flex items-center text-cyan-400 font-medium group-hover:gap-2 transition-all">
            Start Building <ArrowRight className="w-4 h-4 ml-1" />
          </div>
        </div>
      </div>
    </div>
  );
}
