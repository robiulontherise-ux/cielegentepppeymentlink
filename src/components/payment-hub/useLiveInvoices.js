// Live invoice / inventory sync over the checkoutworker Hibernatable WebSocket.
//
// The socket is opened on `invoice_store_1:<client_id>` (never deleted), so a shard
// rollover never disconnects the dashboard. Every `invoice.paid`, `invoice.cancelled`,
// `invoice.call_log` or `invoice.created` event re-renders the open screen instantly.

import { useEffect, useRef } from 'react';
import { getBillingSessionToken } from '../my-section/billingClient';
import { fetchAccessMe } from './accessClient';

const CHECKOUT_BASE = String(
  import.meta?.env?.VITE_CHECKOUT_WORKER_URL || 'https://checkout.socialagent.site',
).replace(/\/+$/, '');

export function liveSocketUrl({ clientId, token, scope = 'invoice' }) {
  const ws = CHECKOUT_BASE.replace(/^http/i, 'ws');
  const query = new URLSearchParams({
    client_id: String(clientId || ''),
    scope: String(scope || 'invoice'),
    token: String(token || ''),
  });
  return `${ws}/ws/live?${query.toString()}`;
}

// `enabled` false keeps the socket closed (e.g. a teacher or a logged-out visitor).
export default function useInvoiceLiveSync({ enabled = true, scope = 'invoice', onEvent } = {}) {
  const handlerRef = useRef(onEvent);
  handlerRef.current = onEvent;

  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || typeof window.WebSocket !== 'function') return undefined;
    let socket = null;
    let closed = false;
    let attempts = 0;
    let retryTimer = null;
    let pingTimer = null;

    async function connect() {
      const token = getBillingSessionToken();
      if (!token) return;
      let clientId = '';
      try {
        const me = await fetchAccessMe();
        clientId = String(me?.data?.client_id || '');
      } catch {
        clientId = '';
      }
      if (!clientId || closed) return;
      try {
        socket = new window.WebSocket(liveSocketUrl({ clientId, token, scope }));
      } catch {
        return;
      }
      socket.onopen = () => {
        attempts = 0;
        pingTimer = window.setInterval(() => {
          try {
            socket?.send(JSON.stringify({ type: 'ping' }));
          } catch {
            // ignore
          }
        }, 45000);
      };
      socket.onmessage = (event) => {
        let frame = null;
        try {
          frame = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!frame || frame.type === 'hello' || frame.type === 'pong') return;
        try {
          handlerRef.current?.(frame);
        } catch {
          // a render error must never kill the live channel
        }
      };
      socket.onclose = () => {
        if (pingTimer) window.clearInterval(pingTimer);
        if (closed || attempts >= 5) return;
        attempts += 1;
        retryTimer = window.setTimeout(connect, 2000 * attempts);
      };
      socket.onerror = () => {
        try {
          socket?.close();
        } catch {
          // ignore
        }
      };
    }

    connect();
    return () => {
      closed = true;
      if (retryTimer) window.clearTimeout(retryTimer);
      if (pingTimer) window.clearInterval(pingTimer);
      try {
        socket?.close();
      } catch {
        // ignore
      }
    };
  }, [enabled, scope]);
}
