// ExamSessionObject — one Durable Object per `${brand}|${course}|${exam}|${student}`.
//
// Anti-cheat server timer: the FIRST Start locks `started_at`, `deadline_at` and
// `grace_deadline_at` in Durable Object storage. A refresh / logout / device change reuses
// those exact timestamps (nothing is ever recomputed from localStorage). After the official
// attempt is submitted (or its window expires) the next Start becomes a practice retake.
//
// Online MCQ is graded instantly here (no AI). Offline PDF/OMR/written submissions are
// marked `queued` and evaluated by the separate `edtech-exam-eval-queue` consumer, which
// calls `recordEvaluation`. A teacher can always `overrideAttempt`.

import { DurableObject } from 'cloudflare:workers';
import { buildSessionLock, sessionTimeState, gradeMcq, applyManualOverride } from './exam.js';

const SESSION_KEY = 'session';
const ATTEMPT_PREFIX = 'attempt:';

export class ExamSessionObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
  }

  // Locks (or reuses) the session timer. Returns the official/practice flag + time state.
  async startSession(meta = {}) {
    const now = Date.now();
    const session = await this.ctx.storage.get(SESSION_KEY);
    if (session) {
      const state = sessionTimeState(session, now);
      // Reuse the SAME lock on refresh while the official attempt is still open.
      if (session.official && !session.official_submitted && !session.submitted && state.phase !== 'expired') {
        return { ok: true, reused: true, official: true, attempt: session.attempt, session, time_state: state };
      }
    }
    const attemptNumber = (Number(session?.attempt) || 0) + 1;
    const official = attemptNumber === 1;
    const lock = buildSessionLock({
      now,
      durationMins: meta.duration_mins,
      graceMins: meta.grace_mins,
      uploadGraceMin: meta.upload_grace_min,
      // The live window only caps the OFFICIAL attempt; retakes are free practice.
      liveWindowEnd: official ? meta.live_window_end : '',
    });
    const next = {
      brand: String(meta.brand || ''),
      course_id: String(meta.course_id || ''),
      exam_id: String(meta.exam_id || ''),
      student_id: String(meta.student_id || ''),
      student_name: String(meta.student_name || ''),
      student_email: String(meta.student_email || ''),
      mode: String(meta.mode || 'mcq'),
      attempt: attemptNumber,
      official,
      official_submitted: Boolean(session?.official_submitted),
      submitted: false,
      ...lock,
      created_at: new Date(now).toISOString(),
    };
    await this.ctx.storage.put(SESSION_KEY, next);
    return { ok: true, reused: false, official, attempt: attemptNumber, session: next, time_state: sessionTimeState(next, now) };
  }

  async getSession() {
    const session = await this.ctx.storage.get(SESSION_KEY);
    if (!session) return null;
    return { session, time_state: sessionTimeState(session, Date.now()) };
  }

  // Instant server-side MCQ grading. Never runs AI.
  async submitMcq({ answers = [], questions = [], negative_mark = 0 } = {}) {
    const session = await this.ctx.storage.get(SESSION_KEY);
    if (!session) return { ok: false, error: 'session_not_started' };
    const state = sessionTimeState(session, Date.now());
    if (state.phase === 'expired') return { ok: false, error: 'session_expired' };
    if (session.submitted) return { ok: false, error: 'already_submitted', attempt: session.attempt };
    const grade = gradeMcq(questions, answers, { negativeMark: negative_mark });
    const attemptId = `${session.exam_id}|${session.student_id}|${session.attempt}`;
    const record = {
      attempt_id: attemptId,
      ...session,
      ...grade,
      status: 'submitted',
      submitted_at: new Date().toISOString(),
      official: session.official,
      source: 'mcq_instant',
    };
    await this.ctx.storage.put(`${ATTEMPT_PREFIX}${attemptId}`, record);
    await this.ctx.storage.put(SESSION_KEY, {
      ...session,
      submitted: true,
      official_submitted: session.official ? true : session.official_submitted,
      submitted_at: record.submitted_at,
    });
    return { ok: true, attempt: record, grade };
  }

  // Offline PDF/OMR/written: store the private image keys and mark the attempt queued.
  async submitOffline({ image_keys = [], submission_id = '' } = {}) {
    const session = await this.ctx.storage.get(SESSION_KEY);
    if (!session) return { ok: false, error: 'session_not_started' };
    const state = sessionTimeState(session, Date.now());
    if (state.phase === 'expired') return { ok: false, error: 'session_expired' };
    if (session.submitted) return { ok: false, error: 'already_submitted', attempt: session.attempt };
    const attemptId = `${session.exam_id}|${session.student_id}|${session.attempt}`;
    const record = {
      attempt_id: attemptId,
      ...session,
      status: 'queued',
      submission_id: String(submission_id || attemptId),
      image_keys: Array.isArray(image_keys) ? image_keys.slice(0, 10) : [],
      submitted_at: new Date().toISOString(),
      official: session.official,
      source: 'vision_queue',
    };
    await this.ctx.storage.put(`${ATTEMPT_PREFIX}${attemptId}`, record);
    await this.ctx.storage.put(SESSION_KEY, {
      ...session,
      submitted: true,
      official_submitted: session.official ? true : session.official_submitted,
      submitted_at: record.submitted_at,
    });
    return { ok: true, attempt: record, attempt_id: attemptId };
  }

  // Queue consumer (or a teacher recheck) writes the evaluation back here.
  async recordEvaluation({ attempt_id = '', total_marks = 0, max_marks = 0, per_question = [], explanation = '', source = 'vision_ai', status = 'evaluated', model = '' } = {}) {
    const key = `${ATTEMPT_PREFIX}${attempt_id}`;
    const record = await this.ctx.storage.get(key);
    if (!record) return { ok: false, error: 'attempt_not_found' };
    const updated = {
      ...record,
      total_marks: Number(total_marks) || 0,
      max_marks: Number(max_marks) || Number(record.max_marks) || 0,
      per_question: Array.isArray(per_question) ? per_question : [],
      explanation: String(explanation || '').slice(0, 4000),
      evaluation: { source, model: String(model || ''), at: new Date().toISOString() },
      status,
    };
    await this.ctx.storage.put(key, updated);
    return { ok: true, attempt: updated };
  }

  // Teacher / admin Manual Override / Recheck.
  async overrideAttempt({ attempt_id = '', totalMarks = 0, maxMarks = 0, perQuestion = [], feedback = '', by = '' } = {}) {
    const key = `${ATTEMPT_PREFIX}${attempt_id}`;
    const record = await this.ctx.storage.get(key);
    if (!record) return { ok: false, error: 'attempt_not_found' };
    const updated = applyManualOverride(record, { totalMarks, maxMarks, perQuestion, feedback, by });
    await this.ctx.storage.put(key, updated);
    return { ok: true, attempt: updated };
  }

  async getAttempt({ attempt_id = '' } = {}) {
    const record = await this.ctx.storage.get(`${ATTEMPT_PREFIX}${attempt_id}`);
    return record || null;
  }

  async listAttempts() {
    const map = await this.ctx.storage.list({ prefix: ATTEMPT_PREFIX });
    return [...map.values()].sort((a, b) => Date.parse(b?.submitted_at || 0) - Date.parse(a?.submitted_at || 0));
  }

}

export default { ExamSessionObject };

