import { useMemo, useState } from 'react';
import {
  Activity,
  BarChart3,
  Gauge,
  HardDrive,
  Radio,
  ShieldCheck,
  Tv,
  Users,
  Video,
} from 'lucide-react';
import {
  CLOUDFLARE_MEDIA_RATES,
  EDTECH_LIVE_MODES,
  EDTECH_PRESET_SCENARIOS,
  EDTECH_R2_STORAGE_PLANS,
  EDTECH_STORAGE_PACKS,
  USD_TO_BDT_RATE,
  calculateEdTechCosts,
  formatBdt,
  formatUsd,
  usdToBdt,
} from '../lib/pricingCatalog.js';
import { useLanguage } from '../context/LanguageContext.jsx';

export default function EdTechMediaPricing({ variant = 'landing', streamEnabled = false, onSelectEstimate }) {
  const { t, tGuide, guideDir } = useLanguage();
  const [storageMins, setStorageMins] = useState(1000);
  const [students, setStudents] = useState(50);
  const [watchMinsPerStudent, setWatchMinsPerStudent] = useState(120);
  const [liveMode, setLiveMode] = useState('interactive_av');
  const [liveSessions, setLiveSessions] = useState(4);
  const [liveDurationMins, setLiveDurationMins] = useState(60);
  const [liveParticipants, setLiveParticipants] = useState(20);
  const [recordLive, setRecordLive] = useState(false);

  const calc = useMemo(
    () =>
      calculateEdTechCosts({
        storageMins,
        students,
        watchMinsPerStudent,
        liveSessions,
        liveDurationMins,
        liveParticipants,
        liveMode,
        recordLive,
      }),
    [storageMins, students, watchMinsPerStudent, liveSessions, liveDurationMins, liveParticipants, liveMode, recordLive],
  );

  const isCompact = variant === 'billing';

  return (
    <section
      className={`w-full rounded-2xl border border-slate-700/80 bg-slate-950/90 text-slate-100 shadow-2xl ${
        isCompact ? 'mt-8 p-5' : 'mt-6 p-5 sm:p-6'
      }`}
      aria-labelledby="edtech-media-heading"
    >
      <div className="flex flex-col gap-3 border-b border-slate-800 pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-indigo-300">
            EdTech Hosting &amp; Live Class Pricing
          </p>
          <h3 id="edtech-media-heading" dir={guideDir} className="mt-1 text-lg font-bold text-white sm:text-xl">
            {t('edtech.mediaSubtitle', 'Recorded Class (global edge media storage) & Live Class (real-time voice/video) calculator.')}
          </h3>
          <p dir={guideDir} className="mt-1 text-xs leading-relaxed text-slate-400">
            {tGuide(
              `১ ডলার = ৳${USD_TO_BDT_RATE} (পরবর্তী ৫-এর গুণিতকে রাউন্ড আপ)। ভিডিও আমাদের সার্ভারে কাটা হয় না—ইন্টারকানেক্টেড গ্লোবাল ও লোকাল ক্লাউড সার্ভার নেটওয়ার্ক নিজেই Auto Quality বানায়।`,
              `1 USD = ৳${USD_TO_BDT_RATE} (rounded up to the nearest 5). Videos are encoded automatically on the global edge network with adaptive quality.`,
            )}
          </p>
        </div>
        <div className="shrink-0 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-right">
          <div className="text-[11px] text-emerald-300">Suggested Profit Margin</div>
          <div className="font-mono text-sm font-bold text-emerald-200">{calc.marginPct}% ({formatUsd(calc.profitUsd)})</div>
        </div>
      </div>

      {/* Option A: Low-Cost GB-Based Direct Video & Thumbnail Storage */}
      <div className="mt-5 rounded-xl border border-emerald-500/30 bg-slate-900/70 p-4">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <HardDrive size={16} className="text-emerald-400" />
              <span>Option A — Low-Cost Direct Video &amp; Thumbnail Storage (GB-based)</span>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Social Agent private cloud storage · Direct course video &amp; thumbnail uploads · Zero student count limit.
            </p>
          </div>
          <span className="text-[11px] font-medium text-emerald-300">Unlimited Students</span>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
          {EDTECH_R2_STORAGE_PLANS.map((plan) => (
            <div
              key={plan.id}
              className="rounded-lg border border-slate-700/80 bg-slate-950/70 p-3.5 transition hover:border-emerald-400/50"
            >
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-sm font-bold text-white">{plan.label}</span>
                <span className="text-[11px] text-slate-400">/ month</span>
              </div>
              <div className="mt-2 flex items-baseline gap-2 font-mono">
                <span className="text-xl font-bold text-emerald-300">{formatBdt(plan.priceBdt)}</span>
                <span className="text-xs text-slate-400">({formatUsd(plan.priceUsd)})</span>
              </div>
              <p className="mt-1.5 text-[11px] leading-snug text-slate-400">
                Private server storage for videos &amp; thumbnails · No student cap
              </p>
            </div>
          ))}
        </div>
      </div>

      {/* Option B: Adaptive Streaming (Watch-minute based) */}
      <div className="mt-5 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold uppercase tracking-wider text-indigo-300">
        <span className="flex items-center gap-2">
          <Video size={14} className="text-indigo-400" />
          <span>
            {streamEnabled
              ? 'Option B — Adaptive Streaming (Watch-minute based) & Live Class'
              : 'Option B — Adaptive Streaming (Coming Soon) & Live Class'}
          </span>
        </span>
        {!streamEnabled && (
          <span className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold normal-case tracking-normal text-amber-200">
            Adaptive Streaming Coming Soon · Use Option A (Direct Upload)
          </span>
        )}
      </div>

      {/* Controls Grid */}
      <div className="mt-3 grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-7">
          {/* Recorded Storage Packs */}
          <div className={`rounded-xl border border-slate-800 bg-slate-900/70 p-4 ${!streamEnabled ? 'opacity-60' : ''}`}>
            <div className="mb-3 flex items-center justify-between gap-2 text-sm font-semibold text-white">
              <span className="flex items-center gap-2">
                <Video size={16} className="text-indigo-400" />
                <span>
                  {streamEnabled
                    ? '১. রেকর্ডেড ক্লাস স্টোরেজ (Upload & Encoding ফ্রি)'
                    : '১. Adaptive Streaming (Coming Soon)'}
                </span>
              </span>
              {!streamEnabled && <span className="text-[11px] font-normal text-amber-200">Disabled</span>}
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {EDTECH_STORAGE_PACKS.map((pack) => {
                const active = storageMins === pack.mins;
                return (
                  <button
                    key={pack.id}
                    type="button"
                    disabled={!streamEnabled}
                    onClick={() => setStorageMins(pack.mins)}
                    className={`rounded-lg border px-2.5 py-2 text-left transition ${
                      !streamEnabled
                        ? 'border-slate-800 bg-slate-950/40 text-slate-500 cursor-not-allowed'
                        : active
                          ? 'border-indigo-400 bg-indigo-500/20 text-white'
                          : 'border-slate-700 bg-slate-950/60 text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    <div className="text-xs font-bold">{pack.label}</div>
                    <div className="mt-0.5 text-[11px] text-slate-400">{pack.mins.toLocaleString()} min ({pack.hours})</div>
                    <div className="mt-1 font-mono text-xs font-semibold text-emerald-300">
                      {formatBdt(usdToBdt(pack.clientUsd))} / mo
                    </div>
                    <div className="text-[10px] text-slate-500">CF: {formatUsd(pack.cfUsd)}</div>
                  </button>
                );
              })}
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block">
                <div className="mb-1 flex justify-between text-xs text-slate-300">
                  <span>মাসে কতজন স্টুডেন্ট দেখবে</span>
                  <span className="font-mono font-semibold text-white">{students.toLocaleString()} জন</span>
                </div>
                <input
                  type="number"
                  min={0}
                  step={50}
                  value={students}
                  onChange={(e) => setStudents(Math.max(0, Number(e.target.value) || 0))}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950/80 px-3 py-1.5 font-mono text-sm text-white outline-none focus:border-indigo-400"
                />
                <p dir={guideDir} className="mt-1 text-[10px] leading-snug text-emerald-300/90">
                  {t('edtech.unlimitedStudentsNote', 'No student seat limit — billing is based purely on total watch minutes.')}
                </p>
              </label>
              <label className="block">
                <div className="mb-1 flex justify-between text-xs text-slate-300">
                  <span>প্রতিজন গড়ে কত মিনিট দেখবে</span>
                  <span className="font-mono font-semibold text-white">{watchMinsPerStudent} min</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={600}
                  step={15}
                  value={watchMinsPerStudent}
                  onChange={(e) => setWatchMinsPerStudent(Number(e.target.value))}
                  className="w-full accent-indigo-500"
                />
              </label>
            </div>
            <p className="mt-2 text-[11px] text-slate-400">
              মোট ওয়াচ ডেলিভারি: <strong className="font-mono text-slate-200">{calc.recordedWatchMins.toLocaleString()} মিনিট</strong> ·
              Media খরচ <span className="font-mono">{formatUsd(CLOUDFLARE_MEDIA_RATES.cf.streamDeliveryPerMinUsd * 1000)}/1k min</span> ·
              ক্লায়েন্ট রেট <span className="font-mono text-emerald-300">{formatBdt(usdToBdt(CLOUDFLARE_MEDIA_RATES.client.streamDeliveryPerMinUsd * 1000))}/1k min</span>
            </p>
          </div>

          {/* Live Class (Live Video SFU / Broadcast) */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-white">
              <Radio size={16} className="text-emerald-400" />
              <span>২. লাইভ ক্লাস মোড (Zoom-এর মতো Screen Share, Poll, Chat)</span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {EDTECH_LIVE_MODES.map((m) => {
                const active = liveMode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setLiveMode(m.id)}
                    className={`rounded-lg border p-2.5 text-left transition ${
                      active
                        ? 'border-emerald-400 bg-emerald-500/15 text-white'
                        : 'border-slate-700 bg-slate-950/60 text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    <div className="text-xs font-bold">{m.shortLabel}</div>
                    <div className="mt-0.5 text-[10px] leading-snug text-slate-400">{m.banglaNote}</div>
                    <div className="mt-1 font-mono text-[11px] font-semibold text-emerald-300">
                      ${m.clientRate.toFixed(4)}/min/জন
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label className="block">
                <div className="mb-1 flex justify-between text-xs text-slate-300">
                  <span>মাসে লাইভ ক্লাস</span>
                  <span className="font-mono font-semibold text-white">{liveSessions}টি</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={30}
                  step={1}
                  value={liveSessions}
                  onChange={(e) => setLiveSessions(Number(e.target.value))}
                  className="w-full accent-emerald-500"
                />
              </label>
              <label className="block">
                <div className="mb-1 flex justify-between text-xs text-slate-300">
                  <span>প্রতি ক্লাসের সময়</span>
                  <span className="font-mono font-semibold text-white">{liveDurationMins} min</span>
                </div>
                <input
                  type="range"
                  min={15}
                  max={180}
                  step={15}
                  value={liveDurationMins}
                  onChange={(e) => setLiveDurationMins(Number(e.target.value))}
                  className="w-full accent-emerald-500"
                />
              </label>
              <label className="block">
                <div className="mb-1 flex justify-between text-xs text-slate-300">
                  <span>একসাথে উপস্থিত</span>
                  <span className="font-mono font-semibold text-white">{liveParticipants.toLocaleString()} জন</span>
                </div>
                {liveMode === 'broadcast' ? (
                  <>
                    <input
                      type="number"
                      min={0}
                      step={50}
                      value={liveParticipants}
                      onChange={(e) => setLiveParticipants(Math.max(0, Number(e.target.value) || 0))}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950/80 px-3 py-1.5 font-mono text-sm text-white outline-none focus:border-emerald-400"
                    />
                    <p dir={guideDir} className="mt-1 text-[10px] leading-snug text-emerald-300/90">
                      {t('edtech.unlimitedStudentsNote', 'No student seat limit — billing is based purely on total watch minutes.')}
                    </p>
                  </>
                ) : (
                  <input
                    type="range"
                    min={5}
                    max={200}
                    step={5}
                    value={Math.min(liveParticipants, 200)}
                    onChange={(e) => setLiveParticipants(Number(e.target.value))}
                    className="w-full accent-emerald-500"
                  />
                )}
              </label>
            </div>

            <label className="mt-3 flex cursor-pointer items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={recordLive}
                onChange={(e) => setRecordLive(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 accent-emerald-500"
              />
              <span>লাইভ ক্লাস অটো রেকর্ড করে ইন্টারকানেক্টেড গ্লোবাল ও লোকাল ক্লাউড সার্ভার নেটওয়ার্কে সেভ করুন (+$0.015/মিনিট ক্লায়েন্ট রেট)</span>
            </label>
          </div>
        </div>

        {/* Cost & Profit Breakdown */}
        <aside className="flex flex-col justify-between rounded-xl border border-indigo-500/30 bg-slate-900/90 p-4 lg:col-span-5">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-indigo-300">
              <BarChart3 size={15} />
              <span>মাসিক খরচ ও মুনাফার হিসাব</span>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-2">
              <div className="rounded-lg border border-slate-700/80 bg-slate-950/70 p-3">
                <div className="text-[11px] text-slate-400">Client Bill (BDT)</div>
                <div className="mt-1 font-mono text-2xl font-bold text-white">
                  {formatBdt(calc.totalClientBdt)}
                </div>
                <div className="font-mono text-[11px] text-slate-400">{formatUsd(calc.totalClientUsd)} / mo</div>
              </div>
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3">
                <div className="text-[11px] text-emerald-300">Estimated Profit</div>
                <div className="mt-1 font-mono text-2xl font-bold text-emerald-200">
                  {formatBdt(calc.profitBdt)}
                </div>
                <div className="font-mono text-[11px] text-emerald-300">
                  {formatUsd(calc.profitUsd)} ({calc.marginPct}%)
                </div>
              </div>
            </div>

            <div className="mt-4 space-y-2 border-t border-slate-800 pt-3 text-xs">
              <div className="flex items-center justify-between gap-2 text-slate-300">
                <span>Video Storage ({calc.storageMins.toLocaleString()} min)</span>
                <span className="font-mono text-white">
                  {formatBdt(calc.recordedStorageClientBdt)} <span className="text-slate-500">(CF {formatUsd(calc.recordedStorageCfUsd)})</span>
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-slate-300">
                <span>Adaptive Watch ({calc.recordedWatchMins.toLocaleString()} min)</span>
                <span className="font-mono text-white">
                  {formatBdt(calc.recordedWatchClientBdt)} <span className="text-slate-500">(CF {formatUsd(calc.recordedWatchCfUsd)})</span>
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-slate-300">
                <span>Live ({calc.liveParticipantMins.toLocaleString()} part-min)</span>
                <span className="font-mono text-white">
                  {formatBdt(calc.liveClientBdt)} <span className="text-slate-500">(CF {formatUsd(calc.liveCfUsd)})</span>
                </span>
              </div>
              {recordLive && (
                <div className="flex items-center justify-between gap-2 text-slate-300">
                  <span>Live Recording Export ({calc.liveTotalMins} min)</span>
                  <span className="font-mono text-white">
                    {formatBdt(calc.liveRecordClientBdt)} <span className="text-slate-500">(CF {formatUsd(calc.liveRecordCfUsd)})</span>
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between gap-2 border-t border-slate-800 pt-2 font-semibold text-slate-200">
                <span>Base Media Cost</span>
                <span className="font-mono text-amber-300">
                  {formatUsd(calc.totalCfUsd)} ({formatBdt(calc.totalCfBdt)})
                </span>
              </div>
            </div>

            <p className="mt-3 text-[10px] leading-relaxed text-slate-400">
              * ইন্টারকানেক্টেড গ্লোবাল ও লোকাল ক্লাউড সার্ভার নেটওয়ার্কে প্রতি মাসে প্রথম <strong className="text-slate-200">10,000 participant-minute ফ্রি</strong>—তারপরেও আমরা সেফ মার্জিনের জন্য ফ্রি বাদ দিয়ে সর্বোচ্চ খরচ ধরে হিসাব দেখিয়েছি।
            </p>
          </div>

          {onSelectEstimate && (
            <button
              type="button"
              onClick={() => onSelectEstimate(calc)}
              className="mt-4 w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-indigo-500"
            >
              এই Media Estimate বিলিংয়ে যোগ করুন · {formatBdt(calc.totalClientBdt)}
            </button>
          )}
        </aside>
      </div>

      {/* Live Class Scenario Market Analysis Table */}
      <div className="mt-5 overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/60">
        <div className="flex items-center gap-2 border-b border-slate-800 px-4 py-2.5 text-xs font-semibold text-white">
          <Users size={15} className="text-cyan-400" />
          <span>কতজন একসাথে লাইভ ক্লাসে থাকলে কত খরচ ও কত লাভ (১ ঘণ্টার হিসাব)</span>
        </div>
        <table className="w-full min-w-[600px] text-left text-xs">
          <thead className="bg-slate-950/70 text-[11px] text-slate-400">
            <tr>
              <th className="px-4 py-2">দৃশ্যপট</th>
              <th className="px-4 py-2">Participant-Min</th>
              <th className="px-4 py-2 text-right">CF Cost</th>
              <th className="px-4 py-2 text-right">Client Price (৳)</th>
              <th className="px-4 py-2 text-right">Profit</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80 text-slate-200">
            {EDTECH_PRESET_SCENARIOS.map((sc) => {
              const row = calculateEdTechCosts({
                storageMins: 0,
                students: 0,
                watchMinsPerStudent: 0,
                liveSessions: 1,
                liveDurationMins: sc.durationMins,
                liveParticipants: sc.participants,
                liveMode: sc.mode,
              });
              return (
                <tr key={sc.name} className="hover:bg-slate-800/40">
                  <td className="px-4 py-2.5">
                    <div className="font-semibold text-white">{sc.name}</div>
                    <div className="text-[11px] text-slate-400">{sc.detail}</div>
                  </td>
                  <td className="px-4 py-2.5 font-mono">{row.liveParticipantMins.toLocaleString()} min</td>
                  <td className="px-4 py-2.5 text-right font-mono text-amber-300">{formatUsd(row.liveCfUsd)}</td>
                  <td className="px-4 py-2.5 text-right font-mono font-semibold text-white">
                    {formatBdt(row.liveClientBdt)} <span className="text-[10px] text-slate-400">({formatUsd(row.liveClientUsd)})</span>
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono font-semibold text-emerald-300">
                    {formatBdt(row.profitBdt)} ({row.marginPct}%)
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Platform Guarantees: Auto Quality, No Lag, SFU Capabilities */}
      <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-3">
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5">
          <div className="flex items-center gap-2 text-xs font-bold text-indigo-300">
            <Tv size={15} />
            <span>Auto Adaptive Quality</span>
          </div>
          <p dir={guideDir} className="mt-1.5 text-[11px] leading-relaxed text-slate-300">
            {tGuide(
              'ভিডিও একবার ইন্টারকানেক্টেড গ্লোবাল ও লোকাল ক্লাউড সার্ভার নেটওয়ার্কে আপলোড করলে আমাদের সার্ভারে কোনো ভিডিও কাটা বা কনভার্ট হয় না। আমাদের প্ল্যাটফর্মেই অটো HLS/DASH (360p/480p/720p/1080p) বানায়—স্টুডেন্টের নেটওয়ার্ক অনুযায়ী কোয়ালিটি নিজেই অ্যাডজাস্ট হয়।',
              'Once uploaded to the global edge media network, adaptive HLS/DASH (360p/480p/720p/1080p) streams are generated automatically and adjust to each student’s connection.',
            )}
          </p>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5">
          <div className="flex items-center gap-2 text-xs font-bold text-emerald-300">
            <Gauge size={15} />
            <span>Low-Latency Playback</span>
          </div>
          <p dir={guideDir} className="mt-1.5 text-[11px] leading-relaxed text-slate-300">
            {tGuide(
              'আমাদের ইন্টারকানেক্টেড গ্লোবাল ও লোকাল ক্লাউড সার্ভার নেটওয়ার্কে ৯৫% ইউজারের জন্য টার্গেট ল্যাটেন্সি <50ms। Simulcast ও Adaptive Bitrate থাকায় দুর্বল ৩জি/৪জি মোবাইলেও ভিডিও বাফার না হয়ে মসৃণভাবে চলে।',
              'Our interconnected global edge network targets <50ms latency for nearby users. Simulcast and adaptive bitrate keep playback smooth even on slower mobile networks.',
            )}
          </p>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3.5">
          <div className="flex items-center gap-2 text-xs font-bold text-cyan-300">
            <ShieldCheck size={15} />
            <span>Live Video &amp; Security</span>
          </div>
          <p dir={guideDir} className="mt-1.5 text-[11px] leading-relaxed text-slate-300">
            {tGuide(
              'একসাথে ২০+ জন লাইভ ভিডিও কলে কথা বলা, স্ক্রিন শেয়ার, পোল, চ্যাট ও স্টেজ রিকোয়েস্ট সাপোর্ট করে। Signed Token ছাড়া কোনো স্টুডেন্ট ভিডিও দেখতে বা লাইভে জয়েন করতে পারবে না।',
              'Supports interactive group video calls, screen share, polls, chat, and stage requests. Signed tokens prevent unauthorized playback or live-session access.',
            )}
          </p>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] text-slate-500">
        <span className="inline-flex items-center gap-1"><Activity size={11} /> interconnected global and local cloud server network Ingress/Encoding: Free</span>
        <span>·</span>
        <span>Video Storage: $5 / 1,000 min/mo</span>
        <span>·</span>
        <span>Video Delivery: $1 / 1,000 min</span>
        <span>·</span>
        <span>Live A/V: $0.002/min (10k free/mo)</span>
      </div>
    </section>
  );
}
