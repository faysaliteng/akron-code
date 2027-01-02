# syntax=docker/dockerfile:1
# Akron Server (roadmap Phase 7): the headless Akron runtime for your own VPS or cloud box.
# It runs `akron daemon` with the remote server and the task API, so the desktop app can hand it
# chats and automations and close the lid. Build from the repository root:
#   docker build -f docker/akron-server/Dockerfile -t akron-server .
# No key, token or password is baked into the image: the server makes its own token and key pair on
# first start (in the /data volume), and provider keys arrive sealed from the app.

FROM node:22-bookworm-slim AS build
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
# Production packages only. Install scripts are skipped (the desktop postinstall needs files the
# server does not ship), then run for the few native or downloaded parts the agent uses.
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
 && npm rebuild node-pty @vscode/ripgrep esbuild \
 && npm cache clean --force
# The video tools: our own FFmpeg for this system, checked against scripts/ffmpeg/builds.json.
COPY scripts/vendor-ffmpeg.js /app/scripts/
COPY scripts/lib/tar-bin.js /app/scripts/lib/
COPY scripts/ffmpeg/builds.json /app/scripts/ffmpeg/
RUN node scripts/vendor-ffmpeg.js

FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends git openssh-client ca-certificates tini \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --gid 10001 akron \
 && useradd --uid 10001 --gid akron --create-home --home-dir /home/akron --shell /bin/bash akron \
 && mkdir -p /data /workspace \
 && chown akron:akron /data /workspace
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/vendor/runtimes/ffmpeg ./vendor/runtimes/ffmpeg
COPY package.json ./
COPY bin/ ./bin/
COPY electron/ ./electron/
COPY swoopdive/ ./swoopdive/
COPY resources/skills/ ./resources/skills/
RUN ln -s /app/bin/akron.js /usr/local/bin/akron && chmod 0755 /app/bin/akron.js

# Inside the container the server listens on all interfaces so the port can be published; the
# compose example publishes it on 127.0.0.1 only (put a TLS reverse proxy in front for the internet).
ENV NODE_ENV=production \
    AUTOBOT_HOME=/data \
    AKRON_SERVER_HOST=0.0.0.0 \
    AKRON_SERVER_PORT=9478 \
    AKRON_SERVER_MAX_STEPS=60 \
    AKRON_SERVER_CONCURRENCY=2
USER akron
WORKDIR /workspace
VOLUME ["/data", "/workspace"]
EXPOSE 9478
# An authenticated call to the server's own /v1/server/info with its own token (no open endpoint).
HEALTHCHECK --interval=30s --timeout=6s --start-period=20s --retries=3 \
  CMD ["node", "/app/bin/akron.js", "server", "health"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "/app/bin/akron.js", "daemon", "start", "--foreground"]
