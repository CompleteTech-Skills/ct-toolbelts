import type { ResultRow, SearchState } from "./search-view.ts";
import { el, type ViewNode } from "./picker-view.ts";

function scoreText(row: ResultRow, source: string): string {
  const scores = row.scores.filter((score) => score.source === source);
  if (scores.length === 0) return "No score reported by this source";
  return scores
    .map(
      (score) =>
        `${score.label} ${score.value}${score.max === undefined ? "" : ` / ${score.max}`}`,
    )
    .join("; ");
}

function sharedSourceText(row: ResultRow, source: string): string {
  const elsewhere = [...new Set(row.sources)].filter(
    (listedSource) => listedSource !== source,
  );
  return elsewhere.length === 0
    ? "No, listed only on this source"
    : `Yes, also listed on ${elsewhere.join(", ")}`;
}

/** Read-only details for one source, retaining each row's displayed position and identity. */
export function pickerResultSourceLocator(
  state: SearchState,
  source: string,
): ViewNode | null {
  if (state.state !== "results" && state.state !== "offline") return null;

  const matches = state.rows.flatMap((row, index) =>
    row.sources.includes(source) ? [{ row, index }] : [],
  );
  const skipped = state.skipped.filter((entry) => entry.source === source);
  if (matches.length === 0 && skipped.length === 0) return null;

  const children: ViewNode[] = [
    el(
      "p",
      {},
      "This view uses the displayed rows only. Returning to results keeps their order and selections.",
    ),
  ];

  if (matches.length === 0) {
    children.push(
      el("p", {}, "No displayed results are listed on this source."),
    );
  } else {
    children.push(
      el(
        "ol",
        {},
        ...matches.map(({ row, index }) =>
          el(
            "li",
            {},
            el(
              "p",
              {
                "aria-label": `Original result row ${index + 1}, result-${index}`,
              },
              `Original result row ${index + 1} (result-${index})`,
            ),
            el("p", {}, `${row.kind}: ${row.name} (ID: ${row.id})`),
            el(
              "p",
              {},
              `Site scores from ${source}: ${scoreText(row, source)}`,
            ),
            el(
              "p",
              {},
              `Listed elsewhere too: ${sharedSourceText(row, source)}`,
            ),
          ),
        ),
      ),
    );
  }

  if (skipped.length > 0) {
    children.push(
      el(
        "div",
        {},
        el("h3", {}, "Skipped request for this source"),
        el(
          "ul",
          {},
          ...skipped.map((entry) =>
            el(
              "li",
              {},
              `${entry.reason}${entry.message ? `: ${entry.message}` : ""}`,
            ),
          ),
        ),
      ),
    );
  }

  if (state.state === "offline") {
    children.push(el("p", {}, "Offline refresh: these are saved results."));
  }

  return el(
    "section",
    { "aria-label": `Results from ${source}` },
    el("h2", {}, `Results from ${source}`),
    ...children,
  );
}
