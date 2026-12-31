import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  newRuntimeToken,
  readRuntimeFile,
  removeRuntimeFile,
  runtimePath,
  writeRuntimeFile,
  type RuntimeInfo,
} from "../src/mcp/runtime.ts";

const dirs: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "tuiboard-mcp-runtime-"));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true });
});

function runtimeInfo(overrides: Partial<RuntimeInfo> = {}): RuntimeInfo {
  return {
    version: 1,
    pid: process.pid,
    port: 45678,
    token: newRuntimeToken(),
    startedAt: "2027-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("mcp runtime discovery file", () => {
  test("writes, reads, and deletes with 0600 permissions", async () => {
    const dir = await tempDir();
    const info = runtimeInfo();
    await writeRuntimeFile(dir, info);
    const file = runtimePath(dir);
    expect(file).toBe(join(dir, "mcp-runtime.json"));
    const mode = (await stat(file)).mode & 0o777;
    expect(mode).toBe(0o600);
    const raw = JSON.parse(await readFile(file, "utf8"));
    expect(raw).toEqual(info);
    expect(await readRuntimeFile(dir)).toEqual(info);

    await removeRuntimeFile(dir, { pid: info.pid, token: "wrong" });
    expect(await readRuntimeFile(dir)).not.toBeNull();
    await removeRuntimeFile(dir, { pid: info.pid, token: info.token });
    expect(await readRuntimeFile(dir)).toBeNull();
  });

  test("missing, malformed, and invalid files read as null", async () => {
    const dir = await tempDir();
    expect(await readRuntimeFile(dir)).toBeNull();
    await writeFile(runtimePath(dir), "not json", "utf8");
    expect(await readRuntimeFile(dir)).toBeNull();
    await writeFile(runtimePath(dir), JSON.stringify({ version: 2 }), "utf8");
    expect(await readRuntimeFile(dir)).toBeNull();
    await writeFile(runtimePath(dir), JSON.stringify(runtimeInfo({ port: 0 })), "utf8");
    expect(await readRuntimeFile(dir)).toBeNull();
    await writeFile(runtimePath(dir), JSON.stringify(runtimeInfo({ token: "" })), "utf8");
    expect(await readRuntimeFile(dir)).toBeNull();
  });

  test("tokens are long random hex strings", () => {
    const a = newRuntimeToken();
    const b = newRuntimeToken();
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
  });
});
