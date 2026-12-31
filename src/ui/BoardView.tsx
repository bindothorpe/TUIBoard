import { useEffect, useRef, useState } from "react";
import { TextAttributes } from "@opentui/core";
import type { MouseEvent as OtuiMouseEvent, ScrollBoxRenderable } from "@opentui/core";
import { checklistStats, hasDescription, hasImages } from "../model/blocks.ts";
import { priorityMeta } from "../model/types.ts";
import type { Board, Column, Task } from "../model/types.ts";
import { theme } from "./theme.ts";

const MIN_COLUMN_WIDTH = 24;
const COLUMN_GAP = 1;
const BOARD_SIDE_PADDING = 1;

export interface BoardViewProps {
  board: Board;
  width: number;
  selectedCol: number;
  selectedRow: number;
  hideSelection?: boolean;
  editingTaskId?: string | null;
  editingTitle?: string;
  onEditingTitleChange?: (value: string) => void;
  onSelect: (col: number, row: number) => void;
  onOpenTask: (colId: string, taskId: string) => void;
  onMoveTask: (taskId: string, toColId: string, toIndex?: number) => void;
}

interface PendingClick {
  taskId: string;
  colId: string;
  colIndex: number;
  taskIndex: number;
  moved: boolean;
}

interface ColumnScrollMetrics {
  overflow: boolean;
  thumbTop: number;
  thumbHeight: number;
}

export function columnLayout(columnCount: number, width: number): { overflow: boolean; widths: number[] } {
  if (columnCount <= 0) return { overflow: false, widths: [] };
  const available = Math.max(0, width - BOARD_SIDE_PADDING * 2);
  const gaps = (columnCount - 1) * COLUMN_GAP;
  const needed = columnCount * MIN_COLUMN_WIDTH + gaps;
  if (needed <= available) {
    const usable = Math.max(0, available - gaps);
    const base = Math.floor(usable / columnCount);
    const remainder = usable - base * columnCount;
    return {
      overflow: false,
      widths: Array.from({ length: columnCount }, (_, index) => base + (index < remainder ? 1 : 0)),
    };
  }
  return {
    overflow: true,
    widths: Array.from({ length: columnCount }, () => MIN_COLUMN_WIDTH),
  };
}

export function columnTitle(name: string, taskCount: number, columnWidth: number): string {
  const maxChars = columnWidth - 4;
  if (maxChars <= 0) return "";
  const countSuffix = `  ${taskCount} `;
  const full = ` ${name}${countSuffix}`;
  if (full.length <= maxChars) return full;
  const nameBudget = maxChars - 1 - countSuffix.length;
  if (nameBudget >= 1) {
    const truncated = nameBudget === 1 ? "…" : `${name.slice(0, nameBudget - 1)}…`;
    return ` ${truncated}${countSuffix}`;
  }
  const budget = maxChars - 1;
  if (budget <= 0) return maxChars === 1 ? "…" : "";
  const truncated = budget === 1 ? "…" : `${name.slice(0, budget - 1)}…`;
  return ` ${truncated}`;
}

export function BoardView(props: BoardViewProps) {
  const {
    board,
    width,
    selectedCol,
    selectedRow,
    hideSelection = false,
    editingTaskId = null,
    editingTitle = "",
    onEditingTitleChange,
    onSelect,
    onOpenTask,
    onMoveTask,
  } = props;

  const pendingRef = useRef<PendingClick | null>(null);
  const scrollRefs = useRef<Record<string, ScrollBoxRenderable | null>>({});
  const columnsScrollRef = useRef<ScrollBoxRenderable | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [scrollMetrics, setScrollMetrics] = useState<Record<string, ColumnScrollMetrics>>({});

  const layout = columnLayout(board.columns.length, width);
  const focusCol = hideSelection ? -1 : selectedCol;
  const activeColumn = board.columns[focusCol];
  const selectedTask = activeColumn?.tasks[selectedRow];

  const measureColumnScroll = (columnId: string) => {
    const scrollbox = scrollRefs.current[columnId];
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
    setScrollMetrics((prev) => {
      const old = prev[columnId];
      if (old && old.overflow === overflow && old.thumbTop === thumbTop && old.thumbHeight === thumbHeight) return prev;
      return { ...prev, [columnId]: { overflow, thumbTop, thumbHeight } };
    });
  };

  useEffect(() => {
    if (!activeColumn || !selectedTask) return;
    const scrollbox = scrollRefs.current[activeColumn.id];
    scrollbox?.scrollChildIntoView(`card:${selectedTask.id}`);
  }, [activeColumn?.id, selectedTask?.id]);

  useEffect(() => {
    const cleanups: (() => void)[] = [];
    for (const column of board.columns) {
      const scrollbox = scrollRefs.current[column.id];
      if (!scrollbox) continue;
      const update = () => measureColumnScroll(column.id);
      scrollbox.verticalScrollBar.onChange = update;
      scrollbox.on("resize", update);
      scrollbox.afterLayout(update);
      const timer = setTimeout(update, 0);
      cleanups.push(() => {
        scrollbox.verticalScrollBar.onChange = undefined;
        scrollbox.off("resize", update);
        clearTimeout(timer);
      });
      update();
    }
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }, [board.columns, width]);

  useEffect(() => {
    if (!layout.overflow || !activeColumn) return;
    columnsScrollRef.current?.scrollChildIntoView(`column:${activeColumn.id}`, { align: "nearest" });
  }, [layout.overflow, activeColumn?.id, board.columns.length, width]);

  const handleHorizontalWheel = (event: OtuiMouseEvent) => {
    if (!layout.overflow) return;
    const direction = event.scroll?.direction;
    if (direction !== "up" && direction !== "down") return;
    if (event.modifiers.shift) return;
    // Let columns with overflowing content scroll vertically first.
    let node = event.target;
    while (node && node !== columnsScrollRef.current) {
      if (node.id.startsWith("column-scroll:")) {
        const inner = node as ScrollBoxRenderable;
        if (inner.scrollHeight > inner.viewport.height + 0.5) return;
        break;
      }
      node = node.parent;
    }
    event.preventDefault();
    columnsScrollRef.current?.scrollBy({ x: direction === "up" ? -4 : 4, y: 0 });
  };

  const handleColumnDown = (column: Column, colIndex: number) => {
    const nextRow = Math.max(0, Math.min(selectedRow, Math.max(0, column.tasks.length - 1)));
    onSelect(colIndex, nextRow);
  };

  const handleCardDown = (event: OtuiMouseEvent, column: Column, colIndex: number, task: Task, taskIndex: number) => {
    event.stopPropagation();
    onSelect(colIndex, taskIndex);
    pendingRef.current = {
      taskId: task.id,
      colId: column.id,
      colIndex,
      taskIndex,
      moved: false,
    };
  };

  const handleCardDrag = (taskId: string) => {
    const pending = pendingRef.current;
    if (pending && pending.taskId === taskId) pending.moved = true;
  };

  const handleCardDragEnd = (taskId: string) => {
    const pending = pendingRef.current;
    if (pending && pending.taskId === taskId && pending.moved) {
      const target = pending;
      setTimeout(() => {
        if (pendingRef.current === target) pendingRef.current = null;
      }, 0);
    }
  };

  const handleCardUp = (taskId: string) => {
    const pending = pendingRef.current;
    if (!pending || pending.taskId !== taskId) return;
    if (!pending.moved) {
      pendingRef.current = null;
      onOpenTask(pending.colId, pending.taskId);
    } else {
      const target = pending;
      setTimeout(() => {
        if (pendingRef.current === target) pendingRef.current = null;
      }, 0);
    }
  };

  const handleColumnDrop = (event: OtuiMouseEvent, column: Column) => {
    const pending = pendingRef.current;
    if (!pending) return;
    let insertIndex = column.tasks.length;
    let node = event.target;
    while (node) {
      if (node.id.startsWith("card:")) {
        const targetTaskId = node.id.slice("card:".length);
        const index = column.tasks.findIndex((t) => t.id === targetTaskId);
        if (index !== -1) {
          const middle = node.y + Math.max(1, node.height) / 2;
          insertIndex = event.y >= middle ? index + 1 : index;
        }
        break;
      }
      node = node.parent;
    }
    pendingRef.current = null;
    onMoveTask(pending.taskId, column.id, insertIndex);
  };

  const columns = board.columns.map((column, colIndex) => {
    const isActive = colIndex === focusCol;
    const columnWidth = layout.widths[colIndex] ?? MIN_COLUMN_WIDTH;
    return (
      <box
        key={column.id}
        id={`column:${column.id}`}
        width={columnWidth}
        flexShrink={0}
        minHeight={0}
        border
        borderStyle={isActive ? "rounded" : "single"}
        borderColor={isActive ? theme.borderActive : theme.borderDim}
        backgroundColor={theme.panelAlt}
        flexDirection="column"
        title={columnTitle(column.name, column.tasks.length, columnWidth)}
        titleColor={isActive ? theme.accent : theme.subtext}
        titleAlignment="left"
        onMouseDown={() => handleColumnDown(column, colIndex)}
        onMouseDrop={(event) => handleColumnDrop(event, column)}
      >
        <box flexGrow={1} minHeight={0} width="100%" position="relative">
          <scrollbox
            id={`column-scroll:${column.id}`}
            ref={(element) => {
              scrollRefs.current[column.id] = element;
            }}
            flexGrow={1}
            minHeight={0}
            width="100%"
            focusable={false}
            viewportCulling={false}
            contentOptions={{ paddingLeft: 1, paddingRight: 1, paddingTop: 1, paddingBottom: 1 }}
            verticalScrollbarOptions={{ visible: false, showArrows: false }}
          >
            {column.tasks.length === 0 ? (
              <box paddingTop={1} paddingLeft={1}>
                <text fg={theme.dim} selectable={false}>
                  No tasks yet
                </text>
                <text fg={theme.dim} selectable={false}>
                  Press n or Enter
                </text>
              </box>
            ) : (
              column.tasks.map((task, taskIndex) => (
                <TaskCard
                  key={task.id}
                  task={task}
                  selected={colIndex === focusCol && taskIndex === selectedRow}
                  hovered={hoverId === task.id}
                  editing={editingTaskId === task.id}
                  editingTitle={editingTitle}
                  onEditingTitleChange={onEditingTitleChange}
                  onMouseDown={(event) => handleCardDown(event, column, colIndex, task, taskIndex)}
                  onMouseDrag={() => handleCardDrag(task.id)}
                  onMouseDragEnd={() => handleCardDragEnd(task.id)}
                  onMouseUp={() => handleCardUp(task.id)}
                  onHover={() => setHoverId(task.id)}
                  onUnhover={() => setHoverId((current) => (current === task.id ? null : current))}
                />
              ))
            )}
          </scrollbox>
          {scrollMetrics[column.id]?.overflow ? (
            <box
              id={`column-scrollbar:${column.id}`}
              position="absolute"
              right={0}
              top={scrollMetrics[column.id]!.thumbTop}
              width={1}
              height={scrollMetrics[column.id]!.thumbHeight}
              zIndex={5}
            >
              <text fg={isActive ? theme.borderActive : theme.border} selectable={false} wrapMode="none">
                {Array.from({ length: scrollMetrics[column.id]!.thumbHeight }, () => "▐").join("\n")}
              </text>
            </box>
          ) : null}
        </box>
      </box>
    );
  });

  return (
    <box width="100%" height="100%" flexDirection="column" backgroundColor={theme.bg}>
      {layout.overflow ? (
        <scrollbox
          id="board-columns-scroll"
          ref={columnsScrollRef}
          flexGrow={1}
          minHeight={0}
          width="100%"
          scrollX
          scrollY={false}
          focusable={false}
          viewportCulling={false}
          onMouseScroll={handleHorizontalWheel}
          contentOptions={{
            flexDirection: "row",
            columnGap: COLUMN_GAP,
            paddingLeft: BOARD_SIDE_PADDING,
            paddingRight: BOARD_SIDE_PADDING,
            paddingBottom: 1,
            alignItems: "stretch",
          }}
          horizontalScrollbarOptions={{ visible: false, showArrows: false }}
        >
          {columns}
        </scrollbox>
      ) : (
        <box
          flexGrow={1}
          minHeight={0}
          flexDirection="row"
          columnGap={COLUMN_GAP}
          backgroundColor={theme.bg}
          paddingLeft={BOARD_SIDE_PADDING}
          paddingRight={BOARD_SIDE_PADDING}
          paddingBottom={1}
        >
          {columns}
        </box>
      )}
    </box>
  );
}

interface TaskCardProps {
  task: Task;
  selected: boolean;
  hovered: boolean;
  editing: boolean;
  editingTitle: string;
  onEditingTitleChange?: (value: string) => void;
  onMouseDown: (event: OtuiMouseEvent) => void;
  onMouseDrag: () => void;
  onMouseDragEnd: () => void;
  onMouseUp: () => void;
  onHover: () => void;
  onUnhover: () => void;
}

function TaskCard({ task, selected, hovered, editing, editingTitle, onEditingTitleChange, onMouseDown, onMouseDrag, onMouseDragEnd, onMouseUp, onHover, onUnhover }: TaskCardProps) {
  const priority = priorityMeta(task.priority);
  const checklist = checklistStats(task.blocks);
  const showDescription = hasDescription(task.blocks);
  const showImages = hasImages(task.blocks);
  const title = task.title.trim();

  return (
    <box
      id={`card:${task.id}`}
      width="100%"
      flexShrink={0}
      flexDirection="column"
      marginBottom={1}
      paddingTop={1}
      paddingBottom={1}
      paddingLeft={1}
      paddingRight={1}
      backgroundColor={selected ? theme.cardSelected : hovered ? theme.cardHover : theme.card}
      border={["left"]}
      borderStyle="rounded"
      borderColor={priority.color}
      borderLeftColor={priority.color}
      onMouseDown={onMouseDown}
      onMouseDrag={onMouseDrag}
      onMouseDragEnd={onMouseDragEnd}
      onMouseUp={onMouseUp}
      onMouseOver={onHover}
      onMouseOut={onUnhover}
    >
      {editing ? (
        <input
          value={editingTitle}
          onInput={(value) => onEditingTitleChange?.(value)}
          focused
          scrollMargin={0}
          placeholder="Task name"
          width="100%"
          backgroundColor="transparent"
          focusedBackgroundColor="transparent"
          textColor={theme.text}
          placeholderColor={theme.dim}
          cursorColor={theme.accent}
          maxLength={200}
        />
      ) : (
        <text
          fg={title === "" ? theme.dim : selected ? "#ffffff" : theme.text}
          attributes={title === "" ? TextAttributes.ITALIC : TextAttributes.BOLD}
          wrapMode="word"
          selectable={false}
        >
          {title === "" ? "Untitled task" : title}
        </text>
      )}
      <box flexDirection="row" flexWrap="wrap" columnGap={1}>
        <text fg={priority.color} selectable={false}>
          ● {priority.label}
        </text>
        {checklist.total > 0 ? (
          <text fg={checklist.done === checklist.total ? theme.green : theme.subtext} selectable={false}>
            ☑ {checklist.done}/{checklist.total}
          </text>
        ) : null}
        {showDescription ? (
          <text fg={theme.dim} selectable={false}>
            ≡
          </text>
        ) : null}
        {showImages ? (
          <text fg={theme.dim} selectable={false}>
            ▧
          </text>
        ) : null}
      </box>
    </box>
  );
}
