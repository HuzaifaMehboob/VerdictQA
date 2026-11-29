#!/bin/sh
# Starts one part of VerdictQA. Anything else runs as a command, for example
#   docker compose run --rm worker claude          (log Claude Code in once)
#   docker compose exec api npm run credentials -w apps/api -- set JIRA_API_TOKEN
set -e
cd /app

case "$1" in
  api)
    # Opening the database applies pending migrations.
    cd apps/api && exec /app/node_modules/.bin/tsx src/main.ts
    ;;
  worker)
    cd apps/api && exec /app/node_modules/.bin/tsx src/worker.ts
    ;;
  mcp)
    # MCP over stdio: docker compose exec -T api verdictqa mcp
    cd apps/api && exec /app/node_modules/.bin/tsx src/mcp.ts
    ;;
  smee)
    cd apps/api && exec /app/node_modules/.bin/tsx src/smee.ts
    ;;
  web)
    exec /app/node_modules/.bin/next start apps/web -p "${WEB_PORT:-3001}"
    ;;
  *)
    exec "$@"
    ;;
esac
