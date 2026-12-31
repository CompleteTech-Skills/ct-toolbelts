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

function listView(
  rows: ReadonlyMap<string, ScreenRow>,
  message?: string,
): ScreenView {
  return {
    title: "Update warnings",
    query: "",
    notices: [
      ...(message ? [message] : []),
      "Tab to the rows, then use Up/Down and Space to inspect. Links are text only.",
    ],
    rows: Array.from(rows.values(), (row) => ({ ...row, detail: row.id })),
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
  let open: { row: ScreenRow; reader: LongRowInspection } | null = null;

  const list = createScreen(listView(rows), (event) => {
    if (event.type === "close") {
      emit(event);
      return;
    }
    if (event.type !== "toggle" && event.type !== "action") return;
    if (event.rowId === null) return;
    const row = rows.get(event.rowId);
    if (!row) return;

    const reader = createLongRowInspection(
      {
        title: "Update comparison",
        query: "",
        notices: [],
        rows: [row],
        actions: [],
      },
      row.id,
      () => {
        open = null;
        list.update(listView(rows));
      },
    );
    open = { row, reader };
  });

  return {
    render: (width) => (open?.reader ?? list).render(width),
    handleInput: (data) => (open?.reader ?? list).handleInput(data),
    refresh(items) {
      rows = comparisonRows(items);
      let message: string | undefined;
      if (open) {
        const current = rows.get(open.row.id);
        if (!current) {
          message = "The selected warning is no longer available.";
        } else if (
          current.text !== open.row.text ||
          current.detail !== open.row.detail
        ) {
          message = "The selected warning changed. Inspect it again.";
        }
        if (message) open = null;
      }
      // Keep the list mounted so Pi retains focus by ID across reorders.
      list.update(listView(rows, message));
    },
  };
}
