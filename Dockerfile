# One image for the API, the worker and the dashboard. Start it with
# `api`, `worker`, `web` or `smee` (see docker/entrypoint.sh), or let
# docker-compose.yml start all of them.
#
# Based on the official Playwright image: its browsers match @playwright/test
# in package-lock.json, so keep the tag in step with that version.
ARG PLAYWRIGHT_IMAGE=mcr.microsoft.com/playwright:v1.65.1-noble

# ---- build: install every workspace and build the dashboard ----
FROM ${PLAYWRIGHT_IMAGE} AS build
WORKDIR /app
# better-sqlite3 compiles itself when no prebuilt binary matches this Node version.
RUN apt-get update \
  && apt-get install -y --no-install-recommends build-essential \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/demo/package.json apps/demo/
COPY apps/web/package.json apps/web/
COPY packages/db/package.json packages/db/
COPY packages/engine/package.json packages/engine/
COPY packages/review/package.json packages/review/
COPY packages/shared/package.json packages/shared/
RUN npm ci --no-audit --no-fund

COPY . .
# Next.js fixes its /api/* proxy at build time; in compose the API is "api".
ARG API_URL=http://api:3000
RUN API_URL=${API_URL} npm run build -w @qa/web

# ---- run ----
FROM ${PLAYWRIGHT_IMAGE}
WORKDIR /app

# The worker calls Claude Code headless (claude -p).
RUN npm install -g @anthropic-ai/claude-code --allow-scripts=@anthropic-ai/claude-code --no-audit --no-fund \
  && npm cache clean --force

# The API and worker run TypeScript from source with tsx, so the whole
# workspace (with dev dependencies) comes along.
COPY --from=build --chown=pwuser:pwuser /app /app
COPY --chown=pwuser:pwuser docker/entrypoint.sh /usr/local/bin/verdictqa
# The worker creates runs/ and test-results/ next to the code, so the app user owns /app itself.
RUN chmod +x /usr/local/bin/verdictqa \
  && mkdir -p /app/data && chown pwuser:pwuser /app /app/data

ENV NODE_ENV=production \
  # Claude Code keeps its login on the data volume, so it survives restarts.
  CLAUDE_CONFIG_DIR=/app/data/claude

USER pwuser
VOLUME /app/data
EXPOSE 3000 3001
ENTRYPOINT ["verdictqa"]
CMD ["api"]
