import type { AppData } from "../model/types.ts";
import { BOARDS_URI, boardPayload, boardsPayload, boardUri, indexTasks, taskUri } from "./payloads.ts";

export interface DataChangeSet {
  uris: string[];
  listChanged: boolean;
}

/**
 * Computes which tuiboard resources changed between two immutable app snapshots.
 * Compares payloads so only resources whose visible content changed are notified.
 */
export function diffAppData(prev: AppData, next: AppData): DataChangeSet {
  const uris = new Set<string>();
  let listChanged = false;

  if (JSON.stringify(boardsPayload(prev)) !== JSON.stringify(boardsPayload(next))) {
    uris.add(BOARDS_URI);
  }

  const prevBoards = new Map(prev.boards.map((board) => [board.id, board]));
  const nextBoards = new Map(next.boards.map((board) => [board.id, board]));

  for (const board of next.boards) {
    const old = prevBoards.get(board.id);
    if (!old) {
      uris.add(boardUri(board.id));
      listChanged = true;
      continue;
    }
    if (JSON.stringify(boardPayload(prev, board.id)) !== JSON.stringify(boardPayload(next, board.id))) {
      uris.add(boardUri(board.id));
    }
    if (old.name !== board.name) listChanged = true;
  }
  for (const board of prev.boards) {
    if (!nextBoards.has(board.id)) {
      uris.add(boardUri(board.id));
      listChanged = true;
    }
  }

  const prevTasks = indexTasks(prev);
  const nextTasks = indexTasks(next);
  for (const [taskId, nextEntry] of nextTasks) {
    const prevEntry = prevTasks.get(taskId);
    const changed =
      !prevEntry ||
      prevEntry.task !== nextEntry.task ||
      prevEntry.boardId !== nextEntry.boardId ||
      prevEntry.columnId !== nextEntry.columnId ||
      prevEntry.taskIndex !== nextEntry.taskIndex;
    if (changed) uris.add(taskUri(taskId));
    if (!prevEntry || prevEntry.task.title !== nextEntry.task.title) listChanged = true;
  }
  for (const taskId of prevTasks.keys()) {
    if (!nextTasks.has(taskId)) {
      uris.add(taskUri(taskId));
      listChanged = true;
    }
  }

  return { uris: [...uris], listChanged };
}
