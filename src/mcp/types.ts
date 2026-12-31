import type { AppData } from "../model/types.ts";

export type CommandErrorCode = "not_found" | "invalid" | "invalid_operation" | "not_ready";

export class CommandError extends Error {
  readonly code: CommandErrorCode;

  constructor(code: CommandErrorCode, message: string) {
    super(message);
    this.name = "CommandError";
    this.code = code;
  }
}

export type UiOverlay = "boards" | "columns" | "help" | null;

/** Live UI context exposed through the `tuiboard://session/current` resource. */
export interface UiContext {
  activeBoardId: string;
  activeBoardName: string;
  view: "board" | "task";
  openTaskId: string | null;
  openTaskTitle: string | null;
  selectedColumnId: string | null;
  selectedTaskId: string | null;
  activeBlockId: string | null;
  activeBlockType: string | null;
  activeBlockIndex: number | null;
  activeBlockPath: number[] | null;
  blockSelectionCount: number;
  overlay: UiOverlay;
  historyOpen: boolean;
}

export interface CommitOptions {
  /** Label pushed onto the TUI visual history timeline (including the agent icon prefix). */
  historyLabel: string;
  /** Optional toast shown when the commit changed state. */
  toast?: string;
}

/** Bridge between the MCP layer and the live React app state. */
export interface TUIBoardBackend {
  snapshot(): AppData | null;
  /** Applies a mutation through the same path as human edits (history/undo, autosave, UI). */
  commit(mutator: (prev: AppData) => AppData, options: CommitOptions): boolean;
  uiContext(): UiContext;
  showToast?(text: string, tone?: "info" | "warn" | "error"): void;
}
