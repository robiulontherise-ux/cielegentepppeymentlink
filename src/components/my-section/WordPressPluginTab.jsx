import { useState } from 'react';
import { CheckCircle2, Download, Plug, ShieldAlert, Video } from 'lucide-react';
import { downloadWordPressPluginZip } from '../../lib/wordpressPluginSource';
import { useLanguage } from '../../context/LanguageContext.jsx';

export default function WordPressPluginTab({ showToast }) {
  const { t, tGuide, guideDir } = useLanguage();
  const [downloading, setDownloading] = useState(false);

  async function handleDownload() {
    setDownloading(true);
    try {
      await downloadWordPressPluginZip();
      showToast('WordPress plugin ZIP downloaded!', 'success');
    } catch {
      showToast('Failed to generate plugin ZIP.', 'error');
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="ms-container ms-narrow ms-stack-lg">
      <div>
        <h2 className="ms-heading-lg ms-flex-head ms-mb-xs">
          <Plug size={26} className="ms-text-blue" />
          WordPress WooCommerce Plugin
        </h2>
        <p dir={guideDir} className="ms-muted-sm">
          {t('wordpress.subtitle', 'Download the WordPress plugin and follow the setup guide.')}
        </p>
      </div>

      <div className="ms-panel ms-stack-lg">
        <div className="ms-plugin-header">
          <div>
            <div className="ms-chip-group ms-mb-sm">
              <span className="ms-badge-blue-outline">WooCommerce v2.8.0 • Live API & Webhook Synced</span>
              <span className="ms-badge-emerald-outline">Mixed-Cart Blocker Included</span>
            </div>
            <h3 className="ms-heading-md ms-flex-head">
              <Plug size={20} className="ms-text-blue" /> Social Agent WooCommerce Plugin
            </h3>
            <p dir={guideDir} className="ms-muted-xs ms-mt-xs">
              {tGuide(
                'আপনার ওয়ার্ডপ্রেস সাইটে পেমেন্ট গেটওয়ে যুক্ত করতে updated plugin ZIP ডাউনলোড করুন। এতে brand_unique_code, cart mapping, checkout.paid ও checkout.test webhook handling, বাধ্যতামূলক x-sa-signature (HMAC-SHA256) verification এবং পেমেন্ট কনফার্ম (paid) হওয়ার পরই PDF / Google Drive / Telegram digital delivery দেখানোর সিকিউরিটি রয়েছে।',
                'Download the updated plugin ZIP to connect payment gateways to your WordPress site. Includes brand_unique_code, cart mapping, checkout.paid and checkout.test webhook handling, mandatory x-sa-signature (HMAC-SHA256) verification, and paid-only digital delivery protection.',
              )}
            </p>
          </div>
          <button type="button" className="ms-btn ms-btn-blue-lg" disabled={downloading} onClick={handleDownload}>
            <Download size={16} /> {downloading ? 'Preparing ZIP…' : 'Download Plugin (.zip)'}
          </button>
        </div>

        <div className="ms-two-col-grid">
          <div className="ms-rule-card emerald">
            <span className="ms-rule-title emerald">
              <CheckCircle2 size={16} /> {tGuide('১. সিঙ্গেল ডিজিটাল কোর্স নিয়ম', '1. Single digital course rule')}
            </span>
            <p dir={guideDir}>
              {tGuide(
                'ডিজিটাল কোর্স ও পাসকোড সুরক্ষার স্বার্থে একবারে ১টির বেশি ডিজিটাল প্রোডাক্ট অর্ডার করা নিষিদ্ধ। ১টির বেশি নিলে প্লাগইন চেকআউটে এরর দেবে।',
                'To protect digital courses and passcodes, ordering more than 1 digital product at a time is blocked at checkout.',
              )}
            </p>
          </div>
          <div className="ms-rule-card rose">
            <span className="ms-rule-title rose">
              <ShieldAlert size={16} /> {tGuide('২. মিক্সড কার্ট প্রতিরোধ (উভয় একসাথে নিষিদ্ধ)', '2. Mixed-cart blocker')}
            </span>
            <p dir={guideDir}>
              {tGuide(
                'কার্টে ফিজিক্যাল ও ডিজিটাল প্রোডাক্ট একসাথে নিলে প্লাগইন নিজে থেকেই চেকআউট আটকে দিয়ে গ্রাহককে যেকোনো একটি ক্যাটাগরি আলাদা অর্ডার করার নোটিশ দেবে।',
                'If physical and digital products are mixed in the cart, checkout is blocked automatically so customers order each category separately.',
              )}
            </p>
          </div>
        </div>

        <button
          type="button"
          className="ms-btn ms-btn-slate-full"
          onClick={() => showToast('Plugin setup video guide will be published soon.', 'success')}
        >
          <Video size={16} /> Plugin Setup Guide Video
        </button>
      </div>
    </div>
  );
}
