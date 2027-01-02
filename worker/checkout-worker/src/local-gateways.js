// Official server-side adapters for Bangladesh local payment gateways:
//   - SSLCommerz  (gwprocess/v4/api.php + validator/api/validationserverAPI.php)
//   - ShurjoPay   (/api/get_token + /api/secret-pay + /api/verification)
//   - AamarPay    (/jsonpost.php + /api/v1/trxcheck/request.php)
//
// Security guarantees:
//   1. Browser redirect query parameters are NEVER trusted to mark an order paid.
//   2. Every success callback and IPN calls the gateway's official server-side
//      verification API and checks status, transaction/order ID, currency === BDT,
//      and exact payable amount.
//   3. Callback URLs must stay on allowed platform hosts; gateway redirect URLs
//      must stay on official HTTPS gateway hosts.
//   4. Fulfillment runs exactly once via idempotent markInvoicePaid().

import {
  amountsMatch,
  getLocalGatewayEndpoints,
  isAllowedCallbackUrl,
  isAllowedGatewayRedirectUrl,
  isLocalGatewayConfigured,
  normalizeLocalPgwId,
  roundMoney2,
} from '../../shared/localGateways.js';
import { readBrandRecord } from '../../shared/brandStore.js';
import { markInvoicePaid, readInvoice, saveInvoice } from './invoice.js';
import { runFulfillment } from './fulfillment.js';

const GATEWAY_FETCH_TIMEOUT_MS = 12000;

function trimStr(value, max = 300) {
  return String(value === null || value === undefined ? '' : value).trim().slice(0, max);
}

async function fetchJsonWithTimeout(fetchImpl, url, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GATEWAY_FETCH_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { ok: response.ok, status: response.status, json, text };
  } catch (error) {
    return { ok: false, status: 0, json: null, error: String(error?.message || error) };
  } finally {
    clearTimeout(timer);
  }
}

function buildCallbackUrls(checkoutOrigin, { provider, brandCode, invoiceNo, channel, sig, ts }, env) {
  const base = String(checkoutOrigin || '').replace(/\/+$/, '');
  const common = new URLSearchParams({
    brand: brandCode,
    invoice_no: invoiceNo,
    channel: channel === 'social' ? 'social' : 'web',
    sig: sig || '',
    ts: ts || '',
  });
  const make = (outcome) => {
    const qs = new URLSearchParams(common);
    qs.set('outcome', outcome);
    return `${base}/api/gateway/${provider}/callback?${qs.toString()}`;
  };
  const ipnQs = new URLSearchParams({ brand: brandCode, invoice_no: invoiceNo });
  const urls = {
    success_url: make('success'),
    fail_url: make('fail'),
    cancel_url: make('cancel'),
    ipn_url: `${base}/api/gateway/${provider}/ipn?${ipnQs.toString()}`,
  };
  for (const url of Object.values(urls)) {
    if (!isAllowedCallbackUrl(url, env)) return null;
  }
  return urls;
}

function safeCustomerDetails(invoice) {
  const name = trimStr(invoice?.customer_name || 'Customer', 100) || 'Customer';
  const rawEmail = trimStr(invoice?.customer_email || '', 120);
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail) ? rawEmail : 'customer@socialagent.site';
  const phone = trimStr(invoice?.customer_phone || '01700000000', 30) || '01700000000';
  const address = trimStr(invoice?.customer_address || 'Dhaka, Bangladesh', 200) || 'Dhaka, Bangladesh';
  const city = trimStr(invoice?.recipient_city || 'Dhaka', 60) || 'Dhaka';
  return { name, email, phone, address, city };
}

function readMerchantGatewayConfig(brand, provider) {
  const rawCfg = brand?.raw?.merchant_config;
  const entry = rawCfg && typeof rawCfg === 'object' ? rawCfg[provider] : null;
  if (!isLocalGatewayConfigured(provider, entry)) return null;
  return entry;
}

export async function initiateLocalGatewayPayment(
  env,
  {
    provider: rawProvider,
    invoice,
    brand,
    checkoutOrigin,
    channel = 'web',
    sig = '',
    ts = '',
    clientIp = '127.0.0.1',
    fetchImpl = fetch,
  },
) {
  const provider = normalizeLocalPgwId(rawProvider);
  if (!provider) return { ok: false, status: 400, error: 'invalid_gateway', message: 'Unsupported payment gateway.' };
  if (!invoice || !invoice.invoice_no) return { ok: false, status: 404, error: 'invoice_not_found', message: 'Invoice not found.' };
  if (invoice.status === 'paid') return { ok: false, status: 409, error: 'already_paid', message: 'This invoice is already paid.' };
  if (invoice.status !== 'pending' || invoice.requires_payment === false) {
    return { ok: false, status: 409, error: 'invoice_not_payable', message: 'This invoice is not open for payment.' };
  }
  const currency = String(invoice.currency || 'BDT').trim().toUpperCase();
  if (currency !== 'BDT') {
    return { ok: false, status: 400, error: 'currency_not_supported', message: 'Local Bangladesh gateways only accept BDT invoices.' };
  }
  const amount = roundMoney2(invoice.payable_amount);
  if (!(amount > 0)) {
    return { ok: false, status: 400, error: 'invalid_amount', message: 'Payable amount must be greater than zero.' };
  }

  const cfg = readMerchantGatewayConfig(brand, provider);
  if (!cfg) {
    return { ok: false, status: 400, error: 'gateway_not_configured', message: `${provider} is not configured or enabled for this brand.` };
  }

  const sandbox = cfg.sandbox === true;
  const endpoints = getLocalGatewayEndpoints(provider, sandbox);
  const callbacks = buildCallbackUrls(checkoutOrigin, {
    provider,
    brandCode: invoice.brand_unique_code,
    invoiceNo: invoice.invoice_no,
    channel,
    sig,
    ts,
  }, env);
  if (!callbacks) {
    return { ok: false, status: 400, error: 'invalid_callback_url', message: 'Callback URL host is not allowed.' };
  }

  const customer = safeCustomerDetails(invoice);
  const productName = trimStr(invoice.product_name || `Order ${invoice.invoice_no}`, 160);
  const nowIso = new Date().toISOString();

  if (provider === 'sslcommerz') {
    const form = new URLSearchParams({
      store_id: trimStr(cfg.store_id, 120),
      store_passwd: trimStr(cfg.store_passwd, 200),
      total_amount: amount.toFixed(2),
      currency: 'BDT',
      tran_id: invoice.invoice_no,
      success_url: callbacks.success_url,
      fail_url: callbacks.fail_url,
      cancel_url: callbacks.cancel_url,
      ipn_url: callbacks.ipn_url,
      shipping_method: invoice.product_type === 'digital' ? 'NO' : 'Courier',
      product_name: productName,
      product_category: trimStr(invoice.product_category || 'ecommerce', 60),
      product_profile: invoice.product_type === 'digital' ? 'non-physical-goods' : 'general',
      cus_name: customer.name,
      cus_email: customer.email,
      cus_add1: customer.address,
      cus_city: customer.city,
      cus_country: 'Bangladesh',
      cus_phone: customer.phone,
    });
    const res = await fetchJsonWithTimeout(fetchImpl, endpoints.init, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    const gatewayUrl = trimStr(res.json?.GatewayPageURL || '', 2048);
    if (!res.ok || String(res.json?.status || '').toUpperCase() !== 'SUCCESS' || !gatewayUrl) {
      return {
        ok: false,
        status: 502,
        error: 'sslcommerz_init_failed',
        message: trimStr(res.json?.failedreason || 'Could not start SSLCommerz checkout.', 200),
      };
    }
    if (!isAllowedGatewayRedirectUrl(gatewayUrl, 'sslcommerz', sandbox)) {
      return { ok: false, status: 502, error: 'untrusted_redirect_url', message: 'SSLCommerz returned an unexpected redirect host.' };
    }
    const sessionMeta = {
      provider: 'sslcommerz',
      sandbox,
      tran_id: invoice.invoice_no,
      sessionkey: trimStr(res.json?.sessionkey || '', 120),
      initiated_at: nowIso,
    };
    await saveInvoice(env, {
      ...invoice,
      gateway_provider: provider,
      tran_id: invoice.invoice_no,
      gateway_currency: 'BDT',
      gateway_expected_amount: amount,
      gateway_sessions: { ...(invoice.gateway_sessions || {}), sslcommerz: sessionMeta },
      updated_at: nowIso,
    }, { sync: false });
    return { ok: true, provider, sandbox, endpoint: endpoints.init, redirect_url: gatewayUrl };
  }

  if (provider === 'shurjopay') {
    const tokenRes = await fetchJsonWithTimeout(fetchImpl, endpoints.token, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: trimStr(cfg.username, 120),
        password: trimStr(cfg.password, 200),
      }),
    });
    const token = trimStr(tokenRes.json?.token || '', 2000);
    const storeId = trimStr(tokenRes.json?.store_id ?? '', 64);
    if (!tokenRes.ok || !token || !storeId) {
      return {
        ok: false,
        status: 502,
        error: 'shurjopay_auth_failed',
        message: trimStr(tokenRes.json?.message || 'Could not authenticate with ShurjoPay.', 200),
      };
    }
    const initRes = await fetchJsonWithTimeout(fetchImpl, endpoints.init, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        prefix: trimStr(cfg.prefix, 40),
        token,
        return_url: callbacks.success_url,
        cancel_url: callbacks.cancel_url,
        store_id: storeId,
        amount: amount.toFixed(2),
        order_id: invoice.invoice_no,
        currency: 'BDT',
        customer_name: customer.name,
        customer_address: customer.address,
        customer_phone: customer.phone,
        customer_city: customer.city,
        customer_post_code: '1200',
        customer_email: customer.email,
        client_ip: trimStr(clientIp || '127.0.0.1', 64),
      }),
    });
    const checkoutUrl = trimStr(initRes.json?.checkout_url || '', 2048);
    const spOrderId = trimStr(initRes.json?.sp_order_id || '', 120);
    if (!initRes.ok || !checkoutUrl || !spOrderId) {
      return {
        ok: false,
        status: 502,
        error: 'shurjopay_init_failed',
        message: trimStr(initRes.json?.message || 'Could not start ShurjoPay checkout.', 200),
      };
    }
    if (!isAllowedGatewayRedirectUrl(checkoutUrl, 'shurjopay', sandbox)) {
      return { ok: false, status: 502, error: 'untrusted_redirect_url', message: 'ShurjoPay returned an unexpected redirect host.' };
    }
    const sessionMeta = {
      provider: 'shurjopay',
      sandbox,
      order_id: invoice.invoice_no,
      sp_order_id: spOrderId,
      initiated_at: nowIso,
    };
    await saveInvoice(env, {
      ...invoice,
      gateway_provider: provider,
      tran_id: invoice.invoice_no,
      gateway_currency: 'BDT',
      gateway_expected_amount: amount,
      gateway_sessions: { ...(invoice.gateway_sessions || {}), shurjopay: sessionMeta },
      updated_at: nowIso,
    }, { sync: false });
    return { ok: true, provider, sandbox, endpoint: endpoints.init, redirect_url: checkoutUrl, sp_order_id: spOrderId };
  }

  // AamarPay
  const apRes = await fetchJsonWithTimeout(fetchImpl, endpoints.init, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      store_id: trimStr(cfg.store_id, 120),
      signature_key: trimStr(cfg.signature_key, 200),
      tran_id: invoice.invoice_no,
      success_url: callbacks.success_url,
      fail_url: callbacks.fail_url,
      cancel_url: callbacks.cancel_url,
      amount: amount.toFixed(2),
      currency: 'BDT',
      desc: productName,
      cus_name: customer.name,
      cus_email: customer.email,
      cus_add1: customer.address,
      cus_city: customer.city,
      cus_country: 'Bangladesh',
      cus_phone: customer.phone,
      type: 'json',
    }),
  });
  const paymentUrl = trimStr(apRes.json?.payment_url || '', 2048);
  const okFlag = apRes.json?.result === true || String(apRes.json?.result || '').toLowerCase() === 'true';
  if (!apRes.ok || !okFlag || !paymentUrl) {
    return {
      ok: false,
      status: 502,
      error: 'aamarpay_init_failed',
      message: trimStr(apRes.json?.error || apRes.json?.message || 'Could not start AamarPay checkout.', 200),
    };
  }
  if (!isAllowedGatewayRedirectUrl(paymentUrl, 'aamarpay', sandbox)) {
    return { ok: false, status: 502, error: 'untrusted_redirect_url', message: 'AamarPay returned an unexpected redirect host.' };
  }
  const sessionMeta = {
    provider: 'aamarpay',
    sandbox,
    tran_id: invoice.invoice_no,
    initiated_at: nowIso,
  };
  await saveInvoice(env, {
    ...invoice,
    gateway_provider: provider,
    tran_id: invoice.invoice_no,
    gateway_currency: 'BDT',
    gateway_expected_amount: amount,
    gateway_sessions: { ...(invoice.gateway_sessions || {}), aamarpay: sessionMeta },
    updated_at: nowIso,
  }, { sync: false });
  return { ok: true, provider, sandbox, endpoint: endpoints.init, redirect_url: paymentUrl };
}

export async function verifyLocalGatewayCallback(
  env,
  {
    provider: rawProvider,
    brandCode,
    invoiceNo,
    payload = {},
    ctx = null,
    fetchImpl = fetch,
  },
) {
  const provider = normalizeLocalPgwId(rawProvider);
  if (!provider) return { ok: false, status: 400, error: 'invalid_gateway', message: 'Unsupported payment gateway.' };
  if (!brandCode || !invoiceNo) return { ok: false, status: 400, error: 'missing_invoice', message: 'Missing brand or invoice reference.' };

  const invoice = await readInvoice(env, brandCode, invoiceNo);
  if (!invoice) return { ok: false, status: 404, error: 'invoice_not_found', message: 'Invoice not found.' };

  // Idempotent duplicate callback guard: never re-fulfill an already-paid invoice.
  if (invoice.status === 'paid') {
    return { ok: true, already: true, provider, invoice };
  }
  if (invoice.status !== 'pending') {
    return { ok: false, status: 409, error: 'invoice_closed', message: 'Invoice is no longer pending.' };
  }
  const invoiceCurrency = String(invoice.currency || invoice.gateway_currency || 'BDT').trim().toUpperCase();
  if (invoiceCurrency !== 'BDT') {
    return { ok: false, status: 400, error: 'currency_mismatch', message: 'Local Bangladesh gateways only accept BDT invoices.' };
  }
  const initiatedProvider = normalizeLocalPgwId(invoice.gateway_provider || '');
  if (initiatedProvider && initiatedProvider !== provider) {
    return { ok: false, status: 400, error: 'gateway_provider_mismatch', message: 'Callback gateway does not match the initiated payment provider.' };
  }

  const brand = await readBrandRecord(env, brandCode);
  const cfg = readMerchantGatewayConfig(brand, provider);
  if (!cfg) {
    return { ok: false, status: 400, error: 'gateway_not_configured', message: `${provider} is not configured for this brand.` };
  }

  const expectedAmount = roundMoney2(invoice.gateway_expected_amount ?? invoice.payable_amount);
  if (!(expectedAmount > 0)) {
    return { ok: false, status: 400, error: 'invalid_amount', message: 'Expected invoice amount must be greater than zero.' };
  }
  const sandbox = cfg.sandbox === true;
  const endpoints = getLocalGatewayEndpoints(provider, sandbox);

  let verifiedTrxId = '';
  let verifiedAmount = 0;

  if (provider === 'sslcommerz') {
    const valId = trimStr(payload?.val_id || '', 200);
    if (!valId) {
      return { ok: false, status: 400, error: 'missing_val_id', message: 'Missing SSLCommerz validation ID.' };
    }
    const qs = new URLSearchParams({
      val_id: valId,
      store_id: trimStr(cfg.store_id, 120),
      store_passwd: trimStr(cfg.store_passwd, 200),
      format: 'json',
    });
    const check = await fetchJsonWithTimeout(fetchImpl, `${endpoints.verify}?${qs.toString()}`, { method: 'GET' });
    const data = check.json || {};
    const status = String(data.status || '').toUpperCase();
    const tranId = trimStr(data.tran_id || '', 128);
    const currency = String(data.currency_type || data.currency || '').trim().toUpperCase();
    const actualAmount = Number(data.amount ?? data.currency_amount);

    if (!check.ok || (status !== 'VALID' && status !== 'VALIDATED')) {
      return { ok: false, status: 400, error: 'sslcommerz_not_valid', message: 'SSLCommerz did not validate this transaction.' };
    }
    if (tranId !== invoice.invoice_no) {
      return { ok: false, status: 400, error: 'tran_id_mismatch', message: 'Transaction ID does not match this invoice.' };
    }
    if (currency !== 'BDT') {
      return { ok: false, status: 400, error: 'currency_mismatch', message: 'Transaction currency must be BDT.' };
    }
    if (!amountsMatch(expectedAmount, actualAmount)) {
      return { ok: false, status: 400, error: 'amount_mismatch', message: 'Paid amount does not match invoice total.' };
    }
    verifiedTrxId = trimStr(data.bank_tran_id || data.val_id || valId, 128);
    verifiedAmount = roundMoney2(actualAmount);
  } else if (provider === 'shurjopay') {
    const storedSpOrderId = trimStr(invoice?.gateway_sessions?.shurjopay?.sp_order_id || '', 128);
    const callbackSpOrderId = trimStr(payload?.order_id || payload?.sp_order_id || '', 128);
    const spOrderId = storedSpOrderId || callbackSpOrderId;
    if (!spOrderId) {
      return { ok: false, status: 400, error: 'missing_order_id', message: 'Missing ShurjoPay order ID.' };
    }
    if (storedSpOrderId && callbackSpOrderId && storedSpOrderId !== callbackSpOrderId) {
      return { ok: false, status: 400, error: 'order_id_mismatch', message: 'ShurjoPay order ID mismatch.' };
    }

    const tokenRes = await fetchJsonWithTimeout(fetchImpl, endpoints.token, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: trimStr(cfg.username, 120),
        password: trimStr(cfg.password, 200),
      }),
    });
    const token = trimStr(tokenRes.json?.token || '', 2000);
    if (!tokenRes.ok || !token) {
      return { ok: false, status: 502, error: 'shurjopay_auth_failed', message: 'Could not authenticate with ShurjoPay for verification.' };
    }

    const verifyRes = await fetchJsonWithTimeout(fetchImpl, endpoints.verify, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ order_id: spOrderId }),
    });
    const entry = Array.isArray(verifyRes.json) ? verifyRes.json[0] : verifyRes.json;
    if (!verifyRes.ok || !entry || typeof entry !== 'object') {
      return { ok: false, status: 400, error: 'shurjopay_verify_failed', message: 'ShurjoPay verification failed.' };
    }
    const spCode = Number(entry.sp_code);
    const customerOrderId = trimStr(entry.customer_order_id || '', 128);
    const entrySpOrderId = trimStr(entry.order_id || '', 128);
    const currency = String(entry.currency || 'BDT').trim().toUpperCase();
    const actualAmount = Number(entry.payable_amount ?? entry.amount);

    if (spCode !== 1000) {
      return { ok: false, status: 400, error: 'shurjopay_not_paid', message: 'ShurjoPay did not confirm successful payment.' };
    }
    if (customerOrderId) {
      if (customerOrderId !== invoice.invoice_no) {
        return { ok: false, status: 400, error: 'order_id_mismatch', message: 'ShurjoPay customer order ID does not match invoice.' };
      }
    } else if (!storedSpOrderId || entrySpOrderId !== storedSpOrderId) {
      return { ok: false, status: 400, error: 'order_id_mismatch', message: 'ShurjoPay order ID could not be matched to invoice.' };
    }
    if (currency !== 'BDT') {
      return { ok: false, status: 400, error: 'currency_mismatch', message: 'Transaction currency must be BDT.' };
    }
    if (!amountsMatch(expectedAmount, actualAmount)) {
      return { ok: false, status: 400, error: 'amount_mismatch', message: 'Paid amount does not match invoice total.' };
    }
    verifiedTrxId = trimStr(entry.bank_trx_id || entry.order_id || spOrderId, 128);
    verifiedAmount = roundMoney2(actualAmount);
  } else {
    // AamarPay server-side transaction check
    const qs = new URLSearchParams({
      request_id: invoice.invoice_no,
      store_id: trimStr(cfg.store_id, 120),
      signature_key: trimStr(cfg.signature_key, 200),
      type: 'json',
    });
    const check = await fetchJsonWithTimeout(fetchImpl, `${endpoints.verify}?${qs.toString()}`, { method: 'GET' });
    const data = check.json || {};
    const payStatus = trimStr(data.pay_status || '', 40);
    const refId = trimStr(data.mer_txnid || data.request_id || '', 128);
    const currency = String(data.currency_merchant || data.currency || 'BDT').trim().toUpperCase();
    const actualAmount = Number(data.amount ?? data.store_amount);

    if (!check.ok || payStatus !== 'Successful') {
      return { ok: false, status: 400, error: 'aamarpay_not_paid', message: 'AamarPay did not confirm successful payment.' };
    }
    if (refId !== invoice.invoice_no) {
      return { ok: false, status: 400, error: 'tran_id_mismatch', message: 'AamarPay transaction ID does not match invoice.' };
    }
    if (currency !== 'BDT') {
      return { ok: false, status: 400, error: 'currency_mismatch', message: 'Transaction currency must be BDT.' };
    }
    if (!amountsMatch(expectedAmount, actualAmount)) {
      return { ok: false, status: 400, error: 'amount_mismatch', message: 'Paid amount does not match invoice total.' };
    }
    verifiedTrxId = trimStr(data.pg_txnid || data.bank_txn || refId, 128);
    verifiedAmount = roundMoney2(actualAmount);
  }

  // Strictly preserve cod_due === 0 on prepaid orders and exact remaining COD on advance orders.
  const isAdvance = invoice.product_type === 'physical_advance';
  const preservedCodDue = isAdvance ? roundMoney2(invoice.cod_due ?? 0) : 0;

  const paidResult = await markInvoicePaid(
    env,
    brandCode,
    invoice.invoice_no,
    {
      paid_amount: verifiedAmount,
      cod_due: preservedCodDue,
      payment_gateway: provider,
      gateway_provider: provider,
      gateway_mode: sandbox ? 'sandbox' : 'live',
      gateway_trx_id: verifiedTrxId,
    },
    { ctx },
  );

  if (!paidResult.ok) {
    return { ok: false, status: 500, error: paidResult.error || 'mark_paid_failed', message: 'Could not mark invoice as paid.' };
  }

  if (paidResult.already) {
    return { ok: true, already: true, provider, invoice: paidResult.invoice };
  }

  // Run the exact existing post-payment pipeline once per invoice.
  let fulfillment = null;
  try {
    fulfillment = await runFulfillment(env, paidResult.invoice);
  } catch {
    // Fulfillment failures never roll back a confirmed payment.
  }

  return {
    ok: true,
    already: false,
    provider,
    sandbox,
    trx_id: verifiedTrxId,
    paid_amount: verifiedAmount,
    invoice: paidResult.invoice,
    fulfillment,
  };
}
