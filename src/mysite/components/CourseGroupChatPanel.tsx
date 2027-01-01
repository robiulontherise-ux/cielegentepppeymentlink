import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Heart,
  Loader2,
  Megaphone,
  MessageSquare,
  Pin,
  Save,
  Send,
  ShieldAlert,
  ThumbsUp,
  Trash2,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  NcCourseChatComment,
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

function safeHttpsAvatar(raw?: string): string {
  const s = String(raw || '').trim();
  if (!s || s.length > 500) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' || u.username || u.password) return '';
    return u.toString();
  } catch {
    return '';
  }
}

function initialsOf(name: string): string {
  const parts = String(name || 'M').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'M';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase();
}

function formatChatTime(iso: string): string {
  try {
    const dt = new Date(iso);
    if (!Number.isFinite(dt.getTime())) return '';
    return dt.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function AvatarBubble({ name, url, isTeacher, size = 'md' }: { name: string; url?: string; isTeacher?: boolean; size?: 'sm' | 'md' }) {
  const [imgErr, setImgErr] = useState(false);
  const safeUrl = imgErr ? '' : safeHttpsAvatar(url);
  const cls = size === 'sm' ? 'w-7 h-7 text-[10px]' : 'w-9 h-9 text-xs';
  if (safeUrl) {
    return (
      <img
        src={safeUrl}
        alt=""
        onError={() => setImgErr(true)}
        className={`${cls} rounded-full object-cover border shrink-0 ${isTeacher ? 'border-teal-400/60' : 'border-slate-600'}`}
      />
    );
  }
  return (
    <div
      aria-hidden="true"
      className={`${cls} rounded-full font-bold flex items-center justify-center shrink-0 border ${
        isTeacher
          ? 'bg-teal-500/20 text-teal-200 border-teal-500/40'
          : 'bg-slate-800 text-slate-200 border-slate-700'
      }`}
    >
      {initialsOf(decodeSafeEntities(name))}
    </div>
  );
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
  const [groupName, setGroupName] = useState(courseTitle || 'Course Group');
  const [pinnedNotice, setPinnedNotice] = useState('');
  const [messages, setMessages] = useState<NcCourseChatMessage[]>([]);
  const [mutedUsers, setMutedUsers] = useState<NcCourseChatMutedUser[]>([]);

  const [chatOpen, setChatOpen] = useState(false);
  const [composer, setComposer] = useState('');
  const [sendAsNotice, setSendAsNotice] = useState(false);
  const [sending, setSending] = useState(false);
  const [teacherName, setTeacherName] = useState('Instructor');
  const [teacherAvatarUrl, setTeacherAvatarUrl] = useState('');
  const [expandedPostIds, setExpandedPostIds] = useState<Record<string, boolean>>({});
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [commentBusyId, setCommentBusyId] = useState<string | null>(null);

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
          setGroupName(decodeSafeEntities(s.group_name || courseTitle || 'Course Group'));
          setPinnedNotice(decodeSafeEntities(s.pinned_notice || ''));
        }
        if (res.data.my_profile) {
          if (res.data.my_profile.display_name) {
            setTeacherName(decodeSafeEntities(res.data.my_profile.display_name));
          }
          if (res.data.my_profile.avatar_url) {
            setTeacherAvatarUrl(res.data.my_profile.avatar_url);
          }
        }
        setMessages(Array.isArray(res.data.messages) ? res.data.messages : []);
        setMutedUsers(Array.isArray(res.data.muted_users) ? res.data.muted_users : []);
      } else {
        setFeedback({ kind: 'err', text: String(res.data?.message || 'Could not load course group.') });
      }
    } catch {
      setFeedback({ kind: 'err', text: 'Could not reach the group service right now.' });
    } finally {
      setLoading(false);
    }
  }, [siteRef, courseId, courseTitle]);

  useEffect(() => {
    setGroupName(courseTitle || 'Course Group');
    loadChat();
  }, [courseId, courseTitle, loadChat]);

  useEffect(() => {
    if (autoOpenModal) setChatOpen(true);
  }, [autoOpenModal]);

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
      const url = ncBuildCourseChatWsUrl(siteRef, courseId, teacherName || 'Instructor', teacherAvatarUrl);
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
                setGroupName(decodeSafeEntities(payload.settings.group_name || courseTitle || 'Course Group'));
                setPinnedNotice(decodeSafeEntities(payload.settings.pinned_notice || ''));
              }
            } else if (payload.type === 'chat:message' && payload.message) {
              setMessages((prev) => (prev.some((m) => m.id === payload.message.id) ? prev : [...prev, payload.message].slice(-500)));
            } else if (payload.type === 'chat:deleted' && payload.message_id) {
              setMessages((prev) => prev.filter((m) => m.id !== payload.message_id));
            } else if (payload.type === 'chat:reaction' && payload.post_id) {
              setMessages((prev) => prev.map((m) => {
                if (m.id !== payload.post_id) return m;
                return {
                  ...m,
                  reaction_counts: payload.reaction_counts || m.reaction_counts,
                  ...(payload.my_reaction !== undefined ? { my_reaction: payload.my_reaction } : {}),
                };
              }));
            } else if (payload.type === 'chat:comment' && payload.post_id && payload.comment) {
              const incoming: NcCourseChatComment = payload.comment;
              setMessages((prev) => prev.map((m) => {
                if (m.id !== payload.post_id) return m;
                const existing = Array.isArray(m.comments) ? m.comments : [];
                if (existing.some((c) => c.id === incoming.id)) return m;
                return { ...m, comments: [...existing, incoming].slice(-200) };
              }));
            } else if (payload.type === 'chat:comment_deleted' && payload.post_id && payload.comment_id) {
              setMessages((prev) => prev.map((m) => {
                if (m.id !== payload.post_id) return m;
                return { ...m, comments: (Array.isArray(m.comments) ? m.comments : []).filter((c) => c.id !== payload.comment_id) };
              }));
            } else if (payload.type === 'chat:settings' && payload.settings) {
              setEnabled(payload.settings.enabled === true);
              setStudentsCanChat(payload.settings.students_can_chat !== false);
              setGroupName(decodeSafeEntities(payload.settings.group_name || courseTitle || 'Course Group'));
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
        ws.onerror = () => startPolling();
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
  }, [chatOpen, courseId, siteRef, teacherName, teacherAvatarUrl, courseTitle]);

  const handleSaveSettings = async (override?: Partial<{ enabled: boolean; students_can_chat: boolean }>) => {
    if (!courseId || !siteRef) return;
    setSaving(true);
    setFeedback(null);
    try {
      const trimmedAvatar = teacherAvatarUrl.trim();
      if (trimmedAvatar && !safeHttpsAvatar(trimmedAvatar)) {
        setFeedback({ kind: 'err', text: 'Instructor profile picture URL must start with https://' });
        setSaving(false);
        return;
      }
      const res = await ncSaveCourseChatSettings(siteRef, courseId, {
        enabled: override?.enabled !== undefined ? override.enabled : enabled,
        students_can_chat: override?.students_can_chat !== undefined ? override.students_can_chat : studentsCanChat,
        group_name: groupName.trim() || courseTitle || 'Course Group',
        pinned_notice: pinnedNotice.trim(),
      });
      if (res.ok && res.data?.ok) {
        const s = res.data.settings;
        if (s) {
          setEnabled(s.enabled === true);
          setStudentsCanChat(s.students_can_chat !== false);
          setGroupName(decodeSafeEntities(s.group_name || courseTitle || 'Course Group'));
          setPinnedNotice(decodeSafeEntities(s.pinned_notice || ''));
        }
        if (teacherName.trim()) {
          await ncCourseChatAction(siteRef, courseId, {
            action: 'update_profile',
            display_name: teacherName.trim(),
            avatar_url: trimmedAvatar,
          }).catch(() => {});
        }
        setFeedback({ kind: 'ok', text: 'Course Group settings saved.' });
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
        avatar_url: safeHttpsAvatar(teacherAvatarUrl),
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
        const errText = typeof res.data?.message === 'string' ? res.data.message : 'Post could not be published.';
        setFeedback({ kind: 'err', text: errText });
      }
    } catch {
      setFeedback({ kind: 'err', text: 'Could not publish post right now.' });
    } finally {
      setSending(false);
    }
  };

  const handleReact = async (postId: string, kind: 'like' | 'love') => {
    const res = await ncCourseChatAction(siteRef, courseId, { action: 'react', post_id: postId, reaction: kind });
    if (res.ok && res.data?.ok) {
      setMessages((prev) => prev.map((m) => {
        if (m.id !== postId) return m;
        return {
          ...m,
          reaction_counts: res.data.reaction_counts || m.reaction_counts,
          my_reaction: res.data.my_reaction ?? '',
        };
      }));
    }
  };

  const handleAddComment = async (postId: string) => {
    const text = String(commentDrafts[postId] || '').trim();
    if (!text || commentBusyId) return;
    setCommentBusyId(postId);
    try {
      const res = await ncCourseChatAction(siteRef, courseId, {
        action: 'add_comment',
        post_id: postId,
        text,
        display_name: teacherName.trim() || 'Instructor',
        avatar_url: safeHttpsAvatar(teacherAvatarUrl),
      });
      if (res.ok && res.data?.ok && res.data.comment) {
        const added = res.data.comment;
        setCommentDrafts((prev) => ({ ...prev, [postId]: '' }));
        setExpandedPostIds((prev) => ({ ...prev, [postId]: true }));
        setMessages((prev) => prev.map((m) => {
          if (m.id !== postId) return m;
          const existing = Array.isArray(m.comments) ? m.comments : [];
          if (existing.some((c) => c.id === added.id)) return m;
          return { ...m, comments: [...existing, added].slice(-200) };
        }));
      } else if (res.data?.message) {
        setFeedback({ kind: 'err', text: String(res.data.message) });
      }
    } finally {
      setCommentBusyId(null);
    }
  };

  const handleDeleteComment = async (postId: string, commentId: string) => {
    const res = await ncCourseChatAction(siteRef, courseId, { action: 'delete_comment', post_id: postId, comment_id: commentId });
    if (res.ok && res.data?.ok) {
      setMessages((prev) => prev.map((m) => (
        m.id !== postId ? m : { ...m, comments: (Array.isArray(m.comments) ? m.comments : []).filter((c) => c.id !== commentId) }
      )));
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
  const orderedPosts = messages.slice().reverse();

  return (
    <div className="p-4 sm:p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h4 className="text-sm font-bold text-white flex items-center gap-2">
            <Users className="w-4 h-4 text-teal-400" />
            <span>Course Group Community</span>
          </h4>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Private Facebook Group–style feed with Notice Board, posts, reactions, and threaded replies. Display names &amp; avatars only — emails and Telegram IDs are never shared.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setChatOpen(true)}
          className="px-3.5 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
        >
          <Users className="w-3.5 h-3.5" />
          <span>Open Group</span>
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
          <span>Loading course group settings...</span>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-white">Enable Course Group</div>
                <div className="text-[11px] text-slate-400">
                  {enabled ? 'Visible to enrolled students in their Groups tab.' : 'Turned off — students cannot enter.'}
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
                <div className="text-xs font-semibold text-white">Member Posting &amp; Comments</div>
                <div className="text-[11px] text-slate-400">
                  {studentsCanChat ? 'All enrolled members can post & reply.' : 'Notice-Only mode — only instructors can post.'}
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
                {studentsCanChat ? 'All Members' : 'Notice-Only'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-slate-300 mb-1">Group Name</label>
              <input
                type="text"
                maxLength={80}
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder={courseTitle || 'Course Group'}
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
            <div>
              <label className="block text-[11px] font-medium text-slate-300 mb-1">Instructor Avatar URL (https://)</label>
              <input
                type="url"
                maxLength={500}
                value={teacherAvatarUrl}
                onChange={(e) => setTeacherAvatarUrl(e.target.value)}
                placeholder="https://example.com/photo.jpg"
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-teal-500"
              />
            </div>
          </div>

          <div>
            <label className="text-[11px] font-medium text-slate-300 mb-1 flex items-center gap-1.5">
              <Pin className="w-3 h-3 text-amber-400" />
              <span>Notice Board Banner (pinned at top of group, max 500 chars)</span>
            </label>
            <textarea
              rows={2}
              maxLength={500}
              value={pinnedNotice}
              onChange={(e) => setPinnedNotice(e.target.value)}
              placeholder="Today's live class at 8 PM — tomorrow's quiz schedule..."
              className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-teal-500 resize-y"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11px] text-slate-400">
              {messages.length} post{messages.length === 1 ? '' : 's'}
              {mutedUsers.length > 0 ? ` · ${mutedUsers.length} muted` : ''}
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={() => handleSaveSettings()}
              className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-60 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              <span>Save Group Settings</span>
            </button>
          </div>
        </div>
      )}

      {mutedUsers.length > 0 && (
        <div className="p-3 rounded-xl bg-slate-950/70 border border-slate-800 space-y-2">
          <div className="text-[11px] font-semibold text-amber-300 flex items-center gap-1.5">
            <ShieldAlert className="w-3.5 h-3.5" />
            <span>Muted / Blocked Members</span>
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
                  <span>Unblock</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {chatOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6">
          <div className="w-full max-w-2xl h-[88vh] max-h-[820px] rounded-2xl bg-slate-900 border border-slate-700 shadow-2xl flex flex-col overflow-hidden">
            {/* Header */}
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-3 bg-slate-950/80">
              <div className="min-w-0">
                <div className="text-sm font-bold text-white truncate flex items-center gap-2">
                  <Users className="w-4 h-4 text-teal-400 shrink-0" />
                  <span className="truncate">{groupName || courseTitle || 'Course Group'}</span>
                </div>
                <div className="text-[11px] text-slate-400">
                  Instructor view · {enabled ? 'Active' : 'Off for students'} · {studentsCanChat ? 'All members can post' : 'Notice-Only mode'}
                </div>
              </div>
              <button
                type="button"
                aria-label="Close course group"
                onClick={closeModal}
                className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Pinned Notice Board banner */}
            {pinnedNotice.trim() && (
              <div className="px-4 py-3 bg-amber-500/12 border-b border-amber-500/30 flex items-start gap-2.5 text-xs text-amber-100">
                <Pin className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-amber-300 mb-0.5">Notice Board</div>
                  <div className="break-words whitespace-pre-wrap leading-relaxed">{pinnedNotice}</div>
                </div>
              </div>
            )}

            {/* Post composer (top, Facebook Group–style) */}
            <form onSubmit={handleSend} className="p-3.5 border-b border-slate-800 bg-slate-950/60 space-y-2">
              <div className="flex items-start gap-2.5">
                <AvatarBubble name={teacherName || 'Instructor'} url={teacherAvatarUrl} isTeacher />
                <textarea
                  rows={2}
                  maxLength={2000}
                  value={composer}
                  onChange={(e) => setComposer(e.target.value)}
                  placeholder={sendAsNotice ? 'Write an announcement for the group...' : 'Create a group post or share class updates...'}
                  className="flex-1 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white text-xs focus:outline-none focus:border-teal-500 resize-none"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pl-11">
                <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={sendAsNotice}
                    onChange={(e) => setSendAsNotice(e.target.checked)}
                    className="accent-amber-400"
                  />
                  <Megaphone className="w-3 h-3 text-amber-400" />
                  <span>Mark as Notice</span>
                </label>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] text-slate-500">{composer.length}/2000</span>
                  <button
                    type="submit"
                    disabled={sending || !composer.trim()}
                    className="px-4 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                    <span>Post</span>
                  </button>
                </div>
              </div>
            </form>

            {/* Posts Feed */}
            <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-slate-950/40">
              {orderedPosts.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center text-xs text-slate-400 gap-1">
                  <Users className="w-6 h-6 text-slate-600" />
                  <span>No posts yet. Share your first class update or welcome post above.</span>
                </div>
              ) : (
                orderedPosts.map((msg) => {
                  const isTeacher = msg.sender_role === 'teacher';
                  const isUserMuted = Boolean(msg.user_key && mutedKeys.has(msg.user_key));
                  const counts = msg.reaction_counts || { like: 0, love: 0 };
                  const comments = Array.isArray(msg.comments) ? msg.comments : [];
                  const expanded = Boolean(expandedPostIds[msg.id]);
                  const draft = commentDrafts[msg.id] || '';
                  return (
                    <div
                      key={msg.id}
                      className={`p-3.5 rounded-xl border space-y-2.5 ${
                        msg.is_notice
                          ? 'bg-amber-500/10 border-amber-500/35'
                          : isTeacher
                          ? 'bg-teal-500/10 border-teal-500/30'
                          : 'bg-slate-900 border-slate-800'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <AvatarBubble name={msg.display_name} url={msg.avatar_url} isTeacher={isTeacher} />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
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
                            </div>
                            <div className="text-[10px] text-slate-500">{formatChatTime(msg.created_at)}</div>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {!isTeacher && msg.user_key && (
                            <button
                              type="button"
                              title={isUserMuted ? 'Unblock student' : 'Block / Mute student'}
                              onClick={() => (isUserMuted ? handleUnmute(msg.user_key!) : handleMute(msg.user_key!, msg.display_name))}
                              className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                            >
                              {isUserMuted ? <Volume2 className="w-3.5 h-3.5 text-emerald-300" /> : <VolumeX className="w-3.5 h-3.5 text-amber-300" />}
                            </button>
                          )}
                          <button
                            type="button"
                            title="Delete post"
                            onClick={() => handleDeleteMessage(msg.id)}
                            className="p-1.5 rounded-md bg-slate-800 hover:bg-rose-500/20 text-slate-300 hover:text-rose-300 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="text-xs text-slate-100 whitespace-pre-wrap break-words leading-relaxed">
                        {decodeSafeEntities(msg.text)}
                      </div>

                      {/* Reactions & Comment toggle bar */}
                      <div className="pt-2 border-t border-slate-800/80 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleReact(msg.id, 'like')}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                            msg.my_reaction === 'like'
                              ? 'bg-sky-500/20 border-sky-500/40 text-sky-300'
                              : 'bg-slate-950/60 border-slate-800 text-slate-300 hover:border-slate-600'
                          }`}
                        >
                          <ThumbsUp className="w-3 h-3" />
                          <span>Like</span>
                          <span className="tabular-nums opacity-80">{counts.like || 0}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleReact(msg.id, 'love')}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                            msg.my_reaction === 'love'
                              ? 'bg-rose-500/20 border-rose-500/40 text-rose-300'
                              : 'bg-slate-950/60 border-slate-800 text-slate-300 hover:border-slate-600'
                          }`}
                        >
                          <Heart className="w-3 h-3" />
                          <span>Love</span>
                          <span className="tabular-nums opacity-80">{counts.love || 0}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setExpandedPostIds((prev) => ({ ...prev, [msg.id]: !expanded }))}
                          className="ml-auto px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-slate-950/60 border border-slate-800 text-slate-300 hover:border-slate-600 inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <MessageSquare className="w-3 h-3" />
                          <span>{comments.length} Comment{comments.length === 1 ? '' : 's'}</span>
                        </button>
                      </div>

                      {/* Expandable Threaded Comments */}
                      {expanded && (
                        <div className="pt-2 space-y-2 border-t border-slate-800/60">
                          {comments.length === 0 ? (
                            <div className="text-[11px] text-slate-500 px-1">No comments yet.</div>
                          ) : (
                            comments.map((c) => {
                              const cTeacher = c.sender_role === 'teacher';
                              return (
                                <div key={c.id} className="flex items-start gap-2 pl-2 border-l-2 border-slate-700/80">
                                  <AvatarBubble name={c.display_name} url={c.avatar_url} isTeacher={cTeacher} size="sm" />
                                  <div className="flex-1 min-w-0 bg-slate-950/70 border border-slate-800 rounded-lg px-2.5 py-1.5">
                                    <div className="flex items-center justify-between gap-2">
                                      <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                                        <span className="text-[11px] font-bold text-white truncate">{decodeSafeEntities(c.display_name)}</span>
                                        {cTeacher && (
                                          <span className="px-1 py-0.5 rounded bg-teal-500/20 text-teal-300 text-[9px] font-bold">
                                            Instructor
                                          </span>
                                        )}
                                        <span className="text-[10px] text-slate-500">{formatChatTime(c.created_at)}</span>
                                      </div>
                                      <button
                                        type="button"
                                        title="Delete comment"
                                        onClick={() => handleDeleteComment(msg.id, c.id)}
                                        className="p-0.5 rounded text-slate-500 hover:text-rose-300 cursor-pointer"
                                      >
                                        <Trash2 className="w-3 h-3" />
                                      </button>
                                    </div>
                                    <div className="text-[11px] text-slate-200 whitespace-pre-wrap break-words mt-0.5">
                                      {decodeSafeEntities(c.text)}
                                    </div>
                                  </div>
                                </div>
                              );
                            })
                          )}
                          <div className="flex items-center gap-2 pt-1">
                            <input
                              type="text"
                              maxLength={1000}
                              value={draft}
                              onChange={(e) => setCommentDrafts((prev) => ({ ...prev, [msg.id]: e.target.value }))}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void handleAddComment(msg.id);
                                }
                              }}
                              placeholder="Write a reply..."
                              className="flex-1 px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-white text-[11px] focus:outline-none focus:border-teal-500"
                            />
                            <button
                              type="button"
                              disabled={commentBusyId === msg.id || !draft.trim()}
                              onClick={() => void handleAddComment(msg.id)}
                              className="px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-[11px] font-bold cursor-pointer"
                            >
                              Reply
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
              <div ref={bottomRef} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
