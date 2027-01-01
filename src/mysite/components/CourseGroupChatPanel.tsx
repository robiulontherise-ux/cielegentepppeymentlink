import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Loader2,
  Megaphone,
  MessageSquare,
  Pin,
  Save,
  Send,
  ShieldAlert,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  NcCourseChatMessage,
  NcCourseChatMutedUser,
  NcSiteRef,
  ncBuildCourseChatWsUrl,
  ncCourseChatAction,
  ncGetCourseChat,
  ncSaveCourseChatSettings,
} from '../lib/nocodeAdmin';

function decodeSafeEntities(raw: string): string {
  return String(raw || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function formatChatTime(iso: string): string {
  try {
    const dt = new Date(iso);
    if (!Number.isFinite(dt.getTime())) return '';
    return dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

interface CourseGroupChatPanelProps {
  siteRef: NcSiteRef | null;
  courseId: string;
  courseTitle: string;
  autoOpenModal?: boolean;
  onModalClosed?: () => void;
}

export default function CourseGroupChatPanel({
  siteRef,
  courseId,
  courseTitle,
  autoOpenModal = false,
  onModalClosed,
}: CourseGroupChatPanelProps) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [enabled, setEnabled] = useState(false);
  const [studentsCanChat, setStudentsCanChat] = useState(true);
  const [groupName, setGroupName] = useState(courseTitle || 'Course Group Chat');
  const [pinnedNotice, setPinnedNotice] = useState('');
  const [messages, setMessages] = useState<NcCourseChatMessage[]>([]);
  const [mutedUsers, setMutedUsers] = useState<NcCourseChatMutedUser[]>([]);

  const [chatOpen, setChatOpen] = useState(false);
  const [composer, setComposer] = useState('');
  const [sendAsNotice, setSendAsNotice] = useState(false);
  const [sending, setSending] = useState(false);
  const [teacherName, setTeacherName] = useState('Instructor');

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const loadChat = useCallback(async () => {
    if (!courseId || !siteRef) return;
    setLoading(true);
    setFeedback(null);
    try {
      const res = await ncGetCourseChat(siteRef, courseId);
      if (res.ok && res.data?.ok) {
        const s = res.data.settings;
        if (s) {
          setEnabled(s.enabled === true);
          setStudentsCanChat(s.students_can_chat !== false);
          setGroupName(decodeSafeEntities(s.group_name || courseTitle || 'Course Group Chat'));
          setPinnedNotice(decodeSafeEntities(s.pinned_notice || ''));
        }
        setMessages(Array.isArray(res.data.messages) ? res.data.messages : []);
        setMutedUsers(Array.isArray(res.data.muted_users) ? res.data.muted_users : []);
      } else {
        setFeedback({ kind: 'err', text: String(res.data?.message || 'Could not load course group chat.') });
      }
    } catch {
      setFeedback({ kind: 'err', text: 'Could not reach the group chat service right now.' });
    } finally {
      setLoading(false);
    }
  }, [siteRef, courseId, courseTitle]);

  useEffect(() => {
    setGroupName(courseTitle || 'Course Group Chat');
    loadChat();
  }, [courseId, courseTitle, loadChat]);

  useEffect(() => {
    if (autoOpenModal) setChatOpen(true);
  }, [autoOpenModal]);

  // Connect real-time WebSocket when the chat modal is open, with automatic fallback polling.
  useEffect(() => {
    if (!chatOpen || !courseId || !siteRef) return undefined;
    let active = true;
    let pollId: number | null = null;

    const startPolling = () => {
      if (pollId !== null) return;
      pollId = window.setInterval(() => {
        if (!active || document.hidden) return;
        ncGetCourseChat(siteRef, courseId)
          .then((res) => {
            if (!active || !res.ok || !res.data?.ok) return;
            setMessages(Array.isArray(res.data.messages) ? res.data.messages : []);
            setMutedUsers(Array.isArray(res.data.muted_users) ? res.data.muted_users : []);
            if (res.data.settings) {
              setEnabled(res.data.settings.enabled === true);
              setStudentsCanChat(res.data.settings.students_can_chat !== false);
              setPinnedNotice(decodeSafeEntities(res.data.settings.pinned_notice || ''));
            }
          })
          .catch(() => {});
      }, 6000);
    };

    const connect = () => {
      if (!active) return;
      const url = ncBuildCourseChatWsUrl(siteRef, courseId, teacherName || 'Instructor');
      if (!url) {
        startPolling();
        return;
      }
      try {
        const ws = new WebSocket(url);
        wsRef.current = ws;
        ws.onmessage = (evt) => {
          try {
            const payload = JSON.parse(String(evt.data || '{}'));
            if (payload.type === 'chat:init') {
              if (Array.isArray(payload.messages)) setMessages(payload.messages);
              if (Array.isArray(payload.muted_users)) setMutedUsers(payload.muted_users);
              if (payload.settings) {
                setEnabled(payload.settings.enabled === true);
                setStudentsCanChat(payload.settings.students_can_chat !== false);
                setGroupName(decodeSafeEntities(payload.settings.group_name || courseTitle || 'Course Group Chat'));
                setPinnedNotice(decodeSafeEntities(payload.settings.pinned_notice || ''));
              }
            } else if (payload.type === 'chat:message' && payload.message) {
              setMessages((prev) => (prev.some((m) => m.id === payload.message.id) ? prev : [...prev, payload.message].slice(-500)));
            } else if (payload.type === 'chat:deleted' && payload.message_id) {
              setMessages((prev) => prev.filter((m) => m.id !== payload.message_id));
            } else if (payload.type === 'chat:settings' && payload.settings) {
              setEnabled(payload.settings.enabled === true);
              setStudentsCanChat(payload.settings.students_can_chat !== false);
              setGroupName(decodeSafeEntities(payload.settings.group_name || courseTitle || 'Course Group Chat'));
              setPinnedNotice(decodeSafeEntities(payload.settings.pinned_notice || ''));
            } else if (payload.type === 'chat:muted_users' && Array.isArray(payload.muted_users)) {
              setMutedUsers(payload.muted_users);
            } else if (payload.type === 'chat:error' && payload.message) {
              setFeedback({ kind: 'err', text: String(payload.message) });
            }
          } catch {
            // ignore malformed frame
          }
        };
        ws.onerror = () => {
          startPolling();
        };
        ws.onclose = () => {
          if (!active) return;
          startPolling();
          reconnectTimerRef.current = window.setTimeout(connect, 4000);
        };
      } catch {
        startPolling();
      }
    };

    connect();

    return () => {
      active = false;
      if (pollId !== null) window.clearInterval(pollId);
      if (reconnectTimerRef.current !== null) window.clearTimeout(reconnectTimerRef.current);
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // ignore
        }
        wsRef.current = null;
      }
    };
  }, [chatOpen, courseId, siteRef, teacherName, courseTitle]);

  useEffect(() => {
    if (chatOpen) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [messages.length, chatOpen]);

  const handleSaveSettings = async (override?: Partial<{ enabled: boolean; students_can_chat: boolean }>) => {
    if (!courseId || !siteRef) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await ncSaveCourseChatSettings(siteRef, courseId, {
        enabled: override?.enabled !== undefined ? override.enabled : enabled,
        students_can_chat: override?.students_can_chat !== undefined ? override.students_can_chat : studentsCanChat,
        group_name: groupName.trim() || courseTitle || 'Course Group Chat',
        pinned_notice: pinnedNotice.trim(),
      });
      if (res.ok && res.data?.ok) {
        const s = res.data.settings;
        if (s) {
          setEnabled(s.enabled === true);
          setStudentsCanChat(s.students_can_chat !== false);
          setGroupName(decodeSafeEntities(s.group_name || courseTitle || 'Course Group Chat'));
          setPinnedNotice(decodeSafeEntities(s.pinned_notice || ''));
        }
        setFeedback({ kind: 'ok', text: 'Group chat settings saved.' });
      } else {
        setFeedback({ kind: 'err', text: String(res.data?.message || 'Could not save settings.') });
      }
    } catch {
      setFeedback({ kind: 'err', text: 'Network error while saving settings.' });
    } finally {
      setSaving(false);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = composer.trim();
    if (!text || sending) return;
    setSending(true);
    setFeedback(null);
    try {
      const res = await ncCourseChatAction(siteRef, courseId, {
        action: 'send_message',
        text,
        display_name: teacherName.trim() || 'Instructor',
        is_notice: sendAsNotice,
      });
      if (res.ok && res.data?.ok) {
        setComposer('');
        setSendAsNotice(false);
        const msg = res.data.message;
        if (msg && typeof msg === 'object') {
          setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg].slice(-500)));
        }
      } else {
        const errText = typeof res.data?.message === 'string' ? res.data.message : 'Message could not be sent.';
        setFeedback({ kind: 'err', text: errText });
      }
    } catch {
      setFeedback({ kind: 'err', text: 'Could not send message right now.' });
    } finally {
      setSending(false);
    }
  };

  const handleDeleteMessage = async (messageId: string) => {
    if (!messageId) return;
    const res = await ncCourseChatAction(siteRef, courseId, { action: 'delete_message', message_id: messageId });
    if (res.ok && res.data?.ok) {
      setMessages((prev) => prev.filter((m) => m.id !== messageId));
    }
  };

  const handleMute = async (userKey: string, displayName: string) => {
    if (!userKey) return;
    const res = await ncCourseChatAction(siteRef, courseId, {
      action: 'mute_user',
      user_key: userKey,
      display_name: decodeSafeEntities(displayName),
    });
    if (res.ok && res.data?.ok && Array.isArray(res.data.muted_users)) {
      setMutedUsers(res.data.muted_users);
    }
  };

  const handleUnmute = async (userKey: string) => {
    if (!userKey) return;
    const res = await ncCourseChatAction(siteRef, courseId, {
      action: 'unmute_user',
      user_key: userKey,
    });
    if (res.ok && res.data?.ok && Array.isArray(res.data.muted_users)) {
      setMutedUsers(res.data.muted_users);
    }
  };

  const closeModal = () => {
    setChatOpen(false);
    onModalClosed?.();
  };

  const mutedKeys = new Set(mutedUsers.map((u) => u.user_key));

  return (
    <div className="p-4 sm:p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h4 className="text-sm font-bold text-white flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-teal-400" />
            <span>Course Group Chat</span>
          </h4>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Private chat room for enrolled students of this course. Display names only — emails and Telegram IDs are never shared.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setChatOpen(true)}
          className="px-3.5 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
        >
          <MessageSquare className="w-3.5 h-3.5" />
          <span>Open Group Chat</span>
        </button>
      </div>

      {feedback && (
        <div
          className={`px-3 py-2 rounded-xl border text-xs ${
            feedback.kind === 'ok'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-200'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {loading ? (
        <div className="py-6 flex items-center justify-center gap-2 text-xs text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Loading group chat settings...</span>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-white">Enable Group Chat</div>
                <div className="text-[11px] text-slate-400">
                  {enabled ? 'Visible to enrolled students.' : 'Turned off — students cannot enter.'}
                </div>
              </div>
              <button
                type="button"
                aria-pressed={enabled}
                onClick={() => {
                  const next = !enabled;
                  setEnabled(next);
                  handleSaveSettings({ enabled: next });
                }}
                className={`px-3 py-1.5 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                  enabled
                    ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                    : 'bg-slate-800 border-slate-700 text-slate-300'
                }`}
              >
                {enabled ? 'ON' : 'OFF'}
              </button>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-white">Allow Student Messaging</div>
                <div className="text-[11px] text-slate-400">
                  {studentsCanChat ? 'Students can reply freely.' : 'Notice-Only mode — only instructors can post.'}
                </div>
              </div>
              <button
                type="button"
                aria-pressed={studentsCanChat}
                onClick={() => {
                  const next = !studentsCanChat;
                  setStudentsCanChat(next);
                  handleSaveSettings({ students_can_chat: next });
                }}
                className={`px-3 py-1.5 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                  studentsCanChat
                    ? 'bg-sky-500/20 border-sky-500/40 text-sky-300'
                    : 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                }`}
              >
                {studentsCanChat ? 'ON' : 'Notice-Only'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-slate-300 mb-1">Group Name</label>
              <input
                type="text"
                maxLength={80}
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder={courseTitle || 'Course Group Chat'}
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-teal-500"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-300 mb-1">Instructor Display Name</label>
              <input
                type="text"
                maxLength={40}
                value={teacherName}
                onChange={(e) => setTeacherName(e.target.value)}
                placeholder="Instructor"
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-teal-500"
              />
            </div>
          </div>

          <div>
            <label className="text-[11px] font-medium text-slate-300 mb-1 flex items-center gap-1.5">
              <Pin className="w-3 h-3 text-amber-400" />
              <span>Pinned Notice / Announcement (max 500 chars)</span>
            </label>
            <textarea
              rows={2}
              maxLength={500}
              value={pinnedNotice}
              onChange={(e) => setPinnedNotice(e.target.value)}
              placeholder="Share class updates, exam reminders, or group guidelines..."
              className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-teal-500 resize-y"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11px] text-slate-400">
              {messages.length} message{messages.length === 1 ? '' : 's'}
              {mutedUsers.length > 0 ? ` · ${mutedUsers.length} muted` : ''}
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={() => handleSaveSettings()}
              className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-60 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              <span>Save Chat Settings</span>
            </button>
          </div>
        </div>
      )}

      {mutedUsers.length > 0 && (
        <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800 space-y-2">
          <div className="text-[11px] font-semibold text-amber-300 flex items-center gap-1.5">
            <ShieldAlert className="w-3.5 h-3.5" />
            <span>Muted Members</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {mutedUsers.map((u) => (
              <div key={u.user_key} className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-[11px] text-slate-200">
                <span>{decodeSafeEntities(u.display_name)}</span>
                <button
                  type="button"
                  onClick={() => handleUnmute(u.user_key)}
                  className="text-emerald-300 hover:text-emerald-200 font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <Volume2 className="w-3 h-3" />
                  <span>Unmute</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {chatOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6">
          <div className="w-full max-w-2xl h-[85vh] max-h-[760px] rounded-2xl bg-slate-900 border border-slate-700 shadow-2xl flex flex-col overflow-hidden">
            {/* Header */}
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-3 bg-slate-950/70">
              <div className="min-w-0">
                <div className="text-sm font-bold text-white truncate flex items-center gap-2">
                  <MessageSquare className="w-4 h-4 text-teal-400 shrink-0" />
                  <span className="truncate">{groupName || courseTitle || 'Course Group Chat'}</span>
                </div>
                <div className="text-[11px] text-slate-400">
                  Teacher view · {enabled ? 'Active' : 'Off for students'} · {studentsCanChat ? 'Open discussion' : 'Notice-only mode'}
                </div>
              </div>
              <button
                type="button"
                aria-label="Close group chat"
                onClick={closeModal}
                className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Pinned notice banner */}
            {pinnedNotice.trim() && (
              <div className="px-4 py-2.5 bg-amber-500/10 border-b border-amber-500/25 flex items-start gap-2 text-xs text-amber-100">
                <Pin className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                <div className="min-w-0 break-words whitespace-pre-wrap">{pinnedNotice}</div>
              </div>
            )}

            {/* Message list */}
            <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-950/40">
              {messages.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center text-xs text-slate-400 gap-1">
                  <MessageSquare className="w-6 h-6 text-slate-600" />
                  <span>No messages yet. Post a welcome note or pinned announcement.</span>
                </div>
              ) : (
                messages.map((msg) => {
                  const isTeacher = msg.sender_role === 'teacher';
                  const isUserMuted = Boolean(msg.user_key && mutedKeys.has(msg.user_key));
                  return (
                    <div
                      key={msg.id}
                      className={`p-3 rounded-xl border ${
                        msg.is_notice
                          ? 'bg-amber-500/10 border-amber-500/35'
                          : isTeacher
                          ? 'bg-teal-500/10 border-teal-500/30'
                          : 'bg-slate-900 border-slate-800'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                          <span className="text-xs font-bold text-white truncate">
                            {decodeSafeEntities(msg.display_name)}
                          </span>
                          {isTeacher && (
                            <span className="px-1.5 py-0.5 rounded bg-teal-500/20 text-teal-300 text-[10px] font-bold">
                              Instructor
                            </span>
                          )}
                          {msg.is_notice && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-bold">
                              Notice
                            </span>
                          )}
                          {isUserMuted && (
                            <span className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 text-[10px] font-bold">
                              Muted
                            </span>
                          )}
                          <span className="text-[10px] text-slate-500">{formatChatTime(msg.created_at)}</span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {!isTeacher && msg.user_key && (
                            <button
                              type="button"
                              title={isUserMuted ? 'Unmute student' : 'Mute student'}
                              onClick={() => (isUserMuted ? handleUnmute(msg.user_key!) : handleMute(msg.user_key!, msg.display_name))}
                              className="p-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                            >
                              {isUserMuted ? <Volume2 className="w-3 h-3 text-emerald-300" /> : <VolumeX className="w-3 h-3 text-amber-300" />}
                            </button>
                          )}
                          <button
                            type="button"
                            title="Delete message"
                            onClick={() => handleDeleteMessage(msg.id)}
                            className="p-1 rounded-md bg-slate-800 hover:bg-rose-500/20 text-slate-300 hover:text-rose-300 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                      <div className="text-xs text-slate-100 whitespace-pre-wrap break-words leading-relaxed">
                        {decodeSafeEntities(msg.text)}
                      </div>
                    </div>
                  );
                })
              )}
              <div ref={bottomRef} />
            </div>

            {/* Composer */}
            <form onSubmit={handleSend} className="p-3 border-t border-slate-800 bg-slate-950/70 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={sendAsNotice}
                    onChange={(e) => setSendAsNotice(e.target.checked)}
                    className="accent-amber-400"
                  />
                  <Megaphone className="w-3 h-3 text-amber-400" />
                  <span>Post as Notice / Announcement</span>
                </label>
                <span className="text-[10px] text-slate-500">{composer.length}/1000</span>
              </div>
              <div className="flex items-end gap-2">
                <textarea
                  rows={2}
                  maxLength={1000}
                  value={composer}
                  onChange={(e) => setComposer(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleSend(e);
                    }
                  }}
                  placeholder={sendAsNotice ? 'Write an instructor notice...' : 'Write a message to students...'}
                  className="flex-1 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white text-xs focus:outline-none focus:border-teal-500 resize-none"
                />
                <button
                  type="submit"
                  disabled={sending || !composer.trim()}
                  className="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  <span>Send</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
