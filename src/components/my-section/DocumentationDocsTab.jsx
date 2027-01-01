import React, { useState } from 'react';
import { 
  Copy, 
  Check, 
  Send, 
  Truck, 
  Package, 
  FileCode2, 
  Sparkles, 
  Webhook, 
  ShieldCheck, 
  Layers,
  Cpu,
  AlertCircle,
  Info,
  HelpCircle,
  Link2
} from 'lucide-react';
import { copyToClipboard } from './shared';

export default function DocumentationDocsTab({ showToast }) {
  const [copiedIndex, setCopiedIndex] = useState(null);
  const [activeTab, setActiveTab] = useState('three-products');
  const [productSubTab, setProductSubTab] = useState('digital');
  const [frameworkTab, setFrameworkTab] = useState('laravel');
  const [webhookFrameworkTab, setWebhookFrameworkTab] = useState('laravel');

  const handleCopy = async (text, index) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedIndex(index);
      showToast?.('Code copied to clipboard!', 'success');
      setTimeout(() => setCopiedIndex(null), 2000);
    } else {
      showToast?.('Failed to copy code.', 'error');
    }
  };

  const getWebhookCode = () => {
    switch (webhookFrameworkTab) {
      case 'laravel':
        return laravelWebhookCode;
      case 'php':
        return rawPhpWebhookCode;
      case 'nodejs':
        return nodeJsWebhookCode;
      case 'python':
        return pythonWebhookCode;
      default:
        return laravelWebhookCode;
    }
  };

  const getWebhookFileName = () => {
    switch (webhookFrameworkTab) {
      case 'laravel':
        return 'app/Http/Controllers/SocialAgentWebhookController.php';
      case 'php':
        return 'webhook.php (Core PHP)';
      case 'nodejs':
        return 'controllers/webhookController.js (Express)';
      case 'python':
        return 'views_webhook.py (Django / Flask)';
      default:
        return 'SocialAgentWebhookController.php';
    }
  };

  const getFrameworkCode = () => {
    switch (frameworkTab) {
      case 'laravel':
        return laravelFullController;
      case 'php':
        return rawPhpController;
      case 'nodejs':
        return nodeJsFullController;
      case 'python':
        return pythonFullController;
      default:
        return laravelFullController;
    }
  };

  const getFrameworkFileName = () => {
    switch (frameworkTab) {
      case 'laravel':
        return 'app/Http/Controllers/PaymentController.php';
      case 'php':
        return 'process_payment.php (Core PHP)';
      case 'nodejs':
        return 'controllers/paymentController.js (Express)';
      case 'python':
        return 'views.py / payment.py (Django / Flask)';
      default:
        return 'PaymentController.php';
    }
  };

  return (
    <div className="devdocs-scope">
    <div className="max-w-5xl mx-auto space-y-6 text-slate-200">
      {/* Top Banner */}
      <div className="bg-gradient-to-r from-emerald-950/60 via-slate-900/80 to-slate-900 border border-emerald-500/30 rounded-3xl p-6 sm:p-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6 shadow-xl">
        <div className="space-y-2">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/10 text-emerald-400 text-xs font-semibold border border-emerald-500/20">
            <Sparkles className="w-3.5 h-3.5" /> Official API Release v2.5 • Zero-Waste Engine
          </div>
          <h2 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
            Social Agent Multi-Product & Developer Docs
          </h2>
          <p className="text-xs sm:text-sm text-slate-300 max-w-xl leading-relaxed">
            Laravel, Raw PHP, Node.js, Python এবং কাস্টম ওয়েবসাইটের জন্য Digital, Physical Advance ও 100% Full COD ইন্টিগ্রেশন স্পেসিফিকেশন।
          </p>
        </div>
      </div>

      {/* Cart Integrity & Prohibited Mixed Cart Banner */}
      <div className="bg-slate-900/80 border-2 border-amber-500/30 rounded-3xl p-6 space-y-4 shadow-xl">
        <div className="flex items-center gap-2.5 text-amber-400 font-bold text-base">
          <AlertCircle className="w-5 h-5 text-amber-400 shrink-0" />
          <span>প্রোডাক্ট অর্ডার ও কার্ট পলিসি (Cart Integrity & Prohibited Rules):</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="p-4 rounded-2xl bg-slate-950 border border-amber-500/20 space-y-2">
            <div className="text-xs font-bold text-amber-300 flex items-center gap-1.5">
              <span className="w-4 h-4 rounded-full bg-amber-500/20 text-amber-400 flex items-center justify-center text-[10px]">১</span>
              একই অর্ডারে সর্বোচ্চ ১টি ডিজিটাল প্রোডাক্ট
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              স্বয়ংক্রিয় পাসকোড, টেলিগ্রাম ইনভাইট ও ড্রাইভ লিংকের পূর্ণ নিরাপত্তা নিশ্চিত করতে গ্রাহক একবারে সর্বোচ্চ ১টি ডিজিটাল প্রোডাক্ট কিনতে পারবেন।
            </p>
          </div>

          <div className="p-4 rounded-2xl bg-slate-950 border border-emerald-500/20 space-y-2">
            <div className="text-xs font-bold text-emerald-400 flex items-center gap-1.5">
              <span className="w-4 h-4 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center text-[10px]">২</span>
              একাধিক ফিজিক্যাল প্রোডাক্ট কার্ট অনুমোদন (Allowed)
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              গ্রাহক চাইলে কার্টে যত ইচ্ছা একাধিক ফিজিক্যাল প্রোডাক্ট একসাথে যুক্ত করে অর্ডার করতে পারবেন। কার্টের মোট পণ্যের মূল্য ও কুরিয়ার ফি একত্রিত করে অ্যাডভান্স বা COD প্রসেস হবে।
            </p>
          </div>

          <div className="p-4 rounded-2xl bg-slate-950 border border-red-500/20 space-y-2">
            <div className="text-xs font-bold text-red-400 flex items-center gap-1.5">
              <span className="w-4 h-4 rounded-full bg-red-500/20 text-red-400 flex items-center justify-center text-[10px]">৩</span>
              মিক্সড কার্ট সম্পূর্ণ নিষিদ্ধ (Mixed Cart Prohibited)
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              ডিজিটাল এবং ফিজিক্যাল প্রোডাক্ট একই সাথে এক অর্ডারে কেনা যাবে না। কারণ ডিজিটাল পণ্যে তাৎক্ষণিক ১০০% পেমেন্ট লাগে, আর ফিজিক্যাল পণ্যে কুরিয়ার ও অ্যাডভান্স হ্যান্ডলিং প্রয়োজন।
            </p>
          </div>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="flex gap-2 border-b border-slate-800 pb-px overflow-x-auto">
        <button
          onClick={() => setActiveTab('three-products')}
          className={`px-4 py-2.5 text-xs font-bold rounded-t-xl transition-all flex items-center gap-2 border-b-2 whitespace-nowrap ${
            activeTab === 'three-products'
              ? 'border-emerald-500 text-emerald-400 bg-slate-900'
              : 'border-transparent text-slate-400 hover:text-white'
          }`}
        >
          <Layers className="w-4 h-4" /> ১. ৪ ধরনের প্রোডাক্ট ও JSON
        </button>

        <button
          onClick={() => setActiveTab('laravel')}
          className={`px-4 py-2.5 text-xs font-bold rounded-t-xl transition-all flex items-center gap-2 border-b-2 whitespace-nowrap ${
            activeTab === 'laravel'
              ? 'border-emerald-500 text-emerald-400 bg-slate-900'
              : 'border-transparent text-slate-400 hover:text-white'
          }`}
        >
          <FileCode2 className="w-4 h-4" /> ২. Backend & Custom Code (PHP/JS/Python)
        </button>

        <button
          onClick={() => setActiveTab('webhook')}
          className={`px-4 py-2.5 text-xs font-bold rounded-t-xl transition-all flex items-center gap-2 border-b-2 whitespace-nowrap ${
            activeTab === 'webhook'
              ? 'border-emerald-500 text-emerald-400 bg-slate-900'
              : 'border-transparent text-slate-400 hover:text-white'
          }`}
        >
          <Webhook className="w-4 h-4" /> ৩. Webhook & রিয়েল-টাইম সিঙ্ক
        </button>

        

        <button
          onClick={() => setActiveTab('overview')}
          className={`px-4 py-2.5 text-xs font-bold rounded-t-xl transition-all flex items-center gap-2 border-b-2 whitespace-nowrap ${
            activeTab === 'overview'
              ? 'border-emerald-500 text-emerald-400 bg-slate-900'
              : 'border-transparent text-slate-400 hover:text-white'
          }`}
        >
          <ShieldCheck className="w-4 h-4" /> ৪. API Credentials & Base URL
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('payment-link')}
          className={`px-4 py-2.5 text-xs font-bold rounded-t-xl transition-all flex items-center gap-2 border-b-2 whitespace-nowrap ${
            activeTab === 'payment-link'
              ? 'border-cyan-500 text-cyan-400 bg-slate-900'
              : 'border-transparent text-slate-400 hover:text-white'
          }`}
        >
          <Link2 className="w-4 h-4" /> ৫. Custom Site Payment Link
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('schema-sync')}
          className={`px-4 py-2.5 text-xs font-bold rounded-t-xl transition-all flex items-center gap-2 border-b-2 whitespace-nowrap ${
            activeTab === 'schema-sync'
              ? 'border-emerald-500 text-emerald-400 bg-slate-900'
              : 'border-transparent text-slate-400 hover:text-white'
          }`}
        >
          <Package className="w-4 h-4" /> ৬. Canonical Schema & Catalog Sync
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('tour-confused')}
          className={`px-4 py-2.5 text-xs font-bold rounded-t-xl transition-all flex items-center gap-2 border-b-2 whitespace-nowrap ${
            activeTab === 'tour-confused'
              ? 'border-amber-500 text-amber-400 bg-slate-900'
              : 'border-transparent text-slate-400 hover:text-white'
          }`}
        >
          <HelpCircle className="w-4 h-4" /> Tour / Confused?
        </button>
      </div>

      {/* TAB 1: THREE PRODUCT TYPES & JSON */}
      {activeTab === 'three-products' && (
        <div className="space-y-6">
          {/* Sub Tab Switcher */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <button
              onClick={() => setProductSubTab('digital')}
              className={`p-4 rounded-2xl border text-left transition-all ${
                productSubTab === 'digital'
                  ? 'bg-blue-950/40 border-blue-500 text-white shadow-lg shadow-blue-500/10'
                  : 'bg-slate-900/60 border-slate-800 text-slate-400 hover:border-slate-700'
              }`}
            >
              <div className="flex items-center gap-2 font-bold text-xs text-blue-400 mb-1">
                <Send className="w-4 h-4" /> ১. Digital Product (100% Pay)
              </div>
              <div className="text-[11px] text-slate-300 leading-snug">
                ১০০% পেমেন্ট + সাকসেস URL আবশ্যক + Telegram/FB/Drive লিংক ও পাসকোড ডেলিভারি।
              </div>
            </button>

            <button
              onClick={() => setProductSubTab('physical_advance')}
              className={`p-4 rounded-2xl border text-left transition-all ${
                productSubTab === 'physical_advance'
                  ? 'bg-amber-950/40 border-amber-500 text-white shadow-lg shadow-amber-500/10'
                  : 'bg-slate-900/60 border-slate-800 text-slate-400 hover:border-slate-700'
              }`}
            >
              <div className="flex items-center gap-2 font-bold text-xs text-amber-400 mb-1">
                <Truck className="w-4 h-4" /> ২. Physical (Advance + Courier Fee)
              </div>
              <div className="text-[11px] text-slate-300 leading-snug">
                মোট মূল্য + কুরিয়ার চার্জ থেকে ১৫০৳ অগ্রিম চার্জ এবং বাকি টাকা কুরিয়ারে ডিউ কালেকশন।
              </div>
            </button>

            <button
              onClick={() => setProductSubTab('physical_full_payment')}
              className={`p-4 rounded-2xl border text-left transition-all ${
                productSubTab === 'physical_full_payment'
                  ? 'bg-cyan-950/40 border-cyan-500 text-white shadow-lg shadow-cyan-500/10'
                  : 'bg-slate-900/60 border-slate-800 text-slate-400 hover:border-slate-700'
              }`}
            >
              <div className="flex items-center gap-2 font-bold text-xs text-cyan-400 mb-1">
                <Package className="w-4 h-4" /> ৩. Physical Full Payment
              </div>
              <div className="text-[11px] text-slate-300 leading-snug">
                পণ্য ও কুরিয়ার চার্জের সম্পূর্ণ টাকা অনলাইনে; courier due COD = ০৳।
              </div>
            </button>

            <button
              onClick={() => setProductSubTab('physical_cod')}
              className={`p-4 rounded-2xl border text-left transition-all ${
                productSubTab === 'physical_cod'
                  ? 'bg-emerald-950/40 border-emerald-500 text-white shadow-lg shadow-emerald-500/10'
                  : 'bg-slate-900/60 border-slate-800 text-slate-400 hover:border-slate-700'
              }`}
            >
              <div className="flex items-center gap-2 font-bold text-xs text-emerald-400 mb-1">
                <Package className="w-4 h-4" /> ৪. Physical (100% COD + Courier Fee)
              </div>
              <div className="text-[11px] text-slate-300 leading-snug">
                গেটওয়েতে ০৳ চার্জ। পণ্যমূল্য + কুরিয়ার ফি সহ মোট টাকা ডেলিভারিতে আদায় ও কুরিয়ার বুকিং।
              </div>
            </button>
          </div>

          {/* Sub Tab Content 1: Digital */}
          {productSubTab === 'digital' && (
            <div className="bg-slate-900/60 border border-slate-800 rounded-3xl p-6 sm:p-8 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-blue-500/10 text-blue-400 text-xs font-semibold border border-blue-500/20 mb-2">
                    <Send className="w-3.5 h-3.5" /> 100% Digital Payment Payload
                  </div>
                  <h3 className="text-lg font-bold text-white">Digital Product JSON Payload Specification</h3>
                  <p className="text-xs text-slate-400">
                    ফুল পেমেন্ট সফল হওয়ার সাথে সাথে গ্রাহককে <code>success_url</code>-এ ফিরিয়ে আনা হয় এবং স্ক্রিনে পাসকোড দেওয়া হয়।
                  </p>
                </div>
                <button
                  onClick={() => handleCopy(digitalJsonPayload, 1)}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold rounded-xl text-xs flex items-center gap-1.5 transition-all border border-slate-700 shrink-0 self-start sm:self-auto"
                >
                  {copiedIndex === 1 ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />} Copy JSON
                </button>
              </div>

              <pre className="bg-slate-950 p-4 sm:p-5 rounded-2xl border border-slate-800 text-xs font-mono text-blue-300 overflow-x-auto leading-relaxed">
{digitalJsonPayload}
              </pre>

              {/* Mandatory vs Optional Table for Digital */}
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse border border-slate-800 rounded-xl overflow-hidden">
                  <thead>
                    <tr className="bg-slate-950 text-slate-300 font-semibold border-b border-slate-800">
                      <th className="p-3">ফিল্ড নেম</th>
                      <th className="p-3">স্ট্যাটাস</th>
                      <th className="p-3">বিবরণ ও সার্ভিস গাইডলাইন</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 text-slate-400">
                    <tr>
                      <td className="p-3 font-mono text-blue-300">order_id</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 text-[10px] font-bold">বাধ্যতামূলক (Must)</span></td>
                      <td className="p-3 text-slate-300">ক্লায়েন্টের unique order ID; এটি বাধ্যতামূলক।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-blue-300">product_name</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]">ঐচ্ছিক (Optional)</span></td>
                      <td className="p-3 text-slate-300">শুধু invoice বা checkout-এ display করার জন্য; order matching-এর জন্য ব্যবহার হবে না।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-blue-300">product_type</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 text-[10px] font-bold">বাধ্যতামূলক (Must)</span></td>
                      <td className="p-3 text-slate-300">মান হতে হবে <code>"digital"</code>।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-blue-300">currency</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 text-[10px] font-bold">বাধ্যতামূলক (Must)</span></td>
                      <td className="p-3 text-slate-300">মুদ্রার কোড (যেমন: <code>"USD"</code>, <code>"BDT"</code>, <code>"EUR"</code>, <code>"GBP"</code>, <code>"USDT"</code>)। <strong>বাধ্যতামূলক:</strong> যেহেতু দেশ ও গেটওয়েভেদে একই সংখ্যার মূল্যের বিশাল পার্থক্য (যেমন ১০০ USD এবং ১০০ BDT এক নয়), তাই সঠিক কারেন্সি কোড পাঠানো বাধ্যতামূলক। পে-লোডে না পাঠালে সিস্টেম স্বয়ংক্রিয়ভাবে ব্র্যান্ড/গেটওয়ের ডিফল্ট কারেন্সি ফ্রন্টএন্ডে প্রদর্শন করবে।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-blue-300">amount</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 text-[10px] font-bold">বাধ্যতামূলক (Must)</span></td>
                      <td className="p-3 text-slate-300">ডিজিটাল পণ্যের ১০০% সম্পূর্ণ মূল্য।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-blue-300">success_url</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 text-[10px] font-bold">বাধ্যতামূলক (Must)</span></td>
                      <td className="p-3 text-slate-300">পেমেন্ট সফল হলে আপনার ওয়েবসাইটের যে পেজে কাস্টমারকে রিডাইরেক্ট করা হবে।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-blue-300">telegram_link / facebook_group_link / google_drive_link</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]">ঐচ্ছিক (Optional)</span></td>
                      <td className="p-3 text-slate-300">১টি, ২টি, ৩টি লিংক পাঠাতে পারেন অথবা কোনো লিংক না পাঠালেও চলবে।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-blue-300">customer_phone</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-indigo-500/10 text-indigo-300 text-[10px] font-semibold">ঐচ্ছিক (সার্ভিস নির্ভর)</span></td>
                      <td className="p-3 text-slate-300">গ্রাহকের মোবাইল নম্বর। আপনার ব্র্যান্ডে যদি <strong>SMS বা WhatsApp নোটিফিকেশন সার্ভিস অন</strong> থাকে, তবে অর্ডার সফল হওয়ার পর ফোনে নিশ্চিতকরণ মেসেজ ও পাসকোড পাঠাতে এই নম্বর পাঠানো <strong>আবশ্যক</strong> (অন্যথায় কোন নম্বরে সাকসেস মেসেজ যাবে?)। সার্ভিস সক্রিয় না থাকলে না পাঠালেও কোনো সমস্যা নেই।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-blue-300">customer_email</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-indigo-500/10 text-indigo-300 text-[10px] font-semibold">ঐচ্ছিক (সার্ভিস নির্ভর)</span></td>
                      <td className="p-3 text-slate-300">গ্রাহকের ইমেইল। ব্র্যান্ডে যদি <strong>Email সার্ভিস অন</strong> থাকে, তবে ডিজিটাল এক্সেস লিঙ্ক ও ডিজিটাল ইনভয়েস গ্রাহকের ইনবক্সে পৌঁছাতে ইমেইল পাঠানো <strong>আবশ্যক</strong>। SMS ও Email উভয় সার্ভিস অন থাকলে দুটি ফিল্ডই পাঠাতে হবে। কোনো সার্ভিস চালু না থাকলে না পাঠালেও চলবে।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-blue-300">customer_name</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]">ঐচ্ছিক (সুপারিশকৃত)</span></td>
                      <td className="p-3 text-slate-300">গ্রাহকের নাম (ড্যাশবোর্ড ইনভয়েস ও মেসেজে ব্যক্তিগতকরণের জন্য সুপারিশকৃত)।</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* Service Policy Notice Box for Digital */}
              <div className="bg-slate-950/80 border border-slate-800/80 rounded-2xl p-4 text-xs space-y-2">
                <div className="flex items-center gap-2 font-bold text-blue-400">
                  <Info className="w-4 h-4 shrink-0" />
                  <span>সার্ভিস ইন্টিগ্রেশন নোট (Digital Products):</span>
                </div>
                <p className="text-slate-400 leading-relaxed text-[11px]">
                  ডিজিটাল পণ্যের ক্ষেত্রে ক্লায়েন্টের ওয়েবসাইটে গ্রাহক ইতিমধ্যে লগইন বা রেজিস্টার্ড অবস্থায় থাকতে পারেন। Social Agent কোর গেটওয়েতে নাম, ফোন বা ইমেইল পাঠানো বাধ্যতামূলক নয়। তবে আপনার ব্র্যান্ডে যদি <strong>SMS / WhatsApp / Email সার্ভিস</strong> সক্রিয় করা থাকে, তবে সেই সার্ভিসগুলোর মাধ্যমে সফল ডেলিভারি নিশ্চিত করতে সংশ্লিষ্ট ফিল্ডগুলো পাঠাতে হবে। কোনো সার্ভিস সক্রিয় না থাকলে এগুলো ছাড়া শুধু <code>order_id</code>, <code>amount</code> ও <code>success_url</code> পাঠালেই চলবে।
                </p>
              </div>
            </div>
          )}

          {/* Sub Tab Content 2: Physical Advance */}
          {productSubTab === 'physical_advance' && (
            <div className="bg-slate-900/60 border border-slate-800 rounded-3xl p-6 sm:p-8 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/10 text-amber-400 text-xs font-semibold border border-amber-500/20 mb-2">
                    <Truck className="w-3.5 h-3.5" /> Advance Payment + Courier Delivery Charge
                  </div>
                  <h3 className="text-lg font-bold text-white">Physical Product (Advance + COD) JSON Payload</h3>
                  <p className="text-xs text-slate-400">
                    পণ্যের মূল্য + কুরিয়ার চার্জ থেকে অগ্রিম ফি চার্জ হবে এবং অবশিষ্ট টাকা কুরিয়ারে ডিউ থাকবে।
                  </p>
                </div>
                <button
                  onClick={() => handleCopy(advanceJsonPayload, 2)}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold rounded-xl text-xs flex items-center gap-1.5 transition-all border border-slate-700 shrink-0 self-start sm:self-auto"
                >
                  {copiedIndex === 2 ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />} Copy JSON
                </button>
              </div>

              <pre className="bg-slate-950 p-4 sm:p-5 rounded-2xl border border-slate-800 text-xs font-mono text-amber-300 overflow-x-auto leading-relaxed">
{advanceJsonPayload}
              </pre>

              {/* Mandatory vs Optional Table for Physical Advance */}
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse border border-slate-800 rounded-xl overflow-hidden">
                  <thead>
                    <tr className="bg-slate-950 text-slate-300 font-semibold border-b border-slate-800">
                      <th className="p-3">ফিল্ড নেম</th>
                      <th className="p-3">স্ট্যাটাস</th>
                      <th className="p-3">বিবরণ ও সার্ভিস গাইডলাইন</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 text-slate-400">
                    <tr>
                      <td className="p-3 font-mono text-amber-300">order_id</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 text-[10px] font-bold">বাধ্যতামূলক (Must)</span></td>
                      <td className="p-3 text-slate-300">ক্লায়েন্টের unique order ID; এটি বাধ্যতামূলক।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-amber-300">product_name</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]">ঐচ্ছিক (Optional)</span></td>
                      <td className="p-3 text-slate-300">শুধু invoice বা checkout-এ display করার জন্য; order matching-এর জন্য ব্যবহার হবে না।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-amber-300">product_type</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 text-[10px] font-bold">বাধ্যতামূলক (Must)</span></td>
                      <td className="p-3 text-slate-300">মান হতে হবে <code>"physical_advance"</code>।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-amber-300">currency</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 text-[10px] font-bold">বাধ্যতামূলক (Must)</span></td>
                      <td className="p-3 text-slate-300">মুদ্রার কোড (যেমন: <code>"USD"</code>, <code>"BDT"</code>, <code>"EUR"</code>, <code>"GBP"</code>)। <strong>বাধ্যতামূলক:</strong> বিভিন্ন দেশে ও গেটওয়েতে মুদ্রার মানের ভিন্নতার কারণে কারেন্সি উল্লেখ করা বাধ্যতামূলক। পে-লোডে না পেলে ব্র্যান্ড/গেটওয়ে কনফিগ থেকে ফ্রন্টএন্ডে কারেন্সি প্রদর্শিত হবে।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-amber-300">product_price</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 text-[10px] font-bold">বাধ্যতামূলক (Must)</span></td>
                      <td className="p-3 text-slate-300">পণ্যের মূল মূল্য (যেমন: ১২৫০ ৳)।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-amber-300">courier_charge</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 text-[10px] font-bold">বাধ্যতামূলক (Must)</span></td>
                      <td className="p-3 text-slate-300">ডেলিভারি ফি (যেমন: ১২০ ৳)।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-amber-300">advance_amount</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 text-[10px] font-bold">বাধ্যতামূলক (Must)</span></td>
                      <td className="p-3 text-slate-300">অনলাইন গেটওয়েতে কাস্টমার থেকে তাৎক্ষণিক advance charge (যেমন: ১৫০ ৳)। Total-এর সমান বা বেশি হলে due COD শূন্য হবে।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-amber-300">success_url</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]">ঐচ্ছিক (Optional)</span></td>
                      <td className="p-3 text-slate-300">পেমেন্ট সফল হলে আপনার ওয়েবসাইটের অর্ডার সাকসেস পেজে রিডাইরেক্ট করার URL।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-amber-300">customer_address</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-amber-500/10 text-amber-300 text-[10px] font-semibold">ঐচ্ছিক (কুরিয়ার সার্ভিস নির্ভর)</span></td>
                      <td className="p-3 text-slate-300">গ্রাহকের সম্পূর্ণ ডেলিভারি ঠিকানা। আপনি যদি Social Agent ড্যাশবোর্ডে <strong>অটো কুরিয়ার বুকিং (Auto Courier / 1-Click Booking)</strong> সার্ভিস অন রাখেন, তবে কুরিয়ার সিস্টেমে পার্সেল বুক করার জন্য গ্রাহকের সম্পূর্ণ ঠিকানা পাঠানো <strong>আবশ্যক</strong>। অটো কুরিয়ার সার্ভিস ব্যবহার না করলে এটি না পাঠালেও চলবে।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-amber-300">customer_phone</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-indigo-500/10 text-indigo-300 text-[10px] font-semibold">ঐচ্ছিক (সার্ভিস নির্ভর)</span></td>
                      <td className="p-3 text-slate-300">কুরিয়ার ডেলিভারিম্যানের সাথে যোগাযোগ এবং SMS/WhatsApp নোটিফিকেশন সার্ভিস অন থাকলে মোবাইল নম্বর পাঠানো <strong>আবশ্যক</strong>। সার্ভিস চালু না থাকলে না পাঠালেও কোনো সমস্যা নেই।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-amber-300">customer_email</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-indigo-500/10 text-indigo-300 text-[10px] font-semibold">ঐচ্ছিক (সার্ভিস নির্ভর)</span></td>
                      <td className="p-3 text-slate-300">গ্রাহককে ডিজিটাল ইনভয়েস ও ট্র্যাকিং রসিদ পাঠাতে ইমেইল সার্ভিস অন থাকলে গ্রাহকের ইমেইল পাঠানো <strong>আবশ্যক</strong>।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-amber-300">customer_name</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]">ঐচ্ছিক (Optional)</span></td>
                      <td className="p-3 text-slate-300">পার্সেল রিসিভারের নাম (কুরিয়ার শিপমেন্ট লেবেল ও ইনভয়েসের জন্য)।</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* Service Policy Notice Box for Physical Advance */}
              <div className="bg-slate-950/80 border border-slate-800/80 rounded-2xl p-4 text-xs space-y-2">
                <div className="flex items-center gap-2 font-bold text-amber-400">
                  <Info className="w-4 h-4 shrink-0" />
                  <span>সার্ভিস ইন্টিগ্রেশন নোট (Advance + COD):</span>
                </div>
                <p className="text-slate-400 leading-relaxed text-[11px]">
                  ক্লায়েন্টের ওয়েবসাইটে চেকআউটের সময় কাস্টমার ইতোমধ্যে তার নাম, ফোন ও ঠিকানা পূরণ করে থাকেন। আপনার ব্র্যান্ডে যদি <strong>অটো কুরিয়ার বুকিং</strong> চালু থাকে, তবে কুরিয়ার বুকিং সফল করতে <code>customer_address</code> এবং <code>customer_phone</code> পাঠানো আবশ্যক। একইভাবে <strong>SMS বা Email নোটিফিকেশন</strong> চালু থাকলে স্বয়ংক্রিয় মেসেজ প্রেরণের জন্য ফোন বা ইমেইল পাঠাবেন। সার্ভিসগুলো বন্ধ থাকলে ফিল্ডগুলো না পাঠালেও সিস্টেম স্বাভাবিকভাবে কাজ করবে।
                </p>
              </div>
            </div>
          )}

          {/* Sub Tab Content 3: Physical Full Payment */}
          {productSubTab === 'physical_full_payment' && (
            <div className="bg-slate-900/60 border border-cyan-500/30 rounded-3xl p-6 sm:p-8 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-cyan-500/10 text-cyan-400 text-xs font-semibold border border-cyan-500/20 mb-2">
                    <Package className="w-3.5 h-3.5" /> Physical Full Payment
                  </div>
                  <h3 className="text-lg font-bold text-white">Physical Product (Full Payment) JSON Payload</h3>
                  <p className="text-xs text-slate-400">পণ্যের মূল্য ও courier charge সম্পূর্ণ online payment হবে; API Worker-এর হিসাব অনুযায়ী <code>cod_due = 0</code>।</p>
                </div>
                <button onClick={() => handleCopy(fullPaymentJsonPayload, 4)} className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold rounded-xl text-xs border border-slate-700">{copiedIndex === 4 ? 'Copied' : 'Copy JSON'}</button>
              </div>
              <pre className="bg-slate-950 p-4 sm:p-5 rounded-2xl border border-slate-800 text-xs font-mono text-cyan-300 overflow-x-auto leading-relaxed">{fullPaymentJsonPayload}</pre>

              {/* Mandatory vs Optional Table for Physical Full Payment */}
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse border border-slate-800 rounded-xl overflow-hidden">
                  <thead>
                    <tr className="bg-slate-950 text-slate-300 font-semibold border-b border-slate-800">
                      <th className="p-3">ফিল্ড নেম</th>
                      <th className="p-3">স্ট্যাটাস</th>
                      <th className="p-3">বিবরণ ও সার্ভিস গাইডলাইন</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 text-slate-400">
                    <tr>
                      <td className="p-3 font-mono text-cyan-300">order_id</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 text-[10px] font-bold">বাধ্যতামূলক (Must)</span></td>
                      <td className="p-3 text-slate-300">ক্লায়েন্টের unique order ID; পরবর্তী webhook matching-এর জন্য প্রয়োজনীয়।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-cyan-300">product_name</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]">ঐচ্ছিক (Optional)</span></td>
                      <td className="p-3 text-slate-300">Invoice বা checkout display-এর জন্য; না দিলে Worker default name ব্যবহার করবে।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-cyan-300">product_type</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 text-[10px] font-bold">বাধ্যতামূলক (Must)</span></td>
                      <td className="p-3 text-slate-300">মান হতে হবে <code>"physical_full_payment"</code>।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-cyan-300">currency</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 text-[10px] font-bold">বাধ্যতামূলক (Must)</span></td>
                      <td className="p-3 text-slate-300">অর্ডারের মুদ্রার কোড, যেমন <code>"BDT"</code>, <code>"USD"</code> বা <code>"EUR"</code>।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-cyan-300">product_price</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 text-[10px] font-bold">বাধ্যতামূলক (Must)</span></td>
                      <td className="p-3 text-slate-300">পণ্যের মূল্য; Full Payment-এ সম্পূর্ণ online payment-এর হিসাবের অংশ।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-cyan-300">courier_charge</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 text-[10px] font-bold">বাধ্যতামূলক (Must)</span></td>
                      <td className="p-3 text-slate-300">ডেলিভারি চার্জ; Free delivery হলে <code>0</code> পাঠাবেন।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-cyan-300">success_url</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]">ঐচ্ছিক (Optional)</span></td>
                      <td className="p-3 text-slate-300">পেমেন্ট সফল হলে client website-এর order success page-এ ফেরত পাঠানোর URL; production integration-এ পাঠানো recommended।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-cyan-300">cancel_url</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]">ঐচ্ছিক (Optional)</span></td>
                      <td className="p-3 text-slate-300">পেমেন্ট বাতিল হলে client website-এ ফেরত পাঠানোর URL।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-cyan-300">customer_name / customer_phone / customer_address</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-amber-500/10 text-amber-300 text-[10px] font-semibold">ঐচ্ছিক (কুরিয়ার সার্ভিস নির্ভর)</span></td>
                      <td className="p-3 text-slate-300">Auto courier booking চালু থাকলে parcel booking-এর জন্য customer-এর নাম, ফোন ও পূর্ণ delivery address পাঠানো প্রয়োজন।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-cyan-300">customer_email</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-indigo-500/10 text-indigo-300 text-[10px] font-semibold">ঐচ্ছিক (সার্ভিস নির্ভর)</span></td>
                      <td className="p-3 text-slate-300">Email invoice বা receipt service চালু থাকলে customer-এর email পাঠাবেন।</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Sub Tab Content 4: Physical COD */}
          {productSubTab === 'physical_cod' && (
            <div className="bg-slate-900/60 border border-slate-800 rounded-3xl p-6 sm:p-8 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/10 text-emerald-400 text-xs font-semibold border border-emerald-500/20 mb-2">
                    <Package className="w-3.5 h-3.5" /> 100% Cash on Delivery (Just Form)
                  </div>
                  <h3 className="text-lg font-bold text-white">Physical (100% COD / Just Form) JSON Payload</h3>
                  <p className="text-xs text-slate-400">
                    গেটওয়েতে কোনো পেমেন্ট ছাড়া (amount = 0) পণ্যমূল্য ও কুরিয়ার চার্জ সহ পুরো টাকা কুরিয়ারে ডিউ হবে।
                  </p>
                </div>
                <button
                  onClick={() => handleCopy(codJsonPayload, 3)}
                  className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold rounded-xl text-xs flex items-center gap-1.5 transition-all border border-slate-700 shrink-0 self-start sm:self-auto"
                >
                  {copiedIndex === 3 ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />} Copy JSON
                </button>
              </div>

              <pre className="bg-slate-950 p-4 sm:p-5 rounded-2xl border border-slate-800 text-xs font-mono text-emerald-300 overflow-x-auto leading-relaxed">
{codJsonPayload}
              </pre>

              {/* Mandatory vs Optional Table for Full COD */}
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse border border-slate-800 rounded-xl overflow-hidden">
                  <thead>
                    <tr className="bg-slate-950 text-slate-300 font-semibold border-b border-slate-800">
                      <th className="p-3">ফিল্ড নেম</th>
                      <th className="p-3">স্ট্যাটাস</th>
                      <th className="p-3">বিবরণ ও সার্ভিস গাইডলাইন</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 text-slate-400">
                    <tr>
                      <td className="p-3 font-mono text-emerald-300">order_id</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 text-[10px] font-bold">বাধ্যতামূলক (Must)</span></td>
                      <td className="p-3 text-slate-300">ক্লায়েন্টের unique order ID; এটি বাধ্যতামূলক।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-emerald-300">product_name</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]">ঐচ্ছিক (Optional)</span></td>
                      <td className="p-3 text-slate-300">শুধু invoice বা checkout-এ display করার জন্য; order matching-এর জন্য ব্যবহার হবে না।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-emerald-300">product_type</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 text-[10px] font-bold">বাধ্যতামূলক (Must)</span></td>
                      <td className="p-3 text-slate-300">মান হতে হবে <code>"physical_cod"</code>।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-emerald-300">currency</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 text-[10px] font-bold">বাধ্যতামূলক (Must)</span></td>
                      <td className="p-3 text-slate-300">মুদ্রার কোড (যেমন: <code>"USD"</code>, <code>"BDT"</code>, <code>"INR"</code>)। <strong>বাধ্যতামূলক:</strong> অর্ডার ভ্যালু ও কুরিয়ার অ্যামাউন্ট সঠিক রাখতে কারেন্সি পাঠানো আবশ্যক। পে-লোডে না পেলে ব্র্যান্ড/গেটওয়ে কনফিগ থেকে ফ্রন্টএন্ডে প্রদর্শিত হবে।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-emerald-300">product_price</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 text-[10px] font-bold">বাধ্যতামূলক (Must)</span></td>
                      <td className="p-3 text-slate-300">পণ্যের মোট মূল্য (যেমন: ১২০০ ৳)।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-emerald-300">courier_charge</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 text-[10px] font-bold">বাধ্যতামূলক (Must)</span></td>
                      <td className="p-3 text-slate-300">ডেলিভারি চার্জ (যেমন: ১২০ ৳)।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-emerald-300">amount</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 text-[10px] font-bold">বাধ্যতামূলক (Must)</span></td>
                      <td className="p-3 text-slate-300">মান হবে <code>0</code> (যেহেতু কোনো গেটওয়ে পেমেন্ট নেই)।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-emerald-300">customer_address</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-amber-500/10 text-amber-300 text-[10px] font-semibold">ঐচ্ছিক (কুরিয়ার সার্ভিস নির্ভর)</span></td>
                      <td className="p-3 text-slate-300">গ্রাহকের পূর্ণ ডেলিভারি ঠিকানা। ক্লায়েন্ট যদি Social Agent ড্যাশবোর্ডে <strong>অটো কুরিয়ার বুকিং (Auto Courier / 1-Click Booking)</strong> সার্ভিস সক্রিয় রাখেন, তবে কুরিয়ার সিস্টেমে পার্সেল বুক করার জন্য গ্রাহকের সম্পূর্ণ ঠিকানা পাঠানো <strong>আবশ্যক</strong>। কুরিয়ার সার্ভিস ব্যবহার না করলে এটি না পাঠালেও চলবে।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-emerald-300">customer_phone</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-indigo-500/10 text-indigo-300 text-[10px] font-semibold">ঐচ্ছিক (সার্ভিস নির্ভর)</span></td>
                      <td className="p-3 text-slate-300">কুরিয়ার ডেলিভারিম্যানের সাথে যোগাযোগ এবং SMS/WhatsApp নোটিফিকেশন সার্ভিস অন থাকলে মোবাইল নম্বর পাঠানো <strong>আবশ্যক</strong>। সার্ভিস চালু না থাকলে না পাঠালেও সমস্যা নেই।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-emerald-300">customer_email</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-indigo-500/10 text-indigo-300 text-[10px] font-semibold">ঐচ্ছিক (সার্ভিস নির্ভর)</span></td>
                      <td className="p-3 text-slate-300">গ্রাহককে ডিজিটাল অর্ডার ইনভয়েস ও রসিদ পাঠাতে ইমেইল সার্ভিস অন থাকলে গ্রাহকের ইমেইল পাঠানো <strong>আবশ্যক</strong>।</td>
                    </tr>
                    <tr>
                      <td className="p-3 font-mono text-emerald-300">customer_name</td>
                      <td className="p-3"><span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]">ঐচ্ছিক (Optional)</span></td>
                      <td className="p-3 text-slate-300">পার্সেল রিসিভারের নাম (কুরিয়ার শিপমেন্ট পার্সেল ও ইনভয়েসের জন্য)।</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* Service Policy Notice Box for Full COD */}
              <div className="bg-slate-950/80 border border-slate-800/80 rounded-2xl p-4 text-xs space-y-2">
                <div className="flex items-center gap-2 font-bold text-emerald-400">
                  <Info className="w-4 h-4 shrink-0" />
                  <span>সার্ভিস ইন্টিগ্রেশন নোট (100% COD / Just Form):</span>
                </div>
                <p className="text-slate-400 leading-relaxed text-[11px]">
                  ১০০% ক্যাশ অন ডেলিভারি (Just Form) অর্ডারের ক্ষেত্রে গ্রাহক ক্লায়েন্টের ওয়েবসাইটে ইতিমধ্যে নাম, ফোন ও ঠিকানা ইনপুট দিয়ে থাকেন। আপনি যদি Social Agent ড্যাশবোর্ডের মাধ্যমে <strong>অটো কুরিয়ার বুকিং</strong> করতে চান, তবে কুরিয়ার পার্সেল বুকিং নিশ্চিত করতে গ্রাহকের সম্পূর্ণ ঠিকানা ও মোবাইল নম্বর পাঠানো আবশ্যক। একইভাবে <strong>SMS, WhatsApp বা Email নোটিফিকেশন</strong> সক্রিয় থাকলে সংশ্লিষ্ট নম্বর ও ইমেইল পাঠাবেন। সার্ভিসগুলো বন্ধ থাকলে এগুলোর কোনোটিই বাধ্যতামূলক নয়।
                </p>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: BACKEND INTEGRATION CODE (LARAVEL, PHP, NODE.JS, JS, PYTHON) */}
      {activeTab === 'laravel' && (
        <div className="space-y-6">
          <div className="bg-slate-900/60 border border-slate-800 rounded-3xl p-6 sm:p-8 space-y-6">
            <div>
              <h3 className="text-lg font-bold text-white flex items-center gap-2">
                <FileCode2 className="w-5 h-5 text-emerald-400" /> যেকোনো কাস্টম ওয়েবসাইট ও ব্যাকএন্ড ইন্টিগ্রেশন কোড
              </h3>
              <p className="text-xs text-slate-400 mt-1">
                আপনার পছন্দের প্রোগ্রামিং ল্যাঙ্গুয়েজ বা ফ্রেমওয়ার্ক নির্বাচন করুন (Laravel, Raw PHP, Node.js, Python):
              </p>
            </div>

            {/* End-to-End Product Lifecycle & Currency Flow Explainer */}
            <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-5 space-y-4">
              <div className="flex items-center gap-2 text-sm font-bold text-emerald-400">
                <Info className="w-4 h-4 shrink-0" />
                <span>ক্লায়েন্টের সাইটে প্রোডাক্ট কারেন্সি ও টাইপ কিভাবে কাজ করে? (Architecture Flow)</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3.5 space-y-1.5">
                  <div className="font-bold text-amber-400 flex items-center gap-1.5">
                    <span className="w-5 h-5 rounded-full bg-amber-500/20 text-amber-300 flex items-center justify-center text-[10px]">১</span>
                    স্টোরের ডাটাবেজ
                  </div>
                  <p className="text-slate-400 leading-relaxed text-[11px]">
                    মার্চেন্টের সাইটে প্রোডাক্ট টেবিলে <code>product_type</code> (digital, physical_advance, physical_full_payment, physical_cod) এবং <code>currency</code> (BDT, USD, EUR) সেট থাকে।
                  </p>
                </div>
                <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3.5 space-y-1.5">
                  <div className="font-bold text-blue-400 flex items-center gap-1.5">
                    <span className="w-5 h-5 rounded-full bg-blue-500/20 text-blue-300 flex items-center justify-center text-[10px]">২</span>
                    ফ্রন্টএন্ড ফর্ম / Buy Now
                  </div>
                  <p className="text-slate-400 leading-relaxed text-[11px]">
                    গ্রাহক যখন সাইটে কোনো প্রোডাক্টে "অর্ডার করুন" চাপেন, ফ্রন্টএন্ড থেকে প্রোডাক্টের প্রয়োজনীয় তথ্য বা কার্ট ডেটা আপনার ব্যাকএন্ড কন্ট্রোলারে যায়; Social Agent payment payload-এ কেবল client-এর <code>order_id</code> পাঠানো বাধ্যতামূলক।
                  </p>
                </div>
                <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3.5 space-y-1.5">
                  <div className="font-bold text-purple-400 flex items-center gap-1.5">
                    <span className="w-5 h-5 rounded-full bg-purple-500/20 text-purple-300 flex items-center justify-center text-[10px]">৩</span>
                    ব্যাকএন্ড কন্ট্রোলার
                  </div>
                  <p className="text-slate-400 leading-relaxed text-[11px]">
                    কন্ট্রোলার প্রোডাক্টের ধরণ ও কারেন্সি রিড করে স্বয়ংক্রিয়ভাবে Social Agent API Worker এর <code>/v1/create-checkout</code> এ পে-লোড পাঠিয়ে <code>checkout_url</code> পায়।
                  </p>
                </div>
                <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3.5 space-y-1.5">
                  <div className="font-bold text-emerald-400 flex items-center gap-1.5">
                    <span className="w-5 h-5 rounded-full bg-emerald-500/20 text-emerald-300 flex items-center justify-center text-[10px]">৪</span>
                    Social Agent চেকআউট
                  </div>
                  <p className="text-slate-400 leading-relaxed text-[11px]">
                    পে-লোডে BDT থাকলে চেকআউটে <strong>৳</strong> ও বিকাশ/নগদ/কার্ড আসে; USD থাকলে <strong>$</strong> ও ইন্টারন্যাশনাল কার্ড আসে; আর কারেন্সি না দিলে গেটওয়ে সেটিং থেকে অটো শো হয়!
                  </p>
                </div>
              </div>
            </div>

            {/* 500+ Old Products & Mixed Catalog Auto-Detection Guide */}
            <div className="bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950/40 border border-indigo-500/30 rounded-2xl p-5 sm:p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800 pb-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-xl bg-indigo-500/20 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
                    <Layers className="w-4 h-4" />
                  </div>
                  <div>
                    <h4 className="text-sm font-bold text-white flex items-center gap-2">
                      ৫০+ বা ৫০০+ পুরোনো প্রোডাক্ট ও মিক্সড ক্যাটালগ অটো-ডিটেকশন গাইড
                      <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-semibold">Zero-Edit Solution</span>
                    </h4>
                    <p className="text-[11px] text-slate-400">
                      আপনার সাইটে ১-২ বছর আগে তৈরি করা ৫০০টি পণ্য থাকলে এবং ডাটাবেজে কোনো <code>product_type</code> কলাম না থাকলেও কিভাবে প্লাগিন বা কন্ট্রোলার প্রতিটি পণ্য স্বয়ংক্রিয়ভাবে চিনে নেবে?
                    </p>
                  </div>
                </div>
              </div>

              {/* 4 Detection Strategies */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                {/* Method 1: WooCommerce */}
                <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-4 space-y-2">
                  <div className="font-bold text-emerald-400 flex items-center justify-between">
                    <span className="flex items-center gap-1.5">
                      <span className="w-5 h-5 rounded-full bg-emerald-500/20 text-emerald-300 flex items-center justify-center text-[10px]">১</span>
                      WooCommerce প্লাগিন (১০০% অটোমেটিক)
                    </span>
                    <span className="text-[10px] bg-emerald-500/10 text-emerald-300 px-2 py-0.5 rounded">নো কোডিং</span>
                  </div>
                  <p className="text-slate-300 text-[11px] leading-relaxed">
                    WooCommerce-এর নেটিভ মেথড <code>is_virtual()</code>, <code>is_downloadable()</code> ও <code>needs_shipping()</code> দেখে প্লাগিন নিজে থেকেই বুঝে ফেলে। ক্লায়েন্টকে ১টি পুরোনো প্রডাক্টেও হাত দিতে হবে না।
                  </p>
                </div>

                {/* Method 2: Custom Site Category */}
                <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-4 space-y-2">
                  <div className="font-bold text-blue-400 flex items-center justify-between">
                    <span className="flex items-center gap-1.5">
                      <span className="w-5 h-5 rounded-full bg-blue-500/20 text-blue-300 flex items-center justify-center text-[10px]">২</span>
                      কাস্টম সাইট: ক্যাটাগরি আইডি দিয়ে অটো-ডিটেকশন
                    </span>
                    <span className="text-[10px] bg-blue-500/10 text-blue-300 px-2 py-0.5 rounded">সুপারিশকৃত</span>
                  </div>
                  <p className="text-slate-300 text-[11px] leading-relaxed">
                    কন্ট্রোলারে মাত্র ২ লাইনে ক্যাটাগরি আইডি দিয়ে ফিল্টার করুন:
                  </p>
                  <pre className="bg-slate-950 p-2 rounded-lg text-[10px] font-mono text-cyan-300 overflow-x-auto">
                    {'$isDigital = in_array($product->category_id, [3, 7]); // ৩=কোর্স, ৭=সফটওয়্যার\n$productType = $isDigital ? "digital" : (($adv > 0) ? "physical_advance" : "physical_cod");'}
                  </pre>
                </div>

                {/* Method 3: Feature & Download Link */}
                <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-4 space-y-2">
                  <div className="font-bold text-amber-400 flex items-center justify-between">
                    <span className="flex items-center gap-1.5">
                      <span className="w-5 h-5 rounded-full bg-amber-500/20 text-amber-300 flex items-center justify-center text-[10px]">৩</span>
                      কাস্টম সাইট: ডাউনলোড লিংক বা ফাইল ফিল্ড দেখে
                    </span>
                    <span className="text-[10px] bg-amber-500/10 text-amber-300 px-2 py-0.5 rounded">বৈশিষ্ট্যভিত্তিক</span>
                  </div>
                  <p className="text-slate-300 text-[11px] leading-relaxed">
                    ডিজিটাল পণ্যে কোনো ফাইল বা গুগল ড্রাইভ লিংক থাকে যা ফিজিক্যালে থাকে না:
                  </p>
                  <pre className="bg-slate-950 p-2 rounded-lg text-[10px] font-mono text-amber-300 overflow-x-auto">
                    {'$productType = !empty($product->download_link) ? "digital" : "physical_advance";'}
                  </pre>
                </div>

                {/* Method 4: 1-Second SQL Bulk Update */}
                <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-4 space-y-2">
                  <div className="font-bold text-purple-400 flex items-center justify-between">
                    <span className="flex items-center gap-1.5">
                      <span className="w-5 h-5 rounded-full bg-purple-500/20 text-purple-300 flex items-center justify-center text-[10px]">৪</span>
                      ডাটাবেজে ১ সেকেন্ডের বাল্ক SQL কমান্ড
                    </span>
                    <span className="text-[10px] bg-purple-500/10 text-purple-300 px-2 py-0.5 rounded">পার্মানেন্ট</span>
                  </div>
                  <p className="text-slate-300 text-[11px] leading-relaxed">
                    ডাটাবেজে ১ সেকেন্ডে ৫০০ প্রোডাক্ট আপডেট করার কুয়েরি:
                  </p>
                  <pre className="bg-slate-950 p-2 rounded-lg text-[10px] font-mono text-purple-300 overflow-x-auto">
                    {'ALTER TABLE products ADD COLUMN product_type VARCHAR(20) DEFAULT "physical_advance";\nUPDATE products SET product_type = "digital" WHERE category_id IN (3, 7);'}
                  </pre>
                </div>
              </div>

              {/* 3 Important Architectural Rules */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2">
                <div className="bg-slate-950/70 border border-slate-800/80 rounded-xl p-3 space-y-1">
                  <div className="text-[11px] font-bold text-emerald-400 flex items-center gap-1">
                    <Check className="w-3.5 h-3.5 shrink-0" /> ফ্রি ডেলিভারি (Free Shipping)
                  </div>
                  <p className="text-[10px] text-slate-400">
                    শিপিং ফি ০ টাকা হলে <code>courier_charge: 0</code> পাঠাবেন। সিস্টেমে <strong>"Free (৳0)"</strong> শো করবে, কোনো এরর হবে না।
                  </p>
                </div>

                <div className="bg-slate-950/70 border border-slate-800/80 rounded-xl p-3 space-y-1">
                  <div className="text-[11px] font-bold text-cyan-400 flex items-center gap-1">
                    <Check className="w-3.5 h-3.5 shrink-0" /> ডাইনামিক কারেন্সি (Multi-Currency)
                  </div>
                  <p className="text-[10px] text-slate-400">
                    স্টোরের যেকোনো কারেন্সি (<code>BDT</code>, <code>USD</code>, <code>EUR</code>) পাঠাতে পারবেন। না পাঠালে গেটওয়ে থেকে অটো শো হবে।
                  </p>
                </div>

                <div className="bg-slate-950/70 border border-slate-800/80 rounded-xl p-3 space-y-1">
                  <div className="text-[11px] font-bold text-amber-400 flex items-center gap-1">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" /> মিক্সড কার্ট প্রটেকশন
                  </div>
                  <p className="text-[10px] text-slate-400">
                    একই অর্ডারে ডিজিটাল + ফিজিক্যাল প্রোডাক্ট অর্ডার করা ব্লক করা হয় ক্রেতার ফুল ডিজিটাল চুরি ঠেকাতে।
                  </p>
                </div>
              </div>
            </div>

            {/* Language & Framework Switcher */}
            <div className="flex gap-2 overflow-x-auto pb-1">
              <button
                onClick={() => setFrameworkTab('laravel')}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap ${
                  frameworkTab === 'laravel'
                    ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-600/20'
                    : 'bg-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                Laravel (PHP)
              </button>
              <button
                onClick={() => setFrameworkTab('php')}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap ${
                  frameworkTab === 'php'
                    ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-600/20'
                    : 'bg-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                Raw PHP (cURL)
              </button>
              <button
                onClick={() => setFrameworkTab('nodejs')}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap ${
                  frameworkTab === 'nodejs'
                    ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-600/20'
                    : 'bg-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                Node.js (Express / Axios)
              </button>
              <button
                onClick={() => setFrameworkTab('python')}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap ${
                  frameworkTab === 'python'
                    ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-600/20'
                    : 'bg-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                Python (Django / Flask / Requests)
              </button>
            </div>

            {/* STEP 1: API Setup */}
            <div className="space-y-2">
              <h4 className="text-sm font-bold text-white flex items-center gap-2">
                <span className="w-5 h-5 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center text-xs font-mono">1</span>
                ধাপ ১: API Endpoint ও Headers
              </h4>
              <pre className="bg-slate-950 p-4 rounded-2xl border border-slate-800 text-xs font-mono text-emerald-300">
{`POST https://api.socialagent.site/v1/create-checkout
(alias: POST https://api.socialagent.site/api/checkout)
VERIFY: GET https://api.socialagent.site/v1/invoices/:invoice_no
(alias: GET https://api.socialagent.site/v1/orders/:invoice_no)

HEADERS:
  Authorization: Bearer <YOUR_BRAND_API_KEY>
  x-brand-code: <YOUR_BRAND_UNIQUE_CODE>
  Content-Type: application/json`}
              </pre>
              <p className="text-[11px] text-amber-300">
                * <code>POST /v1/create-checkout</code>-এ <strong><code>brand_unique_code</code></strong> (JSON body-তে অথবা <code>x-brand-code</code> header-এ) পাঠানো <strong>বাধ্যতামূলক</strong>—না পাঠালে API <code>400 missing_brand_unique_code</code> ফিরিয়ে দেয়।
              </p>
              <div className="bg-blue-950/30 border border-blue-500/30 rounded-2xl p-4 space-y-2 text-xs text-slate-300">
                <h4 className="font-bold text-blue-300">Payment-create Controller Credential Setup</h4>
                <p>Dashboard-এর <strong>Brand Settings → API Key</strong> থেকে API Key নিন। এটি শুধু আপনার server-side payment-create controller-এ রাখবেন:</p>
                <pre className="bg-slate-950 p-3 rounded-xl text-blue-200 overflow-x-auto">{`SOCIALAGENT_API_KEY=আপনার-brand-api-key
Authorization: Bearer &lt;SOCIALAGENT_API_KEY&gt;`}</pre>
                <p className="text-slate-400">API Key কখনো browser/frontend, public JSON বা GitHub-এ রাখবেন না। Payment-create request-এ আলাদা webhook secret পাঠানোর দরকার নেই।</p>
              </div>
              {frameworkTab === 'nodejs' && (
                <div className="bg-slate-950/80 border border-cyan-500/30 rounded-2xl p-4 space-y-2 text-xs text-slate-300">
                  <h4 className="font-bold text-cyan-300">Node.js Dependency ও Database Setup</h4>
                  <p>Client backend-এর project directory থেকে dependency install করুন:</p>
                  <pre className="bg-slate-950 p-3 rounded-xl text-cyan-200 overflow-x-auto">{'npm install express axios pg'}</pre>
                  <p><code>db.query(...)</code> client-এর নিজের database adapter। PostgreSQL হলে <code>../db</code> module-এ pool/client export করে controller-এ <code>const db = require('../db')</code> যোগ করুন; নিজের <code>orders</code> table এবং <code>socialagent_invoice_no</code> column অনুযায়ী query মিলিয়ে নিন। অন্য database হলে তার official driver ব্যবহার করুন।</p>
                  <pre className="bg-slate-950 p-3 rounded-xl text-cyan-200 overflow-x-auto">{'SOCIALAGENT_API_KEY=আপনার-brand-api-key\nSOCIALAGENT_WEBHOOK_SECRET=Dashboard-এর-generated-webhook-secret'}</pre>
                </div>
              )}
              {frameworkTab === 'python' && (
                <div className="bg-slate-950/80 border border-emerald-500/30 rounded-2xl p-4 space-y-2 text-xs text-slate-300">
                  <h4 className="font-bold text-emerald-300">Python Dependency ও Request Wrapper Setup</h4>
                  <p>দেওয়া sample-টি Django ORM ভিত্তিক। Django project-এর virtual environment-এ install করুন:</p>
                  <pre className="bg-slate-950 p-3 rounded-xl text-emerald-200 overflow-x-auto">{'pip install requests django\n# requirements.txt: requests>=2.31, Django>=4.2'}</pre>
                  <p>কোডটি নিজের Django view/service function-এর ভিতরে বসিয়ে request body থেকে <code>request_data</code> dictionary তৈরি করুন। <code>Order</code> model, <code>socialagent_invoice_no</code> column এবং URL routing client-এর project অনুযায়ী মিলিয়ে নিন। Flask ব্যবহার করলে <code>requests</code> রাখুন, কিন্তু Django ORM-এর বদলে নিজের Flask database adapter ও route wrapper ব্যবহার করুন।</p>
                  <pre className="bg-slate-950 p-3 rounded-xl text-emerald-200 overflow-x-auto">{'SOCIALAGENT_API_KEY=আপনার-brand-api-key\nSOCIALAGENT_WEBHOOK_SECRET=Dashboard-এর-generated-webhook-secret'}</pre>
                </div>
              )}
            </div>

            {/* STEP 2: Code Implementation */}
            <div className="space-y-3 pt-2">
              <div className="flex justify-between items-center">
                <h4 className="text-sm font-bold text-white flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center text-xs font-mono">2</span>
                  ধাপ ২: <code>{getFrameworkFileName()}</code> ফাইলে কোড বসান
                </h4>
                <button
                  onClick={() => handleCopy(getFrameworkCode(), 4)}
                  className="text-xs text-emerald-400 hover:text-emerald-300 flex items-center gap-1 font-semibold"
                >
                  {copiedIndex === 4 ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />} Copy Code
                </button>
              </div>

              <pre className="bg-slate-950 p-4 sm:p-5 rounded-2xl border border-slate-800 text-xs font-mono text-slate-200 overflow-x-auto leading-relaxed max-h-[500px]">
{getFrameworkCode()}
              </pre>

              <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800 space-y-1.5 text-xs text-slate-300">
                <h5 className="font-bold text-white">কোডটি কীভাবে কাজ করে?</h5>
                <ol className="list-decimal pl-5 space-y-1">
                  <li>কাস্টমার যখন চেকআউট বাটনে চাপ দেয়, কোড রিকোয়েস্টটি ধরে।</li>
                  <li>বাধ্যতামূলক <code>order_id</code>; response-এর <code>invoice_no</code> নিজের order row-তে সংরক্ষণ করুন; এবং ঐচ্ছিক display field <code>product_name</code> ও <code>courier_charge</code> সহ পে-লোড বানায়।</li>
                  <li>Social Agent Worker-এর <code>https://api.socialagent.site/v1/create-checkout</code> এ পাঠায়।</li>
                  <li>Social Agent সাথে সাথে একটি সিকিউর <code>checkout_url</code> রিটার্ন করে এবং কাস্টমার রিডাইরেক্ট হয় (অথবা ফুল COD-তে অর্ডার কনফার্ম করে)।</li>
                  <li>Social Agent সাথে সাথে <code>invoice_no</code> এবং payment-required হলে <code>checkout_url</code> রিটার্ন করে; controller-কে <code>invoice_no</code> নিজের order table-এ সংরক্ষণ করতে হবে।</li>
                </ol>
                <div className="bg-slate-900/80 border border-emerald-500/20 rounded-xl p-3 space-y-2">
                  <p className="font-semibold text-emerald-300">Payment-create Response Contract (HTTP 201 Created)</p>
                  <pre className="bg-slate-950 p-3 rounded-xl text-emerald-200 overflow-x-auto">{`{
  "ok": true,
  "success": true,
  "invoice_no": "INV-...",
  "order_id": "ORD-9812",
  "brand_unique_code": "12-000012",
  "status": "pending",
  "checkout_url": "https://checkout.socialagent.site/web/12-000012/INV-...?sig=...&ts=...",
  "requires_payment": true,
  "product_type": "physical_full_payment",
  "product_price": 1250,
  "courier_charge": 120,
  "payable_amount": 1370,
  "cod_due": 0
}`}</pre>
                  <p className="text-slate-400">API সফল হলে <strong>HTTP 201</strong> ফেরত দেয়। Payment-create controller এই response থেকে <code>invoice_no</code> save করবে এবং <code>checkout_url</code>-এ customer-কে redirect করবে। Full COD হলে <code>requires_payment: false</code> থাকবে এবং <code>checkout_url</code> <code>null</code> হবে।</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: WEBHOOKS & AUTO-SYNC */}
      {activeTab === 'webhook' && (
        <div className="space-y-6">
          <div className="bg-slate-900/60 border border-slate-800 rounded-3xl p-6 sm:p-8 space-y-6">
            <div>
              <h3 className="text-lg font-bold text-white flex items-center gap-2">
                <Webhook className="w-5 h-5 text-emerald-400" /> Webhook Handling & Automatic Order Update
              </h3>
              <p className="text-xs text-slate-400 mt-1">
                পেমেন্ট সফল হলে বা কুরিয়ার পার্সেল ডেলিভারি কনফার্ম করলে Social Agent স্বয়ংক্রিয়ভাবে আপনার ব্যাকএন্ডে একটি সিকিউর POST Webhook পাঠাবে।
              </p>
            </div>

            <div className="bg-amber-950/30 border border-amber-500/30 rounded-2xl p-4 space-y-2 text-xs">
              <h4 className="font-bold text-amber-300">Live Webhook Secret ও HMAC-SHA256 Signature Contract</h4>
              <p className="text-slate-300">
                Secret কখনো frontend, JSON payload বা GitHub-এ রাখবেন না। Invoice-এ <code>webhook_url</code> পাঠালে সেখানেই webhook যাবে; না পাঠালে <strong>My Section → Webhooks</strong>-এ সেট করা Brand Webhook URL-এ (fallback) যাবে।
              </p>
              <pre className="bg-slate-950 p-3 rounded-xl text-amber-200 overflow-x-auto">{`SOCIALAGENT_WEBHOOK_SECRET=Dashboard-এর-webhook-secret

LIVE HEADERS:
  x-sa-event: checkout.paid        (test webhook-এ: checkout.test)
  x-sa-timestamp: <unix_seconds>
  x-sa-signature: <lowercase hex HMAC-SHA256>

SIGNING MESSAGE (pipe-delimited, NOT raw JSON body):
  "{invoice_no}|{status}|{amount}|{ref}|{x-sa-timestamp}"

Retries: network error / HTTP 429 / 5xx হলে সর্বোচ্চ 3 বার (2s বিরতি, 5s timeout)।`}</pre>
              <p className="text-slate-400">
                <strong>নিরাপত্তা নিয়ম:</strong> Constant-time compare দিয়ে <code>x-sa-signature</code> যাচাই এবং <code>status === "paid"</code> নিশ্চিত না হওয়া পর্যন্ত কোনো digital delivery link (PDF / Google Drive / Telegram invite) আনলক করবেন না।
              </p>
              <div className="bg-slate-950/70 border border-amber-500/20 rounded-xl p-3 space-y-1.5">
                <p className="font-semibold text-amber-200">Success / Webhook Controller Setup:</p>
                <ol className="list-decimal pl-5 space-y-1 text-slate-300">
                  <li><code>POST /v1/create-checkout</code> payload-এ <code>webhook_url</code> দিন, অথবা Dashboard → <strong>My Section → Webhooks</strong>-এ fallback Brand Webhook URL সেট করুন।</li>
                  <li>Dashboard-এ থাকা webhook secret-টি আপনার backend env-এ <code>SOCIALAGENT_WEBHOOK_SECRET</code> হিসেবে রাখুন।</li>
                  <li>Backend controller <code>x-sa-event</code> (<code>checkout.paid</code> / <code>checkout.test</code>), <code>x-sa-timestamp</code> এবং <code>x-sa-signature</code> (<code>invoice_no|status|amount|ref|ts</code>-এর HMAC-SHA256) যাচাই করবে।</li>
                  <li>Webhook মিস হলে server-side verification-এর জন্য <code>GET https://api.socialagent.site/v1/invoices/:invoice_no</code> (alias <code>/v1/orders/:invoice_no</code>) কল করতে পারবেন—এতে কখনো delivery link বা secret ফেরত দেওয়া হয় না।</li>
                </ol>
              </div>
            </div>

            {/* Live Flat Webhook JSON Payloads */}
            <div className="space-y-4">
              <span className="text-xs font-bold text-slate-300">Live Webhook POST Payload Samples (Flat JSON — real checkoutworker output):</span>

              <div className="bg-slate-950 p-4 rounded-2xl border border-emerald-500/30 space-y-2">
                <div className="flex justify-between items-center">
                  <span className="text-xs font-bold text-emerald-400">১. Paid Webhook Payload (header: <code>x-sa-event: checkout.paid</code>):</span>
                  <span className="text-[10px] bg-emerald-500/10 text-emerald-300 px-2 py-0.5 rounded font-mono">status: "paid"</span>
                </div>
                <pre className="text-xs font-mono text-emerald-200 overflow-x-auto">
{`{
  "invoice_no": "inv_9f8a12bc",
  "status": "paid",
  "amount": 1500,
  "ref": "USER_45_ORDER_901",
  "customer_email": "rahim@example.com",
  "customer_phone": "01712345678",
  "product_name": "Fullstack AI Mastery Course",
  "brand_unique_code": "12-000012",
  "order_id": "ORD-9812",
  "currency": "BDT",
  "paid_at": "2026-10-18T10:00:00.000Z",
  "signature": "<same as x-sa-signature>",
  "timestamp": "1792317600"
}`}
                </pre>
                <p className="text-[11px] text-slate-400">
                  ডিজিটাল প্রোডাক্টের PDF / Google Drive / Telegram one-time link শুধু <code>status === "paid"</code> নিশ্চিত হওয়ার পরই গ্রাহককে দেখাবেন বা আপনার DB থেকে আনলক করবেন।
                </p>
              </div>

              <div className="bg-slate-950 p-4 rounded-2xl border border-blue-500/30 space-y-2">
                <div className="flex justify-between items-center">
                  <span className="text-xs font-bold text-blue-400">২. Test Ping Payload (header: <code>x-sa-event: checkout.test</code>):</span>
                  <span className="text-[10px] bg-blue-500/10 text-blue-300 px-2 py-0.5 rounded font-mono">test: true</span>
                </div>
                <pre className="text-xs font-mono text-blue-200 overflow-x-auto">
{`{
  "event": "checkout.test",
  "test": true,
  "invoice_no": "TEST-1792317600",
  "order_id": "TEST-1792317600",
  "status": "test",
  "amount": 0,
  "ref": "webhook-test",
  "currency": "BDT",
  "brand_unique_code": "12-000012",
  "paid_at": "2026-10-18T10:00:00.000Z",
  "signature": "<same as x-sa-signature>",
  "timestamp": "1792317600"
}`}
                </pre>
                <p className="text-[11px] text-slate-400">
                  Test webhook-এও একই <code>invoice_no|status|amount|ref|timestamp</code> ফরম্যাটে <code>x-sa-signature</code> সাইন থাকে। Signature যাচাইয়ের পর HTTP <code>200</code> ফেরত দিন।
                </p>
              </div>
            </div>

            {/* Multi-language Webhook Controller Implementation */}
            <div className="space-y-4 pt-3 border-t border-slate-800">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h4 className="text-sm font-bold text-white flex items-center gap-2">
                    <span className="w-5 h-5 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center text-xs font-mono">
                      ✓
                    </span>
                    ধাপ ২: <code>{getWebhookFileName()}</code> ফাইলে Webhook হ্যান্ডলার বসান
                  </h4>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Social Agent Worker ও Edge Function থেকে আসা সিকিউর Webhook ভেরিফাই ও লোকাল ডাটাবেজে অর্ডার আপডেট কোড।
                  </p>
                </div>
                <button
                  onClick={() => handleCopy(getWebhookCode(), 5)}
                  className="text-xs text-emerald-400 hover:text-emerald-300 flex items-center gap-1 font-semibold shrink-0"
                >
                  {copiedIndex === 5 ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />} Copy Webhook Code
                </button>
              </div>

              {/* Language Switcher for Webhook */}
              <div className="flex gap-2 overflow-x-auto pb-1">
                <button
                  onClick={() => setWebhookFrameworkTab('laravel')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap ${
                    webhookFrameworkTab === 'laravel'
                      ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-600/20'
                      : 'bg-slate-800 text-slate-400 hover:text-white'
                  }`}
                >
                  Laravel (Artisan)
                </button>
                <button
                  onClick={() => setWebhookFrameworkTab('php')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap ${
                    webhookFrameworkTab === 'php'
                      ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-600/20'
                      : 'bg-slate-800 text-slate-400 hover:text-white'
                  }`}
                >
                  Raw PHP (Core PDO)
                </button>
                <button
                  onClick={() => setWebhookFrameworkTab('nodejs')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap ${
                    webhookFrameworkTab === 'nodejs'
                      ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-600/20'
                      : 'bg-slate-800 text-slate-400 hover:text-white'
                  }`}
                >
                  Node.js (Express)
                </button>
                <button
                  onClick={() => setWebhookFrameworkTab('python')}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap ${
                    webhookFrameworkTab === 'python'
                      ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-600/20'
                      : 'bg-slate-800 text-slate-400 hover:text-white'
                  }`}
                >
                  Python (Django / Flask)
                </button>
              </div>

              <pre className="bg-slate-950 p-4 sm:p-5 rounded-2xl border border-slate-800 text-xs font-mono text-slate-200 overflow-x-auto leading-relaxed max-h-[500px]">
{getWebhookCode()}
              </pre>

              <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800 space-y-1.5 text-xs text-slate-300">
                <h5 className="font-bold text-white">Webhook কন্ট্রোলার যেভাবে কাজ করে:</h5>
                <ol className="list-decimal pl-5 space-y-1">
                  <li><strong>HMAC-SHA256 সিগনেচার ভেরিফিকেশন:</strong> <code>x-sa-signature</code> এবং <code>x-sa-timestamp</code> হেডার দিয়ে <code>invoice_no|status|amount|ref|ts</code> স্ট্রিং-এর HMAC-SHA256 constant-time তুলনা করে যাচাই করে।</li>
                  <li><strong>অর্ডার ম্যাপিং:</strong> webhook-এর canonical <code>invoice_no</code> (এবং থাকলে <code>order_id</code>) দিয়ে লোকাল ডাটাবেজে অর্ডার খুঁজে বের করে; idempotent আপডেট রাখে।</li>
                  <li><strong>ইভেন্ট হ্যান্ডলিং:</strong> <code>x-sa-event: checkout.test</code> হলে HTTP <code>200</code> দেয়; <code>x-sa-event: checkout.paid</code> ও <code>status === "paid"</code> হলেই অর্ডার পেইড মার্ক করে এবং digital delivery (PDF / Google Drive / Telegram link) আনলক করে।</li>
                </ol>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: CLOUDFLARE WORKER CODE (FINAL) */}
      {/* TAB 4: API CREDENTIALS & BASE URL */}
      
      {activeTab === 'overview' && (
        <div className="space-y-6">
          <div className="bg-slate-900/60 border border-slate-800 rounded-3xl p-6 sm:p-8 space-y-5">
            <div>
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/10 text-emerald-400 text-xs font-semibold border border-emerald-500/20 mb-2">
                <ShieldCheck className="w-3.5 h-3.5" /> Authentication & Single Central Base URL
              </div>
              <h3 className="text-lg font-bold text-white">
                Social Agent Production API Endpoint
              </h3>
              <p className="text-xs text-slate-300 leading-relaxed mt-1">
                ডেভেলপারদের জন্য সিস্টেমে একটি মাত্র সেন্ট্রাল এন্ডপয়েন্ট রয়েছে। আপনার ব্যাকএন্ড/কন্ট্রোলার থেকে এই একক URL-এ POST রিকোয়েস্ট পাঠাবেন, Social Agent Server Engine বাকি সব প্রোডাক্ট টাইপ ও রাউটিং হ্যান্ডেল করবে।
              </p>
            </div>

            <div className="bg-slate-950 p-5 rounded-2xl border border-slate-800 space-y-3">
              <span className="text-[10px] text-slate-400 uppercase tracking-wider font-bold block">Create Checkout Endpoint (HTTP 201)</span>
              <div className="font-mono text-sm sm:text-base font-bold text-emerald-400 bg-slate-900/90 p-4 rounded-xl border border-emerald-500/30 select-all flex items-center justify-between gap-2">
                <span>POST https://api.socialagent.site/v1/create-checkout</span>
                <button
                  onClick={() => handleCopy('https://api.socialagent.site/v1/create-checkout', 99)}
                  className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs rounded-lg flex items-center gap-1 font-sans transition-all border border-slate-700 shrink-0"
                >
                  {copiedIndex === 99 ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />} Copy URL
                </button>
              </div>
              <span className="text-[10px] text-slate-400 uppercase tracking-wider font-bold block pt-2">Verify Invoice / Order Endpoint (alias: /v1/orders/:invoice_no)</span>
              <div className="font-mono text-sm font-bold text-cyan-400 bg-slate-900/90 p-4 rounded-xl border border-cyan-500/30 select-all flex items-center justify-between gap-2">
                <span>GET https://api.socialagent.site/v1/invoices/:invoice_no</span>
                <button
                  onClick={() => handleCopy('https://api.socialagent.site/v1/invoices/:invoice_no', 100)}
                  className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs rounded-lg flex items-center gap-1 font-sans transition-all border border-slate-700 shrink-0"
                >
                  {copiedIndex === 100 ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />} Copy URL
                </button>
              </div>
            </div>

            <div className="bg-slate-950 p-5 rounded-2xl border border-slate-800 space-y-2">
              <span className="text-[10px] text-slate-400 uppercase tracking-wider font-bold block">Required Headers</span>
              <pre className="font-mono text-xs text-slate-300 bg-slate-900/90 p-4 rounded-xl border border-slate-800 overflow-x-auto">
{`Content-Type: application/json
Authorization: Bearer <YOUR_BRAND_API_KEY>
x-brand-code: <YOUR_BRAND_UNIQUE_CODE>`}
              </pre>
              <p className="text-[11px] text-amber-300 leading-relaxed pt-1">
                * ব্র্যান্ডের API Key ও <code>brand_unique_code</code> পেতে ড্যাশবোর্ডের <strong>Brand Settings</strong> সেকশনে যান। <code>POST /v1/create-checkout</code>-এ <code>brand_unique_code</code> (body বা <code>x-brand-code</code> header) <strong>বাধ্যতামূলক</strong>। <code>GET /v1/invoices/:invoice_no</code> কখনো delivery link বা secret রিটার্ন করে না (status যাচাইয়ে নিরাপদ)।
              </p>
            </div>

            <div className="bg-slate-950 p-5 rounded-2xl border border-slate-800 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] text-slate-400 uppercase tracking-wider font-bold">cURL Quick Test (Create + Verify)</span>
                <button
                  onClick={() => handleCopy(curlQuickExample, 101)}
                  className="px-3 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs rounded-lg flex items-center gap-1 border border-slate-700"
                >
                  {copiedIndex === 101 ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />} Copy cURL
                </button>
              </div>
              <pre className="font-mono text-xs text-emerald-200 bg-slate-900/90 p-4 rounded-xl border border-slate-800 overflow-x-auto">
{curlQuickExample}
              </pre>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: CUSTOM WEBSITE PAYMENT LINK GUIDE */}
      {activeTab === 'payment-link' && (
        <div className="space-y-6">
          <div className="bg-slate-900/60 border border-cyan-500/30 rounded-3xl p-6 sm:p-8 space-y-5">
            <div>
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-cyan-500/10 text-cyan-300 text-xs font-semibold border border-cyan-500/20 mb-2">
                <Link2 className="w-3.5 h-3.5" /> API ছাড়াই Custom Website Integration
              </div>
              <h3 className="text-lg font-bold text-white">
                Custom Website-এ Payment Link ব্যবহার করে নিজের ড্যাশবোর্ডে Order / Access নেওয়ার গাইড
              </h3>
              <p className="text-xs text-slate-300 leading-relaxed mt-1">
                আপনার কাস্টম সাইটের (WordPress, Laravel, Node, Next.js ইত্যাদি) নিজস্ব লগইন চেক আপনার সাইটই করবে। আমাদের Social Agent-এ লগইন করতে হবে না—শুধু Payment Link-এর শেষে <code className="px-1.5 py-0.5 rounded bg-slate-800 text-cyan-300 font-mono">ref</code> পাঠিয়ে দিন আর <code className="px-1.5 py-0.5 rounded bg-slate-800 text-emerald-300 font-mono">Webhook URL</code> সেট করুন।
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-2">
                <div className="text-xs font-bold text-cyan-300">ধাপ ১ • আপনার সাইটে Buy Now লিংক</div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  কাস্টমার আপনার সাইটে লগইন থাকলে <code className="font-mono text-cyan-200">require_login: false</code> রাখা Payment Link-এর সাথে তার user/order ID (<code className="font-mono text-cyan-200">ref</code>) জুড়ে রিডাইরেক্ট করুন।
                </p>
              </div>
              <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-2">
                <div className="text-xs font-bold text-emerald-300">ধাপ ২ • পেমেন্ট ও ডেলিভারি</div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  কাস্টমার <strong className="text-white">Info → Summary → Gateway</strong> সম্পন্ন করলেই ডিজিটাল প্রোডাক্টে সাথে সাথে ডাউনলোড/Telegram ১-বারের লিংক পাবে।
                </p>
              </div>
              <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 space-y-2">
                <div className="text-xs font-bold text-amber-300">ধাপ ৩ • আপনার ড্যাশবোর্ডে Sync</div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  আমাদের Worker আপনার <code className="font-mono text-amber-200">Webhook URL</code>-এ <strong className="text-white">HMAC-SHA256</strong> সাইনড <code className="font-mono text-emerald-200">paid</code> ডাটা পাঠাবে—ওই <code className="font-mono text-cyan-200">ref</code> দেখে নিজের DB-তে সেভ করে ড্যাশবোর্ডে দেখান।
                </p>
              </div>
            </div>

            <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Payment Link উদাহরণ (`?ref=` সহ)</span>
                <button
                  type="button"
                  onClick={() =>
                    handleCopy(
                      'https://checkout.socialagent.site/pay/12-000012/link_abc123?sig=<HMAC_SIG>&ts=<UNIX_TS>&ref=USER_45_ORDER_901',
                      201,
                    )
                  }
                  className="px-3 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs rounded-lg flex items-center gap-1 border border-slate-700"
                >
                  {copiedIndex === 201 ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />} Copy Link
                </button>
              </div>
              <pre className="font-mono text-xs text-cyan-300 bg-slate-900/90 p-3 rounded-xl border border-slate-800 overflow-x-auto">
{`https://checkout.socialagent.site/pay/12-000012/link_abc123?sig=<HMAC_SIG>&ts=<UNIX_TS>&ref=USER_45_ORDER_901`}
              </pre>
            </div>

            <div className="bg-slate-950 p-4 rounded-2xl border border-emerald-500/20 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">Webhook JSON Payload (Paid হলে যা আপনার সাইটে যাবে)</span>
                <button
                  type="button"
                  onClick={() =>
                    handleCopy(
                      JSON.stringify(
                        {
                          invoice_no: 'inv_9f8a12bc',
                          status: 'paid',
                          amount: 1200,
                          ref: 'USER_45_ORDER_901',
                          customer_email: 'rahim@example.com',
                          customer_phone: '01700000000',
                          product_name: 'Full Course Bundle',
                          brand_unique_code: '12-000012',
                          order_id: 'ORD-901',
                          currency: 'BDT',
                          paid_at: '2026-10-18T10:00:00.000Z',
                          signature: '<hex hmac-sha256>',
                          timestamp: '1792317600',
                        },
                        null,
                        2,
                      ),
                      202,
                    )
                  }
                  className="px-3 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs rounded-lg flex items-center gap-1 border border-slate-700"
                >
                  {copiedIndex === 202 ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />} Copy JSON
                </button>
              </div>
              <pre className="font-mono text-xs text-emerald-300 bg-slate-900/90 p-3 rounded-xl border border-slate-800 overflow-x-auto">
{`{
  "invoice_no": "inv_9f8a12bc",
  "status": "paid",
  "amount": 1200,
  "ref": "USER_45_ORDER_901",
  "customer_email": "rahim@example.com",
  "customer_phone": "01700000000",
  "product_name": "Full Course Bundle",
  "brand_unique_code": "12-000012",
  "order_id": "ORD-901",
  "currency": "BDT",
  "paid_at": "2026-10-18T10:00:00.000Z",
  "signature": "<hex hmac-sha256>",
  "timestamp": "1792317600"
}`}
              </pre>
              <p className="text-[11px] text-amber-300 leading-relaxed">
                ⚠️ নিরাপত্তা নিয়ম: শুধু <code className="font-mono">success_url</code> রিডাইরেক্ট দেখে কখনো অর্ডার বা কোর্স চালু করবেন না—সবসময় <code className="font-mono">x-sa-signature</code> (HMAC-SHA256 of <code className="font-mono">invoice_no|status|amount|ref|x-sa-timestamp</code>) যাচাই এবং <code className="font-mono">status === "paid"</code> নিশ্চিত করেই digital delivery (PDF / Drive / Telegram) অ্যাক্টিভ করুন।
              </p>
            </div>

            <div className="bg-slate-950 p-4 rounded-2xl border border-indigo-500/30 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-300">AI-কে দিয়ে ২ মিনিটে সেটআপ করার রেডি প্রম্পট</span>
                <button
                  type="button"
                  onClick={() =>
                    handleCopy(
                      'Add a Social Agent Payment Link integration to my website: (1) Before sending a logged-in user to my Social Agent Payment Link URL, append &ref=<USER_ID_OR_ORDER_ID> (redirect unauthenticated users to my own login page first). (2) Create a POST /api/socialagent-webhook endpoint that reads x-sa-event, x-sa-timestamp, and x-sa-signature, verifies x-sa-signature as lowercase hex HMAC-SHA256 of `${payload.invoice_no}|${payload.status}|${payload.amount}|${payload.ref}|${timestamp}` using process.env.SOCIALAGENT_WEBHOOK_SECRET and constant-time compare (crypto.timingSafeEqual), returns 200 for x-sa-event === "checkout.test", and only on x-sa-event === "checkout.paid" && payload.status === "paid" deduplicates by payload.invoice_no, saves the order/access under payload.ref, and unlocks digital delivery links (PDF, Google Drive, Telegram).',
                      203,
                    )
                  }
                  className="px-3 py-1 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold rounded-lg flex items-center gap-1"
                >
                  {copiedIndex === 203 ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />} Copy AI Prompt
                </button>
              </div>
              <p className="text-xs text-slate-300 leading-relaxed bg-slate-900/80 p-3 rounded-xl border border-slate-800">
                Add a Social Agent Payment Link integration to my website: (1) Before sending a logged-in user to my Social Agent Payment Link URL, append <code className="font-mono text-cyan-300">&amp;ref=&lt;USER_ID_OR_ORDER_ID&gt;</code> (redirect unauthenticated users to my own login page first). (2) Create a <code className="font-mono text-emerald-300">POST /api/socialagent-webhook</code> endpoint that verifies <code className="font-mono text-amber-300">x-sa-signature</code> as hex HMAC-SHA256 of <code className="font-mono text-slate-200">&#36;&#123;invoice_no&#125;|&#36;&#123;status&#125;|&#36;&#123;amount&#125;|&#36;&#123;ref&#125;|&#36;&#123;x-sa-timestamp&#125;</code> against <code className="font-mono text-slate-200">SOCIALAGENT_WEBHOOK_SECRET</code> (constant-time compare), responds 200 to <code className="font-mono text-blue-300">x-sa-event: checkout.test</code>, and strictly gates digital delivery links (PDF / Google Drive / Telegram) behind <code className="font-mono text-emerald-300">x-sa-event === "checkout.paid" &amp;&amp; status === "paid"</code>.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* TAB 6: TOUR / CONFUSED? QUICK FLOW HELPER */}
      {activeTab === 'tour-confused' && (
        <div className="space-y-6">
          <div className="bg-slate-900/60 border border-amber-500/30 rounded-3xl p-6 sm:p-8 space-y-5">
            <div>
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/10 text-amber-300 text-xs font-semibold border border-amber-500/20 mb-2">
                <HelpCircle className="w-3.5 h-3.5" /> Quick Flow Tour • ১০ সেকেন্ডে সব ক্লিয়ার!
              </div>
              <h3 className="text-lg font-bold text-white">
                কোন লিংক কখন ব্যবহার হবে? (কনফিউশন দূর করার গাইড)
              </h3>
              <p className="text-xs text-slate-300 leading-relaxed mt-1">
                আমাদের <code className="font-mono text-cyan-300">checkoutworker</code> কখনো <strong>hostname</strong> দেখে না—ও শুধু <strong>URL-এর প্রথম শব্দ</strong> (<code className="font-mono text-white">/web</code>, <code className="font-mono text-white">/social</code>, <code className="font-mono text-white">/pay</code>), <code className="font-mono text-cyan-300">brand_unique_code</code> আর <code className="font-mono text-amber-300">require_login</code> দেখে কাজ করে।
              </p>
            </div>

            <div className="overflow-x-auto rounded-2xl border border-slate-800">
              <table className="w-full min-w-[640px] text-left text-xs border-collapse bg-slate-950">
                <thead className="bg-slate-900 text-slate-300">
                  <tr>
                    <th className="p-3.5 border-b border-slate-800">লিংক ফরম্যাট</th>
                    <th className="p-3.5 border-b border-slate-800">কখন ব্যবহার হবে</th>
                    <th className="p-3.5 border-b border-slate-800">লগইন লাগবে?</th>
                    <th className="p-3.5 border-b border-slate-800">Paid হলে কোথায় যাবে</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800 text-slate-200">
                  <tr>
                    <td className="p-3.5 font-mono text-emerald-300">/web/&#123;brand&#125;/&#123;invoice&#125;</td>
                    <td className="p-3.5">Custom Website <strong>API</strong> (WordPress / Laravel / Node)</td>
                    <td className="p-3.5 text-slate-400">না (আগেই সাইটে ফর্ম ভরা)</td>
                    <td className="p-3.5">ওদের <code className="font-mono text-amber-300">Webhook URL</code>-এ সাইনড Paid</td>
                  </tr>
                  <tr>
                    <td className="p-3.5 font-mono text-purple-300">/social/&#123;brand&#125;/&#123;order&#125;</td>
                    <td className="p-3.5"><strong>Social Agent</strong> চ্যাট (FB / IG / WhatsApp / TG)</td>
                    <td className="p-3.5 text-slate-400">না (চ্যাটেই অর্ডার নেওয়া)</td>
                    <td className="p-3.5">ড্যাশবোর্ডে সেভ + TG/Drive/Email ডেলিভারি</td>
                  </tr>
                  <tr>
                    <td className="p-3.5 font-mono text-cyan-300">/pay/&#123;brand&#125;/&#123;link_id&#125;</td>
                    <td className="p-3.5"><strong>Payment Link</strong> (No-Code, Custom Site বা সরাসরি শেয়ার)</td>
                    <td className="p-3.5">
                      <span className="text-amber-300 font-semibold">টগল অনুযায়ী:</span><br />
                      <span className="text-[11px] text-slate-400">require_login: true / false</span>
                    </td>
                    <td className="p-3.5">
                      <strong className="text-emerald-300">true</strong> → Customer DO (<code className="font-mono">Orders/Access</code>)<br />
                      <strong className="text-cyan-300">false</strong> → ডেলিভারি + (থাকলে) <code className="font-mono">?ref=</code> Webhook
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 rounded-2xl bg-slate-950 border border-emerald-500/20 space-y-1.5">
                <div className="text-xs font-bold text-emerald-300">যার Website + Social Agent দুটোই আছে:</div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  • ইনবক্স/চ্যাট অর্ডার → সবসময় <strong><code className="font-mono">/social/...</code></strong> (ফাস্ট চেকআউট, লগইন ছাড়াই)।<br />
                  • No-Code ওয়েবসাইটের Buy Now → <strong><code className="font-mono">/pay/...</code></strong> (<code className="font-mono">require_login: true</code>)।<br />
                  • Custom ওয়েবসাইট → API থাকলে <strong><code className="font-mono">/web/...</code></strong>, নাহলে <strong><code className="font-mono">/pay/...&amp;ref=...</code></strong> (<code className="font-mono">require_login: false</code>)।
                </p>
              </div>
              <div className="p-4 rounded-2xl bg-slate-950 border border-cyan-500/20 space-y-1.5">
                <div className="text-xs font-bold text-cyan-300">চেকআউট স্টেপ (রিফ্রেশ-সেফ, ২য় কল নেই):</div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  • <strong><code className="font-mono">/pay</code></strong>: Info Form → Checkout (Invoice তৈরি) → Summary (Green Badge + Report) → Continue → Gateway Select (<code className="font-mono">?step=gateways</code>)।<br />
                  • <strong><code className="font-mono">/web</code> ও <code className="font-mono">/social</code></strong>: সরাসরি Summary → Continue → Gateway Select।
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 6: ONE CANONICAL FIELD SCHEMA & CATALOG SYNC */}
      {activeTab === 'schema-sync' && (
        <div className="space-y-6">
          <div className="bg-slate-900/80 border border-emerald-500/30 rounded-3xl p-6 space-y-4 shadow-xl">
            <div className="space-y-1">
              <h3 className="text-lg font-bold text-white flex items-center gap-2">
                <Package className="w-5 h-5 text-emerald-400" />
                One Canonical Field Schema (Checkout ↔ Payment Link ↔ Invoice ↔ All 8 Couriers)
              </h3>
              <p className="text-xs text-slate-300 leading-relaxed">
                মার্চেন্টরা ফর্মের <strong>Display Label</strong> বাংলা, ইংরেজি বা বাংলিশে লিখতে পারবেন (যেমন: &quot;পূর্ণ ঠিকানা&quot;, &quot;মোবাইল নম্বর&quot;), কিন্তু ইন্টারনাল <strong>key</strong> সবসময় ফিক্সড থাকবে। বাড়তি কাস্টম ফিল্ডগুলো আলাদাভাবে <code className="font-mono text-emerald-300">extra_fields</code>-এ সেভ হয় এবং কখনোই মূল কুরিয়ার ফিল্ড ওভাররাইট করে না।
              </p>
            </div>

            <div className="overflow-x-auto rounded-2xl border border-slate-800">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-950 text-slate-300 border-b border-slate-800">
                  <tr>
                    <th className="px-3 py-2.5 font-bold">Internal Key</th>
                    <th className="px-3 py-2.5 font-bold">Default Label (EN / BN)</th>
                    <th className="px-3 py-2.5 font-bold">Applies To</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 bg-slate-900/60">
                  {[
                    ['recipient_name', 'Full Name / পূর্ণ নাম', 'Physical Required'],
                    ['recipient_phone', 'Mobile Number / মোবাইল নম্বর', 'Physical Required'],
                    ['recipient_address', 'Full Delivery Address / পূর্ণ ঠিকানা', 'Physical Required'],
                    ['city', 'City / শহর', 'Intl Required (DHL/FedEx/UPS/Aramex)'],
                    ['postal_code', 'Postal / ZIP Code / পোস্টাল কোড', 'Intl Required'],
                    ['country', 'Country (ISO-2) / দেশ (ISO-2)', 'Intl Required'],
                    ['currency', 'Currency / মুদ্রা', 'All Orders'],
                    ['weight_grams', 'Parcel Weight (grams) / ওজন (গ্রাম)', 'Physical (RedX grams / others auto-kg)'],
                    ['length_cm', 'Length (cm) / দৈর্ঘ্য (সেমি)', 'Optional (Intl dimensions)'],
                    ['width_cm', 'Width (cm) / প্রস্থ (সেমি)', 'Optional (Intl dimensions)'],
                    ['height_cm', 'Height (cm) / উচ্চতা (সেমি)', 'Optional (Intl dimensions)'],
                    ['declared_value', 'Declared Value / ঘোষিত মূল্য', 'Optional (Customs / RedX value)'],
                    ['note', 'Delivery Note / ডেলিভারি নোট', 'Optional (+ extra_fields appended)'],
                    ['pickup_store_id', 'Pickup Store ID / পিকআপ স্টোর আইডি', 'Optional (Pathao / RedX)'],
                    ['delivery_area', 'Delivery Area / ডেলিভারি এলাকা', 'Optional (RedX)'],
                    ['delivery_area_id', 'Delivery Area ID / ডেলিভারি এলাকা আইডি', 'Optional (RedX)'],
                  ].map(([key, label, scope]) => (
                    <tr key={key}>
                      <td className="px-3 py-2 font-mono text-emerald-300 whitespace-nowrap">{key}</td>
                      <td className="px-3 py-2 text-slate-200">{label}</td>
                      <td className="px-3 py-2 text-slate-400">{scope}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800">
                <div className="font-bold text-blue-400 mb-1">Digital &amp; Course Orders</div>
                <p className="text-slate-300">কুরিয়ার ফিল্ড কখনোই আবশ্যক নয় এবং ইনভয়েসে স্টোর করা হয় না।</p>
              </div>
              <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800">
                <div className="font-bold text-amber-400 mb-1">Physical / Advance + COD Orders</div>
                <p className="text-slate-300">সকল ৮টি কুরিয়ার (Steadfast, Pathao, RedX, DHL, FedEx, UPS, Aramex, Custom Courier) একই ক্যানোনিকাল কী থেকে অটো-ফিল হয়।</p>
              </div>
            </div>
          </div>

          <div className="bg-slate-900/80 border border-cyan-500/30 rounded-3xl p-6 space-y-4 shadow-xl">
            <h3 className="text-lg font-bold text-white flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-cyan-400" />
              WooCommerce (v2.9.0) &amp; Custom Website Catalog Sync → Social AI Links
            </h3>
            <p className="text-xs text-slate-300 leading-relaxed">
              <strong>Strict Social AI URL Rule:</strong> ওয়েবসাইট ব্র্যান্ড (WooCommerce / Custom Website / No-Code Site) সিঙ্ক করা <strong>exact <code className="font-mono text-cyan-300">product_url</code></strong> পাঠাবে। শুধুমাত্র ওয়েবসাইট-বিহীন Link-Only / F-Commerce ব্র্যান্ডের ক্ষেত্রে সাইন করা <strong><code className="font-mono text-cyan-300">payment_link</code></strong> পাঠানো হবে। AI কখনো নিজে থেকে লিংক তৈরি করবে না।
            </p>

            <div className="space-y-2">
              <div className="text-xs font-bold text-emerald-400">A) WooCommerce Plugin v2.9.0 (Authenticated Catalog Endpoint)</div>
              <pre className="p-4 rounded-2xl bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-200 overflow-x-auto">
{`GET https://your-woocommerce-site.com/wp-json/socialagent/v1/products?page=1&per_page=50
Authorization: Bearer YOUR_BRAND_API_KEY

Response: { ok: true, page: 1, per_page: 50, total: 120, products: [
  { id, title, sku, price, currency, stock_status, category, description_short, image_url, product_url }
] }`}
              </pre>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div className="text-xs font-bold text-cyan-400">B) Custom Website Catalog Sync (POST /v1/catalog/sync)</div>
                <button
                  type="button"
                  onClick={() => handleCopy(catalogSyncCurlExample, 'catalog-sync-curl')}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-200"
                >
                  {copiedIndex === 'catalog-sync-curl' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  Copy
                </button>
              </div>
              <pre className="p-4 rounded-2xl bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-200 overflow-x-auto">
                {catalogSyncCurlExample}
              </pre>
              <p className="text-[11px] text-slate-400">
                নিরাপত্তার জন্য শুধুমাত্র পাবলিক <code className="font-mono">https://</code> প্রোডাক্ট URL গ্রহণ করা হয়। পেমেন্ট কনফার্ম হলে ওয়েবহুক (<code className="font-mono">checkout.paid</code>) স্বয়ংক্রিয়ভাবে অর্ডার আপডেট করে।
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
    </div>
  );
}

// ------------------------------------------------------------------------- CODE PAYLOADS -----------------

const catalogSyncCurlExample = `curl -X POST https://api.socialagent.site/v1/catalog/sync \\
  -H "Authorization: Bearer YOUR_BRAND_API_KEY" \\
  -H "x-brand-code: 12-000012" \\
  -H "Content-Type: application/json" \\
  -d '{
    "brand_unique_code": "12-000012",
    "source": "custom",
    "replace": false,
    "products": [
      {
        "id": "SKU-101",
        "sku": "SKU-101",
        "title": "Cotton Punjabi",
        "price": 1450,
        "currency": "BDT",
        "stock_status": "instock",
        "category": "fashion",
        "description_short": "Premium combed cotton panjabi.",
        "image_url": "https://shop.example.com/images/panjabi.jpg",
        "product_url": "https://shop.example.com/products/cotton-panjabi"
      }
    ]
  }'`;

const curlQuickExample = `# 1. Create Checkout (returns HTTP 201 Created)
curl -X POST https://api.socialagent.site/v1/create-checkout \\
  -H "Authorization: Bearer YOUR_BRAND_API_KEY" \\
  -H "x-brand-code: 12-000012" \\
  -H "Content-Type: application/json" \\
  -d '{
    "brand_unique_code": "12-000012",
    "order_id": "ORD-9812",
    "product_type": "digital",
    "product_name": "Fullstack AI Mastery Course",
    "currency": "BDT",
    "product_price": 1500,
    "cart": [{ "name": "Fullstack AI Mastery Course", "price": 1500, "qty": 1, "type": "digital" }],
    "customer_name": "Rahim Ahmed",
    "customer_email": "rahim@example.com",
    "customer_phone": "01712345678",
    "success_url": "https://yourwebsite.com/payment/callback",
    "webhook_url": "https://yourwebsite.com/api/socialagent/webhook"
  }'

# 2. Verify Invoice Server-Side (alias: /v1/orders/:invoice_no)
curl -X GET https://api.socialagent.site/v1/invoices/INV_NO_HERE \\
  -H "Authorization: Bearer YOUR_BRAND_API_KEY" \\
  -H "x-brand-code: 12-000012"`;

const digitalJsonPayload = `{
  "brand_unique_code": "12-000012",
  "order_id": "ORD-9812",
  "product_name": "Fullstack AI Mastery Course",
  "product_type": "digital",
  "currency": "BDT",
  "product_price": 1500,
  "cart": [
    { "name": "Fullstack AI Mastery Course", "price": 1500, "qty": 1, "type": "digital" }
  ],
  "success_url": "https://yourwebsite.com/payment/callback",
  "cancel_url": "https://yourwebsite.com/payment/cancel",
  "webhook_url": "https://yourwebsite.com/api/socialagent/webhook",
  "customer_name": "Rahim Ahmed",
  "customer_phone": "01712345678",
  "customer_email": "rahim@example.com",
  "telegram_link": "https://t.me/+joinchat_secretinvite",
  "facebook_group_link": "https://facebook.com/groups/aimasteryvip",
  "google_drive_link": "https://drive.google.com/drive/folders/sample_materials"
}`;

const advanceJsonPayload = `{
  "brand_unique_code": "12-000012",
  "order_id": "ORD-7734",
  "product_name": "Wireless Noise Cancelling Headphones",
  "product_type": "physical_advance",
  "currency": "BDT",
  "product_price": 1250,
  "courier_charge": 120,
  "advance_amount": 150,
  "cart": [
    { "name": "Wireless Noise Cancelling Headphones", "price": 1250, "qty": 1, "type": "physical" }
  ],
  "success_url": "https://yourwebsite.com/payment/callback",
  "cancel_url": "https://yourwebsite.com/payment/cancel",
  "webhook_url": "https://yourwebsite.com/api/socialagent/webhook",
  "customer_name": "Tanvir Hasan",
  "customer_phone": "01812345678",
  "customer_email": "tanvir@example.com",
  "customer_address": "House 12, Road 4, Sector 7, Uttara, Dhaka"
}`;

const fullPaymentJsonPayload = `{
  "brand_unique_code": "12-000012",
  "order_id": "ORD-8840",
  "product_name": "Premium Physical Product",
  "product_type": "physical_full_payment",
  "currency": "BDT",
  "product_price": 1250,
  "courier_charge": 120,
  "cart": [
    { "name": "Premium Physical Product", "price": 1250, "qty": 1, "type": "physical" }
  ],
  "success_url": "https://yourwebsite.com/order/success",
  "cancel_url": "https://yourwebsite.com/checkout",
  "webhook_url": "https://yourwebsite.com/api/socialagent/webhook",
  "customer_name": "Karim Hasan",
  "customer_phone": "01700000000",
  "customer_email": "karim@example.com",
  "customer_address": "Dhaka, Bangladesh"
}`;

const codJsonPayload = `{
  "brand_unique_code": "12-000012",
  "order_id": "ORD-5519",
  "product_name": "Leather Executive Wallet",
  "product_type": "physical_cod",
  "currency": "BDT",
  "product_price": 1200,
  "courier_charge": 120,
  "cart": [
    { "name": "Leather Executive Wallet", "price": 1200, "qty": 1, "type": "physical" }
  ],
  "success_url": "https://yourwebsite.com/order/success",
  "cancel_url": "https://yourwebsite.com/checkout",
  "webhook_url": "https://yourwebsite.com/api/socialagent/webhook",
  "customer_name": "Mohammad Ali",
  "customer_phone": "01912345678",
  "customer_email": "ali@example.com",
  "customer_address": "Chawkbazar, Chittagong"
}`;

// 1. Laravel Controller (PHP) synced with live POST /v1/create-checkout
const laravelFullController = `<?php

namespace App\\Http\\Controllers;

use Illuminate\\Http\\Request;
use Illuminate\\Support\\Facades\\Http;
use App\\Models\\Order;

class PaymentController extends Controller
{
    public function initiatePayment(Request $request)
    {
        $cart = $request->input('cart', []); // [['name' => 'Course', 'price' => 1500, 'qty' => 1, 'type' => 'digital']]
        if (!empty($cart)) {
            $digitalCount = 0;
            $physicalCount = 0;
            foreach ($cart as $item) {
                if (($item['type'] ?? '') === 'digital') {
                    $digitalCount++;
                } else {
                    $physicalCount++;
                }
            }
            if ($digitalCount > 0 && $physicalCount > 0) {
                return back()->with('error', 'ডিজিটাল এবং ফিজিক্যাল প্রোডাক্ট একই অর্ডারে কেনা যাবে না।');
            }
            if ($digitalCount > 1) {
                return back()->with('error', 'এক অর্ডারে সর্বোচ্চ ১টি ডিজিটাল প্রোডাক্ট নেওয়া যাবে।');
            }
        }

        $productType = strtolower(trim((string) $request->input('product_type', '')));
        $allowedTypes = ['digital', 'physical_advance', 'physical_full_payment', 'physical_cod'];
        if (!in_array($productType, $allowedTypes, true)) {
            return back()->with('error', 'Unsupported product_type.');
        }

        $orderId = $request->input('order_id');
        if (empty($orderId)) {
            return back()->with('error', 'order_id আবশ্যক।');
        }

        $brandCode = env('SOCIALAGENT_BRAND_CODE');
        $productPrice = (float) $request->input('product_price', 0);
        $courierCharge = (float) $request->input('courier_charge', 0);

        $payload = [
            'brand_unique_code' => $brandCode,
            'order_id'          => (string) $orderId,
            'product_name'      => $request->input('product_name', 'Order #' . $orderId),
            'product_type'      => $productType,
            'currency'          => strtoupper(trim($request->input('currency', 'BDT'))),
            'cart'              => $cart,
            'customer_name'     => $request->input('customer_name', 'Guest Customer'),
            'customer_phone'    => $request->input('customer_phone', ''),
            'customer_email'    => $request->input('customer_email', ''),
            'customer_address'  => $request->input('customer_address', ''),
            'success_url'       => route('payment.success'),
            'cancel_url'        => route('payment.cancel'),
            'webhook_url'       => route('socialagent.webhook'),
            'ref'               => (string) $orderId,
        ];

        if ($productType === 'digital') {
            if ($productPrice <= 0) {
                return back()->with('error', 'ডিজিটাল প্রোডাক্টের জন্য product_price আবশ্যক।');
            }
            $payload['product_price'] = $productPrice;
            $payload['amount'] = $productPrice;
            $payload['telegram_link'] = $request->input('telegram_link');
            $payload['facebook_group_link'] = $request->input('facebook_group_link');
            $payload['google_drive_link'] = $request->input('google_drive_link');
        } elseif ($productType === 'physical_advance') {
            $payload['product_price'] = $productPrice;
            $payload['courier_charge'] = $courierCharge;
            $payload['advance_amount'] = (float) $request->input('advance_amount', 0);
        } else {
            $payload['product_price'] = $productPrice;
            $payload['courier_charge'] = $courierCharge;
        }

        // Returns HTTP 201 Created on success
        $response = Http::withHeaders([
            'Authorization' => 'Bearer ' . env('SOCIALAGENT_API_KEY'),
            'x-brand-code'  => $brandCode,
            'Content-Type'  => 'application/json',
        ])->post('https://api.socialagent.site/v1/create-checkout', $payload);

        if ($response->successful()) {
            $data = $response->json();
            if (!empty($data['invoice_no'])) {
                Order::where('id', $orderId)->orWhere('order_id', $orderId)->update([
                    'socialagent_invoice_no' => $data['invoice_no'],
                ]);
            }
            if (!empty($data['checkout_url'])) {
                return redirect()->away($data['checkout_url']);
            }
            if (($data['requires_payment'] ?? true) === false) {
                return redirect()->route('order.success')->with('success', 'Full COD অর্ডার কনফার্ম হয়েছে!');
            }
        }

        return back()->with('error', 'Checkout error: ' . ($response->json('message') ?? $response->json('error') ?? 'Request failed.'));
    }

    // Server-side verification fallback (never exposes delivery links)
    public function verifyInvoice(string $invoiceNo)
    {
        $response = Http::withHeaders([
            'Authorization' => 'Bearer ' . env('SOCIALAGENT_API_KEY'),
            'x-brand-code'  => env('SOCIALAGENT_BRAND_CODE'),
        ])->get("https://api.socialagent.site/v1/invoices/{$invoiceNo}");

        return $response->json();
    }
}`;

// 2. Raw PHP (Core PHP) synced with live POST /v1/create-checkout
const rawPhpController = `<?php
$apiKey = getenv('SOCIALAGENT_API_KEY');
$brandCode = getenv('SOCIALAGENT_BRAND_CODE');
$endpoint = 'https://api.socialagent.site/v1/create-checkout';

$cart = $_SESSION['cart'] ?? []; // [['name' => 'Item', 'price' => 1500, 'qty' => 1, 'type' => 'digital']]
if (!empty($cart)) {
    $digitalCount = 0;
    $physicalCount = 0;
    foreach ($cart as $item) {
        if (($item['type'] ?? '') === 'digital') $digitalCount++;
        else $physicalCount++;
    }
    if ($digitalCount > 0 && $physicalCount > 0) die('Mixed cart is not allowed.');
    if ($digitalCount > 1) die('Only 1 digital product is allowed per order.');
}

$productType = strtolower(trim((string) ($_POST['product_type'] ?? '')));
$allowedTypes = ['digital', 'physical_advance', 'physical_full_payment', 'physical_cod'];
if (!in_array($productType, $allowedTypes, true)) die('Unsupported product_type.');

$orderId = $_POST['order_id'] ?? null;
if (empty($orderId)) die('order_id is required.');

$productPrice = (float) ($_POST['product_price'] ?? 0);
$courierCharge = (float) ($_POST['courier_charge'] ?? 0);
$baseUrl = ((!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') ? 'https://' : 'http://') . $_SERVER['HTTP_HOST'];

$payload = [
    'brand_unique_code' => $brandCode,
    'order_id'          => (string) $orderId,
    'product_name'      => $_POST['product_name'] ?? ('Order #' . $orderId),
    'product_type'      => $productType,
    'currency'          => strtoupper(trim($_POST['currency'] ?? 'BDT')),
    'cart'              => $cart,
    'customer_name'     => $_POST['customer_name'] ?? 'Customer',
    'customer_phone'    => $_POST['customer_phone'] ?? '',
    'customer_email'    => $_POST['customer_email'] ?? '',
    'customer_address'  => $_POST['customer_address'] ?? '',
    'success_url'       => $baseUrl . '/payment_success.php',
    'cancel_url'        => $baseUrl . '/cart.php',
    'webhook_url'       => $baseUrl . '/webhook.php',
    'ref'               => (string) $orderId,
];

if ($productType === 'digital') {
    if ($productPrice <= 0) die('product_price is required for digital products.');
    $payload['product_price'] = $productPrice;
    $payload['amount'] = $productPrice;
    $payload['telegram_link'] = $_POST['telegram_link'] ?? null;
    $payload['facebook_group_link'] = $_POST['facebook_group_link'] ?? null;
    $payload['google_drive_link'] = $_POST['google_drive_link'] ?? null;
} elseif ($productType === 'physical_advance') {
    $payload['product_price'] = $productPrice;
    $payload['courier_charge'] = $courierCharge;
    $payload['advance_amount'] = (float) ($_POST['advance_amount'] ?? 0);
} else {
    $payload['product_price'] = $productPrice;
    $payload['courier_charge'] = $courierCharge;
}

$ch = curl_init($endpoint);
curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
curl_setopt($ch, CURLOPT_POST, true);
curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($payload));
curl_setopt($ch, CURLOPT_HTTPHEADER, [
    'Authorization: Bearer ' . $apiKey,
    'x-brand-code: ' . $brandCode,
    'Content-Type: application/json',
]);

$response = curl_exec($ch);
$httpCode = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
curl_close($ch);

$result = json_decode($response, true) ?: [];
$isOk = ($httpCode >= 200 && $httpCode < 300); // Live API returns HTTP 201 Created

if ($isOk && !empty($result['invoice_no'])) {
    $saveInvoice = $pdo->prepare('UPDATE orders SET socialagent_invoice_no = :invoice_no WHERE id = :order_id OR order_id = :order_id');
    $saveInvoice->execute([':invoice_no' => $result['invoice_no'], ':order_id' => $orderId]);
}

if ($isOk && !empty($result['checkout_url'])) {
    header('Location: ' . $result['checkout_url']);
    exit;
} elseif ($isOk && (($result['requires_payment'] ?? true) === false)) {
    header('Location: ' . $payload['success_url']);
    exit;
} else {
    echo 'Social Agent Error: ' . htmlspecialchars($result['message'] ?? $result['error'] ?? 'Connection Failed', ENT_QUOTES, 'UTF-8');
}
?>`;

// 3. Node.js (Express / Axios) synced with live POST /v1/create-checkout
const nodeJsFullController = `const express = require('express');
const axios = require('axios');
const db = require('../db');
const app = express();

app.use(express.json());

const SOCIALAGENT_API_KEY = process.env.SOCIALAGENT_API_KEY;
const SOCIALAGENT_BRAND_CODE = process.env.SOCIALAGENT_BRAND_CODE;
const SOCIALAGENT_ENDPOINT = 'https://api.socialagent.site/v1/create-checkout';

app.post('/api/checkout', async (req, res) => {
  try {
    const {
      cart = [], // [{ name, price, qty, type: 'digital' | 'physical' }]
      product_type,
      order_id,
      product_name = 'Order',
      product_price = 0,
      courier_charge = 0,
      advance_amount = 0,
      currency = 'BDT',
      customer_name = 'Guest Customer',
      customer_phone = '',
      customer_email = '',
      customer_address = '',
      success_url,
      cancel_url,
      webhook_url
    } = req.body;

    const allowedTypes = ['digital', 'physical_advance', 'physical_full_payment', 'physical_cod'];
    const finalProductType = String(product_type || '').toLowerCase().trim();
    if (!allowedTypes.includes(finalProductType)) {
      return res.status(400).json({ error: 'Unsupported product_type.' });
    }
    if (!order_id) return res.status(400).json({ error: 'order_id is required.' });

    if (cart.length > 0) {
      const digitalCount = cart.filter((i) => i.type === 'digital').length;
      const physicalCount = cart.filter((i) => i.type !== 'digital').length;
      if (digitalCount > 0 && physicalCount > 0) {
        return res.status(400).json({ error: 'Mixed cart (digital + physical) is not allowed.' });
      }
      if (digitalCount > 1) {
        return res.status(400).json({ error: 'Only 1 digital product is allowed per order.' });
      }
    }

    const baseUrl = \`\${req.protocol}://\${req.get('host')}\`;
    const priceValue = Number(product_price || 0);
    const payload = {
      brand_unique_code: SOCIALAGENT_BRAND_CODE,
      order_id: String(order_id),
      product_name,
      product_type: finalProductType,
      currency: String(currency || 'BDT').toUpperCase(),
      cart,
      customer_name,
      customer_phone,
      customer_email,
      customer_address,
      success_url: success_url || \`\${baseUrl}/payment/success\`,
      cancel_url: cancel_url || \`\${baseUrl}/cart\`,
      webhook_url: webhook_url || \`\${baseUrl}/api/socialagent/webhook\`,
      ref: String(order_id)
    };

    if (finalProductType === 'digital') {
      if (priceValue <= 0) return res.status(400).json({ error: 'product_price is required for digital products.' });
      payload.product_price = priceValue;
      payload.amount = priceValue;
      payload.telegram_link = req.body.telegram_link || undefined;
      payload.facebook_group_link = req.body.facebook_group_link || undefined;
      payload.google_drive_link = req.body.google_drive_link || undefined;
    } else if (finalProductType === 'physical_advance') {
      payload.product_price = priceValue;
      payload.courier_charge = Number(courier_charge || 0);
      payload.advance_amount = Number(advance_amount || 0);
    } else {
      payload.product_price = priceValue;
      payload.courier_charge = Number(courier_charge || 0);
    }

    // Live API returns HTTP 201 Created (Axios accepts all 2xx automatically)
    const response = await axios.post(SOCIALAGENT_ENDPOINT, payload, {
      headers: {
        Authorization: \`Bearer \${SOCIALAGENT_API_KEY}\`,
        'x-brand-code': SOCIALAGENT_BRAND_CODE,
        'Content-Type': 'application/json'
      }
    });

    if (response.data.invoice_no) {
      await db.query(
        'UPDATE orders SET socialagent_invoice_no = $1 WHERE id = $2 OR order_id = $2',
        [response.data.invoice_no, order_id]
      );
    }

    if (response.data.checkout_url) {
      return res.redirect(response.data.checkout_url);
    }
    return res.json({ success: true, data: response.data });
  } catch (error) {
    return res.status(500).json({
      error: error.response?.data?.message || error.response?.data?.error || error.message
    });
  }
});

// Server-side status verification (alias: /v1/orders/:invoice_no)
app.get('/api/verify/:invoiceNo', async (req, res) => {
  const response = await axios.get(
    \`https://api.socialagent.site/v1/invoices/\${encodeURIComponent(req.params.invoiceNo)}\`,
    {
      headers: {
        Authorization: \`Bearer \${SOCIALAGENT_API_KEY}\`,
        'x-brand-code': SOCIALAGENT_BRAND_CODE
      }
    }
  );
  return res.json(response.data);
});`;

// 4. Python (Django / Flask / Requests) synced with live POST /v1/create-checkout
const pythonFullController = `import os
import requests
from django.db.models import Q
from orders.models import Order

SOCIALAGENT_API_KEY = os.environ["SOCIALAGENT_API_KEY"]
SOCIALAGENT_BRAND_CODE = os.environ["SOCIALAGENT_BRAND_CODE"]
SOCIALAGENT_ENDPOINT = "https://api.socialagent.site/v1/create-checkout"

def create_checkout(request_data):
    cart = request_data.get("cart", [])  # [{"name": "Item", "price": 1500, "qty": 1, "type": "digital"}]
    if cart:
        digital_count = sum(1 for item in cart if item.get("type") == "digital")
        physical_count = sum(1 for item in cart if item.get("type") != "digital")
        if digital_count > 0 and physical_count > 0:
            return {"error": "Mixed cart (digital + physical) is not allowed."}
        if digital_count > 1:
            return {"error": "Only 1 digital product is allowed per order."}

    product_type = str(request_data.get("product_type") or "").lower().strip()
    allowed_types = {"digital", "physical_advance", "physical_full_payment", "physical_cod"}
    if product_type not in allowed_types:
        return {"error": "Unsupported product_type."}
    order_id = request_data.get("order_id")
    if not order_id:
        return {"error": "order_id is required."}

    product_price = float(request_data.get("product_price") or 0)
    courier_charge = float(request_data.get("courier_charge") or 0)

    payload = {
        "brand_unique_code": SOCIALAGENT_BRAND_CODE,
        "order_id": str(order_id),
        "product_name": request_data.get("product_name", f"Order #{order_id}"),
        "product_type": product_type,
        "currency": (request_data.get("currency") or "BDT").upper(),
        "cart": cart,
        "customer_name": request_data.get("customer_name", "Guest"),
        "customer_phone": request_data.get("customer_phone", ""),
        "customer_email": request_data.get("customer_email", ""),
        "customer_address": request_data.get("customer_address", ""),
        "success_url": request_data.get("success_url") or "https://yourwebsite.com/payment/callback",
        "cancel_url": request_data.get("cancel_url") or "https://yourwebsite.com/cart",
        "webhook_url": request_data.get("webhook_url") or "https://yourwebsite.com/api/socialagent/webhook",
        "ref": str(order_id),
    }

    if product_type == "digital":
        if product_price <= 0:
            return {"error": "product_price is required for digital products."}
        payload["product_price"] = product_price
        payload["amount"] = product_price
        payload["telegram_link"] = request_data.get("telegram_link")
        payload["facebook_group_link"] = request_data.get("facebook_group_link")
        payload["google_drive_link"] = request_data.get("google_drive_link")
    elif product_type == "physical_advance":
        payload["product_price"] = product_price
        payload["courier_charge"] = courier_charge
        payload["advance_amount"] = float(request_data.get("advance_amount") or 0)
    else:
        payload["product_price"] = product_price
        payload["courier_charge"] = courier_charge

    headers = {
        "Authorization": f"Bearer {SOCIALAGENT_API_KEY}",
        "x-brand-code": SOCIALAGENT_BRAND_CODE,
        "Content-Type": "application/json",
    }

    # Live API returns HTTP 201 Created
    response = requests.post(SOCIALAGENT_ENDPOINT, json=payload, headers=headers, timeout=30)
    result = response.json()

    if 200 <= response.status_code < 300:
        invoice_no = result.get("invoice_no")
        if invoice_no:
            Order.objects.filter(Q(pk=order_id) | Q(order_id=order_id)).update(socialagent_invoice_no=invoice_no)
        if result.get("checkout_url"):
            return {"redirect": result["checkout_url"], "invoice_no": invoice_no}
        return {"success": True, "order_id": order_id, "requires_payment": result.get("requires_payment", True)}

    return {"error": result.get("message") or result.get("error") or "API request failed"}

def verify_invoice(invoice_no):
    res = requests.get(
        f"https://api.socialagent.site/v1/invoices/{invoice_no}",
        headers={
            "Authorization": f"Bearer {SOCIALAGENT_API_KEY}",
            "x-brand-code": SOCIALAGENT_BRAND_CODE,
        },
        timeout=15,
    )
    return res.json()`;

const laravelWebhookCode = `<?php

namespace App\\Http\\Controllers;

use Illuminate\\Http\\Request;
use App\\Models\\Order;

class SocialAgentWebhookController extends Controller
{
    /**
     * Live headers:
     *   x-sa-event: checkout.paid | checkout.test
     *   x-sa-timestamp: <unix seconds>
     *   x-sa-signature: hex HMAC-SHA256("{invoice_no}|{status}|{amount}|{ref}|{ts}", secret)
     */
    public function handle(Request $request)
    {
        $webhookSecret     = (string) env('SOCIALAGENT_WEBHOOK_SECRET', '');
        $receivedSignature = strtolower(trim((string) $request->header('x-sa-signature', '')));
        $timestamp         = trim((string) $request->header('x-sa-timestamp', ''));
        $event             = trim((string) $request->header('x-sa-event', ''));
        $payload           = $request->json()->all();

        if ($webhookSecret === '' || $receivedSignature === '' || $timestamp === '') {
            return response()->json(['error' => 'Missing webhook secret or x-sa-* headers.'], 401);
        }

        $invoiceNo = (string) ($payload['invoice_no'] ?? '');
        $status    = (string) ($payload['status'] ?? '');
        $amount    = $payload['amount'] ?? 0;
        $ref       = (string) ($payload['ref'] ?? '');

        $signingText = "{$invoiceNo}|{$status}|{$amount}|{$ref}|{$timestamp}";
        $expectedSignature = hash_hmac('sha256', $signingText, $webhookSecret);

        if (!hash_equals(strtolower($expectedSignature), $receivedSignature)) {
            return response()->json(['error' => 'Invalid x-sa-signature.'], 401);
        }

        if ($event === 'checkout.test' || !empty($payload['test'])) {
            return response()->json(['status' => 'ok', 'event' => 'checkout.test'], 200);
        }

        if ($event !== 'checkout.paid' || $status !== 'paid') {
            return response()->json(['status' => 'ignored'], 200);
        }

        $orderId = $payload['order_id'] ?? null;
        $orderQuery = Order::query();
        if ($invoiceNo !== '') {
            $orderQuery->where('socialagent_invoice_no', $invoiceNo);
        } elseif ($orderId) {
            $orderQuery->where('id', $orderId)->orWhere('order_id', $orderId);
        }
        $order = $orderQuery->first();
        if (!$order) {
            return response()->json(['error' => 'Order not found.'], 404);
        }

        // Only unlock digital delivery (PDF / Drive / Telegram) after verified status === 'paid'
        if ($order->payment_status !== 'paid') {
            $order->update([
                'payment_status' => 'paid',
                'order_status'   => 'completed',
                'amount_paid'    => $amount,
                'paid_at'        => $payload['paid_at'] ?? now(),
                'digital_unlocked' => true,
            ]);
        }

        return response()->json(['status' => 'success', 'invoice_no' => $invoiceNo], 200);
    }
}`;

const rawPhpWebhookCode = `<?php
header('Content-Type: application/json');

$webhookSecret     = (string) (getenv('SOCIALAGENT_WEBHOOK_SECRET') ?: '');
$receivedSignature = strtolower(trim((string) ($_SERVER['HTTP_X_SA_SIGNATURE'] ?? '')));
$timestamp         = trim((string) ($_SERVER['HTTP_X_SA_TIMESTAMP'] ?? ''));
$event             = trim((string) ($_SERVER['HTTP_X_SA_EVENT'] ?? ''));
$payload           = json_decode(file_get_contents('php://input'), true);

if (!is_array($payload)) {
    http_response_code(400);
    echo json_encode(['error' => 'Invalid JSON payload.']);
    exit;
}

if ($webhookSecret === '' || $receivedSignature === '' || $timestamp === '') {
    http_response_code(401);
    echo json_encode(['error' => 'Missing webhook secret or x-sa-* headers.']);
    exit;
}

$invoiceNo = (string) ($payload['invoice_no'] ?? '');
$status    = (string) ($payload['status'] ?? '');
$amount    = $payload['amount'] ?? 0;
$ref       = (string) ($payload['ref'] ?? '');

$signingText = "{$invoiceNo}|{$status}|{$amount}|{$ref}|{$timestamp}";
$expectedSignature = hash_hmac('sha256', $signingText, $webhookSecret);

if (!hash_equals(strtolower($expectedSignature), $receivedSignature)) {
    http_response_code(401);
    echo json_encode(['error' => 'Invalid x-sa-signature.']);
    exit;
}

if ($event === 'checkout.test' || !empty($payload['test'])) {
    echo json_encode(['status' => 'ok', 'event' => 'checkout.test']);
    exit;
}

if ($event !== 'checkout.paid' || $status !== 'paid') {
    echo json_encode(['status' => 'ignored']);
    exit;
}

// $pdo must be initialized by your bootstrap
$lookup = $pdo->prepare('SELECT * FROM orders WHERE socialagent_invoice_no = :invoice_no LIMIT 1');
$lookup->execute([':invoice_no' => $invoiceNo]);
$order = $lookup->fetch();
if (!$order) {
    http_response_code(404);
    echo json_encode(['error' => 'Order not found.']);
    exit;
}

// Strictly unlock digital delivery (PDF / Google Drive / Telegram) only when status === 'paid'
if (($order['payment_status'] ?? '') !== 'paid') {
    $save = $pdo->prepare("UPDATE orders SET payment_status = 'paid', order_status = 'completed', amount_paid = :amount, digital_unlocked = 1 WHERE id = :id");
    $save->execute([':amount' => (float) $amount, ':id' => $order['id']]);
}

echo json_encode(['status' => 'success', 'invoice_no' => $invoiceNo]);
?>`;

const nodeJsWebhookCode = `const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const app = express();

app.use(express.json());

const WEBHOOK_SECRET = process.env.SOCIALAGENT_WEBHOOK_SECRET || '';

app.post('/api/socialagent/webhook', async (req, res) => {
  try {
    const receivedSignature = String(req.headers['x-sa-signature'] || '').trim().toLowerCase();
    const timestamp = String(req.headers['x-sa-timestamp'] || '').trim();
    const event = String(req.headers['x-sa-event'] || '').trim();
    const payload = req.body || {};

    if (!WEBHOOK_SECRET || !receivedSignature || !timestamp) {
      return res.status(401).json({ error: 'Missing webhook secret or x-sa-* headers.' });
    }

    const invoiceNo = String(payload.invoice_no || '');
    const status = String(payload.status || '');
    const amount = payload.amount ?? 0;
    const ref = String(payload.ref || '');

    // Exact live signing string (pipe-delimited)
    const signingText = \`\${invoiceNo}|\${status}|\${amount}|\${ref}|\${timestamp}\`;
    const expectedSignature = crypto
      .createHmac('sha256', WEBHOOK_SECRET)
      .update(signingText)
      .digest('hex');

    const a = Buffer.from(expectedSignature, 'hex');
    const b = Buffer.from(receivedSignature, 'hex');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(401).json({ error: 'Invalid x-sa-signature.' });
    }

    if (event === 'checkout.test' || payload.test) {
      return res.status(200).json({ status: 'ok', event: 'checkout.test' });
    }

    if (event !== 'checkout.paid' || status !== 'paid') {
      return res.status(200).json({ status: 'ignored' });
    }

    const orderRes = await db.query(
      'SELECT * FROM orders WHERE socialagent_invoice_no = $1 LIMIT 1',
      [invoiceNo]
    );
    const order = orderRes.rows[0];
    if (!order) return res.status(404).json({ error: 'Order not found.' });

    // Strictly unlock digital delivery (PDF / Google Drive / Telegram) only when status === 'paid'
    if (order.payment_status !== 'paid') {
      await db.query(
        'UPDATE orders SET payment_status = $1, order_status = $2, amount_paid = $3, digital_unlocked = true WHERE id = $4',
        ['paid', 'completed', Number(amount), order.id]
      );
    }

    return res.status(200).json({ status: 'success', invoice_no: invoiceNo });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});`;

const pythonWebhookCode = `import hashlib
import hmac
import json
import os
from django.http import JsonResponse
from django.views.decorators.csrf import csrf_exempt
from orders.models import Order

WEBHOOK_SECRET = os.environ.get("SOCIALAGENT_WEBHOOK_SECRET", "")

@csrf_exempt
def socialagent_webhook_view(request):
    if request.method != "POST":
        return JsonResponse({"error": "Method not allowed. Use POST."}, status=405)

    received_signature = (request.headers.get("x-sa-signature") or "").strip().lower()
    timestamp = (request.headers.get("x-sa-timestamp") or "").strip()
    event = (request.headers.get("x-sa-event") or "").strip()

    if not WEBHOOK_SECRET or not received_signature or not timestamp:
        return JsonResponse({"error": "Missing webhook secret or x-sa-* headers."}, status=401)

    try:
        payload = json.loads(request.body.decode("utf-8"))
    except json.JSONDecodeError:
        return JsonResponse({"error": "Invalid JSON payload."}, status=400)

    invoice_no = str(payload.get("invoice_no") or "")
    status = str(payload.get("status") or "")
    amount = payload.get("amount", 0)
    ref = str(payload.get("ref") or "")

    signing_text = f"{invoice_no}|{status}|{amount}|{ref}|{timestamp}"
    expected_signature = hmac.new(
        WEBHOOK_SECRET.encode("utf-8"),
        signing_text.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()

    if not hmac.compare_digest(expected_signature.lower(), received_signature):
        return JsonResponse({"error": "Invalid x-sa-signature."}, status=401)

    if event == "checkout.test" or payload.get("test"):
        return JsonResponse({"status": "ok", "event": "checkout.test"}, status=200)

    if event != "checkout.paid" or status != "paid":
        return JsonResponse({"status": "ignored"}, status=200)

    order = Order.objects.filter(socialagent_invoice_no=invoice_no).first()
    if not order:
        return JsonResponse({"error": "Order not found."}, status=404)

    # Strictly unlock digital delivery (PDF / Google Drive / Telegram) only when status == "paid"
    if order.payment_status != "paid":
        Order.objects.filter(pk=order.pk).update(
            payment_status="paid",
            order_status="completed",
            amount_paid=amount,
            digital_unlocked=True,
        )

    return JsonResponse({"status": "success", "invoice_no": invoice_no}, status=200)
`;
