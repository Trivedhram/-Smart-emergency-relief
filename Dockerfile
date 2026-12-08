# Stage 1: Build Vite React client
FROM node:22-alpine AS builder
WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY tsconfig.json vite.config.ts index.html ./
COPY src ./src
COPY server ./server
COPY tests ./tests
RUN npm run build

# Stage 2: Production runtime for Google Cloud Run
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080

COPY package*.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist
COPY server ./server
COPY src/engine ./src/engine
COPY src/shared ./src/shared
COPY tsconfig.json ./

EXPOSE 8080
CMD ["node", "./node_modules/tsx/dist/cli.mjs", "server/index.ts"]
