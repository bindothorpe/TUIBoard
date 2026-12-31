import { checklistStats, hasImages, serializeMarkdown } from "../model/blocks.ts";
import { findTaskLocation, getActiveBoard } from "../model/board-ops.ts";
import type { AppData, Board, Column, Priority, Task } from "../model/types.ts";
import { CommandError, type UiContext } from "./types.ts";

export interface ChecklistSummary {
  done: number;
  total: number;
}

export interface TaskSummary {
  id: string;
  title: string;
  priority: Priority;
  columnId: string;
  order: number;
  checklist: ChecklistSummary;
  hasImages: boolean;
}

export interface TaskPayload extends TaskSummary {
  boardId: string;
  markdown: string;
  revision: string;
  resource_uri: string;
}

export interface BoardPayload {
  id: string;
  name: string;
  resource_uri: string;
  columns: { id: string; name: string; tasks: TaskSummary[] }[];
}

export interface BoardsPayload {
  activeBoardId: string;
  boards: { id: string; name: string; active: boolean; columnCount: number; taskCount: number; resource_uri: string }[];
}

export interface TaskLocationAnywhere {
  board: Board;
  column: Column;
  columnIndex: number;
  taskIndex: number;
  task: Task;
}

export const BOARDS_URI = "tuiboard://boards";
export const SESSION_URI = "tuiboard://session/current";

export function boardUri(boardId: string): string {
  return `tuiboard://board/${boardId}`;
}

export function taskUri(taskId: string): string {
  return `tuiboard://task/${taskId}`;
}

export function findTaskAcrossBoards(data: AppData, taskId: string): TaskLocationAnywhere | null {
  for (const board of data.boards) {
    const location = findTaskLocation(board, taskId);
    if (location) {
      return {
        board,
        column: location.column,
        columnIndex: location.columnIndex,
        taskIndex: location.taskIndex,
        task: location.task,
      };
    }
  }
  return null;
}

export function taskSummaryOf(task: Task, columnId: string, order: number): TaskSummary {
  const stats = checklistStats(task.blocks);
  return {
    id: task.id,
    title: task.title,
    priority: task.priority,
    columnId,
    order,
    checklist: { done: stats.done, total: stats.total },
    hasImages: hasImages(task.blocks),
  };
}

function fnv1a(input: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index++) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function taskRevision(task: Task): string {
  return fnv1a(JSON.stringify({ title: task.title, priority: task.priority, blocks: task.blocks }));
}

function taskPayloadOf(board: Board, column: Column, task: Task, order: number): TaskPayload {
  const summary = taskSummaryOf(task, column.id, order);
  return {
    ...summary,
    boardId: board.id,
    markdown: serializeMarkdown(task.blocks),
    revision: taskRevision(task),
    resource_uri: taskUri(task.id),
  };
}

export function boardsPayload(data: AppData): BoardsPayload {
  return {
    activeBoardId: data.activeBoardId,
    boards: data.boards.map((board) => ({
      id: board.id,
      name: board.name,
      active: board.id === data.activeBoardId,
      columnCount: board.columns.length,
      taskCount: board.columns.reduce((total, column) => total + column.tasks.length, 0),
      resource_uri: boardUri(board.id),
    })),
  };
}

export function boardPayloadOf(board: Board): BoardPayload {
  return {
    id: board.id,
    name: board.name,
    resource_uri: boardUri(board.id),
    columns: board.columns.map((column) => ({
      id: column.id,
      name: column.name,
      tasks: column.tasks.map((task, index) => taskSummaryOf(task, column.id, index)),
    })),
  };
}

export function boardPayload(data: AppData, boardId?: string): BoardPayload {
  if (boardId === undefined) return boardPayloadOf(getActiveBoard(data));
  const board = data.boards.find((candidate) => candidate.id === boardId);
  if (!board) {
    throw new CommandError(
      "not_found",
      `Board "${boardId}" not found. Available boards: ${data.boards.map((b) => b.id).join(", ") || "(none)"}`,
    );
  }
  return boardPayloadOf(board);
}

export function taskPayload(data: AppData, taskId: string): TaskPayload {
  const location = findTaskAcrossBoards(data, taskId);
  if (!location) {
    throw new CommandError("not_found", `Task "${taskId}" not found`);
  }
  return taskPayloadOf(location.board, location.column, location.task, location.taskIndex);
}

export function taskPayloadFromLocation(location: TaskLocationAnywhere): TaskPayload {
  return taskPayloadOf(location.board, location.column, location.task, location.taskIndex);
}

export function sessionPayload(context: UiContext): UiContext {
  return {
    activeBoardId: context.activeBoardId,
    activeBoardName: context.activeBoardName,
    view: context.view,
    openTaskId: context.openTaskId,
    openTaskTitle: context.openTaskTitle,
    selectedColumnId: context.selectedColumnId,
    selectedTaskId: context.selectedTaskId,
    activeBlockId: context.activeBlockId,
    activeBlockType: context.activeBlockType,
    activeBlockIndex: context.activeBlockIndex,
    activeBlockPath: context.activeBlockPath ? [...context.activeBlockPath] : null,
    blockSelectionCount: context.blockSelectionCount,
    overlay: context.overlay,
    historyOpen: context.historyOpen,
  };
}

/** Yields every task with its board/column/index. */
export function* iterateTasks(
  data: AppData,
): Generator<{ board: Board; column: Column; task: Task; columnIndex: number; taskIndex: number }> {
  for (const board of data.boards) {
    for (let columnIndex = 0; columnIndex < board.columns.length; columnIndex++) {
      const column = board.columns[columnIndex]!;
      for (let taskIndex = 0; taskIndex < column.tasks.length; taskIndex++) {
        const task = column.tasks[taskIndex]!;
        yield { board, column, task, columnIndex, taskIndex };
      }
    }
  }
}

export function indexTasks(
  data: AppData,
): Map<string, { boardId: string; columnId: string; taskIndex: number; task: Task }> {
  const map = new Map<string, { boardId: string; columnId: string; taskIndex: number; task: Task }>();
  for (const entry of iterateTasks(data)) {
    map.set(entry.task.id, {
      boardId: entry.board.id,
      columnId: entry.column.id,
      taskIndex: entry.taskIndex,
      task: entry.task,
    });
  }
  return map;
}
