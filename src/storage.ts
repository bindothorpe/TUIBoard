import { mkdir, readFile, readdir, rename, rm, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createDefaultBoard, sortTasksByPriority } from "./model/board-ops.ts";
import { decodeTaskFile, encodeTaskFile, taskFileName } from "./model/frontmatter.ts";
import { slugify } from "./model/types.ts";
import type { AppData, Board, Column, Task } from "./model/types.ts";

export { resolveDataDir } from "./paths.ts";

let tempCounter = 0;

async function atomicWrite(filePath: string, content: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  tempCounter += 1;
  const tmpPath = `${filePath}.${process.pid}.${tempCounter}.tmp`;
  try {
    await writeFile(tmpPath, content, "utf8");
    await rename(tmpPath, filePath);
  } catch (error) {
    await unlink(tmpPath).catch(() => {});
    throw error;
  }
}

function isSafeSegment(segment: string): boolean {
  return /^[a-z0-9][a-z0-9._-]*$/i.test(segment) && !segment.includes("..");
}

interface BoardMeta {
  id: string;
  name: string;
  columns: { id: string; name: string }[];
}

function serializeBoardMeta(board: Board): string {
  const meta: BoardMeta = {
    id: board.id,
    name: board.name,
    columns: board.columns.map((c) => ({ id: c.id, name: c.name })),
  };
  return JSON.stringify(meta, null, 2) + "\n";
}

function parseBoardMeta(raw: string, dirName: string): { name: string; columns: { id: string; name: string }[] } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  const name = typeof obj.name === "string" && obj.name.trim() !== "" ? obj.name : dirName;
  const seen = new Set<string>();
  const columns: { id: string; name: string }[] = [];
  if (Array.isArray(obj.columns)) {
    for (const entry of obj.columns) {
      if (!entry || typeof entry !== "object") continue;
      const col = entry as Record<string, unknown>;
      const colName = typeof col.name === "string" && col.name.trim() !== "" ? col.name : "Column";
      let id = typeof col.id === "string" && isSafeSegment(col.id) ? col.id : slugify(colName, "column");
      if (seen.has(id)) {
        let n = 2;
        while (seen.has(`${id}-${n}`)) n++;
        id = `${id}-${n}`;
      }
      seen.add(id);
      columns.push({ id, name: colName });
    }
  }
  return { name, columns };
}

async function readAllTasksInColumn(columnDir: string): Promise<Task[]> {
  let entries: string[];
  try {
    entries = await readdir(columnDir);
  } catch {
    return [];
  }
  const loaded: { task: Task; order: number | null; file: string }[] = [];
  for (const file of entries) {
    if (!file.endsWith(".md")) continue;
    try {
      const raw = await readFile(join(columnDir, file), "utf8");
      const decoded = decodeTaskFile(raw);
      loaded.push({ ...decoded, file });
    } catch {
      // Skip unreadable task files rather than failing the whole load.
    }
  }
  loaded.sort((a, b) => {
    const ao = a.order ?? Number.POSITIVE_INFINITY;
    const bo = b.order ?? Number.POSITIVE_INFINITY;
    if (ao !== bo) return ao - bo;
    return a.file.localeCompare(b.file);
  });
  return loaded.map((item) => item.task);
}

export async function loadStore(dir: string): Promise<AppData> {
  const boardsRoot = join(dir, "boards");
  let entries: string[];
  try {
    entries = await readdir(boardsRoot);
  } catch {
    const board = createDefaultBoard();
    return { activeBoardId: board.id, boards: [board] };
  }

  const boards: Board[] = [];
  for (const entry of entries.sort()) {
    if (entry.startsWith(".")) continue;
    const boardDir = join(boardsRoot, entry);
    let metaRaw: string;
    try {
      metaRaw = await readFile(join(boardDir, "board.json"), "utf8");
    } catch {
      continue;
    }
    const meta = parseBoardMeta(metaRaw, entry);
    if (!meta) continue;
    const columnsMeta = meta.columns.length > 0 ? meta.columns : [{ id: "todo", name: "Todo" }];
    const columns: Column[] = [];
    for (const colMeta of columnsMeta) {
      const tasks = sortTasksByPriority(await readAllTasksInColumn(join(boardDir, colMeta.id)));
      columns.push({ id: colMeta.id, name: colMeta.name, tasks });
    }
    boards.push({ id: entry, name: meta.name, columns });
  }

  if (boards.length === 0) {
    const board = createDefaultBoard();
    return { activeBoardId: board.id, boards: [board] };
  }
  return { activeBoardId: boards[0]!.id, boards };
}

export async function saveStore(dir: string, data: AppData): Promise<void> {
  const boardsRoot = join(dir, "boards");
  await mkdir(boardsRoot, { recursive: true });

  const wantedBoardIds = new Set<string>();
  for (const board of data.boards) {
    if (!isSafeSegment(board.id)) continue;
    wantedBoardIds.add(board.id);
    const boardDir = join(boardsRoot, board.id);
    await mkdir(boardDir, { recursive: true });
    await atomicWrite(join(boardDir, "board.json"), serializeBoardMeta(board));

    const wantedColumnIds = new Set<string>();
    for (const column of board.columns) {
      if (!isSafeSegment(column.id)) continue;
      wantedColumnIds.add(column.id);
      const columnDir = join(boardDir, column.id);
      await mkdir(columnDir, { recursive: true });

      const wantedFiles = new Set<string>();
      const sortedTasks = sortTasksByPriority(column.tasks);
      for (let index = 0; index < sortedTasks.length; index++) {
        const task = sortedTasks[index]!;
        const fileName = taskFileName(task);
        wantedFiles.add(fileName);
        await atomicWrite(join(columnDir, fileName), encodeTaskFile(task, index));
      }

      const existing = await readdir(columnDir);
      for (const file of existing) {
        if (file.endsWith(".md") && !wantedFiles.has(file)) {
          await unlink(join(columnDir, file)).catch(() => {});
        }
      }
    }

    const boardEntries = await readdir(boardDir, { withFileTypes: true });
    for (const entry of boardEntries) {
      if (!entry.isDirectory()) continue;
      if (!wantedColumnIds.has(entry.name)) {
        await rm(join(boardDir, entry.name), { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  const boardEntries = await readdir(boardsRoot, { withFileTypes: true });
  for (const entry of boardEntries) {
    if (!entry.isDirectory()) continue;
    if (!wantedBoardIds.has(entry.name)) {
      await rm(join(boardsRoot, entry.name), { recursive: true, force: true }).catch(() => {});
    }
  }
}

export interface Store {
  dir: string;
  load(): Promise<AppData>;
  queueSave(data: AppData): Promise<void>;
  flush(data?: AppData): Promise<void>;
}

/**
 * Creates a serialized, coalescing save queue around one data directory.
 * Rapid edits collapse into the latest snapshot; writes never overlap.
 */
export function createStore(dir: string): Store {
  let pending: AppData | null = null;
  let active: Promise<void> | null = null;

  const drain = async (): Promise<void> => {
    while (pending) {
      const snapshot = pending;
      pending = null;
      await saveStore(dir, snapshot);
    }
  };

  const start = (): Promise<void> => {
    if (!active) {
      active = drain().finally(() => {
        active = null;
      });
    }
    return active;
  };

  const queueSave = (data: AppData): Promise<void> => {
    pending = data;
    return start();
  };

  const flush = async (data?: AppData): Promise<void> => {
    if (data) pending = data;
    while (active || pending) {
      if (!active && pending) start();
      if (active) {
        try {
          await active;
        } catch (error) {
          if (!pending && !active) throw error;
        }
      }
    }
  };

  return {
    dir,
    load: () => loadStore(dir),
    queueSave,
    flush,
  };
}
