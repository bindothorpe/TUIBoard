import { McpServer } from "@modelcontextprotocol/server";
import { registerTUIBoardResources } from "./resources.ts";
import { registerTUIBoardTools } from "./tools.ts";
import type { TUIBoardBackend } from "./types.ts";

export const SILENT_LOGGER = {
  debug(): void {},
  warn(): void {},
};

export const SERVER_INFO = { name: "tuiboard", version: "0.1.0" } as const;

export function buildTUIBoardServer(backend: TUIBoardBackend): McpServer {
  const server = new McpServer(SERVER_INFO, {
    capabilities: {
      tools: {},
      resources: { subscribe: true },
    },
    logger: SILENT_LOGGER,
  });
  registerTUIBoardTools(server, backend);
  registerTUIBoardResources(server, backend);
  return server;
}
