import { useEffect, useState } from 'react';
import { Bot, CheckCircle2, Code, Eye, Mail, RefreshCw, Save, Send, ShieldCheck, Zap } from 'lucide-react';
import { showToast } from './uiBridge';
import { payApi } from '../../lib/sectionApi';
import {
  brandOptionKey,
  brandOptionLabel,
  brandOptionValue,
  isBrandFailed,
  isBrandProcessing,
} from '../../lib/brandSelection';

// Notifications has exactly TWO channels: Telegram and Email.
// WhatsApp, Domestic SMS and Global SMS were removed. The legacy columns are always
// written as `false` so an older row can never silently re-enable them.
//
// Storage: `/api/pay/read|write/notifications` (KV `section:pay:{client}:notifications:{brand}`).
// No Supabase, no Neon.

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

export default function NotificationsSettings({ user, brands = [] }) {
  const [selectedBrandId, setSelectedBrandId] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const [telegramEnabled, setTelegramEnabled] = useState(true);
  const [telegramBotUsername, setTelegramBotUsername] = useState('@SocialAgentBot');
  const [telegramChatId, setTelegramChatId] = useState('');

  const [emailEnabled, setEmailEnabled] = useState(true);
  // Customer order notification switches (OFF by default). When ON, every new order
  // auto-sends the customer an HTML email / Telegram copy with the courier tracking
  // (physical) or the digital access link, plus Report an Issue + Live Audio Call.
  const [orderNotifyEmail, setOrderNotifyEmail] = useState(false);
  const [orderNotifyTelegram, setOrderNotifyTelegram] = useState(false);
  const [emailSubject, setEmailSubject] = useState('Payment receipt & order confirmation');
  const [emailHtmlBody, setEmailHtmlBody] = useState(DEFAULT_EMAIL_HTML);
  const [showEmailPreview, setShowEmailPreview] = useState(false);

  const [routingStrategy, setRoutingStrategy] = useState('telegram_first');
  const [templatePaymentSuccess, setTemplatePaymentSuccess] = useState(
    'ধন্যবাদ {customer_name}! আপনার {amount} টাকার অগ্রিম পেমেন্ট সফল হয়েছে (বাকি {due_amount} টাকা সিওডি)। ট্র্যাকিং: {tracking_url}',
  );
  const [templateOrderCreated, setTemplateOrderCreated] = useState(
    'প্রিয় {customer_name}, আপনার {amount} টাকার ক্যাশ অন ডেলিভারি অর্ডারটি কনফার্ম হয়েছে। ট্র্যাকিং: {tracking_url}',
  );
  const [templateDigitalDelivery, setTemplateDigitalDelivery] = useState(
    'ধন্যবাদ {customer_name}! আপনার {amount} টাকার পেমেন্ট সফল হয়েছে। ডেলিভারি লিংক: {download_url}',
  );

  useEffect(() => {
    if (brands.length > 0 && !selectedBrandId) setSelectedBrandId(String(brands[0].id));
  }, [brands, selectedBrandId]);

  useEffect(() => {
    if (selectedBrandId) void loadSettings();
  }, [selectedBrandId]);

  async function loadSettings() {
    if (!selectedBrandId) return;
    setLoading(true);
    try {
      const settings = await payApi.getNotifications(selectedBrandId);
      setTelegramEnabled(settings.telegram_enabled !== false);
      setTelegramBotUsername(settings.telegram_bot_username || '@SocialAgentBot');
      setTelegramChatId(settings.telegram_chat_id || '');
      setEmailEnabled(settings.email_notification_enabled !== false);
      setOrderNotifyEmail(settings.order_notification_email === true);
      setOrderNotifyTelegram(settings.order_notification_telegram === true);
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
        email_notification_enabled: emailEnabled,
        order_notification_email: orderNotifyEmail,
        order_notification_telegram: orderNotifyTelegram,
        email_subject: emailSubject,
        email_html_body: emailHtmlBody,
        routing_strategy: routingStrategy,
        send_all_channels: routingStrategy === 'send_all',
        // Legacy channels are permanently off.
        whatsapp_enabled: false,
        fallback_to_sms: false,
        international_sms_enabled: false,
        templates: {
          payment_success: templatePaymentSuccess,
          order_created: templateOrderCreated,
          digital_delivery: templateDigitalDelivery,
        },
      });
      showToast('Telegram & Email notification settings saved!', 'success');
    } catch (error) {
      showToast(error?.message || 'Unable to save notification settings.', 'error');
    } finally {
      setSaving(false);
    }
  }

  const activeChannels = [telegramEnabled && 'Telegram', emailEnabled && 'Email'].filter(Boolean);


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
              Exactly two delivery channels: Telegram and Email. WhatsApp / Domestic SMS / Global SMS are removed.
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
        <h3 className="text-lg font-bold text-white flex items-center gap-2">
          <Mail className="w-5 h-5 text-emerald-400" />
          Customer order notification
        </h3>
        <p className="text-xs text-slate-400">
          চালু করলে প্রতিটি নতুন অর্ডারে কাস্টমারকে ব্র্যান্ডের নাম + hostname দিয়ে HTML ইমেইল / Telegram যাবে — Invoice ID, অর্ডার সারাংশ, কুরিয়ার নাম + Tracking/Consignment ID (ফিজিক্যাল) বা ডিজিটাল অ্যাক্সেস লিংক, সাথে <strong className="text-white">Report an Issue</strong> ও <strong className="text-white">Live Audio Call</strong> বাটন।
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className={`flex items-center justify-between p-4 rounded-xl border cursor-pointer transition-all ${orderNotifyEmail ? 'bg-emerald-950/20 border-emerald-500/40' : 'bg-slate-950 border-slate-800'}`}>
            <span className="text-sm font-bold text-white">Order notification · Email</span>
            <span className="relative inline-flex items-center">
              <input type="checkbox" checked={orderNotifyEmail} onChange={(event) => setOrderNotifyEmail(event.target.checked)} className="sr-only peer" />
              <span className="w-9 h-5 bg-slate-800 rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-600" />
            </span>
          </label>
          <label className={`flex items-center justify-between p-4 rounded-xl border cursor-pointer transition-all ${orderNotifyTelegram ? 'bg-emerald-950/20 border-emerald-500/40' : 'bg-slate-950 border-slate-800'}`}>
            <span className="text-sm font-bold text-white">Order notification · Telegram</span>
            <span className="relative inline-flex items-center">
              <input type="checkbox" checked={orderNotifyTelegram} onChange={(event) => setOrderNotifyTelegram(event.target.checked)} className="sr-only peer" />
              <span className="w-9 h-5 bg-slate-800 rounded-full peer peer-checked:after:translate-x-full after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-emerald-600" />
            </span>
          </label>
        </div>
      </div>

      <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-4 flex items-center justify-between text-xs">
        <span className="text-slate-300 flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
          Active channels: <strong className="text-white">{activeChannels.join(' + ') || 'none'}</strong>
        </span>
        <span className="text-[11px] text-emerald-400/90">First channel → fallback second channel</span>
      </div>


      <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-6 space-y-4">
        <h3 className="text-lg font-bold text-white flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-emerald-400" />
          Dispatch order & fallback
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {[
            { id: 'telegram_first', label: 'Telegram → Email', desc: 'Try Telegram first; fall back to Email.' },
            { id: 'email_first', label: 'Email → Telegram', desc: 'Try Email first; fall back to Telegram.' },
            { id: 'send_all', label: 'Both channels', desc: 'Send Telegram and Email one by one.' },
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
          Only Telegram and Email are delivered. WhatsApp, Domestic SMS and Global SMS are not used anywhere in this page.
        </div>
      </div>
    </div>
  );
}

