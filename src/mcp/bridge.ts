import { createInterface } from "node:readline";
import { resolveDataDir } from "../paths.ts";
import { readRuntimeFile } from "./runtime.ts";

const NOT_RUNNING_MESSAGE =
  "TUIBoard TUI is not running. Start it with `bun start` in the TUIBoard repo and retry.";

const NAME_HEADER_SOURCE: Record<string, string> = {
  "tools/call": "name",
  "prompts/get": "name",
  "resources/read": "uri",
  "tasks/get": "taskId",
  "tasks/update": "taskId",
  "tasks/cancel": "taskId",
};

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  [key: string]: unknown;
}

function writeJsonLine(value: unknown): void {
  try {
    process.stdout.write(JSON.stringify(value) + "\n");
  } catch {
    // stdout closed; nothing else to do.
  }
}

function errorResponse(id: unknown, code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function buildHeaders(message: JsonRpcMessage, token: string): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    authorization: `Bearer ${token}`,
  };
  if (typeof message.method === "string" && message.method !== "") {
    headers["mcp-method"] = message.method;
    const params = message.params;
    const meta = params && typeof params === "object" ? (params._meta as Record<string, unknown> | undefined) : undefined;
    const protocolVersion = meta?.["io.modelcontextprotocol/protocolVersion"];
    if (typeof protocolVersion === "string") headers["mcp-protocol-version"] = protocolVersion;
    const sourceField = NAME_HEADER_SOURCE[message.method];
    if (sourceField && params && typeof params[sourceField] === "string") {
      headers["mcp-name"] = params[sourceField] as string;
    }
  }
  return headers;
}

async function streamSse(response: Response, controller: AbortController, active: Set<AbortController>): Promise<void> {
  const reader = response.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, "\n");
      let separator = buffer.indexOf("\n\n");
      while (separator !== -1) {
        const block = buffer.slice(0, separator);
        buffer = buffer.slice(separator + 2);
        const dataLines: string[] = [];
        for (const line of block.split("\n")) {
          if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).replace(/^ /, ""));
          }
        }
        if (dataLines.length > 0) {
          const data = dataLines.join("\n");
          try {
            writeJsonLine(JSON.parse(data));
          } catch {
            process.stderr.write(`tuiboard-mcp-bridge: invalid SSE payload\n`);
          }
        }
        separator = buffer.indexOf("\n\n");
      }
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      process.stderr.write(
        `tuiboard-mcp-bridge: stream error: ${error instanceof Error ? error.message : String(error)}\n`,
      );
    }
  } finally {
    active.delete(controller);
    void reader.releaseLock();
  }
}

async function forwardMessage(
  message: JsonRpcMessage,
  dataDir: string,
  active: Set<AbortController>,
): Promise<void> {
  const hasId = Object.hasOwn(message, "id") && message.id !== undefined;
  const id = message.id;
  let lastFailure: string = NOT_RUNNING_MESSAGE;

  for (let attempt = 0; attempt < 2; attempt++) {
    const runtime = await readRuntimeFile(dataDir);
    if (!runtime) {
      lastFailure = NOT_RUNNING_MESSAGE;
      break;
    }
    const controller = new AbortController();
    active.add(controller);
    let response: Response;
    try {
      response = await fetch(`http://127.0.0.1:${runtime.port}/mcp`, {
        method: "POST",
        headers: buildHeaders(message, runtime.token),
        body: JSON.stringify(message),
        signal: controller.signal,
      });
    } catch {
      active.delete(controller);
      lastFailure = NOT_RUNNING_MESSAGE;
      if (attempt === 0) {
        await Bun.sleep(25);
        continue;
      }
      break;
    }

    if ((response.status === 401 || response.status === 403) && attempt === 0) {
      active.delete(controller);
      void response.body?.cancel().catch(() => {});
      await Bun.sleep(25);
      continue;
    }

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      active.delete(controller);
      if (text.trim() !== "") {
        try {
          const parsed = JSON.parse(text) as Record<string, unknown>;
          if (parsed && typeof parsed === "object" && ("jsonrpc" in parsed || "error" in parsed)) {
            writeJsonLine(parsed);
            return;
          }
        } catch {
          // fall through to synthesized error
        }
      }
      if (hasId) {
        writeJsonLine(errorResponse(id, -32000, `TUIBoard MCP server returned HTTP ${response.status}`));
      } else {
        process.stderr.write(`tuiboard-mcp-bridge: HTTP ${response.status}\n`);
      }
      return;
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("text/event-stream")) {
      await streamSse(response, controller, active);
      return;
    }

    const text = await response.text().catch(() => "");
    active.delete(controller);
    if (text.trim() === "") return;
    try {
      writeJsonLine(JSON.parse(text));
    } catch {
      process.stderr.write(`tuiboard-mcp-bridge: non-JSON response from tuiboard\n`);
      if (hasId) writeJsonLine(errorResponse(id, -32000, "TUIBoard returned an invalid response"));
    }
    return;
  }

  if (hasId) {
    writeJsonLine(errorResponse(id, -32000, lastFailure));
  }
  // Notifications cannot receive an error response; drop them.
}

export function startBridge(dataDir = resolveDataDir()): void {
  const active = new Set<AbortController>();
  const pending = new Set<Promise<void>>();
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });

  input.on("line", (rawLine) => {
    const line = rawLine.trim();
    if (line === "") return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      writeJsonLine(errorResponse(null, -32700, "Parse error"));
      return;
    }
    if (Array.isArray(parsed)) {
      writeJsonLine(errorResponse(null, -32600, "JSON-RPC batches are not supported"));
      return;
    }
    if (!parsed || typeof parsed !== "object") {
      writeJsonLine(errorResponse(null, -32600, "Invalid Request"));
      return;
    }
    let task: Promise<void>;
    task = forwardMessage(parsed as JsonRpcMessage, dataDir, active)
      .catch(() => {})
      .finally(() => {
        pending.delete(task);
      });
    pending.add(task);
  });

  input.on("close", () => {
    for (const controller of active) controller.abort();
    active.clear();
    // Let in-flight synthetic errors / aborted streams settle briefly before exiting.
    void Promise.race([Promise.allSettled([...pending]), Bun.sleep(150)]).then(() => {
      setTimeout(() => process.exit(0), 5);
    });
  });
}

if (import.meta.main) {
  startBridge();
}

export { NOT_RUNNING_MESSAGE };
