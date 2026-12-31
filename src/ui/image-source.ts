import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface ResolvedImageSource {
  source: string;
  localPath: string | null;
  exists: boolean;
}

/** Turn a user-entered image path or URL into something ImageRenderable can load. */
export function resolveImageSource(rawPath: string): ResolvedImageSource {
  const raw = rawPath.trim().replace(/^['"`]|['"`]$/g, "").replace(/\\( )/g, "$1");
  if (raw === "") return { source: "", localPath: null, exists: false };
  if (/^https?:\/\//i.test(raw) || /^data:image\//i.test(raw)) {
    return { source: raw, localPath: null, exists: true };
  }
  if (/^file:\/\//i.test(raw)) {
    try {
      const path = fileURLToPath(raw);
      return { source: raw, localPath: path, exists: existsSync(path) };
    } catch {
      return { source: raw, localPath: null, exists: false };
    }
  }
  let expanded = raw;
  if (expanded === "~") expanded = homedir();
  else if (expanded.startsWith("~/")) expanded = join(homedir(), expanded.slice(2));
  const absolute = isAbsolute(expanded) ? expanded : resolve(process.cwd(), expanded);
  return { source: absolute, localPath: absolute, exists: existsSync(absolute) };
}
