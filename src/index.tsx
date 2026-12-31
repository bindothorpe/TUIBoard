import { createCliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { App } from "./App.tsx";

const renderer = await createCliRenderer({
  // Ctrl+C is handled by the app: two presses within 2 seconds quit.
  exitOnCtrlC: false,
  exitSignals: [],
  autoFocus: false,
  // Kitty keyboard protocol lets terminals such as Ghostty report Cmd as
  // "super" (Cmd+Z undo) and disambiguates Ctrl+H from Backspace.
  useKittyKeyboard: {},
});

renderer.once("destroy", () => {
  void renderer.closed.then(
    () => process.exit(0),
    () => process.exit(0),
  );
});

createRoot(renderer).render(<App />);
