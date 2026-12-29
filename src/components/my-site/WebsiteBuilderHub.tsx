import React, { useState, useEffect } from 'react';
import { Globe, UploadCloud, ArrowRight, Code, Box, FolderGit2, Loader2, Plus, FileText, Server, AlertCircle, X, ShoppingCart, GraduationCap, Lock } from 'lucide-react';
import MySiteApp from "../../mysite/App";
import { supabase } from "./siteBridge";
import { getSiteSettings, saveSiteSettings } from "../../lib/siteStore";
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
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const [showHostingModal, setShowHostingModal] = useState(false);
  const [selectedSiteId, setSelectedSiteId] = useState('');

  // New state for brand logic
  const [brandSiteExists, setBrandSiteExists] = useState(false);
  const [subdomain, setSubdomain] = useState('');
  // Site type must be picked before Create/Initialize unlocks (ecommerce | edtech).
  const [siteType, setSiteType] = useState<'' | 'ecommerce' | 'edtech'>('');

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
    const findExistingSite = async () => {
      const ownerId = sharedContext?.clientId || user?.id;
      const brandId = sharedContext?.brandId || selectedBrand;
      if (!brandId || !ownerId) {
        setBrandSiteExists(false);
        setSelectedSiteId('');
        return;
      }

      try {
        await verifySharedAccess('view');
        // One KV document per brand (`section:site:{client}:{brand}:settings`). The Worker
        // also falls back to the legacy client-scoped document, so no extra lookup is needed.
        const result = await getSiteSettings({ clientId: ownerId, brandId });
        setBrandSiteExists(result.exists);
        setSelectedSiteId(result.exists ? String(result.settings?.id || brandId) : '');
      } catch (error: any) {
        setBrandSiteExists(false);
        setSelectedSiteId('');
        showToast(error?.message || 'Unable to verify Website Builder access.', 'error');
      }
    };
    findExistingSite();
  }, [selectedBrand, user?.id, sharedContext?.clientId, sharedContext?.brandId, sharedContext?.pageKey, isSharedMode]);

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

  const handleConfirmCreate = async () => {
    if (isSharedMode) {
      showToast('The client must initialize this website in Website Builder before a freelancer can manage it.', 'error');
      return;
    }
    if (!selectedBrand || (!user?.email && !isSharedMode)) return;
    if (!siteType) {
      showToast('Please select a site type (Ecommerce or EdTech) first.', 'error');
      return;
    }
    if (!subdomain.trim()) {
      showToast("Please enter a subdomain", "error");
      return;
    }

    setIsLoading(true);
    try {
      await verifySharedAccess('edit');
      const ownerId = sharedContext?.clientId || user.id;
      const brandId = sharedContext?.brandId || selectedBrand;
      // One KV document per brand — the Worker also mirrors the gatewayworker routing
      // record and the brand record in BRAND_KV.
      const created = await saveSiteSettings({
        id: brandId, // brand_id doubles as the site_settings id (1:1)
        client_id: ownerId,
        brand_id: brandId,
        owner_email: user?.email || null,
        subdomain: `${subdomain.trim().toLowerCase()}.socialagent.site`,
        project_type: 'create',
        site_type: siteType === 'edtech' ? 'digital' : 'ecommerce',
        site_name: brands.find((b: any) => b.id === selectedBrand)?.name || 'My No-Code Site',
        site_logo: '',
        primary_color: '#3b82f6',
        text_size: 'medium',
        show_default_home: true,
        default_home_content: 'Welcome to my site!',
        website_service_active: true,
        website_service_expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        service_status: 'active'
      }, { brandId, clientId: ownerId });

      setSelectedSiteId(String(created?.settings?.id || brandId));

      showToast("Website backend initialized successfully!", "success");
      setActiveView('no_code');
    } catch (error: any) {
      console.error("Error saving site_settings:", error);
      showToast(`Failed to initialize website creation: ${error.message || 'Unknown storage error'}.`, "error");
    } finally {
      setIsLoading(false);
    }
  };

  const handleManageSite = () => {
    setActiveView('no_code');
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
        <MySiteApp builderUser={user} activeSiteId={selectedSiteId || selectedBrand} sharedContext={sharedContext} onNavigateUpload={() => setActiveView('upload')} onBackToHub={() => setActiveView('hub')} />
      </div>
    );
  }

  if (activeView === 'brand_selection') {
    return (
      <div className="max-w-2xl mx-auto relative">
        {toastEl}
        <button onClick={() => setActiveView('hub')} className="text-slate-400 hover:text-white mb-6 flex items-center gap-2">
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

              {selectedBrand && brandSiteExists && (
                <div className="bg-emerald-500/10 border border-emerald-500/20 p-4 rounded-xl mb-4 text-emerald-400 text-sm flex items-center justify-center">
                  A website is already created for this brand.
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
                      onChange={(e) => setSubdomain(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
                      placeholder="my-shop"
                      className="w-full bg-slate-950 border border-r-0 border-slate-700 text-white rounded-l-lg px-4 py-3 focus:outline-none focus:border-cyan-500 transition-colors"
                    />
                    <div className="bg-slate-800 border border-l-0 border-slate-700 text-slate-400 px-4 py-3 rounded-r-lg whitespace-nowrap">
                      .socialagent.site
                    </div>
                  </div>
                </div>
              )}

              {brandSiteExists ? (
                <button
                  onClick={handleManageSite}
                  className="w-full bg-emerald-600 hover:bg-emerald-500 text-white px-6 py-3 rounded-lg font-bold transition-all flex justify-center items-center gap-2"
                >
                  Manage {brands.find((b: any) => b.id === selectedBrand)?.name || ''} Website
                </button>
              ) : (
                <button
                  disabled={!selectedBrand || !siteType || !subdomain || isLoading}
                  onClick={handleConfirmCreate}
                  title={!siteType ? 'Select a site type first' : undefined}
                  className="w-full bg-blue-600 hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-blue-600 text-white px-6 py-3 rounded-lg font-bold transition-all flex justify-center items-center gap-2"
                >
                  {!siteType ? <Lock className="w-4 h-4" /> : null}
                  Create & Open Builder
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
        <button onClick={() => setActiveView('hub')} className="text-slate-400 hover:text-white mb-6 flex items-center gap-2">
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
    <div className="max-w-5xl mx-auto relative">
      {toastEl}
      <div className="mb-10">
        <h1 className="text-3xl font-bold text-white mb-3">Website Builder Hub</h1>
        <p className="text-slate-400 max-w-2xl text-lg">
          Choose how you want to build your platform. Use our lightning-fast No-Code builder powered by Social Agent Cloud, or upload your own custom backend infrastructure.
        </p>
      </div>
      <div className="grid md:grid-cols-2 gap-6">
        {/* Option 1: No-Code */}
        <div
          onClick={() => setActiveView('brand_selection')}
          className="bg-slate-900 border border-slate-800 p-8 rounded-2xl cursor-pointer hover:border-cyan-500/50 hover:shadow-[0_0_30px_-5px_rgba(6,182,212,0.15)] transition-all group"
        >
          <div className="w-14 h-14 bg-cyan-500/10 rounded-xl flex items-center justify-center mb-6 group-hover:scale-110 transition-transform">
            <Globe className="w-7 h-7 text-cyan-400" />
          </div>
          <h2 className="text-2xl font-bold text-white mb-3">
            Build No-Code Website
          </h2>
          <p className="text-slate-400 mb-6 line-clamp-3">
            Create a professional storefront in minutes. Zero coding required. Hosted instantly on our global Social Agent Edge Network for infinite scalability.
          </p>
          <div className="flex items-center text-cyan-400 font-medium group-hover:gap-2 transition-all">
            Start Building <ArrowRight className="w-4 h-4 ml-1" />
          </div>
        </div>

        {/* Option 2: Hosting + Cloud VPS (normal merchant placeholder only) */}
        {!isSharedMode && <div
          onClick={() => setShowHostingModal(true)}
          className="bg-slate-900 border border-slate-800 p-8 rounded-2xl cursor-pointer hover:border-blue-500/50 hover:shadow-[0_0_30px_-5px_rgba(59,130,246,0.15)] transition-all group relative"
        >
          <div className="w-14 h-14 bg-blue-500/10 rounded-xl flex items-center justify-center mb-6 group-hover:scale-110 transition-transform">
            <Server className="w-7 h-7 text-blue-400" />
          </div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-blue-500/10 text-blue-400 border border-blue-500/20 text-[11px] font-semibold mb-2">
            WooCommerce, Laravel & All Custom Websites
          </div>
          <h2 className="text-2xl font-bold text-white mb-3">
            Hosting + Social Agent Cloud VPS
          </h2>
          <p className="text-slate-400 mb-6 line-clamp-3 text-sm leading-relaxed">
            Already have a WooCommerce, WordPress, Laravel, or custom backend? Deploy your code on our high-speed Social Agent Dedicated Hosting + Cloud VPS infrastructure with instant SSL and global CDN.
          </p>
          <div className="flex items-center text-blue-400 font-medium group-hover:gap-2 transition-all text-sm">
            Deploy on Cloud VPS <ArrowRight className="w-4 h-4 ml-1" />
          </div>
        </div>}
      </div>

      {/* Hosting + VPS Coming Soon Warning Modal */}
      {showHostingModal && (
        <div className="fixed inset-0 z-[99999] flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-slate-900 border border-slate-700/80 rounded-2xl p-6 sm:p-7 max-w-lg w-full shadow-2xl relative space-y-4">
            <button
              onClick={() => setShowHostingModal(false)}
              className="absolute top-4 right-4 p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400">
              <AlertCircle className="w-6 h-6" />
            </div>

            <div>
              <h3 className="text-lg font-bold text-white">
                Social Agent High-Speed Hosting + Cloud VPS
              </h3>
              <p className="text-xs text-amber-400 font-medium mt-0.5">
                WooCommerce, WordPress, Laravel & All Custom Websites
              </p>
            </div>

            <div className="p-4 bg-slate-950 border border-amber-500/30 rounded-xl text-slate-200 text-sm leading-relaxed space-y-2">
              <p className="font-semibold text-amber-300">
                প্রিয় মার্চেন্ট,
              </p>
              <p>
                খুব দ্রুতই আমাদের <strong>Social Agent Dedicated Hosting + Cloud VPS</strong> সার্ভিস পুরোদমে চালু হতে যাচ্ছে।
              </p>
              <p className="text-xs text-slate-300">
                খুব শীঘ্রই আপনি সরাসরি আপনার WooCommerce, WordPress, Laravel সহ যেকোনো কাস্টম সাইটের জিপ ফাইল এখানে ডিপ্লয় করতে পারবেন এবং ডেডিকেটেড হাই-স্পিড সার্ভারের সুবিধা উপভোগ করতে পারবেন।
              </p>
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <button
                onClick={() => setShowHostingModal(false)}
                className="px-5 py-2.5 bg-blue-600 hover:bg-blue-500 text-white font-bold rounded-xl text-sm transition-all"
              >
                বুঝেছি, ধন্যবাদ
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
