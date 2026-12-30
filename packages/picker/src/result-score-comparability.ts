import {
  actionForm,
  el,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import type { ResultRow } from "./search-view.ts";
import type { SourceScore } from "../../connectors/src/connector-contract.ts";

type AttributedScore = SourceScore & { source: string };

function scoreIdentity(score: AttributedScore): string {
  return JSON.stringify([
    score.source,
    score.label,
    typeof score.value,
    score.max === undefined ? ["no maximum"] : ["maximum", score.max],
  ]);
}

function sourceLabel(score: AttributedScore): string {
  return `${score.source}: ${score.label}`;
}

function displayScore(score: AttributedScore): string {
  const value =
    typeof score.value === "string" ? `"${score.value}"` : String(score.value);
  return `${value}${score.max === undefined ? "" : ` / ${score.max}`}`;
}

function resultHeading(row: ResultRow): string {
  return `${row.name} (${row.id})`;
}

function unmatchedMessage(
  score: AttributedScore,
  otherScores: readonly AttributedScore[],
): string {
  const related = otherScores.some(
    (other) => other.source === score.source && other.label === score.label,
  );
  return related
    ? "Not comparable: value type or maximum differs"
    : "Not reported. No score was returned for this source and label.";
}

/** Build a read-only comparison of two selected search result rows. */
export function resultScoreComparisonView(
  rows: readonly ResultRow[],
  selectedIds: readonly string[],
): PickerView {
  if (rows.length !== 2) {
    throw new RangeError("Comparison requires exactly two result rows.");
  }
  const [left, right] = rows;
  if (left === undefined || right === undefined) {
    throw new RangeError("Comparison requires exactly two result rows.");
  }
  if (left.id === right.id) {
    throw new RangeError("Comparison requires different result ids.");
  }

  const remainingRight = new Map<string, AttributedScore[]>();
  for (const score of right.scores) {
    const key = scoreIdentity(score);
    const scores = remainingRight.get(key) ?? [];
    scores.push(score);
    remainingRight.set(key, scores);
  }

  const paired: Array<[AttributedScore, AttributedScore]> = [];
  const leftOnly: AttributedScore[] = [];
  for (const score of left.scores) {
    const candidates = remainingRight.get(scoreIdentity(score));
    const match = candidates?.shift();
    if (match === undefined) leftOnly.push(score);
    else paired.push([score, match]);
  }
  const rightOnly = [...remainingRight.values()].flat();

  const body: ViewNode[] = [
    el("h2", {}, "Score comparison"),
    el(
      "p",
      {},
      "Scores are shown with their source attribution. Measures align only when source, label, value type and maximum match. No combined score or ranking is calculated.",
    ),
    el(
      "table",
      { "aria-label": "Comparable scores" },
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", {}, "Measure"),
          el("th", {}, resultHeading(left)),
          el("th", {}, resultHeading(right)),
        ),
      ),
      el(
        "tbody",
        {},
        ...(paired.length === 0
          ? [el("tr", {}, el("td", { colspan: "3" }, "No matching measures"))]
          : paired.map(([leftScore, rightScore]) =>
              el(
                "tr",
                {},
                el("th", {}, sourceLabel(leftScore)),
                el("td", {}, displayScore(leftScore)),
                el("td", {}, displayScore(rightScore)),
              ),
            )),
      ),
    ),
  ];

  const unmatched: ViewNode[] = [];
  for (const [row, scores, otherScores] of [
    [left, leftOnly, right.scores],
    [right, rightOnly, left.scores],
  ] as const) {
    unmatched.push(
      el("h3", {}, `${resultHeading(row)}: measures not aligned`),
      ...(scores.length === 0
        ? [el("p", {}, "None")]
        : [
            el(
              "ul",
              {},
              ...scores.map((score) =>
                el(
                  "li",
                  {},
                  `${sourceLabel(score)} ${displayScore(score)} — ${unmatchedMessage(score, otherScores)}`,
                ),
              ),
            ),
          ]),
    );
  }
  body.push(
    el("section", { "aria-label": "Unmatched measures" }, ...unmatched),
  );
  body.push(
    actionForm(
      "return-to-preview",
      {},
      ...selectedIds.map((id) =>
        el("input", { type: "hidden", name: "selected", value: id }),
      ),
      el("button", { type: "submit" }, "Return to preview"),
    ),
  );

  return {
    title: "Compare result scores",
    body,
    announcement: null,
  };
}
