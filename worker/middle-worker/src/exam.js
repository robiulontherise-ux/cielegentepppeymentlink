// EdTech exam engine (pure module, no Cloudflare imports) — unit testable.
//
// Covers the full requirement:
//   - Course -> Subject / Chapter / Class exam groups (stored in BRAND_KV via
//     CourseExamObject, so a teacher edit is visible to every enrolled student at once).
//   - Online MCQ (Google-Form style) with instant 100% server-side grading (no AI).
//   - Offline PDF + OMR / written upload with a SERVER timer (started_at / deadline_at /
//     grace_deadline_at locked in ExamSessionObject — a refresh cannot reset it).
//   - Official first attempt counts for ranking; retakes/practice never do.
//   - Vision AI evaluation queue (`edtech-exam-eval-queue`) with primary
//     @cf/meta/llama-4-scout-17b-16e-instruct and fallback
//     @cf/meta/llama-3.2-11b-vision-instruct (no AI Gateway).
//   - Ranking (Topper / Leaderboard) + subject-wise & exam-wise analytics.
//   - Teacher / admin Manual Override / Recheck.

export const EXAM_MODES = Object.freeze(['mcq', 'offline']);
export const EXAM_STATUSES = Object.freeze(['draft', 'published']);
export const EXAM_EVAL_QUEUE = 'edtech-exam-eval-queue';
export const EXAM_EVAL_QUEUES = Object.freeze(Array.from({ length: 8 }, (_, index) => `exam-eval-${index}`));
// Shared failure sink: a failed Vision evaluation AND a failed billing / order notification
// job are all kept in `notify-dlq` (the legacy `edtech-exam-eval-dlq` queue is left in place,
// never deleted, so nothing that was already published there is lost).
export const EXAM_EVAL_DLQ = 'notify-dlq';
export const EXAM_EVAL_MAX_CONCURRENCY = 8;
export const EXAM_EVAL_MAX_RETRIES = 3;
export const EXAM_FILES_BUCKET = 'socialagent-exam-files';

export function examShardIndex(job = {}) {
  const value = `${String(job.brand || job.brand_code || '')}:${String(job.chat_id || job.student_id || job.exam_id || '')}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % EXAM_EVAL_QUEUES.length;
}

export function examQueueFor(env = {}, job = {}) {
  const queues = EXAM_EVAL_QUEUES.map((_, index) => env?.[`EXAM_EVAL_${index}`]).filter(Boolean);
  const available = queues.length ? queues : (env?.EXAM_EVAL_QUEUE ? [env.EXAM_EVAL_QUEUE] : []);
  return available.length ? available[examShardIndex(job) % available.length] : null;
}

export const VISION_PRIMARY_MODEL = '@cf/meta/llama-4-scout-17b-16e-instruct';
export const VISION_FALLBACK_MODEL = '@cf/meta/llama-3.2-11b-vision-instruct';

// 30 / 15 / 1 minute warning modals for the offline exam timer.
export const EXAM_WARNING_MINUTES = Object.freeze([30, 15, 1]);
export const DEFAULT_OFFLINE_DURATION_MINS = 60;
export const DEFAULT_UPLOAD_GRACE_MIN = 10;

function text(value, max = 200) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function int(value, fallback = 0, max = 1000000) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.min(Math.floor(parsed), max);
}

function num(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function normalizeId(value, fallback = '') {
  const id = text(value, 64).toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '');
  return id && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) ? id : fallback;
}

export function normalizeExamMode(value) {
  const mode = String(value || '').trim().toLowerCase();
  return EXAM_MODES.includes(mode) ? mode : 'mcq';
}

export function normalizeExamStatus(value, fallback = 'published') {
  const status = String(value || '').trim().toLowerCase();
  return EXAM_STATUSES.includes(status) ? status : fallback;
}

export function isMcqExam(exam) {
  return normalizeExamMode(exam?.mode) === 'mcq';
}

export function isOfflineExam(exam) {
  return normalizeExamMode(exam?.mode) === 'offline';
}

// One MCQ question: text, exactly 4 options, one correct index, marks + negative marks.
export function normalizeMcqQuestion(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const options = Array.isArray(raw.options) ? raw.options.slice(0, 4).map((o) => text(o, 400)) : [];
  while (options.length < 4) options.push('');
  const correctIndex = Math.min(Math.max(int(raw.correct_index ?? raw.correct ?? raw.answer_index, -1, 3), -1), 3);
  const question = {
    id: normalizeId(raw.id || raw.question_id, `q-${index + 1}`),
    text: text(raw.text || raw.question, 2000) || `Question ${index + 1}`,
    options,
    correct_index: correctIndex,
    marks: num(raw.marks, 1) || 1,
    negative: Math.abs(num(raw.negative ?? raw.negative_marks, 0)),
    explanation: text(raw.explanation, 1000),
  };
  return question;
}

// One exam group (subject-wise / chapter-wise). `mode` decides MCQ vs offline.
export function normalizeExamGroup(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const mode = normalizeExamMode(raw.mode);
  const questions = (Array.isArray(raw.questions) ? raw.questions : [])
    .map((question, questionIndex) => normalizeMcqQuestion(question, questionIndex))
    .filter(Boolean);
  const durationMins = int(raw.duration_mins, DEFAULT_OFFLINE_DURATION_MINS, 1440) || DEFAULT_OFFLINE_DURATION_MINS;
  const passMarksRaw = num(raw.pass_marks, 0);
  const passMarks = passMarksRaw > 0 ? Math.min(Math.round(passMarksRaw * 100) / 100, 10000) : 0;
  return {
    id: normalizeId(raw.id || raw.exam_id, `exam-${index + 1}`),
    title: text(raw.title || raw.name, 160) || `Exam ${index + 1}`,
    subject_id: normalizeId(raw.subject_id, ''),
    subject_name: text(raw.subject_name || raw.subject, 120),
    chapter: text(raw.chapter, 120),
    class_name: text(raw.class_name, 120),
    mode,
    status: normalizeExamStatus(raw.status, 'published'),
    pass_marks: passMarks,
    live_window_start: text(raw.live_window_start, 40),
    live_window_end: text(raw.live_window_end, 40),
    duration_mins: durationMins,
    grace_mins: int(raw.grace_mins, 0, 240),
    upload_grace_min: int(raw.upload_grace_min, DEFAULT_UPLOAD_GRACE_MIN, 240),
    negative_mark: Math.abs(num(raw.negative_mark, 0)),
    questions: mode === 'mcq' ? questions : [],
    // Offline (PDF + OMR / written) private R2 keys/urls.
    pdf_url: text(raw.pdf_url, 500),
    pdf_key: text(raw.pdf_key, 300),
    ideal_answer_key: text(raw.ideal_answer_key || raw.answer_sheet_key, 300),
    rubric: text(raw.rubric || raw.marking_rubric, 4000),
    warnings: [...EXAM_WARNING_MINUTES],
    updated_at: text(raw.updated_at, 40),
  };
}

export function normalizeCourseExams(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const groups = (Array.isArray(source.groups) ? source.groups : [])
    .slice(0, 200)
    .map((group, index) => normalizeExamGroup(group, index))
    .filter(Boolean);
  return {
    course_id: normalizeId(source.course_id, ''),
    groups,
    updated_at: text(source.updated_at, 40),
  };
}

// Finds one exam group inside a course document.
export function findExamGroup(courseExams, examId) {
  const id = normalizeId(examId, '');
  const doc = normalizeCourseExams(courseExams);
  return doc.groups.find((group) => group.id === id) || null;
}

// ---------- Online MCQ: instant 100% server-side grading (no AI) ----------

// `answers` is an array of selected option indexes (null/undefined = unanswered), one per
// question in order. Negative marking only applies to a WRONG answer, never to a blank.
export function gradeMcq(questions, answers = [], { negativeMark = 0, passMarks = 0 } = {}) {
  const list = Array.isArray(questions) ? questions : [];
  const picked = Array.isArray(answers) ? answers : [];
  let total = 0;
  let max = 0;
  let correct = 0;
  let wrong = 0;
  let unanswered = 0;
  const perQuestion = [];
  list.forEach((question, index) => {
    const marks = num(question?.marks, 1) || 1;
    const negative = Math.abs(num(question?.negative ?? negativeMark, 0));
    max += marks;
    const raw = picked[index];
    const selected = raw === null || raw === undefined || raw === '' ? null : int(raw, -1, 3);
    const correctIndex = int(question?.correct_index, -1, 3);
    if (selected === null || selected < 0) {
      unanswered += 1;
      perQuestion.push({ question_id: question?.id || `q-${index + 1}`, selected: null, correct: false, marks_awarded: 0, correct_index: correctIndex });
      return;
    }
    if (selected === correctIndex) {
      correct += 1;
      total += marks;
      perQuestion.push({ question_id: question?.id || `q-${index + 1}`, selected, correct: true, marks_awarded: marks, correct_index: correctIndex });
    } else {
      wrong += 1;
      total -= negative;
      perQuestion.push({ question_id: question?.id || `q-${index + 1}`, selected, correct: false, marks_awarded: -negative, correct_index: correctIndex });
    }
  });
  total = Math.round(total * 100) / 100;
  const pm = Math.max(0, num(passMarks, 0));
  return {
    total_marks: total,
    max_marks: max,
    correct,
    wrong,
    unanswered,
    total_questions: list.length,
    percent: max > 0 ? Math.round((Math.max(total, 0) / max) * 100) : 0,
    ...(pm > 0 ? { pass_marks: pm, passed: total >= pm } : {}),
    per_question: perQuestion,
  };
}

export function evaluatePassStatus(attempt, exam) {
  if (!attempt || typeof attempt !== 'object') return 'not_attempted';
  const st = String(attempt.status || '').trim().toLowerCase();
  if (st === 'queued' || st === 'pending' || st === 'processing' || st === 'evaluating' || st === 'grading' || st === 'in_progress') {
    return 'pending';
  }
  const passMarks = Math.max(0, num(exam?.pass_marks, 0));
  if (passMarks > 0) {
    return num(attempt.total_marks, 0) >= passMarks ? 'pass' : 'fail';
  }
  return 'completed';
}

// ---------- Server-side anti-cheat session timer ----------

// Locks `started_at`, `deadline_at` and `grace_deadline_at` ONCE. A refresh / logout /
// device change reuses the stored values; nothing is ever recomputed from localStorage.
export function buildSessionLock({
  now = Date.now(),
  durationMins = DEFAULT_OFFLINE_DURATION_MINS,
  graceMins = 0,
  uploadGraceMin = DEFAULT_UPLOAD_GRACE_MIN,
  liveWindowEnd = '',
} = {}) {
  const startedAt = now;
  let deadlineAt = startedAt + (int(durationMins, DEFAULT_OFFLINE_DURATION_MINS, 1440) || DEFAULT_OFFLINE_DURATION_MINS) * 60 * 1000;
  const windowEnd = Date.parse(String(liveWindowEnd || ''));
  if (Number.isFinite(windowEnd) && windowEnd > 0 && windowEnd < deadlineAt) deadlineAt = windowEnd;
  const graceDeadlineAt = deadlineAt + Math.max(int(graceMins, 0, 240) + int(uploadGraceMin, DEFAULT_UPLOAD_GRACE_MIN, 240), 0) * 60 * 1000;
  return {
    started_at: startedAt,
    deadline_at: deadlineAt,
    grace_deadline_at: graceDeadlineAt,
    locked: true,
    locked_at: new Date(now).toISOString(),
  };
}

// Returns the current phase and the seconds left, computed from the LOCKED timestamps.
export function sessionTimeState(session, now = Date.now()) {
  const startedAt = Number(session?.started_at) || 0;
  const deadlineAt = Number(session?.deadline_at) || 0;
  const graceDeadlineAt = Number(session?.grace_deadline_at) || deadlineAt;
  if (!startedAt || !deadlineAt) {
    return { phase: 'not_started', seconds_left: 0, warning: 0, started_at: 0, deadline_at: 0, grace_deadline_at: 0 };
  }
  if (now >= graceDeadlineAt) {
    return {
      phase: 'expired',
      seconds_left: 0,
      warning: 0,
      started_at: startedAt,
      deadline_at: deadlineAt,
      grace_deadline_at: graceDeadlineAt,
    };
  }
  if (now >= deadlineAt) {
    return {
      phase: 'grace',
      seconds_left: Math.max(Math.floor((graceDeadlineAt - now) / 1000), 0),
      warning: 1,
      started_at: startedAt,
      deadline_at: deadlineAt,
      grace_deadline_at: graceDeadlineAt,
    };
  }
  const secondsLeft = Math.max(Math.floor((deadlineAt - now) / 1000), 0);
  const minutesLeft = secondsLeft / 60;
  // The 30 / 15 / 1 minute warning that is currently crossing (0 when none).
  const warning = EXAM_WARNING_MINUTES.find((m) => minutesLeft <= m && minutesLeft > m - 1) || 0;
  return {
    phase: 'live',
    seconds_left: secondsLeft,
    warning,
    started_at: startedAt,
    deadline_at: deadlineAt,
    grace_deadline_at: graceDeadlineAt,
  };
}

// Server-side guard for private offline exam question PDFs in EXAM_FILES R2.
// Strictly blocks access once now >= deadline_at (grace / expired) or before Start Exam.
export function canAccessOfflineExamPdf(session, now = Date.now()) {
  const state = sessionTimeState(session, now);
  if (state.phase === 'not_started') {
    return {
      allowed: false,
      status: 403,
      code: 'exam_not_started',
      message: 'Click Start Exam first to unlock the question PDF and start your timer.',
      time_state: state,
    };
  }
  if (state.phase === 'grace' || state.phase === 'expired') {
    return {
      allowed: false,
      status: 403,
      code: 'exam_time_up',
      message: state.phase === 'grace'
        ? 'Exam time is over. The question PDF is now hidden — upload your answer sheet before extra upload time ends.'
        : 'Exam and extra upload time have ended. The question PDF is closed.',
      time_state: state,
    };
  }
  return { allowed: true, status: 200, code: 'ok', message: '', time_state: state };
}

// Official first attempt counts for ranking; every later attempt is a practice/retake.
export function attemptIsOfficial(attemptNumber, { hasOfficial = false } = {}) {
  return Number(attemptNumber) === 1 && hasOfficial === false;
}

export function attemptMode(attemptNumber, { hasOfficial = false } = {}) {
  return attemptIsOfficial(attemptNumber, { hasOfficial }) ? 'official' : 'practice';
}

// A submitted attempt only counts for the leaderboard when it is the official one.
export function countsForRanking(attempt) {
  return attempt?.official === true && String(attempt?.status || '') === 'submitted';
}


// ---------- Ranking + analytics (official first attempt only) ----------

function percentOf(attempt) {
  const total = num(attempt?.total_marks, 0);
  const max = num(attempt?.max_marks, 0);
  if (max <= 0) return 0;
  return Math.round((Math.max(total, 0) / max) * 100);
}

// Topper / Leaderboard. Only the official submitted attempt of each student is counted;
// a retake/practice never changes the rank. Ties break by higher raw total then earlier.
export function buildRanking(attempts = [], { limit = 100 } = {}) {
  const list = Array.isArray(attempts) ? attempts : [];
  const bestByStudent = new Map();
  for (const attempt of list) {
    if (!countsForRanking(attempt)) continue;
    const student = String(attempt.student_id || attempt.student_email || '').trim();
    if (!student) continue;
    const existing = bestByStudent.get(student);
    if (!existing || percentOf(attempt) > percentOf(existing)) bestByStudent.set(student, attempt);
  }
  const ranked = [...bestByStudent.values()]
    .map((attempt) => ({
      student_id: String(attempt.student_id || ''),
      student_name: text(attempt.student_name || attempt.student_email, 120),
      total_marks: num(attempt.total_marks, 0),
      max_marks: num(attempt.max_marks, 0),
      percent: percentOf(attempt),
      submitted_at: text(attempt.submitted_at, 40),
    }))
    .sort((a, b) => (b.percent - a.percent) || (b.total_marks - a.total_marks) || a.submitted_at.localeCompare(b.submitted_at))
    .slice(0, Math.max(int(limit, 100, 1000), 1))
    .map((entry, index) => ({ rank: index + 1, ...entry }));
  return { topper: ranked[0] || null, leaderboard: ranked, total: ranked.length };
}

function summarize(attempts) {
  const percents = attempts.map(percentOf);
  const count = attempts.length;
  const avg = count ? Math.round(percents.reduce((sum, value) => sum + value, 0) / count) : 0;
  const top = count ? Math.max(...percents) : 0;
  return { attempts: count, avg_percent: avg, top_percent: top };
}

// Subject-wise and exam-wise analytics from the official attempts only.
export function buildAnalytics(attempts = []) {
  const list = (Array.isArray(attempts) ? attempts : []).filter(countsForRanking);
  const byExam = new Map();
  const bySubject = new Map();
  for (const attempt of list) {
    const examId = String(attempt.exam_id || '').trim();
    const subjectId = String(attempt.subject_id || '').trim();
    if (examId) {
      if (!byExam.has(examId)) byExam.set(examId, []);
      byExam.get(examId).push(attempt);
    }
    if (subjectId) {
      if (!bySubject.has(subjectId)) bySubject.set(subjectId, []);
      bySubject.get(subjectId).push(attempt);
    }
  }
  const toRows = (map) => [...map.entries()].map(([id, rows]) => ({ id, ...summarize(rows) })).sort((a, b) => b.avg_percent - a.avg_percent);
  return { exam_wise: toRows(byExam), subject_wise: toRows(bySubject), total_attempts: list.length };
}


// ---------- Vision AI evaluation (offline OMR / written) ----------

export function visionEvalPrompt({ examTitle = '', maxMarks = 0, rubric = '', questionPdfUrl = '' } = {}) {
  return [
    'You are a strict exam grader for a Bangladesh online course.',
    `Exam: ${text(examTitle, 160) || 'Exam'}.`,
    `Total marks: ${num(maxMarks, 0) || 'unknown'}.`,
    questionPdfUrl ? `Question paper: ${text(questionPdfUrl, 400)}` : '',
    rubric ? `Marking rubric / ideal answer: ${text(rubric, 4000)}` : '',
    'Grade ONLY the attached student answer sheet image(s).',
    'Respond with STRICT JSON only: {"total_marks": number, "per_question": [{"question":"...","marks": number, "feedback":"..."}], "explanation":"..."}.',
    'Do not invent questions that are not visible. Never exceed the total marks.',
  ].filter(Boolean).join('\n');
}

// Workers AI run() input for a vision model (no AI Gateway).
export function buildVisionEvalInput({ imageBase64List = [], prompt = '' } = {}) {
  return {
    prompt: text(prompt, 6000),
    image: Array.isArray(imageBase64List) ? imageBase64List.filter(Boolean).slice(0, 10) : [],
    max_tokens: 1024,
  };
}

function clampScore(value, maxMarks) {
  const score = num(value, 0);
  const cap = num(maxMarks, 0);
  if (cap > 0) return Math.round(Math.min(Math.max(score, 0), cap) * 100) / 100;
  return Math.round(Math.max(score, 0) * 100) / 100;
}

// Parses the model's JSON (tolerates a ```json fence or a leading sentence).
export function parseVisionEvaluation(result, { maxMarks = 0 } = {}) {
  const raw = typeof result === 'string'
    ? result
    : String(result?.response ?? result?.result?.response ?? result?.text ?? '');
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return { ok: false, error: 'vision_json_missing', raw: raw.slice(0, 2000) };
  let parsed;
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    return { ok: false, error: 'vision_json_invalid', raw: raw.slice(0, 2000) };
  }
  const perQuestion = Array.isArray(parsed.per_question)
    ? parsed.per_question.map((row, index) => ({
      question: text(row?.question, 400) || `Q${index + 1}`,
      marks: clampScore(row?.marks, maxMarks),
      feedback: text(row?.feedback, 1000),
    }))
    : [];
  const total = parsed.total_marks !== undefined
    ? clampScore(parsed.total_marks, maxMarks)
    : clampScore(perQuestion.reduce((sum, row) => sum + row.marks, 0), maxMarks);
  return {
    ok: true,
    total_marks: total,
    max_marks: num(maxMarks, 0),
    per_question: perQuestion,
    explanation: text(parsed.explanation, 4000),
    raw: raw.slice(0, 2000),
  };
}

export function buildExamEvalJob({
  brand = '', courseId = '', examId = '', studentId = '', submissionId = '',
  imageKeys = [], maxMarks = 0, rubric = '', examTitle = '', questionPdfUrl = '', attempt = 1,
} = {}) {
  return {
    type: 'exam_eval',
    brand: text(brand, 80),
    course_id: normalizeId(courseId, ''),
    exam_id: normalizeId(examId, ''),
    student_id: text(studentId, 120),
    submission_id: text(submissionId, 120),
    image_keys: Array.isArray(imageKeys) ? imageKeys.map((key) => text(key, 400)).filter(Boolean).slice(0, 10) : [],
    max_marks: num(maxMarks, 0),
    rubric: text(rubric, 4000),
    exam_title: text(examTitle, 160),
    question_pdf_url: text(questionPdfUrl, 500),
    attempt: int(attempt, 1, 100),
    queued_at: new Date().toISOString(),
  };
}

// Teacher / admin Manual Override / Recheck (corrects a mis-read handwritten answer).
export function applyManualOverride(attempt, {
  totalMarks, maxMarks, perQuestion, feedback = '', by = '', now = Date.now(),
} = {}) {
  const base = attempt && typeof attempt === 'object' ? attempt : {};
  const cap = num(maxMarks, num(base.max_marks, 0));
  const total = clampScore(totalMarks, cap);
  return {
    ...base,
    total_marks: total,
    max_marks: cap,
    per_question: Array.isArray(perQuestion)
      ? perQuestion.map((row, index) => ({
        question: text(row?.question, 400) || `Q${index + 1}`,
        marks: clampScore(row?.marks, cap),
        feedback: text(row?.feedback, 1000),
      }))
      : (Array.isArray(base.per_question) ? base.per_question : []),
    evaluation: {
      ...(base.evaluation || {}),
      source: 'manual_override',
      feedback: text(feedback, 4000),
      overridden_by: text(by, 200),
      overridden_at: new Date(now).toISOString(),
    },
    status: 'rechecked',
    rechecked: true,
    rechecked_at: new Date(now).toISOString(),
  };
}

// ---------- Student AI Exam "Report" (Prompt 6) ----------
//
// A student who disagrees with an AI mark files a report scoped by
// {brand_code, course_id, subject_id, exam_id, student_id, ai_mark}. The report
// lives in BRAND_KV (`exam_report:{brand}:{course}:{subject}:{exam}:{id}` plus a
// per course+subject index) and is routed ONLY to teachers assigned to that
// exact course + subject (teacher:scope index written by accessmaintainworker).
// The assigned teacher reviews the khata, adds feedback and may override the
// mark; the student then sees the updated status + final mark.

export const EXAM_REPORT_STATUSES = Object.freeze(['pending', 'reviewed', 'resolved']);

function reportPart(value, max = 120) {
  return text(value, max).replace(/\s+/g, '_');
}

export function examReportKey(brandCode, courseId, subjectId, examId, reportId) {
  return `exam_report:${reportPart(brandCode, 80)}:${reportPart(courseId)}:${reportPart(subjectId) || '*'}:${reportPart(examId)}:${reportPart(reportId)}`;
}

export function examReportIndexKey(brandCode, courseId, subjectId) {
  return `exam_reports:${reportPart(brandCode, 80)}:${reportPart(courseId)}:${reportPart(subjectId) || '*'}`;
}

export function teacherScopeKey(brandCode, courseId, subject) {
  return `teacher:scope:${reportPart(brandCode, 80)}:${reportPart(courseId) || '*'}:${reportPart(subject) || '*'}`;
}

export function normalizeExamReport(raw, { studentId = '', now = Date.now() } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const brandCode = text(raw.brand_code || raw.brandCode || raw.brand, 80);
  const courseId = normalizeId(raw.course_id || raw.courseId, '');
  const examId = normalizeId(raw.exam_id || raw.examId, '');
  if (!brandCode || !courseId || !examId) return null;
  const reason = text(raw.reason, 1000);
  if (!reason) return null;
  const aiMark = raw.ai_mark === undefined || raw.ai_mark === null || raw.ai_mark === ''
    ? null
    : num(raw.ai_mark, NaN);
  const reviewedMark = raw.reviewed_mark === undefined || raw.reviewed_mark === null || raw.reviewed_mark === ''
    ? null
    : num(raw.reviewed_mark, NaN);
  const status = EXAM_REPORT_STATUSES.includes(raw.status) ? raw.status : 'pending';
  return {
    report_id: text(raw.report_id, 120) || `rpt_${new Date(now).toString(36)}`,
    brand_code: brandCode,
    course_id: courseId,
    subject_id: normalizeId(raw.subject_id || raw.subjectId || raw.subject, ''),
    exam_id: examId,
    student_id: text(raw.student_id || raw.studentId || studentId, 200),
    ai_mark: Number.isFinite(aiMark) ? aiMark : null,
    reason,
    status,
    teacher_feedback: text(raw.teacher_feedback || raw.feedback, 1000),
    reviewed_mark: Number.isFinite(reviewedMark) ? reviewedMark : null,
    reviewed_by: text(raw.reviewed_by, 200),
    reviewed_at: text(raw.reviewed_at, 40),
    created_at: text(raw.created_at, 40) || new Date(now).toISOString(),
    updated_at: text(raw.updated_at, 40) || new Date(now).toISOString(),
  };
}

// Applies a teacher review (feedback + optional mark override) to a report.
export function applyExamReportReview(report, { feedback = '', reviewedMark = null, status = 'reviewed', by = '', now = Date.now() } = {}) {
  const base = report && typeof report === 'object' ? report : {};
  const nextStatus = status === 'resolved' ? 'resolved' : 'reviewed';
  const mark = reviewedMark === null || reviewedMark === undefined || reviewedMark === ''
    ? null
    : num(reviewedMark, NaN);
  return {
    ...base,
    teacher_feedback: text(feedback, 1000),
    reviewed_mark: Number.isFinite(mark) ? mark : (base.reviewed_mark ?? null),
    status: nextStatus,
    reviewed_by: text(by, 200),
    reviewed_at: new Date(now).toISOString(),
    updated_at: new Date(now).toISOString(),
  };
}

// The final mark a student sees: the teacher override when present, else AI.
export function finalExamMark(report) {
  if (!report || typeof report !== 'object') return null;
  if (report.reviewed_mark !== null && report.reviewed_mark !== undefined) return Number(report.reviewed_mark);
  return report.ai_mark === null || report.ai_mark === undefined ? null : Number(report.ai_mark);
}

// KV index keys consulted to find teachers for one exact course + subject.
// Most specific first; `*` entries are whole-course / all-course grants.
export function teacherScopeLookupKeys(brandCode, courseId, subjectId) {
  return [
    teacherScopeKey(brandCode, courseId, subjectId),
    teacherScopeKey(brandCode, courseId, '*'),
    teacherScopeKey(brandCode, '*', subjectId),
    teacherScopeKey(brandCode, '*', '*'),
  ];
}

export default {
  EXAM_MODES,
  EXAM_EVAL_QUEUE,
  EXAM_EVAL_QUEUES,
  EXAM_EVAL_DLQ,
  EXAM_EVAL_MAX_CONCURRENCY,
  EXAM_EVAL_MAX_RETRIES,
  EXAM_FILES_BUCKET,
  examShardIndex,
  examQueueFor,
  VISION_PRIMARY_MODEL,
  VISION_FALLBACK_MODEL,
  EXAM_WARNING_MINUTES,
  normalizeExamMode,
  isMcqExam,
  isOfflineExam,
  normalizeMcqQuestion,
  normalizeExamGroup,
  normalizeCourseExams,
  findExamGroup,
  gradeMcq,
  buildSessionLock,
  sessionTimeState,
  attemptIsOfficial,
  attemptMode,
  countsForRanking,
  buildRanking,
  buildAnalytics,
  visionEvalPrompt,
  buildVisionEvalInput,
  parseVisionEvaluation,
  buildExamEvalJob,
  applyManualOverride,
  EXAM_REPORT_STATUSES,
  examReportKey,
  examReportIndexKey,
  teacherScopeKey,
  normalizeExamReport,
  applyExamReportReview,
  finalExamMark,
  teacherScopeLookupKeys,
};
