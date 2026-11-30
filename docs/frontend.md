# Frontend

The root `frontend/` directory contains a React/TypeScript application using Vite,
pnpm, and Ant Design. The chat sidebar sits to the left of the conversation.
The artifact sidebar on the right shows tables and Vega-Lite charts. The interface uses
English, with UTC time context for forecasts.

| Module under `frontend/src` | Responsibility |
| --- | --- |
| `App.tsx` | Ant Design light/dark theme and the persisted browser theme preference. |
| `auth/oidc.ts`, `auth/AuthGuard.tsx` | ZITADEL OIDC configuration and access-token readiness before mounting the application. |
| `auth/useAccessToken.ts` | Stable getter for the current OIDC access token, shared by RPC and SSE. |
| `api/types.ts` | Backend chat/message shapes and the agent event contract. |
| `api/rpc.ts` | Typed JSON-RPC calls, current OIDC access token, and backend error handling. |
| `api/events.ts` | Fetch-based SSE, bearer headers, event decoding, resume cursor, reconnect, and cancellation. |
| `chat/useChat.ts` | Chat selection, CRUD, request submission, context recovery, and stream lifecycle. |
| `chat/run.ts` | SSE cursor, round attempts, text deltas, tool activity, and final answer. |
| `chat/useArtifacts.ts`, `Artifacts.tsx`, `VegaChart.tsx` | Authenticated artifact reads, cards, table viewer, and responsive charts. |
| `chat/ChatPage.tsx` | Page layout, dialogs, composer, and loading/error states. |
| `chat/ChatSidebar.tsx`, `MessageList.tsx`, `MessageInput.tsx` | Chat controls, conversation/tool rendering, and keyboard input. |
| `chat/UserMenu.tsx` | OIDC profile display, theme switching, bulk chat deletion, and OIDC logout in the sidebar footer. |

## Configuration and startup

Create the ignored `env/frontend.env`, without comments, with these settings:

| Variable | Local value | Use |
| --- | --- | --- |
| `BACKEND_URL` | `http://127.0.0.1:8081` | Vite development proxy target; not exposed as client configuration. |
| `VITE_ZITADEL_ISSUER` | `http://localhost:8080` | OIDC issuer. |
| `VITE_ZITADEL_CLIENT_ID` | React application's Client ID | Public OIDC client identifier. |
| `VITE_ZITADEL_PROJECT_ID` | `398272774335889413` | Project audience requested in the token. |

All settings are required. The Vite configuration loads only this env file directly;
variables already present in the process environment take precedence. Chats and
global memory belong to the authenticated token subject. The
development server binds to loopback.

Only `VITE_` settings are exposed to the browser. Access tokens are obtained at
runtime, never configured in env files. Vite's automatic dotenv loading is
disabled; configuration is kept in the repository's root `env/` directory.

Start Compose independently. With the local environment files configured, run
the application launcher from the repository root.

```sh
./dev.sh
```

Open `http://127.0.0.1:5173`. Vite proxies `/rpc` and `/agent/` to the backend,
including SSE, so browser calls use relative URLs. Production builds are emitted
to `frontend/dist/`; deployment routing is not configured.

## Authentication and token transport

`main.tsx` wraps the application in `AuthProvider` and `AuthGuard`.
ZITADEL login uses Authorization Code with PKCE. The guard waits for OIDC
initialization and navigation to finish, and requires authentication and an
access token before mounting the chat. The sidebar footer displays the OIDC
given/family name, falling back to name or preferred username, optional email, and an HTTP(S) picture or
initials. Missing claims use a neutral account label and icon. It makes no
additional profile requests and never decodes access tokens for display.

The full footer button opens a dropdown that repeats the profile summary above
the theme switch, Delete all chats, and Log out. Dividers separate the actions.
ChatPage owns the bulk confirmation so it persists when switching between the
desktop sidebar and mobile drawer. Bulk deletion shows a loading state; repeat submissions
and modal cancellation are blocked while the request is pending. The existing
DeleteAllChats callback clears the list, selection, and conversation only after
the backend confirms success. Errors keep the confirmation open and preserve
chat state. Logout uses `signoutRedirect` and reports redirect failures.
The footer remains visible while the chat list scrolls, in both the desktop
sidebar and mobile drawer. Long profile fields are truncated with ellipsis.

`useAccessToken` reads the current `react-oidc-context` state, including callbacks
retained across token renewal. `useRpc` and the SSE client use this getter before
each request or reconnect. Both `POST /rpc` and
`GET /agent/runs/{run_id}/events` include `Authorization: Bearer <access_token>`.
Calls without a token or before OIDC is ready are rejected locally. The
application adds no separate token storage and does not log tokens or include
them in request bodies or URLs.

The backend validates tokens through ZITADEL introspection. It derives identity
only from verified `sub`. RPC sends business parameters only, and SSE URLs contain
the run ID without a user query parameter. RPC rejects caller-supplied `user_id`.

`api/events.ts` uses fetch streaming and AbortController. Native EventSource does
not support custom Authorization headers and is not used by the frontend.

## Conversation flow

The chat consumes native harness events from the Go [Agent API](agent-api.md).

`ListChats` populates the sidebar. The home page opens on every page load.
The sidebar's New chat button opens an unsaved draft. The empty
conversation places the welcome heading above a row of four example prompts,
with a narrower composer below on wide screens. The cards use two columns on
narrow screens. Choosing one fills and focuses the composer for editing. A
compact title appears when the conversation starts.
Only sending non-empty content calls CreateChat, followed by
SendMessage. The confirmed conversation appears in the sidebar. A failed send
retains its known created chat ID and request ID for retry. Clicking the header
title opens the same Rename and Delete actions as the sidebar options menu.
Deletion requires confirmation. The backend rejects deletion of pending chats,
including bulk deletion.

New chat titles use the first submitted message. Whitespace is collapsed;
titles longer than 80 Unicode characters are shortened with an ellipsis,
preferring a word boundary. Manually assigned titles and later messages do not
trigger automatic renaming.

The account menu switches between the light and dark studio palettes.
The browser remembers the selection under `energy-assistant:theme`, defaulting
to light. `App.tsx` applies the theme to Ant Design and matches the document
background to the conversation canvas. `index.css` styles the sidebar,
conversation, and composer.

`GetChat` loads the complete stored history. Its neutral loading indicator appears
only after 300 ms, keeping fast chat switches free of spinner flashes.
User and assistant text form the conversation. The activity panel opens while
the agent streams Thinking and tool results, then collapses when the turn
ends. Long results show two lines and expand on demand. Markdown and tables use
react-markdown and remark-gfm. The renderer preserves line breaks and skips raw
HTML. Completed activity stays in the open chat for the current visit.
Wide Markdown tables scroll horizontally inside a keyboard-focusable container
without widening the conversation. Cells use tabular numerals and preserve Markdown
column alignment. They are limited to 20rem and wrap long text. Cell line breaks
preserve inline formatting. Tables that fit require no scrolling.

Sending creates a UUID `request_id` and calls `SendMessage`. After acknowledgment,
the user message is shown locally and fetch opens the returned `events_url`.
Input is disabled while the selected chat is loading, submitting, or running.
The composer combines its borderless textarea and icon-only send button in one
container. Sending blurs it immediately; becoming ready after a response does
not restore focus. Typing a printable character outside editable controls focuses the
composer and appends it. Open dialogs and menus, keyboard shortcuts, and IME
composition are left alone. Space and Enter do not activate an empty composer.
With text present, Enter sends and Shift+Enter inserts a newline.

The run reducer appends text as it arrives, keyed by round and attempt. A new
attempt for the same round replaces its provisional text. Processed SSE IDs
and duplicate tool calls are ignored. Automatic scrolling follows output while
the reader stays near the bottom.

The terminal `done` frame supplies the final answer, and `GetChat` confirms the
persisted messages. A terminal `failed` frame displays an error below the turn.
Switching chats or closing the UI leaves the workflow running.

## Artifacts

The artifact panel reloads its list when a tool finishes and when the run ends.
It reads saved artifacts through the authenticated [Agent API](agent-api.md).
Both sidebars use 272 px on desktop. On smaller screens, each sidebar has a
drawer.

A Markdown image with source `chart:rN_aN` renders the stored Vega-Lite chart
inline. The right sidebar shows a preview, and both locations open the chart
viewer. The renderer uses rows from the referenced table and the current color
palette. Vega receives only inline data and uses a loader that rejects network
access. Tables open in a paginated viewer.

## Recovery

The SSE client reconnects after three seconds on network errors, HTTP 5xx,
`stream_error`, or EOF before a terminal event. `Last-Event-ID` contains the last
accepted SSE ID, including zero; incomplete frames are discarded and replayed
events are ignored. UTF-8 decoding spans network chunks, and the reader supports
LF/CRLF/CR lines, multiline data, and heartbeat comments.

HTTP 4xx, unexpected content types, missing tokens, and malformed events stop
the subscription with a readable error. Terminal agent events close the stream.
Switching chats or unmounting aborts the fetch, cancels its reader and pending
reconnect timer, and clears the temporary run state. The agent workflow continues.

When `GetChat` returns `active_run_id`, the frontend confirms the same
`SendMessage` using that ID and the stored pending user message, then subscribes
from the beginning. This repairs an unconfirmed enqueue and reconstructs partial
output after page reload. Backend idempotency prevents another workflow or user
message. A lost submission response also retains the original request ID/content
for the Retry action; a JSON-RPC call ID is separate and changes on each call.

## Verification

```sh
pnpm --dir frontend test
pnpm --dir frontend lint
pnpm --dir frontend build
```

Vitest checks message assembly across generations, duplicate events, failures,
artifact separation, bearer headers, missing-token/readiness guards, RPC error
handling, stable submission IDs, split SSE frames/UTF-8, reconnect with a renewed
token and resume cursor, duplicate events, terminal closure, and cancellation
without running application services. Manual browser verification should
cover chat CRUD, streamed text, recovery after reload, lost submission responses,
failures, and mobile layout. `tests/fixtures/agent_worker.py` provides deterministic
LLM/MCP responses for isolated integration checks; live inference uses the
configured gateway and MCP services.

To inspect token transport manually, sign in, open browser DevTools → Network,
and select a `/rpc` POST request. Under Request Headers, verify that Authorization
uses the Bearer scheme. Send a message and inspect the same header on
`/agent/runs/{run_id}/events`. Temporarily interrupt the stream; the reconnect
should carry Authorization and Last-Event-ID. After OIDC renews the token, new
requests and reconnects should use its current value. Do not copy token values
into logs or screenshots. No RPC or SSE calls should run before sign-in completes.


## Dashboard and PDFs

The workspace navigation switches between Chat and Dashboard. The dashboard
shows published grid solar generation by Energy-Charts reporting area and
forecast horizontal irradiation at selected European cities from Open-Meteo.
Seven-day totals require every interval across seven completed UTC days.
Missing intervals are excluded from daily totals and coverage is shown.
Open-Meteo values represent solar resource per square metre.

Dashboard PDF export includes the chosen reporting area, data coverage, source
links and charts. Each completed chat answer offers its own PDF export with
Markdown text, tables and the saved Vega-Lite charts referenced in the answer.
PDF pages use an A4 report layout with embedded text and vector charts.
