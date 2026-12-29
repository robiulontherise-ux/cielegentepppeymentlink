import React, { useState, useEffect, useCallback } from 'react';
import {
  Bot,
  Sparkles,
  Save,
  Code2,
  Copy,
  KeyRound,
  Zap,
  Sliders,
  Send,
  RefreshCw,
  Eye,
  ShieldCheck,
  ShoppingBag,
  Globe,
  CheckCircle2,
  Gauge,
} from 'lucide-react';
import { showToast } from "./siteBridge";
import { supabase } from "./siteBridge";
import { getAgentConfig, saveAgentConfig } from "../../lib/siteStore";
import {
  brandOptionKey,
  brandOptionLabel,
  brandOptionValue,
  isBrandFailed,
  isBrandProcessing,
  pickReadyBrandId,
} from "../../lib/brandSelection";
import type { SharedDashboardPageContext } from "./types";

interface WebCustomAgentProps {
  user: any;
  brands?: any[];
  selectedBrandId?: string;
  setSelectedBrandId?: (id: string) => void;
  sharedContext?: SharedDashboardPageContext;
}

const CSRF_HEADERS = { 'x-requested-with': 'sa-section' };

async function readApi(path: string, query: Record<string, string> = {}) {
  const url = new URL(path, window.location.origin);
  Object.entries(query).forEach(([key, value]) => {
    if (value) url.searchParams.set(key, value);
  });
  const response = await fetch(url.toString(), {
    credentials: 'same-origin',
    headers: { accept: 'application/json', ...CSRF_HEADERS },
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || data.ok === false) {
    throw new Error(data?.message || data?.error || 'The request was rejected.');
  }
  return data;
}

async function writeApi(path: string, body: any = {}) {
  const response = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { accept: 'application/json', 'content-type': 'application/json', ...CSRF_HEADERS },
    body: JSON.stringify(body || {}),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || data.ok === false) {
    throw new Error(data?.message || data?.error || 'The request was rejected.');
  }
  return data;
}

export default function WebCustomAgent({
  user,
  brands = [],
  selectedBrandId: sharedBrandId = '',
  setSelectedBrandId: setSharedBrandId,
  sharedContext,
}: WebCustomAgentProps) {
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
  const [mode, setMode] = useState<'nocode' | 'custom'>('nocode');
  const [enabled, setEnabled] = useState(true);
  const [agentName, setAgentName] = useState('Maya - Sales Executive');
  const [welcomeMessage, setWelcomeMessage] = useState('স্বাগতম! আমি কীভাবে আপনাকে সাহায্য করতে পারি? যেকোনো প্রোডাক্ট বা অর্ডারের বিষয়ে জানতে মেসেজ করুন।');
  const [agentPrompt, setAgentPrompt] = useState('You are an intelligent, friendly e-commerce sales assistant for this storefront. Help customers find products, answer price inquiries, suggest popular items, and share instant checkout payment links. Always reply in the customer\'s preferred language (Bengali or English).');
  const [themeColor, setThemeColor] = useState('#10b981');
  const [widgetPosition, setWidgetPosition] = useState<'right' | 'left'>('right');
  const [autoSendPaymentLink, setAutoSendPaymentLink] = useState(true);
  const [orderTrackingSupport, setOrderTrackingSupport] = useState(true);
  const [saving, setSaving] = useState(false);

  // Live AI Reply Credit wallet + the Custom Website API key.
  const [credits, setCredits] = useState<any>(null);
  const [creditsError, setCreditsError] = useState('');
  const [keyInfo, setKeyInfo] = useState<any>(null);
  const [newApiKey, setNewApiKey] = useState('');
  const [keyBusy, setKeyBusy] = useState(false);
  const [copied, setCopied] = useState('');

  const [chatMessages, setChatMessages] = useState<Array<{ sender: 'agent' | 'user'; text: string; link?: string }>>([
    { sender: 'agent', text: 'স্বাগতম! আমি কীভাবে আপনাকে সাহায্য করতে পারি? যেকোনো প্রোডাক্ট বা অর্ডারের বিষয়ে জানতে মেসেজ করুন।' }
  ]);
  const [testInput, setTestInput] = useState('');

  const brandId = sharedContext?.brandId || selectedBrandId;
  const ownerId = sharedContext?.clientId || user?.id;
  const selectedBrand = (brands || []).find((brand) => String(brand?.id) === String(brandId));
  const brandCode = String(selectedBrand?.brand_unique_code || selectedBrand?.brand_code || '');
  const embedScript = String(
    newApiKey ? '' : (keyInfo?.embed_script || '')
  ) || (keyInfo?.key?.public_id
    ? `<script async src="https://socialagent.site/api/web-agent/widget.js?key=${keyInfo.key.public_id}"></script>`
    : '');

  useEffect(() => {
    if (isSharedLocked) {
      setLocalBrandId(String(sharedContext!.brandId));
      return;
    }
    const nextBrandId = pickReadyBrandId(brands, selectedBrandId);
    if (nextBrandId !== selectedBrandId) setSelectedBrandId(nextBrandId);
  }, [brands, selectedBrandId, isSharedLocked, sharedContext?.brandId]);

  useEffect(() => {
    const loadConfig = async () => {
      if (!ownerId || !brandId) return;
      try {
        if (sharedContext) {
          if (sharedContext.pageKey !== 'web_custom_agent' || sharedContext.brandId !== brandId || sharedContext.clientId !== ownerId) {
            throw new Error('The shared Web Custom Agent context is invalid.');
          }
          const { data: allowed, error: accessError } = await supabase.rpc('has_dashboard_page_access', {
            p_client_id: sharedContext.clientId,
            p_brand_id: sharedContext.brandId,
            p_page_key: 'web_custom_agent',
            p_action: 'view'
          });
          if (accessError) throw accessError;
          if (allowed !== true) throw new Error('Active shared access for Web Custom Agent was not verified.');
        }
        const stored = await getAgentConfig({ brandId, clientId: ownerId, agentType: 'web' });
        const p: any = stored.exists ? stored.config : null;
        if (!p) return;
        if (p.enabled !== undefined) setEnabled(p.enabled !== false);
        if (p.agentName) setAgentName(p.agentName);
        if (p.welcomeMessage) setWelcomeMessage(p.welcomeMessage);
        if (p.agentPrompt) setAgentPrompt(p.agentPrompt);
        if (p.themeColor) setThemeColor(p.themeColor);
        if (p.widgetPosition) setWidgetPosition(p.widgetPosition);
        if (p.autoSendPaymentLink !== undefined) setAutoSendPaymentLink(p.autoSendPaymentLink);
        if (p.orderTrackingSupport !== undefined) setOrderTrackingSupport(p.orderTrackingSupport);
      } catch (e: any) {
        showToast(e?.message || 'Failed to load Web Custom Agent configuration.', 'error');
      }
    };
    void loadConfig();
  }, [user?.id, selectedBrandId, brandId, ownerId, sharedContext]);

  const loadCredits = useCallback(async () => {
    if (!brandCode) {
      setCredits(null);
      setCreditsError('This brand has no brand_unique_code yet.');
      return;
    }
    try {
      const data = await readApi('/api/ai/credits', { brand: brandCode });
      setCredits(data.credits || null);
      setCreditsError('');
    } catch (e: any) {
      setCredits(null);
      setCreditsError(e?.message || 'AI credits are unavailable.');
    }
  }, [brandCode]);

  const loadKey = useCallback(async () => {
    if (!brandId) return;
    try {
      const data = await readApi('/api/site/read/web-agent-key', { brand_id: brandId });
      setKeyInfo(data);
    } catch {
      setKeyInfo({ exists: false, registered_hostnames: [], key: { exists: false } });
    }
  }, [brandId]);

  useEffect(() => { void loadCredits(); }, [loadCredits]);
  useEffect(() => { void loadKey(); }, [loadKey]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ownerId || !brandId) {
      showToast('Select a brand before saving the Web Custom Agent.', 'error');
      return;
    }
    if (sharedContext && !sharedContext.actions.includes('edit')) {
      showToast('This shared Web Custom Agent page is view-only.', 'error');
      return;
    }
    setSaving(true);
    try {
      if (sharedContext) {
        if (sharedContext.pageKey !== 'web_custom_agent' || sharedContext.brandId !== brandId || sharedContext.clientId !== ownerId) {
          throw new Error('The shared Web Custom Agent context is invalid.');
        }
        const { data: allowed, error: accessError } = await supabase.rpc('has_dashboard_page_access', {
          p_client_id: sharedContext.clientId,
          p_brand_id: sharedContext.brandId,
          p_page_key: 'web_custom_agent',
          p_action: 'edit'
        });
        if (accessError) throw accessError;
        if (allowed !== true) throw new Error('Active shared edit access for Web Custom Agent was not verified.');
      }
      await saveAgentConfig({
        enabled,
        agentName,
        welcomeMessage,
        agentPrompt,
        themeColor,
        widgetPosition,
        autoSendPaymentLink,
        orderTrackingSupport
      }, { brandId, clientId: ownerId, agentType: 'web' });
      showToast(enabled ? 'Web Agent saved — live on all No-Code pages.' : 'Web Agent saved — OFF (nothing renders).', 'success');
      await loadKey();
    } catch (saveError: any) {
      showToast(saveError?.message || 'Failed to save Web Custom Agent configuration.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleKeyAction = async (rotate: boolean) => {
    if (!brandId) return;
    if (sharedContext && !sharedContext.actions.includes('edit')) {
      showToast('This shared page is view-only.', 'error');
      return;
    }
    setKeyBusy(true);
    try {
      const data = await writeApi(
        rotate ? '/api/site/write/web-agent-key/rotate' : '/api/site/write/web-agent-key',
        { brand_id: brandId },
      );
      if (data.api_key) setNewApiKey(data.api_key);
      await loadKey();
      showToast(rotate ? 'New API key issued — the old key is revoked.' : 'API key ready.', 'success');
    } catch (error: any) {
      showToast(error?.message || 'The web agent key request failed.', 'error');
    } finally {
      setKeyBusy(false);
    }
  };

  const copyText = async (value: string, label: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      showToast(`${label} copied.`, 'success');
      setTimeout(() => setCopied(''), 2000);
    } catch {
      showToast('Copy failed — select the text manually.', 'error');
    }
  };

  const handleSendMessage = (e: React.FormEvent) => {
    e.preventDefault();
    if (!testInput.trim()) return;
    const userText = testInput.trim();
    setChatMessages((prev) => [...prev, { sender: 'user', text: userText }]);
    setTestInput('');
    setTimeout(() => {
      const lower = userText.toLowerCase();
      let reply = 'ধন্যবাদ! আমাদের স্টোরে আপনার জন্য প্রোডাক্ট পাওয়া যাবে। আপনি কি অর্ডার নিশ্চিত করতে চান?';
      let link: string | undefined;
      if (lower.includes('price') || lower.includes('দাম') || lower.includes('cost')) {
        reply = 'সঠিক দাম ও স্টক আমাদের ক্যাটালগ থেকে সরাসরি দেখানো হয়।';
      } else if (lower.includes('order') || lower.includes('অর্ডার') || lower.includes('buy') || lower.includes('কিনব')) {
        reply = 'অর্ডার করতে নিচের পেমেন্ট লিংকে ক্লিক করুন।';
        if (autoSendPaymentLink && brandCode) link = `https://checkout.socialagent.site/pay/${encodeURIComponent(brandCode)}/demo?s=1`;
      } else if (lower.includes('delivery') || lower.includes('ডেলিভারি')) {
        reply = 'ডেলিভারি সাধারণত ঢাকায় ২৪ ঘন্টা ও ঢাকার বাইরে ৪৮–৭২ ঘণ্টায় পৌঁছে যায়।';
      }
      setChatMessages((prev) => [...prev, { sender: 'agent', text: reply, link }]);
    }, 400);
  };

  return (
    <div className="max-w-5xl space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-white flex items-center gap-2">
            <Bot className="w-6 h-6 text-emerald-400" />
            Web Custom Agent
          </h2>
          <p className="text-slate-400 text-sm mt-1">
            One AI sales agent for your No-Code site and your own website — answers questions, shows real
            products and sends signed <code className="text-emerald-300">?s=1</code> payment links.
          </p>
        </div>
        {brands && brands.length > 1 && (
          <div className="flex items-center gap-2 bg-slate-900 border border-slate-800 px-3 py-1.5 rounded-xl">
            <span className="text-xs text-slate-400">Brand:</span>
            <select
              value={selectedBrandId}
              onChange={(e) => setSelectedBrandId(e.target.value)}
              className="bg-transparent text-sm text-white font-medium focus:outline-none cursor-pointer"
            >
              {brands.map((b, idx) => (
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
          </div>
        )}
      </div>

      {/* Mode tabs */}
      <div className="flex flex-wrap gap-2">
        {[
          { id: 'nocode' as const, label: 'No-Code Website', icon: <Sparkles className="w-3.5 h-3.5" /> },
          { id: 'custom' as const, label: 'Custom Website', icon: <Code2 className="w-3.5 h-3.5" /> },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setMode(tab.id)}
            className={`px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all ${
              mode === tab.id
                ? 'bg-emerald-500 text-slate-950 font-bold shadow-lg shadow-emerald-500/10'
                : 'bg-slate-900/60 border border-slate-800 text-slate-400 hover:text-white hover:border-slate-700'
            }`}
          >
            {tab.icon}
            {tab.label}
          </button>
        ))}
      </div>

      {/* Live AI Reply Credit wallet */}
      <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Gauge className="w-4 h-4 text-emerald-400" />
            <h3 className="text-sm font-bold text-white">AI Reply Credits</h3>
            {credits && (
              <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                credits.credits <= 0
                  ? 'bg-red-500/15 text-red-300 border-red-500/30'
                  : credits.credits <= (credits.low_threshold || 200)
                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                    : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
              }`}>
                {credits.state}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => void loadCredits()}
            className="text-xs text-emerald-400 hover:text-emerald-300 font-semibold inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>
        {credits ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4">
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
              <p className="text-[11px] text-slate-400">Credits left</p>
              <p className="text-lg font-bold text-white">{Number(credits.credits).toLocaleString()}</p>
            </div>
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
              <p className="text-[11px] text-slate-400">Replies used</p>
              <p className="text-lg font-bold text-white">{Number(credits.lifetime_used || 0).toLocaleString()}</p>
            </div>
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
              <p className="text-[11px] text-slate-400">Top-ups</p>
              <p className="text-lg font-bold text-white">{Number(credits.topups || 0)}</p>
            </div>
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
              <p className="text-[11px] text-slate-400">৳{credits.topup_amount_bdt} adds</p>
              <p className="text-lg font-bold text-emerald-300">+{Number(credits.topup_credits || 3000).toLocaleString()}</p>
            </div>
          </div>
        ) : (
          <p className="text-xs text-slate-400 mt-3">
            {creditsError || 'Loading the live credit wallet…'} Every brand starts with{' '}
            <span className="text-emerald-300 font-semibold">3,000 free replies</span>.
          </p>
        )}
      </div>

      {mode === 'nocode' && (
        <div className="p-4 bg-emerald-500/5 border border-emerald-500/25 rounded-2xl flex items-start gap-3">
          <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
          <div>
            <p className="text-sm font-semibold text-white">No script needed — automatically live on all pages</p>
            <p className="text-xs text-slate-400 mt-1">
              The floating AI button (Text + Voice + product cards) is rendered by your No-Code Worker on every
              page when the service is ON, the hostname matches and credits are above 0. Turn it OFF below and
              nothing is rendered at all.
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Settings (7 cols) */}
        <div className="lg:col-span-7 space-y-6">
          <form onSubmit={handleSave} className="space-y-6">
            <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 space-y-4">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Sliders className="w-4 h-4 text-emerald-400" />
                Agent Status & Identity
              </h3>

              <label className="flex items-center justify-between p-3.5 bg-slate-950 border border-slate-800/80 rounded-xl cursor-pointer hover:border-slate-700 transition-colors">
                <div>
                  <p className="text-sm font-semibold text-white">AI Agent ON</p>
                  <p className="text-xs text-slate-400">
                    OFF means nothing is rendered (No-Code pages + the custom widget both stop).
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                  className="w-4 h-4 accent-emerald-500 rounded cursor-pointer"
                />
              </label>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">Agent Display Name</label>
                <input
                  type="text"
                  value={agentName}
                  onChange={(e) => setAgentName(e.target.value)}
                  placeholder="e.g. Maya - Sales Executive"
                  className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">Welcome Greeting</label>
                <textarea
                  rows={2}
                  value={welcomeMessage}
                  onChange={(e) => setWelcomeMessage(e.target.value)}
                  placeholder="Welcome message shown to visitors"
                  className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl p-3 text-white placeholder:text-slate-600 text-sm focus:outline-none resize-none"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1.5">Extra Brand Instructions</label>
                <textarea
                  rows={3}
                  value={agentPrompt}
                  onChange={(e) => setAgentPrompt(e.target.value)}
                  placeholder="Tone, sales behaviour, return policy…"
                  className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl p-3 text-white placeholder:text-slate-600 text-xs font-mono focus:outline-none resize-none leading-relaxed"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  The agent never writes a price or a URL itself — the Worker attaches the real catalog price,
                  stock, image, Gadget authenticity and the signed <code>?s=1</code> link.
                </p>
              </div>
            </div>

            <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 space-y-4">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Zap className="w-4 h-4 text-emerald-400" />
                Sales & Checkout Automations
              </h3>
              <label className="flex items-center justify-between p-3.5 bg-slate-950 border border-slate-800/80 rounded-xl cursor-pointer hover:border-slate-700 transition-colors">
                <div>
                  <p className="text-sm font-semibold text-white">Attach Signed Payment Links</p>
                  <p className="text-xs text-slate-400">Every product card gets the server-signed <code>?s=1</code> checkout link.</p>
                </div>
                <input
                  type="checkbox"
                  checked={autoSendPaymentLink}
                  onChange={(e) => setAutoSendPaymentLink(e.target.checked)}
                  className="w-4 h-4 accent-emerald-500 rounded cursor-pointer"
                />
              </label>
              <label className="flex items-center justify-between p-3.5 bg-slate-950 border border-slate-800/80 rounded-xl cursor-pointer hover:border-slate-700 transition-colors">
                <div>
                  <p className="text-sm font-semibold text-white">Courier & Order Tracking Answers</p>
                  <p className="text-xs text-slate-400">Allows delivery / parcel status answers inside the chat.</p>
                </div>
                <input
                  type="checkbox"
                  checked={orderTrackingSupport}
                  onChange={(e) => setOrderTrackingSupport(e.target.checked)}
                  className="w-4 h-4 accent-emerald-500 rounded cursor-pointer"
                />
              </label>
            </div>

            <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 space-y-4">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Eye className="w-4 h-4 text-emerald-400" />
                Widget Appearance & Position
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">Theme Brand Color</label>
                  <div className="flex items-center gap-3">
                    <input
                      type="color"
                      value={themeColor}
                      onChange={(e) => setThemeColor(e.target.value)}
                      className="w-10 h-10 rounded-xl bg-transparent border-0 cursor-pointer"
                    />
                    <input
                      type="text"
                      value={themeColor}
                      onChange={(e) => setThemeColor(e.target.value)}
                      className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white font-mono text-xs focus:outline-none"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">Screen Position</label>
                  <select
                    value={widgetPosition}
                    onChange={(e) => setWidgetPosition(e.target.value as 'right' | 'left')}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-4 py-2.5 text-white text-sm focus:outline-none cursor-pointer"
                  >
                    <option value="right">Bottom Right Corner</option>
                    <option value="left">Bottom Left Corner</option>
                  </select>
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={saving || Boolean(sharedContext && !sharedContext.actions.includes('edit'))}
              className="px-6 py-3 bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-bold rounded-xl text-sm transition-all shadow-lg shadow-emerald-500/10 flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              Save Agent Configuration
            </button>
          </form>

          {mode === 'custom' && (
            <>
              <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-bold text-white flex items-center gap-2">
                    <Code2 className="w-4 h-4 text-emerald-400" />
                    1-Line Embed Script
                  </h4>
                  <button
                    type="button"
                    onClick={() => copyText(embedScript, 'Embed script')}
                    disabled={!embedScript}
                    className="inline-flex items-center gap-1.5 text-xs text-emerald-400 hover:text-emerald-300 font-semibold px-3 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 disabled:opacity-40"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    {copied === 'Embed script' ? 'Copied!' : 'Copy Script'}
                  </button>
                </div>
                <p className="text-xs text-slate-400">
                  Paste this before <code className="text-slate-300">&lt;/body&gt;</code> on WordPress, WooCommerce,
                  Shopify, Laravel or any custom HTML site. The widget only answers on your registered domain.
                </p>
                <pre className="p-3 bg-slate-950 border border-slate-800/90 rounded-xl text-[11px] font-mono text-emerald-300 overflow-x-auto whitespace-pre-wrap break-all">
                  {embedScript || 'Generate a Web Agent API Key below to get your embed script.'}
                </pre>
              </div>

              <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-bold text-white flex items-center gap-2">
                    <KeyRound className="w-4 h-4 text-emerald-400" />
                    Web Agent API Key
                  </h4>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleKeyAction(false)}
                      disabled={keyBusy || Boolean(keyInfo?.key?.exists)}
                      className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 disabled:opacity-40 inline-flex items-center gap-1.5"
                    >
                      {keyBusy ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <KeyRound className="w-3.5 h-3.5" />}
                      Generate
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleKeyAction(true)}
                      disabled={keyBusy}
                      className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 disabled:opacity-40 inline-flex items-center gap-1.5"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Rotate
                    </button>
                  </div>
                </div>

                {newApiKey ? (
                  <div className="p-3 bg-amber-500/10 border border-amber-500/30 rounded-xl space-y-2">
                    <p className="text-[11px] text-amber-300 font-semibold">
                      Copy this key now — it is never shown again.
                    </p>
                    <div className="flex items-center gap-2">
                      <input
                        readOnly
                        value={newApiKey}
                        className="flex-1 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-[11px] font-mono text-amber-200 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => copyText(newApiKey, 'API key')}
                        className="px-2.5 py-2 bg-amber-500/20 text-amber-200 border border-amber-500/30 rounded-lg text-xs font-semibold"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-slate-400">
                    {keyInfo?.key?.exists
                      ? `Active key ${keyInfo?.key?.key_preview || ''} • public id ${keyInfo?.key?.public_id || ''}`
                      : 'No key yet. Generate one to activate the custom website widget.'}
                  </p>
                )}

                <div>
                  <p className="text-xs font-semibold text-slate-300 mb-1.5 flex items-center gap-1.5">
                    <Globe className="w-3.5 h-3.5 text-emerald-400" />
                    Registered Hostname(s)
                  </p>
                  {Array.isArray(keyInfo?.registered_hostnames) && keyInfo.registered_hostnames.length ? (
                    <div className="flex flex-wrap gap-2">
                      {keyInfo.registered_hostnames.map((host: string) => (
                        <span key={host} className="text-[11px] font-mono px-2 py-1 rounded-lg bg-slate-950 border border-slate-800 text-slate-300">
                          {host}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-500">
                      No registered domain yet — save a custom domain in the Website Builder first, otherwise every
                      browser call answers <code>403 domain_not_allowed</code>.
                    </p>
                  )}
                </div>

                <div className="flex items-start gap-2 text-[11px] text-slate-500">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-500 mt-0.5 shrink-0" />
                  Every request is verified by API key + browser Origin/Referer hostname, then rate-limited and
                  forwarded to the AI engine. Server-to-server callers use the same key.
                </div>
              </div>
            </>
          )}
        </div>

        {/* Live simulator (5 cols) */}
        <div className="lg:col-span-5 space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
              Live Interactive Simulator
            </span>
            <span className={`text-[11px] px-2 py-0.5 rounded-full border ${
              enabled
                ? 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20'
                : 'text-slate-400 bg-slate-800/60 border-slate-700'
            }`}>
              {enabled ? 'Active' : 'OFF'}
            </span>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-2xl overflow-hidden shadow-2xl flex flex-col h-[520px]">
            <div style={{ backgroundColor: themeColor }} className="p-4 flex items-center justify-between text-slate-950 font-bold">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-full bg-slate-950/15 flex items-center justify-center text-slate-950">
                  <Bot className="w-4 h-4" />
                </div>
                <div>
                  <h4 className="text-sm leading-tight text-slate-950 font-bold">{agentName || 'Maya'}</h4>
                  <span className="text-[10px] text-slate-900/80 font-medium flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-950 animate-pulse"></span>
                    {enabled ? 'Online • replies in 1–2s' : 'Service OFF'}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex-1 p-4 overflow-y-auto space-y-3 bg-slate-950/80">
              {chatMessages.map((msg, idx) => (
                <div key={idx} className={`flex ${msg.sender === 'user' ? 'justify-end' : 'justify-start'}`}>
                  <div className={`max-w-[85%] rounded-2xl p-3 text-xs leading-relaxed ${
                    msg.sender === 'user'
                      ? 'bg-emerald-600 text-white rounded-br-none'
                      : 'bg-slate-900 border border-slate-800 text-slate-200 rounded-bl-none'
                  }`}>
                    <p>{msg.text}</p>
                    {msg.link && (
                      <a
                        href={msg.link}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-2 inline-flex items-center gap-1 px-3 py-1.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold rounded-lg text-[11px] transition-colors"
                      >
                        <ShoppingBag className="w-3 h-3" />
                        Pay with ?s=1
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <form onSubmit={handleSendMessage} className="p-3 bg-slate-900 border-t border-slate-800 flex gap-2">
              <input
                type="text"
                value={testInput}
                onChange={(e) => setTestInput(e.target.value)}
                placeholder="Type a test message (e.g. দাম কত? / কিনব)..."
                className="flex-1 bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-3 py-2 text-xs text-white placeholder:text-slate-600 focus:outline-none"
              />
              <button type="submit" className="p-2 bg-emerald-500 hover:bg-emerald-600 text-slate-950 rounded-xl transition-colors shrink-0">
                <Send className="w-4 h-4" />
              </button>
            </form>
          </div>

          <div className="p-3 bg-slate-900/40 border border-slate-800 rounded-xl text-[11px] text-slate-400 flex items-start gap-2">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-500 mt-0.5 shrink-0" />
            The simulator is local. The live agent answers only when the service is ON and credits are above 0 —
            otherwise the widget renders nothing at all.
          </div>
        </div>
      </div>
    </div>
  );
}
