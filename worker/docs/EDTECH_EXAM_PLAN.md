# EdTech Online Exam + AI খাতা চেকিং — প্ল্যান (কোড এখনো ইমপ্লিমেন্ট হয়নি)

> অবস্থা: **শুধু প্ল্যান ও স্কিমা প্লেসহোল্ডার**। এই ধাপে Worker কোডে কোনো MCQ রানার,
> Cloudflare Queue consumer বা Workers AI কল যোগ করা হয়নি। বর্তমানে শুধু exam PDF
> মেটাডেটা (`course:{brand}:{course_id}` → `exam.*`) এবং ভবিষ্যতের হুক/স্কিমা রাখা হয়েছে।

---

## ০) এখন যা তৈরি আছে (foundation)

| জিনিস | KV / DO key | নোট |
|---|---|---|
| Course access page | `course:{brand_unique_code}:{course_id}` | ভিডিও (Stream `video_uid` / R2 `video_url`), `video_serial`, live class schedule, exam PDF metadata, 1-time Telegram invite |
| Course index | `courses_index:{brand_unique_code}` | `[course_id, ...]` |
| Exam PDF (R2) | `nc-sites/{brand}/docs/{uuid}.pdf` | Middle Worker `/api/nc/v1/admin/upload` (PDF ≤ 10 MB) |
| Exam metadata | `course.exam.available_window_hours / duration_mins / grace_mins` | টিচার সেট করে |
| Placeholder | `course.exam.mcq_enabled = false`, `course.exam.ai_check_queue = ''` | ভবিষ্যতের হুক |
| Customer access | DO `${brand_unique_code}:${email}` → `access_list[{ course_id, item_type, status, expires_at, invoice_id, tg_used }]` | `status === "active"` না হলে `/account/course/:course_id` → 403 Locked |
| Customer orders | একই DO → `orders_list[{ invoice_id, item_type, amount, status, course_id }]` | `/account/orders` |

Exam access যাচাই হয় এই চেইনে (কোনো নতুন shared secret ছাড়াই):
`Client Worker /account/course/:id` → `Middle Worker /api/nc/v1/account/course/:id`
(JWT যাচাই) → `authworker /api/auth/nc/access?brand=..&course_id=..` (একই JWT আবার যাচাই)
→ `NoCodeAuthObject.access_list`।

---

## ১) Online MCQ (Google Form-এর মতো)

### টিচার ফ্লো (admin)
1. `/account/course/:course_id` এর অ্যাডমিন সেকশনে নতুন ব্লক: **MCQ Exam**।
2. টিচার প্রশ্ন যোগ করবে: `question`, `options[2..6]`, `correct_index`, `marks` (default 1),
   এবং `exam_window_hours`, `duration_mins`, `grace_mins`।
3. সঠিক উত্তর (`correct_index`) **কখনো ব্রাউজারে বা Client Worker-এর HTML-এ যাবে না**।
   প্রশ্ন সেট KV-তে আলাদা কী-তে রাখতে হবে: `exam_mcq:{brand}:{course_id}` →
   `{ questions: [{ id, question, options[], marks }], answer_key: { [question_id]: correct_index }, updated_at }`।
   পাবলিক/স্টুডেন্ট API শুধু `questions` (answers ছাড়া) রিটার্ন করবে।

### স্টুডেন্ট ফ্লো
1. `/account/course/:course_id` → `Start Exam` বাটন।
2. `POST /api/nc/v1/account/exam/:course_id/start`
   - JWT যাচাই + `access_list[course_id].status === "active"` যাচাই।
   - DO-তে লক: `exam_state:{course_id}` → `{ started_at, expires_at = started_at + duration_mins + grace_mins, window_ends_at }`।
   - একবার `started_at` সেট হলে আর বদলাবে না (রিফ্রেশে টাইমার চলবে)।
3. স্টুডেন্ট শুধু অপশন সিলেক্ট করবে (উত্তর ব্রাউজারে রাখা যাবে, কিন্তু সঠিক উত্তর নয়)।
4. `POST /api/nc/v1/account/exam/:course_id/submit` → `{ answers: { question_id: option_index } }`
   - Worker-ই `answer_key` দিয়ে মিলিয়ে নম্বর বের করবে (ক্লায়েন্টের দেওয়া নম্বর কখনো বিশ্বাস করবে না)।
   - `grace_mins` পার হলে late submission: `status: "late"` + `late_by_mins` রেকর্ড হবে।
5. ফলাফল DO-তে: `exam_results:{course_id}` → `{ score, total, answers, submitted_at, status }`।
6. স্টুডেন্ট `/account/results`-এ দেখবে (একই DO `exam_results` থেকে)।

### নিরাপত্তা নিয়ম
- `correct_index` কখনো `posts_index`, `course` record বা Client Worker bundle-এ রাখা যাবে না।
- Client Worker শুধু proxy করবে (`/account/api/...`), `WORKER_API_KEY` বা JWT ব্রাউজার স্ক্রিপ্টে যাবে না।
- প্রতি `course_id` + `email`-এ একটি `started_at` (DO key), যাতে টাইমার রিসেট করা না যায়।


---

## ২) Written / PDF Exam (খাতার ছবি / PDF)

### Start লক
1. `POST /api/nc/v1/account/exam/:course_id/start` (MCQ-এর মতোই) DO-তে:
   `exam_state:{course_id}` → `{ started_at, window_ends_at, duration_mins, grace_mins }`।
2. `available_window_hours` শেষ হলে `start` → 403 `WINDOW_CLOSED`।
3. `started_at + duration_mins + grace_mins` পার হলে submit শুধু `late` হিসেবে গ্রহণ হবে।

### খাতা আপলোড
1. স্টুডেন্ট খাতার ছবি/PDF আপলোড করবে:
   `POST /api/nc/v1/account/exam/:course_id/answers` (multipart) →
   R2 `nc-sites/{brand}/answers/{course_id}/{uuid}.{jpg|png|webp|pdf}`।
2. `exam_submission:{course_id}` → `{ files: [{ key, url, mime, size }], submitted_at, status: "queued" }`।

### "Check My Exam & Give Result"
1. স্টুডেন্ট বাটনে ক্লিক → `POST /api/nc/v1/account/exam/:course_id/check`।
2. Worker একটি **Cloudflare Queue** message পাঠাবে:
   ```json
   {
     "type": "exam_ai_check",
     "brand_unique_code": "...",
     "course_id": "...",
     "email": "...",
     "files": ["nc-sites/.../answers/....pdf"],
     "rubric": { "total_marks": 100, "instructions": "..." }
   }
   ```
   নতুন binding (এখনো যোগ করা হয়নি): `[[queues.producers]] binding = "EXAM_QUEUE"` +
   `[[queues.consumers]] queue = "exam-check"`.
3. Queue consumer Worker-এ Workers AI:
   ```js
   const ai = await env.AI.run('@cf/google/gemma-4-26b-a4b-it', {
     messages: [{ role: 'user', content: [
       { type: 'text', text: rubricPrompt },
       { type: 'image_url', image_url: { url: signedUrl } },
     ]}],
   });
   ```
   (binding: `[[ai]] binding = "AI"`, মডেল নাম শুধু এখানেই কনফিগার হবে)
4. ফলাফল DO-তে: `exam_results:{course_id}` →
   `{ marks, total, feedback, per_question: [...], checked_at, model: '@cf/google/gemma-4-26b-a4b-it' }`।
5. স্টুডেন্ট `/account/results`-এ মার্কস + ফিডব্যাক দেখবে; `status: "checked"`।

### খরচ ও সীমা
- AI কল শুধু একবার: `exam_results.status === "checked"` হলে আবার queue করা যাবে না।
- বড় PDF: PDF → image render আলাদা Queue consumer Worker-এ করা ভালো (Worker bundle হালকা রাখতে)।
- প্রতি সাবমিশনে সর্বোচ্চ ফাইল সংখ্যা (e.g. 10) ও সাইজ (e.g. 10 MB) সীমা।

---

## ৩) ভবিষ্যতে যোগ হবে এমন binding / স্কিমা (এখনো নেই)

```toml
# worker/middle-worker/wrangler.toml (ভবিষ্যতে)
[[queues.producers]]
binding = "EXAM_QUEUE"
queue = "exam-check"

[[ai]]
binding = "AI"
```

```js
// NoCodeAuthObject (authworker) — ভবিষ্যতের DO keys
// exam_state:{course_id}      -> { started_at, window_ends_at, duration_mins, grace_mins }
// exam_submission:{course_id} -> { files: [...], submitted_at, status: 'queued'|'checking'|'checked' }
// exam_results:{course_id}    -> { marks, total, feedback, per_question: [...], checked_at, model }
```

```js
// BRAND_KV (middle-worker) — ভবিষ্যতের কী
// exam_mcq:{brand}:{course_id} -> { questions: [{ id, question, options[], marks }], answer_key: { [id]: index } }
```

---

## ৪) ধাপে ধাপে বাস্তবায়ন অর্ডার (পরবর্তী কাজ)

1. `exam_mcq` KV schema + admin API (প্রশ্ন আপলোড, answer key সার্ভার-অনলি)।
2. `exam_state` DO লক + `start`/`submit` API + টাইমার (window/duration/grace)।
3. `/account/exams` ও `/account/results` পেজে আসল ডেটা (এখন প্লেসহোল্ডার)।
4. খাতা আপলোড (R2 answers) + `exam_submission` DO key।
5. `EXAM_QUEUE` producer/consumer + `AI` binding + Workers AI prompt/rubric।
6. রেজাল্ট নোটিফিকেশন (Email Service আলাদা কাজ — এই কাজে স্পর্শ করা হয়নি)।

> নোট: এই প্ল্যানে Email Service বা Marketplace কিছুই বদলানো হয়নি, এবং কোনো
> token/secret কোড বা ডকুমেন্টে রাখা হয়নি।
