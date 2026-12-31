/**
 * OpenCode-inspired palette with blue as the only primary color:
 * pure black canvas, dark gray panels, blue focus/selection, and semantic
 * priority/status colors (green Low, blue Medium, amber High, red Urgent/errors).
 */
export const theme = {
  bg: "#000000",
  panel: "#0a0a0a",
  panelAlt: "#050505",
  card: "#161616",
  cardSelected: "#232323",
  cardHover: "#1c1c1c",
  border: "#333333",
  borderActive: "#5f87ff",
  borderDim: "#1f1f1f",
  text: "#eeeeee",
  subtext: "#a0a0a0",
  dim: "#6a6a6a",
  accent: "#5f87ff",
  green: "#9ece6a",
  yellow: "#e0af68",
  red: "#f7768e",
  blue: "#5f87ff",
  mauve: "#7aa2f7",
  pink: "#7dcfff",
  sky: "#7aa2f7",
  peach: "#5f87ff",
  codeBg: "#0d0d0d",
  inputBg: "#1a1a1a",
  inputFocusBg: "#2a2a2a",
  overlayBg: "#1e1e1e",
  overlayBorder: "#1e1e1e",
  selectionBg: "#333333",
  todoDone: "#6a6a6a",
  toastInfoBg: "#262626",
  toastWarnBg: "#5f87ff",
  toastErrorBg: "#f7768e",
} as const;
