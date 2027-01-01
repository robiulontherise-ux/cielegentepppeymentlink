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
export const EXAM_TYPES = Object.freeze(['online_mcq', 'offline_omr', 'offline_cq']);
export const NEGATIVE_MARK_RULES = Object.freeze(['none', 'per_wrong', 'per_n_wrong']);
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

function round2(value) {
  const n = Math.round(num(value, 0) * 100) / 100;
  return Object.is(n, -0) ? 0 : n;
}

function stripHtmlTags(value, max = 1000) {
  return text(String(value ?? '').replace(/<[^>]*>/g, ''), max);
}

export function normalizeExamMode(value) {
  const mode = String(value || '').trim().toLowerCase();
  if (mode === 'offline_omr' || mode === 'offline_cq' || mode === 'omr' || mode === 'cq' || mode === 'written') return 'offline';
  return EXAM_MODES.includes(mode) ? mode : 'mcq';
}

export function normalizeExamType(value, fallbackMode = 'mcq') {
  const raw = String(value || '').trim().toLowerCase();
  if (raw === 'online_mcq' || raw === 'mcq') return 'online_mcq';
  if (raw === 'offline_omr' || raw === 'omr') return 'offline_omr';
  if (raw === 'offline_cq' || raw === 'cq' || raw === 'written' || raw === 'offline') return 'offline_cq';
  return normalizeExamMode(fallbackMode) === 'offline' ? 'offline_cq' : 'online_mcq';
}

export function modeForExamType(examType) {
  return normalizeExamType(examType) === 'online_mcq' ? 'mcq' : 'offline';
}

export function examTypeLabel(examType) {
  const t = normalizeExamType(examType);
  if (t === 'offline_omr') return 'Offline OMR MCQ';
  if (t === 'offline_cq') return 'Offline CQ / Written';
  return 'Online MCQ';
}

export function normalizeNegativeRule(value, { negativeMark = 0, negativeEnabled, wrongCountStep = 0, penaltyMarks = 0 } = {}) {
  if (negativeEnabled === false) return 'none';
  const raw = String(value || '').trim().toLowerCase();
  if (raw === 'none' || raw === 'off' || raw === 'disabled') return 'none';
  if (raw === 'per_n_wrong' || raw === 'batch' || raw === 'n_wrong') return 'per_n_wrong';
  if (raw === 'per_wrong' || raw === 'each_wrong' || raw === 'single') return 'per_wrong';
  if (int(wrongCountStep, 0, 1000) > 0 && Math.abs(num(penaltyMarks, 0)) > 0) return 'per_n_wrong';
  if (Math.abs(num(negativeMark, 0)) > 0) return 'per_wrong';
  return negativeEnabled === true ? 'per_wrong' : 'none';
}

export function computeNegativePenalty({
  wrongCount = 0,
  rule = 'none',
  negativeMark = 0,
  wrongCountStep = 0,
  penaltyMarks = 0,
  examType = 'online_mcq',
  negativeEnabled,
} = {}) {
  if (normalizeExamType(examType) === 'offline_cq') return 0;
  if (negativeEnabled === false) return 0;
  const wrongs = int(wrongCount, 0, 100000);
  if (wrongs <= 0) return 0;
  const activeRule = normalizeNegativeRule(rule, { negativeMark, negativeEnabled, wrongCountStep, penaltyMarks });
  if (activeRule === 'per_n_wrong') {
    const step = int(wrongCountStep, 0, 1000);
    const penalty = Math.abs(num(penaltyMarks, 0));
    if (step <= 0 || penalty <= 0) return 0;
    return round2(Math.floor(wrongs / step) * penalty);
  }
  if (activeRule === 'per_wrong') {
    const per = Math.abs(num(negativeMark, 0));
    if (per <= 0) return 0;
    return round2(wrongs * per);
  }
  return 0;
}

export function formatNegativeRuleLabel({
  examType = 'online_mcq',
  negativeEnabled,
  rule = 'none',
  negativeMark = 0,
  wrongCountStep = 0,
  penaltyMarks = 0,
} = {}) {
  if (normalizeExamType(examType) === 'offline_cq') return 'Disabled (CQ / Written)';
  const activeRule = normalizeNegativeRule(rule, { negativeMark, negativeEnabled, wrongCountStep, penaltyMarks });
  if (negativeEnabled === false || activeRule === 'none') return 'None';
  if (activeRule === 'per_n_wrong') {
    const step = int(wrongCountStep, 0, 1000);
    const penalty = round2(Math.abs(num(penaltyMarks, 0)));
    if (step > 0 && penalty > 0) return `-${penalty} per ${step} wrong`;
    return 'None';
  }
  const per = round2(Math.abs(num(negativeMark, 0)));
  return per > 0 ? `-${per} per wrong` : 'None';
}

export function normalizeExamStatus(value, fallback = 'published') {
  const status = String(value || '').trim().toLowerCase();
  return EXAM_STATUSES.includes(status) ? status : fallback;
}

export function isMcqExam(exam) {
  return normalizeExamMode(exam?.exam_type || exam?.mode) === 'mcq';
}

export function isOfflineExam(exam) {
  return normalizeExamMode(exam?.exam_type || exam?.mode) === 'offline';
}

export function isOfflineOmrExam(exam) {
  return normalizeExamType(exam?.exam_type, exam?.mode) === 'offline_omr';
}

export function isOfflineCqExam(exam) {
  return normalizeExamType(exam?.exam_type, exam?.mode) === 'offline_cq';
}

// One MCQ question: text, exactly 4 options, one correct index, marks + negative marks.
export function normalizeMcqQuestion(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const options = Array.isArray(raw.options) ? raw.options.slice(0, 4).map((o) => text(o, 400)) : [];
  while (options.length < 4) options.push('');
  const correctIndex = Math.min(Math.max(int(raw.correct_index ?? raw.correct ?? raw.answer_index, -1, 3), -1), 3);
  const rawNegative = raw.negative !== undefined && raw.negative !== null && raw.negative !== ''
    ? raw.negative
    : (raw.negative_marks !== undefined && raw.negative_marks !== null && raw.negative_marks !== ''
      ? raw.negative_marks
      : null);
  const question = {
    id: normalizeId(raw.id || raw.question_id, `q-${index + 1}`),
    text: text(raw.text || raw.question, 2000) || `Question ${index + 1}`,
    options,
    correct_index: correctIndex,
    marks: num(raw.marks, 1) || 1,
    // Keep omitted negative marks as null so gradeMcq inherits exam.negative_mark;
    // explicit 0 remains 0 and overrides the exam-level penalty.
    negative: rawNegative === null ? null : Math.abs(num(rawNegative, 0)),
    explanation: text(raw.explanation, 1000),
  };
  return question;
}

// One exam group (subject-wise / chapter-wise). `exam_type` distinguishes online_mcq, offline_omr, offline_cq.
export function normalizeExamGroup(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const fallbackMode = normalizeExamMode(raw.mode);
  const examType = normalizeExamType(raw.exam_type || raw.examType, fallbackMode);
  const mode = modeForExamType(examType);
  const questions = (Array.isArray(raw.questions) ? raw.questions : [])
    .map((question, questionIndex) => normalizeMcqQuestion(question, questionIndex))
    .filter(Boolean);
  const durationMins = int(raw.duration_mins, DEFAULT_OFFLINE_DURATION_MINS, 1440) || DEFAULT_OFFLINE_DURATION_MINS;
  const passMarksRaw = num(raw.pass_marks, 0);
  const passMarks = passMarksRaw > 0 ? Math.min(round2(passMarksRaw), 10000) : 0;

  // Negative marking is ALLOWED on online_mcq and offline_omr, and FORCED OFF on offline_cq.
  const isCq = examType === 'offline_cq';
  const rawNegMark = isCq ? 0 : round2(Math.abs(num(raw.negative_mark, 0)));
  const rawWrongStep = isCq ? 0 : int(raw.negative_wrong_count, 0, 1000);
  const rawPenaltyMarks = isCq ? 0 : round2(Math.abs(num(raw.negative_penalty_marks, 0)));
  const rawEnabled = isCq ? false : (raw.negative_enabled === undefined ? undefined : Boolean(raw.negative_enabled));
  const negativeRule = isCq
    ? 'none'
    : normalizeNegativeRule(raw.negative_rule, {
      negativeMark: rawNegMark,
      negativeEnabled: rawEnabled,
      wrongCountStep: rawWrongStep,
      penaltyMarks: rawPenaltyMarks,
    });
  const negativeEnabled = isCq
    ? false
    : (rawEnabled !== undefined ? rawEnabled && negativeRule !== 'none' : negativeRule !== 'none');
  const negativeMark = negativeEnabled && negativeRule === 'per_wrong' ? rawNegMark : 0;
  const negativeWrongCount = negativeEnabled && negativeRule === 'per_n_wrong' ? rawWrongStep : 0;
  const negativePenaltyMarks = negativeEnabled && negativeRule === 'per_n_wrong' ? rawPenaltyMarks : 0;

  return {
    id: normalizeId(raw.id || raw.exam_id, `exam-${index + 1}`),
    title: text(raw.title || raw.name, 160) || `Exam ${index + 1}`,
    subject_id: normalizeId(raw.subject_id || raw.subject_name || raw.subject, ''),
    subject_name: text(raw.subject_name || raw.subject, 120),
    chapter: text(raw.chapter, 120),
    class_name: text(raw.class_name, 120),
    mode,
    exam_type: examType,
    exam_type_label: examTypeLabel(examType),
    status: normalizeExamStatus(raw.status, 'published'),
    pass_marks: passMarks,
    max_marks: Math.max(0, round2(num(raw.max_marks, 0))),
    live_window_start: text(raw.live_window_start, 40),
    live_window_end: text(raw.live_window_end, 40),
    duration_mins: durationMins,
    grace_mins: int(raw.grace_mins, 0, 240),
    upload_grace_min: int(raw.upload_grace_min, DEFAULT_UPLOAD_GRACE_MIN, 240),
    negative_enabled: negativeEnabled,
    negative_rule: negativeRule,
    negative_mark: negativeMark,
    negative_wrong_count: negativeWrongCount,
    negative_penalty_marks: negativePenaltyMarks,
    negative_rule_label: formatNegativeRuleLabel({
      examType,
      negativeEnabled,
      rule: negativeRule,
      negativeMark,
      wrongCountStep: negativeWrongCount,
      penaltyMarks: negativePenaltyMarks,
    }),
    release_answers: normalizeReleasePolicy(raw.release_answers),
    release_scores: normalizeReleasePolicy(raw.release_scores),
    answers_released_manual: raw.answers_released_manual === true,
    scores_released_manual: raw.scores_released_manual === true,
    questions: examType === 'online_mcq' ? questions : [],
    // Offline (PDF + OMR / written) private R2 keys/urls.
    pdf_url: text(raw.pdf_url, 500),
    pdf_key: text(raw.pdf_key, 300),
    question_pdf_name: text(raw.question_pdf_name || raw.pdf_filename, 160),
    ideal_answer_key: text(raw.ideal_answer_key || raw.answer_sheet_key, 300),
    ideal_answer_url: text(raw.ideal_answer_url || raw.answer_sheet_url, 500),
    ideal_answer_name: text(raw.ideal_answer_name || raw.answer_sheet_filename, 160),
    rubric: text(raw.rubric || raw.marking_rubric, 4000),
    warnings: [...EXAM_WARNING_MINUTES],
    updated_at: text(raw.updated_at, 40),
  };
}

export const EXAM_RELEASE_POLICIES = Object.freeze(['immediate', 'after_deadline', 'manual']);

export function normalizeReleasePolicy(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (raw === 'after_deadline' || raw === 'deadline') return 'after_deadline';
  if (raw === 'manual') return 'manual';
  return 'immediate';
}

export function isExamFieldReleased(policy, { liveWindowEnd = '', manualReleased = false, now = Date.now() } = {}) {
  const mode = normalizeReleasePolicy(policy);
  if (mode === 'immediate') return true;
  if (manualReleased === true) return true;
  if (mode === 'after_deadline') {
    const endMs = Date.parse(String(liveWindowEnd || ''));
    return Number.isFinite(endMs) && now >= endMs;
  }
  return false;
}

export function sanitizeMcqGradeForRelease(grade, attempt, { answersReleased = true, scoresReleased = true } = {}) {
  const stripQuestion = (row) => {
    if (!row || typeof row !== 'object') return row;
    const copy = { ...row };
    if (!answersReleased) {
      delete copy.correct_index;
      delete copy.explanation;
      delete copy.correct;
      delete copy.ideal_answer;
      delete copy.mistake_note;
      delete copy.status;
    }
    return copy;
  };
  const redactSummary = (obj) => {
    if (!obj || typeof obj !== 'object') return obj;
    const copy = { ...obj };
    if (Array.isArray(copy.per_question)) {
      copy.per_question = copy.per_question.map(stripQuestion);
    }
    if (!scoresReleased) {
      delete copy.total_marks;
      delete copy.percent;
      delete copy.passed;
      delete copy.correct;
      delete copy.wrong;
      delete copy.correct_count;
      delete copy.wrong_count;
      delete copy.negative_deducted;
    }
    return copy;
  };
  return {
    grade: redactSummary(grade),
    attempt: redactSummary(attempt),
    answers_released: Boolean(answersReleased),
    scores_released: Boolean(scoresReleased),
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

const OPTION_LABELS = ['A', 'B', 'C', 'D'];

function optionLabel(index, options = []) {
  if (index === null || index === undefined || index < 0 || index > 3) return '';
  const letter = OPTION_LABELS[index] || String(index + 1);
  const optText = Array.isArray(options) ? text(options[index], 200) : '';
  return optText ? `${letter}) ${optText}` : letter;
}

// `answers` is an array of selected option indexes (null/undefined = unanswered), one per
// question in order. Negative marking only applies to WRONG answers, never to blanks.
// Supports both `per_wrong` (with per-question `negative` override; explicit 0 overrides to 0)
// and `per_n_wrong` (floor(wrong_count / N) * M).
export function gradeMcq(questions, answers = [], {
  negativeMark = 0,
  negativeEnabled,
  negativeRule,
  negativeWrongCount = 0,
  negativePenaltyMarks = 0,
  passMarks = 0,
  examType = 'online_mcq',
} = {}) {
  const list = Array.isArray(questions) ? questions : [];
  const picked = Array.isArray(answers) ? answers : [];
  const isCq = normalizeExamType(examType) === 'offline_cq';
  const hasPerQuestionNeg = !isCq && list.some((q) => q?.negative !== null && q?.negative !== undefined && Math.abs(num(q.negative, 0)) > 0);
  const resolvedRule = isCq
    ? 'none'
    : (negativeEnabled === false
      ? 'none'
      : normalizeNegativeRule(negativeRule, {
        negativeMark: Math.abs(num(negativeMark, 0)) > 0 ? negativeMark : (hasPerQuestionNeg ? 0 : negativeMark),
        negativeEnabled,
        wrongCountStep: negativeWrongCount,
        penaltyMarks: negativePenaltyMarks,
      }));
  const isNegActive = !isCq && negativeEnabled !== false && (resolvedRule !== 'none' || hasPerQuestionNeg);

  let rawScore = 0;
  let max = 0;
  let correct = 0;
  let wrong = 0;
  let unanswered = 0;
  let perWrongDeducted = 0;
  const perQuestion = [];

  list.forEach((question, index) => {
    const marks = num(question?.marks, 1) || 1;
    const opts = Array.isArray(question?.options) ? question.options : [];
    const hasExplicitQNeg = question?.negative !== null && question?.negative !== undefined && question?.negative !== '';
    const qNeg = (isNegActive && (resolvedRule === 'per_wrong' || (resolvedRule === 'none' && hasPerQuestionNeg)))
      ? Math.abs(num(hasExplicitQNeg ? question.negative : negativeMark, 0))
      : 0;
    max += marks;
    const raw = picked[index];
    const selected = raw === null || raw === undefined || raw === '' ? null : int(raw, -1, 3);
    const correctIndex = int(question?.correct_index, -1, 3);
    const idealLabel = optionLabel(correctIndex, opts);
    if (selected === null || selected < 0) {
      unanswered += 1;
      perQuestion.push({
        number: index + 1,
        question_id: question?.id || `q-${index + 1}`,
        question_text: text(question?.text || question?.question, 500),
        status: 'skipped',
        selected: null,
        correct: false,
        student_answer: 'Skipped',
        ideal_answer: idealLabel,
        marks_awarded: 0,
        max_marks: marks,
        negative_applied: 0,
        correct_index: correctIndex,
        explanation: text(question?.explanation, 1000),
        mistake_note: 'Not attempted (no negative mark).',
      });
      return;
    }
    const studentLabel = optionLabel(selected, opts);
    if (selected === correctIndex) {
      correct += 1;
      rawScore += marks;
      perQuestion.push({
        number: index + 1,
        question_id: question?.id || `q-${index + 1}`,
        question_text: text(question?.text || question?.question, 500),
        status: 'correct',
        selected,
        correct: true,
        student_answer: studentLabel,
        ideal_answer: idealLabel,
        marks_awarded: round2(marks),
        max_marks: marks,
        negative_applied: 0,
        correct_index: correctIndex,
        explanation: text(question?.explanation, 1000),
        mistake_note: '',
      });
    } else {
      wrong += 1;
      perWrongDeducted += qNeg;
      const appliedNeg = round2(qNeg);
      perQuestion.push({
        number: index + 1,
        question_id: question?.id || `q-${index + 1}`,
        question_text: text(question?.text || question?.question, 500),
        status: 'wrong',
        selected,
        correct: false,
        student_answer: studentLabel,
        ideal_answer: idealLabel,
        marks_awarded: appliedNeg > 0 ? round2(-appliedNeg) : 0,
        max_marks: marks,
        negative_applied: appliedNeg,
        correct_index: correctIndex,
        explanation: text(question?.explanation, 1000),
        mistake_note: text(question?.explanation, 500) || (idealLabel ? `Correct answer is ${idealLabel}.` : 'Incorrect answer.'),
      });
    }
  });

  const negativeDeducted = resolvedRule === 'per_n_wrong' && isNegActive
    ? computeNegativePenalty({
      wrongCount: wrong,
      rule: 'per_n_wrong',
      wrongCountStep: negativeWrongCount,
      penaltyMarks: negativePenaltyMarks,
      examType,
      negativeEnabled: true,
    })
    : round2(perWrongDeducted);

  const total = round2(rawScore - negativeDeducted);
  const pm = Math.max(0, round2(num(passMarks, 0)));
  const effectiveRule = resolvedRule === 'none' && perWrongDeducted > 0 ? 'per_wrong' : resolvedRule;
  const ruleLabel = formatNegativeRuleLabel({
    examType,
    negativeEnabled: isNegActive && (negativeDeducted > 0 || effectiveRule !== 'none'),
    rule: effectiveRule,
    negativeMark,
    wrongCountStep: negativeWrongCount,
    penaltyMarks: negativePenaltyMarks,
  });

  return {
    total_marks: total,
    max_marks: round2(max),
    correct,
    wrong,
    unanswered,
    correct_count: correct,
    wrong_count: wrong,
    skipped_count: unanswered,
    negative_enabled: isNegActive,
    negative_rule: effectiveRule,
    negative_rule_label: ruleLabel,
    negative_deducted: negativeDeducted,
    total_questions: list.length,
    percent: max > 0 ? Math.round((Math.max(total, 0) / max) * 100) : 0,
    ...(pm > 0 ? { pass_marks: pm, passed: total >= pm } : {}),
    per_question: perQuestion,
  };
}

// Applies deterministic negative marking in pure code for Offline OMR MCQ exams.
// Never relies on AI to calculate negative penalties. For Offline CQ, ALWAYS returns 0 penalty.
export function applyOfflineNegativeMarking(parsed, {
  examType = 'offline_omr',
  maxMarks = 0,
  negativeEnabled,
  negativeRule = 'none',
  negativeMark = 0,
  negativeWrongCount = 0,
  negativePenaltyMarks = 0,
} = {}) {
  const type = normalizeExamType(examType, 'offline');
  const items = Array.isArray(parsed?.per_question) ? parsed.per_question : [];
  let correctCount = int(parsed?.correct_count, -1, 10000);
  let wrongCount = int(parsed?.wrong_count, -1, 10000);
  let skippedCount = int(parsed?.skipped_count, -1, 10000);
  if (correctCount < 0) correctCount = items.filter((q) => q.status === 'correct').length;
  if (wrongCount < 0) wrongCount = items.filter((q) => q.status === 'wrong').length;
  if (skippedCount < 0) skippedCount = items.filter((q) => q.status === 'skipped').length;

  const isCq = type === 'offline_cq';
  const rawTotal = round2(num(parsed?.total_marks, 0));
  const negativeDeducted = isCq
    ? 0
    : computeNegativePenalty({
      wrongCount,
      rule: negativeRule,
      negativeMark,
      wrongCountStep: negativeWrongCount,
      penaltyMarks: negativePenaltyMarks,
      examType: type,
      negativeEnabled,
    });
  const activeRule = isCq ? 'none' : normalizeNegativeRule(negativeRule, {
    negativeMark, negativeEnabled, wrongCountStep: negativeWrongCount, penaltyMarks: negativePenaltyMarks,
  });
  const cap = num(maxMarks, num(parsed?.max_marks, 0));
  const adjustedTotal = round2(rawTotal - negativeDeducted);
  const finalTotal = cap > 0 ? Math.min(adjustedTotal, round2(cap)) : adjustedTotal;
  return {
    total_marks: finalTotal,
    raw_marks: rawTotal,
    max_marks: round2(cap),
    correct_count: correctCount,
    wrong_count: wrongCount,
    skipped_count: skippedCount,
    negative_enabled: !isCq && activeRule !== 'none' && negativeEnabled !== false,
    negative_rule: activeRule,
    negative_rule_label: formatNegativeRuleLabel({
      examType: type,
      negativeEnabled: !isCq && activeRule !== 'none' && negativeEnabled !== false,
      rule: activeRule,
      negativeMark,
      wrongCountStep: negativeWrongCount,
      penaltyMarks: negativePenaltyMarks,
    }),
    negative_deducted: negativeDeducted,
    per_question: items.map((row, idx) => ({
      ...row,
      number: int(row.number, idx + 1, 10000) || idx + 1,
      negative_applied: (!isCq && activeRule === 'per_wrong' && row.status === 'wrong')
        ? round2(Math.abs(num(negativeMark, 0)))
        : 0,
    })),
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

// A submitted/evaluated/rechecked attempt counts for leaderboard when it is the official one.
export function countsForRanking(attempt) {
  const st = String(attempt?.status || '').toLowerCase();
  return attempt?.official === true && (st === 'submitted' || st === 'evaluated' || st === 'rechecked');
}

// ---------- Privacy-safe student display name (NEVER leaks email or phone) ----------

export function safeStudentDisplayName(rawNameOrEmail, fallbackLabel = 'Student') {
  const raw = String(rawNameOrEmail || '').trim();
  if (!raw) return fallbackLabel;
  // Strip any phone-like digit sequence (7+ digits).
  const hasLongDigits = /\d{7,}/.test(raw.replace(/[\s\-+()]/g, ''));
  if (raw.includes('@')) {
    const local = raw.split('@')[0].replace(/[^a-zA-Z0-9._-]/g, '');
    if (!local) return fallbackLabel;
    const prefix = local.slice(0, Math.min(2, local.length));
    return `${prefix}***`;
  }
  if (hasLongDigits) return fallbackLabel;
  const cleaned = raw.replace(/\s+/g, ' ').slice(0, 60);
  const parts = cleaned.split(' ').filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0].slice(0, 20)} ${parts[1].charAt(0).toUpperCase()}.`;
  }
  return parts[0].slice(0, 24) || fallbackLabel;
}

// ---------- Structured JSON Answer Sheet Builder ----------

export function buildAnswerSheetJson({
  exam = {},
  courseTitle = '',
  subjectTitle = '',
  attempt = null,
  grade = null,
  studentName = '',
  answersReleased = true,
  scoresReleased = true,
} = {}) {
  const source = grade || attempt || {};
  const examType = normalizeExamType(exam?.exam_type || source?.exam_type, exam?.mode || source?.mode);
  const rawItems = Array.isArray(source?.per_question) ? source.per_question : [];
  const totalMarks = scoresReleased ? round2(num(source?.total_marks, 0)) : null;
  const maxMarks = round2(num(source?.max_marks || exam?.max_marks, 0));
  const correctCount = scoresReleased ? int(source?.correct_count ?? source?.correct, 0, 10000) : null;
  const wrongCount = scoresReleased ? int(source?.wrong_count ?? source?.wrong, 0, 10000) : null;
  const skippedCount = int(source?.skipped_count ?? source?.unanswered, 0, 10000);
  const negativeDeducted = scoresReleased ? round2(Math.abs(num(source?.negative_deducted, 0))) : null;
  const percentage = scoresReleased && maxMarks > 0
    ? Math.round((Math.max(num(totalMarks, 0), 0) / maxMarks) * 100)
    : null;
  const passMarks = Math.max(0, round2(num(exam?.pass_marks, 0)));
  const passed = scoresReleased && passMarks > 0 ? num(totalMarks, 0) >= passMarks : null;
  const negRuleLabel = exam?.negative_rule_label || source?.negative_rule_label || formatNegativeRuleLabel({
    examType,
    negativeEnabled: exam?.negative_enabled,
    rule: exam?.negative_rule || source?.negative_rule,
    negativeMark: exam?.negative_mark,
    wrongCountStep: exam?.negative_wrong_count,
    penaltyMarks: exam?.negative_penalty_marks,
  });

  const items = rawItems.map((row, idx) => {
    const statusRaw = String(row?.status || '').toLowerCase();
    const status = ['correct', 'wrong', 'skipped', 'partial'].includes(statusRaw)
      ? statusRaw
      : (row?.correct === true ? 'correct' : (row?.selected === null || row?.student_answer === 'Skipped' ? 'skipped' : (num(row?.marks_awarded ?? row?.marks, 0) > 0 && num(row?.max_marks, 0) > num(row?.marks_awarded ?? row?.marks, 0) ? 'partial' : 'wrong')));
    const marksAwarded = scoresReleased ? round2(num(row?.marks_awarded ?? row?.marks, 0)) : null;
    const itemMax = round2(num(row?.max_marks, 0));
    const negApplied = scoresReleased ? round2(Math.abs(num(row?.negative_applied, 0))) : null;
    return {
      number: int(row?.number, idx + 1, 10000) || (idx + 1),
      question_id: text(row?.question_id || `q-${idx + 1}`, 64),
      question_text: stripHtmlTags(row?.question_text || row?.question || `Question ${idx + 1}`, 500),
      status: answersReleased ? status : 'hidden',
      student_answer: stripHtmlTags(row?.student_answer || (row?.selected !== null && row?.selected !== undefined ? `Option ${OPTION_LABELS[row.selected] || row.selected}` : '—'), 400),
      ideal_answer: answersReleased ? stripHtmlTags(row?.ideal_answer || '', 400) : '',
      marks_awarded: marksAwarded,
      max_marks: itemMax,
      negative_applied: negApplied,
      mistake_note: answersReleased ? stripHtmlTags(row?.mistake_note || row?.feedback || row?.explanation || '', 600) : '',
    };
  });

  return {
    summary: {
      exam_title: stripHtmlTags(exam?.title || 'Exam', 160),
      exam_type: examType,
      exam_type_label: examTypeLabel(examType),
      course_title: stripHtmlTags(courseTitle || '', 160),
      subject_title: stripHtmlTags(subjectTitle || exam?.subject_name || '', 120),
      student_name: safeStudentDisplayName(studentName || attempt?.student_name || '', 'Student'),
      submitted_at: text(attempt?.submitted_at || source?.submitted_at, 40),
      total_marks: totalMarks,
      max_marks: maxMarks,
      correct_count: correctCount,
      wrong_count: wrongCount,
      skipped_count: skippedCount,
      negative_deducted: negativeDeducted,
      negative_rule_label: negRuleLabel,
      percentage,
      pass_marks: passMarks,
      passed,
      result_status: scoresReleased ? evaluatePassStatus(attempt || source, exam) : 'pending',
      answers_released: Boolean(answersReleased),
      scores_released: Boolean(scoresReleased),
      explanation: answersReleased ? stripHtmlTags(source?.explanation || '', 2000) : '',
    },
    items,
  };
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

// Removes private IDs / emails / phones from student-facing leaderboard responses.
export function sanitizeLeaderboardForStudent(ranking = {}, viewerId = '') {
  const viewer = String(viewerId || '').trim().toLowerCase();
  const mapRow = (row, idx) => {
    if (!row || typeof row !== 'object') return null;
    const isMe = viewer !== '' && String(row.student_id || '').trim().toLowerCase() === viewer;
    return {
      rank: int(row.rank, idx + 1, 100000) || (idx + 1),
      display_name: safeStudentDisplayName(row.display_name || row.student_name || row.student_id, `Student #${idx + 1}`),
      is_me: isMe,
      total_marks: round2(num(row.total_marks, 0)),
      max_marks: round2(num(row.max_marks, 0)),
      percent: int(row.percent, 0, 100),
      exams_count: int(row.exams_count, 1, 10000) || 1,
      submitted_at: text(row.submitted_at, 40),
    };
  };
  const rows = (Array.isArray(ranking?.leaderboard) ? ranking.leaderboard : []).map(mapRow).filter(Boolean);
  const myEntry = rows.find((r) => r.is_me) || null;
  const avgPercent = rows.length ? Math.round(rows.reduce((s, r) => s + r.percent, 0) / rows.length) : 0;
  return {
    topper: rows[0] || null,
    leaderboard: rows,
    total: rows.length,
    avg_percent: avgPercent,
    top_percent: rows[0]?.percent ?? 0,
    my_rank: myEntry ? myEntry.rank : null,
    my_percent: myEntry ? myEntry.percent : null,
  };
}

// Aggregates official attempts across multiple exams for Full Course or Subject-Wise Leaderboards.
// Never exposes other students' emails, phones, or private IDs.
export function buildCourseLeaderboard(attempts = [], { subjectId = '', viewerId = '', limit = 100 } = {}) {
  const filterSubj = normalizeId(subjectId, '');
  const list = (Array.isArray(attempts) ? attempts : []).filter((row) => {
    if (!countsForRanking(row)) return false;
    if (filterSubj && normalizeId(row.subject_id || row.subject_name, '') !== filterSubj) return false;
    return true;
  });
  const byStudent = new Map();
  for (const row of list) {
    const key = String(row.student_id || row.student_email || '').trim().toLowerCase();
    if (!key) continue;
    const examKey = String(row.exam_id || row.attempt_id || '');
    if (!byStudent.has(key)) {
      byStudent.set(key, {
        student_id: key,
        display_name: safeStudentDisplayName(row.display_name || row.student_name || key, 'Student'),
        exams: new Map(),
      });
    }
    const bucket = byStudent.get(key);
    const prev = bucket.exams.get(examKey);
    if (!prev || percentOf(row) > percentOf(prev)) bucket.exams.set(examKey, row);
  }
  const ranked = [...byStudent.values()]
    .map((entry) => {
      const items = [...entry.exams.values()];
      const totalMarks = round2(items.reduce((s, r) => s + num(r.total_marks, 0), 0));
      const maxMarks = round2(items.reduce((s, r) => s + num(r.max_marks, 0), 0));
      const avgPct = items.length ? Math.round(items.reduce((s, r) => s + percentOf(r), 0) / items.length) : 0;
      const pct = maxMarks > 0 ? Math.round((Math.max(totalMarks, 0) / maxMarks) * 100) : avgPct;
      const latestAt = items.map((r) => text(r.submitted_at, 40)).sort().pop() || '';
      return {
        student_id: entry.student_id,
        display_name: entry.display_name,
        total_marks: totalMarks,
        max_marks: maxMarks,
        percent: pct,
        avg_percent: avgPct,
        exams_count: items.length,
        submitted_at: latestAt,
      };
    })
    .sort((a, b) => (b.percent - a.percent) || (b.total_marks - a.total_marks) || (b.exams_count - a.exams_count) || a.submitted_at.localeCompare(b.submitted_at))
    .slice(0, Math.max(int(limit, 100, 1000), 1))
    .map((entry, idx) => ({ rank: idx + 1, ...entry }));

  return sanitizeLeaderboardForStudent({ leaderboard: ranked }, viewerId);
}

function summarize(attempts, passMarksByExam = null) {
  const percents = attempts.map(percentOf);
  const count = attempts.length;
  const avg = count ? Math.round(percents.reduce((sum, value) => sum + value, 0) / count) : 0;
  const top = count ? Math.max(...percents) : 0;
  const uniqueStudents = new Set(attempts.map((a) => String(a.student_id || a.student_email || '').trim().toLowerCase()).filter(Boolean)).size;
  let passedCount = 0;
  let passEligible = 0;
  let negativeTotal = 0;
  for (const a of attempts) {
    negativeTotal += Math.abs(num(a.negative_deducted, 0));
    const pm = passMarksByExam ? num(passMarksByExam.get(String(a.exam_id || '')), 0) : num(a.pass_marks, 0);
    if (pm > 0) {
      passEligible += 1;
      if (num(a.total_marks, 0) >= pm) passedCount += 1;
    } else if (percentOf(a) >= 40) {
      passEligible += 1;
      passedCount += 1;
    }
  }
  const passRate = passEligible > 0 ? Math.round((passedCount / passEligible) * 100) : 0;
  return {
    attempts: count,
    participation: uniqueStudents,
    avg_percent: avg,
    top_percent: top,
    pass_rate: passRate,
    passed_count: passedCount,
    negative_total: round2(negativeTotal),
  };
}

// Subject-wise and exam-wise analytics from the official attempts only.
export function buildAnalytics(attempts = [], exams = []) {
  const list = (Array.isArray(attempts) ? attempts : []).filter(countsForRanking);
  const examMeta = new Map();
  const subjectNames = new Map();
  const passMarksByExam = new Map();
  for (const ex of (Array.isArray(exams) ? exams : [])) {
    if (!ex || !ex.id) continue;
    examMeta.set(ex.id, ex);
    if (ex.pass_marks > 0) passMarksByExam.set(ex.id, num(ex.pass_marks, 0));
    const sid = normalizeId(ex.subject_id || ex.subject_name, '');
    if (sid && ex.subject_name) subjectNames.set(sid, ex.subject_name);
  }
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
  const examRows = [...byExam.entries()].map(([id, rows]) => {
    const meta = examMeta.get(id);
    return {
      id,
      title: meta?.title || id,
      exam_type: meta?.exam_type || 'online_mcq',
      subject_id: meta?.subject_id || '',
      subject_name: meta?.subject_name || '',
      ...summarize(rows, passMarksByExam),
    };
  }).sort((a, b) => b.avg_percent - a.avg_percent);

  const subjectRows = [...bySubject.entries()].map(([id, rows]) => ({
    id,
    subject_name: subjectNames.get(id) || id,
    ...summarize(rows, passMarksByExam),
  })).sort((a, b) => b.avg_percent - a.avg_percent);

  const overall = summarize(list, passMarksByExam);
  return {
    exam_wise: examRows,
    subject_wise: subjectRows,
    total_attempts: list.length,
    participation: overall.participation,
    avg_percent: overall.avg_percent,
    top_percent: overall.top_percent,
    pass_rate: overall.pass_rate,
    passed_count: overall.passed_count,
    negative_total: overall.negative_total,
  };
}


// ---------- Vision AI evaluation (offline OMR / written) ----------

export function visionEvalPrompt({
  examTitle = '',
  examType = 'offline_cq',
  maxMarks = 0,
  rubric = '',
  questionPdfUrl = '',
  hasIdealAnswerPdf = false,
} = {}) {
  const isOmr = normalizeExamType(examType, 'offline') === 'offline_omr';
  return [
    isOmr
      ? 'You are a strict OMR MCQ optical grader. Read each filled bubble/option carefully.'
      : 'You are a strict written/CQ exam grader.',
    `Exam: ${text(examTitle, 160) || 'Exam'}.`,
    `Exam type: ${isOmr ? 'Offline OMR MCQ' : 'Offline CQ / Written'}.`,
    `Total marks: ${num(maxMarks, 0) || 'unknown'}.`,
    questionPdfUrl ? `Question paper reference: ${text(questionPdfUrl, 400)}` : '',
    hasIdealAnswerPdf ? 'Match against the provided ideal answer sheet / rubric carefully.' : '',
    rubric ? `Marking rubric / ideal answer key: ${text(rubric, 4000)}` : '',
    isOmr
      ? 'Do NOT calculate negative penalties yourself; only report exact right/wrong/skipped status per question.'
      : 'Award question-by-question marks fairly with brief constructive feedback. Never apply negative marks.',
    'Grade ONLY the attached student answer sheet image(s).',
    'Respond with STRICT JSON only: {"total_marks": number, "correct_count": number, "wrong_count": number, "skipped_count": number, "per_question": [{"number": number, "question":"...","status":"correct|wrong|skipped|partial","student_answer":"...","ideal_answer":"...","marks": number,"max_marks": number,"feedback":"..."}], "explanation":"..."}.',
    'Do not include HTML tags. Do not invent questions that are not visible. Never exceed the total marks.',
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
  if (cap > 0) return round2(Math.min(Math.max(score, 0), cap));
  return round2(Math.max(score, 0));
}

// Parses the model's JSON (tolerates a ```json fence or a leading sentence).
// Sanitizes every string field defensively (strips HTML tags to prevent XSS).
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
    ? parsed.per_question.map((row, index) => {
      const qMarks = clampScore(row?.marks ?? row?.marks_awarded, maxMarks);
      const qMax = row?.max_marks !== undefined ? Math.max(0, round2(num(row.max_marks, 0))) : 0;
      const rawStatus = String(row?.status || '').trim().toLowerCase();
      const status = ['correct', 'wrong', 'skipped', 'partial'].includes(rawStatus)
        ? rawStatus
        : (qMax > 0 && qMarks >= qMax ? 'correct' : (qMarks > 0 ? 'partial' : 'wrong'));
      return {
        number: int(row?.number, index + 1, 10000) || (index + 1),
        question: stripHtmlTags(row?.question, 400) || `Q${index + 1}`,
        question_text: stripHtmlTags(row?.question_text || row?.question, 400) || `Q${index + 1}`,
        status,
        student_answer: stripHtmlTags(row?.student_answer, 400),
        ideal_answer: stripHtmlTags(row?.ideal_answer, 400),
        marks: qMarks,
        marks_awarded: qMarks,
        max_marks: qMax,
        feedback: stripHtmlTags(row?.feedback || row?.mistake_note, 1000),
        mistake_note: stripHtmlTags(row?.mistake_note || row?.feedback, 600),
      };
    })
    : [];
  const total = parsed.total_marks !== undefined
    ? clampScore(parsed.total_marks, maxMarks)
    : clampScore(perQuestion.reduce((sum, row) => sum + row.marks, 0), maxMarks);
  const correctCount = parsed.correct_count !== undefined
    ? int(parsed.correct_count, 0, 10000)
    : perQuestion.filter((q) => q.status === 'correct').length;
  const wrongCount = parsed.wrong_count !== undefined
    ? int(parsed.wrong_count, 0, 10000)
    : perQuestion.filter((q) => q.status === 'wrong').length;
  const skippedCount = parsed.skipped_count !== undefined
    ? int(parsed.skipped_count, 0, 10000)
    : perQuestion.filter((q) => q.status === 'skipped').length;
  return {
    ok: true,
    total_marks: total,
    max_marks: round2(num(maxMarks, 0)),
    correct_count: correctCount,
    wrong_count: wrongCount,
    skipped_count: skippedCount,
    per_question: perQuestion,
    explanation: stripHtmlTags(parsed.explanation, 4000),
    raw: raw.slice(0, 2000),
  };
}

export function buildExamEvalJob({
  brand = '', courseId = '', examId = '', studentId = '', submissionId = '',
  subjectId = '', examType = 'offline_cq', official = false,
  imageKeys = [], idealAnswerKey = '', maxMarks = 0, rubric = '', examTitle = '', questionPdfUrl = '', attempt = 1,
  negativeEnabled = false, negativeRule = 'none', negativeMark = 0, negativeWrongCount = 0, negativePenaltyMarks = 0,
} = {}) {
  const cleanType = normalizeExamType(examType, 'offline');
  const isCq = cleanType === 'offline_cq';
  return {
    type: 'exam_eval',
    brand: text(brand, 80),
    course_id: normalizeId(courseId, ''),
    exam_id: normalizeId(examId, ''),
    subject_id: normalizeId(subjectId, ''),
    exam_type: cleanType,
    official: Boolean(official),
    student_id: text(studentId, 120),
    submission_id: text(submissionId, 120),
    image_keys: Array.isArray(imageKeys) ? imageKeys.map((key) => text(key, 400)).filter(Boolean).slice(0, 10) : [],
    ideal_answer_key: text(idealAnswerKey, 400),
    max_marks: num(maxMarks, 0),
    rubric: text(rubric, 4000),
    exam_title: text(examTitle, 160),
    question_pdf_url: text(questionPdfUrl, 500),
    attempt: int(attempt, 1, 100),
    negative_enabled: isCq ? false : Boolean(negativeEnabled),
    negative_rule: isCq ? 'none' : normalizeNegativeRule(negativeRule, { negativeMark, negativeEnabled, wrongCountStep: negativeWrongCount, penaltyMarks: negativePenaltyMarks }),
    negative_mark: isCq ? 0 : round2(Math.abs(num(negativeMark, 0))),
    negative_wrong_count: isCq ? 0 : int(negativeWrongCount, 0, 1000),
    negative_penalty_marks: isCq ? 0 : round2(Math.abs(num(negativePenaltyMarks, 0))),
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
  EXAM_TYPES,
  NEGATIVE_MARK_RULES,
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
  normalizeExamType,
  modeForExamType,
  examTypeLabel,
  normalizeNegativeRule,
  computeNegativePenalty,
  formatNegativeRuleLabel,
  isMcqExam,
  isOfflineExam,
  isOfflineOmrExam,
  isOfflineCqExam,
  normalizeMcqQuestion,
  normalizeExamGroup,
  normalizeCourseExams,
  findExamGroup,
  gradeMcq,
  applyOfflineNegativeMarking,
  buildSessionLock,
  sessionTimeState,
  attemptIsOfficial,
  attemptMode,
  countsForRanking,
  safeStudentDisplayName,
  buildAnswerSheetJson,
  buildRanking,
  sanitizeLeaderboardForStudent,
  buildCourseLeaderboard,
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
