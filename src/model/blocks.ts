import { canHostChildren, newId } from "./types.ts";
import type {
  Block,
  BulletedBlock,
  CodeBlock,
  ColumnsBlock,
  DividerBlock,
  HeadingBlock,
  ImageBlock,
  NumberedBlock,
  ParagraphBlock,
  QuoteBlock,
  TodoBlock,
  ToggleBlock,
  CalloutBlock,
} from "./types.ts";

export function paragraph(text = "", children?: Block[]): ParagraphBlock {
  return { id: newId("b"), type: "paragraph", text, ...(children && children.length > 0 ? { children } : {}) };
}

export function heading(level: 1 | 2 | 3, text = "", children?: Block[]): HeadingBlock {
  return { id: newId("b"), type: "heading", level, text, ...(children && children.length > 0 ? { children } : {}) };
}

export function toggleHeading(level: 1 | 2 | 3, text = "", children?: Block[], collapsed = false): HeadingBlock {
  return {
    id: newId("b"),
    type: "heading",
    level,
    text,
    toggleable: true,
    ...(collapsed ? { collapsed: true } : {}),
    children: children ?? [],
  };
}

export function bulleted(text = "", children?: Block[]): BulletedBlock {
  return { id: newId("b"), type: "bulleted", text, ...(children && children.length > 0 ? { children } : {}) };
}

export function numbered(text = "", children?: Block[]): NumberedBlock {
  return { id: newId("b"), type: "numbered", text, ...(children && children.length > 0 ? { children } : {}) };
}

export function todo(checked = false, text = "", children?: Block[]): TodoBlock {
  return { id: newId("b"), type: "todo", checked, text, ...(children && children.length > 0 ? { children } : {}) };
}

export function quote(text = "", children?: Block[]): QuoteBlock {
  return { id: newId("b"), type: "quote", text, ...(children && children.length > 0 ? { children } : {}) };
}

export function toggle(text = "", collapsed = false, children?: Block[]): ToggleBlock {
  return {
    id: newId("b"),
    type: "toggle",
    text,
    ...(collapsed ? { collapsed: true } : {}),
    children: children ?? [],
  };
}

export function callout(text = "", icon = "▸", children?: Block[]): CalloutBlock {
  return {
    id: newId("b"),
    type: "callout",
    text,
    ...(icon && icon !== "▸" ? { icon } : {}),
    children: children ?? [],
  };
}

export function code(text = "", language?: string): CodeBlock {
  return { id: newId("b"), type: "code", text, ...(language ? { language } : {}) };
}

export function divider(): DividerBlock {
  return { id: newId("b"), type: "divider" };
}

export function columns(lanes?: Block[][]): ColumnsBlock {
  const cols = lanes && lanes.length > 0 ? lanes : [[paragraph()], [paragraph()]];
  return { id: newId("b"), type: "columns", columns: cols.map((lane) => (lane.length > 0 ? lane : [paragraph()])) };
}

export function image(path = "", alt?: string): ImageBlock {
  return { id: newId("b"), type: "image", path, ...(alt ? { alt } : {}) };
}

const IMAGE_EXTENSIONS_RE = /\.(png|jpe?g|gif|webp|bmp)(?:[?#].*)?$/i;
const IMAGE_MD_RE = /^!\[([^\]]*)\]\((.*)\)\s*$/;
const IMAGE_PATH_PREFIX_RE = /^(https?:\/\/|file:\/\/|data:image\/|\/|~\/|\.\.?\/|[A-Za-z]:[\\/])/i;

function stripWrappingQuotes(value: string): string {
  const trimmed = value.trim();
  for (const quote of ["`", '"', "'"]) {
    if (trimmed.length >= 2 && trimmed.startsWith(quote) && trimmed.endsWith(quote)) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

function unescapePath(value: string): string {
  return value.replace(/\\([\\() ])/g, "$1");
}

function parseImageDestination(raw: string): string {
  let dest = raw.trim();
  if (dest.startsWith("<") && dest.endsWith(">")) dest = dest.slice(1, -1);
  return unescapePath(dest).trim();
}

export function isImagePath(raw: string): boolean {
  const candidate = stripWrappingQuotes(raw);
  if (candidate === "" || !IMAGE_EXTENSIONS_RE.test(candidate)) return false;
  if (IMAGE_PATH_PREFIX_RE.test(candidate)) return true;
  return !/\s/.test(candidate) && /^[\w.@+-]+\.(png|jpe?g|gif|webp|bmp)$/i.test(candidate);
}

function parseImageMarkdownLine(line: string): { path: string; alt: string } | null {
  const match = IMAGE_MD_RE.exec(line.trim());
  if (!match) return null;
  return { alt: match[1] ?? "", path: parseImageDestination(match[2] ?? "") };
}

function parseBareImageLine(line: string): { path: string; alt: string } | null {
  const trimmed = stripWrappingQuotes(line.trim());
  if (!trimmed) return null;
  const unescaped = unescapePath(trimmed);
  if (!isImagePath(unescaped)) return null;
  if (!IMAGE_PATH_PREFIX_RE.test(unescaped) && /\s/.test(trimmed)) return null;
  return { path: unescaped, alt: "" };
}

function parseImageLine(line: string): { path: string; alt: string } | null {
  return parseImageMarkdownLine(line) ?? parseBareImageLine(line);
}

/** Parse a pasted/dropped image path or markdown image line into an image block payload. */
export function detectDroppedImage(raw: string): { path: string; alt: string } | null {
  const text = raw.trim();
  if (text === "" || text.includes("\n")) return null;
  const parsed = parseImageLine(text);
  if (parsed) return parsed;
  const stripped = text.replace(/^['"`]|['"`]$/g, "");
  if (!/\.(png|jpe?g|gif|webp|bmp)(?:[?#].*)?$/i.test(stripped)) return null;
  if (
    /^(https?:\/\/|file:\/\/|data:image\/|\/|~\/|\.\.?\/|[A-Za-z]:[\\/])/i.test(stripped) ||
    !/\s/.test(stripped) ||
    /\\ /.test(stripped)
  ) {
    return { path: stripped.replace(/\\ /g, " "), alt: "" };
  }
  return null;
}

const FENCE_RE = /^```/;
const COLUMNS_OPEN_RE = /^:::\s*columns\s*$/i;
const COLUMNS_CLOSE_RE = /^:::\s*$/;
const TOGGLE_HEADING_OPEN_RE = /^:::\s*toggle-heading(?:\s+([123]))?(?:\s+(collapsed))?\s*$/i;
const TOGGLE_OPEN_RE = /^:::\s*toggle(?:\s+(collapsed))?\s*$/i;
const CALLOUT_OPEN_RE = /^:::\s*callout(?:\s+(.*))?\s*$/i;
const BLOCK_FENCE_OPEN_RE = /^:::\s*(?:columns\s*$|toggle-heading(?:\s|$)|toggle(?:\s|$)|callout(?:\s|$))/i;
const LANE_SEP_RE = /^===\s*$/;
const DIVIDER_RE = /^(-{3,}|\*{3,}|_{3,})$/;
const HEADING_RE = /^(#{1,6})(?:\s+(.*))?$/;
const TODO_RE = /^[-*]\s+\[([ xX])\]\s?(.*)$/;
const BULLET_RE = /^[-*+](?:\s+(.*))?$/;
const NUMBERED_RE = /^\d+[.)](?:\s+(.*))?$/;
const QUOTE_RE = /^>\s?(.*)$/;

function countIndent(line: string): number {
  let count = 0;
  for (const ch of line) {
    if (ch === " ") count += 1;
    else if (ch === "\t") count += 2;
    else break;
  }
  return count;
}

function stripIndent(line: string, amount: number): string {
  let removed = 0;
  let index = 0;
  while (index < line.length && removed < amount) {
    const ch = line[index];
    if (ch === " ") {
      removed += 1;
      index += 1;
    } else if (ch === "\t") {
      removed += 2;
      index += 1;
    } else {
      break;
    }
  }
  return line.slice(index);
}

function indentLines(text: string, spaces: number): string {
  if (spaces <= 0) return text;
  const pad = " ".repeat(spaces);
  return text
    .split("\n")
    .map((line) => (line === "" ? "" : pad + line))
    .join("\n");
}

function isBlockStart(line: string, allowColumns = true): boolean {
  const t = line.trim();
  if (t === "") return true;
  if (allowColumns && COLUMNS_OPEN_RE.test(t)) return true;
  if (BLOCK_FENCE_OPEN_RE.test(t) && !COLUMNS_OPEN_RE.test(t)) return true;
  if (FENCE_RE.test(t)) return true;
  if (DIVIDER_RE.test(t)) return true;
  if (HEADING_RE.test(t)) return true;
  if (TODO_RE.test(t)) return true;
  if (BULLET_RE.test(t)) return true;
  if (NUMBERED_RE.test(t)) return true;
  if (QUOTE_RE.test(t)) return true;
  if (parseImageLine(t)) return true;
  return false;
}

function readContinuationLines(lines: string[], start: number, baseIndent: number): { text: string; next: number } {
  const parts: string[] = [];
  let j = start;
  while (j < lines.length) {
    const raw = lines[j] ?? "";
    if (raw.trim() === "") break;
    if (countIndent(raw) <= baseIndent) break;
    parts.push(raw.trim());
    j++;
  }
  return { text: parts.join("\n"), next: j };
}

function joinContinuations(text: string): string {
  const [first = "", ...rest] = text.split("\n");
  if (rest.length === 0) return first;
  return [first, ...rest.map((line) => `  ${line}`)].join("\n");
}

function findFenceClose(lines: string[], openIndex: number): number {
  let depth = 1;
  let inCode = false;
  for (let j = openIndex + 1; j < lines.length; j++) {
    const t = (lines[j] ?? "").trim();
    if (inCode) {
      if (t === "```") inCode = false;
      continue;
    }
    if (FENCE_RE.test(t)) {
      inCode = true;
      continue;
    }
    if (BLOCK_FENCE_OPEN_RE.test(t)) {
      depth += 1;
      continue;
    }
    if (COLUMNS_CLOSE_RE.test(t)) {
      depth -= 1;
      if (depth === 0) return j;
    }
  }
  return lines.length;
}

function splitTitleBody(bodyLines: string[]): { title: string; rest: string[] } {
  let split = -1;
  for (let k = 0; k < bodyLines.length; k++) {
    if ((bodyLines[k] ?? "").trim() === "") {
      split = k;
      break;
    }
  }
  if (split === -1) return { title: bodyLines.join("\n").trimEnd(), rest: [] };
  return { title: bodyLines.slice(0, split).join("\n").trimEnd(), rest: bodyLines.slice(split + 1) };
}

function splitColumnLanes(bodyLines: string[]): string[][] {
  const lanes: string[][] = [[]];
  let inCode = false;
  let fenceDepth = 0;
  for (const line of bodyLines) {
    const t = line.trim();
    if (inCode) {
      lanes[lanes.length - 1]!.push(line);
      if (t === "```") inCode = false;
      continue;
    }
    if (FENCE_RE.test(t)) {
      inCode = true;
      lanes[lanes.length - 1]!.push(line);
      continue;
    }
    if (BLOCK_FENCE_OPEN_RE.test(t)) {
      fenceDepth += 1;
      lanes[lanes.length - 1]!.push(line);
      continue;
    }
    if (COLUMNS_CLOSE_RE.test(t) && fenceDepth > 0) {
      fenceDepth -= 1;
      lanes[lanes.length - 1]!.push(line);
      continue;
    }
    if (fenceDepth === 0 && LANE_SEP_RE.test(t)) {
      lanes.push([]);
      continue;
    }
    lanes[lanes.length - 1]!.push(line);
  }
  return lanes;
}

function parseBlockLines(lines: string[], baseIndent: number, allowColumns: boolean): Block[] {
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i] ?? "";
    if (raw.trim() === "") {
      i++;
      continue;
    }
    const blockIndent = countIndent(raw);
    if (blockIndent < baseIndent) {
      i++;
      continue;
    }
    const trimmed = raw.trim();
    let block: Block | null = null;
    let next = i + 1;

    if (allowColumns && COLUMNS_OPEN_RE.test(trimmed)) {
      const close = findFenceClose(lines, i);
      const body = lines.slice(i + 1, close).map((line) => stripIndent(line, blockIndent));
      const lanes = splitColumnLanes(body).map((laneLines) => parseBlockLines(laneLines, 0, true));
      block = columns(lanes);
      next = close + 1;
    } else if (TOGGLE_HEADING_OPEN_RE.test(trimmed)) {
      const match = TOGGLE_HEADING_OPEN_RE.exec(trimmed)!;
      const level = Math.min(3, Math.max(1, Number(match[1] ?? "1"))) as 1 | 2 | 3;
      const collapsed = (match[2] ?? "").toLowerCase() === "collapsed";
      const close = findFenceClose(lines, i);
      const body = lines.slice(i + 1, close).map((line) => stripIndent(line, blockIndent));
      const { title, rest } = splitTitleBody(body);
      const children = rest.length > 0 ? parseBlockLines(rest, 0, allowColumns) : [];
      block = toggleHeading(level, title, children, collapsed);
      next = close + 1;
    } else if (TOGGLE_OPEN_RE.test(trimmed)) {
      const match = TOGGLE_OPEN_RE.exec(trimmed)!;
      const collapsed = (match[1] ?? "").toLowerCase() === "collapsed";
      const close = findFenceClose(lines, i);
      const body = lines.slice(i + 1, close).map((line) => stripIndent(line, blockIndent));
      const { title, rest } = splitTitleBody(body);
      const children = rest.length > 0 ? parseBlockLines(rest, 0, allowColumns) : [];
      block = toggle(title, collapsed, children);
      next = close + 1;
    } else if (CALLOUT_OPEN_RE.test(trimmed)) {
      const match = CALLOUT_OPEN_RE.exec(trimmed)!;
      const icon = (match[1] ?? "").trim() || "▸";
      const close = findFenceClose(lines, i);
      const body = lines.slice(i + 1, close).map((line) => stripIndent(line, blockIndent));
      const { title, rest } = splitTitleBody(body);
      const children = rest.length > 0 ? parseBlockLines(rest, 0, allowColumns) : [];
      block = callout(title, icon, children);
      next = close + 1;
    } else if (FENCE_RE.test(trimmed)) {
      const language = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      let j = i + 1;
      while (j < lines.length) {
        const l = lines[j] ?? "";
        if (l.trim() === "```") {
          j++;
          break;
        }
        codeLines.push(stripIndent(l, blockIndent));
        j++;
      }
      block = code(codeLines.join("\n"), language || undefined);
      next = j;
    } else if (DIVIDER_RE.test(trimmed)) {
      block = divider();
    } else {
      const headingMatch = HEADING_RE.exec(trimmed);
      if (headingMatch) {
        const hashes = headingMatch[1] ?? "#";
        const level = Math.min(3, Math.max(1, hashes.length)) as 1 | 2 | 3;
        block = heading(level, (headingMatch[2] ?? "").trim());
      } else {
        const todoMatch = TODO_RE.exec(trimmed);
        const bulletMatch = todoMatch ? null : BULLET_RE.exec(trimmed);
        const numberedMatch = todoMatch || bulletMatch ? null : NUMBERED_RE.exec(trimmed);
        const quoteMatch = todoMatch || bulletMatch || numberedMatch ? null : QUOTE_RE.exec(trimmed);
        const imageLine = todoMatch || bulletMatch || numberedMatch || quoteMatch ? null : parseImageLine(trimmed);
        if (todoMatch) {
          const mark = (todoMatch[1] ?? " ").toLowerCase();
          const cont = readContinuationLines(lines, i + 1, blockIndent);
          const first = todoMatch[2] ?? "";
          block = todo(mark === "x", cont.text === "" ? first : `${first}\n${cont.text}`);
          next = cont.next;
        } else if (bulletMatch) {
          const cont = readContinuationLines(lines, i + 1, blockIndent);
          const first = bulletMatch[1] ?? "";
          block = bulleted(cont.text === "" ? first : `${first}\n${cont.text}`);
          next = cont.next;
        } else if (numberedMatch) {
          const cont = readContinuationLines(lines, i + 1, blockIndent);
          const first = numberedMatch[1] ?? "";
          block = numbered(cont.text === "" ? first : `${first}\n${cont.text}`);
          next = cont.next;
        } else if (quoteMatch) {
          block = quote(quoteMatch[1] ?? "");
        } else if (imageLine) {
          block = image(imageLine.path, imageLine.alt || undefined);
        } else {
          const paraLines: string[] = [trimmed];
          let j = i + 1;
          while (j < lines.length) {
            const l = lines[j] ?? "";
            const t = l.trim();
            if (t === "" || isBlockStart(t, allowColumns)) break;
            if (countIndent(l) < blockIndent) break;
            paraLines.push(t);
            j++;
          }
          block = paragraph(paraLines.join("\n"));
          next = j;
        }
      }
    }

    if (!block) {
      i++;
      continue;
    }

    // Indented child blocks (separated from the parent by a blank line).
    let childStart = next;
    while (childStart < lines.length && (lines[childStart] ?? "").trim() === "") childStart++;
    if (childStart < lines.length && countIndent(lines[childStart]!) > blockIndent) {
      const childIndent = countIndent(lines[childStart]!);
      let childEnd = childStart;
      while (childEnd < lines.length) {
        const l = lines[childEnd] ?? "";
        if (l.trim() !== "" && countIndent(l) <= blockIndent) break;
        childEnd++;
      }
      const children = parseBlockLines(lines.slice(childStart, childEnd), childIndent, allowColumns);
      if (canHostChildren(block)) {
        block = { ...block, children: [...(block.children ?? []), ...children] } as Block;
      } else {
        blocks.push(block);
        blocks.push(...children);
        i = childEnd;
        continue;
      }
      next = childEnd;
    }

    blocks.push(block);
    i = next;
  }

  return blocks;
}

/**
 * Parse markdown into editor blocks. Always returns at least one block so the
 * editor always has something to focus.
 */
export function parseMarkdown(markdown: string, allowColumns = true): Block[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks = parseBlockLines(lines, 0, allowColumns);
  if (blocks.length === 0) blocks.push(paragraph());
  return blocks;
}

function serializeBlockOwn(block: Block): string {
  switch (block.type) {
    case "paragraph":
      return block.text.trimEnd() === "" ? "" : block.text;
    case "heading":
      return block.text
        .split("\n")
        .map((line) => `${"#".repeat(block.level)} ${line}`)
        .join("\n");
    case "bulleted":
      return `- ${joinContinuations(block.text)}`;
    case "numbered":
      return `1. ${joinContinuations(block.text)}`;
    case "todo":
      return `- [${block.checked ? "x" : " "}] ${joinContinuations(block.text)}`;
    case "quote":
      return block.text
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
    case "code":
      return `\`\`\`${block.language ?? ""}\n${block.text}\n\`\`\``;
    case "divider":
      return "---";
    case "columns": {
      const lanes = block.columns.map((lane) => serializeBlocksAt(lane, 0));
      return `::: columns\n${lanes.join("\n\n===\n\n")}\n:::`;
    }
    case "image": {
      const alt = (block.alt ?? "").replace(/\\/g, "\\\\").replace(/\]/g, "\\]");
      const path = block.path.replace(/[<>]/g, "");
      const dest = /[\s()<>]/.test(path) ? `<${path}>` : path;
      return `![${alt}](${dest})`;
    }
    case "toggle":
    case "callout":
      return "";
  }
}

function childrenOf(block: Block): Block[] {
  if (!canHostChildren(block)) return [];
  return block.children ?? [];
}

function serializeFenceBlock(block: Extract<Block, { type: "toggle" | "callout" }> | Extract<Block, { type: "heading" }>, baseIndent: number): string {
  const pad = " ".repeat(baseIndent);
  let opener: string;
  if (block.type === "toggle") opener = `::: toggle${block.collapsed ? " collapsed" : ""}`;
  else if (block.type === "callout") opener = block.icon && block.icon !== "▸" ? `::: callout ${block.icon}` : "::: callout";
  else opener = `::: toggle-heading ${block.level}${block.collapsed ? " collapsed" : ""}`;
  const lines = [`${pad}${opener}`];
  if (block.text === "") lines.push(pad);
  else for (const titleLine of block.text.split("\n")) lines.push(`${pad}${titleLine}`);
  const children = childrenOf(block);
  if (children.length > 0) {
    lines.push("");
    const childMd = serializeBlocksAt(children, baseIndent);
    if (childMd !== "") lines.push(...childMd.split("\n"));
  }
  lines.push(`${pad}:::`);
  return lines.join("\n");
}

function serializeBlockWithChildren(block: Block, baseIndent: number): string {
  if (block.type === "toggle" || block.type === "callout" || (block.type === "heading" && block.toggleable === true)) {
    return serializeFenceBlock(block, baseIndent);
  }
  const own = serializeBlockOwn(block);
  const children = childrenOf(block);
  let text = indentLines(own, baseIndent);
  if (children.length > 0) {
    const childMd = serializeBlocksAt(children, baseIndent + 2);
    if (childMd !== "") text = text === "" ? childMd : `${text}\n\n${childMd}`;
  }
  return text;
}

function serializeBlocksAt(blocks: Block[], baseIndent: number): string {
  let out = "";
  let previousType: Block["type"] | null = null;
  let previousHadChildren = false;
  for (const block of blocks) {
    const part = serializeBlockWithChildren(block, baseIndent);
    if (part.length === 0) continue;
    if (out === "") {
      out = part;
    } else {
      // Consecutive quote blocks are separate lines of one blockquote in markdown.
      const joinWithNewline = block.type === "quote" && previousType === "quote" && !previousHadChildren;
      out += (joinWithNewline ? "\n" : "\n\n") + part;
    }
    previousType = block.type;
    previousHadChildren = childrenOf(block).length > 0;
  }
  return out;
}

export function serializeMarkdown(blocks: Block[]): string {
  return serializeBlocksAt(blocks, 0);
}

export interface ChecklistStats {
  done: number;
  total: number;
}

export function checklistStats(blocks: Block[]): ChecklistStats {
  let done = 0;
  let total = 0;
  const walk = (list: Block[]) => {
    for (const block of list) {
      if (block.type === "todo") {
        total++;
        if (block.checked) done++;
      } else if (block.type === "columns") {
        for (const lane of block.columns) walk(lane);
      }
      const children = childrenOf(block);
      if (children.length > 0) walk(children);
    }
  };
  walk(blocks);
  return { done, total };
}

export function hasDescription(blocks: Block[]): boolean {
  for (const block of blocks) {
    switch (block.type) {
      case "paragraph":
        if (block.text.trim() !== "") return true;
        break;
      case "heading":
      case "bulleted":
      case "numbered":
      case "quote":
      case "toggle":
      case "callout":
        if (block.text.trim() !== "") return true;
        break;
      case "todo":
        if (block.text.trim() !== "" || block.checked) return true;
        break;
      case "code":
        if (block.text.trim() !== "" || block.language) return true;
        break;
      case "divider":
        return true;
      case "columns":
        if (block.columns.some((lane) => hasDescription(lane))) return true;
        break;
      case "image":
        if (block.path.trim() !== "") return true;
        break;
    }
    const children = childrenOf(block);
    if (children.length > 0 && hasDescription(children)) return true;
  }
  return false;
}

export function hasImages(blocks: Block[]): boolean {
  for (const block of blocks) {
    if (block.type === "image" && block.path.trim() !== "") return true;
    if (block.type === "columns" && block.columns.some((lane) => hasImages(lane))) return true;
    const children = childrenOf(block);
    if (children.length > 0 && hasImages(children)) return true;
  }
  return false;
}
