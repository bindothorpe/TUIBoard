import { useEffect, useRef, useState } from "react";
import { useKeyboard } from "@opentui/react";
import { TextAttributes } from "@opentui/core";
import type { Board, Column } from "../model/types.ts";
import { theme } from "./theme.ts";

type Mode =
  | { kind: "list" }
  | { kind: "new"; value: string }
  | { kind: "rename"; columnId: string; value: string }
  | { kind: "confirmDelete"; columnId: string };

export interface ColumnsManagerProps {
  board: Board;
  width: number;
  height: number;
  enabled: boolean;
  onClose: () => void;
  onRename: (columnId: string, name: string) => void;
  onAdd: (name: string) => void;
  onDelete: (columnId: string) => void;
  onMove: (columnId: string, delta: -1 | 1) => void;
  onToast: (text: string, tone?: "info" | "warn" | "error") => void;
  onHintChange: (hint: string) => void;
}

export function ColumnsManager(props: ColumnsManagerProps) {
  const { board, width, height, enabled, onClose, onRename, onAdd, onDelete, onMove, onToast, onHintChange } = props;
  const [selected, setSelected] = useState(0);
  const selectedRef = useRef(selected);
  const selectedIdRef = useRef<string | null>(board.columns[0]?.id ?? null);
  const [mode, setMode] = useState<Mode>({ kind: "list" });
  const modeRef = useRef<Mode>(mode);
  const [inputValue, setInputValue] = useState("");
  const inputValueRef = useRef("");
  const [confirmChoice, setConfirmChoice] = useState<"confirm" | "cancel">("cancel");
  const confirmChoiceRef = useRef<"confirm" | "cancel">("cancel");

  const setConfirmChoiceBoth = (next: "confirm" | "cancel") => {
    confirmChoiceRef.current = next;
    setConfirmChoice(next);
  };

  const setSelectedBoth = (index: number) => {
    selectedRef.current = index;
    const clamped = Math.max(0, Math.min(index, board.columns.length - 1));
    selectedIdRef.current = board.columns[clamped]?.id ?? null;
    setSelected(index);
  };
  const setModeBoth = (next: Mode) => {
    modeRef.current = next;
    setMode(next);
  };
  const setInputBoth = (value: string) => {
    inputValueRef.current = value;
    setInputValue(value);
  };
  const clampIndex = (index: number) => Math.max(0, Math.min(index, board.columns.length - 1));
  const selectedColumn = board.columns[clampIndex(selected)];
  if (selectedColumn) selectedIdRef.current = selectedColumn.id;

  const startNew = () => {
    setInputBoth("");
    setModeBoth({ kind: "new", value: "" });
  };
  const startRename = () => {
    if (!selectedColumn) return;
    setInputBoth(selectedColumn.name);
    setModeBoth({ kind: "rename", columnId: selectedColumn.id, value: selectedColumn.name });
  };
  const startDelete = () => {
    if (!selectedColumn) return;
    if (board.columns.length <= 1) {
      onToast("Board needs at least one column", "warn");
      return;
    }
    if (selectedColumn.tasks.length > 0) {
      setConfirmChoiceBoth("cancel");
      setModeBoth({ kind: "confirmDelete", columnId: selectedColumn.id });
    } else {
      const index = clampIndex(selected);
      onDelete(selectedColumn.id);
      setSelectedBoth(Math.max(0, index - 1));
    }
  };
  const close = () => {
    setModeBoth({ kind: "list" });
    onClose();
  };

  const submitInput = () => {
    const current = modeRef.current;
    const name = inputValueRef.current.trim();
    if (current.kind === "new") {
      if (name === "") {
        onToast("Column name cannot be empty", "warn");
        return;
      }
      setModeBoth({ kind: "list" });
      setSelectedBoth(board.columns.length);
      onAdd(name);
    } else if (current.kind === "rename") {
      if (name === "") {
        onToast("Column name cannot be empty", "warn");
        return;
      }
      setModeBoth({ kind: "list" });
      onRename(current.columnId, name);
    }
  };

  const confirmDelete = () => {
    const current = modeRef.current;
    if (current.kind !== "confirmDelete") return;
    setModeBoth({ kind: "list" });
    onDelete(current.columnId);
    setSelectedBoth(clampIndex(selectedRef.current));
  };

  const moveSelected = (delta: -1 | 1) => {
    const index = clampIndex(selectedRef.current);
    const column =
      (selectedIdRef.current ? board.columns.find((c) => c.id === selectedIdRef.current) : undefined) ??
      board.columns[index];
    if (!column) return;
    const target = index + delta;
    if (target < 0 || target >= board.columns.length) return;
    selectedIdRef.current = column.id;
    selectedRef.current = target;
    setSelected(target);
    onMove(column.id, delta);
  };

  useKeyboard((key) => {
    if (!enabled) return;
    if (key.eventType === "release") return;
    if (key.ctrl && key.name.toLowerCase() === "c") return;
    const current = modeRef.current;

    if (current.kind === "new" || current.kind === "rename") {
      if (key.name === "escape") {
        key.preventDefault();
        setModeBoth({ kind: "list" });
      } else if (key.name === "return" || key.name === "enter" || key.name === "linefeed") {
        key.preventDefault();
        submitInput();
      }
      return;
    }

    if (current.kind === "confirmDelete") {
      const name = key.name.toLowerCase();
      if (key.name === "left" || key.name === "right") {
        key.preventDefault();
        setConfirmChoiceBoth(key.name === "left" ? "confirm" : "cancel");
      } else if (key.name === "return" || key.name === "enter" || key.name === "linefeed") {
        key.preventDefault();
        if (confirmChoiceRef.current === "confirm") confirmDelete();
        else setModeBoth({ kind: "list" });
      } else if (key.name === "escape" || name === "n") {
        key.preventDefault();
        setModeBoth({ kind: "list" });
      } else if (name === "y") {
        key.preventDefault();
        confirmDelete();
      }
      return;
    }

    if (key.name === "escape") {
      key.preventDefault();
      close();
      return;
    }
    if (key.shift && (key.name === "up" || key.name === "down")) {
      key.preventDefault();
      moveSelected(key.name === "up" ? -1 : 1);
      return;
    }
    if ((key.meta || key.option || key.ctrl) && (key.name === "left" || key.name === "right")) {
      key.preventDefault();
      moveSelected(key.name === "left" ? -1 : 1);
      return;
    }
    if (key.name === "up" || key.name === "down") {
      key.preventDefault();
      if (board.columns.length > 0) {
        const delta = key.name === "up" ? -1 : 1;
        setSelectedBoth((clampIndex(selectedRef.current) + delta + board.columns.length) % board.columns.length);
      }
      return;
    }
    if (key.name === "return" || key.name === "enter" || key.name === "linefeed") {
      key.preventDefault();
      startRename();
      return;
    }
    if (key.ctrl || key.meta || key.option) return;
    const name = key.name.toLowerCase();
    if (name === "r") {
      key.preventDefault();
      startRename();
    } else if (name === "n") {
      key.preventDefault();
      startNew();
    } else if (name === "d" || key.name === "delete" || key.name === "backspace") {
      key.preventDefault();
      startDelete();
    }
  });

  const hint =
    mode.kind === "list"
      ? "↑↓ select · Shift+↑↓ reorder · Enter rename · n add · d delete · Esc close"
      : mode.kind === "confirmDelete"
        ? "← → choose · Enter confirm · Esc cancel"
        : "Enter save · Esc cancel";

  useEffect(() => {
    onHintChange(hint);
  }, [hint, onHintChange]);

  const modalWidth = Math.min(66, Math.max(36, width - 4));
  const extras = mode.kind === "confirmDelete" ? 2 : mode.kind === "list" ? 2 : 4;
  const contentNeededHeight = 3 + Math.max(1, board.columns.length) + extras;
  const availableHeight = Math.max(6, height - 2);
  const modalHeight = Math.min(availableHeight, Math.max(7, contentNeededHeight));
  const needsScroll = contentNeededHeight > availableHeight;
  const left = Math.max(0, Math.floor((width - modalWidth) / 2));
  const top = Math.max(0, Math.floor((height - modalHeight) / 2));
  const confirmColumn = mode.kind === "confirmDelete" ? board.columns.find((c) => c.id === mode.columnId) : undefined;

  const renderColumnRow = (column: Column, index: number) => {
    const isSelected = index === clampIndex(selected);
    return (
      <box
        key={column.id}
        height={1}
        flexDirection="row"
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={isSelected ? theme.accent : undefined}
        onMouseDown={() => setSelectedBoth(index)}
      >
        <text fg={isSelected ? theme.bg : theme.dim} width={3} selectable={false}>
          {`${index + 1}.`}
        </text>
        <text
          fg={isSelected ? theme.bg : theme.text}
          attributes={isSelected ? TextAttributes.BOLD : 0}
          flexGrow={1}
          wrapMode="none"
          selectable={false}
        >
          {column.name}
        </text>
        <text fg={isSelected ? theme.bg : theme.dim} width={10} wrapMode="none" selectable={false}>
          {`${column.tasks.length} task${column.tasks.length === 1 ? "" : "s"}`}
        </text>
        <box
          paddingLeft={1}
          onMouseDown={(event) => {
            event.stopPropagation();
            setSelectedBoth(index);
            const target = index - 1;
            if (target >= 0) {
              onMove(column.id, -1);
              setSelectedBoth(target);
            }
          }}
        >
          <text fg={isSelected ? theme.bg : index === 0 ? theme.borderDim : theme.subtext} selectable={false}>
            ↑
          </text>
        </box>
        <box
          paddingLeft={1}
          onMouseDown={(event) => {
            event.stopPropagation();
            setSelectedBoth(index);
            const target = index + 1;
            if (target < board.columns.length) {
              onMove(column.id, 1);
              setSelectedBoth(target);
            }
          }}
        >
          <text fg={isSelected ? theme.bg : index === board.columns.length - 1 ? theme.borderDim : theme.subtext} selectable={false}>
            ↓
          </text>
        </box>
      </box>
    );
  };

  const columnRows = board.columns.map((column, index) => renderColumnRow(column, index));

  return (
    <box
      position="absolute"
      left={left}
      top={top}
      width={modalWidth}
      height={modalHeight}
      zIndex={60}
      flexDirection="column"
      backgroundColor={theme.overlayBg}
      paddingTop={1}
      paddingBottom={1}
    >
      <box flexDirection="column" flexGrow={1} minHeight={0}>
        <box height={1} flexShrink={0} flexDirection="row" alignItems="center" paddingLeft={1} paddingRight={1}>
          <text fg={theme.text} attributes={TextAttributes.BOLD} wrapMode="none" selectable={false}>
            {`Columns — ${board.name}`}
          </text>
          <box flexGrow={1} />
          <text fg={theme.dim} wrapMode="none" selectable={false}>
            {`${board.columns.length}`}
          </text>
        </box>
        {needsScroll ? (
          <scrollbox
            flexGrow={1}
            minHeight={0}
            width="100%"
            focusable={false}
            viewportCulling={false}
            verticalScrollbarOptions={{
              showArrows: false,
              trackOptions: { foregroundColor: theme.accent, backgroundColor: theme.overlayBg },
            }}
          >
            {columnRows}
          </scrollbox>
        ) : (
          <box flexDirection="column" flexShrink={0}>
            {columnRows}
          </box>
        )}

        {mode.kind === "new" || mode.kind === "rename" ? (
          <box flexShrink={0} height={1} flexDirection="row" marginTop={1} paddingLeft={1} paddingRight={1}>
            <text fg={theme.accent} selectable={false}>
              {mode.kind === "new" ? "New column name: " : "Rename to: "}
            </text>
            <box flexGrow={1} backgroundColor={theme.inputFocusBg} paddingLeft={1} paddingRight={1}>
              <input
                value={inputValue}
                onInput={(value) => {
                  setInputBoth(value);
                  const currentMode = modeRef.current;
                  if (currentMode.kind === "new" || currentMode.kind === "rename") {
                    modeRef.current = { ...currentMode, value };
                  }
                }}
                focused={enabled}
                placeholder="Column name"
                flexGrow={1}
                flexBasis={0}
                minWidth={0}
                backgroundColor="transparent"
                focusedBackgroundColor="transparent"
                textColor={theme.text}
                placeholderColor={theme.dim}
                cursorColor={theme.accent}
                maxLength={60}
              />
            </box>
          </box>
        ) : null}

        {mode.kind === "confirmDelete" ? (
          <box flexShrink={0} height={1} flexDirection="row" marginTop={1} paddingLeft={1} paddingRight={1}>
            <text fg={theme.red} flexGrow={1} wrapMode="none" selectable={false}>
              {`Delete "${confirmColumn?.name ?? "column"}" and ${confirmColumn?.tasks.length ?? 0} task(s)? `}
            </text>
            <box
              backgroundColor={confirmChoice === "confirm" ? theme.red : theme.card}
              paddingLeft={1}
              paddingRight={1}
              onMouseDown={(event) => {
                event.stopPropagation();
                confirmDelete();
              }}
            >
              <text
                fg={confirmChoice === "confirm" ? theme.bg : theme.red}
                attributes={confirmChoice === "confirm" ? TextAttributes.BOLD : 0}
                selectable={false}
              >
                Delete
              </text>
            </box>
            <box
              marginLeft={1}
              backgroundColor={confirmChoice === "cancel" ? theme.accent : theme.card}
              paddingLeft={1}
              paddingRight={1}
              onMouseDown={(event) => {
                event.stopPropagation();
                setModeBoth({ kind: "list" });
              }}
            >
              <text
                fg={confirmChoice === "cancel" ? theme.bg : theme.subtext}
                attributes={confirmChoice === "cancel" ? TextAttributes.BOLD : 0}
                selectable={false}
              >
                Cancel
              </text>
            </box>
          </box>
        ) : null}

        {mode.kind !== "confirmDelete" ? (
          <box flexShrink={0} height={1} flexDirection="row" marginTop={1} paddingLeft={1} paddingRight={1}>
            {mode.kind === "new" || mode.kind === "rename" ? (
              <>
                <box
                  backgroundColor={theme.accent}
                  paddingLeft={1}
                  paddingRight={1}
                  onMouseDown={(event) => {
                    event.stopPropagation();
                    submitInput();
                  }}
                >
                  <text fg={theme.bg} attributes={TextAttributes.BOLD} selectable={false}>
                    Save
                  </text>
                </box>
                <box
                  marginLeft={1}
                  paddingLeft={1}
                  paddingRight={1}
                  onMouseDown={(event) => {
                    event.stopPropagation();
                    setModeBoth({ kind: "list" });
                  }}
                >
                  <text fg={theme.subtext} selectable={false}>
                    Cancel
                  </text>
                </box>
              </>
            ) : (
              <>
                <box
                  backgroundColor={theme.card}
                  paddingLeft={1}
                  paddingRight={1}
                  onMouseDown={(event) => {
                    event.stopPropagation();
                    startNew();
                  }}
                >
                  <text fg={theme.accent} selectable={false}>
                    + Add column
                  </text>
                </box>
                <box
                  paddingLeft={1}
                  paddingRight={1}
                  onMouseDown={(event) => {
                    event.stopPropagation();
                    startRename();
                  }}
                >
                  <text fg={theme.subtext} selectable={false}>
                    Rename
                  </text>
                </box>
                <box
                  paddingLeft={1}
                  paddingRight={1}
                  onMouseDown={(event) => {
                    event.stopPropagation();
                    startDelete();
                  }}
                >
                  <text fg={theme.red} selectable={false}>
                    Delete
                  </text>
                </box>
              </>
            )}
          </box>
        ) : null}
      </box>
    </box>
  );
}
