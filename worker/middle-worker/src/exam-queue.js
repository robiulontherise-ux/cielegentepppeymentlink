// `edtech-exam-eval-queue` consumer — the SEPARATE Vision AI evaluation queue.
//
// A student's "Submit & Evaluate" enqueues an `exam_eval` job; this consumer reads the
// private answer-sheet images from R2 (`socialagent-exam-files`), calls the Workers AI
// vision model and writes the marks back into the student's ExamSessionObject.
//
// Model order: primary `@cf/meta/llama-4-scout-17b-16e-instruct`; on 429 / error it falls
// back to `@cf/meta/llama-3.2-11b-vision-instruct`. No AI Gateway is used. A failure is
// retried (queue max_retries = 3) and finally lands in the DLQ, so thousands of submissions
// never crash the Worker.

import {
  VISION_PRIMARY_MODEL,
  VISION_FALLBACK_MODEL,
  visionEvalPrompt,
  buildVisionEvalInput,
  parseVisionEvaluation,
  applyOfflineNegativeMarking,
} from './exam.js';
import { upsertExamResult } from './exam-results.js';

function examStub(env, job) {
  if (!env?.EXAM_SESSION || typeof env.EXAM_SESSION.idFromName !== 'function') return null;
  const name = `${job.brand}|${job.course_id}|${job.exam_id}|${job.student_id}`;
  const id = env.EXAM_SESSION.idFromName(name);
  return env.EXAM_SESSION.get(id);
}

function bytesToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function readImages(env, keys) {
  const bucket = env?.EXAM_FILES;
  if (!bucket || typeof bucket.get !== 'function') return [];
  const images = [];
  for (const key of Array.isArray(keys) ? keys : []) {
    try {
      const object = await bucket.get(key);
      if (!object) continue;
      images.push(bytesToBase64(await object.arrayBuffer()));
    } catch {
      // A missing object is skipped; the model still grades what is visible.
    }
  }
  return images;
}

// Runs the primary model and falls back to the lighter vision model on any error.
export async function runVisionEval(env, job) {
  const prompt = visionEvalPrompt({
    examTitle: job.exam_title,
    examType: job.exam_type || 'offline_cq',
    maxMarks: job.max_marks,
    rubric: job.rubric,
    questionPdfUrl: job.question_pdf_url,
    hasIdealAnswerPdf: Boolean(job.ideal_answer_key),
  });
  const images = await readImages(env, job.image_keys);
  const input = buildVisionEvalInput({ imageBase64List: images, prompt });
  let model = VISION_PRIMARY_MODEL;
  let result;
  try {
    result = await env.AI.run(model, input);
  } catch (error) {
    model = VISION_FALLBACK_MODEL;
    result = await env.AI.run(model, input);
  }
  return { model, result, imageCount: images.length };
}

export async function handleExamEvalQueue(batch, env) {
  for (const message of batch.messages) {
    const job = message.body || {};
    try {
      if (job.type !== 'exam_eval' || !env?.AI) {
        message.ack();
        continue;
      }
      const { model, result } = await runVisionEval(env, job);
      const parsed = parseVisionEvaluation(result, { maxMarks: job.max_marks });
      if (!parsed.ok) {
        message.retry();
        continue;
      }
      // Deterministic negative marking in pure code (NO AI math). Forced 0 for offline_cq.
      const graded = applyOfflineNegativeMarking(parsed, {
        examType: job.exam_type || 'offline_cq',
        maxMarks: parsed.max_marks || job.max_marks,
        negativeEnabled: job.negative_enabled,
        negativeRule: job.negative_rule,
        negativeMark: job.negative_mark,
        negativeWrongCount: job.negative_wrong_count,
        negativePenaltyMarks: job.negative_penalty_marks,
      });
      const attemptId = `${job.exam_id}|${job.student_id}|${job.attempt || 1}`;
      const stub = examStub(env, job);
      let attempt = null;
      if (stub) {
        const recorded = await stub.recordEvaluation({
          attempt_id: attemptId,
          exam_type: job.exam_type || 'offline_cq',
          total_marks: graded.total_marks,
          raw_marks: graded.raw_marks,
          max_marks: graded.max_marks,
          correct_count: graded.correct_count,
          wrong_count: graded.wrong_count,
          skipped_count: graded.skipped_count,
          negative_deducted: graded.negative_deducted,
          negative_rule: graded.negative_rule,
          negative_rule_label: graded.negative_rule_label,
          per_question: graded.per_question,
          explanation: parsed.explanation,
          source: 'vision_ai',
          status: 'evaluated',
          model,
        });
        attempt = recorded?.attempt || null;
      }
      // Mirror into the ranking aggregate (idempotent by attempt_id).
      await upsertExamResult(env, {
        brand: job.brand,
        courseId: job.course_id,
        examId: job.exam_id,
        attempt: attempt || {
          attempt_id: attemptId,
          student_id: job.student_id,
          subject_id: job.subject_id || '',
          exam_type: job.exam_type || 'offline_cq',
          official: Boolean(job.official),
          status: 'evaluated',
          total_marks: graded.total_marks,
          max_marks: graded.max_marks,
          correct_count: graded.correct_count,
          wrong_count: graded.wrong_count,
          skipped_count: graded.skipped_count,
          negative_deducted: graded.negative_deducted,
          negative_rule_label: graded.negative_rule_label,
          submitted_at: new Date().toISOString(),
        },
      });
      message.ack();
    } catch {
      // Retried up to the queue's max_retries (3), then routed to the DLQ.
      message.retry();
    }
  }
}

export default { handleExamEvalQueue, runVisionEval };
