import { useEffect, useRef, useState } from "react";
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/react";
import {
  addColumn,
  addTask,
  createBoardInData,
  createTask,
  deleteBoardFromData,
  deleteColumn,
  deleteTask,
  findColumn,
  findTaskLocation,
  getActiveBoard,
  isTaskEmpty,
  mapBoard,
  moveColumn,
  moveTask,
  renameColumn,
  reorderTask,
  updateTask,
} from "./model/board-ops.ts";
import { priorityMeta } from "./model/types.ts";
import type { AppData, Block, Board, Column, Task } from "./model/types.ts";
import { createSystemClipboard, type ClipboardBridge } from "./clipboard.ts";
import { createStore, resolveDataDir } from "./storage.ts";
import { startMcpService, type McpService } from "./mcp/http.ts";
import { SESSION_URI } from "./mcp/payloads.ts";
import type { TUIBoardBackend, UiContext } from "./mcp/types.ts";
import { diffAppData } from "./mcp/uris.ts";
import { BoardView } from "./ui/BoardView.tsx";
import { BoardSwitcher } from "./ui/BoardSwitcher.tsx";
import { ColumnsManager } from "./ui/ColumnsManager.tsx";
import { ConfirmDialog, HelpOverlay, Toast } from "./ui/Dialogs.tsx";
import { Header } from "./ui/Header.tsx";
import { HistorySidebar } from "./ui/HistorySidebar.tsx";
import { StatusBar } from "./ui/StatusBar.tsx";
import { TaskModal, type ActiveBlockInfo } from "./ui/TaskModal.tsx";
import { theme } from "./ui/theme.ts";

type OverlayKind = "boards" | "columns" | "help";

const DEFAULT_BOARDS_HINT = "↑↓ select · Enter open · n new · r rename · d delete · Esc close";
const DEFAULT_COLUMNS_HINT = "↑↓ select · Shift+↑↓ reorder · Enter rename · n add · d delete · Esc close";
const DEFAULT_MODAL_HINT = "Enter block · / menu · Ctrl+X del · Esc close";

interface Selection {
  col: number;
  row: number;
}

interface TaskModalState {
  boardId: string;
  columnId: string;
  taskId: string;
}

interface InlineEditState {
  boardId: string;
  columnId: string;
  taskId: string;
}

interface ConfirmState {
  kind: "task";
  boardId: string;
  taskId: string;
  title: string;
}

type ToastTone = "info" | "warn" | "error";

interface ToastState {
  id: number;
  text: string;
  tone: ToastTone;
}

const MAX_HISTORY_ENTRIES = 100;

interface HistoryEntry {
  label: string;
  snapshot: AppData;
}

function labelSnippet(text: string, max = 28): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return "(empty)";
  return normalized.length > max ? `${normalized.slice(0, max - 1)}…` : normalized;
}

function clampSelection(columns: Column[], selection: Selection): Selection {
  if (columns.length === 0) return { col: 0, row: 0 };
  const col = Math.max(0, Math.min(selection.col, columns.length - 1));
  const tasks = columns[col]?.tasks ?? [];
  const row = tasks.length === 0 ? 0 : Math.max(0, Math.min(selection.row, tasks.length - 1));
  return { col, row };
}

export interface AppProps {
  dataDir?: string;
  clipboard?: ClipboardBridge;
}

export function App({ dataDir, clipboard: injectedClipboard }: AppProps = {}) {
  const renderer = useRenderer();
  const { width, height } = useTerminalDimensions();

  const storeRef = useRef<ReturnType<typeof createStore> | null>(null);
  if (!storeRef.current) storeRef.current = createStore(dataDir ?? resolveDataDir());
  const store = storeRef.current;

  const clipboardRef = useRef<ClipboardBridge | null>(null);
  const systemClipboardRef = useRef<ClipboardBridge | null>(null);
  if (!clipboardRef.current) {
    if (injectedClipboard) {
      clipboardRef.current = injectedClipboard;
    } else {
      clipboardRef.current = {
        writeText: async (text) => {
          if (!systemClipboardRef.current) systemClipboardRef.current = createSystemClipboard(renderer);
          return systemClipboardRef.current.writeText(text);
        },
        readText: async () => {
          if (!systemClipboardRef.current) systemClipboardRef.current = createSystemClipboard(renderer);
          return systemClipboardRef.current.readText();
        },
        dispose: async () => {
          if (systemClipboardRef.current) {
            const current = systemClipboardRef.current;
            systemClipboardRef.current = null;
            await current.dispose();
          }
        },
      };
    }
  }
  const clipboard = clipboardRef.current;

  const [data, setData] = useState<AppData | null>(null);
  const dataRef = useRef<AppData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const skipInitialSaveRef = useRef(true);
  const versionRef = useRef(0);
  const savedVersionRef = useRef(0);
  const saveInFlightRef = useRef<Promise<boolean> | null>(null);

  const historyRef = useRef<HistoryEntry[]>([]);
  const historyIndexRef = useRef(0);
  const lastCoalesceRef = useRef<{ key: string; time: number } | null>(null);
  const historyOpenRef = useRef(false);
  const [historyOpenState, setHistoryOpenState] = useState(false);
  const historyFocusedRef = useRef(false);
  const [historyFocusedState, setHistoryFocusedState] = useState(false);
  const historySelectedRef = useRef(0);
  const [historySelectedState, setHistorySelectedState] = useState(0);

  const [selState, setSelState] = useState<Selection>({ col: 0, row: 0 });
  const selRef = useRef<Selection>({ col: 0, row: 0 });

  const [taskModal, setTaskModalState] = useState<TaskModalState | null>(null);
  const taskModalRef = useRef<TaskModalState | null>(null);

  const [inlineEdit, setInlineEditState] = useState<InlineEditState | null>(null);
  const inlineEditRef = useRef<InlineEditState | null>(null);
  const [inlineDraft, setInlineDraftState] = useState("");
  const inlineDraftRef = useRef("");

  const [overlayState, setOverlayState] = useState<OverlayKind | null>(null);
  const overlayRef = useRef<OverlayKind | null>(null);

  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);
  const confirmRef = useRef<ConfirmState | null>(null);

  const [modalHint, setModalHint] = useState(DEFAULT_MODAL_HINT);
  const [boardsHint, setBoardsHint] = useState(DEFAULT_BOARDS_HINT);
  const [columnsHint, setColumnsHint] = useState(DEFAULT_COLUMNS_HINT);

  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastSeqRef = useRef(0);

  const quitArmedAtRef = useRef(0);
  const shuttingDownRef = useRef(false);

  const mcpServiceRef = useRef<McpService | null>(null);
  const backendRef = useRef<TUIBoardBackend | null>(null);
  const prevDataRef = useRef<AppData | null>(null);
  const prevSessionRef = useRef<string | null>(null);
  const activeBlockRef = useRef<ActiveBlockInfo | null>(null);
  const [sessionTick, setSessionTick] = useState(0);

  const clearActiveBlock = () => {
    if (!activeBlockRef.current) return;
    activeBlockRef.current = null;
    setSessionTick((tick) => tick + 1);
  };

  const handleActiveBlockChange = (info: ActiveBlockInfo) => {
    const previous = activeBlockRef.current;
    const previousKey =
      previous === null
        ? ""
        : JSON.stringify({
            field: previous.field,
            path: previous.path,
            blockId: previous.blockId,
            blockType: previous.blockType,
            selectionCount: previous.selectionCount,
          });
    const nextKey = JSON.stringify({
      field: info.field,
      path: info.path,
      blockId: info.blockId,
      blockType: info.blockType,
      selectionCount: info.selectionCount,
    });
    if (previousKey === nextKey) return;
    activeBlockRef.current = info;
    setSessionTick((tick) => tick + 1);
  };

  const setHistoryFocused = (next: boolean) => {
    historyFocusedRef.current = next;
    setHistoryFocusedState(next);
  };

  const setHistoryOpen = (next: boolean) => {
    historyOpenRef.current = next;
    setHistoryOpenState(next);
    if (!next) setHistoryFocused(false);
  };

  const setHistorySelected = (index: number) => {
    const entries = historyRef.current;
    const clamped = entries.length === 0 ? 0 : Math.max(0, Math.min(index, entries.length - 1));
    historySelectedRef.current = clamped;
    setHistorySelectedState(clamped);
  };

  const applyData = (
    updater: (prev: AppData) => AppData,
    options?: { history?: boolean; coalesceKey?: string; label?: string },
  ): boolean => {
    const prev = dataRef.current;
    if (!prev) return false;
    const next = updater(prev);
    if (next === prev) return false;
    const now = Date.now();
    const record = options?.history !== false;
    const coalesceKey = options?.coalesceKey ?? null;
    const entries = historyRef.current;
    if (record) {
      const coalesce =
        coalesceKey !== null &&
        lastCoalesceRef.current?.key === coalesceKey &&
        now - lastCoalesceRef.current.time <= 500 &&
        historyIndexRef.current === entries.length - 1 &&
        historyIndexRef.current > 0;
      if (coalesce) {
        const current = entries[historyIndexRef.current]!;
        entries[historyIndexRef.current] = {
          label: options?.label ?? current.label,
          snapshot: next,
        };
      } else {
        entries.length = historyIndexRef.current + 1;
        entries.push({ label: options?.label ?? "Edited", snapshot: next });
        if (entries.length > MAX_HISTORY_ENTRIES) {
          entries.splice(0, entries.length - MAX_HISTORY_ENTRIES);
        }
        historyIndexRef.current = entries.length - 1;
      }
      lastCoalesceRef.current = coalesceKey !== null ? { key: coalesceKey, time: now } : null;
      setHistorySelected(historyIndexRef.current);
    } else {
      entries.length = historyIndexRef.current + 1;
      const current = entries[historyIndexRef.current];
      if (current) entries[historyIndexRef.current] = { ...current, snapshot: next };
      lastCoalesceRef.current = null;
      if (historySelectedRef.current > historyIndexRef.current) {
        setHistorySelected(historyIndexRef.current);
      }
    }
    dataRef.current = next;
    versionRef.current += 1;
    setData(next);
    return true;
  };

  const setSelection = (col: number, row: number) => {
    const next = { col, row };
    selRef.current = next;
    setSelState(next);
  };

  const setModal = (next: TaskModalState | null) => {
    if (next) setHistoryFocused(false);
    if (next === null) clearActiveBlock();
    taskModalRef.current = next;
    setTaskModalState(next);
  };

  const setInlineEdit = (next: InlineEditState | null) => {
    inlineEditRef.current = next;
    setInlineEditState(next);
  };

  const setInlineDraft = (value: string) => {
    inlineDraftRef.current = value;
    setInlineDraftState(value);
  };

  const clearInlineEdit = () => {
    setInlineEdit(null);
    setInlineDraft("");
  };

  const setOverlay = (next: OverlayKind | null) => {
    if (next) setHistoryFocused(false);
    overlayRef.current = next;
    if (next === "boards") setBoardsHint(DEFAULT_BOARDS_HINT);
    if (next === "columns") setColumnsHint(DEFAULT_COLUMNS_HINT);
    setOverlayState(next);
  };

  const setConfirm = (next: ConfirmState | null) => {
    if (next) setHistoryFocused(false);
    confirmRef.current = next;
    setConfirmState(next);
  };

  const showToast = (text: string, tone: ToastTone = "info", duration = 2200) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastSeqRef.current += 1;
    const id = toastSeqRef.current;
    setToast({ id, text, tone });
    toastTimerRef.current = setTimeout(() => {
      setToast((current) => (current?.id === id ? null : current));
      toastTimerRef.current = null;
    }, duration);
  };

  const currentBoard = (): Board | null => {
    const d = dataRef.current;
    return d ? getActiveBoard(d) : null;
  };

  const getSelection = (board: Board): Selection => clampSelection(board.columns, selRef.current);

  const uiContext = (): UiContext => {
    const snapshot = dataRef.current;
    const board = snapshot ? getActiveBoard(snapshot) : null;
    const selection = board ? clampSelection(board.columns, selRef.current) : { col: 0, row: 0 };
    const selectedColumn = board?.columns[selection.col];
    const selectedTask = selectedColumn?.tasks[selection.row];
    const modal = taskModalRef.current;
    let openTaskId: string | null = null;
    let openTaskTitle: string | null = null;
    if (snapshot && modal) {
      const modalBoard = snapshot.boards.find((candidate) => candidate.id === modal.boardId);
      const location = modalBoard ? findTaskLocation(modalBoard, modal.taskId) : null;
      if (location) {
        openTaskId = modal.taskId;
        openTaskTitle = location.task.title.trim() || "Untitled task";
      }
    }
    const activeBlock = activeBlockRef.current;
    return {
      activeBoardId: board?.id ?? "",
      activeBoardName: board?.name ?? "",
      view: openTaskId !== null ? "task" : "board",
      openTaskId,
      openTaskTitle,
      selectedColumnId: selectedColumn?.id ?? null,
      selectedTaskId: selectedTask?.id ?? null,
      activeBlockId: activeBlock?.blockId ?? null,
      activeBlockType: activeBlock?.blockType ?? null,
      activeBlockIndex:
        activeBlock && activeBlock.path.length > 0 ? activeBlock.path[activeBlock.path.length - 1]! : null,
      activeBlockPath: activeBlock ? [...activeBlock.path] : null,
      blockSelectionCount: activeBlock?.selectionCount ?? 0,
      overlay: overlayRef.current,
      historyOpen: historyOpenRef.current,
    };
  };

  if (!backendRef.current) {
    backendRef.current = {
      snapshot: () => dataRef.current,
      commit: (mutator, options) => {
        const changed = applyData(mutator, { label: options.historyLabel });
        if (changed && options.toast) showToast(options.toast);
        return changed;
      },
      uiContext,
    };
  }

  useEffect(() => {
    let alive = true;
    store
      .load()
      .then((loaded) => {
        if (!alive) return;
        historyRef.current = [{ label: "Initial state", snapshot: loaded }];
        historyIndexRef.current = 0;
        historySelectedRef.current = 0;
        setHistorySelectedState(0);
        dataRef.current = loaded;
        setData(loaded);
      })
      .catch((error: unknown) => {
        if (!alive) return;
        setLoadError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      alive = false;
    };
  }, [store]);

  const startSave = (snapshot: AppData, version: number): Promise<boolean> => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const promise = store.queueSave(snapshot);
    const tracked: Promise<boolean> = promise.then(
      () => {
        savedVersionRef.current = Math.max(savedVersionRef.current, version);
        if (saveInFlightRef.current === tracked) saveInFlightRef.current = null;
        return true;
      },
      (error: unknown) => {
        if (saveInFlightRef.current === tracked) saveInFlightRef.current = null;
        showToast(`Save failed: ${error instanceof Error ? error.message : String(error)}`, "error", 4000);
        return false;
      },
    );
    saveInFlightRef.current = tracked;
    return tracked;
  };

  useEffect(() => {
    if (!data) return;
    if (skipInitialSaveRef.current) {
      skipInitialSaveRef.current = false;
      return;
    }
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    const version = versionRef.current;
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      const snapshot = dataRef.current;
      if (snapshot) void startSave(snapshot, version);
    }, 250);
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [data, store]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, []);

  const dataLoaded = data !== null;

  useEffect(() => {
    if (!dataLoaded) return;
    const backend = backendRef.current;
    if (!backend) return;
    let service: McpService | null = null;
    try {
      service = startMcpService({ dataDir: store.dir, backend });
      mcpServiceRef.current = service;
      void service.ready.catch((error: unknown) => {
        showToast(`MCP server failed: ${error instanceof Error ? error.message : String(error)}`, "error", 4000);
      });
    } catch (error) {
      showToast(`MCP server failed: ${error instanceof Error ? error.message : String(error)}`, "error", 4000);
    }
    return () => {
      if (mcpServiceRef.current === service) mcpServiceRef.current = null;
      if (service) void service.close();
    };
  }, [dataLoaded, store.dir]);

  useEffect(() => {
    if (!data) return;
    const prev = prevDataRef.current;
    prevDataRef.current = data;
    if (!prev || prev === data) return;
    const service = mcpServiceRef.current;
    if (!service) return;
    const changes = diffAppData(prev, data);
    if (changes.uris.length > 0) service.notifier.schedule(changes.uris);
    if (changes.listChanged) service.notifier.scheduleListChanged();
  }, [data]);

  useEffect(() => {
    if (!data) return;
    const context = uiContext();
    const key = JSON.stringify(context);
    const previous = prevSessionRef.current;
    prevSessionRef.current = key;
    if (previous === null || previous === key) return;
    mcpServiceRef.current?.notifier.schedule([SESSION_URI]);
  }, [data, selState, taskModal, overlayState, inlineEdit, historyOpenState, sessionTick]);

  useEffect(() => {
    if (!taskModal || !data) return;
    const board = data.boards.find((b) => b.id === taskModal.boardId);
    if (!board || !findTaskLocation(board, taskModal.taskId)) {
      taskModalRef.current = null;
      setTaskModalState(null);
      clearActiveBlock();
    }
  }, [data, taskModal]);

  useEffect(() => {
    if (!inlineEdit || !data) return;
    const board = data.boards.find((b) => b.id === inlineEdit.boardId);
    if (!board || !findTaskLocation(board, inlineEdit.taskId)) {
      inlineEditRef.current = null;
      setInlineEditState(null);
      inlineDraftRef.current = "";
      setInlineDraftState("");
    }
  }, [data, inlineEdit]);

  const snapshotForShutdown = (data: AppData | null): AppData | undefined => {
    if (!data) return undefined;
    let snapshot = data;
    const inline = inlineEditRef.current;
    if (inline) {
      const inlineBoard = snapshot.boards.find((b) => b.id === inline.boardId);
      if (inlineBoard && findTaskLocation(inlineBoard, inline.taskId)) {
        const draft = inlineDraftRef.current;
        snapshot = mapBoard(snapshot, inline.boardId, (b) =>
          draft.trim() === ""
            ? deleteTask(b, inline.taskId)
            : updateTask(b, inline.taskId, (t) => ({ ...t, title: draft })),
        );
      }
    }
    const modal = taskModalRef.current;
    if (!modal) return snapshot;
    const board = snapshot.boards.find((b) => b.id === modal.boardId);
    const location = board ? findTaskLocation(board, modal.taskId) : null;
    if (!board || !location || !isTaskEmpty(location.task)) return snapshot;
    return mapBoard(snapshot, modal.boardId, (b) => deleteTask(b, modal.taskId));
  };

  const ensureSavedNow = (): Promise<boolean> => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const version = versionRef.current;
    if (savedVersionRef.current >= version && !saveInFlightRef.current) return Promise.resolve(true);
    const snapshot = snapshotForShutdown(dataRef.current);
    if (!snapshot) return Promise.resolve(true);
    return startSave(snapshot, version);
  };

  const shutdown = async () => {
    if (shuttingDownRef.current) return;
    shuttingDownRef.current = true;
    try {
      const finalSnapshot = snapshotForShutdown(dataRef.current);
      if (finalSnapshot) await store.flush(finalSnapshot);
    } catch (error) {
      shuttingDownRef.current = false;
      quitArmedAtRef.current = 0;
      showToast(`Save failed: ${error instanceof Error ? error.message : String(error)}`, "error", 4000);
      return;
    }
    const service = mcpServiceRef.current;
    mcpServiceRef.current = null;
    if (service) {
      try {
        await service.close();
      } catch {
        // MCP teardown must not block quit
      }
    }
    try {
      await clipboard.dispose();
    } catch {
      // clipboard cleanup must not block teardown
    }
    renderer.destroy();
  };

  useKeyboard((key) => {
    if (key.eventType === "release" || key.repeated) return;
    if (!(key.ctrl && key.name.toLowerCase() === "c")) return;
    key.preventDefault();
    const now = Date.now();
    const armed = quitArmedAtRef.current > 0 && now - quitArmedAtRef.current <= 2000;
    const unsaved = savedVersionRef.current < versionRef.current || saveInFlightRef.current !== null;
    if (armed) {
      if (unsaved) {
        showToast("Saving… close again shortly", "warn", 2000);
        void ensureSavedNow().then((ok) => {
          quitArmedAtRef.current = ok ? Date.now() : 0;
        });
        return;
      }
      quitArmedAtRef.current = 0;
      void shutdown();
      return;
    }
    quitArmedAtRef.current = now;
    if (unsaved) {
      showToast("Saving… close again once saved", "warn", 2200);
      void ensureSavedNow().then((ok) => {
        quitArmedAtRef.current = ok ? Date.now() : 0;
      });
    } else {
      showToast("Press Ctrl+C again to quit", "warn", 2000);
    }
  });

  const restoreHistory = (snapshot: AppData) => {
    dataRef.current = snapshot;
    versionRef.current += 1;
    lastCoalesceRef.current = null;
    setConfirm(null);
    const board = getActiveBoard(snapshot);
    let sel = clampSelection(board.columns, selRef.current);
    const modal = taskModalRef.current;
    if (modal) {
      const modalBoard = snapshot.boards.find((b) => b.id === modal.boardId);
      const location = modalBoard ? findTaskLocation(modalBoard, modal.taskId) : null;
      if (!location) {
        taskModalRef.current = null;
        setTaskModalState(null);
        clearActiveBlock();
      } else if (snapshot.activeBoardId === modal.boardId) {
        sel = clampSelection(board.columns, { col: location.columnIndex, row: location.taskIndex });
      }
    }
    selRef.current = sel;
    setSelState(sel);
    setData(snapshot);
  };

  const jumpToHistory = (index: number) => {
    const entries = historyRef.current;
    const entry = entries[index];
    if (!entry) return;
    historyIndexRef.current = index;
    lastCoalesceRef.current = null;
    setHistorySelected(index);
    restoreHistory(entry.snapshot);
  };

  const undo = () => {
    if (historyIndexRef.current <= 0) return;
    jumpToHistory(historyIndexRef.current - 1);
  };

  const redo = () => {
    if (historyIndexRef.current >= historyRef.current.length - 1) return;
    jumpToHistory(historyIndexRef.current + 1);
  };

  const moveHistorySelection = (delta: -1 | 1) => {
    if (historyRef.current.length === 0) return;
    setHistorySelected(historySelectedRef.current + delta);
  };

  const handleHistoryPick = (index: number) => {
    if (confirmRef.current) return;
    const blocked =
      taskModalRef.current !== null ||
      overlayRef.current !== null ||
      inlineEditRef.current !== null;
    jumpToHistory(index);
    if (!blocked) setHistoryFocused(true);
  };

  const focusHistorySidebar = (): boolean => {
    if (!historyOpenRef.current) return false;
    setHistorySelected(historyIndexRef.current);
    setHistoryFocused(true);
    return true;
  };

  useKeyboard((key) => {
    if (key.eventType === "release" || key.defaultPrevented) return;
    if (!key.super || key.ctrl) return;
    if (key.name.toLowerCase() !== "z") return;
    key.preventDefault();
    if (key.shift) redo();
    else undo();
  });

  useKeyboard((key) => {
    if (key.eventType === "release" || key.repeated) return;
    if (key.defaultPrevented) return;
    if (!key.ctrl || key.super || key.meta || key.option) return;
    if (key.name.toLowerCase() !== "h") return;
    if (confirmRef.current) return;
    key.preventDefault();
    if (historyOpenRef.current) {
      setHistoryOpen(false);
    } else {
      setHistorySelected(historyIndexRef.current);
      setHistoryOpen(true);
    }
  });

  // ---- Board actions -------------------------------------------------------

  const uiBlocked = () =>
    taskModalRef.current !== null ||
    overlayRef.current !== null ||
    confirmRef.current !== null ||
    inlineEditRef.current !== null;

  const openTask = (columnId: string, taskId: string) => {
    if (uiBlocked()) return;
    const board = currentBoard();
    if (!board) return;
    const location = findTaskLocation(board, taskId);
    if (!location) return;
    setSelection(location.columnIndex, location.taskIndex);
    setModal({ boardId: board.id, columnId, taskId });
  };

  const newTask = (columnId: string) => {
    if (uiBlocked()) return;
    const board = currentBoard();
    if (!board) return;
    const entry = findColumn(board, columnId);
    if (!entry) return;
    const task = createTask();
    const nextBoard = addTask(board, columnId, task);
    const location = findTaskLocation(nextBoard, task.id);
    applyData((prev) => mapBoard(prev, board.id, () => nextBoard), {
      label: `Added task to ${entry.column.name}`,
    });
    setSelection(entry.index, location?.taskIndex ?? 0);
    setInlineEdit({ boardId: board.id, columnId, taskId: task.id });
    setInlineDraft("");
  };

  const submitInlineEdit = () => {
    const edit = inlineEditRef.current;
    if (!edit) return;
    const board = dataRef.current?.boards.find((b) => b.id === edit.boardId);
    if (!board || !findTaskLocation(board, edit.taskId)) {
      clearInlineEdit();
      return;
    }
    const draft = inlineDraftRef.current;
    if (draft.trim() === "") {
      const nextBoard = deleteTask(board, edit.taskId);
      clearInlineEdit();
      applyData((prev) => mapBoard(prev, edit.boardId, () => nextBoard), { history: false });
      const clamped = clampSelection(nextBoard.columns, selRef.current);
      setSelection(clamped.col, clamped.row);
      return;
    }
    const nextBoard = updateTask(board, edit.taskId, (t) => ({ ...t, title: draft }));
    clearInlineEdit();
    applyData((prev) => mapBoard(prev, edit.boardId, () => nextBoard), {
      coalesceKey: `title:${edit.taskId}`,
      label: `Edited title: ${labelSnippet(draft)}`,
    });
    const location = findTaskLocation(nextBoard, edit.taskId);
    if (location) setSelection(location.columnIndex, location.taskIndex);
  };

  const cancelInlineEdit = () => {
    const edit = inlineEditRef.current;
    if (!edit) return;
    const board = dataRef.current?.boards.find((b) => b.id === edit.boardId);
    clearInlineEdit();
    if (!board || !findTaskLocation(board, edit.taskId)) return;
    const nextBoard = deleteTask(board, edit.taskId);
    applyData((prev) => mapBoard(prev, edit.boardId, () => nextBoard), { history: false });
    const clamped = clampSelection(nextBoard.columns, selRef.current);
    setSelection(clamped.col, clamped.row);
  };

  const moveTaskTo = (taskId: string, toColumnId: string, toIndex?: number) => {
    if (uiBlocked()) return;
    const board = currentBoard();
    if (!board) return;
    const result = moveTask(board, taskId, toColumnId, toIndex);
    if (!result) return;
    const source = findTaskLocation(board, taskId);
    const destination = findColumn(board, toColumnId);
    const title = source?.task.title.trim() || "Untitled task";
    const sameColumn = source?.column.id === toColumnId;
    const label = sameColumn
      ? `Reordered "${title}"`
      : `Moved "${title}" to ${destination?.column.name ?? "column"}`;
    applyData((prev) => mapBoard(prev, board.id, () => result.board), { label });
    setSelection(result.toColumnIndex, result.toTaskIndex);
  };

  const reorderSelected = (delta: -1 | 1) => {
    const board = currentBoard();
    if (!board) return;
    const selection = getSelection(board);
    const column = board.columns[selection.col];
    const task = column?.tasks[selection.row];
    if (!column || !task) return;
    const target = selection.row + delta;
    if (target < 0 || target >= column.tasks.length) return;
    const nextBoard = reorderTask(board, column.id, selection.row, target);
    const location = findTaskLocation(nextBoard, task.id);
    const title = task.title.trim() || "Untitled task";
    applyData((prev) => mapBoard(prev, board.id, () => nextBoard), {
      label: `Reordered "${title}"`,
    });
    if (location) setSelection(location.columnIndex, location.taskIndex);
  };

  const moveSelectedToColumn = (delta: -1 | 1) => {
    const board = currentBoard();
    if (!board) return;
    const selection = getSelection(board);
    const sourceColumn = board.columns[selection.col];
    const task = sourceColumn?.tasks[selection.row];
    if (!sourceColumn || !task) return;
    const targetIndex = selection.col + delta;
    const targetColumn = board.columns[targetIndex];
    if (!targetColumn) return;
    const insertIndex = Math.max(0, Math.min(selection.row, targetColumn.tasks.length));
    const result = moveTask(board, task.id, targetColumn.id, insertIndex);
    if (!result) return;
    const title = task.title.trim() || "Untitled task";
    applyData((prev) => mapBoard(prev, board.id, () => result.board), {
      label: `Moved "${title}" to ${targetColumn.name}`,
    });
    setSelection(result.toColumnIndex, result.toTaskIndex);
  };

  const requestDeleteSelected = () => {
    const board = currentBoard();
    if (!board) return;
    const selection = getSelection(board);
    const task = board.columns[selection.col]?.tasks[selection.row];
    if (!task) return;
    setConfirm({ kind: "task", boardId: board.id, taskId: task.id, title: task.title.trim() || "Untitled task" });
  };

  const confirmDeleteTask = () => {
    const confirm = confirmRef.current;
    if (!confirm || confirm.kind !== "task") return;
    const board = dataRef.current?.boards.find((b) => b.id === confirm.boardId);
    setConfirm(null);
    if (!board) return;
    const location = findTaskLocation(board, confirm.taskId);
    const nextBoard = deleteTask(board, confirm.taskId);
    const modal = taskModalRef.current;
    if (modal && modal.boardId === confirm.boardId && modal.taskId === confirm.taskId) setModal(null);
    applyData((prev) => mapBoard(prev, confirm.boardId, () => nextBoard), {
      label: `Deleted task "${confirm.title}"`,
    });
    if (location) {
      const selection = getSelection(board);
      if (selection.col === location.columnIndex) {
        const remaining = nextBoard.columns[location.columnIndex]?.tasks.length ?? 0;
        if (remaining === 0) {
          setSelection(location.columnIndex, 0);
        } else {
          const adjusted = selection.row >= location.taskIndex ? selection.row - 1 : selection.row;
          setSelection(location.columnIndex, Math.max(0, Math.min(adjusted, remaining - 1)));
        }
      }
    }
    showToast("Task deleted");
  };

  const switchBoard = (boardId: string) => {
    applyData((prev) => ({ ...prev, activeBoardId: boardId }), { history: false });
    setSelection(0, 0);
  };

  const cycleBoard = (delta: -1 | 1) => {
    if (uiBlocked()) return;
    const d = dataRef.current;
    if (!d || d.boards.length === 0) return;
    const index = d.boards.findIndex((b) => b.id === d.activeBoardId);
    const next = d.boards[(index + delta + d.boards.length) % d.boards.length];
    if (!next) return;
    switchBoard(next.id);
  };

  const createBoardCb = (name: string) => {
    applyData((prev) => createBoardInData(prev, name).data, {
      label: `Created board "${name.trim() || "Untitled Board"}"`,
    });
    setSelection(0, 0);
    showToast(`Created board "${name.trim()}"`);
  };

  const renameBoardCb = (boardId: string, name: string) => {
    const previous = dataRef.current?.boards.find((b) => b.id === boardId);
    const nextName = name.trim() || previous?.name || "Untitled Board";
    applyData(
      (prev) => ({
        ...prev,
        boards: prev.boards.map((b) => (b.id === boardId ? { ...b, name: nextName } : b)),
      }),
      { label: `Renamed board to "${nextName}"` },
    );
    showToast("Board renamed");
  };

  const deleteBoardCb = (boardId: string) => {
    const d = dataRef.current;
    if (!d) return;
    const wasActive = d.activeBoardId === boardId;
    const deletedName = d.boards.find((b) => b.id === boardId)?.name ?? "board";
    applyData((prev) => deleteBoardFromData(prev, boardId), {
      label: `Deleted board "${deletedName}"`,
    });
    if (wasActive) setSelection(0, 0);
    showToast("Board deleted");
  };

  const renameColumnCb = (columnId: string, name: string) => {
    const board = currentBoard();
    if (!board) return;
    const previous = board.columns.find((c) => c.id === columnId);
    const nextName = name.trim() || previous?.name || "Column";
    applyData((prev) => mapBoard(prev, board.id, (b) => renameColumn(b, columnId, name)), {
      label: `Renamed column to "${nextName}"`,
    });
    showToast("Column renamed");
  };

  const addColumnCb = (name: string) => {
    const board = currentBoard();
    if (!board) return;
    const result = addColumn(board, name);
    applyData((prev) => mapBoard(prev, board.id, () => result.board), {
      label: `Added column "${result.column.name}"`,
    });
    setSelection(result.board.columns.length - 1, 0);
    showToast(`Added column "${result.column.name}"`);
  };

  const deleteColumnCb = (columnId: string) => {
    const board = currentBoard();
    if (!board) return;
    const selection = getSelection(board);
    const selectedColumnId = board.columns[selection.col]?.id;
    const deletedName = board.columns.find((c) => c.id === columnId)?.name ?? "column";
    const after = deleteColumn(board, columnId);
    if (after === board) return;
    applyData((prev) => mapBoard(prev, board.id, () => after), {
      label: `Deleted column "${deletedName}"`,
    });
    if (selectedColumnId && selectedColumnId !== columnId) {
      const nextIndex = after.columns.findIndex((c) => c.id === selectedColumnId);
      setSelection(nextIndex >= 0 ? nextIndex : 0, selection.row);
    } else {
      const clamped = clampSelection(after.columns, selection);
      setSelection(clamped.col, clamped.row);
    }
    showToast("Column deleted");
  };

  const moveColumnCb = (columnId: string, delta: -1 | 1) => {
    const board = currentBoard();
    if (!board) return;
    const selection = getSelection(board);
    const selectedColumnId = board.columns[selection.col]?.id;
    const movedName = board.columns.find((c) => c.id === columnId)?.name ?? "column";
    const after = moveColumn(board, columnId, delta);
    if (after === board) return;
    applyData((prev) => mapBoard(prev, board.id, () => after), {
      label: `Moved column "${movedName}" ${delta < 0 ? "left" : "right"}`,
    });
    if (selectedColumnId) {
      const nextIndex = after.columns.findIndex((c) => c.id === selectedColumnId);
      if (nextIndex >= 0) setSelection(nextIndex, selection.row);
    }
  };

  const updateModalTask = (patch: Partial<Pick<Task, "title" | "priority">>) => {
    const modal = taskModalRef.current;
    if (!modal) return;
    const data = dataRef.current;
    if (!data) return;
    const board = data.boards.find((b) => b.id === modal.boardId);
    if (!board) return;
    const currentTask = findTaskLocation(board, modal.taskId)?.task;
    if (!currentTask) return;
    const changed =
      (patch.title !== undefined && patch.title !== currentTask.title) ||
      (patch.priority !== undefined && patch.priority !== currentTask.priority);
    if (!changed) return;
    const nextBoard = updateTask(board, modal.taskId, (t) => ({ ...t, ...patch }));
    const coalesceKey = patch.title !== undefined ? `title:${modal.taskId}` : undefined;
    const label =
      patch.title !== undefined
        ? `Edited title: ${labelSnippet(patch.title)}`
        : patch.priority !== undefined
          ? `Changed priority to ${priorityMeta(patch.priority).label}`
          : "Edited task";
    applyData((prev) => mapBoard(prev, modal.boardId, () => nextBoard), { coalesceKey, label });
    if (data.activeBoardId === modal.boardId) {
      const location = findTaskLocation(nextBoard, modal.taskId);
      if (location) setSelection(location.columnIndex, location.taskIndex);
    }
  };

  const updateModalBlocks = (blocks: Block[], coalesceKey?: string, label?: string) => {
    const modal = taskModalRef.current;
    if (!modal) return;
    applyData(
      (prev) => mapBoard(prev, modal.boardId, (b) => updateTask(b, modal.taskId, (t) => ({ ...t, blocks }))),
      { coalesceKey, label: label ?? "Edited description" },
    );
  };

  const closeModal = () => {
    const modal = taskModalRef.current;
    if (!modal) return;
    const data = dataRef.current;
    if (data) {
      const board = data.boards.find((b) => b.id === modal.boardId);
      const location = board ? findTaskLocation(board, modal.taskId) : null;
      if (board && location && isTaskEmpty(location.task)) {
        const nextBoard = deleteTask(board, modal.taskId);
        applyData((prev) => mapBoard(prev, modal.boardId, () => nextBoard), { history: false });
        const clamped = clampSelection(nextBoard.columns, selRef.current);
        setSelection(clamped.col, clamped.row);
        setModal(null);
        return;
      }
    }
    setModal(null);
  };

  // ---- Board keyboard navigation ------------------------------------------

  useKeyboard((key) => {
    if (key.eventType === "release") return;
    if (key.defaultPrevented) return;
    if (historyFocusedRef.current && historyOpenRef.current) {
      if (key.ctrl || key.meta || key.option || key.super) return;
      const name = key.name;
      const isReturn = name === "return" || name === "enter" || name === "linefeed";
      if (name === "up" || name === "down") {
        key.preventDefault();
        moveHistorySelection(name === "up" ? 1 : -1);
        return;
      }
      if (name === "right") {
        key.preventDefault();
        setHistoryFocused(false);
        return;
      }
      if (isReturn) {
        key.preventDefault();
        jumpToHistory(historySelectedRef.current);
        return;
      }
      key.preventDefault();
      return;
    }
    if (key.ctrl || key.meta || key.option || key.super) return;
    if (inlineEditRef.current) {
      const inlineName = key.name;
      if (inlineName === "escape") {
        key.preventDefault();
        cancelInlineEdit();
        return;
      }
      if (inlineName === "return" || inlineName === "enter" || inlineName === "linefeed") {
        key.preventDefault();
        submitInlineEdit();
        return;
      }
      // Let the focused inline input handle typing and editing keys.
      return;
    }
    if (taskModalRef.current || overlayRef.current || confirmRef.current) return;
    const board = currentBoard();
    if (!board) return;
    const selection = getSelection(board);
    const name = key.name;
    const lower = name.toLowerCase();
    const isReturn = name === "return" || name === "enter" || name === "linefeed";
    const isTab = name === "tab" || name === "backtab";
    const shift = key.shift || name === "backtab";

    if (!shift && name === "left" && historyOpenRef.current && selection.col === 0) {
      key.preventDefault();
      focusHistorySidebar();
      return;
    }
    if (shift && (name === "left" || name === "right")) {
      key.preventDefault();
      moveSelectedToColumn(name === "left" ? -1 : 1);
      return;
    }
    if (shift && (name === "up" || name === "down")) {
      key.preventDefault();
      reorderSelected(name === "up" ? -1 : 1);
      return;
    }
    if (!shift && (name === "left" || name === "right")) {
      key.preventDefault();
      const nextCol = Math.max(0, Math.min(selection.col + (name === "left" ? -1 : 1), board.columns.length - 1));
      const target = board.columns[nextCol];
      const nextRow = target && target.tasks.length > 0 ? Math.min(selection.row, target.tasks.length - 1) : 0;
      setSelection(nextCol, nextRow);
      return;
    }
    if (isTab) {
      key.preventDefault();
      const count = board.columns.length;
      if (count === 0) return;
      const nextCol = (selection.col + (shift ? -1 : 1) + count) % count;
      const target = board.columns[nextCol];
      const nextRow = target && target.tasks.length > 0 ? Math.min(selection.row, target.tasks.length - 1) : 0;
      setSelection(nextCol, nextRow);
      return;
    }
    if (name === "up" || name === "down") {
      key.preventDefault();
      const column = board.columns[selection.col];
      if (!column || column.tasks.length === 0) return;
      const nextRow = Math.max(0, Math.min(selection.row + (name === "up" ? -1 : 1), column.tasks.length - 1));
      setSelection(selection.col, nextRow);
      return;
    }
    if (isReturn) {
      key.preventDefault();
      const column = board.columns[selection.col];
      if (!column) return;
      const task = column.tasks[selection.row];
      if (task) openTask(column.id, task.id);
      else newTask(column.id);
      return;
    }
    if (lower === "n") {
      key.preventDefault();
      const column = board.columns[selection.col];
      if (column) newTask(column.id);
      return;
    }
    if (lower === "b") {
      key.preventDefault();
      setOverlay("boards");
      return;
    }
    if (lower === "c") {
      key.preventDefault();
      setOverlay("columns");
      return;
    }
    if (name === "?" || key.sequence === "?" || (name === "/" && key.shift)) {
      key.preventDefault();
      setOverlay("help");
      return;
    }
    if (name === "delete" || name === "backspace") {
      key.preventDefault();
      requestDeleteSelected();
    }
  });

  // ---- Render --------------------------------------------------------------

  if (loadError) {
    return (
      <box width="100%" height="100%" flexDirection="column" alignItems="center" justifyContent="center" backgroundColor={theme.bg}>
        <text fg={theme.red}>Failed to load board data</text>
        <text fg={theme.text}>{loadError}</text>
        <text fg={theme.dim}>Press Ctrl+C twice to quit</text>
      </box>
    );
  }

  if (!data) {
    return (
      <box width="100%" height="100%" flexDirection="column" alignItems="center" justifyContent="center" backgroundColor={theme.bg}>
        <text fg={theme.subtext}>Loading TUIBoard…</text>
      </box>
    );
  }

  const board = getActiveBoard(data);
  const shownSelection = clampSelection(board.columns, selState);

  const modalBoard = taskModal ? data.boards.find((b) => b.id === taskModal.boardId) : undefined;
  const modalLocation = taskModal && modalBoard ? findTaskLocation(modalBoard, taskModal.taskId) : null;
  const taskOpen = Boolean(taskModal && modalBoard && modalLocation);

  const contentHeight = Math.max(6, height - 2);
  const viewHeight = Math.max(4, contentHeight - 3);
  const sidebarVisible = historyOpenState && !confirmState;
  const sidebarWidth = sidebarVisible ? Math.min(34, Math.max(22, Math.floor(width * 0.3))) : 0;
  const mainWidth = Math.max(1, width - sidebarWidth);
  const historyLabels = historyRef.current.map((entry) => entry.label);
  const boardStatusHint = inlineEdit
    ? "Enter save · Esc cancel"
    : historyOpenState
      ? "← history · n new · b boards · c columns · ? help"
      : "n new · b boards · c columns · Enter open · ? help";
  let statusHint = boardStatusHint;
  if (confirmState) {
    statusHint = "← → choose · Enter confirm · Esc cancel";
  } else if (historyFocusedState) {
    statusHint = "↑↓ select · Enter restore · → board · Ctrl+H close";
  } else if (taskOpen) {
    statusHint = modalHint;
  } else if (overlayState === "boards") {
    statusHint = boardsHint;
  } else if (overlayState === "columns") {
    statusHint = columnsHint;
  } else if (overlayState === "help") {
    statusHint = "↑↓ scroll · Esc / ? / Enter close";
  }

  const breadcrumbBoardName = taskOpen && modalBoard ? modalBoard.name : board.name;
  const breadcrumbTaskName =
    taskOpen && modalLocation ? modalLocation.task.title.trim() || "Untitled task" : undefined;

  return (
    <box width="100%" height="100%" flexDirection="column" backgroundColor={theme.bg}>
      <box width="100%" height={contentHeight} flexShrink={0} flexDirection="row" position="relative">
        {sidebarVisible ? (
          <HistorySidebar
            key="history-sidebar"
            entries={historyLabels}
            currentIndex={historyIndexRef.current}
            selectedIndex={historySelectedState}
            focused={historyFocusedState}
            width={sidebarWidth}
            height={contentHeight}
            onPick={handleHistoryPick}
          />
        ) : null}
        <box key="main-pane" flexGrow={1} minWidth={0} height="100%" flexDirection="column" position="relative">
          <Header
            boardName={breadcrumbBoardName}
            taskName={breadcrumbTaskName}
            width={mainWidth}
            onOpenBoards={() => {
              if (!uiBlocked()) setOverlay("boards");
            }}
          />

          <box flexGrow={1} minHeight={0} position="relative">
            {taskOpen && modalBoard && modalLocation ? (
              <TaskModal
                key={modalLocation.task.id}
                task={modalLocation.task}
                width={mainWidth}
                enabled={!confirmState}
                historyFocused={historyFocusedState}
                onHistoryLeft={focusHistorySidebar}
                onUpdate={updateModalTask}
                onBlocksChange={updateModalBlocks}
                onActiveBlockChange={handleActiveBlockChange}
                clipboard={clipboard}
                onClose={closeModal}
                onHintChange={(hint) => setModalHint((prev) => (prev === hint ? prev : hint))}
              />
            ) : (
              <BoardView
                board={board}
                width={mainWidth}
                selectedCol={shownSelection.col}
                selectedRow={shownSelection.row}
                hideSelection={historyFocusedState}
                editingTaskId={inlineEdit?.taskId ?? null}
                editingTitle={inlineDraft}
                onEditingTitleChange={setInlineDraft}
                onSelect={(col, row) => {
                  if (uiBlocked()) return;
                  setSelection(col, row);
                }}
                onOpenTask={(colId, taskId) => openTask(colId, taskId)}
                onMoveTask={(taskId, toColId, toIndex) => moveTaskTo(taskId, toColId, toIndex)}
              />
            )}
          </box>

          {overlayState || confirmState ? (
            <>
              <box
                position="absolute"
                left={0}
                top={0}
                width="100%"
                height={contentHeight}
                zIndex={50}
                backgroundColor="#000000"
                opacity={0.55}
              />
              {overlayState === "boards" ? (
                <BoardSwitcher
                  boards={data.boards}
                  activeBoardId={data.activeBoardId}
                  width={mainWidth}
                  height={contentHeight}
                  enabled={!confirmState}
                  onClose={() => setOverlay(null)}
                  onSwitch={switchBoard}
                  onCreate={createBoardCb}
                  onRename={renameBoardCb}
                  onDelete={deleteBoardCb}
                  onToast={(text, tone) => showToast(text, tone ?? "info")}
                  onHintChange={(hint) => setBoardsHint((prev) => (prev === hint ? prev : hint))}
                />
              ) : null}

              {overlayState === "columns" ? (
                <ColumnsManager
                  board={board}
                  width={mainWidth}
                  height={contentHeight}
                  enabled={!confirmState}
                  onClose={() => setOverlay(null)}
                  onRename={renameColumnCb}
                  onAdd={addColumnCb}
                  onDelete={deleteColumnCb}
                  onMove={moveColumnCb}
                  onToast={(text, tone) => showToast(text, tone ?? "info")}
                  onHintChange={(hint) => setColumnsHint((prev) => (prev === hint ? prev : hint))}
                />
              ) : null}

              {overlayState === "help" ? (
                <HelpOverlay width={mainWidth} height={contentHeight} enabled={!confirmState} onClose={() => setOverlay(null)} />
              ) : null}

              {confirmState ? (
                <ConfirmDialog
                  title="Delete task"
                  message={`Delete task "${confirmState.title}"? This cannot be undone.`}
                  confirmLabel="Delete"
                  width={mainWidth}
                  height={contentHeight}
                  enabled
                  onConfirm={confirmDeleteTask}
                  onCancel={() => setConfirm(null)}
                />
              ) : null}
            </>
          ) : null}
        </box>
      </box>

      <StatusBar hint={statusHint} />
      {toast ? <Toast text={toast.text} tone={toast.tone} width={width} /> : null}
    </box>
  );
}
