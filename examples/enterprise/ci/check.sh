#!/bin/sh
# Example integration check. Run after migrations and the web build on a disposable CI database.
set -eu
export DATABASE_URL="${CASEPILOT_CI_DATABASE_URL:?}"
export REDIS_URL="${CASEPILOT_CI_REDIS_URL:?}"
export CASEPILOT_SEED_DEMO_DATA=false CASEPILOT_AI_MODE=mock CASEPILOT_AGENT_PROVIDER=mock
export CASEPILOT_E2E_ENTERPRISE_EXAMPLE=1
api_port=${CASEPILOT_CI_API_PORT:-8000}
web_port=${CASEPILOT_CI_WEB_PORT:-3000}
export CASEPILOT_E2E_API_URL="http://127.0.0.1:$api_port"
export CASEPILOT_E2E_BASE_URL="http://127.0.0.1:$web_port"
export CASEPILOT_WEB_ORIGIN="$CASEPILOT_E2E_BASE_URL"

# Exercise authorization, selection versions and both workbench tool adapters
# before starting the browser. Model transports are replaced by local fixtures.
.venv/bin/python -m pytest -q apps/api/tests/test_extensions.py apps/api/tests/test_extension_tools.py
.venv/bin/python -m pytest -q enterprise/tests/api/test_execution_tasks.py
pnpm --dir apps/web exec tsx --test ../../enterprise/web/tests/execution-tasks.test.ts

.venv/bin/python -m uvicorn casepilot_api.main:app --host 127.0.0.1 --port "$api_port" &
api_pid=$!
(cd apps/web && exec node node_modules/vinext/dist/cli.js start --hostname 127.0.0.1 --port "$web_port") &
web_pid=$!
trap 'kill "$api_pid" "$web_pid" 2>/dev/null || true' EXIT
for url in "$CASEPILOT_E2E_API_URL/health/ready" "$CASEPILOT_E2E_BASE_URL/workbench"; do
    curl --fail --silent --show-error --retry 15 --retry-delay 2 --retry-connrefused "$url" -o /dev/null
done
kill -0 "$api_pid" "$web_pid"
pnpm --dir apps/web exec playwright test e2e/enterprise-example.spec.ts
