#!/usr/bin/env bash
set -euo pipefail
set -m

cd "$(dirname "${BASH_SOURCE[0]}")"
root="$PWD"
pids=()
names=()
signals=()
build_dir=""

for tool in curl go node pnpm uv; do
  if ! command -v "$tool" >/dev/null; then
    printf 'Missing required command: %s\n' "$tool" >&2
    exit 1
  fi
done

cleanup() {
  local status=$? index pid remaining deadline
  trap - EXIT
  trap '' INT TERM

  for index in "${!pids[@]}"; do
    kill -s "${signals[index]}" -- "-${pids[index]}" 2>/dev/null || true
  done
  deadline=$((SECONDS + 8))
  while ((SECONDS < deadline)); do
    remaining=0
    for pid in "${pids[@]}"; do
      if kill -0 -- "-$pid" 2>/dev/null; then remaining=1; fi
    done
    if ((remaining == 0)); then break; fi
    sleep 0.25
  done
  for pid in "${pids[@]}"; do
    kill -KILL -- "-$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  done

  if [[ -n "$build_dir" ]]; then rm -rf -- "$build_dir"; fi
  exit "$status"
}

# Bash 3.2 on macOS treats empty arrays as unset with nounset enabled.
if ((BASH_VERSINFO[0] < 4)); then set +u; fi
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

start() {
  local signal="$1" name="$2"
  shift 2
  "$@" &
  pids+=("$!")
  names+=("$name")
  signals+=("$signal")
}

check_children() {
  local index status
  for index in "${!pids[@]}"; do
    if ! kill -0 "${pids[index]}" 2>/dev/null; then
      status=0
      wait "${pids[index]}" || status=$?
      printf '%s stopped (exit %s).\n' "${names[index]}" "$status" >&2
      exit 1
    fi
  done
}

load_go_env() {
  set -a
  source "$root/env/backend.env"
  set +a
}

uv sync --locked
pnpm --dir frontend install --frozen-lockfile

project_python="$(uv run --no-sync python -c 'import sys; print(sys.executable)')"
mlflow_url="$("$project_python" -c 'from services.agent.app.settings import agent_settings; print(agent_settings.mlflow_tracking_uri)')"
deadline=$((SECONDS + 180))
until curl --fail --silent --max-time 2 "${mlflow_url%/}/health" >/dev/null; do
  if ((SECONDS >= deadline)); then printf 'MLflow did not become ready.\n' >&2; exit 1; fi
  sleep 1
done

"$project_python" -m services.agent.register_prompts
build_dir="$(mktemp -d)"
(
  load_go_env
  cd "$root/services/backend"
  go run ./cmd/migrate
  go build -o "$build_dir/backend" ./cmd/server
)
start TERM "MCP server" "$project_python" -m services.mcp.app.main
start INT "Agent worker" "$project_python" -m services.agent.app.main

deadline=$((SECONDS + 90))
until "$project_python" -c '
import psycopg
from services.agent.app.settings import agent_settings

with psycopg.connect(agent_settings.system_database_url, connect_timeout=2) as connection:
    assert connection.execute(
        "SELECT 1 FROM dbos.queues WHERE name = %s", (agent_settings.queue_name,)
    ).fetchone()
' >/dev/null 2>&1; do
  check_children
  if ((SECONDS >= deadline)); then printf 'The DBOS queue did not become ready.\n' >&2; exit 1; fi
  sleep 1
done

run_backend() {
  load_go_env
  exec "$build_dir/backend"
}
start TERM "Go backend" run_backend
start INT "Frontend" pnpm --dir frontend dev --strictPort
printf 'Local workspace: http://127.0.0.1:5173\n'

while true; do
  check_children
  sleep 1
done
