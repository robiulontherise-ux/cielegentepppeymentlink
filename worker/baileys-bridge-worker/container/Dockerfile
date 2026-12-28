FROM node:22-alpine AS builder
RUN apk add --no-cache git ca-certificates python3 make g++ libstdc++
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev --no-audit --no-fund
COPY index.js ./

FROM node:22-alpine
RUN apk add --no-cache ca-certificates libstdc++
WORKDIR /app
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/index.js ./index.js
ENV NODE_ENV=production
EXPOSE 8787
CMD ["node", "index.js"]
