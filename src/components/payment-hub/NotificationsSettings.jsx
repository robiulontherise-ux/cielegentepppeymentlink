import { useEffect, useState } from 'react';
import { Bot, CheckCircle2, Code, Eye, Mail, MessageCircle, RefreshCw, Save, Send, ShieldCheck, Zap } from 'lucide-react';
import { showToast } from './uiBridge';
import { payApi } from '../../lib/sectionApi';
import { brandCodeOf } from '../../lib/customHostname';
import {
  brandOptionKey,
  brandOptionLabel,
  brandOptionValue,
  isBrandFailed,
  isBrandProcessing,
  pickReadyBrandId,
} from '../../lib/brandSelection';
import ServiceSubscriptionStrip from './ServiceSubscriptionStrip';
import { useLanguage } from '../../context/LanguageContext.jsx';
import { LOCK_GUIDANCE_TEXT, useAutomationEligibility } from '../my-section/NotificationsCourierControls.jsx';

// Notifications has THREE channels: WhatsApp (shared brand Baileys session), Email, and Telegram.
// Legacy WhatsApp Cloud API / Domestic SMS / Global SMS remain permanently OFF.
//
// Storage: `/api/pay/read|write/notifications` (KV `section:pay:{client}:notifications:{brand}`).
// Mirrored to `BRAND_KV` `brand:{brand_unique_code}` so checkoutworker reads live flags & priority.

const DEFAULT_EMAIL_HTML = `<!DOCTYPE html>
<html>
<head>
  <style>
    body { font-family: Arial, sans-serif; background: #f8fafc; margin: 0; padding: 20px; color: #1e293b; }
    .box { max-width: 580px; margin: 0 auto; background: #ffffff; border-radius: 16px; border: 1px solid #e2e8f0; overflow: hidden; }
    .header { background: #0f172a; padding: 26px; text-align: center; color: #ffffff; }
    .content { padding: 30px; }
    .amount { font-size: 30px; font-weight: bold; color: #059669; }
    .footer { background: #f8fafc; padding: 18px; text-align: center; font-size: 12px; color: #64748b; }
  </style>
</head>
<body>
  <div class="box">
    <div class="header"><h2 style="margin:0;">Payment confirmation</h2></div>
    <div class="content">
      <p>Dear <strong>{customer_name}</strong>,</p>
      <p>Your payment was received successfully.</p>
      <div class="amount">{amount}</div>
      <p>TrxID: {trx_id}</p>
      <p>Due: {due_amount} · Tracking: <a href="{tracking_url}">{tracking_url}</a></p>
    </div>
    <div class="footer">Social Agent · Secure notification</div>
  </div>
</body>
</html>`;

export default function NotificationsSettings({
  user,
  brands = [],
  selectedBrandId: sharedBrandId = '',
  setSelectedBrandId: setSharedBrandId,
}) {
  const { t, guideDir } = useLanguage();
  const [localBrandId, setLocalBrandId] = useState('');
  const hasSharedBrandSetter = typeof setSharedBrandId === 'function';
  const selectedBrandId = hasSharedBrandSetter ? String(sharedBrandId || '') : localBrandId;
  const setSelectedBrandId = (next) => {
    const resolved = typeof next === 'function' ? next(selectedBrandId) : next;
    const value = resolved ? String(resolved) : '';
    setLocalBrandId(value);
    if (hasSharedBrandSetter) setSharedBrandId(value);
  };
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const [telegramEnabled, setTelegramEnabled] = useState(true);
  const [telegramBotUsername, setTelegramBotUsername] = useState('@SocialAgentBot');
  const [telegramChatId, setTelegramChatId] = useState('');

  const [emailEnabled, setEmailEnabled] = useState(true);
  // Customer order notification switches (OFF by default).
  const [orderNotifyEmail, setOrderNotifyEmail] = useState(false);
  const [orderNotifyTelegram, setOrderNotifyTelegram] = useState(false);
  const [whatsappNotifyEnabled, setWhatsappNotifyEnabled] = useState(false);
  const [baileysStatus, setBaileysStatus] = useState(null);
  const [baileysQr, setBaileysQr] = useState('');
  const [baileysBusy, setBaileysBusy] = useState(false);
  const [emailSubject, setEmailSubject] = useState('Payment receipt & order confirmation');
  const [emailHtmlBody, setEmailHtmlBody] = useState(DEFAULT_EMAIL_HTML);
  const [showEmailPreview, setShowEmailPreview] = useState(false);

  const [routingStrategy, setRoutingStrategy] = useState('whatsapp_first');
  const [templatePaymentSuccess, setTemplatePaymentSuccess] = useState(
    'ধন্যবাদ {customer_name}! আপনার {amount} টাকার অগ্রিম পেমেন্ট সফল হয়েছে (বাকি {due_amount} টাকা সিওডি)। ট্র্যাকিং: {tracking_url}',
  );
  const [templateOrderCreated, setTemplateOrderCreated] = useState(
    'প্রিয় {customer_name}, আপনার {amount} টাকার ক্যাশ অন ডেলিভারি অর্ডারটি কনফার্ম হয়েছে। ট্র্যাকিং: {tracking_url}',
  );
  const [templateDigitalDelivery, setTemplateDigitalDelivery] = useState(
    'ধন্যবাদ {customer_name}! আপনার {amount} টাকার পেমেন্ট সফল হয়েছে। ডেলিভারি লিংক: {download_url}',
  );

  const selectedBrand = brands.find((b) => String(b.id) === String(selectedBrandId)) || null;
  const selectedBrandCode = brandCodeOf(selectedBrand, selectedBrandId);
  const eligibility = useAutomationEligibility({ brandCode: selectedBrandCode });
  const notifyLocked = !eligibility.notifications.canEnable;

  function baileysUrl() {
    const params = new URLSearchParams();
    if (selectedBrandId) params.set('brand_id', selectedBrandId);
    if (selectedBrandCode) params.set('brand_code', selectedBrandCode);
    return `/api/baileys?${params.toString()}`;
  }

  async function loadBaileysStatus(silent = true) {
    if (!selectedBrandId) return;
    try {
      const response = await fetch(baileysUrl(), {
        credentials: 'same-origin',
        headers: { accept: 'application/json' },
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (!silent) showToast(data?.message || data?.error || 'WhatsApp status could not be loaded.', 'error');
        return;
      }
      setBaileysStatus(data);
      if (typeof data?.qr === 'string') setBaileysQr(data.qr);
      else if (data?.status === 'connected' || data?.status === 'disconnected') setBaileysQr('');
    } catch (error) {
      if (!silent) showToast(error?.message || 'WhatsApp status could not be loaded.', 'error');
    }
  }

  async function connectBaileys() {
    if (!selectedBrandId) return;
    setBaileysBusy(true);
    try {
      const response = await fetch(baileysUrl(), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-requested-with': 'sa-section' },
        body: JSON.stringify({
          action: 'connect',
          brand_id: selectedBrandId,
          brand_code: selectedBrandCode || undefined,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const msg = data?.error === 'baileys_disabled'
          ? 'Super Admin has currently turned off the WhatsApp Baileys bridge.'
          : (data?.message || data?.error || 'Unable to start WhatsApp pairing.');
        throw new Error(msg);
      }
      setBaileysStatus({ ...data, enabled: true });
      setBaileysQr(typeof data?.qr === 'string' ? data.qr : '');
      showToast('WhatsApp QR pairing started.', 'success');
    } catch (error) {
      showToast(error?.message || 'Unable to start WhatsApp pairing.', 'error');
    } finally {
      setBaileysBusy(false);
    }
  }

  useEffect(() => {
    const nextBrandId = pickReadyBrandId(brands, selectedBrandId);
    if (nextBrandId !== selectedBrandId) setSelectedBrandId(nextBrandId);
  }, [brands, selectedBrandId]);

  useEffect(() => {
    if (selectedBrandId) {
      void loadSettings();
      void loadBaileysStatus(true);
    }
  }, [selectedBrandId]);

  useEffect(() => {
    if (!selectedBrandId) return undefined;
    const st = String(baileysStatus?.status || '');
    if (!['qr_pending', 'connecting', 'reconnecting'].includes(st)) return undefined;
    const timer = window.setInterval(() => {
      void loadBaileysStatus(true);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [selectedBrandId, selectedBrandCode, baileysStatus?.status]);

  function priorityForStrategy(strategy) {
    if (strategy === 'whatsapp_first') return ['whatsapp', 'email', 'telegram'];
    if (strategy === 'email_first') return ['email', 'whatsapp', 'telegram'];
    if (strategy === 'telegram_first') return ['telegram', 'email', 'whatsapp'];
    return ['whatsapp', 'email', 'telegram'];
  }

  async function loadSettings() {
    if (!selectedBrandId) return;
    setLoading(true);
    try {
      const settings = await payApi.getNotifications(selectedBrandId);
      setTelegramEnabled(settings.telegram_enabled !== false);
      setTelegramBotUsername(settings.telegram_bot_username || '@SocialAgentBot');
      setTelegramChatId(settings.alert_telegram_chat_id || settings.telegram_chat_id || '');
      setEmailEnabled(settings.email_notification_enabled !== false);
      setOrderNotifyEmail(settings.order_notification_email === true);
      setOrderNotifyTelegram(settings.order_notification_telegram === true);
      setWhatsappNotifyEnabled(settings.whatsapp_notifications_enabled === true);
      setEmailSubject(settings.email_subject || 'Payment receipt & order confirmation');
      setEmailHtmlBody(settings.email_html_body || DEFAULT_EMAIL_HTML);
      setRoutingStrategy(settings.routing_strategy || 'telegram_first');
      if (settings.templates?.payment_success) setTemplatePaymentSuccess(settings.templates.payment_success);
      if (settings.templates?.order_created) setTemplateOrderCreated(settings.templates.order_created);
      if (settings.templates?.digital_delivery) setTemplateDigitalDelivery(settings.templates.digital_delivery);
    } catch (error) {
      showToast(error?.message || 'Notification settings could not be loaded.', 'error');
    } finally {
      setLoading(false);
    }
  }

  async function saveSettings(event) {
    if (event) event.preventDefault();
    if (!selectedBrandId) {
      showToast('Select a brand first.', 'error');
      return;
    }
    setSaving(true);
    try {
      await payApi.saveNotifications(selectedBrandId, {
        telegram_enabled: telegramEnabled,
        telegram_bot_username: telegramBotUsername,
        telegram_chat_id: telegramChatId || '',
        alert_telegram_chat_id: telegramChatId || '',
        email_notification_enabled: emailEnabled,
        order_notification_email: orderNotifyEmail,
        order_notification_telegram: orderNotifyTelegram,
        whatsapp_notifications_enabled: whatsappNotifyEnabled,
        email_subject: emailSubject,
        email_html_body: emailHtmlBody,
        routing_strategy: routingStrategy,
        channel_priority: priorityForStrategy(routingStrategy),
        send_all_channels: routingStrategy === 'send_all',
        // Legacy Cloud API / SMS channels stay permanently off.
        whatsapp_enabled: false,
        fallback_to_sms: false,
        international_sms_enabled: false,
        templates: {
          payment_success: templatePaymentSuccess,
          order_created: templateOrderCreated,
          digital_delivery: templateDigitalDelivery,
        },
      });
      showToast('Notification settings & priority saved!', 'success');
    } catch (error) {
      showToast(error?.message || 'Unable to save notification settings.', 'error');
    } finally {
      setSaving(false);
    }
  }

  const isWhatsAppConnected = baileysStatus?.status === 'connected';
  const activeChannels = [
    whatsappNotifyEnabled && 'WhatsApp',
    orderNotifyEmail && 'Email',
    orderNotifyTelegram && 'Telegram',
  ].filter(Boolean);


  return (
    <div className="max-w-5xl space-y-8 pb-16">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400">
            <Zap className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-2xl font-bold text-white tracking-tight">Notifications</h2>
            <p className="text-slate-400 text-sm mt-0.5">
              Three delivery channels: WhatsApp (shared brand Baileys session), Email, and Telegram — with custom priority and fallback.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={saveSettings}
          disabled={saving || loading}
          className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-sm font-bold transition-all flex items-center gap-2 disabled:opacity-50"
        >
          {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          Save notifications
        </button>
      </div>

      <div className="flex items-center gap-2">
        <label className="text-xs font-semibold text-slate-400 uppercase tracking-wider">Brand:</label>
        <select
          value={selectedBrandId}
          onChange={(event) => setSelectedBrandId(event.target.value)}
          className="bg-slate-900 border border-slate-800 rounded-xl px-4 py-2 text-slate-200 text-sm font-medium focus:outline-none focus:border-emerald-500"
        >
          {brands.length === 0 ? <option value="">No brand created</option> : brands.map((brand, idx) => (
            <option
              key={brandOptionKey(brand, idx)}
              value={brandOptionValue(brand)}
              disabled={isBrandProcessing(brand) || isBrandFailed(brand) || !brand?.id}
            >
              {brandOptionLabel(brand)}
            </option>
          ))}
        </select>
      </div>

      <ServiceSubscriptionStrip
        serviceId="notifications"
        title="Order & Alert Notifications Subscription"
        brandCode={selectedBrandCode}
        inactiveNote={LOCK_GUIDANCE_TEXT}
      />

      <div className="rounded-2xl border border-slate-800 bg-slate-900/40 px-4 py-3 text-xs text-slate-300 flex items-start gap-2.5">
        <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
        <span>
          When your monthly Notifications plan is <strong className="text-emerald-300">Active</strong> with credits available, automated order notifications dispatch over your enabled channels (Email, WhatsApp, and Telegram).
          If paused, expired, or out of credits, <strong className="text-white">zero order emails or messages</strong> are sent and invoices simply show <strong className="text-white">Paid</strong> on the receipt page.
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className={`p-5 rounded-2xl border transition-all ${telegramEnabled ? 'bg-emerald-950/20 border-emerald-500/40' : 'bg-slate-950/40 border-slate-800 opacity-70'}`}>
          <div className="flex items-center justify-between mb-2">
            <span className="p-2 rounded-xl bg-emerald-500/10 text-emerald-400"><Send className="w-4 h-4" /></span>
            <label className="relative inline-flex items-center cursor-pointer">
              <input type="checkbox" checked={telegramEnabled} onChange={(event) => setTelegramEnabled(event.target.checked)} className="sr-only peer" />
              <div className="w-9 h-5 bg-slate-800 rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-600" />
            </label>
          </div>
          <h4 className="text-sm font-bold text-white">1. Telegram</h4>
          <p className="text-[11px] text-slate-400 mt-1">One-time group invite + merchant alert through the bot.</p>
          <div className="mt-3 space-y-2">
            <input
              type="text"
              value={telegramBotUsername}
              onChange={(event) => setTelegramBotUsername(event.target.value)}
              placeholder="@SocialAgentBot"
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white font-mono focus:outline-none focus:border-emerald-500"
            />
            <input
              type="text"
              value={telegramChatId}
              onChange={(event) => setTelegramChatId(event.target.value)}
              placeholder="Merchant telegram_chat_id (optional)"
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white font-mono focus:outline-none focus:border-emerald-500"
            />
          </div>
        </div>

        <div className={`p-5 rounded-2xl border transition-all ${emailEnabled ? 'bg-blue-950/20 border-blue-500/40' : 'bg-slate-950/40 border-slate-800 opacity-70'}`}>
          <div className="flex items-center justify-between mb-2">
            <span className="p-2 rounded-xl bg-blue-500/10 text-blue-400"><Mail className="w-4 h-4" /></span>
            <label className="relative inline-flex items-center cursor-pointer">
              <input type="checkbox" checked={emailEnabled} onChange={(event) => setEmailEnabled(event.target.checked)} className="sr-only peer" />
              <div className="w-9 h-5 bg-slate-800 rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-blue-600" />
            </label>
          </div>
          <h4 className="text-sm font-bold text-white">2. Email</h4>
          <p className="text-[11px] text-slate-400 mt-1">HTML receipt sent to the customer inbox.</p>
          <div className="mt-3">
            <input
              type="text"
              value={emailSubject}
              onChange={(event) => setEmailSubject(event.target.value)}
              placeholder="Email subject"
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-blue-500"
            />
          </div>
        </div>
      </div>

      <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="p-2 rounded-xl bg-emerald-500/10 text-emerald-400"><MessageCircle className="w-5 h-5" /></span>
            <div>
              <h3 className="text-base font-bold text-white">Shared Brand WhatsApp (Order Notifications)</h3>
              <p className="text-xs text-slate-400">Uses this brand&apos;s single WhatsApp Baileys session (independent from Social Agent AI auto-replies).</p>
            </div>
          </div>
          <label className={`relative inline-flex items-center gap-2 ${!whatsappNotifyEnabled && notifyLocked ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}>
            <span className="text-xs font-semibold text-slate-300">
              {whatsappNotifyEnabled ? 'Notifications ON' : 'Notifications OFF'}
            </span>
            <span className="relative inline-flex items-center">
              <input
                type="checkbox"
                checked={whatsappNotifyEnabled}
                disabled={!whatsappNotifyEnabled && notifyLocked}
                onChange={(event) => setWhatsappNotifyEnabled(event.target.checked)}
                className="sr-only peer"
              />
              <span className="w-10 h-5 bg-slate-800 rounded-full peer peer-checked:after:translate-x-5 after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-600" />
            </span>
          </label>
        </div>

        {isWhatsAppConnected ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-950/25 px-4 py-3 text-xs text-emerald-200">
            <span className="flex items-center gap-2 font-semibold">
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
              WhatsApp connected for this brand{baileysStatus?.phone ? ` · +${baileysStatus.phone}` : ''}
            </span>
            <button
              type="button"
              onClick={() => void loadBaileysStatus(false)}
              disabled={baileysBusy}
              className="px-3 py-1.5 rounded-lg border border-emerald-500/30 text-emerald-200 hover:bg-emerald-500/10 disabled:opacity-50"
            >
              Refresh Status
            </button>
          </div>
        ) : (
          <div className="rounded-xl border border-amber-500/20 bg-slate-950 p-4 space-y-3 text-xs text-slate-300">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-slate-300">
                Status: <strong className="uppercase text-amber-200">{baileysStatus?.status || 'disconnected'}</strong>
              </span>
              <span className="text-[11px] text-slate-400">Pair once — shared with Social Agent tab.</span>
            </div>
            {baileysStatus?.enabled === false && (
              <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-amber-100">
                Super Admin has currently turned off the WhatsApp Baileys bridge.
              </p>
            )}
            {baileysQr && (
              <div className="flex flex-col items-start gap-2">
                <img
                  src={baileysQr.startsWith('data:') ? baileysQr : `data:image/png;base64,${baileysQr}`}
                  alt="WhatsApp pairing QR"
                  className="w-44 h-44 bg-white p-2 rounded-lg"
                />
                <span dir={guideDir} className="text-[11px] text-amber-200">{t('notifications.whatsappScan', 'Scan using WhatsApp → Linked devices → Link a device.')}</span>
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={connectBaileys}
                disabled={baileysBusy || baileysStatus?.enabled === false}
                className="px-4 py-2 rounded-lg bg-emerald-500 text-slate-950 font-bold disabled:opacity-50"
              >
                {baileysBusy ? 'Connecting…' : 'Connect / Show QR'}
              </button>
              <button
                type="button"
                onClick={() => void loadBaileysStatus(false)}
                disabled={baileysBusy}
                className="px-3 py-2 rounded-lg border border-slate-700 text-slate-300 hover:text-white disabled:opacity-50"
              >
                Refresh Status
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-6 space-y-4">
        <h3 className="text-lg font-bold text-white flex items-center gap-2">
          <Mail className="w-5 h-5 text-emerald-400" />
          Customer order notification
        </h3>
        <p dir={guideDir} className="text-xs text-slate-400">
          {t('notifications.toggleDesc', 'When enabled, each new order sends customer alerts using your brand name and hostname in the selected priority order (WhatsApp, HTML Email, or Telegram) — invoices and access links stay verified and clickable.')}
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <label className={`flex items-center justify-between p-4 rounded-xl border transition-all ${whatsappNotifyEnabled ? 'bg-emerald-950/20 border-emerald-500/40' : 'bg-slate-950 border-slate-800'} ${!whatsappNotifyEnabled && notifyLocked ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}>
            <span className="text-sm font-bold text-white">Order · WhatsApp</span>
            <span className="relative inline-flex items-center">
              <input type="checkbox" checked={whatsappNotifyEnabled} disabled={!whatsappNotifyEnabled && notifyLocked} onChange={(event) => setWhatsappNotifyEnabled(event.target.checked)} className="sr-only peer" />
              <span className="w-9 h-5 bg-slate-800 rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-600" />
            </span>
          </label>
          <label className={`flex items-center justify-between p-4 rounded-xl border transition-all ${orderNotifyEmail ? 'bg-emerald-950/20 border-emerald-500/40' : 'bg-slate-950 border-slate-800'} ${!orderNotifyEmail && notifyLocked ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}>
            <span className="text-sm font-bold text-white">Order · Email</span>
            <span className="relative inline-flex items-center">
              <input type="checkbox" checked={orderNotifyEmail} disabled={!orderNotifyEmail && notifyLocked} onChange={(event) => setOrderNotifyEmail(event.target.checked)} className="sr-only peer" />
              <span className="w-9 h-5 bg-slate-800 rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-600" />
            </span>
          </label>
          <label className={`flex items-center justify-between p-4 rounded-xl border transition-all ${orderNotifyTelegram ? 'bg-emerald-950/20 border-emerald-500/40' : 'bg-slate-950 border-slate-800'} ${!orderNotifyTelegram && notifyLocked ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}>
            <span className="text-sm font-bold text-white">Order · Telegram</span>
            <span className="relative inline-flex items-center">
              <input type="checkbox" checked={orderNotifyTelegram} disabled={!orderNotifyTelegram && notifyLocked} onChange={(event) => setOrderNotifyTelegram(event.target.checked)} className="sr-only peer" />
              <span className="w-9 h-5 bg-slate-800 rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-600" />
            </span>
          </label>
        </div>
        {notifyLocked && (
          <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            {LOCK_GUIDANCE_TEXT}
          </p>
        )}
      </div>

      <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-4 flex items-center justify-between text-xs">
        <span className="text-slate-300 flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
          Active order channels: <strong className="text-white">{activeChannels.join(' + ') || 'none'}</strong>
        </span>
        <span className="text-[11px] text-emerald-400/90">
          {routingStrategy === 'send_all' ? 'Send to all enabled channels' : `Fallback: ${priorityForStrategy(routingStrategy).join(' → ')}`}
        </span>
      </div>


      <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-6 space-y-4">
        <h3 className="text-lg font-bold text-white flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-emerald-400" />
          Dispatch order & fallback
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            { id: 'whatsapp_first', label: 'WhatsApp → Email → TG', desc: 'Try WhatsApp first; fall back to Email, then Telegram.' },
            { id: 'email_first', label: 'Email → WhatsApp → TG', desc: 'Try Email first; fall back to WhatsApp, then Telegram.' },
            { id: 'telegram_first', label: 'Telegram → Email → WA', desc: 'Try Telegram first; fall back to Email, then WhatsApp.' },
            { id: 'send_all', label: 'All enabled channels', desc: 'Send to every enabled channel with a customer contact.' },
          ].map((option) => (
            <label
              key={option.id}
              className={`flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer transition-all ${routingStrategy === option.id ? 'bg-emerald-950/20 border-emerald-500/50' : 'bg-slate-950 border-slate-800'}`}
            >
              <input
                type="radio"
                name="routingStrategy"
                value={option.id}
                checked={routingStrategy === option.id}
                onChange={() => setRoutingStrategy(option.id)}
                className="mt-1"
              />
              <span>
                <span className="text-xs font-bold block text-white">{option.label}</span>
                <span className="text-[11px] text-slate-400">{option.desc}</span>
              </span>
            </label>
          ))}
        </div>
      </div>

      <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div>
            <h3 className="text-lg font-bold text-white flex items-center gap-2">
              <Mail className="w-5 h-5 text-blue-400" />
              Email HTML template
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">Supports {'{customer_name}'}, {'{amount}'}, {'{trx_id}'}, {'{due_amount}'}, {'{tracking_url}'} and {'{download_url}'}.</p>
          </div>
          <button
            type="button"
            onClick={() => setShowEmailPreview((value) => !value)}
            className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-bold flex items-center gap-1.5"
          >
            {showEmailPreview ? <Code className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            {showEmailPreview ? 'View HTML' : 'Preview'}
          </button>
        </div>
        {showEmailPreview ? (
          <div className="border border-slate-800 rounded-xl overflow-hidden bg-slate-950 p-4">
            <div
              className="bg-white rounded-lg p-2 text-slate-900 overflow-auto max-h-[360px]"
              dangerouslySetInnerHTML={{
                __html: emailHtmlBody
                  .replace(/{customer_name}/g, 'Karim Ullah')
                  .replace(/{amount}/g, '৳1,500')
                  .replace(/{trx_id}/g, 'TXN998877')
                  .replace(/{due_amount}/g, '৳1,000')
                  .replace(/{tracking_url}/g, 'https://steadfast.com.bd/t/ST-998877')
                  .replace(/{download_url}/g, 'https://socialagent.site/download/demo'),
              }}
            />
          </div>
        ) : (
          <textarea
            rows={9}
            value={emailHtmlBody}
            onChange={(event) => setEmailHtmlBody(event.target.value)}
            className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3.5 text-slate-200 text-xs font-mono focus:outline-none focus:border-blue-500"
          />
        )}
      </div>

      <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-6 space-y-5">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div>
            <h3 className="text-lg font-bold text-white flex items-center gap-2">
              <Bot className="w-5 h-5 text-emerald-400" />
              Telegram message templates
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">Message body sent through the Telegram bot.</p>
          </div>
          <button
            type="button"
            onClick={saveSettings}
            disabled={saving}
            className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold flex items-center gap-2 disabled:opacity-50"
          >
            {saving ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            Save templates
          </button>
        </div>
        {[
          { label: 'Advance payment + courier tracking', value: templatePaymentSuccess, set: setTemplatePaymentSuccess },
          { label: 'Full COD order confirmation', value: templateOrderCreated, set: setTemplateOrderCreated },
          { label: 'Digital product delivery', value: templateDigitalDelivery, set: setTemplateDigitalDelivery },
        ].map((item) => (
          <div key={item.label}>
            <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-2">{item.label}</label>
            <textarea
              rows={3}
              value={item.value}
              onChange={(event) => item.set(event.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3.5 text-slate-200 text-sm focus:outline-none focus:border-emerald-500"
            />
          </div>
        ))}
        <div className="flex items-center gap-2 text-[11px] text-emerald-300/80 bg-emerald-950/30 border border-emerald-500/20 rounded-xl p-3">
          <CheckCircle2 className="w-4 h-4" />
          WhatsApp (shared brand Baileys session), Email, and Telegram follow your selected priority order. Domestic/Global SMS and legacy WhatsApp Cloud API remain OFF.
        </div>
      </div>
    </div>
  );
}

