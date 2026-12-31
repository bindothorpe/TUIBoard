import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Resolves the TUIBoard data directory. Kept dependency-free so the MCP bridge can import it. */
export function resolveDataDir(): string {
  // TUIBOARD_DIR is the current override; OPENTUI_TASKBOARD_DIR is accepted as a legacy alias.
  const override = process.env.TUIBOARD_DIR ?? process.env.OPENTUI_TASKBOARD_DIR;
  if (override && override.trim() !== "") return override;
  const xdg = process.env.XDG_DATA_HOME;
  const base = xdg && xdg.trim() !== "" ? xdg : join(homedir(), ".local", "share");
  const preferred = join(base, "tuiboard");
  const legacy = join(base, "opentui-taskboard");
  // Preserve data from pre-rename installs until a new data dir exists.
  if (!existsSync(preferred) && existsSync(legacy)) return legacy;
  return preferred;
}
