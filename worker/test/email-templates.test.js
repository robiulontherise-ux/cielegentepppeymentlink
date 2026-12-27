import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOtpLoginEmail,
  buildBillingActivationEmail,
  buildBillingActivationTelegram,
  buildOrderNotificationEmail,
  buildOrderNotificationTelegram,
  courierLabel,
  isPhysicalProduct,
  isDigitalProduct,
} from '../shared/emailTemplates.js';

test('mother-site OTP email brands Social Agent + socialagent.site and keeps a selectable code box', () => {
  const msg = buildOtpLoginEmail({ code: '482913', hostname: 'socialagent.site', motherSite: true });
  assert.match(msg.subject, /Social Agent \(socialagent\.site\)/);
  assert.match(msg.html, /-webkit-user-select:all;user-select:all/);
  assert.match(msg.html, /482913/);
  assert.match(msg.html, /10 minutes/);
  assert.match(msg.html, /Social Agent/);
  assert.match(msg.html, /socialagent\.site/);
  // No marketing / service list in an OTP email (keeps it out of Spam / Promotions).
  assert.doesNotMatch(msg.html, /service list|upgrade|subscribe|offer/i);
  assert.doesNotMatch(msg.html, /<script/i);
});

test('No-Code OTP email shows the client brand name + hostname in subject and header', () => {
  const msg = buildOtpLoginEmail({
    code: '111222',
    hostname: 'myshop.socialagent.site',
    brandName: 'Meco Store',
    brandCode: '12-000012',
  });
  assert.match(msg.subject, /Meco Store \(myshop\.socialagent\.site\)/);
  assert.match(msg.html, /Meco Store/);
  assert.match(msg.html, /myshop\.socialagent\.site/);
  assert.match(msg.html, /12-000012/);
});

test('OTP email escapes hostile hostnames and codes', () => {
  const msg = buildOtpLoginEmail({ code: '<b>1</b>', hostname: '<img src=x>.test', brandName: '<i>evil</i>' });
  assert.doesNotMatch(msg.html, /<img src=x>/);
  assert.doesNotMatch(msg.html, /<i>evil<\/i>/);
  assert.match(msg.html, /&lt;img src=x&gt;/);
});

test('billing activation email is an HTML receipt with invoice, amount, service and dashboard link', () => {
  const msg = buildBillingActivationEmail({
    brandName: 'MecoPay',
    hostname: 'socialagent.site',
    invoiceId: 'BILL-2026-1',
    amount: 500,
    currency: 'BDT',
    periodDays: 30,
    services: [{ name: 'Personal MFS', period_days: 30 }],
    dashboardUrl: 'https://socialagent.site/dashboard',
  });
  assert.match(msg.subject, /Personal MFS/);
  assert.match(msg.html, /BILL-2026-1/);
  assert.match(msg.html, /500 BDT/);
  assert.match(msg.html, /Personal MFS/);
  assert.match(msg.html, /https:\/\/socialagent\.site\/dashboard/);
  assert.match(msg.text, /Thank you/);

  const tg = buildBillingActivationTelegram({ invoiceId: 'BILL-2026-1', amount: 500, services: [{ name: 'Personal MFS' }] });
  assert.match(tg, /BILL-2026-1/);
  assert.match(tg, /Personal MFS/);
});

test('physical order notification includes courier name + tracking code, Report + Live Audio Call links', () => {
  const msg = buildOrderNotificationEmail({
    brandName: 'Shop BD',
    hostname: 'shop.socialagent.site',
    invoiceId: 'INV-77',
    productType: 'full_cod',
    orderSummary: '1 x T-Shirt',
    courier: { provider: 'paperfly', tracking_code: 'PF-12345', tracking_url: 'https://paperfly/track/PF-12345' },
    reportUrl: 'https://socialagent.site/api/support-call/page?invoice_id=INV-77',
    callUrl: 'https://socialagent.site/api/support-call/page?invoice_id=INV-77',
  });
  assert.match(msg.html, /Paperfly/);
  assert.match(msg.html, /PF-12345/);
  assert.match(msg.html, /Report an Issue/);
  assert.match(msg.html, /Live Audio Call/);
  assert.match(msg.html, /INV-77/);
  assert.match(msg.html, /Shop BD/);
  assert.match(msg.text, /Paperfly/);
  assert.match(msg.text, /PF-12345/);
});

test('digital order notification carries a safe access link and no courier block', () => {
  const msg = buildOrderNotificationEmail({
    brandName: 'Course Hub',
    invoiceId: 'INV-88',
    productType: 'digital',
    digitalAccessUrl: 'https://course.example/access/abc',
    reportUrl: 'https://socialagent.site/api/support-call/page?invoice_id=INV-88',
  });
  assert.match(msg.html, /https:\/\/course\.example\/access\/abc/);
  assert.doesNotMatch(msg.html, /Courier/);
  assert.match(msg.html, /Report an Issue/);
});

test('telegram order notification stays plain text with tracking and links', () => {
  const tg = buildOrderNotificationTelegram({
    brandName: 'Shop BD',
    hostname: 'shop.socialagent.site',
    invoiceId: 'INV-99',
    productType: 'partial_cod',
    courier: { provider: 'ecourier', tracking_code: 'EC-1', consignment_id: 'CN-1' },
    reportUrl: 'https://x/report',
    callUrl: 'https://x/call',
  });
  assert.match(tg, /ecourier|eCourier/);
  assert.match(tg, /EC-1/);
  assert.match(tg, /https:\/\/x\/report/);
  assert.match(tg, /https:\/\/x\/call/);
});

test('product type + courier helpers agree with the five Bangladesh providers', () => {
  assert.equal(isPhysicalProduct('full_cod'), true);
  assert.equal(isDigitalProduct('digital'), true);
  assert.equal(courierLabel('steadfast'), 'Steadfast');
  assert.equal(courierLabel('pathao'), 'Pathao');
  assert.equal(courierLabel('redx'), 'RedX');
  assert.equal(courierLabel('paperfly'), 'Paperfly');
  assert.equal(courierLabel('ecourier'), 'eCourier');
});
