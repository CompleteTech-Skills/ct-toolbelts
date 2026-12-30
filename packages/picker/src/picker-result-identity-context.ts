import type { ResultRow, SearchState } from "./search-view.ts";
import { el, type ViewNode } from "./picker-view.ts";

function scoreText(row: ResultRow): string {
  if (row.scores.length === 0) return "No site scores";
  return row.scores
    .map(
      (score) =>
        `${score.source}: ${score.label} ${score.value}${score.max === undefined ? "" : ` / ${score.max}`}`,
    )
    .join("; ");
}

function describeRow(
  row: ResultRow,
  index: number,
  selected: boolean,
): ViewNode {
  const sourceText =
    row.sources.length === 0 ? "No source attribution" : row.sources.join(", ");
  return el(
    "li",
    {},
    el(
      "p",
      { "aria-label": `Original result row ${index + 1}, result-${index}` },
      `Original result row ${index + 1} (result-${index})`,
    ),
    el(
      "dl",
      {},
      el("dt", {}, "Kind"),
      el("dd", {}, row.kind),
      el("dt", {}, "Provider"),
      el("dd", {}, row.provider ?? "Provider not known"),
      el("dt", {}, "Sources"),
      el("dd", {}, sourceText),
      el("dt", {}, "Site scores"),
      el("dd", {}, scoreText(row)),
      el("dt", {}, "Selection"),
      el("dd", {}, selected ? "Selected" : "Not selected"),
    ),
  );
}

function sharedSources(
  rows: readonly ResultRow[],
  indexes: readonly number[],
): string {
  const shared = new Set(rows[indexes[0]]!.sources);
  for (const index of indexes.slice(1)) {
    const sources = new Set(rows[index]!.sources);
    for (const source of shared) {
      if (!sources.has(source)) shared.delete(source);
    }
  }
  return shared.size === 0 ? "None" : [...shared].join(", ");
}

/** Plain-text comparison of separately identified rows with an identical display name. */
export function pickerResultIdentityContext(
  state: SearchState,
): ViewNode | null {
  if (state.state !== "results" && state.state !== "offline") return null;

  const indexesByName = new Map<string, number[]>();
  state.rows.forEach((row, index) => {
    const indexes = indexesByName.get(row.name) ?? [];
    indexes.push(index);
    indexesByName.set(row.name, indexes);
  });
  const duplicateIndexes = [...indexesByName.values()].filter(
    (indexes) => indexes.length > 1,
  );
  if (duplicateIndexes.length === 0) return null;

  const selectedIds = new Set(state.selectedIds ?? []);
  return el(
    "section",
    { "aria-label": "Same-name result comparison" },
    el("h2", {}, "Same-name result comparison"),
    el(
      "p",
      {},
      "Rows keep their original result positions and identities. Site scores use each site's own scale and do not indicate trust or ranking.",
    ),
    ...duplicateIndexes.map((indexes) =>
      el(
        "section",
        { "aria-label": `Results named ${state.rows[indexes[0]]!.name}` },
        el("h3", {}, state.rows[indexes[0]]!.name),
        el("p", {}, `Shared sources: ${sharedSources(state.rows, indexes)}`),
        el(
          "ol",
          {},
          ...indexes.map((index) =>
            describeRow(
              state.rows[index]!,
              index,
              selectedIds.has(state.rows[index]!.id),
            ),
          ),
        ),
      ),
    ),
  );
}
