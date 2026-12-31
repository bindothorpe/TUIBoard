import { describe, expect, test } from "bun:test";
import { parseMarkdown } from "../src/model/blocks.ts";
import {
  addColumn,
  addTask,
  createBoardInData,
  createDefaultBoard,
  createTask,
  deleteTask,
  mapBoard,
  moveTask,
  renameColumn,
  updateTask,
} from "../src/model/board-ops.ts";
import type { AppData } from "../src/model/types.ts";
import { BOARDS_URI, SESSION_URI, boardUri, taskUri } from "../src/mcp/payloads.ts";
import { ResourceNotifier } from "../src/mcp/notify.ts";
import { diffAppData } from "../src/mcp/uris.ts";

function baseData(): AppData {
  let board = createDefaultBoard();
  board = addTask(board, "todo", createTask({ id: "t_one", title: "One", priority: "high", blocks: parseMarkdown("hello", false) }));
  board = addTask(board, "todo", createTask({ id: "t_two", title: "Two", priority: "low", blocks: parseMarkdown("world", false) }));
  return { activeBoardId: board.id, boards: [board] };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe("diffAppData", () => {
  test("identical snapshots produce no changes", () => {
    const data = baseData();
    expect(diffAppData(data, data)).toEqual({ uris: [], listChanged: false });
  });

  test("editing task blocks notifies only the task resource", () => {
    const prev = baseData();
    const next = mapBoard(prev, "default", (board) =>
      updateTask(board, "t_one", (task) => ({ ...task, blocks: parseMarkdown("changed body", false) })),
    );
    expect(diffAppData(prev, next)).toEqual({ uris: [taskUri("t_one")], listChanged: false });
  });

  test("changing task title notifies task and board, and marks list changed", () => {
    const prev = baseData();
    const next = mapBoard(prev, "default", (board) =>
      updateTask(board, "t_one", (task) => ({ ...task, title: "Renamed" })),
    );
    const change = diffAppData(prev, next);
    expect(change.uris).toContain(taskUri("t_one"));
    expect(change.uris).toContain(boardUri("default"));
    expect(change.listChanged).toBe(true);
  });

  test("adding a task notifies boards, board, and task; marks list changed", () => {
    const prev = baseData();
    let board = createDefaultBoard();
    board = addTask(board, "todo", createTask({ id: "t_one", title: "One", priority: "high" }));
    board = addTask(board, "todo", createTask({ id: "t_two", title: "Two", priority: "low" }));
    const withTask = mapBoard(prev, "default", (b) => addTask(b, "todo", createTask({ id: "t_three", title: "Three" })));
    void board;
    const change = diffAppData(prev, withTask);
    expect(change.uris).toContain(BOARDS_URI);
    expect(change.uris).toContain(boardUri("default"));
    expect(change.uris).toContain(taskUri("t_three"));
    expect(change.listChanged).toBe(true);
  });

  test("deleting a task notifies task, board, boards; marks list changed", () => {
    const prev = baseData();
    const next = mapBoard(prev, "default", (board) => deleteTask(board, "t_two"));
    const change = diffAppData(prev, next);
    expect(change.uris).toContain(taskUri("t_two"));
    expect(change.uris).toContain(boardUri("default"));
    expect(change.uris).toContain(BOARDS_URI);
    expect(change.listChanged).toBe(true);
  });

  test("moving a task updates both boards and the task", () => {
    const prev = baseData();
    const result = moveTask(prev.boards[0]!, "t_two", "done")!;
    const next = mapBoard(prev, "default", () => result.board);
    const change = diffAppData(prev, next);
    expect(change.uris).toContain(taskUri("t_two"));
    expect(change.uris).toContain(boardUri("default"));
    expect(change.listChanged).toBe(false);
  });

  test("column rename and add update board resource", () => {
    const prev = baseData();
    const renamedBoard = renameColumn(prev.boards[0]!, "todo", "Backlog");
    const renamed = mapBoard(prev, "default", () => renamedBoard);
    const renameChange = diffAppData(prev, renamed);
    expect(renameChange.uris).toContain(boardUri("default"));
    expect(renameChange.listChanged).toBe(false);

    const addedBoard = addColumn(prev.boards[0]!, "Archive").board;
    const added = mapBoard(prev, "default", () => addedBoard);
    const addChange = diffAppData(prev, added);
    expect(addChange.uris).toContain(boardUri("default"));
    expect(addChange.uris).toContain(BOARDS_URI);
  });

  test("creating a board notifies boards and the new board", () => {
    const prev = baseData();
    const next = createBoardInData(prev, "Second").data;
    const change = diffAppData(prev, next);
    expect(change.uris).toContain(BOARDS_URI);
    expect(change.uris).toContain(boardUri("second"));
    expect(change.listChanged).toBe(true);
  });

  test("switching active board notifies boards resource", () => {
    const prev = createBoardInData(baseData(), "Second").data;
    const next = { ...prev, activeBoardId: "default" };
    expect(diffAppData(prev, next)).toEqual({ uris: [BOARDS_URI], listChanged: false });
  });

  test("session uri constant is stable", () => {
    expect(SESSION_URI).toBe("tuiboard://session/current");
  });
});

describe("ResourceNotifier", () => {
  test("coalesces bursts into one notification per URI and one list-changed", async () => {
    const updated: string[] = [];
    let listChanged = 0;
    const notifier = new ResourceNotifier(
      () => ({
        resourceUpdated(uri) {
          updated.push(uri);
        },
        resourcesChanged() {
          listChanged += 1;
        },
      }),
      20,
    );
    notifier.schedule(["a", "b", "a"]);
    notifier.schedule(["b", "c"]);
    notifier.scheduleListChanged();
    notifier.scheduleListChanged();
    expect(updated).toEqual([]);
    await sleep(45);
    expect(updated.sort()).toEqual(["a", "b", "c"]);
    expect(listChanged).toBe(1);
  });

  test("cancel drops pending notifications", async () => {
    let calls = 0;
    const notifier = new ResourceNotifier(
      () => ({
        resourceUpdated() {
          calls += 1;
        },
        resourcesChanged() {
          calls += 1;
        },
      }),
      15,
    );
    notifier.schedule(["a"]);
    notifier.cancel();
    await sleep(35);
    expect(calls).toBe(0);
  });

  test("missing target is a safe no-op", async () => {
    const notifier = new ResourceNotifier(() => null, 10);
    notifier.schedule(["a"]);
    notifier.scheduleListChanged();
    await sleep(25);
    expect(true).toBe(true);
  });
});
