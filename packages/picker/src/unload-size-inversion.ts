import {
  sortBySize,
  type LoadedRow,
  type LoadedSnapshot,
} from "./loaded-items.ts";
import { scoreWarningText } from "./score-warning.ts";

function formatRow(row: LoadedRow): string {
  return `${row.name} (id ${row.id})`;
}

/** Explain size changes among survivors of one successful unload. */
export function explainUnloadSizeInversion(
  before: LoadedSnapshot,
  current: LoadedSnapshot,
  unloadedId: string,
): string | null {
  const previousById = new Map(before.loaded.map((row) => [row.id, row]));
  const expanded = sortBySize(
    current.loaded.filter((row) => {
      const previous = previousById.get(row.id);
      return (
        row.id !== unloadedId &&
        previous !== undefined &&
        row.tokens > previous.tokens
      );
    }),
  );
  if (expanded.length === 0) return null;

  const previousTarget = previousById.get(unloadedId);
  const targetStillLoaded = current.loaded.some((row) => row.id === unloadedId);
  const targetStaying = current.staying.some((row) => row.id === unloadedId);
  const targetChange = targetStillLoaded
    ? `${previousTarget?.name ?? unloadedId} remains loaded`
    : targetStaying
      ? `${previousTarget?.name ?? unloadedId} left the loaded list but remains in context`
      : `${previousTarget?.name ?? unloadedId} disappeared from the loaded list`;

  const changes = expanded.map((row) => {
    const previous = previousById.get(row.id)!;
    return `${formatRow(row)} grew from about ${previous.tokens} to about ${row.tokens} tokens`;
  });
  const arrived = sortBySize(
    current.loaded.filter((row) => !previousById.has(row.id)),
  );
  const arrivalText =
    arrived.length === 0
      ? ""
      : ` Newly arrived rows: ${arrived.map(formatRow).join(", ")}.`;

  return `Surviving rows grew after the unload: ${changes.join("; ")}. ${targetChange}.${arrivalText} Refreshed warning: ${scoreWarningText(current.warning)}`;
}
