import React, { useCallback, useEffect, useState } from 'react';
import { MessageSquareText, RefreshCw } from 'lucide-react';
import { showToast } from './siteBridge';
import {
  brandOptionKey,
  brandOptionLabel,
  brandOptionValue,
  isBrandFailed,
  isBrandProcessing,
  pickReadyBrandId,
} from '../../lib/brandSelection';
import type { SharedDashboardPageContext } from './types';

interface WebChatHistoryProps {
  user: any;
  brands?: any[];
  selectedBrandId?: string;
  setSelectedBrandId?: (id: string) => void;
  sharedContext?: SharedDashboardPageContext;
}

const CSRF_HEADERS = { 'x-requested-with': 'sa-section' };

async function readApi(path: string, query: Record<string, string> = {}) {
  const url = new URL(path, window.location.origin);
  Object.entries(query).forEach(([key, value]) => {
    if (value) url.searchParams.set(key, value);
  });
  const response = await fetch(url.toString(), {
    credentials: 'same-origin',
    headers: { accept: 'application/json', ...CSRF_HEADERS },
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || data.ok === false) {
    throw new Error(data?.message || data?.error || 'The request was rejected.');
  }
  return data;
}

interface GuestSession {
  guest_session_id: string;
  messages?: number;
  first_at?: string;
  last_at?: string;
}

interface ChatMessage {
  role: string;
  content: string;
  created_at?: number | string;
}

export default function WebChatHistory({
  user,
  brands = [],
  selectedBrandId: sharedBrandId = '',
  setSelectedBrandId: setSharedBrandId,
  sharedContext,
}: WebChatHistoryProps) {
  const [localBrandId, setLocalBrandId] = useState('');
  const isSharedLocked = Boolean(sharedContext?.brandId);
  const hasSharedBrandSetter = typeof setSharedBrandId === 'function';
  const selectedBrandId = isSharedLocked
    ? String(sharedContext!.brandId)
    : (hasSharedBrandSetter ? String(sharedBrandId || '') : localBrandId);
  const setSelectedBrandId = (next: string | ((prev: string) => string)) => {
    if (isSharedLocked) return;
    const resolved = typeof next === 'function' ? next(selectedBrandId) : next;
    const value = resolved ? String(resolved) : '';
    setLocalBrandId(value);
    if (hasSharedBrandSetter) setSharedBrandId!(value);
  };
  const [sessions, setSessions] = useState<GuestSession[]>([]);
  const [selectedSession, setSelectedSession] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);

  const brandId = sharedContext?.brandId || selectedBrandId;

  useEffect(() => {
    if (isSharedLocked) {
      setLocalBrandId(String(sharedContext!.brandId));
      return;
    }
    const nextBrandId = pickReadyBrandId(brands, selectedBrandId);
    if (nextBrandId !== selectedBrandId) setSelectedBrandId(nextBrandId);
  }, [brands, selectedBrandId, isSharedLocked, sharedContext?.brandId]);

  const loadSessions = useCallback(async () => {
    if (!brandId) return;
    setLoading(true);
    try {
      const data = await readApi('/api/site/read/web-chat-history/sessions', { brand_id: String(brandId) });
      const rows = Array.isArray(data?.sessions) ? data.sessions : [];
      setSessions(rows);
      setSelectedSession((current) => current || rows[0]?.guest_session_id || '');
      setMessages([]);
    } catch (error: any) {
      showToast(error?.message || 'Could not load chat history sessions.', 'error');
      setSessions([]);
    } finally {
      setLoading(false);
    }
  }, [brandId]);

  useEffect(() => {
    setSelectedSession('');
    setMessages([]);
    void loadSessions();
  }, [brandId, loadSessions]);

  const loadMessages = useCallback(async (guestSessionId: string) => {
    if (!brandId || !guestSessionId) return;
    setLoadingMessages(true);
    try {
      const data = await readApi('/api/site/read/web-chat-history', {
        brand_id: String(brandId),
        guest_session_id: guestSessionId,
      });
      setMessages(Array.isArray(data?.messages) ? data.messages : []);
    } catch (error: any) {
      showToast(error?.message || 'Could not load this conversation.', 'error');
      setMessages([]);
    } finally {
      setLoadingMessages(false);
    }
  }, [brandId]);

  useEffect(() => {
    if (selectedSession) void loadMessages(selectedSession);
  }, [selectedSession, loadMessages]);

  return (
    <div className="ms-page">
      <div className="ms-page-head">
        <div>
          <h2 className="ms-page-title">
            <MessageSquareText size={20} /> Web Chat History
          </h2>
          <p className="ms-page-sub">
            Recent website assistant conversations for your brand. Signed-in customer
            conversations are kept privately on each customer account.
          </p>
        </div>
        <button type="button" className="ms-btn ms-btn-ghost" onClick={() => void loadSessions()} disabled={loading || !brandId}>
          <RefreshCw size={15} /> Refresh
        </button>
      </div>

      <label className="ms-field">
        <span>Brand</span>
        <select value={selectedBrandId} onChange={(event) => setSelectedBrandId(event.target.value)}>
          <option value="">Select a brand</option>
          {(brands || []).map((brand: any, idx: number) => (
            <option
              key={brandOptionKey(brand, idx)}
              value={brandOptionValue(brand)}
              disabled={isBrandProcessing(brand) || isBrandFailed(brand) || !brand?.id}
            >
              {brandOptionLabel(brand)}
            </option>
          ))}
        </select>
      </label>

      {!brandId ? (
        <div className="ms-empty">Select a brand to see its website chat history.</div>
      ) : loading ? (
        <div className="ms-empty">Loading conversations…</div>
      ) : sessions.length === 0 ? (
        <div className="ms-empty">No website conversations yet for this brand.</div>
      ) : (
        <div className="ms-history-layout">
          <div className="ms-history-sessions">
            {sessions.map((session) => (
              <button
                key={session.guest_session_id}
                type="button"
                className={selectedSession === session.guest_session_id ? 'ms-history-session active' : 'ms-history-session'}
                onClick={() => setSelectedSession(session.guest_session_id)}
              >
                <span className="ms-history-session-id">{session.guest_session_id}</span>
                <small>
                  {Number(session.messages || 0)} messages
                  {session.last_at ? ` · ${new Date(session.last_at).toLocaleString()}` : ''}
                </small>
              </button>
            ))}
          </div>
          <div className="ms-history-messages">
            {loadingMessages ? (
              <div className="ms-empty">Loading conversation…</div>
            ) : messages.length === 0 ? (
              <div className="ms-empty">Select a conversation to read it here.</div>
            ) : (
              messages.map((message, index) => (
                <div
                  key={index}
                  className={message.role === 'user' ? 'ms-history-msg ms-history-msg-user' : 'ms-history-msg ms-history-msg-assistant'}
                >
                  <strong>{message.role === 'user' ? 'Visitor' : 'Assistant'}</strong>
                  <p>{message.content}</p>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
