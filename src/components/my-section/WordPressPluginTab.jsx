import { useState } from 'react';
import { CheckCircle2, Download, Plug, ShieldAlert, Video } from 'lucide-react';
import { downloadWordPressPluginZip } from '../../lib/wordpressPluginSource';

export default function WordPressPluginTab({ showToast }) {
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
        <p className="ms-muted-sm">ওয়ার্ডপ্রেস প্লাগইন ডাউনলোড এবং সেটআপ গাইড।</p>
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
            <p className="ms-muted-xs ms-mt-xs">
              আপনার ওয়ার্ডপ্রেস সাইটে পেমেন্ট গেটওয়ে যুক্ত করতে updated plugin ZIP ডাউনলোড করুন। এতে <code>brand_unique_code</code>, <code>cart</code> mapping, <code>checkout.paid</code> ও <code>checkout.test</code> webhook handling, বাধ্যতামূলক <code>x-sa-signature</code> (HMAC-SHA256) verification এবং পেমেন্ট কনফার্ম (<code>paid</code>) হওয়ার পরই PDF / Google Drive / Telegram digital delivery দেখানোর সিকিউরিটি রয়েছে।
            </p>
          </div>
          <button type="button" className="ms-btn ms-btn-blue-lg" disabled={downloading} onClick={handleDownload}>
            <Download size={16} /> {downloading ? 'Preparing ZIP…' : 'Download Plugin (.zip)'}
          </button>
        </div>

        <div className="ms-two-col-grid">
          <div className="ms-rule-card emerald">
            <span className="ms-rule-title emerald">
              <CheckCircle2 size={16} /> ১. সিঙ্গেল ডিজিটাল কোর্স নিয়ম
            </span>
            <p>
              ডিজিটাল কোর্স ও পাসকোড সুরক্ষার স্বার্থে একবারে ১টির বেশি ডিজিটাল প্রোডাক্ট অর্ডার করা নিষিদ্ধ। ১টির বেশি নিলে প্লাগইন চেকআউটে এরর দেবে।
            </p>
          </div>
          <div className="ms-rule-card rose">
            <span className="ms-rule-title rose">
              <ShieldAlert size={16} /> ২. মিক্সড কার্ট প্রতিরোধ (উভয় একসাথে নিষিদ্ধ)
            </span>
            <p>
              কার্টে ফিজিক্যাল ও ডিজিটাল প্রোডাক্ট একসাথে নিলে প্লাগইন নিজে থেকেই চেকআউট আটকে দিয়ে গ্রাহককে যেকোনো একটি ক্যাটাগরি আলাদা অর্ডার করার নোটিশ দেবে।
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
