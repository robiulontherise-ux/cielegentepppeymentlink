// Pure canonical metadata & faithful inline SVG brand marks for Bangladesh local
// payment gateways. Zero framework / Cloudflare / Node dependencies so checkout-worker
// server-rendered HTML pages and unit tests share one authoritative source.

export const LOCAL_GATEWAY_PROVIDERS = Object.freeze(['sslcommerz', 'shurjopay', 'aamarpay']);

export const LOCAL_GATEWAY_META = Object.freeze({
  sslcommerz: Object.freeze({
    id: 'sslcommerz',
    name: 'SSLCommerz',
    displayName: 'SSLCommerz',
    payLabel: 'Pay with SSLCommerz',
    badge: 'Cards · MFS · NetBanking',
    accent: 'blue',
  }),
  shurjopay: Object.freeze({
    id: 'shurjopay',
    name: 'ShurjoPay',
    displayName: 'shurjoPay',
    payLabel: 'Pay with shurjoPay',
    badge: 'BD Cards & MFS PGW',
    accent: 'emerald',
  }),
  aamarpay: Object.freeze({
    id: 'aamarpay',
    name: 'AamarPay',
    displayName: 'aamarPay',
    payLabel: 'Pay with aamarPay',
    badge: 'BD Cards & MFS PGW',
    accent: 'amber',
  }),
});

export function normalizeCanonicalLocalGateway(raw) {
  const value = String(raw || '').trim().toLowerCase();
  return LOCAL_GATEWAY_PROVIDERS.includes(value) ? value : '';
}

export function getLocalGatewayMeta(raw) {
  const id = normalizeCanonicalLocalGateway(raw);
  return id ? LOCAL_GATEWAY_META[id] : null;
}

export function buildLocalGatewayCallbackUrls(origin, providerRaw, brandCode = '') {
  const provider = normalizeCanonicalLocalGateway(providerRaw);
  const base = String(origin || 'https://checkout.socialagent.site').replace(/\/+$/, '');
  if (!provider) return null;
  const brand = String(brandCode || '').trim();
  const qs = brand ? `?brand=${encodeURIComponent(brand)}` : '';
  return {
    provider,
    callback_url: `${base}/api/gateway/${provider}/callback${qs}`,
    ipn_url: `${base}/api/gateway/${provider}/ipn${qs}`,
  };
}

// Faithful inline vector brand marks matching official SSLCommerz, shurjoPay, and aamarPay logos.
// Rendered inside a clean white rounded badge so contrast is razor-sharp in both light and dark modes.
export function getLocalGatewaySvgMarkup(rawProvider, { className = 'gw-svg' } = {}) {
  const id = normalizeCanonicalLocalGateway(rawProvider);
  const cls = String(className || 'gw-svg').replace(/[^a-zA-Z0-9_\-\s]/g, '');

  if (id === 'sslcommerz') {
    // Deep royal blue slightly tilted pill (#1D5AA8), bold white geometric lowercase "sslcommerz"
    // with the signature diagonal double-arrow cutout inside the "z".
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 264 60" class="${cls}" role="img" aria-label="SSLCommerz">
  <g transform="rotate(1.1 132 30)">
    <rect x="4" y="6" width="256" height="48" rx="11" fill="#1D5AA8"/>
    <g fill="#FFFFFF">
      <path d="M19 21.5h16.5v4.5H24.2v1.8h11.3v10.2H19v-4.5h11.3v-1.8H19V21.5z"/>
      <path d="M39 21.5h16.5v4.5H44.2v1.8h11.3v10.2H39v-4.5h11.3v-1.8H39V21.5z"/>
      <rect x="59" y="19.5" width="6.2" height="18.5" rx="0.8"/>
      <path d="M69.5 21.5h16.5v4.5H75v7.5h11v4.5H69.5V21.5z"/>
      <path fill-rule="evenodd" d="M89.8 21.5h17V38h-17V21.5zm5.5 4.4v7.7h6v-7.7h-6z"/>
      <path d="M110.8 21.5h25.4V38h-5.3V26.2h-4.7V38H121V26.2h-4.7V38h-5.5V21.5z"/>
      <path d="M140.2 21.5h25.4V38h-5.3V26.2h-4.7V38h-5.2V26.2h-4.7V38h-5.5V21.5z"/>
      <path fill-rule="evenodd" d="M169.8 21.5h17v10h-11.5v2.1h11.5V38h-17V21.5zm5.5 4.1v2.2h6v-2.2h-6z"/>
      <path d="M190.8 21.5h15.2v4.6h-9.7V38h-5.5V21.5z"/>
      <path fill-rule="evenodd" d="M210 21.5h22V38h-22V21.5zm3.8 3.6h14.4v9.3h-14.4v-9.3z"/>
    </g>
    <rect x="213.8" y="25.1" width="14.4" height="9.3" fill="#1D5AA8"/>
    <path d="M215.2 26.2h7.6l-4.6 5.2 3.4-.5-5 3.4-.3-4.6 1.9 1.1 2.1-2.5h-5.1z" fill="#FFFFFF"/>
    <path d="M226.8 33.4h-7.4l4.5-5.1-3.3.5 4.9-3.4.3 4.5-1.9-1.1-2 2.4h4.9z" fill="#FFFFFF"/>
  </g>
</svg>`;
  }

  if (id === 'shurjopay') {
    // Clean lowercase geometric "shurjo" (#3B3276 indigo-violet) + "Pay" (#24964B emerald)
    // paired with outlined emerald green hand holding a tilted payment card.
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 246 66" class="${cls}" role="img" aria-label="shurjoPay">
  <text x="8" y="43" font-family="'Segoe UI','Helvetica Neue',Arial,sans-serif" font-size="33" font-weight="400" letter-spacing="-0.8" fill="#3B3276">shurjo</text>
  <text x="103" y="43" font-family="'Segoe UI','Helvetica Neue',Arial,sans-serif" font-size="34" font-weight="400" letter-spacing="-0.5" fill="#24964B">Pay</text>
  <g transform="translate(158 6)" fill="none" stroke="#24964B" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
    <rect x="27" y="4" width="44" height="27" rx="3.5" transform="rotate(-18 49 17.5)" fill="#FFFFFF" stroke="#24964B" stroke-width="2.1"/>
    <line x1="27" y1="12" x2="69" y2="12" stroke="#24964B" stroke-width="2" transform="rotate(-18 49 17.5)"/>
    <path d="M4 47c7-6 9-12 10-20 1-7 6-12 13-12 6 0 11 2 16 2"/>
    <path d="M22 25c4-3 10-3 13 0 3 3 1 8-4 10l-9 3" fill="#FFFFFF"/>
    <path d="M35 28c6 0 13-2 17-3 3-.8 5 1.8 3 4.3-2 2.4-8 4.4-14 5.2"/>
    <path d="M46 34.5c3.5 0 6 2 5 4.8-1 2.7-6 4.2-12 4.6"/>
    <path d="M41 44c2.8.8 4 2.8 2.5 5-1.6 2.3-7.5 3.8-14.5 3.8-6 0-12-.8-18-3.8"/>
    <path d="M18 49c-3.5-1.5-7-1.2-10 .8" stroke-width="1.8" opacity="0.6"/>
  </g>
</svg>`;
  }

  if (id === 'aamarpay') {
    // 5-pointed faceted origami star (#F3921B amber-orange & #3F4246 charcoal) on left
    // + bold italic "aamar" (#3F4246) + "Pay" (#F3921B) + tiny "™"
    // + italic tagline "empowering your business" underneath.
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 264 68" class="${cls}" role="img" aria-label="aamarPay">
  <g transform="translate(8 4)">
    <polygon points="30,2 22.9,20.3 3.4,21.3" fill="#F3921B"/>
    <polygon points="30,2 37.1,20.3 56.6,21.3 40.5,24.8" fill="#3F4246"/>
    <polygon points="56.6,21.3 41.4,33.7 46.5,52.7 35.5,35.8" fill="#F3921B"/>
    <polygon points="46.5,52.7 30,42 13.5,52.7 28.5,35.8" fill="#F3921B"/>
    <polygon points="13.5,52.7 18.6,33.7 3.4,21.3 22,28.8" fill="#3F4246"/>
    <polygon points="30,13 33.9,24.2 45.7,24.4 36.2,31.3 39.7,42.5 30,35.8 20.3,42.5 23.8,31.3 14.3,24.4 26.1,24.2" fill="#FFFFFF"/>
  </g>
  <text x="72" y="42" font-family="'Segoe UI','Helvetica Neue',Arial,sans-serif" font-size="38" font-weight="800" font-style="italic" letter-spacing="-1.2" fill="#3F4246">aamar<tspan fill="#F3921B">Pay</tspan></text>
  <text x="241" y="21" font-family="Arial,sans-serif" font-size="9" font-weight="700" fill="#3F4246">TM</text>
  <text x="75" y="57" font-family="'Segoe UI','Helvetica Neue',Arial,sans-serif" font-size="13.2" font-weight="500" font-style="italic" letter-spacing="1.05" fill="#4A4D50">empowering your business</text>
</svg>`;
  }

  return '';
}
