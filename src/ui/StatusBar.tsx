import { TextAttributes } from "@opentui/core";
import { theme } from "./theme.ts";

export interface StatusBarAction {
  id?: string;
  label: string;
  color: string;
  bold?: boolean;
  onPress: () => void;
}

export interface StatusBarProps {
  hint: string;
  action?: StatusBarAction;
}

/** Persistent bottom bar whose hint/action changes with the active view. */
export function StatusBar({ hint, action }: StatusBarProps) {
  return (
    <box
      height={2}
      flexShrink={0}
      flexDirection="row"
      backgroundColor={theme.panel}
      paddingTop={1}
      paddingLeft={2}
      paddingRight={2}
    >
      <box flexGrow={1} minWidth={0} overflow="hidden">
        <text fg={theme.dim} wrapMode="none" selectable={false}>
          {hint}
        </text>
      </box>
      {action ? (
        <box
          id={action.id}
          flexShrink={0}
          onMouseDown={(event) => {
            event.stopPropagation();
            action.onPress();
          }}
        >
          <text
            fg={action.color}
            attributes={action.bold ? TextAttributes.BOLD : 0}
            wrapMode="none"
            selectable={false}
          >
            {`  ${action.label} `}
          </text>
        </box>
      ) : null}
    </box>
  );
}
