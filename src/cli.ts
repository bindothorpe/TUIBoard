#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

interface PackageMeta {
  name: string;
  version: string;
  bin?: Record<string, string>;
}

function readPackageMeta(): PackageMeta {
  try {
    const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
    const parsed = JSON.parse(raw) as Partial<PackageMeta>;
    return {
      name: typeof parsed.name === "string" && parsed.name !== "" ? parsed.name : "@bindothorpe/tuiboard",
      version: typeof parsed.version === "string" && parsed.version !== "" ? parsed.version : "0.0.0",
      bin: parsed.bin,
    };
  } catch {
    return { name: "@bindothorpe/tuiboard", version: "0.0.0" };
  }
}

const PACKAGE = readPackageMeta();
const SERVER_NAME = "tuiboard";

interface BridgeSpec {
  command: string;
  args: string[];
}

function bridgeSpec(): BridgeSpec {
  // Prefer the globally installed `tuiboard` command; fall back to npx for one-off installs.
  // npx temporarily prepends its cache bin to PATH, so ignore ephemeral npx/pnpm paths.
  const onPath = Bun.which("tuiboard");
  const ephemeral =
    onPath !== null &&
    (onPath.includes("/node_modules/.bin/") || onPath.includes("/_npx/") || onPath.includes("/.pnpm/"));
  if (onPath && !ephemeral) return { command: "tuiboard", args: ["mcp-bridge"] };
  return { command: "npx", args: ["-y", PACKAGE.name, "mcp-bridge"] };
}

function mcpConfig(spec: BridgeSpec) {
  return {
    mcpServers: {
      [SERVER_NAME]: {
        type: "stdio",
        command: spec.command,
        args: spec.args,
      },
    },
  };
}

function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return value;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function helpText(): string {
  return `TUIBoard — local Trello-style task board TUI

Usage:
  tuiboard                       Start the TUI
  tuiboard mcp-bridge            Stdio MCP bridge (spawned by MCP hosts)
  tuiboard mcp install           Register with Claude Code for every session (user scope)
  tuiboard mcp print             Print MCP server JSON config for any MCP host
  tuiboard --version, -v         Show version
  tuiboard --help, -h            Show this help

Options for \`mcp install\`:
  -s, --scope <scope>            local | project | user (default: user)
  --print                        Print the equivalent \`claude mcp add\` command instead of running it

Data lives in ~/.local/share/tuiboard (override with TUIBOARD_DIR).
Start \`tuiboard\` before using the MCP tools from an agent session.`;
}

function parseScope(args: string[]): { scope: string; print: boolean; rest: string[] } {
  let scope = "user";
  let print = false;
  const rest: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--scope" || arg === "-s") {
      const next = args[index + 1];
      if (!next) throw new Error("Missing value for --scope");
      scope = next;
      index += 1;
    } else if (arg === "--print") {
      print = true;
    } else {
      rest.push(arg);
    }
  }
  if (!["local", "project", "user"].includes(scope)) {
    throw new Error(`Invalid scope "${scope}" (expected local, project, or user)`);
  }
  return { scope, print, rest };
}

function handleMcp(args: string[]): number {
  const [subcommand, ...rest] = args;
  if (!subcommand || subcommand === "help" || subcommand === "--help" || subcommand === "-h") {
    console.log(helpText());
    return 0;
  }
  if (subcommand === "print") {
    console.log(JSON.stringify(mcpConfig(bridgeSpec()), null, 2));
    return 0;
  }
  if (subcommand === "install") {
    let parsed: ReturnType<typeof parseScope>;
    try {
      parsed = parseScope(rest);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return 1;
    }
    if (parsed.rest.length > 0) {
      console.error(`Unexpected arguments: ${parsed.rest.join(" ")}`);
      return 1;
    }
    const spec = bridgeSpec();
    const claudeArgs = ["mcp", "add", "--scope", parsed.scope, SERVER_NAME, "--", spec.command, ...spec.args];
    const printable = ["claude", ...claudeArgs].map(shellQuote).join(" ");
    if (parsed.print) {
      console.log(printable);
      return 0;
    }
    const claude = Bun.which("claude");
    if (!claude) {
      console.error("Could not find the `claude` CLI on PATH.");
      console.error("Install Claude Code, or register the server manually:");
      console.error(`  ${printable}`);
      console.error("JSON config for other MCP hosts:");
      console.error(JSON.stringify(mcpConfig(spec), null, 2));
      return 1;
    }
    // Make re-running install idempotent by removing any existing entry in this scope first.
    spawnSync(claude, ["mcp", "remove", "--scope", parsed.scope, SERVER_NAME], { stdio: "ignore" });
    const result = spawnSync(claude, claudeArgs, { stdio: "inherit" });
    if (result.error) {
      console.error(`Failed to run claude: ${result.error.message}`);
      return 1;
    }
    if (result.status !== 0) return result.status ?? 1;
    console.log(`Registered MCP server "${SERVER_NAME}" (${parsed.scope} scope).`);
    if (parsed.scope === "user") {
      console.log("Every Claude Code session can now connect; start `tuiboard` before using the tools.");
    } else {
      console.log("Start `tuiboard` before using the MCP tools from an agent session.");
    }
    return 0;
  }
  console.error(`Unknown mcp subcommand: ${subcommand}\n`);
  console.log(helpText());
  return 1;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const [command, ...rest] = args;
  if (!command) {
    await import("./index.tsx");
    return;
  }
  if (command === "--help" || command === "-h" || command === "help") {
    console.log(helpText());
    return;
  }
  if (command === "--version" || command === "-v" || command === "version") {
    console.log(PACKAGE.version);
    return;
  }
  if (command === "mcp-bridge") {
    const { startBridge } = await import("./mcp/bridge.ts");
    startBridge();
    return;
  }
  if (command === "mcp") {
    process.exitCode = handleMcp(rest);
    return;
  }
  console.error(`Unknown command: ${command}\n`);
  console.log(helpText());
  process.exitCode = 1;
}

await main();
