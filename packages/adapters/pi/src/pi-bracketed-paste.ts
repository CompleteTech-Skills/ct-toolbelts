import { createScreen, type ScreenEvent, type ScreenView } from "./screen.ts";

type ScreenPart = "query" | "rows" | "actions";

export type PiScreen = ReturnType<typeof createScreen>;

export type PiBracketedPasteScreen = PiScreen & {
  hasPendingPaste(): boolean;
};

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

const ANSI_OSC_RE = /(?:\x1b\]|\x9d)[\s\S]*?(?:\x07|\x1b\\|\x9c)/g;
const ANSI_CSI_RE = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g;
const ANSI_ESC_RE = /\x1b[@-Z\\-_]/g;
const UNSAFE_CHARS_RE =
  /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]+/g;
const ESCAPE_DELAY_MS = 30;

type TimerApi = {
  setTimeout(callback: () => void, delay: number): unknown;
  clearTimeout(handle: unknown): void;
};

const timers = globalThis as unknown as TimerApi;

function sanitizePastedQuery(text: string): string {
  return text
    .replace(ANSI_OSC_RE, " ")
    .replace(ANSI_CSI_RE, " ")
    .replace(ANSI_ESC_RE, " ")
    .replace(UNSAFE_CHARS_RE, " ");
}

function nextPart(part: ScreenPart, delta: 1 | -1): ScreenPart {
  const order: readonly ScreenPart[] = ["query", "rows", "actions"];
  const index = order.indexOf(part);
  return order[(index + delta + order.length) % order.length] ?? "query";
}

function trailingPrefixLength(text: string, marker: string): number {
  const maxLen = Math.min(text.length, marker.length - 1);
  for (let len = maxLen; len > 0; len -= 1) {
    if (marker.startsWith(text.slice(text.length - len))) {
      return len;
    }
  }
  return 0;
}

/**
 * Wrap Pi's keyboard screen so bracketed paste sequences (including those
 * split across chunks) are buffered until completion and routed through
 * createScreen's existing query and event model.
 */
export function createPiBracketedPasteScreen(
  view: ScreenView,
  emit: (event: ScreenEvent) => void,
): PiBracketedPasteScreen {
  const screen = createScreen(view, emit);
  let part: ScreenPart = "query";
  let inPaste = false;
  let prefixBuffer = "";
  let pasteBuffer = "";
  let escapeTimer: unknown;

  function clearEscapeTimer(): void {
    if (escapeTimer === undefined) return;
    timers.clearTimeout(escapeTimer);
    escapeTimer = undefined;
  }

  function bufferEscapePrefix(): void {
    prefixBuffer = "\x1b";
    escapeTimer = timers.setTimeout(() => {
      if (prefixBuffer !== "\x1b" || inPaste) return;
      prefixBuffer = "";
      escapeTimer = undefined;
      forwardNormal("\x1b");
    }, ESCAPE_DELAY_MS);
  }

  function forwardNormal(chunk: string): void {
    if (chunk.length === 0) {
      return;
    }
    if (chunk === "\t") {
      part = nextPart(part, 1);
    } else if (chunk === "\x1b[Z") {
      part = nextPart(part, -1);
    }
    screen.handleInput(chunk);
  }

  function applyPaste(pasted: string): void {
    if (pasted.length === 0) {
      return;
    }
    if (part !== "query") {
      // Cancel any pending confirmation without triggering actions, toggles, or query edits.
      screen.handleInput("\x1b[3~");
      return;
    }
    const sanitized = sanitizePastedQuery(pasted);
    if (sanitized.length === 0) {
      return;
    }
    // Control sequences and line breaks are already replaced with spaces, so
    // createScreen cannot treat pasted text as Tab, Enter, Backspace, or Escape.
    screen.handleInput(sanitized);
  }

  function handleInput(data: string): void {
    if (data.length === 0) {
      return;
    }

    if (!inPaste && data === "\x1b") {
      if (prefixBuffer.length === 0) {
        bufferEscapePrefix();
        return;
      }
      const combined = prefixBuffer + data;
      if (
        !combined.includes(PASTE_START) &&
        !PASTE_START.startsWith(combined)
      ) {
        const flushed = prefixBuffer;
        prefixBuffer = "";
        forwardNormal(flushed);
        forwardNormal("\x1b");
        return;
      }
    }

    clearEscapeTimer();
    let remaining = prefixBuffer + data;
    prefixBuffer = "";

    while (remaining.length > 0) {
      if (inPaste) {
        const combined = pasteBuffer + remaining;
        const endIndex = combined.indexOf(PASTE_END);
        if (endIndex === -1) {
          pasteBuffer = combined;
          return;
        }
        const pasted = combined.slice(0, endIndex);
        remaining = combined.slice(endIndex + PASTE_END.length);
        pasteBuffer = "";
        inPaste = false;
        applyPaste(pasted);
        continue;
      }

      const startIndex = remaining.indexOf(PASTE_START);
      if (startIndex !== -1) {
        const before = remaining.slice(0, startIndex);
        if (before.length > 0) {
          forwardNormal(before);
        }
        remaining = remaining.slice(startIndex + PASTE_START.length);
        inPaste = true;
        pasteBuffer = "";
        continue;
      }

      const prefixLen = trailingPrefixLength(remaining, PASTE_START);
      if (prefixLen > 0) {
        const before = remaining.slice(0, remaining.length - prefixLen);
        if (before.length > 0) {
          forwardNormal(before);
        }
        prefixBuffer = remaining.slice(remaining.length - prefixLen);
        if (prefixBuffer === "\x1b") {
          bufferEscapePrefix();
        }
        return;
      }

      forwardNormal(remaining);
      return;
    }
  }

  return {
    render: (width) => screen.render(width),
    handleInput,
    query: () => screen.query(),
    update: (nextView) => {
      if (nextView.focusRowId !== undefined) {
        part = "actions";
      }
      screen.update(nextView);
    },
    focusQuery: () => {
      part = "query";
      screen.focusQuery();
    },
    hasPendingPaste: () => inPaste || prefixBuffer.length > 0,
  };
}
