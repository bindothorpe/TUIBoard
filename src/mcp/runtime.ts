import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface RuntimeInfo {
  version: 1;
  pid: number;
  port: number;
  token: string;
  startedAt: string;
}

export function runtimePath(dataDir: string): string {
  return join(dataDir, "mcp-runtime.json");
}

export function newRuntimeToken(): string {
  return randomBytes(32).toString("hex");
}

export async function writeRuntimeFile(dataDir: string, info: RuntimeInfo): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  const filePath = runtimePath(dataDir);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(tmpPath, JSON.stringify(info, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    await chmod(tmpPath, 0o600);
    await rename(tmpPath, filePath);
  } catch (error) {
    await unlink(tmpPath).catch(() => {});
    throw error;
  }
}

export async function readRuntimeFile(dataDir: string): Promise<RuntimeInfo | null> {
  let raw: string;
  try {
    raw = await readFile(runtimePath(dataDir), "utf8");
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed.version !== 1) return null;
    if (typeof parsed.pid !== "number" || !Number.isInteger(parsed.pid) || parsed.pid <= 0) return null;
    if (typeof parsed.port !== "number" || !Number.isInteger(parsed.port) || parsed.port <= 0 || parsed.port > 65535) {
      return null;
    }
    if (typeof parsed.token !== "string" || parsed.token.length === 0) return null;
    if (typeof parsed.startedAt !== "string") return null;
    return {
      version: 1,
      pid: parsed.pid,
      port: parsed.port,
      token: parsed.token,
      startedAt: parsed.startedAt,
    };
  } catch {
    return null;
  }
}

export async function removeRuntimeFile(dataDir: string, expected?: { pid: number; token: string }): Promise<void> {
  if (expected) {
    const current = await readRuntimeFile(dataDir);
    if (!current) return;
    if (current.pid !== expected.pid || current.token !== expected.token) return;
  }
  await unlink(runtimePath(dataDir)).catch(() => {});
}

export function isRuntimePidAlive(info: RuntimeInfo): boolean {
  try {
    process.kill(info.pid, 0);
    return true;
  } catch {
    return false;
  }
}
