import {
  createScreen,
  type ScreenEvent,
  type ScreenView,
} from "../../adapters/pi/src/screen.ts";

type ScreenPart = "query" | "rows" | "actions";

export type KeyboardHelpFocus = ScreenPart | "confirm";

export type KeyboardHelpKeyItem = {
  keys: string;
  description: string;
};

export type KeyboardHelpActionSummary = {
  id: string;
  label: string;
  enabled: boolean;
  confirm: boolean;
};

export type KeyboardHelpSnapshot = {
  open: boolean;
  focus: KeyboardHelpFocus;
  underlyingFocus: ScreenPart;
  title: string;
  items: readonly KeyboardHelpKeyItem[];
  note?: string;
  pendingAction?: { id: string; label: string };
  focusedAction?: KeyboardHelpActionSummary;
  availableActions: readonly KeyboardHelpActionSummary[];
};

export type PiScreen = ReturnType<typeof createScreen>;

export type PiKeyboardHelpScreen = PiScreen & {
  isHelpOpen(): boolean;
  openHelp(): void;
  dismissHelp(): void;
  toggleHelp(): void;
  help(): KeyboardHelpSnapshot;
};

const HELP_KEYS = new Set(["\x1bOP", "\x1b[11~", "\x1b[[A"]);
const DISMISS_KEYS = new Set(["\x1b", "\r", "?", "q", "Q", ...HELP_KEYS]);

const ANSI_OSC_RE = /(?:\x1b\]|\x9d)[\s\S]*?(?:\x07|\x1b\\|\x9c)/g;
const ANSI_CSI_RE = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g;
const ANSI_ESC_RE = /\x1b[@-Z\\-_]/g;
const UNSAFE_CHARS_RE =
  /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]+/g;

function sanitizeDisplay(text: string): string {
  return text
    .replace(ANSI_OSC_RE, " ")
    .replace(ANSI_CSI_RE, " ")
    .replace(ANSI_ESC_RE, " ")
    .replace(UNSAFE_CHARS_RE, " ")
    .trim();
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

function isOpenHelpKey(data: string, part: ScreenPart): boolean {
  if (HELP_KEYS.has(data)) {
    return true;
  }
  return part !== "query" && data === "?";
}

function isDismissHelpKey(data: string): boolean {
  return DISMISS_KEYS.has(data);
}

/**
 * Wrap Pi's keyboard screen with a context-aware help controller that reflects
 * the current focus, available actions, and any pending confirmation without
 * editing the query, toggling rows, or dispatching/answering actions.
 */
export function createPiKeyboardHelpScreen(
  view: ScreenView,
  emit: (event: ScreenEvent) => void,
): PiKeyboardHelpScreen {
  const screen = createScreen(view, emit);
  let currentView = copyView(view);
  let part: ScreenPart = "query";
  let focusedRowId: string | null = currentView.rows[0]?.id ?? null;
  let actionIndex = 0;
  let pendingConfirmActionId: string | null = null;
  let helpOpen = false;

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

  function buildHelpSnapshot(): KeyboardHelpSnapshot {
    const availableActions: KeyboardHelpActionSummary[] =
      currentView.actions.map((action) => ({
        id: action.id,
        label: sanitizeDisplay(action.label),
        enabled: action.enabled,
        confirm: action.confirm,
      }));
    const rawFocusedAction = currentView.actions[actionIndex];
    const focusedAction: KeyboardHelpActionSummary | undefined =
      rawFocusedAction
        ? {
            id: rawFocusedAction.id,
            label: sanitizeDisplay(rawFocusedAction.label),
            enabled: rawFocusedAction.enabled,
            confirm: rawFocusedAction.confirm,
          }
        : undefined;

    if (pendingConfirmActionId !== null) {
      const pending = currentView.actions.find(
        (action) => action.id === pendingConfirmActionId,
      );
      if (pending) {
        const pendingLabel = sanitizeDisplay(pending.label);
        return {
          open: helpOpen,
          focus: "confirm",
          underlyingFocus: part,
          title: "Keyboard help: confirm",
          pendingAction: { id: pending.id, label: pendingLabel },
          ...(focusedAction ? { focusedAction } : {}),
          availableActions,
          note: `Confirmation for ${pendingLabel} stays pending when you close help.`,
          items: [
            { keys: "Enter", description: `Confirm ${pendingLabel}` },
            { keys: "Esc", description: "Cancel confirmation" },
            {
              keys: "Tab/Shift+Tab/Up/Down",
              description: "Cancel confirmation and move",
            },
            {
              keys: "F1/?/q",
              description: "Close help (keeps confirmation pending)",
            },
          ],
        };
      }
    }

    if (part === "query") {
      return {
        open: helpOpen,
        focus: "query",
        underlyingFocus: part,
        title: "Keyboard help: query",
        ...(focusedAction ? { focusedAction } : {}),
        availableActions,
        items: [
          { keys: "Type/Space", description: "Edit query" },
          { keys: "Backspace", description: "Delete character" },
          { keys: "Enter", description: "Search query" },
          { keys: "Tab/Shift+Tab", description: "Move to rows or actions" },
          { keys: "Esc", description: "Close screen" },
          { keys: "F1", description: "Open or close help" },
        ],
      };
    }

    if (part === "rows") {
      const items: KeyboardHelpKeyItem[] = [];
      let note: string | undefined;
      if (currentView.rows.length > 1) {
        items.push({ keys: "Up/Down", description: "Move row focus" });
      }
      if (focusedRowId !== null && findRowIndex(focusedRowId) !== -1) {
        items.push({ keys: "Space", description: "Toggle focused row" });
      }
      if (currentView.rows.length === 0) {
        note = "No items to select or toggle.";
      }
      items.push(
        { keys: "Tab/Shift+Tab", description: "Move to actions or query" },
        { keys: "Esc", description: "Close screen" },
        { keys: "F1/?", description: "Open or close help" },
      );
      return {
        open: helpOpen,
        focus: "rows",
        underlyingFocus: part,
        title: "Keyboard help: rows",
        ...(note ? { note } : {}),
        ...(focusedAction ? { focusedAction } : {}),
        availableActions,
        items,
      };
    }

    const items: KeyboardHelpKeyItem[] = [];
    let note: string | undefined;
    if (currentView.actions.length > 1) {
      items.push({ keys: "Up/Down", description: "Move action focus" });
    }
    if (!focusedAction) {
      note = "No actions available.";
    } else if (focusedAction.enabled) {
      items.push({
        keys: "Enter",
        description: focusedAction.confirm
          ? `Ask to confirm ${focusedAction.label}`
          : `Run ${focusedAction.label}`,
      });
    } else {
      note = `${focusedAction.label} is not available.`;
    }
    items.push(
      { keys: "Tab/Shift+Tab", description: "Move to query or rows" },
      { keys: "Esc", description: "Close screen" },
      { keys: "F1/?", description: "Open or close help" },
    );
    return {
      open: helpOpen,
      focus: "actions",
      underlyingFocus: part,
      title: "Keyboard help: actions",
      ...(note ? { note } : {}),
      ...(focusedAction ? { focusedAction } : {}),
      availableActions,
      items,
    };
  }

  function renderHelp(width: number): string[] {
    const safeWidth = Number.isFinite(width)
      ? Math.max(1, Math.floor(width))
      : 1;
    const snapshot = buildHelpSnapshot();
    const logicalLines: string[] = [snapshot.title];
    if (snapshot.note) {
      logicalLines.push(`! ${snapshot.note}`);
    }
    for (const item of snapshot.items) {
      logicalLines.push(`  ${item.keys}: ${item.description}`);
    }
    if (snapshot.focus === "actions" && snapshot.availableActions.length > 0) {
      logicalLines.push("Actions:");
      for (const action of snapshot.availableActions) {
        const flags: string[] = [];
        if (!action.enabled) {
          flags.push("not available");
        } else if (action.confirm) {
          flags.push("confirm");
        }
        const suffix = flags.length > 0 ? ` (${flags.join(", ")})` : "";
        logicalLines.push(`  - ${action.label}${suffix}`);
      }
    }
    logicalLines.push("Dismiss: Esc, Enter, F1, ?, or q");

    const rendered: string[] = [];
    for (const line of logicalLines) {
      for (const wrapped of wrapLine(line, safeWidth)) {
        rendered.push(wrapped);
      }
    }
    return rendered;
  }

  function render(width: number): string[] {
    if (helpOpen) {
      return renderHelp(width);
    }
    const safeWidth = Number.isFinite(width)
      ? Math.max(1, Math.floor(width))
      : 1;
    const hint =
      pendingConfirmActionId !== null
        ? "F1/?: help (confirm pending)"
        : part === "query"
          ? "F1: help"
          : "F1/?: help";
    return [...screen.render(safeWidth), ...wrapLine(hint, safeWidth)];
  }

  function handleInput(data: string): void {
    if (data.length === 0) {
      return;
    }

    if (helpOpen) {
      if (isDismissHelpKey(data)) {
        helpOpen = false;
      }
      return;
    }

    if (isOpenHelpKey(data, part)) {
      helpOpen = true;
      return;
    }

    if (data === "\t") {
      pendingConfirmActionId = null;
      part = nextPart(part, 1);
    } else if (data === "\x1b[Z") {
      pendingConfirmActionId = null;
      part = nextPart(part, -1);
    } else if (data === "\x1b[A") {
      pendingConfirmActionId = null;
      moveInsidePart(-1);
    } else if (data === "\x1b[B") {
      pendingConfirmActionId = null;
      moveInsidePart(1);
    } else if (data === "\x1b") {
      if (pendingConfirmActionId !== null) {
        pendingConfirmActionId = null;
      }
    } else if (data === "\r") {
      if (part === "actions") {
        const action = currentView.actions[actionIndex];
        if (!action || !action.enabled) {
          pendingConfirmActionId = null;
        } else if (action.confirm) {
          pendingConfirmActionId =
            pendingConfirmActionId === action.id ? null : action.id;
        } else {
          pendingConfirmActionId = null;
        }
      } else {
        pendingConfirmActionId = null;
      }
    } else {
      pendingConfirmActionId = null;
    }

    screen.handleInput(data);
  }

  function update(nextView: ScreenView): void {
    currentView = copyView(nextView);
    if (nextView.focusRowId !== undefined) {
      focusedRowId =
        findRowIndex(nextView.focusRowId) === -1
          ? (currentView.rows[0]?.id ?? null)
          : nextView.focusRowId;
      part = "actions";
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

    screen.update(nextView);
  }

  return {
    render,
    handleInput,
    query: () => screen.query(),
    update,
    focusQuery: () => {
      pendingConfirmActionId = null;
      part = "query";
      const { focusRowId: _ignored, ...viewWithoutFocus } = currentView;
      screen.update(viewWithoutFocus);
      screen.focusQuery();
    },
    isHelpOpen: () => helpOpen,
    openHelp: () => {
      helpOpen = true;
    },
    dismissHelp: () => {
      helpOpen = false;
    },
    toggleHelp: () => {
      helpOpen = !helpOpen;
    },
    help: buildHelpSnapshot,
  };
}
