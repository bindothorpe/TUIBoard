import { ResourceNotFoundError, ResourceTemplate, type McpServer } from "@modelcontextprotocol/server";
import {
  BOARDS_URI,
  SESSION_URI,
  boardPayload,
  boardUri,
  boardsPayload,
  iterateTasks,
  sessionPayload,
  taskPayload,
  taskUri,
} from "./payloads.ts";
import { CommandError, type TUIBoardBackend } from "./types.ts";

const JSON_MIME = "application/json";

function jsonContents(uri: string, value: unknown) {
  return {
    contents: [
      {
        uri,
        mimeType: JSON_MIME,
        text: JSON.stringify(value, null, 2),
      },
    ],
  };
}

function requireData(backend: TUIBoardBackend) {
  const data = backend.snapshot();
  if (!data) throw new Error("TUIBoard data is still loading");
  return data;
}

function templateVariable(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

function asResourceNotFound(uri: string, error: unknown): unknown {
  if (error instanceof CommandError && error.code === "not_found") {
    return new ResourceNotFoundError(uri, error.message);
  }
  return error;
}

export function registerTUIBoardResources(server: McpServer, backend: TUIBoardBackend): void {
  server.registerResource(
    "boards",
    BOARDS_URI,
    {
      title: "TUIBoard boards",
      description: "All boards with counts and the active board id.",
      mimeType: JSON_MIME,
    },
    async (uri) => jsonContents(uri.href, boardsPayload(requireData(backend))),
  );

  server.registerResource(
    "session",
    SESSION_URI,
    {
      title: "Current UI session",
      description: "Live TUI context: active board, open task, selection, active block, overlay.",
      mimeType: JSON_MIME,
    },
    async (uri) => jsonContents(uri.href, sessionPayload(backend.uiContext())),
  );

  const boardTemplate = new ResourceTemplate("tuiboard://board/{boardId}", {
    list: async () => {
      const data = backend.snapshot();
      if (!data) return { resources: [] };
      return {
        resources: data.boards.map((board) => ({
          uri: boardUri(board.id),
          name: board.name,
          description: `Board "${board.name}"`,
          mimeType: JSON_MIME,
        })),
      };
    },
  });
  server.registerResource(
    "board",
    boardTemplate,
    {
      title: "TUIBoard board",
      description: "One board with columns and task summaries.",
      mimeType: JSON_MIME,
    },
    async (uri, variables) => {
      const boardId = templateVariable(variables.boardId);
      try {
        return jsonContents(uri.href, boardPayload(requireData(backend), boardId));
      } catch (error) {
        throw asResourceNotFound(uri.href, error);
      }
    },
  );

  const taskTemplate = new ResourceTemplate("tuiboard://task/{taskId}", {
    list: async () => {
      const data = backend.snapshot();
      if (!data) return { resources: [] };
      const resources = [];
      for (const { task } of iterateTasks(data)) {
        resources.push({
          uri: taskUri(task.id),
          name: task.title.trim() || "Untitled task",
          description: `Task "${task.title.trim() || "Untitled task"}"`,
          mimeType: JSON_MIME,
        });
      }
      return { resources };
    },
  });
  server.registerResource(
    "task",
    taskTemplate,
    {
      title: "TUIBoard task",
      description: "One task with markdown description, priority, checklist stats and revision.",
      mimeType: JSON_MIME,
    },
    async (uri, variables) => {
      const taskId = templateVariable(variables.taskId);
      try {
        return jsonContents(uri.href, taskPayload(requireData(backend), taskId));
      } catch (error) {
        throw asResourceNotFound(uri.href, error);
      }
    },
  );
}
