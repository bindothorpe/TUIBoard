import { timingSafeEqual } from "node:crypto";
import {
  createMcpHandler,
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  originValidationResponse,
} from "@modelcontextprotocol/server";
import { ResourceNotifier } from "./notify.ts";
import { newRuntimeToken, removeRuntimeFile, writeRuntimeFile, type RuntimeInfo } from "./runtime.ts";
import { buildTUIBoardServer, SILENT_LOGGER } from "./server.ts";
import type { TUIBoardBackend } from "./types.ts";

export interface McpService {
  port: number;
  token: string;
  notifier: ResourceNotifier;
  /** Resolves once the runtime discovery file is written. */
  ready: Promise<void>;
  close(): Promise<void>;
}

export interface StartMcpServiceOptions {
  dataDir: string;
  backend: TUIBoardBackend;
}

function tokenMatches(authorization: string | null, token: string): boolean {
  if (!authorization) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  if (!match) return false;
  const provided = Buffer.from(match[1]!, "utf8");
  const expected = Buffer.from(token, "utf8");
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

export function startMcpService(options: StartMcpServiceOptions): McpService {
  const token = newRuntimeToken();
  const handler = createMcpHandler(() => buildTUIBoardServer(options.backend), {
    legacy: "reject",
    logger: SILENT_LOGGER,
    // Keep SSE subscriptions/listen streams alive through Bun's socket idle timer.
    keepAliveMs: 5_000,
  });
  const notifier = new ResourceNotifier(() => handler.notify);

  let port = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 30,
    fetch: async (request: Request): Promise<Response> => {
      const url = new URL(request.url);
      if (url.pathname !== "/mcp") {
        return new Response("Not found", { status: 404 });
      }
      const originRejected = originValidationResponse(request, localhostAllowedOrigins());
      if (originRejected) return originRejected;
      const hostRejected = hostHeaderValidationResponse(request, localhostAllowedHostnames());
      if (hostRejected) return hostRejected;
      if (!tokenMatches(request.headers.get("authorization"), token)) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "content-type": "application/json", "www-authenticate": "Bearer" },
        });
      }
      return handler.fetch(request, {
        authInfo: { token, clientId: "tuiboard-local", scopes: [] },
      });
    },
  });
  port = server.port ?? 0;
  if (port === 0) {
    server.stop(true);
    throw new Error("Failed to bind MCP HTTP server on an ephemeral loopback port");
  }

  const runtimeInfo: RuntimeInfo = {
    version: 1,
    pid: process.pid,
    port,
    token,
    startedAt: new Date().toISOString(),
  };
  const ready = writeRuntimeFile(options.dataDir, runtimeInfo);

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    notifier.cancel();
    await ready.catch(() => {});
    try {
      await handler.close();
    } finally {
      server.stop(true);
      await removeRuntimeFile(options.dataDir, { pid: runtimeInfo.pid, token: runtimeInfo.token });
    }
  };

  return { port, token, notifier, ready, close };
}
