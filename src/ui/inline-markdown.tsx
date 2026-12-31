import { TextAttributes } from "@opentui/core";
import type { ReactNode } from "react";
import { theme } from "./theme.ts";

const INLINE_RE =
  /`([^`]+)`|\*\*([^*]+)\*\*|~~([^~]+)~~|\*([^*\n]+)\*|_([^_\n]+)_|\[([^\]]+)\]\(([^)]+)\)/g;

/** Render a subset of inline markdown as styled text spans. */
export function renderInlineMarkdown(text: string, baseColor: string = theme.text): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let key = 0;
  INLINE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = INLINE_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const [full, code, bold, strike, italicStar, italicUnderscore, linkLabel] = match;
    if (code !== undefined) {
      nodes.push(
        <span key={key++} fg={theme.pink} bg={theme.panelAlt}>
          {code}
        </span>,
      );
    } else if (bold !== undefined) {
      nodes.push(
        <span key={key++} fg={baseColor} attributes={TextAttributes.BOLD}>
          {bold}
        </span>,
      );
    } else if (strike !== undefined) {
      nodes.push(
        <span key={key++} fg={theme.dim} attributes={TextAttributes.STRIKETHROUGH}>
          {strike}
        </span>,
      );
    } else if (italicStar !== undefined || italicUnderscore !== undefined) {
      nodes.push(
        <span key={key++} fg={baseColor} attributes={TextAttributes.ITALIC}>
          {italicStar ?? italicUnderscore}
        </span>,
      );
    } else if (linkLabel !== undefined) {
      nodes.push(
        <span key={key++} fg={theme.sky} attributes={TextAttributes.UNDERLINE}>
          {linkLabel}
        </span>,
      );
    } else {
      nodes.push(full);
    }
    lastIndex = match.index + full.length;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}
