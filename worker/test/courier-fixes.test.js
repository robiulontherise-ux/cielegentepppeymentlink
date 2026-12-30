import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  buildCourierParcel,
  extractCustomerAddress,
  resolveCourierAutoConfig,
} from '../checkout-worker/src/courier-auto.js';
import {
  buildCourierRequest,
  mapRedxDeliveryArea,
  normalizeBdPhone,
} from '../middle-worker/src/courier.js';

test('prepaid cod_due === 0 never falls back to total_amount and RedX preserves declared value', () => {
  const parcel = buildCourierParcel({
    invoice_no: 'INV-PREPAID-1',
    product_type: 'physical_full_payment',
    customer_name: 'Rafi Ahmed',
    customer_phone: '+880 1712-345678',
    fields: { customer_address: 'House 7, Road 3, Banani, Dhaka' },
    delivery_zone: 'inside_dhaka',
    cod_due: 0,
    total_amount: 1850,
    payable_amount: 1850,
    product_name: 'Cotton Panjabi',
  });

  assert.equal(parcel.cod_amount, 0);
  assert.equal(parcel.total_amount, 1850);
  assert.equal(parcel.declared_value, 1850);
  assert.equal(parcel.recipient_address, 'House 7, Road 3, Banani, Dhaka');

  const steadfast = buildCourierRequest(
    { provider: 'steadfast', api_key: 'ak', secret_key: 'sk' },
    parcel,
  );
  assert.equal(steadfast.ok, true);
  assert.equal(steadfast.body.cod_amount, 0);
  assert.equal(steadfast.body.recipient_phone, '01712345678');

  const pathao = buildCourierRequest(
    { provider: 'pathao', access_token: 'tok', store_id: '12', recipient_city: '1', recipient_zone: '10', recipient_area: '100' },
    parcel,
  );
  assert.equal(pathao.ok, true);
  assert.equal(pathao.body.amount_to_collect, 0);
  assert.equal(pathao.body.recipient_phone, '01712345678');
  assert.equal(pathao.body.recipient_city, 1);
  assert.equal(pathao.body.recipient_zone, 10);
  assert.equal(pathao.body.recipient_area, 100);

  const redx = buildCourierRequest(
    { provider: 'redx', access_token: 'tok', delivery_area_id: '5' },
    parcel,
  );
  assert.equal(redx.ok, true);
  assert.equal(redx.body.cash_collection_amount, 0);
  assert.equal(redx.body.value, 1850);
  assert.equal(redx.body.delivery_area, 'Dhaka');
  assert.equal(redx.body.customer_phone, '01712345678');
});

test('physical_cod keeps full cod_amount and physical_advance keeps remaining cod_due', () => {
  const fullCod = buildCourierParcel({
    invoice_no: 'INV-COD-1',
    product_type: 'physical_cod',
    customer_name: 'Nusrat',
    customer_phone: '8801812345678',
    customer_address: 'Agrabad, Chattogram',
    delivery_zone: 'outside_dhaka',
    cod_due: 1500,
    total_amount: 1500,
    payable_amount: 0,
  });
  assert.equal(fullCod.cod_amount, 1500);
  const fullCodRedx = buildCourierRequest(
    { provider: 'redx', access_token: 'tok', delivery_area_id: '9' },
    fullCod,
  );
  assert.equal(fullCodRedx.body.delivery_area, 'Outside Dhaka');
  assert.equal(fullCodRedx.body.cash_collection_amount, 1500);
  assert.equal(fullCodRedx.body.value, 1500);

  const advance = buildCourierParcel({
    invoice_no: 'INV-ADV-1',
    product_type: 'physical_advance',
    customer_name: 'Sajib',
    customer_phone: '01912345678',
    customer_address: 'Savar, Dhaka',
    delivery_zone: 'sub_dhaka',
    cod_due: 950,
    total_amount: 1200,
    payable_amount: 250,
  });
  assert.equal(advance.cod_amount, 950);
  assert.equal(advance.declared_value, 1200);
  assert.equal(mapRedxDeliveryArea(advance.delivery_area), 'Sub Dhaka');
});

test('missing cod_due falls back to total_amount safely', () => {
  const parcel = buildCourierParcel({
    invoice_no: 'INV-LEG-1',
    customer_name: 'Karim',
    customer_phone: '01700000000',
    customer_address: 'Mirpur, Dhaka',
    total_amount: 700,
  });
  assert.equal(parcel.cod_amount, 700);
});

test('extractCustomerAddress reads from top-level or paylink fields variants', () => {
  assert.equal(extractCustomerAddress({ fields: { address: 'Uttara Sector 7' } }), 'Uttara Sector 7');
  assert.equal(extractCustomerAddress({ fields: { shipping_address: 'Gulshan 2' } }), 'Gulshan 2');
  assert.equal(extractCustomerAddress({ fields: { delivery_address: 'Banani 11' } }), 'Banani 11');
  assert.equal(extractCustomerAddress({ customer_address: 'Top Level', fields: { address: 'Nested' } }), 'Top Level');
});

test('resolveCourierAutoConfig merges payload, paylink, and brand flags', () => {
  assert.deepEqual(
    resolveCourierAutoConfig({
      brand: { raw: { auto_courier_on_full_cod: true, auto_courier_on_advance: true } },
    }),
    { full_cod: true, partial_cod: true, prepaid: false },
  );
  assert.deepEqual(
    resolveCourierAutoConfig({
      payload: { prepaid: true },
      paylink: { courier_auto: { full_cod: true } },
      brand: { raw: { auto_courier_on_full_cod: false } },
    }),
    { full_cod: true, partial_cod: false, prepaid: true },
  );
});

test('normalizeBdPhone converts +880/880 formatted numbers to 11-digit 01XXXXXXXXX', () => {
  assert.equal(normalizeBdPhone('+880 1712-345678'), '01712345678');
  assert.equal(normalizeBdPhone('8801812345678'), '01812345678');
  assert.equal(normalizeBdPhone('00880 1912 345678'), '01912345678');
  assert.equal(normalizeBdPhone('01612-345678'), '01612345678');
  assert.equal(normalizeBdPhone('1712345678'), '01712345678');
});

test('Pathao prefers parcel city/zone/area over config fallback and coerces numeric strings', () => {
  const req = buildCourierRequest(
    { provider: 'pathao', access_token: 'tok', store_id: '5', recipient_city: '1', recipient_zone: '2', recipient_area: '3' },
    {
      order_id: 'INV-P1',
      recipient_name: 'Hasan',
      recipient_phone: '01711111111',
      recipient_address: 'Dhanmondi 27, Dhaka',
      recipient_city: '4',
      cod_amount: 500,
    },
  );
  assert.equal(req.ok, true);
  assert.equal(req.body.recipient_city, 4);
  assert.equal(req.body.recipient_zone, 2);
  assert.equal(req.body.recipient_area, 3);
});

test('RedX maps delivery zone enums and preserves readable custom areas', () => {
  assert.equal(mapRedxDeliveryArea('inside_dhaka'), 'Dhaka');
  assert.equal(mapRedxDeliveryArea('sub_dhaka'), 'Sub Dhaka');
  assert.equal(mapRedxDeliveryArea('outside_dhaka'), 'Outside Dhaka');
  assert.equal(mapRedxDeliveryArea('Sylhet Sadar'), 'Sylhet Sadar');
  assert.equal(mapRedxDeliveryArea(''), 'Dhaka');
});

test('WebsiteBuilder App.tsx uses activeSiteId fallback and WebsiteBuilderHub removes Hosting VPS card', () => {
  const appSrc = fs.readFileSync(new URL('../../src/mysite/App.tsx', import.meta.url), 'utf8');
  assert.match(appSrc, /const dataBrandId = sharedContext\?\.brandId \|\| activeSiteId \|\| '';/);
  assert.match(appSrc, /const resolvedBrandId = String\(settings\.brand_id \|\| siteSettings\?\.brand_id \|\| dataBrandId \|\| activeSiteId \|\| ''\)\.trim\(\);/);
  assert.match(appSrc, /settingsExist = result\.exists === true;/);

  const hubSrc = fs.readFileSync(new URL('../../src/components/my-site/WebsiteBuilderHub.tsx', import.meta.url), 'utf8');
  assert.equal(hubSrc.includes('showHostingModal'), false);
  assert.equal(hubSrc.includes('Hosting + Social Agent Cloud VPS'), false);
  assert.match(hubSrc, /existingCheck && existingCheck\.ok !== false && existingCheck\.exists === true && existingCheck\.settings/);
});
