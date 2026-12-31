import { describe, expect, test } from "bun:test";
import { parseMarkdown, paragraph, serializeMarkdown, todo, toggle } from "../src/model/blocks.ts";
import { addTask, createDefaultBoard, createTask } from "../src/model/board-ops.ts";
import type { AppData } from "../src/model/types.ts";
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
} from "../src/mcp/commands.ts";
import { CommandError } from "../src/mcp/types.ts";

function sampleData(): AppData {
  let board = createDefaultBoard();
  const alpha = createTask({
    id: "t_alpha",
    title: "Alpha",
    priority: "high",
    blocks: parseMarkdown("# Plan\n\n- [ ] one\n- [x] two\n\n::: toggle\nNotes\n\nchild\n:::\n", false),
  });
  const beta = createTask({
    id: "t_beta",
    title: "Beta",
    priority: "low",
    blocks: parseMarkdown("Some **bold** text with needle inside", false),
  });
  const gamma = createTask({ id: "t_gamma", title: "Gamma", priority: "urgent", blocks: [paragraph("quiet")] });
  board = addTask(board, "todo", alpha);
  board = addTask(board, "todo", beta);
  board = addTask(board, "in-progress", gamma);
  return { activeBoardId: "default", boards: [board] };
}

function expectCommandError(fn: () => unknown, code: CommandError["code"]): CommandError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(CommandError);
    const commandError = error as CommandError;
    expect(commandError.code).toBe(code);
    return commandError;
  }
  throw new Error("Expected CommandError");
}

describe("mcp read commands", () => {
  test("list_boards returns summaries and active board", () => {
    const data = sampleData();
    const payload = listBoardsCommand(data);
    expect(payload.activeBoardId).toBe("default");
    expect(payload.boards).toEqual([
      {
        id: "default",
        name: "My Board",
        active: true,
        columnCount: 4,
        taskCount: 3,
        resource_uri: "tuiboard://board/default",
      },
    ]);
  });

  test("get_board returns columns and task summaries in sorted order", () => {
    const data = sampleData();
    const board = getBoardCommand(data);
    expect(board.resource_uri).toBe("tuiboard://board/default");
    expect(board.columns.map((column) => column.id)).toEqual(["todo", "in-progress", "testing", "done"]);
    const todoColumn = board.columns[0]!;
    expect(todoColumn.tasks.map((task) => task.id)).toEqual(["t_alpha", "t_beta"]);
    expect(todoColumn.tasks[0]).toMatchObject({
      id: "t_alpha",
      title: "Alpha",
      priority: "high",
      columnId: "todo",
      order: 0,
      checklist: { done: 1, total: 2 },
      hasImages: false,
    });
  });

  test("get_board rejects unknown board", () => {
    const data = sampleData();
    const error = expectCommandError(() => getBoardCommand(data, { boardId: "nope" }), "not_found");
    expect(error.message).toContain("default");
  });

  test("get_task returns full markdown, revision and resource uri", () => {
    const data = sampleData();
    const task = getTaskCommand(data, { taskId: "t_alpha" });
    expect(task.boardId).toBe("default");
    expect(task.title).toBe("Alpha");
    expect(task.markdown).toContain("# Plan");
    expect(task.markdown).toContain("- [ ] one");
    expect(task.markdown).toContain("::: toggle");
    expect(task.checklist).toEqual({ done: 1, total: 2 });
    expect(task.resource_uri).toBe("tuiboard://task/t_alpha");
    expect(task.revision).toMatch(/^[0-9a-f]{8}$/);
    expect(serializeMarkdown(parseMarkdown(task.markdown, false))).toBe(task.markdown);
  });

  test("search_tasks matches title and markdown with snippets", () => {
    const data = sampleData();
    const byTitle = searchTasksCommand(data, { query: "alpha" });
    expect(byTitle.total).toBe(1);
    expect(byTitle.results[0]?.id).toBe("t_alpha");
    expect(byTitle.results[0]?.boardId).toBe("default");
    expect(byTitle.results[0]?.columnName).toBe("Todo");

    const byBody = searchTasksCommand(data, { query: "needle" });
    expect(byBody.total).toBe(1);
    expect(byBody.results[0]?.id).toBe("t_beta");
    expect(byBody.results[0]?.snippet).toContain("needle");

    expect(searchTasksCommand(data, { query: "none-of-this" }).total).toBe(0);
    expect(searchTasksCommand(data, { query: "a", limit: 1 }).results).toHaveLength(1);
  });

  test("search_tasks validates query and limit", () => {
    const data = sampleData();
    expectCommandError(() => searchTasksCommand(data, { query: "   " }), "invalid");
    expectCommandError(() => searchTasksCommand(data, { query: "a", limit: 0 }), "invalid");
    expectCommandError(() => searchTasksCommand(data, { query: "a", limit: 101 }), "invalid");
    expectCommandError(() => searchTasksCommand(data, { query: "a", boardId: "missing" }), "not_found");
  });
});

describe("mcp task writes", () => {
  test("create_task inserts markdown blocks, defaults priority, returns payload", () => {
    const data = sampleData();
    const outcome = createTaskCommand(data, {
      columnId: "testing",
      title: "  New task  ",
      markdown: "## Heading\n\n- [ ] a\n- [x] b\n\n```ts\nconst x = 1\n```\n",
    });
    expect(outcome.summary).toBe('created task "New task"');
    expect(outcome.data).not.toBeNull();
    const result = outcome.result;
    expect(result.title).toBe("New task");
    expect(result.priority).toBe("medium");
    expect(result.columnId).toBe("testing");
    expect(result.boardId).toBe("default");
    expect(result.markdown).toContain("## Heading");
    expect(result.markdown).toContain("- [ ] a");
    expect(result.markdown).toContain("```ts");
    expect(result.checklist).toEqual({ done: 1, total: 2 });
    expect(result.resource_uri).toBe(`tuiboard://task/${result.id}`);
    // Original data untouched (pure command).
    expect(getTaskCommand(data, { taskId: "t_alpha" }).title).toBe("Alpha");
  });

  test("create_task respects priority sorting and explicit priority", () => {
    const data = sampleData();
    const outcome = createTaskCommand(data, {
      columnId: "todo",
      title: "Urgent thing",
      priority: "urgent",
    });
    const nextBoard = outcome.data!.boards[0]!;
    expect(nextBoard.columns[0]!.tasks.map((task) => task.title)).toEqual(["Urgent thing", "Alpha", "Beta"]);
    expect(outcome.result.order).toBe(0);
  });

  test("create_task validates inputs", () => {
    const data = sampleData();
    expectCommandError(() => createTaskCommand(data, { columnId: "todo", title: "x", priority: "bogus" as never }), "invalid");
    expectCommandError(() => createTaskCommand(data, { columnId: "todo", title: "   " }), "invalid");
    expectCommandError(() => createTaskCommand(data, { columnId: "missing", title: "x" }), "not_found");
    expectCommandError(() => createTaskCommand(data, { boardId: "missing", columnId: "todo", title: "x" }), "not_found");
  });

  test("update_task requires at least one field", () => {
    const data = sampleData();
    expectCommandError(() => updateTaskCommand(data, { taskId: "t_alpha" }), "invalid");
  });

  test("update_task updates fields and re-sorts by priority", () => {
    const data = sampleData();
    const outcome = updateTaskCommand(data, {
      taskId: "t_beta",
      title: "Beta 2",
      priority: "urgent",
      markdown: "# Rewritten\n\n- [x] done",
    });
    expect(outcome.summary).toBe('updated task "Beta 2"');
    expect(outcome.data).not.toBeNull();
    expect(outcome.result.title).toBe("Beta 2");
    expect(outcome.result.priority).toBe("urgent");
    expect(outcome.result.markdown).toContain("# Rewritten");
    expect(outcome.result.checklist).toEqual({ done: 1, total: 1 });
    expect(outcome.result.order).toBe(0);
    const todo = outcome.data!.boards[0]!.columns[0]!;
    expect(todo.tasks.map((task) => task.id)).toEqual(["t_beta", "t_alpha"]);
  });

  test("update_task no-op returns data null and same revision", () => {
    const data = sampleData();
    const before = getTaskCommand(data, { taskId: "t_beta" });
    const outcome = updateTaskCommand(data, { taskId: "t_beta", title: "Beta", priority: "low" });
    expect(outcome.data).toBeNull();
    expect(outcome.result.revision).toBe(before.revision);
  });

  test("update_task markdown round-trips code fences and toggles", () => {
    const data = sampleData();
    const markdown = "Some intro\n\n```python\nprint('hi')\n```\n\n::: callout\nHeads up\n\n- child\n:::\n";
    const outcome = updateTaskCommand(data, { taskId: "t_gamma", markdown });
    expect(outcome.data).not.toBeNull();
    const reloaded = getTaskCommand(outcome.data!, { taskId: "t_gamma" });
    expect(serializeMarkdown(parseMarkdown(markdown, false))).toBe(reloaded.markdown);
    expect(reloaded.markdown).toContain("```python");
  });

  test("move_task moves between columns and reorders within column", () => {
    const data = sampleData();
    const moved = moveTaskCommand(data, { taskId: "t_beta", columnId: "in-progress" });
    expect(moved.summary).toBe('moved task "Beta" to In progress');
    expect(moved.result.columnId).toBe("in-progress");
    const inProgress = moved.data!.boards[0]!.columns[1]!.tasks;
    expect(inProgress.map((task) => task.id)).toEqual(["t_gamma", "t_beta"]);
  });

  test("move_task reorders same-priority tasks within a column", () => {
    let board = createDefaultBoard();
    board = addTask(board, "todo", createTask({ id: "t_one", title: "One", priority: "medium" }));
    board = addTask(board, "todo", createTask({ id: "t_two", title: "Two", priority: "medium" }));
    const data: AppData = { activeBoardId: board.id, boards: [board] };
    const reordered = moveTaskCommand(data, { taskId: "t_one", columnId: "todo", index: 1 });
    expect(reordered.summary).toBe('reordered task "One"');
    expect(reordered.result.order).toBe(1);
    expect(reordered.data!.boards[0]!.columns[0]!.tasks.map((task) => task.id)).toEqual(["t_two", "t_one"]);
  });

  test("move_task validates destination and index", () => {
    const data = sampleData();
    expectCommandError(() => moveTaskCommand(data, { taskId: "t_alpha", columnId: "nope" }), "not_found");
    expectCommandError(() => moveTaskCommand(data, { taskId: "nope", columnId: "todo" }), "not_found");
    expectCommandError(() => moveTaskCommand(data, { taskId: "t_alpha", columnId: "todo", index: 99 }), "invalid");
  });

  test("delete_task returns the deleted snapshot and removes task", () => {
    const data = sampleData();
    const outcome = deleteTaskCommand(data, { taskId: "t_alpha" });
    expect(outcome.summary).toBe('deleted task "Alpha"');
    expect(outcome.result.deleted.id).toBe("t_alpha");
    expect(outcome.result.deleted.markdown).toContain("# Plan");
    expect(outcome.data).not.toBeNull();
    expectCommandError(() => getTaskCommand(outcome.data!, { taskId: "t_alpha" }), "not_found");
    expectCommandError(() => deleteTaskCommand(data, { taskId: "nope" }), "not_found");
  });
});

describe("mcp column writes", () => {
  test("create_column appends and supports explicit index", () => {
    const data = sampleData();
    const appended = createColumnCommand(data, { name: "Blocked" });
    expect(appended.summary).toBe('created column "Blocked"');
    expect(appended.result.column).toMatchObject({ name: "Blocked", index: 4 });
    expect(appended.result.board_uri).toBe("tuiboard://board/default");

    const inserted = createColumnCommand(data, { name: "First", index: 0 });
    expect(inserted.result.column.index).toBe(0);
    expect(inserted.data!.boards[0]!.columns.map((column) => column.name)).toEqual([
      "First",
      "Todo",
      "In progress",
      "Testing",
      "Done",
    ]);
    expectCommandError(() => createColumnCommand(data, { name: "Bad", index: 99 }), "invalid");
    expectCommandError(() => createColumnCommand(data, { name: "  " }), "invalid");
  });

  test("rename_column and reorder_column", () => {
    const data = sampleData();
    const renamed = renameColumnCommand(data, { columnId: "testing", name: "QA" });
    expect(renamed.summary).toBe('renamed column to "QA"');
    expect(renamed.result.column.name).toBe("QA");
    expect(renameColumnCommand(data, { columnId: "testing", name: "Testing" }).data).toBeNull();
    expectCommandError(() => renameColumnCommand(data, { columnId: "testing", name: "" }), "invalid");

    const reordered = reorderColumnCommand(data, { columnId: "done", index: 0 });
    expect(reordered.data!.boards[0]!.columns.map((column) => column.id)).toEqual([
      "done",
      "todo",
      "in-progress",
      "testing",
    ]);
    expect(reorderColumnCommand(data, { columnId: "done", index: 3 }).data).toBeNull();
    expectCommandError(() => reorderColumnCommand(data, { columnId: "done", index: 9 }), "invalid");
  });

  test("delete_column returns snapshot and refuses last column", () => {
    const data = sampleData();
    const deleted = deleteColumnCommand(data, { columnId: "todo" });
    expect(deleted.summary).toBe('deleted column "Todo"');
    expect(deleted.result.deleted.tasks.map((task) => task.id)).toEqual(["t_alpha", "t_beta"]);
    expect(deleted.data!.boards[0]!.columns.map((column) => column.id)).toEqual(["in-progress", "testing", "done"]);

    let oneColumn = createDefaultBoard();
    oneColumn = { ...oneColumn, columns: [oneColumn.columns[0]!] };
    const singleData: AppData = { activeBoardId: oneColumn.id, boards: [oneColumn] };
    expectCommandError(() => deleteColumnCommand(singleData, { columnId: "todo" }), "invalid_operation");
    expectCommandError(() => deleteColumnCommand(data, { columnId: "missing" }), "not_found");
  });
});

describe("mcp board writes", () => {
  test("create_board creates default columns and activates it", () => {
    const data = sampleData();
    const outcome = createBoardCommand(data, { name: "Roadmap" });
    expect(outcome.summary).toBe('created board "Roadmap"');
    expect(outcome.result.board.name).toBe("Roadmap");
    expect(outcome.result.board.columns.map((column) => column.name)).toEqual([
      "Todo",
      "In progress",
      "Testing",
      "Done",
    ]);
    expect(outcome.data!.boards).toHaveLength(2);
    expect(outcome.data!.activeBoardId).toBe(outcome.result.board.id);
    expectCommandError(() => createBoardCommand(data, { name: " " }), "invalid");
  });

  test("rename_board updates name and no-ops when unchanged", () => {
    const data = sampleData();
    const renamed = renameBoardCommand(data, { boardId: "default", name: "Tasks" });
    expect(renamed.summary).toBe('renamed board to "Tasks"');
    expect(renamed.result.board.name).toBe("Tasks");
    expect(renameBoardCommand(data, { boardId: "default", name: "My Board" }).data).toBeNull();
    expectCommandError(() => renameBoardCommand(data, { boardId: "missing", name: "x" }), "not_found");
  });

  test("delete_board returns full snapshot and refuses last board", () => {
    const data = sampleData();
    expectCommandError(() => deleteBoardCommand(data, { boardId: "default" }), "invalid_operation");

    const twoBoardsData = createBoardCommand(data, { name: "Second" });
    const secondId = twoBoardsData.result.board.id;
    const deleted = deleteBoardCommand(twoBoardsData.data!, { boardId: secondId });
    expect(deleted.summary).toBe('deleted board "Second"');
    expect(deleted.result.deleted.id).toBe(secondId);
    expect(deleted.data!.boards.map((board) => board.id)).toEqual(["default"]);
    expect(deleted.data!.activeBoardId).toBe("default");
    expectCommandError(() => deleteBoardCommand(twoBoardsData.data!, { boardId: "missing" }), "not_found");
  });
});

describe("mcp markdown round-trip", () => {
  test("todo and toggle helpers serialize through commands", () => {
    const data = sampleData();
    const blocks = [paragraph("intro"), todo(true, "done"), toggle("secret", false, [paragraph("child")])];
    const markdown = serializeMarkdown(blocks);
    const outcome = createTaskCommand(data, { columnId: "done", title: "Blocks", markdown });
    const result = getTaskCommand(outcome.data!, { taskId: outcome.result.id });
    expect(result.markdown).toBe(serializeMarkdown(parseMarkdown(markdown, false)));
    expect(result.checklist).toEqual({ done: 1, total: 1 });
  });
});
