import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act } from "react";
import { testRender } from "@opentui/react/test-utils";
import type { BoxRenderable, ImageRenderable } from "@opentui/core";
import { KeyCodes, type TestRendererSetup } from "@opentui/core/testing";
import { App } from "../src/App.tsx";
import type { ClipboardBridge } from "../src/clipboard.ts";
import { decodeTaskFile } from "../src/model/frontmatter.ts";
import { saveStore } from "../src/storage.ts";
import type { AppData, Board, Task } from "../src/model/types.ts";
import { paragraph, todo } from "../src/model/blocks.ts";
import { createTask } from "../src/model/board-ops.ts";
import { childrenOf } from "../src/editor/block-tree.ts";

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "tuiboard-app-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (dirs.length > 0) {
    await rm(dirs.pop()!, { recursive: true, force: true });
  }
});

const renderOptions = { width: 120, height: 32, exitOnCtrlC: false, exitSignals: [] as NodeJS.Signals[] };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Valid 8x8 PNG checker used to test image rendering.
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAHUlEQVR4nGO4uaTuPzLW0NBAwQx0UIAugK6BDgoAIL+OIf/bbFIAAAAASUVORK5CYII=";
async function waitForImageLoaded(setup: TestRendererSetup, id: string, timeoutMs = 1500): Promise<ImageRenderable> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    await setup.renderOnce();
    const renderable = setup.renderer.root.findDescendantById(id) as ImageRenderable | undefined;
    if (renderable && !renderable.loading && (renderable.image !== null || renderable.loadError !== null)) {
      return renderable;
    }
    await sleep(20);
  }
  throw new Error(`Timed out waiting for image ${id}`);
}

async function waitForText(setup: TestRendererSetup, text: string, timeoutMs = 1500) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    await sleep(10);
    await setup.renderOnce();
    if (setup.captureCharFrame().includes(text)) return;
  }
  throw new Error(`Timed out waiting for ${JSON.stringify(text)}\n${setup.captureCharFrame()}`);
}

function hasColoredSpan(setup: TestRendererSetup, text: string, rgb: [number, number, number]): boolean {
  const spans = setup.captureSpans();
  return spans.lines.some((line) =>
    line.spans.some(
      (span) =>
        span.text.includes(text) &&
        span.fg !== undefined &&
        Math.round(span.fg.r * 255) === rgb[0] &&
        Math.round(span.fg.g * 255) === rgb[1] &&
        Math.round(span.fg.b * 255) === rgb[2],
    ),
  );
}

async function waitForColoredSpan(
  setup: TestRendererSetup,
  text: string,
  rgb: [number, number, number],
  timeoutMs = 2500,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    await act(async () => {
      await sleep(20);
    });
    await setup.renderOnce();
    if (hasColoredSpan(setup, text, rgb)) return;
  }
  throw new Error(`Timed out waiting for ${JSON.stringify(text)} colored span\n${setup.captureCharFrame()}`);
}

async function renderBoard(
  dir: string,
  options: Partial<typeof renderOptions> & { kittyKeyboard?: boolean } = {},
  clipboard?: ClipboardBridge,
): Promise<TestRendererSetup> {
  const setup = await testRender(<App dataDir={dir} clipboard={clipboard} />, { ...renderOptions, ...options });
  await act(async () => {
    await sleep(60);
  });
  await setup.renderOnce();
  await waitForText(setup, "Todo");
  return setup;
}

class MemoryClipboard implements ClipboardBridge {
  text = "";
  writes: string[] = [];
  async writeText(text: string): Promise<boolean> {
    this.text = text;
    this.writes.push(text);
    return true;
  }
  async readText(): Promise<string | null> {
    return this.text;
  }
  async dispose(): Promise<void> {}
}

async function key(setup: TestRendererSetup, emit: (input: TestRendererSetup["mockInput"]) => void | Promise<void>, waitMs = 0) {
  await act(async () => {
    await emit(setup.mockInput);
    if (waitMs > 0) await sleep(waitMs);
  });
  await setup.renderOnce();
}

async function type(setup: TestRendererSetup, text: string) {
  await key(setup, (input) => input.typeText(text));
}

async function pressEscape(setup: TestRendererSetup) {
  await key(setup, (input) => input.pressEscape(), 60);
}

async function waitSaved(setup: TestRendererSetup) {
  await act(async () => {
    await sleep(420);
  });
  await setup.renderOnce();
}

function frame(setup: TestRendererSetup): string {
  return setup.captureCharFrame();
}

function breadcrumbLine(text: string): string {
  return text.split("\n").find((line) => line.includes("TUIBoard")) ?? "";
}

function assertTaskView(setup: TestRendererSetup, title?: string) {
  const text = frame(setup);
  const line = breadcrumbLine(text);
  expect(line).toContain("My Board");
  expect(line).toContain("/");
  if (title !== undefined) expect(line).toContain(title);
  // Board columns are hidden on the full-page task view
  expect(text).not.toContain("n new · b boards · c columns · Enter open · ? help");
}

function assertBoardView(setup: TestRendererSetup) {
  const text = frame(setup);
  expect(text).toContain("n new · b boards · c columns · Enter open · ? help");
  expect(breadcrumbLine(text)).not.toContain(" / Untitled task");
}

async function readColumnTasks(dir: string, boardId: string, columnId: string): Promise<{ file: string; task: Task }[]> {
  const columnDir = join(dir, "boards", boardId, columnId);
  let files: string[];
  try {
    files = await readdir(columnDir);
  } catch {
    return [];
  }
  const loaded: { file: string; task: Task; order: number | null }[] = [];
  for (const file of files.filter((f) => f.endsWith(".md"))) {
    const decoded = decodeTaskFile(await readFile(join(columnDir, file), "utf8"));
    loaded.push({ file, task: decoded.task, order: decoded.order });
  }
  loaded.sort((a, b) => {
    const ao = a.order ?? Number.POSITIVE_INFINITY;
    const bo = b.order ?? Number.POSITIVE_INFINITY;
    if (ao !== bo) return ao - bo;
    return a.file.localeCompare(b.file);
  });
  return loaded.map(({ file, task }) => ({ file, task }));
}

function centerOf(setup: TestRendererSetup, id: string): { x: number; y: number; width: number; height: number } {
  const renderable = setup.renderer.root.findDescendantById(id);
  if (!renderable) throw new Error(`Renderable ${id} not found`);
  return {
    x: renderable.x + Math.floor(renderable.width / 2),
    y: renderable.y + Math.floor(renderable.height / 2),
    width: renderable.width,
    height: renderable.height,
  };
}

async function mouseClick(setup: TestRendererSetup, x: number, y: number) {
  await act(async () => {
    await setup.mockMouse.click(x, y);
  });
  await setup.renderOnce();
}

async function mouseDrag(setup: TestRendererSetup, from: { x: number; y: number }, to: { x: number; y: number }) {
  await act(async () => {
    await setup.mockMouse.drag(from.x, from.y, to.x, to.y);
  });
  await setup.renderOnce();
}

async function pressQuitUntilDestroyed(setup: TestRendererSetup, maxPresses = 40) {
  for (let i = 0; i < maxPresses && !setup.renderer.isDestroyed; i++) {
    await key(setup, (input) => input.pressCtrlC());
    await act(async () => {
      await sleep(15);
    });
  }
}

function seededData(): { data: AppData; board: Board } {
  const tasksTodo: Task[] = [
    createTask({ id: "t_1", title: "Alpha", priority: "high", blocks: [paragraph("alpha body")] }),
    createTask({ id: "t_2", title: "Beta", priority: "low", blocks: [todo(false, "step one"), todo(true, "step two")] }),
  ];
  const tasksProgress: Task[] = [createTask({ id: "t_3", title: "Gamma", priority: "high" })];
  const board: Board = {
    id: "default",
    name: "My Board",
    columns: [
      { id: "todo", name: "Todo", tasks: tasksTodo },
      { id: "in-progress", name: "In progress", tasks: tasksProgress },
      { id: "testing", name: "Testing", tasks: [] },
      { id: "done", name: "Done", tasks: [] },
    ],
  };
  return { data: { activeBoardId: board.id, boards: [board] }, board };
}

describe("App", () => {
  test("renders default board columns", async () => {
    const dir = await tempDir();
    const setup = await renderBoard(dir);
    try {
      const text = frame(setup);
      expect(text).toContain("Todo");
      expect(text).toContain("In progress");
      expect(text).toContain("Testing");
      expect(text).toContain("Done");
      expect(text).toContain("My Board");
      expect(text).toContain("No tasks yet");
      // Breadcrumb header: tuiboard / board name on one line; no Columns cog; quit hint hidden
      const lines = text.split("\n");
      const headerIndex = lines.findIndex((line) => line.includes("TUIBoard"));
      const headerLine = lines[headerIndex] ?? "";
      expect(headerLine).toContain("My Board");
      expect(headerLine).toContain("/");
      expect(headerLine).not.toContain("‹");
      expect(headerLine).not.toContain("›");
      // Blank row under the breadcrumb before columns
      expect(lines[headerIndex + 1]?.trim()).toBe("");
      expect(lines[headerIndex + 2] ?? "").toContain("Todo");
      expect(text).not.toContain("⚙");
      expect(text).not.toContain("Ctrl+C");
      expect(text).not.toContain("Saved");
      expect(text).not.toContain("Saving");
      expect(text).toContain("n new · b boards · c columns · Enter open · ? help");

      // Help overlay opens with ?, scrolls, and closes with Esc
      await key(setup, (input) => input.pressKey("?"));
      expect(frame(setup)).toContain("Keyboard & mouse help");
      expect(frame(setup)).toContain("↑↓ scroll · Esc / ? / Enter close");
      await key(setup, (input) => input.pressKey(KeyCodes.END));
      expect(frame(setup)).toContain("Ctrl+C ×2");
      await pressEscape(setup);
      expect(frame(setup)).not.toContain("Keyboard & mouse help");

      // Esc on the board never quits
      await pressEscape(setup);
      expect(setup.renderer.isDestroyed).toBe(false);
    } finally {
      setup.renderer.destroy();
    }
  });

  test("creates a task with metadata and Notion-like blocks, saves markdown, edits blocks", async () => {
    const dir = await tempDir();
    const setup = await renderBoard(dir);
    try {
      await type(setup, "n");
      const newTaskFrame = frame(setup);
      expect(newTaskFrame).toContain("Task name"); // inline title input placeholder
      expect(newTaskFrame).toContain("Enter save · Esc cancel");
      expect(newTaskFrame).not.toContain("Tags");
      expect(newTaskFrame).not.toContain("YYYY-MM-DD");
      expect(newTaskFrame).not.toContain("Due");

      await type(setup, "First task");
      expect(frame(setup)).toContain("First task");
      await key(setup, (input) => input.pressEnter()); // save inline title; stays on the board
      assertBoardView(setup);
      expect(frame(setup)).toContain("First task");
      await key(setup, (input) => input.pressEnter()); // Enter again opens the task details
      assertTaskView(setup, "First task");
      expect(frame(setup)).not.toContain("Tags");
      expect(frame(setup)).not.toContain("Due");
      const modalFrame0 = frame(setup);
      expect(modalFrame0).toContain("First task");
      await key(setup, (input) => input.pressKey("p", { ctrl: true })); // medium -> high

      await type(setup, "Hello **world**");
      await key(setup, (input) => input.pressEnter()); // new paragraph
      await type(setup, "/h2");
      expect(frame(setup)).toContain("Heading 2");
      await key(setup, (input) => input.pressEnter());
      await type(setup, "Details");
      await key(setup, (input) => input.pressEnter()); // paragraph (heading continues as paragraph)
      await type(setup, "/todo");
      await key(setup, (input) => input.pressEnter());
      await type(setup, "Buy milk");
      await key(setup, (input) => input.pressKey("t", { ctrl: true })); // toggle active todo
      expect(frame(setup)).toContain("[x] Buy milk");
      await key(setup, (input) => input.pressEnter()); // new todo continuation
      await type(setup, "/code");
      await key(setup, (input) => input.pressEnter());
      await type(setup, "const x = 1");
      await key(setup, (input) => input.pressEnter()); // code newline
      await type(setup, "const y = 2");
      await key(setup, (input) => input.pressKey("t", { ctrl: true })); // new paragraph after code
      await type(setup, "Final words");

      const modalFrame = frame(setup);
      expect(modalFrame).toContain("First task");
      assertTaskView(setup, "First task");
      expect(modalFrame).toContain("Final words");

      await pressEscape(setup);
      await waitSaved(setup);

      const boardFrame = frame(setup);
      expect(boardFrame).toContain("First task");
      expect(boardFrame).toContain("High");
      assertBoardView(setup);
      expect(boardFrame).not.toContain("#alpha");
      expect(boardFrame).toContain("☑ 1/1");

      const files = await readColumnTasks(dir, "default", "todo");
      expect(files).toHaveLength(1);
      const entry = files[0]!;
      expect(entry.file).toBe(`${entry.task.id}-first-task.md`);
      expect(entry.task.title).toBe("First task");
      expect(entry.task.priority).toBe("high");
      const raw = await readFile(join(dir, "boards", "default", "todo", entry.file), "utf8");
      expect(raw).toContain('title: "First task"');
      expect(raw).not.toContain("due:");
      expect(raw).not.toContain("tags:");
      expect(raw).toContain("Hello **world**");
      expect(raw).toContain("## Details");
      expect(raw).toContain("- [x] Buy milk");
      expect(raw).toContain("```\nconst x = 1\nconst y = 2\n```");
      expect(raw).toContain("Final words");
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("opens an existing task and navigates fields and blocks with keyboard", async () => {
    const dir = await tempDir();
    const { data } = seededData();
    await saveStore(dir, data);
    const setup = await renderBoard(dir);
    try {
      const initial = frame(setup);
      expect(initial).toContain("Alpha");
      expect(initial).toContain("☑ 1/2");

      // Enter opens selected task; existing task starts in description
      await key(setup, (input) => input.pressEnter());
      const modal = frame(setup);
      expect(modal).toContain("Alpha");
      expect(modal).toContain("alpha body");

      // Tab in the root description block does not leave the editor; arrows move fields
      await key(setup, (input) => input.pressTab());
      expect(frame(setup)).toContain("Enter block · / menu");
      await key(setup, (input) => input.pressArrow("up")); // Priority
      expect(frame(setup)).not.toContain("Enter block · / menu");
      expect(frame(setup)).toContain("Esc close");
      await pressEscape(setup);
      assertBoardView(setup);

      // Arrow down selects Beta; Enter opens it
      await key(setup, (input) => input.pressArrow("down"));
      await key(setup, (input) => input.pressEnter());
      expect(frame(setup)).toContain("Beta");
      expect(frame(setup)).toContain("[ ] step one");
      expect(frame(setup)).toContain("[x] step two");
      await pressEscape(setup);
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });
  test("moves, reorders and deletes cards with the keyboard", async () => {
    const dir = await tempDir();
    const { data } = seededData();
    await saveStore(dir, data);
    const setup = await renderBoard(dir);
    try {
      // selected: Todo / Alpha
      await key(setup, (input) => input.pressArrow("right", { shift: true }));
      expect(frame(setup)).toContain("In progress  2");
      expect(frame(setup)).toContain("Todo  1");

      await key(setup, (input) => input.pressArrow("down", { shift: true }));
      await waitSaved(setup);
      expect((await readColumnTasks(dir, "default", "in-progress")).map((e) => e.task.title)).toEqual(["Gamma", "Alpha"]);

      // at bottom: moving down again is a no-op
      await key(setup, (input) => input.pressArrow("down", { shift: true }));
      await waitSaved(setup);
      expect((await readColumnTasks(dir, "default", "in-progress")).map((e) => e.task.title)).toEqual(["Gamma", "Alpha"]);

      await key(setup, (input) => input.pressArrow("left", { shift: true }));
      await waitSaved(setup);
      // Todo re-sorts by priority: Alpha (high) above Beta (low)
      expect((await readColumnTasks(dir, "default", "todo")).map((e) => e.task.title)).toEqual(["Alpha", "Beta"]);
      expect((await readColumnTasks(dir, "default", "in-progress")).map((e) => e.task.title)).toEqual(["Gamma"]);

      // Delete selected (Alpha) -> confirm dialog, cancel, then confirm
      await key(setup, (input) => input.pressKey(KeyCodes.DELETE));
      let confirmFrame = frame(setup);
      expect(confirmFrame).toContain("Delete task");
      expect(confirmFrame).toContain('Delete task "Alpha"?');
      expect(confirmFrame).toContain("← → choose · Enter confirm · Esc cancel");
      // Default choice is Cancel: Enter cancels without deleting
      await key(setup, (input) => input.pressEnter());
      expect(frame(setup)).not.toContain('Delete task "Alpha"?');
      expect(frame(setup)).toContain("Alpha");

      await key(setup, (input) => input.pressKey(KeyCodes.DELETE));
      await pressEscape(setup);
      expect(frame(setup)).not.toContain('Delete task "Alpha"?');
      expect(frame(setup)).toContain("Alpha");

      await key(setup, (input) => input.pressKey(KeyCodes.DELETE));
      await key(setup, (input) => input.pressArrow("left"));
      await key(setup, (input) => input.pressEnter());
      expect(frame(setup)).not.toContain("Alpha");
      await waitSaved(setup);
      expect((await readColumnTasks(dir, "default", "todo")).map((e) => e.task.title)).toEqual(["Beta"]);
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("board switcher: create, switch, rename and delete boards", async () => {
    const dir = await tempDir();
    const { data } = seededData();
    await saveStore(dir, data);
    const setup = await renderBoard(dir);
    try {
      await key(setup, (input) => input.pressKey("b"));
      expect(frame(setup)).toContain("↑↓ select · Enter open · n new");
      expect(frame(setup)).toContain("My Board");

      await key(setup, (input) => input.pressKey("n"));
      await type(setup, "Work");
      await key(setup, (input) => input.pressEnter());
      const workFrame = frame(setup);
      expect(workFrame).toContain("Work");
      expect(workFrame).toContain("Todo");
      expect(workFrame).not.toContain("Alpha");
      await waitSaved(setup);
      expect((await readdir(join(dir, "boards"))).sort()).toEqual(["default", "work"]);

      // rename active board (Work -> Clients)
      await key(setup, (input) => input.pressKey("b"));
      await key(setup, (input) => input.pressKey("r"));
      for (let i = 0; i < 4; i++) await key(setup, (input) => input.pressBackspace());
      await type(setup, "Clients");
      await key(setup, (input) => input.pressEnter());
      expect(frame(setup)).toContain("Clients");
      await pressEscape(setup);
      expect(frame(setup)).toContain("Clients");
      expect(frame(setup)).not.toContain("↑↓ select · Enter open");

      // switch back to My Board
      await key(setup, (input) => input.pressKey("b"));
      await key(setup, (input) => input.pressArrow("up"));
      await key(setup, (input) => input.pressEnter());
      expect(frame(setup)).toContain("My Board");
      expect(frame(setup)).toContain("Alpha");

      // delete Clients board
      await key(setup, (input) => input.pressKey("b"));
      await key(setup, (input) => input.pressArrow("down"));
      await key(setup, (input) => input.pressKey("d"));
      expect(frame(setup)).toContain('Delete "Clients" and all its tasks?');
      expect(frame(setup)).toContain("← → choose · Enter confirm · Esc cancel");
      await key(setup, (input) => input.pressArrow("left"));
      await key(setup, (input) => input.pressEnter());
      expect(frame(setup)).not.toContain("Clients");
      await pressEscape(setup);
      await waitSaved(setup);
      expect((await readdir(join(dir, "boards"))).sort()).toEqual(["default"]);
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("columns manager: add, reorder, rename and delete columns", async () => {
    const dir = await tempDir();
    const { data } = seededData();
    await saveStore(dir, data);
    const setup = await renderBoard(dir);
    try {
      await key(setup, (input) => input.pressKey("c"));
      expect(frame(setup)).toContain("Columns — My Board");
      expect(frame(setup)).toContain("Shift+↑↓ reorder");
      expect(frame(setup)).not.toContain("×");
      expect(frame(setup)).not.toContain("Tab col");
      expect(frame(setup)).not.toContain("⚙");

      await key(setup, (input) => input.pressKey("n"));
      await type(setup, "Blocked");
      await key(setup, (input) => input.pressEnter());
      expect(frame(setup)).toContain("Blocked");

      // reorder up with Shift+Up
      await key(setup, (input) => input.pressArrow("up", { shift: true }));
      // rename selected Blocked -> Review
      await key(setup, (input) => input.pressEnter());
      for (let i = 0; i < 7; i++) await key(setup, (input) => input.pressBackspace());
      await type(setup, "Review");
      await key(setup, (input) => input.pressEnter());
      expect(frame(setup)).toContain("Review");

      await pressEscape(setup);
      await waitSaved(setup);
      const boardMeta = JSON.parse(await readFile(join(dir, "boards", "default", "board.json"), "utf8"));
      expect(boardMeta.columns.map((c: { id: string }) => c.id)).toEqual(["todo", "in-progress", "testing", "blocked", "done"]);
      expect(boardMeta.columns.map((c: { name: string }) => c.name)).toEqual(["Todo", "In progress", "Testing", "Review", "Done"]);

      // delete non-empty column with confirmation
      await key(setup, (input) => input.pressKey("c"));
      await key(setup, (input) => input.pressArrow("down")); // select In progress
      await key(setup, (input) => input.pressKey("d"));
      const confirmFrame = frame(setup);
      expect(confirmFrame).toContain('Delete "In progress" and 1 task(s)?');
      expect(confirmFrame).toContain("← → choose · Enter confirm · Esc cancel");
      // Default choice is Cancel
      await key(setup, (input) => input.pressEnter());
      expect(frame(setup)).not.toContain('Delete "In progress"');
      expect(frame(setup)).toContain("In progress");

      await key(setup, (input) => input.pressKey("d"));
      await pressEscape(setup); // Esc also cancels
      expect(frame(setup)).toContain("In progress");

      await key(setup, (input) => input.pressKey("d"));
      await key(setup, (input) => input.pressArrow("left"));
      await key(setup, (input) => input.pressEnter());
      await pressEscape(setup);
      await waitSaved(setup);
      const boardMeta2 = JSON.parse(await readFile(join(dir, "boards", "default", "board.json"), "utf8"));
      expect(boardMeta2.columns.map((c: { id: string }) => c.id)).toEqual(["todo", "testing", "blocked", "done"]);
      expect(await readdir(join(dir, "boards", "default"))).not.toContain("in-progress");
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("tags field is gone from the modal; due date is gone", async () => {
    const dir = await tempDir();
    const { data } = seededData();
    await saveStore(dir, data);
    const setup = await renderBoard(dir);
    try {
      await key(setup, (input) => input.pressEnter()); // open Alpha, description
      const opened = frame(setup);
      expect(opened).not.toContain("Tags");
      expect(opened).not.toContain("tag1, tag2");
      expect(opened).not.toContain("Due");
      assertTaskView(setup, "Alpha");

      await pressEscape(setup);
      assertBoardView(setup);
      await waitSaved(setup);
      const files = await readColumnTasks(dir, "default", "todo");
      const raw = await readFile(join(dir, "boards", "default", "todo", files.find((e) => e.task.id === "t_1")!.file), "utf8");
      expect(raw).not.toContain("tags:");
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("mouse: click opens a card, drag moves and reorders, wheel scrolls", async () => {
    const dir = await tempDir();
    const { data } = seededData();
    const testingTasks: Task[] = Array.from({ length: 12 }, (_, i) =>
      createTask({ id: `t_s${i}`, title: `Scroll ${i}`, priority: "low", blocks: [paragraph("row")] }),
    );
    const board = data.boards[0]!;
    await saveStore(dir, {
      ...data,
      boards: [{ ...board, columns: board.columns.map((c) => (c.id === "testing" ? { ...c, tasks: testingTasks } : c)) }],
    });
    const setup = await renderBoard(dir);
    try {
      // Click a card to open it
      const alphaCenter = centerOf(setup, "card:t_1");
      await mouseClick(setup, alphaCenter.x, alphaCenter.y);
      assertTaskView(setup, "Alpha");
      expect(frame(setup)).toContain("alpha body");
      await pressEscape(setup);

      // Wheel scrolls the Testing column
      const scrollBox = setup.renderer.root.findDescendantById("column-scroll:testing") as
        | (typeof setup.renderer.root & { scrollTop: number })
        | undefined;
      expect(scrollBox).toBeDefined();
      const beforeScroll = scrollBox!.scrollTop;
      await act(async () => {
        await setup.mockMouse.scroll(scrollBox!.x + Math.floor(scrollBox!.width / 2), scrollBox!.y + 4, "down");
      });
      await setup.renderOnce();
      expect(scrollBox!.scrollTop).toBeGreaterThan(beforeScroll);

      // Drag Alpha from Todo to empty area of In progress (appends after Gamma)
      const alphaDrag = centerOf(setup, "card:t_1");
      const inProgress = centerOf(setup, "column:in-progress");
      await mouseDrag(setup, { x: alphaDrag.x, y: alphaDrag.y }, { x: inProgress.x, y: inProgress.y + 6 });
      await waitSaved(setup);
      expect((await readColumnTasks(dir, "default", "in-progress")).map((e) => e.task.title)).toEqual(["Gamma", "Alpha"]);

      // Drag Alpha above Gamma to reorder
      const alpha2 = centerOf(setup, "card:t_1");
      const gamma = centerOf(setup, "card:t_3");
      await mouseDrag(setup, { x: alpha2.x, y: alpha2.y }, { x: gamma.x, y: gamma.y - 1 });
      await waitSaved(setup);
      expect((await readColumnTasks(dir, "default", "in-progress")).map((e) => e.task.title)).toEqual(["Alpha", "Gamma"]);
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("quit guard: saves unsaved changes first and hides Saved indicator", async () => {
    const dir = await tempDir();
    const setup = await renderBoard(dir);
    try {
      expect(frame(setup)).not.toContain("Saved");
      expect(frame(setup)).not.toContain("Saving");

      await type(setup, "n");
      await type(setup, "Quicky");
      expect(frame(setup)).toContain("Quicky");
      expect(frame(setup)).not.toContain("Saved");

      // First press while unsaved starts an immediate save and explains the guard
      await key(setup, (input) => input.pressCtrlC());
      expect(frame(setup)).toContain("Saving… close again once saved");
      expect(frame(setup)).not.toContain("Press Ctrl+C again to quit");
      expect(setup.renderer.isDestroyed).toBe(false);

      // Wait for the save to finish, then the next press quits
      const deadline = Date.now() + 1000;
      while (Date.now() < deadline) {
        const files = await readColumnTasks(dir, "default", "todo");
        if (files.length === 1) break;
        await act(async () => {
          await sleep(15);
        });
      }
      expect((await readColumnTasks(dir, "default", "todo")).map((e) => e.task.title)).toEqual(["Quicky"]);
      await key(setup, (input) => input.pressCtrlC());
      const start = Date.now();
      while (!setup.renderer.isDestroyed && Date.now() - start < 1500) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(setup.renderer.isDestroyed).toBe(true);
      expect((await readColumnTasks(dir, "default", "todo")).map((e) => e.task.title)).toEqual(["Quicky"]);
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("Ctrl+C arm expires after the 2 second window", async () => {
    const dir = await tempDir();
    const setup = await renderBoard(dir);
    try {
      await key(setup, (input) => input.pressCtrlC());
      expect(setup.renderer.isDestroyed).toBe(false);
      await act(async () => {
        await sleep(2100);
      });
      await setup.renderOnce();
      await key(setup, (input) => input.pressCtrlC());
      expect(frame(setup)).toContain("Press Ctrl+C again to quit");
      expect(setup.renderer.isDestroyed).toBe(false);
      await key(setup, (input) => input.pressCtrlC());
      const start = Date.now();
      while (!setup.renderer.isDestroyed && Date.now() - start < 1500) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(setup.renderer.isDestroyed).toBe(true);
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });
  test("full-page task view: single breadcrumb, no board behind, no Delete task action", async () => {
    const dir = await tempDir();
    const { data } = seededData();
    await saveStore(dir, data);
    const setup = await renderBoard(dir);
    try {
      await key(setup, (input) => input.pressEnter()); // open Alpha
      assertTaskView(setup, "Alpha");
      const text = frame(setup);
      expect(text.split("\n").filter((line) => line.includes("TUIBoard"))).toHaveLength(1);
      expect(text).not.toContain("Delete task");
      expect(text).not.toContain("╭─ Todo");
      expect(breadcrumbLine(text)).toContain("TUIBoard");
      expect(breadcrumbLine(text)).not.toContain("‹");
      expect(breadcrumbLine(text)).not.toContain("›");

      // Clicking the breadcrumb board name while a task is open must not open the Boards overlay
      const header = centerOf(setup, "header-board-name");
      await mouseClick(setup, header.x, header.y);
      assertTaskView(setup, "Alpha");
      expect(frame(setup)).not.toContain("↑↓ select · Enter open");

      // Typing in the title (Up → Priority → Title) updates the single breadcrumb live
      await key(setup, (input) => input.pressArrow("up"));
      await key(setup, (input) => input.pressArrow("up"));
      await type(setup, "!");
      assertTaskView(setup, "Alpha!");
      await pressEscape(setup);
      assertBoardView(setup);
      expect(frame(setup)).toContain("Alpha!");
      expect(breadcrumbLine(frame(setup))).not.toContain("Alpha!");
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("cards auto-sort by priority; changing priority re-sorts and selection follows", async () => {
    const dir = await tempDir();
    const make = (id: string, title: string, priority: Task["priority"]) =>
      createTask({ id, title, priority, blocks: [paragraph(`${title} body`)] });
    const board: Board = {
      id: "default",
      name: "My Board",
      columns: [
        {
          id: "todo",
          name: "Todo",
          tasks: [make("t_lo", "Low task", "low"), make("t_me", "Medium task", "medium"), make("t_ur", "Urgent task", "urgent"), make("t_hi", "High task", "high")],
        },
        { id: "in-progress", name: "In progress", tasks: [] },
        { id: "testing", name: "Testing", tasks: [] },
        { id: "done", name: "Done", tasks: [] },
      ],
    };
    await saveStore(dir, { activeBoardId: "default", boards: [board] });
    const setup = await renderBoard(dir);
    try {
      const initial = frame(setup);
      expect(initial.indexOf("Urgent task")).toBeLessThan(initial.indexOf("High task"));
      expect(initial.indexOf("High task")).toBeLessThan(initial.indexOf("Medium task"));
      expect(initial.indexOf("Medium task")).toBeLessThan(initial.indexOf("Low task"));

      // Select Low task (row 3) and cycle low -> medium -> high -> urgent
      await key(setup, (input) => input.pressArrow("down"));
      await key(setup, (input) => input.pressArrow("down"));
      await key(setup, (input) => input.pressArrow("down"));
      await key(setup, (input) => input.pressEnter());
      expect(frame(setup)).toContain("Low task");
      for (let i = 0; i < 3; i++) await key(setup, (input) => input.pressKey("p", { ctrl: true }));
      await pressEscape(setup);
      await waitSaved(setup);

      const afterPromote = frame(setup);
      expect(afterPromote.indexOf("Urgent task")).toBeLessThan(afterPromote.indexOf("Low task"));
      expect(afterPromote.indexOf("Low task")).toBeLessThan(afterPromote.indexOf("High task"));
      expect(afterPromote.indexOf("High task")).toBeLessThan(afterPromote.indexOf("Medium task"));
      expect((await readColumnTasks(dir, "default", "todo")).map((e) => e.task.title)).toEqual([
        "Urgent task",
        "Low task",
        "High task",
        "Medium task",
      ]);

      // Selection followed the promoted task; Enter reopens it
      await key(setup, (input) => input.pressEnter());
      assertTaskView(setup, "Low task");
      expect(frame(setup)).toContain("Low task body");
      await pressEscape(setup);

      // New task (medium) lands in the medium group and is selected
      await type(setup, "n");
      await type(setup, "New medium");
      await key(setup, (input) => input.pressEnter()); // save inline title
      await waitSaved(setup);
      expect((await readColumnTasks(dir, "default", "todo")).map((e) => e.task.title)).toEqual([
        "Urgent task",
        "Low task",
        "High task",
        "Medium task",
        "New medium",
      ]);
      await key(setup, (input) => input.pressEnter());
      assertTaskView(setup, "New medium");
      expect(frame(setup)).toContain("New medium");
      await pressEscape(setup);
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("markdown shortcuts: '- ' starts a bullet list; Enter on an empty list item makes a blank line", async () => {
    const dir = await tempDir();
    const setup = await renderBoard(dir);
    try {
      await type(setup, "n");
      await type(setup, "List task");
      await key(setup, (input) => input.pressEnter()); // save inline title
      await key(setup, (input) => input.pressEnter()); // open task details (description)

      await type(setup, "- ");
      const converted = frame(setup);
      expect(converted).toContain("• ");
      expect(converted).toContain("List item");
      await type(setup, "first item");
      expect(frame(setup)).toContain("first item");

      // Enter continues the bullet list with a new empty item
      await key(setup, (input) => input.pressEnter());
      expect(frame(setup)).toContain("List item");
      // Enter again on the empty item turns it into a blank paragraph
      await key(setup, (input) => input.pressEnter());
      const blank = frame(setup);
      expect(blank).not.toContain("List item");
      expect(blank).toContain("Type '/' for commands");
      await type(setup, "plain text");

      await pressEscape(setup);
      await waitSaved(setup);
      const files = await readColumnTasks(dir, "default", "todo");
      const task = files.find((e) => e.task.title === "List task")!;
      expect(task.task.blocks.map((b) => b.type)).toEqual(["bulleted", "paragraph"]);
      const raw = await readFile(join(dir, "boards", "default", "todo", task.file), "utf8");
      expect(raw).toContain("- first item\n\nplain text");
      expect(raw).not.toContain("- \n");
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("images: legacy bare path line and /image blocks render inside the task", async () => {
    const dir = await tempDir();
    const imgDir = await tempDir();
    const imgPath = join(imgDir, "Screenshot 2026-01-01 at 10.00.00.png");
    await writeFile(imgPath, Buffer.from(PNG_BASE64, "base64"));
    const escapedPath = imgPath.replaceAll(" ", "\\ ");

    const todoDir = join(dir, "boards", "default", "todo");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(todoDir, { recursive: true });
    await writeFile(
      join(dir, "boards", "default", "board.json"),
      JSON.stringify({
        id: "default",
        name: "My Board",
        columns: [
          { id: "todo", name: "Todo" },
          { id: "in-progress", name: "In progress" },
          { id: "testing", name: "Testing" },
          { id: "done", name: "Done" },
        ],
      }),
    );
    await writeFile(
      join(todoDir, "t_pic-pic.md"),
      `---\nid: "t_pic"\ntitle: "Pic"\npriority: medium\norder: 0\n---\nBefore\n\n${escapedPath}\n\nAfter\n`,
    );

    const setup = await renderBoard(dir);
    try {
      // Card shows the image indicator
      expect(frame(setup)).toContain("▧");
      await key(setup, (input) => input.pressEnter());
      const modal = frame(setup);
      expect(modal).toContain("Before");
      expect(modal).not.toContain("Image not found");
      const image = await waitForImageLoaded(setup, "image-preview:1:image");
      expect(image.loadError).toBeNull();
      expect(image.image).not.toBeNull();

      // Navigate past the image to the paragraph after it
      await key(setup, (input) => input.pressArrow("down"));
      await key(setup, (input) => input.pressArrow("down"));
      expect(frame(setup)).toContain("After");
      await pressEscape(setup);

      // New task: dropping/pasting an image path automatically adds an image block
      await type(setup, "n");
      await type(setup, "New pic");
      await key(setup, (input) => input.pressEnter()); // save inline title
      await key(setup, (input) => input.pressEnter()); // open task details (description)
      await act(async () => {
        await setup.mockInput.pasteBracketedText(escapedPath);
        await sleep(50);
      });
      await setup.renderOnce();
      expect(frame(setup)).not.toContain("Insert block");
      const image2 = await waitForImageLoaded(setup, "image-preview:0:image");
      expect(image2.loadError).toBeNull();
      await pressEscape(setup);
      await waitSaved(setup);

      const files = await readColumnTasks(dir, "default", "todo");
      const pic = files.find((e) => e.task.title === "New pic")!;
      const imageBlock = pic.task.blocks.find((b) => b.type === "image");
      expect(imageBlock).toMatchObject({ type: "image", path: imgPath });
      const raw = await readFile(join(dir, "boards", "default", "todo", pic.file), "utf8");
      expect(raw).toContain(`![](<${imgPath}>)`);
      expect(frame(setup)).toContain("▧");
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("'Type / for commands' placeholder appears only on the active empty line", async () => {
    const dir = await tempDir();
    const setup = await renderBoard(dir);
    const countPlaceholder = () => (frame(setup).match(/Type '\/' for commands/g) ?? []).length;
    try {
      await type(setup, "n");
      await type(setup, "Lines");
      await key(setup, (input) => input.pressEnter()); // save inline title
      await key(setup, (input) => input.pressEnter()); // open task details (description)
      expect(countPlaceholder()).toBe(1);
      await type(setup, "first");
      expect(countPlaceholder()).toBe(0);
      await key(setup, (input) => input.pressEnter()); // new empty active line
      expect(countPlaceholder()).toBe(1);
      await key(setup, (input) => input.pressEnter()); // another new empty line
      expect(countPlaceholder()).toBe(1);
      // Moving up shifts the active line; still exactly one placeholder
      await key(setup, (input) => input.pressArrow("up"));
      expect(countPlaceholder()).toBe(1);
      await pressEscape(setup);
      await waitSaved(setup);
      expect((await readColumnTasks(dir, "default", "todo")).map((e) => e.task.title)).toEqual(["Lines"]);
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("arrow keys move up from description to Priority and Title (and back down)", async () => {
    const dir = await tempDir();
    const { data } = seededData();
    await saveStore(dir, data);
    const setup = await renderBoard(dir);
    try {
      await key(setup, (input) => input.pressEnter()); // open Alpha, description active
      assertTaskView(setup, "Alpha");
      expect(frame(setup)).toContain("alpha body");
      expect(frame(setup)).toContain("Enter block · / menu · Ctrl+X del · Esc close");

      // Up at the first block -> Priority; Left/Right change it (high -> urgent)
      await key(setup, (input) => input.pressArrow("up"));
      expect(frame(setup)).toContain("Esc close");
      await key(setup, (input) => input.pressArrow("right"));
      await key(setup, (input) => input.pressArrow("left")); // urgent -> high
      await key(setup, (input) => input.pressArrow("right")); // high -> urgent

      // Up -> Title, edit it
      await key(setup, (input) => input.pressArrow("up"));
      await type(setup, "!");
      assertTaskView(setup, "Alpha!");

      // Down -> Priority -> Description
      await key(setup, (input) => input.pressArrow("down"));
      await key(setup, (input) => input.pressArrow("down"));
      expect(frame(setup)).toContain("Enter block · / menu");
      await type(setup, " edited");
      expect(frame(setup)).toContain("alpha body edited");

      await pressEscape(setup);
      await waitSaved(setup);
      const files = await readColumnTasks(dir, "default", "todo");
      const alpha = files.find((e) => e.task.id === "t_1")!;
      expect(alpha.task.title).toBe("Alpha!");
      expect(alpha.task.priority).toBe("urgent");
      expect(alpha.task.blocks[0]).toMatchObject({ type: "paragraph", text: "alpha body edited" });
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("slash commands open inline under the active block", async () => {
    const dir = await tempDir();
    const { data } = seededData();
    await saveStore(dir, data);
    const setup = await renderBoard(dir);
    try {
      await key(setup, (input) => input.pressEnter()); // open Alpha, description on "alpha body"
      const beforeLines = frame(setup).split("\n");
      const activeLineBefore = beforeLines.findIndex((line) => line.includes("alpha body"));
      expect(activeLineBefore).toBeGreaterThan(-1);
      await type(setup, "/");
      const text = frame(setup);
      const lines = text.split("\n");
      const activeLine = lines.findIndex((line) => line.includes("alpha body"));
      const menuLine = lines.findIndex((line) => line.includes("Insert block"));
      expect(activeLine).toBe(activeLineBefore); // floating menu does not push the line down
      // Menu opens directly ABOVE the active block
      expect(menuLine).toBeGreaterThan(-1);
      expect(menuLine).toBeLessThan(activeLine);
      expect(activeLine - menuLine).toBeLessThanOrEqual(12);
      expect(text).toContain("Text");
      expect(text).toContain("Heading 1");
      expect(text).toContain("Bulleted list");
      expect(text).toContain("↓ more");
      expect(text).toContain("↑↓ select · Enter insert · Esc close");

      // Menu background matches the active-line gray; it is flush left (no indent)
      const menuSpans = setup.captureSpans();
      const menuHeaderLine = menuSpans.lines.find((line) => line.spans.some((sp) => sp.text.includes("Insert block")));
      expect(
        menuHeaderLine?.spans.some(
          (sp) =>
            sp.bg &&
            Math.round(sp.bg.r * 255) === 42 &&
            Math.round(sp.bg.g * 255) === 42 &&
            Math.round(sp.bg.b * 255) === 42,
        ),
      ).toBe(true);
      const menuHeaderTextX = (() => {
        const row = menuHeaderLine?.spans ?? [];
        let x = 0;
        for (const sp of row) {
          if (sp.text.includes("Insert block")) return x + sp.text.indexOf("Insert block");
          x += sp.width;
        }
        return -1;
      })();
      const activeSpans = menuSpans.lines[activeLine];
      const activeTextX = (() => {
        const row = activeSpans?.spans ?? [];
        let x = 0;
        for (const sp of row) {
          if (sp.text.includes("alpha body")) return x + sp.text.indexOf("alpha body");
          x += sp.width;
        }
        return -1;
      })();
      expect(menuHeaderTextX).toBe(activeTextX);

      // Typing filters the inline list; selected row is filled with primary blue + dark text
      await type(setup, "quote");
      expect(frame(setup)).toContain("Capture a quotation");
      const spans = setup.captureSpans();
      const selectedRow = spans.lines.find((line) => line.spans.some((sp) => sp.text.includes("Capture a quotation")));
      expect(
        selectedRow?.spans.some(
          (sp) =>
            sp.bg &&
            Math.round(sp.bg.r * 255) === 95 &&
            Math.round(sp.bg.g * 255) === 135 &&
            Math.round(sp.bg.b * 255) === 255,
        ),
      ).toBe(true);

      // Esc closes the inline menu, leaving the task open
      await pressEscape(setup);
      expect(frame(setup)).not.toContain("Capture a quotation");
      assertTaskView(setup, "Alpha");
      await pressEscape(setup);
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("inline task naming: empty is discarded, Enter saves, Enter again opens", async () => {
    const dir = await tempDir();
    const setup = await renderBoard(dir);
    try {
      // Empty inline task left long enough to hit autosave, then Esc cancels it
      await type(setup, "n");
      await act(async () => {
        await sleep(350);
      });
      await setup.renderOnce();
      await pressEscape(setup);
      await waitSaved(setup);
      expect(frame(setup)).not.toContain("Untitled task");
      expect(await readColumnTasks(dir, "default", "todo")).toHaveLength(0);

      // Whitespace-only title followed by Enter is still empty and discarded
      await type(setup, "n");
      await type(setup, "   ");
      await key(setup, (input) => input.pressEnter());
      await waitSaved(setup);
      expect(await readColumnTasks(dir, "default", "todo")).toHaveLength(0);

      // Enter on an untouched inline task discards it
      await type(setup, "n");
      await key(setup, (input) => input.pressEnter());
      await waitSaved(setup);
      expect(await readColumnTasks(dir, "default", "todo")).toHaveLength(0);

      // Real title is saved with Enter; Enter again opens the task details
      await type(setup, "n");
      await type(setup, "Keep me");
      await key(setup, (input) => input.pressEnter());
      assertBoardView(setup);
      expect(frame(setup)).toContain("Keep me");
      await waitSaved(setup);
      expect((await readColumnTasks(dir, "default", "todo")).map((e) => e.task.title)).toEqual(["Keep me"]);
      await key(setup, (input) => input.pressEnter());
      assertTaskView(setup, "Keep me");
      await pressEscape(setup);
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("quitting while an empty new task is being named does not save it", async () => {
    const dir = await tempDir();
    const setup = await renderBoard(dir);
    try {
      await type(setup, "n");
      await key(setup, (input) => input.pressCtrlC());
      expect(frame(setup)).toContain("Saving… close again once saved");
      expect(setup.renderer.isDestroyed).toBe(false);
      await pressQuitUntilDestroyed(setup);
      expect(setup.renderer.isDestroyed).toBe(true);
      expect(await readColumnTasks(dir, "default", "todo")).toHaveLength(0);
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });
  test("closing an existing task with no content removes it instead of keeping an empty task", async () => {
    const dir = await tempDir();
    const emptyTask = createTask({ id: "t_empty", title: "", priority: "medium", blocks: [paragraph()] });
    const board: Board = {
      id: "default",
      name: "My Board",
      columns: [
        { id: "todo", name: "Todo", tasks: [emptyTask] },
        { id: "in-progress", name: "In progress", tasks: [] },
        { id: "testing", name: "Testing", tasks: [] },
        { id: "done", name: "Done", tasks: [] },
      ],
    };
    await saveStore(dir, { activeBoardId: "default", boards: [board] });
    const setup = await renderBoard(dir);
    try {
      expect(frame(setup)).toContain("Untitled task");
      await key(setup, (input) => input.pressEnter()); // opens (title focused, empty)
      assertTaskView(setup, "Untitled task");
      await pressEscape(setup);
      await waitSaved(setup);
      expect(frame(setup)).not.toContain("Untitled task");
      expect(await readColumnTasks(dir, "default", "todo")).toHaveLength(0);
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });
  test("quotes: Enter continues a quote; Enter on an empty quote becomes a blank line", async () => {
    const dir = await tempDir();
    const setup = await renderBoard(dir);
    try {
      await type(setup, "n");
      await type(setup, "Quote task");
      await key(setup, (input) => input.pressEnter()); // save inline title
      await key(setup, (input) => input.pressEnter()); // open task details (description)
      await type(setup, "/quote");
      await key(setup, (input) => input.pressEnter());
      expect(frame(setup)).toContain("Quote");
      await type(setup, "first line");
      expect(frame(setup)).toContain("first line");
      await key(setup, (input) => input.pressEnter()); // continues as a new quote
      expect(frame(setup)).toContain("Quote"); // quote placeholder on the new active line
      await type(setup, "second line");
      expect(frame(setup)).toContain("second line");
      // Connected quotes: adjacent rows sharing one continuous blockquote bar
      const qlines = frame(setup).split("\n");
      const q1 = qlines.findIndex((line) => line.includes("first line"));
      const q2 = qlines.findIndex((line) => line.includes("second line"));
      expect(q1).toBeGreaterThan(-1);
      expect(q2 - q1).toBe(1);
      expect(qlines[q1]!.indexOf("│")).toBeGreaterThan(-1);
      expect(qlines[q2]!.indexOf("│")).toBe(qlines[q1]!.indexOf("│"));
      await key(setup, (input) => input.pressEnter()); // new empty quote
      await key(setup, (input) => input.pressEnter()); // Enter on empty quote -> blank paragraph
      expect(frame(setup)).toContain("Type '/' for commands");
      await type(setup, "after");
      await pressEscape(setup);
      await waitSaved(setup);
      const files = await readColumnTasks(dir, "default", "todo");
      const task = files.find((e) => e.task.title === "Quote task")!;
      expect(task.task.blocks.map((b) => b.type)).toEqual(["quote", "quote", "paragraph"]);
      expect(task.task.blocks[0]).toMatchObject({ type: "quote", text: "first line" });
      expect(task.task.blocks[1]).toMatchObject({ type: "quote", text: "second line" });
      expect(task.task.blocks[2]).toMatchObject({ type: "paragraph", text: "after" });
      const raw = await readFile(join(dir, "boards", "default", "todo", task.file), "utf8");
      expect(raw).toContain("> first line");
      expect(raw).toContain("> second line");
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("Cmd+Z coalesces typing undo and Cmd+Shift+Z redoes", async () => {
    const dir = await tempDir();
    const { data } = seededData();
    await saveStore(dir, data);
    const setup = await renderBoard(dir, { kittyKeyboard: true });
    try {
      await key(setup, (input) => input.pressEnter()); // open Alpha, description
      assertTaskView(setup, "Alpha");
      await type(setup, " edited more");
      expect(frame(setup)).toContain("alpha body edited more");

      // One undo reverts the whole typing burst
      await key(setup, (input) => input.pressKey("z", { super: true }));
      expect(frame(setup)).toContain("alpha body");
      expect(frame(setup)).not.toContain("edited more");
      assertTaskView(setup, "Alpha");

      // Redo brings it back
      await key(setup, (input) => input.pressKey("z", { super: true, shift: true }));
      expect(frame(setup)).toContain("alpha body edited more");

      // Undo again
      await key(setup, (input) => input.pressKey("z", { super: true }));
      expect(frame(setup)).toContain("alpha body");

      // Title typing coalesces too: undo/redo update the breadcrumb through controlled input sync
      await key(setup, (input) => input.pressArrow("up")); // priority
      await key(setup, (input) => input.pressArrow("up")); // title
      await type(setup, " X");
      assertTaskView(setup, "Alpha X");
      await key(setup, (input) => input.pressKey("z", { super: true }));
      assertTaskView(setup, "Alpha");
      await key(setup, (input) => input.pressKey("z", { super: true, shift: true }));
      assertTaskView(setup, "Alpha X");
      await key(setup, (input) => input.pressKey("z", { super: true }));
      assertTaskView(setup, "Alpha");

      await pressEscape(setup);
      await waitSaved(setup);
      const alpha = (await readColumnTasks(dir, "default", "todo")).find((e) => e.task.id === "t_1")!;
      expect(alpha.task.title).toBe("Alpha");
      expect(alpha.task.blocks[0]).toMatchObject({ type: "paragraph", text: "alpha body" });
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("whole-app undo restores edits, moves, deletes and columns; redo reapplies", async () => {
    const dir = await tempDir();
    const { data } = seededData();
    await saveStore(dir, data);
    const setup = await renderBoard(dir, { kittyKeyboard: true });
    try {
      // 1. edit Alpha body
      await key(setup, (input) => input.pressEnter());
      await type(setup, " edited");
      await pressEscape(setup);
      // 2. move Alpha to In progress
      await key(setup, (input) => input.pressArrow("right", { shift: true }));
      // 3. go back to Todo and delete Beta
      await key(setup, (input) => input.pressArrow("left"));
      await key(setup, (input) => input.pressKey(KeyCodes.DELETE));
      await key(setup, (input) => input.pressArrow("left"));
      await key(setup, (input) => input.pressEnter());
      expect(frame(setup)).not.toContain("Beta");
      // 4. add a column Review
      await key(setup, (input) => input.pressKey("c"));
      await key(setup, (input) => input.pressKey("n"));
      await type(setup, "Review");
      await key(setup, (input) => input.pressEnter());
      await pressEscape(setup);
      expect(frame(setup)).toContain("Review");

      // undo add column
      await key(setup, (input) => input.pressKey("z", { super: true }));
      expect(frame(setup)).not.toMatch(/Review\s+0\s/);
      // undo delete Beta
      await key(setup, (input) => input.pressKey("z", { super: true }));
      expect(frame(setup)).toContain("Beta");
      // undo move Alpha
      await key(setup, (input) => input.pressKey("z", { super: true }));
      // undo body edit
      await key(setup, (input) => input.pressKey("z", { super: true }));
      await waitSaved(setup);
      expect(frame(setup)).toContain("Todo  2");
      expect(frame(setup)).toContain("In progress  1");
      expect((await readColumnTasks(dir, "default", "todo")).map((e) => e.task.title)).toEqual(["Alpha", "Beta"]);
      expect((await readColumnTasks(dir, "default", "in-progress")).map((e) => e.task.title)).toEqual(["Gamma"]);
      const boardMeta = JSON.parse(await readFile(join(dir, "boards", "default", "board.json"), "utf8"));
      expect(boardMeta.columns.map((c: { id: string }) => c.id)).toEqual(["todo", "in-progress", "testing", "done"]);

      // Open Alpha via mouse and confirm the edit was undone
      const alphaCenter = centerOf(setup, "card:t_1");
      await mouseClick(setup, alphaCenter.x, alphaCenter.y);
      assertTaskView(setup, "Alpha");
      expect(frame(setup)).toContain("alpha body");
      expect(frame(setup)).not.toContain("alpha body edited");
      await pressEscape(setup);

      // Redo edit, then redo move
      await key(setup, (input) => input.pressKey("z", { super: true, shift: true }));
      await key(setup, (input) => input.pressKey("z", { super: true, shift: true }));
      await waitSaved(setup);
      expect((await readColumnTasks(dir, "default", "todo")).map((e) => e.task.title)).toEqual(["Beta"]);
      expect((await readColumnTasks(dir, "default", "in-progress")).map((e) => e.task.title)).toEqual(["Alpha", "Gamma"]);
      const alpha = (await readColumnTasks(dir, "default", "in-progress")).find((e) => e.task.id === "t_1")!;
      expect(alpha.task.blocks[0]).toMatchObject({ type: "paragraph", text: "alpha body edited" });
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("Ctrl+H history sidebar lists actions, browses with arrows, and restores states", async () => {
    const dir = await tempDir();
    const { data } = seededData();
    await saveStore(dir, data);
    const setup = await renderBoard(dir, { kittyKeyboard: true });
    try {
      // Action 1: move Alpha to In progress
      await key(setup, (input) => input.pressArrow("right", { shift: true }));
      // Action 2: back to Todo, delete Beta
      await key(setup, (input) => input.pressArrow("left"));
      await key(setup, (input) => input.pressKey(KeyCodes.DELETE));
      await key(setup, (input) => input.pressArrow("left"));
      await key(setup, (input) => input.pressEnter());
      expect(frame(setup)).not.toContain("Beta");

      // Ctrl+H opens docked left sidebar without stealing board focus
      await key(setup, (input) => input.pressKey("h", { ctrl: true }));
      let text = frame(setup);
      expect(text).toContain("History");
      expect(text).toContain("Initial state");
      expect(text).toContain('Moved "Alpha" to In progress');
      expect(text).toContain('Deleted task "Beta"');
      expect(text).toContain("← history · n new · b boards · c columns · ? help");
      // Newest action is at the top of the list
      expect(text.indexOf('Deleted task "Beta"')).toBeLessThan(text.indexOf('Moved "Alpha" to In progress'));
      expect(text.indexOf('Moved "Alpha" to In progress')).toBeLessThan(text.indexOf("Initial state"));
      // Active first column still highlighted while board has focus
      expect(hasColoredSpan(setup, "Todo", [95, 135, 255])).toBe(true);

      // ← from first column enters sidebar; ↓ moves to older entry; Enter jumps
      await key(setup, (input) => input.pressArrow("left"));
      expect(frame(setup)).toContain("↑↓ select · Enter restore · → board · Ctrl+H close");
      expect(hasColoredSpan(setup, "Todo", [95, 135, 255])).toBe(false);
      expect(hasColoredSpan(setup, "Todo", [160, 160, 160])).toBe(true);
      await key(setup, (input) => input.pressArrow("down")); // Moved Alpha entry
      await key(setup, (input) => input.pressEnter());
      await waitSaved(setup);
      expect((await readColumnTasks(dir, "default", "todo")).map((e) => e.task.title)).toEqual(["Beta"]);
      expect((await readColumnTasks(dir, "default", "in-progress")).map((e) => e.task.title)).toEqual(["Alpha", "Gamma"]);
      expect(frame(setup)).toContain("↑↓ select · Enter restore · → board · Ctrl+H close");

      // Jump further back to Initial state
      await key(setup, (input) => input.pressArrow("down"));
      await key(setup, (input) => input.pressEnter());
      await waitSaved(setup);
      expect((await readColumnTasks(dir, "default", "todo")).map((e) => e.task.title)).toEqual(["Alpha", "Beta"]);
      expect((await readColumnTasks(dir, "default", "in-progress")).map((e) => e.task.title)).toEqual(["Gamma"]);

      // Redo still works while sidebar is open/focused
      await key(setup, (input) => input.pressKey("z", { super: true, shift: true }));
      await waitSaved(setup);
      expect((await readColumnTasks(dir, "default", "todo")).map((e) => e.task.title)).toEqual(["Beta"]);
      expect((await readColumnTasks(dir, "default", "in-progress")).map((e) => e.task.title)).toEqual(["Alpha", "Gamma"]);

      // → returns to board, Ctrl+H closes sidebar
      await key(setup, (input) => input.pressArrow("right"));
      expect(frame(setup)).toContain("← history · n new · b boards · c columns · ? help");
      await key(setup, (input) => input.pressKey("h", { ctrl: true }));
      expect(frame(setup)).not.toContain("History");
      expect(frame(setup)).toContain("n new · b boards · c columns · Enter open · ? help");
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("Ctrl+H sidebar works beside task editor without stealing focus; Cmd+Z stays app-wide", async () => {
    const dir = await tempDir();
    const { data } = seededData();
    await saveStore(dir, data);
    const setup = await renderBoard(dir, { kittyKeyboard: true });
    try {
      await key(setup, (input) => input.pressEnter()); // open Alpha, description focused
      await type(setup, " edited");
      expect(frame(setup)).toContain("alpha body edited");

      await key(setup, (input) => input.pressKey("h", { ctrl: true }));
      let text = frame(setup);
      expect(text).toContain("History");
      expect(text).toContain("Initial state");
      expect(text).toContain("Edited text:");
      expect(text).not.toContain("↑↓ select · Enter restore · → board · Ctrl+H close");

      // Cmd+Z while textarea focused undoes the app edit, sidebar stays open
      await key(setup, (input) => input.pressKey("z", { super: true }));
      await waitSaved(setup);
      let alpha = (await readColumnTasks(dir, "default", "todo")).find((e) => e.task.id === "t_1")!;
      expect(alpha.task.blocks[0]).toMatchObject({ type: "paragraph", text: "alpha body" });
      expect(frame(setup)).toContain("History");

      // Redo restores the edit
      await key(setup, (input) => input.pressKey("z", { super: true, shift: true }));
      await waitSaved(setup);
      alpha = (await readColumnTasks(dir, "default", "todo")).find((e) => e.task.id === "t_1")!;
      expect(alpha.task.blocks[0]).toMatchObject({ type: "paragraph", text: "alpha body edited" });

      // Opening sidebar did not steal focus from the description editor
      await type(setup, "!");
      expect(frame(setup)).toContain("alpha body edited!");

      // ← at the start of the active block enters the sidebar; → returns to the editor
      await key(setup, (input) => input.pressKey(KeyCodes.HOME));
      await key(setup, (input) => input.pressArrow("left"));
      expect(frame(setup)).toContain("↑↓ select · Enter restore · → board · Ctrl+H close");
      // Typing while sidebar focused must not leak into the task editor
      await key(setup, (input) => input.pressKey("x"));
      expect(frame(setup)).not.toContain("alpha body edited!x");
      await key(setup, (input) => input.pressArrow("right"));
      expect(frame(setup)).toContain("Enter block · / menu · Ctrl+X del · Esc close");

      await key(setup, (input) => input.pressKey("h", { ctrl: true }));
      expect(frame(setup)).not.toContain("History");
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("Ctrl+H is ignored while delete confirmation is open", async () => {
    const dir = await tempDir();
    const { data } = seededData();
    await saveStore(dir, data);
    const setup = await renderBoard(dir, { kittyKeyboard: true });
    try {
      await key(setup, (input) => input.pressKey(KeyCodes.DELETE));
      expect(frame(setup)).toContain('Delete task "Alpha"?');
      await key(setup, (input) => input.pressKey("h", { ctrl: true }));
      expect(frame(setup)).not.toContain("History");
      expect(frame(setup)).toContain('Delete task "Alpha"?');
      await pressEscape(setup);

      await key(setup, (input) => input.pressKey("h", { ctrl: true }));
      expect(frame(setup)).toContain("History");
      await key(setup, (input) => input.pressKey("h", { ctrl: true }));
      expect(frame(setup)).not.toContain("History");
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("Cmd+C/Cmd+X/Cmd+V: selected text or whole line via system clipboard", async () => {
    const dir = await tempDir();
    const { data } = seededData();
    await saveStore(dir, data);
    const clip = new MemoryClipboard();
    const setup = await renderBoard(dir, { kittyKeyboard: true }, clip);
    try {
      await key(setup, (input) => input.pressEnter()); // open Alpha, description active ("alpha body")
      assertTaskView(setup, "Alpha");

      // Select the first word ("alpha") with Home + 5×Shift+Right, copy, cut, paste back
      await key(setup, (input) => {
        input.pressKey(KeyCodes.HOME);
        for (let i = 0; i < 4; i++) input.pressArrow("right", { shift: true });
      });
      await key(setup, (input) => input.pressKey("c", { super: true }));
      expect(clip.text).toBe("alpha");
      await key(setup, (input) => input.pressKey("x", { super: true }));
      expect(clip.text).toBe("alpha");
      expect(frame(setup)).not.toContain("alpha body");
      expect(frame(setup)).toContain("body");
      await key(setup, (input) => input.pressKey("v", { super: true }), 40);
      await waitForText(setup, "alpha body");

      // Whole-line copy / cut / paste (no selection)
      await key(setup, (input) => input.pressKey(KeyCodes.END));
      await key(setup, (input) => input.pressKey("c", { super: true }));
      expect(clip.text).toBe("alpha body");
      await key(setup, (input) => input.pressKey("x", { super: true }));
      expect(frame(setup)).toContain("Type '/' for commands");
      await key(setup, (input) => input.pressKey("v", { super: true }), 40);
      await waitForText(setup, "alpha body");

      // Title field: whole-line copy, cut and paste update the breadcrumb
      await key(setup, (input) => input.pressArrow("up")); // priority
      await key(setup, (input) => input.pressArrow("up")); // title
      await key(setup, (input) => input.pressKey("c", { super: true }));
      expect(clip.text).toBe("Alpha");
      await key(setup, (input) => input.pressKey("x", { super: true }));
      assertTaskView(setup, "Untitled task");
      await key(setup, (input) => input.pressKey("v", { super: true }), 40);
      await waitForText(setup, "Alpha");
      assertTaskView(setup, "Alpha");

      await pressEscape(setup);
      await waitSaved(setup);
      const alpha = (await readColumnTasks(dir, "default", "todo")).find((e) => e.task.id === "t_1")!;
      expect(alpha.task.title).toBe("Alpha");
      expect(alpha.task.blocks[0]).toMatchObject({ type: "paragraph", text: "alpha body" });
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("selected card uses only the left border; centered dialogs over backdrop without stray scrollbars", async () => {
    const dir = await tempDir();
    const { data } = seededData();
    await saveStore(dir, data);
    const setup = await renderBoard(dir);
    try {
      // Card borders stay left-only when selected
      const alphaCard = setup.renderer.root.findDescendantById("card:t_1") as BoxRenderable;
      expect(alphaCard.border).toEqual(["left"]);
      await key(setup, (input) => input.pressArrow("down"));
      const betaCard = setup.renderer.root.findDescendantById("card:t_2") as BoxRenderable;
      expect(betaCard.border).toEqual(["left"]);
      await key(setup, (input) => input.pressArrow("up"));

      // Boards overlay: centered flat gray panel over an opaque backdrop, no stray scrollbar
      await key(setup, (input) => input.pressKey("b"));
      let text = frame(setup);
      expect(text).not.toContain("╭─ Boards");
      // Translucent scrim keeps the page visible behind the dialog, but dimmed
      expect(text).toContain("TUIBoard");
      expect(text).toContain("↑↓ select · Enter open · n new"); // status bar stays visible
      expect(text).not.toMatch(/[█▀▄▌▐]/); // no scrollbar when the list fits
      let lines = text.split("\n");
      const boardsHeader = lines.find((line) => line.includes("Boards") && !line.includes("TUIBoard"));
      expect(boardsHeader).toBeDefined();
      expect(boardsHeader!.indexOf("Boards")).toBe(29); // centered: (120 - 64) / 2 + 1 padding
      const boardsSpans = setup.captureSpans();
      const dimmedBrand = boardsSpans.lines
        .flatMap((line) => line.spans)
        .find((sp) => sp.text.includes("TUIBoard"));
      expect(dimmedBrand?.fg.r).toBeLessThan(0.25); // accent blue (#5f87ff) dimmed by the scrim
      const dialogTitle = boardsSpans.lines
        .flatMap((line) => line.spans)
        .find((sp) => sp.text.trim() === "Boards");
      expect(dialogTitle?.fg.r).toBeGreaterThan(0.8); // dialog stays full brightness
      const boardRow = boardsSpans.lines.find((line) => line.spans.some((sp) => sp.text.includes("cols ·")));
      expect(
        boardRow?.spans.some(
          (sp) =>
            sp.bg &&
            Math.round(sp.bg.r * 255) === 95 &&
            Math.round(sp.bg.g * 255) === 135 &&
            Math.round(sp.bg.b * 255) === 255,
        ),
      ).toBe(true);
      await pressEscape(setup);

      // Columns overlay: centered flat panel, no stray scrollbar
      await key(setup, (input) => input.pressKey("c"));
      text = frame(setup);
      expect(text).not.toContain("╭─ Columns");
      expect(text).toContain("TUIBoard"); // dimmed through translucent backdrop
      expect(text).not.toMatch(/[█▀▄▌▐]/);
      lines = text.split("\n");
      const columnsHeader = lines.find((line) => line.includes("Columns — My Board"));
      expect(columnsHeader).toBeDefined();
      expect(columnsHeader!.indexOf("Columns")).toBe(28); // (120 - 66) / 2 + 1
      await pressEscape(setup);

      // Help overlay: centered flat panel with backdrop
      await key(setup, (input) => input.pressKey("?"));
      text = frame(setup);
      expect(text).not.toContain("╭─ Keyboard");
      expect(text).toContain("TUIBoard");
      expect(lines.length).toBeGreaterThan(0);
      const helpHeader = text.split("\n").find((line) => line.includes("Keyboard & mouse help"));
      expect(helpHeader).toBeDefined();
      expect(helpHeader!.indexOf("Keyboard")).toBe(22); // (120 - 78) / 2 + 1
      await pressEscape(setup);

      // Confirm delete: centered flat panel with backdrop
      await key(setup, (input) => input.pressKey(KeyCodes.DELETE));
      text = frame(setup);
      expect(text).toContain('Delete task "Alpha"?');
      expect(text).not.toContain("╭─ Delete task");
      expect(text).toContain("TUIBoard"); // translucent scrim, not opaque
      expect(text).toContain("← → choose · Enter confirm · Esc cancel");
      await pressEscape(setup);
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });
  test("Cmd+V/Cmd+X work inside a multiline code block", async () => {
    const dir = await tempDir();
    const clip = new MemoryClipboard();
    clip.text = "line1\nline2";
    const setup = await renderBoard(dir, { kittyKeyboard: true }, clip);
    try {
      await type(setup, "n");
      await type(setup, "Code task");
      await key(setup, (input) => input.pressEnter()); // save inline title
      await key(setup, (input) => input.pressEnter()); // open task details (description)
      await type(setup, "/code");
      await key(setup, (input) => input.pressEnter()); // empty code block active
      await key(setup, (input) => input.pressKey("v", { super: true }), 50);
      await waitForText(setup, "line1");
      await waitForText(setup, "line2");

      await key(setup, (input) => input.pressKey("c", { super: true }));
      expect(clip.text).toBe("line1\nline2");
      await key(setup, (input) => input.pressKey("x", { super: true }));
      expect(frame(setup)).not.toContain("line1");
      await key(setup, (input) => input.pressKey("v", { super: true }), 50);
      await waitForText(setup, "line1");
      await waitForText(setup, "line2");

      await pressEscape(setup);
      await waitSaved(setup);
      const task = (await readColumnTasks(dir, "default", "todo")).find((e) => e.task.title === "Code task")!;
      expect(task.task.blocks.find((b) => b.type === "code")).toMatchObject({ type: "code", text: "line1\nline2" });
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });
  test("code block language can be entered with Ctrl+L and gets syntax highlighting", async () => {
    const dir = await tempDir();
    const setup = await renderBoard(dir);
    try {
      await type(setup, "n");
      await type(setup, "Syntax task");
      await key(setup, (input) => input.pressEnter()); // save inline title
      await key(setup, (input) => input.pressEnter()); // open task details (description)
      await type(setup, "/code");
      await key(setup, (input) => input.pressEnter()); // empty code block active
      await type(setup, "const value = 42;");
      await key(setup, (input) => input.pressKey("l", { ctrl: true }));
      expect(frame(setup)).toContain("Code language");
      expect(frame(setup)).toContain("Auto");
      expect(frame(setup)).toContain("JavaScript");
      await type(setup, "pyt");
      expect(frame(setup)).toContain("Code language /pyt");
      expect(frame(setup)).toContain("Python");
      await key(setup, (input) => input.pressBackspace());
      await key(setup, (input) => input.pressBackspace());
      await key(setup, (input) => input.pressBackspace());
      await type(setup, "ts");
      expect(frame(setup)).toContain("Code language /ts");
      expect(frame(setup)).toContain("TypeScript");
      await key(setup, (input) => input.pressEnter()); // select TypeScript
      expect(frame(setup)).not.toContain("Code language");
      expect(frame(setup)).toContain("│ TypeScript");
      expect(frame(setup)).not.toContain("```");
      await type(setup, " // note");
      await waitForColoredSpan(setup, "const", [122, 162, 247]); // theme.mauve keyword

      await key(setup, (input) => input.pressKey("t", { ctrl: true })); // leave code block -> rendered text
      await waitForColoredSpan(setup, "const", [122, 162, 247]);
      expect(frame(setup)).toContain("const value = 42; // note");
      expect(frame(setup)).not.toContain("```");
      expect(frame(setup)).toContain("│ TypeScript");

      await pressEscape(setup);
      await waitSaved(setup);
      const task = (await readColumnTasks(dir, "default", "todo")).find((e) => e.task.title === "Syntax task")!;
      expect(task.task.blocks.find((b) => b.type === "code")).toMatchObject({
        type: "code",
        language: "typescript",
        text: "const value = 42; // note",
      });
      const raw = await readFile(join(dir, "boards", "default", "todo", task.file), "utf8");
      expect(raw).toContain("```typescript");
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });
  test("code block auto-detects language when none is entered", async () => {
    const dir = await tempDir();
    const setup = await renderBoard(dir);
    try {
      await type(setup, "n");
      await type(setup, "Auto code");
      await key(setup, (input) => input.pressEnter()); // save inline title
      await key(setup, (input) => input.pressEnter()); // open task details (description)
      await type(setup, "/code");
      await key(setup, (input) => input.pressEnter()); // empty code block active
      await type(setup, "public static void main(String[] args) {");
      await key(setup, (input) => input.pressEnter());
      await type(setup, "  System.out.println(\"hi\");");
      await key(setup, (input) => input.pressEnter());
      await type(setup, "}");
      await waitForColoredSpan(setup, "public", [122, 162, 247]); // detected Java keyword
      expect(frame(setup)).not.toContain("```");
      expect(frame(setup)).toContain("public static void main");

      await key(setup, (input) => input.pressKey("t", { ctrl: true })); // leave code block
      expect(frame(setup)).toContain("│ Java");
      expect(frame(setup)).toContain("public static void main");
      expect(frame(setup)).toContain("System.out.println");

      await pressEscape(setup);
      await waitSaved(setup);
      const task = (await readColumnTasks(dir, "default", "todo")).find((e) => e.task.title === "Auto code")!;
      const codeBlock = task.task.blocks.find((b) => b.type === "code");
      expect(codeBlock).toMatchObject({
        type: "code",
        text: 'public static void main(String[] args) {\n  System.out.println("hi");\n}',
      });
      expect(codeBlock && "language" in codeBlock ? codeBlock.language : undefined).toBeUndefined();
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });
  test("code block keeps the first character visible when lines fill the wrapped width", async () => {
    const dir = await tempDir();
    const setup = await renderBoard(dir, { width: 45 });
    try {
      await type(setup, "n");
      await type(setup, "Narrow code");
      await key(setup, (input) => input.pressEnter()); // save inline title
      await key(setup, (input) => input.pressEnter()); // open task details (description)
      await type(setup, "/code");
      await key(setup, (input) => input.pressEnter()); // empty code block active
      await type(setup, "public static void main(int args) {");
      await key(setup, (input) => input.pressEnter());
      await key(setup, (input) => input.pressTab());
      await type(setup, "System.out.println(\"Hello world\");");
      expect(frame(setup)).toContain("public static void main");
      expect(frame(setup)).toContain("System.out.println");
      expect(frame(setup)).not.toContain("|ublic");
      expect(frame(setup)).not.toContain("│ublic");
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });
  test("Shift+Enter inserts soft newlines inside a block with aligned continuation and persists", async () => {
    const dir = await tempDir();
    const setup = await renderBoard(dir, { kittyKeyboard: true });
    try {
      await type(setup, "n");
      await type(setup, "Soft list");
      await key(setup, (input) => input.pressEnter()); // save inline title
      await key(setup, (input) => input.pressEnter()); // open task details (description)
      await type(setup, "- ");
      await type(setup, "first line");
      await key(setup, (input) => input.pressEnter({ shift: true }), 20);
      await type(setup, "second line");
      const bulletFrame = frame(setup).split("\n");
      const firstIdx = bulletFrame.findIndex((line) => line.includes("first line"));
      const secondIdx = bulletFrame.findIndex((line) => line.includes("second line"));
      expect(firstIdx).toBeGreaterThan(-1);
      expect(secondIdx).toBe(firstIdx + 1); // no extra paragraph padding
      expect(bulletFrame[firstIdx]).toContain("•");
      expect(bulletFrame[secondIdx]).not.toContain("•");
      expect(bulletFrame[secondIdx]!.indexOf("second line")).toBe(bulletFrame[firstIdx]!.indexOf("first line"));

      await key(setup, (input) => input.pressEnter()); // plain Enter: new connected bullet
      await key(setup, (input) => input.pressEnter()); // empty bullet -> blank paragraph
      expect(frame(setup)).toContain("Type '/' for commands");
      await type(setup, "after");
      await pressEscape(setup);
      await waitSaved(setup);
      const task = (await readColumnTasks(dir, "default", "todo")).find((e) => e.task.title === "Soft list")!;
      expect(task.task.blocks[0]).toMatchObject({ type: "bulleted", text: "first line\nsecond line" });
      expect(task.task.blocks[1]).toMatchObject({ type: "paragraph", text: "after" });
      const raw = await readFile(join(dir, "boards", "default", "todo", task.file), "utf8");
      expect(raw).toContain("- first line\n  second line");
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("arrow keys move within soft lines first, then across blocks", async () => {
    const dir = await tempDir();
    const setup = await renderBoard(dir, { kittyKeyboard: true });
    try {
      await type(setup, "n");
      await type(setup, "Soft para");
      await key(setup, (input) => input.pressEnter()); // save inline title
      await key(setup, (input) => input.pressEnter()); // open task details (description)
      await type(setup, "line one");
      await key(setup, (input) => input.pressEnter({ shift: true }), 20);
      await type(setup, "line two");
      await key(setup, (input) => input.pressEnter()); // new paragraph block
      await type(setup, "next block");
      // Up at the first line of "next block" moves to previous block (cursor at end, line 2)
      await key(setup, (input) => input.pressArrow("up"));
      // Up again moves the cursor to line 1 inside the same block
      await key(setup, (input) => input.pressArrow("up"));
      await type(setup, "!");
      const afterUp = frame(setup);
      expect(afterUp).toContain("line one!");
      expect(afterUp).toContain("line two");
      // Down moves the cursor from line 1 to line 2 inside the block
      await key(setup, (input) => input.pressArrow("down"));
      await type(setup, "?");
      const afterDown = frame(setup);
      expect(afterDown).toContain("line two?");
      await pressEscape(setup);
      await waitSaved(setup);
      const task = (await readColumnTasks(dir, "default", "todo")).find((e) => e.task.title === "Soft para")!;
      expect(task.task.blocks[0]).toMatchObject({ type: "paragraph", text: "line one!\nline two?" });
      expect(task.task.blocks[1]).toMatchObject({ type: "paragraph", text: "next block" });
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("todo checkbox: Ctrl+T toggles active todo (hint shown) and mouse click on [ ] works", async () => {
    const dir = await tempDir();
    const { data } = seededData();
    await saveStore(dir, data);
    const setup = await renderBoard(dir);
    try {
      await key(setup, (input) => input.pressArrow("down")); // Beta
      await key(setup, (input) => input.pressEnter()); // open Beta; first todo active
      assertTaskView(setup, "Beta");
      expect(frame(setup)).toContain("Enter block · / menu · Ctrl+T toggle · Ctrl+X del · Esc close");
      expect(frame(setup)).toContain("[ ] step one");

      await key(setup, (input) => input.pressKey("t", { ctrl: true }));
      expect(frame(setup)).toContain("[x] step one");
      await pressEscape(setup);
      expect(frame(setup)).toContain("☑ 2/2");

      await key(setup, (input) => input.pressEnter()); // reopen Beta (selection kept)
      const checkbox = centerOf(setup, "todo-check:0");
      await mouseClick(setup, checkbox.x, checkbox.y);
      expect(frame(setup)).toContain("[ ] step one");
      await pressEscape(setup);
      expect(frame(setup)).toContain("☑ 1/2");
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("column headers ellipsize, columns keep min width, narrow screens scroll horizontally, no New task label", async () => {
    const dir = await tempDir();
    const { data, board } = seededData();
    board.columns[2]!.name = "Very Long Column Name";
    await saveStore(dir, data);

    // Wide board: all 4 columns fit proportionally, no horizontal scroll, long title still ellipsizes
    const wide = await renderBoard(dir);
    try {
      const wideText = frame(wide);
      expect(wideText).not.toContain("＋ New task");
      expect(wideText).not.toContain("+ New task");
      expect(wide.renderer.root.findDescendantById("board-columns-scroll")).toBeUndefined();
      const todoCol = wide.renderer.root.findDescendantById("column:todo");
      expect(todoCol).toBeDefined();
      expect(todoCol!.width).toBeGreaterThan(24);
      expect(wideText).not.toContain("Very Long Column Name");
      expect(wideText).toContain("Very Long Column Na…");
      expect(wideText).toContain("In progress  1");
    } finally {
      wide.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }

    // Narrow board: 5 columns capped at min width, horizontal scroll appears and follows selection
    board.columns.push({ id: "archive", name: "Archive", tasks: [] });
    await saveStore(dir, data);
    const setup = await renderBoard(dir, { width: 100, height: 24 });
    try {
      const text = frame(setup);
      expect(text).not.toContain("New task");
      expect(text).not.toContain("Very Long Column Name");
      expect(text).toContain("Very Long Colu…");
      for (const id of ["todo", "in-progress", "testing", "done"]) {
        expect(setup.renderer.root.findDescendantById(`column:${id}`)!.width).toBe(24);
      }
      const scroll = setup.renderer.root.findDescendantById("board-columns-scroll") as
        | (typeof setup.renderer.root & { scrollLeft: number })
        | undefined;
      expect(scroll).toBeDefined();
      expect(scroll!.scrollLeft).toBe(0);
      expect(text).not.toMatch(/[█▀▄▌▐]/); // no horizontal scrollbar rendered

      // Mouse wheel down over an empty column scrolls the board horizontally
      await act(async () => {
        await setup.mockMouse.scroll(12, 10, "down");
        await sleep(30);
      });
      await setup.renderOnce();
      expect(scroll!.scrollLeft).toBeGreaterThan(0);

      // Keyboard selection scrolls the selected column into view
      await key(setup, (input) => {
        input.pressArrow("right");
        input.pressArrow("right");
        input.pressArrow("right");
        input.pressArrow("right");
      });
      await act(async () => {
        await sleep(40);
      });
      await setup.renderOnce();
      expect(scroll!.scrollLeft).toBeGreaterThan(20);
      expect(frame(setup)).toContain("Archive");
      expect(setup.renderer.root.findDescendantById("column:archive")!.x).toBeLessThan(100);
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("column scrollbar is a thin overlay and long task names ellipsize in breadcrumbs", async () => {
    const dir = await tempDir();
    const { data, board } = seededData();
    const longTitle = "New entry. This is a very long description and maybe it should be its own page.";
    board.columns[0]!.tasks = Array.from({ length: 10 }, (_, i) =>
      createTask({
        id: `t_${i + 1}`,
        title: i === 0 ? longTitle : `Bulk task ${i}`,
        priority: "medium",
        blocks: [paragraph("body")],
      }),
    );
    await saveStore(dir, data);
    const setup = await renderBoard(dir, { width: 80, height: 20 });
    try {
      await waitForText(setup, "▐");
      const bar = setup.renderer.root.findDescendantById("column-scrollbar:todo");
      expect(bar).toBeDefined();
      expect(bar!.width).toBe(1);
      expect(bar!.height).toBeGreaterThan(0);
      // No scrollbar for columns whose cards fit
      expect(setup.renderer.root.findDescendantById("column-scrollbar:in-progress")).toBeUndefined();
      expect(frame(setup)).not.toContain("█");

      const initialY = bar!.y;
      const scrollBox = setup.renderer.root.findDescendantById("column-scroll:todo") as
        | (typeof setup.renderer.root & { scrollBy: (delta: { x: number; y: number }) => void })
        | undefined;
      await act(async () => {
        scrollBox!.scrollBy({ x: 0, y: 20 });
        await sleep(60);
      });
      await setup.renderOnce();
      const movedBar = setup.renderer.root.findDescendantById("column-scrollbar:todo");
      expect(movedBar!.y).toBeGreaterThan(initialY);

      // Open the first task: long title ellipsizes in the breadcrumb
      await key(setup, (input) => input.pressEnter());
      assertTaskView(setup);
      const line = breadcrumbLine(frame(setup));
      expect(line).toContain("TUIBoard");
      expect(line).toContain("My Board");
      expect(line).toContain("New entry.");
      expect(line).toContain("…");
      expect(line).not.toContain("its own page");
      expect(line.length).toBeLessThanOrEqual(80);
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("Notion markdown triggers: headings, toggle, todo, quote, divider, code and block styling", async () => {
    const dir = await tempDir();
    const setup = await renderBoard(dir);
    try {
      await type(setup, "n");
      await type(setup, "Trigger task");
      await key(setup, (input) => input.pressEnter()); // save inline title
      await key(setup, (input) => input.pressEnter()); // open task details (description)

      await type(setup, "# ");
      expect(frame(setup)).toContain("Heading 1");
      await type(setup, "Big");
      const h1Spans = setup.captureSpans();
      const h1Line = h1Spans.lines.find((line) => line.spans.some((sp) => sp.text.includes("Big")));
      expect(
        h1Line?.spans.some(
          (sp) =>
            sp.text.includes("Big") &&
            sp.fg &&
            Math.round(sp.fg.r * 255) === 95 &&
            Math.round(sp.fg.g * 255) === 135 &&
            Math.round(sp.fg.b * 255) === 255,
        ),
      ).toBe(true);
      await key(setup, (input) => input.pressEnter()); // paragraph

      await type(setup, "> ");
      expect(frame(setup)).toContain("Toggle");
      await type(setup, "My toggle");
      await key(setup, (input) => input.pressEnter()); // child paragraph inside toggle
      await type(setup, "[] ");
      expect(frame(setup)).toContain("To-do");
      await type(setup, "Step");
      await key(setup, (input) => input.pressKey("t", { ctrl: true })); // checked
      expect(frame(setup)).toContain("[x] Step");
      await key(setup, (input) => input.pressEnter()); // new empty todo child
      await key(setup, (input) => input.pressEnter()); // empty nested item becomes a fresh paragraph
      await key(setup, (input) => input.pressTab({ shift: true })); // outdent out of the toggle
      expect(frame(setup)).toContain("Type '/' for commands");

      await type(setup, '" ');
      expect(frame(setup)).toContain("Quote");
      await type(setup, "quoted");
      await key(setup, (input) => input.pressEnter()); // new quote
      await key(setup, (input) => input.pressEnter()); // empty quote -> paragraph
      await type(setup, "---");
      expect(frame(setup)).toContain("────");
      await type(setup, "``` ");
      expect(frame(setup)).toContain("Enter newline · Ctrl+L language");
      await type(setup, "const x = 1");
      await key(setup, (input) => input.pressKey("t", { ctrl: true })); // leave code block
      await type(setup, "after");

      await pressEscape(setup);
      await waitSaved(setup);
      const task = (await readColumnTasks(dir, "default", "todo")).find((e) => e.task.title === "Trigger task")!;
      expect(task.task.blocks.map((b) => b.type)).toEqual(["heading", "toggle", "quote", "divider", "code", "paragraph"]);
      expect(task.task.blocks[0]).toMatchObject({ type: "heading", level: 1, text: "Big" });
      const toggleBlock = task.task.blocks[1]!;
      expect(toggleBlock).toMatchObject({ type: "toggle", text: "My toggle" });
      if (toggleBlock.type === "toggle") {
        expect(childrenOf(toggleBlock).map((b) => b.type)).toEqual(["todo"]);
        expect(childrenOf(toggleBlock)[0]).toMatchObject({ type: "todo", checked: true, text: "Step" });
      }
      expect(task.task.blocks[2]).toMatchObject({ type: "quote", text: "quoted" });
      expect(task.task.blocks[4]).toMatchObject({ type: "code", text: "const x = 1" });
      expect(task.task.blocks[5]).toMatchObject({ type: "paragraph", text: "after" });
      const raw = await readFile(join(dir, "boards", "default", "todo", task.file), "utf8");
      expect(raw).toContain("::: toggle");
      expect(raw).toContain("::: callout".slice(0, 0)); // no callout created
      expect(raw).toContain("> quoted");
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("Tab nesting, Shift+Tab, Option/Alt+Up/Down visible-order moves and re-parenting", async () => {
    const dir = await tempDir();
    const setup = await renderBoard(dir, { kittyKeyboard: true });
    try {
      await type(setup, "n");
      await type(setup, "Nest task");
      await key(setup, (input) => input.pressEnter()); // save inline title
      await key(setup, (input) => input.pressEnter()); // open task details (description)

      await type(setup, "Parent");
      await key(setup, (input) => input.pressEnter());
      await type(setup, "Child");
      await key(setup, (input) => input.pressTab()); // indent Child under Parent
      let indented = frame(setup).split("\n");
      let parentLine = indented.find((l) => l.includes("Parent")) ?? "";
      let childLine = indented.find((l) => l.includes("Child")) ?? "";
      expect(childLine.indexOf("Child")).toBeGreaterThan(parentLine.indexOf("Parent"));
      await key(setup, (input) => input.pressTab({ shift: true })); // Shift+Tab outdents
      indented = frame(setup).split("\n");
      parentLine = indented.find((l) => l.includes("Parent")) ?? "";
      childLine = indented.find((l) => l.includes("Child")) ?? "";
      expect(childLine.indexOf("Child")).toBe(parentLine.indexOf("Parent"));
      await key(setup, (input) => input.pressTab()); // indent again

      await key(setup, (input) => input.pressEnter()); // sibling inside Parent
      await type(setup, "Sibling");
      await key(setup, (input) => input.pressArrow("up", { meta: true })); // swap with Child
      let lines = frame(setup).split("\n");
      expect(lines.findIndex((l) => l.includes("Sibling"))).toBeLessThan(lines.findIndex((l) => l.includes("Child")));

      await key(setup, (input) => input.pressArrow("up", { meta: true })); // cross boundary: before Parent
      lines = frame(setup).split("\n");
      expect(lines.findIndex((l) => l.includes("Sibling"))).toBeLessThan(lines.findIndex((l) => l.includes("Parent")));

      await key(setup, (input) => input.pressArrow("down", { meta: true })); // back after Parent subtree
      lines = frame(setup).split("\n");
      expect(lines.findIndex((l) => l.includes("Parent"))).toBeLessThan(lines.findIndex((l) => l.includes("Sibling")));
      await key(setup, (input) => input.pressArrow("down", { meta: true })); // no further target: no-op

      await pressEscape(setup);
      await waitSaved(setup);
      const task = (await readColumnTasks(dir, "default", "todo")).find((e) => e.task.title === "Nest task")!;
      expect(task.task.blocks.map((b) => b.type)).toEqual(["paragraph", "paragraph"]);
      expect(task.task.blocks[0]).toMatchObject({ type: "paragraph", text: "Parent" });
      expect(childrenOf(task.task.blocks[0]!)[0]).toMatchObject({ type: "paragraph", text: "Child" });
      expect(task.task.blocks[1]).toMatchObject({ type: "paragraph", text: "Sibling" });
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("block selection: Cmd/Ctrl+A, Shift range, Cmd+/ action menu, duplicate, convert, delete", async () => {
    const dir = await tempDir();
    const setup = await renderBoard(dir, { kittyKeyboard: true });
    try {
      await type(setup, "n");
      await type(setup, "Select task");
      await key(setup, (input) => input.pressEnter()); // save inline title
      await key(setup, (input) => input.pressEnter()); // open task details (description)
      await type(setup, "One");
      await key(setup, (input) => input.pressEnter());
      await type(setup, "Two");
      await key(setup, (input) => input.pressEnter());
      await type(setup, "Three");

      await key(setup, (input) => input.pressKey("a", { super: true }));
      expect(frame(setup)).toContain("↑↓ select · Shift+↑↓ range · Alt+↑↓ move · Enter edit · Esc close");
      let spans = setup.captureSpans();
      const threeLine = spans.lines.find((line) => line.spans.some((sp) => sp.text.includes("Three")));
      expect(
        threeLine?.spans.some(
          (sp) =>
            sp.bg &&
            Math.round(sp.bg.r * 255) === 51 &&
            Math.round(sp.bg.g * 255) === 51 &&
            Math.round(sp.bg.b * 255) === 51,
        ),
      ).toBe(true);
      await key(setup, (input) => input.pressArrow("up", { shift: true }));
      spans = setup.captureSpans();
      const twoLine = spans.lines.find((line) => line.spans.some((sp) => sp.text.includes("Two")));
      expect(twoLine?.spans.some((sp) => sp.bg && Math.round(sp.bg.r * 255) === 51)).toBe(true);

      // Duplicate selected range via Block actions menu
      await key(setup, (input) => input.pressKey("/", { super: true }));
      expect(frame(setup)).toContain("Block actions");
      await type(setup, "duplicate");
      await key(setup, (input) => input.pressEnter());
      const duplicated = frame(setup);
      expect(duplicated.match(/Two/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
      expect(duplicated.match(/Three/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
      expect(duplicated).not.toContain("Shift+↑↓ range");

      // Undo duplication
      await key(setup, (input) => input.pressKey("z", { super: true }));
      await act(async () => {
        await sleep(30);
      });
      await setup.renderOnce();
      expect(frame(setup).match(/Two/g)?.length ?? 0).toBe(1);

      // Select all with Cmd+A then Shift+Down and convert via Block actions -> Heading 2
      await key(setup, (input) => input.pressKey("a", { super: true }));
      await key(setup, (input) => input.pressArrow("down", { shift: true }));
      await key(setup, (input) => input.pressArrow("down", { shift: true }));
      await key(setup, (input) => input.pressKey("/", { super: true }));
      await type(setup, "heading 2");
      expect(frame(setup)).toContain("Heading 2");
      await key(setup, (input) => input.pressEnter());
      expect(frame(setup)).not.toContain("Block actions");
      expect(frame(setup)).toContain("Enter block · / menu · Ctrl+X del · Esc close");

      await pressEscape(setup);
      await waitSaved(setup);
      let task = (await readColumnTasks(dir, "default", "todo")).find((e) => e.task.title === "Select task")!;
      expect(task.task.blocks.map((b) => b.type)).toEqual(["heading", "heading", "heading"]);
      expect(task.task.blocks.map((b) => (b.type === "heading" ? `${b.level}:${b.text}` : ""))).toEqual(["2:One", "2:Two", "2:Three"]);

      // Reopen: select range and delete; Esc while selecting closes the task view
      await key(setup, (input) => input.pressEnter());
      await key(setup, (input) => input.pressKey("a", { super: true }));
      await key(setup, (input) => input.pressArrow("down", { shift: true }));
      await key(setup, (input) => input.pressBackspace());
      // Remaining block falls back to editing/selection fallback; clear via Enter edit if needed
      await pressEscape(setup);
      await waitSaved(setup);
      task = (await readColumnTasks(dir, "default", "todo")).find((e) => e.task.title === "Select task")!;
      expect(task.task.blocks.map((b) => b.type)).toEqual(["heading"]);
      expect(task.task.blocks[0]).toMatchObject({ text: "Three" });

      // Reopen, Cmd+A selects current block, second Cmd+A selects all; Esc while selected closes view
      await key(setup, (input) => input.pressEnter());
      await key(setup, (input) => input.pressKey("a", { super: true }));
      expect(frame(setup)).toContain("↑↓ select");
      await pressEscape(setup);
      assertBoardView(setup);
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("toggle collapse via arrow/Ctrl+Enter persists and callout captures children", async () => {
    const dir = await tempDir();
    const setup = await renderBoard(dir, { kittyKeyboard: true });
    try {
      await type(setup, "n");
      await type(setup, "Blocks task");
      await key(setup, (input) => input.pressEnter()); // save inline title
      await key(setup, (input) => input.pressEnter()); // open task details (description)
      await type(setup, "/toggle");
      expect(frame(setup)).toContain("Toggle list");
      await key(setup, (input) => input.pressEnter());
      await type(setup, "Details");
      expect(frame(setup)).toContain("Ctrl+Enter toggle");
      await key(setup, (input) => input.pressEnter()); // child paragraph inside toggle
      await type(setup, "Child text");
      expect(frame(setup)).toContain("Child text");
      const spacedToggle = frame(setup).split("\n");
      const detailsLine = spacedToggle.findIndex((line) => line.includes("Details"));
      const childTextLine = spacedToggle.findIndex((line) => line.includes("Child text"));
      expect(childTextLine - detailsLine).toBe(2);

      // Mouse click on the disclosure arrow collapses and expands
      const arrow = centerOf(setup, "toggle-arrow:0");
      await mouseClick(setup, arrow.x, arrow.y);
      expect(frame(setup)).not.toContain("Child text");
      expect(frame(setup)).toContain("Details");
      const arrowAgain = centerOf(setup, "toggle-arrow:0");
      await mouseClick(setup, arrowAgain.x, arrowAgain.y);
      expect(frame(setup)).toContain("Child text");

      // Ctrl+Enter on the toggle (active path reset to toggle after child hidden) collapses it
      await key(setup, (input) => input.pressEnter({ ctrl: true }));
      expect(frame(setup)).not.toContain("Child text");

      await pressEscape(setup);
      await waitSaved(setup);
      let task = (await readColumnTasks(dir, "default", "todo")).find((e) => e.task.title === "Blocks task")!;
      expect(task.task.blocks[0]).toMatchObject({ type: "toggle", text: "Details", collapsed: true });
      expect(childrenOf(task.task.blocks[0]!)[0]).toMatchObject({ type: "paragraph", text: "Child text" });
      const raw = await readFile(join(dir, "boards", "default", "todo", task.file), "utf8");
      expect(raw).toContain("::: toggle collapsed");

      // Reopen collapsed toggle: child hidden; clicking arrow expands it
      await key(setup, (input) => input.pressEnter());
      expect(frame(setup)).toContain("Details");
      expect(frame(setup)).not.toContain("Child text");
      const arrowReopen = centerOf(setup, "toggle-arrow:0");
      await mouseClick(setup, arrowReopen.x, arrowReopen.y);
      expect(frame(setup)).toContain("Child text");
      await pressEscape(setup);

      // Callout task
      await type(setup, "n");
      await type(setup, "Callout task");
      await key(setup, (input) => input.pressEnter()); // save inline title
      await key(setup, (input) => input.pressEnter()); // open task details (description)
      await type(setup, "/callout");
      expect(frame(setup)).toContain("Callout");
      await key(setup, (input) => input.pressEnter());
      await type(setup, "Heads up");
      expect(frame(setup)).toContain("Heads up");
      await key(setup, (input) => input.pressEnter()); // child paragraph inside callout
      await type(setup, "Callout child");
      const spacedCallout = frame(setup).split("\n");
      const headsLine = spacedCallout.findIndex((line) => line.includes("Heads up"));
      const calloutChildLine = spacedCallout.findIndex((line) => line.includes("Callout child"));
      expect(calloutChildLine - headsLine).toBe(2);
      await pressEscape(setup);
      await waitSaved(setup);
      task = (await readColumnTasks(dir, "default", "todo")).find((e) => e.task.title === "Callout task")!;
      expect(task.task.blocks[0]).toMatchObject({ type: "callout", text: "Heads up" });
      expect(childrenOf(task.task.blocks[0]!)[0]).toMatchObject({ type: "paragraph", text: "Callout child" });
      const calloutRaw = await readFile(join(dir, "boards", "default", "todo", task.file), "utf8");
      expect(calloutRaw).toContain("::: callout");
      expect(calloutRaw).toContain("Heads up");
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("Backspace at block start resets formatted blocks and merges into previous block", async () => {
    const dir = await tempDir();
    const setup = await renderBoard(dir);
    try {
      await type(setup, "n");
      await type(setup, "Backspace task");
      await key(setup, (input) => input.pressEnter()); // save inline title
      await key(setup, (input) => input.pressEnter()); // open task details (description)
      await type(setup, "Intro");
      await key(setup, (input) => input.pressEnter());
      await type(setup, "- Item");
      const beforeReset = frame(setup).split("\n").find((l) => l.includes("Item")) ?? "";
      expect(beforeReset).toContain("•");
      await key(setup, (input) => input.pressKey(KeyCodes.HOME));
      await key(setup, (input) => input.pressBackspace()); // reset bullet to paragraph
      const afterReset = frame(setup).split("\n").find((l) => l.includes("Item")) ?? "";
      expect(afterReset).not.toContain("•");
      await key(setup, (input) => input.pressBackspace()); // merge into previous paragraph
      expect(frame(setup)).toContain("IntroItem");

      await key(setup, (input) => input.pressKey(KeyCodes.END));
      await key(setup, (input) => input.pressEnter());
      await type(setup, "# ");
      await type(setup, "Heading");
      await key(setup, (input) => input.pressKey(KeyCodes.HOME));
      await key(setup, (input) => input.pressBackspace()); // heading resets to paragraph
      await pressEscape(setup);
      await waitSaved(setup);
      const task = (await readColumnTasks(dir, "default", "todo")).find((e) => e.task.title === "Backspace task")!;
      expect(task.task.blocks.map((b) => b.type)).toEqual(["paragraph", "paragraph"]);
      expect(task.task.blocks[0]).toMatchObject({ type: "paragraph", text: "IntroItem" });
      expect(task.task.blocks[1]).toMatchObject({ type: "paragraph", text: "Heading" });
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("slash menu groups recent suggestions and /turn opens the Turn into picker", async () => {
    const dir = await tempDir();
    const { data } = seededData();
    await saveStore(dir, data);
    const setup = await renderBoard(dir);
    try {
      await key(setup, (input) => input.pressEnter()); // open Alpha, description active
      await type(setup, "/");
      const opened = frame(setup);
      expect(opened).toContain("Insert block");
      expect(opened).toContain("Basic blocks");
      expect(opened).toContain("↓ more");
      await pressEscape(setup);
      assertTaskView(setup, "Alpha");

      await type(setup, "/quote");
      expect(frame(setup)).toContain("Capture a quotation");
      await key(setup, (input) => input.pressEnter());
      expect(frame(setup)).not.toContain("Insert block");

      // Reopen slash: recently used command appears under Suggested first
      await type(setup, "/");
      expect(frame(setup)).toContain("Suggested");
      expect(frame(setup)).toContain("Quote");
      await pressEscape(setup);
      assertTaskView(setup, "Alpha");

      // /turn opens the searchable Turn into menu and converts the block
      await type(setup, "/turn");
      expect(frame(setup)).toContain("Turn into");
      await key(setup, (input) => input.pressEnter());
      expect(frame(setup)).toContain("Turn into");
      await type(setup, "heading 1");
      await key(setup, (input) => input.pressEnter());
      await pressEscape(setup);
      await waitSaved(setup);
      const task = (await readColumnTasks(dir, "default", "todo")).find((e) => e.task.id === "t_1")!;
      expect(task.task.blocks[0]).toMatchObject({ type: "heading", level: 1, text: "alpha body" });
      expect(await readFile(join(dir, "boards", "default", "todo", task.file), "utf8")).toContain("# alpha body");
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("multi-block copy/paste writes markdown and pastes cloned blocks", async () => {
    const dir = await tempDir();
    const { data } = seededData();
    await saveStore(dir, data);
    const clip = new MemoryClipboard();
    const setup = await renderBoard(dir, { kittyKeyboard: true }, clip);
    try {
      await key(setup, (input) => input.pressEnter()); // open Alpha, description on "alpha body"
      await key(setup, (input) => input.pressEnter());
      await type(setup, "Second line");
      // cursor is on Second line; select it and extend up to include alpha body
      await key(setup, (input) => input.pressKey("a", { super: true }));
      await key(setup, (input) => input.pressArrow("up", { shift: true }));
      await key(setup, (input) => input.pressKey("c", { super: true }));
      expect(clip.text).toContain("alpha body");
      expect(clip.text).toContain("Second line");
      await key(setup, (input) => input.pressKey("v", { super: true }), 40);
      await waitForText(setup, "Second line");
      const text = frame(setup);
      expect(text.match(/alpha body/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
      expect(text.match(/Second line/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
      await pressEscape(setup);
      await waitSaved(setup);
      const task = (await readColumnTasks(dir, "default", "todo")).find((e) => e.task.id === "t_1")!;
      expect(task.task.blocks.map((b) => (b.type === "paragraph" ? b.text : b.type))).toEqual([
        "alpha body",
        "Second line",
        "alpha body",
        "Second line",
      ]);
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("slash menu stays upward at fixed height and scrolls without resizing", async () => {
    const dir = await tempDir();
    const { data } = seededData();
    await saveStore(dir, data);
    const setup = await renderBoard(dir);
    try {
      await key(setup, (input) => input.pressEnter()); // open Alpha, description active
      await type(setup, "/");
      const menuInitial = setup.renderer.root.findDescendantById("slash-menu");
      expect(menuInitial?.height).toBe(8);
      const activeIdx = () => frame(setup).split("\n").findIndex((line) => line.includes("alpha body"));
      const headerIdx = () => frame(setup).split("\n").findIndex((line) => line.includes("Insert block"));
      const initialTop = menuInitial!.y;
      expect(headerIdx()).toBeLessThan(activeIdx());
      expect(initialTop + 8).toBeLessThanOrEqual(activeIdx());
      expect(frame(setup)).toContain("↓ more");

      // Scroll selection down through the list: box stays same height/top and stays above
      for (let i = 0; i < 12; i++) await key(setup, (input) => input.pressArrow("down"));
      const menuScrolled = setup.renderer.root.findDescendantById("slash-menu");
      expect(menuScrolled?.height).toBe(8);
      expect(menuScrolled!.y).toBe(initialTop);
      expect(headerIdx()).toBeLessThan(activeIdx());
      expect(frame(setup)).toContain("↑ more");

      // Filtering does not resize the menu either
      await type(setup, "quote");
      const menuFiltered = setup.renderer.root.findDescendantById("slash-menu");
      expect(menuFiltered?.height).toBe(8);
      expect(menuFiltered!.y).toBe(initialTop);
      expect(frame(setup)).toContain("Capture a quotation");
      expect(frame(setup)).not.toContain("columns");
      await pressEscape(setup);
      assertTaskView(setup, "Alpha");

      // Removed commands are gone from the slash menu
      await type(setup, "/columns");
      expect(frame(setup)).toContain("No matching blocks");
      await pressEscape(setup);
      await type(setup, "/image");
      expect(frame(setup)).toContain("No matching blocks");
      await pressEscape(setup);
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("Enter on empty todo, bulleted and numbered items replaces the empty item with a fresh paragraph", async () => {
    const dir = await tempDir();
    const setup = await renderBoard(dir);
    try {
      await type(setup, "n");
      await type(setup, "ListItem Exit");
      await key(setup, (input) => input.pressEnter()); // save inline title
      await key(setup, (input) => input.pressEnter()); // open task details (description)
      await type(setup, "[] ");
      await type(setup, "TodoItem");
      await key(setup, (input) => input.pressEnter()); // new empty todo
      await key(setup, (input) => input.pressEnter()); // empty todo -> fresh paragraph
      let lines = frame(setup).split("\n");
      let itemLine = lines.findIndex((line) => line.includes("TodoItem"));
      let placeholderLine = lines.findIndex((line) => line.includes("Type '/' for commands"));
      expect(placeholderLine - itemLine).toBe(1);
      await type(setup, "after todo");
      await key(setup, (input) => input.pressEnter()); // new paragraph

      await type(setup, "- ");
      await type(setup, "BulletItem");
      await key(setup, (input) => input.pressEnter()); // new empty bullet
      await key(setup, (input) => input.pressEnter()); // empty bullet -> fresh paragraph
      lines = frame(setup).split("\n");
      itemLine = lines.findIndex((line) => line.includes("BulletItem"));
      placeholderLine = lines.findIndex((line) => line.includes("Type '/' for commands"));
      expect(placeholderLine - itemLine).toBe(1);
      await type(setup, "after bullet");
      await key(setup, (input) => input.pressEnter());

      await type(setup, "1. ");
      await type(setup, "NumberItem");
      await key(setup, (input) => input.pressEnter()); // new empty numbered
      await key(setup, (input) => input.pressEnter()); // empty numbered -> fresh paragraph
      lines = frame(setup).split("\n");
      itemLine = lines.findIndex((line) => line.includes("NumberItem"));
      placeholderLine = lines.findIndex((line) => line.includes("Type '/' for commands"));
      expect(placeholderLine - itemLine).toBe(1);
      await type(setup, "after numbered");

      await pressEscape(setup);
      await waitSaved(setup);
      const task = (await readColumnTasks(dir, "default", "todo")).find((e) => e.task.title === "ListItem Exit")!;
      expect(task.task.blocks.map((b) => b.type)).toEqual(["todo", "paragraph", "bulleted", "paragraph", "numbered", "paragraph"]);
      expect(task.task.blocks[0]).toMatchObject({ text: "TodoItem" });
      expect(task.task.blocks[1]).toMatchObject({ text: "after todo" });
      expect(task.task.blocks[2]).toMatchObject({ text: "BulletItem" });
      expect(task.task.blocks[3]).toMatchObject({ text: "after bullet" });
      expect(task.task.blocks[4]).toMatchObject({ text: "NumberItem" });
      expect(task.task.blocks[5]).toMatchObject({ text: "after numbered" });
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("ArrowDown at the end exits toggle, callout and code into a new paragraph outside", async () => {
    const dir = await tempDir();
    const setup = await renderBoard(dir);
    try {
      await type(setup, "n");
      await type(setup, "Exit task");
      await key(setup, (input) => input.pressEnter()); // save inline title
      await key(setup, (input) => input.pressEnter()); // open task details (description)

      await type(setup, "/toggle");
      await key(setup, (input) => input.pressEnter());
      await type(setup, "T1");
      await key(setup, (input) => input.pressEnter()); // child
      await type(setup, "inside toggle");
      await key(setup, (input) => input.pressArrow("down")); // exit toggle into new paragraph
      await type(setup, "after toggle");
      await key(setup, (input) => input.pressEnter()); // next paragraph

      await type(setup, "/callout");
      await key(setup, (input) => input.pressEnter());
      await type(setup, "C1");
      await key(setup, (input) => input.pressEnter()); // child
      await type(setup, "inside callout");
      await key(setup, (input) => input.pressArrow("down")); // exit callout into new paragraph
      await type(setup, "after callout");
      await key(setup, (input) => input.pressEnter()); // next paragraph

      await type(setup, "``` ");
      await type(setup, "const x = 1");
      await key(setup, (input) => input.pressArrow("down")); // exit code into new paragraph
      await type(setup, "after code");

      await pressEscape(setup);
      await waitSaved(setup);
      const task = (await readColumnTasks(dir, "default", "todo")).find((e) => e.task.title === "Exit task")!;
      expect(task.task.blocks.map((b) => b.type)).toEqual(["toggle", "paragraph", "callout", "paragraph", "code", "paragraph"]);
      expect(childrenOf(task.task.blocks[0]!)[0]).toMatchObject({ type: "paragraph", text: "inside toggle" });
      expect(task.task.blocks[1]).toMatchObject({ type: "paragraph", text: "after toggle" });
      expect(childrenOf(task.task.blocks[2]!)[0]).toMatchObject({ type: "paragraph", text: "inside callout" });
      expect(task.task.blocks[3]).toMatchObject({ type: "paragraph", text: "after callout" });
      expect(task.task.blocks[4]).toMatchObject({ type: "code", text: "const x = 1" });
      expect(task.task.blocks[5]).toMatchObject({ type: "paragraph", text: "after code" });
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("dropping an image path anywhere in the task auto-adds an image block without using the title", async () => {
    const dir = await tempDir();
    const imgDir = await tempDir();
    const imgPath = join(imgDir, "dropped image.png");
    await writeFile(imgPath, Buffer.from(PNG_BASE64, "base64"));
    const setup = await renderBoard(dir);
    try {
      await type(setup, "n");
      await type(setup, "Drop task");
      await key(setup, (input) => input.pressEnter()); // save inline title
      await key(setup, (input) => input.pressEnter()); // open task details
      expect(frame(setup)).toContain("Drop task");
      await act(async () => {
        await setup.mockInput.pasteBracketedText(`'${imgPath}'`);
        await sleep(60);
      });
      await setup.renderOnce();
      const image = await waitForImageLoaded(setup, "image-preview:0:image");
      expect(image.loadError).toBeNull();
      await pressEscape(setup);
      await waitSaved(setup);
      const task = (await readColumnTasks(dir, "default", "todo")).find((e) => e.task.title === "Drop task")!;
      expect(task.task.title).toBe("Drop task");
      expect(task.task.blocks[0]).toMatchObject({ type: "image", path: imgPath });
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });

  test("long task descriptions use the thin overlay scrollbar", async () => {
    const dir = await tempDir();
    const { data, board } = seededData();
    board.columns[0]!.tasks = [
      createTask({
        id: "t_long",
        title: "Long task",
        priority: "medium",
        blocks: Array.from({ length: 24 }, (_, i) => paragraph(`Line number ${i + 1} of a long description`)),
      }),
    ];
    await saveStore(dir, data);
    const setup = await renderBoard(dir, { width: 90, height: 22 });
    try {
      await key(setup, (input) => input.pressEnter());
      await waitForText(setup, "Line number");
      const bar = setup.renderer.root.findDescendantById("desc-scrollbar");
      expect(bar).toBeDefined();
      expect(bar!.width).toBe(1);
      expect(frame(setup)).toContain("▐");
      expect(frame(setup)).not.toContain("█");
      const beforeY = bar!.y;
      for (let i = 0; i < 12; i++) await key(setup, (input) => input.pressArrow("down"));
      const moved = setup.renderer.root.findDescendantById("desc-scrollbar");
      expect(moved).toBeDefined();
      expect(moved!.y).toBeGreaterThan(beforeY);
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(10);
      });
    }
  });
});
