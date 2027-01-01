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

type Resize = {
  readonly before: LoadedRow;
  readonly after: LoadedRow;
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
  return sortBySize(rows);
}

function label(row: LoadedRow): string {
  return `${row.kind} ${row.name} (id ${row.id})`;
}

function list(rows: readonly LoadedRow[]): string {
  return ordered(rows)
    .map((row) => `${label(row)} (about ${row.tokens} tokens)`)
    .join(", ");
}

function resizedList(rows: readonly Resize[]): string {
  const beforeById = new Map(rows.map((row) => [row.after.id, row.before]));
  return sortBySize(rows.map((row) => row.after))
    .map((after) => {
      const before = beforeById.get(after.id)!;
      const change = after.tokens - before.tokens;
      return `${label(after)} changed from about ${before.tokens} to about ${after.tokens} tokens (${change > 0 ? "+" : ""}${change})`;
    })
    .join(", ");
}

function total(snapshot: LoadedSnapshot): number {
  return [...snapshot.loaded, ...snapshot.staying].reduce(
    (sum, row) => sum + row.tokens,
    0,
  );
}

/** Compare two snapshots without changing either snapshot or unload controls. */
export function explainUnloadRefreshSizeAttribution(
  before: LoadedSnapshot,
  after: LoadedSnapshot,
): string {
  const beforeById = rowsById(before);
  const afterById = rowsById(after);
  const removed: LoadedRow[] = [];
  const movedToStaying: LoadedRow[] = [];
  const returnedToLoaded: LoadedRow[] = [];
  const newlyPresent: LoadedRow[] = [];
  const resized: Resize[] = [];

  for (const [id, previous] of beforeById) {
    const current = afterById.get(id);
    if (current === undefined) {
      removed.push(previous.row);
      continue;
    }
    if (previous.location === "loaded" && current.location === "staying") {
      movedToStaying.push(current.row);
    } else if (
      previous.location === "staying" &&
      current.location === "loaded"
    ) {
      returnedToLoaded.push(current.row);
    }
    if (previous.row.tokens !== current.row.tokens) {
      resized.push({ before: previous.row, after: current.row });
    }
  }
  for (const [id, current] of afterById) {
    if (!beforeById.has(id)) newlyPresent.push(current.row);
  }

  const beforeTotal = total(before);
  const afterTotal = total(after);
  const change = afterTotal - beforeTotal;
  const totalChange = `${beforeTotal} to ${afterTotal} tokens (${change > 0 ? "+" : ""}${change})`;
  const parts = [
    `Snapshot comparison: total item tokens went from ${totalChange}.`,
    `Removed from context: ${removed.length === 0 ? "none" : list(removed)}.`,
    `Moved to staying in context: ${movedToStaying.length === 0 ? "none" : list(movedToStaying)}.`,
    `Returned to loaded from staying: ${returnedToLoaded.length === 0 ? "none" : list(returnedToLoaded)}.`,
    `Newly present: ${newlyPresent.length === 0 ? "none" : list(newlyPresent)}.`,
    `Resized items: ${resized.length === 0 ? "none" : resizedList(resized)}.`,
    `Score before: ${scoreWarningText(before.warning)}. Score after: ${scoreWarningText(after.warning)}.`,
  ];

  if (after.warning.score !== "unknown" && before.warning.score !== "unknown") {
    const previousScore = Number(before.warning.score);
    const currentScore = Number(after.warning.score);
    if (
      Number.isFinite(previousScore) &&
      Number.isFinite(currentScore) &&
      currentScore > previousScore
    ) {
      const growth = resized.filter(
        (item) => item.after.tokens > item.before.tokens,
      );
      if (growth.length > 0) {
        parts.push(
          `The score rose while ${resizedList(growth)}; refreshed item sizes and membership can change the score together.`,
        );
      } else {
        parts.push(
          "A higher score reflects the refreshed score inputs; it does not specify an amount of free space.",
        );
      }
    }
  }
  return `${parts.join(" ")} Token counts are estimates; this comparison does not claim a precise amount of free space.`;
}
