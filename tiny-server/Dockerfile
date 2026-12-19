# Akron Tiny server for Railway (owner, 9 Dec 2026). Built from a staging folder made by deploy-railway.sh:
#   tiny-server/ (this folder) + electron/ (the router code train.mjs shares with the app).
# The model lives on the Railway volume mounted at /data (downloaded once, checked by SHA-256).
FROM node:22-bookworm-slim
ENV NODE_ENV=production TINY_GPU=off HOST=0.0.0.0 TINY_ELECTRON_DIR=/app/electron \
    TINY_DATA=/data/state TINY_MODEL=/data/models/MiniCPM5-2B-Q4_K_M.gguf TINY_PARALLEL=1
WORKDIR /app/tiny-server
COPY tiny-server/package.json tiny-server/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY tiny-server/ ./
COPY electron/ /app/electron/
# Runs as root: Railway mounts the volume root-owned (a non-root user could not write /data).
CMD ["node", "server.mjs"]
