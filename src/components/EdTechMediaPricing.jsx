import { useMemo, useState } from 'react';
import {
  Check,
  HardDrive,
  Infinity as InfinityIcon,
  Loader2,
  Radio,
  Sparkles,
  Users,
  Video,
} from 'lucide-react';
import {
  DEFAULT_LIVE_TOPUP_PACKAGES,
  EDTECH_R2_STORAGE_PLANS,
  LIVE_CLASS_RATE,
  LIVE_TOPUP_MAX_MINUTES,
  LIVE_TOPUP_MIN_MINUTES,
  USD_TO_BDT_RATE,
  bdtToUsd,
  computeLiveTopupAmount,
  formatBdt,
  formatUsd,
  roundPlainBdt,
  usdToBdt,
} from '../lib/pricingCatalog.js';
import { useLanguage } from '../context/LanguageContext.jsx';

function resolveStoragePrice(plan, pricingMap = {}) {
  const override = pricingMap?.[plan.id];
  if (!override || typeof override !== 'object') {
    return {
      priceBdt: plan.priceBdt,
      priceUsd: plan.priceUsd,
      available: true,
    };
  }
  const currency = String(override.currency || 'BDT').toUpperCase();
  const hasUsd = Number.isFinite(Number(override.price_usd));
  const hasBdt = Number.isFinite(Number(override.price_bdt));
  if (hasUsd && hasBdt) {
    return {
      priceBdt: roundPlainBdt(override.price_bdt),
      priceUsd: Math.max(0, Number(override.price_usd)),
      available: override.available !== false && override.visible !== false,
    };
  }
  if (currency === 'USD') {
    const usd = Math.max(0, Number(override.price ?? plan.priceUsd));
    return {
      priceBdt: usdToBdt(usd),
      priceUsd: usd,
      available: override.available !== false && override.visible !== false,
    };
  }
  const bdt = roundPlainBdt(override.price ?? plan.priceBdt);
  return {
    priceBdt: bdt,
    priceUsd: bdtToUsd(bdt),
    available: override.available !== false && override.visible !== false,
  };
}

export default function EdTechMediaPricing({
  variant = 'landing',
  streamEnabled = false,
  storagePricingMap = {},
  liveRate = null,
  livePackages = null,
  busyStorageId = '',
  busyLiveTopup = false,
  onBuyStorage,
  onTopUpLive,
}) {
  const { t, tGuide, guideDir } = useLanguage();
  const [liveParticipants, setLiveParticipants] = useState(LIVE_CLASS_RATE.defaultStudents);
  const [liveDurationMins, setLiveDurationMins] = useState(LIVE_CLASS_RATE.defaultDurationMins);

  const rateBdt = Number.isFinite(Number(liveRate?.bdt_per_participant_min)) && Number(liveRate?.bdt_per_participant_min) > 0
    ? Number(liveRate.bdt_per_participant_min)
    : LIVE_CLASS_RATE.bdtPerParticipantMin;
  const rateUsd = Number.isFinite(Number(liveRate?.usd_per_participant_min)) && Number(liveRate?.usd_per_participant_min) > 0
    ? Number(liveRate.usd_per_participant_min)
    : LIVE_CLASS_RATE.usdPerParticipantMin;
  const maxViewers = LIVE_CLASS_RATE.maxViewers;
  const maxSpeakers = LIVE_CLASS_RATE.maxSpeakers;

  // Every quick pack calculates strictly from the canonical rate (editable from SuperAdmin).
  const packages = useMemo(() => {
    const list = Array.isArray(livePackages) && livePackages.length > 0
      ? livePackages
      : DEFAULT_LIVE_TOPUP_PACKAGES;
    return list.map((pack) => {
      const mins = Math.max(0, Math.round(Number(pack.minutes) || 0));
      const priced = computeLiveTopupAmount(mins, {
        usd_per_participant_min: rateUsd,
        bdt_per_participant_min: rateBdt,
      });
      return {
        ...pack,
        minutes: mins,
        price: priced.usd,
        price_bdt: priced.bdt,
      };
    });
  }, [livePackages, rateUsd, rateBdt]);

  const [topupMode, setTopupMode] = useState('exact'); // 'exact' | 'pack' | 'custom'
  const [selectedLivePackId, setSelectedLivePackId] = useState(() => packages[0]?.id || 'live-600');
  const [customMinutesInput, setCustomMinutesInput] = useState('1000');

  const participantMins = Math.max(0, Math.round(liveParticipants)) * Math.max(0, Math.round(liveDurationMins));
  const exactPriced = computeLiveTopupAmount(participantMins, {
    usd_per_participant_min: rateUsd,
    bdt_per_participant_min: rateBdt,
  });
  const estBdt = exactPriced.bdt;
  const estUsd = exactPriced.usd;

  const isCompact = variant === 'billing';
  const activePack = packages.find((p) => p.id === selectedLivePackId) || packages[0] || DEFAULT_LIVE_TOPUP_PACKAGES[0];
  const activePackId = activePack?.id || 'live-600';

  const parsedCustomMins = Math.round(Number(customMinutesInput) || 0);
  const customPriced = computeLiveTopupAmount(parsedCustomMins, {
    usd_per_participant_min: rateUsd,
    bdt_per_participant_min: rateBdt,
  });

  const selectedTopupMinutes = topupMode === 'exact'
    ? participantMins
    : topupMode === 'custom'
      ? parsedCustomMins
      : activePack.minutes;
  const selectedTopupPrice = topupMode === 'exact'
    ? exactPriced
    : topupMode === 'custom'
      ? customPriced
      : { minutes: activePack.minutes, usd: activePack.price, bdt: activePack.price_bdt };
  const topupBelowMin = selectedTopupMinutes < LIVE_TOPUP_MIN_MINUTES;
  const topupAboveMax = selectedTopupMinutes > LIVE_TOPUP_MAX_MINUTES;
  const topupInvalid = topupBelowMin || topupAboveMax;

  const formatBdtClean = (val) => `৳${Number(val) % 1 === 0 ? Number(val).toLocaleString() : Number(val).toFixed(2)}`;

  return (
    <section
      className={`w-full rounded-2xl border border-slate-700/80 bg-slate-950/90 text-slate-100 shadow-2xl ${
        isCompact ? 'mt-8 p-5' : 'mt-6 p-5 sm:p-6'
      }`}
      aria-labelledby="edtech-media-heading"
    >
      <div className="border-b border-slate-800 pb-4">
        <p className="text-xs font-semibold uppercase tracking-wider text-sky-300">
          EdTech Media &amp; Live Class Pricing
        </p>
        <h3 id="edtech-media-heading" dir={guideDir} className="mt-1 text-lg font-bold text-white sm:text-xl">
          {t('edtech.mediaSubtitle', 'Simple, standalone plans for Recorded Video Storage and Live Classrooms.')}
        </h3>
        <p dir={guideDir} className="mt-1 text-xs leading-relaxed text-slate-400">
          {tGuide(
            `প্রতিটি প্ল্যান আলাদাভাবে নিন—কোনো combined বিল নেই। ১ ডলার = ৳${USD_TO_BDT_RATE}।`,
            `Purchase each plan separately — no combined bill. 1 USD = ৳${USD_TO_BDT_RATE}.`,
          )}
        </p>
      </div>

      {/* 1. TOP — Recorded Video Upload Storage (3 separate cards, each with own Pay / Activate button) */}
      <div className="mt-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <HardDrive size={17} className="text-emerald-400" />
            <span>Recorded Video Upload Storage</span>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
            <InfinityIcon size={14} />
            <span>Unlimited Students · Unlimited Views · No View Limit</span>
          </span>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {EDTECH_R2_STORAGE_PLANS.map((plan) => {
            const resolved = resolveStoragePrice(plan, storagePricingMap);
            const busy = busyStorageId === plan.id;
            const featured = plan.storageGb === 50;
            return (
              <div
                key={plan.id}
                className={`flex flex-col justify-between rounded-xl border p-4 transition ${
                  featured
                    ? 'border-emerald-400/60 bg-emerald-950/20'
                    : 'border-slate-700/80 bg-slate-900/70 hover:border-emerald-400/50'
                }`}
              >
                <div>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-base font-extrabold text-white">{plan.label} Storage</span>
                    <span className="text-[11px] font-medium text-slate-400">/ month</span>
                  </div>

                  <div className="mt-3 flex items-baseline gap-2">
                    <span className="text-2xl font-black tracking-tight text-emerald-300">
                      {formatBdt(resolved.priceBdt)}
                    </span>
                    <span className="text-xs font-medium text-slate-400">
                      (~{formatUsd(resolved.priceUsd)} / mo)
                    </span>
                  </div>

                  <ul className="mt-3 space-y-1.5 text-xs text-slate-300">
                    <li className="flex items-center gap-2">
                      <Check size={14} className="shrink-0 text-emerald-400" />
                      <span>Unlimited Students</span>
                    </li>
                    <li className="flex items-center gap-2">
                      <Check size={14} className="shrink-0 text-emerald-400" />
                      <span>Unlimited Views</span>
                    </li>
                    <li className="flex items-center gap-2">
                      <Check size={14} className="shrink-0 text-emerald-400" />
                      <span>No View Limit</span>
                    </li>
                    <li className="flex items-center gap-2">
                      <Check size={14} className="shrink-0 text-emerald-400" />
                      <span>Direct video &amp; thumbnail uploads</span>
                    </li>
                  </ul>
                </div>

                {onBuyStorage ? (
                  <button
                    type="button"
                    disabled={busy || !resolved.available}
                    onClick={() => onBuyStorage(plan.id)}
                    className="mt-4 inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-emerald-500 px-3.5 py-2.5 text-xs font-extrabold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {busy && <Loader2 size={14} className="animate-spin" />}
                    <span>
                      {!resolved.available
                        ? 'Unavailable'
                        : busy
                          ? 'Creating invoice…'
                          : `Pay / Activate · ${formatBdt(resolved.priceBdt)}`}
                    </span>
                  </button>
                ) : (
                  <div className="mt-4 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-center text-xs font-semibold text-emerald-200">
                    Available inside Service &amp; Billing
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* 2. MIDDLE (above Coming Soon!) — Live Class (Zoom-style In-App Live Classroom) */}
      <div className="mt-6 rounded-xl border border-sky-500/35 bg-slate-900/75 p-4 sm:p-5">
        <div className="flex flex-col gap-3 border-b border-slate-800 pb-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2 text-sm font-bold text-white sm:text-base">
              <Radio size={17} className="text-sky-400" />
              <span>Live Class (Zoom-style In-App Live Classroom)</span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">
              Viewers are unlimited — you are billed only for actual <strong className="text-slate-200">participants × minutes</strong> stayed.
              Up to <strong className="text-slate-200">{maxSpeakers} active speakers</strong> on camera/mic at once (additional attendees join as interactive viewers with chat, polls &amp; stage requests).
            </p>
          </div>
          <div className="shrink-0 rounded-xl border border-sky-400/35 bg-sky-500/10 px-4 py-2 text-left sm:text-right">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-sky-300">Single Unified Rate</div>
            <div className="mt-0.5 text-lg font-black text-white">
              ৳{rateBdt.toFixed(2)} <span className="text-xs font-semibold text-slate-300">/ জন / মিনিট</span>
            </div>
            <div className="text-[11px] font-mono text-sky-200">
              ${rateUsd.toFixed(4)} / participant-minute
            </div>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Interactive Estimator (up to 5,000 concurrent viewers) */}
          <div className="space-y-4 lg:col-span-7">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="block">
                <div className="mb-1.5 flex items-center justify-between text-xs text-slate-300">
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <Users size={13} className="text-sky-400" />
                    Concurrent Students / Viewers
                  </span>
                  <span className="font-mono font-bold text-white">{liveParticipants.toLocaleString()}</span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={maxViewers}
                  step={1}
                  value={Math.min(Math.max(liveParticipants, 1), maxViewers)}
                  onChange={(e) => setLiveParticipants(Number(e.target.value))}
                  className="w-full accent-sky-400"
                />
                <div className="mt-2 flex items-center gap-2">
                  <input
                    type="number"
                    min={1}
                    max={maxViewers}
                    value={liveParticipants}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setLiveParticipants(Number.isFinite(val) ? Math.min(Math.max(Math.round(val), 1), maxViewers) : 1);
                    }}
                    className="w-28 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-white focus:border-sky-400 focus:outline-none"
                  />
                  <span className="text-[11px] text-slate-400">Up to {maxViewers.toLocaleString()} viewers (unlimited scale)</span>
                </div>
              </label>

              <label className="block">
                <div className="mb-1.5 flex items-center justify-between text-xs text-slate-300">
                  <span className="font-medium">Class Duration</span>
                  <span className="font-mono font-bold text-white">{liveDurationMins} min</span>
                </div>
                <input
                  type="range"
                  min={15}
                  max={240}
                  step={15}
                  value={Math.min(Math.max(liveDurationMins, 15), 240)}
                  onChange={(e) => setLiveDurationMins(Number(e.target.value))}
                  className="w-full accent-sky-400"
                />
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {[30, 60, 90, 120].map((mins) => (
                    <button
                      key={mins}
                      type="button"
                      onClick={() => setLiveDurationMins(mins)}
                      className={`cursor-pointer rounded-md border px-2 py-1 text-[11px] font-semibold transition ${
                        liveDurationMins === mins
                          ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                          : 'border-slate-700 bg-slate-950 text-slate-400 hover:border-slate-500 hover:text-white'
                      }`}
                    >
                      {mins}m
                    </button>
                  ))}
                </div>
              </label>
            </div>

            <div className="rounded-lg border border-slate-800 bg-slate-950/80 px-3.5 py-3 text-xs text-slate-300">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  <strong className="font-mono text-white">{liveParticipants.toLocaleString()}</strong> students ×{' '}
                  <strong className="font-mono text-white">{liveDurationMins}</strong> min ={' '}
                  <strong className="font-mono text-sky-300">{participantMins.toLocaleString()}</strong> participant-minutes
                </span>
                <span className="font-mono text-base font-black text-emerald-300">
                  ৳{estBdt % 1 === 0 ? estBdt.toLocaleString() : estBdt.toFixed(2)}{' '}
                  <span className="text-[11px] font-medium text-slate-400">({formatUsd(estUsd)})</span>
                </span>
              </div>
              <p className="mt-1.5 text-[11px] text-slate-400">
                Example: 10 students × 60 min = 600 participant-minutes = ৳{Math.round(600 * rateBdt).toLocaleString()}. Creating a room deducts 0 credits until participants actually join.
              </p>
            </div>
          </div>

          {/* Standalone Top Up Live Credits CTA */}
          <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-950/75 p-4 lg:col-span-5">
            <div>
              <div className="text-xs font-bold uppercase tracking-wider text-sky-300">Prepaid Live Credits</div>
              <p className="mt-1 text-xs text-slate-400">
                Top up anytime — every pack &amp; custom amount uses the exact rate ({formatUsd(rateUsd)} / {formatBdtClean(rateBdt)} per participant-min).
              </p>

              <div className="mt-3 space-y-2">
                {/* Dynamic Exact Amount synced live with left-side sliders */}
                <button
                  type="button"
                  onClick={() => setTopupMode('exact')}
                  className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left text-xs transition ${
                    topupMode === 'exact'
                      ? 'border-emerald-400 bg-emerald-500/15 text-white'
                      : 'border-slate-700 bg-slate-900/70 text-slate-300 hover:border-slate-500'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="font-bold text-emerald-200">Top Up Exact Amount</div>
                    <div className="mt-0.5 text-[11px] text-slate-300">
                      {liveParticipants.toLocaleString()} × {liveDurationMins} = {participantMins.toLocaleString()} min
                    </div>
                  </div>
                  <div className="shrink-0 text-right font-mono leading-tight">
                    <div className="font-extrabold text-emerald-300">{formatBdtClean(estBdt)}</div>
                    <div className="text-[11px] text-slate-400">({formatUsd(estUsd)})</div>
                  </div>
                </button>

                {/* Aligned quick packs */}
                {packages.map((pack) => {
                  const selected = topupMode === 'pack' && pack.id === activePackId;
                  return (
                    <button
                      key={pack.id}
                      type="button"
                      onClick={() => {
                        setTopupMode('pack');
                        setSelectedLivePackId(pack.id);
                      }}
                      className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs transition ${
                        selected
                          ? 'border-sky-400 bg-sky-500/15 text-white'
                          : 'border-slate-700 bg-slate-900/70 text-slate-300 hover:border-slate-500'
                      }`}
                    >
                      <span className="font-semibold">{pack.minutes.toLocaleString()} min</span>
                      <span className="shrink-0 font-mono font-bold text-emerald-300">
                        {formatBdtClean(pack.price_bdt)}{' '}
                        <span className="text-[11px] font-medium text-slate-400">({formatUsd(pack.price)})</span>
                      </span>
                    </button>
                  );
                })}

                {/* Custom minutes input */}
                <div
                  onClick={() => setTopupMode('custom')}
                  className={`rounded-lg border px-3 py-2 text-xs transition ${
                    topupMode === 'custom'
                      ? 'border-sky-400 bg-sky-500/15 text-white'
                      : 'border-slate-700 bg-slate-900/70 text-slate-300 hover:border-slate-500'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="live-custom-minutes" className="font-semibold">Custom minutes</label>
                    <span className="font-mono font-bold text-emerald-300">
                      {formatBdtClean(customPriced.bdt)}{' '}
                      <span className="text-[11px] font-medium text-slate-400">({formatUsd(customPriced.usd)})</span>
                    </span>
                  </div>
                  <input
                    id="live-custom-minutes"
                    type="number"
                    min={LIVE_TOPUP_MIN_MINUTES}
                    max={LIVE_TOPUP_MAX_MINUTES}
                    step={50}
                    value={customMinutesInput}
                    onFocus={() => setTopupMode('custom')}
                    onChange={(e) => {
                      setTopupMode('custom');
                      setCustomMinutesInput(e.target.value);
                    }}
                    placeholder={`Min ${LIVE_TOPUP_MIN_MINUTES} min`}
                    className="mt-1.5 w-full rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-white focus:border-sky-400 focus:outline-none"
                  />
                </div>
              </div>

              {topupBelowMin && (
                <p role="alert" className="mt-2 text-[11px] text-amber-300">
                  Minimum top-up is {LIVE_TOPUP_MIN_MINUTES.toLocaleString()} participant-minutes.
                </p>
              )}
              {topupAboveMax && (
                <p role="alert" className="mt-2 text-[11px] text-amber-300">
                  Maximum top-up per invoice is {LIVE_TOPUP_MAX_MINUTES.toLocaleString()} participant-minutes.
                </p>
              )}
            </div>

            {onTopUpLive ? (
              <button
                type="button"
                disabled={busyLiveTopup || topupInvalid}
                onClick={() => {
                  if (topupMode === 'pack') {
                    onTopUpLive({ mode: 'pack', package_id: activePackId, minutes: activePack.minutes });
                  } else {
                    onTopUpLive({ mode: topupMode, minutes: selectedTopupMinutes });
                  }
                }}
                className="mt-4 inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-sky-400 px-3.5 py-2.5 text-xs font-extrabold text-slate-950 transition hover:bg-sky-300 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busyLiveTopup && <Loader2 size={14} className="animate-spin" />}
                <span>
                  {busyLiveTopup
                    ? 'Creating invoice…'
                    : `Top Up Live Credits · ${selectedTopupMinutes.toLocaleString()} min · ${formatBdtClean(selectedTopupPrice.bdt)} (${formatUsd(selectedTopupPrice.usd)})`}
                </span>
              </button>
            ) : (
              <div className="mt-4 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-center text-xs font-semibold text-sky-200">
                Top up anytime inside Service &amp; Billing
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 3. BOTTOM — Adaptive Streaming (Coming Soon) */}
      <div
        className={`mt-5 rounded-xl border border-slate-800 bg-slate-900/40 p-4 ${
          streamEnabled ? 'opacity-95' : 'opacity-60'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-200">
            <Video size={16} className="text-slate-400" />
            <span>Adaptive Streaming</span>
            <span className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-200">
              <Sparkles size={11} />
              {streamEnabled ? 'Beta' : 'Coming Soon'}
            </span>
          </div>
          <span className="text-[11px] font-medium text-slate-400">Excluded from today&apos;s billing</span>
        </div>
        <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
          Automatic multi-resolution playback (360p / 480p / 720p / 1080p) will be available here in an upcoming release.
          Use <strong className="text-slate-200">Recorded Video Upload Storage</strong> above today with unlimited students and unlimited views.
        </p>
      </div>
    </section>
  );
}
