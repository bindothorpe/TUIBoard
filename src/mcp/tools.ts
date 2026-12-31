import * as z from "zod/v4";
import type { McpServer } from "@modelcontextprotocol/server";
import type { AppData } from "../model/types.ts";
import {
  createBoardCommand,
  createColumnCommand,
  createTaskCommand,
  deleteBoardCommand,
  deleteColumnCommand,
  deleteTaskCommand,
  getBoardCommand,
  getTaskCommand,
  listBoardsCommand,
  moveTaskCommand,
  renameBoardCommand,
  renameColumnCommand,
  reorderColumnCommand,
  searchTasksCommand,
  updateTaskCommand,
  type CommandOutcome,
} from "./commands.ts";
import { agentHistoryLabel, agentToast } from "./labels.ts";
import { CommandError, type TUIBoardBackend } from "./types.ts";

type ToolResponse = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

function errorResult(code: string, message: string): ToolResponse {
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify({ error: { code, message } }) }],
  };
}

function execute<T>(fn: () => T): ToolResponse {
  try {
    const result = fn();
    return {
      content: [{ type: "text", text: JSON.stringify(result) }],
      structuredContent: result as unknown as Record<string, unknown>,
    };
  } catch (error) {
    if (error instanceof CommandError) return errorResult(error.code, error.message);
    return errorResult("internal", error instanceof Error ? error.message : String(error));
  }
}

function requireData(backend: TUIBoardBackend): AppData {
  const data = backend.snapshot();
  if (!data) throw new CommandError("not_ready", "TUIBoard data is still loading");
  return data;
}

function applyOutcome<T>(backend: TUIBoardBackend, outcome: CommandOutcome<T>): T {
  if (outcome.data) {
    const nextData = outcome.data;
    backend.commit(() => nextData, {
      historyLabel: agentHistoryLabel(outcome.summary),
      toast: agentToast(outcome.summary),
    });
  }
  return outcome.result;
}

const prioritySchema = z.enum(["low", "medium", "high", "urgent"]);
const boardIdSchema = z.string().min(1).optional();
const taskIdSchema = z.string().min(1);
const columnIdSchema = z.string().min(1);

const readAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true };
const writeAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false };
const deleteAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false };

export function registerTUIBoardTools(server: McpServer, backend: TUIBoardBackend): void {
  // ---- Reads ---------------------------------------------------------------

  server.registerTool(
    "list_boards",
    {
      title: "List boards",
      description:
        "List all boards with id, name, active flag, column count, task count, and resource URI. Call this first to discover board IDs.",
      annotations: readAnnotations,
    },
    async () => execute(() => listBoardsCommand(requireData(backend))),
  );

  server.registerTool(
    "get_board",
    {
      title: "Get board",
      description:
        "Get one board (defaults to the active board) with its columns and task summaries (id, title, priority, checklist stats, order). Use get_task for full task content.",
      inputSchema: z.object({ boardId: boardIdSchema.describe("Board id; defaults to the active board") }),
      annotations: readAnnotations,
    },
    async (args) => execute(() => getBoardCommand(requireData(backend), args)),
  );

  server.registerTool(
    "get_task",
    {
      title: "Get task",
      description:
        "Get a full task: board/column ids, title, priority, markdown description, checklist stats, index, and revision.",
      inputSchema: z.object({ taskId: taskIdSchema.describe("Task id") }),
      annotations: readAnnotations,
    },
    async (args) => execute(() => getTaskCommand(requireData(backend), args)),
  );

  server.registerTool(
    "search_tasks",
    {
      title: "Search tasks",
      description: "Case-insensitive substring search across task titles and markdown descriptions.",
      inputSchema: z.object({
        query: z.string().min(1).describe("Text to search for"),
        boardId: boardIdSchema.describe("Optional board id to restrict the search"),
        limit: z.number().int().min(1).max(100).optional().describe("Maximum results (default 20, max 100)"),
      }),
      annotations: readAnnotations,
    },
    async (args) => execute(() => searchTasksCommand(requireData(backend), args)),
  );

  // ---- Task writes ---------------------------------------------------------

  server.registerTool(
    "create_task",
    {
      title: "Create task",
      description:
        "Create a task in a column. `markdown` is a Notion-style markdown description (headings, lists, - [ ] todos, quotes, code fences, ::: toggle/callout fences, images). The new task is live in the TUI and undoable with Cmd+Z.",
      inputSchema: z.object({
        boardId: boardIdSchema.describe("Board id; defaults to the active board"),
        columnId: columnIdSchema.describe("Target column id (see get_board)"),
        title: z.string().min(1).describe("Task title"),
        markdown: z.string().optional().describe("Task description as markdown"),
        priority: prioritySchema.optional().describe("Priority; defaults to medium"),
      }),
      annotations: writeAnnotations,
    },
    async (args) =>
      execute(() => applyOutcome(backend, createTaskCommand(requireData(backend), args))),
  );

  server.registerTool(
    "update_task",
    {
      title: "Update task",
      description:
        "Update a task's title, priority, and/or markdown description. `markdown` replaces the whole description body (converted to the editor's block tree); omit it to leave the description untouched.",
      inputSchema: z.object({
        taskId: taskIdSchema.describe("Task id"),
        title: z.string().min(1).optional().describe("New title"),
        priority: prioritySchema.optional().describe("New priority"),
        markdown: z.string().optional().describe("New description as markdown (replaces whole body)"),
      }),
      annotations: writeAnnotations,
    },
    async (args) =>
      execute(() => applyOutcome(backend, updateTaskCommand(requireData(backend), args))),
  );

  server.registerTool(
    "move_task",
    {
      title: "Move task",
      description:
        "Move a task to another column and/or position. Cards auto-sort by priority, so the final position is within its priority group.",
      inputSchema: z.object({
        taskId: taskIdSchema.describe("Task id"),
        columnId: columnIdSchema.describe("Destination column id"),
        index: z.number().int().min(0).optional().describe("Insertion index in the destination column; defaults to the end"),
      }),
      annotations: writeAnnotations,
    },
    async (args) =>
      execute(() => applyOutcome(backend, moveTaskCommand(requireData(backend), args))),
  );

  server.registerTool(
    "delete_task",
    {
      title: "Delete task",
      description:
        "Permanently delete a task. Executes immediately and removes its markdown file on the next save. Returns the deleted task snapshot; Cmd+Z in the TUI can still undo it while the session lives.",
      inputSchema: z.object({ taskId: taskIdSchema.describe("Task id") }),
      annotations: deleteAnnotations,
    },
    async (args) =>
      execute(() => applyOutcome(backend, deleteTaskCommand(requireData(backend), args))),
  );

  // ---- Column writes -------------------------------------------------------

  server.registerTool(
    "create_column",
    {
      title: "Create column",
      description: "Create a column on a board (optionally at an index). Columns hold 24-column minimum width in the TUI.",
      inputSchema: z.object({
        boardId: boardIdSchema.describe("Board id; defaults to the active board"),
        name: z.string().min(1).describe("Column name"),
        index: z.number().int().min(0).optional().describe("Insertion index; defaults to the end"),
      }),
      annotations: writeAnnotations,
    },
    async (args) =>
      execute(() => applyOutcome(backend, createColumnCommand(requireData(backend), args))),
  );

  server.registerTool(
    "rename_column",
    {
      title: "Rename column",
      description: "Rename a column. `boardId` is optional; when omitted the column id is looked up across boards.",
      inputSchema: z.object({
        boardId: boardIdSchema.describe("Board id; optional when column ids are unique"),
        columnId: columnIdSchema.describe("Column id"),
        name: z.string().min(1).describe("New column name"),
      }),
      annotations: writeAnnotations,
    },
    async (args) =>
      execute(() => applyOutcome(backend, renameColumnCommand(requireData(backend), args))),
  );

  server.registerTool(
    "reorder_column",
    {
      title: "Reorder column",
      description: "Move a column to a new position on its board.",
      inputSchema: z.object({
        boardId: boardIdSchema.describe("Board id; optional when column ids are unique"),
        columnId: columnIdSchema.describe("Column id"),
        index: z.number().int().min(0).describe("Target column index (0-based)"),
      }),
      annotations: writeAnnotations,
    },
    async (args) =>
      execute(() => applyOutcome(backend, reorderColumnCommand(requireData(backend), args))),
  );

  server.registerTool(
    "delete_column",
    {
      title: "Delete column",
      description:
        "Permanently delete a column and all its tasks. Executes immediately; the last column on a board cannot be deleted. Returns the deleted column snapshot.",
      inputSchema: z.object({
        boardId: boardIdSchema.describe("Board id; optional when column ids are unique"),
        columnId: columnIdSchema.describe("Column id"),
      }),
      annotations: deleteAnnotations,
    },
    async (args) =>
      execute(() => applyOutcome(backend, deleteColumnCommand(requireData(backend), args))),
  );

  // ---- Board writes --------------------------------------------------------

  server.registerTool(
    "create_board",
    {
      title: "Create board",
      description: "Create a new board with the default Todo / In progress / Testing / Done columns and open it in the TUI.",
      inputSchema: z.object({ name: z.string().min(1).describe("Board name") }),
      annotations: writeAnnotations,
    },
    async (args) =>
      execute(() => applyOutcome(backend, createBoardCommand(requireData(backend), args))),
  );

  server.registerTool(
    "rename_board",
    {
      title: "Rename board",
      description: "Rename a board.",
      inputSchema: z.object({
        boardId: z.string().min(1).describe("Board id"),
        name: z.string().min(1).describe("New board name"),
      }),
      annotations: writeAnnotations,
    },
    async (args) =>
      execute(() => applyOutcome(backend, renameBoardCommand(requireData(backend), args))),
  );

  server.registerTool(
    "delete_board",
    {
      title: "Delete board",
      description:
        "Permanently delete a board and all its columns/tasks. Executes immediately; the last board cannot be deleted. Returns the deleted board snapshot.",
      inputSchema: z.object({ boardId: z.string().min(1).describe("Board id") }),
      annotations: deleteAnnotations,
    },
    async (args) =>
      execute(() => applyOutcome(backend, deleteBoardCommand(requireData(backend), args))),
  );
}
