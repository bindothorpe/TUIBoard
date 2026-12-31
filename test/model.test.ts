import { describe, expect, test } from "bun:test";
import { checklistStats, detectDroppedImage, hasDescription, hasImages, parseMarkdown, serializeMarkdown } from "../src/model/blocks.ts";
import { decodeTaskFile, encodeTaskFile, taskFileName } from "../src/model/frontmatter.ts";
import {
  childrenOf,
  deleteBlockAtPath,
  flatBlockPaths,
  getBlockAtPath,
  indentBlockAtPath,
  insertBlockAfterPath,
  moveLanePath,
  movePath,
  moveVisibleBlocks,
  outdentBlockAtPath,
  setBlockTextAtPath,
  toggleTodoAtPath,
} from "../src/editor/block-tree.ts";
import { filterSlashCommands, getSlashCommand, getTurnCommands, registerSlashCommand } from "../src/editor/slash-commands.ts";
import { bulleted, callout, code, divider, heading, image, numbered, paragraph, quote, todo, toggle, toggleHeading } from "../src/model/blocks.ts";
import {
  addColumn,
  addTask,
  createBoard,
  createTask,
  defaultColumns,
  deleteColumn,
  findTaskLocation,
  moveColumn,
  moveTask,
  reorderTask,
  renameColumn,
  updateTask,
} from "../src/model/board-ops.ts";

describe("blocks parse/serialize", () => {
  test("round trips core blocks", () => {
    const md = [
      "# Title",
      "",
      "## Subtitle",
      "",
      "### Small",
      "",
      "A paragraph with **bold**.",
      "",
      "Second paragraph.",
      "",
      "- bullet one",
      "- [ ] open todo",
      "- [x] done todo",
      "- [x] done todo",
      "",
      "1. first",
      "1. second",
      "",
      "> quoted line",
      "",
      "```ts",
      "const x = 1;",
      "console.log(x);",
      "```",
      "",
      "---",
    ].join("\n");
    const blocks = parseMarkdown(md);
    expect(blocks.map((b) => b.type)).toEqual([
      "heading",
      "heading",
      "heading",
      "paragraph",
      "paragraph",
      "bulleted",
      "todo",
      "todo",
      "todo",
      "numbered",
      "numbered",
      "quote",
      "code",
      "divider",
    ]);
    const out = serializeMarkdown(blocks);
    const reparsed = parseMarkdown(out);
    expect(serializeMarkdown(reparsed)).toBe(out);
    expect(blocks[0]).toMatchObject({ type: "heading", level: 1, text: "Title" });
    expect(blocks[6]).toMatchObject({ type: "todo", checked: false, text: "open todo" });
    expect(blocks[12]).toMatchObject({ type: "code", language: "ts", text: "const x = 1;\nconsole.log(x);" });
  });

  test("round trips columns layout", () => {
    const blocks = [
      paragraph("before"),
      {
        id: "cols",
        type: "columns" as const,
        columns: [
          [heading(2, "Left"), todo(false, "left todo")],
          [paragraph("right text")],
        ],
      },
      paragraph("after"),
    ];
    const md = serializeMarkdown(blocks);
    expect(md).toContain("::: columns");
    expect(md).toContain("===");
    const parsed = parseMarkdown(md);
    expect(parsed.map((b) => b.type)).toEqual(["paragraph", "columns", "paragraph"]);
    const cols = parsed[1];
    expect(cols?.type).toBe("columns");
    if (cols?.type === "columns") {
      expect(cols.columns).toHaveLength(2);
      expect(cols.columns[0]?.map((b) => b.type)).toEqual(["heading", "todo"]);
      expect(cols.columns[1]?.[0]).toMatchObject({ type: "paragraph", text: "right text" });
    }
    expect(serializeMarkdown(parseMarkdown(md))).toBe(md);
  });

  test("code fence containing === inside columns does not split lanes", () => {
    const md = ["::: columns", "```", "a", "===", "b", "```", "===", "second", ":::"].join("\n");
    const parsed = parseMarkdown(md);
    expect(parsed).toHaveLength(1);
    const col = parsed[0];
    expect(col?.type).toBe("columns");
    if (col?.type === "columns") {
      expect(col.columns).toHaveLength(2);
      expect(col.columns[0]?.[0]).toMatchObject({ type: "code", text: "a\n===\nb" });
      expect(col.columns[1]?.[0]).toMatchObject({ type: "paragraph", text: "second" });
    }
  });

  test("consecutive quote lines stay separate quote blocks", () => {
    const parsed = parseMarkdown("> first line\n> second line\n\nparagraph");
    expect(parsed.map((b) => b.type)).toEqual(["quote", "quote", "paragraph"]);
    expect(parsed[0]).toMatchObject({ type: "quote", text: "first line" });
    expect(parsed[1]).toMatchObject({ type: "quote", text: "second line" });
    const out = serializeMarkdown(parsed);
    expect(out).toContain("> first line");
    expect(out).toContain("> second line");
    expect(parseMarkdown(out).map((b) => b.type)).toEqual(["quote", "quote", "paragraph"]);
  });

  test("soft newlines persist across markdown round trips", () => {
    const paragraphBlocks = parseMarkdown("line one\nline two\n\nnext");
    expect(paragraphBlocks).toHaveLength(2);
    expect(paragraphBlocks[0]).toMatchObject({ type: "paragraph", text: "line one\nline two" });
    expect(paragraphBlocks[1]).toMatchObject({ type: "paragraph", text: "next" });
    expect(parseMarkdown(serializeMarkdown(paragraphBlocks))).toMatchObject([
      { type: "paragraph", text: "line one\nline two" },
      { type: "paragraph", text: "next" },
    ]);

    const listBlocks = parseMarkdown("- first\n  second\n- [ ] todo a\n  todo b\n1. n1\n  n2");
    expect(listBlocks.map((b) => b.type)).toEqual(["bulleted", "todo", "numbered"]);
    expect(listBlocks[0]).toMatchObject({ type: "bulleted", text: "first\nsecond" });
    expect(listBlocks[1]).toMatchObject({ type: "todo", text: "todo a\ntodo b" });
    expect(listBlocks[2]).toMatchObject({ type: "numbered", text: "n1\nn2" });
    const listOut = serializeMarkdown(listBlocks);
    expect(listOut).toContain("- first\n  second");
    expect(listOut).toContain("- [ ] todo a\n  todo b");
    expect(parseMarkdown(listOut)).toMatchObject([
      { type: "bulleted", text: "first\nsecond" },
      { type: "todo", text: "todo a\ntodo b" },
      { type: "numbered", text: "n1\nn2" },
    ]);

    // Quotes and headings reload as consecutive blocks, preserving every line of text.
    const quoteBlocks = parseMarkdown(serializeMarkdown([{ ...quote("q1\nq2"), id: "q" }]));
    expect(quoteBlocks.map((b) => b.type)).toEqual(["quote", "quote"]);
    expect(quoteBlocks[0]).toMatchObject({ text: "q1" });
    expect(quoteBlocks[1]).toMatchObject({ text: "q2" });
    const headingBlocks = parseMarkdown(serializeMarkdown([{ ...heading(2, "h1\nh2"), id: "h" }]));
    expect(headingBlocks.map((b) => b.type)).toEqual(["heading", "heading"]);
    expect(headingBlocks[0]).toMatchObject({ level: 2, text: "h1" });
    expect(headingBlocks[1]).toMatchObject({ level: 2, text: "h2" });
  });

  test("empty markdown becomes single paragraph", () => {
    expect(parseMarkdown("")).toHaveLength(1);
    expect(parseMarkdown("")[0]?.type).toBe("paragraph");
    expect(serializeMarkdown([paragraph()])).toBe("");
  });

  test("empty list items and headings survive trimmed markdown round trips", () => {
    const blocks = parseMarkdown("- first\n-\n\n1.\n\n#\n\n- [ ]");
    expect(blocks.map((b) => b.type)).toEqual(["bulleted", "bulleted", "numbered", "heading", "todo"]);
    expect(blocks[1]).toMatchObject({ type: "bulleted", text: "" });
    expect(blocks[2]).toMatchObject({ type: "numbered", text: "" });
    expect(blocks[3]).toMatchObject({ type: "heading", level: 1, text: "" });
    expect(parseMarkdown("-foo")).toMatchObject([{ type: "paragraph", text: "-foo" }]);
    expect(parseMarkdown("1.5 hours")).toMatchObject([{ type: "paragraph", text: "1.5 hours" }]);
  });

  test("checklist stats and hasDescription", () => {
    const blocks = [
      todo(false, "a"),
      {
        id: "c",
        type: "columns" as const,
        columns: [
          [todo(true, "b"), todo(false, "c")],
          [paragraph("")],
        ],
      },
    ];
    expect(checklistStats(blocks)).toEqual({ done: 1, total: 3 });
    expect(hasDescription([paragraph()])).toBe(false);
    expect(hasDescription([todo(false, "")])).toBe(false);
    expect(hasDescription([divider()])).toBe(true);
    expect(hasDescription(blocks)).toBe(true);
    expect(hasDescription([image("")])).toBe(false);
    expect(hasDescription([image("/tmp/a.png")])).toBe(true);
  });

  test("image blocks: markdown, bare local paths with escaped spaces, round trip", () => {
    const md = [
      "Before",
      "",
      "![My shot](</tmp/my shot.png>)",
      "",
      "/var/folders/x/Screenshot\\ 2026-12-31\\ at\\ 15.22.15.png",
      "",
      "`./pics/cat.jpg`",
      "",
      "![](https://example.com/a.png)",
      "",
      "After",
    ].join("\n");
    const blocks = parseMarkdown(md);
    expect(blocks.map((b) => b.type)).toEqual(["paragraph", "image", "image", "image", "image", "paragraph"]);
    expect(blocks[1]).toMatchObject({ type: "image", path: "/tmp/my shot.png", alt: "My shot" });
    expect(blocks[2]).toMatchObject({ type: "image", path: "/var/folders/x/Screenshot 2026-12-31 at 15.22.15.png" });
    expect(blocks[3]).toMatchObject({ type: "image", path: "./pics/cat.jpg" });
    expect(blocks[4]).toMatchObject({ type: "image", path: "https://example.com/a.png" });
    expect(hasImages(blocks)).toBe(true);
    expect(hasImages([paragraph("no images here")])).toBe(false);
    const out = serializeMarkdown(blocks);
    expect(out).toContain("![My shot](</tmp/my shot.png>)");
    expect(out).toContain("![](https://example.com/a.png)");
    expect(parseMarkdown(out).filter((b) => b.type === "image")).toHaveLength(4);
    expect(parseMarkdown(out)[2]).toMatchObject({ type: "image", path: "/var/folders/x/Screenshot 2026-12-31 at 15.22.15.png" });
  });

  test("nests children, toggles, callouts and toggle headings in markdown round trips", () => {
    const blocks = [
      paragraph("intro", [bulleted("child", [paragraph("grandchild")])]),
      toggle("details", false, [paragraph("inside"), todo(true, "done")]),
      toggle("closed", true, [paragraph("hidden")]),
      callout("note", "!", [bulleted("tip")]),
      callout("", "▸", [paragraph("empty title")]),
      toggleHeading(2, "section", [quote("q")]),
      toggleHeading(1, "closed section", [paragraph("secret")], true),
      heading(1, "plain"),
    ];
    const md = serializeMarkdown(blocks);
    expect(md).toContain("::: toggle");
    expect(md).toContain("::: toggle collapsed");
    expect(md).toContain("::: callout !");
    expect(md).toContain("::: toggle-heading 2");
    expect(md).toContain("::: toggle-heading 1 collapsed");
    const parsed = parseMarkdown(md);
    expect(parsed.map((b) => b.type)).toEqual(["paragraph", "toggle", "toggle", "callout", "callout", "heading", "heading", "heading"]);
    expect(childrenOf(parsed[0]!)[0]).toMatchObject({ type: "bulleted", text: "child" });
    expect(childrenOf(childrenOf(parsed[0]!)[0]!)[0]).toMatchObject({ type: "paragraph", text: "grandchild" });
    expect(parsed[1]).toMatchObject({ type: "toggle", text: "details" });
    expect(childrenOf(parsed[1]!).map((b) => b.type)).toEqual(["paragraph", "todo"]);
    expect(parsed[2]).toMatchObject({ type: "toggle", text: "closed", collapsed: true });
    expect(childrenOf(parsed[2]!)[0]).toMatchObject({ text: "hidden" });
    expect(parsed[3]).toMatchObject({ type: "callout", text: "note", icon: "!" });
    expect(childrenOf(parsed[3]!)[0]).toMatchObject({ text: "tip" });
    expect(parsed[4]).toMatchObject({ type: "callout", text: "" });
    expect(childrenOf(parsed[4]!)[0]).toMatchObject({ text: "empty title" });
    expect(parsed[5]).toMatchObject({ type: "heading", level: 2, toggleable: true, text: "section" });
    expect(childrenOf(parsed[5]!)[0]).toMatchObject({ type: "quote", text: "q" });
    expect(parsed[6]).toMatchObject({ type: "heading", level: 1, toggleable: true, collapsed: true });
    expect(parsed[7]).toMatchObject({ type: "heading", level: 1, text: "plain" });
    expect(serializeMarkdown(parsed)).toBe(md);
  });

  test("checklist stats, description and images recurse through nested blocks", () => {
    const nested = [
      callout("", "▸", [todo(true, "a"), todo(false, "b")]),
      toggle("more", false, [todo(false, "c"), image("/tmp/a.png")]),
    ];
    expect(checklistStats(nested)).toEqual({ done: 1, total: 3 });
    expect(hasDescription([toggle("", false, [paragraph("")])])).toBe(false);
    expect(hasDescription([toggle("", false, [paragraph("hidden")])])).toBe(true);
    expect(hasImages(nested)).toBe(true);
    expect(hasImages([callout("", "▸", [paragraph("no image")])])).toBe(false);
  });

  test("sentence ending in .png is not turned into an image", () => {
    const blocks = parseMarkdown("Please check the design.png file\n\nScreenshot.png");
    expect(blocks[0]).toMatchObject({ type: "paragraph", text: "Please check the design.png file" });
    expect(blocks[1]).toMatchObject({ type: "image", path: "Screenshot.png" });
  });
});

describe("frontmatter", () => {
  test("encode/decode round trip", () => {
    const task = {
      id: "t_abc123",
      title: 'Fix "quotes" and : colons — ünïcode',
      priority: "high" as const,
      blocks: [heading(1, "Summary"), paragraph("Do the thing"), todo(true, "Done step")],
    };
    const file = encodeTaskFile(task, 2);
    expect(file.startsWith("---\n")).toBe(true);
    const decoded = decodeTaskFile(file);
    expect(decoded.order).toBe(2);
    expect(decoded.task.id).toBe(task.id);
    expect(decoded.task.title).toBe(task.title);
    expect(decoded.task.priority).toBe("high");
    expect(serializeMarkdown(decoded.task.blocks)).toBe(serializeMarkdown(task.blocks));
  });

  test("missing frontmatter still parses body", () => {
    const decoded = decodeTaskFile("# Hello\n\nBody text\n");
    expect(decoded.task.title).toBe("");
    expect(decoded.task.priority).toBe("medium");
    expect(decoded.task.blocks[0]).toMatchObject({ type: "heading", text: "Hello" });
    expect(decoded.order).toBeNull();
  });

  test("invalid values fall back safely and legacy due/tags fields are ignored", () => {
    const decoded = decodeTaskFile("---\nid: x\ntitle: T\npriority: crazy\ndue: 2026-01-15\ntags: [a, b]\norder: foo\n---\nbody\n");
    expect(decoded.task.priority).toBe("medium");
    expect("due" in decoded.task).toBe(false);
    expect("tags" in decoded.task).toBe(false);
    expect(decoded.order).toBeNull();
    const encoded = encodeTaskFile(decoded.task, 0);
    expect(encoded).not.toContain("due:");
    expect(encoded).not.toContain("tags:");
  });

  test("file name", () => {
    expect(taskFileName({ id: "t_1", title: "My Task / Fix!" })).toBe("t_1-my-task-fix.md");
    expect(taskFileName({ id: "t_1", title: "   " })).toBe("t_1-untitled.md");
  });
});

describe("block tree", () => {
  test("paths, navigation, edit, toggle", () => {
    const blocks = [
      paragraph("one"),
      {
        id: "cols",
        type: "columns" as const,
        columns: [[paragraph("l0")], [todo(false, "r0"), paragraph("r1")]],
      },
      paragraph("three"),
    ];
    expect(flatBlockPaths(blocks)).toEqual([[0], [1, 0, 0], [1, 1, 0], [1, 1, 1], [2]]);
    expect(movePath(blocks, [1, 1, 1], 1)).toEqual([2]);
    expect(movePath(blocks, [0], -1)).toBeNull();
    expect(moveLanePath(blocks, [1, 1, 1], -1)).toEqual([1, 0, 0]);
    expect(moveLanePath(blocks, [1, 0, 0], -1)).toBeNull();
    expect(moveLanePath(blocks, [0], 1)).toBeNull();
    const toggled = toggleTodoAtPath(blocks, [1, 1, 0]);
    expect(getBlockAtPath(toggled, [1, 1, 0])).toMatchObject({ type: "todo", checked: true });
    const edited = setBlockTextAtPath(blocks, [1, 0, 0], "changed");
    expect(getBlockAtPath(edited, [1, 0, 0])).toMatchObject({ text: "changed" });
  });

  test("insert and delete keep structures valid", () => {
    const blocks = [paragraph("a"), paragraph("b")];
    const inserted = insertBlockAfterPath(blocks, [0], paragraph("new"));
    expect(inserted.path).toEqual([1]);
    expect(getBlockAtPath(inserted.blocks, [1])).toMatchObject({ text: "new" });
    const deleted = deleteBlockAtPath(inserted.blocks, [1]);
    expect(deleted.path).toEqual([0]);
    expect(deleted.blocks).toHaveLength(2);
    const only = deleteBlockAtPath([paragraph("x")], [0]);
    expect(only.path).toEqual([0]);
    expect(only.blocks).toHaveLength(1);

    const cols = [
      {
        id: "c",
        type: "columns" as const,
        columns: [[paragraph("a")], [paragraph("b")]],
      },
    ];
    const inLane = insertBlockAfterPath(cols, [0, 1, 0], paragraph("c"));
    expect(inLane.path).toEqual([0, 1, 1]);
    const outLane = deleteBlockAtPath(inLane.blocks, [0, 1, 1]);
    expect(flatBlockPaths(outLane.blocks)).toEqual([[0, 0, 0], [0, 1, 0]]);
    const emptied = deleteBlockAtPath([{ ...cols[0]!, columns: [[paragraph()], [paragraph()]] }], [0, 1, 0]);
    expect(emptied.path).toEqual([0, 1, 0]);
    expect(emptied.blocks).toHaveLength(1);
  });
});

describe("block tree nesting and movement", () => {
  test("indent and outdent nest blocks under eligible parents", () => {
    const blocks = [paragraph("a"), paragraph("b"), paragraph("c")];
    const indented = indentBlockAtPath(blocks, [1])!;
    expect(childrenOf(indented.blocks[0]!)[0]).toMatchObject({ text: "b" });
    expect(indented.path).toEqual([0, 0]);
    expect(flatBlockPaths(indented.blocks)).toEqual([[0], [0, 0], [1]]);
    const outdented = outdentBlockAtPath(indented.blocks, [0, 0])!;
    expect(outdented.blocks.map((b) => b.type)).toEqual(["paragraph", "paragraph", "paragraph"]);
    expect(outdented.path).toEqual([1]);
    // Can't indent the first block; plain headings cannot host children.
    expect(indentBlockAtPath(blocks, [0])).toBeNull();
    const h = [heading(1, "H"), paragraph("child")];
    expect(indentBlockAtPath(h, [1])).toBeNull();
    const th = [toggleHeading(1, "H"), paragraph("child")];
    expect(indentBlockAtPath(th, [1])).not.toBeNull();
  });

  test("moveVisibleBlocks follows visible order and re-parents across boundaries", () => {
    const nested = [paragraph("A", [paragraph("B")]), paragraph("C")];
    const movedUp = moveVisibleBlocks(nested, [[1]], -1)!;
    expect(childrenOf(movedUp.blocks[0]!).map((b) => (b.type === "paragraph" ? b.text : b.type))).toEqual(["C", "B"]);
    expect(movedUp.paths).toEqual([[0, 0]]);

    const tree = [toggle("T", false, [paragraph("child")]), paragraph("after")];
    const movedDown = moveVisibleBlocks(tree, [[0]], 1)!;
    expect(movedDown.blocks.map((b) => b.type)).toEqual(["paragraph", "toggle"]);
    expect(childrenOf(movedDown.blocks[1]!)[0]).toMatchObject({ text: "child" });

    const multi = [paragraph("one"), paragraph("two"), paragraph("three")];
    const grouped = moveVisibleBlocks(multi, [[1], [2]], -1)!;
    expect(grouped.blocks.map((b) => (b.type === "paragraph" ? b.text : b.type))).toEqual(["two", "three", "one"]);
    expect(grouped.paths).toEqual([[0], [1]]);
    expect(moveVisibleBlocks(multi, [[0]], -1)).toBeNull();
    expect(moveVisibleBlocks(multi, [[2]], 1)).toBeNull();
  });
});

describe("slash commands", () => {
  test("filters and converts blocks", () => {
    expect(filterSlashCommands("").length).toBeGreaterThanOrEqual(13);
    expect(filterSlashCommands("head").map((c) => c.id)).toEqual(["heading1", "heading2", "heading3", "toggleHeading1", "toggleHeading2", "toggleHeading3"]);
    expect(filterSlashCommands("todo").map((c) => c.id)).toEqual(["todo"]);
    const h1 = getSlashCommand("heading1")!;
    const result = h1.run({ blocks: [paragraph("hello")], path: [0] });
    expect(result.blocks[0]).toMatchObject({ type: "heading", level: 1, text: "hello" });

    const todoCmd = getSlashCommand("todo")!;
    const todoResult = todoCmd.run({ blocks: [paragraph("hello")], path: [0] });
    expect(todoResult.blocks[0]).toMatchObject({ type: "todo", checked: false, text: "hello" });
  });

  test("divider inserts paragraph after and focuses it", () => {
    const cmd = getSlashCommand("divider")!;
    const empty = cmd.run({ blocks: [paragraph("")], path: [0] });
    expect(empty.blocks.map((b) => b.type)).toEqual(["divider", "paragraph"]);
    expect(empty.path).toEqual([1]);
    const withText = cmd.run({ blocks: [paragraph("keep")], path: [0] });
    expect(withText.blocks.map((b) => b.type)).toEqual(["paragraph", "divider", "paragraph"]);
    expect(withText.path).toEqual([2]);
  });

  test("removed image/columns slash commands; dropped images auto-parse", () => {
    expect(getSlashCommand("image")).toBeUndefined();
    expect(getSlashCommand("columns2")).toBeUndefined();
    expect(getSlashCommand("columns3")).toBeUndefined();
    expect(filterSlashCommands("columns")).toEqual([]);
    expect(detectDroppedImage("/tmp/Screenshot 2026-01-01 at 10.00.00.png")).toEqual({
      path: "/tmp/Screenshot 2026-01-01 at 10.00.00.png",
      alt: "",
    });
    expect(detectDroppedImage("![Alt](/tmp/a.png)")).toEqual({ path: "/tmp/a.png", alt: "Alt" });
    expect(detectDroppedImage("escaped\\ path.png")).toEqual({ path: "escaped path.png", alt: "" });
    expect(detectDroppedImage("just some text")).toBeNull();
  });

  test("toggle, callout, toggle heading, turn and action commands", () => {
    const toggleCmd = getSlashCommand("toggle")!;
    const converted = toggleCmd.run({ blocks: [paragraph("title")], path: [0] });
    expect(converted.blocks[0]).toMatchObject({ type: "toggle", text: "title", children: [] });
    const n = toggleCmd.run({ blocks: converted.blocks, path: [0] });
    expect(n.blocks[0]).toMatchObject({ type: "toggle" });
    const calloutCmd = getSlashCommand("callout")!;
    const c = calloutCmd.run({ blocks: converted.blocks, path: [0] });
    expect(c.blocks[0]).toMatchObject({ type: "callout", text: "title", children: [] });
    const th = getSlashCommand("toggleHeading2")!.run({ blocks: [heading(2, "sec")], path: [0] });
    expect(th.blocks[0]).toMatchObject({ type: "heading", level: 2, toggleable: true, text: "sec" });
    const turn = getSlashCommand("turn")!.run({ blocks: [paragraph("x")], path: [0] });
    expect(turn.openMenu).toBe("turn");
    expect(getTurnCommands().map((cmd) => cmd.id)).toContain("toggleHeading1");
    const dup = getSlashCommand("duplicate")!.run({ blocks: [paragraph("dup")], path: [0] });
    expect(dup.blocks).toHaveLength(2);
    expect(dup.path).toEqual([1]);
    expect(dup.blocks[1]?.id).not.toBe(dup.blocks[0]?.id);
    const del = getSlashCommand("delete")!.run({ blocks: [paragraph("a"), paragraph("b")], path: [1] });
    expect(del.blocks).toHaveLength(1);
    expect(del.path).toEqual([0]);
  });

  test("custom commands can register and unregister", () => {
    const unregister = registerSlashCommand({
      id: "customcallout",
      title: "Custom callout",
      description: "Custom callout",
      icon: "!",
      keywords: ["callout"],
      run: ({ blocks, path }) => ({ blocks, path }),
    });
    expect(filterSlashCommands("callout").map((c) => c.id)).toEqual(["callout", "customcallout"]);
    unregister();
    expect(filterSlashCommands("callout").map((c) => c.id)).toEqual(["callout"]);
  });
});

describe("board ops", () => {
  test("tasks auto-sort by priority (stable), update/move/add keep the sort", () => {
    let board = createBoard("Test", [], defaultColumns());
    expect(board.columns.map((c) => c.name)).toEqual(["Todo", "In progress", "Testing", "Done"]);
    const low = createTask({ title: "low", priority: "low" });
    const high = createTask({ title: "high", priority: "high" });
    const mediumA = createTask({ title: "mediumA", priority: "medium" });
    const urgent = createTask({ title: "urgent", priority: "urgent" });
    board = addTask(board, "todo", low);
    board = addTask(board, "todo", mediumA);
    board = addTask(board, "todo", high);
    board = addTask(board, "todo", urgent);
    expect(board.columns[0]?.tasks.map((t) => t.title)).toEqual(["urgent", "high", "mediumA", "low"]);

    // Changing priority re-sorts; same-priority relative order stays stable
    board = updateTask(board, mediumA.id, (t) => ({ ...t, title: "MEDIUM-A", priority: "urgent" }));
    expect(board.columns[0]?.tasks.map((t) => t.title)).toEqual(["urgent", "MEDIUM-A", "high", "low"]);
    expect(findTaskLocation(board, mediumA.id)?.taskIndex).toBe(1);

    // New task inserted into its priority group
    const mediumB = createTask({ title: "mediumB", priority: "medium" });
    board = addTask(board, "todo", mediumB);
    expect(board.columns[0]?.tasks.map((t) => t.title)).toEqual(["urgent", "MEDIUM-A", "high", "mediumB", "low"]);

    // Move to another column: destination is re-sorted and the returned index is final
    const movedLow = moveTask(board, low.id, "in-progress", 0);
    expect(movedLow?.board.columns[1]?.tasks.map((t) => t.title)).toEqual(["low"]);
    board = movedLow!.board;
    const movedUrgent = moveTask(board, urgent.id, "in-progress", 0);
    expect(movedUrgent?.toColumnIndex).toBe(1);
    expect(movedUrgent?.toTaskIndex).toBe(0);
    expect(movedUrgent?.board.columns[1]?.tasks.map((t) => t.title)).toEqual(["urgent", "low"]);
    board = movedUrgent!.board;
    const movedHigh = moveTask(board, high.id, "in-progress", 0);
    expect(movedHigh?.toTaskIndex).toBe(1);
    expect(movedHigh?.board.columns[1]?.tasks.map((t) => t.title)).toEqual(["urgent", "high", "low"]);
    board = movedHigh!.board;

    // Crossing priority groups snaps back on reorder; same-priority reorder sticks
    const crossed = reorderTask(board, "in-progress", 0, 2);
    expect(crossed.columns[1]?.tasks.map((t) => t.title)).toEqual(["urgent", "high", "low"]);
    const sameGroup = reorderTask(crossed, "in-progress", 0, 0);
    expect(sameGroup.columns[1]?.tasks.map((t) => t.title)).toEqual(["urgent", "high", "low"]);
    const inProgress = { ...board, columns: board.columns.map((c) => (c.id === "in-progress" ? { ...c, tasks: [createTask({ id: "a", title: "a", priority: "medium" }), createTask({ id: "b", title: "b", priority: "medium" })] } : c)) };
    const swapped = reorderTask(inProgress, "in-progress", 0, 1);
    expect(swapped.columns[1]?.tasks.map((t) => t.title)).toEqual(["b", "a"]);
  });

  test("columns add, rename, move, delete", () => {
    let board = createBoard("B", [], defaultColumns());
    const added = addColumn(board, "Review");
    board = added.board;
    expect(board.columns.map((c) => c.id)).toContain("review");
    board = renameColumn(board, "review", "QA");
    expect(board.columns.find((c) => c.id === "review")?.name).toBe("QA");
    board = moveColumn(board, "review", -1);
    expect(board.columns.map((c) => c.name)).toEqual(["Todo", "In progress", "Testing", "QA", "Done"]);
    board = deleteColumn(board, "review");
    expect(board.columns.map((c) => c.id)).toEqual(["todo", "in-progress", "testing", "done"]);
    const single = deleteColumn({ ...board, columns: [board.columns[0]!] }, "todo");
    expect(single.columns).toHaveLength(1);
  });
});
