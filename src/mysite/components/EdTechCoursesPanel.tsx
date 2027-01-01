import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  BookOpen,
  CalendarClock,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  ExternalLink,
  FileText,
  Film,
  GraduationCap,
  HardDrive,
  Image as ImageIcon,
  Info,
  Link2,
  Loader2,
  MessageSquare,
  Pencil,
  Plus,
  Radio,
  RefreshCw,
  Trash2,
  UploadCloud,
  Video,
  Wallet,
  X,
} from 'lucide-react';
import { SiteSettings } from '../types';
import {
  NcEdtechQuota,
  NcExamWallet,
  NcSiteRef,
  ncCreateLiveRoom,
  ncDeleteCourse,
  ncDeleteEdtechMedia,
  ncDeleteExam,
  ncFetchCourseMediaUrl,
  ncGetEdtechQuota,
  ncGetExamAnalytics,
  ncGetExamWallet,
  ncImportCourseContent,
  ncIsSiteConfigured,
  ncListCourses,
  ncListExams,
  ncMintLiveJoinLink,
  ncPresignEdtechR2Upload,
  ncSaveCourse,
  ncSaveExam,
  ncStreamDirectUpload,
  ncUploadEdtechMedia,
  ncUploadExamPdf,
  ncUploadToDirectUrl,
  ncUploadToPresignedPut,
} from '../lib/nocodeAdmin';
import { resolveSiteKind, safeHttpsUrl } from '../lib/mediaUtils';
import { showConfirm } from '../../components/my-site/siteBridge';
import { billingUrl, createExamWalletTopupInvoice } from '../../components/my-section/billingClient';
import CourseGroupChatPanel from './CourseGroupChatPanel';

const VIDEO_MAX_BYTES = 100 * 1024 * 1024; // 100 MB
const THUMB_MAX_BYTES = 3 * 1024 * 1024; // 3 MB
const NOTES_MAX_BYTES = 25 * 1024 * 1024; // 25 MB
const ALLOWED_VIDEO_MIME = new Set(['video/mp4', 'video/webm', 'video/x-m4v']);
const ALLOWED_THUMB_MIME = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const ALLOWED_NOTES_EXT = new Set(['pdf', 'txt', 'md', 'doc', 'docx']);

interface EdTechLesson {
  id: string;
  title: string;
  serial: number;
  type: 'video' | 'live';
  duration_mins: number;
  video_uid?: string;
  video_signed?: boolean;
  video_r2_key?: string;
  video_url?: string;
  thumb_url?: string;
  thumb_r2_key?: string;
  notes_url?: string;
  notes_key?: string;
  notes_name?: string;
  source_course_id?: string;
  source_lesson_id?: string;
  live?: Record<string, any>;
}

interface EdTechSubject {
  id: string;
  name: string;
  serial: number;
  source_course_id?: string;
  source_subject_id?: string;
  lessons: EdTechLesson[];
}

interface EdTechLiveClass {
  id: string;
  subject_id?: string;
  title: string;
  schedule_at: string;
  join_url: string;
  replay_url?: string;
  meeting_id?: string;
}

interface EdTechCourse {
  course_id: string;
  title: string;
  description?: string;
  state?: 'active' | 'hidden' | 'archived' | string;
  status?: 'active' | 'hidden' | 'archived' | string;
  class_name?: string;
  subject?: string;
  subjects?: EdTechSubject[];
  thumb_url?: string;
  video_uid?: string;
  video_signed?: boolean;
  video_url?: string;
  live_classes?: EdTechLiveClass[];
  live_class?: {
    title?: string;
    schedule_at?: string;
    join_url?: string;
    replay_url?: string;
    placeholder?: string;
  };
  live_attendance?: Record<string, {
    live_class_id: string;
    unique_joined: number;
    currently_active: number;
    total_participant_seconds: number;
    total_participant_minutes: number;
  }>;
  enrolled_students?: number;
  analytics?: {
    enrolled_students: number;
    total_watched_seconds: number;
    total_watched_minutes: number;
    total_completions: number;
  };
  deliverables?: {
    telegram_group_id?: string;
    has_telegram_group?: boolean;
    study_files?: Array<{ id?: string; label: string; key?: string; url?: string; content_type?: string }>;
    resource_links?: Array<{ id?: string; label: string; url: string }>;
  };
  reviews_enabled?: boolean;
  seoTitle?: string;
  seoDescription?: string;
  updated_at?: string;
  created_at?: string;
}

type ExamTypeKind = 'online_mcq' | 'offline_omr' | 'offline_cq';
type NegativeRuleKind = 'none' | 'per_wrong' | 'per_n_wrong';
type ReleasePolicyKind = 'immediate' | 'after_deadline' | 'manual';

interface ExamQuestionItem {
  id: string;
  text: string;
  options: [string, string, string, string];
  correct_index: number;
  marks: number;
  negative?: number | null;
  explanation?: string;
}

interface CourseExamGroup {
  id: string;
  title: string;
  subject_id?: string;
  subject_name?: string;
  chapter?: string;
  class_name?: string;
  mode: 'mcq' | 'offline';
  exam_type?: ExamTypeKind;
  exam_type_label?: string;
  duration_mins: number;
  grace_mins?: number;
  upload_grace_min?: number;
  negative_enabled?: boolean;
  negative_rule?: NegativeRuleKind;
  negative_mark?: number;
  negative_wrong_count?: number;
  negative_penalty_marks?: number;
  negative_rule_label?: string;
  pass_marks?: number;
  max_marks?: number;
  release_answers?: ReleasePolicyKind;
  release_scores?: ReleasePolicyKind;
  status?: 'draft' | 'published';
  questions: ExamQuestionItem[];
  pdf_key?: string;
  pdf_url?: string;
  question_pdf_name?: string;
  ideal_answer_key?: string;
  ideal_answer_name?: string;
  rubric?: string;
  updated_at?: string;
}

interface ExamAnalyticsData {
  total_attempts: number;
  participation: number;
  avg_percent: number;
  top_percent: number;
  pass_rate: number;
  negative_total: number;
  exam_wise: Array<{
    id: string;
    title?: string;
    exam_type?: string;
    subject_name?: string;
    attempts: number;
    participation?: number;
    avg_percent: number;
    top_percent: number;
    pass_rate?: number;
  }>;
  subject_wise: Array<{
    id: string;
    subject_name?: string;
    attempts: number;
    participation?: number;
    avg_percent: number;
    top_percent: number;
    pass_rate?: number;
  }>;
}

type CourseBuilderTab = 'videos' | 'live' | 'exams' | 'chat' | 'info';

function createEmptyQuestion(index: number): ExamQuestionItem {
  return {
    id: `q-${index + 1}`,
    text: '',
    options: ['', '', '', ''],
    correct_index: 0,
    marks: 1,
  };
}

interface EdTechCoursesPanelProps {
  siteSettings?: SiteSettings | null;
  onNotice?: (message: string) => void;
  onCoursesChanged?: (courses: EdTechCourse[]) => void;
}

function slugifyId(value: string, fallback = ''): string {
  const cleaned = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function normalizeHost(val?: string | null): string {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
}

function resolveLiveBaseUrl(siteSettings?: SiteSettings | null): string {
  const custom = normalizeHost((siteSettings as any)?.custom_domain || siteSettings?.domain);
  if (custom && !custom.includes(' ')) return `https://${custom}`;
  const sub = normalizeHost(siteSettings?.subdomain);
  if (sub && !sub.includes(' ')) {
    const host = sub.includes('.') ? sub : `${sub}.socialagent.site`;
    return `https://${host}`;
  }
  return '';
}

function mapUploadError(status: number, message?: string, code?: string): string {
  if (code === 'r2_quota_exhausted') {
    return message || 'Your private storage quota is full. Upgrade your EdTech storage plan in Billing (10 GB / 50 GB / 100 GB) to upload more files.';
  }
  if (code === 'quota_exhausted' || status === 402) {
    return message || 'Your Adaptive Streaming watch-minute quota is exhausted. Top up your plan in Service Billing or switch to Low-Cost Direct Video.';
  }
  if (code === 'stream_feature_disabled') {
    return message || 'Adaptive Streaming is coming soon. Please use Standard / Direct Upload.';
  }
  if (status === 401 || status === 403) {
    return message || 'Authentication required or access denied. Please refresh your session or sign in again.';
  }
  if (status === 413) {
    return message || 'File exceeds the allowed size limit (100 MB max for videos, 3 MB max for thumbnails).';
  }
  if (status === 415) {
    return message || 'Unsupported file format. Use MP4 or WebM for videos, and JPG, PNG, or WebP for thumbnails.';
  }
  if (status === 503) {
    return 'Social Agent Private Cloud Storage is temporarily unavailable. Please try again later.';
  }
  return message || `Request failed (HTTP ${status || 'error'}). Please retry.`;
}

const PrivateLessonThumb: React.FC<{
  site: NcSiteRef;
  courseId: string;
  thumbUrl?: string;
  thumbKey?: string;
  localPreview?: string;
  alt: string;
}> = ({ site, courseId, thumbUrl, thumbKey, localPreview, alt }) => {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    if (localPreview || thumbUrl || !thumbKey) {
      setBlobUrl(null);
      return;
    }
    let active = true;
    let created: string | null = null;
    ncFetchCourseMediaUrl(site, courseId, thumbKey).then((url) => {
      if (!active) {
        if (url) URL.revokeObjectURL(url);
        return;
      }
      if (url) {
        created = url;
        setBlobUrl(url);
      } else {
        setFailed(true);
      }
    });
    return () => {
      active = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [site, courseId, thumbUrl, thumbKey, localPreview]);

  const src = localPreview || thumbUrl || blobUrl || '';
  if (src && !failed) {
    return (
      <img
        src={src}
        alt={alt}
        onError={() => setFailed(true)}
        className="w-20 h-12 rounded-lg object-cover border border-slate-700 shrink-0 bg-slate-950"
      />
    );
  }
  return (
    <div className="w-20 h-12 rounded-lg border border-slate-700 bg-slate-950 flex items-center justify-center shrink-0 text-slate-600">
      <Film className="w-5 h-5" />
    </div>
  );
};

export const EdTechCoursesPanel: React.FC<EdTechCoursesPanelProps> = ({
  siteSettings,
  onNotice,
  onCoursesChanged,
}) => {
  const siteRef = useMemo<NcSiteRef>(
    () => ({
      brand_unique_code: siteSettings?.brand_unique_code || null,
      subdomain: siteSettings?.subdomain || null,
      domain: (siteSettings as any)?.custom_domain || siteSettings?.domain || null,
      site_type: resolveSiteKind(siteSettings?.site_type),
    }),
    [siteSettings],
  );
  const siteConfigured = ncIsSiteConfigured(siteRef);
  const liveBaseUrl = useMemo(() => resolveLiveBaseUrl(siteSettings), [siteSettings]);

  const [courses, setCourses] = useState<EdTechCourse[]>([]);
  const coursesLoadedRef = useRef(false);
  const onCoursesChangedRef = useRef(onCoursesChanged);
  onCoursesChangedRef.current = onCoursesChanged;
  useEffect(() => {
    if (!coursesLoadedRef.current) return;
    onCoursesChangedRef.current?.(courses);
  }, [courses]);
  const [loadingCourses, setLoadingCourses] = useState(false);
  const [selectedCourseId, setSelectedCourseId] = useState<string>('');
  const [panelError, setPanelError] = useState<string | null>(null);
  const [panelSuccess, setPanelSuccess] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Create new course state
  const [showNewCourse, setShowNewCourse] = useState(false);
  const [newCourseId, setNewCourseId] = useState('');
  const [newCourseTitle, setNewCourseTitle] = useState('');
  const [newCourseClass, setNewCourseClass] = useState('');
  const [creatingCourse, setCreatingCourse] = useState(false);

  // Active tab inside the selected course builder
  const [courseTab, setCourseTab] = useState<CourseBuilderTab>('videos');

  // Upload / Lesson editor state
  const [uploadMode, setUploadMode] = useState<'private' | 'streaming'>('private');
  const [editingLesson, setEditingLesson] = useState<{ subjectId: string; lessonId: string } | null>(null);
  const [subjectName, setSubjectName] = useState('Main Lessons');
  const [lessonTitle, setLessonTitle] = useState('');
  const [lessonId, setLessonId] = useState('');
  const [lessonIdTouched, setLessonIdTouched] = useState(false);
  const [durationMins, setDurationMins] = useState('');
  const [maxDurationMins, setMaxDurationMins] = useState('60');
  const [lessonVideoUrl, setLessonVideoUrl] = useState('');

  // Live Classes tab state (subject-wise array, backwards-compatible with legacy live_class)
  const [liveClasses, setLiveClasses] = useState<EdTechLiveClass[]>([]);
  const [editingLiveId, setEditingLiveId] = useState<string | null>(null);
  const [liveSubjectName, setLiveSubjectName] = useState('');
  const [liveClassNumber, setLiveClassNumber] = useState('');
  const [liveTitle, setLiveTitle] = useState('');
  const [liveScheduleMode, setLiveScheduleMode] = useState<'now' | 'later'>('now');
  const [liveScheduleAt, setLiveScheduleAt] = useState('');
  const [liveJoinUrl, setLiveJoinUrl] = useState('');
  const [liveReplayUrl, setLiveReplayUrl] = useState('');
  const [liveMeetingId, setLiveMeetingId] = useState('');
  const [savingLive, setSavingLive] = useState(false);
  const [startingLiveId, setStartingLiveId] = useState<string | null>(null);
  const [joiningLiveId, setJoiningLiveId] = useState<string | null>(null);
  const [readyLiveLink, setReadyLiveLink] = useState<{ id: string; url: string } | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [liveSuccess, setLiveSuccess] = useState<string | null>(null);
  const [liveNowTick, setLiveNowTick] = useState(() => Date.now());

  // Course Info & Course Access Deliverables state
  const [infoTitle, setInfoTitle] = useState('');
  const [infoDescription, setInfoDescription] = useState('');
  const [infoThumbUrl, setInfoThumbUrl] = useState('');
  const [infoReviewsEnabled, setInfoReviewsEnabled] = useState(true);
  const [infoSeoTitle, setInfoSeoTitle] = useState('');
  const [infoSeoDescription, setInfoSeoDescription] = useState('');
  const [infoTgGroupId, setInfoTgGroupId] = useState('');
  const [infoStudyFiles, setInfoStudyFiles] = useState<Array<{ id: string; label: string; key: string; url: string }>>([]);
  const [infoResourceLinks, setInfoResourceLinks] = useState<Array<{ id: string; label: string; url: string }>>([]);
  const [savingInfo, setSavingInfo] = useState(false);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [infoSuccess, setInfoSuccess] = useState<string | null>(null);

  // Exams & Quizzes tab state
  const [exams, setExams] = useState<CourseExamGroup[]>([]);
  const [loadingExams, setLoadingExams] = useState(false);
  const [examAnalytics, setExamAnalytics] = useState<ExamAnalyticsData | null>(null);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);
  const [examWallet, setExamWallet] = useState<NcExamWallet | null>(null);
  const [loadingExamWallet, setLoadingExamWallet] = useState(false);
  const [showExamLedger, setShowExamLedger] = useState(false);
  const [showExamTopupPicker, setShowExamTopupPicker] = useState(false);
  const [examTopupAmountUsd, setExamTopupAmountUsd] = useState<number>(10);
  const [creatingExamTopup, setCreatingExamTopup] = useState(false);
  const [examTopupPayUrl, setExamTopupPayUrl] = useState<string>('');
  const [examsNeedsTopup, setExamsNeedsTopup] = useState(false);
  const [examsError, setExamsError] = useState<string | null>(null);
  const [examsSuccess, setExamsSuccess] = useState<string | null>(null);
  const [savingExam, setSavingExam] = useState(false);
  const [deletingExamId, setDeletingExamId] = useState<string | null>(null);
  const [editingExamId, setEditingExamId] = useState<string | null>(null);
  const [examTitle, setExamTitle] = useState('');
  const [examSubject, setExamSubject] = useState('');
  const [examChapter, setExamChapter] = useState('');
  const [examType, setExamType] = useState<ExamTypeKind>('online_mcq');
  const [examDurationMins, setExamDurationMins] = useState('30');
  const [examUploadGraceMin, setExamUploadGraceMin] = useState('10');
  const [examMaxMarks, setExamMaxMarks] = useState('');
  const [examNegativeEnabled, setExamNegativeEnabled] = useState(false);
  const [examNegativeRule, setExamNegativeRule] = useState<NegativeRuleKind>('per_wrong');
  const [examNegativeMark, setExamNegativeMark] = useState('0.25');
  const [examNegativeWrongCount, setExamNegativeWrongCount] = useState('4');
  const [examNegativePenaltyMarks, setExamNegativePenaltyMarks] = useState('1');
  const [examPassMarks, setExamPassMarks] = useState('0');
  const [examReleaseAnswers, setExamReleaseAnswers] = useState<ReleasePolicyKind>('immediate');
  const [examReleaseScores, setExamReleaseScores] = useState<ReleasePolicyKind>('immediate');
  const [examStatus, setExamStatus] = useState<'published' | 'draft'>('published');
  const [examRubric, setExamRubric] = useState('');
  const [examPdfKey, setExamPdfKey] = useState('');
  const [examPdfFilename, setExamPdfFilename] = useState('');
  const [examPdfUrl, setExamPdfUrl] = useState('');
  const [uploadingExamPdf, setUploadingExamPdf] = useState(false);
  const [examIdealKey, setExamIdealKey] = useState('');
  const [examIdealFilename, setExamIdealFilename] = useState('');
  const [uploadingIdealPdf, setUploadingIdealPdf] = useState(false);
  const [examQuestions, setExamQuestions] = useState<ExamQuestionItem[]>([createEmptyQuestion(0)]);
  const examMode: 'mcq' | 'offline' = examType === 'online_mcq' ? 'mcq' : 'offline';

  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [thumbFile, setThumbFile] = useState<File | null>(null);
  const [notesFile, setNotesFile] = useState<File | null>(null);
  const [existingNotesName, setExistingNotesName] = useState<string>('');
  const [existingNotesKey, setExistingNotesKey] = useState<string>('');
  const [thumbLocalPreview, setThumbLocalPreview] = useState<string>('');
  const [sessionThumbPreviews, setSessionThumbPreviews] = useState<Record<string, string>>({});

  // Archive & cross-course import state
  const [archivingCourseId, setArchivingCourseId] = useState<string | null>(null);
  const [showImportPanel, setShowImportPanel] = useState(false);
  const [importMode, setImportMode] = useState<'subject' | 'lesson'>('subject');
  const [importSourceCourseId, setImportSourceCourseId] = useState('');
  const [importSourceSubjectId, setImportSourceSubjectId] = useState('');
  const [importSourceLessonId, setImportSourceLessonId] = useState('');
  const [importTargetSubjectName, setImportTargetSubjectName] = useState('');
  const [importingContent, setImportingContent] = useState(false);
  const [openingNotesKey, setOpeningNotesKey] = useState<string | null>(null);

  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [uploadStage, setUploadStage] = useState<string>('');
  const [formError, setFormError] = useState<string | null>(null);
  const [formWarning, setFormWarning] = useState<string | null>(null);
  const [savingCourse, setSavingCourse] = useState(false);

  const videoInputRef = useRef<HTMLInputElement>(null);
  const thumbInputRef = useRef<HTMLInputElement>(null);
  const notesInputRef = useRef<HTMLInputElement>(null);
  const examPdfInputRef = useRef<HTMLInputElement>(null);
  const examIdealInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!thumbFile) {
      setThumbLocalPreview('');
      return;
    }
    const url = URL.createObjectURL(thumbFile);
    setThumbLocalPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [thumbFile]);

  const [quota, setQuota] = useState<NcEdtechQuota | null>(null);
  const [r2DirectConfigured, setR2DirectConfigured] = useState(false);
  const [streamEnabled, setStreamEnabled] = useState(false);

  const loadQuota = useCallback(async () => {
    if (!siteConfigured) return;
    try {
      const res = await ncGetEdtechQuota(siteRef);
      if (res.ok && res.data?.quota) {
        setQuota(res.data.quota);
      }
      const r2Info = (res.data as any)?.integrations?.r2;
      if (r2Info && typeof r2Info === 'object') {
        setR2DirectConfigured(r2Info.direct_upload_configured === true);
      }
      const flag = (res.data as any)?.edtech_stream_enabled === true
        || (res.data as any)?.integrations?.stream?.feature_enabled === true;
      setStreamEnabled(flag);
      if (!flag) {
        setUploadMode((prev) => (prev === 'streaming' ? 'private' : prev));
      }
    } catch {
      // Keep UI functional even if quota endpoint is temporarily unreachable.
    }
  }, [siteConfigured, siteRef]);

  const getLocalTzLabel = () => {
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local';
      const offsetMin = -new Date().getTimezoneOffset();
      const sign = offsetMin >= 0 ? '+' : '-';
      const absH = Math.floor(Math.abs(offsetMin) / 60);
      const absM = Math.abs(offsetMin) % 60;
      const utcTag = absM ? `UTC${sign}${absH}:${String(absM).padStart(2, '0')}` : `UTC${sign}${absH}`;
      return `${tz} (${utcTag})`;
    } catch {
      return 'Local time';
    }
  };

  const toLocalDatetimeInput = (raw: string) => {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return '';
    const d = new Date(trimmed);
    if (!Number.isFinite(d.getTime())) return trimmed.slice(0, 16);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const localDatetimeInputToIso = (raw: string) => {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return '';
    if (/(Z|[+-]\d{2}:\d{2})$/i.test(trimmed)) return trimmed;
    const d = new Date(trimmed);
    return Number.isFinite(d.getTime()) ? d.toISOString() : trimmed;
  };

  const formatLocalSchedule = (raw: string) => {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return 'Unscheduled';
    const d = new Date(trimmed);
    if (!Number.isFinite(d.getTime())) return trimmed.replace('T', ' ');
    try {
      return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    } catch {
      return trimmed.replace('T', ' ');
    }
  };

  const formatLiveCountdown = (raw: string, nowMs: number) => {
    const ms = raw ? Date.parse(raw) : NaN;
    if (!Number.isFinite(ms)) return '';
    const diffSec = Math.floor((ms - nowMs) / 1000);
    if (diffSec <= 0) return 'Live now';
    const d = Math.floor(diffSec / 86400);
    const h = Math.floor((diffSec % 86400) / 3600);
    const m = Math.floor((diffSec % 3600) / 60);
    const s = diffSec % 60;
    if (d > 0) return `Starts in ${d}d ${h}h ${m}m`;
    if (h > 0) return `Starts in ${h}h ${m}m ${s}s`;
    if (m > 0) return `Starts in ${m}m ${s}s`;
    return `Starts in ${s}s`;
  };

  useEffect(() => {
    if (courseTab !== 'live') return undefined;
    const timer = window.setInterval(() => setLiveNowTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [courseTab]);

  const loadCourses = useCallback(async (keepSelectedId?: string) => {
    if (!siteConfigured) return;
    setLoadingCourses(true);
    setPanelError(null);
    try {
      const res = await ncListCourses(siteRef);
      if (!res.ok) {
        setPanelError(mapUploadError(res.status, res.data?.message || res.data?.error, res.data?.code || res.data?.error));
        return;
      }
      const list = Array.isArray(res.data?.courses) ? (res.data.courses as EdTechCourse[]) : [];
      coursesLoadedRef.current = true;
      setCourses(list);
      setSelectedCourseId((prev) => {
        const target = keepSelectedId || prev;
        if (target && list.some((c) => c.course_id === target)) return target;
        return list[0]?.course_id || '';
      });
    } catch (err: any) {
      setPanelError(err?.message || 'Failed to load courses.');
    } finally {
      setLoadingCourses(false);
    }
  }, [siteConfigured, siteRef]);

  useEffect(() => {
    void loadCourses();
    void loadQuota();
  }, [loadCourses, loadQuota]);

  const selectedCourse = useMemo(
    () => courses.find((c) => c.course_id === selectedCourseId) || null,
    [courses, selectedCourseId],
  );

  // Sync Live Class & Course Info forms whenever the selected course changes
  useEffect(() => {
    if (!selectedCourse) {
      setLiveClasses([]);
      setEditingLiveId(null);
      setLiveSubjectName('');
      setLiveClassNumber('');
      setLiveTitle('');
      setLiveScheduleMode('now');
      setLiveScheduleAt('');
      setLiveJoinUrl('');
      setLiveReplayUrl('');
      setInfoTitle('');
      setInfoDescription('');
      setInfoThumbUrl('');
      setInfoReviewsEnabled(true);
      setInfoSeoTitle('');
      setInfoSeoDescription('');
      setInfoTgGroupId('');
      setInfoStudyFiles([]);
      setInfoResourceLinks([]);
      setExams([]);
      return;
    }
    const hydrated: EdTechLiveClass[] = Array.isArray(selectedCourse.live_classes) && selectedCourse.live_classes.length > 0
      ? selectedCourse.live_classes.map((entry, idx) => ({
          id: String(entry.id || `live-${idx + 1}`),
          subject_id: entry.subject_id || '',
          title: entry.title || '',
          schedule_at: entry.schedule_at || '',
          join_url: entry.join_url || '',
          replay_url: entry.replay_url || '',
          meeting_id: entry.meeting_id || '',
        }))
      : ((selectedCourse.live_class?.title || selectedCourse.live_class?.schedule_at || selectedCourse.live_class?.join_url || selectedCourse.live_class?.replay_url)
          ? [{
              id: 'live-1',
              subject_id: '',
              title: selectedCourse.live_class.title || 'Live Class',
              schedule_at: selectedCourse.live_class.schedule_at || '',
              join_url: selectedCourse.live_class.join_url || '',
              replay_url: selectedCourse.live_class.replay_url || '',
            }]
          : []);
    setLiveClasses(hydrated);
    setEditingLiveId(null);
    setLiveSubjectName('');
    setLiveClassNumber('');
    setLiveTitle('');
    setLiveScheduleMode('now');
    setLiveScheduleAt('');
    setLiveJoinUrl('');
    setLiveReplayUrl('');
    setInfoTitle(selectedCourse.title || '');
    setInfoDescription(selectedCourse.description || '');
    setInfoThumbUrl(selectedCourse.thumb_url || '');
    setInfoReviewsEnabled(selectedCourse.reviews_enabled !== false);
    setInfoSeoTitle(selectedCourse.seoTitle || '');
    setInfoSeoDescription(selectedCourse.seoDescription || '');
    const del = selectedCourse.deliverables;
    setInfoTgGroupId(typeof del?.telegram_group_id === 'string' ? del.telegram_group_id : '');
    setInfoStudyFiles(
      Array.isArray(del?.study_files)
        ? del.study_files.map((f, idx) => ({
            id: f.id || `file-${idx + 1}`,
            label: f.label || '',
            key: f.key || '',
            url: f.url || '',
          }))
        : [],
    );
    setInfoResourceLinks(
      Array.isArray(del?.resource_links)
        ? del.resource_links.map((l, idx) => ({
            id: l.id || `res-${idx + 1}`,
            label: l.label || '',
            url: l.url || '',
          }))
        : [],
    );
    setLiveError(null);
    setLiveSuccess(null);
    setInfoError(null);
    setInfoSuccess(null);
  }, [selectedCourse]);

  const loadExams = useCallback(async (courseId: string) => {
    if (!siteConfigured || !courseId) {
      setExams([]);
      setExamAnalytics(null);
      return;
    }
    setLoadingExams(true);
    setLoadingAnalytics(true);
    setLoadingExamWallet(true);
    setExamsError(null);
    try {
      const [res, aRes, wRes] = await Promise.all([
        ncListExams(siteRef, courseId),
        ncGetExamAnalytics(siteRef, courseId).catch(() => null),
        ncGetExamWallet(siteRef).catch(() => null),
      ]);
      if (wRes && wRes.ok && wRes.data) {
        setExamWallet({
          month: wRes.data.month || '',
          balance_usd: Number(wRes.data.balance_usd) || 0,
          balance_display: Number(wRes.data.balance_display) || 0,
          free_quota: Number(wRes.data.free_quota ?? 10),
          free_used: Number(wRes.data.free_used) || 0,
          free_remaining: Number(wRes.data.free_remaining ?? 10),
          rates: wRes.data.rates || { mcqFreeExamsPerMonth: 10, mcqExtraExamUsd: 1.0, omrPerPageUsd: 0.02, cqPerPageUsd: 0.05 },
          ledger: Array.isArray(wRes.data.ledger) ? wRes.data.ledger : [],
        });
      }
      if (!res.ok) {
        setExamsError(mapUploadError(res.status, res.data?.message));
        return;
      }
      setExams(Array.isArray(res.data?.groups) ? (res.data.groups as CourseExamGroup[]) : []);
      if (aRes && aRes.ok && aRes.data) {
        setExamAnalytics({
          total_attempts: Number(aRes.data.total_attempts) || 0,
          participation: Number(aRes.data.participation) || 0,
          avg_percent: Number(aRes.data.avg_percent) || 0,
          top_percent: Number(aRes.data.top_percent) || 0,
          pass_rate: Number(aRes.data.pass_rate) || 0,
          negative_total: Number(aRes.data.negative_total) || 0,
          exam_wise: Array.isArray(aRes.data.exam_wise) ? aRes.data.exam_wise : [],
          subject_wise: Array.isArray(aRes.data.subject_wise) ? aRes.data.subject_wise : [],
        });
      } else {
        setExamAnalytics(null);
      }
    } catch (err: any) {
      setExamsError(err?.message || 'Failed to load exams.');
    } finally {
      setLoadingExams(false);
      setLoadingAnalytics(false);
      setLoadingExamWallet(false);
    }
  }, [siteConfigured, siteRef]);

  useEffect(() => {
    if (selectedCourseId && courseTab === 'exams') {
      void loadExams(selectedCourseId);
    }
  }, [selectedCourseId, courseTab, loadExams]);

  const resetExamForm = () => {
    setEditingExamId(null);
    setExamTitle('');
    setExamSubject('');
    setExamChapter('');
    setExamType('online_mcq');
    setExamDurationMins('30');
    setExamUploadGraceMin('10');
    setExamMaxMarks('');
    setExamNegativeEnabled(false);
    setExamNegativeRule('per_wrong');
    setExamNegativeMark('0.25');
    setExamNegativeWrongCount('4');
    setExamNegativePenaltyMarks('1');
    setExamPassMarks('0');
    setExamReleaseAnswers('immediate');
    setExamReleaseScores('immediate');
    setExamStatus('published');
    setExamRubric('');
    setExamPdfKey('');
    setExamPdfFilename('');
    setExamPdfUrl('');
    setExamIdealKey('');
    setExamIdealFilename('');
    if (examPdfInputRef.current) examPdfInputRef.current.value = '';
    if (examIdealInputRef.current) examIdealInputRef.current.value = '';
    setExamQuestions([createEmptyQuestion(0)]);
    setExamsError(null);
    setExamsSuccess(null);
  };

  const selectedSubjects = useMemo<EdTechSubject[]>(
    () => (Array.isArray(selectedCourse?.subjects) ? selectedCourse!.subjects! : []),
    [selectedCourse],
  );

  const totalLessonsCount = useMemo(
    () => selectedSubjects.reduce((sum, subj) => sum + (Array.isArray(subj.lessons) ? subj.lessons.length : 0), 0),
    [selectedSubjects],
  );

  const resetLessonForm = () => {
    setEditingLesson(null);
    setLessonTitle('');
    setLessonId('');
    setLessonIdTouched(false);
    setDurationMins('');
    setLessonVideoUrl('');
    setVideoFile(null);
    setThumbFile(null);
    setNotesFile(null);
    setExistingNotesName('');
    setExistingNotesKey('');
    setFormError(null);
    setFormWarning(null);
    setUploadProgress(0);
    setUploadStage('');
    if (videoInputRef.current) videoInputRef.current.value = '';
    if (thumbInputRef.current) thumbInputRef.current.value = '';
    if (notesInputRef.current) notesInputRef.current.value = '';
  };

  const handleSelectCourse = (courseId: string) => {
    setSelectedCourseId(courseId);
    const course = courses.find((c) => c.course_id === courseId);
    const firstSubj = course?.subjects?.[0]?.name;
    setSubjectName(firstSubj || 'Main Lessons');
    setCourseTab('videos');
    resetLessonForm();
    resetExamForm();
    setPanelSuccess(null);
  };

  const handleCopy = async (value: string, key: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      setPanelError('Could not copy to clipboard. Please copy the link manually.');
    }
  };

  const handleCreateCourse = async (e: React.FormEvent) => {
    e.preventDefault();
    setPanelError(null);
    setPanelSuccess(null);
    const rawTitle = newCourseTitle.trim();
    const rawId = newCourseId.trim();
    if (!rawTitle && !rawId) {
      setPanelError('Please enter a course title.');
      return;
    }
    const id = slugifyId(rawId || rawTitle, `course-${Date.now().toString(36)}`);
    const title = rawTitle || id;
    setCreatingCourse(true);
    try {
      const res = await ncSaveCourse(siteRef, id, {
        title,
        class_name: newCourseClass.trim(),
        state: 'active',
      });
      if (!res.ok) {
        setPanelError(mapUploadError(res.status, res.data?.message || res.data?.error, res.data?.code || res.data?.error));
        return;
      }
      const created = (res.data?.course || null) as EdTechCourse | null;
      const createdId = created?.course_id || res.data?.course_id || res.data?.id || '';
      if (!created || !createdId) {
        setPanelError('Server did not return the created course record. Please refresh and try again.');
        return;
      }
      const normalizedCreated: EdTechCourse = { ...created, course_id: createdId };
      coursesLoadedRef.current = true;
      setCourses((prev) => {
        const filtered = prev.filter((c) => c.course_id !== normalizedCreated.course_id);
        return [normalizedCreated, ...filtered];
      });
      setSelectedCourseId(normalizedCreated.course_id);
      setSubjectName(normalizedCreated.subjects?.[0]?.name || 'Main Lessons');
      setCourseTab('videos');
      setNewCourseId('');
      setNewCourseTitle('');
      setNewCourseClass('');
      setShowNewCourse(false);
      resetLessonForm();
      resetExamForm();
      const msg = `Course "${title}" created! Add videos, live class schedule, or exams using the 4 tabs on the right.`;
      setPanelSuccess(msg);
      onNotice?.(msg);
    } catch (err: any) {
      setPanelError(err?.message || 'Failed to create course.');
    } finally {
      setCreatingCourse(false);
    }
  };

  const handleToggleArchiveCourse = async (course: EdTechCourse) => {
    const isArchived = (course.state === 'archived' || course.status === 'archived');
    const nextState: 'active' | 'archived' = isArchived ? 'active' : 'archived';
    setArchivingCourseId(course.course_id);
    setPanelError(null);
    setPanelSuccess(null);
    try {
      const res = await ncSaveCourse(siteRef, course.course_id, {
        title: course.title || course.course_id,
        state: nextState,
        status: nextState,
      });
      if (!res.ok) {
        setPanelError(mapUploadError(res.status, res.data?.message));
        return;
      }
      const updated = (res.data?.course || { ...course, state: nextState, status: nextState }) as EdTechCourse;
      setCourses((prev) => prev.map((c) => (c.course_id === updated.course_id ? updated : c)));
      const msg = nextState === 'archived'
        ? `Archived "${course.title || course.course_id}". Safe for enrolled students & reuse.`
        : `Restored "${course.title || course.course_id}" to active.`;
      setPanelSuccess(msg);
      onNotice?.(msg);
    } catch (err: any) {
      setPanelError(err?.message || 'Failed to update course status.');
    } finally {
      setArchivingCourseId(null);
    }
  };

  const handleOpenPrivateNotes = async (courseId: string, notesKey: string, notesName?: string) => {
    setOpeningNotesKey(notesKey);
    setPanelError(null);
    try {
      const blobUrl = await ncFetchCourseMediaUrl(siteRef, courseId, notesKey);
      if (!blobUrl) {
        setPanelError('Could not load private PDF / notes file.');
        return;
      }
      const anchor = document.createElement('a');
      anchor.href = blobUrl;
      anchor.download = notesName || 'lesson-notes.pdf';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
    } catch (err: any) {
      setPanelError(err?.message || 'Failed to download private notes.');
    } finally {
      setOpeningNotesKey(null);
    }
  };

  const otherCourses = useMemo(
    () => courses.filter((c) => c.course_id !== selectedCourseId),
    [courses, selectedCourseId],
  );
  const importSourceCourse = useMemo(
    () => otherCourses.find((c) => c.course_id === importSourceCourseId) || null,
    [otherCourses, importSourceCourseId],
  );
  const importSourceSubjects = useMemo<EdTechSubject[]>(
    () => (Array.isArray(importSourceCourse?.subjects) ? importSourceCourse!.subjects! : []),
    [importSourceCourse],
  );
  const importSourceSubject = useMemo(
    () => importSourceSubjects.find((s) => s.id === importSourceSubjectId) || null,
    [importSourceSubjects, importSourceSubjectId],
  );

  const handleImportContent = async () => {
    if (!selectedCourse || !importSourceCourseId || !importSourceSubjectId) {
      setPanelError('Choose a source course and module to link.');
      return;
    }
    if (importMode === 'lesson' && !importSourceLessonId) {
      setPanelError('Choose a source lesson to link.');
      return;
    }
    setImportingContent(true);
    setPanelError(null);
    setPanelSuccess(null);
    try {
      const res = await ncImportCourseContent(siteRef, selectedCourse.course_id, {
        mode: importMode,
        source_course_id: importSourceCourseId,
        source_subject_id: importSourceSubjectId,
        ...(importMode === 'lesson' ? { source_lesson_id: importSourceLessonId } : {}),
        ...(importMode === 'lesson' && importTargetSubjectName.trim()
          ? { target_subject_name: importTargetSubjectName.trim() }
          : {}),
      });
      if (!res.ok) {
        setPanelError(mapUploadError(res.status, res.data?.message));
        return;
      }
      const updated = res.data?.course as EdTechCourse;
      if (updated) {
        setCourses((prev) => prev.map((c) => (c.course_id === updated.course_id ? updated : c)));
      }
      setShowImportPanel(false);
      setImportSourceLessonId('');
      setImportTargetSubjectName('');
      const msg = `Linked ${importMode} from "${importSourceCourseId}" without duplicating media files.`;
      setPanelSuccess(msg);
      onNotice?.(msg);
    } catch (err: any) {
      setPanelError(err?.message || 'Failed to link content.');
    } finally {
      setImportingContent(false);
    }
  };

  const handleDeleteCourse = async (course: EdTechCourse) => {
    const confirmed = await showConfirm({
      title: 'Delete Course?',
      message: `Remove "${course.title || course.course_id}" from the course list? Existing uploaded media keys will no longer be linked.`,
      confirmText: 'Delete Course',
    });
    if (!confirmed) return;
    setPanelError(null);
    setPanelSuccess(null);
    try {
      const res = await ncDeleteCourse(siteRef, course.course_id);
      if (!res.ok) {
        setPanelError(mapUploadError(res.status, res.data?.message));
        return;
      }
      if ((res.data as any)?.quota) setQuota((res.data as any).quota as NcEdtechQuota);
      setCourses((prev) => prev.filter((c) => c.course_id !== course.course_id));
      if (selectedCourseId === course.course_id) {
        setSelectedCourseId('');
        resetLessonForm();
      }
      const msg = `Deleted course "${course.title || course.course_id}".`;
      setPanelSuccess(msg);
      onNotice?.(msg);
    } catch (err: any) {
      setPanelError(err?.message || 'Failed to delete course.');
    }
  };

  const handlePickVideo = (file: File | null) => {
    setFormError(null);
    setFormWarning(null);
    if (!file) {
      setVideoFile(null);
      return;
    }
    if (uploadMode === 'private') {
      const mime = String(file.type || '').split(';')[0].trim().toLowerCase();
      const ext = String(file.name || '').split('.').pop()?.toLowerCase() || '';
      const validVideo = ALLOWED_VIDEO_MIME.has(mime)
        || ((!mime || mime === 'application/octet-stream') && (ext === 'mp4' || ext === 'webm' || ext === 'm4v'));
      if (!validVideo) {
        setFormError('Only MP4 and WebM videos are supported for Social Agent Private Cloud Storage.');
        if (videoInputRef.current) videoInputRef.current.value = '';
        setVideoFile(null);
        return;
      }
      if (file.size <= 0) {
        setFormError('Selected video file is empty.');
        if (videoInputRef.current) videoInputRef.current.value = '';
        setVideoFile(null);
        return;
      }
      if (!r2DirectConfigured && file.size > VIDEO_MAX_BYTES) {
        setFormError(
          `Standard upload supports up to 100 MB per video (selected ${formatBytes(file.size)}). For larger HD or multi-GB course videos, choose Option B — Adaptive Streaming.`,
        );
        if (videoInputRef.current) videoInputRef.current.value = '';
        setVideoFile(null);
        return;
      }
      if (r2DirectConfigured && quota && typeof quota.r2_bytes_left === 'number' && file.size > quota.r2_bytes_left) {
        setFormError(`Not enough private storage quota for this file (${formatBytes(file.size)} needed, ${formatBytes(quota.r2_bytes_left)} left). Upgrade your EdTech storage plan.`);
        if (videoInputRef.current) videoInputRef.current.value = '';
        setVideoFile(null);
        return;
      }
    } else if (!String(file.type || '').startsWith('video/')) {
      setFormError('Please select a valid video file for Adaptive Streaming.');
      if (videoInputRef.current) videoInputRef.current.value = '';
      setVideoFile(null);
      return;
    }
    setVideoFile(file);
  };

  const handlePickThumb = (file: File | null) => {
    setFormError(null);
    if (!file) {
      setThumbFile(null);
      return;
    }
    if (!ALLOWED_THUMB_MIME.has(String(file.type || '').toLowerCase())) {
      setFormError('Only JPG, PNG, and WebP thumbnails are allowed.');
      if (thumbInputRef.current) thumbInputRef.current.value = '';
      setThumbFile(null);
      return;
    }
    if (file.size <= 0 || file.size > THUMB_MAX_BYTES) {
      setFormError(`Thumbnail must be 3 MB or smaller (selected file is ${formatBytes(file.size)}).`);
      if (thumbInputRef.current) thumbInputRef.current.value = '';
      setThumbFile(null);
      return;
    }
    setThumbFile(file);
  };

  const handlePickNotes = (file: File | null) => {
    setFormError(null);
    if (!file) {
      setNotesFile(null);
      return;
    }
    const ext = String(file.name || '').split('.').pop()?.toLowerCase() || '';
    if (!ALLOWED_NOTES_EXT.has(ext)) {
      setFormError('Only PDF, TXT, MD, DOC, and DOCX files are allowed for lesson notes.');
      if (notesInputRef.current) notesInputRef.current.value = '';
      setNotesFile(null);
      return;
    }
    if (file.size <= 0 || file.size > NOTES_MAX_BYTES) {
      setFormError(`Notes file must be 25 MB or smaller (selected file is ${formatBytes(file.size)}).`);
      if (notesInputRef.current) notesInputRef.current.value = '';
      setNotesFile(null);
      return;
    }
    setNotesFile(file);
  };

  const upsertLessonAndSave = async (
    course: EdTechCourse,
    targetSubjectName: string,
    lessonPatch: Partial<EdTechLesson> & { id: string; title: string },
    previousRef?: { subjectId: string; lessonId: string } | null,
  ) => {
    const cleanSubjectName = targetSubjectName.trim() || 'Main Lessons';
    const targetSubjectId = slugifyId(cleanSubjectName, 'subject-1');
    const existingSubjects: EdTechSubject[] = (Array.isArray(course.subjects) ? course.subjects : []).map((s, idx) => ({
      ...s,
      serial: s.serial || idx + 1,
      lessons: Array.isArray(s.lessons) ? s.lessons.map((l) => ({ ...l })) : [],
    }));

    // If editing a lesson and moving it to another subject, remove from previous location first.
    let existingLesson: EdTechLesson | null = null;
    if (previousRef) {
      const prevSubj = existingSubjects.find((s) => s.id === previousRef.subjectId);
      if (prevSubj) {
        const found = prevSubj.lessons.find((l) => l.id === previousRef.lessonId);
        if (found) existingLesson = found;
        prevSubj.lessons = prevSubj.lessons.filter((l) => l.id !== previousRef.lessonId);
      }
    }

    let destSubj = existingSubjects.find(
      (s) => s.id === targetSubjectId || s.name.trim().toLowerCase() === cleanSubjectName.toLowerCase(),
    );
    if (!destSubj) {
      destSubj = {
        id: targetSubjectId,
        name: cleanSubjectName,
        serial: existingSubjects.length + 1,
        lessons: [],
      };
      existingSubjects.push(destSubj);
    }

    const existingInDest = destSubj.lessons.find((l) => l.id === lessonPatch.id);
    const mergedLesson: EdTechLesson = {
      id: lessonPatch.id,
      title: lessonPatch.title,
      serial: existingLesson?.serial || existingInDest?.serial || destSubj.lessons.length + 1,
      type: existingLesson?.type || existingInDest?.type || 'video',
      duration_mins:
        lessonPatch.duration_mins !== undefined
          ? lessonPatch.duration_mins
          : (existingLesson?.duration_mins || existingInDest?.duration_mins || 0),
      video_uid: lessonPatch.video_uid !== undefined ? lessonPatch.video_uid : (existingLesson?.video_uid || existingInDest?.video_uid || ''),
      video_signed:
        lessonPatch.video_signed !== undefined
          ? lessonPatch.video_signed
          : (existingLesson?.video_signed ?? existingInDest?.video_signed ?? false),
      video_r2_key:
        lessonPatch.video_r2_key !== undefined
          ? lessonPatch.video_r2_key
          : (existingLesson?.video_r2_key || existingInDest?.video_r2_key || ''),
      video_url:
        lessonPatch.video_url !== undefined
          ? lessonPatch.video_url
          : (existingLesson?.video_url || existingInDest?.video_url || ''),
      thumb_url: existingLesson?.thumb_url || existingInDest?.thumb_url || '',
      thumb_r2_key:
        lessonPatch.thumb_r2_key !== undefined
          ? lessonPatch.thumb_r2_key
          : (existingLesson?.thumb_r2_key || existingInDest?.thumb_r2_key || ''),
      notes_url: existingLesson?.notes_url || existingInDest?.notes_url || '',
      notes_key:
        lessonPatch.notes_key !== undefined
          ? lessonPatch.notes_key
          : (existingLesson?.notes_key || existingInDest?.notes_key || ''),
      notes_name:
        lessonPatch.notes_name !== undefined
          ? lessonPatch.notes_name
          : (existingLesson?.notes_name || existingInDest?.notes_name || ''),
      source_course_id: existingLesson?.source_course_id || existingInDest?.source_course_id || undefined,
      source_lesson_id: existingLesson?.source_lesson_id || existingInDest?.source_lesson_id || undefined,
      live: existingLesson?.live || existingInDest?.live || {},
    };

    const idx = destSubj.lessons.findIndex((l) => l.id === lessonPatch.id);
    if (idx >= 0) {
      destSubj.lessons[idx] = mergedLesson;
    } else {
      destSubj.lessons.push(mergedLesson);
    }

    // Re-number serials cleanly
    const normalizedSubjects = existingSubjects
      .filter((s) => s.lessons.length > 0 || s.id === destSubj!.id)
      .map((s, sIdx) => ({
        ...s,
        serial: sIdx + 1,
        lessons: s.lessons.map((l, lIdx) => ({ ...l, serial: lIdx + 1 })),
      }));

    const res = await ncSaveCourse(siteRef, course.course_id, {
      title: course.title || course.course_id,
      subjects: normalizedSubjects,
    });
    if (!res.ok) {
      throw new Error(mapUploadError(res.status, res.data?.message));
    }
    const updated = res.data?.course as EdTechCourse;
    setCourses((prev) => prev.map((c) => (c.course_id === updated.course_id ? updated : c)));
    return updated;
  };

  const handleSubmitLesson = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCourse) return;
    setFormError(null);
    setFormWarning(null);
    setPanelSuccess(null);

    const title = lessonTitle.trim();
    if (!title) {
      setFormError('Please enter a lesson title.');
      return;
    }
    const resolvedLessonId = slugifyId(
      lessonId || title,
      `lesson-${Date.now().toString(36).slice(-6)}`,
    );
    const parsedDuration = Math.max(0, Math.floor(Number(durationMins) || 0));

    const cleanVideoUrl = lessonVideoUrl.trim();
    if (cleanVideoUrl && !safeHttpsUrl(cleanVideoUrl)) {
      setFormError('External video link must be a valid https:// URL (YouTube, Vimeo, or direct MP4/WebM).');
      return;
    }

    if (!editingLesson && uploadMode === 'private' && !videoFile && !thumbFile && !notesFile && !cleanVideoUrl) {
      setFormError('Please upload a video (MP4/WebM), paste an external https:// video link, or attach a thumbnail/notes file.');
      return;
    }
    if (!editingLesson && uploadMode === 'streaming' && !videoFile && !notesFile && !cleanVideoUrl) {
      setFormError('Please select a video file, paste an external https:// video link, or attach private PDF/notes.');
      return;
    }

    setUploading(true);
    setUploadProgress(0);

    try {
      let nextVideoR2Key: string | undefined;
      let nextThumbR2Key: string | undefined;
      let nextNotesKey: string | undefined;
      let nextNotesName: string | undefined;
      let nextVideoUid: string | undefined;
      let nextVideoSigned: boolean | undefined;

      if (uploadMode === 'private' && (videoFile || thumbFile || notesFile)) {
        const useDirectR2ForVideo = Boolean(videoFile && r2DirectConfigured);
        if (useDirectR2ForVideo && videoFile) {
          setUploadStage('Preparing direct multi-GB upload to private R2...');
          const videoMime = String(videoFile.type || '').split(';')[0].trim().toLowerCase() === 'video/webm' ? 'video/webm' : 'video/mp4';
          const presign = await ncPresignEdtechR2Upload(siteRef, {
            course_id: selectedCourse.course_id,
            lesson_id: resolvedLessonId,
            filename: videoFile.name,
            content_type: videoMime,
            file_size: videoFile.size,
          });
          if (presign.data?.quota) setQuota(presign.data.quota);
          if (!presign.ok || !presign.data?.upload_url || !presign.data?.key) {
            setFormError(presign.data?.message || 'Could not start direct-to-R2 upload.');
            return;
          }
          setUploadStage(`Uploading ${formatBytes(videoFile.size)} directly to private R2...`);
          const putRes = await ncUploadToPresignedPut(presign.data.upload_url, videoFile, presign.data.content_type || videoMime, (pct) => setUploadProgress(pct));
          if (!putRes.ok) {
            setFormError(putRes.message || `Direct R2 upload failed (HTTP ${putRes.status}).`);
            return;
          }
          nextVideoR2Key = presign.data.key;
        }
        if (thumbFile || notesFile || (videoFile && !useDirectR2ForVideo)) {
          setUploadStage('Uploading to Social Agent Private Cloud Storage...');
          const uploadRes = await ncUploadEdtechMedia(
            siteRef,
            {
              course_id: selectedCourse.course_id,
              lesson_id: resolvedLessonId,
              video: useDirectR2ForVideo ? null : videoFile,
              thumbnail: thumbFile,
              notes: notesFile,
            },
            (pct) => setUploadProgress(pct),
          );
          if (uploadRes.data?.quota) setQuota(uploadRes.data.quota);
          if (!uploadRes.ok) {
            setFormError(mapUploadError(uploadRes.status, uploadRes.data?.message, uploadRes.data?.code || uploadRes.data?.error));
            return;
          }
          if (uploadRes.data?.video_r2_key) nextVideoR2Key = uploadRes.data.video_r2_key;
          if (uploadRes.data?.thumb_r2_key) {
            nextThumbR2Key = uploadRes.data.thumb_r2_key;
            if (thumbFile) {
              const previewUrl = URL.createObjectURL(thumbFile);
              setSessionThumbPreviews((prev) => ({ ...prev, [uploadRes.data.thumb_r2_key!]: previewUrl }));
            }
          }
          if (uploadRes.data?.notes_key || uploadRes.data?.notes_r2_key) {
            nextNotesKey = uploadRes.data.notes_key || uploadRes.data.notes_r2_key;
            nextNotesName = uploadRes.data.notes_name || notesFile?.name || 'notes.pdf';
          }
        }
      } else if (uploadMode === 'streaming') {
        if (videoFile) {
          setUploadStage('Preparing Adaptive Streaming upload...');
          const maxSeconds = Math.min(Math.max((Number(maxDurationMins) || 60) * 60, 60), 86400);
          const initRes = await ncStreamDirectUpload(siteRef, {
            course_id: selectedCourse.course_id,
            name: title,
            max_duration_seconds: maxSeconds,
          });
          if (initRes.data?.quota) setQuota(initRes.data.quota);
          if (!initRes.ok) {
            setFormError(mapUploadError(initRes.status, initRes.data?.message, initRes.data?.code));
            return;
          }
          if (initRes.data?.configured === false) {
            setFormWarning(
              'Adaptive Streaming is not enabled for this workspace yet. Switch to Option A (Low-Cost Direct Video) to upload right away, or contact support to enable Adaptive Streaming.',
            );
            return;
          }
          if (!initRes.data?.upload_url || !initRes.data?.uid) {
            setFormError('No upload URL was returned for Adaptive Streaming. Please try again.');
            return;
          }
          setUploadStage('Uploading video to Adaptive Streaming...');
          const streamRes = await ncUploadToDirectUrl(initRes.data.upload_url, videoFile, (pct) => setUploadProgress(pct));
          if (!streamRes.ok) {
            setFormError(mapUploadError(streamRes.status, streamRes.message));
            return;
          }
          nextVideoUid = initRes.data.uid;
          nextVideoSigned = initRes.data.signed_playback === true;
        }
        if (notesFile) {
          setUploadStage('Uploading private PDF / notes...');
          const notesRes = await ncUploadEdtechMedia(
            siteRef,
            {
              course_id: selectedCourse.course_id,
              lesson_id: resolvedLessonId,
              notes: notesFile,
            },
            (pct) => setUploadProgress(pct),
          );
          if (notesRes.data?.quota) setQuota(notesRes.data.quota);
          if (!notesRes.ok) {
            setFormError(mapUploadError(notesRes.status, notesRes.data?.message, notesRes.data?.code || notesRes.data?.error));
            return;
          }
          if (notesRes.data?.notes_key || notesRes.data?.notes_r2_key) {
            nextNotesKey = notesRes.data.notes_key || notesRes.data.notes_r2_key;
            nextNotesName = notesRes.data.notes_name || notesFile.name;
          }
        }
      }

      setUploadStage('Saving lesson to course...');
      setSavingCourse(true);
      await upsertLessonAndSave(
        selectedCourse,
        subjectName,
        {
          id: resolvedLessonId,
          title,
          duration_mins: parsedDuration,
          ...(nextVideoR2Key !== undefined ? { video_r2_key: nextVideoR2Key } : {}),
          ...(nextThumbR2Key !== undefined ? { thumb_r2_key: nextThumbR2Key } : {}),
          ...(nextNotesKey !== undefined ? { notes_key: nextNotesKey } : {}),
          ...(nextNotesName !== undefined ? { notes_name: nextNotesName } : {}),
          ...(nextVideoUid !== undefined ? { video_uid: nextVideoUid } : {}),
          ...(nextVideoSigned !== undefined ? { video_signed: nextVideoSigned } : {}),
          ...(cleanVideoUrl || editingLesson ? { video_url: cleanVideoUrl ? safeHttpsUrl(cleanVideoUrl) : '' } : {}),
        },
        editingLesson,
      );

      const actionLabel = editingLesson ? 'Updated' : 'Added';
      const msg = `${actionLabel} lesson "${title}" in ${selectedCourse.course_id}.`;
      setPanelSuccess(msg);
      onNotice?.(msg);
      resetLessonForm();
    } catch (err: any) {
      setFormError(err?.message || 'Upload failed. Please try again.');
    } finally {
      setUploading(false);
      setSavingCourse(false);
      setUploadStage('');
    }
  };

  const handleEditLesson = (subject: EdTechSubject, lesson: EdTechLesson) => {
    setEditingLesson({ subjectId: subject.id, lessonId: lesson.id });
    setSubjectName(subject.name);
    setLessonTitle(lesson.title);
    setLessonId(lesson.id);
    setLessonIdTouched(true);
    setDurationMins(lesson.duration_mins ? String(lesson.duration_mins) : '');
    setLessonVideoUrl(lesson.video_url || '');
    setUploadMode(lesson.video_uid && !lesson.video_r2_key ? 'streaming' : 'private');
    setVideoFile(null);
    setThumbFile(null);
    setNotesFile(null);
    setExistingNotesName(lesson.notes_name || '');
    setExistingNotesKey(lesson.notes_key || '');
    setFormError(null);
    setFormWarning(null);
    if (videoInputRef.current) videoInputRef.current.value = '';
    if (thumbInputRef.current) thumbInputRef.current.value = '';
    if (notesInputRef.current) notesInputRef.current.value = '';
  };

  const resetLiveForm = () => {
    setEditingLiveId(null);
    setLiveSubjectName('');
    setLiveClassNumber('');
    setLiveTitle('');
    setLiveScheduleMode('now');
    setLiveScheduleAt('');
    setLiveJoinUrl('');
    setLiveReplayUrl('');
    setLiveMeetingId('');
  };

  const resolveLiveSubject = (rawName: string): { subjectId: string; nextSubjects?: EdTechSubject[] } => {
    const clean = rawName.trim();
    if (!clean) return { subjectId: '' };
    const lower = clean.toLowerCase();
    const existing = selectedSubjects.find(
      (s) => s.name.trim().toLowerCase() === lower || s.id.trim().toLowerCase() === lower,
    );
    if (existing) {
      return { subjectId: existing.id };
    }
    const baseId = slugifyId(clean, `subject-${selectedSubjects.length + 1}`);
    const usedIds = new Set(selectedSubjects.map((s) => s.id));
    let newId = baseId;
    let suffix = 2;
    while (usedIds.has(newId)) {
      newId = `${baseId}-${suffix}`;
      suffix += 1;
    }
    const added: EdTechSubject = { id: newId, name: clean, lessons: [] };
    return { subjectId: newId, nextSubjects: [...selectedSubjects, added] };
  };

  const persistLiveClasses = async (
    nextList: EdTechLiveClass[],
    successMsg: string,
    extraPayload?: { subjects?: EdTechSubject[] },
  ) => {
    if (!selectedCourse) return false;
    setSavingLive(true);
    setLiveError(null);
    setLiveSuccess(null);
    try {
      const res = await ncSaveCourse(siteRef, selectedCourse.course_id, {
        title: selectedCourse.title || selectedCourse.course_id,
        live_classes: nextList,
        ...(extraPayload?.subjects ? { subjects: extraPayload.subjects } : {}),
      });
      if (!res.ok) {
        setLiveError(mapUploadError(res.status, res.data?.message, res.data?.code));
        return false;
      }
      const updated = res.data?.course as EdTechCourse;
      if (updated) {
        setCourses((prev) => prev.map((c) => (c.course_id === updated.course_id ? updated : c)));
      }
      setLiveClasses(nextList);
      resetLiveForm();
      setLiveSuccess(successMsg);
      onNotice?.(successMsg);
      return true;
    } catch (err: any) {
      setLiveError(err?.message || 'Failed to save live class schedule.');
      return false;
    } finally {
      setSavingLive(false);
    }
  };

  const sanitizeLiveError = (
    status: number,
    data?: {
      configured?: boolean;
      state?: string;
      message?: string;
      code?: string;
      brand_unique_code?: string;
      missing_env?: string[];
      upstream_status?: number;
      upstream_code?: string | number;
      live_total?: number;
      live_used?: number;
      live_remaining?: number;
      live_trial_granted?: boolean;
      live_trial_total?: number;
      quota?: NcEdtechQuota;
    },
  ) => {
    if (Array.isArray(data?.missing_env) && data.missing_env.length > 0) {
      return `missing_env: ${data.missing_env.join(', ')}`;
    }
    if (data?.configured === false || data?.state === 'clean_setup') {
      const rawMissing = String(data?.message || '').trim();
      return rawMissing || 'missing_env: REALTIMEKIT_ACCOUNT_ID, REALTIMEKIT_APP_ID, REALTIMEKIT_API_TOKEN';
    }
    if (data?.code === 'quota_exhausted' || status === 402) {
      if (data?.quota) setQuota(data.quota);
      const q = data?.quota || quota;
      const tot = Number(data?.live_total ?? q?.live_total ?? 0);
      const rem = Number(data?.live_remaining ?? q?.live_remaining ?? q?.live_left ?? 0);
      const trialUsed = Boolean(data?.live_trial_granted ?? q?.live_trial_granted);
      const safeBrand = String(data?.brand_unique_code || siteRef?.brand_unique_code || siteSettings?.brand_unique_code || '').trim();
      const brandPart = safeBrand ? `brand: ${safeBrand}, ` : '';
      if (data?.message && /remaining/i.test(data.message) && /brand:/i.test(data.message)) return data.message;
      return `Live class minutes are exhausted (${brandPart}${rem}/${tot} min remaining, trial used: ${trialUsed ? 'yes' : 'no'}). Top up to start a new live class.`;
    }
    if (data?.code === 'line_busy') {
      return data?.message || 'line_busy (HTTP 503): Live room service is temporarily busy. Please try again.';
    }
    const code = String(data?.code || '').trim();
    const raw = String(data?.message || '').trim();
    if (/^realtimekit_/i.test(code) || /realtimekit_/i.test(raw)) {
      if (raw) return raw;
      const upstreamTag = data?.upstream_status ? `HTTP ${data.upstream_status}` : `HTTP ${status || 502}`;
      const cfTag = data?.upstream_code ? ` code ${data.upstream_code}` : '';
      return `${code || 'realtimekit_api_error'}: ${upstreamTag}${cfTag}`;
    }
    if (status === 503) {
      return raw || 'Live room service returned HTTP 503. Please try again.';
    }
    if (raw) return raw;
    if (code) return `${code} (HTTP ${status || 'error'})`;
    return `Live room request failed (HTTP ${status || 'error'}).`;
  };

  const handleSaveLiveClass = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCourse) return;
    setLiveError(null);
    setLiveSuccess(null);
    const rawTitle = liveTitle.trim();
    const classNum = liveClassNumber.trim();
    const title = classNum && !new RegExp(`^class\\s*#?\\s*${classNum.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(rawTitle)
      ? `Class #${classNum} — ${rawTitle}`
      : rawTitle;
    if (!rawTitle) {
      setLiveError('Please enter a session title.');
      return;
    }
    if (liveScheduleMode === 'later' && !liveScheduleAt) {
      setLiveError('Please pick a date and time for the scheduled session, or switch to Start Now.');
      return;
    }

    const { subjectId, nextSubjects } = resolveLiveSubject(liveSubjectName);
    const entryId = editingLiveId || `live-${Date.now().toString(36).slice(-5)}`;
    const scheduleIso = liveScheduleMode === 'now'
      ? new Date().toISOString()
      : localDatetimeInputToIso(liveScheduleAt);

    let joinUrl = safeHttpsUrl(liveJoinUrl.trim());
    let meetingId = liveMeetingId.trim();
    const shouldCreateRoom = liveScheduleMode === 'now' && !joinUrl && !meetingId;
    const requestedRoomMins = quota?.live_trial_active && quota.live_trial_left
      ? Math.min(60, Math.max(quota.live_trial_left, 1))
      : 60;

    if (shouldCreateRoom) {
      setSavingLive(true);
      try {
        const res = await ncCreateLiveRoom(siteRef, {
          title,
          duration_mins: requestedRoomMins,
          course_id: selectedCourse.course_id,
          live_class_id: entryId,
          defer_billing: true,
          billing_mode: 'actual',
        });
        if (!res.ok || res.data?.configured === false || (!res.data?.join_url && !res.data?.meeting_id)) {
          setLiveError(sanitizeLiveError(res.status, res.data));
          return;
        }
        joinUrl = safeHttpsUrl(res.data?.join_url || '');
        meetingId = String(res.data?.meeting_id || '').trim();
        if (res.data?.quota) setQuota(res.data.quota);
      } catch (err: any) {
        setLiveError(err?.message || 'Live room request failed.');
        return;
      } finally {
        setSavingLive(false);
      }
    }

    const record: EdTechLiveClass = {
      id: entryId,
      subject_id: subjectId,
      title,
      schedule_at: scheduleIso,
      join_url: joinUrl,
      replay_url: safeHttpsUrl(liveReplayUrl.trim()),
      ...(meetingId ? { meeting_id: meetingId } : {}),
    };
    const nextList = editingLiveId
      ? liveClasses.map((item) => (item.id === editingLiveId ? record : item))
      : [...liveClasses, record];
    const successMsg = editingLiveId
      ? `Updated private live class "${title}".`
      : shouldCreateRoom
        ? `Private live class "${title}" started and saved.`
        : `Scheduled private live class "${title}".`;
    await persistLiveClasses(nextList, successMsg, nextSubjects ? { subjects: nextSubjects } : undefined);
  };

  const handleEditLiveClass = (entry: EdTechLiveClass) => {
    setEditingLiveId(entry.id);
    const matchedSubj = entry.subject_id
      ? selectedSubjects.find((s) => s.id === entry.subject_id)
      : null;
    setLiveSubjectName(matchedSubj ? matchedSubj.name : (entry.subject_id || ''));
    const classMatch = /^Class\s*#?([A-Za-z0-9.-]+)\s*[—–-]\s*(.+)$/i.exec(entry.title || '');
    if (classMatch) {
      setLiveClassNumber(classMatch[1]);
      setLiveTitle(classMatch[2]);
    } else {
      setLiveClassNumber('');
      setLiveTitle(entry.title || '');
    }
    const schedMs = entry.schedule_at ? Date.parse(entry.schedule_at) : NaN;
    const isFuture = Number.isFinite(schedMs) && schedMs > Date.now() + 60 * 1000;
    setLiveScheduleMode(isFuture ? 'later' : 'now');
    setLiveScheduleAt(toLocalDatetimeInput(entry.schedule_at || ''));
    setLiveJoinUrl(entry.join_url || '');
    setLiveReplayUrl(entry.replay_url || '');
    setLiveMeetingId(entry.meeting_id || '');
    setLiveError(null);
    setLiveSuccess(null);
  };

  const handleDeleteLiveClass = async (entry: EdTechLiveClass) => {
    const confirmed = await showConfirm({
      title: 'Delete Live Class?',
      message: `Remove "${entry.title || 'this live session'}" from this course?`,
      confirmText: 'Delete',
    });
    if (!confirmed) return;
    const nextList = liveClasses.filter((item) => item.id !== entry.id);
    await persistLiveClasses(nextList, `Deleted live class "${entry.title || 'session'}".`);
  };

  const handleStartLiveEntry = async (entry: EdTechLiveClass) => {
    if (!selectedCourse) return;
    setStartingLiveId(entry.id);
    setLiveError(null);
    setLiveSuccess(null);
    try {
      const requestedRoomMins = quota?.live_trial_active && quota.live_trial_left
        ? Math.min(60, Math.max(quota.live_trial_left, 1))
        : 60;
      const res = await ncCreateLiveRoom(siteRef, {
        title: entry.title || `${selectedCourse.title || selectedCourse.course_id} Live Class`,
        duration_mins: requestedRoomMins,
        course_id: selectedCourse.course_id,
        live_class_id: entry.id,
        defer_billing: true,
        billing_mode: 'actual',
      });
      if (!res.ok || res.data?.configured === false || (!res.data?.join_url && !res.data?.meeting_id)) {
        setLiveError(sanitizeLiveError(res.status, res.data));
        return;
      }
      const cleanUrl = safeHttpsUrl(res.data?.join_url || '');
      const meetingId = String(res.data?.meeting_id || '').trim();
      const nowIso = new Date().toISOString();
      const nextList = liveClasses.map((item) => (
        item.id === entry.id
          ? {
              ...item,
              ...(cleanUrl ? { join_url: cleanUrl } : {}),
              ...(meetingId ? { meeting_id: meetingId } : {}),
              schedule_at: item.schedule_at && Date.parse(item.schedule_at) <= Date.now() ? item.schedule_at : nowIso,
            }
          : item
      ));
      await persistLiveClasses(
        nextList,
        cleanUrl
          ? `Private live room ready for "${entry.title}". Click Start / Join Live Class to enter.`
          : `Private live room created (${meetingId}) for "${entry.title}".`,
      );
      if (res.data.quota) setQuota(res.data.quota);
    } catch (err: any) {
      setLiveError(err?.message || 'Could not start live class right now.');
    } finally {
      setStartingLiveId(null);
    }
  };

  const handleOpenLiveEntry = async (entry: EdTechLiveClass) => {
    if (!selectedCourse) return;
    setJoiningLiveId(entry.id);
    setLiveError(null);
    setLiveSuccess(null);
    try {
      const res = await ncMintLiveJoinLink(siteRef, {
        course_id: selectedCourse.course_id,
        live_class_id: entry.id,
        ...(entry.meeting_id ? { meeting_id: entry.meeting_id } : {}),
        role: 'host',
      });
      const freshUrl = res.ok ? safeHttpsUrl(res.data?.join_url || '') : '';
      if (!freshUrl) {
        const errMsg = res.data?.message || res.data?.error || 'Could not generate a fresh live classroom link.';
        setLiveError(errMsg);
        return;
      }
      setLiveClasses((prev) => prev.map((item) => (
        item.id === entry.id
          ? {
              ...item,
              join_url: freshUrl,
              ...(res.data?.meeting_id ? { meeting_id: String(res.data.meeting_id) } : {}),
            }
          : item
      )));
      setReadyLiveLink({ id: entry.id, url: freshUrl });
      const popup = window.open(freshUrl, '_blank', 'noopener,noreferrer');
      if (!popup) {
        setLiveSuccess('Fresh live classroom link is ready. Click "Open Classroom" below if your browser blocked the popup.');
      }
    } catch (err: any) {
      setLiveError(err?.message || 'Could not open live classroom right now.');
    } finally {
      setJoiningLiveId(null);
    }
  };

  const handleSaveCourseInfo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCourse) return;
    setInfoError(null);
    setInfoSuccess(null);
    const title = infoTitle.trim();
    if (!title) {
      setInfoError('Course title is required.');
      return;
    }
    const thumbClean = infoThumbUrl.trim();
    if (thumbClean && !safeHttpsUrl(thumbClean)) {
      setInfoError('Thumbnail URL must start with https://');
      return;
    }
    const cleanLinks: Array<{ id: string; label: string; url: string }> = [];
    for (let i = 0; i < infoResourceLinks.length; i += 1) {
      const row = infoResourceLinks[i];
      const u = row.url.trim();
      if (!u) continue;
      if (!/^https:\/\//i.test(u) || !safeHttpsUrl(u)) {
        setInfoError(`Resource link #${i + 1} must start with https:// (unsafe protocols are not allowed).`);
        return;
      }
      cleanLinks.push({ id: row.id || `res-${i + 1}`, label: row.label.trim() || `Resource ${i + 1}`, url: u });
    }
    const cleanFiles: Array<{ id: string; label: string; key: string; url: string }> = [];
    for (let i = 0; i < infoStudyFiles.length; i += 1) {
      const row = infoStudyFiles[i];
      const k = row.key.trim();
      const u = row.url.trim();
      if (!k && !u) continue;
      if (u && (!/^https:\/\//i.test(u) || !safeHttpsUrl(u))) {
        setInfoError(`Study file #${i + 1} URL must start with https://.`);
        return;
      }
      cleanFiles.push({ id: row.id || `file-${i + 1}`, label: row.label.trim() || `Study File ${i + 1}`, key: k, url: u });
    }
    setSavingInfo(true);
    try {
      const res = await ncSaveCourse(siteRef, selectedCourse.course_id, {
        title,
        description: infoDescription.trim(),
        thumb_url: thumbClean ? safeHttpsUrl(thumbClean) : '',
        reviews_enabled: infoReviewsEnabled,
        seoTitle: infoSeoTitle.trim().slice(0, 70),
        seoDescription: infoSeoDescription.trim().slice(0, 160),
        deliverables: {
          telegram_group_id: infoTgGroupId.trim(),
          study_files: cleanFiles,
          resource_links: cleanLinks,
        },
      });
      if (!res.ok) {
        setInfoError(res.data?.message || mapUploadError(res.status, res.data?.message));
        return;
      }
      const updated = res.data?.course as EdTechCourse;
      if (updated) {
        setCourses((prev) => prev.map((c) => (c.course_id === updated.course_id ? updated : c)));
      }
      const msg = `Updated course info for "${title}".`;
      setInfoSuccess(msg);
      onNotice?.(msg);
    } catch (err: any) {
      setInfoError(err?.message || 'Failed to save course info.');
    } finally {
      setSavingInfo(false);
    }
  };

  const handleEditExam = (group: CourseExamGroup) => {
    const inferredType: ExamTypeKind = group.exam_type === 'offline_omr' || group.exam_type === 'offline_cq' || group.exam_type === 'online_mcq'
      ? group.exam_type
      : (group.mode === 'offline' ? 'offline_cq' : 'online_mcq');
    setEditingExamId(group.id);
    setExamTitle(group.title || '');
    setExamSubject(group.subject_name || '');
    setExamChapter(group.chapter || '');
    setExamType(inferredType);
    setExamDurationMins(String(group.duration_mins || 30));
    setExamUploadGraceMin(String(group.upload_grace_min ?? group.grace_mins ?? 10));
    setExamMaxMarks(Number(group.max_marks) > 0 ? String(group.max_marks) : '');
    const isCq = inferredType === 'offline_cq';
    const hasNeg = !isCq && (group.negative_enabled === true || (group.negative_enabled === undefined && (Number(group.negative_mark) > 0 || (Number(group.negative_wrong_count) > 0 && Number(group.negative_penalty_marks) > 0))));
    setExamNegativeEnabled(hasNeg);
    setExamNegativeRule(
      !isCq && group.negative_rule === 'per_n_wrong'
        ? 'per_n_wrong'
        : 'per_wrong',
    );
    setExamNegativeMark(String(Number(group.negative_mark) > 0 ? group.negative_mark : 0.25));
    setExamNegativeWrongCount(String(Number(group.negative_wrong_count) > 0 ? group.negative_wrong_count : 4));
    setExamNegativePenaltyMarks(String(Number(group.negative_penalty_marks) > 0 ? group.negative_penalty_marks : 1));
    setExamPassMarks(String(group.pass_marks ?? 0));
    setExamReleaseAnswers(group.release_answers || 'immediate');
    setExamReleaseScores(group.release_scores || 'immediate');
    setExamStatus(group.status === 'draft' ? 'draft' : 'published');
    setExamRubric(group.rubric || '');
    setExamPdfKey(group.pdf_key || '');
    setExamPdfFilename(group.question_pdf_name || (group.pdf_key ? (group.pdf_key.split('/').pop() || 'question-paper.pdf') : ''));
    setExamPdfUrl(group.pdf_url || '');
    setExamIdealKey(group.ideal_answer_key || '');
    setExamIdealFilename(group.ideal_answer_name || (group.ideal_answer_key ? (group.ideal_answer_key.split('/').pop() || 'ideal-answer-sheet.pdf') : ''));
    if (examPdfInputRef.current) examPdfInputRef.current.value = '';
    if (examIdealInputRef.current) examIdealInputRef.current.value = '';
    setExamQuestions(
      Array.isArray(group.questions) && group.questions.length > 0
        ? group.questions.map((q, i) => ({
            id: q.id || `q-${i + 1}`,
            text: q.text || '',
            options: [
              q.options?.[0] || '',
              q.options?.[1] || '',
              q.options?.[2] || '',
              q.options?.[3] || '',
            ],
            correct_index: Number.isFinite(Number(q.correct_index)) ? Number(q.correct_index) : 0,
            marks: Number(q.marks) || 1,
            negative: q.negative === null || q.negative === undefined ? null : Number(q.negative),
            explanation: q.explanation || '',
          }))
        : [createEmptyQuestion(0)],
    );
    setExamsError(null);
    setExamsSuccess(null);
  };

  const handleUploadExamPdf = async (file: File | null, docType: 'question' | 'ideal_answer' = 'question') => {
    if (!file || !selectedCourse) return;
    setExamsError(null);
    setExamsSuccess(null);
    const inputRef = docType === 'ideal_answer' ? examIdealInputRef : examPdfInputRef;
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    if (!isPdf) {
      setExamsError('Please choose a valid PDF file (.pdf).');
      if (inputRef.current) inputRef.current.value = '';
      return;
    }
    if (file.size > 25 * 1024 * 1024) {
      setExamsError('PDF file must be 25 MB or smaller.');
      if (inputRef.current) inputRef.current.value = '';
      return;
    }
    const targetExamId = editingExamId || slugifyId(examTitle.trim(), `exam-${Date.now().toString(36).slice(-5)}`);
    if (docType === 'ideal_answer') setUploadingIdealPdf(true);
    else setUploadingExamPdf(true);
    try {
      const res = await ncUploadExamPdf(siteRef, {
        course_id: selectedCourse.course_id,
        exam_id: targetExamId,
        doc_type: docType,
        exam_type: examType,
        file,
      });
      const returnedKey = docType === 'ideal_answer' ? res.data?.ideal_answer_key : res.data?.pdf_key;
      if (!res.ok || !returnedKey) {
        setExamsError(mapUploadError(res.status, res.data?.message || 'Could not upload PDF securely.', res.data?.code));
        return;
      }
      if (docType === 'ideal_answer') {
        setExamIdealKey(returnedKey);
        setExamIdealFilename(res.data?.filename || file.name);
        setExamsSuccess(`Uploaded ideal answer sheet "${res.data?.filename || file.name}". Click Save Exam to attach it.`);
      } else {
        setExamPdfKey(returnedKey);
        setExamPdfFilename(res.data?.filename || file.name);
        setExamPdfUrl('');
        setExamsSuccess(`Uploaded question paper "${res.data?.filename || file.name}". Click Save Exam to attach it.`);
      }
    } catch (err: any) {
      setExamsError(err?.message || 'Failed to upload PDF file.');
    } finally {
      if (docType === 'ideal_answer') setUploadingIdealPdf(false);
      else setUploadingExamPdf(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const handleDeleteExam = async (group: CourseExamGroup) => {
    if (!selectedCourse) return;
    const confirmed = await showConfirm({
      title: 'Delete Exam?',
      message: `Permanently remove "${group.title}" from this course?`,
      confirmText: 'Delete Exam',
    });
    if (!confirmed) return;
    setDeletingExamId(group.id);
    setExamsError(null);
    setExamsSuccess(null);
    try {
      const res = await ncDeleteExam(siteRef, selectedCourse.course_id, group.id);
      if (!res.ok) {
        setExamsError(mapUploadError(res.status, res.data?.message));
        return;
      }
      if (Array.isArray(res.data?.groups)) {
        setExams(res.data.groups as CourseExamGroup[]);
      } else {
        setExams((prev) => prev.filter((item) => item.id !== group.id));
      }
      if (editingExamId === group.id) resetExamForm();
      const msg = `Deleted exam "${group.title}".`;
      setExamsSuccess(msg);
      onNotice?.(msg);
    } catch (err: any) {
      setExamsError(err?.message || 'Failed to delete exam.');
    } finally {
      setDeletingExamId(null);
    }
  };

  const handleSaveExam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCourse) return;
    setExamsError(null);
    setExamsSuccess(null);
    const title = examTitle.trim();
    if (!title) {
      setExamsError('Please enter an exam or quiz title.');
      return;
    }
    const cleanPdfKey = examPdfKey.trim();
    const cleanPdf = examPdfUrl.trim();
    const cleanIdealKey = examIdealKey.trim();
    if (examMode === 'offline' && !cleanPdfKey && !cleanPdf) {
      setExamsError('Please upload a Question Paper PDF before saving this offline exam.');
      return;
    }
    if (examMode === 'offline' && !cleanPdfKey && cleanPdf && !safeHttpsUrl(cleanPdf)) {
      setExamsError('Legacy exam PDF URL must start with https://');
      return;
    }
    const examId = editingExamId || slugifyId(title, `exam-${Date.now().toString(36).slice(-5)}`);
    const durationMinsVal = Math.min(Math.max(Math.floor(Number(examDurationMins) || 30), 1), 1440);
    const graceMinsVal = Math.min(Math.max(Math.floor(Number(examUploadGraceMin) || 0), 0), 180);
    const isCq = examType === 'offline_cq';
    const negEnabled = !isCq && examNegativeEnabled;
    const negRule: NegativeRuleKind = negEnabled ? examNegativeRule : 'none';
    const negMarkVal = negEnabled && negRule === 'per_wrong' ? Math.max(0, Number(examNegativeMark) || 0) : 0;
    const negWrongStep = negEnabled && negRule === 'per_n_wrong' ? Math.max(1, Math.floor(Number(examNegativeWrongCount) || 4)) : 0;
    const negPenaltyVal = negEnabled && negRule === 'per_n_wrong' ? Math.max(0, Number(examNegativePenaltyMarks) || 1) : 0;
    const passMarksVal = Math.min(Math.max(0, Math.round((Number(examPassMarks) || 0) * 100) / 100), 10000);
    const maxMarksVal = examMode === 'offline' && Number(examMaxMarks) > 0 ? Math.min(10000, Number(examMaxMarks)) : 0;
    const cleanQuestions = examType === 'online_mcq'
      ? examQuestions
          .filter((q) => q.text.trim().length > 0)
          .map((q, idx) => ({
            id: q.id || `q-${idx + 1}`,
            text: q.text.trim(),
            options: q.options.map((o) => o.trim()),
            correct_index: Math.min(Math.max(Number(q.correct_index) || 0, 0), 3),
            marks: Math.max(0.25, Number(q.marks) || 1),
            ...(q.negative !== null && q.negative !== undefined && Number.isFinite(Number(q.negative))
              ? { negative: Math.max(0, Number(q.negative)) }
              : {}),
            explanation: (q.explanation || '').trim(),
          }))
      : [];

    if (examType === 'online_mcq' && cleanQuestions.length === 0) {
      setExamsError('Add at least one MCQ question with text before saving.');
      return;
    }

    setSavingExam(true);
    try {
      const res = await ncSaveExam(siteRef, selectedCourse.course_id, {
        id: examId,
        title,
        subject_name: examSubject.trim(),
        chapter: examChapter.trim(),
        mode: examMode,
        exam_type: examType,
        duration_mins: durationMinsVal,
        grace_mins: graceMinsVal,
        upload_grace_min: graceMinsVal,
        max_marks: maxMarksVal,
        negative_enabled: negEnabled,
        negative_rule: negRule,
        negative_mark: negMarkVal,
        negative_wrong_count: negWrongStep,
        negative_penalty_marks: negPenaltyVal,
        pass_marks: passMarksVal,
        release_answers: examReleaseAnswers,
        release_scores: examReleaseScores,
        status: examStatus,
        rubric: examRubric.trim(),
        questions: cleanQuestions,
        pdf_key: examMode === 'offline' ? cleanPdfKey : '',
        question_pdf_name: examMode === 'offline' ? examPdfFilename.trim() : '',
        pdf_url: examMode === 'offline' && !cleanPdfKey && cleanPdf ? safeHttpsUrl(cleanPdf) : '',
        ideal_answer_key: examMode === 'offline' ? cleanIdealKey : '',
        ideal_answer_name: examMode === 'offline' ? examIdealFilename.trim() : '',
      });
      if (!res.ok) {
        const isTopup = res.status === 402 || res.data?.error === 'exam_quota_exceeded_topup_required' || res.data?.error === 'insufficient_exam_credits';
        setExamsNeedsTopup(isTopup);
        setExamsError(isTopup
          ? (res.data?.message || 'Insufficient Exam Wallet balance. Top up your wallet to continue.')
          : mapUploadError(res.status, res.data?.message));
        return;
      }
      setExamsNeedsTopup(false);
      if (res.data?.exam_wallet) {
        setExamWallet(res.data.exam_wallet as NcExamWallet);
      }
      if (Array.isArray(res.data?.groups)) {
        setExams(res.data.groups as CourseExamGroup[]);
      } else {
        await loadExams(selectedCourse.course_id);
      }
      const msg = `${editingExamId ? 'Updated' : 'Created'} exam "${title}" (${examStatus}).`;
      resetExamForm();
      setExamsSuccess(msg);
      onNotice?.(msg);
    } catch (err: any) {
      setExamsError(err?.message || 'Failed to save exam.');
    } finally {
      setSavingExam(false);
    }
  };

  const handleRemoveLesson = async (subject: EdTechSubject, lesson: EdTechLesson) => {
    if (!selectedCourse) return;
    const confirmed = await showConfirm({
      title: 'Remove Lesson?',
      message: `Remove "${lesson.title}" from "${subject.name}"?`,
      confirmText: 'Remove',
    });
    if (!confirmed) return;
    setPanelError(null);
    setPanelSuccess(null);
    try {
      const nextSubjects = selectedSubjects.map((s) => {
        if (s.id !== subject.id) return s;
        return {
          ...s,
          lessons: s.lessons
            .filter((l) => l.id !== lesson.id)
            .map((l, idx) => ({ ...l, serial: idx + 1 })),
        };
      });
      const res = await ncSaveCourse(siteRef, selectedCourse.course_id, {
        title: selectedCourse.title || selectedCourse.course_id,
        subjects: nextSubjects,
      });
      if (!res.ok) {
        setPanelError(mapUploadError(res.status, res.data?.message));
        return;
      }
      const updated = res.data?.course as EdTechCourse;
      setCourses((prev) => prev.map((c) => (c.course_id === updated.course_id ? updated : c)));
      // Best-effort cleanup of R2 media keys belonging solely to this removed lesson.
      const mediaKeys = [lesson.video_r2_key, lesson.thumb_r2_key, lesson.notes_key].filter(Boolean) as string[];
      if (mediaKeys.length > 0) {
        for (const mediaKey of mediaKeys) {
          const stillUsedInSameCourse = nextSubjects.some((s) =>
            s.lessons.some((l) => l.video_r2_key === mediaKey || l.thumb_r2_key === mediaKey || l.notes_key === mediaKey),
          );
          if (stillUsedInSameCourse) continue;
          const delRes = await ncDeleteEdtechMedia(siteRef, mediaKey);
          if (delRes.ok && delRes.data?.quota) setQuota(delRes.data.quota);
        }
      }
      if (editingLesson?.lessonId === lesson.id) resetLessonForm();
      setPanelSuccess(`Removed lesson "${lesson.title}".`);
    } catch (err: any) {
      setPanelError(err?.message || 'Failed to remove lesson.');
    }
  };

  const studentPath = selectedCourse ? `/account/course/${selectedCourse.course_id}` : '';
  const studentFullUrl = selectedCourse && liveBaseUrl ? `${liveBaseUrl}${studentPath}` : studentPath;

  return (
    <div className="space-y-5 pb-12">
      {/* Section Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5">
        <div>
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            <GraduationCap className="w-5 h-5 text-emerald-400" />
            <span>Courses &amp; Videos</span>
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Private — only paid students can access inside /account/courses. Upload lesson videos and thumbnails with Social Agent Private Cloud Storage (zero student limit) or Adaptive Streaming.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadCourses()}
            disabled={loadingCourses || !siteConfigured}
            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingCourses ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => setShowNewCourse((v) => !v)}
            disabled={!siteConfigured}
            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Course</span>
          </button>
        </div>
      </div>

      {!siteConfigured && (
        <div role="alert" className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
          <div>
            <strong>Site connection missing:</strong> This site does not have a brand code or hostname configured yet, so courses and videos cannot be loaded or uploaded.
          </div>
        </div>
      )}

      {panelError && (
        <div role="alert" className="p-3.5 rounded-xl bg-red-500/15 border border-red-500/40 text-red-200 text-xs flex items-start justify-between gap-3">
          <div className="flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
            <span>{panelError}</span>
          </div>
          <button type="button" onClick={() => setPanelError(null)} className="text-red-300 hover:text-white cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {panelSuccess && (
        <div className="p-3.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 text-xs flex items-start justify-between gap-3">
          <div className="flex items-start gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
            <span>{panelSuccess}</span>
          </div>
          <button type="button" onClick={() => setPanelSuccess(null)} className="text-emerald-300 hover:text-white cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Create Course Inline Form */}
      {showNewCourse && (
        <form onSubmit={handleCreateCourse} className="bg-slate-900 border border-emerald-500/30 rounded-2xl p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-emerald-400" />
              <span>Create Course</span>
            </h3>
            <button type="button" onClick={() => setShowNewCourse(false)} className="text-slate-400 hover:text-white cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-slate-300 mb-1">Course Title *</label>
              <input
                type="text"
                required
                value={newCourseTitle}
                onChange={(e) => {
                  setNewCourseTitle(e.target.value);
                  if (!newCourseId) {
                    // keep course id synced via placeholder
                  }
                }}
                placeholder="Course title"
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-300 mb-1">Course ID (URL slug)</label>
              <input
                type="text"
                value={newCourseId}
                onChange={(e) => setNewCourseId(e.target.value)}
                placeholder={slugifyId(newCourseTitle) || 'course-slug'}
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white font-mono text-xs focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-300 mb-1">Category / Batch (optional)</label>
              <input
                type="text"
                value={newCourseClass}
                onChange={(e) => setNewCourseClass(e.target.value)}
                placeholder="e.g. SSC, HSC, Admission"
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-emerald-500"
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-slate-400 font-mono">
              Student link: /account/course/{slugifyId(newCourseId || newCourseTitle) || 'your-course-id'}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowNewCourse(false)}
                className="px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creatingCourse}
                className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                {creatingCourse && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Create Course</span>
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Main Split Layout */}
      <div className="grid lg:grid-cols-12 gap-5 items-start">
        {/* Left: Courses List */}
        <div className="lg:col-span-4 bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400">
              Courses ({courses.length})
            </h3>
          </div>

          {loadingCourses && courses.length === 0 ? (
            <div className="py-10 flex flex-col items-center justify-center text-slate-400 text-xs gap-2">
              <Loader2 className="w-5 h-5 animate-spin text-indigo-400" />
              <span>Loading courses...</span>
            </div>
          ) : courses.length === 0 ? (
            <div className="py-8 px-4 text-center rounded-xl border border-dashed border-slate-700 bg-slate-950/50 space-y-2">
              <BookOpen className="w-6 h-6 text-slate-600 mx-auto" />
              <p className="text-xs text-slate-300 font-semibold">No courses yet</p>
              <p className="text-[11px] text-slate-500">
                Create a course above or add a Course ID to any post/page to auto-create one.
              </p>
            </div>
          ) : (
            <div className="space-y-2 max-h-[540px] overflow-y-auto pr-0.5">
              {courses.map((course) => {
                const lessonCount = (Array.isArray(course.subjects) ? course.subjects : []).reduce(
                  (sum, s) => sum + (Array.isArray(s.lessons) ? s.lessons.length : 0),
                  0,
                );
                const active = course.course_id === selectedCourseId;
                return (
                  <div
                    key={course.course_id}
                    onClick={() => handleSelectCourse(course.course_id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') handleSelectCourse(course.course_id);
                    }}
                    className={`p-3 rounded-xl border transition-all cursor-pointer ${
                      active
                        ? 'bg-indigo-600/15 border-indigo-500/60 shadow-sm'
                        : 'bg-slate-950/60 border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-white truncate">
                          {course.title || course.course_id}
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono truncate mt-0.5">
                          {course.course_id}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteCourse(course);
                        }}
                        title="Delete course"
                        className="p-1 rounded-md text-slate-500 hover:text-red-400 hover:bg-red-500/10 cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-2 text-[10px]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-medium">
                          {lessonCount} {lessonCount === 1 ? 'lesson' : 'lessons'}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/25 text-cyan-200 font-semibold">
                          Students: {Number(course.enrolled_students ?? course.analytics?.enrolled_students ?? 0)}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded font-semibold uppercase tracking-wide ${
                            (course.state === 'archived' || course.status === 'archived')
                              ? 'bg-amber-500/15 text-amber-300'
                              : course.state === 'hidden'
                                ? 'bg-slate-700 text-slate-300'
                                : 'bg-emerald-500/15 text-emerald-300'
                          }`}
                        >
                          {(course.state === 'archived' || course.status === 'archived') ? 'archived' : (course.state || 'active')}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={archivingCourseId === course.course_id}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleToggleArchiveCourse(course);
                        }}
                        className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold cursor-pointer disabled:opacity-50"
                        title={(course.state === 'archived' || course.status === 'archived') ? 'Activate course' : 'Archive course'}
                      >
                        {(course.state === 'archived' || course.status === 'archived') ? 'Show' : 'Archive'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Selected Course Editor & Lesson List */}
        <div className="lg:col-span-8 space-y-5">
          {!selectedCourse ? (
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-10 text-center space-y-2">
              <Video className="w-8 h-8 text-slate-600 mx-auto" />
              <p className="text-sm font-bold text-slate-200">Select or create a course</p>
              <p className="text-xs text-slate-400">
                Choose a course on the left to manage lessons and upload videos or thumbnails.
              </p>
            </div>
          ) : (
            <>
              {/* Selected Course Student Link Card */}
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-bold text-white truncate">
                      {selectedCourse.title || selectedCourse.course_id}
                    </h3>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                      {totalLessonsCount} {totalLessonsCount === 1 ? 'lesson' : 'lessons'}
                    </span>
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/30 text-cyan-200">
                      Students: {Number(selectedCourse.enrolled_students ?? selectedCourse.analytics?.enrolled_students ?? 0)}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                    <span>Student link:</span>
                    <code className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-cyan-300 font-mono">
                      {studentPath}
                    </code>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={archivingCourseId === selectedCourse.course_id}
                    onClick={() => void handleToggleArchiveCourse(selectedCourse)}
                    className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                      (selectedCourse.state === 'archived' || selectedCourse.status === 'archived')
                        ? 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/30 text-emerald-300'
                        : 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-500/30 text-amber-300'
                    }`}
                  >
                    <Archive className="w-3.5 h-3.5" />
                    <span>{(selectedCourse.state === 'archived' || selectedCourse.status === 'archived') ? 'Restore Active' : 'Archive'}</span>
                  </button>
                  {otherCourses.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowImportPanel((v) => !v);
                        if (!importSourceCourseId && otherCourses[0]) {
                          setImportSourceCourseId(otherCourses[0].course_id);
                          setImportSourceSubjectId(otherCourses[0].subjects?.[0]?.id || '');
                        }
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/30 text-indigo-300 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Link2 className="w-3.5 h-3.5" />
                      <span>Link from Course</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleCopy(studentFullUrl, 'student-link')}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    {copiedKey === 'student-link' ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy Link</span>
                      </>
                    )}
                  </button>
                  {liveBaseUrl && (
                    <a
                      href={studentFullUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-2.5 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-cyan-300 text-xs font-semibold flex items-center gap-1.5"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Open</span>
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => setCourseTab('chat')}
                    className="px-2.5 py-1.5 rounded-lg bg-teal-500/15 hover:bg-teal-500/25 border border-teal-500/30 text-teal-300 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    <span>Group Chat</span>
                  </button>
                </div>
              </div>

              {/* 5 Unmistakable Course Builder Tabs */}
              <div
                role="tablist"
                aria-label="Course Sections"
                className="grid grid-cols-2 sm:grid-cols-5 gap-2 bg-slate-900 border border-slate-800 rounded-2xl p-2"
              >
                {[
                  { id: 'videos' as CourseBuilderTab, label: 'Videos & Lessons', count: totalLessonsCount, icon: Film, activeCls: 'bg-emerald-600 text-white border-emerald-500' },
                  { id: 'live' as CourseBuilderTab, label: 'Live Classes', count: Array.isArray(selectedCourse.live_classes) && selectedCourse.live_classes.length > 0 ? selectedCourse.live_classes.length : (selectedCourse.live_class?.join_url || selectedCourse.live_class?.title ? 1 : 0), icon: CalendarClock, activeCls: 'bg-sky-600 text-white border-sky-500' },
                  { id: 'exams' as CourseBuilderTab, label: 'Exams & Quizzes', count: exams.length, icon: ClipboardCheck, activeCls: 'bg-violet-600 text-white border-violet-500' },
                  { id: 'chat' as CourseBuilderTab, label: 'Group Chat', count: null, icon: MessageSquare, activeCls: 'bg-teal-600 text-white border-teal-500' },
                  { id: 'info' as CourseBuilderTab, label: 'Course Info', count: null, icon: Info, activeCls: 'bg-indigo-600 text-white border-indigo-500' },
                ].map((tab) => {
                  const Icon = tab.icon;
                  const active = courseTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setCourseTab(tab.id)}
                      className={`px-3 py-2.5 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                        active
                          ? `${tab.activeCls} shadow-sm`
                          : 'bg-slate-950/60 border-slate-800 text-slate-300 hover:border-slate-700 hover:text-white'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{tab.label}</span>
                      {tab.count !== null && tab.count > 0 && (
                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${active ? 'bg-black/25 text-white' : 'bg-slate-800 text-slate-300'}`}>
                          {tab.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {showImportPanel && (
                <div className="bg-slate-900 border border-indigo-500/40 rounded-2xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-sm font-bold text-white flex items-center gap-2">
                      <Link2 className="w-4 h-4 text-indigo-400" />
                      <span>Link / Import Module or Lesson (no duplicate media files)</span>
                    </h4>
                    <button type="button" onClick={() => setShowImportPanel(false)} className="text-slate-400 hover:text-white cursor-pointer">
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-300 mb-1">Import Type</label>
                      <select
                        value={importMode}
                        onChange={(e) => setImportMode(e.target.value === 'lesson' ? 'lesson' : 'subject')}
                        className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs"
                      >
                        <option value="subject">Entire Module (Subject)</option>
                        <option value="lesson">Single Lesson</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-300 mb-1">Source Course</label>
                      <select
                        value={importSourceCourseId}
                        onChange={(e) => {
                          const cid = e.target.value;
                          setImportSourceCourseId(cid);
                          const src = otherCourses.find((c) => c.course_id === cid);
                          const firstSubj = src?.subjects?.[0];
                          setImportSourceSubjectId(firstSubj?.id || '');
                          setImportSourceLessonId(firstSubj?.lessons?.[0]?.id || '');
                        }}
                        className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs"
                      >
                        <option value="">Select course...</option>
                        {otherCourses.map((c) => (
                          <option key={c.course_id} value={c.course_id}>
                            {(c.title || c.course_id)} ({c.course_id}){(c.state === 'archived' || c.status === 'archived') ? ' [archived]' : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-300 mb-1">Source Module</label>
                      <select
                        value={importSourceSubjectId}
                        onChange={(e) => {
                          const sid = e.target.value;
                          setImportSourceSubjectId(sid);
                          const subj = importSourceSubjects.find((s) => s.id === sid);
                          setImportSourceLessonId(subj?.lessons?.[0]?.id || '');
                        }}
                        className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs"
                      >
                        <option value="">Select module...</option>
                        {importSourceSubjects.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name} ({s.lessons?.length || 0} lessons)
                          </option>
                        ))}
                      </select>
                    </div>
                    {importMode === 'lesson' && (
                      <div>
                        <label className="block text-[11px] font-medium text-slate-300 mb-1">Source Lesson</label>
                        <select
                          value={importSourceLessonId}
                          onChange={(e) => setImportSourceLessonId(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs"
                        >
                          <option value="">Select lesson...</option>
                          {(importSourceSubject?.lessons || []).map((l) => (
                            <option key={l.id} value={l.id}>
                              {l.title} ({l.id})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                  {importMode === 'lesson' && (
                    <div className="max-w-xs">
                      <label className="block text-[11px] font-medium text-slate-300 mb-1">Target Module Name (optional)</label>
                      <input
                        type="text"
                        value={importTargetSubjectName}
                        onChange={(e) => setImportTargetSubjectName(e.target.value)}
                        placeholder={importSourceSubject?.name || 'Imported Lessons'}
                        className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs"
                      />
                    </div>
                  )}
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowImportPanel(false)}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 text-slate-300 text-xs font-semibold cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={importingContent}
                      onClick={() => void handleImportContent()}
                      className="px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                    >
                      {importingContent && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>Link Content</span>
                    </button>
                  </div>
                </div>
              )}

              {courseTab === 'videos' && (
              <>
              {/* R2 Private Storage Quota Readout */}
              {quota && (
                <div className={`rounded-2xl border p-3.5 sm:px-4 space-y-2 ${
                  quota.r2_exhausted
                    ? 'bg-rose-500/10 border-rose-500/40'
                    : quota.r2_percent >= 80
                      ? 'bg-amber-500/10 border-amber-500/40'
                      : 'bg-slate-900 border-slate-800'
                }`}>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-slate-200 flex items-center gap-1.5">
                      <HardDrive className={`w-3.5 h-3.5 ${quota.r2_exhausted ? 'text-rose-400' : quota.r2_percent >= 80 ? 'text-amber-400' : 'text-emerald-400'}`} />
                      <span>Private Storage Used: <strong className="text-white font-mono">{quota.r2_gb_used.toFixed(2)} GB / {quota.r2_gb_total.toFixed(2)} GB</strong></span>
                    </span>
                    <span className={`text-[11px] font-medium ${quota.r2_exhausted ? 'text-rose-300' : quota.r2_percent >= 80 ? 'text-amber-300' : 'text-slate-400'}`}>
                      {quota.r2_percent}% used · {quota.video_left} / {quota.video_total} stream mins left
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full transition-all ${quota.r2_exhausted ? 'bg-rose-500' : quota.r2_percent >= 80 ? 'bg-amber-400' : 'bg-emerald-500'}`}
                      style={{ width: `${Math.min(Math.max(quota.r2_percent, 0), 100)}%` }}
                    />
                  </div>
                  {(quota.r2_exhausted || quota.r2_percent >= 80) && (
                    <p className={`text-[11px] ${quota.r2_exhausted ? 'text-rose-200' : 'text-amber-200'}`}>
                      {quota.r2_exhausted
                        ? 'Storage limit reached. Upgrade your EdTech storage plan in Billing (10 GB / 50 GB / 100 GB) to keep uploading private videos, PDFs, or thumbnails.'
                        : 'You are above 80% of your private storage limit. Consider upgrading in Billing (10 GB / 50 GB / 100 GB) before running out of space.'}
                    </p>
                  )}
                </div>
              )}

              {/* Upload Lesson Video Form */}
              <form onSubmit={handleSubmitLesson} className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-bold text-white flex items-center gap-2">
                    <UploadCloud className="w-4 h-4 text-indigo-400" />
                    <span>{editingLesson ? `Edit Lesson: ${editingLesson.lessonId}` : 'Add Lesson & Upload Video'}</span>
                  </h4>
                  {editingLesson && (
                    <button
                      type="button"
                      onClick={resetLessonForm}
                      className="text-xs text-slate-400 hover:text-white flex items-center gap-1 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Cancel edit</span>
                    </button>
                  )}
                </div>

                {/* Lesson metadata */}
                <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-medium text-slate-300 mb-1">Lesson Title *</label>
                    <input
                      type="text"
                      required
                      value={lessonTitle}
                      onChange={(e) => {
                        const val = e.target.value;
                        setLessonTitle(val);
                        if (!lessonIdTouched && !editingLesson) {
                          setLessonId(slugifyId(val));
                        }
                      }}
                      placeholder="Lecture 01: Introduction to Vectors"
                      className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-300 mb-1">Lesson ID</label>
                    <input
                      type="text"
                      value={lessonId}
                      onChange={(e) => {
                        setLessonIdTouched(true);
                        setLessonId(e.target.value);
                      }}
                      placeholder="lecture-01"
                      className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white font-mono text-xs focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-300 mb-1">Duration (mins)</label>
                    <input
                      type="number"
                      min={0}
                      max={10000}
                      value={durationMins}
                      onChange={(e) => setDurationMins(e.target.value)}
                      placeholder="45"
                      className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                </div>

                <div className="grid sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-300 mb-1">Subject / Module</label>
                    <input
                      type="text"
                      list="edtech-subjects-list"
                      value={subjectName}
                      onChange={(e) => setSubjectName(e.target.value)}
                      placeholder="Main Lessons"
                      className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-indigo-500"
                    />
                    <datalist id="edtech-subjects-list">
                      {selectedSubjects.map((s) => (
                        <option key={s.id} value={s.name} />
                      ))}
                    </datalist>
                  </div>
                  {uploadMode === 'streaming' && (
                    <div>
                      <label className="block text-[11px] font-medium text-slate-300 mb-1">Max Stream Duration (mins)</label>
                      <input
                        type="number"
                        min={1}
                        max={1440}
                        value={maxDurationMins}
                        onChange={(e) => setMaxDurationMins(e.target.value)}
                        className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-cyan-500"
                      />
                    </div>
                  )}
                </div>

                {/* 2-Option Upload Switcher */}
                <div className="space-y-2">
                  <label className="block text-[11px] font-medium text-slate-300">Video Delivery Option</label>
                  <div className="grid sm:grid-cols-2 gap-2.5" role="tablist" aria-label="Video Upload Option">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={uploadMode === 'private'}
                      onClick={() => {
                        setUploadMode('private');
                        setFormError(null);
                        setFormWarning(null);
                      }}
                      className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                        uploadMode === 'private'
                          ? 'bg-emerald-600/15 border-emerald-500/60 text-white'
                          : 'bg-slate-950/60 border-slate-800 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center gap-2 text-xs font-bold">
                        <HardDrive className={`w-4 h-4 ${uploadMode === 'private' ? 'text-emerald-400' : 'text-slate-400'}`} />
                        <span>Option A — Low-Cost Direct Video</span>
                      </div>
                      <p className="text-[11px] text-slate-400 mt-1">
                        {r2DirectConfigured
                          ? 'Direct-to-R2 presigned upload enabled · Multi-GB MP4/WebM gated by storage quota · Zero student limit'
                          : (streamEnabled
                            ? 'Worker-proxy limit: 100 MB (needs R2 S3 secrets for direct multi-GB uploads) · Use Option B for multi-GB videos'
                            : 'Private cloud video upload gated by storage quota · Zero student limit')}
                      </p>
                    </button>

                    <button
                      type="button"
                      role="tab"
                      disabled={!streamEnabled}
                      aria-disabled={!streamEnabled}
                      aria-selected={streamEnabled && uploadMode === 'streaming'}
                      onClick={() => {
                        if (!streamEnabled) return;
                        setUploadMode('streaming');
                        setFormError(null);
                        setFormWarning(null);
                      }}
                      className={`p-3 rounded-xl border text-left transition-all ${
                        !streamEnabled
                          ? 'bg-slate-950/40 border-slate-800/80 text-slate-500 cursor-not-allowed opacity-70'
                          : (uploadMode === 'streaming'
                            ? 'bg-cyan-600/15 border-cyan-500/60 text-white cursor-pointer'
                            : 'bg-slate-950/60 border-slate-800 text-slate-300 hover:border-slate-700 cursor-pointer')
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs font-bold">
                        <span className="flex items-center gap-2">
                          <Video className={`w-4 h-4 ${streamEnabled && uploadMode === 'streaming' ? 'text-cyan-400' : 'text-slate-500'}`} />
                          <span>{streamEnabled ? 'Option B — Adaptive Streaming (Recommended for multi-GB)' : 'Adaptive Streaming (Coming Soon)'}</span>
                        </span>
                        {!streamEnabled && (
                          <span className="rounded bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
                            OFF
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-400 mt-1">
                        {streamEnabled
                          ? 'Fast direct HD / multi-GB upload with adaptive playback · Uses watch-minute quota'
                          : 'Coming soon — please use Option A (Low-Cost Direct Video) for course uploads.'}
                      </p>
                    </button>
                  </div>
                  {uploadMode === 'private' && !r2DirectConfigured && (
                    <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200 leading-relaxed">
                      {streamEnabled
                        ? <>Standard upload supports up to 100 MB per video. For larger HD or multi-GB course videos, choose <strong>Option B — Adaptive Streaming</strong>.</>
                        : <>Standard upload supports up to 100 MB per video. Adaptive Streaming is coming soon.</>}
                    </div>
                  )}
                </div>

                {/* File Pickers */}
                <div className={`grid gap-3 ${uploadMode === 'private' ? 'sm:grid-cols-2' : 'grid-cols-1'}`}>
                  <div className="p-3.5 rounded-xl bg-slate-950 border border-dashed border-slate-700 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                        <Film className="w-3.5 h-3.5 text-emerald-400" />
                        <span>
                          {uploadMode === 'private'
                            ? (r2DirectConfigured ? 'Video File (MP4 / WebM, direct multi-GB)' : 'Video File (MP4 / WebM, max 100 MB)')
                            : 'Video File (Adaptive Streaming, multi-GB)'}
                        </span>
                      </span>
                      {videoFile && (
                        <button
                          type="button"
                          onClick={() => {
                            setVideoFile(null);
                            if (videoInputRef.current) videoInputRef.current.value = '';
                          }}
                          className="text-[11px] text-slate-400 hover:text-red-300 cursor-pointer"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    <input
                      ref={videoInputRef}
                      type="file"
                      accept={uploadMode === 'private' ? 'video/mp4,video/webm' : 'video/*'}
                      onChange={(e) => handlePickVideo(e.target.files?.[0] || null)}
                      className="block w-full text-[11px] text-slate-400 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-slate-800 file:text-slate-200 hover:file:bg-slate-700 cursor-pointer"
                    />
                    {videoFile && (
                      <div className="text-[11px] text-emerald-300 truncate">
                        Selected: {videoFile.name} ({formatBytes(videoFile.size)})
                      </div>
                    )}
                  </div>

                  {uploadMode === 'private' && (
                    <div className="p-3.5 rounded-xl bg-slate-950 border border-dashed border-slate-700 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                          <ImageIcon className="w-3.5 h-3.5 text-indigo-400" />
                          <span>Thumbnail (optional JPG/PNG/WebP, max 3 MB)</span>
                        </span>
                        {thumbFile && (
                          <button
                            type="button"
                            onClick={() => {
                              setThumbFile(null);
                              if (thumbInputRef.current) thumbInputRef.current.value = '';
                            }}
                            className="text-[11px] text-slate-400 hover:text-red-300 cursor-pointer"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                      <div className="flex items-center gap-3">
                        <input
                          ref={thumbInputRef}
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          onChange={(e) => handlePickThumb(e.target.files?.[0] || null)}
                          className="block w-full text-[11px] text-slate-400 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-slate-800 file:text-slate-200 hover:file:bg-slate-700 cursor-pointer"
                        />
                        {thumbLocalPreview && (
                          <img
                            src={thumbLocalPreview}
                            alt="Thumbnail preview"
                            className="w-14 h-9 rounded-md object-cover border border-slate-700 shrink-0"
                          />
                        )}
                      </div>
                      {thumbFile && (
                        <div className="text-[11px] text-indigo-300 truncate">
                          Selected: {thumbFile.name} ({formatBytes(thumbFile.size)})
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* External Video Link (alternative or supplement to uploaded file) */}
                <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-1.5">
                  <label className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                    <Link2 className="w-3.5 h-3.5 text-cyan-400" />
                    <span>External Video Link (optional — YouTube, Vimeo, or direct MP4/WebM)</span>
                  </label>
                  <input
                    type="url"
                    value={lessonVideoUrl}
                    onChange={(e) => setLessonVideoUrl(e.target.value)}
                    placeholder="https://www.youtube.com/watch?v=... or https://.../lesson.mp4"
                    className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-white text-xs focus:outline-none focus:border-cyan-500"
                  />
                  <p className="text-[11px] text-slate-500">
                    Paste a link instead of uploading a file, or leave blank when uploading above.
                  </p>
                </div>

                {/* Private Per-Lesson PDF / Notes Attachment */}
                <div className="p-3.5 rounded-xl bg-slate-950 border border-dashed border-violet-500/40 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                      <FileText className="w-3.5 h-3.5 text-violet-400" />
                      <span>Private Lesson PDF / Notes (optional, max 25 MB · auth-gated)</span>
                    </span>
                    {notesFile && (
                      <button
                        type="button"
                        onClick={() => {
                          setNotesFile(null);
                          if (notesInputRef.current) notesInputRef.current.value = '';
                        }}
                        className="text-[11px] text-slate-400 hover:text-red-300 cursor-pointer"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <input
                    ref={notesInputRef}
                    type="file"
                    accept=".pdf,.txt,.md,.doc,.docx,application/pdf,text/plain,text/markdown"
                    onChange={(e) => handlePickNotes(e.target.files?.[0] || null)}
                    className="block w-full text-[11px] text-slate-400 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-violet-500/20 file:text-violet-200 hover:file:bg-violet-500/30 cursor-pointer"
                  />
                  {notesFile ? (
                    <div className="text-[11px] text-violet-300 truncate">
                      Selected: {notesFile.name} ({formatBytes(notesFile.size)})
                    </div>
                  ) : existingNotesKey ? (
                    <div className="text-[11px] text-slate-400 truncate">
                      Current attachment: {existingNotesName || existingNotesKey.split('/').pop()} (stored privately)
                    </div>
                  ) : null}
                </div>

                {/* Alerts */}
                {formError && (
                  <div role="alert" className="p-3 rounded-xl bg-red-500/15 border border-red-500/40 text-red-200 text-xs flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
                    <span>{formError}</span>
                  </div>
                )}

                {formWarning && (
                  <div role="alert" className="p-3 rounded-xl bg-amber-500/15 border border-amber-500/40 text-amber-200 text-xs flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
                    <span>{formWarning}</span>
                  </div>
                )}

                {/* Progress Bar */}
                {uploading && (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px] text-slate-300">
                      <span className="flex items-center gap-1.5">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                        {uploadStage || 'Uploading...'}
                      </span>
                      <span className="font-mono">{uploadProgress}%</span>
                    </div>
                    <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-emerald-500 transition-all duration-150"
                        style={{ width: `${Math.max(4, uploadProgress)}%` }}
                      />
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="submit"
                    disabled={uploading || savingCourse}
                    className={`px-4 py-2 rounded-xl text-white text-xs font-bold flex items-center gap-2 disabled:opacity-50 cursor-pointer ${
                      uploadMode === 'private'
                        ? 'bg-emerald-600 hover:bg-emerald-500'
                        : 'bg-cyan-600 hover:bg-cyan-500'
                    }`}
                  >
                    {(uploading || savingCourse) ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <UploadCloud className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {uploading
                        ? `Uploading (${uploadProgress}%)...`
                        : editingLesson
                          ? (videoFile || thumbFile || notesFile ? 'Upload & Update Lesson' : 'Save Lesson Details')
                          : 'Upload & Save Lesson'}
                    </span>
                  </button>
                </div>
              </form>

              {/* Existing Lessons List */}
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-bold text-white flex items-center gap-2">
                    <Film className="w-4 h-4 text-slate-400" />
                    <span>Uploaded Lessons &amp; Videos ({totalLessonsCount})</span>
                  </h4>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2">
                    <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">Enrolled Students</div>
                    <div className="text-base font-extrabold text-cyan-300 font-mono mt-0.5">
                      {Number(selectedCourse.analytics?.enrolled_students ?? selectedCourse.enrolled_students ?? 0)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2">
                    <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">Total Watched Mins</div>
                    <div className="text-base font-extrabold text-emerald-300 font-mono mt-0.5">
                      {Number(selectedCourse.analytics?.total_watched_minutes ?? 0).toFixed(1)}
                    </div>
                  </div>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2">
                    <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">Completions</div>
                    <div className="text-base font-extrabold text-violet-300 font-mono mt-0.5">
                      {Number(selectedCourse.analytics?.total_completions ?? 0)}
                    </div>
                  </div>
                </div>

                {totalLessonsCount === 0 ? (
                  <div className="py-8 text-center rounded-xl border border-dashed border-slate-700 bg-slate-950/50 text-xs text-slate-400">
                    No lessons uploaded in this course yet. Use the form above to add your first video lesson.
                  </div>
                ) : (
                  <div className="space-y-4">
                    {selectedSubjects.map((subject) => {
                      const lessons = Array.isArray(subject.lessons) ? subject.lessons : [];
                      if (lessons.length === 0) return null;
                      return (
                        <div key={subject.id} className="space-y-2">
                          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-2">
                            <span>{subject.name}</span>
                            <span className="text-slate-600">({lessons.length})</span>
                          </div>
                          <div className="space-y-2">
                            {lessons.map((lesson) => {
                              const hasPrivateVideo = Boolean(lesson.video_r2_key);
                              const hasStreamVideo = Boolean(lesson.video_uid);
                              const hasThumb = Boolean(lesson.thumb_r2_key || lesson.thumb_url);
                              const isEditingThis =
                                editingLesson?.subjectId === subject.id && editingLesson?.lessonId === lesson.id;
                              return (
                                <div
                                  key={`${subject.id}-${lesson.id}`}
                                  className={`p-3 rounded-xl border flex flex-wrap sm:flex-nowrap items-center gap-3 ${
                                    isEditingThis
                                      ? 'bg-indigo-600/10 border-indigo-500/50'
                                      : 'bg-slate-950/70 border-slate-800'
                                  }`}
                                >
                                  <PrivateLessonThumb
                                    site={siteRef}
                                    courseId={selectedCourse.course_id}
                                    thumbUrl={lesson.thumb_url}
                                    thumbKey={lesson.thumb_r2_key}
                                    localPreview={
                                      lesson.thumb_r2_key ? sessionThumbPreviews[lesson.thumb_r2_key] : undefined
                                    }
                                    alt={lesson.title}
                                  />
                                  <div className="min-w-0 flex-1 space-y-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="text-[11px] font-mono text-slate-500">
                                        #{lesson.serial}
                                      </span>
                                      <span className="text-xs font-bold text-white truncate">
                                        {lesson.title}
                                      </span>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                                      <span className="font-mono text-slate-400">{lesson.id}</span>
                                      {lesson.duration_mins > 0 && (
                                        <span className="text-slate-500">· {lesson.duration_mins} min</span>
                                      )}
                                      {hasPrivateVideo && (
                                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-semibold">
                                          Private Storage
                                        </span>
                                      )}
                                      {hasStreamVideo && (
                                        <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 font-semibold">
                                          Streaming
                                        </span>
                                      )}
                                      {lesson.video_url && (
                                        <span className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/30 text-sky-300 font-semibold">
                                          External Link
                                        </span>
                                      )}
                                      {hasThumb && (
                                        <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 font-semibold">
                                          Thumbnail
                                        </span>
                                      )}
                                      {lesson.notes_key && (
                                        <span className="px-1.5 py-0.5 rounded bg-violet-500/15 border border-violet-500/30 text-violet-300 font-semibold">
                                          PDF / Notes
                                        </span>
                                      )}
                                      {lesson.source_course_id && (
                                        <span className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300 font-semibold">
                                          Linked from {lesson.source_course_id}
                                        </span>
                                      )}
                                      {!hasPrivateVideo && !hasStreamVideo && !lesson.video_url && !lesson.notes_key && (
                                        <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 font-semibold">
                                          No Video Yet
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-1.5 shrink-0">
                                    {lesson.notes_key && (
                                      <button
                                        type="button"
                                        disabled={openingNotesKey === lesson.notes_key}
                                        onClick={() => void handleOpenPrivateNotes(selectedCourse.course_id, lesson.notes_key!, lesson.notes_name)}
                                        className="px-2.5 py-1.5 rounded-lg bg-violet-500/15 hover:bg-violet-500/25 border border-violet-500/30 text-violet-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                        title="Download private lesson PDF/notes"
                                      >
                                        <FileText className="w-3 h-3" />
                                        <span>Notes</span>
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => handleEditLesson(subject, lesson)}
                                      className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                                    >
                                      <Pencil className="w-3 h-3" />
                                      <span>Edit</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleRemoveLesson(subject, lesson)}
                                      title="Remove lesson"
                                      className="p-1.5 rounded-lg bg-slate-800 hover:bg-red-500/20 text-slate-400 hover:text-red-300 cursor-pointer"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
              </>
              )}

              {/* LIVE CLASSES TAB */}
              {courseTab === 'live' && (
                <div className="space-y-4">
                  <form onSubmit={handleSaveLiveClass} className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <h4 className="text-sm font-bold text-white flex items-center gap-2">
                          <CalendarClock className="w-4 h-4 text-sky-400" />
                          <span>{editingLiveId ? 'Edit Live Class Session' : 'Add Subject-Wise Live Class'}</span>
                        </h4>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          Schedule multiple live sessions per subject. Enrolled students see a live countdown inside {studentPath} and can join only when it starts.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {quota?.live_trial_active && Number(quota.live_trial_left) > 0 && (
                          <span className="px-2.5 py-1 rounded-full bg-amber-500/10 border border-amber-400/30 text-amber-200 text-[11px] font-medium">
                            Trial: {quota.live_trial_left} free mins
                          </span>
                        )}
                        {quota?.live_exhausted && (
                          <span className="px-2.5 py-1 rounded-full bg-rose-500/10 border border-rose-500/30 text-rose-200 text-[11px] font-medium">
                            Live minutes exhausted — top up to start a new live class
                          </span>
                        )}
                        {editingLiveId && (
                          <button
                            type="button"
                            onClick={resetLiveForm}
                            className="text-xs text-slate-400 hover:text-white flex items-center gap-1 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                            <span>Cancel edit</span>
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="grid sm:grid-cols-12 gap-3">
                      <div className="sm:col-span-4">
                        <label className="block text-[11px] font-medium text-slate-300 mb-1">Subject <span className="text-slate-500">(pick or type new)</span></label>
                        <input
                          type="text"
                          list="live-subject-options"
                          value={liveSubjectName}
                          onChange={(e) => setLiveSubjectName(e.target.value)}
                          placeholder="General / All Subjects"
                          className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-sky-500"
                        />
                        <datalist id="live-subject-options">
                          {selectedSubjects.map((s) => (
                            <option key={s.id} value={s.name} />
                          ))}
                        </datalist>
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-[11px] font-medium text-slate-300 mb-1">Class # <span className="text-slate-500">(optional)</span></label>
                        <input
                          type="text"
                          value={liveClassNumber}
                          onChange={(e) => setLiveClassNumber(e.target.value)}
                          placeholder="01"
                          className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-sky-500"
                        />
                      </div>
                      <div className="sm:col-span-6">
                        <label className="block text-[11px] font-medium text-slate-300 mb-1">Session Title *</label>
                        <input
                          type="text"
                          required
                          value={liveTitle}
                          onChange={(e) => setLiveTitle(e.target.value)}
                          placeholder="Live Q&A & Problem Solving"
                          className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-sky-500"
                        />
                      </div>
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center gap-3">
                        <span className="text-[11px] font-medium text-slate-400">Mode</span>
                        <div
                          role="tablist"
                          aria-label="Live class mode"
                          className="inline-flex items-center p-1 rounded-lg bg-slate-950 border border-slate-800"
                        >
                          <button
                            type="button"
                            role="tab"
                            aria-selected={liveScheduleMode === 'now'}
                            onClick={() => {
                              setLiveScheduleMode('now');
                              setLiveScheduleAt(toLocalDatetimeInput(new Date().toISOString()));
                            }}
                            className={`whitespace-nowrap px-3 py-1 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                              liveScheduleMode === 'now'
                                ? 'bg-slate-800 text-white shadow-sm'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            Start Now
                          </button>
                          <button
                            type="button"
                            role="tab"
                            aria-selected={liveScheduleMode === 'later'}
                            onClick={() => {
                              setLiveScheduleMode('later');
                              if (!liveScheduleAt || Date.parse(liveScheduleAt) < Date.now()) {
                                setLiveScheduleAt(toLocalDatetimeInput(new Date(Date.now() + 30 * 60 * 1000).toISOString()));
                              }
                            }}
                            className={`whitespace-nowrap px-3 py-1 rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                              liveScheduleMode === 'later'
                                ? 'bg-slate-800 text-white shadow-sm'
                                : 'text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            Schedule Later
                          </button>
                        </div>
                      </div>
                      {liveScheduleMode === 'later' && (
                        <div className="max-w-sm pt-1">
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <label className="text-[11px] font-medium text-slate-300">Date &amp; Time *</label>
                            <span className="text-[10px] font-mono text-sky-300">{getLocalTzLabel()}</span>
                          </div>
                          <input
                            type="datetime-local"
                            required
                            value={liveScheduleAt}
                            onChange={(e) => setLiveScheduleAt(e.target.value)}
                            className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-sky-500"
                          />
                        </div>
                      )}
                    </div>

                    <p className="text-[11px] text-slate-400">
                      Private built-in live rooms are created automatically for enrolled students only—no public Zoom, Meet, or YouTube link needed.
                    </p>

                    {liveError && (
                      <div role="alert" className="p-3 rounded-xl bg-red-500/15 border border-red-500/40 text-red-200 text-xs flex items-start gap-2">
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
                        <span>{liveError}</span>
                      </div>
                    )}
                    {liveSuccess && (
                      <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 text-xs flex items-start gap-2">
                        <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
                        <span>{liveSuccess}</span>
                      </div>
                    )}

                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="submit"
                        disabled={savingLive}
                        className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold flex items-center gap-2 disabled:opacity-50 cursor-pointer"
                      >
                        {savingLive ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Radio className="w-3.5 h-3.5" />}
                        <span>
                          {editingLiveId
                            ? 'Update Private Live Class'
                            : liveScheduleMode === 'now'
                              ? 'Start Private Live Class'
                              : 'Schedule Private Live Class'}
                        </span>
                      </button>
                    </div>
                  </form>

                  <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
                    <h4 className="text-sm font-bold text-white">Scheduled Live Classes ({liveClasses.length})</h4>
                    {liveClasses.length === 0 ? (
                      <div className="py-6 text-center rounded-xl border border-dashed border-slate-700 bg-slate-950/50 text-xs text-slate-400">
                        No live classes scheduled for this course yet.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {liveClasses.map((entry) => {
                          const subjName = entry.subject_id
                            ? (selectedSubjects.find((s) => s.id === entry.subject_id)?.name || entry.subject_id)
                            : 'General';
                          const normLiveId = String(entry.id || 'live-1').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'live-1';
                          const att = selectedCourse.live_attendance?.[normLiveId] || selectedCourse.live_attendance?.[entry.id] || null;
                          const uniqueJoined = Number(att?.unique_joined || 0);
                          const activeNow = Number(att?.currently_active || 0);
                          const totalMins = Number(att?.total_participant_minutes || 0);
                          return (
                            <div key={entry.id} className="p-4 rounded-2xl bg-slate-950/70 border border-slate-800 flex flex-col h-full gap-3">
                              <div className="min-w-0 space-y-1.5">
                                <div className="text-xs font-bold text-white truncate">{entry.title}</div>
                                <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                                  <span className="px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/30 text-sky-300 font-semibold">{subjName}</span>
                                  <span>{formatLocalSchedule(entry.schedule_at)}</span>
                                  {entry.schedule_at && (() => {
                                    const cd = formatLiveCountdown(entry.schedule_at, liveNowTick);
                                    if (!cd) return null;
                                    const isLive = cd === 'Live now';
                                    return (
                                      <span className={`px-1.5 py-0.5 rounded font-mono font-semibold border ${isLive ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300' : 'bg-amber-500/10 border-amber-400/30 text-amber-200'}`}>
                                        {cd}
                                      </span>
                                    );
                                  })()}
                                  {entry.replay_url && <span className="text-emerald-300">· Replay ready</span>}
                                  {entry.join_url && <span className="text-sky-300">· Join link set</span>}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                                  <span className="px-1.5 py-0.5 rounded bg-slate-800/90 text-slate-200 border border-slate-700/80">
                                    Joined: {uniqueJoined}
                                  </span>
                                  <span className={`px-1.5 py-0.5 rounded border ${activeNow > 0 ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' : 'bg-slate-800/60 text-slate-400 border-slate-700/60'}`}>
                                    Active: {activeNow}
                                  </span>
                                  <span className="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-200 border border-indigo-500/30">
                                    Participant mins: {totalMins.toFixed(1)}
                                  </span>
                                </div>
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 mt-auto pt-2 border-t border-slate-800/80">
                                {(() => {
                                  const existingUrl = safeHttpsUrl(entry.join_url);
                                  const isInternalLive = existingUrl.includes('/api/nc/v1/live/join') || existingUrl.includes('/live/join');
                                  const canMintFresh = Boolean(entry.meeting_id || isInternalLive);
                                  if (canMintFresh) {
                                    return (
                                      <>
                                        <button
                                          type="button"
                                          disabled={joiningLiveId === entry.id || savingLive}
                                          onClick={() => void handleOpenLiveEntry(entry)}
                                          className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                        >
                                          {joiningLiveId === entry.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <ExternalLink className="w-3 h-3" />}
                                          <span>{joiningLiveId === entry.id ? 'Opening…' : 'Start / Join Live Class'}</span>
                                        </button>
                                        {readyLiveLink?.id === entry.id && (
                                          <a
                                            href={readyLiveLink.url}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                                          >
                                            <ExternalLink className="w-3 h-3" />
                                            <span>Open Classroom</span>
                                          </a>
                                        )}
                                      </>
                                    );
                                  }
                                  if (existingUrl) {
                                    return (
                                      <a
                                        href={existingUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                                      >
                                        <ExternalLink className="w-3 h-3" />
                                        <span>Start / Join Live Class</span>
                                      </a>
                                    );
                                  }
                                  return (
                                    <button
                                      type="button"
                                      disabled={startingLiveId === entry.id || savingLive}
                                      onClick={() => void handleStartLiveEntry(entry)}
                                      className="px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                    >
                                      {startingLiveId === entry.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Radio className="w-3 h-3" />}
                                      <span>{startingLiveId === entry.id ? 'Starting…' : 'Start / Join Live Class'}</span>
                                    </button>
                                  );
                                })()}
                                <button
                                  type="button"
                                  onClick={() => handleEditLiveClass(entry)}
                                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                                >
                                  <Pencil className="w-3 h-3" />
                                  <span>Edit</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={savingLive}
                                  onClick={() => void handleDeleteLiveClass(entry)}
                                  className="px-2.5 py-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-300 border border-red-500/25 text-[11px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                >
                                  <Trash2 className="w-3 h-3" />
                                  <span>Delete</span>
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* EXAMS & QUIZZES TAB */}
              {courseTab === 'exams' && (
                <div className="space-y-4">
                  {/* Exam Credits & Monthly Quota Strip */}
                  <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-9 h-9 rounded-xl bg-violet-500/15 border border-violet-500/30 flex items-center justify-center shrink-0">
                          <Wallet className="w-4 h-4 text-violet-300" />
                        </div>
                        <div className="min-w-0">
                          <h4 className="text-sm font-bold text-white leading-tight">Exam Credits &amp; Monthly Quota</h4>
                          <p className="text-[11px] text-slate-400">
                            First {examWallet?.free_quota ?? 10} Online MCQ exams/month are free (unlimited students).
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <button
                          type="button"
                          onClick={() => setShowExamLedger((prev) => !prev)}
                          className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold cursor-pointer"
                        >
                          {showExamLedger ? 'Hide Ledger' : 'Recent Ledger'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setShowExamTopupPicker((prev) => !prev);
                            setExamTopupPayUrl('');
                          }}
                          className="px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Top Up Exam Credits</span>
                        </button>
                      </div>
                    </div>

                    {showExamTopupPicker && (
                      <div className="rounded-xl border border-violet-500/35 bg-violet-950/20 p-3 flex flex-wrap items-center justify-between gap-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] font-semibold text-violet-200 mr-1">Select USD pack:</span>
                          {[5, 10, 25, 50].map((amt) => (
                            <button
                              key={amt}
                              type="button"
                              onClick={() => setExamTopupAmountUsd(amt)}
                              className={`px-2.5 py-1 rounded-md border text-[11px] font-bold cursor-pointer ${
                                examTopupAmountUsd === amt
                                  ? 'border-violet-400 bg-violet-500/30 text-white'
                                  : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500'
                              }`}
                            >
                              ${amt}
                            </button>
                          ))}
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={creatingExamTopup}
                            onClick={async () => {
                              const brandCode = String(siteRef?.brand_unique_code || siteSettings?.brand_unique_code || '').trim();
                              if (!brandCode) {
                                setExamsError('Select or configure a brand before topping up Exam Credits.');
                                return;
                              }
                              setCreatingExamTopup(true);
                              setExamsError(null);
                              setExamTopupPayUrl('');
                              try {
                                const res = await createExamWalletTopupInvoice({
                                  amount_usd: examTopupAmountUsd,
                                  brand_code: brandCode,
                                });
                                if (!res.ok || !res.data?.ok || !res.data?.pay_url) {
                                  setExamsError(res.data?.message || 'Unable to create Exam Credits invoice.');
                                  return;
                                }
                                const url = billingUrl(res.data.pay_url);
                                setExamTopupPayUrl(url);
                                setExamsSuccess(`Invoice ${res.data.invoice_no || ''} created for $${examTopupAmountUsd.toFixed(2)}. Complete payment to credit your Exam Wallet.`);
                              } catch {
                                setExamsError('Could not reach billing service. Please try again.');
                              } finally {
                                setCreatingExamTopup(false);
                              }
                            }}
                            className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-[11px] font-extrabold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            {creatingExamTopup && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                            <span>{creatingExamTopup ? 'Creating…' : `Create Invoice ($${examTopupAmountUsd})`}</span>
                          </button>
                          {examTopupPayUrl && (
                            <a
                              href={examTopupPayUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="px-3 py-1.5 rounded-lg bg-sky-400 hover:bg-sky-300 text-slate-950 text-[11px] font-extrabold inline-flex items-center gap-1"
                            >
                              <span>Pay Now</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex flex-col">
                        <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Online MCQ ({examWallet?.month || 'this month'})</span>
                        <span className="text-lg font-bold text-white tabular-nums mt-0.5">
                          {loadingExamWallet && !examWallet ? '...' : `${examWallet?.free_used ?? 0}/${examWallet?.free_quota ?? 10} free used`}
                        </span>
                        <span className="text-[10px] text-slate-500 mt-auto pt-1 tabular-nums">
                          Extra exams: ${(examWallet?.rates?.mcqExtraExamUsd ?? 1).toFixed(2)} / exam
                        </span>
                      </div>
                      <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex flex-col">
                        <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Exam Wallet Balance</span>
                        <span className={`text-lg font-bold tabular-nums mt-0.5 ${(examWallet?.balance_usd ?? 0) > 0 ? 'text-emerald-300' : 'text-amber-300'}`}>
                          {loadingExamWallet && !examWallet ? '...' : `$${(examWallet?.balance_usd ?? 0).toFixed(2)}`}
                        </span>
                        <span className="text-[10px] text-slate-500 mt-auto pt-1">
                          Prepaid USD credits
                        </span>
                      </div>
                      <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex flex-col">
                        <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Offline Page Rates</span>
                        <span className="text-sm font-bold text-sky-300 tabular-nums mt-1">
                          OMR ${(examWallet?.rates?.omrPerPageUsd ?? 0.02).toFixed(2)}/pg · Written ${(examWallet?.rates?.cqPerPageUsd ?? 0.05).toFixed(2)}/pg
                        </span>
                        <span className="text-[10px] text-slate-500 mt-auto pt-1">
                          Counted per real submitted page
                        </span>
                      </div>
                    </div>

                    {showExamLedger && (
                      <div className="border-t border-slate-800 pt-3">
                        {!examWallet?.ledger?.length ? (
                          <p className="text-[11px] text-slate-400">No exam wallet transactions yet.</p>
                        ) : (
                          <div className="max-h-44 overflow-y-auto divide-y divide-slate-800/80 rounded-xl border border-slate-800 bg-slate-950">
                            {examWallet.ledger.slice(0, 10).map((entry) => (
                              <div key={entry.id} className="px-3 py-2 flex items-center justify-between gap-2 text-[11px]">
                                <div className="min-w-0">
                                  <div className="text-slate-200 font-medium truncate">{entry.note || entry.kind}</div>
                                  <div className="text-[10px] text-slate-500">{new Date(entry.created_at).toLocaleString()}</div>
                                </div>
                                <div className={`font-bold tabular-nums shrink-0 ${entry.amount_usd >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                                  {entry.amount_usd >= 0 ? `+$${entry.amount_usd.toFixed(2)}` : `-$${Math.abs(entry.amount_usd).toFixed(2)}`}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Course Exam Analytics Summary */}
                  <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h4 className="text-sm font-bold text-white">Exam Analytics</h4>
                        <p className="text-[11px] text-slate-400">Official attempts across this course.</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void loadExams(selectedCourse.course_id)}
                        disabled={loadingAnalytics}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3 h-3 ${loadingAnalytics ? 'animate-spin' : ''}`} />
                        <span>Refresh</span>
                      </button>
                    </div>
                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                      <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Participation</div>
                        <div className="text-xl font-bold text-white tabular-nums mt-0.5">{examAnalytics?.participation ?? 0}</div>
                        <div className="text-[10px] text-slate-500">{examAnalytics?.total_attempts ?? 0} official attempts</div>
                      </div>
                      <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Average Score</div>
                        <div className="text-xl font-bold text-violet-300 tabular-nums mt-0.5">{examAnalytics?.avg_percent ?? 0}%</div>
                        <div className="text-[10px] text-slate-500">Top: {examAnalytics?.top_percent ?? 0}%</div>
                      </div>
                      <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Pass Rate</div>
                        <div className="text-xl font-bold text-emerald-300 tabular-nums mt-0.5">{examAnalytics?.pass_rate ?? 0}%</div>
                        <div className="text-[10px] text-slate-500">Across graded exams</div>
                      </div>
                      <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Negative Marks</div>
                        <div className="text-xl font-bold text-rose-300 tabular-nums mt-0.5">-{examAnalytics?.negative_total ?? 0}</div>
                        <div className="text-[10px] text-slate-500">Total deducted</div>
                      </div>
                    </div>
                    {examAnalytics && examAnalytics.subject_wise.length > 0 && (
                      <div className="pt-2 space-y-2">
                        <div className="text-[11px] font-semibold text-slate-300">Subject-Wise Breakdown</div>
                        <div className="grid sm:grid-cols-2 gap-2">
                          {examAnalytics.subject_wise.map((row) => (
                            <div key={row.id} className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 space-y-1.5">
                              <div className="flex items-center justify-between gap-2 text-xs">
                                <span className="font-semibold text-white truncate">{row.subject_name || row.id}</span>
                                <span className="text-violet-300 font-bold tabular-nums">{row.avg_percent}% avg</span>
                              </div>
                              <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                                <div className="h-full bg-violet-500 rounded-full" style={{ width: `${Math.min(100, Math.max(0, row.avg_percent))}%` }} />
                              </div>
                              <div className="flex items-center justify-between text-[10px] text-slate-400 tabular-nums">
                                <span>{row.attempts} attempts</span>
                                <span>Pass {row.pass_rate ?? 0}% · Top {row.top_percent}%</span>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  <form onSubmit={handleSaveExam} className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h4 className="text-sm font-bold text-white flex items-center gap-2">
                          <ClipboardCheck className="w-4 h-4 text-violet-400" />
                          <span>{editingExamId ? `Edit Exam: ${editingExamId}` : 'Create Exam or Quiz'}</span>
                        </h4>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          Choose Online MCQ, Offline OMR MCQ, or Offline CQ / Written with private question &amp; answer key PDFs, deterministic negative marking, and controlled result release.
                        </p>
                      </div>
                      {editingExamId && (
                        <button
                          type="button"
                          onClick={resetExamForm}
                          className="text-xs text-slate-400 hover:text-white flex items-center gap-1 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                          <span>Cancel edit</span>
                        </button>
                      )}
                    </div>

                    <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
                      <div className="sm:col-span-2">
                        <label className="block text-[11px] font-medium text-slate-300 mb-1">Exam Title *</label>
                        <input
                          type="text"
                          required
                          value={examTitle}
                          onChange={(e) => setExamTitle(e.target.value)}
                          placeholder="Chapter 1 Weekly MCQ Quiz"
                          className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-violet-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-slate-300 mb-1">Subject</label>
                        <input
                          type="text"
                          value={examSubject}
                          onChange={(e) => setExamSubject(e.target.value)}
                          placeholder="Physics"
                          className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-violet-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-slate-300 mb-1">Chapter</label>
                        <input
                          type="text"
                          value={examChapter}
                          onChange={(e) => setExamChapter(e.target.value)}
                          placeholder="Vectors"
                          className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-violet-500"
                        />
                      </div>
                    </div>

                    <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-3">
                      <div className="sm:col-span-2 lg:col-span-2">
                        <label className="block text-[11px] font-medium text-slate-300 mb-1">Exam Type</label>
                        <select
                          value={examType}
                          onChange={(e) => {
                            const next = e.target.value as ExamTypeKind;
                            setExamType(next);
                            if (next === 'offline_cq') {
                              setExamNegativeEnabled(false);
                              setExamNegativeRule('none');
                            }
                          }}
                          className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-violet-500"
                        >
                          <option value="online_mcq">Online MCQ (Google Form-style)</option>
                          <option value="offline_omr">Offline OMR MCQ Exam</option>
                          <option value="offline_cq">Offline CQ / Written Exam</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-slate-300 mb-1">Duration (min)</label>
                        <input
                          type="number"
                          min={1}
                          max={1440}
                          value={examDurationMins}
                          onChange={(e) => setExamDurationMins(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-violet-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-slate-300 mb-1">Pass Marks (0 = off)</label>
                        <input
                          type="number"
                          min={0}
                          max={10000}
                          step="0.5"
                          value={examPassMarks}
                          onChange={(e) => setExamPassMarks(e.target.value)}
                          className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-violet-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-slate-300 mb-1">Visibility</label>
                        <select
                          value={examStatus}
                          onChange={(e) => setExamStatus(e.target.value === 'draft' ? 'draft' : 'published')}
                          className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-violet-500"
                        >
                          <option value="published">Published (visible)</option>
                          <option value="draft">Draft (hidden)</option>
                        </select>
                      </div>
                    </div>

                    {examMode === 'offline' && (
                      <div className="grid sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-medium text-slate-300 mb-1">Extra Upload Grace Time (min)</label>
                          <input
                            type="number"
                            min={0}
                            max={180}
                            value={examUploadGraceMin}
                            onChange={(e) => setExamUploadGraceMin(e.target.value)}
                            className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-violet-500"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-300 mb-1">Total / Max Marks</label>
                          <input
                            type="number"
                            min={0}
                            max={10000}
                            step="0.5"
                            value={examMaxMarks}
                            onChange={(e) => setExamMaxMarks(e.target.value)}
                            placeholder="e.g. 50"
                            className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-violet-500"
                          />
                        </div>
                      </div>
                    )}

                    {/* Configurable Negative Marking Card */}
                    <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-xs font-bold text-white">Negative Marking</div>
                          <p className="text-[10px] text-slate-400">
                            {examType === 'offline_cq'
                              ? 'Disabled automatically for Offline CQ / Written exams (always 0 penalty).'
                              : 'Applied deterministically in code from wrong answer count — skipped questions are never penalized.'}
                          </p>
                        </div>
                        <label className={`inline-flex items-center gap-2 text-xs font-semibold ${examType === 'offline_cq' ? 'text-slate-500 cursor-not-allowed' : 'text-slate-200 cursor-pointer'}`}>
                          <input
                            type="checkbox"
                            disabled={examType === 'offline_cq'}
                            checked={examType !== 'offline_cq' && examNegativeEnabled}
                            onChange={(e) => {
                              const on = e.target.checked;
                              setExamNegativeEnabled(on);
                              if (on && examNegativeRule === 'none') setExamNegativeRule('per_wrong');
                            }}
                            className="accent-violet-500"
                          />
                          <span>{examType === 'offline_cq' ? 'Disabled (CQ)' : 'Enable Negative Marking'}</span>
                        </label>
                      </div>
                      {examType !== 'offline_cq' && examNegativeEnabled && (
                        <div className="grid sm:grid-cols-3 gap-3 pt-1">
                          <div>
                            <label className="block text-[11px] font-medium text-slate-300 mb-1">Penalty Rule</label>
                            <select
                              value={examNegativeRule === 'per_n_wrong' ? 'per_n_wrong' : 'per_wrong'}
                              onChange={(e) => setExamNegativeRule(e.target.value === 'per_n_wrong' ? 'per_n_wrong' : 'per_wrong')}
                              className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-white text-xs focus:outline-none focus:border-violet-500"
                            >
                              <option value="per_wrong">Deduct per wrong answer</option>
                              <option value="per_n_wrong">Deduct every N wrong answers</option>
                            </select>
                          </div>
                          {examNegativeRule === 'per_n_wrong' ? (
                            <>
                              <div>
                                <label className="block text-[11px] font-medium text-slate-300 mb-1">Wrong Answers (N)</label>
                                <input
                                  type="number"
                                  min={1}
                                  max={100}
                                  value={examNegativeWrongCount}
                                  onChange={(e) => setExamNegativeWrongCount(e.target.value)}
                                  className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-white text-xs focus:outline-none focus:border-violet-500"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-medium text-slate-300 mb-1">Penalty Marks (M)</label>
                                <input
                                  type="number"
                                  min={0}
                                  step="0.25"
                                  value={examNegativePenaltyMarks}
                                  onChange={(e) => setExamNegativePenaltyMarks(e.target.value)}
                                  className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-white text-xs focus:outline-none focus:border-violet-500"
                                />
                              </div>
                            </>
                          ) : (
                            <div>
                              <label className="block text-[11px] font-medium text-slate-300 mb-1">Deduct Per Wrong Answer</label>
                              <input
                                type="number"
                                min={0}
                                step="0.25"
                                value={examNegativeMark}
                                onChange={(e) => setExamNegativeMark(e.target.value)}
                                className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-white text-xs focus:outline-none focus:border-violet-500"
                              />
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Result & Answer Release Policy */}
                    <div className="grid sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-medium text-slate-300 mb-1">Release Scores</label>
                        <select
                          value={examReleaseScores}
                          onChange={(e) => setExamReleaseScores(e.target.value as ReleasePolicyKind)}
                          className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-violet-500"
                        >
                          <option value="immediate">Immediately after submit</option>
                          <option value="after_deadline">After exam deadline</option>
                          <option value="manual">Manual release only</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-medium text-slate-300 mb-1">Release Answer Sheet &amp; Keys</label>
                        <select
                          value={examReleaseAnswers}
                          onChange={(e) => setExamReleaseAnswers(e.target.value as ReleasePolicyKind)}
                          className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-violet-500"
                        >
                          <option value="immediate">Immediately after submit</option>
                          <option value="after_deadline">After exam deadline</option>
                          <option value="manual">Manual release only</option>
                        </select>
                      </div>
                    </div>

                    {examMode === 'offline' ? (
                      <div className="grid md:grid-cols-2 gap-3">
                        {/* Question Paper PDF */}
                        <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3 flex flex-col">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-white flex items-center gap-1.5">
                                <FileText className="w-3.5 h-3.5 text-violet-400 shrink-0" />
                                <span>Question Paper PDF ({examType === 'offline_omr' ? 'OMR MCQ' : 'CQ / Written'})</span>
                              </div>
                              <p className="text-[10px] text-slate-400 mt-0.5">
                                Stored privately and shown only during the active exam timer.
                              </p>
                            </div>
                          </div>
                          <input
                            ref={examPdfInputRef}
                            type="file"
                            accept="application/pdf,.pdf"
                            className="hidden"
                            onChange={(e) => {
                              const picked = e.target.files?.[0] || null;
                              void handleUploadExamPdf(picked, 'question');
                            }}
                          />
                          {examPdfKey ? (
                            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-[11px]">
                              <div className="flex items-center gap-2 min-w-0 text-emerald-200">
                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                                <span className="truncate font-semibold">{examPdfFilename || 'question-paper.pdf'}</span>
                              </div>
                              <button
                                type="button"
                                onClick={() => { setExamPdfKey(''); setExamPdfFilename(''); }}
                                className="text-slate-300 hover:text-red-300 text-[10px] font-semibold cursor-pointer shrink-0"
                              >
                                Remove
                              </button>
                            </div>
                          ) : examPdfUrl ? (
                            <div className="px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200">
                              Legacy PDF link attached. Upload a private PDF below to secure it.
                            </div>
                          ) : (
                            <div className="px-3 py-2 rounded-lg border border-dashed border-slate-700 text-[11px] text-slate-400">
                              No question paper PDF uploaded yet (max 25 MB, .pdf).
                            </div>
                          )}
                          <button
                            type="button"
                            disabled={uploadingExamPdf || savingExam}
                            onClick={() => examPdfInputRef.current?.click()}
                            className="mt-auto self-start whitespace-nowrap px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-[11px] font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            {uploadingExamPdf ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UploadCloud className="w-3.5 h-3.5" />}
                            <span>{uploadingExamPdf ? 'Uploading…' : (examPdfKey ? 'Replace Question PDF' : 'Upload Question PDF')}</span>
                          </button>
                        </div>

                        {/* Ideal Answer Sheet PDF */}
                        <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3 flex flex-col">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-white flex items-center gap-1.5">
                                <ClipboardCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                                <span>Ideal Answer Sheet PDF ({examType === 'offline_omr' ? 'OMR Key' : 'Model Solution'})</span>
                              </div>
                              <p className="text-[10px] text-slate-400 mt-0.5">
                                {examType === 'offline_omr'
                                  ? 'Private answer key used during automated OMR evaluation.'
                                  : 'Private model solution / rubric used during written answer evaluation.'}
                              </p>
                            </div>
                          </div>
                          <input
                            ref={examIdealInputRef}
                            type="file"
                            accept="application/pdf,.pdf"
                            className="hidden"
                            onChange={(e) => {
                              const picked = e.target.files?.[0] || null;
                              void handleUploadExamPdf(picked, 'ideal_answer');
                            }}
                          />
                          {examIdealKey ? (
                            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-[11px]">
                              <div className="flex items-center gap-2 min-w-0 text-emerald-200">
                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                                <span className="truncate font-semibold">{examIdealFilename || 'ideal-answer-sheet.pdf'}</span>
                              </div>
                              <button
                                type="button"
                                onClick={() => { setExamIdealKey(''); setExamIdealFilename(''); }}
                                className="text-slate-300 hover:text-red-300 text-[10px] font-semibold cursor-pointer shrink-0"
                              >
                                Remove
                              </button>
                            </div>
                          ) : (
                            <div className="px-3 py-2 rounded-lg border border-dashed border-slate-700 text-[11px] text-slate-400">
                              No ideal answer sheet uploaded yet (optional, max 25 MB, .pdf).
                            </div>
                          )}
                          <button
                            type="button"
                            disabled={uploadingIdealPdf || savingExam}
                            onClick={() => examIdealInputRef.current?.click()}
                            className="mt-auto self-start whitespace-nowrap px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            {uploadingIdealPdf ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UploadCloud className="w-3.5 h-3.5" />}
                            <span>{uploadingIdealPdf ? 'Uploading…' : (examIdealKey ? 'Replace Ideal Answer PDF' : 'Upload Ideal Answer PDF')}</span>
                          </button>
                        </div>

                        <div className="md:col-span-2">
                          <label className="block text-[11px] font-medium text-slate-300 mb-1">
                            {examType === 'offline_omr' ? 'Answer Key Notes / Instructions (optional)' : 'Marking Rubric / Step Marks (optional)'}
                          </label>
                          <textarea
                            rows={2}
                            value={examRubric}
                            onChange={(e) => setExamRubric(e.target.value)}
                            placeholder={examType === 'offline_omr' ? 'e.g. 1:B, 2:A, 3:D...' : 'e.g. Award 2 marks for formula, 3 marks for calculation.'}
                            className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-violet-500"
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-bold text-slate-200">MCQ Questions ({examQuestions.length})</span>
                          <button
                            type="button"
                            onClick={() => setExamQuestions((prev) => [...prev, createEmptyQuestion(prev.length)])}
                            className="px-2.5 py-1 rounded-lg bg-violet-600/20 hover:bg-violet-600/30 border border-violet-500/40 text-violet-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                          >
                            <Plus className="w-3 h-3" />
                            <span>Add Question</span>
                          </button>
                        </div>
                        <div className="space-y-3">
                          {examQuestions.map((q, qIdx) => (
                            <div key={q.id || qIdx} className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 space-y-2.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-[11px] font-mono text-violet-300">Q{qIdx + 1}</span>
                                <input
                                  type="text"
                                  value={q.text}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setExamQuestions((prev) => prev.map((item, i) => (i === qIdx ? { ...item, text: val } : item)));
                                  }}
                                  placeholder="Enter question text..."
                                  className="flex-1 min-w-[180px] px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white text-xs focus:outline-none focus:border-violet-500"
                                />
                                <input
                                  type="number"
                                  min={0.25}
                                  step="0.25"
                                  value={q.marks}
                                  onChange={(e) => {
                                    const val = Number(e.target.value) || 1;
                                    setExamQuestions((prev) => prev.map((item, i) => (i === qIdx ? { ...item, marks: val } : item)));
                                  }}
                                  title="Question Marks"
                                  aria-label="Marks"
                                  className="w-16 px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white text-xs text-center tabular-nums"
                                />
                                <input
                                  type="number"
                                  min={0}
                                  step="0.25"
                                  value={q.negative === null || q.negative === undefined ? '' : q.negative}
                                  onChange={(e) => {
                                    const raw = e.target.value.trim();
                                    const val = raw === '' ? null : Math.max(0, Number(raw) || 0);
                                    setExamQuestions((prev) => prev.map((item, i) => (i === qIdx ? { ...item, negative: val } : item)));
                                  }}
                                  placeholder="Neg"
                                  title="Per-question negative override (blank = default, 0 = none)"
                                  aria-label="Negative override"
                                  className="w-16 px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white text-xs text-center tabular-nums"
                                />
                                {examQuestions.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => setExamQuestions((prev) => prev.filter((_, i) => i !== qIdx))}
                                    className="p-1.5 rounded-lg text-slate-500 hover:text-red-300 hover:bg-red-500/10 cursor-pointer"
                                    title="Remove question"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                              <div className="grid sm:grid-cols-2 gap-2">
                                {q.options.map((opt, oIdx) => (
                                  <label
                                    key={oIdx}
                                    className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-xs ${
                                      q.correct_index === oIdx
                                        ? 'bg-emerald-500/10 border-emerald-500/40'
                                        : 'bg-slate-900 border-slate-800'
                                    }`}
                                  >
                                    <input
                                      type="radio"
                                      name={`exam-q-${qIdx}-correct`}
                                      checked={q.correct_index === oIdx}
                                      onChange={() =>
                                        setExamQuestions((prev) =>
                                          prev.map((item, i) => (i === qIdx ? { ...item, correct_index: oIdx } : item)),
                                        )
                                      }
                                      className="accent-emerald-500"
                                    />
                                    <input
                                      type="text"
                                      value={opt}
                                      onChange={(e) => {
                                        const val = e.target.value;
                                        setExamQuestions((prev) =>
                                          prev.map((item, i) => {
                                            if (i !== qIdx) return item;
                                            const nextOpts: [string, string, string, string] = [...item.options] as [string, string, string, string];
                                            nextOpts[oIdx] = val;
                                            return { ...item, options: nextOpts };
                                          }),
                                        );
                                      }}
                                      placeholder={`Option ${String.fromCharCode(65 + oIdx)}`}
                                      className="flex-1 bg-transparent text-white text-xs focus:outline-none"
                                    />
                                  </label>
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {examsError && (
                      <div role="alert" className="p-3 rounded-xl bg-red-500/15 border border-red-500/40 text-red-200 text-xs flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-start gap-2 min-w-0 flex-1">
                          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
                          <span>{examsError}</span>
                        </div>
                        {examsNeedsTopup && (
                          <a
                            href="/dashboard?section=payment&sub=Service%20%26%20Billing"
                            className="px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-[11px] font-bold shrink-0"
                          >
                            Top Up Wallet
                          </a>
                        )}
                      </div>
                    )}
                    {examsSuccess && (
                      <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 text-xs flex items-start gap-2">
                        <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
                        <span>{examsSuccess}</span>
                      </div>
                    )}

                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="submit"
                        disabled={savingExam}
                        className="px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-bold flex items-center gap-2 disabled:opacity-50 cursor-pointer"
                      >
                        {savingExam && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        <span>{editingExamId ? 'Update Exam' : 'Save Exam'}</span>
                      </button>
                    </div>
                  </form>

                  <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
                    <div className="flex items-center justify-between">
                      <h4 className="text-sm font-bold text-white">Saved Exams ({exams.length})</h4>
                      <button
                        type="button"
                        onClick={() => void loadExams(selectedCourse.course_id)}
                        disabled={loadingExams}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3 h-3 ${loadingExams ? 'animate-spin' : ''}`} />
                        <span>Refresh</span>
                      </button>
                    </div>

                    {loadingExams && exams.length === 0 ? (
                      <div className="py-6 text-center text-xs text-slate-400 flex items-center justify-center gap-2">
                        <Loader2 className="w-4 h-4 animate-spin text-violet-400" />
                        <span>Loading exams...</span>
                      </div>
                    ) : exams.length === 0 ? (
                      <div className="py-6 text-center rounded-xl border border-dashed border-slate-700 bg-slate-950/50 text-xs text-slate-400">
                        No exams created for this course yet.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {exams.map((group) => {
                          const eType = group.exam_type || (group.mode === 'offline' ? 'offline_cq' : 'online_mcq');
                          const typeBadge = eType === 'offline_omr' ? 'Offline OMR' : (eType === 'offline_cq' ? 'Offline CQ' : 'Online MCQ');
                          return (
                            <div
                              key={group.id}
                              className="p-4 rounded-2xl bg-slate-950/70 border border-slate-800 flex flex-col h-full gap-3"
                            >
                              <div className="min-w-0 space-y-1.5">
                                <div className="text-xs font-bold text-white flex flex-wrap items-center gap-2">
                                  <span className="truncate">{group.title}</span>
                                  <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase shrink-0 ${
                                    group.status === 'draft'
                                      ? 'bg-amber-500/15 border border-amber-500/35 text-amber-300'
                                      : 'bg-emerald-500/15 border border-emerald-500/35 text-emerald-300'
                                  }`}>
                                    {group.status === 'draft' ? 'Draft' : 'Published'}
                                  </span>
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400 tabular-nums">
                                  <span className="px-1.5 py-0.5 rounded bg-violet-500/15 border border-violet-500/30 text-violet-300 font-semibold">
                                    {typeBadge}
                                  </span>
                                  <span>{group.duration_mins} mins</span>
                                  {group.mode === 'offline' && (
                                    <span>· +{group.upload_grace_min ?? group.grace_mins ?? 10}m grace</span>
                                  )}
                                  {group.mode === 'offline' && group.pdf_key && (
                                    <span className="text-emerald-300">· Question PDF</span>
                                  )}
                                  {group.mode === 'offline' && group.ideal_answer_key && (
                                    <span className="text-sky-300">· Answer Key</span>
                                  )}
                                  {group.negative_rule_label && group.negative_rule_label !== 'None' && (
                                    <span className="text-rose-300">· Neg: {group.negative_rule_label}</span>
                                  )}
                                  {Number(group.pass_marks) > 0 && <span>· Pass: {group.pass_marks}</span>}
                                  {eType === 'online_mcq' && <span>· {group.questions?.length || 0} Q</span>}
                                  {group.subject_name && <span>· {group.subject_name}</span>}
                                  {group.chapter && <span>· {group.chapter}</span>}
                                </div>
                              </div>
                              <div className="flex items-center justify-end gap-1.5 mt-auto pt-2 border-t border-slate-800/80">
                                <button
                                  type="button"
                                  onClick={() => handleEditExam(group)}
                                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                                >
                                  <Pencil className="w-3 h-3" />
                                  <span>Edit</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={deletingExamId === group.id}
                                  onClick={() => void handleDeleteExam(group)}
                                  className="px-2.5 py-1.5 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-300 border border-red-500/25 text-[11px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                >
                                  {deletingExamId === group.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3 h-3" />}
                                  <span>Delete</span>
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* COURSE INFO TAB */}
              {courseTab === 'info' && (
                <form onSubmit={handleSaveCourseInfo} className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-bold text-white flex items-center gap-2">
                        <Info className="w-4 h-4 text-indigo-400" />
                        <span>Course Info</span>
                      </h4>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        Update title, description, cover thumbnail URL, and visibility for this course.
                      </p>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-300 mb-1">Course Title *</label>
                    <input
                      type="text"
                      required
                      value={infoTitle}
                      onChange={(e) => setInfoTitle(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-indigo-500"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-300 mb-1">Description</label>
                    <textarea
                      rows={4}
                      value={infoDescription}
                      onChange={(e) => setInfoDescription(e.target.value)}
                      placeholder="Short overview shown to students..."
                      className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-indigo-500"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-300 mb-1">Course Thumbnail URL (https://)</label>
                    <input
                      type="url"
                      value={infoThumbUrl}
                      onChange={(e) => setInfoThumbUrl(e.target.value)}
                      placeholder="https://.../course-cover.jpg"
                      className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-indigo-500"
                    />
                    {safeHttpsUrl(infoThumbUrl) && (
                      <img
                        src={safeHttpsUrl(infoThumbUrl)}
                        alt="Course thumbnail preview"
                        className="mt-2 h-24 w-40 rounded-lg object-cover border border-slate-700 bg-slate-950"
                      />
                    )}
                  </div>

                  {/* Verified Reviews Toggle */}
                  <div className="p-3.5 rounded-2xl bg-slate-950/70 border border-slate-800 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-xs font-bold text-white">Enable Verified Reviews &amp; Comments</p>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        Only logged-in students with a verified paid invoice for this course can post reviews.
                      </p>
                    </div>
                    <label className="inline-flex items-center gap-2 cursor-pointer shrink-0">
                      <input
                        type="checkbox"
                        checked={infoReviewsEnabled}
                        onChange={(e) => setInfoReviewsEnabled(e.target.checked)}
                        className="w-4 h-4 accent-emerald-500 rounded"
                      />
                      <span className={`text-xs font-semibold ${infoReviewsEnabled ? 'text-emerald-300' : 'text-slate-400'}`}>
                        {infoReviewsEnabled ? 'ON' : 'OFF'}
                      </span>
                    </label>
                  </div>

                  {/* Course SEO Title / Description & Live Preview */}
                  <div className="p-4 rounded-2xl bg-slate-950/70 border border-slate-800 space-y-3">
                    <div>
                      <h5 className="text-xs font-bold text-white">Search Engine Preview (Optional SEO)</h5>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        Leave blank to automatically fall back to your course title and description.
                      </p>
                    </div>
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-[11px] font-medium text-slate-300">SEO Title</label>
                        <span className={`text-[10px] ${infoSeoTitle.length > 60 ? 'text-amber-400' : 'text-slate-500'}`}>
                          {infoSeoTitle.length}/60
                        </span>
                      </div>
                      <input
                        type="text"
                        value={infoSeoTitle}
                        maxLength={70}
                        onChange={(e) => setInfoSeoTitle(e.target.value)}
                        placeholder={infoTitle || 'Course SEO title'}
                        className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-white text-xs focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-[11px] font-medium text-slate-300">SEO Description</label>
                        <span className={`text-[10px] ${infoSeoDescription.length > 160 ? 'text-amber-400' : 'text-slate-500'}`}>
                          {infoSeoDescription.length}/160
                        </span>
                      </div>
                      <textarea
                        rows={2}
                        value={infoSeoDescription}
                        maxLength={160}
                        onChange={(e) => setInfoSeoDescription(e.target.value)}
                        placeholder={infoDescription.slice(0, 160) || 'Short summary for search engines...'}
                        className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-white text-xs focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                    <div className="p-3 rounded-xl bg-white text-slate-900 border border-slate-200 font-sans">
                      <div className="text-[11px] text-slate-500 truncate font-mono">
                        https://{String(siteSettings?.subdomain || siteSettings?.domain || 'yoursite.socialagent.site').replace(/^https?:\/\//i, '').replace(/\/+$/, '')}/course/{selectedCourse.course_id}
                      </div>
                      <div className="text-sm font-medium text-[#1a0dab] truncate mt-0.5">
                        {infoSeoTitle.trim() || infoTitle.trim() || selectedCourse.course_id}
                      </div>
                      <p className="text-xs text-[#4d5156] line-clamp-2 mt-0.5 leading-relaxed">
                        {infoSeoDescription.trim() || infoDescription.trim().slice(0, 160) || 'Course overview shown in search results.'}
                      </p>
                    </div>
                  </div>

                  {/* Optional Course Access Deliverables */}
                  <div className="p-4 rounded-2xl bg-slate-950/70 border border-slate-800 space-y-4">
                    <div>
                      <h5 className="text-xs font-bold text-white flex items-center gap-1.5">
                        <Link2 className="w-3.5 h-3.5 text-cyan-400" />
                        <span>Course Access Deliverables (Optional)</span>
                      </h5>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        Shown inside enrolled students&apos; <span className="text-slate-200 font-medium">Access</span> page. Leave blank if not needed.
                      </p>
                    </div>

                    <div>
                      <label className="block text-[11px] font-medium text-slate-300 mb-1">Private Telegram Group / Channel ID</label>
                      <input
                        type="text"
                        value={infoTgGroupId}
                        onChange={(e) => setInfoTgGroupId(e.target.value)}
                        placeholder="-1001234567890"
                        className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-white font-mono text-xs focus:outline-none focus:border-cyan-500"
                      />
                      <p className="text-[10px] text-slate-500 mt-1">
                        Enrolled students receive a personal single-use invite link (member_limit: 1).
                      </p>
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-[11px] font-medium text-slate-300">Private PDF / Study Files</label>
                        <button
                          type="button"
                          onClick={() => setInfoStudyFiles((prev) => [...prev, { id: `file-${Date.now().toString(36)}`, label: '', key: '', url: '' }])}
                          className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                          <span>Add Study File</span>
                        </button>
                      </div>
                      {infoStudyFiles.map((row, idx) => (
                        <div key={row.id || idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                          <input
                            type="text"
                            value={row.label}
                            onChange={(e) => setInfoStudyFiles((prev) => prev.map((it, i) => (i === idx ? { ...it, label: e.target.value } : it)))}
                            placeholder="Label (e.g. Lecture Sheet 1)"
                            className="sm:col-span-4 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white text-xs"
                          />
                          <input
                            type="text"
                            value={row.url}
                            onChange={(e) => setInfoStudyFiles((prev) => prev.map((it, i) => (i === idx ? { ...it, url: e.target.value } : it)))}
                            placeholder="https://... (PDF link)"
                            className="sm:col-span-7 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white text-xs"
                          />
                          <button
                            type="button"
                            aria-label="Remove study file"
                            onClick={() => setInfoStudyFiles((prev) => prev.filter((_, i) => i !== idx))}
                            className="sm:col-span-1 h-8 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-300 border border-red-500/25 flex items-center justify-center cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-[11px] font-medium text-slate-300">Extra Resource Links (https:// only)</label>
                        <button
                          type="button"
                          onClick={() => setInfoResourceLinks((prev) => [...prev, { id: `res-${Date.now().toString(36)}`, label: '', url: '' }])}
                          className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Plus className="w-3 h-3" />
                          <span>Add Link</span>
                        </button>
                      </div>
                      {infoResourceLinks.map((row, idx) => (
                        <div key={row.id || idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                          <input
                            type="text"
                            value={row.label}
                            onChange={(e) => setInfoResourceLinks((prev) => prev.map((it, i) => (i === idx ? { ...it, label: e.target.value } : it)))}
                            placeholder="Label (e.g. Formula Sheet)"
                            className="sm:col-span-4 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white text-xs"
                          />
                          <input
                            type="url"
                            value={row.url}
                            onChange={(e) => setInfoResourceLinks((prev) => prev.map((it, i) => (i === idx ? { ...it, url: e.target.value } : it)))}
                            placeholder="https://..."
                            className="sm:col-span-7 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-white text-xs"
                          />
                          <button
                            type="button"
                            aria-label="Remove resource link"
                            onClick={() => setInfoResourceLinks((prev) => prev.filter((_, i) => i !== idx))}
                            className="sm:col-span-1 h-8 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-300 border border-red-500/25 flex items-center justify-center cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>

                  {infoError && (
                    <div role="alert" className="p-3 rounded-xl bg-red-500/15 border border-red-500/40 text-red-200 text-xs flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
                      <span>{infoError}</span>
                    </div>
                  )}
                  {infoSuccess && (
                    <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 text-xs flex items-start gap-2">
                      <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
                      <span>{infoSuccess}</span>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      disabled={archivingCourseId === selectedCourse.course_id}
                      onClick={() => void handleToggleArchiveCourse(selectedCourse)}
                      className={`px-3 py-2 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                        (selectedCourse.state === 'archived' || selectedCourse.status === 'archived')
                          ? 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/30 text-emerald-300'
                          : 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-500/30 text-amber-300'
                      }`}
                    >
                      <Archive className="w-3.5 h-3.5" />
                      <span>
                        {(selectedCourse.state === 'archived' || selectedCourse.status === 'archived')
                          ? 'Show Course (Restore Active)'
                          : 'Archive Course'}
                      </span>
                    </button>
                    <button
                      type="submit"
                      disabled={savingInfo}
                      className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-2 disabled:opacity-50 cursor-pointer"
                    >
                      {savingInfo && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>Save Course Info</span>
                    </button>
                  </div>
                </form>
              )}

              {courseTab === 'chat' && (
                <CourseGroupChatPanel
                  siteRef={siteRef}
                  courseId={selectedCourse.course_id}
                  courseTitle={selectedCourse.title || selectedCourse.course_id}
                />
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default EdTechCoursesPanel;
