import { parseMarkdown, paragraph, serializeMarkdown } from "../model/blocks.ts";
import {
  addColumn,
  addTask,
  createBoardInData,
  createTask,
  deleteBoardFromData,
  deleteColumn,
  deleteTask,
  findColumn,
  getActiveBoard,
  mapBoard,
  moveTask,
  renameColumn,
  updateTask,
} from "../model/board-ops.ts";
import { isPriority } from "../model/types.ts";
import type { AppData, Block, Board, Column, Priority, Task } from "../model/types.ts";
import {
  boardPayload,
  boardPayloadOf,
  boardsPayload,
  boardUri,
  findTaskAcrossBoards,
  taskPayload,
  taskPayloadFromLocation,
  taskRevision,
  taskSummaryOf,
  taskUri,
  type BoardPayload,
  type BoardsPayload,
  type TaskPayload,
  type TaskSummary,
} from "./payloads.ts";
import { CommandError } from "./types.ts";

export interface CommandOutcome<T = unknown> {
  /** Next state to commit, or null when the operation was a no-op. */
  data: AppData | null;
  result: T;
  summary: string;
}

function nonEmpty(value: string, field: string): string {
  const trimmed = value.trim();
  if (trimmed === "") throw new CommandError("invalid", `${field} must be non-empty`);
  return trimmed;
}

function requireBoard(data: AppData, boardId?: string): Board {
  if (boardId === undefined) return getActiveBoard(data);
  const board = data.boards.find((candidate) => candidate.id === boardId);
  if (!board) {
    throw new CommandError(
      "not_found",
      `Board "${boardId}" not found. Available boards: ${data.boards.map((b) => b.id).join(", ") || "(none)"}`,
    );
  }
  return board;
}

function requireColumnInBoard(board: Board, columnId: string): { index: number; column: Column } {
  const entry = findColumn(board, columnId);
  if (!entry) {
    throw new CommandError(
      "not_found",
      `Column "${columnId}" not found on board "${board.id}". Available columns: ${board.columns.map((c) => c.id).join(", ") || "(none)"}`,
    );
  }
  return entry;
}

function resolveColumnBoard(
  data: AppData,
  columnId: string,
  boardId?: string,
): { board: Board; index: number; column: Column } {
  if (boardId !== undefined) {
    const board = requireBoard(data, boardId);
    const entry = requireColumnInBoard(board, columnId);
    return { board, ...entry };
  }
  for (const board of data.boards) {
    const entry = findColumn(board, columnId);
    if (entry) return { board, ...entry };
  }
  throw new CommandError(
    "not_found",
    `Column "${columnId}" not found on any board. Boards: ${data.boards.map((b) => b.id).join(", ") || "(none)"}`,
  );
}

function blocksFromMarkdown(markdown: string): Block[] {
  const blocks = parseMarkdown(markdown, false);
  return blocks.length > 0 ? blocks : [paragraph()];
}

function requiredTask(data: AppData, taskId: string) {
  const location = findTaskAcrossBoards(data, taskId);
  if (!location) throw new CommandError("not_found", `Task "${taskId}" not found`);
  return location;
}

function displayTitle(task: Pick<Task, "title">): string {
  return task.title.trim() || "Untitled task";
}

function validateIndex(index: number, max: number, field = "index"): number {
  if (!Number.isInteger(index) || index < 0 || index > max) {
    throw new CommandError("invalid", `${field} must be an integer between 0 and ${max}`);
  }
  return index;
}

function validatePriority(priority: Priority): Priority {
  if (!isPriority(priority)) throw new CommandError("invalid", `priority must be one of: low, medium, high, urgent`);
  return priority;
}

// ---- Reads -----------------------------------------------------------------

export function listBoardsCommand(data: AppData): BoardsPayload {
  return boardsPayload(data);
}

export function getBoardCommand(data: AppData, input: { boardId?: string } = {}): BoardPayload {
  return boardPayload(data, input.boardId);
}

export function getTaskCommand(data: AppData, input: { taskId: string }): TaskPayload {
  return taskPayload(data, input.taskId);
}

export interface SearchTasksInput {
  query: string;
  boardId?: string;
  limit?: number;
}

export interface SearchResult extends TaskSummary {
  boardId: string;
  boardName: string;
  columnName: string;
  snippet: string;
  revision: string;
  resource_uri: string;
}

export interface SearchTasksPayload {
  query: string;
  total: number;
  results: SearchResult[];
}

function markdownSnippet(markdown: string, query: string, radius = 48): string {
  const normalized = markdown.replace(/\s+/g, " ").trim();
  if (normalized === "") return "";
  const index = normalized.toLowerCase().indexOf(query.toLowerCase());
  if (index === -1) {
    return normalized.length > radius * 2 ? `${normalized.slice(0, radius * 2 - 1)}…` : normalized;
  }
  const start = Math.max(0, index - radius);
  const end = Math.min(normalized.length, index + query.length + radius);
  return `${start > 0 ? "…" : ""}${normalized.slice(start, end)}${end < normalized.length ? "…" : ""}`;
}

export function searchTasksCommand(data: AppData, input: SearchTasksInput): SearchTasksPayload {
  const query = input.query.trim();
  if (query === "") throw new CommandError("invalid", "query must be non-empty");
  const limit = input.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new CommandError("invalid", "limit must be an integer between 1 and 100");
  }
  const boards = input.boardId !== undefined ? [requireBoard(data, input.boardId)] : data.boards;
  const needle = query.toLowerCase();
  const matches: SearchResult[] = [];
  for (const board of boards) {
    for (const column of board.columns) {
      column.tasks.forEach((task, index) => {
        const markdown = serializeMarkdown(task.blocks);
        if (!`${task.title}\n${markdown}`.toLowerCase().includes(needle)) return;
        matches.push({
          ...taskSummaryOf(task, column.id, index),
          boardId: board.id,
          boardName: board.name,
          columnName: column.name,
          snippet: markdownSnippet(markdown, query),
          revision: taskRevision(task),
          resource_uri: taskUri(task.id),
        });
      });
    }
  }
  return { query, total: matches.length, results: matches.slice(0, limit) };
}

// ---- Task writes -----------------------------------------------------------

export interface CreateTaskInput {
  boardId?: string;
  columnId: string;
  title: string;
  markdown?: string;
  priority?: Priority;
}

export function createTaskCommand(data: AppData, input: CreateTaskInput): CommandOutcome<TaskPayload> {
  const board = requireBoard(data, input.boardId);
  requireColumnInBoard(board, input.columnId);
  const title = nonEmpty(input.title, "title");
  const priority = input.priority !== undefined ? validatePriority(input.priority) : "medium";
  const task = createTask({
    title,
    priority,
    ...(input.markdown !== undefined ? { blocks: blocksFromMarkdown(input.markdown) } : {}),
  });
  const nextBoard = addTask(board, input.columnId, task);
  const nextData = mapBoard(data, board.id, () => nextBoard);
  return {
    data: nextData,
    result: taskPayload(nextData, task.id),
    summary: `created task "${title}"`,
  };
}

export interface UpdateTaskInput {
  taskId: string;
  title?: string;
  priority?: Priority;
  markdown?: string;
}

export function updateTaskCommand(data: AppData, input: UpdateTaskInput): CommandOutcome<TaskPayload> {
  if (input.title === undefined && input.priority === undefined && input.markdown === undefined) {
    throw new CommandError("invalid", "Provide at least one of: title, priority, markdown");
  }
  const location = requiredTask(data, input.taskId);
  let nextTask = location.task;
  if (input.title !== undefined) {
    const title = nonEmpty(input.title, "title");
    if (title !== nextTask.title) nextTask = { ...nextTask, title };
  }
  if (input.priority !== undefined) {
    const priority = validatePriority(input.priority);
    if (priority !== nextTask.priority) nextTask = { ...nextTask, priority };
  }
  if (input.markdown !== undefined) {
    const blocks = blocksFromMarkdown(input.markdown);
    if (serializeMarkdown(blocks) !== serializeMarkdown(nextTask.blocks)) {
      nextTask = { ...nextTask, blocks };
    }
  }
  if (nextTask === location.task) {
    return {
      data: null,
      result: taskPayloadFromLocation(location),
      summary: `updated task "${displayTitle(nextTask)}"`,
    };
  }
  const nextBoard = updateTask(location.board, input.taskId, () => nextTask);
  const nextData = mapBoard(data, location.board.id, () => nextBoard);
  return {
    data: nextData,
    result: taskPayload(nextData, input.taskId),
    summary: `updated task "${displayTitle(nextTask)}"`,
  };
}

export interface MoveTaskInput {
  taskId: string;
  columnId: string;
  index?: number;
}

export function moveTaskCommand(data: AppData, input: MoveTaskInput): CommandOutcome<TaskPayload> {
  const location = requiredTask(data, input.taskId);
  const destination = requireColumnInBoard(location.board, input.columnId);
  const sameColumn = location.column.id === destination.column.id;
  if (input.index !== undefined) {
    validateIndex(input.index, sameColumn ? destination.column.tasks.length - 1 : destination.column.tasks.length);
  }
  // moveTask treats a same-column insertion index as pre-removal when moving forward;
  // translate the tool's final-position semantics to match.
  let moveIndex = input.index;
  if (moveIndex !== undefined && sameColumn && location.taskIndex < moveIndex) moveIndex += 1;
  const moved = moveTask(location.board, input.taskId, input.columnId, moveIndex);
  if (!moved) throw new CommandError("not_found", `Task "${input.taskId}" could not be moved`);
  const nextData = mapBoard(data, location.board.id, () => moved.board);
  const title = displayTitle(location.task);
  const summary = sameColumn
    ? `reordered task "${title}"`
    : `moved task "${title}" to ${destination.column.name}`;
  return { data: nextData, result: taskPayload(nextData, input.taskId), summary };
}

export function deleteTaskCommand(data: AppData, input: { taskId: string }): CommandOutcome<{ deleted: TaskPayload }> {
  const location = requiredTask(data, input.taskId);
  const deleted = taskPayloadFromLocation(location);
  const nextBoard = deleteTask(location.board, input.taskId);
  const nextData = mapBoard(data, location.board.id, () => nextBoard);
  return {
    data: nextData,
    result: { deleted },
    summary: `deleted task "${displayTitle(location.task)}"`,
  };
}

// ---- Column writes ---------------------------------------------------------

export interface CreateColumnInput {
  boardId?: string;
  name: string;
  index?: number;
}

export interface ColumnRef {
  id: string;
  name: string;
  index: number;
}

export function createColumnCommand(
  data: AppData,
  input: CreateColumnInput,
): CommandOutcome<{ boardId: string; column: ColumnRef; board_uri: string }> {
  const board = requireBoard(data, input.boardId);
  const name = nonEmpty(input.name, "name");
  const created = addColumn(board, name);
  let nextBoard = created.board;
  if (input.index !== undefined) {
    const index = validateIndex(input.index, board.columns.length);
    const columns = [...nextBoard.columns];
    const column = columns.pop();
    if (column) {
      columns.splice(index, 0, column);
      nextBoard = { ...nextBoard, columns };
    }
  }
  const nextData = mapBoard(data, board.id, () => nextBoard);
  const index = nextBoard.columns.findIndex((column) => column.id === created.column.id);
  return {
    data: nextData,
    result: {
      boardId: board.id,
      column: { id: created.column.id, name: created.column.name, index },
      board_uri: boardUri(board.id),
    },
    summary: `created column "${created.column.name}"`,
  };
}

export interface RenameColumnInput {
  boardId?: string;
  columnId: string;
  name: string;
}

export function renameColumnCommand(
  data: AppData,
  input: RenameColumnInput,
): CommandOutcome<{ boardId: string; column: ColumnRef }> {
  const { board, column } = resolveColumnBoard(data, input.columnId, input.boardId);
  const name = nonEmpty(input.name, "name");
  if (name === column.name) {
    const index = board.columns.findIndex((candidate) => candidate.id === column.id);
    return {
      data: null,
      result: { boardId: board.id, column: { id: column.id, name: column.name, index } },
      summary: `renamed column to "${name}"`,
    };
  }
  const nextBoard = renameColumn(board, input.columnId, name);
  const nextData = mapBoard(data, board.id, () => nextBoard);
  const index = nextBoard.columns.findIndex((candidate) => candidate.id === column.id);
  return {
    data: nextData,
    result: { boardId: board.id, column: { id: column.id, name: name.trim(), index } },
    summary: `renamed column to "${name.trim()}"`,
  };
}

export interface ReorderColumnInput {
  boardId?: string;
  columnId: string;
  index: number;
}

export function reorderColumnCommand(
  data: AppData,
  input: ReorderColumnInput,
): CommandOutcome<{ boardId: string; columns: { id: string; name: string }[] }> {
  const { board, column } = resolveColumnBoard(data, input.columnId, input.boardId);
  const fromIndex = board.columns.findIndex((candidate) => candidate.id === input.columnId);
  const index = validateIndex(input.index, board.columns.length - 1);
  if (fromIndex === index) {
    return {
      data: null,
      result: {
        boardId: board.id,
        columns: board.columns.map((candidate) => ({ id: candidate.id, name: candidate.name })),
      },
      summary: `moved column "${column.name}"`,
    };
  }
  const columns = [...board.columns];
  const [moved] = columns.splice(fromIndex, 1);
  if (!moved) throw new CommandError("not_found", `Column "${input.columnId}" not found`);
  columns.splice(index, 0, moved);
  const nextBoard = { ...board, columns };
  const nextData = mapBoard(data, board.id, () => nextBoard);
  return {
    data: nextData,
    result: {
      boardId: board.id,
      columns: nextBoard.columns.map((candidate) => ({ id: candidate.id, name: candidate.name })),
    },
    summary: `moved column "${column.name}"`,
  };
}

export interface DeleteColumnInput {
  boardId?: string;
  columnId: string;
}

export function deleteColumnCommand(
  data: AppData,
  input: DeleteColumnInput,
): CommandOutcome<{ deleted: { id: string; name: string; boardId: string; tasks: TaskSummary[] } }> {
  const { board, column } = resolveColumnBoard(data, input.columnId, input.boardId);
  if (board.columns.length <= 1) {
    throw new CommandError("invalid_operation", "Cannot delete the last column on a board");
  }
  const deleted = {
    id: column.id,
    name: column.name,
    boardId: board.id,
    tasks: column.tasks.map((task, index) => taskSummaryOf(task, column.id, index)),
  };
  const nextBoard = deleteColumn(board, column.id);
  const nextData = mapBoard(data, board.id, () => nextBoard);
  return {
    data: nextData,
    result: { deleted },
    summary: `deleted column "${column.name}"`,
  };
}

// ---- Board writes ----------------------------------------------------------

export function createBoardCommand(
  data: AppData,
  input: { name: string },
): CommandOutcome<{ board: BoardPayload; activeBoardId: string }> {
  const name = nonEmpty(input.name, "name");
  const created = createBoardInData(data, name);
  const nextData = created.data;
  return {
    data: nextData,
    result: { board: boardPayload(nextData, created.board.id), activeBoardId: nextData.activeBoardId },
    summary: `created board "${created.board.name}"`,
  };
}

export function renameBoardCommand(
  data: AppData,
  input: { boardId: string; name: string },
): CommandOutcome<{ board: { id: string; name: string; resource_uri: string } }> {
  const board = requireBoard(data, input.boardId);
  const name = nonEmpty(input.name, "name");
  if (name === board.name) {
    return {
      data: null,
      result: { board: { id: board.id, name: board.name, resource_uri: boardUri(board.id) } },
      summary: `renamed board to "${name}"`,
    };
  }
  const nextData = mapBoard(data, board.id, (candidate) => ({ ...candidate, name }));
  return {
    data: nextData,
    result: { board: { id: board.id, name, resource_uri: boardUri(board.id) } },
    summary: `renamed board to "${name}"`,
  };
}

export function deleteBoardCommand(
  data: AppData,
  input: { boardId: string },
): CommandOutcome<{ deleted: BoardPayload }> {
  const board = requireBoard(data, input.boardId);
  if (data.boards.length <= 1) {
    throw new CommandError("invalid_operation", "Cannot delete the last board");
  }
  const deleted = boardPayloadOf(board);
  const nextData = deleteBoardFromData(data, board.id);
  return {
    data: nextData,
    result: { deleted },
    summary: `deleted board "${board.name}"`,
  };
}
