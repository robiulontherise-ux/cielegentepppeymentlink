FROM node:22-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g wrangler@4 --no-audit --no-fund

WORKDIR /app
COPY server.mjs ./server.mjs

RUN mkdir -p /workspace && chown -R node:node /app /workspace

USER node
ENV NODE_ENV=production
ENV PORT=8090
ENV SANDBOX_WORKSPACE=/workspace

EXPOSE 8090
CMD ["node", "server.mjs"]
