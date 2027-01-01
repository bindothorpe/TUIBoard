# TUIBoard — a local Trello-style TUI built with OpenTUI

A keyboard-first, mouse-friendly task board for the terminal, with an embedded MCP server so Claude sessions can read and edit your board live.

## Quick start

```bash
npm install -g @bindothorpe/tuiboard      # or: bun install -g @bindothorpe/tuiboard
tuiboard mcp install             # one-time: connect every Claude session
tuiboard                         # start the board
```

No global install:

```bash
npx -y @bindothorpe/tuiboard                      # run the TUI
npx -y @bindothorpe/tuiboard mcp install          # register the npx-based MCP server
```

Requires [Bun](https://bun.sh/) 1.3.14+ on your `PATH`. The npm package is `@bindothorpe/tuiboard` and installs the `tuiboard` command.

## Features

- Multiple boards with editable columns (default board seeds Todo / In progress / Testing / Done)
- Tasks with **title, priority, checklist, and a Notion-like markdown description**
- **Cards auto-sort by priority** (Urgent → High → Medium → Low); same-priority cards keep manual order
- Slash (`/`) block menu is a **fixed-size floating overlay**: always opens upward directly above the active block (never drops below), never resizes while filtering or scrolling, and scrolls its rows with `↑/↓`; width = active block width, flush left, active-line gray background, blue selected row
- **Notion-style block editor**: arbitrary-depth nested block tree (paragraphs, lists, to-dos, quotes, toggles, callouts, toggle headings can host children; headings/code/divider/image are leaves), active-block WYSIWYG styling (H1–H3 bold/underline/color hierarchy, styled bullets/checkboxes/quotes/code/toggles/callouts), block selection, slash/action menus, and keyboard block movement. Columns inside tasks were removed from the editor
- Notion markdown triggers: `# `/`## `/`### ` heading, `- `/`* `/`+ ` bullet, `1. `/`a. `/`i. ` numbered, `[] ` to-do, `> ` **toggle**, `" ` quote, `---` divider, fenced code; `Shift+Enter` soft line break; inline Markdown rendered on inactive blocks and raw in the active line
- Block selection: `Cmd/Ctrl+A` selects the current block (again selects all), `Shift+↑/↓` extends the range, arrows move selection, `Enter` edits, `Cmd/Ctrl+D` duplicates, `Backspace/Delete` deletes, and `Option/Alt+↑/↓` moves the active block or selected range in visible order with automatic re-parenting
- Consecutive quote blocks render as one connected blockquote with a continuous vertical bar and no gaps between lines
- **Images render directly in the task**: drag/drop or paste an image path/screenshot anywhere in a task to automatically add an image block (no image slash command needed); markdown `![alt](path)` and standalone paths still load
- **Full-page task view** with a single breadcrumb header: `▣ TUIBoard / Board name / Task name` (no arrows, no board behind, no duplicate breadcrumb); long names ellipsize with `…` to fit
- Floating dialogs (Boards, Columns, Help, Confirm) are **centered over a translucent dark scrim** (OpenTUI `opacity` layer) covering breadcrumb + page, so the board stays dimly visible behind; the bottom status bar stays visible with the dialog's controls. Scrollbars appear only when content actually overflows
- **Whole-app undo/redo** via `Cmd+Z` / `Cmd+Shift+Z` (typing bursts coalesce; moves/deletes/columns/boards are individual steps)
- **Visual history sidebar** via `Ctrl+H`: newest-first timeline of every edit with current/undo/redo markers; browse with `↑/↓`, restore with `Enter`, jump with the mouse. Agent edits land in the same history and are marked with a `✦` icon before their title.
- **MCP server for agents**: an external agent (Claude Code, etc.) can read and mutate the live board through MCP tools/resources while the TUI is running — see [Agent access (MCP)](#agent-access-mcp)
- **Clipboard shortcuts** `Cmd+C` / `Cmd+X` / `Cmd+V` (selected text, whole active line, or selected blocks as Markdown with lossless in-app block paste; system clipboard through host pasteboard with OSC 52 fallback)
- One persistent bottom status bar that switches its controls with the active view; only essential hints are shown (a contextual `Ctrl+T toggle` appears when a todo line is active)
- Flat, borderless gray overlays (`Boards`, `Columns`, `Help` anchored left under breadcrumb; `Confirm` centered)
- Arrow-key field navigation in the task editor: `↑` from the first description block goes to Priority → Title; `↓` comes back
- Everything stored locally as **one markdown file per task**
- OpenCode-style palette with **blue as the only primary color**; semantic priority colors remain (Low green, Medium blue, High amber, Urgent red)
- Selected cards use only a left border (priority color) + lighter background; selected columns keep the full blue border
- New tasks are named inline on their card; empty inline tasks are discarded on save/cancel, and empty task details are discarded when you exit them (including quitting with the task open)
- Autosave with a save-aware quit guard; no `Saved`/`Saving` indicator is shown
- Full keyboard navigation and mouse support (click, drag, wheel)

Built with [OpenTUI](https://opentui.com), React 19, and Bun.

## Installation

**Requirements:** [Bun](https://bun.sh/) 1.3.14 or later on your `PATH` (the `tuiboard` launcher runs with Bun), a terminal with mouse reporting, and optional image support via Kitty graphics, Sixel, or OpenTUI's Unicode block fallback.

### npm (recommended)

```bash
npm install -g @bindothorpe/tuiboard
tuiboard --version
```

`npm` only installs the package; the launcher uses Bun at runtime. Update with `npm update -g @bindothorpe/tuiboard` (or `npm install -g @bindothorpe/tuiboard@latest`). If `tuiboard` is not found afterward, make sure your npm global bin directory (from `npm prefix -g`/bin) is on your `PATH`.

### Bun

```bash
bun install -g @bindothorpe/tuiboard
tuiboard --version
```

### Run without installing

```bash
npx -y @bindothorpe/tuiboard
# or
bunx @bindothorpe/tuiboard
```

### Connect Claude sessions (one-time)

```bash
tuiboard mcp install
```

Registers the MCP server at Claude Code **user scope** so every Claude Code session in every project can use it. Start `tuiboard` before using the tools. See [Agent access (MCP)](#agent-access-mcp) for other hosts and scopes.

### Uninstall

```bash
npm uninstall -g @bindothorpe/tuiboard
# or: bun remove -g @bindothorpe/tuiboard
claude mcp remove tuiboard -s user   # optional: unregister the MCP server
```

## Run from source

```bash
bun install
bun start        # or: bun dev (watch mode)
```

Checks:

```bash
bun run typecheck
bun test
```

## Data storage

By default boards live in `~/.local/share/tuiboard` (or `$XDG_DATA_HOME/tuiboard`).
Point it elsewhere with `TUIBOARD_DIR`:

```bash
TUIBOARD_DIR=~/notes/tuiboard tuiboard
```

Data from the pre-rename `opentui-taskboard` directory is picked up automatically while no `tuiboard` directory exists, and `OPENTUI_TASKBOARD_DIR` is still accepted as a legacy alias for `TUIBOARD_DIR`.

Layout:

```text
<data dir>/
  boards/
    <board-id>/
      board.json                 # board name + column order/names
      <column-id>/
        <task-id>-<slug>.md      # one markdown file per task
```

Task files use YAML-compatible frontmatter plus a markdown body:

```md
---
id: "t_4f2a9c11"
title: "Design board layout"
priority: high
order: 0
---

# Plan

Make it **pretty** and fast.

- [ ] columns
- [x] cards

::: toggle
Notes

  - nested child item

:::

![My screenshot](</tmp/Screenshot 2026-12-31 at 15.22.15.png>)
```

- `priority`: `low` | `medium` | `high` | `urgent` (default `medium`)
- `order`: position within the priority group
- Legacy `due` and `tags` frontmatter is ignored and dropped on the next save.
- Checklist progress on cards is computed from `- [ ]` / `- [x]` items in the body.
- Side-by-side column blocks use `::: columns`, `===` lane separators, and a closing `:::`.
- Nested children are stored as indented blocks under their parent (blank line separates parent from children). Toggle lists, callouts, and toggle headings use fenced blocks: `::: toggle`, `::: toggle collapsed`, `::: callout`, `::: toggle-heading <level> [collapsed]`, with the title before the first blank line and child blocks after it. Existing flat task files load unchanged; legacy `::: columns` files still parse/render.
- Images are auto-detected from dropped/pasted image paths or `![alt](path)` markdown and stored as image blocks; the Image and columns slash commands were removed.
- Cards are sorted by priority whenever boards load or change. Relative order inside the same priority group is preserved, so `Shift+↑/↓` and drag reordering work within a group; moving across priorities snaps into the sorted position.
- Columns keep a 24-column minimum width; when the terminal is too narrow for all columns, the board scrolls horizontally and keeps the selected column in view. Overflowing column card lists show a thin half-cell (`▐`) scrollbar overlay instead of the wide native bar. Long column headers ellipsize with `…` before the task count. There are no `+ New task` labels at the bottom of columns — use `n` or `Enter` to add a task.
- Images can be written as `![alt](path)`, `![](<path with spaces>)`, or as a standalone local image path line (spaces may be escaped as `\ `, matching pasted screenshot paths). `~`, relative paths, `file://`, `http(s)://`, and `data:image/` sources work. The card shows a `▧` indicator when a task contains an image.

Writes are debounced, serialized, and atomic (temp file + rename). Renamed tasks, moved tasks, deleted columns, and deleted boards are cleaned up on disk. If you edit `.md` files by hand, keep the frontmatter keys and `board.json` valid.

## Keyboard

### Board

| Key | Action |
| --- | --- |
| `←` / `→` | Move between columns |
| `Tab` / `Shift+Tab` | Cycle columns |
| `↑` / `↓` | Move between cards |
| `Enter` | Open selected task (creates a task in an empty column). While naming a new task, saves the inline name; press `Enter` again to open its details |
| `n` | New task in the current column: type the name directly on the card; `Enter` saves it, `Esc` cancels |
| `Shift+←` / `Shift+→` | Move selected card to previous / next column |
| `Shift+↑` / `Shift+↓` | Reorder card within its priority group |
| `Delete` / `Backspace` | Delete selected task (with confirmation) |
| `b` | Boards menu: switch, create (`n`), rename (`r`), delete (`d`) |
| `c` | Columns manager: `↑↓` select, `Shift+↑↓` reorder, `Enter`/`r` rename, `n` add, `d` delete |
| `?` | Keyboard & mouse help (`↑↓/PgUp/PgDn/Home/End` scroll) |
| `Cmd+Z` / `Cmd+Shift+Z` | Undo / redo last action (whole app) |
| `Ctrl+H` | Toggle the visual history sidebar (`←` from the first column or click a row to focus; `↑/↓` select, `Enter` restore, `→` back to board, mouse click jumps) |
| `Ctrl+C` twice | Quit guard (hint hidden): if unsaved, saves immediately and shows `Saving… close again once saved`; second press while saving shows `Saving… close again shortly`; quits only after save completes. If already saved, first press shows `Press Ctrl+C again to quit`. |

`Esc` never quits from the board. Delete confirmations default to **Cancel**: `←` selects Delete, `→` selects Cancel, `Enter` confirms the selected choice, `Esc` cancels. Slash menu selected command is blue-filled.

### Task editor (full page)

| Key | Action |
| --- | --- |
| `Tab` / `Shift+Tab` | Never navigate fields. Indent / outdent the active block under the previous eligible parent; at root they do nothing (code blocks indent with Tab) |
| `↑` / `↓` | Move the cursor between soft lines inside the active block first; at first/last line move to previous/next visible block; `↑` at the very top → Priority → Title |
| `←` / `→` | When the Priority row is focused, change priority (Title uses them for text cursor) |
| `Enter` | Split/create a block below. Lists and quotes continue; pressing Enter on an empty todo/bulleted/numbered item removes that empty item and creates/focuses a fresh paragraph block; headings create a new paragraph; toggle/callout enter a child paragraph; code inserts a newline |
| `Shift+Enter` | Soft line break inside the same block with no extra padding (all description text blocks + code) |
| `# `, `## `, `### ` | Heading 1–3 from a paragraph |
| `- `, `* `, `+ ` | Bulleted list from a paragraph |
| `1. `, `a. `, `i. ` | Numbered list from a paragraph |
| `[] ` | To-do item |
| `> ` | Toggle list |
| `" ` | Quote block |
| `---` | Divider (creates a fresh paragraph after it) |
| ` ``` ` + space | Code block (optional language: ` ```ts ` + space) |
| `/` | Open the fixed-height grouped block menu always upward above the active block (Suggested/recent first, then Basic blocks, Media, Actions; type to filter, `↑`/`↓` select and scroll, `Enter` apply, `Esc` close) |
| `/turn` | Open the Turn into picker to convert the active/selected block(s) |
| `Cmd/Ctrl+/` | Searchable Block actions menu: Turn into + Duplicate/Delete for the active block or selected range |
| `Cmd/Ctrl+A` | Select the active block; press again to select all blocks |
| `Shift+↑` / `Shift+↓` | Extend block selection range |
| `Enter` (selection) | Edit the focused selected block |
| `Cmd/Ctrl+D` | Duplicate the active block or selected block range |
| `Backspace` / `Delete` (selection) | Delete selected blocks |
| `Option/Alt+↑` / `Option/Alt+↓` | Move the active block or selected range in visible document order; crosses nesting boundaries and re-parents automatically. A moved parent carries its children |
| `Cmd/Ctrl+Enter` (or `Ctrl+T`) | Toggle the active to-do or collapse/expand a toggle/toggle heading (the hint bar shows `Ctrl+Enter toggle` on collapsible blocks); in a code block, insert a paragraph below |
| `↓` at end of container | On the last item inside a toggle/callout, or last line of a code block, exit and create a new paragraph outside it |
| `Backspace` at block start | Formatted block resets to a paragraph first; next Backspace outdents a nested block or merges text into the previous visible block. Empty block deletes/merges |
| `Ctrl+X` | Delete the active block (or selected blocks) |
| `Ctrl+P` | Cycle priority (cards re-sort immediately) |
| `Esc` | Close task view (closes the slash/action menu first; never quits from the editor) |

Typing `/` opens a fixed-height floating menu anchored above the active block and grouped by category. Recently used commands appear first under Suggested. The menu **always opens upward** (never flips below), keeps a constant height (8 rows) while scrolling/filtering, scrolls internally with `↑/↓` and shows `↑ more` / `↓ more` in its footer, matches the active-line width and gray background, is flush left with no indent, and the selected command row uses the primary blue fill with dark text. Columns and the Image command were removed from the menu; dropping/pasting an image path or screenshot auto-adds an image block. There are no hover drag handles — block movement and block menus are keyboard-driven.

**Block visuals while editing:** terminals cannot resize fonts, so heading hierarchy uses terminal styling live: Heading 1 is bold + underline + accent blue, Heading 2 is bold + sky blue, Heading 3 is bold + muted; bullets, checkboxes, blockquote bars, code boxes, toggle disclosure arrows (`▸`/`▾`), and tinted callouts render as real blocks while active. The active line shows raw inline Markdown; inactive lines render inline formatting. Toggle/callout children are indented with a blank row after the container header (consistent spacing between child items); collapsed toggles/toggle headings hide children and persist their collapsed state in Markdown. Long descriptions use a thin 1-cell half-block (`▐`) scrollbar overlay instead of the wide native scrollbar; the board's column scrollbar uses the same style.

**Soft lines:** `Shift+Enter` inserts a newline inside the current block. Continuation lines align under the block text (bullet/checkbox/number on the first line only); quote lines share the continuous blockquote bar. In markdown, paragraph continuation lines stay newlines, list/todo continuation lines are indented and reattach on reload, quote lines use `> ` per line, and heading soft breaks reload as consecutive heading blocks (text preserved).

**Quotes:** consecutive quote blocks sit on adjacent rows with a continuous vertical bar and no blank row between them; spacing appears after the quote run ends.
Inline markdown (`**bold**`, `*italic*`, `~~strike~~`, `` `code` ``, `[link](url)`) is styled in rendered blocks; the active block shows raw markdown while editing.

**Exiting a task with no content removes it** instead of saving an empty "Untitled task" (title and description both empty — even if priority was changed). This applies on `Esc` and when quitting with the task open.

**Checkboxes & toggles:** while a todo line is active, the bottom hint adds `Ctrl+T toggle`; `Cmd/Ctrl+Enter` or `Ctrl+T` toggles it. When on a toggle or toggle heading, the bottom hint shows `Ctrl+Enter toggle`. Clicking the `[ ]` / `[x]` glyph with the mouse also toggles it. Clicking a toggle arrow collapses/expands its children; `Cmd/Ctrl+Enter` toggles a toggle or toggle heading from the keyboard.

**Images:** drag/drop or paste an image path or screenshot anywhere in the task to automatically add an image block (no slash command required); standalone image path lines and `![alt](path)` markdown also load on save/reload. An active image block shows its path and preview; `Enter` adds a paragraph below, `Ctrl+X` deletes it. `↑`/`↓` move past the image. If a path cannot be loaded the block shows `Image not found` / `Failed to load image`.

Some terminals do not report modified Enter; use `Ctrl+T` there (it works in every terminal for toggling to-dos/toggles and leaving code blocks).

### Mouse

- Click a card to open it; click priority chips, `[ ]` checkboxes, floating slash-menu items, and buttons
- Drag a card to move it between columns or reorder it within the same priority group
- Mouse wheel scrolls cards inside a column, the task editor, and (when columns overflow) the board horizontally; `Shift`+wheel also scrolls horizontally
- Task deletion is available from the board with the `Delete` key (with confirmation); there is no bottom-bar "Delete task" action

## Slash command extension

Block commands live in `src/editor/slash-commands.ts`. Register a new block type from anywhere at startup:

```ts
import { registerSlashCommand } from "./src/editor/slash-commands.ts"

const unregister = registerSlashCommand({
  id: "customnote",
  title: "Custom note",
  description: "Highlighted note",
  icon: "!",
  keywords: ["customnote", "note", "tip"],
  run({ blocks, path }) {
    // transform/insert blocks using helpers from src/editor/block-tree.ts
    return { blocks, path }
  },
})
```

The menu filters by title, description, id, and keywords, and supports more than seven items with scrolling.

## Agent access (MCP)

The running TUI hosts an embedded [Model Context Protocol](https://modelcontextprotocol.io) server on a loopback port so an external agent can inspect and edit the live board. The TUI process stays the single writer: every agent mutation goes through the same action/history/autosave path as keyboard and mouse edits.

### Connect any Claude session (one-time setup)

Install the CLI globally (or use `npx`), then register the MCP server once for your user:

```bash
tuiboard mcp install
# or, without a global install:
npx -y @bindothorpe/tuiboard mcp install
```

This runs `claude mcp add --scope user tuiboard -- tuiboard mcp-bridge` (or registers `npx -y @bindothorpe/tuiboard mcp-bridge` if `tuiboard` is not on PATH), making the server available to **every Claude Code session in every project**. Re-running the command replaces the existing entry, so it is safe to repeat.

Then use it from any directory:

```bash
tuiboard    # terminal 1: start the TUI (writes <data dir>/mcp-runtime.json)
claude      # terminal 2: any directory; /mcp shows tuiboard connected
```

How it works:
- The registered stdio bridge auto-discovers the running TUI from `mcp-runtime.json`; no ports or tokens to configure. If the TUI restarts on a new port/token, the bridge re-reads the runtime file automatically.
- Start the TUI first. If it is not running, tool calls return a clear `TUIBoard TUI is not running` error; start `tuiboard` and reconnect (`/mcp`).
- Other MCP hosts (Claude Desktop, etc.): `tuiboard mcp print` outputs the JSON config snippet.
- Other install scopes: `tuiboard mcp install --scope project` (or `local`); `tuiboard mcp install --print` shows the command without running it.
- Supported protocol revision: **MCP `2026-07-28`** (stateless; no legacy `initialize` handshake). Current Claude Code and v2 SDK clients are supported; older clients fail with an unsupported-protocol-version error.

### Agent edits in the TUI

- Agent writes appear live, show a toast `Agent: <action>`, and are pushed onto the **same undo/history stack** — `Cmd+Z` reverts them.
- In the `Ctrl+H` history sidebar every agent edit is listed with a `✦` icon before its title, e.g. `✦ Agent: created task "Fix login"`.
- Destructive tools carry `destructiveHint: true`; deletes execute immediately on confirm-less tool calls, so configure your host's tool-permission policy accordingly.

### Tools

Read: `list_boards`, `get_board`, `get_task`, `search_tasks`.
Task writes: `create_task`, `update_task`, `move_task`, `delete_task`.
Column writes: `create_column`, `rename_column`, `reorder_column`, `delete_column`.
Board writes: `create_board`, `rename_board`, `delete_board`.

- Task descriptions are **Markdown** (Notion-style blocks: headings, lists, `- [ ]` todos, quotes, code fences, `::: toggle`/`::: callout` fences, images) parsed via the editor's block parser. `update_task` with `markdown` replaces the whole body.
- `update_task` / `create_task` validate IDs and return the updated task plus a resource URI and revision.
- Full schemas: run `bun run typecheck` or see `docs/mcp-plan.md`.

### Resources and live updates

| URI | Content |
| --- | --- |
| `tuiboard://boards` | Board list, active board, counts |
| `tuiboard://board/{boardId}` | Board with columns and task summaries |
| `tuiboard://task/{taskId}` | Full task: markdown, priority, checklist stats, revision |
| `tuiboard://session/current` | Live UI context: active board, open task, selection, active block, overlay, history sidebar state |

Agents can open `subscriptions/listen` for any of these URIs (and `resourcesListChanged`). Change notifications are URI-only and coalesced (150 ms trailing window); clients re-read the resource. Human edits notify too, so the agent sees live TUI changes.

### How it works and security

- `src/mcp/http.ts` serves `POST /mcp` on `127.0.0.1` with an ephemeral port via `Bun.serve`, using `@modelcontextprotocol/server` v2 (`createMcpHandler`, stateless per-request `McpServer`).
- **Auth**: every run generates a fresh 32-byte bearer token stored in `<data dir>/mcp-runtime.json` (mode `0600`, removed on quit); requests must send `Authorization: Bearer <token>`. `Origin` and `Host` headers are validated (DNS-rebinding protection); non-loopback origins are rejected with `403`. No CORS.
- `src/mcp/bridge.ts` is a transparent stdio ↔ HTTP JSON-RPC proxy: it reads the runtime file per request, derives the required `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` headers from each message, forwards plain JSON and SSE streams (`subscriptions/listen`), retry-once on TUI restart, and writes only JSON-RPC to stdout.
- Runtime discovery file: `<data dir>/mcp-runtime.json` (`version`, `pid`, `port`, `token`, `startedAt`), atomic write, stale files overwritten on next start.
- To disable/avoid agents: just don't connect a client; stop the TUI and the endpoint and runtime file go away. No persistent secret is stored.

## Project layout

```text
bin/
  tuiboard.js                npm bin launcher (`#!/usr/bin/env bun`)
src/
  cli.ts                     CLI: TUI start, mcp-bridge, mcp install/print
  index.tsx                  entry: renderer config (no built-in Ctrl+C exit)
  App.tsx                    state, autosave, keyboard routing, overlays, MCP backend adapter
  paths.ts                   data directory resolution (shared with the MCP bridge)
  storage.ts                 load/save, atomic writes, serialized save queue
  mcp/
    types.ts                 TUIBoardBackend, UiContext, CommandError
    payloads.ts              task/board/session payload builders and URIs
    commands.ts              pure board/task/column CRUD commands
    tools.ts                 MCP tool registrations (zod schemas)
    resources.ts             MCP resources + templates
    uris.ts                  state-diff -> changed resource URIs
    notify.ts                coalesced resource update notifier
    runtime.ts               mcp-runtime.json discovery file (0600)
    server.ts                McpServer factory (capabilities, registration)
    http.ts                  loopback Streamable HTTP + auth + lifecycle
    bridge.ts                stdio <-> HTTP JSON-RPC proxy for MCP hosts
    labels.ts                agent history label (`✦ Agent: ...`) helpers
  model/
    types.ts                 Task/Board/Block types + priority metadata
    blocks.ts                markdown <-> block parsing/serialization (incl. images)
    frontmatter.ts           task file encode/decode
    board-ops.ts             pure board/task/column operations + priority sorting
  editor/
    block-tree.ts            nested block paths, indent/outdent, visible-order moves, insert/delete/toggle helpers
    slash-commands.ts        extensible slash command registry, conversions, Turn into/action commands
  clipboard.ts               system clipboard bridge (host + OSC 52)
  ui/
    Header.tsx               single breadcrumb row (TUIBoard / board / task)
    BoardView.tsx            columns, cards, drag & drop
    TaskModal.tsx            full-page task editor + floating slash menu + images
    BoardSwitcher.tsx        flat left-anchored boards panel
    ColumnsManager.tsx       flat left-anchored columns panel
    Dialogs.tsx              flat confirm dialog, flat help panel, toast
    HistorySidebar.tsx       Ctrl+H visual history timeline sidebar
    StatusBar.tsx            persistent context-sensitive bottom controls
    image-source.ts          image path / URL resolution
    inline-markdown.tsx      inline markdown styling
    theme.ts                 OpenCode-style black/gray palette with blue primary
test/
  model.test.ts              parsing, frontmatter, block tree, slash commands, ops, sorting
  storage.test.ts            disk round-trips, cleanup, save queue, sort-on-load
  app.test.tsx               React/OpenTUI interaction tests (keyboard, mouse, images, quit, history)
  mcp-commands.test.ts       pure MCP command CRUD, markdown round-trips, errors
  mcp-runtime.test.ts        runtime discovery file write/read/permissions/cleanup
  mcp-uris-notify.test.ts    resource diffing and notification coalescing
  mcp-http.test.ts           HTTP server auth, client SDK CRUD, resources, subscriptions
  mcp-bridge.test.ts         stdio bridge proxy, SSE streaming, restart recovery, not-running error
  mcp-app.test.tsx           App + MCP end-to-end (live edits, toast, history icon, undo, session)
  cli.test.ts                CLI dispatch, mcp print/install, fake-claude registration, mcp-bridge command
docs/mcp-plan.md             MCP integration design and implementation plan
```

## Known limits

- One-running-instance assumption: concurrent app instances on the same data dir are not locked.
- The active board is not remembered across restarts; boards load in directory-name order and the first one opens.
- Columns inside tasks are no longer created by the editor (legacy `::: columns` markdown still parses/renders for old files).
- Headings cannot literally resize fonts in a terminal; hierarchy is approximated with bold/underline/color/accent treatments.
- Image blocks are added automatically from dropped/pasted image paths or markdown `![alt](path)`; there is no Image slash command.
- Block selection, action menus, and block movement are keyboard-driven (no drag-to-move or hover handles).
- Image blocks have a fixed preview size (fitted, aspect preserved) and no caption/alt editor; edit `![alt](path)` in the `.md` file to change alt text.
- The overall theme is fixed (no theme picker).
- Undo history is in-session only (cleared on restart) and does not restore cursor/selection.
- Cmd shortcuts and `Shift+Enter` require a terminal that reports modifiers through the keyboard protocol (e.g. Kitty/Ghostty).
- Soft-break grouping inside a quote or heading reloads as consecutive blocks (all text lines preserved; quotes still render as one connected blockquote).
- No search or archive yet.
- MCP server supports only protocol revision `2026-07-28`; legacy MCP clients are rejected. The TUI must be running (no headless/file fallback). Two TUI instances on the same data dir race on `mcp-runtime.json`; the last started instance owns the endpoint.
- Agent deletes are immediate and permanent on disk (only an in-session `Cmd+Z` in the TUI can restore them); there is no server-side confirmation step. Host approval policies should gate destructive tools.
- Agent task updates replace the description body from the snapshot at call time; concurrent human keystrokes between an agent read and write can be overwritten (no optimistic-concurrency check yet).
