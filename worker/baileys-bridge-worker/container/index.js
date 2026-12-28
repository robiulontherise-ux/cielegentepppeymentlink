import http from 'node:http';

const port = Number(process.env.PORT || 8787);
const clients = new Map();
const server = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  let value = {};
  try { value = body ? JSON.parse(body) : {}; } catch { value = {}; }
  res.setHeader('content-type', 'application/json');
  if (req.url === '/health') return res.end(JSON.stringify({ ok: true, service: 'baileys-container', clients: clients.size }));
  if (req.url === '/connect' && req.method === 'POST') {
    const brand = String(value.brand || '').trim();
    if (!brand) { res.statusCode = 400; return res.end(JSON.stringify({ error: 'brand_required' })); }
    clients.set(brand, { status: 'qr_pending', updated_at: new Date().toISOString() });
    return res.end(JSON.stringify({ ok: true, status: 'qr_pending', qr: null }));
  }
  if (req.url === '/disconnect' && req.method === 'POST') { clients.delete(String(value.brand || '').trim()); return res.end(JSON.stringify({ ok: true })); }
  res.statusCode = 404; return res.end(JSON.stringify({ error: 'not_found' }));
});
server.listen(port, '0.0.0.0');
