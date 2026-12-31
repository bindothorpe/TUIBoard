import { bulleted, numbered, paragraph, quote, todo, toggle as makeToggle } from "../model/blocks.ts";
import { canHostChildren, newId } from "../model/types.ts";
import type { Block, ColumnsBlock } from "../model/types.ts";

/** A path is a list of indices: [top] or [top, child, ...] or [top, lane, sub, ...]. */
export type BlockPath = number[];

export type PathKind = "root" | "lane" | "children";

export interface PathMeta {
  kind: PathKind;
  parentPath: BlockPath;
  parentBlock: Block | null;
  index: number;
}

export interface TreeResult {
  blocks: Block[];
  path: BlockPath;
}

export function childrenOf(block: Block): Block[] {
  if (!canHostChildren(block)) return [];
  return block.children ?? [];
}

export function isToggleCollapsed(block: Block): boolean {
  return (block.type === "toggle" || (block.type === "heading" && block.toggleable === true)) && block.collapsed === true;
}

export function isLanePath(path: BlockPath): boolean {
  return path.length === 3;
}

function descendGet(block: Block, path: BlockPath, offset: number): Block | null {
  if (block.type === "columns") {
    const laneIndex = path[offset];
    const subIndex = path[offset + 1];
    if (laneIndex === undefined || subIndex === undefined) return null;
    const lane = block.columns[laneIndex];
    const target = lane?.[subIndex];
    if (!target) return null;
    if (offset + 2 === path.length) return target;
    return descendGet(target, path, offset + 2);
  }
  if (canHostChildren(block)) {
    const children = block.children ?? [];
    const childIndex = path[offset];
    if (childIndex === undefined) return null;
    const child = children[childIndex];
    if (!child) return null;
    if (offset + 1 === path.length) return child;
    return descendGet(child, path, offset + 1);
  }
  return null;
}

export function getBlockAtPath(blocks: Block[], path: BlockPath): Block | null {
  const index = path[0];
  if (index === undefined) return null;
  const block = blocks[index];
  if (!block) return null;
  if (path.length === 1) return block;
  return descendGet(block, path, 1);
}

function modifyDescend(block: Block, path: BlockPath, offset: number, mapper: (block: Block) => Block): Block {
  if (block.type === "columns") {
    const laneIndex = path[offset];
    const subIndex = path[offset + 1];
    if (laneIndex === undefined || subIndex === undefined) return block;
    const lane = block.columns[laneIndex];
    const target = lane?.[subIndex];
    if (!target) return block;
    let updated: Block;
    if (offset + 2 === path.length) updated = mapper(target);
    else updated = modifyDescend(target, path, offset + 2, mapper);
    if (updated === target) return block;
    const nextLane = lane!.map((item, i) => (i === subIndex ? updated : item));
    return {
      ...block,
      columns: block.columns.map((l, i) => (i === laneIndex ? nextLane : l)),
    };
  }
  if (canHostChildren(block)) {
    const children = block.children ?? [];
    const childIndex = path[offset];
    if (childIndex === undefined) return block;
    const child = children[childIndex];
    if (!child) return block;
    let updated: Block;
    if (offset + 1 === path.length) updated = mapper(child);
    else updated = modifyDescend(child, path, offset + 1, mapper);
    if (updated === child) return block;
    const nextChildren = children.map((item, i) => (i === childIndex ? updated : item));
    return { ...block, children: nextChildren } as Block;
  }
  return block;
}

function modifyList(
  list: Block[],
  path: BlockPath,
  offset: number,
  mapper: (block: Block) => Block,
): Block[] {
  const index = path[offset];
  if (index === undefined) return list;
  const block = list[index];
  if (!block) return list;
  let updated: Block;
  if (offset === path.length - 1) updated = mapper(block);
  else updated = modifyDescend(block, path, offset + 1, mapper);
  if (updated === block) return list;
  const next = [...list];
  next[index] = updated;
  return next;
}

export function transformBlockAtPath(blocks: Block[], path: BlockPath, fn: (block: Block) => Block): Block[] {
  if (path.length === 0) return blocks;
  return modifyList(blocks, path, 0, fn);
}

export function replaceBlockAtPath(blocks: Block[], path: BlockPath, newBlock: Block): Block[] {
  return transformBlockAtPath(blocks, path, () => newBlock);
}

export function setBlockTextAtPath(blocks: Block[], path: BlockPath, text: string): Block[] {
  return transformBlockAtPath(blocks, path, (block) => {
    if (block.type === "divider" || block.type === "columns" || block.type === "image") return block;
    return { ...block, text };
  });
}

export function setCodeLanguageAtPath(blocks: Block[], path: BlockPath, language: string | undefined): Block[] {
  return transformBlockAtPath(blocks, path, (block) => {
    if (block.type !== "code") return block;
    const trimmed = language?.trim();
    if (!trimmed) {
      const { language: _language, ...rest } = block;
      return rest;
    }
    return { ...block, language: trimmed };
  });
}

export function setImagePathAtPath(blocks: Block[], path: BlockPath, imagePath: string, alt?: string): Block[] {
  return transformBlockAtPath(blocks, path, (block) => {
    if (block.type !== "image") return block;
    return alt === undefined ? { ...block, path: imagePath } : { ...block, path: imagePath, alt };
  });
}

export function setCalloutIconAtPath(blocks: Block[], path: BlockPath, icon: string): Block[] {
  return transformBlockAtPath(blocks, path, (block) => {
    if (block.type !== "callout") return block;
    return { ...block, icon };
  });
}

export function toggleTodoAtPath(blocks: Block[], path: BlockPath): Block[] {
  return transformBlockAtPath(blocks, path, (block) => (block.type === "todo" ? { ...block, checked: !block.checked } : block));
}

export function setBlockCollapsedAtPath(blocks: Block[], path: BlockPath, collapsed: boolean): Block[] {
  return transformBlockAtPath(blocks, path, (block) => {
    if (block.type === "toggle" || (block.type === "heading" && block.toggleable === true)) {
      return { ...block, collapsed };
    }
    return block;
  });
}

export function toggleBlockCollapsedAtPath(blocks: Block[], path: BlockPath): Block[] {
  return transformBlockAtPath(blocks, path, (block) => {
    if (block.type === "toggle" || (block.type === "heading" && block.toggleable === true)) {
      return { ...block, collapsed: block.collapsed !== true };
    }
    return block;
  });
}

type ListEditor = (list: Block[], index: number, kind: PathKind) => Block[];

function modifyDescendList(block: Block, path: BlockPath, offset: number, fn: ListEditor): Block {
  if (block.type === "columns") {
    const laneIndex = path[offset];
    const subIndex = path[offset + 1];
    if (laneIndex === undefined || subIndex === undefined) return block;
    const lane = block.columns[laneIndex];
    const target = lane?.[subIndex];
    if (!target) return block;
    if (offset + 2 === path.length) {
      const nextLane = fn(lane!, subIndex, "lane");
      if (nextLane === lane) return block;
      return {
        ...block,
        columns: block.columns.map((l, i) => (i === laneIndex ? nextLane : l)),
      };
    }
    const updated = modifyDescendList(target, path, offset + 2, fn);
    if (updated === target) return block;
    const nextLane = lane!.map((item, i) => (i === subIndex ? updated : item));
    return {
      ...block,
      columns: block.columns.map((l, i) => (i === laneIndex ? nextLane : l)),
    };
  }
  if (canHostChildren(block)) {
    const children = block.children ?? [];
    const childIndex = path[offset];
    if (childIndex === undefined) return block;
    const child = children[childIndex];
    if (!child) return block;
    if (offset + 1 === path.length) {
      const nextChildren = fn(children, childIndex, "children");
      if (nextChildren === children) return block;
      return { ...block, children: nextChildren } as Block;
    }
    const updated = modifyDescendList(child, path, offset + 1, fn);
    if (updated === child) return block;
    const nextChildren = children.map((item, i) => (i === childIndex ? updated : item));
    return { ...block, children: nextChildren } as Block;
  }
  return block;
}

function modifyListAtTarget(list: Block[], path: BlockPath, offset: number, fn: ListEditor, kind: PathKind): Block[] {
  const index = path[offset];
  if (index === undefined) return list;
  const block = list[index];
  if (!block) return list;
  if (offset === path.length - 1) return fn(list, index, kind);
  const updated = modifyDescendList(block, path, offset + 1, fn);
  if (updated === block) return list;
  const next = [...list];
  next[index] = updated;
  return next;
}

function modifyAtPath(blocks: Block[], path: BlockPath, fn: ListEditor): Block[] {
  if (path.length === 0) return blocks;
  return modifyListAtTarget(blocks, path, 0, fn, "root");
}

export function pathMeta(blocks: Block[], path: BlockPath): PathMeta | null {
  if (path.length === 0) return null;
  const rootIndex = path[0]!;
  const rootBlock = blocks[rootIndex];
  if (!rootBlock) return null;
  if (path.length === 1) return { kind: "root", parentPath: [], parentBlock: null, index: rootIndex };
  const descend = (block: Block, offset: number): PathMeta | null => {
    if (block.type === "columns") {
      const laneIndex = path[offset];
      const subIndex = path[offset + 1];
      if (laneIndex === undefined || subIndex === undefined) return null;
      const lane = block.columns[laneIndex];
      const target = lane?.[subIndex];
      if (!target) return null;
      if (offset + 2 === path.length) {
        return { kind: "lane", parentPath: path.slice(0, offset), parentBlock: block, index: subIndex };
      }
      return descend(target, offset + 2);
    }
    if (canHostChildren(block)) {
      const children = block.children ?? [];
      const childIndex = path[offset];
      if (childIndex === undefined) return null;
      const child = children[childIndex];
      if (!child) return null;
      if (offset + 1 === path.length) {
        return { kind: "children", parentPath: path.slice(0, offset), parentBlock: block, index: childIndex };
      }
      return descend(child, offset + 1);
    }
    return null;
  };
  return descend(rootBlock, 1);
}

export function insertionPathAfter(path: BlockPath): BlockPath {
  const next = [...path];
  const last = next.length - 1;
  if (last >= 0) next[last] = (next[last] ?? 0) + 1;
  return next;
}

export function insertBlockAfterPath(blocks: Block[], path: BlockPath, newBlock: Block): TreeResult {
  const next = modifyAtPath(blocks, path, (list, index) => {
    const copy = [...list];
    copy.splice(index + 1, 0, newBlock);
    return copy;
  });
  return { blocks: next, path: insertionPathAfter(path) };
}

export function insertBlockBeforePath(blocks: Block[], path: BlockPath, newBlock: Block): TreeResult {
  const next = modifyAtPath(blocks, path, (list, index) => {
    const copy = [...list];
    copy.splice(index, 0, newBlock);
    return copy;
  });
  return { blocks: next, path: [...path] };
}

export function insertTopLevelAfter(blocks: Block[], topIndex: number, newBlock: Block): TreeResult {
  const next = [...blocks];
  next.splice(topIndex + 1, 0, newBlock);
  return { blocks: next, path: [topIndex + 1] };
}

export function appendChildAtPath(blocks: Block[], path: BlockPath, newBlock: Block): { blocks: Block[]; path: BlockPath; added: boolean } {
  const parent = getBlockAtPath(blocks, path);
  if (!parent || !canHostChildren(parent)) return { blocks, path, added: false };
  const children = parent.children ?? [];
  const childIndex = children.length;
  const next = transformBlockAtPath(blocks, path, (block) => {
    if (!canHostChildren(block)) return block;
    return { ...block, children: [...(block.children ?? []), newBlock] } as Block;
  });
  return { blocks: next, path: [...path, childIndex], added: true };
}

export function insertChildAtStart(blocks: Block[], path: BlockPath, newBlock: Block): { blocks: Block[]; path: BlockPath; added: boolean } {
  const parent = getBlockAtPath(blocks, path);
  if (!parent || !canHostChildren(parent)) return { blocks, path, added: false };
  const next = transformBlockAtPath(blocks, path, (block) => {
    if (!canHostChildren(block)) return block;
    return { ...block, children: [newBlock, ...(block.children ?? [])] } as Block;
  });
  return { blocks: next, path: [...path, 0], added: true };
}

function collectChildPaths(block: Block, path: BlockPath, out: BlockPath[], visibleOnly: boolean): void {
  if (!canHostChildren(block)) return;
  if (visibleOnly && isToggleCollapsed(block)) return;
  const children = block.children ?? [];
  children.forEach((child, childIndex) => {
    const childPath = [...path, childIndex];
    if (child.type === "columns") {
      child.columns.forEach((lane, laneIndex) => {
        lane.forEach((laneBlock, subIndex) => {
          const lanePath = [...childPath, laneIndex, subIndex];
          out.push(lanePath);
          collectChildPaths(laneBlock, lanePath, out, visibleOnly);
        });
      });
      return;
    }
    out.push(childPath);
    if (canHostChildren(child)) collectChildPaths(child, childPath, out, visibleOnly);
  });
}

function collectPaths(blocks: Block[], prefix: BlockPath, out: BlockPath[], visibleOnly: boolean): void {
  blocks.forEach((block, index) => {
    const path = [...prefix, index];
    if (block.type === "columns") {
      block.columns.forEach((lane, laneIndex) => {
        lane.forEach((child, subIndex) => {
          const childPath = [...prefix, index, laneIndex, subIndex];
          out.push(childPath);
          collectChildPaths(child, childPath, out, visibleOnly);
        });
      });
      return;
    }
    out.push(path);
    if (canHostChildren(block)) {
      if (visibleOnly && isToggleCollapsed(block)) return;
      collectChildPaths(block, path, out, visibleOnly);
    }
  });
}

export function flatBlockPaths(blocks: Block[]): BlockPath[] {
  const out: BlockPath[] = [];
  collectPaths(blocks, [], out, false);
  return out;
}

export function visibleBlockPaths(blocks: Block[]): BlockPath[] {
  const out: BlockPath[] = [];
  collectPaths(blocks, [], out, true);
  return out;
}

export function findPathById(blocks: Block[], id: string): BlockPath | null {
  for (const path of flatBlockPaths(blocks)) {
    if (getBlockAtPath(blocks, path)?.id === id) return path;
  }
  return null;
}

export function fallbackPathAfterDelete(blocksBefore: Block[], blocksAfter: Block[], deletedPath: BlockPath): BlockPath {
  const beforePaths = visibleBlockPaths(blocksBefore);
  const index = beforePaths.findIndex((p) => samePath(p, deletedPath));
  if (index > 0) {
    for (let k = index - 1; k >= 0; k--) {
      const candidate = beforePaths[k]!;
      if (getBlockAtPath(blocksAfter, candidate)) return candidate;
    }
  }
  const afterPaths = visibleBlockPaths(blocksAfter);
  return afterPaths[0] ?? [0];
}

export function deleteBlockAtPath(blocks: Block[], path: BlockPath): TreeResult {
  const meta = pathMeta(blocks, path);
  if (!meta) return { blocks, path };
  let replacedInPlace = false;
  const next = modifyAtPath(blocks, path, (list, index, kind) => {
    if (list.length <= 1) {
      if (kind === "children") return [];
      replacedInPlace = true;
      return [paragraph()];
    }
    const copy = [...list];
    copy.splice(index, 1);
    return copy;
  });
  if (replacedInPlace) return { blocks: next, path };
  const fallback = fallbackPathAfterDelete(blocks, next, path);
  return { blocks: next, path: fallback };
}

export function fallbackPathAfterDeleteMany(blocksBefore: Block[], blocksAfter: Block[], deletedPaths: BlockPath[]): BlockPath {
  const beforePaths = visibleBlockPaths(blocksBefore);
  const first = deletedPaths
    .map((p) => ({ p, i: beforePaths.findIndex((q) => samePath(q, p)) }))
    .filter((e) => e.i >= 0)
    .sort((a, b) => a.i - b.i)[0];
  if (first && first.i > 0) {
    for (let k = first.i - 1; k >= 0; k--) {
      const candidate = beforePaths[k]!;
      if (getBlockAtPath(blocksAfter, candidate)) return candidate;
    }
  }
  const afterPaths = visibleBlockPaths(blocksAfter);
  return afterPaths[0] ?? [0];
}

export function isPathPrefix(prefix: BlockPath, path: BlockPath): boolean {
  if (prefix.length > path.length) return false;
  return prefix.every((value, i) => value === path[i]);
}

export function isDescendantPath(ancestor: BlockPath, path: BlockPath): boolean {
  return path.length > ancestor.length && isPathPrefix(ancestor, path);
}

/** Normalize a set of selected block paths by removing descendants of other selected blocks. */
export function outermostPaths(blocks: Block[], paths: BlockPath[]): BlockPath[] {
  const existing = paths.filter((p) => getBlockAtPath(blocks, p) !== null);
  const unique: BlockPath[] = [];
  for (const p of existing) {
    if (!unique.some((q) => samePath(p, q))) unique.push(p);
  }
  return unique.filter((p) => !unique.some((q) => q !== p && isDescendantPath(q, p)));
}

export function sortPathsByVisibleOrder(blocks: Block[], paths: BlockPath[]): BlockPath[] {
  const order = visibleBlockPaths(blocks);
  return [...paths].sort((a, b) => {
    const ai = order.findIndex((p) => samePath(p, a));
    const bi = order.findIndex((p) => samePath(p, b));
    return ai - bi;
  });
}

function removeForMove(blocks: Block[], path: BlockPath): Block[] {
  return modifyAtPath(blocks, path, (list, index, kind) => {
    const copy = [...list];
    copy.splice(index, 1);
    if (copy.length === 0) {
      if (kind === "children") return [];
      return [paragraph()];
    }
    return copy;
  });
}

/**
 * Move one or more blocks in visible document order, automatically re-parenting
 * them to the target block's parent when crossing nesting boundaries.
 */
export function moveVisibleBlocks(blocks: Block[], paths: BlockPath[], delta: -1 | 1): { blocks: Block[]; paths: BlockPath[] } | null {
  const selected = outermostPaths(blocks, paths);
  if (selected.length === 0) return null;
  const visible = visibleBlockPaths(blocks);
  const isInsideSelected = (p: BlockPath) => selected.some((s) => samePath(s, p) || isDescendantPath(s, p));

  const selectedIndices = selected
    .map((p) => visible.findIndex((v) => samePath(v, p)))
    .filter((i) => i >= 0)
    .sort((a, b) => a - b);
  if (selectedIndices.length === 0) return null;

  let targetPath: BlockPath | null = null;
  if (delta === -1) {
    for (let i = selectedIndices[0]! - 1; i >= 0; i--) {
      const candidate = visible[i]!;
      if (!isInsideSelected(candidate)) {
        targetPath = candidate;
        break;
      }
    }
  } else {
    const last = selectedIndices[selectedIndices.length - 1]!;
    for (let i = last + 1; i < visible.length; i++) {
      const candidate = visible[i]!;
      if (!isInsideSelected(candidate)) {
        targetPath = candidate;
        break;
      }
    }
  }
  if (!targetPath) return null;
  const targetBlock = getBlockAtPath(blocks, targetPath);
  if (!targetBlock) return null;
  const targetId = targetBlock.id;

  const sorted = sortPathsByVisibleOrder(blocks, selected);
  const movingBlocks: Block[] = [];
  for (const p of sorted) {
    const b = getBlockAtPath(blocks, p);
    if (b) movingBlocks.push(b);
  }

  let nextBlocks = blocks;
  const removeOrder = [...sorted].sort((a, b) => {
    const ai = visible.findIndex((v) => samePath(v, a));
    const bi = visible.findIndex((v) => samePath(v, b));
    return bi - ai;
  });
  for (const p of removeOrder) {
    if (!getBlockAtPath(nextBlocks, p)) continue;
    nextBlocks = removeForMove(nextBlocks, p);
  }

  const freshTargetPath = findPathById(nextBlocks, targetId);
  if (!freshTargetPath) return null;
  const targetIndex = freshTargetPath[freshTargetPath.length - 1] ?? 0;
  const prefix = freshTargetPath.slice(0, -1);
  const insertAt = delta === -1 ? targetIndex : targetIndex + 1;

  nextBlocks = modifyAtPath(nextBlocks, freshTargetPath, (list, _index, _kind) => {
    const copy = [...list];
    copy.splice(insertAt, 0, ...movingBlocks);
    return copy;
  });

  const newPaths = movingBlocks.map((_, k) => [...prefix, insertAt + k]);
  return { blocks: nextBlocks, paths: newPaths };
}

export function indentBlockAtPath(blocks: Block[], path: BlockPath): TreeResult | null {
  const meta = pathMeta(blocks, path);
  if (!meta) return null;
  const targetBlock = getBlockAtPath(blocks, path);
  if (!targetBlock) return null;
  let newPath: BlockPath | null = null;
  const next = modifyAtPath(blocks, path, (list, index) => {
    if (index <= 0) return list;
    const prev = list[index - 1]!;
    if (!canHostChildren(prev)) return list;
    if (prev.type === "paragraph" && prev.text.trim() === "") return list;
    const existingChildren = prev.children ?? [];
    const childIndex = existingChildren.length;
    const copy = [...list];
    copy.splice(index, 1);
    const updatedPrev = { ...prev, children: [...existingChildren, targetBlock] } as Block;
    copy[index - 1] = updatedPrev;
    const parentPrefix = path.slice(0, -1);
    newPath = [...parentPrefix, index - 1, childIndex];
    return copy;
  });
  if (!newPath || next === blocks) return null;
  return { blocks: next, path: newPath };
}

export function outdentBlockAtPath(blocks: Block[], path: BlockPath): TreeResult | null {
  const meta = pathMeta(blocks, path);
  if (!meta || meta.kind !== "children") return null;
  const movedBlock = getBlockAtPath(blocks, path);
  if (!movedBlock) return null;
  const afterRemove = modifyAtPath(blocks, path, (list, index, kind) => {
    const copy = [...list];
    copy.splice(index, 1);
    return kind === "children" ? copy : copy.length === 0 ? [paragraph()] : copy;
  });
  const inserted = insertBlockAfterPath(afterRemove, meta.parentPath, movedBlock);
  return { blocks: inserted.blocks, path: inserted.path };
}

export function continuationBlock(block: Block): Block {
  if (block.type === "todo") return todo(false);
  if (block.type === "bulleted") return bulleted();
  if (block.type === "numbered") return numbered();
  if (block.type === "quote") return quote();
  if (block.type === "toggle") return makeToggle("");
  return paragraph();
}

export function isEmptyParagraph(block: Block): boolean {
  return block.type === "paragraph" && block.text.trim() === "";
}

export function columnsAreEmpty(block: ColumnsBlock): boolean {
  return block.columns.every((lane) => lane.every((b) => isEmptyParagraph(b) && childrenOf(b).length === 0));
}

export function samePath(a: BlockPath, b: BlockPath): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

export function movePath(blocks: Block[], path: BlockPath, delta: -1 | 1): BlockPath | null {
  const paths = visibleBlockPaths(blocks);
  const index = paths.findIndex((p) => samePath(p, path));
  if (index === -1) return null;
  return paths[index + delta] ?? null;
}

export function moveLanePath(blocks: Block[], path: BlockPath, delta: -1 | 1): BlockPath | null {
  if (path.length < 3) return null;
  const rootBlock = blocks[path[0] ?? -1];
  if (!rootBlock) return null;
  let offset = 1;
  let block: Block = rootBlock;
  let ancestorPath: BlockPath = [path[0]!];
  while (true) {
    if (block.type === "columns") {
      const laneIndex = path[offset];
      const subIndex = path[offset + 1];
      if (laneIndex === undefined || subIndex === undefined) return null;
      const nextLaneIndex = laneIndex + delta;
      if (nextLaneIndex < 0 || nextLaneIndex >= block.columns.length) return null;
      const targetLane = block.columns[nextLaneIndex] ?? [];
      if (targetLane.length === 0) return null;
      const nextSub = Math.max(0, Math.min(subIndex, targetLane.length - 1));
      const remainder = path.slice(offset + 2);
      const base = [...ancestorPath, nextLaneIndex, nextSub];
      if (remainder.length === 0) return base;
      const candidate = [...base, ...remainder];
      return getBlockAtPath(blocks, candidate) ? candidate : base;
    }
    if (!canHostChildren(block)) return null;
    const childIndex = path[offset];
    if (childIndex === undefined) return null;
    const child = (block.children ?? [])[childIndex];
    if (!child) return null;
    ancestorPath = [...ancestorPath, childIndex];
    offset += 1;
    block = child;
  }
}

export function cloneBlockWithNewIds(block: Block): Block {
  if (block.type === "columns") {
    return {
      ...block,
      id: newId("b"),
      columns: block.columns.map((lane) => lane.map((child) => cloneBlockWithNewIds(child))),
    };
  }
  if (canHostChildren(block)) {
    const children = block.children ?? [];
    return {
      ...block,
      id: newId("b"),
      children: children.map((child) => cloneBlockWithNewIds(child)),
    } as Block;
  }
  return { ...block, id: newId("b") };
}
