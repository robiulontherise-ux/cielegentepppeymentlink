import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VISION_PRIMARY_MODEL,
  VISION_FALLBACK_MODEL,
  EXAM_EVAL_QUEUE,
  EXAM_EVAL_DLQ,
  EXAM_EVAL_MAX_CONCURRENCY,
  EXAM_EVAL_MAX_RETRIES,
  applyManualOverride,
  attemptMode,
  buildAnalytics,
  buildExamEvalJob,
  buildRanking,
  buildSessionLock,
  buildVisionEvalInput,
  countsForRanking,
  findExamGroup,
  gradeMcq,
  normalizeCourseExams,
  normalizeMcqQuestion,
  parseVisionEvaluation,
  sessionTimeState,
  visionEvalPrompt,
} from '../middle-worker/src/exam.js';

const MCQ = [
  { id: 'q1', text: '2+2?', options: ['3', '4', '5', '6'], correct_index: 1, marks: 2, negative: 0.5 },
  { id: 'q2', text: 'Capital of BD?', options: ['Dhaka', 'Khulna', 'Rajshahi', 'Sylhet'], correct_index: 0, marks: 2, negative: 0.5 },
];

test('course exams keep subject / chapter / class grouping', () => {
  const doc = normalizeCourseExams({
    course_id: 'physics-101',
    groups: [
      { id: 'g1', title: 'Chapter 1 MCQ', subject_id: 'physics', subject_name: 'Physics', chapter: 'Motion', class_name: 'Class 9', mode: 'mcq', questions: MCQ },
      { id: 'g2', title: 'Chapter 1 Written', subject_id: 'physics', chapter: 'Motion', mode: 'offline', pdf_key: 'brand/course/exams/q.pdf' },
    ],
  });
  assert.equal(doc.groups.length, 2);
  assert.equal(doc.groups[0].subject_name, 'Physics');
  assert.equal(doc.groups[0].chapter, 'Motion');
  assert.equal(doc.groups[0].mode, 'mcq');
  assert.equal(doc.groups[1].mode, 'offline');
  assert.equal(findExamGroup(doc, 'g1').title, 'Chapter 1 MCQ');
});

test('MCQ questions keep exactly four options and a valid correct index', () => {
  const q = normalizeMcqQuestion({ text: 'Pick one', options: ['a', 'b'], correct_index: 9, marks: 3 }, 0);
  assert.equal(q.options.length, 4);
  assert.equal(q.correct_index, 3);
  assert.equal(q.marks, 3);
});

test('MCQ grading is instant and 100% server-side with negative marking', () => {
  const result = gradeMcq(MCQ, [1, 3], {});
  assert.equal(result.correct, 1);
  assert.equal(result.wrong, 1);
  assert.equal(result.unanswered, 0);
  assert.equal(result.max_marks, 4);
  assert.equal(result.total_marks, 1.5); // +2 correct, -0.5 wrong
  assert.equal(result.percent, 38);

  const blank = gradeMcq(MCQ, [null, undefined], {});
  assert.equal(blank.unanswered, 2);
  assert.equal(blank.total_marks, 0, 'an unanswered question is never penalised');
});

test('server timer locks started_at / deadline_at / grace_deadline_at and never resets on refresh', () => {
  const now = 1_000_000;
  const lock = buildSessionLock({ now, durationMins: 60, graceMins: 5, uploadGraceMin: 10 });
  assert.equal(lock.started_at, now);
  assert.equal(lock.deadline_at, now + 60 * 60 * 1000);
  assert.equal(lock.grace_deadline_at, now + (60 + 5 + 10) * 60 * 1000);
  assert.equal(lock.locked, true);

  const later = sessionTimeState(lock, now + 30 * 60 * 1000);
  assert.equal(later.phase, 'live');
  assert.equal(later.seconds_left, 30 * 60);

  assert.equal(sessionTimeState(lock, now + 30 * 60 * 1000).warning, 30);
  assert.equal(sessionTimeState(lock, now + 45 * 60 * 1000).warning, 15);
  assert.equal(sessionTimeState(lock, now + 59 * 60 * 1000).warning, 1);

  assert.equal(sessionTimeState(lock, now + 61 * 60 * 1000).phase, 'grace');
  assert.equal(sessionTimeState(lock, now + 100 * 60 * 1000).phase, 'expired');
});

test('live window end caps the deadline even for a long duration', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  const windowEnd = '2026-01-01T00:20:00Z';
  const lock = buildSessionLock({ now, durationMins: 120, graceMins: 0, uploadGraceMin: 0, liveWindowEnd: windowEnd });
  assert.equal(lock.deadline_at, Date.parse(windowEnd));
});

test('only the first official attempt counts for ranking; retakes are practice', () => {
  assert.equal(attemptMode(1, { hasOfficial: false }), 'official');
  assert.equal(attemptMode(2, { hasOfficial: true }), 'practice');
  assert.equal(countsForRanking({ official: true, status: 'submitted' }), true);
  assert.equal(countsForRanking({ official: false, status: 'submitted' }), false);
});

test('leaderboard picks the topper from official attempts only', () => {
  const ranking = buildRanking([
    { student_id: 'a', total_marks: 8, max_marks: 10, official: true, status: 'submitted', submitted_at: '2026-01-01T10:00:00Z' },
    { student_id: 'a', total_marks: 10, max_marks: 10, official: false, status: 'submitted', submitted_at: '2026-01-01T11:00:00Z' },
    { student_id: 'b', total_marks: 9, max_marks: 10, official: true, status: 'submitted', submitted_at: '2026-01-01T09:00:00Z' },
  ]);
  assert.equal(ranking.topper.student_id, 'b');
  assert.equal(ranking.leaderboard[0].rank, 1);
  assert.equal(ranking.leaderboard.length, 2);
});

test('analytics split by subject and by exam from official attempts', () => {
  const analytics = buildAnalytics([
    { exam_id: 'e1', subject_id: 's1', total_marks: 8, max_marks: 10, official: true, status: 'submitted' },
    { exam_id: 'e1', subject_id: 's1', total_marks: 6, max_marks: 10, official: true, status: 'submitted' },
    { exam_id: 'e1', subject_id: 's1', total_marks: 10, max_marks: 10, official: false, status: 'submitted' },
  ]);
  assert.equal(analytics.total_attempts, 2);
  assert.equal(analytics.exam_wise[0].id, 'e1');
  assert.equal(analytics.exam_wise[0].avg_percent, 70);
  assert.equal(analytics.subject_wise[0].id, 's1');
});

test('vision AI queue uses the primary + fallback models and no AI Gateway', () => {
  assert.equal(VISION_PRIMARY_MODEL, '@cf/meta/llama-4-scout-17b-16e-instruct');
  assert.equal(VISION_FALLBACK_MODEL, '@cf/meta/llama-3.2-11b-vision-instruct');
  assert.equal(EXAM_EVAL_QUEUE, 'edtech-exam-eval-queue');
  // Official queue limit: max_concurrency 8 + 3 retries, failures kept in `notify-dlq`.
  assert.equal(EXAM_EVAL_MAX_CONCURRENCY, 8);
  assert.equal(EXAM_EVAL_MAX_RETRIES, 3);
  assert.equal(EXAM_EVAL_DLQ, 'notify-dlq');

  const prompt = visionEvalPrompt({ examTitle: 'Physics', maxMarks: 20, rubric: 'Award 2 marks per step' });
  assert.match(prompt, /STRICT JSON/);
  const input = buildVisionEvalInput({ imageBase64List: ['data:image/png;base64,AAA'], prompt });
  assert.equal(input.image.length, 1);
  assert.equal(input.max_tokens, 1024);
});

test('vision evaluation JSON is parsed and clamped to the total marks', () => {
  const parsed = parseVisionEvaluation(
    'Here you go: {"total_marks": 25, "per_question": [{"question":"Q1","marks":10,"feedback":"ok"}], "explanation":"good"}',
    { maxMarks: 20 },
  );
  assert.equal(parsed.ok, true);
  assert.equal(parsed.total_marks, 20);
  assert.equal(parsed.per_question[0].marks, 10);
  assert.equal(parseVisionEvaluation('no json here').ok, false);
});

test('teacher manual override corrects a mis-read handwritten answer', () => {
  const attempt = { total_marks: 5, max_marks: 20, per_question: [], evaluation: { source: 'vision' } };
  const fixed = applyManualOverride(attempt, {
    totalMarks: 18,
    maxMarks: 20,
    perQuestion: [{ question: 'Q1', marks: 10, feedback: 'corrected' }],
    feedback: 'Handwriting mis-read by AI',
    by: 'teacher@example.com',
    now: Date.parse('2026-01-01T00:00:00Z'),
  });
  assert.equal(fixed.total_marks, 18);
  assert.equal(fixed.status, 'rechecked');
  assert.equal(fixed.rechecked, true);
  assert.equal(fixed.evaluation.source, 'manual_override');
  assert.equal(fixed.evaluation.overridden_by, 'teacher@example.com');
});

test('exam eval job carries the private image keys + rubric', () => {
  const job = buildExamEvalJob({
    brand: 'brand-1', courseId: 'course-1', examId: 'e1', studentId: 's1',
    imageKeys: ['brand-1/course-1/exams/e1/s1/p1.jpg'], maxMarks: 20, rubric: 'steps',
  });
  assert.equal(job.type, 'exam_eval');
  assert.equal(job.image_keys.length, 1);
  assert.equal(job.max_marks, 20);
});

