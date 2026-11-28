# syntax=docker/dockerfile:1.7
# SYNTHESIS — API + web app image. The local inference service uses the same image
# with a different command (see infrastructure/docker-compose.yml).
FROM node:22-bookworm-slim AS build
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY services/api/package.json services/api/
COPY services/local-inference/package.json services/local-inference/
COPY packages/schemas/package.json packages/schemas/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @synthesis/web build && pnpm --filter @synthesis/api build

FROM node:22-bookworm-slim AS runtime
# ffmpeg: temporal video engine · python3: code sandbox · util-linux: prlimit/unshare
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg python3 python3-venv util-linux ca-certificates tini \
 && rm -rf /var/lib/apt/lists/* \
 && python3 -m venv /opt/sandbox \
 && /opt/sandbox/bin/pip install --no-cache-dir numpy sympy pandas matplotlib
WORKDIR /app
COPY --from=build /app /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    SYNTHESIS_DATA_DIR=/data \
    WEB_DIST=/app/apps/web/dist \
    EVAL_DATASETS_DIR=/app/evaluations/datasets \
    SANDBOX_PYTHON=/opt/sandbox/bin/python
RUN mkdir -p /data && chown -R node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8787
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "services/api/dist/main.js"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s CMD node -e "fetch('http://127.0.0.1:8787/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
