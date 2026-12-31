import type { LoadedRow, LoadedSnapshot } from "./loaded-items.ts";
import { scoreWarningText } from "./score-warning.ts";

type LocatedRow = {
  readonly row: LoadedRow;
  readonly location: "loaded" | "staying";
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

function label(row: LoadedRow): string {
  return `${row.kind} ${row.name} (id ${row.id})`;
}

function signed(value: number): string {
  return value > 0 ? `+${value}` : `${value}`;
}

/** Explain a confirmed unload using the fresh snapshot, without claiming free space. */
export function explainUnloadStayingSizeSplit(
  before: LoadedSnapshot,
  refreshed: LoadedSnapshot | undefined,
  selectedId: string,
  unloadAccepted: boolean,
): string | null {
  if (!unloadAccepted || refreshed === undefined) return null;

  const beforeById = rowsById(before);
  const afterById = rowsById(refreshed);
  const selectedBefore = beforeById.get(selectedId);
  if (selectedBefore === undefined) return null;

  const selectedAfter = afterById.get(selectedId);
  const selectedDelta =
    selectedAfter === undefined
      ? -selectedBefore.row.tokens
      : selectedAfter.row.tokens - selectedBefore.row.tokens;
  const selectedText =
    selectedAfter === undefined
      ? `${label(selectedBefore.row)} was removed from the refreshed snapshot; ${selectedBefore.row.tokens} fewer tokens are reported for that row`
      : `${label(selectedAfter.row)} is ${selectedAfter.location === "staying" ? "still in context" : "still loaded"} at about ${selectedAfter.row.tokens} of ${selectedBefore.row.tokens} tokens; the selected row ${selectedDelta > 0 ? `reported size increased by ${selectedDelta} tokens, so its reduction is ${signed(-selectedDelta)} tokens` : `reported size decreased by ${-selectedDelta} tokens`}`;

  let elsewhereDelta = 0;
  const elsewhere: string[] = [];
  for (const [id, old] of beforeById) {
    if (id === selectedId) continue;
    const current = afterById.get(id);
    if (current === undefined) {
      elsewhereDelta -= old.row.tokens;
      elsewhere.push(`${label(old.row)} disappeared (-${old.row.tokens})`);
    } else if (current.row.tokens !== old.row.tokens) {
      const delta = current.row.tokens - old.row.tokens;
      elsewhereDelta += delta;
      elsewhere.push(
        `${label(current.row)} changed from about ${old.row.tokens} to ${current.row.tokens} tokens (${signed(delta)})`,
      );
    }
  }
  for (const [id, current] of afterById) {
    if (id === selectedId || beforeById.has(id)) continue;
    elsewhereDelta += current.row.tokens;
    elsewhere.push(`${label(current.row)} arrived (+${current.row.tokens})`);
  }

  const beforeTotal = [...beforeById.values()].reduce(
    (sum, entry) => sum + entry.row.tokens,
    0,
  );
  const afterTotal = [...afterById.values()].reduce(
    (sum, entry) => sum + entry.row.tokens,
    0,
  );
  const totalDelta = afterTotal - beforeTotal;
  return `${selectedText}. Changes elsewhere: ${elsewhere.length === 0 ? "none" : elsewhere.join("; ")}; net elsewhere ${signed(elsewhereDelta)} tokens. Net reported change across all rows: ${signed(totalDelta)} tokens (selected row ${signed(selectedDelta)}, elsewhere ${signed(elsewhereDelta)}). Refreshed warning: ${scoreWarningText(refreshed.warning)}.`;
}
