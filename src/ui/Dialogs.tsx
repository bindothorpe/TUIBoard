import { useRef, useState } from "react";
import { useKeyboard } from "@opentui/react";
import { TextAttributes } from "@opentui/core";
import type { ScrollBoxRenderable } from "@opentui/core";
import { theme } from "./theme.ts";

export interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmLabel?: string;
  width: number;
  height: number;
  enabled: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog(props: ConfirmDialogProps) {
  const { title, message, confirmLabel = "Delete", width, height, enabled, onConfirm, onCancel } = props;
  const [choice, setChoice] = useState<"confirm" | "cancel">("cancel");
  const choiceRef = useRef<"confirm" | "cancel">("cancel");

  const setChoiceBoth = (next: "confirm" | "cancel") => {
    choiceRef.current = next;
    setChoice(next);
  };

  useKeyboard((key) => {
    if (!enabled) return;
    if (key.eventType === "release") return;
    if (key.ctrl && key.name.toLowerCase() === "c") return;
    const name = key.name.toLowerCase();
    if (key.name === "left" || key.name === "right") {
      key.preventDefault();
      setChoiceBoth(key.name === "left" ? "confirm" : "cancel");
      return;
    }
    if (key.name === "return" || key.name === "enter" || key.name === "linefeed") {
      key.preventDefault();
      if (choiceRef.current === "confirm") onConfirm();
      else onCancel();
      return;
    }
    if (key.name === "escape" || name === "n") {
      key.preventDefault();
      onCancel();
      return;
    }
    if (name === "y") {
      key.preventDefault();
      onConfirm();
    }
  });

  const modalWidth = Math.min(58, Math.max(34, width - 4));
  const modalHeight = 8;
  const left = Math.max(0, Math.floor((width - modalWidth) / 2));
  const top = Math.max(0, Math.floor((height - modalHeight) / 2));
  const confirmSelected = choice === "confirm";
  const cancelSelected = choice === "cancel";

  return (
    <box
      position="absolute"
      left={left}
      top={top}
      width={modalWidth}
      height={modalHeight}
      zIndex={80}
      flexDirection="column"
      backgroundColor={theme.overlayBg}
      paddingTop={1}
      paddingBottom={1}
      paddingLeft={2}
      paddingRight={2}
    >
      <text fg={theme.text} attributes={TextAttributes.BOLD} wrapMode="none" selectable={false}>
        {title}
      </text>
      <text fg={theme.subtext} wrapMode="word" selectable={false} marginTop={1}>
        {message}
      </text>
      <box flexGrow={1} />
      <box flexDirection="row" height={1}>
        <box
          backgroundColor={confirmSelected ? theme.red : theme.card}
          paddingLeft={1}
          paddingRight={1}
          onMouseDown={(event) => {
            event.stopPropagation();
            onConfirm();
          }}
        >
          <text
            fg={confirmSelected ? theme.bg : theme.red}
            attributes={confirmSelected ? TextAttributes.BOLD : 0}
            selectable={false}
          >
            {confirmLabel}
          </text>
        </box>
        <box
          marginLeft={1}
          backgroundColor={cancelSelected ? theme.accent : theme.card}
          paddingLeft={1}
          paddingRight={1}
          onMouseDown={(event) => {
            event.stopPropagation();
            onCancel();
          }}
        >
          <text
            fg={cancelSelected ? theme.bg : theme.subtext}
            attributes={cancelSelected ? TextAttributes.BOLD : 0}
            selectable={false}
          >
            Cancel
          </text>
        </box>
      </box>
    </box>
  );
}

const HELP_SECTIONS: { heading: string; rows: [string, string][] }[] = [
  {
    heading: "Board",
    rows: [
      ["← → / Tab", "Move between columns"],
      ["↑ ↓", "Move between cards (columns auto-sort by priority)"],
      ["Enter", "Open selected task; while naming a new task, save it (Enter again opens details)"],
      ["n", "New task in current column: type its name inline, Enter saves, Esc cancels"],
      ["Shift+← →", "Move card to previous / next column"],
      ["Shift+↑ ↓", "Reorder card within its priority group"],
      ["Delete", "Delete selected task (defaults to Cancel)"],
      ["b", "Boards: switch, create, rename, delete"],
      ["c", "Columns: ↑↓ select, Shift+↑↓ reorder, Enter rename, n add, d delete"],
      ["?", "This help (↑↓ scroll)"],
      ["Esc", "Back / close (never quits)"],
    ],
  },
  {
    heading: "Task editor",
    rows: [
      ["↑ ↓", "Move cursor lines inside a block first; at boundaries move blocks; ↑ at top moves to Priority → Title"],
      ["← →", "Change priority when the Priority row is focused"],
      ["Tab / Shift+Tab", "Indent / outdent the active block under the previous eligible parent; never navigates fields"],
      ["Enter", "Split/create a block below; lists continue; an empty todo/bulleted/numbered item is removed and replaced by a fresh paragraph; headings create text; toggle/callout enter children; code inserts a newline"],
      ["Shift+Enter", "Soft line break inside the same block (no paragraph padding)"],
      ["↓ at container end", "Inside a toggle/callout last item, or on the last line of a code block: create a new paragraph outside"],
      ["Markdown triggers", "#/##/### heading, -/*/+ bullet, 1./a./i. numbered, [] todo, > toggle, \" quote, --- divider, ``` code"],
      ["/", "Fixed-size floating block menu that always opens upward and scrolls (type to filter, ↑↓ select, Enter apply, Esc close); includes /turn, /duplicate, /delete"],
      ["Cmd/Ctrl+/", "Block actions & Turn into menu for the active block or selected blocks"],
      ["Images", "Drag/drop or paste an image path/screenshot anywhere in the task to auto-add an image block"],
      ["Cmd/Ctrl+Enter", "Toggle active todo, or collapse/expand a toggle/toggle heading (hint shown when on one); Ctrl+T also toggles"],
      ["Cmd/Ctrl+A", "Select the active block; press again to select all blocks"],
      ["Shift+↑ ↓", "Extend block selection range; arrows move the selection; Enter edits it"],
      ["Cmd/Ctrl+D", "Duplicate the active block or selected block range"],
      ["Backspace/Delete", "Delete selected blocks"],
      ["Option/Alt+↑ ↓", "Move active block or selected range in visible order, re-parenting across nesting boundaries"],
      ["Backspace", "At block start: reset formatted block to text first, then outdent/merge into previous visible block; empty block deletes/merges"],
      ["Ctrl+L", "Open the searchable language menu for the active code block (190+ languages; type to filter, Enter select, or choose Auto to auto-detect)"],
      ["Ctrl+X", "Delete the active block (or selected blocks)"],
      ["Ctrl+P", "Cycle priority (cards re-sort immediately)"],
      ["Esc", "Close task view (closes the slash/action menu first)"],
    ],
  },
  {
    heading: "Undo & clipboard",
    rows: [
      ["Cmd+Z", "Undo last action across the app (typing bursts coalesce)"],
      ["Cmd+Shift+Z", "Redo"],
      ["Ctrl+H", "History sidebar: ← enter · ↑↓ select · Enter restore · → board"],
      ["Cmd+C / Cmd+X", "Copy / cut selected text or the active block; with block selection copy/cut whole blocks as Markdown"],
      ["Cmd+V", "Paste at the cursor; block-selection clipboard pastes cloned blocks"],
    ],
  },
  {
    heading: "Mouse & quit",
    rows: [
      ["Click", "Select column / open card / click chips, checkboxes, toggle arrows, menu items"],
      ["Drag", "Move a card to another column or reorder it; drop an image path/screenshot onto the task to add an image block"],
      ["Wheel", "Scroll columns and the task editor"],
      ["Ctrl+C ×2", "Quit guard: saves unsaved changes first; press again once saved to close"],
    ],
  },
];

export interface HelpOverlayProps {
  width: number;
  height: number;
  enabled: boolean;
  onClose: () => void;
}

export function HelpOverlay(props: HelpOverlayProps) {
  const { width, height, enabled, onClose } = props;
  const scrollRef = useRef<ScrollBoxRenderable | null>(null);

  useKeyboard((key) => {
    if (!enabled) return;
    if (key.eventType === "release") return;
    if (key.ctrl && key.name.toLowerCase() === "c") return;
    const scroll = scrollRef.current;
    if (
      scroll &&
      (key.name === "up" ||
        key.name === "down" ||
        key.name === "pageup" ||
        key.name === "pagedown" ||
        key.name === "home" ||
        key.name === "end")
    ) {
      key.preventDefault();
      if (key.name === "up") scroll.scrollBy(-1);
      else if (key.name === "down") scroll.scrollBy(1);
      else if (key.name === "pageup") scroll.scrollBy(-6);
      else if (key.name === "pagedown") scroll.scrollBy(6);
      else if (key.name === "home") scroll.scrollTo(0);
      else scroll.scrollTo(Number.POSITIVE_INFINITY);
      return;
    }
    if (key.name === "escape" || key.name === "?" || key.sequence === "?" || key.name === "return") {
      key.preventDefault();
      onClose();
    }
  });

  const lineCount = HELP_SECTIONS.reduce((sum, section) => sum + section.rows.length + 2, 0) + 3;
  const modalWidth = Math.min(78, Math.max(36, width - 4));
  const contentNeededHeight = lineCount + 4;
  const availableHeight = Math.max(6, height - 2);
  const modalHeight = Math.min(availableHeight, Math.max(8, contentNeededHeight));
  const needsScroll = contentNeededHeight > availableHeight;
  const left = Math.max(0, Math.floor((width - modalWidth) / 2));
  const top = Math.max(0, Math.floor((height - modalHeight) / 2));
  const helpContent = HELP_SECTIONS.flatMap((section) => [
    <box key={`h-${section.heading}`} height={1} marginTop={1}>
      <text fg={theme.subtext} attributes={TextAttributes.BOLD} selectable={false}>
        {section.heading}
      </text>
    </box>,
    ...section.rows.map(([keys, description]) => (
      <box key={`${section.heading}-${keys}`} height={1} flexDirection="row">
        <text fg={theme.accent} attributes={TextAttributes.BOLD} width={18} wrapMode="none" selectable={false}>
          {keys}
        </text>
        <text fg={theme.text} flexGrow={1} wrapMode="none" selectable={false}>
          {description}
        </text>
      </box>
    )),
  ]);

  return (
    <box
      position="absolute"
      left={left}
      top={top}
      width={modalWidth}
      height={modalHeight}
      zIndex={70}
      flexDirection="column"
      backgroundColor={theme.overlayBg}
      paddingTop={1}
      paddingBottom={1}
      paddingLeft={1}
      paddingRight={1}
    >
      <box height={1} flexShrink={0} flexDirection="row" alignItems="center">
        <text fg={theme.text} attributes={TextAttributes.BOLD} selectable={false}>
          Keyboard &amp; mouse help
        </text>
        <box flexGrow={1} />
        <text fg={theme.dim} selectable={false}>
          {`${HELP_SECTIONS.length} sections`}
        </text>
      </box>
      <box flexDirection="column" flexGrow={1} minHeight={0}>
        {needsScroll ? (
          <scrollbox
            ref={(element) => {
              scrollRef.current = element;
            }}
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
            {helpContent}
          </scrollbox>
        ) : (
          <box flexDirection="column" flexShrink={0}>
            {helpContent}
          </box>
        )}
      </box>
    </box>
  );
}

export interface ToastProps {
  text: string;
  tone: "info" | "warn" | "error";
  width: number;
}

export function Toast({ text, tone, width }: ToastProps) {
  const bg = tone === "warn" ? theme.toastWarnBg : tone === "error" ? theme.toastErrorBg : theme.toastInfoBg;
  const fg = tone === "info" ? theme.text : theme.bg;
  const toastWidth = Math.min(width - 2, Math.max(20, text.length + 4));
  const left = Math.max(1, Math.floor((width - toastWidth) / 2));
  return (
    <box
      position="absolute"
      bottom={3}
      left={left}
      width={toastWidth}
      height={1}
      zIndex={100}
      backgroundColor={bg}
      paddingLeft={1}
      paddingRight={1}
      overflow="hidden"
      border={false}
    >
      <text fg={fg} wrapMode="none" attributes={TextAttributes.BOLD} selectable={false}>
        {text}
      </text>
    </box>
  );
}
