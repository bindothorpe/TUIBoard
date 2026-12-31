import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/client/stdio";
import { addTask, createDefaultBoard, createTask } from "../src/model/board-ops.ts";
import type { AppData } from "../src/model/types.ts";
import { startMcpService, type McpService } from "../src/mcp/http.ts";
import type { CommitOptions, TUIBoardBackend, UiContext } from "../src/mcp/types.ts";

const dirs: string[] = [];
const services: McpService[] = [];
const clients: Client[] = [];
const procs: ReturnType<typeof Bun.spawn>[] = [];
const bridgePath = join(process.cwd(), "src/mcp/bridge.ts");

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "tuiboard-mcp-bridge-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const client of clients.splice(0)) {
    await client.close().catch(() => {});
  }
  for (const proc of procs.splice(0)) {
    try {
      proc.kill();
    } catch {
      // already exited
    }
  }
  for (const service of services.splice(0)) {
    await service.close().catch(() => {});
  }
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true });
});

function makeFakeBackend() {
  let board = createDefaultBoard();
  board = addTask(board, "todo", createTask({ id: "t_one", title: "First", priority: "high" }));
  let data: AppData = { activeBoardId: board.id, boards: [board] };
  const commits: CommitOptions[] = [];
  const ui: UiContext = {
    activeBoardId: "default",
    activeBoardName: "My Board",
    view: "board",
    openTaskId: null,
    openTaskTitle: null,
    selectedColumnId: "todo",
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
      const next = mutator(data);
      if (next === data) return false;
      data = next;
      commits.push(options);
      return true;
    },
    uiContext: () => ui,
  };
  return { backend, commits };
}

async function connectViaBridge(dir: string): Promise<Client> {
  const transport = new StdioClientTransport({
    command: "bun",
    args: ["run", bridgePath],
    env: { ...getDefaultEnvironment(), TUIBOARD_DIR: dir },
    stderr: "pipe",
  });
  const client = new Client(
    { name: "bridge-test", version: "1.0.0" },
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

async function readLineWithTimeout(stream: ReadableStream<Uint8Array>, timeoutMs = 2000): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      const chunk = await Promise.race([
        reader.read(),
        Bun.sleep(Math.max(1, deadline - Date.now())).then(() => ({ done: true, value: undefined })),
      ]);
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      const newline = buffer.indexOf("\n");
      if (newline !== -1) return buffer.slice(0, newline);
    }
  } finally {
    void reader.releaseLock();
  }
  throw new Error(`Timed out waiting for bridge output. Got: ${JSON.stringify(buffer)}`);
}

describe("mcp stdio bridge", () => {
  test("proxies tool calls and resources between stdio and the running TUI server", async () => {
    const dir = await tempDir();
    const fake = makeFakeBackend();
    const service = startMcpService({ dataDir: dir, backend: fake.backend });
    services.push(service);
    await service.ready;

    const client = await connectViaBridge(dir);
    const tools = await client.listTools();
    expect(tools.tools.map((tool) => tool.name)).toContain("create_task");

    const created = await client.callTool({
      name: "create_task",
      arguments: { columnId: "todo", title: "Bridged task", markdown: "via **bridge**" },
    });
    expect(created.isError).toBeUndefined();
    const createdJson = JSON.parse(textOf(created));
    expect(createdJson.title).toBe("Bridged task");
    expect(createdJson.markdown).toBe("via **bridge**");
    expect(fake.commits.at(-1)?.historyLabel).toBe('✦ Agent: created task "Bridged task"');

    const task = await client.readResource({ uri: `tuiboard://task/${createdJson.id}` });
    expect(JSON.parse((task.contents[0] as { text: string }).text).title).toBe("Bridged task");
  });

  test("forwards subscriptions/listen SSE streams across the bridge", async () => {
    const dir = await tempDir();
    const fake = makeFakeBackend();
    const service = startMcpService({ dataDir: dir, backend: fake.backend });
    services.push(service);
    await service.ready;
    const client = await connectViaBridge(dir);

    const updated: string[] = [];
    client.setNotificationHandler("notifications/resources/updated", (notification) => {
      updated.push(notification.params.uri);
    });
    const subscription = await client.listen({ resourceSubscriptions: ["tuiboard://boards"] });
    try {
      service.notifier.schedule(["tuiboard://boards"]);
      const deadline = Date.now() + 2000;
      while (updated.length === 0 && Date.now() < deadline) await Bun.sleep(20);
      expect(updated).toEqual(["tuiboard://boards"]);
    } finally {
      await subscription.close();
    }
  });

  test("re-reads runtime discovery after the TUI restarts on a new port/token", async () => {
    const dir = await tempDir();
    const fake = makeFakeBackend();
    const first = startMcpService({ dataDir: dir, backend: fake.backend });
    services.push(first);
    await first.ready;
    const client = await connectViaBridge(dir);
    const before = await client.callTool({ name: "list_boards", arguments: {} });
    expect(JSON.parse(textOf(before)).boards).toHaveLength(1);

    await first.close();
    services.pop();

    const second = startMcpService({ dataDir: dir, backend: fake.backend });
    services.push(second);
    await second.ready;
    expect(second.port).not.toBe(first.port);

    const after = await client.callTool({ name: "list_boards", arguments: {} });
    expect(after.isError).toBeUndefined();
    expect(JSON.parse(textOf(after)).boards).toHaveLength(1);
  });

  test("returns a clear error when the TUI is not running", async () => {
    const dir = await tempDir();
    const proc = Bun.spawn(["bun", "run", bridgePath], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, TUIBOARD_DIR: dir },
    });
    procs.push(proc);
    const request = {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/list",
      params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } },
    };
    proc.stdin.write(JSON.stringify(request) + "\n");
    await proc.stdin.flush();
    const line = await readLineWithTimeout(proc.stdout);
    const response = JSON.parse(line);
    expect(response.id).toBe(7);
    expect(response.error.code).toBe(-32000);
    expect(response.error.message).toContain("not running");
    proc.stdin.end();
  });

  test("returns parse errors for malformed stdin lines and exits cleanly on stdin close", async () => {
    const dir = await tempDir();
    const proc = Bun.spawn(["bun", "run", bridgePath], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, TUIBOARD_DIR: dir },
    });
    procs.push(proc);
    proc.stdin.write("not json\n");
    await proc.stdin.flush();
    const line = await readLineWithTimeout(proc.stdout);
    expect(JSON.parse(line)).toMatchObject({ id: null, error: { code: -32700 } });
    proc.stdin.end();
    const exitCode = await Promise.race([
      proc.exited,
      Bun.sleep(2000).then(() => {
        throw new Error("bridge did not exit after stdin closed");
      }),
    ]);
    expect(exitCode).toBe(0);
    procs.pop();
  });
});
