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
  focusRowId?: string;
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

const WIDE_CODE_POINT_RANGES: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f],
  [0x231a, 0x231b],
  [0x2329, 0x232a],
  [0x23e9, 0x23ec],
  [0x23f0, 0x23f0],
  [0x23f3, 0x23f3],
  [0x25fd, 0x25fe],
  [0x2614, 0x2615],
  [0x2648, 0x2653],
  [0x267f, 0x267f],
  [0x2693, 0x2693],
  [0x26a1, 0x26a1],
  [0x26aa, 0x26ab],
  [0x26bd, 0x26be],
  [0x26c4, 0x26c5],
  [0x26ce, 0x26ce],
  [0x26d4, 0x26d4],
  [0x26ea, 0x26ea],
  [0x26f2, 0x26f3],
  [0x26f5, 0x26f5],
  [0x26fa, 0x26fa],
  [0x26fd, 0x26fd],
  [0x2705, 0x2705],
  [0x270a, 0x270b],
  [0x2728, 0x2728],
  [0x274c, 0x274c],
  [0x274e, 0x274e],
  [0x2753, 0x2755],
  [0x2757, 0x2757],
  [0x2795, 0x2797],
  [0x27b0, 0x27b0],
  [0x27bf, 0x27bf],
  [0x2b1b, 0x2b1c],
  [0x2b50, 0x2b50],
  [0x2b55, 0x2b55],
  [0x2e80, 0x2e99],
  [0x2e9b, 0x2ef3],
  [0x2f00, 0x2fd5],
  [0x2ff0, 0x2ffb],
  [0x3000, 0x303e],
  [0x3041, 0x3096],
  [0x3099, 0x30ff],
  [0x3105, 0x312f],
  [0x3131, 0x318e],
  [0x3190, 0x31e3],
  [0x31f0, 0x321e],
  [0x3220, 0x3247],
  [0x3250, 0x4dbf],
  [0x4e00, 0xa48c],
  [0xa490, 0xa4c6],
  [0xa960, 0xa97c],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe52],
  [0xfe54, 0xfe66],
  [0xfe68, 0xfe6b],
  [0xff01, 0xff60],
  [0xffe0, 0xffe6],
  [0x16fe0, 0x16fe4],
  [0x16ff0, 0x16ff1],
  [0x17000, 0x187f7],
  [0x18800, 0x18cd5],
  [0x18d00, 0x18d08],
  [0x1aff0, 0x1aff3],
  [0x1aff5, 0x1affb],
  [0x1affd, 0x1affe],
  [0x1b000, 0x1b122],
  [0x1b132, 0x1b132],
  [0x1b150, 0x1b152],
  [0x1b155, 0x1b155],
  [0x1b164, 0x1b167],
  [0x1b170, 0x1b2fb],
  [0x1f004, 0x1f004],
  [0x1f0cf, 0x1f0cf],
  [0x1f18e, 0x1f18e],
  [0x1f191, 0x1f19a],
  [0x1f200, 0x1f202],
  [0x1f210, 0x1f23b],
  [0x1f240, 0x1f248],
  [0x1f250, 0x1f251],
  [0x1f260, 0x1f265],
  [0x1f300, 0x1f320],
  [0x1f32d, 0x1f335],
  [0x1f337, 0x1f37c],
  [0x1f37e, 0x1f393],
  [0x1f3a0, 0x1f3ca],
  [0x1f3cf, 0x1f3d3],
  [0x1f3e0, 0x1f3f0],
  [0x1f3f4, 0x1f3f4],
  [0x1f3f8, 0x1f43e],
  [0x1f440, 0x1f440],
  [0x1f442, 0x1f4fc],
  [0x1f4ff, 0x1f53d],
  [0x1f54b, 0x1f54e],
  [0x1f550, 0x1f567],
  [0x1f57a, 0x1f57a],
  [0x1f595, 0x1f596],
  [0x1f5a4, 0x1f5a4],
  [0x1f5fb, 0x1f64f],
  [0x1f680, 0x1f6c5],
  [0x1f6cc, 0x1f6cc],
  [0x1f6d0, 0x1f6d2],
  [0x1f6d5, 0x1f6d7],
  [0x1f6dc, 0x1f6df],
  [0x1f6eb, 0x1f6ec],
  [0x1f6f4, 0x1f6fc],
  [0x1f7e0, 0x1f7eb],
  [0x1f7f0, 0x1f7f0],
  [0x1f90c, 0x1f93a],
  [0x1f93c, 0x1f945],
  [0x1f947, 0x1f9ff],
  [0x1fa70, 0x1fa7c],
  [0x1fa80, 0x1fa88],
  [0x1fa90, 0x1fabd],
  [0x1fabf, 0x1fac5],
  [0x1face, 0x1fadb],
  [0x1fae0, 0x1fae8],
  [0x1faf0, 0x1faf8],
  [0x20000, 0x2fffd],
  [0x30000, 0x3fffd],
];
const EMOJI_PRESENTATION_RE = /\p{Emoji_Presentation}/u;

function codePointWidth(ch: string): number {
  const codePoint = ch.codePointAt(0) ?? 0;
  if (/\p{Mark}/u.test(ch) || codePoint === 0x200d) {
    return 0;
  }
  if (
    EMOJI_PRESENTATION_RE.test(ch) ||
    WIDE_CODE_POINT_RANGES.some(
      ([first, last]) => codePoint >= first && codePoint <= last,
    )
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
    ...(view.focusRowId === undefined ? {} : { focusRowId: view.focusRowId }),
  };
}

function nextPart(part: ScreenPart, delta: 1 | -1): ScreenPart {
  const order: readonly ScreenPart[] = ["query", "rows", "actions"];
  const index = order.indexOf(part);
  return order[(index + delta + order.length) % order.length] ?? "query";
}

const graphemeSegmenter = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
});

function graphemes(text: string): string[] {
  return Array.from(graphemeSegmenter.segment(text), (part) => part.segment);
}

function cursorAtOrAfterOffset(text: string, offset: number): number {
  let consumed = 0;
  const parts = graphemes(text);
  for (let index = 0; index < parts.length; index += 1) {
    consumed += parts[index]?.length ?? 0;
    if (consumed >= offset) return index + 1;
  }
  return parts.length;
}

export function createScreen(
  view: ScreenView,
  emit: (event: ScreenEvent) => void,
): {
  render(width: number): string[];
  handleInput(data: string): void;
  update(view: ScreenView): void;
  query(): string;
  focusQuery(): void;
} {
  let currentView = copyView(view);
  let queryText = currentView.query;
  let queryCursor = graphemes(queryText).length;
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
    const queryParts = graphemes(sanitizeQueryInput(queryText));
    const cursor = part === "query" ? "│" : "";
    const queryWithCursor =
      queryParts.slice(0, queryCursor).join("") +
      cursor +
      queryParts.slice(queryCursor).join("");
    logicalLines.push(`${queryMarker} Query: ${queryWithCursor}`);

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

    if (part === "query") {
      if (data === "\x1b[D" || data === "\x1bOD") {
        cancelConfirm();
        queryCursor = Math.max(0, queryCursor - 1);
        return;
      }
      if (data === "\x1b[C" || data === "\x1bOC") {
        cancelConfirm();
        queryCursor = Math.min(graphemes(queryText).length, queryCursor + 1);
        return;
      }
      if (data === "\x1b[H" || data === "\x1b[1~" || data === "\x1bOH") {
        cancelConfirm();
        queryCursor = 0;
        return;
      }
      if (data === "\x1b[F" || data === "\x1b[4~" || data === "\x1bOF") {
        cancelConfirm();
        queryCursor = graphemes(queryText).length;
        return;
      }
      if (data === "\x1b[3~") {
        cancelConfirm();
        const parts = graphemes(queryText);
        const beforeCursor = parts.slice(0, queryCursor).join("");
        parts.splice(queryCursor, 1);
        queryText = parts.join("");
        queryCursor = Math.min(
          graphemes(beforeCursor).length,
          graphemes(queryText).length,
        );
        return;
      }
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
        const parts = graphemes(queryText);
        const beforeCursor = parts.slice(0, queryCursor).join("");
        parts.splice(queryCursor, 0, " ");
        queryText = parts.join("");
        queryCursor = Math.min(
          graphemes(beforeCursor + " ").length,
          graphemes(queryText).length,
        );
      }
      return;
    }

    if (data === "\x7f" || data === "\b") {
      cancelConfirm();
      if (part === "query") {
        const parts = graphemes(queryText);
        if (queryCursor > 0) {
          const beforeCursor = parts.slice(0, queryCursor - 1).join("");
          parts.splice(queryCursor - 1, 1);
          queryText = parts.join("");
          queryCursor = Math.min(
            graphemes(beforeCursor).length,
            graphemes(queryText).length,
          );
        }
      }
      return;
    }

    // Any other input (typed text, pasted chunks with line breaks, unknown escapes)
    // never runs an action, toggles a row, or closes the screen.
    cancelConfirm();
    if (part === "query") {
      // Terminal cursor/editing keys are not text. In particular, sanitizing an
      // escape sequence would otherwise append a visible space to the query.
      if (data.startsWith("\x1b") || /[\x9b]/.test(data)) {
        return;
      }
      const insertion = graphemes(sanitizeQueryInput(data));
      const parts = graphemes(queryText);
      const beforeCursor = parts.slice(0, queryCursor).join("");
      parts.splice(queryCursor, 0, ...insertion);
      queryText = parts.join("");
      queryCursor = cursorAtOrAfterOffset(
        queryText,
        beforeCursor.length + insertion.join("").length,
      );
    }
  }

  function update(nextView: ScreenView): void {
    const previousHostQuery = currentView.query;
    currentView = copyView(nextView);
    if (nextView.focusRowId !== undefined) {
      focusedRowId =
        findRowIndex(nextView.focusRowId) === -1
          ? (currentView.rows[0]?.id ?? null)
          : nextView.focusRowId;
      part = "actions";
    }
    if (currentView.query !== previousHostQuery) {
      queryText = currentView.query;
      queryCursor = graphemes(queryText).length;
    }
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

  return {
    render,
    handleInput,
    query: () => queryText,
    update,
    focusQuery: () => {
      part = "query";
    },
  };
}
