import {
  sortBySize,
  type LoadedRow,
  type LoadedSnapshot,
} from "./loaded-items.ts";
import { scoreWarningText } from "./score-warning.ts";

type Location = "loaded" | "staying";

type LocatedRow = {
  readonly row: LoadedRow;
  readonly location: Location;
};

function rowsById(snapshot: LoadedSnapshot): Map<string, LocatedRow> {
  const rows = new Map<string, LocatedRow>();
  for (const row of snapshot.loaded) {
    rows.set(row.id, { row, location: "loaded" });
  }
  for (const row of snapshot.staying) {
    rows.set(row.id, { row, location: "staying" });
  }
  return rows;
}

function ordered(rows: readonly LoadedRow[]): LoadedRow[] {
  return sortBySize(
    rows.map((row) => ({ ...row, tokens: Math.abs(row.tokens) })),
  );
}

function rowLabel(row: LoadedRow): string {
  return `${row.kind} ${row.name} (id ${row.id})`;
}

function listRows(rows: readonly LoadedRow[]): string {
  return ordered(rows)
    .map((row) => `${rowLabel(row)} (about ${row.tokens} tokens)`)
    .join(", ");
}

/** Explain paired snapshot changes without assigning unrelated changes to an unload. */
export function explainUnloadOffsettingSizeChanges(
  before: LoadedSnapshot,
  refreshed: LoadedSnapshot | undefined,
): string | null {
  if (refreshed === undefined) return null;

  const beforeById = rowsById(before);
  const afterById = rowsById(refreshed);
  const removed: LoadedRow[] = [];
  const retained: LoadedRow[] = [];
  const arrivals: LoadedRow[] = [];
  const grew: Array<{ before: LoadedRow; after: LoadedRow }> = [];
  const shrank: Array<{ before: LoadedRow; after: LoadedRow }> = [];

  for (const [id, old] of beforeById) {
    const current = afterById.get(id);
    if (current === undefined) {
      removed.push(old.row);
      continue;
    }
    if (old.location === "loaded" && current.location === "staying") {
      retained.push(current.row);
    }
    if (current.row.tokens > old.row.tokens) {
      grew.push({ before: old.row, after: current.row });
    }
    if (current.row.tokens < old.row.tokens) {
      shrank.push({ before: old.row, after: current.row });
    }
  }
  for (const [id, current] of afterById) {
    if (!beforeById.has(id)) arrivals.push(current.row);
  }

  const parts = ["Paired snapshot changes (not attributed to the unload):"];
  parts.push(
    removed.length === 0
      ? "no items disappeared"
      : `tokens removed with disappeared items: ${listRows(removed)}`,
  );
  parts.push(
    retained.length === 0
      ? "no items moved into retained context"
      : `moved into retained context: ${listRows(retained)}`,
  );
  parts.push(
    arrivals.length === 0
      ? "no new arrivals"
      : `new arrivals: ${listRows(arrivals)}`,
  );
  if (grew.length > 0) {
    const changes = grew
      .sort(
        (a, b) =>
          b.after.tokens -
            b.before.tokens -
            (a.after.tokens - a.before.tokens) ||
          rowLabel(a.after).localeCompare(rowLabel(b.after)),
      )
      .map(
        ({ before: old, after: current }) =>
          `${rowLabel(current)} grew from about ${old.tokens} to about ${current.tokens} tokens (+${current.tokens - old.tokens})`,
      );
    parts.push(`surviving items that grew: ${changes.join(", ")}`);
  }
  if (shrank.length > 0) {
    const changes = shrank
      .sort(
        (a, b) =>
          a.after.tokens -
            a.before.tokens -
            (b.after.tokens - b.before.tokens) ||
          rowLabel(a.after).localeCompare(rowLabel(b.after)),
      )
      .map(
        ({ before: old, after: current }) =>
          `${rowLabel(current)} shrank from about ${old.tokens} to about ${current.tokens} tokens (${current.tokens - old.tokens})`,
      );
    parts.push(`surviving items that shrank: ${changes.join(", ")}`);
  }
  return `${parts.join("; ")}. Refreshed warning: ${scoreWarningText(refreshed.warning)}`;
}
