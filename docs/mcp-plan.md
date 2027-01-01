# MCP Integration Implementation Plan

Enable an external agent (Claude Code or any MCP host) to read and mutate the live TUIBoard TUI through an MCP server embedded in the running TUI process.

Status: implemented (2027-01-01). See "Implementation status" at the end for final details and the history-sidebar integration.

## Decisions (locked in interview)

| Dimension | Decision |
| --- | --- |
| Direction | Agent operates TUIBoard via MCP. No ACP / TUI-hosted agent. |
| Server location | Embedded in TUI process (single writer, live React state, undo, autosave). |
| Transport | Streamable HTTP on `127.0.0.1` inside TUI. Committed stdio bridge + project `.mcp.json` give zero-manual client connection. |
| Lifecycle | TUI must be running. Bridge/tools return clear "TUIBoard not running" error otherwise. No headless file fallback. |
| Tool scope | Full CRUD: tasks, columns, boards. Reads + search. |
| Description format | Markdown in and out. Server parses with `parseMarkdown`, serializes with `serializeMarkdown`. |
| UI context | Full: active board, open task, board selection, active block/selection via `tuiboard://session/current`. |
| Agent edit UX | Live update, toast `Agent: <action>`, undoable with `Cmd+Z`. No card badge. |
| Protocol | MCP revision `2026-07-28` only (stateless: no `initialize`, no sessions). |
| Live push | `subscriptions/listen` for all resources; URI-only `notifications/resources/updated`, coalesced. |
| Deletes | Hard delete, immediate server-side, no confirmation token. Host permission policy is client-side and out of our control. |
| Auth | Bind `127.0.0.1` only, Origin/Host validation, per-run bearer token in `0600` runtime file. |
| Deliverable | This document + implementation. |

### Security note on deletes

`delete_task`, `delete_column`, and `delete_board` execute immediately and permanently remove markdown files on the next save (existing `saveStore` cleanup). Task content is untrusted input (prompt injection from a task body can direct an agent to delete data). The server must not add a confirmation step, per decision, but delete tools must carry `annotations: { destructiveHint: true, readOnlyHint: false }` so hosts that respect annotations can gate them. Tool results return the full deleted snapshot for audit/transcript purposes. Delete tools are the only tools never allowed host-side auto-approval without user opt-in (documented in README).

## Architecture

```
MCP host (Claude Code, etc.)
   │  stdio: newline-delimited JSON-RPC (MCP 2026-07-28)
   ▼
src/mcp/bridge.ts  (spawned via project .mcp.json)
   │  reads <data dir>/mcp-runtime.json -> { port, token, pid }
   │  POST http://127.0.0.1:<port>/mcp
   ▼
TUI process (Bun)
   ├── Bun.serve on 127.0.0.1:<ephemeral port>
   │     ├── bearer auth check + Origin/Host validation
   │     └── createMcpHandler(() => new McpServer(...))  [v2 SDK]
   │           ├── tools      -> TUIBoard commands
   │           ├── resources  -> board/task/session snapshots
   │           └── notify     -> coalesced resources/updated on data/UI change
   ├── TUIBoardBackend adapter (App.tsx)
   │     ├── snapshot()       -> dataRef.current
   │     ├── commit()         -> existing applyData() (undo history) + toast
   │     └── uiContext()      -> active board/selection/open task/active block
   └── existing React state, autosave queue, undo/redo
```

Key property: the TUI process stays the only writer. Every mutation goes through the same `applyData` path as keyboard/mouse actions, so undo, redo, autosave, and live rendering behave identically for agent and human edits.

## New dependencies

- `@modelcontextprotocol/server` `^2.6.0` (v2 SDK; implements `2026-07-28`; provides `McpServer`, `ResourceTemplate`, `createMcpHandler`, `serveStdio`).
- `zod` `^4` (tool schemas use `zod/v4`).

Not needed:
- `@modelcontextprotocol/node`: Bun is a web-standard runtime; use `createMcpHandler` directly with `Bun.serve`.
- `@modelcontextprotocol/client`: bridge is a transparent JSON-RPC proxy (see §5); no client SDK mirroring needed.

Note: `tsconfig.json` may need `"types": ["bun"]` already present; v2 SDK `.d.mts` references `Buffer` (Bun provides types). Verify `bun run typecheck` after install.

## 1. Runtime discovery and auth — `src/mcp/runtime.ts`, `src/mcp/http.ts`

### Runtime file

Path: `<resolveDataDir()>/mcp-runtime.json` (sibling of `boards/`, never inside `boards/`).

```json
{
  "version": 1,
  "pid": 12345,
  "port": 49152,
  "token": "<64 hex chars>",
  "startedAt": "2027-01-01T12:00:00.000Z"
}
```

- Token: 32 random bytes hex (`node:crypto` `randomBytes`).
- Write atomically (temp file + rename), mode `0600`; ensure directory exists.
- Delete on shutdown (normal unmount, `shutdown()`, and best-effort `process.on("exit")`). Never delete another process's file: remove only if stored `pid === process.pid` and token matches.
- Stale detection helper `isRuntimeAlive(info)`: `process.kill(pid, 0)` succeeds and/or HTTP probe. Overwrite stale file on startup.

### HTTP server (`src/mcp/http.ts`)

- `Bun.serve({ hostname: "127.0.0.1", port: 0, fetch })` — ephemeral port, loopback only.
- Single route `POST /mcp` (and any method required by spec for the handler); everything else `404`.
- Before the MCP handler:
  - Require `Authorization: Bearer <token>`; constant-time compare (`timingSafeEqual`). Missing/wrong → `401`.
  - Origin/Host validation: use `originValidationResponse` / `hostHeaderValidationResponse` from `@modelcontextprotocol/server` (or equivalent manual check) to reject DNS-rebinding. Native MCP clients send no `Origin`; reject any non-empty `Origin` that is not loopback. Bind address already prevents remote access.
  - No CORS. No cookies. No auth errors leaking token details.
- Wrap `handler.fetch` from `createMcpHandler`; pass `{ authInfo }` if needed (not required for v1 beyond authentication).
- `startMcpService(backend)` returns `{ port, close() }`: creates handler, starts server, writes runtime file, hooks close to stop server + delete runtime file.
- Handle port bind failure: log to stderr, do not crash TUI; agent sees "not running".

## 2. MCP handler — `src/mcp/server.ts`, `src/mcp/tools.ts`, `src/mcp/resources.ts`, `src/mcp/notify.ts`, `src/mcp/uris.ts`

### Server setup

```ts
const handler = createMcpHandler(() => buildTUIBoardServer(backend), { /* options as needed */ });
```

- Fresh `McpServer({ name: "tuiboard", version: "<pkg version or 0.1.0>" })` per request (2026-07-28 is stateless; no module-scope server).
- Advertise `capabilities: { resources: { subscribe: true } }`.
- Register tools, resources, and resource templates on each new server instance (cheap).
- Expose `handler.notify` for `resourceUpdated(uri)` / `resourcesChanged()`.

### Tools

All tools return JSON `structuredContent` (`content` contains the JSON text too, for hosts that ignore structured content). Errors return `isError: true` with `{ code, message }` text and no stack traces. Zod validates inputs before handlers run.

Common rules:
- IDs are exact (`boardId`, `columnId`, `taskId`); no name-based fuzzy targeting.
- Unknown ID → `not_found` error; invalid input → validation error. Suggest available IDs in the error message where small (boards/columns).
- `boardId` optional on task/column tools defaults to active board; column tools resolve the column by ID within that board (or across boards if unique).
- All mutations go through the backend command layer (see §3), which applies existing `board-ops` semantics (priority auto-sort, etc.).
- Tool names are stable snake_case. Read tools get `readOnlyHint: true`; delete tools get `destructiveHint: true`; update tools idempotent when applicable.

Read tools:

| Tool | Input | Output |
| --- | --- | --- |
| `list_boards` | none | `{ activeBoardId, boards: [{ id, name, columnCount, taskCount }] }` |
| `get_board` | `{ boardId? }` | Board with columns and task summaries (`id, title, priority, checklist: {done,total}, hasImages, columnId, order`) |
| `get_task` | `{ taskId }` | `{ boardId, columnId, id, title, priority, markdown, checklist, hasImages, index }` |
| `search_tasks` | `{ query, boardId?, limit? (default 20, max 100) }` | Matching tasks with board/column IDs, title, priority, and a short markdown snippet; case-insensitive substring over title + serialized markdown |

Task write tools:

| Tool | Input | Output / label |
| --- | --- | --- |
| `create_task` | `{ columnId, title, markdown?, priority?, boardId? }` | Created task (as `get_task`); toast `Agent: created task "Title"` |
| `update_task` | `{ taskId, title?, priority?, markdown? }` | Updated task; markdown replaces whole body; toast `Agent: updated task "Title"` |
| `move_task` | `{ taskId, columnId, index? }` | Moved task with new board/column/index; toast `Agent: moved task "Title"` |
| `delete_task` | `{ taskId }` | `{ deleted: task }`; toast `Agent: deleted task "Title"` |

Column write tools (`boardId` optional, defaults active board):

| Tool | Input | Output / label |
| --- | --- | --- |
| `create_column` | `{ name, index?, boardId? }` | Created column with ID; toast `Agent: created column "Name"` |
| `rename_column` | `{ columnId, name, boardId? }` | Updated column; toast `Agent: renamed column` |
| `reorder_column` | `{ columnId, index, boardId? }` | Board column order; toast `Agent: moved column "Name"` |
| `delete_column` | `{ columnId, boardId? }` | `{ deleted: column }`; toast `Agent: deleted column "Name"` |

Board write tools:

| Tool | Input | Output / label |
| --- | --- | --- |
| `create_board` | `{ name }` | Created board; toast `Agent: created board "Name"` |
| `rename_board` | `{ boardId, name }` | Updated board; toast `Agent: renamed board` |
| `delete_board` | `{ boardId }` | `{ deleted: board }`; toast `Agent: deleted board "Name"` |

Implementation notes:
- `markdown` → `parseMarkdown(markdown ?? "", false)` (columns disabled, matching editor removal); empty/whitespace markdown → `[]` or whatever the editor uses for empty descriptions; confirm against `parseMarkdown` behavior during coding.
- `get_task` markdown → `serializeMarkdown(task.blocks)`.
- Mirror existing UI guards for the last board / last column: check what `deleteBoardFromData`, `deleteColumn`, and `BoardSwitcher`/`ColumnsManager` permit; if UI prevents deleting the only board/column, tools reject with `invalid_operation`. Do not create states the UI cannot represent.
- Use `createTask`, `addTask`, `updateTask`, `moveTask`, `deleteTask`, `addColumn`, `renameColumn`, `moveColumn`, `deleteColumn`, `createBoardInData`, `deleteBoardFromData`, `sortColumnTasks` / existing ops from `board-ops.ts`; add small pure helpers in the command layer if an operation is missing (e.g. explicit column index reorder, create column at index).
- `get_task`/`get_board` include `resource_uri` in results so agents can subscribe/read resources directly.

### Resources

All JSON (`mimeType: "application/json"`), generated from the current backend snapshot on read:

| URI | Content |
| --- | --- |
| `tuiboard://boards` | `{ activeBoardId, boards: [{ id, name, columnCount, taskCount }] }` |
| `tuiboard://board/{boardId}` | `{ id, name, columns: [{ id, name, tasks: [summaries] }] }` |
| `tuiboard://task/{taskId}` | `{ boardId, columnId, id, title, priority, markdown, checklist, hasImages, index, revision }` |
| `tuiboard://session/current` | `{ activeBoardId, activeBoardName, view: "board" \| "task", openTaskId, openTaskTitle, selectedColumnId, selectedTaskId, activeBlockId, activeBlockType, activeBlockIndex, blockSelectionCount, overlay }` |

- Static resources: `tuiboard://boards`, `tuiboard://session/current`.
- Templates: `tuiboard://board/{boardId}`, `tuiboard://task/{taskId}` with `list` callbacks enumerating current boards/tasks so `resources/list` works.
- Deleted IDs: resource read returns invalid-params/not-found error after deletion.
- `session/current`: values reflect live UI state. Board-level fields come from App state (`activeBoardId`, `selRef`, `taskModalRef`). Active block fields require lifting TaskModal's active block info up via a new optional callback prop (`onActiveBlockChange` or similar); board view has no active block (`null`s). Selection count from TaskModal's block selection. If TaskModal cannot be touched yet (see §8), v1 can ship with `activeBlock*` fields null and fill them once codeblock work lands.

### Subscriptions and change notification — `src/mcp/notify.ts`, `src/mcp/uris.ts`

- Server capability `resources.subscribe = true`; v2 `createMcpHandler` routes `handler.notify.resourceUpdated(uri)` to clients listening via `subscriptions/listen`.
- `ResourceNotifier`:
  - `schedule(uri)` adds to a `Set<string>` and starts/restarts a 150 ms timer.
  - Flush: for each URI call `handler.notify.resourceUpdated(uri)`; clear set.
  - `listChanged()` calls `handler.notify.resourcesChanged()` (coalesced similarly).
  - No subscribers / handler not started → no-op.
  - URI-only notifications; never include state payloads. Clients re-read resources (level-triggered, no drift).
- `changedUris(prev, next)` computes URIs from immutable state transitions:
  - Board list/order/name/activeBoardId change → `tuiboard://boards`.
  - Board added/renamed/deleted or column added/renamed/reordered/deleted → `tuiboard://board/{id}` for affected boards + `tuiboard://boards`.
  - Task created/updated/moved/deleted → `tuiboard://task/{id}` (if still exists), old and new `tuiboard://board/{id}`, and `tuiboard://boards` when counts/priority order change.
  - Deleted task/board → also `resourcesChanged()` so resource lists refresh; the stale URI may still be notified so clients discover it is gone on re-read.
  - Compare task objects by reference first (state updates create new objects only for changed tasks); fall back to comparing title/priority/blocks/column placement for correctness.
- Session changes: App effect watches `[data, selState, taskModal, overlayState, inlineEdit, activeBlockInfo]`; serialize session context, if changed schedule `tuiboard://session/current` (150 ms coalesce).
- Burst safety: typing in task modal triggers a data change per keystroke; the 150 ms coalescing collapses to one notification per URI per burst. Pending set is bounded by number of changed URIs.
- Handler events fire after `applyData` synchronously updates `dataRef` — tools/resources read the latest snapshot.

## 3. Backend / command layer — `src/mcp/commands.ts`, `src/mcp/types.ts`

Keep MCP logic out of `App.tsx` and keep command logic unit-testable without React/OpenTUI.

```ts
// src/mcp/types.ts
export interface UiContext {
  activeBoardId: string;
  activeBoardName: string;
  view: "board" | "task";
  openTaskId: string | null;
  openTaskTitle: string | null;
  selectedColumnId: string | null;
  selectedTaskId: string | null;
  activeBlockId: string | null;
  activeBlockType: string | null;
  activeBlockIndex: number | null;
  blockSelectionCount: number;
  overlay: "boards" | "columns" | "help" | null;
}

export interface TUIBoardBackend {
  snapshot(): AppData | null;
  commit(
    mutator: (data: AppData) => AppData,
    options: { label: string; toast?: string; coalesceKey?: string },
  ): { changed: boolean; error?: string };
  uiContext(): UiContext;
  showToast(text: string, tone?: "info" | "warn" | "error"): void;
}

export class CommandError extends Error {
  code: "not_found" | "invalid" | "invalid_operation" | "not_ready";
}
```

Commands (pure functions over `AppData` returning `{ data, result }` or throwing `CommandError`):
- `listBoardsCommand`, `getBoardCommand`, `getTaskCommand`, `searchTasksCommand`
- `createTaskCommand`, `updateTaskCommand`, `moveTaskCommand`, `deleteTaskCommand`
- `createColumnCommand`, `renameColumnCommand`, `reorderColumnCommand`, `deleteColumnCommand`
- `createBoardCommand`, `renameBoardCommand`, `deleteBoardCommand`

Each write command:
1. Validates against snapshot (IDs, non-empty names/titles, index bounds).
2. Applies existing `board-ops` helpers; ensures new IDs via `newId("t")` / `newId("c")` / `newId("b")` matching existing prefixes in `board-ops`.
3. Returns updated snapshot + serialized result entity.

`App.tsx` adapter (integration phase):
- `snapshot: () => dataRef.current`.
- `commit(mutator, opts)`: call `applyData(mutator)` (default history = true, no coalesce key unless specified) and return whether changed; if changed show toast `opts.toast ?? opts.label` via existing `showToast` (tone `info`; e.g. `Agent: created task "X"`). `applyData` gets a small return-value change or a companion flag so no-op mutations are detectable.
- Agent commits land on the same undo stack: `Cmd+Z` reverts them; `Cmd+Shift+Z` redoes; autosave effect fires; live UI re-renders.
- Selection handling after agent mutations: if selected task moved/deleted on active board, follow the task if it still exists (set selection to its new location) otherwise clamp; modal auto-closes through existing effect when its task disappears.
- While user is inline-editing a task, agent writes apply to latest snapshot; existing inline effects handle the task disappearing. Agent edits to the task currently open in `TaskModal`: verify prop reconciliation (see §8); if TaskModal holds stale local state, add a prop-sync effect or reject external update while open with `invalid_operation` (prefer syncing).

## 4. Integration in App — `src/App.tsx`

- Build backend object once (refs for live data/toast/UI context).
- After data loads (`data !== null`), start MCP service in an effect:
  ```ts
  useEffect(() => {
    if (!data) return;
    const service = startMcpService(backendRef.current);
    mcpRef.current = service;
    return () => { void service.close(); };
  }, [Boolean(data), store.dir]);
  ```
  Keep a ref to the `createMcpHandler` handler so data/UI changes can schedule notifications.
- On every `applyData` update: compute `changedUris(prev, next)` and schedule notifications (could be in a `useEffect([data])` with a `prevDataRef`, simpler and catches all write paths including UI edits — good: agents also get notified when the human edits the board, since all resources are subscribed).
- On UI state changes (selection, modal open/close, overlay, active block) schedule `tuiboard://session/current`.
- Shutdown: extend `shutdown()` and unmount cleanup to `await mcpService.close()` before `renderer.destroy()`; runtime file removed. Best-effort synchronous cleanup on process exit.
- Agent toast: only from backend `commit` (not from UI interactions, preserving existing toasts).
- Do not block agent mutations while overlays are open; snapshot is the source of truth. (UI-blocked checks in App are for keyboard/mouse input only.)

## 5. stdio bridge — `src/mcp/bridge.ts`

Zero-manual entrypoint for MCP hosts. A transparent JSON-RPC proxy, not an SDK client/server mirror. Works because `2026-07-28` is stateless (no initialize handshake, no session ID).

Responsibilities:
1. Read `<data dir>/mcp-runtime.json` (using shared `resolveDataDir()` from `src/storage.ts`; honors `TUIBOARD_DIR` / `XDG_DATA_HOME`). Cache `{ port, token, mtimeMs }`; re-read when file mtime changes or on connection/auth failure.
2. Read stdin as newline-delimited JSON-RPC. For each parsed message:
   - Forward as `POST http://127.0.0.1:${port}/mcp` with headers:
     - `content-type: application/json`
     - `accept: application/json, text/event-stream`
     - `authorization: Bearer ${token}`
     - `mcp-protocol-version` from `_meta["io.modelcontextprotocol/protocolVersion"]` when present (verify exact header name/casing against spec/`@modelcontextprotocol/server` handler expectations during implementation)
     - `Mcp-Method` = `message.method` for requests/notifications
     - `Mcp-Name` = `message.params?.name` for `tools/call` etc. (spec: required standard MCP headers on POST; confirm exact derivation rules from the SDK/spec so the embedded handler accepts bridge-forwarded requests)
   - Each request gets its own fetch + `AbortController`. Concurrent requests allowed.
   - Response `application/json`: write the JSON body as one line to stdout.
   - Response `text/event-stream`: keep the response open; parse SSE events and write each `data:` payload as one JSON line to stdout. This is how `subscriptions/listen` streams notifications; keep the stream alive until it ends or stdin closes. Cancel/abort when the host closes stdin (`subscriptions/listen` disconnect = request cancellation).
   - Notifications (no `id`) are forwarded; their HTTP responses (202/204) are ignored.
3. Failure handling:
   - Missing/stale runtime file or connection refused → for a request with `id`, synthesize `{"jsonrpc":"2.0","id":<id>,"error":{"code":-32000,"message":"TUIBoard TUI is not running. Start it with `bun start` in the tuiboard repo and retry."}}`; for notifications, drop. For `server/discover`, same error is acceptable; host shows clear failure.
   - Retry once after re-reading runtime file on connection/auth failure (covers TUI restart with new port/token while agent session is alive).
   - Malformed JSON from stdin: log to stderr; if an id is recoverable, return parse error; otherwise drop.
4. Stdout is exclusively JSON-RPC lines; all logging/errors go to stderr (stdio MCP contract; `console.error` only).
5. Clean exit when stdin closes: abort in-flight fetches, close streams, exit 0. No timers left open.
6. No dependencies beyond Node/Bun globals (`fetch`, streams); no React/OpenTUI imports. Reuse `resolveDataDir()` from storage (storage module is pure enough to import; alternatively extract `resolveDataDir` to `src/paths.ts` to keep bridge import-light — prefer extraction).

Bridge risk: hand-rolled proxy must match the v2 handler's header/protocol expectations; cover with an integration test using the actual `@modelcontextprotocol/server` handler and test both plain JSON and SSE streaming responses.

## 6. Zero-manual client config — `.mcp.json`

Commit at repo root:

```json
{
  "mcpServers": {
    "tuiboard": {
      "type": "stdio",
      "command": "bun",
      "args": ["run", "${CLAUDE_PROJECT_DIR:-.}/src/mcp/bridge.ts"]
    }
  }
}
```

- Claude Code auto-discovers project `.mcp.json`; `${CLAUDE_PROJECT_DIR:-.}` expands in command/args. For other hosts, use `bun run src/mcp/bridge.ts` with cwd = repo root.
- First load in Claude Code shows a one-time project-server approval prompt (client-side security gate; cannot be removed server-side). After that: start TUI, start agent, no manual port/token steps ever.
- No token or port in committed files. Runtime file holds secrets, mode `0600`, data dir only.
- README: document setup, available tools/resources, that agent sessions must run from this repo (or register the same stdio command at user scope once for other projects), and Bun ≥1.3.14 requirement.
- Agent running from a different cwd / other projects: user-scope registration (`claude mcp add --scope user tuiboard -- bun run /abs/path/src/mcp/bridge.ts`) is the one-time path; document it. Project `.mcp.json` remains the zero-step default in-repo.

## 7. Tests

New test files only (avoid touching tests the codeblock agent may be editing):

- `test/mcp-commands.test.ts`: every command; markdown parse/serialize round-trip incl. code fences, nested lists, toggles; priority auto-sort; search; error cases (unknown IDs, empty titles, last board/column guards); move/reorder index edge cases; delete snapshots.
- `test/mcp-runtime.test.ts`: runtime file write/read/remove, `0600` mode, stale pid detection, cleanup safety (doesn't delete other pid's file), token generation/compare.
- `test/mcp-uris-notify.test.ts`: `changedUris` diff cases; notifier coalescing (timers, multiple URIs, burst collapse, `resourcesChanged`); session snapshot diff.
- `test/mcp-http.test.ts`: real `startMcpService` on ephemeral port with a fake backend:
  - 401 without/wrong bearer, 403 bad Origin, success with valid token.
  - `tools/list` contains all tools; `tools/call` CRUD end-to-end against fake backend; `resources/list` + `resources/read` for all URIs; resource template reads; deleted task -> error.
  - `subscriptions/listen` (via SDK client or raw POST + SSE parsing) receives coalesced `notifications/resources/updated` after a commit.
  - Use `@modelcontextprotocol/client` only as a dev/test dependency if needed to verify interoperability; otherwise raw fetch JSON-RPC with protocol `_meta` fields. Prefer SDK client in tests if it supports 2026-07-28 to avoid hand-writing headers.
- `test/mcp-bridge.test.ts`: spawn bridge against a test HTTP server; plain JSON response forwarding; SSE stream forwarding; synthesized "not running" error; recovery after runtime file changes; stdout contains only JSON-RPC.
- `test/mcp-app.test.tsx` (or added cases in a new file using existing app test helpers): App mounted with temp dataDir creates runtime file on load and removes on unmount/shutdown; agent-style commit via backend shows toast `Agent: ...` and `Cmd+Z` restores prior state; session resource reflects open task/selection; task edited by agent while modal open stays consistent (or documented conflict behavior).
- Run: `bun run typecheck && bun test`. Full suite must stay green; coordinate with codeblock agent's tests in shared files if they add conflicting helpers.

## 8. Sequencing and coordination with codeblock work

The codeblock agent is currently editing code-block related files (observed: `src/ui/TaskModal.tsx` changing live, likely `src/model/blocks.ts` / `src/model/types.ts` / tests / possibly `package.json` for highlighting deps).

Overlap map:

| Path | MCP work | Conflict risk | Handling |
| --- | --- | --- | --- |
| `docs/mcp-plan.md`, `src/mcp/**`, new tests | new files | none | can start immediately |
| `.mcp.json` | new file | none | commit at integration |
| `src/model/blocks.ts` | read-only use of `parseMarkdown` / `serializeMarkdown` | agent modifying code-block parse/serialize | do not edit; commands treat markdown as opaque; re-run markdown round-trip tests after their change lands |
| `src/model/board-ops.ts` | reuse; maybe add helper | low (codeblock work unlikely here) | prefer new helpers in command layer; avoid editing |
| `src/ui/TaskModal.tsx` | active-block context callback + prop resync check | **high** (active editing right now) | defer until codeblock agent finishes; keep v1 session resource board-level if needed, then add block fields |
| `src/App.tsx` | start/stop service, backend adapter, toast/undo hooks, session effect | medium (codeblock keyboard/hint edits possible) | defer integration until codeblock agent lands or keep diff to isolated hunks; re-read file immediately before editing |
| `package.json` / `bun.lock` | add MCP SDK + zod | medium if agent adds highlight deps | `bun add @modelcontextprotocol/server zod` once; check package.json right before, resolve lockfile naturally |
| `README.md` | MCP section | medium (agent documents codeblocks) | add MCP section at end after their edits |
| `test/app.test.tsx`, `test/model.test.ts` | none (new test files) | avoid editing | add new test files only |

Phases:

1. **Phase 0 — safe now**: this plan; `src/mcp` pure modules (`runtime`, `uris`, `commands`, `types`) + their unit tests; no shared files except `package.json` deps if codeblock agent not touching it (if unsure, hold deps until Phase 2).
2. **Phase 1 — new modules**: `notify`, `http`, `server`, `tools`, `resources`, `bridge`, `.mcp.json`; integration tests with fake backend. Still no App/TaskModal edits.
3. **Phase 2 — integrate** (after codeblock agent lands, or in a separate worktree/branch): App backend adapter, effects, shutdown cleanup, TaskModal active-block callback + resync, README. Rebase before editing shared files to avoid clobbering concurrent edits.
4. **Phase 3 — end-to-end verify**: `bun run typecheck`, `bun test`, manual run with real Claude Code project MCP connection: start TUI, call tools from agent, watch toast/live update, `Cmd+Z` revert, restart TUI and confirm bridge reconnects, quit TUI and confirm clear "not running" error.

If parallel work continues in the same working tree, prefer a git worktree/branch for Phase 2 integration and merge after the codeblock change is committed; Phases 0–1 are new-file-only and safe to write directly.

## 9. Open risks / follow-ups

- **SDK v2 is new**: `createMcpHandler`, tool/resource registration, `notify`, and required headers (`Mcp-Method`, `Mcp-Name`, protocol version header) need a small spike + official inspector check before building all tools. Pin `@modelcontextprotocol/server@^2.6.0`.
- **Host compatibility**: only MCP `2026-07-28` clients supported. No legacy `initialize` handshake; older clients fail cleanly (documented). Claude Code and current SDK clients are target.
- **TaskModal reconciliation**: if TaskModal does not pick up external task prop changes while open, either add sync effect (preferred) or reject agent updates for the currently open task; decide during Phase 2 after codeblock work lands.
- **No optimistic concurrency**: `update_task` replaces body based on snapshot at call time; a user keystroke between agent read and agent write can be overwritten by the agent's markdown. Acceptable for v1; future: revision/etag precondition (`get_task.revision` included already).
- **Delete permanence**: no server-side confirmation; disk cleanup deletes files. Destructive annotations added so hosts can gate. Documented in README.
- **Runtime file race**: multiple TUI instances overwrite `mcp-runtime.json`; last started instance owns the endpoint. Matches existing single-instance-assumption known limit; stale detection prevents connecting to dead server.
- **Bridge header parity**: raw proxy must satisfy the embedded handler; test covers it. If it proves brittle, fallback is using `@modelcontextprotocol/client` HTTP transport in bridge with a mirrored stdio server (more code), only if necessary.

## Implementation status (2027-01-01)

Implemented as planned, with these concrete details and additions:

- **History sidebar integration (added after plan):** the TUI has a `Ctrl+H` visual history sidebar (`src/ui/HistorySidebar.tsx`). Agent mutations go through `App.applyData` with `{ label: "✦ Agent: <summary>" }`, so every agent edit is pushed onto the same history/undo stack as human edits and appears in the sidebar with a `✦` icon before its title. A toast `Agent: <summary>` shows when the edit changes state. Labels are built in `src/mcp/labels.ts` (`AGENT_HISTORY_ICON = "✦"`, `agentHistoryLabel`, `agentToast`).
- **Backend adapter:** `src/App.tsx` constructs a `TUIBoardBackend` (`snapshot` -> `dataRef.current`; `commit` -> `applyData` + toast; `uiContext` -> live refs). `applyData` now returns `boolean` so no-op agent commands skip history/toast. `startMcpService` runs in an effect once data loads; `shutdown()` and effect cleanup await `service.close()`.
- **Session context:** `src/ui/TaskModal.tsx` gained optional `onActiveBlockChange` + effects delivering `ActiveBlockInfo` (field, path, block id/type, selection count) to `App`, which stores it in a ref and bumps a `sessionTick`. `tuiboard://session/current` includes `activeBlockId/Type/Index/Path`, `blockSelectionCount`, `overlay`, `historyOpen`.
- **Runtime file:** `mcp-runtime.json` under `resolveDataDir()` (moved to dependency-free `src/paths.ts`, re-exported by `src/storage.ts`), atomic 0600 write, pid+token-checked removal.
- **HTTP server (`src/mcp/http.ts`):** `Bun.serve` on `127.0.0.1:0`; `createMcpHandler(..., { legacy: "reject", logger: silent })`; Origin/Host validation via SDK helpers (`localhostAllowedOrigins`/`localhostAllowedHostnames`); constant-time bearer check; `authInfo` passed to handler. MCP service returns `{ port, token, notifier, ready, close }`; `ready` resolves after the runtime file is written. All SDK diagnostics use a silent logger so nothing writes to the TUI terminal.
- **Tools (`src/mcp/tools.ts`):** v2 `registerTool` with `zod/v4` schemas; results carry both JSON text `content` and `structuredContent`; successful tools also carry `resource_uri`. Errors return `isError: true` with `{ error: { code, message } }` (codes: `not_found`, `invalid`, `invalid_operation`, `not_ready`). Delete tools have `destructiveHint: true`; read tools `readOnlyHint: true`. Delete tools return full deleted snapshots.
- **Commands (`src/mcp/commands.ts`):** pure functions over `AppData`; `move_task` translates final-position index semantics for same-column moves (`moveTask` expects pre-removal index when moving forward), fixed and covered by tests. Last board/column guards mirror UI (`invalid_operation`). `get_board` defaults to active board. Markdown parsed with `parseMarkdown(markdown, false)`; empty descriptions keep a paragraph block.
- **Resources (`src/mcp/resources.ts`):** `tuiboard://boards`, `tuiboard://session/current`, templates `tuiboard://board/{boardId}` and `tuiboard://task/{taskId}` with enumerating `list` callbacks; missing IDs throw `ResourceNotFoundError`. Server advertises `resources: { subscribe: true }`.
- **Notifications:** `ResourceNotifier` trailing-debounces 150 ms, dedupes URIs, publishes via `handler.notify.resourceUpdated` / `resourcesChanged`. `diffAppData` compares payloads plus task identity/placement; emits boards URI when board payload changes, board URI when board payload changes, task URI on any task change/removal, and `listChanged` on board/task membership or resource-list name changes. App effects run notifications from every `data` transition (human and agent edits) and from session context changes.
- **Bridge (`src/mcp/bridge.ts`):** transparent proxy, no client SDK dependency; reads runtime file per request (auto-recovers after TUI restart), derives `MCP-Protocol-Version` from `_meta["io.modelcontextprotocol/protocolVersion"]`, `Mcp-Method`, and `Mcp-Name` (method source map), forwards JSON and SSE `data:` frames, retries once after 25 ms on fetch failure/401/403, synthesizes JSON-RPC error `-32000` `"TUIBoard TUI is not running..."` for requests when no runtime is reachable, parse error `-32700`, rejects batches (`-32600`), aborts in-flight streams on stdin close and exits 0 after pending promises settle (150 ms bound). stdout is JSON-RPC only.
- **Zero-manual config:** `.mcp.json` at repo root with `"command": "bun"`, `"args": ["run", "${CLAUDE_PROJECT_DIR:-.}/src/mcp/bridge.ts"]`; package script `mcp:bridge`.
- **Dependencies:** `@modelcontextprotocol/server@^2.6.0`, `zod@^4` (runtime); `@modelcontextprotocol/client@^2.6.0` dev-only for tests. Note: client SDK defaults to legacy negotiation; tests pin `versionNegotiation: { mode: { pin: "2026-07-28" } }`.
- **Tests:** `test/mcp-commands.test.ts` (24), `test/mcp-runtime.test.ts` (3), `test/mcp-uris-notify.test.ts` (13), `test/mcp-http.test.ts` (5: auth/origin, client-sdk CRUD/history labels, resources, subscriptions, legacy rejection), `test/mcp-bridge.test.ts` (5: proxy CRUD, SSE subscriptions, restart recovery, not-running error, parse error/exit), `test/mcp-app.test.tsx` (3: live edit/toast/history icon/undo/redo/session context, live notifications from agent+UI changes, runtime cleanup on unmount). Full suite: 148 pass; `bun run typecheck` clean (includes legacy data-dir fallback test; project renamed TUIBoard).

### Deviations from the original plan
- Bridge is a hand-rolled transparent JSON-RPC proxy rather than an SDK client; verified byte-for-byte against the real handler with the client SDK in tests, including SSE subscriptions and restart recovery.
- `ActiveBlockInfo` callback was added to `TaskModal` after the codeblock agent finished (coordination issue resolved; all shared files were integrated after the other agents' work landed).
- `UiContext` includes two extra fields (`activeBlockPath`, `historyOpen`) beyond the original draft.
- `search_tasks` returns `snippet` and `revision` per result; `get_task` includes `resource_uri` and `revision` (FNV-1a hash of task content).

## Distribution (post-plan update)

- The project publishes as the scoped npm package **`@bindothorpe/tuiboard`** (renamed from `tuiboard-tui`; unpacked names were taken) and installs the `tuiboard` command via `bin/tuiboard.js`.
- `src/cli.ts` dispatches: no args → TUI; `mcp-bridge` → stdio bridge; `mcp install [-s user|project|local] [--print]` → registers with Claude Code (default user scope, idempotent remove-then-add); `mcp print` → JSON config for any MCP host; `--version` / `--help`.
- `bridgeSpec()` prefers the globally installed `tuiboard` command and falls back to `npx -y @bindothorpe/tuiboard mcp-bridge` when invoked via npx or without a global install. Ephemeral npx/pnpm bin paths are ignored.
- The repo-root `.mcp.json` was removed: project scope overrides user scope and would force a per-repo approval prompt. User-scope registration (`tuiboard mcp install`) makes every Claude Code session in every project connect without per-repo config; docs/README updated accordingly.
- Local artifact test: `npm pack` → `npm install -g <tarball>` → launched the installed `tuiboard` under a pty, connected an MCP client via the installed `tuiboard mcp-bridge`, and listed all 15 tools / boards end-to-end.
