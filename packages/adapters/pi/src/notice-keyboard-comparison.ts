import type { UpdateNotice } from "../../../core/src/update-notice.ts";
import {
  createLongRowInspection,
  type LongRowInspection,
} from "./pi-long-row-inspection.ts";
import { createScreen, type ScreenRow, type ScreenView } from "./screen.ts";

export type NoticeComparisonItem = {
  /** Stable across revisions and unique across folders and servers. */
  readonly itemId: string;
  readonly notice: UpdateNotice;
};

export type NoticeKeyboardComparison = {
  render(width: number): string[];
  handleInput(data: string): void;
  refresh(items: readonly NoticeComparisonItem[]): void;
};

function comparisonRows(
  items: readonly NoticeComparisonItem[],
): Map<string, ScreenRow> {
  const rows = new Map<string, ScreenRow>();
  for (const { itemId, notice } of items) {
    if (typeof itemId !== "string" || !itemId.trim())
      throw new TypeError("A warning needs a nonblank item ID");
    if (rows.has(itemId)) throw new TypeError("Duplicate warning item ID");

    const text =
      notice.kind === "skill"
        ? `Skill: ${notice.name}`
        : `Tool: ${notice.name} on server ${notice.server ?? "(not provided)"}`;
    const details = [
      `Previous version: ${notice.previousVersion}`,
      `Current version: ${notice.currentVersion}`,
    ];
    if (notice.kind === "tool" && notice.changedFields.length > 0)
      details.push(`Changed fields: ${notice.changedFields.join(", ")}`);
    details.push(
      `Comparison link: ${notice.changesUrl?.trim() || "Not available"}`,
    );
    rows.set(itemId, {
      id: itemId,
      text,
      detail: details.join(" | "),
      selected: false,
    });
  }
  return rows;
}

// Escape before either view can trim IDs or replace controls with spaces.
function displayId(id: string): string {
  return id.replace(/[\\\p{Cc}\p{Cf}\p{Cs}\s]/gu, (ch, offset) => {
    if (ch === "\\") return "\\\\";
    if (ch === " " && offset > 0 && offset < id.length - 1) return ch;
    return `\\u{${ch.codePointAt(0)?.toString(16)}}`;
  });
}

function listView(
  rows: ReadonlyMap<string, ScreenRow>,
  pending: ReadonlySet<string>,
  removedId?: string,
): ScreenView {
  return {
    title: "Update warnings",
    query: "",
    notices: [
      ...(removedId
        ? [`Warning ${displayId(removedId)} is no longer available.`]
        : []),
      ...Array.from(
        pending,
        (id) => `Warning changed for ${displayId(id)}. Inspect it again.`,
      ),
      "Tab to the rows, then use Up/Down and Space to inspect. Links are text only.",
    ],
    rows: Array.from(rows.values(), (row) => ({
      ...row,
      detail: displayId(row.id),
    })),
    actions: [
      {
        id: "inspect",
        label: "Inspect comparison",
        enabled: rows.size > 0,
        confirm: false,
      },
    ],
  };
}

/** Inspect existing soft warnings without requesting an approval or following links. */
export function createNoticeKeyboardComparison(
  initial: readonly NoticeComparisonItem[],
  emit: (intent: { type: "close" }) => void = () => {},
): NoticeKeyboardComparison {
  let rows = comparisonRows(initial);
  const pending = new Set<string>();
  let removedId: string | undefined;
  let open: { row: ScreenRow; reader: LongRowInspection } | null = null;

  const list = createScreen(listView(rows, pending), (event) => {
    if (event.type === "close") {
      emit(event);
      return;
    }
    if (event.type !== "toggle" && event.type !== "action") return;
    if (event.rowId === null) return;
    const row = rows.get(event.rowId);
    if (!row) return;

    // The single-row reader uses its row ID as the visible header.
    const label = displayId(row.id);
    const reader = createLongRowInspection(
      {
        title: "Update comparison",
        query: "",
        notices: [],
        rows: [{ ...row, id: label }],
        actions: [],
      },
      label,
      () => {
        open = null;
        list.update(listView(rows, pending));
      },
    );
    pending.delete(row.id);
    removedId = undefined;
    open = { row, reader };
  });

  return {
    render: (width) => (open?.reader ?? list).render(width),
    handleInput: (data) => (open?.reader ?? list).handleInput(data),
    refresh(items) {
      rows = comparisonRows(items);
      for (const id of pending) {
        if (!rows.has(id)) pending.delete(id);
      }
      if (removedId && rows.has(removedId)) removedId = undefined;
      if (open) {
        const current = rows.get(open.row.id);
        if (!current) {
          removedId = open.row.id;
          open = null;
        } else if (
          current.text !== open.row.text ||
          current.detail !== open.row.detail
        ) {
          pending.add(open.row.id);
          open = null;
        }
      }
      // Keep the list mounted so Pi retains focus by ID across reorders.
      list.update(listView(rows, pending, removedId));
    },
  };
}
