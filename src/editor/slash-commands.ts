import {
  bulleted,
  callout,
  code,
  divider,
  heading,
  numbered,
  paragraph,
  quote,
  todo,
  toggle as makeToggle,
  toggleHeading,
} from "../model/blocks.ts";
import { canHostChildren, isTextBlock } from "../model/types.ts";
import type { Block, HeadingBlock } from "../model/types.ts";
import {
  childrenOf,
  cloneBlockWithNewIds,
  deleteBlockAtPath,
  getBlockAtPath,
  insertBlockAfterPath,
  replaceBlockAtPath,
  transformBlockAtPath,
} from "./block-tree.ts";
import type { BlockPath } from "./block-tree.ts";

export interface SlashContext {
  blocks: Block[];
  path: BlockPath;
  paths?: BlockPath[];
}

export interface SlashResult {
  blocks: Block[];
  path: BlockPath;
  paths?: BlockPath[];
  openMenu?: "turn" | "actions";
}

export interface SlashCommand {
  id: string;
  title: string;
  description: string;
  icon: string;
  keywords: string[];
  group?: string;
  run(ctx: SlashContext): SlashResult;
}

function textOf(block: Block | null): string {
  if (!block || !isTextBlock(block)) return "";
  return block.text;
}

function convertBlock(
  ctx: SlashContext,
  make: (text: string, id: string, current: Block, children: Block[]) => Block,
): SlashResult {
  const { blocks, path } = ctx;
  const current = getBlockAtPath(blocks, path);
  if (!current) return { blocks, path };
  const children = childrenOf(current);
  const text = textOf(current);
  const built = make(text, current.id, current, children);
  const hosts = canHostChildren(built);
  const nextBlock: Block = hosts ? ({ ...built, children } as Block) : built;
  let next = replaceBlockAtPath(blocks, path, nextBlock);
  if (!hosts && children.length > 0) {
    // A leaf target cannot hold children; lift them out after the converted block.
    let insertPath = path;
    for (const child of children) {
      const inserted = insertBlockAfterPath(next, insertPath, child);
      next = inserted.blocks;
      insertPath = inserted.path;
    }
  }
  return { blocks: next, path };
}

const convert = (ctx: SlashContext, make: (text: string, id: string) => Block): SlashResult =>
  convertBlock(ctx, (text, id) => make(text, id));

const builtInCommands: SlashCommand[] = [
  {
    id: "paragraph",
    title: "Text",
    description: "Plain paragraph",
    icon: "T",
    keywords: ["text", "paragraph", "plain", "body"],
    group: "Basic blocks",
    run: (ctx) => convert(ctx, (text, id) => ({ ...paragraph(text), id })),
  },
  {
    id: "heading1",
    title: "Heading 1",
    description: "Large section heading",
    icon: "H1",
    keywords: ["h1", "heading", "title", "big"],
    group: "Basic blocks",
    run: (ctx) => convert(ctx, (text, id) => ({ ...heading(1, text), id })),
  },
  {
    id: "heading2",
    title: "Heading 2",
    description: "Medium section heading",
    icon: "H2",
    keywords: ["h2", "heading", "subtitle"],
    group: "Basic blocks",
    run: (ctx) => convert(ctx, (text, id) => ({ ...heading(2, text), id })),
  },
  {
    id: "heading3",
    title: "Heading 3",
    description: "Small section heading",
    icon: "H3",
    keywords: ["h3", "heading"],
    group: "Basic blocks",
    run: (ctx) => convert(ctx, (text, id) => ({ ...heading(3, text), id })),
  },
  {
    id: "toggleHeading1",
    title: "Toggle H1",
    description: "Collapsible heading 1",
    icon: "▸H1",
    keywords: ["toggle heading", "collapsible", "h1"],
    group: "Basic blocks",
    run: (ctx) =>
      convertBlock(ctx, (text, id, current) => ({ ...toggleHeading(1, text), id, ...((current.type === "heading" || current.type === "toggle") && current.collapsed ? { collapsed: true } : {}) })),
  },
  {
    id: "toggleHeading2",
    title: "Toggle H2",
    description: "Collapsible heading 2",
    icon: "▸H2",
    keywords: ["toggle heading", "collapsible", "h2"],
    group: "Basic blocks",
    run: (ctx) =>
      convertBlock(ctx, (text, id, current) => ({ ...toggleHeading(2, text), id, ...((current.type === "heading" || current.type === "toggle") && current.collapsed ? { collapsed: true } : {}) })),
  },
  {
    id: "toggleHeading3",
    title: "Toggle H3",
    description: "Collapsible heading 3",
    icon: "▸H3",
    keywords: ["toggle heading", "collapsible", "h3"],
    group: "Basic blocks",
    run: (ctx) =>
      convertBlock(ctx, (text, id, current) => ({ ...toggleHeading(3, text), id, ...((current.type === "heading" || current.type === "toggle") && current.collapsed ? { collapsed: true } : {}) })),
  },
  {
    id: "bulleted",
    title: "Bulleted list",
    description: "Simple unordered list",
    icon: "•",
    keywords: ["bullet", "list", "ul", "unordered"],
    group: "Basic blocks",
    run: (ctx) => convert(ctx, (text, id) => ({ ...bulleted(text), id })),
  },
  {
    id: "numbered",
    title: "Numbered list",
    description: "Ordered list with numbers",
    icon: "1.",
    keywords: ["number", "numbered", "list", "ol", "ordered"],
    group: "Basic blocks",
    run: (ctx) => convert(ctx, (text, id) => ({ ...numbered(text), id })),
  },
  {
    id: "todo",
    title: "To-do list",
    description: "Track tasks with checkboxes",
    icon: "[v]",
    keywords: ["todo", "task", "checkbox", "check", "checklist"],
    group: "Basic blocks",
    run: (ctx) => convert(ctx, (text, id) => ({ ...todo(false, text), id })),
  },
  {
    id: "toggle",
    title: "Toggle list",
    description: "Collapsible container with children",
    icon: "▸",
    keywords: ["toggle", "collapse", "collapse list", "details"],
    group: "Basic blocks",
    run: (ctx) => convertBlock(ctx, (text, id, current) => ({ ...makeToggle(text, (current.type === "heading" || current.type === "toggle") && current.collapsed === true), id })),
  },
  {
    id: "callout",
    title: "Callout",
    description: "Highlighted callout block",
    icon: "!",
    keywords: ["callout", "note", "tip", "highlight"],
    group: "Basic blocks",
    run: (ctx) =>
      convertBlock(ctx, (text, id, current) => {
        const icon = current.type === "callout" ? current.icon ?? "▸" : "▸";
        return { ...callout(text, icon), id };
      }),
  },
  {
    id: "quote",
    title: "Quote",
    description: "Capture a quotation",
    icon: ">",
    keywords: ["quote", "blockquote", "citation"],
    group: "Basic blocks",
    run: (ctx) => convert(ctx, (text, id) => ({ ...quote(text), id })),
  },
  {
    id: "code",
    title: "Code block",
    description: "Snippet with monospace style",
    icon: "</>",
    keywords: ["code", "snippet", "pre", "monospace"],
    group: "Basic blocks",
    run: (ctx) => {
      const current = getBlockAtPath(ctx.blocks, ctx.path);
      const language = current?.type === "code" ? current.language : undefined;
      return convert(ctx, (text, id) => ({ ...code(text, language), id }));
    },
  },
  {
    id: "divider",
    title: "Divider",
    description: "Visual separator line",
    icon: "—",
    keywords: ["divider", "line", "separator", "hr", "rule"],
    group: "Basic blocks",
    run: ({ blocks, path }) => {
      const current = getBlockAtPath(blocks, path);
      if (!current) return { blocks, path };
      if (isTextBlock(current) && current.text.trim() !== "") {
        const step1 = insertBlockAfterPath(blocks, path, divider());
        return insertBlockAfterPath(step1.blocks, step1.path, paragraph());
      }
      const replaced = replaceBlockAtPath(blocks, path, divider());
      return insertBlockAfterPath(replaced, path, paragraph());
    },
  },
  {
    id: "turn",
    title: "Turn into",
    description: "Convert this block to another type",
    icon: "↻",
    keywords: ["turn", "convert", "change type", "transform"],
    group: "Actions",
    run: ({ blocks, path }) => ({ blocks, path, openMenu: "turn" }),
  },
  {
    id: "duplicate",
    title: "Duplicate block",
    description: "Duplicate the current block",
    icon: "⧉",
    keywords: ["duplicate", "copy", "clone"],
    group: "Actions",
    run: ({ blocks, path }) => {
      const current = getBlockAtPath(blocks, path);
      if (!current) return { blocks, path };
      const inserted = insertBlockAfterPath(blocks, path, cloneBlockWithNewIds(current));
      return { blocks: inserted.blocks, path: inserted.path };
    },
  },
  {
    id: "delete",
    title: "Delete block",
    description: "Delete the current block",
    icon: "×",
    keywords: ["delete", "remove", "trash"],
    group: "Actions",
    run: ({ blocks, path }) => {
      const result = deleteBlockAtPath(blocks, path);
      return { blocks: result.blocks, path: result.path };
    },
  },
];

const registry: SlashCommand[] = [...builtInCommands];

/** Register a custom slash command. Returns an unregister function. */
export function registerSlashCommand(command: SlashCommand): () => void {
  registry.push(command);
  return () => {
    const index = registry.indexOf(command);
    if (index !== -1) registry.splice(index, 1);
  };
}

export function getSlashCommands(): SlashCommand[] {
  return [...registry];
}

export function filterSlashCommands(query: string, commands: SlashCommand[] = registry): SlashCommand[] {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return [...commands];
  return commands.filter((cmd) => {
    const haystack = `${cmd.title} ${cmd.id} ${cmd.description} ${cmd.keywords.join(" ")}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

export function getSlashCommand(id: string, commands: SlashCommand[] = registry): SlashCommand | undefined {
  return commands.find((cmd) => cmd.id === id);
}

/** Commands shown in the Turn-into picker / block action menu. */
export function getTurnCommands(): SlashCommand[] {
  return getSlashCommands().filter((cmd) =>
    [
      "paragraph",
      "heading1",
      "heading2",
      "heading3",
      "toggleHeading1",
      "toggleHeading2",
      "toggleHeading3",
      "bulleted",
      "numbered",
      "todo",
      "toggle",
      "callout",
      "quote",
      "code",
    ].includes(cmd.id),
  );
}

export function getActionCommands(): SlashCommand[] {
  return getSlashCommands().filter((cmd) => cmd.id === "duplicate" || cmd.id === "delete");
}

/** Apply a conversion command to every selected block (or just the current one). */
export function convertPathsToCommand(blocks: Block[], paths: BlockPath[], command: SlashCommand): TreeResultBlocks {
  const targets = paths.length > 0 ? paths : [[]];
  let next = blocks;
  let path = targets[0] ?? [0];
  // Apply from last to first so earlier paths remain valid; conversion preserves indices.
  const ordered = [...targets].sort((a, b) => {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const av = a[i] ?? -1;
      const bv = b[i] ?? -1;
      if (av !== bv) return bv - av;
    }
    return 0;
  });
  for (const target of ordered) {
    if (!getBlockAtPath(next, target)) continue;
    const result = command.run({ blocks: next, path: target });
    next = result.blocks;
    path = result.path;
  }
  return { blocks: next, path };
}

export interface TreeResultBlocks {
  blocks: Block[];
  path: BlockPath;
}

/** Convert a heading block's toggleable state without changing its level/type. */
export function toggleHeadingEnabled(blocks: Block[], path: BlockPath): Block[] {
  return transformBlockAtPath(blocks, path, (block) => {
    if (block.type !== "heading") return block;
    if (block.toggleable) {
      const { toggleable: _toggleable, collapsed: _collapsed, ...rest } = block as HeadingBlock;
      return { ...rest, children: [] } as Block;
    }
    return { ...block, toggleable: true, collapsed: false, children: block.children ?? [] } as Block;
  });
}
