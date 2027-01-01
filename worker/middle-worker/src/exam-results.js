// Per-exam result aggregate in BRAND_KV, used by Ranking / Leaderboard / Analytics.
//
// The Durable Object stores one student's attempts; this KV document keeps the flat list
// of attempts for one exam so a Topper / Leaderboard can be computed for the whole course.
// Only the OFFICIAL attempt of each student ever counts (see shared/exam.js buildRanking).
// Writes are idempotent by `attempt_id`, so a queue retry never duplicates a row.

import { normalizeExamType, safeStudentDisplayName } from './exam.js';

const RESULTS_PREFIX = 'exam_results:';
const MAX_RESULTS = 2000;

function text(value, max = 200) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function examResultsKey(brand, courseId, examId) {
  return `${RESULTS_PREFIX}${text(brand, 80)}:${text(courseId, 64)}:${text(examId, 64)}`;
}

export async function readExamResults(env, { brand = '', courseId = '', examId = '' } = {}) {
  const kv = env?.BRAND_KV;
  const key = examResultsKey(brand, courseId, examId);
  if (!kv || typeof kv.get !== 'function' || !brand || !courseId || !examId) return [];
  try {
    const raw = await kv.get(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// Upserts one attempt row. Keeps only the fields ranking/analytics/results summary need.
export async function upsertExamResult(env, {
  brand = '', courseId = '', examId = '', attempt = {},
} = {}) {
  const kv = env?.BRAND_KV;
  const key = examResultsKey(brand, courseId, examId);
  if (!kv || typeof kv.put !== 'function' || !brand || !courseId || !examId) {
    return { ok: false, error: 'kv_not_configured' };
  }
  const attemptId = text(attempt.attempt_id, 160) || `${examId}|${attempt.student_id || ''}|${attempt.attempt || 1}`;
  const rawName = text(attempt.student_name || attempt.student_email, 160);
  const row = {
    attempt_id: attemptId,
    student_id: text(attempt.student_id || attempt.student_email, 160),
    student_name: rawName,
    display_name: safeStudentDisplayName(rawName || attempt.student_id, 'Student'),
    exam_id: text(examId, 64),
    exam_type: normalizeExamType(attempt.exam_type, attempt.mode),
    subject_id: text(attempt.subject_id, 64),
    attempt: Number(attempt.attempt) || 1,
    official: attempt.official === true,
    status: text(attempt.status, 24) || 'submitted',
    total_marks: Number(attempt.total_marks) || 0,
    max_marks: Number(attempt.max_marks) || 0,
    correct_count: Number(attempt.correct_count ?? attempt.correct) || 0,
    wrong_count: Number(attempt.wrong_count ?? attempt.wrong) || 0,
    skipped_count: Number(attempt.skipped_count ?? attempt.unanswered) || 0,
    negative_deducted: Math.abs(Number(attempt.negative_deducted) || 0),
    negative_rule_label: text(attempt.negative_rule_label, 80),
    pass_marks: Math.max(0, Number(attempt.pass_marks) || 0),
    submitted_at: text(attempt.submitted_at, 40) || new Date().toISOString(),
  };
  const list = await readExamResults(env, { brand, courseId, examId });
  const index = list.findIndex((entry) => entry.attempt_id === attemptId);
  if (index >= 0) list[index] = row;
  else list.push(row);
  const trimmed = list.slice(-MAX_RESULTS);
  try {
    await kv.put(key, JSON.stringify(trimmed));
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
  return { ok: true, count: trimmed.length };
}

export default { examResultsKey, readExamResults, upsertExamResult };
