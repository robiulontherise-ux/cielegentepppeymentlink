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
  function safeReportUrl(invoice) {
    var data = invoice || {};
    var explicit = String(data.report_url || '').trim();
    if (explicit) {
      if (/^https:\/\//i.test(explicit)) return explicit;
      if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(explicit)) return explicit;
    }
    var inv = String(data.invoice_no || data.invoice_id || '').trim();
    if (/^[A-Za-z0-9][A-Za-z0-9_.:-]{2,127}$/.test(inv)) {
      return 'https://socialagent.site/report?invoice=' + encodeURIComponent(inv);
    }
    return 'https://socialagent.site/report';
  }
  function escapePdfUri(url) {
    return ascii(url).replace(/[\s()\\]/g, function (ch) {
      if (ch === '\\') return '\\\\';
      if (ch === '(') return '\\(';
      if (ch === ')') return '\\)';
      return '';
    });
  }
  function buildPdf(lines, reportLinkUrl) {
    var linkLabel = 'Report an Issue / Live Support';
    var startX = 50;
    var startY = 800;
    var lineHeight = 15;
    var content = 'BT /F1 11 Tf ' + startX + ' ' + startY + ' Td ' + lineHeight + ' TL';
    for (var i = 0; i < lines.length; i += 1) {
      content += ' (' + escapeText(lines[i]) + ') Tj T*';
    }
    content += ' ET';
    var hasLink = typeof reportLinkUrl === 'string' && /^https?:\/\//i.test(reportLinkUrl);
    var annotObj = '';
    if (hasLink) {
      var linkY = Math.max(40, startY - (lines.length + 1) * lineHeight);
      var linkW = 240;
      content += '\n0.05 0.45 0.65 rg BT /F1 11 Tf ' + startX + ' ' + linkY + ' Td (' + escapeText(linkLabel) + ') Tj ET';
      content += '\n0.05 0.45 0.65 RG 0.7 w ' + startX + ' ' + (linkY - 2) + ' m ' + (startX + 165) + ' ' + (linkY - 2) + ' l S';
      content += '\n0 g BT /F1 9 Tf ' + startX + ' ' + (linkY - 14) + ' Td (' + escapeText(reportLinkUrl) + ') Tj ET';
      annotObj = '<< /Type /Annot /Subtype /Link /Rect [' + startX + ' ' + (linkY - 4) + ' ' + (startX + linkW) + ' ' + (linkY + 12) + '] /Border [0 0 0] /A << /Type /Action /S /URI /URI (' + escapePdfUri(reportLinkUrl) + ') >> >>';
    }
    var pageObj = hasLink
      ? '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R /Annots [6 0 R] >>'
      : '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>';
    var objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      pageObj,
      '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    if (hasLink) objects.push(annotObj);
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
  function isVerifiedInvoice(data) {
    var d = data || {};
    var status = String(d.status || '').trim().toLowerCase();
    if (status === 'paid' || status === 'verified' || status === 'completed' || status === 'free_grant') return true;
    if (d.free_grant === true || (d.meta && d.meta.free_grant && d.meta.free_grant.active === true)) return true;
    var payable = Number(d.payable_amount !== undefined ? d.payable_amount : d.amount);
    if ((status === 'confirmed' || status === 'active' || status === 'free') && isFinite(payable) && payable <= 0) return true;
    return false;
  }
  function invoiceLines(invoice) {
    var data = invoice || {};
    var verified = isVerifiedInvoice(data);
    var displayStatus = verified ? String(data.status || 'PAID').toUpperCase() : 'UNPAID';
    var lines = [
      verified ? 'INVOICE / PAID RECEIPT' : 'INVOICE (UNPAID)',
      'Invoice ID: ' + (data.invoice_no || data.invoice_id || ''),
      'Status: ' + displayStatus,
      'Date: ' + (verified ? (data.paid_at || data.created_at || '') : (data.created_at || '')),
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
        var lineTotal = Number(it.line_total);
        if (!isFinite(lineTotal)) lineTotal = price * qty;
        lines.push(' - ' + (it.variant_label || it.label || it.variant_id || 'Item') + sz + ' x' + qty + ' = ' + money(data.currency, lineTotal));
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
    var codDue = Number(data.cod_due);
    if (!isFinite(codDue) || codDue <= 0) {
      lines.push('COD Due: ' + money(data.currency, 0) + (verified ? ' (Prepaid)' : ''));
    } else {
      lines.push('Due on delivery (COD): ' + money(data.currency, codDue));
    }
    lines.push('', 'Customer: ' + (data.customer_name || ''), 'Phone: ' + (data.customer_phone || ''));
    if (data.customer_address) lines.push('Address: ' + data.customer_address);
    lines.push('', 'Thank you. Secured by Social Agent.');
    return lines;
  }
  window.saIsInvoiceVerified = isVerifiedInvoice;
  window.saBuildInvoicePdfString = function (invoice) {
    var data = invoice || {};
    return buildPdf(invoiceLines(data), safeReportUrl(data));
  };
  window.saDownloadInvoicePdf = function (invoice) {
    var data = invoice || {};
    if (!isVerifiedInvoice(data)) {
      return false;
    }
    var name = String(data.invoice_no || data.invoice_id || 'invoice').replace(/[^A-Za-z0-9_-]/g, '');
    var blob = new Blob([window.saBuildInvoicePdfString(data)], { type: 'application/pdf' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = 'invoice-' + (name || 'download') + '.pdf';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    return true;
  };
})();`;

export default INVOICE_PDF_SCRIPT;
