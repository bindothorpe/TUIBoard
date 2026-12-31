/** Four-pointed star glyph marking agent-authored history entries. */
export const AGENT_HISTORY_ICON = "✦";

export function agentHistoryLabel(summary: string): string {
  return `${AGENT_HISTORY_ICON} Agent: ${summary}`;
}

export function agentToast(summary: string): string {
  return `Agent: ${summary}`;
}
