import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, FileText, Globe, Mail, ShieldCheck, Trash2 } from 'lucide-react';

const UPDATED_DATE_EN = 'January 1, 2027';
const UPDATED_DATE_BN = '১ জানুয়ারি ২০২৭';
const CONTACT_EMAIL = 'support@socialagent.site';
const SITE_DOMAIN = 'socialagent.site';

const TABS = [
  { key: 'privacy', path: '/privacy', icon: ShieldCheck, label: { en: 'Privacy Policy', bn: 'গোপনীয়তা নীতি' } },
  { key: 'terms', path: '/terms', icon: FileText, label: { en: 'Terms of Service', bn: 'ব্যবহারের শর্তাবলি' } },
  {
    key: 'data-deletion',
    path: '/data-deletion',
    icon: Trash2,
    label: { en: 'Refund & Data Deletion', bn: 'রিফান্ড ও ডেটা মুছে ফেলা' },
  },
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
          uses, stores, and protects information for business clients and their customers across our live platform
          modules:
        </p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <strong>Payment Hub:</strong> Personal MFS verification (with platform-admin-set daily/monthly limits per
            method), Business Bangla QR, local and international merchant gateways, Invoices, Analytics, Full COD orders,
            and live Bangladesh courier integrations (<strong>Steadfast</strong>, <strong>Pathao</strong>, and{' '}
            <strong>RedX</strong>).
          </li>
          <li>
            <strong>My Site:</strong> No-Code Storefront, Custom Domain routing, Server-Side Tracking, and Web &amp;
            Social AI Agents.
          </li>
          <li>
            <strong>Notifications:</strong> Order, courier-booking, and MFS limit alerts over Email, Telegram, and an
            optional merchant-connected WhatsApp session.
          </li>
          <li>
            <strong>EdTech &amp; Digital Delivery:</strong> Digital product access, recorded video courses, live classes,
            and enrollment management.
          </li>
        </ul>
        <p>
          We process only the minimum data strictly necessary to operate the features that a merchant or end user
          explicitly enables or interacts with.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">2. Information We Collect</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            <strong>Account &amp; Brand Authentication:</strong> Registered email address, salted password hash, or
            verified Telegram login chat ID, brand name, role/permissions, and connected custom domain names.
          </li>
          <li>
            <strong>My Site &amp; Server-Side Tracking Data:</strong> Storefront configuration, custom domain settings,
            event deduplication identifiers, and server-side tracking parameters configured by the merchant to measure
            site and order conversions.
          </li>
          <li>
            <strong>Payment Hub &amp; Verification Records:</strong> Invoice IDs, selected payment method, transaction
            IDs submitted for verification, method-scoped Personal MFS usage counters (daily/monthly and annual), Business
            Bangla QR settings, and HMAC-signed SMS payloads forwarded from the merchant&apos;s own Android SMS device.
          </li>
          <li>
            <strong>Orders, Invoices, Full COD &amp; Courier Data:</strong> Customer name, delivery phone number,
            optional customer email, optional customer Telegram chat ID (stored separately from merchant alert chat IDs),
            shipping address, order items, COD amounts, invoice analytics, and booking references for live BD couriers (
            <strong>Steadfast</strong>, <strong>Pathao</strong>, and <strong>RedX</strong>).
          </li>
          <li>
            <strong>Messaging, AI Agents &amp; Connected Sessions:</strong> Incoming customer sender IDs, message text,
            optional voice notes submitted for transcription, product/course catalog context scoped strictly to the
            brand, AI credit usage counters, client-supplied bot tokens (such as a merchant&apos;s own{' '}
            <code>@BotFather</code> Telegram Bot Token), and session state for an optional merchant-connected WhatsApp
            session.
          </li>
          <li>
            <strong>EdTech &amp; Digital Delivery Records:</strong> Course listings, digital access links, student
            enrollments, watch-minute and live-class usage metrics, and authorized teacher or staff assignments.
          </li>
          <li>
            <strong>Buyer-Protection Reports &amp; Support Calls:</strong> Submitted invoice IDs, issue descriptions,
            private proof attachments, and live audio support queue metadata when a customer files a verified report.
          </li>
          <li>
            <strong>Technical &amp; Security Logs:</strong> Request timestamps, rate-limit counters, HMAC/JWT
            verification results, and diagnostic records used to prevent abuse, spoofing, and unauthorized access.
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">3. How We Use Information</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>To authenticate accounts, enforce brand isolation and role-based permissions, and protect API sessions.</li>
          <li>To host No-Code Storefronts, route custom domains, and run merchant-configured Server-Side Tracking.</li>
          <li>To power Web &amp; Social AI Agents using only the relevant brand&apos;s own catalog and AI credit balance.</li>
          <li>To verify payments, manage Invoices, Full COD orders, Analytics, and Personal MFS method limits.</li>
          <li>
            To submit merchant-configured courier bookings to supported Bangladesh couriers (<strong>Steadfast</strong>,{' '}
            <strong>Pathao</strong>, and <strong>RedX</strong>) and display booking/tracking references.
          </li>
          <li>
            To send requested notifications and alerts through Email, Telegram, and/or the merchant&apos;s optional
            connected WhatsApp session according to the merchant&apos;s configured channel priority.
          </li>
          <li>To deliver digital products, course access links, recorded video playback, and live classes.</li>
          <li>To review buyer-protection reports and route verified live audio support requests.</li>
        </ul>
        <p className="font-medium text-slate-900">
          We never sell, rent, or trade merchant, storefront, messaging, or customer personal data to third parties or
          advertising brokers.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">4. Optional Connected WhatsApp Session &amp; Self-Supplied Connections</h2>
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-800 space-y-2">
          <p className="font-semibold text-slate-900">
            Important WhatsApp Notice (Merchant&apos;s Own Session — Not Cloud API BYOK)
          </p>
          <p>
            WhatsApp messaging on Social Agent is <strong>optional and user-initiated</strong>. It operates exclusively
            through the merchant&apos;s <strong>own connected WhatsApp session</strong> paired from their dashboard—it
            does <strong>not</strong> use Meta WhatsApp Business Cloud API (BYOK) credentials or external Cloud API
            billing.
          </p>
          <p>
            Each brand controls <strong>two independent ON/OFF toggles</strong> for the shared session: (a){' '}
            <strong>Social Agent auto-reply</strong> and (b) <strong>Order &amp; courier notifications</strong>.
            Merchants also choose their own customer notification routing priority (<strong>WhatsApp</strong>,{' '}
            <strong>Email</strong>, or <strong>Telegram</strong> first, or send to all enabled channels).
          </p>
        </div>
        <p>
          Merchants may also connect their own <code>@BotFather</code> Telegram Bot Token, local/international payment
          gateway keys, Android SMS forwarding device, and courier API keys (Steadfast, Pathao, or RedX). Any
          self-supplied key or connected session can be disconnected or rotated at any time from the dashboard.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">5. AI Processing &amp; Strict Brand Isolation</h2>
        <p>
          Web and Social AI Agent replies and voice-note transcriptions are processed via isolated queues using only the
          active brand&apos;s own product or course catalog and settings. Short-lived reply caches and AI credit balances
          are strictly separated per brand. We do <strong>not</strong> use merchant or customer conversations to train
          public AI models.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">6. Security, Private Storage &amp; Data Retention</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>All traffic is encrypted via HTTPS/TLS, and internal webhooks/device relays enforce HMAC signatures or verified JWT authentication.</li>
          <li>API secrets, bot tokens, courier credentials, and payment-matching keys are stored server-side only and are never exposed to customer browsers.</li>
          <li>Buyer-protection proof attachments are stored in private, access-controlled object storage accessible strictly to authorized administrators.</li>
          <li>
            Disconnecting a WhatsApp session, bot token, SMS device, or API key in the dashboard immediately clears the
            stored session/credential and halts new outbound or automated processing for that connection.
          </li>
          <li>
            <strong>Brand &amp; No-Code Website Retention:</strong> To protect order history, invoice integrity, and
            student course access, Brands and No-Code websites cannot be self-deleted once created. Merchants may update
            brand/site details or disconnect a custom domain anytime from the dashboard.
          </li>
          <li>
            Order, invoice, and active dispute records are retained where necessary for audit, fraud prevention, or
            legal/tax compliance. To request manual account or personal data deletion, see our{' '}
            <Link to="/data-deletion" className="font-medium text-emerald-700 underline hover:text-emerald-800">
              Refund &amp; Data Deletion page
            </Link>
            .
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">7. Children&apos;s Privacy, Updates &amp; Contact</h2>
        <p>
          Social Agent is intended for business operators and customers of legal age to make online purchases. We may
          update this Privacy Policy as platform features evolve; the latest revision date is displayed at the top of
          this page.
        </p>
        <p>
          For privacy questions or data requests, email{' '}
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
          আমাদের লাইভ প্ল্যাটফর্ম মডিউলগুলোতে ব্যবসায়িক ক্লায়েন্ট ও তাঁদের গ্রাহকদের তথ্য সংগ্রহ, ব্যবহার, সংরক্ষণ ও সুরক্ষিত
          রাখে:
        </p>
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <strong>Payment Hub:</strong> Personal MFS ভেরিফিকেশন (প্রতিটি মেথডে প্ল্যাটফর্ম অ্যাডমিন নির্ধারিত দৈনিক ও
            মাসিক সীমাসহ), Business Bangla QR, লোকাল ও আন্তর্জাতিক গেটওয়ে, ইনভয়েস, অ্যানালিটিক্স, Full COD অর্ডার এবং
            বাংলাদেশের লাইভ কুরিয়ার ইন্টিগ্রেশন (<strong>Steadfast</strong>, <strong>Pathao</strong> ও{' '}
            <strong>RedX</strong>)।
          </li>
          <li>
            <strong>My Site:</strong> No-Code স্টোরফ্রন্ট, কাস্টম ডোমেইন রাউটিং, সার্ভার-সাইড ট্র্যাকিং এবং ওয়েব ও সোশ্যাল
            AI এজেন্ট।
          </li>
          <li>
            <strong>Notifications:</strong> ইমেইল, Telegram এবং ঐচ্ছিক কানেক্টেড WhatsApp সেশনের মাধ্যমে অর্ডার, কুরিয়ার
            বুকিং ও MFS লিমিট অ্যালার্ট।
          </li>
          <li>
            <strong>EdTech ও ডিজিটাল ডেলিভারি:</strong> ডিজিটাল পণ্য অ্যাক্সেস, রেকর্ডেড ভিডিও কোর্স, লাইভ ক্লাস এবং
            শিক্ষার্থী এনরোলমেন্ট পরিচালনা।
          </li>
        </ul>
        <p>
          মার্চেন্ট বা গ্রাহক যে ফিচারটি চালু করেন বা ব্যবহার করেন, কেবল সেটি পরিচালনার জন্য প্রয়োজনীয় ন্যূনতম তথ্যই আমরা
          প্রক্রিয়াজাত করি।
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">২. আমরা যে তথ্য সংগ্রহ করি</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            <strong>অ্যাকাউন্ট ও ব্র্যান্ড অথেন্টিকেশন:</strong> নিবন্ধিত ইমেইল, সল্টেড পাসওয়ার্ড হ্যাশ অথবা ভেরিফায়েড
            Telegram লগইন চ্যাট আইডি, ব্র্যান্ডের নাম, রোল/পারমিশন এবং যুক্ত কাস্টম ডোমেইন।
          </li>
          <li>
            <strong>My Site ও সার্ভার-সাইড ট্র্যাকিং তথ্য:</strong> স্টোরফ্রন্ট কনফিগারেশন, কাস্টম ডোমেইন সেটিংস, ইভেন্ট
            ডিডুপ্লিকেশন আইডি এবং কনভার্সন পরিমাপের জন্য মার্চেন্টের সেট করা সার্ভার-সাইড ট্র্যাকিং প্যারামিটার।
          </li>
          <li>
            <strong>Payment Hub ও ভেরিফিকেশন তথ্য:</strong> ইনভয়েস আইডি, নির্বাচিত পেমেন্ট মেথড, যাচাইয়ের জন্য দেওয়া
            ট্রানজাকশন আইডি, মেথডভিত্তিক Personal MFS ব্যবহারের হিসাব (দৈনিক/মাসিক ও বাৎসরিক), Business Bangla QR
            সেটিংস এবং মার্চেন্টের নিজস্ব Android SMS ডিভাইস থেকে পাঠানো HMAC-সাইনড SMS ডেটা।
          </li>
          <li>
            <strong>অর্ডার, ইনভয়েস, Full COD ও কুরিয়ার তথ্য:</strong> গ্রাহকের নাম, ডেলিভারি মোবাইল নম্বর, ঐচ্ছিক ইমেইল,
            ঐচ্ছিক গ্রাহক Telegram চ্যাট আইডি (মার্চেন্টের অ্যালার্ট চ্যাট আইডি থেকে আলাদাভাবে সংরক্ষিত), ঠিকানা, অর্ডারের
            পণ্য, COD পরিমাণ, ইনভয়েস অ্যানালিটিক্স এবং লাইভ BD কুরিয়ারের (<strong>Steadfast</strong>,{' '}
            <strong>Pathao</strong> ও <strong>RedX</strong>) বুকিং রেফারেন্স।
          </li>
          <li>
            <strong>মেসেজিং, AI এজেন্ট ও কানেক্টেড সেশন:</strong> ইনকামিং মেসেজের sender ID, মেসেজ টেক্সট, ভয়েস
            ট্রান্সক্রিপশনের জন্য পাঠানো অডিও, সংশ্লিষ্ট ব্র্যান্ডের নিজস্ব প্রোডাক্ট/কোর্স ক্যাটালগ, AI ক্রেডিট হিসাব,
            ক্লায়েন্টের নিজস্ব বট টোকেন (যেমন <code>@BotFather</code> Telegram Bot Token) এবং ঐচ্ছিক কানেক্টেড WhatsApp
            সেশনের স্ট্যাটাস তথ্য।
          </li>
          <li>
            <strong>EdTech ও ডিজিটাল ডেলিভারি তথ্য:</strong> কোর্স তালিকা, ডিজিটাল অ্যাক্সেস লিংক, শিক্ষার্থী এনরোলমেন্ট,
            ওয়াচ মিনিট ও লাইভ ক্লাস ব্যবহারের হিসাব এবং অনুমোদিত শিক্ষক বা স্টাফ অ্যাক্সেস।
          </li>
          <li>
            <strong>ক্রেতা-সুরক্ষা রিপোর্ট ও সাপোর্ট কল:</strong> রিপোর্ট করা ইনভয়েস আইডি, সমস্যার বিবরণ, প্রাইভেট স্টোরেজে
            রাখা প্রমাণপত্র এবং ভেরিফায়েড লাইভ অডিও সাপোর্ট কলের কিউ মেটাডেটা।
          </li>
          <li>
            <strong>টেকনিক্যাল ও সিকিউরিটি লগ:</strong> অনুরোধের সময়, রেট-লিমিট কাউন্টার, HMAC/JWT যাচাইয়ের ফলাফল এবং
            অপব্যবহার বা অননুমোদিত প্রবেশ প্রতিরোধে প্রয়োজনীয় লগ।
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">৩. তথ্য কীভাবে ব্যবহার করা হয়</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>অ্যাকাউন্ট লগইন, ব্র্যান্ডভিত্তিক তথ্য পৃথকীকরণ, রোল-ভিত্তিক অ্যাক্সেস এবং API সেশন সুরক্ষায়।</li>
          <li>No-Code স্টোরফ্রন্ট হোস্টিং, কাস্টম ডোমেইন রাউটিং এবং সার্ভার-সাইড ট্র্যাকিং পরিচালনায়।</li>
          <li>শুধু সংশ্লিষ্ট ব্র্যান্ডের নিজস্ব ক্যাটালগ ও AI ক্রেডিট ব্যবহার করে ওয়েব ও সোশ্যাল AI এজেন্ট চালাতে।</li>
          <li>পেমেন্ট যাচাই, ইনভয়েস, Full COD অর্ডার, অ্যানালিটিক্স এবং মেথডভিত্তিক Personal MFS লিমিট নিয়ন্ত্রণে।</li>
          <li>
            মার্চেন্টের সেট করা অনুমোদিত বাংলাদেশের কুরিয়ারে (<strong>Steadfast</strong>, <strong>Pathao</strong> ও{' '}
            <strong>RedX</strong>) বুকিং পাঠাতে ও ট্র্যাকিং রেফারেন্স দেখাতে।
          </li>
          <li>
            মার্চেন্টের নির্বাচিত প্রায়োরিটি অনুযায়ী ইমেইল, Telegram এবং/অথবা ঐচ্ছিক কানেক্টেড WhatsApp সেশনের মাধ্যমে
            নোটিফিকেশন ও অ্যালার্ট পাঠাতে।
          </li>
          <li>ডিজিটাল পণ্য, কোর্স অ্যাক্সেস লিংক, রেকর্ডেড ভিডিও ও লাইভ ক্লাস সরবরাহে।</li>
          <li>ক্রেতা-সুরক্ষা রিপোর্ট পর্যালোচনা এবং ভেরিফায়েড লাইভ অডিও সাপোর্ট কল রাউটিংয়ে।</li>
        </ul>
        <p className="font-medium text-slate-900">
          আমরা কখনোই মার্চেন্ট, স্টোরফ্রন্ট, মেসেজিং বা গ্রাহকের ব্যক্তিগত তথ্য কোনো তৃতীয় পক্ষ বা বিজ্ঞাপন সংস্থার কাছে
          বিক্রি, ভাড়া বা লেনদেন করি না।
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">৪. ঐচ্ছিক কানেক্টেড WhatsApp সেশন ও নিজস্ব সংযোগ</h2>
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-800 space-y-2">
          <p className="font-semibold text-slate-900">
            WhatsApp সংক্রান্ত গুরুত্বপূর্ণ তথ্য (মার্চেন্টের নিজস্ব সেশন — Cloud API BYOK নয়)
          </p>
          <p>
            Social Agent-এ WhatsApp মেসেজিং সম্পূর্ণ <strong>ঐচ্ছিক এবং ব্যবহারকারীর নিজ উদ্যোগে চালুযোগ্য</strong>। এটি
            মার্চেন্টের ড্যাশবোর্ড থেকে যুক্ত করা <strong>নিজস্ব কানেক্টেড WhatsApp সেশনের</strong> মাধ্যমে চলে—এখানে Meta
            WhatsApp Business Cloud API (BYOK) বা আলাদা Cloud API বিলিং ব্যবহৃত হয় <strong>না</strong>।
          </p>
          <p>
            একই WhatsApp সেশনের জন্য প্রতিটি ব্র্যান্ডে <strong>দুটি আলাদা ON/OFF টগল</strong> থাকে: (ক){' '}
            <strong>Social Agent অটো-রিপ্লাই</strong> এবং (খ) <strong>অর্ডার ও কুরিয়ার নোটিফিকেশন</strong>। পাশাপাশি
            মার্চেন্ট নিজেই নোটিফিকেশন চ্যানেল প্রায়োরিটি নির্ধারণ করতে পারেন (<strong>WhatsApp</strong>,{' '}
            <strong>Email</strong> অথবা <strong>Telegram</strong> অগ্রাধিকার, কিংবা চালু থাকা সব চ্যানেলে পাঠানো)।
          </p>
        </div>
        <p>
          মার্চেন্টরা তাঁদের নিজস্ব <code>@BotFather</code> Telegram Bot Token, পেমেন্ট গেটওয়ে কী, Android SMS ফরওয়ার্ডিং
          ডিভাইস এবং কুরিয়ার API কী (Steadfast, Pathao বা RedX) যুক্ত করতে পারেন। যেকোনো সংযোগ বা সেশন ড্যাশবোর্ড থেকে
          তাৎক্ষণিকভাবে ডিসকানেক্ট বা পরিবর্তন করা যায়।
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">৫. AI প্রক্রিয়াকরণ ও ব্র্যান্ডের তথ্য পৃথকীকরণ</h2>
        <p>
          ওয়েব ও সোশ্যাল AI এজেন্টের রিপ্লাই এবং ভয়েস ট্রান্সক্রিপশন আলাদা কিউয়ের মাধ্যমে শুধুমাত্র সংশ্লিষ্ট ব্র্যান্ডের
          নিজস্ব প্রোডাক্ট বা কোর্স ক্যাটালগ ব্যবহার করে তৈরি হয়। অস্থায়ী রিপ্লাই ক্যাশ ও AI ক্রেডিট প্রতিটি ব্র্যান্ডের জন্য
          আলাদা থাকে। মার্চেন্ট বা গ্রাহকের কথোপকথন কোনো পাবলিক AI মডেল প্রশিক্ষণে ব্যবহার করা হয় <strong>না</strong>।
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">৬. নিরাপত্তা, প্রাইভেট স্টোরেজ ও ডেটা সংরক্ষণ</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>সকল ডেটা HTTPS/TLS-এ এনক্রিপ্টেড এবং webhook/ডিভাইস এন্ডপয়েন্টে HMAC সিগনেচার বা JWT যাচাই বাধ্যতামূলক।</li>
          <li>API সিক্রেট, বট টোকেন, কুরিয়ার কী ও পেমেন্ট-ম্যাচিং কী শুধু সার্ভার-সাইডে থাকে; কখনোই ব্রাউজারে প্রকাশ করা হয় না।</li>
          <li>ক্রেতা-সুরক্ষা রিপোর্টের প্রমাণপত্র প্রাইভেট অবজেক্ট স্টোরেজে রাখা হয় এবং কেবল অনুমোদিত অ্যাডমিনরা দেখতে পারেন।</li>
          <li>
            ড্যাশবোর্ড থেকে WhatsApp সেশন, বট টোকেন, SMS ডিভাইস বা API কী ডিসকানেক্ট করলে সংরক্ষিত সেশন/কী মুছে ফেলা হয়
            এবং ওই সংযোগে স্বয়ংক্রিয় কার্যক্রম বন্ধ হয়।
          </li>
          <li>
            <strong>ব্র্যান্ড ও No-Code ওয়েবসাইট সংরক্ষণ:</strong> অর্ডার ইতিহাস, ইনভয়েস নিরাপত্তা ও শিক্ষার্থীর কোর্স
            অ্যাক্সেস অক্ষুণ্ণ রাখতে তৈরি হওয়ার পর ব্র্যান্ড ও No-Code ওয়েবসাইট স্বয়ংক্রিয়ভাবে (self-service) মুছে ফেলা
            যায় না। তবে মার্চেন্টরা ড্যাশবোর্ড থেকে যেকোনো সময় তথ্য আপডেট বা কাস্টম ডোমেইন ডিসকানেক্ট করতে পারবেন।
          </li>
          <li>
            অডিট, জালিয়াতি প্রতিরোধ ও আইনি/কর বাধ্যবাধকতা অনুযায়ী অর্ডার, ইনভয়েস ও চলমান ডিসপিউট রেকর্ড সংরক্ষিত থাকে।
            ম্যানুয়াল ডেটা মুছে ফেলার অনুরোধ করতে{' '}
            <Link to="/data-deletion?lang=bn" className="font-medium text-emerald-700 underline hover:text-emerald-800">
              রিফান্ড ও ডেটা মুছে ফেলা পেজ
            </Link>{' '}
            দেখুন।
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">৭. নীতিমালা হালনাগাদ ও যোগাযোগ</h2>
        <p>
          প্ল্যাটফর্মের নতুন ফিচার যুক্ত হলে এই নীতিমালা হালনাগাদ হতে পারে; সর্বশেষ তারিখ এই পেজের উপরে দেখানো থাকে।
          গোপনীয়তা বা ডেটা সংক্রান্ত যেকোনো প্রশ্নে ইমেইল করুন:{' '}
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
          By accessing <strong>Social Agent</strong> (<code>https://{SITE_DOMAIN}</code>) or using any module—Payment
          Hub (Personal MFS verification, Business Bangla QR, local/international gateways, Invoices, Analytics, Full COD,
          and live BD couriers), My Site (No-Code Storefront, Custom Domain, Server-Side Tracking, Web &amp; Social AI
          Agents), Notifications, or EdTech/digital delivery—you agree to these Terms of Service and applicable local laws.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">2. Account Security &amp; Merchant Responsibilities</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>You must own or hold valid authorization for every custom domain, bot token, WhatsApp session, payment account, courier API key, and Android SMS device connected to your brand.</li>
          <li>You are responsible for safeguarding your login credentials, API secrets, and paired devices.</li>
          <li>You must obtain any required customer consent before sending automated AI replies or order notifications.</li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">3. Payment Hub, Personal MFS Limits &amp; Business Bangla QR</h2>
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950 space-y-2">
          <p className="font-semibold">
            Method-Scoped Personal MFS Limits (Platform Admin Policy)
          </p>
          <p>
            Daily and monthly Personal MFS limits are configured per payment method by{' '}
            <strong>platform admin policy</strong>. When a specific Personal MFS method reaches <strong>100%</strong> of
            its allowed limit, <strong>only that method</strong> switches to an eligible backup number or hides from
            checkout—all other active payment methods continue operating normally.
          </p>
          <p>
            <strong>Business Bangla QR is exempt</strong> from Personal MFS daily, monthly, and annual limits.
          </p>
          <p>
            For early-stage entrepreneurs, Personal MFS automation also carries a platform-level starter annual cap of{' '}
            <strong>BDT 4,00,000 per year</strong>. Once reached, merchants must transition to Business Bangla QR or a
            licensed merchant payment gateway. Merchants remain solely responsible for their own tax filings and
            regulatory compliance.
          </p>
        </div>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            Social Agent is a <strong>payment automation software tool</strong>—not a bank, MFS operator, or licensed
            payment gateway. Customer funds move directly between customers and the merchant&apos;s own accounts or
            gateways.
          </li>
          <li>
            Merchants can also connect supported local and international merchant gateways where available for their
            account. Third-party gateway fees and settlement timelines are governed directly by those providers.
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">4. Live BD Courier Integrations &amp; Full COD</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            Currently supported live Bangladesh courier integrations are <strong>Steadfast</strong>,{' '}
            <strong>Pathao</strong>, and <strong>RedX</strong>. International or additional courier providers are{' '}
            <strong>upcoming</strong> and are not currently live.
          </li>
          <li>
            Courier booking sends order details directly to the merchant&apos;s connected courier account and records the
            booking/tracking reference. Final parcel status updates, COD collection, and cash settlement occur inside the
            merchant&apos;s own courier portal—Social Agent does not guarantee automated delivery-status webhooks or
            courier settlement timing.
          </li>
          <li>Merchants are solely responsible for product quality, accurate stock counts, gadget authenticity disclosures (<strong>Original</strong>, <strong>Master Copy</strong>, or <strong>Copy</strong>), dispatch, and customer refunds.</li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">5. Notifications, Optional WhatsApp Session &amp; Routing</h2>
        <p>
          Merchants may send order and alert notifications via <strong>Email</strong>, <strong>Telegram</strong>, and an
          optional <strong>connected WhatsApp session</strong>. WhatsApp messaging uses the merchant&apos;s{' '}
          <strong>own paired session</strong> (optional, user-initiated—<strong>not</strong> Meta WhatsApp Business Cloud
          API BYOK).
        </p>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            The shared brand WhatsApp session includes <strong>two independent ON/OFF controls</strong>: (a){' '}
            <strong>Social Agent auto-reply</strong> and (b) <strong>Order &amp; courier notifications</strong>.
          </li>
          <li>
            Merchants control channel dispatch priority (<strong>WhatsApp</strong>, <strong>Email</strong>, or{' '}
            <strong>Telegram</strong> first with fallback, or send to all enabled channels).
          </li>
          <li>
            Because third-party messaging providers can experience rate limits or session disconnections, Social Agent
            recommends keeping Email or Telegram enabled as a fallback channel.
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">6. EdTech, Usage Metering, 30-Day Billing &amp; Auto-Pause Rules</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            EdTech and digital sellers are responsible for copyright ownership and legality of uploaded videos, course
            materials, live classes, and digital access links delivered through Social Agent.
          </li>
          <li>
            <strong>30-Day Billing Cycles &amp; Dependent Auto-Pause:</strong> Platform service subscriptions operate on
            a <strong>30-day cycle</strong> per enabled service. Add-ons such as <strong>Extra Channel</strong> and{' '}
            <strong>Social CAPI</strong> require an active <strong>Social Bot Base</strong> plan. If the Base plan
            expires, active Extra Channels pause automatically <strong>without losing their remaining paid days or
            connections</strong>, and resume automatically once the Base plan is renewed.
          </li>
          <li>
            <strong>Usage &amp; Credit Metering:</strong> Recorded video storage plans include{' '}
            <strong>unlimited students and unlimited views</strong> within the purchased storage cap. Live Class usage
            is billed strictly by actual <strong>participant-minutes</strong> stayed (creating a room deducts 0 credits).
            Exam credits and AI reply credits are metered per brand and pause when depleted until topped up. Consumed
            usage credits are non-refundable.
          </li>
          <li>
            <strong>Brand &amp; No-Code Website Retention:</strong> To protect order, invoice, and course access
            integrity, self-service deletion of Brands and No-Code websites is disabled once created. You may update
            brand/site details anytime and disconnect a custom domain from your dashboard without removing the brand or
            site.
          </li>
          <li>
            Where a trial period is offered for a specific service or account, it applies strictly for the stated trial
            window and automatically pauses when expired unless renewed.
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">7. Buyer Protection &amp; Auto-Pause</h2>
        <p>
          Verified buyer reports tied to distinct valid invoice IDs are stored with private proof attachments for
          administrator review. If a brand accumulates <strong>3 distinct valid invoice reports</strong>, its payment
          service may be automatically paused pending review. Remaining paid subscription validity is preserved while
          paused and resumes once cleared by an administrator.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">8. Prohibited Activities, Availability &amp; Contact</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>Sending spam, phishing, fraudulent offers, or prohibited goods/services.</li>
          <li>Fabricating invoices, forging payment proofs, or attempting to bypass HMAC, JWT, rate limits, or MFS caps.</li>
          <li>Impersonating other businesses, couriers, payment providers, or platform administrators.</li>
        </ul>
        <p>
          Social Agent is provided &ldquo;as is&rdquo; and depends on external DNS, interconnected global and local cloud server network, banking/MFS, courier, and
          messaging networks. We are not liable for third-party outages, WhatsApp session bans/disconnects, courier
          delays, or merchant-customer disputes. We may suspend accounts that violate these Terms.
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
          <strong>Social Agent</strong> (<code>https://{SITE_DOMAIN}</code>) বা এর কোনো মডিউল—Payment Hub (Personal MFS
          ভেরিফিকেশন, Business Bangla QR, লোকাল/আন্তর্জাতিক গেটওয়ে, ইনভয়েস, অ্যানালিটিক্স, Full COD ও লাইভ BD কুরিয়ার),
          My Site (No-Code স্টোরফ্রন্ট, কাস্টম ডোমেইন, সার্ভার-সাইড ট্র্যাকিং, ওয়েব ও সোশ্যাল AI এজেন্ট), Notifications
          অথবা EdTech/ডিজিটাল ডেলিভারি—ব্যবহার করলে আপনি এই শর্তাবলি এবং প্রযোজ্য স্থানীয় আইনকানুনে সম্মতি দিচ্ছেন।
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">২. অ্যাকাউন্ট নিরাপত্তা ও মার্চেন্টের দায়িত্ব</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>আপনার ব্র্যান্ডে যুক্ত প্রতিটি কাস্টম ডোমেইন, বট টোকেন, WhatsApp সেশন, পেমেন্ট অ্যাকাউন্ট, কুরিয়ার API কী এবং Android SMS ডিভাইসের বৈধ মালিকানা বা অনুমতি থাকতে হবে।</li>
          <li>লগইন তথ্য, API সিক্রেট ও পেয়ার করা ডিভাইসের নিরাপত্তা রক্ষার দায়িত্ব সম্পূর্ণ আপনার।</li>
          <li>স্বয়ংক্রিয় AI রিপ্লাই বা অর্ডার নোটিফিকেশন পাঠানোর আগে প্রযোজ্য গ্রাহক সম্মতি গ্রহণ করতে হবে।</li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">৩. Payment Hub, Personal MFS সীমা ও Business Bangla QR</h2>
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950 space-y-2">
          <p className="font-semibold">
            মেথডভিত্তিক Personal MFS সীমা (প্ল্যাটফর্ম অ্যাডমিন নীতি)
          </p>
          <p>
            প্রতিটি Personal MFS মেথডের দৈনিক ও মাসিক সীমা <strong>প্ল্যাটফর্ম অ্যাডমিন নীতি</strong> অনুযায়ী নির্ধারিত হয়।
            কোনো নির্দিষ্ট Personal MFS মেথড তার সীমার <strong>১০০%</strong> পূর্ণ করলে <strong>শুধুমাত্র ওই মেথডটি</strong>{' '}
            ব্যাকআপ নম্বরে সুইচ করে অথবা চেকআউট থেকে লুকিয়ে যায়—অন্য সক্রিয় পেমেন্ট মেথডগুলো স্বাভাবিকভাবে চালু থাকে।
          </p>
          <p>
            <strong>Business Bangla QR</strong> সম্পূর্ণভাবে Personal MFS-এর দৈনিক, মাসিক ও বাৎসরিক সীমার{' '}
            <strong>বাইরে (exempt)</strong>।
          </p>
          <p>
            শুরুর উদ্যোক্তাদের জন্য Personal MFS অটোমেশনে বাৎসরিক সর্বোচ্চ <strong>৳৪,০০,০০০</strong> স্টার্টার সীমা প্রযোজ্য।
            সীমা পূর্ণ হলে মার্চেন্টকে Business Bangla QR বা অনুমোদিত মার্চেন্ট পেমেন্ট গেটওয়েতে স্থানান্তরিত হতে হবে। নিজস্ব
            আয়কর ও আইনি কমপ্লায়েন্সের দায়িত্ব সম্পূর্ণ মার্চেন্টের।
          </p>
        </div>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            Social Agent একটি <strong>পেমেন্ট অটোমেশন সফটওয়্যার টুল</strong>—কোনো ব্যাংক, MFS অপারেটর বা লাইসেন্সপ্রাপ্ত
            পেমেন্ট গেটওয়ে নয়। গ্রাহকের টাকা সরাসরি গ্রাহক ও মার্চেন্টের নিজস্ব অ্যাকাউন্ট বা গেটওয়েতে লেনদেন হয়।
          </li>
          <li>
            প্রযোজ্য ক্ষেত্রে মার্চেন্টরা লোকাল ও আন্তর্জাতিক মার্চেন্ট গেটওয়ে যুক্ত করতে পারেন। তৃতীয় পক্ষের গেটওয়ে ফি ও
            সেটেলমেন্ট সময় সংশ্লিষ্ট প্রোভাইডার নির্ধারণ করে।
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">৪. লাইভ BD কুরিয়ার ইন্টিগ্রেশন ও Full COD</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            বর্তমানে সক্রিয় বাংলাদেশের লাইভ কুরিয়ার ইন্টিগ্রেশন হলো <strong>Steadfast</strong>, <strong>Pathao</strong> ও{' '}
            <strong>RedX</strong>। আন্তর্জাতিক বা অন্যান্য কুরিয়ার সেবা <strong>আসন্ন (upcoming)</strong> এবং বর্তমানে লাইভ
            নয়।
          </li>
          <li>
            কুরিয়ার বুকিং সরাসরি মার্চেন্টের যুক্ত কুরিয়ার অ্যাকাউন্টে অর্ডারের তথ্য পাঠায় এবং বুকিং/ট্র্যাকিং রেফারেন্স সংরক্ষণ
            করে। চূড়ান্ত ডেলিভারি স্ট্যাটাস, COD সংগ্রহ ও পেআউট সেটেলমেন্ট মার্চেন্টের নিজস্ব কুরিয়ার পোর্টালে সম্পন্ন
            হয়—Social Agent স্বয়ংক্রিয় ডেলিভারি ওয়েবহুক বা সেটেলমেন্ট সময়ের গ্যারান্টি দেয় না।
          </li>
          <li>পণ্যের মান, স্টক, গ্যাজেট অথেন্টিসিটি তথ্য (<strong>Original</strong>, <strong>Master Copy</strong> বা <strong>Copy</strong>), ডেলিভারি ও রিফান্ডের দায়িত্ব সম্পূর্ণ মার্চেন্টের।</li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">৫. Notifications, ঐচ্ছিক WhatsApp সেশন ও রাউটিং</h2>
        <p>
          মার্চেন্টরা <strong>Email</strong>, <strong>Telegram</strong> এবং ঐচ্ছিক <strong>কানেক্টেড WhatsApp সেশনের</strong>{' '}
          মাধ্যমে অর্ডার ও অ্যালার্ট নোটিফিকেশন পাঠাতে পারবেন। WhatsApp মেসেজিং মার্চেন্টের <strong>নিজস্ব পেয়ার করা সেশন</strong>{' '}
          ব্যবহার করে (ঐচ্ছিক ও ব্যবহারকারী-নির্ভর—Meta WhatsApp Business Cloud API BYOK <strong>নয়</strong>)।
        </p>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            শেয়ার্ড WhatsApp সেশনে <strong>দুটি আলাদা ON/OFF নিয়ন্ত্রণ</strong> রয়েছে: (ক){' '}
            <strong>Social Agent অটো-রিপ্লাই</strong> এবং (খ) <strong>অর্ডার ও কুরিয়ার নোটিফিকেশন</strong>।
          </li>
          <li>
            মার্চেন্ট নিজেই ডিসপ্যাচ প্রায়োরিটি নির্ধারণ করেন (<strong>WhatsApp</strong>, <strong>Email</strong> বা{' '}
            <strong>Telegram</strong> অগ্রাধিকার ও ফলব্যাক, অথবা চালু থাকা সব চ্যানেলে পাঠানো)।
          </li>
          <li>
            বাহ্যিক মেসেজিং প্রোভাইডারে সেশন ডিসকানেক্ট বা রেট-লিমিট হতে পারে বিধায় ফলব্যাক হিসেবে Email বা Telegram চালু
            রাখার পরামর্শ দেওয়া হয়।
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">৬. EdTech, ব্যবহারভিত্তিক মিটারিং, ৩০-দিনের বিলিং ও অটো-পজ নীতি</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            আপলোড করা রেকর্ডেড ভিডিও, কোর্স ম্যাটেরিয়াল, লাইভ ক্লাস ও ডিজিটাল অ্যাক্সেস লিংকের কপিরাইট ও বৈধতার দায়িত্ব
            সংশ্লিষ্ট মার্চেন্ট/প্রশিক্ষকের।
          </li>
          <li>
            <strong>৩০-দিনের বিলিং চক্র ও নির্ভরশীল অটো-পজ:</strong> প্রতিটি চালু সার্ভিস <strong>৩০ দিনের চক্রে</strong>{' '}
            পরিচালিত হয়। <strong>Extra Channel</strong> এবং <strong>Social CAPI</strong>-এর জন্য সক্রিয়{' '}
            <strong>Social Bot Base</strong> প্ল্যান আবশ্যক। Base প্ল্যানের মেয়াদ শেষ হলে Extra Channel স্বয়ংক্রিয়ভাবে
            পজ হয়—<strong>অবশিষ্ট পেইড দিন ও সংযোগ সংরক্ষিত থাকে</strong>—এবং Base রিনিউ করলে তা স্বয়ংক্রিয়ভাবে পুনরায়
            চালু হয়।
          </li>
          <li>
            <strong>ব্যবহার ও ক্রেডিট মিটারিং:</strong> রেকর্ডেড ভিডিও স্টোরেজ প্ল্যানে নির্ধারিত ক্যাপের মধ্যে{' '}
            <strong>সীমাহীন শিক্ষার্থী ও সীমাহীন ভিউ</strong> অন্তর্ভুক্ত। লাইভ ক্লাস প্রকৃত{' '}
            <strong>participant-minutes</strong> অনুযায়ী হিসাব হয় (রুম তৈরি করলে ০ ক্রেডিট কাটে)। Exam ক্রেডিট ও AI
            রিপ্লাই ক্রেডিট ব্র্যান্ডভিত্তিক হিসাব হয় এবং শেষ হলে টপ-আপ না করা পর্যন্ত পজ থাকে। ব্যবহৃত ক্রেডিট
            রিফান্ডযোগ্য নয়।
          </li>
          <li>
            <strong>ব্র্যান্ড ও No-Code ওয়েবসাইট সংরক্ষণ:</strong> অর্ডার, ইনভয়েস ও কোর্স অ্যাক্সেসের নিরাপত্তা রক্ষায়
            তৈরি হওয়ার পর ব্র্যান্ড ও No-Code ওয়েবসাইটের self-service ডিলিট বন্ধ থাকে। যেকোনো সময় তথ্য আপডেট এবং ব্র্যান্ড
            বা সাইট না মুছেই কাস্টম ডোমেইন ডিসকানেক্ট করা যায়।
          </li>
          <li>
            কোনো সার্ভিস বা অ্যাকাউন্টে ট্রায়াল দেওয়া হলে তা নির্ধারিত সময় পর্যন্ত প্রযোজ্য থাকে এবং রিনিউ না করলে মেয়াদ
            শেষে স্বয়ংক্রিয়ভাবে পজ হয়।
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">৭. ক্রেতা-সুরক্ষা ও অটো-পজ</h2>
        <p>
          ভিন্ন ভিন্ন বৈধ ইনভয়েস আইডি ও প্রাইভেট প্রমাণপত্রসহ জমা দেওয়া রিপোর্ট অ্যাডমিন পর্যালোচনার জন্য সংরক্ষিত হয়। কোনো
          ব্র্যান্ডের বিরুদ্ধে <strong>৩টি ভিন্ন বৈধ ইনভয়েসে রিপোর্ট</strong> এলে পর্যালোচনা চলাকালীন পেমেন্ট সার্ভিস
          স্বয়ংক্রিয়ভাবে পজ হতে পারে। পজ অবস্থায় বাকি পেইড মেয়াদ সংরক্ষিত থাকে এবং অ্যাডমিন পজ সরালে তা আবার চালু হয়।
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">৮. নিষিদ্ধ কার্যক্রম, প্রাপ্যতা ও যোগাযোগ</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>স্প্যাম, ফিশিং, প্রতারণামূলক অফার বা নিষিদ্ধ পণ্য/সেবা প্রচার।</li>
          <li>ভুয়া ইনভয়েস তৈরি, পেমেন্ট প্রমাণপত্র জালিয়াতি অথবা HMAC, JWT, রেট-লিমিট বা MFS সীমা বাইপাস করার চেষ্টা।</li>
          <li>অন্য ব্যবসা, কুরিয়ার, পেমেন্ট প্রোভাইডার বা অ্যাডমিনের ছদ্মবেশ ধারণ করা।</li>
        </ul>
        <p>
          Social Agent বাহ্যিক DNS, ইন্টারকানেক্টেড গ্লোবাল ও লোকাল ক্লাউড সার্ভার নেটওয়ার্ক, ব্যাংক/MFS, কুরিয়ার ও মেসেজিং নেটওয়ার্কের ওপর নির্ভরশীল এবং &ldquo;যেমন আছে&rdquo;
          ভিত্তিতে প্রদান করা হয়। তৃতীয় পক্ষের বিভ্রাট, WhatsApp সেশন ডিসকানেক্ট/নিষেধাজ্ঞা, কুরিয়ার বিলম্ব বা মার্চেন্ট-গ্রাহক
          বিরোধের জন্য Social Agent দায়ী নয়। শর্তাবলি লঙ্ঘন করলে যেকোনো অ্যাকাউন্ট স্থগিত করা হতে পারে।
        </p>
        <p>
          এই শর্তাবলি সংক্রান্ত প্রশ্নে ইমেইল করুন:{' '}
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
        <h2 className="text-xl font-semibold text-slate-900">1. Refund &amp; Subscription Billing Policy</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            <strong>Platform Software Subscriptions &amp; Credits:</strong> Enabled modules run on a 30-day cycle and
            AI/media usage is metered per brand. Because cloud, AI, and streaming resources are provisioned immediately on
            activation, completed billing cycles and consumed credits/watch minutes are generally non-refundable. If you
            experience a verified billing error or duplicate charge, contact{' '}
            <a href={`mailto:${CONTACT_EMAIL}`} className="font-medium text-emerald-700 underline hover:text-emerald-800">
              {CONTACT_EMAIL}
            </a>{' '}
            with your invoice ID for manual review.
          </li>
          <li>
            <strong>Free Trials &amp; Paused Disputes:</strong> Any offered trial ends automatically after the stated
            period without automatic lock-in. If a brand is paused during a buyer-protection review, its remaining paid
            subscription days are preserved and resume if cleared.
          </li>
          <li>
            <strong>Customer Purchases From Merchants:</strong> Social Agent does not hold customer purchase funds.
            Refunds, replacements, and delivery disputes for physical goods, COD orders, or EdTech courses must be
            requested directly from the merchant you purchased from (or reported via the buyer-protection invoice link).
          </li>
          <li>
            <strong>Consumed Usage Credits &amp; Live Metering:</strong> Video storage plans (unlimited students and
            unlimited views within the purchased cap), Live Class <strong>participant-minutes</strong>, Exam credits, and
            AI reply credits are metered per brand. Consumed usage credits are non-refundable.
          </li>
          <li>
            <strong>Dependent Auto-Pause:</strong> Add-ons requiring an active <strong>Social Bot Base</strong> plan
            (such as Extra Channel) pause without losing remaining paid days when Base expires and auto-resume upon Base
            renewal.
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">2. Retention &amp; User Data Deletion Instructions</h2>
        <p>
          To protect order, invoice, and student course integrity, Brands and No-Code websites cannot be self-deleted
          once created. You can always update brand/site details, disconnect a custom domain, disconnect messaging or
          API connections instantly, or submit a manual data deletion request via our official support email after
          identity verification.
        </p>
      </section>

      <section className="space-y-4">
        <h3 className="text-lg font-semibold text-slate-900">Option 1: Disconnect Inside Social Agent (Instant)</h3>
        <ol className="list-decimal space-y-2 pl-5">
          <li>Sign in to your account at <code>https://{SITE_DOMAIN}/login</code>.</li>
          <li>Open your Brand Dashboard and go to the relevant integration panel (Notifications / Social Agent / Payment Hub / Courier Service).</li>
          <li>Click <strong>Disconnect / Remove</strong> next to the WhatsApp session, bot token, Android SMS device, payment gateway key, or courier API key (Steadfast, Pathao, or RedX) you wish to remove.</li>
          <li>Stored credentials and session references are immediately cleared, and new automated events stop right away.</li>
        </ol>
      </section>

      <section className="space-y-4">
        <h3 className="text-lg font-semibold text-slate-900">Option 2: Revoke Connected Sessions &amp; Keys Directly</h3>
        <ol className="list-decimal space-y-2 pl-5">
          <li>For a connected <strong>WhatsApp session</strong>, open WhatsApp on your phone &rarr; <strong>Linked Devices</strong> &rarr; select the session and tap <strong>Log out</strong>.</li>
          <li>For a client-supplied <strong>Telegram bot</strong>, open <code>@BotFather</code> and revoke or regenerate the Bot Token.</li>
          <li>For <strong>courier keys</strong> (Steadfast, Pathao, RedX) or <strong>payment gateway keys</strong>, revoke or rotate the API key inside that provider&apos;s dashboard.</li>
        </ol>
      </section>

      <section className="space-y-4">
        <h3 className="text-lg font-semibold text-slate-900">Option 3: Request Full Account &amp; Data Deletion by Email</h3>
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-5 space-y-3">
          <div className="flex items-center gap-2 font-semibold text-emerald-900">
            <Mail className="h-4 w-4 shrink-0" />
            <span>Send a deletion request to {CONTACT_EMAIL}</span>
          </div>
          <p className="text-sm text-emerald-900/90">
            Use the subject line <strong>&ldquo;Data Deletion Request - Social Agent&rdquo;</strong> and include your
            registered email or Telegram login ID plus the brand name, custom domain, or connected bot/session you want
            removed.
          </p>
          <ul className="space-y-1.5 text-sm text-emerald-900/90">
            <li className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
              <span>Stored API credentials and active connected sessions are cleared promptly upon verification.</span>
            </li>
            <li className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
              <span>Requests are processed manually after identity verification. Eligible personal and integration records are removed within 7 business days, while legally required billing, invoice, and active dispute records are retained as required by law.</span>
            </li>
          </ul>
        </div>
      </section>
    </div>
  );
}

function DataDeletionContentBn() {
  return (
    <div className="space-y-8 text-slate-700 leading-relaxed">
      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">১. রিফান্ড ও সাবস্ক্রিপশন বিলিং নীতি</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            <strong>প্ল্যাটফর্ম সাবস্ক্রিপশন ও ক্রেডিট:</strong> চালু থাকা মডিউলগুলো ৩০ দিনের চক্রে চলে এবং AI/মিডিয়া
            ব্যবহার ব্র্যান্ডভিত্তিক হিসাব হয়। অ্যাক্টিভেশনের সাথে সাথে ক্লাউড, AI ও স্ট্রিমিং রিসোর্স বরাদ্দ হওয়ায় সম্পন্ন বিলিং
            চক্র এবং ব্যবহৃত ক্রেডিট/ওয়াচ মিনিট সাধারণত রিফান্ডযোগ্য নয়। কোনো ভুল বিল বা ডুপ্লিকেট চার্জ হলে ইনভয়েস আইডিসহ{' '}
            <a href={`mailto:${CONTACT_EMAIL}`} className="font-medium text-emerald-700 underline hover:text-emerald-800">
              {CONTACT_EMAIL}
            </a>{' '}
            ঠিকানায় যোগাযোগ করুন; ম্যানুয়ালি যাচাই করে ব্যবস্থা নেওয়া হবে।
          </li>
          <li>
            <strong>ট্রায়াল ও পজ অবস্থা:</strong> প্রদত্ত ট্রায়াল নির্ধারিত মেয়াদ শেষে স্বয়ংক্রিয়ভাবে শেষ হয়; কোনো বাধ্যতামূলক
            লক-ইন নেই। ক্রেতা-সুরক্ষা পর্যালোচনার কারণে কোনো ব্র্যান্ড পজ হলে অবশিষ্ট পেইড মেয়াদ সংরক্ষিত থাকে এবং পজ উঠলে তা
            পুনরায় চালু হয়।
          </li>
          <li>
            <strong>মার্চেন্টের কাছ থেকে কেনা পণ্য বা কোর্স:</strong> গ্রাহকের পেমেন্টের টাকা Social Agent সংরক্ষণ করে না।
            ফিজিক্যাল পণ্য, COD অর্ডার বা EdTech কোর্সের রিফান্ড ও ডেলিভারি সমস্যার জন্য সরাসরি সংশ্লিষ্ট মার্চেন্টের সাথে
            যোগাযোগ করুন (অথবা ক্রেতা-সুরক্ষা ইনভয়েস লিংক ব্যবহার করুন)।
          </li>
          <li>
            <strong>ব্যবহৃত ক্রেডিট ও লাইভ মিটারিং:</strong> ভিডিও স্টোরেজ প্ল্যান (নির্ধারিত ক্যাপে সীমাহীন শিক্ষার্থী ও
            সীমাহীন ভিউ), লাইভ ক্লাস <strong>participant-minutes</strong>, Exam ক্রেডিট ও AI রিপ্লাই ক্রেডিট
            ব্র্যান্ডভিত্তিক হিসাব হয়। ব্যবহৃত ক্রেডিট রিফান্ডযোগ্য নয়।
          </li>
          <li>
            <strong>নির্ভরশীল অটো-পজ:</strong> সক্রিয় <strong>Social Bot Base</strong> প্ল্যান-নির্ভর অ্যাড-অন (যেমন
            Extra Channel) Base মেয়াদোত্তীর্ণ হলে বাকি পেইড দিন অক্ষুণ্ণ রেখে পজ হয় এবং Base রিনিউ হলে স্বয়ংক্রিয়ভাবে চালু
            হয়।
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold text-slate-900">২. ডেটা সংরক্ষণ ও মুছে ফেলার নির্দেশনা</h2>
        <p>
          অর্ডার, ইনভয়েস ও শিক্ষার্থীর কোর্স অ্যাক্সেসের নিরাপত্তা রক্ষায় তৈরি হওয়ার পর ব্র্যান্ড ও No-Code ওয়েবসাইট
          self-service উপায়ে মুছে ফেলা যায় না। তবে যেকোনো সময় তথ্য আপডেট, কাস্টম ডোমেইন ডিসকানেক্ট, মেসেজিং/API সংযোগ
          তাৎক্ষণিকভাবে বিচ্ছিন্ন করা অথবা পরিচয় যাচাই শেষে অফিশিয়াল সাপোর্ট ইমেইলের মাধ্যমে ম্যানুয়াল ডেটা মুছে ফেলার
          অনুরোধ করা যাবে।
        </p>
      </section>

      <section className="space-y-4">
        <h3 className="text-lg font-semibold text-slate-900">পদ্ধতি ১: Social Agent ড্যাশবোর্ড থেকে ডিসকানেক্ট (তাৎক্ষণিক)</h3>
        <ol className="list-decimal space-y-2 pl-5">
          <li><code>https://{SITE_DOMAIN}/login</code>-এ আপনার অ্যাকাউন্টে লগইন করুন।</li>
          <li>আপনার ব্র্যান্ড ড্যাশবোর্ড থেকে সংশ্লিষ্ট সেটিংসে যান (Notifications / Social Agent / Payment Hub / Courier Service)।</li>
          <li>যে WhatsApp সেশন, বট টোকেন, Android SMS ডিভাইস, পেমেন্ট গেটওয়ে কী বা কুরিয়ার API কী (Steadfast, Pathao বা RedX) সরাতে চান তার পাশে <strong>Disconnect / Remove</strong> চাপুন।</li>
          <li>সংরক্ষিত কী ও সেশন তথ্য সাথে সাথে মুছে ফেলা হয় এবং ওই সংযোগে স্বয়ংক্রিয় ইভেন্ট প্রক্রিয়াকরণ বন্ধ হয়।</li>
        </ol>
      </section>

      <section className="space-y-4">
        <h3 className="text-lg font-semibold text-slate-900">পদ্ধতি ২: কানেক্টেড সেশন ও কী সরাসরি বাতিল করুন</h3>
        <ol className="list-decimal space-y-2 pl-5">
          <li>যুক্ত <strong>WhatsApp সেশন</strong> সরাতে ফোনের WhatsApp &rarr; <strong>Linked Devices</strong> থেকে সংশ্লিষ্ট সেশনটি <strong>Log out</strong> করুন।</li>
          <li>নিজস্ব <strong>Telegram বটের</strong> ক্ষেত্রে <code>@BotFather</code> থেকে Bot Token বাতিল বা পরিবর্তন করুন।</li>
          <li><strong>কুরিয়ার কী</strong> (Steadfast, Pathao, RedX) বা <strong>পেমেন্ট গেটওয়ে কী</strong> সংশ্লিষ্ট প্রোভাইডার প্যানেল থেকে revoke বা rotate করুন।</li>
        </ol>
      </section>

      <section className="space-y-4">
        <h3 className="text-lg font-semibold text-slate-900">পদ্ধতি ৩: ইমেইলের মাধ্যমে সম্পূর্ণ অ্যাকাউন্ট ও ডেটা মুছে ফেলা</h3>
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-5 space-y-3">
          <div className="flex items-center gap-2 font-semibold text-emerald-900">
            <Mail className="h-4 w-4 shrink-0" />
            <span>{CONTACT_EMAIL} ঠিকানায় অনুরোধ পাঠান</span>
          </div>
          <p className="text-sm text-emerald-900/90">
            ইমেইলের Subject লিখুন <strong>&ldquo;Data Deletion Request - Social Agent&rdquo;</strong> এবং সাথে আপনার নিবন্ধিত
            ইমেইল বা Telegram লগইন আইডি এবং যে ব্র্যান্ড, কাস্টম ডোমেইন বা কানেক্টেড বট/সেশন মুছতে চান তা উল্লেখ করুন।
          </p>
          <ul className="space-y-1.5 text-sm text-emerald-900/90">
            <li className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
              <span>যাচাইয়ের পর সংরক্ষিত API কী ও সক্রিয় কানেক্টেড সেশন দ্রুত মুছে ফেলা হয়।</span>
            </li>
            <li className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
              <span>পরিচয় যাচাইয়ের পর ম্যানুয়াল অনুরোধ প্রক্রিয়া করা হয়। প্রযোজ্য ব্যক্তিগত ও ইন্টিগ্রেশন তথ্য সর্বোচ্চ ৭ কর্মদিবসের মধ্যে মুছে ফেলা হয়; তবে আইন অনুযায়ী আবশ্যক বিলিং, ইনভয়েস ও চলমান ডিসপিউট রেকর্ড সংরক্ষিত থাকে।</span>
            </li>
          </ul>
        </div>
      </section>
    </div>
  );
}

const PAGE_META = {
  privacy: {
    icon: ShieldCheck,
    en: {
      title: 'Privacy Policy',
      seoTitle: 'Privacy Policy – Social Agent',
      seoDescription:
        'How Social Agent protects Payment Hub, My Site, Web & Social AI Agents, Notifications, EdTech delivery, and optional connected WhatsApp session data.',
      subtitle: `How ${SITE_DOMAIN} handles Payment Hub, My Site, AI Agents, Notifications, EdTech delivery, and customer data.`,
    },
    bn: {
      title: 'গোপনীয়তা নীতি',
      seoTitle: 'গোপনীয়তা নীতি – Social Agent',
      seoDescription:
        'Social Agent কীভাবে Payment Hub, My Site, AI এজেন্ট, Notifications, EdTech ডেলিভারি ও ঐচ্ছিক কানেক্টেড WhatsApp সেশনের ডেটা সুরক্ষিত রাখে জানুন।',
      subtitle: `${SITE_DOMAIN} কীভাবে Payment Hub, My Site, AI এজেন্ট, Notifications, EdTech ও গ্রাহকের তথ্য সুরক্ষিত রাখে।`,
    },
  },
  terms: {
    icon: FileText,
    en: {
      title: 'Terms of Service',
      seoTitle: 'Terms of Service – Social Agent',
      seoDescription:
        'Platform rules for Social Agent including method-scoped Personal MFS limits, Business Bangla QR exemption, Steadfast/Pathao/RedX couriers, notifications, and EdTech billing.',
      subtitle: `Rules for Payment Hub, Personal MFS limits, Steadfast/Pathao/RedX couriers, notifications, My Site, and EdTech on ${SITE_DOMAIN}.`,
    },
    bn: {
      title: 'ব্যবহারের শর্তাবলি',
      seoTitle: 'ব্যবহারের শর্তাবলি – Social Agent',
      seoDescription:
        'মেথডভিত্তিক Personal MFS সীমা, Business Bangla QR ছাড়, Steadfast/Pathao/RedX কুরিয়ার, নোটিফিকেশন ও EdTech বিলিংসহ Social Agent ব্যবহারের শর্তাবলি।',
      subtitle: `${SITE_DOMAIN}-এর Payment Hub, Personal MFS সীমা, Steadfast/Pathao/RedX কুরিয়ার, নোটিফিকেশন, My Site ও EdTech ব্যবহারের নিয়ম।`,
    },
  },
  'data-deletion': {
    icon: Trash2,
    en: {
      title: 'Refund & Data Deletion',
      seoTitle: 'Refund & Data Deletion – Social Agent',
      seoDescription:
        'Subscription refund policy and step-by-step instructions to disconnect sessions, revoke keys, and permanently delete your Social Agent account and data.',
      subtitle: 'Subscription refund guidelines, session/key disconnection, and permanent account data removal.',
    },
    bn: {
      title: 'রিফান্ড ও ডেটা মুছে ফেলা',
      seoTitle: 'রিফান্ড ও ডেটা মুছে ফেলা – Social Agent',
      seoDescription:
        'সাবস্ক্রিপশন রিফান্ড নীতি এবং সেশন/কী ডিসকানেক্ট করে আপনার Social Agent অ্যাকাউন্ট ও ডেটা স্থায়ীভাবে মুছে ফেলার নির্দেশনা।',
      subtitle: 'সাবস্ক্রিপশন রিফান্ড নীতি, সেশন/কী ডিসকানেক্ট এবং স্থায়ীভাবে অ্যাকাউন্ট ও ডেটা মুছে ফেলার উপায়।',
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
              {lang === 'bn' ? 'রিফান্ড ও ডেটা মুছে ফেলা' : 'Refund & Data Deletion'}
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
