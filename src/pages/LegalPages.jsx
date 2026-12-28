import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, FileText, Globe, Mail, ShieldCheck, Trash2 } from 'lucide-react';

const UPDATED_DATE_EN = 'December 27, 2026';
const UPDATED_DATE_BN = '২৭ ডিসেম্বর ২০২৬';
const CONTACT_EMAIL = 'support@socialagent.site';
const SITE_DOMAIN = 'socialagent.site';

const TABS = [
  { key: 'privacy', path: '/privacy', icon: ShieldCheck, label: { en: 'Privacy Policy', bn: 'গোপনীয়তা নীতি' } },
  { key: 'terms', path: '/terms', icon: FileText, label: { en: 'Terms of Service', bn: 'ব্যবহারের শর্তাবলি' } },
  { key: 'data-deletion', path: '/data-deletion', icon: Trash2, label: { en: 'Data Deletion', bn: 'ডেটা মুছে ফেলা' } },
];

function getInitialLang() {
  if (typeof window === 'undefined') return 'en';
  const params = new URLSearchParams(window.location.search);
  return params.get('lang') === 'bn' ? 'bn' : 'en';
}

function PrivacyContentEn() {
  return (
    <div className="space-y-8 text-slate-700 leading-relaxed">
      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">1. Overview &amp; Scope</h2>
        <p>
          This Privacy Policy explains how <strong>Social Agent</strong> (<code>https://{SITE_DOMAIN}</code>) collects,
          uses, stores, and protects information across our entire platform, including social messaging integrations (
          <strong>Facebook Messenger</strong>, <strong>Instagram Direct Messages</strong>,{' '}
          <strong>WhatsApp Business Cloud API (BYOK)</strong>, <strong>TikTok Business</strong>, and{' '}
          <strong>Telegram Bot</strong>), AI customer-reply agents, <strong>Payment Automation</strong> tools, the
          No-Code Website Builder and custom domains, E-commerce tools, EdTech course and live-class features,
          buyer-protection dispute reports, and live audio support calls.
        </p>
        <p>
          We process only the minimum data strictly necessary to operate the features that a business owner or end user
          explicitly enables or interacts with.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">2. Information We Collect</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            <strong>Account &amp; Authentication Data:</strong> Registered email address, password hash (salted), or
            verified Telegram login chat ID, brand name, role/permissions, and connected domain names.
          </li>
          <li>
            <strong>Connected Social Channel Metadata:</strong> Facebook Page ID and name, Instagram Professional
            account ID, WhatsApp Business Account (WABA) and Phone Number IDs (provided by the business under BYOK),
            TikTok Business identifiers, client-provided Telegram Bot identifiers, webhook subscription status, and
            server-side OAuth or API tokens.
          </li>
          <li>
            <strong>Messaging, AI &amp; Catalog Context:</strong> Incoming customer sender IDs, message text, optional
            voice notes submitted for transcription, product/course catalog metadata belonging strictly to that brand,
            and generated order or checkout links.
          </li>
          <li>
            <strong>Payment Automation &amp; Verification Metadata:</strong> Invoice IDs, payment method selections
            (Personal MFS for early-stage entrepreneurs up to the BDT 4,00,000 annual cap, Personal or Business Bangla
            QR, Rizon, RedotPay, or licensed local merchant gateways), transaction IDs submitted for verification,
            annual Personal MFS usage counters, and HMAC-signed SMS forwarding payloads received from the
            merchant&apos;s own Android SMS device.
          </li>
          <li>
            <strong>E-commerce &amp; EdTech Records:</strong> Product listings, stock counts, gadget authenticity
            disclosures, order/invoice status, shipping provider tracking references, course enrollments, student
            progress, live-class attendance, and authorized teacher or staff assignments.
          </li>
          <li>
            <strong>Dispute Reports &amp; Support Calls:</strong> Submitted invoice IDs, issue descriptions, uploaded
            proof attachments (stored in private, access-controlled object storage), and audio-support queue/session
            metadata when a customer initiates a report or verified support call.
          </li>
          <li>
            <strong>Technical &amp; Security Logs:</strong> Request timestamps, rate-limit counters, HMAC/webhook
            signature verification results, and error diagnostics used to stop abuse, spoofing, and unauthorized access.
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">3. How We Use Information</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>To authenticate accounts, enforce role-based access (Super Admin, Sub-Admin, Teacher, Influencer, Client), and secure API sessions.</li>
          <li>To connect and maintain authorized social messaging channels and process incoming/outgoing webhooks.</li>
          <li>To generate catalog-grounded automated replies, transcribe voice notes, and produce signed checkout or payment links.</li>
          <li>To match and verify customer payments, generate invoices, unlock digital or course access, and optionally trigger merchant-configured courier bookings.</li>
          <li>To deliver requested 3-tier service alerts (Telegram alert bot, email, or webhook) such as low stock, device disconnection, or AI credit thresholds.</li>
          <li>To review buyer-protection reports, preserve service validity during paused dispute reviews, and route verified live audio support calls.</li>
          <li>To administer influencer referral coupons, usage limits, and payout message records.</li>
        </ul>
        <p className="font-medium text-slate-900">
          We never sell, rent, or trade Meta, WhatsApp, Instagram, TikTok, Telegram, or end-customer personal data to
          third parties or advertising brokers.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">4. Meta, WhatsApp BYOK, TikTok &amp; Telegram Compliance</h2>
        <p>
          Access to Meta Platform permissions (<code>pages_messaging</code>, <code>pages_manage_metadata</code>,{' '}
          <code>pages_read_engagement</code>, <code>pages_show_list</code>, <code>instagram_basic</code>,{' '}
          <code>instagram_manage_messages</code>, <code>whatsapp_business_messaging</code>,{' '}
          <code>whatsapp_business_management</code>), TikTok Business API data, and client-provided Telegram Bot tokens
          is strictly limited to operating the messaging and order features requested by the connected business.
        </p>
        <p>
          Under our WhatsApp Business Cloud API Bring-Your-Own-Key (BYOK) model, businesses connect credentials from
          their own Meta Business account. Under our Telegram channel model, businesses supply their own{' '}
          <code>@BotFather</code> Bot Token rather than a personal phone/OTP account.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">5. AI Processing &amp; Strict Brand Isolation</h2>
        <p>
          Text replies and voice-note transcriptions are processed via isolated serverless AI queues using only the
          relevant brand&apos;s own product catalog and configuration. Short-lived reply caches are strictly scoped per
          brand and channel, and AI credit usage is tracked per brand. We do <strong>not</strong> use customer messages
          or Meta/TikTok platform data to train public AI models or serve cross-platform advertisements.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">6. Security, Private Storage &amp; Data Retention</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>All traffic is encrypted in transit via HTTPS/TLS, and internal/webhook endpoints require HMAC signatures or verified JWT authentication.</li>
          <li>Channel tokens, API secrets, and payment-matching keys are stored server-side only and are never exposed to end-user browsers.</li>
          <li>Dispute proof files (images/PDFs) are stored in private, non-public object storage accessible strictly to authorized administrators through authenticated routes.</li>
          <li>
            When you click <strong>Disconnect / Remove</strong> for any social channel, Social Agent unsubscribes the
            webhook where supported, deletes the stored channel access token immediately, and stops processing new
            messages for that channel.
          </li>
          <li>
            Records related to invoices, verified disputes, or legal obligations may be retained temporarily only as
            needed for audit, fraud prevention, or legal compliance. To request full deletion, visit our{' '}
            <Link to="/data-deletion" className="font-medium text-emerald-700 underline hover:text-emerald-800">
              User Data Deletion page
            </Link>
            .
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">7. Children&apos;s Privacy, Updates &amp; Contact</h2>
        <p>
          Social Agent is intended for business operators and customers of legal age to make online purchases. We may
          update this Privacy Policy as features evolve; the latest revision date is displayed at the top of this page.
        </p>
        <p>
          For privacy questions, security concerns, or data requests, contact{' '}
          <a href={`mailto:${CONTACT_EMAIL}`} className="font-medium text-emerald-700 underline hover:text-emerald-800">
            {CONTACT_EMAIL}
          </a>
          .
        </p>
      </section>
    </div>
  );
}

function PrivacyContentBn() {
  return (
    <div className="space-y-8 text-slate-700 leading-relaxed">
      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">১. পরিচিতি ও আওতা</h2>
        <p>
          এই গোপনীয়তা নীতিতে ব্যাখ্যা করা হয়েছে কীভাবে <strong>Social Agent</strong> (<code>https://{SITE_DOMAIN}</code>)
          আমাদের সম্পূর্ণ প্ল্যাটফর্মে তথ্য সংগ্রহ, ব্যবহার, সংরক্ষণ ও সুরক্ষিত রাখে—যার মধ্যে রয়েছে সোশ্যাল মেসেজিং (
          <strong>Facebook Messenger</strong>, <strong>Instagram DM</strong>,{' '}
          <strong>WhatsApp Business Cloud API (BYOK)</strong>, <strong>TikTok Business</strong>, ও{' '}
          <strong>Telegram Bot</strong>), AI অটো-রিপ্লাই এজেন্ট, <strong>পেমেন্ট অটোমেশন</strong> টুল, No-Code ওয়েবসাইট
          বিল্ডার ও কাস্টম ডোমেইন, ই-কমার্স, EdTech কোর্স ও লাইভ ক্লাস, ক্রেতা-সুরক্ষা রিপোর্ট সিস্টেম এবং লাইভ অডিও সাপোর্ট কল।
        </p>
        <p>
          আপনি বা আপনার গ্রাহক যে ফিচারটি চালু করেন বা ব্যবহার করেন, শুধুমাত্র সেটি পরিচালনার জন্য প্রয়োজনীয় ন্যূনতম তথ্যই আমরা
          প্রক্রিয়াজাত করি।
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">২. আমরা যে তথ্য সংগ্রহ করি</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            <strong>অ্যাকাউন্ট ও অথেন্টিকেশন তথ্য:</strong> নিবন্ধিত ইমেইল, সল্টেড পাসওয়ার্ড হ্যাশ অথবা ভেরিফায়েড Telegram
            লগইন চ্যাট আইডি, ব্র্যান্ডের নাম, রোল/পারমিশন এবং যুক্ত কাস্টম ডোমেইন।
          </li>
          <li>
            <strong>কানেক্টেড সোশ্যাল চ্যানেল তথ্য:</strong> Facebook Page ID ও নাম, Instagram Professional অ্যাকাউন্ট আইডি,
            WhatsApp Business (BYOK) WABA ও Phone Number ID, TikTok Business আইডি, ক্লায়েন্টের দেওয়া Telegram Bot তথ্য,
            webhook স্ট্যাটাস এবং সার্ভার-সাইড অ্যাক্সেস টোকেন।
          </li>
          <li>
            <strong>মেসেজিং, AI ও ক্যাটালগ তথ্য:</strong> ইনকামিং মেসেজের sender ID, মেসেজ টেক্সট, ভয়েস-টু-টেক্সট ট্রান্সক্রিপশনের
            জন্য পাঠানো অডিও, সংশ্লিষ্ট ব্র্যান্ডের নিজস্ব প্রোডাক্ট/কোর্স ক্যাটালগ ও জেনারেট হওয়া চেকআউট লিংক।
          </li>
          <li>
            <strong>পেমেন্ট অটোমেশন ও ভেরিফিকেশন তথ্য:</strong> ইনভয়েস আইডি, পেমেন্ট মাধ্যম (শুরুর উদ্যোক্তাদের জন্য
            বাৎসরিক সর্বোচ্চ ৳৪,০০,০০০ সীমার Personal MFS, Personal/Business Bangla QR, Rizon, RedotPay অথবা অনুমোদিত
            লোকাল মার্চেন্ট গেটওয়ে), যাচাইয়ের জন্য দেওয়া ট্রানজাকশন আইডি, বাৎসরিক Personal MFS ব্যবহারের হিসাব এবং
            মার্চেন্টের নিজস্ব Android SMS ডিভাইস থেকে আসা HMAC-সাইনড SMS ডেটা।
          </li>
          <li>
            <strong>ই-কমার্স ও EdTech তথ্য:</strong> প্রোডাক্ট লিস্টিং, স্টক, গ্যাজেটের অথেন্টিসিটি তথ্য, অর্ডার/ইনভয়েস অবস্থা,
            কুরিয়ার ট্র্যাকিং কোড, কোর্স এনরোলমেন্ট, শিক্ষার্থীর অগ্রগতি, লাইভ ক্লাস উপস্থিতি এবং অনুমোদিত শিক্ষক/স্টাফ অ্যাক্সেস।
          </li>
          <li>
            <strong>ডিসপিউট রিপোর্ট ও সাপোর্ট কল:</strong> রিপোর্ট করা ইনভয়েস আইডি, সমস্যার বিবরণ, প্রাইভেট স্টোরেজে রাখা
            প্রমাণপত্র/স্ক্রিনশট এবং লাইভ অডিও সাপোর্ট কলের কিউ/সেশন মেটাডেটা।
          </li>
          <li>
            <strong>টেকনিক্যাল ও সিকিউরিটি লগ:</strong> অনুরোধের সময়, রেট-লিমিট কাউন্টার, HMAC/webhook সিগনেচার যাচাইয়ের
            ফলাফল এবং অপব্যবহার বা অননুমোদিত প্রবেশ ঠেকাতে প্রয়োজনীয় ডায়াগনস্টিক লগ।
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">৩. তথ্য কীভাবে ব্যবহার করা হয়</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>অ্যাকাউন্ট লগইন, রোল-ভিত্তিক অ্যাক্সেস (Super Admin, Sub-Admin, Teacher, Influencer, Client) এবং সেশন সুরক্ষায়।</li>
          <li>অনুমোদিত সোশ্যাল মেসেজিং চ্যানেল যুক্ত রাখা ও ইনকামিং/আউটগোয়িং webhook প্রক্রিয়াকরণে।</li>
          <li>ব্র্যান্ডের আসল ক্যাটালগ অনুযায়ী স্বয়ংক্রিয় AI রিপ্লাই, ভয়েস ট্রান্সক্রিপশন এবং সাইনড পেমেন্ট লিংক তৈরিতে।</li>
          <li>পেমেন্ট মিলিয়ে দেখা, ইনভয়েস তৈরি, ডিজিটাল বা কোর্স অ্যাক্সেস চালু করা এবং প্রয়োজনে মার্চেন্টের সেট করা কুরিয়ার বুকিংয়ে।</li>
          <li>অনুরোধকৃত ৩-স্তরের সার্ভিস অ্যালার্ট (Telegram অ্যালার্ট বট, ইমেইল বা webhook) পাঠাতে—যেমন লো-স্টক, ডিভাইস ডিসকানেক্ট বা AI ক্রেডিট সতর্কবার্তা।</li>
          <li>ক্রেতা-সুরক্ষা রিপোর্ট পর্যালোচনা, পজ অবস্থায় মেয়াদ সংরক্ষণ এবং ভেরিফায়েড লাইভ অডিও সাপোর্ট কল পরিচালনায়।</li>
          <li>ইনফ্লুয়েন্সার কুপন, ব্যবহারের সীমা এবং পেআউট মেসেজিং হিস্ট্রি পরিচালনায়।</li>
        </ul>
        <p className="font-medium text-slate-900">
          আমরা কখনোই Meta, WhatsApp, Instagram, TikTok, Telegram বা গ্রাহকের ব্যক্তিগত তথ্য কোনো তৃতীয় পক্ষ বা বিজ্ঞাপন
          সংস্থার কাছে বিক্রি, ভাড়া বা লেনদেন করি না।
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">৪. Meta, WhatsApp BYOK, TikTok ও Telegram নীতিমালা</h2>
        <p>
          Meta প্ল্যাটফর্মের permission সমূহ (<code>pages_messaging</code>, <code>pages_manage_metadata</code>,{' '}
          <code>pages_read_engagement</code>, <code>pages_show_list</code>, <code>instagram_basic</code>,{' '}
          <code>instagram_manage_messages</code>, <code>whatsapp_business_messaging</code>,{' '}
          <code>whatsapp_business_management</code>), TikTok Business API ডেটা এবং ক্লায়েন্টের দেওয়া Telegram Bot Token
          কেবলমাত্র যুক্ত ব্যবসার অনুরোধকৃত মেসেজিং ও অর্ডার ফিচার চালানোর জন্যই ব্যবহৃত হয়।
        </p>
        <p>
          WhatsApp Business BYOK মডেলে প্রতিটি ব্যবসা নিজস্ব Meta Business অ্যাকাউন্টের ক্রেডেনশিয়াল ব্যবহার করে।
          Telegram চ্যানেলে ব্যক্তিগত ফোন নম্বর/OTP-এর বদলে ক্লায়েন্টের নিজস্ব <code>@BotFather</code> Bot Token যুক্ত হয়।
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">৫. AI প্রক্রিয়াকরণ ও ব্র্যান্ডের তথ্য পৃথকীকরণ</h2>
        <p>
          টেক্সট রিপ্লাই ও ভয়েস ট্রান্সক্রিপশন আলাদা serverless AI কিউয়ের মাধ্যমে শুধুমাত্র সংশ্লিষ্ট ব্র্যান্ডের নিজস্ব ক্যাটালগ ও
          কনফিগারেশন ব্যবহার করে তৈরি হয়। অস্থায়ী রিপ্লাই ক্যাশ ও AI ক্রেডিট প্রতিটি ব্র্যান্ডের জন্য আলাদা রাখা হয়। গ্রাহকের
          মেসেজ বা Meta/TikTok প্ল্যাটফর্মের ডেটা কোনো পাবলিক AI মডেল প্রশিক্ষণে বা বিজ্ঞাপনে ব্যবহার করা হয় <strong>না</strong>।
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">৬. নিরাপত্তা, প্রাইভেট স্টোরেজ ও ডেটা সংরক্ষণ</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>সকল ডেটা ট্রাফিক HTTPS/TLS এনক্রিপ্টেড এবং webhook/অভ্যন্তরীণ এন্ডপয়েন্টে HMAC সিগনেচার বা JWT যাচাই বাধ্যতামূলক।</li>
          <li>চ্যানেল টোকেন, API সিক্রেট ও পেমেন্ট-ম্যাচিং কী শুধুমাত্র সার্ভার-সাইডে থাকে; কখনোই ব্রাউজারে প্রকাশ করা হয় না।</li>
          <li>ডিসপিউট রিপোর্টের স্ক্রিনশট/PDF ফাইল প্রাইভেট (non-public) স্টোরেজে রাখা হয় এবং কেবল অনুমোদিত অ্যাডমিনরা অথেন্টিকেটেড রুটে দেখতে পারেন।</li>
          <li>
            ড্যাশবোর্ডে <strong>Disconnect / Remove</strong> করলে সমর্থিত ক্ষেত্রে webhook আনসাবস্ক্রাইব হয়, সংরক্ষিত অ্যাক্সেস টোকেন
            তাৎক্ষণিকভাবে মুছে ফেলা হয় এবং নতুন মেসেজ গ্রহণ বন্ধ হয়।
          </li>
          <li>
            ইনভয়েস, চলমান ডিসপিউট অডিট বা আইনি বাধ্যবাধকতা ছাড়া অন্য সব তথ্য অনুরোধ সাপেক্ষে মুছে ফেলা হয়। বিস্তারিত জানতে{' '}
            <Link to="/data-deletion?lang=bn" className="font-medium text-emerald-700 underline hover:text-emerald-800">
              ডেটা মুছে ফেলার নির্দেশনা
            </Link>{' '}
            দেখুন।
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">৭. নীতিমালা হালনাগাদ ও যোগাযোগ</h2>
        <p>
          প্ল্যাটফর্মের নতুন ফিচার যুক্ত হলে এই নীতিমালা হালনাগাদ হতে পারে; সর্বশেষ পরিবর্তনের তারিখ এই পেজের উপরে দেখানো
          থাকে। গোপনীয়তা বা ডেটা সংক্রান্ত যেকোনো প্রশ্নে যোগাযোগ করুন:{' '}
          <a href={`mailto:${CONTACT_EMAIL}`} className="font-medium text-emerald-700 underline hover:text-emerald-800">
            {CONTACT_EMAIL}
          </a>
          ।
        </p>
      </section>
    </div>
  );
}

function TermsContentEn() {
  return (
    <div className="space-y-8 text-slate-700 leading-relaxed">
      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">1. Acceptance of Terms</h2>
        <p>
          By accessing <strong>Social Agent</strong> (<code>https://{SITE_DOMAIN}</code>) or using any connected module—
          including Messenger, Instagram DM, WhatsApp Business Cloud API (BYOK), TikTok Business, Telegram Bot, AI
          Agent, <strong>Payment Automation</strong>, No-Code Website Builder, E-commerce, EdTech, or Support Services—
          you agree to these Terms of Service and all applicable Meta, TikTok, Telegram, and local commerce regulations.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">2. Account Security &amp; Authorized Ownership</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>You must own or hold valid administrator authorization for every Facebook Page, Instagram account, WABA, TikTok account, Telegram Bot, and custom domain you connect.</li>
          <li>You are responsible for safeguarding your login credentials, API keys, webhook secrets, and paired SMS gateway devices.</li>
          <li>You must obtain any legally required customer consent before sending automated replies, order notifications, or utility templates.</li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">3. E-commerce, Gadget Authenticity &amp; EdTech Rules</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            Merchants listing gadget products must accurately disclose authenticity status (<strong>Original</strong>,{' '}
            <strong>Master Copy</strong>, or <strong>Copy</strong>) before publishing. Misleading product claims are prohibited.
          </li>
          <li>Merchants are solely responsible for product quality, inventory accuracy, courier dispatch, refunds, and fulfilling digital or physical orders.</li>
          <li>EdTech operators are responsible for the legality and copyright ownership of uploaded videos, course materials, and live classes conducted on the platform.</li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">4. Payment Automation, Personal MFS Limit &amp; Subscriptions</h2>
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950 space-y-2">
          <p className="font-semibold">
            Personal MFS Automation Cap: Maximum BDT 4,00,000 per Year (Early-Stage Entrepreneurs Only)
          </p>
          <p>
            Personal MFS payment automation is provided strictly as a starter tool for early-stage entrepreneurs.
            Because personal tax-free income thresholds in Bangladesh typically start around BDT 3,00,000 (subject to
            applicable tax law and individual taxpayer category), Social Agent enforces a strict{' '}
            <strong>BDT 4,00,000 annual limit</strong> on Personal MFS automation.
          </p>
          <p>
            Once the BDT 4,00,000 yearly limit is reached, Personal MFS automation is{' '}
            <strong>automatically and permanently disabled</strong>, and the merchant must switch to a licensed local
            merchant payment gateway. We strongly recommend connecting a local gateway{' '}
            <strong>before</strong> reaching this limit to prevent service interruption. Merchants remain solely
            responsible for their own tax filings and regulatory compliance.
          </p>
        </div>
        <ul className="list-disc space-y-2 pl-5">
          <li>Platform subscriptions operate on a <strong>30-day cycle</strong> per enabled service. Expired services pause automatically until renewed.</li>
          <li>Official WhatsApp Business Cloud API conversation or template charges are billed directly by Meta to the merchant&apos;s own Meta Business Billing account.</li>
          <li>Social Agent is a <strong>payment automation software tool</strong>, not a bank, MFS operator, or licensed payment gateway. Customer payments go directly between the customer and the merchant&apos;s own account or licensed gateway.</li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">5. Buyer Protection, Dispute Reports &amp; Auto-Pause</h2>
        <p>
          To protect customers, verified reports tied to distinct valid invoice IDs are logged with private proof
          attachments for administrator review. If a brand receives <strong>3 distinct valid invoice reports</strong>,
          its payment service may be automatically paused pending review. While paused, the brand&apos;s remaining paid
          subscription validity is preserved; once cleared and unpaused by an administrator, the remaining days resume.
        </p>
        <p>
          Customers with a verified submitted report may access the dedicated live audio support queue when support
          administrators are online.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">6. Influencer Coupons &amp; Payouts</h2>
        <p>
          Discount percentages, commission rates, and coupon usage quotas are controlled by platform administrators.
          Abusive self-referrals, fraudulent orders, or unauthorized code manipulation void commissions. Approved payout
          settlements are recorded manually inside the platform&apos;s payout message history with date, amount, and note.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">7. Prohibited Activities</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>Sending spam, phishing links, deceptive promotions, or illegal/prohibited product offers.</li>
          <li>Fabricating invoices, tampering with payment proofs, or bypassing HMAC/JWT/domain-allowlist security checks.</li>
          <li>Attempting to bypass AI credit limits, coupon quotas, or platform rate limits.</li>
          <li>Using Social Agent for fraudulent transactions or impersonating other businesses or administrators.</li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">8. Third-Party Dependencies, Termination &amp; Liability</h2>
        <p>
          Availability depends on third-party infrastructure including Meta, TikTok, Telegram, Cloudflare, MFS/QR
          networks, and courier APIs. Social Agent is provided &ldquo;as is&rdquo; and is not liable for indirect
          losses resulting from third-party account restrictions, expired tokens, network outages, or merchant fulfillment
          disputes. We may suspend accounts that violate these Terms or threaten platform integrity.
        </p>
        <p>
          Questions regarding these Terms may be sent to{' '}
          <a href={`mailto:${CONTACT_EMAIL}`} className="font-medium text-emerald-700 underline hover:text-emerald-800">
            {CONTACT_EMAIL}
          </a>
          .
        </p>
      </section>
    </div>
  );
}

function TermsContentBn() {
  return (
    <div className="space-y-8 text-slate-700 leading-relaxed">
      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">১. শর্তাবলির সম্মতি</h2>
        <p>
          <strong>Social Agent</strong> (<code>https://{SITE_DOMAIN}</code>) বা এর কোনো মডিউল—Messenger, Instagram DM,
          WhatsApp Business Cloud API (BYOK), TikTok Business, Telegram Bot, AI এজেন্ট, <strong>পেমেন্ট অটোমেশন</strong>,
          No-Code ওয়েবসাইট বিল্ডার, ই-কমার্স, EdTech অথবা সাপোর্ট সেবা—ব্যবহার করলে আপনি এই শর্তাবলি এবং প্রযোজ্য Meta,
          TikTok, Telegram ও স্থানীয় বাণিজ্যিক নিয়মকানুনে সম্মতি প্রদান করছেন।
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">২. অ্যাকাউন্ট নিরাপত্তা ও বৈধ মালিকানা</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>আপনি যে Facebook Page, Instagram অ্যাকাউন্ট, WABA, TikTok অ্যাকাউন্ট, Telegram Bot বা কাস্টম ডোমেইন যুক্ত করবেন, তার বৈধ মালিকানা বা অ্যাডমিন অনুমতি অবশ্যই আপনার থাকতে হবে।</li>
          <li>আপনার লগইন তথ্য, API কী, webhook সিক্রেট এবং যুক্ত SMS গেটওয়ে ডিভাইসের নিরাপত্তা রক্ষার দায়িত্ব সম্পূর্ণ আপনার।</li>
          <li>স্বয়ংক্রিয় রিপ্লাই, অর্ডার আপডেট বা ইউটিলিটি টেমপ্লেট পাঠানোর আগে আইনগতভাবে প্রয়োজনীয় গ্রাহক সম্মতি গ্রহণ করতে হবে।</li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">৩. ই-কমার্স, গ্যাজেট অথেন্টিসিটি ও EdTech নিয়ম</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            গ্যাজেট প্রোডাক্ট প্রকাশ করার সময় সঠিক অথেন্টিসিটি ধরন (<strong>Original</strong>,{' '}
            <strong>Master Copy</strong> অথবা <strong>Copy</strong>) উল্লেখ করা বাধ্যতামূলক। বিভ্রান্তিকর তথ্য দেওয়া নিষিদ্ধ।
          </li>
          <li>পণ্যের মান, স্টকের সঠিকতা, কুরিয়ার ডেলিভারি, রিফান্ড এবং ডিজিটাল বা ফিজিক্যাল অর্ডার সরবরাহের দায়িত্ব সম্পূর্ণ মার্চেন্টের।</li>
          <li>EdTech প্ল্যাটফর্মে আপলোড করা রেকর্ড ভিডিও, কোর্স ম্যাটেরিয়াল ও লাইভ ক্লাসের কপিরাইট ও বৈধতার দায়িত্ব সংশ্লিষ্ট প্রশিক্ষক/অপারেটরের।</li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">৪. পেমেন্ট অটোমেশন, Personal MFS বাৎসরিক সীমা ও সাবস্ক্রিপশন</h2>
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950 space-y-2">
          <p className="font-semibold">
            Personal MFS অটোমেশনের সীমা: বাৎসরিক সর্বোচ্চ ৳৪,০০,০০০ (শুধু শুরুর উদ্যোক্তাদের জন্য)
          </p>
          <p>
            Personal MFS পেমেন্ট অটোমেশন কেবলমাত্র শুরুর উদ্যোক্তাদের প্রাথমিক সহায়তার জন্য দেওয়া হয়। ব্যক্তিগত আয়করের
            করমুক্ত সীমা সাধারণত ৳৩,০০,০০০ থেকে শুরু হওয়ায় (আইন ও করদাতার ধরন অনুযায়ী পরিবর্তনযোগ্য), Social Agent-এ
            Personal MFS অটোমেশনের বাৎসরিক সর্বোচ্চ সীমা <strong>৳৪,০০,০০০ (৪ লক্ষ টাকা)</strong>।
          </p>
          <p>
            এক বছরে ৳৪,০০,০০০ পূর্ণ হলে Personal MFS অটোমেশন <strong>স্বয়ংক্রিয়ভাবে ও স্থায়ীভাবে বন্ধ হয়ে যাবে</strong> এবং
            এরপর বাধ্যতামূলকভাবে অনুমোদিত লোকাল মার্চেন্ট পেমেন্ট গেটওয়ে যুক্ত করতে হবে। সেবা বন্ধ হওয়া এড়াতে এই সীমায়
            পৌঁছানোর <strong>আগেই</strong> লোকাল গেটওয়ে কানেক্ট করার জন্য আমরা জোরালো পরামর্শ দিই। নিজ নিজ আয়কর ও আইনি
            কমপ্লায়েন্সের দায়িত্ব সম্পূর্ণ মার্চেন্টের।
          </p>
        </div>
        <ul className="list-disc space-y-2 pl-5">
          <li>প্ল্যাটফর্মের প্রতিটি চালু সার্ভিস <strong>৩০ দিনের চক্রে</strong> চলে। মেয়াদ শেষ হলে রিনিউ না করা পর্যন্ত সংশ্লিষ্ট সার্ভিস স্বয়ংক্রিয়ভাবে পজ হয়ে যাবে।</li>
          <li>অফিশিয়াল WhatsApp Business Cloud API-এর কনভারসেশন বা টেমপ্লেট ফি Meta সরাসরি মার্চেন্টের নিজের Meta Business Billing অ্যাকাউন্ট থেকে চার্জ করে।</li>
          <li>Social Agent একটি <strong>পেমেন্ট অটোমেশন সফটওয়্যার টুল</strong>—কোনো ব্যাংক, MFS অপারেটর বা লাইসেন্সপ্রাপ্ত পেমেন্ট গেটওয়ে নয়। গ্রাহকের পেমেন্ট সরাসরি গ্রাহক ও মার্চেন্টের নিজস্ব অ্যাকাউন্ট/গেটওয়েতে সম্পন্ন হয়।</li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">৫. ক্রেতা-সুরক্ষা, রিপোর্ট ও অটো-পজ নীতি</h2>
        <p>
          গ্রাহক সুরক্ষার স্বার্থে বৈধ ইনভয়েস আইডি ও প্রাইভেট প্রমাণপত্রসহ জমা দেওয়া রিপোর্ট অ্যাডমিন পর্যালোচনার জন্য সংরক্ষিত
          হয়। কোনো ব্র্যান্ডের বিরুদ্ধে <strong>৩টি ভিন্ন বৈধ ইনভয়েসে রিপোর্ট</strong> এলে পর্যালোচনা শেষ না হওয়া পর্যন্ত ওই
          ব্র্যান্ডের পেমেন্ট সার্ভিস স্বয়ংক্রিয়ভাবে পজ হতে পারে। পজ অবস্থায় ব্র্যান্ডের বাকি পেইড মেয়াদ সংরক্ষিত থাকে; অ্যাডমিন
          পজ সরালে অবশিষ্ট দিনগুলো আবার চালু হয়।
        </p>
        <p>
          ভেরিফায়েড রিপোর্ট থাকা গ্রাহকরা সাপোর্ট অ্যাডমিন অনলাইনে থাকলে আলাদা লাইভ অডিও সাপোর্ট কলে যুক্ত হতে পারবেন।
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">৬. ইনফ্লুয়েন্সার কুপন ও পেআউট</h2>
        <p>
          ডিসকাউন্ট হার, কমিশন শতাংশ ও কুপন ব্যবহারের সীমা প্ল্যাটফর্ম অ্যাডমিন নির্ধারণ করেন। ভুয়া রেফারেল, নিজস্ব অর্ডারে
          অপব্যবহার বা কুপন কারসাজি করলে কমিশন বাতিল হবে। অনুমোদিত পেআউটগুলো তারিখ, পরিমাণ ও নোটসহ প্ল্যাটফর্মের পেআউট
          মেসেজিং হিস্ট্রিতে লিপিবদ্ধ থাকে।
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">৭. নিষিদ্ধ কার্যক্রম</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>স্প্যাম, ফিশিং লিংক, প্রতারণামূলক প্রচারণা বা অবৈধ পণ্য/সেবার অফার পাঠানো।</li>
          <li>ভুয়া ইনভয়েস তৈরি, পেমেন্ট প্রমাণপত্র বিকৃত করা অথবা HMAC/JWT/ডোমেইন-অ্যালাউলিস্ট নিরাপত্তা এড়ানোর চেষ্টা।</li>
          <li>AI ক্রেডিট সীমা, কুপন কোটা বা রেট-লিমিট বাইপাস করার চেষ্টা করা।</li>
          <li>প্রতারণামূলক লেনদেন বা অন্য কোনো ব্যবসা/অ্যাডমিনের ছদ্মবেশ ধারণ করা।</li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">৮. তৃতীয় পক্ষের নির্ভরতা, স্থগিতকরণ ও দায়সীমা</h2>
        <p>
          সেবার নিরবচ্ছিন্নতা Meta, TikTok, Telegram, Cloudflare, MFS/QR নেটওয়ার্ক ও কুরিয়ার API-এর মতো তৃতীয় পক্ষের ওপর
          নির্ভরশীল। তৃতীয় পক্ষের অ্যাকাউন্ট সীমাবদ্ধতা, টোকেনের মেয়াদ শেষ হওয়া, নেটওয়ার্ক বিভ্রাট বা মার্চেন্টের ডেলিভারি বিরোধের
          কারণে সৃষ্ট পরোক্ষ ক্ষতির জন্য Social Agent দায়ী নয়। শর্তাবলি লঙ্ঘন করলে আমরা যেকোনো অ্যাকাউন্ট স্থগিত করতে পারি।
        </p>
        <p>
          এই শর্তাবলি সংক্রান্ত যেকোনো প্রশ্নে ইমেইল করুন:{' '}
          <a href={`mailto:${CONTACT_EMAIL}`} className="font-medium text-emerald-700 underline hover:text-emerald-800">
            {CONTACT_EMAIL}
          </a>
          ।
        </p>
      </section>
    </div>
  );
}

function DataDeletionContentEn() {
  return (
    <div className="space-y-8 text-slate-700 leading-relaxed">
      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">User Data Deletion Instructions</h2>
        <p>
          Social Agent respects your right to disconnect connected accounts and permanently delete data associated with
          your Facebook Messenger, Instagram, WhatsApp Business (BYOK), TikTok Business, Telegram Bot, or Social Agent
          account at any time.
        </p>
      </section>

      <section className="space-y-4">
        <h2 className="text-xl font-semibold text-slate-900">Option 1: Disconnect Inside Social Agent (Instant)</h2>
        <ol className="list-decimal space-y-2 pl-5">
          <li>Sign in to your account at <code>https://{SITE_DOMAIN}/login</code>.</li>
          <li>Open your Brand Dashboard &rarr; <strong>Social Agent / Connected Channels</strong>.</li>
          <li>Click <strong>Disconnect / Remove</strong> next to Messenger, Instagram, WhatsApp, TikTok, or Telegram Bot.</li>
          <li>
            Our server unsubscribes the webhook where supported, immediately deletes your stored access token, and stops
            ingesting new messages for that channel.
          </li>
        </ol>
      </section>

      <section className="space-y-4">
        <h2 className="text-xl font-semibold text-slate-900">Option 2: Revoke Access Directly from Meta</h2>
        <ol className="list-decimal space-y-2 pl-5">
          <li>Open your Facebook Account <strong>Settings &amp; Privacy &rarr; Settings</strong>.</li>
          <li>Go to <strong>Security and Login &rarr; Business Integrations</strong> (or <strong>Apps and Websites</strong>).</li>
          <li>Find <strong>Social Agent</strong> and click <strong>Remove</strong>.</li>
          <li>Confirm removal to revoke Messenger, Instagram, and WhatsApp permissions granted to Social Agent.</li>
        </ol>
      </section>

      <section className="space-y-4">
        <h2 className="text-xl font-semibold text-slate-900">Option 3: Request Full Account &amp; Data Deletion by Email</h2>
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-5 space-y-3">
          <div className="flex items-center gap-2 font-semibold text-emerald-900">
            <Mail className="h-4 w-4 shrink-0" />
            <span>Send a deletion request to {CONTACT_EMAIL}</span>
          </div>
          <p className="text-sm text-emerald-900/90">
            Use the subject line <strong>&ldquo;Data Deletion Request - Social Agent&rdquo;</strong> and include your
            registered email or Telegram login ID plus any connected Page ID, Instagram handle, WhatsApp number, TikTok
            account, or bot username you want deleted.
          </p>
          <ul className="space-y-1.5 text-sm text-emerald-900/90">
            <li className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
              <span>Access tokens and active webhook subscriptions are deleted immediately upon verification.</span>
            </li>
            <li className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
              <span>Remaining account, cache, and integration records are purged within 7 business days (except records legally required or tied to active payment dispute audits).</span>
            </li>
          </ul>
        </div>
      </section>

      <section className="space-y-2 text-sm text-slate-600">
        <p>
          <strong>Note on Telegram Bots &amp; TikTok:</strong> For client-supplied Telegram bots, you may also revoke the
          token anytime inside <code>@BotFather</code>. For TikTok Business, you can disconnect inside the Social Agent
          dashboard or revoke app authorization inside your TikTok account security settings.
        </p>
      </section>
    </div>
  );
}

function DataDeletionContentBn() {
  return (
    <div className="space-y-8 text-slate-700 leading-relaxed">
      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">ব্যবহারকারীর ডেটা মুছে ফেলার নির্দেশনা</h2>
        <p>
          আপনি যেকোনো সময় আপনার Facebook Messenger, Instagram, WhatsApp Business (BYOK), TikTok Business, Telegram Bot
          অথবা সম্পূর্ণ Social Agent অ্যাকাউন্ট সংযোগ বিচ্ছিন্ন করে সংশ্লিষ্ট ডেটা স্থায়ীভাবে মুছে ফেলার অনুরোধ করতে পারেন।
        </p>
      </section>

      <section className="space-y-4">
        <h2 className="text-xl font-semibold text-slate-900">পদ্ধতি ১: Social Agent ড্যাশবোর্ড থেকে ডিসকানেক্ট (তাৎক্ষণিক)</h2>
        <ol className="list-decimal space-y-2 pl-5">
          <li><code>https://{SITE_DOMAIN}/login</code>-এ আপনার অ্যাকাউন্টে লগইন করুন।</li>
          <li>আপনার ব্র্যান্ড ড্যাশবোর্ড &rarr; <strong>Social Agent / Connected Channels</strong>-এ যান।</li>
          <li>Messenger, Instagram, WhatsApp, TikTok অথবা Telegram Bot-এর পাশে <strong>Disconnect / Remove</strong> চাপুন।</li>
          <li>
            সমর্থিত ক্ষেত্রে আমাদের সার্ভার webhook আনসাবস্ক্রাইব করে, সংরক্ষিত অ্যাক্সেস টোকেন সাথে সাথে মুছে ফেলে এবং ওই
            চ্যানেল থেকে নতুন মেসেজ গ্রহণ বন্ধ করে।
          </li>
        </ol>
      </section>

      <section className="space-y-4">
        <h2 className="text-xl font-semibold text-slate-900">পদ্ধতি ২: সরাসরি Meta থেকে অনুমতি বাতিল করুন</h2>
        <ol className="list-decimal space-y-2 pl-5">
          <li>আপনার Facebook অ্যাকাউন্টের <strong>Settings &amp; Privacy &rarr; Settings</strong> খুলুন।</li>
          <li><strong>Security and Login &rarr; Business Integrations</strong> (অথবা <strong>Apps and Websites</strong>)-এ যান।</li>
          <li><strong>Social Agent</strong> খুঁজে <strong>Remove</strong> বাটনে ক্লিক করুন।</li>
          <li>নিশ্চিত করলে Messenger, Instagram ও WhatsApp-এ দেওয়া সকল অনুমতি বাতিল হয়ে যাবে।</li>
        </ol>
      </section>

      <section className="space-y-4">
        <h2 className="text-xl font-semibold text-slate-900">পদ্ধতি ৩: ইমেইলের মাধ্যমে সম্পূর্ণ অ্যাকাউন্ট ও ডেটা মুছে ফেলা</h2>
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-5 space-y-3">
          <div className="flex items-center gap-2 font-semibold text-emerald-900">
            <Mail className="h-4 w-4 shrink-0" />
            <span>{CONTACT_EMAIL} ঠিকানায় অনুরোধ পাঠান</span>
          </div>
          <p className="text-sm text-emerald-900/90">
            ইমেইলের Subject লিখুন <strong>&ldquo;Data Deletion Request - Social Agent&rdquo;</strong> এবং সাথে আপনার নিবন্ধিত
            ইমেইল বা Telegram লগইন আইডি এবং যে Page ID, Instagram হ্যান্ডেল, WhatsApp নম্বর, TikTok অ্যাকাউন্ট বা বট
            ইউজারনেম মুছতে চান তা উল্লেখ করুন।
          </p>
          <ul className="space-y-1.5 text-sm text-emerald-900/90">
            <li className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
              <span>যাচাইয়ের সাথে সাথে অ্যাক্সেস টোকেন ও সক্রিয় webhook সংযোগ মুছে ফেলা হয়।</span>
            </li>
            <li className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
              <span>বাকি অ্যাকাউন্ট, ক্যাশ ও ইন্টিগ্রেশন রেকর্ড সর্বোচ্চ ৭ কর্মদিবসের মধ্যে স্থায়ীভাবে মুছে ফেলা হয় (আইনি প্রয়োজন বা চলমান পেমেন্ট ডিসপিউট অডিটের রেকর্ড ব্যতীত)।</span>
            </li>
          </ul>
        </div>
      </section>

      <section className="space-y-2 text-sm text-slate-600">
        <p>
          <strong>Telegram Bot ও TikTok নোট:</strong> ক্লায়েন্টের নিজস্ব Telegram বটের টোকেন যেকোনো সময় <code>@BotFather</code>{' '}
          থেকেও বাতিল করা যাবে। TikTok Business সংযোগ ড্যাশবোর্ড থেকে অথবা আপনার TikTok অ্যাকাউন্টের সিকিউরিটি সেটিংস থেকে
          বন্ধ করতে পারবেন।
        </p>
      </section>
    </div>
  );
}

const PAGE_META = {
  privacy: {
    icon: ShieldCheck,
    en: {
      title: 'Privacy Policy',
      seoTitle: 'Privacy Policy – Social Agent Payment Automation & AI',
      seoDescription:
        'Learn how Social Agent protects data across Messenger, Instagram, WhatsApp BYOK, TikTok, AI agents, payment automation, e-commerce, and EdTech.',
      subtitle: `How ${SITE_DOMAIN} handles social messaging, AI agents, payment automation, courses, disputes, and customer data.`,
    },
    bn: {
      title: 'গোপনীয়তা নীতি',
      seoTitle: 'গোপনীয়তা নীতি – Social Agent পেমেন্ট অটোমেশন ও AI',
      seoDescription:
        'Social Agent কীভাবে Messenger, Instagram, WhatsApp BYOK, TikTok, AI এজেন্ট, পেমেন্ট অটোমেশন, ই-কমার্স ও EdTech ডেটা সুরক্ষিত রাখে জানুন।',
      subtitle: `${SITE_DOMAIN} কীভাবে সোশ্যাল মেসেজিং, AI এজেন্ট, পেমেন্ট অটোমেশন, কোর্স, ডিসপিউট ও গ্রাহকের তথ্য সুরক্ষিত রাখে।`,
    },
  },
  terms: {
    icon: FileText,
    en: {
      title: 'Terms of Service',
      seoTitle: 'Terms of Service – Social Agent & Personal MFS Limit',
      seoDescription:
        'Read Social Agent terms covering payment automation, the BDT 4 lakh yearly Personal MFS cap, buyer protection, AI usage, e-commerce, and EdTech rules.',
      subtitle: `Platform rules, payment automation limits, billing, buyer protection, and responsibilities for ${SITE_DOMAIN}.`,
    },
    bn: {
      title: 'ব্যবহারের শর্তাবলি',
      seoTitle: 'ব্যবহারের শর্তাবলি – Social Agent ও Personal MFS সীমা',
      seoDescription:
        'Social Agent-এর পেমেন্ট অটোমেশন, বাৎসরিক ৳৪ লক্ষ Personal MFS সীমা, ক্রেতা-সুরক্ষা, AI, ই-কমার্স ও EdTech ব্যবহারের নিয়মাবলি জানুন।',
      subtitle: `${SITE_DOMAIN} ব্যবহারের নিয়ম, পেমেন্ট অটোমেশন সীমা, বিলিং, ক্রেতা-সুরক্ষা ও মার্চেন্টের দায়িত্বসমূহ।`,
    },
  },
  'data-deletion': {
    icon: Trash2,
    en: {
      title: 'User Data Deletion',
      seoTitle: 'User Data Deletion – Social Agent Channel Removal',
      seoDescription:
        'Follow step-by-step instructions to disconnect Facebook, Instagram, WhatsApp BYOK, TikTok, or Telegram Bot and delete your Social Agent data.',
      subtitle: 'Disconnect Facebook, Instagram, WhatsApp, TikTok, or Telegram Bot and request permanent data removal.',
    },
    bn: {
      title: 'ডেটা মুছে ফেলা',
      seoTitle: 'ডেটা মুছে ফেলা – Social Agent চ্যানেল ডিসকানেক্ট',
      seoDescription:
        'Facebook, Instagram, WhatsApp BYOK, TikTok বা Telegram Bot ডিসকানেক্ট করে আপনার Social Agent ডেটা স্থায়ীভাবে মুছে ফেলার নির্দেশনা দেখুন।',
      subtitle: 'Facebook, Instagram, WhatsApp, TikTok বা Telegram Bot ডিসকানেক্ট করে স্থায়ীভাবে ডেটা মুছে ফেলার উপায়।',
    },
  },
};

function upsertMetaTag(attrName, attrValue, content) {
  let el = document.head.querySelector(`meta[${attrName}="${attrValue}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attrName, attrValue);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function upsertCanonical(href) {
  let el = document.head.querySelector('link[rel="canonical"]');
  if (!el) {
    el = document.createElement('link');
    el.setAttribute('rel', 'canonical');
    document.head.appendChild(el);
  }
  el.setAttribute('href', href);
}

export default function LegalPages({ page = 'privacy' }) {
  const [lang, setLang] = useState(getInitialLang);
  const activeKey = PAGE_META[page] ? page : 'privacy';
  const meta = PAGE_META[activeKey][lang];
  const PageIcon = PAGE_META[activeKey].icon;
  const langQuery = lang === 'bn' ? '?lang=bn' : '';

  useEffect(() => {
    const canonicalUrl = `${window.location.origin}${window.location.pathname}`;
    document.title = meta.seoTitle;
    document.documentElement.lang = lang === 'bn' ? 'bn' : 'en';

    upsertCanonical(canonicalUrl);
    upsertMetaTag('name', 'description', meta.seoDescription);
    upsertMetaTag('name', 'robots', 'index, follow');
    upsertMetaTag('property', 'og:type', 'website');
    upsertMetaTag('property', 'og:site_name', 'Social Agent');
    upsertMetaTag('property', 'og:title', meta.seoTitle);
    upsertMetaTag('property', 'og:description', meta.seoDescription);
    upsertMetaTag('property', 'og:url', canonicalUrl);
    upsertMetaTag('name', 'twitter:card', 'summary_large_image');
    upsertMetaTag('name', 'twitter:title', meta.seoTitle);
    upsertMetaTag('name', 'twitter:description', meta.seoDescription);

    const scriptId = 'social-agent-legal-jsonld';
    let scriptEl = document.getElementById(scriptId);
    if (!scriptEl) {
      scriptEl = document.createElement('script');
      scriptEl.id = scriptId;
      scriptEl.type = 'application/ld+json';
      document.head.appendChild(scriptEl);
    }
    scriptEl.textContent = JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: meta.seoTitle,
      description: meta.seoDescription,
      url: canonicalUrl,
      inLanguage: lang === 'bn' ? 'bn-BD' : 'en',
      isPartOf: {
        '@type': 'WebSite',
        name: 'Social Agent',
        url: `https://${SITE_DOMAIN}`,
      },
      publisher: {
        '@type': 'Organization',
        name: 'Social Agent',
        url: `https://${SITE_DOMAIN}`,
        email: CONTACT_EMAIL,
        logo: `https://${SITE_DOMAIN}/assets/social-agent-meta-icon.png`,
      },
    });

    return () => {
      const existing = document.getElementById(scriptId);
      if (existing) existing.remove();
    };
  }, [activeKey, lang, meta.seoDescription, meta.seoTitle]);

  const renderBody = () => {
    if (activeKey === 'terms') {
      return lang === 'bn' ? <TermsContentBn /> : <TermsContentEn />;
    }
    if (activeKey === 'data-deletion') {
      return lang === 'bn' ? <DataDeletionContentBn /> : <DataDeletionContentEn />;
    }
    return lang === 'bn' ? <PrivacyContentBn /> : <PrivacyContentEn />;
  };

  return (
    <div className="min-h-screen bg-[#f5f7fb] text-slate-900 flex flex-col">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 px-5 py-4">
          <Link to="/login" className="flex items-center gap-2.5 text-slate-900 hover:opacity-85">
            <img
              src="/assets/social-agent-meta-icon.png"
              alt="Social Agent Logo"
              className="h-9 w-9 rounded-full object-contain"
            />
            <span className="text-base font-bold tracking-tight">Social Agent</span>
          </Link>

          <div className="flex flex-wrap items-center gap-2">
            <nav className="flex flex-wrap items-center gap-1" aria-label="Legal navigation">
              {TABS.map(({ key, label, path }) => (
                <Link
                  key={key}
                  to={`${path}${langQuery}`}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    activeKey === key
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  {label[lang]}
                </Link>
              ))}
            </nav>

            <div
              className="inline-flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5"
              role="group"
              aria-label="Language switch"
            >
              <Globe className="ml-1.5 mr-1 h-3.5 w-3.5 text-slate-500" />
              <button
                type="button"
                onClick={() => setLang('en')}
                className={`rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                  lang === 'en' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                English
              </button>
              <button
                type="button"
                onClick={() => setLang('bn')}
                className={`rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                  lang === 'bn' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                বাংলা
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-4xl flex-1 px-5 py-10">
        <div className="mb-6">
          <Link
            to="/login"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>{lang === 'bn' ? 'Social Agent-এ ফিরে যান' : 'Back to Social Agent'}</span>
          </Link>
        </div>

        <article className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-10">
          <div className="mb-8 border-b border-slate-200 pb-6">
            <div className="mb-3 inline-flex items-center gap-2 rounded-lg bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">
              <PageIcon className="h-3.5 w-3.5" />
              <span>{SITE_DOMAIN}</span>
            </div>
            <h1 className="text-3xl font-bold tracking-tight text-slate-900">{meta.title}</h1>
            <p className="mt-2 text-sm text-slate-600">{meta.subtitle}</p>
            <p className="mt-3 text-xs font-medium text-slate-500">
              {lang === 'bn' ? `সর্বশেষ হালনাগাদ: ${UPDATED_DATE_BN}` : `Last updated: ${UPDATED_DATE_EN}`}
            </p>
          </div>

          {renderBody()}
        </article>
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 px-5 py-5 text-xs text-slate-500">
          <span>&copy; {new Date().getFullYear()} Social Agent ({SITE_DOMAIN})</span>
          <div className="flex flex-wrap items-center gap-4">
            <Link to={`/privacy${langQuery}`} className="hover:text-slate-900">
              {lang === 'bn' ? 'গোপনীয়তা নীতি' : 'Privacy Policy'}
            </Link>
            <Link to={`/terms${langQuery}`} className="hover:text-slate-900">
              {lang === 'bn' ? 'ব্যবহারের শর্তাবলি' : 'Terms of Service'}
            </Link>
            <Link to={`/data-deletion${langQuery}`} className="hover:text-slate-900">
              {lang === 'bn' ? 'ডেটা মুছে ফেলা' : 'Data Deletion'}
            </Link>
            <a
              href="/assets/social-agent-meta-icon.png"
              download="social-agent-meta-icon.png"
              className="font-medium text-emerald-700 hover:text-emerald-800"
            >
              Download Logo (PNG)
            </a>
            <a href={`mailto:${CONTACT_EMAIL}`} className="hover:text-slate-900">
              {CONTACT_EMAIL}
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
