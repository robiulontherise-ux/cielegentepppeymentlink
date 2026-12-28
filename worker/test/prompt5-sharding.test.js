import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AI_TEXT_QUEUES,
  AI_VOICE_QUEUES,
  buildTranscriptJob,
  queueNameForJob,
  shardIndex,
} from '../shared/aiQueues.js';
import { examQueueFor, examShardIndex, EXAM_EVAL_QUEUES } from '../middle-worker/src/exam.js';

test('Prompt 5 queue counts and deterministic FNV routing are stable', () => {
  assert.equal(AI_TEXT_QUEUES.length, 6);
  assert.equal(AI_VOICE_QUEUES.length, 10);
  const job = { brand: '12-000001', sender_id: 'chat-42' };
  assert.equal(shardIndex({ brandCode: job.brand, chatId: job.sender_id, count: 6 }), shardIndex({ brandCode: job.brand, chatId: job.sender_id, count: 6 }));
  assert.equal(queueNameForJob(job), AI_TEXT_QUEUES[shardIndex({ brandCode: job.brand, chatId: job.sender_id, count: 6 })]);
  assert.equal(queueNameForJob({ ...job, audio_base64: 'AQID' }), AI_VOICE_QUEUES[shardIndex({ brandCode: job.brand, chatId: job.sender_id, count: 10 })]);
});

test('voice transcript permanently drops raw audio before text queue', () => {
  const next = buildTranscriptJob({ brand: '12-000001', sender_id: 'c1', audio_base64: 'secret-audio' }, 'hello');
  assert.equal(next.audio_base64, '');
  assert.equal(Object.values(next).includes('secret-audio'), false);
});

test('exam evaluation has eight deterministic shards and binding fallback', () => {
  assert.equal(EXAM_EVAL_QUEUES.length, 8);
  const job = { brand: '12-000001', exam_id: 'exam-1', student_id: 'student-1' };
  assert.equal(examShardIndex(job), examShardIndex(job));
  const bindings = Object.fromEntries(EXAM_EVAL_QUEUES.map((_, i) => [`EXAM_EVAL_${i}`, { id: i }]));
  assert.equal(examQueueFor(bindings, job).id, examShardIndex(job));
});
