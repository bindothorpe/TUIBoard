import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act } from "react";
import { testRender } from "@opentui/react/test-utils";
import { KeyCodes, type TestRendererSetup } from "@opentui/core/testing";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { App } from "../src/App.tsx";
import type { ClipboardBridge } from "../src/clipboard.ts";
import { loadStore } from "../src/storage.ts";
import { readRuntimeFile } from "../src/mcp/runtime.ts";
import type { RuntimeInfo } from "../src/mcp/runtime.ts";

const dirs: string[] = [];
const clients: Client[] = [];
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const renderOptions = { width: 120, height: 32, exitOnCtrlC: false, exitSignals: [] as NodeJS.Signals[] };

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "tuiboard-mcp-app-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const client of clients.splice(0)) {
    await client.close().catch(() => {});
  }
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true });
});

class MemoryClipboard implements ClipboardBridge {
  text = "";
  async writeText(text: string): Promise<boolean> {
    this.text = text;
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

async function waitForFrame(setup: TestRendererSetup, predicate: (frame: string) => boolean, timeoutMs = 2000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    await act(async () => {
      await sleep(15);
      await setup.renderOnce();
    });
    const frame = setup.captureCharFrame();
    if (predicate(frame)) return frame;
  }
  throw new Error(`Timed out waiting for frame condition\n${setup.captureCharFrame()}`);
}

async function waitForRuntime(dir: string, timeoutMs = 2500): Promise<RuntimeInfo> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const runtime = await readRuntimeFile(dir);
    if (runtime) return runtime;
    await sleep(15);
  }
  throw new Error("Timed out waiting for MCP runtime file");
}

async function connectClient(runtime: RuntimeInfo): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${runtime.port}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${runtime.token}` } },
  });
  const client = new Client(
    { name: "tuiboard-app-test", version: "1.0.0" },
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

async function waitForRuntimeGone(dir: string, timeoutMs = 2000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if ((await readRuntimeFile(dir)) === null) return;
    await sleep(20);
  }
  throw new Error("Runtime file was not removed");
}

describe("App MCP integration", () => {
  test("agent edits update the TUI live, show a toast, and land in the visual history with the agent icon", async () => {
    const dir = await tempDir();
    const setup = await testRender(<App dataDir={dir} clipboard={new MemoryClipboard()} />, {
      ...renderOptions,
      kittyKeyboard: true,
    });
    try {
      await act(async () => {
        await sleep(60);
      });
      await setup.renderOnce();
      await waitForFrame(setup, (frame) => frame.includes("Todo"));

      const runtime = await waitForRuntime(dir);
      const client = await connectClient(runtime);

      let createdId = "";
      await act(async () => {
        const result = await client.callTool({
          name: "create_task",
          arguments: { columnId: "todo", title: "Agent task", markdown: "# Heading\n\n- [ ] one", priority: "high" },
        });
        createdId = JSON.parse(textOf(result)).id;
      });
      expect(createdId).not.toBe("");

      // Live update + toast
      const afterCreate = await waitForFrame(
        setup,
        (frame) => frame.includes("Agent task") && frame.includes('Agent: created task "Agent task"'),
      );
      expect(afterCreate).toContain("Agent task");

      // History sidebar lists the agent edit with the star icon before its title.
      await key(setup, (input) => input.pressKey("h", { ctrl: true }));
      const historyFrame = await waitForFrame(
        setup,
        (frame) => frame.includes("History") && frame.includes("✦ Agent: created task"),
      );
      expect(historyFrame).toContain("Initial state");
      expect(historyFrame).toContain("✦ Agent: created task");

      // Escape/close history, then undo reverts the agent edit through the same history stack.
      await key(setup, (input) => input.pressKey("h", { ctrl: true }));
      await key(setup, (input) => input.pressKey("z", { super: true }), 60);
      await act(async () => {
        await sleep(350);
      });
      const undone = await loadStore(dir);
      expect(undone.boards[0]!.columns[0]!.tasks).toHaveLength(0);

      // Redo brings the agent edit back.
      await key(setup, (input) => input.pressKey("z", { super: true, shift: true }), 60);
      await waitForFrame(setup, (frame) => frame.includes("Agent task"));

      // Session resource reflects opening the task and the active block.
      await key(setup, (input) => input.pressEnter(), 80);
      const session = await client.readResource({ uri: "tuiboard://session/current" });
      const sessionJson = JSON.parse((session.contents[0] as { text: string }).text);
      expect(sessionJson.view).toBe("task");
      expect(sessionJson.openTaskId).toBe(createdId);
      expect(sessionJson.openTaskTitle).toBe("Agent task");
      expect(sessionJson.activeBlockType).toBe("heading");
      await key(setup, (input) => input.pressEscape(), 80);
      const boardSession = await client.readResource({ uri: "tuiboard://session/current" });
      expect(JSON.parse((boardSession.contents[0] as { text: string }).text).view).toBe("board");
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(30);
      });
    }
    await waitForRuntimeGone(dir);
  });

  test("live resource notifications fire for agent edits and for UI session changes", async () => {
    const dir = await tempDir();
    const setup = await testRender(<App dataDir={dir} clipboard={new MemoryClipboard()} />, {
      ...renderOptions,
      kittyKeyboard: true,
    });
    const updated: string[] = [];
    try {
      await act(async () => {
        await sleep(60);
      });
      await setup.renderOnce();
      await waitForFrame(setup, (frame) => frame.includes("Todo"));
      const runtime = await waitForRuntime(dir);
      const client = await connectClient(runtime);
      client.setNotificationHandler("notifications/resources/updated", (notification) => {
        updated.push(notification.params.uri);
      });
      const subscription = await client.listen({
        resourceSubscriptions: ["tuiboard://boards", "tuiboard://session/current"],
      });
      try {
        await act(async () => {
          await client.callTool({ name: "create_task", arguments: { columnId: "todo", title: "Live sync" } });
        });
        const deadline = Date.now() + 2000;
        while (!updated.includes("tuiboard://boards") && Date.now() < deadline) {
          await act(async () => {
            await sleep(20);
          });
        }
        expect(updated).toContain("tuiboard://boards");

        // Opening the task changes UI session state only; the session resource notifies.
        await key(setup, (input) => input.pressEnter(), 80);
        const sessionDeadline = Date.now() + 2000;
        while (!updated.includes("tuiboard://session/current") && Date.now() < sessionDeadline) {
          await act(async () => {
            await sleep(20);
          });
        }
        expect(updated).toContain("tuiboard://session/current");
      } finally {
        await subscription.close();
      }
    } finally {
      setup.renderer.destroy();
      await act(async () => {
        await sleep(30);
      });
    }
  });

  test("runtime discovery file is removed when the app unmounts and the HTTP endpoint stops", async () => {
    const dir = await tempDir();
    const setup = await testRender(<App dataDir={dir} clipboard={new MemoryClipboard()} />, renderOptions);
    await act(async () => {
      await sleep(60);
    });
    await setup.renderOnce();
    const runtime = await waitForRuntime(dir);
    const url = `http://127.0.0.1:${runtime.port}/mcp`;
    setup.renderer.destroy();
    await act(async () => {
      await sleep(50);
    });
    await waitForRuntimeGone(dir);
    await expect(fetch(url, { method: "POST", body: "{}" })).rejects.toThrow();
  });
});
