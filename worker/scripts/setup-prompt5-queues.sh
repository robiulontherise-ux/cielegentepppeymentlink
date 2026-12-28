#!/usr/bin/env bash
set -euo pipefail

# Idempotently creates all 24 Prompt 5 sharded Cloudflare Queues + DLQs.
# Run once with CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID exported (or `wrangler login`).
#
#   bash worker/scripts/setup-prompt5-queues.sh

create_queue() {
  local name="$1"
  echo "→ Ensuring queue: ${name}"
  if output="$(npx --yes wrangler@4 queues create "${name}" 2>&1)"; then
    echo "  created: ${name}"
  elif echo "${output}" | grep -qiE "already exists|duplicate|10002"; then
    echo "  exists:  ${name}"
  else
    echo "  FAILED:  ${name}"
    echo "${output}"
    exit 1
  fi
}

# Dead-letter queues first
create_queue "social-agent-ai-dlq"
create_queue "notify-dlq"

# 6 AI text shards
for i in 0 1 2 3 4 5; do
  create_queue "ai-text-${i}"
done

# 10 AI voice shards
for i in 0 1 2 3 4 5 6 7 8 9; do
  create_queue "ai-voice-${i}"
done

# 8 Exam evaluation shards
for i in 0 1 2 3 4 5 6 7; do
  create_queue "exam-eval-${i}"
done

echo "✅ All Prompt 5 queues and DLQs are ready."
