import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, Lock, MessageSquareWarning, PhoneCall, ShieldCheck } from 'lucide-react';

const LOCKED_FALLBACK = 'Report submission and priority live support are available only for verified paid invoices.';

function safeHref(url, allowTel = false) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  if (allowTel && /^tel:\+?\d{6,18}$/.test(raw)) return raw;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' ? parsed.toString() : '';
  } catch {
    return '';
  }
}

export default function ReportPage() {
  const [searchParams] = useSearchParams();
  const initialInvoice = searchParams.get('invoice') || searchParams.get('invoice_id') || '';

  const [invoiceId, setInvoiceId] = useState(initialInvoice);
  const [checking, setChecking] = useState(false);
  const [status, setStatus] = useState('idle'); // idle | locked | paid
  const [statusMessage, setStatusMessage] = useState('');
  const [verifiedInvoice, setVerifiedInvoice] = useState('');
  const [alreadyReported, setAlreadyReported] = useState(false);
  const [liveCallUrl, setLiveCallUrl] = useState('');
  const [supportContact, setSupportContact] = useState({ phone: '', whatsapp: '', live_call_url: '' });

  const [description, setDescription] = useState('');
  const [proofFile, setProofFile] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitMsg, setSubmitMsg] = useState({ type: '', text: '' });

  const runLookup = async (rawId) => {
    const id = String(rawId || '').trim();
    setStatus('idle');
    setStatusMessage('');
    setSubmitMsg({ type: '', text: '' });
    setVerifiedInvoice('');
    setLiveCallUrl('');
    setSupportContact({ phone: '', whatsapp: '', live_call_url: '' });
    setAlreadyReported(false);

    if (!id) {
      setStatus('locked');
      setStatusMessage('Please enter a valid Invoice ID.');
      return;
    }

    try {
      setChecking(true);
      const res = await fetch(`/api/support/lookup?invoice_id=${encodeURIComponent(id)}`, {
        method: 'GET',
        credentials: 'omit',
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 429) {
        setStatus('locked');
        setStatusMessage(data.message || 'Too many verification attempts. Please wait a minute and try again.');
        return;
      }
      if (!res.ok || !data.ok || data.eligible !== true) {
        setStatus('locked');
        setStatusMessage(data.message || LOCKED_FALLBACK);
        return;
      }
      setStatus('paid');
      setVerifiedInvoice(String(data.invoice_id || id));
      setAlreadyReported(Boolean(data.already_reported));
      setLiveCallUrl(data.live_call?.eligible ? safeHref(data.live_call.url, false) : '');
      setSupportContact({
        phone: String(data.support_contact?.phone || ''),
        whatsapp: safeHref(data.support_contact?.whatsapp || '', false),
        live_call_url: safeHref(data.support_contact?.live_call_url || '', false),
      });
    } catch {
      setStatus('locked');
      setStatusMessage('Network error while verifying this Invoice ID. Please try again.');
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    if (initialInvoice.trim().length >= 3) {
      void runLookup(initialInvoice.trim());
    }
  }, []);

  const readFileAsDataUrl = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read the proof file.'));
    reader.readAsDataURL(file);
  });

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!verifiedInvoice || status !== 'paid') return;
    const desc = description.trim();
    if (desc.length < 10) {
      setSubmitMsg({ type: 'error', text: 'Please describe the issue in at least 10 characters.' });
      return;
    }
    if (proofFile && proofFile.size > 5 * 1024 * 1024) {
      setSubmitMsg({ type: 'error', text: 'Proof file must be 5 MB or smaller.' });
      return;
    }
    try {
      setSubmitting(true);
      setSubmitMsg({ type: '', text: '' });
      const proofData = proofFile ? await readFileAsDataUrl(proofFile) : '';
      const res = await fetch('/api/support/report', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'omit',
        body: JSON.stringify({
          invoice_id: verifiedInvoice,
          description: desc,
          proof: proofData,
          proof_name: proofFile ? proofFile.name : '',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setSubmitMsg({ type: 'error', text: data.message || 'Could not submit the report.' });
        return;
      }
      setAlreadyReported(true);
      if (data.live_call?.eligible && data.live_call.url) {
        setLiveCallUrl(safeHref(data.live_call.url, false));
      }
      setSubmitMsg({
        type: 'success',
        text: data.duplicate
          ? 'A report is already on file for this invoice. Priority live support is unlocked above.'
          : 'Report submitted successfully. Priority live support is unlocked above.',
      });
    } catch (err) {
      setSubmitMsg({ type: 'error', text: err?.message || 'Network error while submitting report.' });
    } finally {
      setSubmitting(false);
    }
  };

  const telHref = supportContact.phone ? safeHref(`tel:${supportContact.phone}`, true) : '';

  return (
    <div className="min-h-screen bg-[#0b1120] text-slate-100 flex items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-[#111c33] p-6 shadow-xl">
        <div className="flex items-center justify-between gap-3 mb-4">
          <Link to="/" className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-white">
            <ArrowLeft className="w-3.5 h-3.5" /> Back
          </Link>
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-400">
            <ShieldCheck className="w-3.5 h-3.5" /> Private Verification
          </span>
        </div>

        <h1 className="text-xl font-bold text-white flex items-center gap-2">
          <MessageSquareWarning className="w-5 h-5 text-emerald-400" />
          Report an Issue / Live Support
        </h1>
        <p className="mt-1.5 text-sm text-slate-400 leading-relaxed">
          Enter your Invoice ID to verify eligibility. Issue reporting and priority live support unlock only for verified paid orders.
        </p>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runLookup(invoiceId);
          }}
          className="mt-5 space-y-3"
        >
          <div>
            <label htmlFor="report-invoice-id" className="block text-xs font-semibold text-slate-300 mb-1.5">
              Invoice ID
            </label>
            <input
              id="report-invoice-id"
              type="text"
              autoComplete="off"
              maxLength={128}
              value={invoiceId}
              onChange={(e) => setInvoiceId(e.target.value)}
              placeholder="e.g. PL-20261230-AB12CD34"
              className="w-full rounded-lg border border-slate-700 bg-[#0a0f1c] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={checking}
            className="w-full rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 font-bold py-2.5 text-sm transition-colors"
          >
            {checking ? 'Verifying...' : 'Verify Invoice ID'}
          </button>
        </form>

        {status === 'locked' && (
          <div className="mt-5 rounded-xl border border-rose-500/35 bg-rose-950/30 p-4">
            <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-rose-200 mb-1.5">
              <Lock className="w-3.5 h-3.5" /> Live Call Locked
            </div>
            <p className="text-sm text-rose-100/90 leading-relaxed">{statusMessage || LOCKED_FALLBACK}</p>
          </div>
        )}

        {status === 'paid' && (
          <div className="mt-5 rounded-xl border border-emerald-500/40 bg-emerald-950/25 p-4 space-y-4">
            <div>
              <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-emerald-300 mb-1">
                <CheckCircle2 className="w-3.5 h-3.5" /> Paid Invoice Verified
              </div>
              <p className="text-sm text-slate-200">
                Your invoice is eligible for issue reporting and priority live support.
              </p>
            </div>

            {(liveCallUrl || supportContact.whatsapp || telHref || supportContact.live_call_url) && (
              <div className="flex flex-col gap-2">
                {liveCallUrl && (
                  <a
                    href={liveCallUrl}
                    className="flex items-center justify-center gap-2 rounded-lg bg-cyan-700 hover:bg-cyan-600 text-white font-bold py-2.5 text-sm transition-colors"
                  >
                    <PhoneCall className="w-4 h-4" /> Start Live Audio Call
                  </a>
                )}
                {supportContact.whatsapp && (
                  <a
                    href={supportContact.whatsapp}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center justify-center gap-2 rounded-lg bg-green-700 hover:bg-green-600 text-white font-bold py-2.5 text-sm transition-colors"
                  >
                    Priority WhatsApp Support
                  </a>
                )}
                {telHref && (
                  <a
                    href={telHref}
                    className="flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-white font-semibold py-2.5 text-sm transition-colors"
                  >
                    Call Merchant Support ({supportContact.phone})
                  </a>
                )}
                {supportContact.live_call_url && supportContact.live_call_url !== liveCallUrl && (
                  <a
                    href={supportContact.live_call_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center justify-center gap-2 rounded-lg bg-cyan-700 hover:bg-cyan-600 text-white font-bold py-2.5 text-sm transition-colors"
                  >
                    Open Priority Support
                  </a>
                )}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-3 pt-2 border-t border-emerald-500/20">
              <div>
                <label htmlFor="report-desc" className="block text-xs font-semibold text-slate-300 mb-1">
                  Describe the issue (min 10 characters)
                </label>
                <textarea
                  id="report-desc"
                  rows={3}
                  maxLength={2000}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  disabled={alreadyReported || submitting}
                  placeholder="Tell us what went wrong with your order or payment..."
                  className="w-full rounded-lg border border-slate-700 bg-[#0a0f1c] px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none disabled:opacity-60"
                />
              </div>
              <div>
                <label htmlFor="report-proof" className="block text-xs font-semibold text-slate-300 mb-1">
                  Proof screenshot or PDF (optional, max 5 MB)
                </label>
                <input
                  id="report-proof"
                  type="file"
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  disabled={alreadyReported || submitting}
                  onChange={(e) => setProofFile(e.target.files?.[0] || null)}
                  className="w-full text-xs text-slate-300 file:mr-3 file:rounded-md file:border-0 file:bg-slate-800 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-slate-100 hover:file:bg-slate-700 disabled:opacity-60"
                />
              </div>
              <button
                type="submit"
                disabled={alreadyReported || submitting}
                className="w-full rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 font-bold py-2.5 text-sm transition-colors"
              >
                {alreadyReported ? 'Report Already Submitted' : (submitting ? 'Submitting...' : 'Submit Issue Report')}
              </button>
              {submitMsg.text && (
                <p className={`text-xs leading-relaxed ${submitMsg.type === 'error' ? 'text-rose-300' : 'text-emerald-300'}`}>
                  {submitMsg.text}
                </p>
              )}
            </form>
          </div>
        )}

        <p className="mt-5 text-center text-[11px] text-slate-500">
          Secured verification — we never display personal details on this page.
        </p>
      </div>
    </div>
  );
}
