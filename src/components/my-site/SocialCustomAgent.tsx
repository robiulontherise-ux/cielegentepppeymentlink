import React, { useEffect, useMemo, useState } from 'react';
import {
  Share2, Save, Copy, Zap, Send, RefreshCw, Sparkles, ShoppingBag, MessageSquare,
  BookOpen, X, CheckCircle2, AlertTriangle, Link2, ShieldCheck, Bot,
} from 'lucide-react';
import { showToast, supabase } from './siteBridge';
import { payApi } from '../../lib/sectionApi';
import {
  brandOptionKey,
  brandOptionLabel,
  brandOptionValue,
  isBrandFailed,
  isBrandProcessing,
  pickReadyBrandId,
} from '../../lib/brandSelection';
import type { SharedDashboardPageContext } from './types';

interface SocialCustomAgentProps {
  user: any;
  brands?: any[];
  selectedBrandId?: string;
  setSelectedBrandId?: (id: string) => void;
  sharedContext?: SharedDashboardPageContext;
}

type ChannelId = 'messenger' | 'instagram' | 'telegram' | 'web' | 'baileys';

interface ChannelDef {
  id: ChannelId;
  name: string;
  icon: string;
  badge: string;
  badgeClass: string;
  meta?: boolean;
  disabled?: boolean;
  summary: string;
}

const CHANNELS: ChannelDef[] = [
  {
    id: 'messenger',
    name: 'Messenger',
    icon: '💬',
    badge: 'BYOK',
    badgeClass: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
    meta: true,
    summary: 'Facebook Page-এর DM থেকে অর্ডার নিন — আপনার নিজের Meta App (BYOK)।',
  },
  {
    id: 'instagram',
    name: 'Instagram DM',
    icon: '📸',
    badge: 'BYOK',
    badgeClass: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
    meta: true,
    summary: 'Instagram Professional Account-এর DM অটো-রিপ্লাই — নিজের App Secret দিয়ে।',
  },
  {
    id: 'telegram',
    name: 'Telegram Bot',
    icon: '✈️',
    badge: 'Bot Token',
    badgeClass: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
    summary: 'শুধু Bot Token দিন — Webhook নিজে থেকেই সেট হবে।',
  },
  {
    id: 'web',
    name: 'Web AI Agent',
    icon: '🌐',
    badge: 'Included · 3K credits',
    badgeClass: 'bg-sky-500/20 text-sky-300 border-sky-500/30',
    summary: 'No-Code সাইট ও Custom Website-এ একই AI এজেন্ট (বেস প্ল্যানে ৩,০০০ রিপ্লাই ক্রেডিট)।',
  },
  {
    id: 'baileys',
    name: 'WhatsApp Link',
    icon: '📱',
    badge: 'QR Bridge',
    badgeClass: 'bg-slate-700/60 text-slate-200 border-slate-600/60',
    summary: 'QR কোড স্ক্যান করে আপনার WhatsApp নম্বর যুক্ত করুন।',
  },
];

const GUIDES: Record<ChannelId, { title: string; steps: string[]; note?: string }> = {
  messenger: {
    title: 'Messenger Guide (BYOK)',
    steps: [
      'developers.facebook.com → My Apps → Create App → Messenger।',
      'App-এ আপনার Facebook Page যোগ করে Page Access Token নিন।',
      'App Settings → Basic থেকে App Secret কপি করুন।',
      'এই পেজের Webhook URL ও Verify Token কপি করে Meta App → Messenger → Webhooks-এ বসান।',
      'Subscribe করুন: messages, messaging_postbacks।',
    ],
    note: 'Trade License বা Business Verification লাগে না — নিজের App-এর নিজের Key ব্যবহার হচ্ছে।',
  },
  instagram: {
    title: 'Instagram DM Guide (BYOK)',
    steps: [
      'Instagram Professional (Business/Creator) Account-কে Facebook Page-এর সাথে যোগ করুন।',
      'একই Meta App-এ Instagram Graph API প্রোডাক্ট যোগ করুন।',
      'Instagram Account ID ও Page Access Token কপি করুন।',
      'একই App Secret ও Webhook URL এখানে বসিয়ে Save করুন।',
    ],
    note: 'Messenger-এর মতোই Trade License লাগে না; সব কিছু আপনার নিজের App-এ থাকে।',
  },
  telegram: {
    title: 'Telegram Bot Guide',
    steps: [
      '@BotFather → /newbot → নাম দিন → Bot Token কপি করুন।',
      'শুধু Bot Token এখানে পেস্ট করে Save করুন।',
      'আমরা নিজে থেকেই getMe দিয়ে যাচাই করি এবং setWebhook দিয়ে Webhook সেট করি।',
      'সফল হলে দেখা যাবে: Connected: @your_bot।',
    ],
    note: 'Webhook URL ম্যানুয়ালি পেস্ট করার দরকার নেই — Save করলেই অটো কনফিগার হয়।',
  },
  web: {
    title: 'Web AI Agent Guide',
    steps: [
      'No-Code সাইটে এজেন্ট স্বয়ংক্রিয়ভাবে দেখাবে (Website Builder থেকে চালু করুন)।',
      'Custom Website-এর জন্য My Site → Web Custom Agent থেকে Key নিন।',
      'একই Key দিয়ে ওয়েবসাইটে Chat Widget যোগ করুন।',
      'বেস প্ল্যানে ৩,০০০ AI রিপ্লাই ক্রেডিট; শেষ হলে Extra Credits প্যাক নিন।',
    ],
  },
  baileys: {
    title: 'WhatsApp Link Guide',
    steps: [
      'Connect চাপুন, QR দেখা গেলে WhatsApp → Linked devices দিয়ে স্ক্যান করুন।',
      'চালু হলে এখানেই QR স্ক্যান করে আপনার নিজের নম্বর যুক্ত করতে পারবেন।',
    ],
    note: 'সংযুক্ত হলে ইনবাউন্ড মেসেজের AI অটো-রিপ্লাই এখান থেকেই চালু বা বন্ধ করতে পারবেন।',
  },
};

const EMPTY_FORM = {
  messenger: { page_id: '', page_access_token: '', meta_app_secret: '' },
  instagram: { account_id: '', page_access_token: '', meta_app_secret: '' },
  telegram: { bot_token: '' },
};

function maskPlaceholder(has: boolean, last4: string) {
  if (!has) return '';
  return last4 ? `••••${last4}` : '••••';
}

export default function SocialCustomAgent({
  user,
  brands = [],
  selectedBrandId: sharedBrandId = '',
  setSelectedBrandId: setSharedBrandId,
  sharedContext,
}: SocialCustomAgentProps) {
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
  const [channel, setChannel] = useState<ChannelId>('messenger');
  const [config, setConfig] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [guide, setGuide] = useState<ChannelId | null>(null);
  const [copied, setCopied] = useState('');
  const [form, setForm] = useState<any>(EMPTY_FORM);
  const [testMessages, setTestMessages] = useState<Array<{ sender: 'bot' | 'user'; text: string }>>([
    { sender: 'bot', text: 'হ্যালো! Social Agent-এ স্বাগতম। অর্ডার, দাম বা সাপোর্ট — যেকোনো কিছু জিজ্ঞেস করুন।' },
  ]);
  const [testInput, setTestInput] = useState('');
  const [baileysStatus, setBaileysStatus] = useState<any>(null);
  const [baileysQr, setBaileysQr] = useState('');
  const [baileysBusy, setBaileysBusy] = useState(false);
  const [waSocialAgentEnabled, setWaSocialAgentEnabled] = useState(true);
  const [waSocialAgentSaving, setWaSocialAgentSaving] = useState(false);
  const [channelUpgrade, setChannelUpgrade] = useState<{ message: string; upgradeUrl: string; activeCount: number; allowedCount: number } | null>(null);

  const brandId = sharedContext?.brandId || selectedBrandId;
  const selectedBrand = useMemo(
    () => (brands || []).find((b: any) => String(b?.id) === String(brandId)) || null,
    [brands, brandId],
  );
  const brandCode = String(selectedBrand?.brand_unique_code || selectedBrand?.code || '').trim();
  const ownerId = sharedContext?.clientId || user?.id;
  const canEdit = !sharedContext || (sharedContext.actions || []).includes('edit');
  const activeChannel = CHANNELS.find((item) => item.id === channel) || CHANNELS[0];
  const isMeta = Boolean(activeChannel.meta);

  useEffect(() => {
    if (isSharedLocked) {
      setLocalBrandId(String(sharedContext!.brandId));
      return;
    }
    const nextBrandId = pickReadyBrandId(brands, selectedBrandId);
    if (nextBrandId !== selectedBrandId) setSelectedBrandId(nextBrandId);
  }, [brands, isSharedLocked, sharedContext?.brandId, selectedBrandId]);

  async function guardShared(action: 'view' | 'edit') {
    if (!sharedContext) return;
    if (sharedContext.pageKey !== 'social_custom_agent' || sharedContext.brandId !== brandId || sharedContext.clientId !== ownerId) {
      throw new Error('The shared Social Custom Agent context is invalid.');
    }
    const { data: allowed, error } = await supabase.rpc('has_dashboard_page_access', {
      p_client_id: sharedContext.clientId,
      p_brand_id: sharedContext.brandId,
      p_page_key: 'social_custom_agent',
      p_action: action,
    });
    if (error) throw error;
    if (allowed !== true) throw new Error(`Active shared ${action} access for Social Custom Agent was not verified.`);
  }

  async function loadConfig() {
    if (!ownerId || !brandId) return;
    setLoading(true);
    try {
      await guardShared('view');
      const response = await fetch(`/api/social/config?brand_id=${encodeURIComponent(brandId)}`, {
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data?.ok === false) throw new Error(data?.message || 'Social Agent কনফিগ লোড করা যায়নি।');
      setConfig(data);
      setForm((current: any) => ({
        ...current,
        messenger: { ...current.messenger, page_id: data?.channels?.messenger?.page_id || '' },
        instagram: { ...current.instagram, account_id: data?.channels?.instagram?.account_id || '' },
        telegram: { bot_token: '' },
      }));
    } catch (error: any) {
      showToast(error?.message || 'Social Agent কনফিগ লোড করা যায়নি।', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadConfig();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownerId, brandId]);

  function baileysQuery() {
    const params = new URLSearchParams();
    if (brandId) params.set('brand_id', brandId);
    if (brandCode) params.set('brand_code', brandCode);
    return `/api/baileys?${params.toString()}`;
  }

  async function loadBaileysStatus(silent = true) {
    if (!brandId) return;
    try {
      const response = await fetch(baileysQuery(), {
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (!silent) showToast(data?.message || data?.error || 'Baileys status লোড করা যায়নি।', 'error');
        return;
      }
      setBaileysStatus(data);
      if (typeof data?.qr === 'string') setBaileysQr(data.qr);
      else if (data?.status === 'connected' || data?.status === 'disconnected') setBaileysQr('');
    } catch (error: any) {
      if (!silent) showToast(error?.message || 'Baileys status লোড করা যায়নি।', 'error');
    }
  }

  async function loadWaSocialAgentFlag() {
    if (!brandId) return;
    try {
      const settings = await payApi.getNotifications(brandId);
      setWaSocialAgentEnabled(settings?.whatsapp_social_agent_enabled !== false);
    } catch {
      // Default ON if unreadable so existing brands stay unaffected.
    }
  }

  async function toggleWaSocialAgent(next: boolean) {
    if (!brandId || !canEdit) return;
    setWaSocialAgentSaving(true);
    try {
      await guardShared('edit');
      await payApi.saveBrandSettings(brandId, { whatsapp_social_agent_enabled: next });
      setWaSocialAgentEnabled(next);
      showToast(
        next ? 'WhatsApp Social Agent auto-reply চালু হয়েছে।' : 'WhatsApp Social Agent auto-reply বন্ধ হয়েছে (Notifications আলাদাভাবে চলবে)।',
        'success',
      );
    } catch (error: any) {
      showToast(error?.message || 'Setting আপডেট করা যায়নি।', 'error');
    } finally {
      setWaSocialAgentSaving(false);
    }
  }

  useEffect(() => {
    if (channel !== 'baileys' || !brandId) return undefined;
    void loadBaileysStatus(true);
    void loadWaSocialAgentFlag();
    const timer = window.setInterval(() => {
      const st = String(baileysStatus?.status || '');
      if (st === 'qr_pending' || st === 'connecting' || st === 'reconnecting') {
        void loadBaileysStatus(true);
      }
    }, 3000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel, brandId, brandCode, baileysStatus?.status]);

  function copyText(label: string, value: string) {
    if (!value) return;
    navigator.clipboard.writeText(value);
    setCopied(label);
    showToast(`${label} কপি হয়েছে।`, 'success');
    window.setTimeout(() => setCopied(''), 1800);
  }

  async function saveChannel() {
    if (!ownerId || !brandId) {
      showToast('আগে একটি ব্র্যান্ড নির্বাচন করুন।', 'error');
      return;
    }
    if (!canEdit) {
      showToast('এই শেয়ার্ড পেজটি শুধু দেখার জন্য।', 'error');
      return;
    }
    if (channel === 'web' || channel === 'baileys') {
      showToast('এই চ্যানেলে সেভ করার কিছু নেই।', 'info');
      return;
    }
    setSaving(true);
    try {
      await guardShared('edit');
      const payload: any = { brand_id: brandId, channels: {} };
      if (channel === 'telegram') payload.channels.telegram = { bot_token: form.telegram.bot_token };
      if (channel === 'messenger') payload.channels.messenger = form.messenger;
      if (channel === 'instagram') payload.channels.instagram = form.instagram;
      const response = await fetch('/api/social/config', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'sa-section' },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => ({}));
      if (response.status === 402 || data?.error === 'extra_channel_required') {
        const upgradeUrl = data?.upgrade_url || '/dashboard?section=my&tab=billing&addon=extra_channel';
        const message = data?.message || 'Base plan includes 1 active social channel. Purchase Extra Channel in Service & Billing to enable another.';
        setChannelUpgrade({
          message,
          upgradeUrl,
          activeCount: Number(data?.active_count) || 2,
          allowedCount: Number(data?.allowed_count) || 1,
        });
        showToast(message, 'error');
        return;
      }
      if (!response.ok || data?.ok === false) throw new Error(data?.message || 'সেভ করা যায়নি।');
      setChannelUpgrade(null);
      setConfig(data);
      setForm((current: any) => ({
        ...current,
        [channel]: { ...(EMPTY_FORM[channel as keyof typeof EMPTY_FORM] || {}) },
      }));
      if (Array.isArray(data.warnings) && data.warnings.includes('telegram_webhook_failed')) {
        showToast('Bot Token সেভ হয়েছে, তবে Telegram Webhook সেট করা যায়নি — আবার Save করুন।', 'error');
      } else if (channel === 'telegram' && data?.channels?.telegram?.bot_username) {
        showToast(`Connected: @${data.channels.telegram.bot_username}`, 'success');
      } else {
        showToast('Social Agent সেটিংস সেভ হয়েছে।', 'success');
      }
    } catch (error: any) {
      showToast(error?.message || 'সেভ করা যায়নি।', 'error');
    } finally {
      setSaving(false);
    }
  }


  async function regenerateWebhook() {
    if (!brandId) return;
    setRegenerating(true);
    try {
      const response = await fetch('/api/social/webhook/regenerate', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'sa-section' },
        body: JSON.stringify({ brand_id: brandId }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data?.ok === false) throw new Error(data?.message || 'Webhook রিজেনারেট করা যায়নি।');
      setConfig(data);
      showToast('নতুন Webhook URL তৈরি হয়েছে — পুরোনো URL আর কাজ করবে না।', 'success');
    } catch (error: any) {
      showToast(error?.message || 'Webhook রিজেনারেট করা যায়নি।', 'error');
    } finally {
      setRegenerating(false);
    }
  }

  async function disconnectChannel() {
    if (!brandId || channel === 'web') return;
    if (channel === 'baileys') {
      setBaileysBusy(true);
      try {
        const response = await fetch(baileysQuery(), {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json', 'x-requested-with': 'sa-section' },
          body: JSON.stringify({ action: 'disconnect', brand_id: brandId, brand_code: brandCode || undefined }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data?.message || data?.error || 'Baileys disconnect করা যায়নি।');
        setBaileysStatus({ ...data, enabled: baileysStatus?.enabled !== false, status: 'disconnected' });
        setBaileysQr('');
        showToast('WhatsApp Baileys ডিসকানেক্ট হয়েছে।', 'success');
      } catch (error: any) { showToast(error?.message || 'Baileys disconnect করা যায়নি।', 'error'); } finally { setBaileysBusy(false); }
      return;
    }
    try {
      const response = await fetch('/api/social/disconnect', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'sa-section' },
        body: JSON.stringify({ brand_id: brandId, channel }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data?.ok === false) throw new Error(data?.message || 'ডিসকানেক্ট করা যায়নি।');
      setConfig(data);
      setForm((current: any) => ({ ...current, [channel]: { ...(EMPTY_FORM[channel as keyof typeof EMPTY_FORM] || {}) } }));
      showToast('চ্যানেল ডিসকানেক্ট হয়েছে।', 'success');
    } catch (error: any) {
      showToast(error?.message || 'ডিসকানেক্ট করা যায়নি।', 'error');
    }
  }

  async function connectBaileys() {
    if (!brandId || !canEdit) return;
    setBaileysBusy(true);
    try {
      const response = await fetch(baileysQuery(), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'sa-section' },
        body: JSON.stringify({ action: 'connect', brand_id: brandId, brand_code: brandCode || undefined }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const msg = data?.error === 'baileys_disabled'
          ? 'Super Admin এখন WhatsApp Baileys bridge বন্ধ রেখেছেন।'
          : (data?.message || data?.error || 'Baileys connect করা যায়নি।');
        throw new Error(msg);
      }
      setBaileysStatus({ ...data, enabled: true });
      setBaileysQr(typeof data?.qr === 'string' ? data.qr : '');
      showToast('QR pairing শুরু হয়েছে।', 'success');
    } catch (error: any) { showToast(error?.message || 'Baileys connect করা যায়নি।', 'error'); } finally { setBaileysBusy(false); }
  }

  function sendTestMessage(e: React.FormEvent) {
    e.preventDefault();
    const text = testInput.trim();
    if (!text) return;
    setTestMessages((prev) => [...prev, { sender: 'user', text }]);
    setTestInput('');
    window.setTimeout(() => {
      const lower = text.toLowerCase();
      let reply = 'ধন্যবাদ! আপনার ইনকোয়ারি পেয়েছি — কীভাবে সাহায্য করতে পারি?';
      if (lower.includes('order') || lower.includes('অর্ডার') || lower.includes('কিনব')) {
        reply = 'অর্ডার করতে চেকআউট লিংকে ক্লিক করুন — ক্যাশ অন ডেলিভারি সুবিধা আছে।';
      } else if (lower.includes('price') || lower.includes('দাম')) {
        reply = 'পণ্যের সর্বশেষ দাম ও স্টক জানাতে আমাদের ক্যাটালগ দেখুন।';
      } else if (lower.includes('agent') || lower.includes('support') || lower.includes('কথা')) {
        reply = '🔔 একজন লাইভ সাপোর্ট প্রতিনিধিকে আপনার চ্যাট হস্তান্তর করা হয়েছে।';
      }
      setTestMessages((prev) => [...prev, { sender: 'bot', text: reply }]);
    }, 400);
  }

  const webhookMeta = config?.webhook_urls?.meta || '';
  const webhookTelegram = config?.webhook_urls?.telegram || '';
  const verifyToken = config?.verify_token || '';
  const telegramUsername = config?.channels?.telegram?.bot_username || '';
  const brandOptions = useMemo(() => brands || [], [brands]);


  return (
    <div className="max-w-5xl space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-white flex items-center gap-2">
            <Share2 className="w-6 h-6 text-emerald-400" />
            Social Agent
          </h2>
          <p className="text-slate-400 text-sm mt-1">
            নিজের Messenger, Instagram ও Telegram চ্যানেল যুক্ত করুন — ১০০% BYOK, কোনো সেন্ট্রাল App Key নেই।
          </p>
        </div>
        {brandOptions.length > 1 && (
          <div className="flex items-center gap-2 bg-slate-900 border border-slate-800 px-3 py-1.5 rounded-xl">
            <span className="text-xs text-slate-400">Brand:</span>
            <select
              value={selectedBrandId}
              onChange={(e) => setSelectedBrandId(e.target.value)}
              className="bg-transparent text-sm text-white font-medium focus:outline-none cursor-pointer"
            >
              {brandOptions.map((b: any, idx: number) => (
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

      <div className="flex flex-wrap gap-2.5">
        {CHANNELS.map((item) => (
          <div key={item.id} className="flex items-center gap-1">
            <button
              type="button"
              disabled={item.disabled}
              onClick={() => { if (!item.disabled) setChannel(item.id); }}
              className={`px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all ${
                item.disabled
                  ? 'bg-slate-950/60 border border-slate-800 text-slate-500 cursor-not-allowed'
                  : channel === item.id
                    ? 'bg-emerald-500 text-slate-950 font-bold shadow-lg shadow-emerald-500/10'
                    : 'bg-slate-900/60 border border-slate-800 text-slate-400 hover:text-white hover:border-slate-700'
              }`}
            >
              <span>{item.icon}</span>
              <span>{item.name}</span>
              <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full border ${item.badgeClass}`}>{item.badge}</span>
            </button>
            <button
              type="button"
              onClick={() => setGuide(item.id)}
              className="px-2 py-2 rounded-xl text-[11px] font-semibold bg-slate-900/60 border border-slate-800 text-slate-300 hover:text-white hover:border-slate-700 flex items-center gap-1"
              title={`${item.name} Guide`}
            >
              <BookOpen className="w-3.5 h-3.5" /> Guide
            </button>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 space-y-6">
          <div className="bg-slate-900/40 border border-slate-800 rounded-2xl p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Zap className="w-4 h-4 text-emerald-400" />
                {activeChannel.name} Setup
                {isMeta && (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">BYOK</span>
                )}
              </h3>
              {config?.channel_limits && (
                <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-slate-800 text-slate-200 border border-slate-700">
                  Active Channels: {Number(config.channel_limits.active_count) || 0} / {Number(config.channel_limits.allowed_count) || 1}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400">{activeChannel.summary}</p>
            {channelUpgrade && (
              <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-amber-100">
                  <p className="font-bold">Extra Channel Required ({channelUpgrade.activeCount} / {channelUpgrade.allowedCount} limit)</p>
                  <p className="text-amber-200/90 mt-0.5">{channelUpgrade.message}</p>
                </div>
                <a
                  href={channelUpgrade.upgradeUrl}
                  className="px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs whitespace-nowrap"
                >
                  Upgrade in Service &amp; Billing
                </a>
              </div>
            )}
            {loading && <p className="text-xs text-slate-500">লোড হচ্ছে…</p>}

            {isMeta && (
              <div className="space-y-3 p-3.5 bg-slate-950 border border-slate-800/80 rounded-xl text-xs">
                <div>
                  <label className="text-slate-400 font-medium block mb-1">Webhook URL</label>
                  <div className="flex items-center gap-2">
                    <input readOnly value={webhookMeta} className="flex-1 bg-slate-900 border border-slate-800 rounded-lg px-3 py-1.5 text-[11px] font-mono text-emerald-300 focus:outline-none" />
                    <button type="button" onClick={() => copyText('Webhook URL', webhookMeta)} className="px-2.5 py-1.5 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border border-emerald-500/20 rounded-lg text-xs font-semibold shrink-0 flex items-center gap-1">
                      {copied === 'Webhook URL' ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      Copy
                    </button>
                  </div>
                </div>
                <div>
                  <label className="text-slate-400 font-medium block mb-1">Verify Token (এই ব্র্যান্ডের জন্য ইউনিক)</label>
                  <div className="flex items-center gap-2">
                    <input readOnly value={verifyToken} className="flex-1 bg-slate-900 border border-slate-800 rounded-lg px-3 py-1.5 text-[11px] font-mono text-white focus:outline-none" />
                    <button type="button" onClick={() => copyText('Verify Token', verifyToken)} className="px-2.5 py-1.5 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border border-emerald-500/20 rounded-lg text-xs font-semibold shrink-0 flex items-center gap-1">
                      {copied === 'Verify Token' ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      Copy
                    </button>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={regenerateWebhook}
                  disabled={regenerating}
                  className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${regenerating ? 'animate-spin' : ''}`} /> Regenerate Webhook
                </button>
              </div>
            )}


            {(channel === 'messenger' || channel === 'instagram') && (
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    {channel === 'messenger' ? 'Page ID' : 'Instagram Account ID'}
                  </label>
                  <input
                    type="text"
                    value={channel === 'messenger' ? form.messenger.page_id : form.instagram.account_id}
                    onChange={(e) => setForm((current: any) => ({
                      ...current,
                      [channel]: {
                        ...current[channel],
                        [channel === 'messenger' ? 'page_id' : 'account_id']: e.target.value,
                      },
                    }))}
                    placeholder={channel === 'messenger' ? 'e.g. 1029384756' : 'e.g. 17841400000000000'}
                    className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm focus:outline-none font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">Page Access Token</label>
                  <input
                    type="password"
                    value={channel === 'messenger' ? form.messenger.page_access_token : form.instagram.page_access_token}
                    onChange={(e) => setForm((current: any) => ({
                      ...current,
                      [channel]: { ...current[channel], page_access_token: e.target.value },
                    }))}
                    placeholder={maskPlaceholder(config?.channels?.[channel]?.has_page_token, config?.channels?.[channel]?.page_token_last4) || 'EAAG...'}
                    className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm focus:outline-none font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">Meta App Secret</label>
                  <input
                    type="password"
                    value={channel === 'messenger' ? form.messenger.meta_app_secret : form.instagram.meta_app_secret}
                    onChange={(e) => setForm((current: any) => ({
                      ...current,
                      [channel]: { ...current[channel], meta_app_secret: e.target.value },
                    }))}
                    placeholder={maskPlaceholder(config?.channels?.[channel]?.has_app_secret, config?.channels?.[channel]?.app_secret_last4) || 'App Secret'}
                    className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm focus:outline-none font-mono"
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    টোকেন ও সিক্রেট এনক্রিপ্টেড অবস্থায় সংরক্ষিত থাকে। খালি বা •••• রাখলে আগের মান অপরিবর্তিত থাকবে।
                  </p>
                </div>
              </div>
            )}


            {channel === 'telegram' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                    config?.channels?.telegram?.configured
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                      : 'bg-slate-700/60 text-slate-300 border-slate-600'
                  }`}>
                    {config?.channels?.telegram?.configured ? `Connected: @${telegramUsername}` : 'Not connected'}
                  </span>
                  <span className="text-[11px] text-slate-500 font-mono break-all">{webhookTelegram}</span>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">Bot Token (from @BotFather)</label>
                  <input
                    type="password"
                    value={form.telegram.bot_token}
                    onChange={(e) => setForm((current: any) => ({ ...current, telegram: { bot_token: e.target.value } }))}
                    placeholder={maskPlaceholder(config?.channels?.telegram?.has_bot_token, config?.channels?.telegram?.bot_token_last4) || '123456789:ABCDefgh...'}
                    className="w-full bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-4 py-2.5 text-white placeholder:text-slate-600 text-sm focus:outline-none font-mono"
                  />
                  <p className="mt-2 text-[11px] leading-relaxed text-slate-400">
                    <span className="font-semibold text-emerald-300">গাইড:</span> শুধু Bot Token পেস্ট করে Save করুন —
                    আমরা getMe দিয়ে যাচাই করে Webhook নিজে থেকেই সেট করি। Webhook URL ম্যানুয়ালি বসাতে হবে না।
                  </p>
                </div>
              </div>
            )}

            {channel === 'web' && (
              <div className="p-4 bg-slate-950 border border-slate-800/80 rounded-xl space-y-2 text-xs text-slate-300">
                <p className="flex items-center gap-2 font-semibold text-white"><Bot className="w-4 h-4 text-emerald-400" /> Web AI Agent (No-Code + Custom Website)</p>
                <p>এই এজেন্ট ইতিমধ্যেই চালু আছে — No-Code সাইটে স্বয়ংক্রিয়ভাবে দেখায়, Custom Website-এর জন্য My Site → Web Custom Agent থেকে Key নিন।</p>
                <p className="text-slate-500">বেস প্ল্যানে ৩,০০০ AI রিপ্লাই ক্রেডিট।</p>
              </div>
            )}

            {channel === 'baileys' && (
              <div className="p-4 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-300 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-slate-200">
                    WhatsApp QR Link
                  </span>
                  <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase ${
                    baileysStatus?.status === 'connected'
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                      : baileysStatus?.status === 'qr_pending'
                        ? 'bg-amber-500/20 text-amber-200 border-amber-500/40'
                        : 'bg-slate-800 text-slate-300 border-slate-700'
                  }`}>
                    {baileysStatus?.status || 'disconnected'}
                    {baileysStatus?.phone ? ` · +${baileysStatus.phone}` : ''}
                  </span>
                </div>

                {/* Independent Social Agent auto-reply toggle (separate from Order Notifications). */}
                <label className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-900/70 px-3.5 py-2.5 cursor-pointer">
                  <div>
                    <span className="block text-xs font-bold text-white">WhatsApp Social Agent AI Auto-Reply</span>
                    <span className="block text-[11px] text-slate-400">
                      বন্ধ থাকলে ইনবাউন্ড WhatsApp মেসেজে AI ক্রেডিট খরচ হবে না; Order Notifications আলাদাভাবে কাজ করবে।
                    </span>
                  </div>
                  <span className="relative inline-flex items-center shrink-0">
                    <input
                      type="checkbox"
                      checked={waSocialAgentEnabled}
                      disabled={waSocialAgentSaving || !canEdit}
                      onChange={(e) => void toggleWaSocialAgent(e.target.checked)}
                      className="sr-only peer"
                    />
                    <span className="w-10 h-5 bg-slate-800 rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-500" />
                  </span>
                </label>

                {baileysStatus?.status === 'connected' ? (
                  <>
                    <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-950/25 px-3 py-2.5 text-emerald-200 font-semibold">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span>
                        ✅ WhatsApp connected for this brand{baileysStatus?.phone ? ` · +${baileysStatus.phone}` : ''} (shared with Notifications)
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" onClick={() => void loadBaileysStatus(false)} disabled={baileysBusy} className="px-3 py-2 rounded-lg border border-slate-700 text-slate-300 hover:text-white disabled:opacity-50">
                        Refresh Status
                      </button>
                      <button type="button" onClick={disconnectChannel} disabled={baileysBusy} className="px-4 py-2 rounded-lg border border-rose-500/30 text-rose-300 hover:bg-rose-500/10 disabled:opacity-50">
                        Disconnect
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    {baileysStatus?.enabled === false && (
                      <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-amber-100">
                        Super Admin এখন WhatsApp Baileys bridge বন্ধ রেখেছেন। চালু হলে এখান থেকে QR স্ক্যান করে যুক্ত করতে পারবেন।
                      </p>
                    )}
                    {baileysQr && (
                      <div className="flex flex-col items-start gap-2">
                        <img src={baileysQr.startsWith('data:') ? baileysQr : `data:image/png;base64,${baileysQr}`} alt="WhatsApp pairing QR" className="w-48 h-48 bg-white p-2 rounded-lg" />
                        <span className="text-[11px] text-amber-200">WhatsApp → Linked devices → Link a device দিয়ে স্ক্যান করুন।</span>
                      </div>
                    )}
                    <p>Connect চাপুন, QR দেখা গেলে WhatsApp → Linked devices দিয়ে স্ক্যান করুন। Auth state encrypted Durable Object storage-এ থাকে; raw chat history রাখা হয় না।</p>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" onClick={connectBaileys} disabled={baileysBusy || !canEdit || baileysStatus?.enabled === false} className="px-4 py-2 rounded-lg bg-emerald-500 text-slate-950 font-bold disabled:opacity-50">
                        {baileysBusy ? 'Connecting…' : 'Connect / Show QR'}
                      </button>
                      <button type="button" onClick={() => void loadBaileysStatus(false)} disabled={baileysBusy} className="px-3 py-2 rounded-lg border border-slate-700 text-slate-300 hover:text-white disabled:opacity-50">
                        Refresh Status
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1">
              {(channel === 'messenger' || channel === 'instagram' || channel === 'telegram') && (
                <>
                  <button
                    type="button"
                    onClick={saveChannel}
                    disabled={saving || !canEdit}
                    className="px-6 py-3 bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-bold rounded-xl text-sm transition-all shadow-lg shadow-emerald-500/10 flex items-center justify-center gap-2 disabled:opacity-50"
                  >
                    {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    {channel === 'telegram' ? 'Save & Connect' : 'Save Settings'}
                  </button>
                  <button
                    type="button"
                    onClick={disconnectChannel}
                    className="px-4 py-3 rounded-xl bg-slate-900 border border-slate-800 text-slate-300 text-xs font-semibold hover:border-rose-500/40 hover:text-rose-300"
                  >
                    Disconnect
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setGuide(channel)}
                className="px-4 py-3 rounded-xl bg-slate-900 border border-slate-800 text-slate-300 text-xs font-semibold hover:text-white flex items-center gap-2"
              >
                <BookOpen className="w-3.5 h-3.5" /> Guide
              </button>
            </div>
          </div>
        </div>


        <div className="lg:col-span-5 space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-emerald-400" /> Social DM Simulator
            </span>
            <span className="text-[11px] text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">
              {activeChannel.name}
            </span>
          </div>

          <div className="bg-slate-950 border border-slate-800 rounded-2xl overflow-hidden shadow-2xl flex flex-col h-[520px]">
            <div className="p-4 bg-slate-900 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-full bg-emerald-500/10 text-emerald-400 flex items-center justify-center font-bold text-xs">
                  {activeChannel.icon}
                </div>
                <div>
                  <h4 className="text-sm font-bold text-white leading-tight">Social Agent</h4>
                  <span className="text-[10px] text-slate-400">Automated DM Responder</span>
                </div>
              </div>
              <MessageSquare className="w-4 h-4 text-slate-600" />
            </div>

            <div className="flex-1 p-4 overflow-y-auto space-y-3 bg-slate-950">
              {testMessages.map((msg, idx) => (
                <div key={idx} className={`flex ${msg.sender === 'user' ? 'justify-end' : 'justify-start'}`}>
                  <div className={`max-w-[85%] rounded-2xl p-3 text-xs leading-relaxed ${
                    msg.sender === 'user'
                      ? 'bg-blue-600 text-white rounded-br-none'
                      : 'bg-slate-900 border border-slate-800 text-slate-200 rounded-bl-none'
                  }`}>
                    <p>{msg.text}</p>
                  </div>
                </div>
              ))}
            </div>

            <form onSubmit={sendTestMessage} className="p-3 bg-slate-900 border-t border-slate-800 flex gap-2">
              <input
                type="text"
                value={testInput}
                onChange={(e) => setTestInput(e.target.value)}
                placeholder="Type in DM (e.g. আমি কিনব / দাম কত)..."
                className="flex-1 bg-slate-950 border border-slate-800 focus:border-emerald-500 rounded-xl px-3 py-2 text-xs text-white placeholder:text-slate-600 focus:outline-none"
              />
              <button type="submit" className="p-2 bg-emerald-500 hover:bg-emerald-600 text-slate-950 rounded-xl transition-colors shrink-0">
                <Send className="w-4 h-4" />
              </button>
            </form>
          </div>

          <div className="p-3.5 bg-slate-900/40 border border-slate-800 rounded-xl text-[11px] text-slate-400 flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <span>প্রতিটি ব্র্যান্ডের Key আলাদা ও এনক্রিপ্টেড। কোনো সেন্ট্রাল Meta App Key ব্যবহৃত হয় না।</span>
          </div>
        </div>
      </div>

      {guide && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4" role="dialog" aria-modal="true">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-lg font-bold text-white flex items-center gap-2">
                <BookOpen className="w-5 h-5 text-emerald-400" /> {GUIDES[guide].title}
              </h3>
              <button type="button" onClick={() => setGuide(null)} className="p-1 rounded-lg text-slate-400 hover:text-white" aria-label="Close guide">
                <X className="w-4 h-4" />
              </button>
            </div>
            <ol className="space-y-2 text-sm text-slate-300 list-decimal pl-5">
              {GUIDES[guide].steps.map((step, index) => (
                <li key={index}>{step}</li>
              ))}
            </ol>
            {GUIDES[guide].note && (
              <p className="text-[11px] text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-lg p-3 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" /> {GUIDES[guide].note}
              </p>
            )}
            {guide === 'telegram' && (
              <p className="text-[11px] text-emerald-200 bg-emerald-500/10 border border-emerald-500/30 rounded-lg p-3 flex items-start gap-2">
                <Link2 className="w-4 h-4 shrink-0 mt-0.5" /> Bot Token সেভ করলেই Webhook অটো সেট হবে — আলাদা কোনো কাজ নেই।
              </p>
            )}
            <button
              type="button"
              onClick={() => setGuide(null)}
              className="w-full px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-slate-950 text-sm font-bold"
            >
              বুঝেছি
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
