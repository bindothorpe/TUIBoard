import { TextAttributes } from "@opentui/core";
import { theme } from "./theme.ts";

export interface HistorySidebarProps {
  entries: readonly string[];
  currentIndex: number;
  selectedIndex: number;
  focused: boolean;
  width: number;
  height: number;
  onPick: (index: number) => void;
}

function ellipsize(text: string, max: number): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  if (max === 1) return "…";
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

/** Left-docked action history timeline, newest first, with current/undo/redo markers. */
export function HistorySidebar({
  entries,
  currentIndex,
  selectedIndex,
  focused,
  width,
  height,
  onPick,
}: HistorySidebarProps) {
  const maxRows = Math.max(1, height - 2);
  const count = entries.length;
  const safeSelected = Math.max(0, Math.min(selectedIndex, Math.max(0, count - 1)));
  const visualSelected = count - 1 - safeSelected;
  const maxStart = Math.max(0, count - maxRows);
  const start = Math.max(0, Math.min(maxStart, visualSelected - Math.floor(maxRows / 2)));
  const visibleCount = Math.min(maxRows, Math.max(0, count - start));
  const visible = Array.from({ length: visibleCount }, (_, offset) => {
    const position = start + offset;
    const index = count - 1 - position;
    return { index, label: entries[index] ?? "" };
  });
  const labelWidth = Math.max(1, width - 4);
  const position = count > 0 ? `${Math.min(currentIndex + 1, count)}/${count}` : "0/0";

  return (
    <box
      id="history-sidebar"
      width={width}
      height={height}
      flexShrink={0}
      flexDirection="column"
      backgroundColor={theme.panel}
      paddingTop={1}
      overflow="hidden"
    >
      <box height={1} flexShrink={0} flexDirection="row" alignItems="center" paddingLeft={1} paddingRight={1}>
        <text fg={theme.accent} attributes={TextAttributes.BOLD} selectable={false}>
          History
        </text>
        <box flexGrow={1} />
        <text fg={theme.dim} wrapMode="none" selectable={false}>
          {position}
        </text>
      </box>
      <box flexGrow={1} minHeight={0} flexDirection="column" overflow="hidden">
        {visible.map(({ index, label }) => {
          const isCurrent = index === currentIndex;
          const isFuture = index > currentIndex;
          const isSelected = focused && index === safeSelected;
          const marker = isCurrent ? "●" : isFuture ? "↷" : "↶";
          const fg = isSelected
            ? theme.bg
            : isCurrent
              ? theme.text
              : isFuture
                ? theme.dim
                : theme.subtext;
          const markerFg = isSelected ? theme.bg : isCurrent ? theme.accent : isFuture ? theme.dim : theme.subtext;
          const attrs = isCurrent || isSelected ? TextAttributes.BOLD : 0;
          return (
            <box
              key={index}
              id={`history-row:${index}`}
              height={1}
              flexShrink={0}
              flexDirection="row"
              alignItems="center"
              paddingLeft={1}
              paddingRight={1}
              backgroundColor={isSelected ? theme.accent : undefined}
              onMouseDown={(event) => {
                event.stopPropagation();
                onPick(index);
              }}
            >
              <text fg={markerFg} width={2} wrapMode="none" selectable={false}>
                {marker}
              </text>
              <text fg={fg} attributes={attrs} flexGrow={1} wrapMode="none" selectable={false}>
                {ellipsize(label, labelWidth)}
              </text>
            </box>
          );
        })}
      </box>
    </box>
  );
}
