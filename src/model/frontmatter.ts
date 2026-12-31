import { parseMarkdown, serializeMarkdown } from "./blocks.ts";
import { isPriority, newId, slugify } from "./types.ts";
import type { Task } from "./types.ts";

export function taskFileName(task: Pick<Task, "id" | "title">): string {
  return `${task.id}-${slugify(task.title)}.md`;
}

function parseStringValue(raw: string): string {
  const value = raw.trim();
  if (value === "" || value === "null" || value === "~") return "";
  if (value.startsWith('"') && value.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed === "string") return parsed;
    } catch {
      // fall through to raw
    }
  }
  if (value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replaceAll("''", "'");
  }
  return value;
}

export interface DecodedTaskFile {
  task: Task;
  order: number | null;
}

/**
 * Encode one task as markdown with YAML-ish frontmatter. The body is plain
 * markdown (with `::: columns` container fences for Notion-style columns and
 * `![alt](path)` for images).
 */
export function encodeTaskFile(task: Task, order: number): string {
  const lines = [
    "---",
    `id: ${JSON.stringify(task.id)}`,
    `title: ${JSON.stringify(task.title)}`,
    `priority: ${task.priority}`,
    `order: ${order}`,
    "---",
    "",
  ];
  const body = serializeMarkdown(task.blocks).trimEnd();
  return lines.join("\n") + body + (body.length > 0 ? "\n" : "");
}

/**
 * Decode a task markdown file. Files without frontmatter are still accepted:
 * the whole file becomes the description body. Unknown/legacy frontmatter keys
 * (for example the old `due` and `tags` fields) are ignored.
 */
export function decodeTaskFile(source: string): DecodedTaskFile {
  const text = source.replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  const meta = new Map<string, string>();
  let bodyStart = 0;

  if ((lines[0] ?? "").trim() === "---") {
    let end = -1;
    for (let i = 1; i < lines.length; i++) {
      if ((lines[i] ?? "").trim() === "---") {
        end = i;
        break;
      }
    }
    if (end !== -1) {
      for (let i = 1; i < end; i++) {
        const line = lines[i] ?? "";
        const colon = line.indexOf(":");
        if (colon === -1) continue;
        const key = line.slice(0, colon).trim().toLowerCase();
        const value = line.slice(colon + 1).trim();
        meta.set(key, value);
      }
      bodyStart = end + 1;
    }
  }

  const body = lines.slice(bodyStart).join("\n").trim();
  const priorityRaw = parseStringValue(meta.get("priority") ?? "medium").toLowerCase();
  const orderRaw = Number.parseFloat(meta.get("order") ?? "");
  const idRaw = parseStringValue(meta.get("id") ?? "");

  const task: Task = {
    id: idRaw || newId("t"),
    title: parseStringValue(meta.get("title") ?? ""),
    priority: isPriority(priorityRaw) ? priorityRaw : "medium",
    blocks: parseMarkdown(body),
  };

  return { task, order: Number.isFinite(orderRaw) ? orderRaw : null };
}
