import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  COURIER_ENDPOINTS,
  bookCourier,
  buildCourierRequest,
  buildCustomCourierPayload,
  courierStatusView,
  extractByDotPath,
  sanitizeFieldMapping,
  validateSafeHttpsEndpoint,
} from '../middle-worker/src/courier.js';

const BASE_SHIPPER = {
  shipper_name: 'Dhaka Global Store',
  shipper_phone: '+8801711000000',
  shipper_email: 'shipping@store.example',
  shipper_street: '12 Gulshan Avenue',
  shipper_city: 'Dhaka',
  shipper_postal_code: '1212',
  shipper_country_code: 'BD',
};

const BASE_INTL_PARCEL = {
  order_id: 'INV-GLOBAL-100',
  recipient_name: 'Alice Smith',
  recipient_phone: '+442079460958',
  customer_email: 'alice@example.co.uk',
  recipient_address: '10 Downing Street',
  recipient_city: 'London',
  recipient_postal_code: 'SW1A 2AA',
  recipient_country: 'GB',
  declared_value: 120,
  total_amount: 120,
  cod_amount: 0,
  currency: 'USD',
  weight: 1.5,
  item_summary: 'Handloom Jamdani Saree',
};

describe('International couriers (DHL, FedEx, UPS, Aramex)', () => {
  it('builds official-spec DHL Express sandbox request and reads tracking ID', async () => {
    const config = {
      provider: 'dhl',
      sandbox: true,
      api_key: 'dhl_key_secret',
      secret_key: 'dhl_api_secret',
      account_number: '123456789',
      ...BASE_SHIPPER,
    };
    const req = buildCourierRequest(config, BASE_INTL_PARCEL);
    assert.equal(req.ok, true);
    assert.equal(req.url, COURIER_ENDPOINTS.dhl_sandbox);
    assert.match(req.headers.authorization, /^Basic /);
    assert.equal(req.body.customerDetails.receiverDetails.postalAddress.countryCode, 'GB');
    assert.equal(req.body.content.declaredValue, 120);
    assert.equal(req.body.content.declaredValueCurrency, 'USD');
    assert.equal(req.body.content.isCustomsDeclarable, true);

    const booked = await bookCourier(config, BASE_INTL_PARCEL, {
      fetchImpl: async () => new Response(JSON.stringify({ shipmentTrackingNumber: 'DHL99887766' }), { status: 201 }),
    });
    assert.equal(booked.ok, true);
    assert.equal(booked.tracking_code, 'DHL99887766');
    assert.match(booked.tracking_url, /DHL99887766/);
  });

  it('builds official-spec FedEx, UPS, and Aramex requests and extracts real tracking IDs', async () => {
    // FedEx
    const fedexCfg = {
      provider: 'fedex',
      sandbox: true,
      access_token: 'fedex_oauth_tok',
      account_number: '740561073',
      ...BASE_SHIPPER,
    };
    const fedexReq = buildCourierRequest(fedexCfg, BASE_INTL_PARCEL);
    assert.equal(fedexReq.ok, true);
    assert.equal(fedexReq.url, COURIER_ENDPOINTS.fedex_sandbox);
    assert.equal(fedexReq.body.accountNumber.value, '740561073');
    const fedexBooked = await bookCourier(fedexCfg, BASE_INTL_PARCEL, {
      fetchImpl: async () => new Response(JSON.stringify({
        output: { transactionShipments: [{ masterTrackingNumber: '794644790138' }] },
      }), { status: 200 }),
    });
    assert.equal(fedexBooked.tracking_code, '794644790138');

    // UPS
    const upsCfg = {
      provider: 'ups',
      sandbox: false,
      access_token: 'ups_oauth_tok',
      account_number: 'A1B2C3',
      ...BASE_SHIPPER,
    };
    const upsReq = buildCourierRequest(upsCfg, BASE_INTL_PARCEL);
    assert.equal(upsReq.ok, true);
    assert.equal(upsReq.url, COURIER_ENDPOINTS.ups);
    assert.equal(upsReq.body.ShipmentRequest.Shipment.ShipTo.Address.CountryCode, 'GB');
    const upsBooked = await bookCourier(upsCfg, BASE_INTL_PARCEL, {
      fetchImpl: async () => new Response(JSON.stringify({
        ShipmentResponse: { ShipmentResults: { ShipmentIdentificationNumber: '1Z999AA10123456784' } },
      }), { status: 200 }),
    });
    assert.equal(upsBooked.tracking_code, '1Z999AA10123456784');

    // Aramex
    const aramexCfg = {
      provider: 'aramex',
      sandbox: true,
      merchant_username: 'merchant@example.com',
      merchant_password: 'secret_password_123',
      account_number: '20016',
      account_pin: '331421',
      account_entity: 'DAC',
      account_country_code: 'BD',
      ...BASE_SHIPPER,
    };
    const aramexReq = buildCourierRequest(aramexCfg, BASE_INTL_PARCEL);
    assert.equal(aramexReq.ok, true);
    assert.equal(aramexReq.url, COURIER_ENDPOINTS.aramex_sandbox);
    assert.equal(aramexReq.body.ClientInfo.AccountPin, '331421');
    const aramexBooked = await bookCourier(aramexCfg, BASE_INTL_PARCEL, {
      fetchImpl: async () => new Response(JSON.stringify({
        Shipments: [{ ID: '30912345678' }],
      }), { status: 200 }),
    });
    assert.equal(aramexBooked.tracking_code, '30912345678');

    // Secrets are never leaked in status view
    const status = courierStatusView(aramexCfg);
    const json = JSON.stringify(status);
    assert.equal(json.includes('secret_password_123'), false);
    assert.equal(json.includes('331421'), false);
    assert.equal(status.has_merchant_password, true);
    assert.equal(status.has_account_pin, true);
  });

  it('rejects incomplete international parcels and never fabricates tracking IDs', () => {
    const req = buildCourierRequest({
      provider: 'dhl',
      api_key: 'k',
      secret_key: 's',
      account_number: '123',
      ...BASE_SHIPPER,
    }, {
      order_id: 'INV-BAD',
      recipient_name: 'John Doe',
      recipient_phone: '+14155550100',
      recipient_address: '1 Market St',
      // Missing city, postal code, country, weight, declared value
    });
    assert.equal(req.ok, false);
    assert.equal(req.error, 'courier_parcel_incomplete');
    assert.ok(req.missing.includes('recipient_city'));
    assert.ok(req.missing.includes('recipient_postal_code'));
    assert.ok(req.missing.includes('recipient_country'));
    assert.ok(req.missing.includes('weight'));
    assert.ok(req.missing.includes('declared_value'));
  });
});

describe('Universal Custom Courier SSRF blocking, field mapping & auth masking', () => {
  it('blocks insecure HTTP, localhost, metadata, private RFC1918, IPv6, and obfuscated IPs', () => {
    const blocked = [
      'http://api.courier.example/ship',
      'https://localhost/ship',
      'https://sub.localhost/ship',
      'https://internal.local/ship',
      'https://127.0.0.1/ship',
      'https://0.0.0.0/ship',
      'https://169.254.169.254/latest/meta-data',
      'https://10.0.0.5/ship',
      'https://172.16.0.1/ship',
      'https://192.168.1.10/ship',
      'https://[::1]/ship',
      'https://[::ffff:127.0.0.1]/ship',
      'https://[fd00::1]/ship',
      'https://[fe80::1]/ship',
      'https://user:pass@api.courier.example/ship',
      'https://2130706433/ship',
      'https://0x7f000001/ship',
      'https://0177.0.0.1/ship',
    ];
    for (const url of blocked) {
      const check = validateSafeHttpsEndpoint(url);
      assert.equal(check.ok, false, `Expected blocked endpoint: ${url}`);
    }
    assert.equal(validateSafeHttpsEndpoint('https://api.mycourier.example/v2/orders').ok, true);
  });

  it('builds deterministic mapped JSON payloads and blocks prototype pollution keys', () => {
    const mapping = sanitizeFieldMapping({
      invoice_id: 'meta.order_ref',
      customer_name: 'recipient.full_name',
      customer_phone: 'recipient.phone',
      delivery_address: 'recipient.street',
      city: 'recipient.city',
      postal_code: 'recipient.zip',
      country: 'recipient.country_code',
      weight_grams: 'parcel.weight_g',
      cod_due: 'parcel.cod',
      note: '__proto__.polluted',
      item_summary: 'constructor.prototype.bad',
    });
    assert.equal(mapping.note, undefined);
    assert.equal(mapping.item_summary, undefined);

    const payload = buildCustomCourierPayload(BASE_INTL_PARCEL, mapping);
    assert.deepEqual(payload, {
      meta: { order_ref: 'INV-GLOBAL-100' },
      recipient: {
        full_name: 'Alice Smith',
        phone: '+442079460958',
        street: '10 Downing Street',
        city: 'London',
        zip: 'SW1A 2AA',
        country_code: 'GB',
      },
      parcel: {
        weight_g: 1500,
        cod: 0,
      },
    });
    assert.equal(({}).polluted, undefined);
  });

  it('extracts safe dot-path tracking IDs and supports all 4 auth modes without leaking tokens', async () => {
    assert.equal(extractByDotPath({ data: { awb: 'CUST-777' } }, 'data.awb'), 'CUST-777');
    assert.equal(extractByDotPath({ data: { awb: 'CUST-777' } }, '__proto__.polluted'), '');

    const modes = [
      { auth_type: 'bearer', auth_header_name: '', auth_token: 'tok_bearer', expectedKey: 'authorization', expectedVal: 'Bearer tok_bearer' },
      { auth_type: 'api_key_header', auth_header_name: 'X-Courier-Key', auth_token: 'key_123', expectedKey: 'X-Courier-Key', expectedVal: 'key_123' },
      { auth_type: 'basic', auth_header_name: '', auth_token: 'u:p', expectedKey: 'authorization', expectedVal: `Basic ${btoa('u:p')}` },
      { auth_type: 'custom_header', auth_header_name: 'X-Custom-Auth', auth_token: 'custom_999', expectedKey: 'X-Custom-Auth', expectedVal: 'custom_999' },
    ];

    for (const mode of modes) {
      const cfg = {
        provider: 'custom',
        api_endpoint: 'https://api.mycourier.example/v1/bookings',
        http_method: 'PUT',
        auth_type: mode.auth_type,
        auth_header_name: mode.auth_header_name,
        auth_token: mode.auth_token,
        tracking_id_path: 'result.shipment.tracking_no',
        field_mapping: { invoice_id: 'ref', customer_name: 'name', customer_phone: 'phone', delivery_address: 'address' },
      };
      const req = buildCourierRequest(cfg, BASE_INTL_PARCEL);
      assert.equal(req.ok, true);
      assert.equal(req.method, 'PUT');
      assert.equal(req.headers[mode.expectedKey], mode.expectedVal);

      const status = courierStatusView(cfg);
      assert.equal(status.has_auth_token, true);
      assert.equal(JSON.stringify(status).includes(mode.auth_token), false);

      const booked = await bookCourier(cfg, BASE_INTL_PARCEL, {
        fetchImpl: async () => new Response(JSON.stringify({ result: { shipment: { tracking_no: 'TRK-REAL-42' } } }), { status: 200 }),
      });
      assert.equal(booked.ok, true);
      assert.equal(booked.tracking_code, 'TRK-REAL-42');
    }
  });
});
