import { TextAttributes } from "@opentui/core";
import { theme } from "./theme.ts";

export interface HeaderProps {
  boardName: string;
  taskName?: string;
  width: number;
  onOpenBoards: () => void;
}

const BRAND = "▣ TUIBoard";
const SEPARATOR = "  /  ";
const HEADER_PADDING = 4;

export function ellipsizeText(text: string, max: number): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  if (max === 1) return "…";
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

export function breadcrumbLabels(boardName: string, taskName: string | undefined, width: number): { board: string; task?: string } {
  const available = Math.max(0, width - HEADER_PADDING);
  const base = BRAND.length + SEPARATOR.length;
  if (taskName === undefined) {
    return { board: ellipsizeText(boardName, available - base) };
  }
  const budget = available - base - SEPARATOR.length;
  if (boardName.length < budget) {
    return {
      board: boardName,
      task: ellipsizeText(taskName, budget - boardName.length),
    };
  }
  const taskShare = Math.min(taskName.length, Math.max(1, Math.floor(budget / 2)));
  const boardShare = Math.max(0, budget - taskShare);
  const board = ellipsizeText(boardName, boardShare);
  return {
    board,
    task: ellipsizeText(taskName, Math.max(0, budget - board.length)),
  };
}

/** Single breadcrumb row: TUIBoard / Board [/ Task], with breathing room below. */
export function Header({ boardName, taskName, width, onOpenBoards }: HeaderProps) {
  const labels = breadcrumbLabels(boardName, taskName, width);
  return (
    <box
      height={3}
      flexShrink={0}
      flexDirection="column"
      backgroundColor={theme.panel}
      paddingTop={1}
      paddingBottom={1}
      paddingLeft={2}
      paddingRight={2}
    >
      <box height={1} flexDirection="row" alignItems="center" overflow="hidden">
        <box onMouseDown={onOpenBoards}>
          <text fg={theme.accent} attributes={TextAttributes.BOLD} selectable={false}>
            {BRAND}
          </text>
        </box>
        <text fg={theme.dim} selectable={false}>
          {SEPARATOR}
        </text>
        <box id="header-board-name" onMouseDown={onOpenBoards}>
          <text fg={theme.text} attributes={TextAttributes.BOLD} wrapMode="none" selectable={false}>
            {labels.board}
          </text>
        </box>
        {taskName !== undefined ? (
          <>
            <text fg={theme.dim} selectable={false}>
              {SEPARATOR}
            </text>
            <text fg={theme.text} attributes={TextAttributes.BOLD} wrapMode="none" selectable={false}>
              {labels.task ?? ""}
            </text>
          </>
        ) : null}
        <box flexGrow={1} />
      </box>
    </box>
  );
}
