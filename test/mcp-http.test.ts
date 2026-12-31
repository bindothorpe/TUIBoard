import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { addTask, createDefaultBoard, createTask } from "../src/model/board-ops.ts";
import { parseMarkdown } from "../src/model/blocks.ts";
import type { AppData } from "../src/model/types.ts";
import { startMcpService, type McpService } from "../src/mcp/http.ts";
import { diffAppData } from "../src/mcp/uris.ts";
import { readRuntimeFile } from "../src/mcp/runtime.ts";
import type { CommitOptions, TUIBoardBackend, UiContext } from "../src/mcp/types.ts";

const dirs: string[] = [];
const services: McpService[] = [];
const clients: Client[] = [];
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "tuiboard-mcp-http-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const client of clients.splice(0)) {
    await client.close().catch(() => {});
  }
  for (const service of services.splice(0)) {
    await service.close().catch(() => {});
  }
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true });
});

function sampleData(): AppData {
  let board = createDefaultBoard();
  board = addTask(
    board,
    "todo",
    createTask({ id: "t_one", title: "First task", priority: "high", blocks: parseMarkdown("- [ ] a\n- [x] b", false) }),
  );
  return { activeBoardId: board.id, boards: [board] };
}

function fakeBackend(initial: AppData) {
  let data: AppData | null = initial;
  const commits: CommitOptions[] = [];
  const toasts: string[] = [];
  let notifierHook: ((prev: AppData, next: AppData) => void) | null = null;
  const ui: UiContext = {
    activeBoardId: initial.activeBoardId,
    activeBoardName: initial.boards[0]!.name,
    view: "board",
    openTaskId: null,
    openTaskTitle: null,
    selectedColumnId: initial.boards[0]!.columns[0]!.id,
    selectedTaskId: "t_one",
    activeBlockId: null,
    activeBlockType: null,
    activeBlockIndex: null,
    activeBlockPath: null,
    blockSelectionCount: 0,
    overlay: null,
    historyOpen: false,
  };
  const backend: TUIBoardBackend = {
    snapshot: () => data,
    commit: (mutator, options) => {
      if (!data) return false;
      const prev = data;
      const next = mutator(prev);
      if (next === prev) return false;
      data = next;
      commits.push(options);
      if (options.toast) toasts.push(options.toast);
      notifierHook?.(prev, next);
      return true;
    },
    uiContext: () => ({ ...ui }),
  };
  return {
    backend,
    commits,
    toasts,
    ui,
    setUi(patch: Partial<UiContext>) {
      Object.assign(ui, patch);
    },
    setData(next: AppData | null) {
      data = next;
    },
    setNotifierHook(hook: (prev: AppData, next: AppData) => void) {
      notifierHook = hook;
    },
  };
}

async function connectClient(service: McpService): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${service.port}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${service.token}` } },
  });
  const client = new Client(
    { name: "tuiboard-test", version: "1.0.0" },
    { versionNegotiation: { mode: { pin: "2026-07-28" } } },
  );
  await client.connect(transport);
  clients.push(client);
  return client;
}

function textOf(result: { content?: unknown }): string {
  const content = result.content as { type: string; text?: string }[] | undefined;
  return content?.map((item) => item.text ?? "").join("") ?? "";
}

describe("mcp HTTP server auth and lifecycle", () => {
  test("writes runtime file, enforces bearer auth and Origin validation, cleans up on close", async () => {
    const dir = await tempDir();
    const fake = fakeBackend(sampleData());
    const service = startMcpService({ dataDir: dir, backend: fake.backend });
    services.push(service);
    await service.ready;

    const runtime = await readRuntimeFile(dir);
    expect(runtime).not.toBeNull();
    expect(runtime!.port).toBe(service.port);
    expect(runtime!.token).toBe(service.token);
    expect(runtime!.pid).toBe(process.pid);

    const url = `http://127.0.0.1:${service.port}/mcp`;
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };

    const noAuth = await fetch(url, { method: "POST", headers, body });
    expect(noAuth.status).toBe(401);
    const badAuth = await fetch(url, {
      method: "POST",
      headers: { ...headers, authorization: "Bearer nope" },
      body,
    });
    expect(badAuth.status).toBe(401);
    const badOrigin = await fetch(url, {
      method: "POST",
      headers: { ...headers, authorization: `Bearer ${service.token}`, origin: "https://evil.example" },
      body,
    });
    expect(badOrigin.status).toBe(403);
    const wrongPath = await fetch(`http://127.0.0.1:${service.port}/other`, { method: "POST", headers, body });
    expect(wrongPath.status).toBe(404);

    await service.close();
    services.pop();
    expect(await readRuntimeFile(dir)).toBeNull();
  });
});

describe("mcp HTTP server integration with client SDK", () => {
  test("lists tools, runs full CRUD, and records agent history labels and toasts", async () => {
    const dir = await tempDir();
    const fake = fakeBackend(sampleData());
    const service = startMcpService({ dataDir: dir, backend: fake.backend });
    services.push(service);
    await service.ready;
    const client = await connectClient(service);

    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name).sort();
    expect(names).toEqual(
      [
        "create_board",
        "create_column",
        "create_task",
        "delete_board",
        "delete_column",
        "delete_task",
        "get_board",
        "get_task",
        "list_boards",
        "move_task",
        "rename_board",
        "rename_column",
        "reorder_column",
        "search_tasks",
        "update_task",
      ].sort(),
    );
    const deleteTool = tools.tools.find((tool) => tool.name === "delete_task");
    expect(deleteTool?.annotations?.destructiveHint).toBe(true);

    // Create
    const created = await client.callTool({
      name: "create_task",
      arguments: { columnId: "testing", title: "MCP task", markdown: "# Hello\n\n- [ ] item", priority: "urgent" },
    });
    expect(created.isError).toBeUndefined();
    const createdJson = JSON.parse(textOf(created));
    const taskId: string = createdJson.id;
    expect(createdJson.title).toBe("MCP task");
    expect(createdJson.priority).toBe("urgent");
    expect(createdJson.markdown).toContain("# Hello");
    expect(createdJson.columnId).toBe("testing");
    expect(fake.commits.at(-1)?.historyLabel).toBe('✦ Agent: created task "MCP task"');
    expect(fake.commits.at(-1)?.toast).toBe('Agent: created task "MCP task"');
    expect(fake.toasts.at(-1)).toBe('Agent: created task "MCP task"');

    // Read
    const fetched = await client.callTool({ name: "get_task", arguments: { taskId } });
    expect(JSON.parse(textOf(fetched)).title).toBe("MCP task");
    const board = await client.callTool({ name: "get_board", arguments: {} });
    const boardJson = JSON.parse(textOf(board));
    expect(boardJson.columns.map((column: { id: string }) => column.id)).toContain("testing");
    expect(boardJson.columns.find((column: { id: string }) => column.id === "testing").tasks).toHaveLength(1);
    const search = await client.callTool({ name: "search_tasks", arguments: { query: "hello" } });
    expect(JSON.parse(textOf(search)).total).toBe(1);

    // Update
    const updated = await client.callTool({
      name: "update_task",
      arguments: { taskId, title: "MCP task v2", priority: "low", markdown: "Updated **body**" },
    });
    expect(JSON.parse(textOf(updated)).title).toBe("MCP task v2");
    expect(fake.commits.at(-1)?.historyLabel).toBe('✦ Agent: updated task "MCP task v2"');

    // Move
    const moved = await client.callTool({ name: "move_task", arguments: { taskId, columnId: "done" } });
    expect(JSON.parse(textOf(moved)).columnId).toBe("done");
    expect(fake.commits.at(-1)?.historyLabel).toBe('✦ Agent: moved task "MCP task v2" to Done');

    // Column + board CRUD
    const column = await client.callTool({ name: "create_column", arguments: { name: "Blocked", index: 1 } });
    const columnJson = JSON.parse(textOf(column));
    expect(columnJson.column.index).toBe(1);
    const renamedColumn = await client.callTool({
      name: "rename_column",
      arguments: { columnId: columnJson.column.id, name: "Waiting" },
    });
    expect(JSON.parse(textOf(renamedColumn)).column.name).toBe("Waiting");
    const reorderedColumn = await client.callTool({
      name: "reorder_column",
      arguments: { columnId: columnJson.column.id, index: 2 },
    });
    expect(JSON.parse(textOf(reorderedColumn)).columns[2].name).toBe("Waiting");
    const deletedColumn = await client.callTool({
      name: "delete_column",
      arguments: { columnId: columnJson.column.id },
    });
    expect(JSON.parse(textOf(deletedColumn)).deleted.name).toBe("Waiting");

    const newBoard = await client.callTool({ name: "create_board", arguments: { name: "Second board" } });
    const newBoardId = JSON.parse(textOf(newBoard)).board.id;
    const renamedBoard = await client.callTool({ name: "rename_board", arguments: { boardId: newBoardId, name: "Renamed" } });
    expect(JSON.parse(textOf(renamedBoard)).board.name).toBe("Renamed");
    const deletedBoard = await client.callTool({ name: "delete_board", arguments: { boardId: newBoardId } });
    expect(JSON.parse(textOf(deletedBoard)).deleted.name).toBe("Renamed");

    // Delete task
    const deleted = await client.callTool({ name: "delete_task", arguments: { taskId } });
    expect(JSON.parse(textOf(deleted)).deleted.id).toBe(taskId);
    expect(fake.commits.at(-1)?.historyLabel).toBe('✦ Agent: deleted task "MCP task v2"');

    // Tool errors are returned as isError results, not thrown protocol errors.
    const missing = await client.callTool({ name: "get_task", arguments: { taskId: "t_missing" } });
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toContain("not_found");
  });

  test("serves resources and resource templates", async () => {
    const dir = await tempDir();
    const fake = fakeBackend(sampleData());
    const service = startMcpService({ dataDir: dir, backend: fake.backend });
    services.push(service);
    await service.ready;
    const client = await connectClient(service);

    const list = await client.listResources();
    const uris = list.resources.map((resource) => resource.uri);
    expect(uris).toContain("tuiboard://boards");
    expect(uris).toContain("tuiboard://session/current");
    expect(uris).toContain("tuiboard://board/default");
    expect(uris).toContain("tuiboard://task/t_one");

    const boards = await client.readResource({ uri: "tuiboard://boards" });
    const boardsJson = JSON.parse((boards.contents[0] as { text: string }).text);
    expect(boardsJson.activeBoardId).toBe("default");
    expect(boardsJson.boards[0].taskCount).toBe(1);

    const board = await client.readResource({ uri: "tuiboard://board/default" });
    expect(JSON.parse((board.contents[0] as { text: string }).text).columns).toHaveLength(4);

    const task = await client.readResource({ uri: "tuiboard://task/t_one" });
    const taskJson = JSON.parse((task.contents[0] as { text: string }).text);
    expect(taskJson.title).toBe("First task");
    expect(taskJson.markdown).toContain("- [ ] a");
    expect(taskJson.resource_uri).toBe("tuiboard://task/t_one");

    fake.setUi({ view: "task", openTaskId: "t_one", openTaskTitle: "First task", activeBlockId: "b_1", activeBlockType: "todo" });
    const session = await client.readResource({ uri: "tuiboard://session/current" });
    const sessionJson = JSON.parse((session.contents[0] as { text: string }).text);
    expect(sessionJson).toMatchObject({
      view: "task",
      openTaskId: "t_one",
      activeBlockId: "b_1",
      activeBlockType: "todo",
    });

    await expect(client.readResource({ uri: "tuiboard://task/t_missing" })).rejects.toThrow();
  });

  test("pushes coalesced resource notifications through subscriptions/listen", async () => {
    const dir = await tempDir();
    const fake = fakeBackend(sampleData());
    const service = startMcpService({ dataDir: dir, backend: fake.backend });
    services.push(service);
    await service.ready;
    fake.setNotifierHook((prev, next) => {
      const changes = diffAppData(prev, next);
      if (changes.uris.length > 0) service.notifier.schedule(changes.uris);
      if (changes.listChanged) service.notifier.scheduleListChanged();
    });
    const client = await connectClient(service);

    const updatedUris: string[] = [];
    let listChangedCount = 0;
    client.setNotificationHandler("notifications/resources/updated", (notification) => {
      updatedUris.push(notification.params.uri);
    });
    client.setNotificationHandler("notifications/resources/list_changed", () => {
      listChangedCount += 1;
    });

    const subscription = await client.listen({
      resourceSubscriptions: ["tuiboard://boards", "tuiboard://session/current"],
      resourcesListChanged: true,
    });
    try {
      await client.callTool({ name: "create_task", arguments: { columnId: "todo", title: "Live task" } });
      await sleep(260);
      expect(updatedUris).toContain("tuiboard://boards");
      expect(updatedUris).not.toContain("tuiboard://session/current");
      // New task addition changes the resource list once despite multiple URIs changed.
      expect(listChangedCount).toBe(1);
    } finally {
      await subscription.close();
    }
  });

  test("rejects legacy clients because only revision 2026-07-28 is served", async () => {
    const dir = await tempDir();
    const fake = fakeBackend(sampleData());
    const service = startMcpService({ dataDir: dir, backend: fake.backend });
    services.push(service);
    await service.ready;
    const response = await fetch(`http://127.0.0.1:${service.port}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${service.token}`,
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "legacy", version: "1" } },
      }),
    });
    const text = await response.text();
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(text).toMatch(/protocol|version|Unsupported/i);
  });
});
