import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore, loadStore, resolveDataDir, saveStore } from "../src/storage.ts";
import { addTask, createBoard, createDefaultBoard, createTask } from "../src/model/board-ops.ts";
import { todo, paragraph, heading } from "../src/model/blocks.ts";
import { taskFileName } from "../src/model/frontmatter.ts";
import type { AppData } from "../src/model/types.ts";

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "tuiboard-test-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

function sampleData(): AppData {
  let board = createBoard("Personal", [], undefined);
  board = { ...board, id: "personal", name: "Personal" };
  const t1 = createTask({
    id: "t_aaaa",
    title: "Build editor",
    priority: "urgent",
    blocks: [heading(1, "Plan"), paragraph("Write blocks"), todo(true, "slash menu"), todo(false, "columns")],
  });
  const t2 = createTask({ id: "t_bbbb", title: "Write docs", priority: "low", blocks: [paragraph("readme")] });
  const t3 = createTask({ id: "t_cccc", title: "Ship", priority: "high", blocks: [paragraph("")] });
  board = addTask(board, "todo", t1);
  board = addTask(board, "todo", t2);
  board = addTask(board, "done", t3);
  const other = createBoard("Work", ["personal"]);
  return { activeBoardId: "personal", boards: [board, other] };
}

describe("storage", () => {
  test("empty directory yields default board", async () => {
    const dir = await tempDir();
    const loaded = await loadStore(dir);
    expect(loaded.boards).toHaveLength(1);
    expect(loaded.boards[0]?.name).toBe("My Board");
    expect(loaded.boards[0]?.columns.map((c) => c.name)).toEqual(["Todo", "In progress", "Testing", "Done"]);
    expect(loaded.activeBoardId).toBe(loaded.boards[0]!.id);
  });

  test("save and load round trip with one markdown file per task", async () => {
    const dir = await tempDir();
    const data = sampleData();
    await saveStore(dir, data);

    // Check on-disk layout
    const boardDir = join(dir, "boards", "personal");
    const meta = JSON.parse(await readFile(join(boardDir, "board.json"), "utf8"));
    expect(meta.name).toBe("Personal");
    expect(meta.columns.map((c: { id: string }) => c.id)).toEqual(["todo", "in-progress", "testing", "done"]);

    const todoFiles = await readdir(join(boardDir, "todo"));
    expect(todoFiles.sort()).toEqual(["t_aaaa-build-editor.md", "t_bbbb-write-docs.md"]);
    const taskSource = await readFile(join(boardDir, "todo", "t_aaaa-build-editor.md"), "utf8");
    expect(taskSource).toContain("title: \"Build editor\"");
    expect(taskSource).toContain("priority: urgent");
    expect(taskSource).not.toContain("tags:");
    expect(taskSource).toContain("order: 0");
    expect(taskSource).toContain("# Plan");
    expect(taskSource).toContain("- [x] slash menu");

    const loaded = await loadStore(dir);
    expect(loaded.boards.map((b) => b.id).sort()).toEqual(["personal", "work"]);
    const personal = loaded.boards.find((b) => b.id === "personal")!;
    expect(personal.name).toBe("Personal");
    expect(personal.columns.map((c) => c.id)).toEqual(["todo", "in-progress", "testing", "done"]);
    expect(personal.columns[0]?.tasks.map((t) => t.id)).toEqual(["t_aaaa", "t_bbbb"]);
    expect(personal.columns[0]?.tasks[0]).toMatchObject({
      id: "t_aaaa",
      title: "Build editor",
      priority: "urgent",
    });
    expect(taskSource).not.toContain("due:");
    expect(personal.columns[3]?.tasks.map((t) => t.id)).toEqual(["t_cccc"]);
  });

  test("priority sort is applied on load and on save; legacy due and tags are dropped", async () => {
    const dir = await tempDir();
    const todoDir = join(dir, "boards", "personal", "todo");
    await mkdir(todoDir, { recursive: true });
    await writeFile(
      join(dir, "boards", "personal", "board.json"),
      JSON.stringify({ id: "personal", name: "Personal", columns: [{ id: "todo", name: "Todo" }] }),
    );
    const write = (id: string, priority: string, order: number, title: string) =>
      writeFile(
        join(todoDir, `${id}.md`),
        `---\nid: "${id}"\ntitle: "${title}"\npriority: ${priority}\ndue: "2026-01-01"\ntags: ["legacy"]\norder: ${order}\n---\nbody\n`,
      );
    await write("t_low", "low", 0, "Low");
    await write("t_med1", "medium", 1, "Medium one");
    await write("t_urgent", "urgent", 2, "Urgent");
    await write("t_med2", "medium", 3, "Medium two");
    await write("t_high", "high", 4, "High");

    const loaded = await loadStore(dir);
    expect(loaded.boards[0]?.columns[0]?.tasks.map((t) => t.title)).toEqual([
      "Urgent",
      "High",
      "Medium one",
      "Medium two",
      "Low",
    ]);
    expect("due" in loaded.boards[0]!.columns[0]!.tasks[0]!).toBe(false);
    expect("tags" in loaded.boards[0]!.columns[0]!.tasks[0]!).toBe(false);

    // saveStore also writes sorted order and no due field
    await saveStore(dir, {
      activeBoardId: "personal",
      boards: [{ id: "personal", name: "Personal", columns: [{ id: "todo", name: "Todo", tasks: [...loaded.boards[0]!.columns[0]!.tasks].reverse() }] }],
    });
    const files = await readdir(todoDir);
    const lowName = files.find((f) => f.startsWith("t_low-"))!;
    const urgentName = files.find((f) => f.startsWith("t_urgent-"))!;
    expect(lowName).toBeDefined();
    const lowFile = await readFile(join(todoDir, lowName), "utf8");
    expect(lowFile).toContain("order: 4");
    expect(lowFile).not.toContain("due:");
    expect(lowFile).not.toContain("tags:");
    const urgentFile = await readFile(join(todoDir, urgentName), "utf8");
    expect(urgentFile).toContain("order: 0");
  });

  test("rename, reorder, move and delete clean up stale files", async () => {
    const dir = await tempDir();
    const data = sampleData();
    await saveStore(dir, data);
    const board = data.boards[0]!;
    const renamedTitle = { ...board.columns[0]!.tasks[0]!, title: "Renamed task" };
    const otherTask = board.columns[0]!.tasks[1]!;
    const updatedBoard = {
      ...board,
      columns: board.columns.map((column) => {
        if (column.id === "todo") return { ...column, tasks: [renamedTitle] };
        if (column.id === "in-progress") return { ...column, tasks: [{ ...otherTask, title: "Moved" }] };
        if (column.id === "testing") return { ...column, tasks: [] };
        return column;
      }),
    };
    await saveStore(dir, { ...data, boards: [updatedBoard] });

    const boardDir = join(dir, "boards", "personal");
    const todoFiles = await readdir(join(boardDir, "todo"));
    expect(todoFiles).toEqual(["t_aaaa-renamed-task.md"]);
    const inProgressFiles = await readdir(join(boardDir, "in-progress"));
    expect(inProgressFiles).toEqual(["t_bbbb-moved.md"]);
    const loaded = await loadStore(dir);
    expect(loaded.boards.map((b) => b.id)).toEqual(["personal"]);
    expect(loaded.boards[0]?.columns[0]?.tasks[0]?.title).toBe("Renamed task");
    expect(loaded.boards[0]?.columns[1]?.tasks[0]?.title).toBe("Moved");
  });

  test("deleted columns and boards are removed from disk", async () => {
    const dir = await tempDir();
    const data = sampleData();
    await saveStore(dir, data);
    const board = data.boards[0]!;
    const withoutTesting = { ...board, columns: board.columns.filter((c) => c.id !== "testing") };
    await saveStore(dir, { ...data, boards: [withoutTesting] });
    const boardDir = join(dir, "boards", "personal");
    expect(await readdir(boardDir)).not.toContain("testing");

    await saveStore(dir, { ...data, boards: [withoutTesting] });
    await saveStore(dir, { activeBoardId: "personal", boards: [withoutTesting] });
    const loaded = await loadStore(dir);
    expect(loaded.boards.map((b) => b.id)).toEqual(["personal"]);
  });

  test("saving a board with no tasks and empty column dirs works", async () => {
    const dir = await tempDir();
    const board = createDefaultBoard();
    await saveStore(dir, { activeBoardId: board.id, boards: [board] });
    const loaded = await loadStore(dir);
    expect(loaded.boards[0]?.columns.map((c) => c.name)).toEqual(["Todo", "In progress", "Testing", "Done"]);
    expect(loaded.boards[0]?.columns.every((c) => c.tasks.length === 0)).toBe(true);
  });

  test("corrupt board.json is skipped and invalid metadata sanitized", async () => {
    const dir = await tempDir();
    const boardsRoot = join(dir, "boards");
    await mkdir(join(boardsRoot, "broken"), { recursive: true });
    await writeFile(join(boardsRoot, "broken", "board.json"), "{not json");
    await mkdir(join(boardsRoot, "weird", "bad-id"), { recursive: true });
    await writeFile(
      join(boardsRoot, "weird", "board.json"),
      JSON.stringify({ id: "../evil", name: "", columns: [{ id: "../evil", name: "Todo" }, { id: "todo", name: "Dup" }, { id: "todo", name: "Dup2" }] }),
    );
    const loaded = await loadStore(dir);
    expect(loaded.boards.map((b) => b.id)).toEqual(["weird"]);
    const weird = loaded.boards[0]!;
    expect(weird.name).toBe("weird");
    expect(weird.columns.map((c) => c.id)).toEqual(["todo", "todo-2", "todo-3"]);
  });

  test("createStore coalesces rapid saves and flush waits for latest", async () => {
    const dir = await tempDir();
    const store = createStore(dir);
    const base = sampleData();
    const first = { ...base, boards: [{ ...base.boards[0]!, name: "First" }] };
    const second = { ...base, boards: [{ ...base.boards[0]!, name: "Second" }] };
    void store.queueSave(first).catch(() => {});
    void store.queueSave(second).catch(() => {});
    await store.flush();
    const loaded = await loadStore(dir);
    expect(loaded.boards[0]?.name).toBe("Second");

    const third = { ...base, boards: [{ ...base.boards[0]!, name: "Third" }] };
    await store.flush(third);
    const loadedAgain = await loadStore(dir);
    expect(loadedAgain.boards[0]?.name).toBe("Third");
  });

  test("resolveDataDir respects env override", () => {
    const prev = process.env.TUIBOARD_DIR;
    process.env.TUIBOARD_DIR = "/tmp/custom-board-dir";
    try {
      expect(resolveDataDir()).toBe("/tmp/custom-board-dir");
    } finally {
      if (prev === undefined) delete process.env.TUIBOARD_DIR;
      else process.env.TUIBOARD_DIR = prev;
    }
  });

  test("resolveDataDir accepts legacy env alias and legacy data dir fallback", async () => {
    const prevNew = process.env.TUIBOARD_DIR;
    const prevLegacy = process.env.OPENTUI_TASKBOARD_DIR;
    const prevXdg = process.env.XDG_DATA_HOME;
    try {
      delete process.env.TUIBOARD_DIR;
      process.env.OPENTUI_TASKBOARD_DIR = "/tmp/legacy-board-dir";
      expect(resolveDataDir()).toBe("/tmp/legacy-board-dir");

      delete process.env.OPENTUI_TASKBOARD_DIR;
      const xdg = await tempDir();
      process.env.XDG_DATA_HOME = xdg;
      expect(resolveDataDir()).toBe(join(xdg, "tuiboard"));

      await mkdir(join(xdg, "opentui-taskboard"), { recursive: true });
      expect(resolveDataDir()).toBe(join(xdg, "opentui-taskboard"));

      await mkdir(join(xdg, "tuiboard"), { recursive: true });
      expect(resolveDataDir()).toBe(join(xdg, "tuiboard"));
    } finally {
      if (prevNew === undefined) delete process.env.TUIBOARD_DIR;
      else process.env.TUIBOARD_DIR = prevNew;
      if (prevLegacy === undefined) delete process.env.OPENTUI_TASKBOARD_DIR;
      else process.env.OPENTUI_TASKBOARD_DIR = prevLegacy;
      if (prevXdg === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = prevXdg;
    }
  });

  test("file name helper matches written files", async () => {
    const dir = await tempDir();
    const data = sampleData();
    await saveStore(dir, data);
    const files = await readdir(join(dir, "boards", "personal", "done"));
    const task = data.boards[0]!.columns[3]!.tasks[0]!;
    expect(files).toEqual([taskFileName(task)]);
  });
});
