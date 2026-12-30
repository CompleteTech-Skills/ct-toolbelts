export type ScreenRow = {
  id: string;
  text: string;
  detail?: string;
  selected: boolean;
};

export type ScreenAction = {
  id: string;
  label: string;
  enabled: boolean;
  confirm: boolean;
};

export type ScreenView = {
  title: string;
  query: string;
  notices: readonly string[];
  rows: readonly ScreenRow[];
  actions: readonly ScreenAction[];
};

export type ScreenEvent =
  | { type: "query"; text: string }
  | { type: "toggle"; rowId: string }
  | { type: "action"; actionId: string; rowId: string | null }
  | { type: "close" };

type ScreenPart = "query" | "rows" | "actions";

const ANSI_OSC_RE = /(?:\x1b\]|\x9d)[\s\S]*?(?:\x07|\x1b\\|\x9c)/g;
const ANSI_CSI_RE = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g;
const ANSI_ESC_RE = /\x1b[@-Z\\-_]/g;
const UNSAFE_CHARS_RE =
  /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]+/g;

function replaceUnsafeWithSpace(text: string): string {
  return text
    .replace(ANSI_OSC_RE, " ")
    .replace(ANSI_CSI_RE, " ")
    .replace(ANSI_ESC_RE, " ")
    .replace(UNSAFE_CHARS_RE, " ");
}

function sanitizeDisplay(text: string): string {
  return replaceUnsafeWithSpace(text).trim();
}

function sanitizeQueryInput(text: string): string {
  return replaceUnsafeWithSpace(text);
}

function codePointWidth(ch: string): number {
  const codePoint = ch.codePointAt(0) ?? 0;
  if (/\p{Mark}/u.test(ch) || codePoint === 0x200d) {
    return 0;
  }
  if (
    codePoint >= 0x1100 &&
    (codePoint <= 0x115f ||
      codePoint === 0x2329 ||
      codePoint === 0x232a ||
      (codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f) ||
      (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
      (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
      (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
      (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
      (codePoint >= 0xff00 && codePoint <= 0xff60) ||
      (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
      (codePoint >= 0x1f300 && codePoint <= 0x1faff) ||
      (codePoint >= 0x20000 && codePoint <= 0x3fffd))
  ) {
    return 2;
  }
  return 1;
}

function wrapLine(text: string, width: number): string[] {
  if (text.length === 0) {
    return [""];
  }
  const out: string[] = [];
  let current = "";
  let currentWidth = 0;
  for (const ch of text) {
    const chWidth = codePointWidth(ch);
    if (chWidth > width) {
      if (currentWidth > 0) {
        out.push(current);
        current = "";
        currentWidth = 0;
      }
      out.push("?");
      continue;
    }
    if (currentWidth + chWidth > width) {
      out.push(current);
      current = ch;
      currentWidth = chWidth;
    } else {
      current += ch;
      currentWidth += chWidth;
    }
  }
  if (current.length > 0 || out.length === 0) {
    out.push(current);
  }
  return out;
}

function copyView(view: ScreenView): ScreenView {
  return {
    title: view.title,
    query: view.query,
    notices: [...view.notices],
    rows: view.rows.map((row) => ({ ...row })),
    actions: view.actions.map((action) => ({ ...action })),
  };
}

function nextPart(part: ScreenPart, delta: 1 | -1): ScreenPart {
  const order: readonly ScreenPart[] = ["query", "rows", "actions"];
  const index = order.indexOf(part);
  return order[(index + delta + order.length) % order.length] ?? "query";
}

function dropLastCodePoint(text: string): string {
  const points = Array.from(text);
  if (points.length === 0) {
    return "";
  }
  points.pop();
  return points.join("");
}

export function createScreen(
  view: ScreenView,
  emit: (event: ScreenEvent) => void,
): {
  render(width: number): string[];
  handleInput(data: string): void;
  update(view: ScreenView): void;
} {
  let currentView = copyView(view);
  let queryText = currentView.query;
  let part: ScreenPart = "query";
  let focusedRowId: string | null = currentView.rows[0]?.id ?? null;
  let actionIndex = 0;
  let pendingConfirmActionId: string | null = null;

  function cancelConfirm(): void {
    pendingConfirmActionId = null;
  }

  function findRowIndex(id: string | null): number {
    if (id === null) {
      return -1;
    }
    return currentView.rows.findIndex((row) => row.id === id);
  }

  function moveInsidePart(delta: -1 | 1): void {
    if (part === "rows") {
      if (currentView.rows.length === 0) {
        focusedRowId = null;
        return;
      }
      const index = findRowIndex(focusedRowId);
      if (index === -1) {
        focusedRowId =
          delta > 0
            ? (currentView.rows[0]?.id ?? null)
            : (currentView.rows[currentView.rows.length - 1]?.id ?? null);
        return;
      }
      const target = Math.max(
        0,
        Math.min(currentView.rows.length - 1, index + delta),
      );
      focusedRowId = currentView.rows[target]?.id ?? null;
      return;
    }
    if (part === "actions") {
      if (currentView.actions.length === 0) {
        actionIndex = 0;
        return;
      }
      actionIndex = Math.max(
        0,
        Math.min(currentView.actions.length - 1, actionIndex + delta),
      );
    }
  }

  function render(width: number): string[] {
    const safeWidth = Number.isFinite(width)
      ? Math.max(1, Math.floor(width))
      : 1;
    const logicalLines: string[] = [];

    logicalLines.push(sanitizeDisplay(currentView.title));

    for (const notice of currentView.notices) {
      logicalLines.push(`! ${sanitizeDisplay(notice)}`);
    }

    const queryMarker = part === "query" ? ">" : " ";
    logicalLines.push(`${queryMarker} Query: ${sanitizeQueryInput(queryText)}`);

    if (currentView.rows.length === 0) {
      logicalLines.push("  (no items)");
    } else {
      for (const row of currentView.rows) {
        const focusMarker = row.id === focusedRowId ? ">" : " ";
        const selectedMarker = row.selected ? "[x]" : "[ ]";
        const text = sanitizeDisplay(row.text);
        const detail =
          row.detail !== undefined ? sanitizeDisplay(row.detail) : "";
        const suffix = detail.length > 0 ? ` - ${detail}` : "";
        logicalLines.push(`${focusMarker} ${selectedMarker} ${text}${suffix}`);
      }
    }

    for (let i = 0; i < currentView.actions.length; i += 1) {
      const action = currentView.actions[i];
      if (!action) {
        continue;
      }
      const focusMarker = part === "actions" && i === actionIndex ? ">" : " ";
      const availability = action.enabled ? "" : " (not available)";
      logicalLines.push(
        `${focusMarker} ${sanitizeDisplay(action.label)}${availability}`,
      );
    }

    if (pendingConfirmActionId !== null) {
      const pending = currentView.actions.find(
        (action) => action.id === pendingConfirmActionId,
      );
      if (pending) {
        logicalLines.push(
          `Confirm ${sanitizeDisplay(pending.label)}? Enter to confirm, Escape to cancel`,
        );
      }
    }

    logicalLines.push(
      "Tab: move | Up/Down: select | Space: toggle | Enter: run | Esc: close",
    );

    const rendered: string[] = [];
    for (const line of logicalLines) {
      for (const wrapped of wrapLine(line, safeWidth)) {
        rendered.push(wrapped);
      }
    }
    return rendered;
  }

  function handleInput(data: string): void {
    if (data.length === 0) {
      return;
    }

    if (data === "\t") {
      cancelConfirm();
      part = nextPart(part, 1);
      return;
    }

    if (data === "\x1b[Z") {
      cancelConfirm();
      part = nextPart(part, -1);
      return;
    }

    if (data === "\x1b[A") {
      cancelConfirm();
      moveInsidePart(-1);
      return;
    }

    if (data === "\x1b[B") {
      cancelConfirm();
      moveInsidePart(1);
      return;
    }

    if (data === "\x1b") {
      if (pendingConfirmActionId !== null) {
        cancelConfirm();
        return;
      }
      emit({ type: "close" });
      return;
    }

    if (data === "\r") {
      if (part === "query") {
        cancelConfirm();
        emit({ type: "query", text: queryText });
        return;
      }
      if (part === "actions") {
        const action = currentView.actions[actionIndex];
        if (!action || !action.enabled) {
          cancelConfirm();
          return;
        }
        if (action.confirm) {
          if (pendingConfirmActionId === action.id) {
            cancelConfirm();
            emit({
              type: "action",
              actionId: action.id,
              rowId: focusedRowId,
            });
          } else {
            pendingConfirmActionId = action.id;
          }
          return;
        }
        cancelConfirm();
        emit({ type: "action", actionId: action.id, rowId: focusedRowId });
        return;
      }
      cancelConfirm();
      return;
    }

    if (data === " ") {
      cancelConfirm();
      if (part === "rows") {
        if (focusedRowId !== null && findRowIndex(focusedRowId) !== -1) {
          emit({ type: "toggle", rowId: focusedRowId });
        }
        return;
      }
      if (part === "query") {
        queryText += " ";
      }
      return;
    }

    if (data === "\x7f" || data === "\b") {
      cancelConfirm();
      if (part === "query") {
        queryText = dropLastCodePoint(queryText);
      }
      return;
    }

    // Any other input (typed text, pasted chunks with line breaks, unknown escapes)
    // never runs an action, toggles a row, or closes the screen.
    cancelConfirm();
    if (part === "query") {
      queryText += sanitizeQueryInput(data);
    }
  }

  function update(nextView: ScreenView): void {
    currentView = copyView(nextView);
    queryText = currentView.query;
    pendingConfirmActionId = null;

    if (focusedRowId !== null && findRowIndex(focusedRowId) === -1) {
      focusedRowId = null;
    }

    if (currentView.actions.length === 0) {
      actionIndex = 0;
    } else if (actionIndex >= currentView.actions.length) {
      actionIndex = currentView.actions.length - 1;
    }
  }

  return { render, handleInput, update };
}
