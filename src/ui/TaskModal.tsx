import { Fragment, useEffect, useRef, useState } from "react";
import { useKeyboard, usePaste, useRenderer } from "@opentui/react";
import { SyntaxStyle, TextAttributes } from "@opentui/core";
import type { BoxRenderable, InputRenderable, KeyEvent, ScrollBoxRenderable, StyleDefinitionInput, TextareaRenderable } from "@opentui/core";
import { all as allLanguages, createLowlight } from "lowlight";
import type { Element, Root, RootContent } from "hast";
import { bulleted, callout, detectDroppedImage, divider as makeDivider, heading as makeHeading, image, numbered, paragraph, quote, serializeMarkdown, todo, toggle as makeToggle, toggleHeading } from "../model/blocks.ts";
import type { ReactNode } from "react";
import {
  appendChildAtPath,
  childrenOf,
  columnsAreEmpty,
  deleteBlockAtPath,
  fallbackPathAfterDeleteMany,
  findPathById,
  getBlockAtPath,
  indentBlockAtPath,
  insertBlockAfterPath,
  isPathPrefix,
  moveLanePath,
  movePath,
  moveVisibleBlocks,
  outermostPaths,
  outdentBlockAtPath,
  pathMeta,
  replaceBlockAtPath,
  samePath,
  setBlockCollapsedAtPath,
  setBlockTextAtPath,
  setCodeLanguageAtPath,
  setImagePathAtPath,
  sortPathsByVisibleOrder,
  toggleBlockCollapsedAtPath,
  toggleTodoAtPath,
  transformBlockAtPath,
  visibleBlockPaths,
  cloneBlockWithNewIds,
  type BlockPath,
} from "../editor/block-tree.ts";
import {
  convertPathsToCommand,
  filterSlashCommands,
  getActionCommands,
  getSlashCommand,
  getTurnCommands,
  type SlashCommand,
} from "../editor/slash-commands.ts";
import { PRIORITIES, canHostChildren, isListLikeBlock, isTextBlock, nextPriority, previousPriority } from "../model/types.ts";
import type { Block, CalloutBlock, ColumnsBlock, HeadingBlock, ImageBlock, Task, TextBlock, ToggleBlock } from "../model/types.ts";
import type { ClipboardBridge } from "../clipboard.ts";
import { resolveImageSource } from "./image-source.ts";
import { renderInlineMarkdown } from "./inline-markdown.tsx";
import { theme } from "./theme.ts";

export type ModalField = "title" | "priority" | "description";

export interface ActiveBlockInfo {
  field: ModalField;
  path: BlockPath;
  blockId: string | null;
  blockType: Block["type"] | null;
  selectionCount: number;
}

const FIELD_ORDER: ModalField[] = ["title", "priority", "description"];

type EditableTextBlock = Exclude<TextBlock, { type: "code" }>;

interface MenuState {
  mode: "slash" | "turn" | "actions" | "language";
  query: string;
  selected: number;
}

interface BlockSelection {
  anchor: BlockPath;
  focus: BlockPath;
}

export interface TaskModalProps {
  task: Task;
  width: number;
  enabled: boolean;
  historyFocused?: boolean;
  onHistoryLeft?: () => boolean;
  onUpdate: (patch: Partial<Pick<Task, "title" | "priority">>) => void;
  onBlocksChange: (blocks: Block[], coalesceKey?: string, label?: string) => void;
  onActiveBlockChange?: (info: ActiveBlockInfo) => void;
  clipboard: ClipboardBridge;
  onClose: () => void;
  onHintChange: (hint: string) => void;
}

function historyLabelSnippet(text: string, max = 24): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return "(empty)";
  return normalized.length > max ? `${normalized.slice(0, max - 1)}…` : normalized;
}

function blockKindLabel(block: Block | null | undefined): string {
  if (!block) return "block";
  switch (block.type) {
    case "paragraph":
      return "text";
    case "heading":
      return "heading";
    case "bulleted":
    case "numbered":
      return "list item";
    case "todo":
      return "todo";
    case "toggle":
      return "toggle";
    case "callout":
      return "callout";
    case "quote":
      return "quote";
    case "code":
      return "code";
    case "image":
      return "image";
    case "columns":
      return "columns";
    case "divider":
      return "divider";
    default:
      return "block";
  }
}

function isReturnKey(key: KeyEvent): boolean {
  return key.name === "return" || key.name === "enter" || key.name === "linefeed";
}

function isBacktab(key: KeyEvent): boolean {
  return key.name === "tab" || key.name === "backtab";
}

function printableChar(key: KeyEvent): string | null {
  if (key.ctrl || key.meta || key.option || key.super) return null;
  const seq = key.sequence ?? "";
  if (seq.length !== 1) return null;
  const code = seq.charCodeAt(0);
  if (code < 32 || code === 127) return null;
  return seq;
}

function initialPath(blocks: Block[]): BlockPath {
  return visibleBlockPaths(blocks)[0] ?? [0];
}

function pathKeyOf(path: BlockPath): string {
  return path.join("-");
}

/**
 * Move a single-line Input's cursor to the end and clamp its horizontal viewport.
 * OpenTUI's editor view can keep a stale scroll offset from its pre-layout width,
 * which clips the start of long text even when the final width fits it.
 */
function snapInputCursorToEnd(input: InputRenderable | null): void {
  if (!input) return;
  try {
    const length = input.value.length;
    input.setCursor(0, length);
    const viewWidth = Math.max(1, Math.trunc(input.width));
    const viewHeight = Math.max(1, Math.trunc(input.height));
    const offsetX = Math.max(0, length - viewWidth + 1);
    input.editorView.setViewport(offsetX, 0, viewWidth, viewHeight, false);
    input.requestRender();
  } catch {
    // best effort cursor placement
  }
}

function clampTextareaViewport(textarea: TextareaRenderable | null): void {
  if (!textarea) return;
  try {
    const lines = textarea.plainText.split("\n");
    const cursor = textarea.logicalCursor;
    const row = Math.max(0, Math.min(cursor?.row ?? 0, Math.max(0, lines.length - 1)));
    const col = cursor?.col ?? 0;
    const viewWidth = Math.max(1, Math.trunc(textarea.width));
    const viewHeight = Math.max(1, Math.trunc(textarea.height));
    // Wrapped textareas reflow instead of scrolling horizontally; keeping offsetX at 0 avoids clipping the
    // first cell of every line after long logical lines or viewport changes.
    const offsetX = textarea.wrapMode === "none" ? Math.max(0, col - viewWidth + 1) : 0;
    const offsetY = Math.max(0, row - viewHeight + 1);
    textarea.editorView.setViewport(offsetX, offsetY, viewWidth, viewHeight, false);
    textarea.requestRender();
  } catch {
    // best effort viewport placement
  }
}

function snapTextareaCursorToEnd(textarea: TextareaRenderable | null): void {
  if (!textarea) return;
  try {
    textarea.gotoBufferEnd();
  } catch {
    // best effort cursor placement
  }
  clampTextareaViewport(textarea);
}

function textareaCaretOffset(textarea: TextareaRenderable | null, fallback: number): number {
  if (!textarea) return fallback;
  try {
    const offset = textarea.cursorOffset;
    if (typeof offset === "number" && Number.isFinite(offset)) {
      return Math.max(0, Math.min(fallback, offset));
    }
  } catch {
    // ignore
  }
  return fallback;
}

function headingColor(level: 1 | 2 | 3): string {
  if (level === 1) return theme.accent;
  if (level === 2) return theme.sky;
  return theme.subtext;
}

function placeholderFor(block: TextBlock): string {
  switch (block.type) {
    case "paragraph":
      return "Type '/' for commands";
    case "heading":
      return block.toggleable ? `Toggle heading ${block.level}` : `Heading ${block.level}`;
    case "bulleted":
    case "numbered":
      return "List item";
    case "todo":
      return "To-do";
    case "quote":
      return "Quote";
    case "toggle":
      return "Toggle";
    case "callout":
      return "Callout";
    case "code":
      return "Code";
  }
}

function textColorFor(block: EditableTextBlock): string {
  switch (block.type) {
    case "paragraph":
    case "bulleted":
    case "numbered":
    case "toggle":
    case "callout":
      return theme.text;
    case "heading":
      return headingColor(block.level);
    case "todo":
      return block.checked ? theme.dim : theme.text;
    case "quote":
      return theme.subtext;
  }
}

function attributesFor(block: EditableTextBlock): number {
  switch (block.type) {
    case "heading":
      if (block.level === 1) return TextAttributes.BOLD | TextAttributes.UNDERLINE;
      return TextAttributes.BOLD;
    case "quote":
      return TextAttributes.ITALIC;
    case "todo":
      return block.checked ? TextAttributes.STRIKETHROUGH : 0;
    default:
      return 0;
  }
}

type MarkdownTrigger = {
  kind: "heading" | "bulleted" | "numbered" | "todo" | "toggle" | "quote" | "code" | "divider";
  level?: 1 | 2 | 3;
  language?: string;
  text?: string;
};

function detectMarkdownTrigger(value: string): MarkdownTrigger | null {
  if (value === "---") return { kind: "divider" };
  const codeMatch = /^```([A-Za-z0-9_+-]*)[ \t]([\s\S]*)$/.exec(value);
  if (codeMatch) return { kind: "code", language: codeMatch[1] || undefined, text: codeMatch[2] ?? "" };
  const headingMatch = /^(#{1,3}) ([\s\S]*)$/.exec(value);
  if (headingMatch) {
    return { kind: "heading", level: Math.min(3, headingMatch[1]!.length) as 1 | 2 | 3, text: headingMatch[2] ?? "" };
  }
  const bulletMatch = /^[-*+] ([\s\S]*)$/.exec(value);
  if (bulletMatch) return { kind: "bulleted", text: bulletMatch[1] ?? "" };
  const numberedMatch = /^(?:\d+|[a-zA-Z]|[ivxlcdm]+)[.)] ([\s\S]*)$/i.exec(value);
  if (numberedMatch) return { kind: "numbered", text: numberedMatch[1] ?? "" };
  const todoMatch = /^\[\s?\] ([\s\S]*)$/.exec(value);
  if (todoMatch) return { kind: "todo", text: todoMatch[1] ?? "" };
  const toggleMatch = /^> ([\s\S]*)$/.exec(value);
  if (toggleMatch) return { kind: "toggle", text: toggleMatch[1] ?? "" };
  const quoteMatch = /^" ([\s\S]*)$/.exec(value);
  if (quoteMatch) return { kind: "quote", text: quoteMatch[1] ?? "" };
  return null;
}

const EDIT_HIGHLIGHT_REF = 1;

const lowlight = createLowlight(allLanguages);

// Curated, preferred order: highlight.js breaks relevance ties by candidate order.
// Notably excludes noisy low-signal grammars such as ini/arduino/plaintext.
const LANGUAGE_MENU_PREFIX = "language:";
const LANGUAGE_AUTO_ID = `${LANGUAGE_MENU_PREFIX}__auto__`;

const LANGUAGE_DISPLAY_NAMES: Record<string, string> = {
  javascript: "JavaScript",
  typescript: "TypeScript",
  python: "Python",
  java: "Java",
  csharp: "C#",
  cpp: "C++",
  c: "C",
  go: "Go",
  rust: "Rust",
  ruby: "Ruby",
  php: "PHP",
  kotlin: "Kotlin",
  swift: "Swift",
  dart: "Dart",
  scala: "Scala",
  lua: "Lua",
  perl: "Perl",
  r: "R",
  bash: "Bash",
  shell: "Shell",
  sql: "SQL",
  json: "JSON",
  yaml: "YAML",
  xml: "XML / HTML",
  css: "CSS",
  scss: "SCSS",
  less: "Less",
  markdown: "Markdown",
  plaintext: "Plain Text",
  objectivec: "Objective-C",
  vbnet: "VB.NET",
  graphql: "GraphQL",
  makefile: "Makefile",
  diff: "Diff",
  wasm: "WebAssembly",
  powershell: "PowerShell",
  dockerfile: "Dockerfile",
  protobuf: "Protocol Buffers",
};

const LANGUAGE_ALIASES: Record<string, string[]> = {
  bash: ["sh"],
  c: ["h"],
  cpp: ["c++", "cxx", "cc", "hpp"],
  csharp: ["c#", "cs"],
  go: ["golang"],
  javascript: ["js", "jsx", "node"],
  kotlin: ["kt"],
  markdown: ["md"],
  objectivec: ["objc", "objective-c"],
  php: ["php"],
  python: ["py"],
  ruby: ["rb"],
  rust: ["rs"],
  shell: ["zsh", "console"],
  typescript: ["ts", "tsx"],
  xml: ["html", "xhtml", "svg"],
  yaml: ["yml"],
  plaintext: ["text", "txt"],
};

const PREFERRED_LANGUAGE_ORDER = [
  "javascript",
  "typescript",
  "python",
  "java",
  "csharp",
  "cpp",
  "c",
  "go",
  "rust",
  "ruby",
  "php",
  "kotlin",
  "swift",
  "sql",
  "json",
  "yaml",
  "xml",
  "css",
  "bash",
  "shell",
  "markdown",
];

function displayLanguageName(language: string): string {
  const trimmed = language.trim();
  const normalized = trimmed.toLowerCase();
  const direct = LANGUAGE_DISPLAY_NAMES[normalized];
  if (direct) return direct;
  for (const [canonical, aliases] of Object.entries(LANGUAGE_ALIASES)) {
    if (aliases.includes(normalized)) return LANGUAGE_DISPLAY_NAMES[canonical] ?? canonical;
  }
  return trimmed;
}

function buildLanguageMenuCommands(): SlashCommand[] {
  const auto: SlashCommand = {
    id: LANGUAGE_AUTO_ID,
    title: "Auto",
    description: "detect from code",
    icon: "",
    keywords: ["auto", "detect", "none", "clear", "reset"],
    group: "Languages",
    run: (ctx) => ({ blocks: ctx.blocks, path: ctx.path }),
  };
  const ordered = [...lowlight.listLanguages()].sort((a, b) => {
    const ai = PREFERRED_LANGUAGE_ORDER.indexOf(a);
    const bi = PREFERRED_LANGUAGE_ORDER.indexOf(b);
    if (ai !== -1 || bi !== -1) return (ai === -1 ? Number.MAX_SAFE_INTEGER : ai) - (bi === -1 ? Number.MAX_SAFE_INTEGER : bi);
    return a.localeCompare(b);
  });
  return [
    auto,
    ...ordered.map((language): SlashCommand => {
      const aliases = LANGUAGE_ALIASES[language] ?? [];
      return {
        id: `${LANGUAGE_MENU_PREFIX}${language}`,
        title: displayLanguageName(language),
        description: aliases.join(", "),
        icon: "",
        keywords: [language, ...aliases],
        group: "Languages",
        run: (ctx) => ({ blocks: ctx.blocks, path: ctx.path }),
      };
    }),
  ];
}

const LANGUAGE_MENU_COMMANDS = buildLanguageMenuCommands();

const AUTO_DETECT_LANGUAGES = [
  "javascript",
  "typescript",
  "python",
  "java",
  "csharp",
  "cpp",
  "c",
  "go",
  "rust",
  "ruby",
  "php",
  "kotlin",
  "swift",
  "dart",
  "scala",
  "lua",
  "perl",
  "r",
  "bash",
  "shell",
  "sql",
  "json",
  "yaml",
  "xml",
  "html",
  "css",
  "scss",
  "markdown",
  "dockerfile",
  "powershell",
  "elixir",
  "haskell",
  "clojure",
  "erlang",
  "ocaml",
  "fsharp",
  "objectivec",
  "vbnet",
  "graphql",
  "protobuf",
  "diff",
  "makefile",
  "groovy",
  "nginx",
  "vim",
  "latex",
  "toml",
].filter((language) => lowlight.registered(language));

const CODE_SYNTAX_STYLES: Record<string, StyleDefinitionInput> = {
  default: { fg: theme.text },
  keyword: { fg: theme.mauve, bold: true },
  built_in: { fg: theme.yellow },
  type: { fg: theme.yellow },
  literal: { fg: theme.yellow },
  number: { fg: theme.yellow },
  operator: { fg: theme.pink },
  punctuation: { fg: theme.subtext },
  property: { fg: theme.sky },
  params: { fg: theme.text },
  variable: { fg: theme.text },
  "variable.language": { fg: theme.red },
  "variable.constant": { fg: theme.yellow },
  string: { fg: theme.green },
  regexp: { fg: theme.green },
  "char.escape": { fg: theme.pink },
  comment: { fg: theme.dim, italic: true },
  doctag: { fg: theme.dim, italic: true },
  meta: { fg: theme.dim },
  title: { fg: theme.blue },
  "title.function": { fg: theme.blue },
  "title.function.invoke": { fg: theme.blue },
  "title.class": { fg: theme.yellow },
  "title.class.inherited": { fg: theme.yellow },
  section: { fg: theme.blue, bold: true },
  tag: { fg: theme.red },
  name: { fg: theme.red },
  attr: { fg: theme.yellow },
  attribute: { fg: theme.yellow },
  "selector-tag": { fg: theme.red },
  "selector-id": { fg: theme.yellow },
  "selector-class": { fg: theme.yellow },
  "selector-attr": { fg: theme.yellow },
  "selector-pseudo": { fg: theme.pink },
  "template-tag": { fg: theme.red },
  "template-variable": { fg: theme.sky },
  addition: { fg: theme.green },
  deletion: { fg: theme.red },
  emphasis: { fg: theme.text, italic: true },
  strong: { fg: theme.text, bold: true },
  bullet: { fg: theme.pink },
  symbol: { fg: theme.yellow },
  link: { fg: theme.blue, underline: true },
  subst: { fg: theme.text },
  class: { fg: theme.yellow },
  function: { fg: theme.blue },
  code: { fg: theme.green },
  quote: { fg: theme.dim, italic: true },
};

interface CodeRun {
  text: string;
  style?: string;
}

interface CodeHighlight {
  runs: CodeRun[];
  detected: string | undefined;
}

function countNewlinesBefore(text: string, index: number): number {
  let count = 0;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count += 1;
  }
  return count;
}

function resolveCodeStyleName(scope: string): string | undefined {
  let current = scope;
  while (current !== "") {
    if (current in CODE_SYNTAX_STYLES) return current;
    const dot = current.lastIndexOf(".");
    if (dot === -1) break;
    current = current.slice(0, dot);
  }
  return undefined;
}

function classNameScope(node: Element): string | undefined {
  const raw = (node.properties as Record<string, unknown> | undefined)?.className;
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/\s+/) : [];
  const names: string[] = [];
  for (const item of list) {
    const text = String(item).trim();
    if (text === "") continue;
    const stripped = text.startsWith("hljs-") ? text.slice(5) : text;
    names.push(stripped.replace(/_$/, ""));
  }
  if (names.length === 0) return undefined;
  return names.join(".");
}

function pushCodeRun(runs: CodeRun[], text: string, style: string | undefined): void {
  if (text === "") return;
  const last = runs[runs.length - 1];
  if (last && last.style === style) {
    last.text += text;
    return;
  }
  runs.push({ text, style });
}

function flattenLowlightNode(node: RootContent, inheritedStyle: string | undefined, runs: CodeRun[]): void {
  if (node.type === "text") {
    pushCodeRun(runs, node.value, inheritedStyle);
    return;
  }
  if (node.type !== "element") return;
  const scope = classNameScope(node);
  const style = (scope ? resolveCodeStyleName(scope) : undefined) ?? inheritedStyle;
  for (const child of node.children) flattenLowlightNode(child, style, runs);
}

function flattenLowlight(root: Root): CodeRun[] {
  const runs: CodeRun[] = [];
  for (const child of root.children) flattenLowlightNode(child, undefined, runs);
  return runs;
}

/** Small, high-signal hints that fix highlight.js's known tie-breaking misses on short snippets. */
function detectLanguageHint(code: string): string | undefined {
  if (/\b(println!|format!|vec!|impl\b|trait\b)|^\s*(use|mod)\s+[a-zA-Z_][\w:]*/m.test(code)) return "rust";
  if (/\b(public\s+static\s+void\s+main|System\.out\.|import\s+java\.)/.test(code)) return "java";
  if (/\bConsole\.(WriteLine|ReadLine)\b|^\s*using\s+System\b/m.test(code)) return "csharp";
  if (/#include\s*<(iostream|vector|string|algorithm|memory)>|\bstd::|\bcout\s*<</.test(code)) return "cpp";
  if (/^\s*#include\s*<(stdio|stdlib|string)\.h>/m.test(code) || /\bprintf\s*\(/.test(code)) return "c";
  if (/\bdef\s+\w+\s*\([^)]*\)\s*:/m.test(code) || (/^\s*from\s+\w+\s+import\b/m.test(code) && /\bdef\s/.test(code))) return "python";
  if (/^\s*package\s+\w+/m.test(code) && /\bfunc\s+\w+\s*\(/.test(code)) return "go";
  if (/^\s*FROM\s+\S+/m.test(code) && /^\s*(RUN|CMD|COPY|WORKDIR|ENV)\s+/m.test(code)) return "dockerfile";
  const trimmed = code.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      JSON.parse(trimmed);
      return "json";
    } catch {
      // not JSON
    }
  }
  if (/\b(interface|enum)\s+\w+\s*\{|\btype\s+\w+\s*=|:\s*(string|number|boolean|void|any|unknown)\b/.test(code)) return "typescript";
  if (/\bconsole\.log\s*\(|\bfunction\s+\w+\s*\(|\b(const|let)\s+\w+\s*=|=>/.test(code) && !/^\s*(SELECT|INSERT|UPDATE|DELETE)\b/i.test(code)) {
    return "javascript";
  }
  if (/^\s*(SELECT|INSERT|UPDATE|DELETE|CREATE\s+TABLE)\b/i.test(code)) return "sql";
  if (/^\s*<!DOCTYPE html|<html[\s>]/i.test(code)) return "html";
  return undefined;
}

function computeCodeHighlight(code: string, language: string | undefined): CodeHighlight {
  if (code === "") return { runs: [], detected: undefined };
  const requested = language?.trim().toLowerCase();
  if (requested) {
    if (!lowlight.registered(requested)) return { runs: [{ text: code }], detected: undefined };
    const tree = lowlight.highlight(requested, code);
    const detected = typeof tree.data?.language === "string" ? tree.data.language : requested;
    return { runs: flattenLowlight(tree), detected };
  }
  const hint = detectLanguageHint(code);
  if (hint !== undefined && lowlight.registered(hint)) {
    const tree = lowlight.highlight(hint, code);
    return { runs: flattenLowlight(tree), detected: hint };
  }
  const tree = lowlight.highlightAuto(code, { subset: AUTO_DETECT_LANGUAGES });
  const detected = typeof tree.data?.language === "string" && tree.data.language !== "" ? tree.data.language : undefined;
  return { runs: flattenLowlight(tree), detected };
}

const CODE_HIGHLIGHT_CACHE = new Map<string, CodeHighlight>();

function getCodeHighlight(code: string, language: string | undefined): CodeHighlight {
  const key = `${language ?? ""}\u0000${code}`;
  const cached = CODE_HIGHLIGHT_CACHE.get(key);
  if (cached) return cached;
  const result = computeCodeHighlight(code, language);
  if (CODE_HIGHLIGHT_CACHE.size >= 128) {
    const oldest = CODE_HIGHLIGHT_CACHE.keys().next().value;
    if (oldest !== undefined) CODE_HIGHLIGHT_CACHE.delete(oldest);
  }
  CODE_HIGHLIGHT_CACHE.set(key, result);
  return result;
}

function codeStyleAttributes(style: StyleDefinitionInput): number {
  let attributes = 0;
  if (style.bold) attributes |= TextAttributes.BOLD;
  if (style.italic) attributes |= TextAttributes.ITALIC;
  if (style.underline) attributes |= TextAttributes.UNDERLINE;
  return attributes;
}

/** Apply lowlight/highlight.js token ranges to a live Textarea edit buffer while editing. */
function applyCodeHighlights(textarea: TextareaRenderable, syntaxStyle: SyntaxStyle, content: string, runs: CodeRun[]): void {
  textarea.removeHighlightsByRef(EDIT_HIGHLIGHT_REF);
  const buffer = textarea.editBuffer;
  if (buffer.isDestroyed || buffer.getText() !== content) return;
  let charIndex = 0;
  for (const run of runs) {
    const start = charIndex;
    const end = start + run.text.length;
    charIndex = end;
    if (!run.style) continue;
    const styleId = syntaxStyle.getStyleId(run.style);
    if (styleId === null) continue;
    const startCell = buffer.stringIndexToCellOffset(start) - countNewlinesBefore(content, start);
    const endCell = buffer.stringIndexToCellOffset(end) - countNewlinesBefore(content, end);
    if (endCell <= startCell) continue;
    textarea.addHighlightByCharRange({ start: startCell, end: endCell, styleId, priority: 1, hlRef: EDIT_HIGHLIGHT_REF });
  }
}

const SLASH_MENU_ORDER = [
  "paragraph",
  "heading1",
  "heading2",
  "heading3",
  "bulleted",
  "numbered",
  "todo",
  "toggle",
  "callout",
  "quote",
  "code",
  "divider",
  "toggleHeading1",
  "toggleHeading2",
  "toggleHeading3",
  "turn",
  "duplicate",
  "delete",
];

function sortForSlashMenu(commands: SlashCommand[]): SlashCommand[] {
  const rank = (id: string) => {
    const index = SLASH_MENU_ORDER.indexOf(id);
    return index === -1 ? SLASH_MENU_ORDER.length : index;
  };
  return [...commands].sort((a, b) => rank(a.id) - rank(b.id));
}

function menuCommandsFor(menu: MenuState | null, recentIds: string[]): { commands: SlashCommand[]; suggestedCount: number } {
  if (!menu) return { commands: [], suggestedCount: 0 };
  if (menu.mode === "language") {
    return { commands: filterSlashCommands(menu.query, LANGUAGE_MENU_COMMANDS), suggestedCount: 0 };
  }
  if (menu.mode === "slash") {
    const filtered = sortForSlashMenu(filterSlashCommands(menu.query));
    if (menu.query.trim() === "" && recentIds.length > 0) {
      const recents = recentIds
        .map((id) => filtered.find((cmd) => cmd.id === id))
        .filter((cmd): cmd is SlashCommand => cmd !== undefined);
      const rest = filtered.filter((cmd) => !recentIds.includes(cmd.id));
      return { commands: [...recents, ...rest], suggestedCount: recents.length };
    }
    return { commands: filtered, suggestedCount: 0 };
  }
  const base = menu.mode === "turn" ? getTurnCommands() : [...getActionCommands(), ...getTurnCommands()];
  return { commands: filterSlashCommands(menu.query, base), suggestedCount: 0 };
}

export function TaskModal(props: TaskModalProps) {
  const {
    task,
    width,
    enabled,
    historyFocused = false,
    onHistoryLeft,
    onUpdate,
    onBlocksChange,
    clipboard,
    onClose,
    onHintChange,
  } = props;

  const renderer = useRenderer();
  const syntaxStyleRef = useRef<SyntaxStyle | null>(null);
  if (!syntaxStyleRef.current) {
    syntaxStyleRef.current = SyntaxStyle.fromStyles(CODE_SYNTAX_STYLES, renderer.nativeScene);
  }
  useEffect(() => {
    return () => {
      syntaxStyleRef.current?.destroy();
      syntaxStyleRef.current = null;
    };
  }, []);
  const syntaxStyle = syntaxStyleRef.current;

  const [field, setField] = useState<ModalField>(() => (task.title.trim() === "" ? "title" : "description"));
  const fieldRef = useRef<ModalField>(field);

  const [activePath, setActivePath] = useState<BlockPath>(() => initialPath(task.blocks));
  const activePathRef = useRef<BlockPath>(activePath);

  const [menu, setMenu] = useState<MenuState | null>(null);
  const menuRef = useRef<MenuState | null>(null);
  const [recentIds, setRecentIds] = useState<string[]>([]);
  const recentRef = useRef<string[]>(recentIds);
  recentRef.current = recentIds;

  const [blockSelection, setBlockSelection] = useState<BlockSelection | null>(null);
  const selectionRef = useRef<BlockSelection | null>(null);

  const blocksRef = useRef<Block[]>(task.blocks);
  blocksRef.current = task.blocks;
  const priorityRef = useRef(task.priority);
  priorityRef.current = task.priority;

  const [descScrollMetrics, setDescScrollMetrics] = useState({ overflow: false, thumbTop: 0, thumbHeight: 0 });

  const activeBlockCallbackRef = useRef(props.onActiveBlockChange);
  activeBlockCallbackRef.current = props.onActiveBlockChange;

  const titleInputRef = useRef<InputRenderable | null>(null);
  const activeInputRef = useRef<InputRenderable | null>(null);
  const activeTextareaRef = useRef<TextareaRenderable | null>(null);
  const activeBlockRef = useRef<BoxRenderable | null>(null);
  const rootRef = useRef<BoxRenderable | null>(null);
  const descScrollRef = useRef<ScrollBoxRenderable | null>(null);
  const programmaticTextRef = useRef(false);
  const lastConvertedRef = useRef<{ blockId: string; staleValue: string } | null>(null);
  const pendingCaretRef = useRef<{ key: string; offset: number } | null>(null);
  const blockClipboardRef = useRef<{ text: string; blocks: Block[] } | null>(null);

  const setFieldBoth = (next: ModalField) => {
    fieldRef.current = next;
    setField(next);
  };
  const setPathBoth = (next: BlockPath) => {
    activePathRef.current = next;
    setActivePath(next);
  };
  const setMenuBoth = (next: MenuState | null) => {
    menuRef.current = next;
    setMenu(next);
  };
  const setSelectionBoth = (next: BlockSelection | null) => {
    selectionRef.current = next;
    setBlockSelection(next);
  };
  const setSelectionAndPath = (selection: BlockSelection | null, path: BlockPath) => {
    selectionRef.current = selection;
    setBlockSelection(selection);
    activePathRef.current = path;
    setActivePath(path);
  };
  const mutateBlocks = (
    updater: (blocks: Block[]) => Block[],
    coalesceKey?: string,
    label = "Edited description",
  ): Block[] => {
    const next = updater(blocksRef.current);
    blocksRef.current = next;
    onBlocksChange(next, coalesceKey, label);
    return next;
  };

  const ensureValidPath = () => {
    const blocks = blocksRef.current;
    if (!getBlockAtPath(blocks, activePathRef.current)) {
      setPathBoth(initialPath(blocks));
    }
  };

  const clearSelection = () => {
    if (selectionRef.current) setSelectionBoth(null);
  };

  const focusField = (next: ModalField) => {
    if (!enabled) return;
    if (fieldRef.current === next && next !== "description") return;
    setMenuBoth(null);
    clearSelection();
    setFieldBoth(next);
    if (next === "description") ensureValidPath();
  };

  const activateBlock = (path: BlockPath) => {
    if (!enabled) return;
    setMenuBoth(null);
    clearSelection();
    setFieldBoth("description");
    setPathBoth(path);
  };

  const closeModal = () => {
    setMenuBoth(null);
    clearSelection();
    onClose();
  };

  const setPriority = (priority: Task["priority"]) => {
    priorityRef.current = priority;
    onUpdate({ priority });
  };

  const selectedRangePaths = (): BlockPath[] => {
    const sel = selectionRef.current;
    const blocks = blocksRef.current;
    if (!sel) {
      return getBlockAtPath(blocks, activePathRef.current) ? [activePathRef.current] : [];
    }
    const visible = visibleBlockPaths(blocks);
    const ai = visible.findIndex((p) => samePath(p, sel.anchor));
    const fi = visible.findIndex((p) => samePath(p, sel.focus));
    if (ai === -1 || fi === -1) {
      return getBlockAtPath(blocks, activePathRef.current) ? [activePathRef.current] : [];
    }
    const lo = Math.min(ai, fi);
    const hi = Math.max(ai, fi);
    return visible.slice(lo, hi + 1);
  };

  useEffect(() => {
    const callback = activeBlockCallbackRef.current;
    if (!callback) return;
    if (field !== "description") {
      callback({ field, path: activePath, blockId: null, blockType: null, selectionCount: 0 });
      return;
    }
    const block = getBlockAtPath(task.blocks, activePath);
    callback({
      field,
      path: activePath,
      blockId: block?.id ?? null,
      blockType: block?.type ?? null,
      selectionCount: selectionRef.current ? selectedRangePaths().length : 0,
    });
  }, [task.id, task.blocks, field, activePath, blockSelection]);

  const selectAllOrCurrentBlock = () => {
    const visible = visibleBlockPaths(blocksRef.current);
    if (visible.length === 0) return;
    const sel = selectionRef.current;
    if (!sel) {
      setSelectionAndPath({ anchor: activePathRef.current, focus: activePathRef.current }, activePathRef.current);
      return;
    }
    if (visible.length > 1) {
      const first = visible[0]!;
      const last = visible[visible.length - 1]!;
      if (!samePath(sel.anchor, first) || !samePath(sel.focus, last)) {
        setSelectionAndPath({ anchor: first, focus: last }, last);
      }
    }
  };

  const moveBlockSelection = (delta: -1 | 1, extend: boolean) => {
    const sel = selectionRef.current;
    if (!sel) return;
    const paths = visibleBlockPaths(blocksRef.current);
    const index = paths.findIndex((p) => samePath(p, sel.focus));
    if (index === -1) return;
    const nextIndex = Math.max(0, Math.min(paths.length - 1, index + delta));
    const nextFocus = paths[nextIndex]!;
    if (extend) {
      setSelectionAndPath({ anchor: sel.anchor, focus: nextFocus }, nextFocus);
    } else {
      setSelectionAndPath({ anchor: nextFocus, focus: nextFocus }, nextFocus);
    }
  };

  const addRecent = (id: string) => {
    setRecentIds((prev) => {
      const next = [id, ...prev.filter((value) => value !== id)].slice(0, 3);
      recentRef.current = next;
      return next;
    });
  };

  const deleteResultForSingle = (blocks: Block[], path: BlockPath): { blocks: Block[]; path: BlockPath } => {
    const meta = pathMeta(blocks, path);
    if (meta?.kind === "lane" && meta.parentBlock?.type === "columns" && columnsAreEmpty(meta.parentBlock)) {
      const colsPath = meta.parentPath;
      return { blocks: replaceBlockAtPath(blocks, colsPath, paragraph()), path: colsPath };
    }
    return deleteBlockAtPath(blocks, path);
  };

  const deleteActiveBlock = () => {
    const blocks = blocksRef.current;
    const path = activePathRef.current;
    const block = getBlockAtPath(blocks, path);
    if (!block) return;
    const result = deleteResultForSingle(blocks, path);
    mutateBlocks(() => result.blocks, undefined, `Deleted ${blockKindLabel(block)}`);
    setSelectionBoth(null);
    setPathBoth(result.path);
  };

  const deleteBlocksByPaths = (paths: BlockPath[]) => {
    const blocks = blocksRef.current;
    const targets = sortPathsByVisibleOrder(blocks, outermostPaths(blocks, paths));
    if (targets.length === 0) return;
    if (targets.length === 1) {
      const target = targets[0]!;
      const result = deleteResultForSingle(blocks, target);
      mutateBlocks(
        () => result.blocks,
        undefined,
        `Deleted ${blockKindLabel(getBlockAtPath(blocks, target))}`,
      );
      setSelectionBoth(null);
      setPathBoth(result.path);
      return;
    }
    const ids = targets
      .map((p) => getBlockAtPath(blocks, p)?.id)
      .filter((id): id is string => id !== undefined);
    let next = blocks;
    for (const id of ids) {
      const path = findPathById(next, id);
      if (!path) continue;
      next = deleteBlockAtPath(next, path).blocks;
    }
    const fallback = fallbackPathAfterDeleteMany(blocks, next, targets);
    mutateBlocks(() => next, undefined, `Deleted ${targets.length} blocks`);
    setSelectionBoth(null);
    setPathBoth(fallback);
  };

  const deleteSelectedOrActive = () => {
    deleteBlocksByPaths(selectedRangePaths());
  };

  const duplicateBlocksByPaths = (paths: BlockPath[]): BlockPath[] => {
    const blocks = blocksRef.current;
    const targets = sortPathsByVisibleOrder(blocks, outermostPaths(blocks, paths));
    if (targets.length === 0) return [];
    const movingClones: Block[] = [];
    for (const p of targets) {
      const block = getBlockAtPath(blocks, p);
      if (block) movingClones.push(cloneBlockWithNewIds(block));
    }
    if (movingClones.length === 0) return [];
    let next = blocks;
    let insertAfter = targets[targets.length - 1]!;
    const newPaths: BlockPath[] = [];
    for (const clone of movingClones) {
      const inserted = insertBlockAfterPath(next, insertAfter, clone);
      next = inserted.blocks;
      insertAfter = inserted.path;
      newPaths.push(inserted.path);
    }
    const duplicateLabel =
      targets.length === 1
        ? `Duplicated ${blockKindLabel(getBlockAtPath(blocks, targets[0]!))}`
        : `Duplicated ${targets.length} blocks`;
    mutateBlocks(() => next, undefined, duplicateLabel);
    return newPaths;
  };

  const duplicateSelectedOrActive = () => {
    const newPaths = duplicateBlocksByPaths(selectedRangePaths());
    if (newPaths.length > 0) {
      setSelectionBoth(null);
      setPathBoth(newPaths[0]!);
    }
  };

  const toggleTodoOrCollapsedAtPath = (path: BlockPath) => {
    const block = getBlockAtPath(blocksRef.current, path);
    if (!block) return;
    if (block.type === "todo") {
      const label = block.checked ? "Unchecked todo" : "Checked todo";
      mutateBlocks((blocks) => toggleTodoAtPath(blocks, path), undefined, label);
    } else if (block.type === "toggle" || (block.type === "heading" && block.toggleable === true)) {
      const collapsed = "collapsed" in block ? block.collapsed === true : false;
      const label = collapsed ? "Expanded toggle" : "Collapsed toggle";
      mutateBlocks((blocks) => toggleBlockCollapsedAtPath(blocks, path), undefined, label);
    }
  };

  const convertBlockAtPath = (blocks: Block[], path: BlockPath, replacement: Block): Block[] => {
    const current = getBlockAtPath(blocks, path);
    if (!current) return blocks;
    const children = childrenOf(current);
    const nextBlock: Block = canHostChildren(replacement)
      ? ({ ...replacement, children } as Block)
      : replacement;
    let next = replaceBlockAtPath(blocks, path, nextBlock);
    if (!canHostChildren(nextBlock) && children.length > 0) {
      let insertPath = path;
      for (const child of children) {
        const inserted = insertBlockAfterPath(next, insertPath, child);
        next = inserted.blocks;
        insertPath = inserted.path;
      }
    }
    return next;
  };

  const applyMarkdownTrigger = (path: BlockPath, block: Block, value: string, trigger: MarkdownTrigger) => {
    lastConvertedRef.current = { blockId: block.id, staleValue: value };
    const blocks = blocksRef.current;
    if (trigger.kind === "divider") {
      const replaced = replaceBlockAtPath(blocks, path, { ...makeDivider(), id: block.id });
      const inserted = insertBlockAfterPath(replaced, path, paragraph());
      mutateBlocks(() => inserted.blocks, undefined, "Inserted divider");
      setPathBoth(inserted.path);
      return;
    }
    const triggerText = trigger.text ?? "";
    let replacement: Block;
    switch (trigger.kind) {
      case "heading":
        replacement = { ...makeHeading(trigger.level ?? 1, triggerText), id: block.id };
        break;
      case "bulleted":
        replacement = { ...bulleted(triggerText), id: block.id };
        break;
      case "numbered":
        replacement = { ...numbered(triggerText), id: block.id };
        break;
      case "todo":
        replacement = { ...todo(false, triggerText), id: block.id };
        break;
      case "toggle":
        replacement = { ...makeToggle(triggerText, false), id: block.id };
        break;
      case "quote":
        replacement = { ...quote(triggerText), id: block.id };
        break;
      case "code":
        replacement = { ...{ id: block.id, type: "code" as const, text: triggerText, ...(trigger.language ? { language: trigger.language } : {}) } };
        break;
    }
    const next = convertBlockAtPath(blocks, path, replacement);
    mutateBlocks(() => next, undefined, `Converted to ${blockKindLabel(replacement)}`);
    if (replacement.type !== "code") {
      const textarea = activeTextareaRef.current;
      if (textarea) {
        programmaticTextRef.current = true;
        try {
          textarea.setText(triggerText);
          textarea.gotoBufferEnd();
        } catch {
          // best effort
        } finally {
          programmaticTextRef.current = false;
        }
      }
    }
  };

  const handleTextInput = (path: BlockPath, value: string) => {
    const block = getBlockAtPath(blocksRef.current, path);
    // Ignore no-op input events (for example when undo/redo updates a controlled input's value prop).
    if (block && isTextBlock(block) && block.text === value) return;
    // Ignore stale duplicate content-change events from just after a block conversion.
    if (block && lastConvertedRef.current?.blockId === block.id && lastConvertedRef.current.staleValue === value) {
      return;
    }
    if (block) lastConvertedRef.current = null;
    if (block && block.type === "paragraph") {
      const dropped = detectDroppedImage(value);
      if (dropped) {
        lastConvertedRef.current = { blockId: block.id, staleValue: value };
        const replaced = replaceBlockAtPath(blocksRef.current, path, { ...image(dropped.path, dropped.alt || undefined), id: block.id });
        const inserted = insertBlockAfterPath(replaced, path, paragraph());
        pendingCaretRef.current = { key: pathKeyOf(inserted.path), offset: 0 };
        mutateBlocks(() => inserted.blocks, undefined, "Added image");
        setPathBoth(inserted.path);
        return;
      }
      const trigger = detectMarkdownTrigger(value);
      if (trigger) {
        applyMarkdownTrigger(path, block, value, trigger);
        return;
      }
    }
    const coalesceKey = block ? `text:${task.id}:${block.id}` : undefined;
    const label = `Edited ${blockKindLabel(block)}: ${historyLabelSnippet(value)}`;
    mutateBlocks((blocks) => setBlockTextAtPath(blocks, path, value), coalesceKey, label);
  };

  const handleImagePathInput = (path: BlockPath, value: string) => {
    const block = getBlockAtPath(blocksRef.current, path);
    if (block?.type === "image" && block.path === value) return;
    const coalesceKey = block ? `text:${task.id}:${block.id}` : undefined;
    mutateBlocks(
      (blocks) => setImagePathAtPath(blocks, path, value),
      coalesceKey,
      `Edited image: ${historyLabelSnippet(value)}`,
    );
  };

  const handleToggleTodo = (path: BlockPath) => {
    const block = getBlockAtPath(blocksRef.current, path);
    const label = block?.type === "todo" && block.checked ? "Unchecked todo" : "Checked todo";
    mutateBlocks((blocks) => toggleTodoAtPath(blocks, path), undefined, label);
  };

  const insertDroppedImage = (raw: string): boolean => {
    if (!enabled) return false;
    const dropped = detectDroppedImage(raw);
    if (!dropped) return false;
    const blocks = blocksRef.current;
    let path = activePathRef.current;
    if (selectionRef.current) {
      const range = selectedRangePaths();
      if (range[0]) path = range[0];
    }
    let target = getBlockAtPath(blocks, path);
    if (!target) {
      path = visibleBlockPaths(blocks)[0] ?? [0];
      target = getBlockAtPath(blocks, path);
    }
    if (!target) return false;
    const newBlock = image(dropped.path, dropped.alt || undefined);
    let nextBlocks: Block[];
    let newPath: BlockPath;
    if (target.type === "paragraph" && target.text.trim() === "" && childrenOf(target).length === 0) {
      const replaced = replaceBlockAtPath(blocks, path, newBlock);
      const after = insertBlockAfterPath(replaced, path, paragraph());
      nextBlocks = after.blocks;
      newPath = after.path;
    } else {
      const insertedImage = insertBlockAfterPath(blocks, path, newBlock);
      const after = insertBlockAfterPath(insertedImage.blocks, insertedImage.path, paragraph());
      nextBlocks = after.blocks;
      newPath = after.path;
    }
    lastConvertedRef.current = null;
    pendingCaretRef.current = { key: pathKeyOf(newPath), offset: 0 };
    setMenuBoth(null);
    setSelectionBoth(null);
    setFieldBoth("description");
    mutateBlocks(() => nextBlocks, undefined, "Dropped image");
    setPathBoth(newPath);
    return true;
  };

  usePaste((event) => {
    if (!enabled) return;
    let text = "";
    try {
      text = new TextDecoder().decode(event.bytes);
    } catch {
      return;
    }
    if (insertDroppedImage(text)) event.preventDefault();
  });

  const enterInDescription = () => {
    const blocks = blocksRef.current;
    const path = activePathRef.current;
    const block = getBlockAtPath(blocks, path);
    if (!block) return;
    if (block.type === "columns") return;
    if (block.type === "divider" || block.type === "image") {
      const result = insertBlockAfterPath(blocks, path, paragraph());
      mutateBlocks(() => result.blocks, undefined, "Added text block");
      setPathBoth(result.path);
      return;
    }
    if (block.type === "code") return;

    if (block.type === "toggle" || block.type === "callout") {
      let next = blocks;
      if (block.type === "toggle" && block.collapsed) next = setBlockCollapsedAtPath(next, path, false);
      const appended = appendChildAtPath(next, path, paragraph());
      if (!appended.added) return;
      mutateBlocks(() => appended.blocks, undefined, "Added nested block");
      setPathBoth(appended.path);
      return;
    }

    if (block.type === "heading") {
      const textarea = activeTextareaRef.current;
      const offset = textareaCaretOffset(textarea, block.text.length);
      const before = block.text.slice(0, offset);
      const after = block.text.slice(offset);
      const next = setBlockTextAtPath(blocks, path, before);
      const inserted = insertBlockAfterPath(next, path, paragraph(after));
      pendingCaretRef.current = { key: pathKeyOf(inserted.path), offset: 0 };
      mutateBlocks(() => inserted.blocks, undefined, "Split heading");
      setPathBoth(inserted.path);
      return;
    }

    if (isListLikeBlock(block) || block.type === "quote") {
      const children = childrenOf(block);
      const isEmpty = block.text === "" && children.length === 0;
      if (isEmpty) {
        const meta = pathMeta(blocks, path);
        if (meta?.kind === "lane") {
          // Preserve earlier behavior: an empty root item in a columns lane exits below the block.
          const colsPath = meta.parentPath;
          const afterDelete = deleteBlockAtPath(blocks, path).blocks;
          const inserted = insertBlockAfterPath(afterDelete, colsPath, paragraph());
          mutateBlocks(() => inserted.blocks, undefined, "Exited empty list item");
          setPathBoth(inserted.path);
          return;
        }
        const next = replaceBlockAtPath(blocks, path, paragraph(""));
        pendingCaretRef.current = { key: pathKeyOf(path), offset: 0 };
        mutateBlocks(() => next, undefined, "Removed empty list item");
        setPathBoth([...path]);
        return;
      }
      const textarea = activeTextareaRef.current;
      const offset = textareaCaretOffset(textarea, block.text.length);
      const before = block.text.slice(0, offset);
      const after = block.text.slice(offset);
      const next = setBlockTextAtPath(blocks, path, before);
      let continuation: Block;
      if (block.type === "bulleted") continuation = bulleted(after);
      else if (block.type === "numbered") continuation = numbered(after);
      else if (block.type === "todo") continuation = todo(false, after);
      else continuation = quote(after);
      const inserted = insertBlockAfterPath(next, path, continuation);
      pendingCaretRef.current = { key: pathKeyOf(inserted.path), offset: 0 };
      mutateBlocks(() => inserted.blocks, undefined, "Added list item");
      setPathBoth(inserted.path);
      return;
    }

    if (block.type === "paragraph") {
      const textarea = activeTextareaRef.current;
      const offset = textareaCaretOffset(textarea, block.text.length);
      const before = block.text.slice(0, offset);
      const after = block.text.slice(offset);
      const next = setBlockTextAtPath(blocks, path, before);
      const inserted = insertBlockAfterPath(next, path, paragraph(after));
      pendingCaretRef.current = { key: pathKeyOf(inserted.path), offset: 0 };
      mutateBlocks(() => inserted.blocks, undefined, "Split text block");
      setPathBoth(inserted.path);
      return;
    }

    const result = insertBlockAfterPath(blocks, path, paragraph());
    mutateBlocks(() => result.blocks, undefined, "Added block");
    setPathBoth(result.path);
  };

  const handleBackspaceAtStart = (key: KeyEvent, block: Block, path: BlockPath) => {
    const blocks = blocksRef.current;
    if (block.type === "divider") {
      key.preventDefault();
      deleteActiveBlock();
      return;
    }
    if (block.type === "image") {
      if (block.path === "") {
        key.preventDefault();
        deleteActiveBlock();
      }
      return;
    }
    const textarea = activeTextareaRef.current;
    if (!isTextBlock(block)) return;
    if (textarea?.hasSelection()) return;
    if (textarea && textarea.cursorOffset > 0) return;
    if (block.type !== "code") {
      if (block.type !== "paragraph") {
        key.preventDefault();
        const children = childrenOf(block);
        const nextBlock: Block = { ...paragraph(block.text, children.length > 0 ? children : undefined), id: block.id };
        mutateBlocks(
          (current) => transformBlockAtPath(current, path, () => nextBlock),
          undefined,
          "Reset block to text",
        );
        return;
      }
      const meta = pathMeta(blocks, path);
      const children = childrenOf(block);
      const isEmpty = block.text === "" && children.length === 0;
      if (meta?.kind === "lane" && meta.parentBlock?.type === "columns" && columnsAreEmpty(meta.parentBlock)) {
        key.preventDefault();
        const colsPath = meta.parentPath;
        const replaced = replaceBlockAtPath(blocks, colsPath, paragraph());
        mutateBlocks(() => replaced, undefined, "Removed empty columns block");
        setPathBoth(colsPath);
        return;
      }
      if (isEmpty) {
        key.preventDefault();
        const result = deleteResultForSingle(blocks, path);
        mutateBlocks(() => result.blocks, undefined, "Deleted empty block");
        setPathBoth(result.path);
        return;
      }
      if (meta?.kind === "children") {
        key.preventDefault();
        const out = outdentBlockAtPath(blocks, path);
        if (out) {
          pendingCaretRef.current = { key: pathKeyOf(out.path), offset: 0 };
          mutateBlocks(() => out.blocks, undefined, "Outdented block");
          setPathBoth(out.path);
        }
        return;
      }
      const visible = visibleBlockPaths(blocks);
      const index = visible.findIndex((p) => samePath(p, path));
      const prevPath = index > 0 ? visible[index - 1] : null;
      const prevBlock = prevPath ? getBlockAtPath(blocks, prevPath) : null;
      if (!prevPath || !prevBlock) return;
      key.preventDefault();
      if (prevBlock.type === "divider" || prevBlock.type === "columns" || prevBlock.type === "image" || prevBlock.type === "code") return;
      if (!isTextBlock(prevBlock)) return;
      const joinOffset = prevBlock.text.length;
      const mergedText = prevBlock.text + block.text;
      const movedChildren = childrenOf(block);
      let next = transformBlockAtPath(blocks, prevPath, (current) => {
        if (!isTextBlock(current)) return current;
        let updated: Block = { ...current, text: mergedText };
        if (movedChildren.length > 0 && canHostChildren(updated)) {
          updated = { ...updated, children: [...(updated.children ?? []), ...movedChildren] } as Block;
        }
        return updated;
      });
      next = deleteBlockAtPath(next, path).blocks;
      pendingCaretRef.current = { key: pathKeyOf(prevPath), offset: joinOffset };
      mutateBlocks(() => next, undefined, "Merged blocks");
      setPathBoth(prevPath);
      return;
    }
    if (block.type === "code" && block.text === "") {
      key.preventDefault();
      deleteActiveBlock();
    }
  };

  const applyBlockAction = (id: "duplicate" | "delete") => {
    const targets = selectedRangePaths();
    if (id === "duplicate") {
      const newPaths = duplicateBlocksByPaths(targets);
      if (newPaths.length > 0) {
        setSelectionBoth(null);
        setPathBoth(newPaths[0]!);
      }
      return;
    }
    deleteBlocksByPaths(targets);
  };

  const applyCommand = (command: SlashCommand) => {
    const currentMenu = menuRef.current;
    const mode = currentMenu?.mode ?? "slash";
    if (mode === "language") {
      const path = activePathRef.current;
      const block = getBlockAtPath(blocksRef.current, path);
      if (block?.type === "code") {
        const language = command.id === LANGUAGE_AUTO_ID ? undefined : command.id.slice(LANGUAGE_MENU_PREFIX.length);
        mutateBlocks(
          (blocks) => setCodeLanguageAtPath(blocks, path, language),
          `language:${task.id}:${block.id}`,
          `Changed code language to ${command.title}`,
        );
      }
      setMenuBoth(null);
      return;
    }
    if (mode === "slash") addRecent(command.id);
    if (command.id === "turn") {
      setMenuBoth({ mode: "turn", query: "", selected: 0 });
      return;
    }
    if (command.id === "duplicate" || command.id === "delete") {
      applyBlockAction(command.id);
      setMenuBoth(null);
      return;
    }
    const selection = selectionRef.current;
    const blocks = blocksRef.current;
    const targets = selection ? outermostPaths(blocks, selectedRangePaths()) : [activePathRef.current];
    let resultBlocks: Block[];
    let resultPath: BlockPath;
    if (targets.length > 1) {
      const result = convertPathsToCommand(blocks, targets, command);
      resultBlocks = result.blocks;
      resultPath = result.path;
    } else {
      const result = command.run({ blocks, path: targets[0] ?? activePathRef.current });
      resultBlocks = result.blocks;
      resultPath = result.path;
    }
    const convertedCount = targets.length > 1 ? `${targets.length} blocks` : "block";
    mutateBlocks(() => resultBlocks, undefined, `Converted ${convertedCount} to ${command.title}`);
    setSelectionBoth(null);
    setPathBoth(resultPath);
    setMenuBoth(null);
  };

  const measureDescScroll = () => {
    const scrollbox = descScrollRef.current;
    if (!scrollbox || scrollbox.isDestroyed) return;
    const viewportHeight = Math.max(1, Math.round(scrollbox.viewport.height));
    const contentHeight = scrollbox.scrollHeight;
    const overflow = contentHeight > viewportHeight + 0.5;
    let thumbHeight = 0;
    let thumbTop = 0;
    if (overflow) {
      thumbHeight = Math.max(1, Math.min(viewportHeight, Math.round((viewportHeight / contentHeight) * viewportHeight)));
      const maxTop = Math.max(0, viewportHeight - thumbHeight);
      const maxScroll = Math.max(1, contentHeight - viewportHeight);
      const ratio = Math.max(0, Math.min(1, scrollbox.scrollTop / maxScroll));
      thumbTop = Math.round(ratio * maxTop);
    }
    setDescScrollMetrics((prev) =>
      prev.overflow === overflow && prev.thumbTop === thumbTop && prev.thumbHeight === thumbHeight
        ? prev
        : { overflow, thumbTop, thumbHeight },
    );
  };

  useEffect(() => {
    const scrollbox = descScrollRef.current;
    if (!scrollbox) return;
    const update = () => measureDescScroll();
    scrollbox.verticalScrollBar.onChange = update;
    scrollbox.on("resize", update);
    scrollbox.afterLayout(update);
    const timer = setTimeout(update, 0);
    update();
    return () => {
      scrollbox.verticalScrollBar.onChange = undefined;
      scrollbox.off("resize", update);
      clearTimeout(timer);
    };
  }, [task.blocks, field, width, blockSelection]);

  useEffect(() => {
    const target = field === "title" ? titleInputRef.current : null;
    if (!target) return;
    const onResize = () => snapInputCursorToEnd(target);
    target.on("resize", onResize);
    snapInputCursorToEnd(target);
    const timer = setTimeout(onResize, 0);
    return () => {
      target.off("resize", onResize);
      clearTimeout(timer);
    };
  }, [field, width]);

  const activeKey = pathKeyOf(activePath);
  const activeBlockId = getBlockAtPath(task.blocks, activePath)?.id ?? "";

  useEffect(() => {
    if (field !== "description") return;
    const key = pathKeyOf(activePathRef.current);
    const block = getBlockAtPath(blocksRef.current, activePathRef.current);
    if (!block) return;
    if (block.type === "divider" || block.type === "columns") {
      descScrollRef.current?.scrollChildIntoView(`block:${key}`);
      return;
    }
    if (selectionRef.current) {
      descScrollRef.current?.scrollChildIntoView(`block:${key}`);
      return;
    }
    if (block.type === "image") {
      const input = activeInputRef.current;
      const snap = () => snapInputCursorToEnd(input);
      input?.on("resize", snap);
      snap();
      descScrollRef.current?.scrollChildIntoView(`block:${key}`);
      const timer = setTimeout(() => {
        if (fieldRef.current === "description") snap();
      }, 0);
      return () => {
        input?.off("resize", snap);
        clearTimeout(timer);
      };
    }
    const textarea = activeTextareaRef.current;
    if (!textarea) return;
    descScrollRef.current?.scrollChildIntoView(`block:${key}`);
    const pending = pendingCaretRef.current;
    if (pending && pending.key === key) {
      pendingCaretRef.current = null;
      try {
        textarea.cursorOffset = Math.max(0, Math.min(pending.offset, textarea.plainText.length));
      } catch {
        // best effort
      }
      const clamp = () => clampTextareaViewport(textarea);
      textarea.on("resize", clamp);
      const timer = setTimeout(() => {
        if (fieldRef.current === "description") clamp();
      }, 0);
      return () => {
        textarea.off("resize", clamp);
        clearTimeout(timer);
      };
    }
    pendingCaretRef.current = null;
    const clamp = () => clampTextareaViewport(textarea);
    textarea.on("resize", clamp);
    snapTextareaCursorToEnd(textarea);
    // After layout, only clamp the viewport; never move the cursor the user may have moved.
    const timer = setTimeout(() => {
      if (fieldRef.current === "description") clamp();
    }, 0);
    return () => {
      textarea.off("resize", clamp);
      clearTimeout(timer);
    };
  }, [field, activeKey, activeBlockId, width, blockSelection]);

  // Keep the active block and block selection valid when undo/redo changes the block tree.
  useEffect(() => {
    const blocks = blocksRef.current;
    const visible = visibleBlockPaths(blocks);
    const activeNow = activePathRef.current;
    if (!getBlockAtPath(blocks, activeNow) || (!selectionRef.current && !visible.some((p) => samePath(p, activeNow)))) {
      setPathBoth(visible[0] ?? [0]);
    } else if (selectionRef.current && !visible.some((p) => samePath(p, activeNow))) {
      setPathBoth(visible[0] ?? [0]);
    }
    const sel = selectionRef.current;
    if (sel) {
      const hasAnchor = visible.some((p) => samePath(p, sel.anchor));
      const hasFocus = visible.some((p) => samePath(p, sel.focus));
      if (!hasAnchor || !hasFocus) {
        setSelectionBoth(null);
      }
    }
  }, [task.blocks]);

  // Keep the active multiline editor in sync with external changes (undo/redo, slash conversions).
  useEffect(() => {
    if (field !== "description") return;
    if (blockSelection) return;
    const block = getBlockAtPath(blocksRef.current, activePathRef.current);
    if (!block || !isTextBlock(block)) return;
    const textarea = activeTextareaRef.current;
    if (textarea && textarea.plainText !== block.text) {
      programmaticTextRef.current = true;
      try {
        textarea.setText(block.text);
        textarea.gotoBufferEnd();
      } catch {
        // best effort
      } finally {
        programmaticTextRef.current = false;
      }
    }
  }, [task.blocks, field, activeKey, activeBlockId, blockSelection]);

  // Syntax-highlight the live code textarea while editing.
  useEffect(() => {
    if (field !== "description" || blockSelection) return;
    const block = getBlockAtPath(blocksRef.current, activePathRef.current);
    if (!block || block.type !== "code") return;
    const textarea = activeTextareaRef.current;
    if (!textarea || textarea.isDestroyed) return;
    clampTextareaViewport(textarea);
    const highlight = getCodeHighlight(block.text, block.language);
    applyCodeHighlights(textarea, syntaxStyle, block.text, highlight.runs);
  }, [field, activeKey, activeBlockId, blockSelection, task.blocks, syntaxStyle]);

  const currentBlock = getBlockAtPath(task.blocks, activePath);
  const isCodeActive = field === "description" && currentBlock?.type === "code";
  const isImageActive = field === "description" && currentBlock?.type === "image";
  const isTodoActive = field === "description" && currentBlock?.type === "todo";

  const activeEditable = (): InputRenderable | TextareaRenderable | null => {
    const currentField = fieldRef.current;
    if (currentField === "title") return titleInputRef.current;
    if (currentField !== "description") return null;
    if (selectionRef.current) return null;
    const block = getBlockAtPath(blocksRef.current, activePathRef.current);
    if (!block) return null;
    if (block.type === "image") return activeInputRef.current;
    if (isTextBlock(block)) return activeTextareaRef.current;
    return null;
  };

  const syncDescriptionEditable = (editable: InputRenderable | TextareaRenderable) => {
    const path = activePathRef.current;
    const block = getBlockAtPath(blocksRef.current, path);
    if (!block) return;
    if (isTextBlock(block) && editable === activeTextareaRef.current) {
      const value = editable.plainText;
      if (value !== block.text) handleTextInput(path, value);
    } else if (block.type === "image" && editable === activeInputRef.current) {
      const value = editable.plainText;
      if (value !== block.path) handleImagePathInput(path, value);
    }
  };

  const copyOrCut = (cut: boolean) => {
    if (fieldRef.current === "description" && selectionRef.current) {
      const blocks = blocksRef.current;
      const targets = sortPathsByVisibleOrder(blocks, outermostPaths(blocks, selectedRangePaths()));
      const selectedBlocks = targets
        .map((p) => getBlockAtPath(blocks, p))
        .filter((b): b is Block => b !== null);
      const md = serializeMarkdown(selectedBlocks);
      if (md === "") return;
      blockClipboardRef.current = { text: md, blocks: selectedBlocks };
      void clipboard.writeText(md);
      if (!cut) return;
      deleteBlocksByPaths(targets);
      return;
    }
    blockClipboardRef.current = null;
    const editable = activeEditable();
    if (!editable) return;
    const selected = editable.hasSelection() ? editable.getSelectedText() : "";
    const text = selected !== "" ? selected : editable.plainText;
    if (text === "") return;
    void clipboard.writeText(text);
    if (!cut) return;
    if (editable.hasSelection()) {
      editable.deleteSelection();
      editable.clearSelection();
    } else {
      editable.selectAll();
      editable.deleteSelection();
      editable.clearSelection();
    }
    const currentField = fieldRef.current;
    if (currentField === "title" && editable === titleInputRef.current) {
      onUpdate({ title: editable.plainText });
    } else {
      syncDescriptionEditable(editable);
    }
  };

  const pasteFromClipboard = async () => {
    const targetField = fieldRef.current;
    const targetPath = [...activePathRef.current];
    const text = await clipboard.readText();
    if (text === null || text === "") return;
    if (fieldRef.current !== targetField) return;
    if (targetField === "description" && !samePath(activePathRef.current, targetPath)) return;
    if (targetField === "description" && blockClipboardRef.current && blockClipboardRef.current.text === text) {
      const blocks = blocksRef.current;
      const selection = selectionRef.current;
      const targets = selection ? selectedRangePaths() : [activePathRef.current];
      const anchorPath = selection ? targets[targets.length - 1] ?? activePathRef.current : activePathRef.current;
      const anchorBlock = getBlockAtPath(blocks, anchorPath);
      if (!anchorPath || !anchorBlock) return;
      const pasted = blockClipboardRef.current.blocks.map((block) => cloneBlockWithNewIds(block));
      if (pasted.length === 0) return;
      let nextBlocks = blocks;
      const newPaths: BlockPath[] = [];
      const replaceEmpty =
        !selection &&
        anchorBlock.type === "paragraph" &&
        anchorBlock.text === "" &&
        childrenOf(anchorBlock).length === 0;
      if (replaceEmpty) {
        nextBlocks = replaceBlockAtPath(nextBlocks, anchorPath, pasted[0]!);
        let lastPath = anchorPath;
        newPaths.push(lastPath);
        for (let k = 1; k < pasted.length; k++) {
          const inserted = insertBlockAfterPath(nextBlocks, lastPath, pasted[k]!);
          nextBlocks = inserted.blocks;
          lastPath = inserted.path;
          newPaths.push(lastPath);
        }
      } else {
        let lastPath = anchorPath;
        for (const block of pasted) {
          const inserted = insertBlockAfterPath(nextBlocks, lastPath, block);
          nextBlocks = inserted.blocks;
          lastPath = inserted.path;
          newPaths.push(lastPath);
        }
      }
      mutateBlocks(() => nextBlocks, undefined, "Pasted blocks");
      setSelectionBoth(null);
      setPathBoth(newPaths[0] ?? anchorPath);
      return;
    }
    const editable = activeEditable();
    if (!editable) return;
    editable.insertText(text);
    if (targetField === "description") {
      syncDescriptionEditable(editable);
    } else if (targetField === "title") {
      // Input.insertText emits the input event, which updates React state through onInput.
    }
  };

  const findCollapsibleAncestorPath = (blocks: Block[], path: BlockPath): BlockPath | null => {
    let current: BlockPath | null = path;
    while (current && current.length > 0) {
      const meta = pathMeta(blocks, current);
      if (!meta) break;
      if (
        meta.kind === "children" &&
        meta.parentBlock &&
        (meta.parentBlock.type === "toggle" ||
          meta.parentBlock.type === "callout" ||
          (meta.parentBlock.type === "heading" && meta.parentBlock.toggleable === true))
      ) {
        return meta.parentPath;
      }
      if (meta.parentPath.length === 0) break;
      current = meta.parentPath;
    }
    return null;
  };

  const exitDownAtEnd = (block: Block, path: BlockPath): boolean => {
    const blocks = blocksRef.current;
    let insertAfter: BlockPath | null = null;
    if (
      block.type === "code" ||
      block.type === "toggle" ||
      block.type === "callout" ||
      (block.type === "heading" && block.toggleable === true)
    ) {
      insertAfter = path;
    } else {
      insertAfter = findCollapsibleAncestorPath(blocks, path);
    }
    if (!insertAfter) return false;
    const inserted = insertBlockAfterPath(blocks, insertAfter, paragraph());
    pendingCaretRef.current = { key: pathKeyOf(inserted.path), offset: 0 };
    mutateBlocks(() => inserted.blocks, undefined, "Added block");
    setPathBoth(inserted.path);
    return true;
  };

  const handleKey = (key: KeyEvent) => {
    if (!enabled) return;
    if (key.eventType === "release") return;
    if (key.ctrl && key.name.toLowerCase() === "c") return;
    if (historyFocused) return;
    const fieldNow = fieldRef.current;
    const name = key.name;
    const leftPlain =
      name === "left" && !key.shift && !key.meta && !key.option && !key.ctrl && !key.super;
    const cursorAtStart = (editable: TextareaRenderable | null): boolean => {
      if (!editable) return true;
      try {
        return editable.cursorOffset === 0;
      } catch {
        return true;
      }
    };
    const enterHistoryFromLeft = (): boolean => {
      if (!leftPlain || !onHistoryLeft) return false;
      if (!onHistoryLeft()) return false;
      key.preventDefault();
      return true;
    };

    if (key.super && !key.ctrl) {
      const lower = name.toLowerCase();
      if (lower === "z") return; // app-level undo/redo
      if (lower === "c" || lower === "x" || lower === "v") {
        key.preventDefault();
        if (lower === "c") copyOrCut(false);
        else if (lower === "x") copyOrCut(true);
        else void pasteFromClipboard();
        return;
      }
      if (fieldNow === "description") {
        if (lower === "a") {
          key.preventDefault();
          selectAllOrCurrentBlock();
          return;
        }
        if (lower === "d") {
          key.preventDefault();
          duplicateSelectedOrActive();
          return;
        }
        if (name === "/" || key.sequence === "/") {
          key.preventDefault();
          setMenuBoth({ mode: "actions", query: "", selected: 0 });
          return;
        }
        if (isReturnKey(key)) {
          key.preventDefault();
          const block = getBlockAtPath(blocksRef.current, activePathRef.current);
          if (block) {
            if (block.type === "todo" || block.type === "toggle" || (block.type === "heading" && block.toggleable === true)) {
              toggleTodoOrCollapsedAtPath(activePathRef.current);
            } else if (block.type === "code") {
              const result = insertBlockAfterPath(blocksRef.current, activePathRef.current, paragraph());
              mutateBlocks(() => result.blocks, undefined, "Added block");
              setPathBoth(result.path);
            }
          }
          return;
        }
      }
      return;
    }

    const slashMenuOpen = fieldNow === "description" && menuRef.current !== null;
    if (slashMenuOpen) {
      const menuNow = menuRef.current!;
      const { commands, suggestedCount } = menuCommandsFor(menuNow, recentRef.current);
      void suggestedCount;
      const isReturn = isReturnKey(key);
      const isUp = name === "up";
      const isDown = name === "down";
      if (name === "escape") {
        key.preventDefault();
        setMenuBoth(null);
        return;
      }
      if (isUp || isDown) {
        key.preventDefault();
        if (commands.length > 0) {
          const delta = isUp ? -1 : 1;
          const selected = (menuNow.selected + delta + commands.length) % commands.length;
          setMenuBoth({ ...menuNow, selected });
        }
        return;
      }
      if (isReturn) {
        key.preventDefault();
        const selected = commands[Math.max(0, Math.min(menuNow.selected, commands.length - 1))];
        if (selected) applyCommand(selected);
        return;
      }
      if (name === "backspace") {
        key.preventDefault();
        if (menuNow.query.length > 0) {
          setMenuBoth({ query: menuNow.query.slice(0, -1), selected: 0, mode: menuNow.mode });
        } else {
          setMenuBoth(null);
        }
        return;
      }
      if (isBacktab(key)) {
        key.preventDefault();
        setMenuBoth(null);
        return;
      }
      const ch = printableChar(key);
      if (ch) {
        key.preventDefault();
        setMenuBoth({ ...menuNow, query: menuNow.query + ch, selected: 0 });
        return;
      }
      return;
    }

    if (fieldNow === "description" && key.ctrl) {
      const lower = name.toLowerCase();
      if (lower === "a") {
        key.preventDefault();
        selectAllOrCurrentBlock();
        return;
      }
      if (lower === "d") {
        key.preventDefault();
        duplicateSelectedOrActive();
        return;
      }
      if (lower === "l") {
        const block = getBlockAtPath(blocksRef.current, activePathRef.current);
        if (block?.type === "code" && !selectionRef.current) {
          key.preventDefault();
          setSelectionBoth(null);
          setMenuBoth({ mode: "language", query: "", selected: 0 });
        }
        return;
      }
      if (name === "/" || key.sequence === "/") {
        key.preventDefault();
        setMenuBoth({ mode: "actions", query: "", selected: 0 });
        return;
      }
    }

    const isReturn = isReturnKey(key);
    const isEscape = name === "escape";
    if (isEscape) {
      key.preventDefault();
      closeModal();
      return;
    }

    if (key.ctrl && name.toLowerCase() === "p") {
      key.preventDefault();
      setPriority(nextPriority(priorityRef.current));
      return;
    }
    if (key.ctrl && name.toLowerCase() === "x") {
      key.preventDefault();
      if (fieldNow === "description") {
        if (selectionRef.current) deleteSelectedOrActive();
        else deleteActiveBlock();
      }
      return;
    }

    if (fieldNow === "description" && selectionRef.current) {
      if (enterHistoryFromLeft()) return;
      const isUp = name === "up";
      const isDown = name === "down";
      if (isReturn) {
        key.preventDefault();
        const focus = selectionRef.current.focus;
        setSelectionBoth(null);
        setPathBoth(focus);
        return;
      }
      if (isUp || isDown) {
        key.preventDefault();
        if ((key.meta || key.option) && !key.shift) {
          const moved = moveVisibleBlocks(blocksRef.current, selectedRangePaths(), isUp ? -1 : 1);
          if (moved) {
            mutateBlocks(() => moved.blocks, undefined, "Moved blocks");
            const first = moved.paths[0]!;
            const last = moved.paths[moved.paths.length - 1]!;
            setSelectionAndPath({ anchor: first, focus: last }, last);
          }
          return;
        }
        moveBlockSelection(isUp ? -1 : 1, key.shift);
        return;
      }
      if ((name === "backspace" || name === "delete") && !key.ctrl && !key.meta && !key.option) {
        key.preventDefault();
        deleteSelectedOrActive();
        return;
      }
      if (key.ctrl && (isReturn || name.toLowerCase() === "t")) {
        key.preventDefault();
        for (const p of selectedRangePaths()) toggleTodoOrCollapsedAtPath(p);
        return;
      }
      if (key.ctrl && name.toLowerCase() === "x") {
        key.preventDefault();
        deleteSelectedOrActive();
        return;
      }
      return;
    }

    const isTab = isBacktab(key);
    const isUp = name === "up";
    const isDown = name === "down";
    const isLeft = name === "left";
    const isRight = name === "right";
    const shift = key.shift;

    if (fieldNow === "description" && (key.meta || key.option || key.ctrl) && (isLeft || isRight)) {
      const next = moveLanePath(blocksRef.current, activePathRef.current, isLeft ? -1 : 1);
      if (next) {
        key.preventDefault();
        setMenuBoth(null);
        setPathBoth(next);
      }
      return;
    }

    if (fieldNow === "description" && (key.option || key.meta) && (isUp || isDown) && !key.shift && !key.ctrl) {
      key.preventDefault();
      const movedBlock = getBlockAtPath(blocksRef.current, activePathRef.current);
      const caret = textareaCaretOffset(activeTextareaRef.current, movedBlock && isTextBlock(movedBlock) ? movedBlock.text.length : 0);
      const moved = moveVisibleBlocks(blocksRef.current, [activePathRef.current], isUp ? -1 : 1);
      if (moved) {
        const newPath = moved.paths[0] ?? activePathRef.current;
        pendingCaretRef.current = { key: pathKeyOf(newPath), offset: caret };
        mutateBlocks(() => moved.blocks, undefined, "Moved block");
        setPathBoth(newPath);
      }
      return;
    }

    if (isTab) {
      key.preventDefault();
      if (fieldNow !== "description") return;
      const block = getBlockAtPath(blocksRef.current, activePathRef.current);
      if (block?.type === "code") {
        if (!shift) {
          const textarea = activeTextareaRef.current;
          if (textarea) {
            textarea.insertText("  ");
            syncDescriptionEditable(textarea);
          }
        }
        return;
      }
      const movingBlock = getBlockAtPath(blocksRef.current, activePathRef.current);
      const movingCaret = textareaCaretOffset(activeTextareaRef.current, movingBlock && isTextBlock(movingBlock) ? movingBlock.text.length : 0);
      if (!shift) {
        const result = indentBlockAtPath(blocksRef.current, activePathRef.current);
        if (result) {
          pendingCaretRef.current = { key: pathKeyOf(result.path), offset: movingCaret };
          mutateBlocks(() => result.blocks, undefined, "Indented block");
          setPathBoth(result.path);
        }
        return;
      }
      const result = outdentBlockAtPath(blocksRef.current, activePathRef.current);
      if (result) {
        pendingCaretRef.current = { key: pathKeyOf(result.path), offset: movingCaret };
        mutateBlocks(() => result.blocks, undefined, "Outdented block");
        setPathBoth(result.path);
      }
      return;
    }

    if (fieldNow === "description" && key.shift && isReturn) {
      const block = getBlockAtPath(blocksRef.current, activePathRef.current);
      if (block && isTextBlock(block)) {
        key.preventDefault();
        const textarea = activeTextareaRef.current;
        if (textarea) {
          textarea.insertText("\n");
          syncDescriptionEditable(textarea);
        }
      }
      return;
    }

    if (fieldNow === "description" && key.ctrl && (isReturn || name.toLowerCase() === "t")) {
      key.preventDefault();
      const block = getBlockAtPath(blocksRef.current, activePathRef.current);
      if (block) {
        if (block.type === "todo" || block.type === "toggle" || (block.type === "heading" && block.toggleable === true)) {
          toggleTodoOrCollapsedAtPath(activePathRef.current);
        } else if (block.type === "code") {
          const result = insertBlockAfterPath(blocksRef.current, activePathRef.current, paragraph());
          mutateBlocks(() => result.blocks, undefined, "Added block");
          setPathBoth(result.path);
        }
      }
      return;
    }

    if (fieldNow === "priority") {
      if (isLeft || isRight) {
        key.preventDefault();
        setPriority(isLeft ? previousPriority(priorityRef.current) : nextPriority(priorityRef.current));
        return;
      }
      if (isUp) {
        key.preventDefault();
        focusField("title");
        return;
      }
      if (isDown) {
        key.preventDefault();
        focusField("description");
        return;
      }
      if (isReturn) key.preventDefault();
      return;
    }

    if (fieldNow === "title") {
      if (cursorAtStart(titleInputRef.current ?? activeInputRef.current) && enterHistoryFromLeft()) return;
      if (isDown) {
        key.preventDefault();
        focusField("priority");
        return;
      }
      if (isUp) {
        key.preventDefault();
        return;
      }
      if (isReturn) {
        key.preventDefault();
        focusField("description");
      }
      return;
    }

    // Description editor
    const blocks = blocksRef.current;
    const path = activePathRef.current;
    const block = getBlockAtPath(blocks, path);
    if (!block) return;

    if (block.type === "code") {
      if (cursorAtStart(activeTextareaRef.current) && enterHistoryFromLeft()) return;
      if (isUp || isDown) {
        key.preventDefault();
        const textarea = activeTextareaRef.current;
        const lineCount = Math.max(1, block.text.split("\n").length);
        const row = textarea?.logicalCursor.row ?? 0;
        if (isUp && row > 0) {
          textarea?.moveCursorUp();
          return;
        }
        if (isDown && row < lineCount - 1) {
          textarea?.moveCursorDown();
          return;
        }
        const next = movePath(blocks, path, isUp ? -1 : 1);
        if (next) setPathBoth(next);
        else if (isDown) exitDownAtEnd(block, path);
        else if (isUp) focusField("priority");
        return;
      }
      if (name === "backspace" && block.text === "") {
        key.preventDefault();
        deleteActiveBlock();
      }
      return;
    }

    if (block.type === "image") {
      if (cursorAtStart(activeInputRef.current) && enterHistoryFromLeft()) return;
      if (isUp || isDown) {
        key.preventDefault();
        const next = movePath(blocks, path, isUp ? -1 : 1);
        if (next) setPathBoth(next);
        else if (isUp) focusField("priority");
        return;
      }
      if (isReturn) {
        key.preventDefault();
        enterInDescription();
        return;
      }
      if (name === "backspace" && block.path === "") {
        key.preventDefault();
        deleteActiveBlock();
        return;
      }
      return;
    }

    if ((!isTextBlock(block) || cursorAtStart(activeTextareaRef.current)) && enterHistoryFromLeft()) return;

    if (key.sequence === "/" || name === "/") {
      if (!key.ctrl && !key.meta && !key.option) {
        key.preventDefault();
        setMenuBoth({ mode: "slash", query: "", selected: 0 });
      }
      return;
    }

    if (isUp || isDown) {
      key.preventDefault();
      const textarea = activeTextareaRef.current;
      const lineCount = block && isTextBlock(block) ? Math.max(1, block.text.split("\n").length) : 1;
      const row = textarea?.logicalCursor.row ?? 0;
      if (isUp && row > 0) {
        textarea?.moveCursorUp();
        return;
      }
      if (isDown && row < lineCount - 1) {
        textarea?.moveCursorDown();
        return;
      }
      const next = movePath(blocks, path, isUp ? -1 : 1);
      if (next) setPathBoth(next);
      else if (isDown) exitDownAtEnd(block, path);
      else if (isUp) focusField("priority");
      return;
    }

    if (isReturn) {
      key.preventDefault();
      enterInDescription();
      return;
    }

    if (name === "backspace") {
      handleBackspaceAtStart(key, block, path);
    }
  };

  useKeyboard(handleKey);

  const MENU_BODY_ROWS = 6;
  const MENU_HEIGHT = 8;
  const { commands: menuCommands, suggestedCount: menuSuggestedCount } = menuCommandsFor(menu, recentIds);
  const menuSelected = menu ? Math.max(0, Math.min(menu.selected, Math.max(0, menuCommands.length - 1))) : 0;
  type MenuRow = { kind: "header"; label: string; key: string } | { kind: "item"; cmd: SlashCommand; index: number };
  const menuRows: MenuRow[] = [];
  if (menu) {
    let previousLabel: string | null = null;
    for (let itemIndex = 0; itemIndex < menuCommands.length; itemIndex++) {
      const cmd = menuCommands[itemIndex]!;
      const label = itemIndex < menuSuggestedCount ? "Suggested" : cmd.group ?? "Blocks";
      if (label !== previousLabel) {
        menuRows.push({ kind: "header", label, key: `header:${itemIndex}:${label}` });
        previousLabel = label;
      }
      menuRows.push({ kind: "item", cmd, index: itemIndex });
    }
  }
  const selectedRowIndex = Math.max(
    0,
    menuRows.findIndex((row) => row.kind === "item" && row.index === menuSelected),
  );
  let menuWindowStart = 0;
  if (menuRows.length > MENU_BODY_ROWS) {
    const maxStart = menuRows.length - MENU_BODY_ROWS;
    menuWindowStart = Math.max(0, Math.min(selectedRowIndex - Math.floor(MENU_BODY_ROWS / 2), maxStart));
    if (
      selectedRowIndex > 0 &&
      menuRows[selectedRowIndex]?.kind === "item" &&
      menuRows[selectedRowIndex - 1]?.kind === "header" &&
      menuWindowStart > selectedRowIndex - 1
    ) {
      menuWindowStart = selectedRowIndex - 1;
    }
    if (selectedRowIndex < menuWindowStart) menuWindowStart = selectedRowIndex;
    if (selectedRowIndex >= menuWindowStart + MENU_BODY_ROWS) menuWindowStart = selectedRowIndex - MENU_BODY_ROWS + 1;
    menuWindowStart = Math.max(0, Math.min(menuWindowStart, maxStart));
  }
  const visibleMenuRows = menuRows.slice(menuWindowStart, menuWindowStart + MENU_BODY_ROWS);
  const menuHasUp = menuWindowStart > 0;
  const menuHasDown = menuWindowStart + MENU_BODY_ROWS < menuRows.length;
  const menuFooterText = [menuHasUp ? "↑ more" : null, menuHasDown ? "↓ more" : null].filter(Boolean).join("  ");
  const menuLineCount = MENU_HEIGHT;

  const isCollapsibleActive =
    field === "description" &&
    (currentBlock?.type === "toggle" || (currentBlock?.type === "heading" && currentBlock.toggleable === true));

  const footerHint = menu
    ? menu.mode === "language"
      ? "↑↓ select · Enter set · Esc close"
      : "↑↓ select · Enter insert · Esc close"
    : field === "description" && blockSelection
      ? "↑↓ select · Shift+↑↓ range · Alt+↑↓ move · Enter edit · Esc close"
      : isCodeActive
        ? "Enter newline · Ctrl+L language · Ctrl+X del · Esc close"
        : isImageActive
          ? "Enter block · Ctrl+X del · Esc close"
          : field === "description"
            ? isTodoActive
              ? "Enter block · / menu · Ctrl+T toggle · Ctrl+X del · Esc close"
              : isCollapsibleActive
                ? "Enter block · / menu · Ctrl+Enter toggle · Ctrl+X del · Esc close"
                : "Enter block · / menu · Ctrl+X del · Esc close"
            : "Esc close";

  useEffect(() => {
    onHintChange(footerHint);
  }, [footerHint, onHintChange]);

  let menuLeft = 2;
  let menuTop = 2;
  let menuWidth = Math.max(24, Math.min(58, width - 8));
  if (menu) {
    const activeRect = activeBlockRef.current;
    const rootRect = rootRef.current;
    if (activeRect && rootRect) {
      menuWidth = Math.max(20, Math.trunc(activeRect.width));
      menuLeft = Math.max(0, Math.trunc(activeRect.x - rootRect.x));
      const activeTop = activeRect.y - rootRect.y;
      menuTop = Math.max(0, activeTop - MENU_HEIGHT);
    }
  }

  const selectedPathsForRender = blockSelection ? selectedRangePaths() : [];
  const selectionPathKeys = new Set(selectedPathsForRender.map((p) => pathKeyOf(p)));

  function toggleCollapsedAtPath(path: BlockPath) {
    const block = getBlockAtPath(blocksRef.current, path);
    const collapsed = block && "collapsed" in block ? block.collapsed === true : false;
    mutateBlocks(
      (blocks) => toggleBlockCollapsedAtPath(blocks, path),
      undefined,
      collapsed ? "Expanded block" : "Collapsed block",
    );
  }

  function renderTextRow(
    block: EditableTextBlock,
    path: BlockPath,
    numberedIndex: number | undefined,
    options: { marginBottom?: number; childrenBelow?: boolean; containerBox?: boolean } = {},
  ): ReactNode {
    const key = pathKeyOf(path);
    const active = samePath(activePath, path);
    const editing = field === "description" && active && blockSelection === null;
    const selected = selectionPathKeys.has(key);
    const color = textColorFor(block);
    const attrs = attributesFor(block);
    const children = childrenOf(block);
    const collapsed = block.type === "toggle" || (block.type === "heading" && block.toggleable === true) ? block.collapsed === true : false;

    let prefixNode: ReactNode = null;
    if (block.type === "todo") {
      prefixNode = (
        <box
          id={`todo-check:${key}`}
          onMouseDown={(event) => {
            event.stopPropagation();
            handleToggleTodo(path);
            activateBlock(path);
          }}
        >
          <text fg={block.checked ? theme.green : theme.subtext} selectable={false}>
            {block.checked ? "[x] " : "[ ] "}
          </text>
        </box>
      );
    } else if ((block.type === "toggle" || (block.type === "heading" && block.toggleable === true)) && true) {
      prefixNode = (
        <box
          id={`toggle-arrow:${key}`}
          onMouseDown={(event) => {
            event.stopPropagation();
            toggleCollapsedAtPath(path);
          }}
        >
          <text fg={block.type === "heading" ? headingColor(block.level) : theme.accent} selectable={false}>
            {collapsed ? "▸ " : "▾ "}
          </text>
        </box>
      );
    } else if (block.type === "bulleted") {
      prefixNode = (
        <text fg={theme.accent} selectable={false}>
          {"• "}
        </text>
      );
    } else if (block.type === "numbered") {
      prefixNode = (
        <text fg={theme.dim} selectable={false}>
          {`${numberedIndex ?? 1}. `}
        </text>
      );
    }

    const lineCount = Math.max(1, block.text.split("\n").length);
    const defaultMarginBottom =
      block.type === "quote" || block.type === "bulleted" || block.type === "numbered" || block.type === "todo"
        ? 0
        : 1;
    const marginBottom =
      options.marginBottom ?? (children.length > 0 && canHostChildren(block) && !collapsed ? 0 : defaultMarginBottom);
    const isQuote = block.type === "quote" && !options.containerBox;

    return (
      <box
        key={block.id}
        id={`block:${key}`}
        ref={active ? activeBlockRef : undefined}
        flexDirection="row"
        alignItems="flex-start"
        flexShrink={0}
        width="100%"
        marginBottom={marginBottom}
        paddingLeft={1}
        paddingRight={1}
        border={isQuote ? ["left"] : undefined}
        borderColor={isQuote ? (editing ? theme.accent : theme.border) : undefined}
        backgroundColor={
          options.containerBox ? undefined : selected ? theme.selectionBg : editing ? theme.inputFocusBg : undefined
        }
        onMouseDown={(event) => {
          event.stopPropagation();
          activateBlock(path);
        }}
      >
        {prefixNode}
        {editing ? (
          <textarea
            ref={(element) => {
              activeTextareaRef.current = element;
            }}
            initialValue={block.text}
            onContentChange={() => {
              if (programmaticTextRef.current) return;
              const textarea = activeTextareaRef.current;
              if (textarea) handleTextInput(path, textarea.plainText);
            }}
            focused={enabled}
            placeholder={placeholderFor(block)}
            height={lineCount}
            flexGrow={1}
            flexBasis={0}
            minWidth={0}
            wrapMode="none"
            scrollMargin={0}
            backgroundColor="transparent"
            focusedBackgroundColor="transparent"
            textColor={color}
            focusedTextColor={color}
            placeholderColor={theme.dim}
            cursorColor={theme.accent}
            attributes={attrs}
          />
        ) : block.text === "" ? (
          <text fg={theme.text} selectable={false} flexGrow={1} flexShrink={1} minWidth={0}>
            {" "}
          </text>
        ) : (
          <text
            fg={color}
            attributes={attrs}
            wrapMode="word"
            selectable={false}
            flexGrow={1}
            flexShrink={1}
            minWidth={0}
          >
            {renderInlineMarkdown(block.text, color)}
          </text>
        )}
      </box>
    );
  }

  function renderChildren(children: Block[], parentPath: BlockPath, spaceTop = false): ReactNode {
    if (children.length === 0) return null;
    return (
      <box flexDirection="column" width="100%" paddingLeft={2} marginTop={spaceTop ? 1 : undefined}>
        {renderBlockList(children, (childIndex) => [...parentPath, childIndex])}
      </box>
    );
  }

  function renderTextBlockWithChildren(block: EditableTextBlock, path: BlockPath, numberedIndex: number | undefined, nextIsQuote: boolean): ReactNode {
    const children = childrenOf(block);
    const collapsed = block.type === "toggle" || (block.type === "heading" && block.toggleable === true) ? block.collapsed === true : false;
    const isToggleLike = block.type === "toggle" || (block.type === "heading" && block.toggleable === true);
    const marginBottomOverride =
      block.type === "quote" && children.length === 0 && !collapsed ? (nextIsQuote ? 0 : 1) : undefined;
    const row = renderTextRow(block, path, numberedIndex, {
      marginBottom: marginBottomOverride,
      childrenBelow: children.length > 0,
    });
    if (!isToggleLike) {
      if (children.length === 0 || !canHostChildren(block)) return row;
      return (
        <Fragment key={block.id}>
          {row}
          {renderChildren(children, path)}
        </Fragment>
      );
    }
    if (children.length === 0 || collapsed) return row;
    return (
      <Fragment key={block.id}>
        {row}
        {renderChildren(children, path, true)}
      </Fragment>
    );
  }

  function renderCalloutBlock(block: CalloutBlock, path: BlockPath): ReactNode {
    const key = pathKeyOf(path);
    const active = samePath(activePath, path);
    const editing = field === "description" && active && blockSelection === null;
    const selected = selectionPathKeys.has(key);
    const children = childrenOf(block);
    return (
      <box
        key={block.id}
        id={`callout:${key}`}
        width="100%"
        flexShrink={0}
        flexDirection="column"
        marginBottom={1}
        border={["left"]}
        borderColor={active ? theme.accent : theme.border}
        backgroundColor={selected ? theme.selectionBg : editing ? theme.inputFocusBg : theme.inputBg}
      >
        <box flexDirection="row" alignItems="flex-start" flexShrink={0} width="100%">
          {renderCalloutText(block, path, editing, selected, active)}
        </box>
        {children.length > 0 ? (
          <box flexDirection="column" width="100%" paddingLeft={2} paddingBottom={1} marginTop={1}>
            {renderBlockList(children, (childIndex) => [...path, childIndex])}
          </box>
        ) : null}
      </box>
    );
  }

  function renderCalloutText(block: CalloutBlock, path: BlockPath, editing: boolean, _selected: boolean, _active: boolean): ReactNode {
    const key = pathKeyOf(path);
    const color = textColorFor(block);
    const lineCount = Math.max(1, block.text.split("\n").length);
    return (
      <box
        id={`block:${key}`}
        ref={samePath(activePath, path) ? activeBlockRef : undefined}
        flexDirection="row"
        alignItems="flex-start"
        flexGrow={1}
        flexBasis={0}
        minWidth={0}
        paddingLeft={1}
        paddingRight={1}
        onMouseDown={(event) => {
          event.stopPropagation();
          activateBlock(path);
        }}
      >
        {editing ? (
          <textarea
            ref={(element) => {
              activeTextareaRef.current = element;
            }}
            initialValue={block.text}
            onContentChange={() => {
              if (programmaticTextRef.current) return;
              const textarea = activeTextareaRef.current;
              if (textarea) handleTextInput(path, textarea.plainText);
            }}
            focused={enabled}
            placeholder={placeholderFor(block)}
            height={lineCount}
            flexGrow={1}
            flexBasis={0}
            minWidth={0}
            wrapMode="none"
            scrollMargin={0}
            backgroundColor="transparent"
            focusedBackgroundColor="transparent"
            textColor={color}
            focusedTextColor={color}
            placeholderColor={theme.dim}
            cursorColor={theme.accent}
          />
        ) : block.text === "" ? (
          <text fg={theme.text} selectable={false} flexGrow={1}>
            {" "}
          </text>
        ) : (
          <text fg={color} wrapMode="word" selectable={false} flexGrow={1} flexShrink={1} minWidth={0}>
            {renderInlineMarkdown(block.text, color)}
          </text>
        )}
      </box>
    );
  }

  function renderCodeBlock(block: Extract<Block, { type: "code" }>, path: BlockPath): ReactNode {
    const key = pathKeyOf(path);
    const active = samePath(activePath, path);
    const editing = field === "description" && active && blockSelection === null;
    const selected = selectionPathKeys.has(key);
    const highlight = getCodeHighlight(block.text, block.language);
    const chosenLanguage = block.language || highlight.detected;
    const displayLanguage = chosenLanguage ? displayLanguageName(chosenLanguage) : editing ? "Auto" : "";
    const lineCount = block.text.split("\n").length;
    const textareaHeight = Math.max(3, Math.min(9, lineCount + 1));
    const codeNodes: ReactNode[] = [];
    if (!editing) {
      highlight.runs.forEach((run, index) => {
        const style = run.style ? CODE_SYNTAX_STYLES[run.style] : undefined;
        if (!style) {
          codeNodes.push(run.text);
          return;
        }
        codeNodes.push(
          <span key={index} fg={style.fg} attributes={codeStyleAttributes(style)}>
            {run.text}
          </span>,
        );
      });
    }
    return (
      <box
        key={block.id}
        id={`block:${key}`}
        ref={active ? activeBlockRef : undefined}
        flexDirection="column"
        flexShrink={0}
        width="100%"
        marginBottom={1}
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={selected ? theme.selectionBg : editing ? theme.inputFocusBg : theme.codeBg}
        border={["left"]}
        borderColor={editing ? theme.accent : theme.border}
        onMouseDown={(event) => {
          event.stopPropagation();
          activateBlock(path);
        }}
      >
        <box
          flexDirection="row"
          alignItems="center"
          height={1}
          width="100%"
          onMouseDown={(event) => {
            event.stopPropagation();
            activateBlock(path);
            setMenuBoth({ mode: "language", query: "", selected: 0 });
          }}
        >
          {displayLanguage ? (
            <text fg={theme.dim} selectable={false}>
              {displayLanguage}
            </text>
          ) : null}
        </box>
        {editing ? (
          <textarea
            ref={(element) => {
              activeTextareaRef.current = element;
            }}
            initialValue={block.text}
            onContentChange={() => {
              if (programmaticTextRef.current) return;
              const textarea = activeTextareaRef.current;
              if (textarea) handleTextInput(path, textarea.plainText);
            }}
            onCursorChange={() => clampTextareaViewport(activeTextareaRef.current)}
            focused={enabled}
            placeholder="Code"
            width="100%"
            height={textareaHeight}
            wrapMode="word"
            scrollMargin={0}
            backgroundColor="transparent"
            focusedBackgroundColor="transparent"
            syntaxStyle={syntaxStyle}
            textColor={theme.text}
            focusedTextColor={theme.text}
            placeholderColor={theme.dim}
            cursorColor={theme.accent}
          />
        ) : block.text === "" ? (
          <text fg={theme.dim} wrapMode="word" selectable={false}>
            {" "}
          </text>
        ) : (
          <text fg={theme.text} wrapMode="word" selectable={false}>
            {codeNodes}
          </text>
        )}
      </box>
    );
  }

  function renderDivider(block: Extract<Block, { type: "divider" }>, path: BlockPath): ReactNode {
    const key = pathKeyOf(path);
    const active = samePath(activePath, path);
    const editing = field === "description" && active && blockSelection === null;
    const selected = selectionPathKeys.has(key);
    return (
      <box
        key={block.id}
        id={`block:${key}`}
        ref={active ? activeBlockRef : undefined}
        height={1}
        flexShrink={0}
        width="100%"
        marginBottom={1}
        paddingLeft={1}
        paddingRight={1}
        overflow="hidden"
        backgroundColor={selected ? theme.selectionBg : editing ? theme.inputFocusBg : undefined}
        onMouseDown={(event) => {
          event.stopPropagation();
          activateBlock(path);
        }}
      >
        <text fg={editing ? theme.accent : theme.border} wrapMode="none" selectable={false}>
          {"─".repeat(Math.max(8, width - 8))}
          {editing ? "  divider · Enter adds text · Backspace deletes" : ""}
        </text>
      </box>
    );
  }

  function renderImageBlock(block: ImageBlock, path: BlockPath): ReactNode {
    const key = pathKeyOf(path);
    const active = samePath(activePath, path);
    const editing = field === "description" && active && blockSelection === null;
    const selected = selectionPathKeys.has(key);
    const resolved = resolveImageSource(block.path);
    const previewWidth = Math.max(20, Math.min(46, width - 18));
    const previewHeight = Math.max(6, Math.min(12, Math.ceil(previewWidth * 0.27)));
    const caption = block.alt?.trim() || (block.path.trim() !== "" ? (block.path.split(/[\\/]/).pop() ?? block.path) : "");
    return (
      <box
        key={block.id}
        id={`block:${key}`}
        ref={active ? activeBlockRef : undefined}
        flexDirection="column"
        flexShrink={0}
        width="100%"
        marginBottom={1}
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={selected ? theme.selectionBg : editing ? theme.inputFocusBg : undefined}
        onMouseDown={(event) => {
          event.stopPropagation();
          activateBlock(path);
        }}
      >
        {editing ? (
          <box height={1} width="100%" marginBottom={1} backgroundColor={theme.inputFocusBg}>
            <input
              ref={(element) => {
                activeInputRef.current = element;
              }}
              value={block.path}
              onInput={(value) => handleImagePathInput(path, value)}
              onSizeChange={() => snapInputCursorToEnd(activeInputRef.current)}
              focused={enabled}
              scrollMargin={0}
              placeholder="Image path or URL (png, jpg, webp, gif)"
              width="100%"
              backgroundColor={theme.inputFocusBg}
              focusedBackgroundColor={theme.inputFocusBg}
              textColor={theme.text}
              placeholderColor={theme.dim}
              cursorColor={theme.accent}
              maxLength={500}
            />
          </box>
        ) : null}
        {block.path.trim() === "" ? (
          <box height={1}>
            <text fg={theme.dim} attributes={TextAttributes.ITALIC} selectable={false}>
              {editing ? "Type or paste an image path above, then press Enter" : "Empty image block"}
            </text>
          </box>
        ) : !resolved.exists ? (
          <box height={1}>
            <text fg={theme.red} wrapMode="word" selectable={false}>
              {`Image not found: ${block.path}`}
            </text>
          </box>
        ) : (
          <ImagePreview
            key={resolved.source}
            id={`image-preview:${key}`}
            source={resolved.source}
            width={previewWidth}
            height={previewHeight}
          />
        )}
        {block.path.trim() !== "" && caption ? (
          <box height={1}>
            <text fg={theme.dim} wrapMode="none" selectable={false}>
              {caption}
            </text>
          </box>
        ) : null}
      </box>
    );
  }

  function renderColumns(block: ColumnsBlock, path: BlockPath): ReactNode {
    const key = pathKeyOf(path);
    const active = samePath(activePath, path) || isPathPrefix(path, activePath);
    const activeLane = (() => {
      if (!isPathPrefix(path, activePath) || activePath.length <= path.length + 1) return -1;
      return activePath[path.length] ?? -1;
    })();
    return (
      <box
        key={block.id}
        id={`block:${key}`}
        ref={active && activePath.length === path.length ? activeBlockRef : undefined}
        flexDirection="row"
        width="100%"
        flexShrink={0}
        marginBottom={1}
        alignItems="stretch"
        onMouseDown={(event) => {
          event.stopPropagation();
          activateBlock([...path, 0, 0]);
        }}
      >
        {block.columns.map((lane, laneIndex) => (
          <Fragment key={laneIndex}>
            {laneIndex > 0 ? (
              <box
                width={1}
                flexShrink={0}
                backgroundColor={activeLane === laneIndex || activeLane === laneIndex - 1 ? theme.accent : theme.borderDim}
              />
            ) : null}
            <box
              flexGrow={1}
              flexBasis={0}
              minWidth={0}
              flexDirection="column"
              paddingLeft={1}
              paddingRight={1}
              onMouseDown={(event) => {
                event.stopPropagation();
                activateBlock([...path, laneIndex, 0]);
              }}
            >
              {renderBlockList(lane, (subIndex) => [...path, laneIndex, subIndex])}
            </box>
          </Fragment>
        ))}
      </box>
    );
  }

  function renderBlock(block: Block, path: BlockPath, numberedIndex: number | undefined, nextIsQuote: boolean): ReactNode {
    if (block.type === "columns") return renderColumns(block, path);
    if (block.type === "code") return renderCodeBlock(block, path);
    if (block.type === "divider") return renderDivider(block, path);
    if (block.type === "image") return renderImageBlock(block, path);
    if (block.type === "callout") return renderCalloutBlock(block, path);
    return renderTextBlockWithChildren(block, path, numberedIndex, nextIsQuote);
  }

  function renderBlockList(blocks: Block[], makePath: (index: number) => BlockPath): ReactNode[] {
    const nodes: ReactNode[] = [];
    let numberedCount = 0;
    for (let index = 0; index < blocks.length; index++) {
      const block = blocks[index]!;
      if (block.type === "numbered") numberedCount += 1;
      else numberedCount = 0;
      const path = makePath(index);
      const next = blocks[index + 1];
      const nextIsQuote = next?.type === "quote" && childrenOf(next).length === 0;
      const node = renderBlock(block, path, block.type === "numbered" ? numberedCount : undefined, nextIsQuote);
      nodes.push(<Fragment key={block.id}>{node}</Fragment>);
    }
    return nodes;
  }

  return (
    <box ref={rootRef} width="100%" height="100%" flexDirection="column" backgroundColor={theme.bg}>
      <box flexDirection="column" flexGrow={1} minHeight={0} paddingLeft={2} paddingRight={2} paddingTop={1} paddingBottom={1}>
        <box
          flexShrink={0}
          height={1}
          onMouseDown={() => focusField("title")}
          backgroundColor={field === "title" ? theme.inputFocusBg : theme.inputBg}
          paddingLeft={1}
          paddingRight={1}
        >
          <input
            ref={(element) => {
              titleInputRef.current = element;
            }}
            value={task.title}
            onInput={(value) => onUpdate({ title: value })}
            onSizeChange={() => snapInputCursorToEnd(titleInputRef.current)}
            focused={enabled && field === "title"}
            scrollMargin={0}
            placeholder="Untitled task"
            width="100%"
            backgroundColor="transparent"
            focusedBackgroundColor="transparent"
            textColor={theme.text}
            placeholderColor={theme.dim}
            cursorColor={theme.accent}
            maxLength={200}
          />
        </box>

        <box
          flexShrink={0}
          height={1}
          flexDirection="row"
          alignItems="center"
          columnGap={1}
          marginTop={1}
          backgroundColor={field === "priority" ? theme.inputFocusBg : undefined}
          onMouseDown={(event) => {
            event.stopPropagation();
            focusField("priority");
          }}
        >
          <text fg={field === "priority" ? theme.accent : theme.dim} width={10} selectable={false}>
            Priority
          </text>
          {PRIORITIES.map((p) => {
            const active = task.priority === p.id;
            return (
              <box
                key={p.id}
                backgroundColor={active ? p.color : theme.card}
                paddingLeft={1}
                paddingRight={1}
                onMouseDown={(event) => {
                  event.stopPropagation();
                  focusField("priority");
                  setPriority(p.id);
                }}
              >
                <text fg={active ? theme.bg : theme.subtext} attributes={active ? TextAttributes.BOLD : 0} selectable={false}>
                  {p.label}
                </text>
              </box>
            );
          })}
        </box>

        <box flexShrink={0} height={1} marginTop={1}>
          <text fg={theme.borderDim} wrapMode="none" selectable={false}>
            {"─".repeat(Math.max(8, width - 8))}
          </text>
        </box>

        <box flexGrow={1} minHeight={0} width="100%" marginTop={1} position="relative">
          <scrollbox
            ref={(element) => {
              descScrollRef.current = element;
            }}
            flexGrow={1}
            minHeight={0}
            width="100%"
            focusable={false}
            viewportCulling={false}
            contentOptions={{ paddingTop: 1, paddingBottom: 1, paddingRight: 2 }}
            verticalScrollbarOptions={{ visible: false, showArrows: false }}
          >
            {renderBlockList(task.blocks, (index) => [index])}
          </scrollbox>
          {descScrollMetrics.overflow ? (
            <box
              id="desc-scrollbar"
              position="absolute"
              right={0}
              top={descScrollMetrics.thumbTop}
              width={1}
              height={descScrollMetrics.thumbHeight}
              zIndex={5}
            >
              <text fg={theme.borderActive} selectable={false} wrapMode="none">
                {Array.from({ length: descScrollMetrics.thumbHeight }, () => "▐").join("\n")}
              </text>
            </box>
          ) : null}
        </box>
      </box>

      {menu ? (
        <box
          id="slash-menu"
          position="absolute"
          left={menuLeft}
          top={menuTop}
          width={menuWidth}
          height={menuLineCount}
          zIndex={30}
          flexDirection="column"
          backgroundColor={theme.inputFocusBg}
          overflow="hidden"
        >
          <box height={1} paddingLeft={1} paddingRight={1} flexDirection="row">
            <text fg={menu.query ? theme.text : theme.subtext} flexGrow={1} wrapMode="none" selectable={false}>
              {menu.mode === "slash"
                ? menu.query
                  ? `/${menu.query}`
                  : "Insert block"
                : menu.mode === "turn"
                  ? menu.query
                    ? `Turn into /${menu.query}`
                    : "Turn into"
                  : menu.mode === "language"
                    ? menu.query
                      ? `Code language /${menu.query}`
                      : "Code language"
                    : menu.query
                      ? `Block actions /${menu.query}`
                      : "Block actions"}
            </text>
            <text fg={theme.dim} wrapMode="none" selectable={false}>
              {menuCommands.length > 0 ? `${menuSelected + 1}/${menuCommands.length}` : "0/0"}
            </text>
          </box>
          {menuCommands.length === 0 ? (
            <box height={1} paddingLeft={1} paddingRight={1}>
              <text fg={theme.dim} wrapMode="none" selectable={false}>
                {menu.mode === "language" ? "No matching languages" : "No matching blocks"}
              </text>
            </box>
          ) : (
            visibleMenuRows.map((row) => {
              if (row.kind === "header") {
                return (
                  <box key={row.key} height={1} paddingLeft={1} paddingRight={1}>
                    <text fg={theme.dim} wrapMode="none" selectable={false}>
                      {row.label}
                    </text>
                  </box>
                );
              }
              const cmd = row.cmd;
              const selected = row.index === menuSelected;
              const title = cmd.title.padEnd(15).slice(0, 15);
              return (
                <box
                  key={cmd.id}
                  height={1}
                  paddingLeft={1}
                  paddingRight={1}
                  backgroundColor={selected ? theme.accent : undefined}
                  flexDirection="row"
                  onMouseDown={(event) => {
                    event.stopPropagation();
                    applyCommand(cmd);
                  }}
                >
                  <text fg={selected ? theme.bg : theme.subtext} width={4} wrapMode="none" selectable={false}>
                    {cmd.icon.slice(0, 3)}
                  </text>
                  <text
                    fg={selected ? theme.bg : theme.text}
                    attributes={selected ? TextAttributes.BOLD : 0}
                    width={16}
                    wrapMode="none"
                    selectable={false}
                  >
                    {title}
                  </text>
                  <text fg={selected ? theme.bg : theme.dim} wrapMode="none" selectable={false} flexGrow={1}>
                    {cmd.description}
                  </text>
                </box>
              );
            })
          )}
          <box flexGrow={1} />
          <box height={1} paddingLeft={1} paddingRight={1}>
            <text fg={theme.dim} wrapMode="none" selectable={false}>
              {menuFooterText || " "}
            </text>
          </box>
        </box>
      ) : null}
    </box>
  );
}

interface ImagePreviewProps {
  id: string;
  source: string;
  width: number;
  height: number;
}

function ImagePreview({ id, source, width, height }: ImagePreviewProps) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <box id={`${id}:error`} height={1}>
        <text fg={theme.red} wrapMode="word" selectable={false}>
          {`Failed to load image: ${source}`}
        </text>
      </box>
    );
  }
  return (
    <box id={id} width={width} height={height} flexShrink={0} overflow="hidden" backgroundColor={theme.panelAlt}>
      <image
        id={`${id}:image`}
        source={source}
        fit="fit"
        protocol="auto"
        style={{ width, height }}
        onError={() => setFailed(true)}
      />
    </box>
  );
}
