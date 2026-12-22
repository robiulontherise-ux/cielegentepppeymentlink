import { useEffect, useId, useRef, useState } from 'react';

const LOGO_SRC = '/assets/aistudio/image-Photoroom__67__e509f24d.png';

const STAGE_W = 560;
const STAGE_H = 340;
const AGENT = { x: 280, y: 184 };

const PLATFORMS = [
  {
    id: 'messenger',
    name: 'Messenger',
    color: '#0084ff',
    glow: 'rgba(0, 132, 255, 0.55)',
    x: 84,
    y: 112,
    sampleQuestion: 'ভাইয়া, দাম কত? অরিজিনাল হবে তো?',
    side: 'left',
  },
  {
    id: 'whatsapp',
    name: 'WhatsApp',
    color: '#25d366',
    glow: 'rgba(37, 211, 102, 0.55)',
    x: 68,
    y: 236,
    sampleQuestion: 'ডেলিভারি চার্জ কত? আগে পেমেন্ট safe তো?',
    side: 'left',
  },
  {
    id: 'tiktok',
    name: 'TikTok',
    color: '#25f4ee',
    glow: 'rgba(37, 244, 238, 0.5)',
    x: 476,
    y: 112,
    sampleQuestion: 'ভিডিওতে যে প্রোডাক্ট, স্টকে আছে?',
    side: 'right',
  },
  {
    id: 'instagram',
    name: 'Instagram',
    color: '#e1306c',
    glow: 'rgba(225, 48, 108, 0.55)',
    x: 492,
    y: 236,
    sampleQuestion: 'সাইজ আর কালার ক্যাটালগ পাঠান প্লিজ',
    side: 'right',
  },
  {
    id: 'telegram',
    name: 'Telegram',
    color: '#229ed9',
    glow: 'rgba(34, 158, 217, 0.55)',
    x: 280,
    y: 306,
    sampleQuestion: 'কোর্স এক্সেস লিংকটা কীভাবে পাবো?',
    side: 'bottom',
  },
];

const HERO_STEPS = [
  { id: 'message', buttonLabel: '১. মেসেজ', label: 'ধাপ ১/৪: ইনবক্সে মেসেজ এসেছে' },
  { id: 'catalog', buttonLabel: '২. ক্যাটালগ ও গ্যারান্টি', label: 'ধাপ ২/৪: ক্যাটালগ, লিংক ও ৩-রিপোর্ট গ্যারান্টি' },
  { id: 'payment', buttonLabel: '৩. কিনছি ও পেমেন্ট', label: 'ধাপ ৩/৪: কাস্টমার আশ্বস্ত হয়ে পেমেন্ট করল' },
  { id: 'profit', buttonLabel: '৪. সেলার লাভ', label: 'ধাপ ৪/৪: সেলারের Full COD লস বন্ধ' },
];

function SocialIcon({ id, size = 34 }) {
  const uid = useId();
  const igGradId = `sa-ig-${uid}`;
  const msgGradId = `sa-msg-${uid}`;

  if (id === 'tiktok') {
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
        <rect width="48" height="48" rx="12" fill="#010101" />
        <path
          d="M31.6 15.2a7.2 7.2 0 0 1-3.3-5.2h-4.7v19.2a4.3 4.3 0 1 1-3-4.1v-4.9a9.1 9.1 0 1 0 7.7 9V19.6a11.7 11.7 0 0 0 6.8 2.2v-4.6a7.2 7.2 0 0 1-3.5-2z"
          fill="#25F4EE"
          transform="translate(-1.3 -1.1)"
        />
        <path
          d="M31.6 15.2a7.2 7.2 0 0 1-3.3-5.2h-4.7v19.2a4.3 4.3 0 1 1-3-4.1v-4.9a9.1 9.1 0 1 0 7.7 9V19.6a11.7 11.7 0 0 0 6.8 2.2v-4.6a7.2 7.2 0 0 1-3.5-2z"
          fill="#FE2C55"
          transform="translate(1.3 1.1)"
        />
        <path
          d="M31.6 15.2a7.2 7.2 0 0 1-3.3-5.2h-4.7v19.2a4.3 4.3 0 1 1-3-4.1v-4.9a9.1 9.1 0 1 0 7.7 9V19.6a11.7 11.7 0 0 0 6.8 2.2v-4.6a7.2 7.2 0 0 1-3.5-2z"
          fill="#FFFFFF"
        />
      </svg>
    );
  }

  if (id === 'instagram') {
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
        <defs>
          <radialGradient id={igGradId} cx="30%" cy="107%" r="150%">
            <stop offset="0%" stopColor="#fdf497" />
            <stop offset="5%" stopColor="#fdf497" />
            <stop offset="45%" stopColor="#fd5949" />
            <stop offset="60%" stopColor="#d6249f" />
            <stop offset="90%" stopColor="#285AEB" />
          </radialGradient>
        </defs>
        <rect width="48" height="48" rx="12" fill={`url(#${igGradId})`} />
        <rect x="11.5" y="11.5" width="25" height="25" rx="7" fill="none" stroke="#fff" strokeWidth="3.2" />
        <circle cx="24" cy="24" r="6.2" fill="none" stroke="#fff" strokeWidth="3.2" />
        <circle cx="31.8" cy="16.2" r="1.8" fill="#fff" />
      </svg>
    );
  }

  if (id === 'messenger') {
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
        <defs>
          <linearGradient id={msgGradId} x1="0%" y1="100%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#006AFF" />
            <stop offset="55%" stopColor="#00B2FF" />
            <stop offset="100%" stopColor="#A033FF" />
          </linearGradient>
        </defs>
        <circle cx="24" cy="24" r="24" fill={`url(#${msgGradId})`} />
        <path
          d="M24 10c-8.2 0-14.5 5.9-14.5 13.7 0 4.2 1.8 7.8 4.8 10.3v4.7l4.4-2.4c1.7.5 3.4.7 5.3.7 8.2 0 14.5-5.9 14.5-13.6S32.2 10 24 10zm1.5 18.2l-3.7-3.9-7.1 3.9 7.8-8.3 3.7 3.9 7-3.9-7.7 8.3z"
          fill="#fff"
        />
      </svg>
    );
  }

  if (id === 'telegram') {
    return (
      <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
        <circle cx="24" cy="24" r="24" fill="#229ED9" />
        <path
          d="M35.2 14.6L11.8 23.6c-1.6.6-1.6 1.5-.3 1.9l6 1.9 13.9-8.8c.7-.4 1.3-.2.8.3L20.9 29.1l-.4 6.1c.6 0 .9-.3 1.2-.6l3-2.9 6.2 4.6c1.1.6 1.9.3 2.2-1l3.9-18.6c.4-1.6-.6-2.4-1.8-2.1z"
          fill="#fff"
        />
      </svg>
    );
  }

  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      <circle cx="24" cy="24" r="24" fill="#25D366" />
      <path
        d="M24 11.2c-7 0-12.7 5.6-12.7 12.6 0 2.2.6 4.4 1.7 6.3L11.2 37l7.1-1.9c1.8 1 3.7 1.5 5.7 1.5 7 0 12.7-5.6 12.7-12.6S31 11.2 24 11.2zm0 22.8c-1.9 0-3.7-.5-5.3-1.4l-.4-.2-4.2 1.1 1.1-4.1-.3-.4a10.2 10.2 0 0 1-1.6-5.5c0-5.6 4.6-10.2 10.3-10.2 5.7 0 10.3 4.6 10.3 10.2S29.7 34 24 34zm5.6-7.6c-.3-.2-1.8-.9-2.1-1-.3-.1-.5-.2-.7.1-.2.3-.8 1-.9 1.2-.2.2-.3.2-.6.1-1.6-.8-2.7-1.5-3.8-3.3-.3-.5.3-.5.8-1.6.1-.2 0-.4 0-.5l-.9-2.2c-.2-.6-.5-.5-.7-.5h-.6c-.2 0-.5.1-.8.4s-1.1 1-1.1 2.5 1.1 2.9 1.2 3.1c.2.2 2.2 3.3 5.2 4.6 1.9.8 2.7.9 3.7.7.6-.1 1.8-.7 2-1.4.2-.7.2-1.3.2-1.4-.1-.2-.3-.3-.6-.4z"
        fill="#fff"
      />
    </svg>
  );
}

export default function DynamicHeroShowcase() {
  const [step, setStep] = useState(0);
  const [platformIdx, setPlatformIdx] = useState(0);
  const timerRef = useRef(null);
  const activePlatform = PLATFORMS[platformIdx];

  useEffect(() => {
    startAuto();
    return () => clearInterval(timerRef.current);
  }, []);

  function startAuto() {
    clearInterval(timerRef.current);
    timerRef.current = setInterval(() => {
      setStep((prev) => {
        const next = (prev + 1) % HERO_STEPS.length;
        if (next === 0) {
          setPlatformIdx((p) => (p + 1) % PLATFORMS.length);
        }
        return next;
      });
    }, 3600);
  }

  function handleSelectStep(idx) {
    setStep(idx);
    startAuto();
  }

  function handleSelectPlatform(idx) {
    setPlatformIdx(idx);
    setStep(0);
    startAuto();
  }

  const isInbound = step === 0 || step === 2;
  const isOutbound = step === 1;
  const isAllSynced = step === 3;

  const lineStart = isInbound
    ? { x: activePlatform.x, y: activePlatform.y }
    : { x: AGENT.x, y: AGENT.y };
  const lineEnd = isInbound
    ? { x: AGENT.x, y: AGENT.y }
    : { x: activePlatform.x, y: activePlatform.y };
  const activePath = `M ${lineStart.x} ${lineStart.y} L ${lineEnd.x} ${lineEnd.y}`;
  const beamColor = step === 2 || step === 3 ? '#10b981' : isOutbound ? '#22d3ee' : activePlatform.color;

  return (
    <div className="hero-showcase-card" aria-label="Social Agent Live Hub">
      <div className="showcase-top">
        <span className="showcase-badge">🛡️ Zero Full-COD Return Loss</span>
        <span id="step-indicator" className="showcase-step-label">{HERO_STEPS[step].label}</span>
      </div>

      {/* Interactive Radial Hub: Center Social Agent + Surrounding Real Social Platforms */}
      <div className="hub-stage-wrap">
        {/* Floating Live Exchange Bubble (floats inside top of hub on desktop, clean row above hub on mobile) */}
        <div
          key={`bubble-${step}-${activePlatform.id}`}
          className={`hub-live-bubble step-${step} from-${activePlatform.side}`}
          aria-live="polite"
        >
          {step === 0 && (
            <div className="bubble-inner inbound">
              <span className="bubble-sender">
                <SocialIcon id={activePlatform.id} size={16} />
                <span>{activePlatform.name} → Agent</span>
              </span>
              <p>“{activePlatform.sampleQuestion}”</p>
            </div>
          )}

          {step === 1 && (
            <div className="bubble-inner outbound">
              <span className="bubble-sender agent">
                <span>Agent → {activePlatform.name}</span>
              </span>
              <p>🛍️ ক্যাটালগ + 💳 Protected Link · 🛡️ <strong>৩টি রিপোর্টে সেলারের সার্ভিস অফ</strong></p>
            </div>
          )}

          {step === 2 && (
            <div className="bubble-inner paid">
              <span className="bubble-sender paid">
                <SocialIcon id={activePlatform.id} size={16} />
                <span>{activePlatform.name} ✓ পেমেন্ট সম্পন্ন</span>
              </span>
              <p>“ভয় নেই, এখনই কিনছি! ✅” · CAPI Synced</p>
            </div>
          )}

          {step === 3 && (
            <div className="bubble-inner win">
              <span className="bubble-sender win">🎉 ১০০% নিরাপদ সেল!</span>
              <p>অগ্রিম পেমেন্টে <strong>Full COD RTO লস</strong> বন্ধ — ৫টি চ্যানেলই সুরক্ষিত</p>
            </div>
          )}
        </div>

        <div className="radial-hub-stage">
          <svg
            className="hub-connector-svg"
            viewBox={`0 0 ${STAGE_W} ${STAGE_H}`}
            preserveAspectRatio="xMidYMid meet"
            aria-hidden="true"
          >
            <defs>
              <filter id="sa-beam-glow" x="-40%" y="-40%" width="180%" height="180%">
                <feGaussianBlur stdDeviation="3" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {/* Subtle radial rings around center Agent */}
            <circle cx={AGENT.x} cy={AGENT.y} r="72" className="hub-orbit-ring" />
            <circle cx={AGENT.x} cy={AGENT.y} r="134" className="hub-orbit-ring outer" />

            {/* Static connector lines from every social platform to center Agent */}
            {PLATFORMS.map((p) => {
              const highlighted = isAllSynced || p.id === activePlatform.id;
              return (
                <line
                  key={p.id}
                  x1={p.x}
                  y1={p.y}
                  x2={AGENT.x}
                  y2={AGENT.y}
                  className={`hub-line ${highlighted ? 'highlighted' : ''}`}
                  style={{
                    stroke: isAllSynced ? '#10b981' : p.id === activePlatform.id ? beamColor : undefined,
                  }}
                />
              );
            })}

            {/* Animated message transfer packet along active path */}
            {!isAllSynced && (
              <g key={`transfer-${step}-${activePlatform.id}`} filter="url(#sa-beam-glow)">
                <circle r="6" fill={beamColor}>
                  <animateMotion dur="1.15s" repeatCount="indefinite" path={activePath} />
                </circle>
                <circle r="11" fill={beamColor} opacity="0.28">
                  <animateMotion dur="1.15s" repeatCount="indefinite" path={activePath} />
                </circle>
              </g>
            )}

            {/* Step 4: all 5 platforms synced toward center Agent */}
            {isAllSynced && PLATFORMS.map((p, idx) => (
              <circle key={`sync-${p.id}`} r="4.5" fill="#34d399" filter="url(#sa-beam-glow)">
                <animateMotion
                  dur="1.4s"
                  begin={`${idx * 0.2}s`}
                  repeatCount="indefinite"
                  path={`M ${p.x} ${p.y} L ${AGENT.x} ${AGENT.y}`}
                />
              </circle>
            ))}
          </svg>

          {/* Center Social Agent Core */}
          <div className={`hub-agent-core ${isOutbound ? 'replying' : ''} ${isAllSynced ? 'synced' : ''}`}>
            <div className="hub-agent-visual">
              <span className="hub-agent-ring" aria-hidden="true" />
              <div className="hub-agent-logo-wrap">
                <img className="hub-agent-logo" src={LOGO_SRC} alt="Social Agent Logo" />
              </div>
              <span className="hub-live-dot" aria-hidden="true">
                <span className="hub-live-ping" />
                <span className="hub-live-core" />
              </span>
            </div>
            <h1 id="page-title" className="hub-agent-title">Social Agent</h1>
          </div>

          {/* Surrounding Real Social Platform Logo Nodes */}
          {PLATFORMS.map((p, idx) => {
            const isActive = isAllSynced || idx === platformIdx;
            return (
              <button
                key={p.id}
                type="button"
                className={`hub-platform-node ${isActive ? 'active' : ''} ${isAllSynced ? 'synced' : ''}`}
                style={{
                  left: `${(p.x / STAGE_W) * 100}%`,
                  top: `${(p.y / STAGE_H) * 100}%`,
                  '--node-glow': isAllSynced ? 'rgba(16, 185, 129, 0.55)' : p.glow,
                }}
                onClick={() => handleSelectPlatform(idx)}
                aria-label={`${p.name} live message demo`}
                title={p.name}
              >
                <span className="hub-platform-icon">
                  <SocialIcon id={p.id} size={36} />
                </span>
                <span className="hub-platform-label">{p.name}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Compact 4-Step Controls */}
      <div className="showcase-steps-nav">
        {HERO_STEPS.map((item, idx) => (
          <button
            key={item.id}
            type="button"
            className={`step-btn ${step === idx ? 'active' : ''}`}
            onClick={() => handleSelectStep(idx)}
          >
            {item.buttonLabel}
          </button>
        ))}
      </div>
    </div>
  );
}
