import { hasDescription, paragraph } from "./blocks.ts";
import { newId, priorityRank, slugify } from "./types.ts";
import type { AppData, Board, Column, Task } from "./types.ts";

export function defaultColumns(): Column[] {
  return [
    { id: "todo", name: "Todo", tasks: [] },
    { id: "in-progress", name: "In progress", tasks: [] },
    { id: "testing", name: "Testing", tasks: [] },
    { id: "done", name: "Done", tasks: [] },
  ];
}

function uniqueId(base: string, existing: Iterable<string>): string {
  const taken = new Set(existing);
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

export function createTask(overrides: Partial<Task> = {}): Task {
  return {
    id: overrides.id ?? newId("t"),
    title: overrides.title ?? "",
    priority: overrides.priority ?? "medium",
    blocks: overrides.blocks ?? [paragraph()],
  };
}

/**
 * Stable sort: higher priority first; cards with the same priority keep their
 * existing relative order (so manual reordering still works within a group).
 */
export function sortTasksByPriority(tasks: Task[]): Task[] {
  return tasks
    .map((task, index) => ({ task, index }))
    .sort((a, b) => priorityRank(b.task.priority) - priorityRank(a.task.priority) || a.index - b.index)
    .map((entry) => entry.task);
}

export function sortColumnTasks(column: Column): Column {
  const sorted = sortTasksByPriority(column.tasks);
  const unchanged = sorted.every((task, index) => task === column.tasks[index]);
  return unchanged ? column : { ...column, tasks: sorted };
}

export function sortBoardTasks(board: Board): Board {
  let changed = false;
  const columns = board.columns.map((column) => {
    const sorted = sortColumnTasks(column);
    if (sorted !== column) changed = true;
    return sorted;
  });
  return changed ? { ...board, columns } : board;
}

/** A new task with no title or description content is discarded on exit. */
export function isTaskEmpty(task: Task): boolean {
  return task.title.trim() === "" && !hasDescription(task.blocks);
}

export function createBoard(name: string, existingIds: Iterable<string> = [], columns?: Column[]): Board {
  const taken = [...existingIds];
  const id = uniqueId(slugify(name, "board"), taken);
  return {
    id,
    name: name.trim() || "Untitled Board",
    columns: columns ?? defaultColumns(),
  };
}

export function createDefaultBoard(): Board {
  return {
    id: "default",
    name: "My Board",
    columns: defaultColumns(),
  };
}

export function normalizeAppData(data: AppData | null): AppData {
  if (!data || data.boards.length === 0) {
    const board = createDefaultBoard();
    return { activeBoardId: board.id, boards: [board] };
  }
  const active = data.boards.some((b) => b.id === data.activeBoardId) ? data.activeBoardId : data.boards[0]!.id;
  return { ...data, activeBoardId: active };
}

export function getActiveBoard(data: AppData): Board {
  return data.boards.find((b) => b.id === data.activeBoardId) ?? data.boards[0]!;
}

export function mapBoard(data: AppData, boardId: string, fn: (board: Board) => Board): AppData {
  return {
    ...data,
    boards: data.boards.map((board) => (board.id === boardId ? fn(board) : board)),
  };
}

export interface TaskLocation {
  columnIndex: number;
  taskIndex: number;
  column: Column;
  task: Task;
}

export function findTaskLocation(board: Board, taskId: string): TaskLocation | null {
  for (let ci = 0; ci < board.columns.length; ci++) {
    const column = board.columns[ci]!;
    const taskIndex = column.tasks.findIndex((t) => t.id === taskId);
    if (taskIndex !== -1) {
      return { columnIndex: ci, taskIndex, column, task: column.tasks[taskIndex]! };
    }
  }
  return null;
}

export function findColumn(board: Board, columnId: string): { index: number; column: Column } | null {
  const index = board.columns.findIndex((c) => c.id === columnId);
  if (index === -1) return null;
  return { index, column: board.columns[index]! };
}

export function addTask(board: Board, columnId: string, task: Task, index?: number): Board {
  return {
    ...board,
    columns: board.columns.map((column) => {
      if (column.id !== columnId) return column;
      const tasks = [...column.tasks];
      const at = index === undefined ? tasks.length : Math.max(0, Math.min(index, tasks.length));
      tasks.splice(at, 0, task);
      return sortColumnTasks({ ...column, tasks });
    }),
  };
}

export function updateTask(board: Board, taskId: string, updater: (task: Task) => Task): Board {
  return {
    ...board,
    columns: board.columns.map((column) => {
      if (!column.tasks.some((t) => t.id === taskId)) return column;
      const tasks = column.tasks.map((task) => (task.id === taskId ? updater(task) : task));
      return sortColumnTasks({ ...column, tasks });
    }),
  };
}

export function deleteTask(board: Board, taskId: string): Board {
  return {
    ...board,
    columns: board.columns.map((column) =>
      column.tasks.some((t) => t.id === taskId)
        ? { ...column, tasks: column.tasks.filter((t) => t.id !== taskId) }
        : column,
    ),
  };
}

export interface MoveResult {
  board: Board;
  toColumnIndex: number;
  toTaskIndex: number;
}

export function moveTask(board: Board, taskId: string, toColumnId: string, toIndex?: number): MoveResult | null {
  const source = findTaskLocation(board, taskId);
  const destination = findColumn(board, toColumnId);
  if (!source || !destination) return null;

  const columns = board.columns.map((column) => ({ ...column, tasks: [...column.tasks] }));
  const fromColumn = columns[source.columnIndex]!;
  const [task] = fromColumn.tasks.splice(source.taskIndex, 1);
  if (!task) return null;

  const toColumn = columns[destination.index]!;
  let index = toIndex === undefined ? toColumn.tasks.length : toIndex;
  if (source.columnIndex === destination.index && toIndex !== undefined && source.taskIndex < toIndex) {
    index -= 1;
  }
  index = Math.max(0, Math.min(index, toColumn.tasks.length));
  toColumn.tasks.splice(index, 0, task);
  const sortedDestination = sortColumnTasks(toColumn);
  columns[destination.index] = sortedDestination;
  const finalIndex = sortedDestination.tasks.findIndex((t) => t.id === taskId);

  return {
    board: { ...board, columns },
    toColumnIndex: destination.index,
    toTaskIndex: finalIndex >= 0 ? finalIndex : index,
  };
}

export function reorderTask(board: Board, columnId: string, fromIndex: number, toIndex: number): Board {
  return {
    ...board,
    columns: board.columns.map((column) => {
      if (column.id !== columnId) return column;
      if (
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= column.tasks.length ||
        toIndex >= column.tasks.length ||
        fromIndex === toIndex
      ) {
        return column;
      }
      const tasks = [...column.tasks];
      const [item] = tasks.splice(fromIndex, 1);
      if (!item) return column;
      tasks.splice(toIndex, 0, item);
      return sortColumnTasks({ ...column, tasks });
    }),
  };
}

export function addColumn(board: Board, name: string): { board: Board; column: Column } {
  const id = uniqueId(slugify(name, "column"), board.columns.map((c) => c.id));
  const column: Column = { id, name: name.trim() || "Column", tasks: [] };
  return { board: { ...board, columns: [...board.columns, column] }, column };
}

export function renameColumn(board: Board, columnId: string, name: string): Board {
  return {
    ...board,
    columns: board.columns.map((c) => (c.id === columnId ? { ...c, name: name.trim() || c.name } : c)),
  };
}

export function deleteColumn(board: Board, columnId: string): Board {
  if (board.columns.length <= 1) return board;
  return { ...board, columns: board.columns.filter((c) => c.id !== columnId) };
}

export function moveColumn(board: Board, columnId: string, delta: -1 | 1): Board {
  const index = board.columns.findIndex((c) => c.id === columnId);
  if (index === -1) return board;
  const target = index + delta;
  if (target < 0 || target >= board.columns.length) return board;
  const columns = [...board.columns];
  const [column] = columns.splice(index, 1);
  if (!column) return board;
  columns.splice(target, 0, column);
  return { ...board, columns };
}

export function createBoardInData(data: AppData, name: string): { data: AppData; board: Board } {
  const board = createBoard(name, data.boards.map((b) => b.id));
  return {
    data: { activeBoardId: board.id, boards: [...data.boards, board] },
    board,
  };
}

export function deleteBoardFromData(data: AppData, boardId: string): AppData {
  if (data.boards.length <= 1) return data;
  const boards = data.boards.filter((b) => b.id !== boardId);
  const activeBoardId = data.activeBoardId === boardId ? boards[0]!.id : data.activeBoardId;
  return { activeBoardId, boards };
}
