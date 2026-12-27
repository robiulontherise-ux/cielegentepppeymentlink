// Login-code email for No-Code sites.
// Gmail strips <script> and ignores most <style> blocks, so this card is
// table-based with inline styles only: the code lives in a plain
// `user-select: all` box that users can long-press to copy, plus a
// plain-text fallback for clients that block HTML.

const FONT_STACK = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO_STACK = "'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace";

function escHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// `intent` keeps one card design for every No-Code flow:
//   'signup' -> confirm the email before choosing a password
//   'reset'  -> reset a forgotten password
//   default  -> sign in with an email code
const INTENT_COPY = {
  signup: {
    subject: (hostname) => `Sign-up code for ${hostname}`,
    title: (hostname) => `Confirm your email for ${hostname}`,
    lead: (hostname, brand, ttl) => `Use the code below to finish creating your ${hostname} account${brand ? ` (brand ${brand})` : ''}. It expires in ${ttl} minutes.`,
    textLead: (hostname, ttl) => `Enter this code on the ${hostname} sign-up page to confirm your email. It expires in ${ttl} minutes.`,
    eyebrow: 'Social Agent Sign Up',
  },
  reset: {
    subject: (hostname) => `Password reset code for ${hostname}`,
    title: (hostname) => `Reset your ${hostname} password`,
    lead: (hostname, brand, ttl) => `Use the code below to choose a new password${brand ? ` for brand ${brand}` : ''}. It expires in ${ttl} minutes.`,
    textLead: (hostname, ttl) => `Enter this code on the ${hostname} reset page to choose a new password. It expires in ${ttl} minutes.`,
    eyebrow: 'Social Agent Password Reset',
  },
  signin: {
    subject: (hostname) => `Login code for ${hostname}`,
    title: (hostname) => `Login code for ${hostname}`,
    lead: (hostname, brand, ttl) => `Use the code below to sign in${brand ? ` to brand ${brand}` : ''}. It expires in ${ttl} minutes.`,
    textLead: (hostname, ttl) => `Enter this code on the ${hostname} sign-in page. It expires in ${ttl} minutes.`,
    eyebrow: 'Social Agent Login',
  },
};

export function buildNoCodeLoginEmail({ code, hostname, brandCode = '', brandName = '', ttlMinutes = 10, intent = 'signin' }) {
  const host = escHtml(hostname);
  const digits = escHtml(code);
  const brandCodeText = typeof brandCode === 'string' ? brandCode.trim() : '';
  const brandLabel = typeof brandName === 'string' ? brandName.trim() : '';
  // The lead/footer show the client's Brand Name when known, else the brand code.
  const brand = brandLabel || brandCodeText;
  const copy = INTENT_COPY[intent] || INTENT_COPY.signin;
  const subject = brandLabel
    ? `${copy.subject(hostname).replace(/ for .*$/, '')} for ${brandLabel} (${hostname})`
    : copy.subject(hostname);
  const text = [
    copy.title(hostname),
    '',
    `Your 6-digit verification code is: ${code}`,
    '',
    copy.textLead(hostname, ttlMinutes),
    'Tap and hold the code to copy it (email apps block one-tap copy buttons).',
    '',
    'If you did not request this code, you can safely ignore this email.',
    'Never share this code with anyone — we will never ask you for it.',
  ].join('\n');

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><meta name="color-scheme" content="light" /><title>${host}</title></head>
<body style="margin:0;padding:0;background:#f2f4f7;-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;color:transparent;">Your ${host} verification code is ${digits}. It expires in ${ttlMinutes} minutes.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f2f4f7;">
<tr><td align="center" style="padding:28px 14px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:420px;background:#ffffff;border:1px solid #e4e7ec;border-radius:16px;">
<tr><td style="padding:22px 24px 0 24px;font-family:${FONT_STACK};">
<div style="font-size:11px;line-height:16px;letter-spacing:1.4px;text-transform:uppercase;font-weight:700;color:#10b981;">${escHtml(brandLabel ? `${brandLabel} · ${copy.eyebrow}` : copy.eyebrow)}</div>
<div style="padding-top:8px;font-size:19px;line-height:26px;font-weight:700;color:#101828;">${escHtml(copy.title(hostname))}</div>
<div style="padding-top:6px;font-size:13px;line-height:20px;color:#475467;">${escHtml(copy.lead(hostname, brand, ttlMinutes))}</div>
</td></tr>
<tr><td style="padding:16px 24px 0 24px;">
<div style="background:#f9fafb;border:1px solid #d0d5dd;border-radius:12px;padding:18px 10px;text-align:center;">
<div style="font-family:${MONO_STACK};font-size:32px;line-height:38px;font-weight:700;letter-spacing:6px;color:#101828;-webkit-user-select:all;user-select:all;">${digits}</div>
</div>
</td></tr>
<tr><td style="padding:10px 24px 0 24px;font-family:${FONT_STACK};font-size:12px;line-height:18px;color:#667085;text-align:center;">
Tap and hold the code above, then choose <strong style="color:#344054;">Copy</strong>. Email apps block one-tap copy buttons.
</td></tr>
<tr><td style="padding:18px 24px 0 24px;font-family:${FONT_STACK};font-size:12px;line-height:18px;color:#667085;">
If you did not request this code, you can safely ignore this email.<br />Never share this code with anyone — we will never ask you for it.
</td></tr>
<tr><td style="padding:16px 24px 22px 24px;font-family:${FONT_STACK};font-size:11px;line-height:16px;color:#98a2b3;border-top:1px solid #f2f4f7;">
Sent by ${escHtml(brandLabel || 'Social Agent')} for ${host}. This code is valid for ${ttlMinutes} minutes and can be used once.
</td></tr>
</table>
</td></tr>
</table>
</body></html>`;

  return { subject, text, html };
}
