import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FileText,
  Film,
  GraduationCap,
  HardDrive,
  Image as ImageIcon,
  Link2,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  UploadCloud,
  Video,
  X,
} from 'lucide-react';
import { SiteSettings } from '../types';
import {
  NcSiteRef,
  ncDeleteCourse,
  ncFetchCourseMediaUrl,
  ncImportCourseContent,
  ncIsSiteConfigured,
  ncListCourses,
  ncSaveCourse,
  ncStreamDirectUpload,
  ncUploadEdtechMedia,
  ncUploadToDirectUrl,
} from '../lib/nocodeAdmin';
import { showConfirm } from '../../components/my-site/siteBridge';

const VIDEO_MAX_BYTES = 100 * 1024 * 1024; // 100 MB
const THUMB_MAX_BYTES = 3 * 1024 * 1024; // 3 MB
const NOTES_MAX_BYTES = 25 * 1024 * 1024; // 25 MB
const ALLOWED_VIDEO_MIME = new Set(['video/mp4', 'video/webm']);
const ALLOWED_THUMB_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_NOTES_EXT = new Set(['pdf', 'txt', 'md', 'doc', 'docx']);

interface EdTechLesson {
  id: string;
  title: string;
  serial: number;
  type: 'video' | 'live';
  duration_mins: number;
  video_uid?: string;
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

interface EdTechCourse {
  course_id: string;
  title: string;
  state?: 'active' | 'hidden' | 'archived' | string;
  status?: 'active' | 'hidden' | 'archived' | string;
  class_name?: string;
  subject?: string;
  subjects?: EdTechSubject[];
  thumb_url?: string;
  video_uid?: string;
  video_url?: string;
  updated_at?: string;
  created_at?: string;
}

interface EdTechCoursesPanelProps {
  siteSettings?: SiteSettings | null;
  onNotice?: (message: string) => void;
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
  if (code === 'quota_exhausted' || status === 402) {
    return message || 'Your Adaptive Streaming watch-minute quota is exhausted. Top up your plan in Service Billing or switch to Low-Cost Direct Video.';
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
}) => {
  const siteRef = useMemo<NcSiteRef>(
    () => ({
      brand_unique_code: siteSettings?.brand_unique_code || null,
      subdomain: siteSettings?.subdomain || null,
      domain: (siteSettings as any)?.custom_domain || siteSettings?.domain || null,
      site_type: siteSettings?.site_type || null,
    }),
    [siteSettings],
  );
  const siteConfigured = ncIsSiteConfigured(siteRef);
  const liveBaseUrl = useMemo(() => resolveLiveBaseUrl(siteSettings), [siteSettings]);

  const [courses, setCourses] = useState<EdTechCourse[]>([]);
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

  // Upload / Lesson editor state
  const [uploadMode, setUploadMode] = useState<'private' | 'streaming'>('private');
  const [editingLesson, setEditingLesson] = useState<{ subjectId: string; lessonId: string } | null>(null);
  const [subjectName, setSubjectName] = useState('Main Lessons');
  const [lessonTitle, setLessonTitle] = useState('');
  const [lessonId, setLessonId] = useState('');
  const [lessonIdTouched, setLessonIdTouched] = useState(false);
  const [durationMins, setDurationMins] = useState('');
  const [maxDurationMins, setMaxDurationMins] = useState('60');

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

  useEffect(() => {
    if (!thumbFile) {
      setThumbLocalPreview('');
      return;
    }
    const url = URL.createObjectURL(thumbFile);
    setThumbLocalPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [thumbFile]);

  const loadCourses = useCallback(async (keepSelectedId?: string) => {
    if (!siteConfigured) return;
    setLoadingCourses(true);
    setPanelError(null);
    try {
      const res = await ncListCourses(siteRef);
      if (!res.ok) {
        setPanelError(mapUploadError(res.status, res.data?.message));
        return;
      }
      const list = Array.isArray(res.data?.courses) ? (res.data.courses as EdTechCourse[]) : [];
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
  }, [loadCourses]);

  const selectedCourse = useMemo(
    () => courses.find((c) => c.course_id === selectedCourseId) || null,
    [courses, selectedCourseId],
  );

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
    resetLessonForm();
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
    const id = slugifyId(newCourseId || newCourseTitle);
    if (!id) {
      setPanelError('Please enter a valid Course ID (letters, numbers, hyphens).');
      return;
    }
    const title = newCourseTitle.trim() || id;
    setCreatingCourse(true);
    try {
      const res = await ncSaveCourse(siteRef, id, {
        title,
        class_name: newCourseClass.trim(),
        state: 'active',
      });
      if (!res.ok) {
        setPanelError(mapUploadError(res.status, res.data?.message));
        return;
      }
      const created = res.data?.course as EdTechCourse;
      setCourses((prev) => {
        const filtered = prev.filter((c) => c.course_id !== created.course_id);
        return [created, ...filtered];
      });
      setSelectedCourseId(created.course_id);
      setSubjectName(created.subjects?.[0]?.name || 'Main Lessons');
      setNewCourseId('');
      setNewCourseTitle('');
      setNewCourseClass('');
      setShowNewCourse(false);
      resetLessonForm();
      const msg = `Course "${title}" created independently! Pick course_id "${created.course_id}" from the Linked Course dropdown in any post.`;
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
      if (!ALLOWED_VIDEO_MIME.has(String(file.type || '').toLowerCase())) {
        setFormError('Only MP4 and WebM videos are supported for Social Agent Private Cloud Storage.');
        if (videoInputRef.current) videoInputRef.current.value = '';
        setVideoFile(null);
        return;
      }
      if (file.size <= 0 || file.size > VIDEO_MAX_BYTES) {
        setFormError(`Video must be 100 MB or smaller (selected file is ${formatBytes(file.size)}). Use Adaptive Streaming for larger videos.`);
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
      video_r2_key:
        lessonPatch.video_r2_key !== undefined
          ? lessonPatch.video_r2_key
          : (existingLesson?.video_r2_key || existingInDest?.video_r2_key || ''),
      video_url: existingLesson?.video_url || existingInDest?.video_url || '',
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

    if (!editingLesson && uploadMode === 'private' && !videoFile && !thumbFile && !notesFile) {
      setFormError('Please select a video (MP4/WebM), thumbnail, or private PDF/notes file to upload.');
      return;
    }
    if (!editingLesson && uploadMode === 'streaming' && !videoFile && !notesFile) {
      setFormError('Please select a video file (or private PDF/notes) to upload.');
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

      if (uploadMode === 'private' && (videoFile || thumbFile || notesFile)) {
        setUploadStage('Uploading to Social Agent Private Cloud Storage...');
        const uploadRes = await ncUploadEdtechMedia(
          siteRef,
          {
            course_id: selectedCourse.course_id,
            lesson_id: resolvedLessonId,
            video: videoFile,
            thumbnail: thumbFile,
            notes: notesFile,
          },
          (pct) => setUploadProgress(pct),
        );
        if (!uploadRes.ok) {
          setFormError(mapUploadError(uploadRes.status, uploadRes.data?.message));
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
      } else if (uploadMode === 'streaming') {
        if (videoFile) {
          setUploadStage('Preparing Adaptive Streaming upload...');
          const maxSeconds = Math.min(Math.max((Number(maxDurationMins) || 60) * 60, 60), 86400);
          const initRes = await ncStreamDirectUpload(siteRef, {
            course_id: selectedCourse.course_id,
            name: title,
            max_duration_seconds: maxSeconds,
          });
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
          if (!notesRes.ok) {
            setFormError(mapUploadError(notesRes.status, notesRes.data?.message));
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
                placeholder="HSC Physics Batch 2026"
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white text-xs focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-300 mb-1">Course ID (URL slug)</label>
              <input
                type="text"
                value={newCourseId}
                onChange={(e) => setNewCourseId(e.target.value)}
                placeholder={slugifyId(newCourseTitle) || 'physics-101'}
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-700 text-white font-mono text-xs focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-300 mb-1">Class / Batch (optional)</label>
              <input
                type="text"
                value={newCourseClass}
                onChange={(e) => setNewCourseClass(e.target.value)}
                placeholder="HSC / Class 12"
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
                      <div className="flex items-center gap-2">
                        <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-medium">
                          {lessonCount} {lessonCount === 1 ? 'lesson' : 'lessons'}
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
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-bold text-white truncate">
                      {selectedCourse.title || selectedCourse.course_id}
                    </h3>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                      {totalLessonsCount} {totalLessonsCount === 1 ? 'lesson' : 'lessons'}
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
                </div>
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
                        Social Agent Private Cloud Storage · MP4/WebM ≤100 MB + Thumbnail ≤3 MB · Zero student limit
                      </p>
                    </button>

                    <button
                      type="button"
                      role="tab"
                      aria-selected={uploadMode === 'streaming'}
                      onClick={() => {
                        setUploadMode('streaming');
                        setFormError(null);
                        setFormWarning(null);
                      }}
                      className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                        uploadMode === 'streaming'
                          ? 'bg-cyan-600/15 border-cyan-500/60 text-white'
                          : 'bg-slate-950/60 border-slate-800 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center gap-2 text-xs font-bold">
                        <Video className={`w-4 h-4 ${uploadMode === 'streaming' ? 'text-cyan-400' : 'text-slate-400'}`} />
                        <span>Option B — Adaptive Streaming</span>
                      </div>
                      <p className="text-[11px] text-slate-400 mt-1">
                        Watch-minute based adaptive bitrate streaming for smooth playback on any network
                      </p>
                    </button>
                  </div>
                </div>

                {/* File Pickers */}
                <div className={`grid gap-3 ${uploadMode === 'private' ? 'sm:grid-cols-2' : 'grid-cols-1'}`}>
                  <div className="p-3.5 rounded-xl bg-slate-950 border border-dashed border-slate-700 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                        <Film className="w-3.5 h-3.5 text-emerald-400" />
                        <span>{uploadMode === 'private' ? 'Video File (MP4 / WebM, max 100 MB)' : 'Video File (Adaptive Streaming)'}</span>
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
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-bold text-white flex items-center gap-2">
                    <Film className="w-4 h-4 text-slate-400" />
                    <span>Uploaded Lessons &amp; Videos ({totalLessonsCount})</span>
                  </h4>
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
                                      {!hasPrivateVideo && !hasStreamVideo && !lesson.notes_key && (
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
        </div>
      </div>
    </div>
  );
};

export default EdTechCoursesPanel;
