import { createClipboard, createHostClipboard, createRendererClipboardAdapter } from "@opentui/core";
import type { CliRenderer } from "@opentui/core";

export interface ClipboardBridge {
  writeText(text: string): Promise<boolean>;
  readText(): Promise<string | null>;
  dispose(): Promise<void>;
}

/** System clipboard through the native host pasteboard with OSC 52 fallback. */
export function createSystemClipboard(renderer: CliRenderer): ClipboardBridge {
  const host = createHostClipboard();
  const clipboard = createClipboard({
    host,
    terminal: createRendererClipboardAdapter(renderer),
  });
  return {
    async writeText(text: string): Promise<boolean> {
      try {
        const result = await clipboard.writeText(text, { destination: "best-available" });
        return result.host.status === "written" || result.terminal.status === "attempted";
      } catch {
        return false;
      }
    },
    async readText(): Promise<string | null> {
      try {
        const result = await clipboard.read({ preferredTypes: ["text/plain"] });
        if (result.status !== "read") return null;
        return new TextDecoder().decode(result.representation.bytes);
      } catch {
        return null;
      }
    },
    async dispose(): Promise<void> {
      await clipboard.dispose();
    },
  };
}
