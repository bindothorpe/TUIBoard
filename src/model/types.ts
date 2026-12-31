export const PRIORITIES = [
  { id: "low", label: "Low", color: "#9ece6a" },
  { id: "medium", label: "Medium", color: "#7aa2f7" },
  { id: "high", label: "High", color: "#e0af68" },
  { id: "urgent", label: "Urgent", color: "#f7768e" },
] as const;

export type Priority = (typeof PRIORITIES)[number]["id"];

export const PRIORITY_IDS: Priority[] = PRIORITIES.map((p) => p.id);

export function isPriority(value: unknown): value is Priority {
  return typeof value === "string" && (PRIORITY_IDS as string[]).includes(value);
}

export function priorityMeta(priority: Priority): (typeof PRIORITIES)[number] {
  return PRIORITIES.find((p) => p.id === priority) ?? PRIORITIES[1]!;
}

export function nextPriority(priority: Priority): Priority {
  const index = PRIORITY_IDS.indexOf(priority);
  return PRIORITY_IDS[(index + 1) % PRIORITY_IDS.length] ?? "medium";
}

export function previousPriority(priority: Priority): Priority {
  const index = PRIORITY_IDS.indexOf(priority);
  return PRIORITY_IDS[(index - 1 + PRIORITY_IDS.length) % PRIORITY_IDS.length] ?? "medium";
}

/** Higher number means higher priority. Used to auto-sort cards within columns. */
export function priorityRank(priority: Priority): number {
  const index = PRIORITY_IDS.indexOf(priority);
  return index === -1 ? PRIORITY_IDS.indexOf("medium") : index;
}

export type BlockType =
  | "paragraph"
  | "heading"
  | "bulleted"
  | "numbered"
  | "todo"
  | "quote"
  | "toggle"
  | "callout"
  | "code"
  | "divider"
  | "columns"
  | "image";

export interface ParagraphBlock {
  id: string;
  type: "paragraph";
  text: string;
  children?: Block[];
}

export interface HeadingBlock {
  id: string;
  type: "heading";
  level: 1 | 2 | 3;
  text: string;
  toggleable?: boolean;
  collapsed?: boolean;
  children?: Block[];
}

export interface BulletedBlock {
  id: string;
  type: "bulleted";
  text: string;
  children?: Block[];
}

export interface NumberedBlock {
  id: string;
  type: "numbered";
  text: string;
  children?: Block[];
}

export interface TodoBlock {
  id: string;
  type: "todo";
  checked: boolean;
  text: string;
  children?: Block[];
}

export interface QuoteBlock {
  id: string;
  type: "quote";
  text: string;
  children?: Block[];
}

export interface ToggleBlock {
  id: string;
  type: "toggle";
  text: string;
  collapsed?: boolean;
  children?: Block[];
}

export interface CalloutBlock {
  id: string;
  type: "callout";
  text: string;
  icon?: string;
  children?: Block[];
}

export interface CodeBlock {
  id: string;
  type: "code";
  language?: string;
  text: string;
}

export interface DividerBlock {
  id: string;
  type: "divider";
}

export interface ColumnsBlock {
  id: string;
  type: "columns";
  columns: Block[][];
}

export interface ImageBlock {
  id: string;
  type: "image";
  path: string;
  alt?: string;
}

export type Block =
  | ParagraphBlock
  | HeadingBlock
  | BulletedBlock
  | NumberedBlock
  | TodoBlock
  | QuoteBlock
  | ToggleBlock
  | CalloutBlock
  | CodeBlock
  | DividerBlock
  | ColumnsBlock
  | ImageBlock;

export type TextBlock = Exclude<Block, DividerBlock | ColumnsBlock | ImageBlock>;
export type ContainerBlock = Exclude<Block, CodeBlock | DividerBlock | ColumnsBlock | ImageBlock>;
export type NestableBlock = ContainerBlock;

export function isTextBlock(block: Block): block is TextBlock {
  return block.type !== "divider" && block.type !== "columns" && block.type !== "image";
}

/** Blocks that can own nested children (plain headings stay leaves). */
export function canHostChildren(block: Block): block is ContainerBlock {
  switch (block.type) {
    case "paragraph":
    case "bulleted":
    case "numbered":
    case "todo":
    case "quote":
    case "toggle":
    case "callout":
      return true;
    case "heading":
      return block.toggleable === true;
    default:
      return false;
  }
}

export function isListLikeBlock(block: Block): boolean {
  return block.type === "bulleted" || block.type === "numbered" || block.type === "todo";
}

export function isToggleBlock(block: Block): boolean {
  return block.type === "toggle" || (block.type === "heading" && block.toggleable === true);
}

export interface Task {
  id: string;
  title: string;
  priority: Priority;
  blocks: Block[];
}

export interface Column {
  id: string;
  name: string;
  tasks: Task[];
}

export interface Board {
  id: string;
  name: string;
  columns: Column[];
}

export interface AppData {
  activeBoardId: string;
  boards: Board[];
}

export function newId(prefix = ""): string {
  const uuid = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  const short = uuid.replaceAll("-", "").slice(0, 8);
  return prefix ? `${prefix}_${short}` : short;
}

export function slugify(input: string, fallback = "untitled"): string {
  const slug = input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || fallback;
}
