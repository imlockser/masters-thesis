# Agent runtime

The Python worker runs `agent_workflow` on DBOS queue `agent` against
`agent_dbos_sys`. Its CLI uses the same Responses provider and tools.

## Configuration and startup

The worker and CLI read `env/agent.env` through Pydantic Settings.

| Variables | Purpose |
| --- | --- |
| `DBOS_APP_NAME`, `QUEUE_NAME`, `QUEUE_CONCURRENCY` | Use `energy-agent`, `agent`, and the desired global queue concurrency. |
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_HOST`, `POSTGRES_PORT` | Connect to the same DBOS database as the Go backend. The local database is `agent_dbos_sys`. |
| `LITELLM_BASE_URL`, `LITELLM_API_KEY`, `LLM_MODEL` | Responses API via LiteLLM, normally `http://127.0.0.1:4000/v1`. Set `LLM_MODEL=gpt-oss-120b`. The key must grant access to the model and MCP server. |
| `MCP_SERVER_URL` | LiteLLM's streamable MCP endpoint, normally `http://127.0.0.1:4000/mcp`. |
| `MAX_ROUNDS`, `LLM_MAX_OUTPUT_TOKENS` | ReAct round budget including the final round, and the generation budget per round. |
| `S3_ENDPOINT_URL`, `S3_BUCKET`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | SeaweedFS object storage. Use the existing credentials in `env/seaweedfs.env`. |
| `MLFLOW_TRACKING_URI`, `MLFLOW_PROMPT_ALIAS`, `MLFLOW_DBOS_EXPERIMENT`, `MLFLOW_CLI_EXPERIMENT` | Registry endpoint and alias for the three runtime prompts, and the worker and CLI trace experiments. |
| `BACKEND_RPC_URL`, `WORKER_CALLBACK_KEY` | Go backend origin and shared 64-character hexadecimal key for the `remember` callback. |

LiteLLM loads [litellm.yaml](../litellm.yaml). Set
`THESIS_MCP_UPSTREAM_URL=http://host.docker.internal:8000/mcp` in
`env/litellm.env` for the host-based [MCP server](mcp.md) on Docker Desktop.
The agent sends the gateway key in `x-litellm-api-key`.

Run from the repository root with the Compose infrastructure running:

```sh
uv sync
uv run -m services.agent.register_prompts
uv run -m services.mcp.app.main
```

In another terminal, start the worker. Apply the Go [application migrations](backend.md#configuration-and-migrations) before starting the backend.

```sh
uv run -m services.agent.app.main
```

For interactive use, run `uv run -m services.agent.app.cli`. The memory tool
requires a DBOS run created by the backend.

## DBOS contract

The workflow accepts four portable positional arguments: `query`, Responses
`history`, `conversation_id`, and `run_number`. Optional arguments override the
round and output-token limits. The Go backend maps the chat ID and user message ID
to `conversation_id` and `run_number`.

The durable stream `agent_events` uses `kind` values `round_started`,
`thinking`, `answer`, `tool_call`, and `failed`. Events include the round
and attempt ID. A resumed round can start a new attempt for the same round
number, so a consumer should replace provisional deltas for that round when it
sees a new attempt. The workflow result is `RunDone`, with `kind: "done"`,
new Responses `output` items, token usage, round count, and duration.

LLM rounds and tool calls are separately checkpointed. Artifact references
are scoped by conversation and use the run number and artifact number.
The backend persists the workflow result independently of SSE connections.
