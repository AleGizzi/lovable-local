# Lovable Local — app image. Pair with docker-compose.yml for a bundled Ollama.
# Stage 1: build the builder UI
FROM node:20-alpine AS webbuild
ENV NODE_OPTIONS=--dns-result-order=ipv4first
WORKDIR /build
COPY web/package.json ./
RUN npm install --no-audit --no-fund --silent
COPY web/ ./
RUN npm run build

# Stage 2: runtime — needs git (per-project repos) and npm (template installs)
FROM node:20-alpine
ENV NODE_OPTIONS=--dns-result-order=ipv4first \
    PORT=3939 \
    PREVIEW_PORT_RANGE=4100-4199 \
    LLM_BASE_URL=http://ollama:11434/v1
RUN apk add --no-cache git

WORKDIR /app

# server deps
COPY server/package.json server/tsconfig.json ./server/
RUN cd server && npm install --no-audit --no-fund --silent
COPY server/src ./server/src

# template with pre-installed node_modules (copied into each new project)
COPY template/package.json ./template/
RUN cd template && npm install --no-audit --no-fund --silent
COPY template/ ./template/

# built UI, served by the orchestrator at :3939
COPY --from=webbuild /build/dist ./web/dist

EXPOSE 3939 4100-4199
VOLUME ["/app/workspace", "/app/data"]

CMD ["npm", "--prefix", "server", "start"]
