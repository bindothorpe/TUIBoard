import { useEffect, useRef, useState } from "react";
import { useKeyboard } from "@opentui/react";
import { TextAttributes } from "@opentui/core";
import type { Board } from "../model/types.ts";
import { theme } from "./theme.ts";

type Mode =
  | { kind: "list" }
  | { kind: "new"; value: string }
  | { kind: "rename"; boardId: string; value: string }
  | { kind: "confirmDelete"; boardId: string };

export interface BoardSwitcherProps {
  boards: Board[];
  activeBoardId: string;
  width: number;
  height: number;
  enabled: boolean;
  onClose: () => void;
  onSwitch: (boardId: string) => void;
  onCreate: (name: string) => void;
  onRename: (boardId: string, name: string) => void;
  onDelete: (boardId: string) => void;
  onToast: (text: string, tone?: "info" | "warn" | "error") => void;
  onHintChange: (hint: string) => void;
}

export function BoardSwitcher(props: BoardSwitcherProps) {
  const { boards, activeBoardId, width, height, enabled, onClose, onSwitch, onCreate, onRename, onDelete, onToast, onHintChange } = props;
  const initialIndex = Math.max(
    0,
    boards.findIndex((b) => b.id === activeBoardId),
  );
  const [selected, setSelected] = useState(initialIndex);
  const selectedRef = useRef(selected);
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

  const selectedBoard = boards[Math.max(0, Math.min(selected, boards.length - 1))];

  const startNew = () => {
    setInputBoth("");
    setModeBoth({ kind: "new", value: "" });
  };
  const startRename = () => {
    if (!selectedBoard) return;
    setInputBoth(selectedBoard.name);
    setModeBoth({ kind: "rename", boardId: selectedBoard.id, value: selectedBoard.name });
  };
  const startDelete = () => {
    if (!selectedBoard) return;
    if (boards.length <= 1) {
      onToast("Cannot delete the last board", "warn");
      return;
    }
    setConfirmChoiceBoth("cancel");
    setModeBoth({ kind: "confirmDelete", boardId: selectedBoard.id });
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
        onToast("Board name cannot be empty", "warn");
        return;
      }
      setModeBoth({ kind: "list" });
      onCreate(name);
      onClose();
    } else if (current.kind === "rename") {
      if (name === "") {
        onToast("Board name cannot be empty", "warn");
        return;
      }
      setModeBoth({ kind: "list" });
      onRename(current.boardId, name);
    }
  };

  const confirmDelete = () => {
    const current = modeRef.current;
    if (current.kind !== "confirmDelete") return;
    setModeBoth({ kind: "list" });
    onDelete(current.boardId);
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
    if (key.name === "up" || key.name === "down") {
      key.preventDefault();
      if (boards.length > 0) {
        const delta = key.name === "up" ? -1 : 1;
        const current = Math.max(0, Math.min(selectedRef.current, boards.length - 1));
        setSelectedBoth((current + delta + boards.length) % boards.length);
      }
      return;
    }
    if (key.name === "return" || key.name === "enter" || key.name === "linefeed") {
      key.preventDefault();
      const board = boards[Math.max(0, Math.min(selectedRef.current, boards.length - 1))];
      if (board) {
        onSwitch(board.id);
        close();
      }
      return;
    }
    if (key.ctrl || key.meta || key.option) return;
    const name = key.name.toLowerCase();
    if (name === "n") {
      key.preventDefault();
      startNew();
    } else if (name === "r") {
      key.preventDefault();
      startRename();
    } else if (name === "d" || key.name === "delete" || key.name === "backspace") {
      key.preventDefault();
      startDelete();
    }
  });

  const hint =
    mode.kind === "list"
      ? "↑↓ select · Enter open · n new · r rename · d delete · Esc close"
      : mode.kind === "confirmDelete"
        ? "← → choose · Enter confirm · Esc cancel"
        : "Enter save · Esc cancel";

  useEffect(() => {
    onHintChange(hint);
  }, [hint, onHintChange]);

  const modalWidth = Math.min(64, Math.max(36, width - 4));
  const extras = mode.kind === "confirmDelete" ? 2 : mode.kind === "list" ? 2 : 4;
  const contentNeededHeight = 3 + Math.max(1, boards.length) + extras;
  const availableHeight = Math.max(6, height - 2);
  const modalHeight = Math.min(availableHeight, Math.max(7, contentNeededHeight));
  const needsScroll = contentNeededHeight > availableHeight;
  const left = Math.max(0, Math.floor((width - modalWidth) / 2));
  const top = Math.max(0, Math.floor((height - modalHeight) / 2));
  const confirmBoard = mode.kind === "confirmDelete" ? boards.find((b) => b.id === mode.boardId) : undefined;
  const boardRows = boards.map((board, index) => {
    const isSelected = index === Math.max(0, Math.min(selected, boards.length - 1));
    const isActive = board.id === activeBoardId;
    const taskCount = board.columns.reduce((sum, c) => sum + c.tasks.length, 0);
    return (
      <box
        key={board.id}
        height={1}
        flexDirection="row"
        paddingLeft={1}
        paddingRight={1}
        backgroundColor={isSelected ? theme.accent : undefined}
        onMouseDown={() => {
          setSelectedBoth(index);
          onSwitch(board.id);
          close();
        }}
      >
        <text fg={isSelected ? theme.bg : isActive ? theme.green : theme.dim} width={2} selectable={false}>
          {isActive ? "●" : " "}
        </text>
        <text
          fg={isSelected ? theme.bg : theme.text}
          attributes={isSelected ? TextAttributes.BOLD : 0}
          flexGrow={1}
          wrapMode="none"
          selectable={false}
        >
          {board.name}
        </text>
        <text fg={isSelected ? theme.bg : theme.dim} wrapMode="none" selectable={false}>
          {`${board.columns.length} cols · ${taskCount} tasks`}
        </text>
      </box>
    );
  });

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
          <text fg={theme.text} attributes={TextAttributes.BOLD} selectable={false}>
            Boards
          </text>
          <box flexGrow={1} />
          <text fg={theme.dim} wrapMode="none" selectable={false}>
            {`${boards.length}`}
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
            {boardRows}
          </scrollbox>
        ) : (
          <box flexDirection="column" flexShrink={0}>
            {boardRows}
          </box>
        )}

        {mode.kind === "new" || mode.kind === "rename" ? (
          <box flexShrink={0} height={1} flexDirection="row" marginTop={1} paddingLeft={1} paddingRight={1}>
            <text fg={theme.accent} selectable={false}>
              {mode.kind === "new" ? "New board name: " : "Rename to: "}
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
                placeholder="Board name"
                flexGrow={1}
                flexBasis={0}
                minWidth={0}
                backgroundColor="transparent"
                focusedBackgroundColor="transparent"
                textColor={theme.text}
                placeholderColor={theme.dim}
                cursorColor={theme.accent}
                maxLength={80}
              />
            </box>
          </box>
        ) : null}

        {mode.kind === "confirmDelete" ? (
          <box flexShrink={0} height={1} flexDirection="row" marginTop={1} paddingLeft={1} paddingRight={1}>
            <text fg={theme.red} flexGrow={1} wrapMode="none" selectable={false}>
              {`Delete "${confirmBoard?.name ?? "board"}" and all its tasks? `}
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
                    + New board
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
