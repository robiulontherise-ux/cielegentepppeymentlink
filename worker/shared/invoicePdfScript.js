// Client-side, print-safe invoice PDF generator (no server dependency).
//
// Exported as a plain JavaScript string so it can be embedded into
//   - checkoutworker's Complete/Paid page, and
//   - the generated No-Code Client Worker dashboard (/account/orders).
//
// It writes a real single-page PDF 1.4 file (Helvetica text) with a Blob and
// triggers a normal browser download. No library, no network call, no secrets.

export const INVOICE_PDF_SCRIPT = String.raw`(function () {
  function money(currency, amount) {
    var value = Number(amount);
    if (!isFinite(value)) value = 0;
    return (String(currency || '') + ' ' + value.toFixed(2)).trim();
  }
  function ascii(value) {
    var text = String(value === null || value === undefined ? '' : value);
    var out = '';
    for (var i = 0; i < text.length; i += 1) {
      var code = text.charCodeAt(i);
      out += code >= 32 && code <= 126 ? text.charAt(i) : '?';
    }
    return out;
  }
  function escapeText(value) {
    return ascii(value).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  }
  function buildPdf(lines) {
    var content = 'BT /F1 11 Tf 50 800 Td 15 TL';
    for (var i = 0; i < lines.length; i += 1) {
      content += ' (' + escapeText(lines[i]) + ') Tj T*';
    }
    content += ' ET';
    var objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
      '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    var pdf = '%PDF-1.4\n';
    var offsets = [];
    for (var index = 0; index < objects.length; index += 1) {
      offsets.push(pdf.length);
      pdf += (index + 1) + ' 0 obj\n' + objects[index] + '\nendobj\n';
    }
    var xref = pdf.length;
    pdf += 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
    for (var offset = 0; offset < offsets.length; offset += 1) {
      pdf += String(offsets[offset]).padStart(10, '0') + ' 00000 n \n';
    }
    pdf += 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF';
    return pdf;
  }
  function invoiceLines(invoice) {
    var data = invoice || {};
    var lines = [
      'INVOICE',
      'Invoice ID: ' + (data.invoice_no || data.invoice_id || ''),
      'Status: ' + String(data.status || 'pending').toUpperCase(),
      'Date: ' + (data.paid_at || data.created_at || ''),
      'Brand: ' + (data.brand_unique_code || ''),
      'Product: ' + (data.product_name || ''),
      '',
    ];
    if (Array.isArray(data.order_items) && data.order_items.length) {
      lines.push('Items:');
      for (var i = 0; i < data.order_items.length; i += 1) {
        var it = data.order_items[i] || {};
        var sz = it.size ? (' (' + it.size + ')') : '';
        var qty = Number(it.qty) || 1;
        var price = Number(it.unit_price) || 0;
        lines.push(' - ' + (it.variant_label || it.variant_id || 'Item') + sz + ' x' + qty + ' = ' + money(data.currency, price * qty));
      }
      lines.push('');
    }
    var deliveryLabel = data.delivery_zone ? ('Delivery (' + String(data.delivery_zone).replace(/_/g, ' ') + '): ') : 'Delivery fee: ';
    lines.push(
      'Product price: ' + money(data.currency, data.product_price),
      deliveryLabel + money(data.currency, data.delivery_charge || data.delivery_fee || data.courier_charge),
    );
    if (Number(data.coupon_discount) > 0) {
      lines.push('Coupon ' + (data.coupon_code || '') + ': -' + money(data.currency, data.coupon_discount));
    }
    lines.push('Payable now: ' + money(data.currency, data.payable_amount));
    if (Number(data.advance_amount) > 0) {
      lines.push('Advance paid: ' + money(data.currency, data.advance_amount));
    }
    if (Number(data.cod_due) > 0) {
      lines.push('Due on delivery (COD): ' + money(data.currency, data.cod_due));
    }
    lines.push('', 'Customer: ' + (data.customer_name || ''), 'Phone: ' + (data.customer_phone || ''));
    if (data.customer_address) lines.push('Address: ' + data.customer_address);
    lines.push('', 'Thank you. Secured by Social Agent.');
    return lines;
  }
  window.saDownloadInvoicePdf = function (invoice) {
    var data = invoice || {};
    var name = String(data.invoice_no || data.invoice_id || 'invoice').replace(/[^A-Za-z0-9_-]/g, '');
    var blob = new Blob([buildPdf(invoiceLines(data))], { type: 'application/pdf' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = 'invoice-' + (name || 'download') + '.pdf';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  };
})();`;

export default INVOICE_PDF_SCRIPT;
