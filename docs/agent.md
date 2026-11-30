# Agent

The [agent service](../services/agent/app) uses OpenAI Responses streaming
through LiteLLM. It assembles the per-round prompt from MLflow, sends the
history and tool definitions, streams reasoning and answer deltas, and runs
requested tools between rounds. The last round in the budget has tools disabled.

## Tools and artifacts

The [tool registry](../services/agent/app/tools/__init__.py) has three local
tools: `query_table`, `plot_table`, and `remember`. The agent discovers the
thesis tools through the LiteLLM MCP Gateway and uses the gateway's tool names.

`Capabilities` validates artifact bindings and gives the model references to
published tables. The table protocol uses `schema.fields` and `data`, and MCP
tools can declare artifact kinds through `artifact_output` metadata. Outputs
without this metadata are stored as untyped artifacts. The thesis MCP service
currently returns its native domain schemas. `plot_table` publishes a
Vega-Lite specification against a compatible table. Artifact JSON is stored
in SeaweedFS under the conversation namespace, with idempotent writes.

`remember` submits the complete summary to the Go backend. The worker signs
the workflow ID and checkpointed step ID with a shared service key. The
backend resolves ownership from the stored run, checks the memory version,
and records a receipt so a replay can return the original saved version.

See [runtime configuration and DBOS contracts](agent-runtime.md) and the
[Go agent API](agent-api.md).
