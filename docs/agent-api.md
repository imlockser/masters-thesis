# Agent API

The Go backend exposes `SendMessage` over `POST /rpc`, followed by an
authenticated SSE stream at `GET /agent/runs/{run_id}/events`. Both handlers
check the caller's ZITADEL role and chat ownership before accessing a run.

## Submission

Call `SendMessage` with a UUID `request_id`, a UUID `chat_id`, and non-empty
`content`. The backend stores the user message and an immutable snapshot of
the last five completed Responses turns and current user memory. It enqueues
the native `agent_workflow` with the request ID as the DBOS workflow ID. It
returns `run_id` and `events_url` immediately. Reusing a request ID for the
same chat and content returns the existing run. Each chat can have one pending
run.

## SSE and results

SSE event names match the harness `kind` field. Live events include
`round_started`, `thinking`, `answer`, and `tool_call`.

```text
id: 2
event: answer
data: {"kind":"answer","round":1,"attempt_id":"...","text":"Forecast"}
```

SSE IDs are zero-based stream offsets. On reconnect, send the last received ID
in `Last-Event-ID`. Use `round` and `attempt_id` to detect a restarted round.
After DBOS finishes, the backend persists the final run state and then sends
the native result as `event: done` or the native `failed` event. Failures without a native failure event produce a terminal
`failed` event with a backend error code. A transport failure produces
`stream_error` without an ID.

The backend retains the native `RunDone` JSON in `agent_runs.result`, reuses its
Responses items for later turns, and stores the final assistant text for
`GetChat`. The user message is already stored when the run starts. S3 artifact
references are scoped by conversation. The backend observes the workflow
independently of SSE clients, so closing a stream does not stop result
persistence.

## Memory callback

The worker calls `POST /internal/agent/memory` with `run_id`, `step_id`, and
`summary`. The bearer credential is an HMAC over `run_id:step_id`. The backend
checks that the run is pending and resolves the user through the run's chat.
Repeated callbacks for the same step and summary are idempotent. A version
conflict returns HTTP 409.


## Artifact reads

The authenticated `GET /agent/chats/{chat_id}/artifacts` returns an array of
artifact references. The authenticated
`GET /agent/chats/{chat_id}/artifacts/{artifact_ref}` returns the stored
`{kind, data, path}` object. Both routes check the chat against the verified
token subject before reading the chat's prefix in SeaweedFS. The optional
`path` is a JSON Pointer into `data`. Chart artifacts hold a Vega-Lite
specification and a reference to the source table.
