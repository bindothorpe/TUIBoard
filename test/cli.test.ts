import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cliPath = join(process.cwd(), "src/cli.ts");
const dirs: string[] = [];
const procs: ReturnType<typeof Bun.spawn>[] = [];
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "tuiboard-cli-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const proc of procs.splice(0)) {
    try {
      proc.kill();
    } catch {
      // already exited
    }
  }
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function runCli(args: string[], env: Record<string, string | undefined> = process.env) {
  const proc = Bun.spawn([process.execPath, cliPath, ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env,
  });
  procs.push(proc);
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, exitCode };
}

async function readLineWithTimeout(stream: ReadableStream<Uint8Array>, timeoutMs = 2000): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      const chunk = await Promise.race([
        reader.read(),
        Bun.sleep(Math.max(1, deadline - Date.now())).then(() => ({ done: true, value: undefined })),
      ]);
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      const newline = buffer.indexOf("\n");
      if (newline !== -1) return buffer.slice(0, newline);
    }
  } finally {
    void reader.releaseLock();
  }
  throw new Error(`Timed out waiting for CLI output. Got: ${JSON.stringify(buffer)}`);
}

describe("tuiboard CLI", () => {
  test("prints the package version", async () => {
    const pkg = JSON.parse(await readFile(join(process.cwd(), "package.json"), "utf8"));
    const result = await runCli(["--version"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe(pkg.version);
  });

  test("prints help for --help and no arguments only starts the TUI", async () => {
    const help = await runCli(["--help"]);
    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain("tuiboard mcp-bridge");
    expect(help.stdout).toContain("tuiboard mcp install");
    expect(help.stdout).toContain("tuiboard mcp print");

    const unknown = await runCli(["definitely-not-a-command"]);
    expect(unknown.exitCode).toBe(1);
    expect(unknown.stderr).toContain("Unknown command");
  });

  test("mcp print emits usable stdio config for any MCP host", async () => {
    const result = await runCli(["mcp", "print"]);
    expect(result.exitCode).toBe(0);
    const config = JSON.parse(result.stdout);
    const server = config.mcpServers.tuiboard;
    expect(server).toBeDefined();
    expect(server.type).toBe("stdio");
    expect([server.command, server.args.at(-1)]).toEqual([server.command, "mcp-bridge"]);
    if (server.command === "tuiboard") {
      expect(server.args).toEqual(["mcp-bridge"]);
    } else {
      expect(server.command).toBe("npx");
      expect(server.args).toEqual(["-y", "@bindothorpe/tuiboard", "mcp-bridge"]);
    }
  });

  test("mcp install --print shows the claude mcp add command without running it", async () => {
    const result = await runCli(["mcp", "install", "--scope", "user", "--print"]);
    expect(result.exitCode).toBe(0);
    const line = result.stdout.trim();
    expect(line).toMatch(/^claude mcp add --scope user tuiboard -- /);
    expect(line.endsWith("mcp-bridge")).toBe(true);
  });

  test("mcp install validates scope", async () => {
    const result = await runCli(["mcp", "install", "--scope", "elsewhere"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Invalid scope");
  });

  test("mcp install invokes claude with user scope and replaces existing entry", async () => {
    const dir = await tempDir();
    const logPath = join(dir, "claude.log");
    await writeFile(
      join(dir, "claude"),
      `#!/bin/sh\necho "$@" >> "$CLAUDE_LOG"\nexit 0\n`,
      "utf8",
    );
    await chmod(join(dir, "claude"), 0o755);
    const env = { ...process.env, PATH: dir, CLAUDE_LOG: logPath };
    const result = await runCli(["mcp", "install"], env);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Registered MCP server "tuiboard" (user scope).');
    const lines = (await readFile(logPath, "utf8")).trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe("mcp remove --scope user tuiboard");
    expect(lines[1]).toBe("mcp add --scope user tuiboard -- npx -y @bindothorpe/tuiboard mcp-bridge");
  });

  test("mcp install explains manual setup when claude CLI is missing", async () => {
    const dir = await tempDir();
    const env = { ...process.env, PATH: dir };
    const result = await runCli(["mcp", "install"], env);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Could not find the `claude` CLI");
    expect(result.stderr).toContain("claude mcp add --scope user tuiboard");
  });

  test("mcp-bridge subcommand serves MCP on stdio and reports a clear not-running error", async () => {
    const dir = await tempDir();
    const proc = Bun.spawn([process.execPath, cliPath, "mcp-bridge"], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, TUIBOARD_DIR: dir },
    });
    procs.push(proc);
    proc.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/list",
        params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } },
      }) + "\n",
    );
    await proc.stdin.flush();
    const line = await readLineWithTimeout(proc.stdout);
    const response = JSON.parse(line);
    expect(response.id).toBe(3);
    expect(response.error.code).toBe(-32000);
    expect(response.error.message).toContain("not running");
    proc.stdin.end();
    await sleep(20);
  });
});
