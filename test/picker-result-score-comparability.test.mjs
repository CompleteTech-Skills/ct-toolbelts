import assert from "node:assert/strict";
import test from "node:test";
import { resultScoreComparisonView } from "../packages/picker/src/result-score-comparability.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function row(id, name, scores) {
  return {
    id,
    kind: "skill",
    name,
    provider: null,
    sources: [],
    trust: "Unknown",
    scores,
  };
}

test("compares only measurements with matching source, label, type and maximum", () => {
  const view = resultScoreComparisonView(
    [
      row("result-a", "Same name", [
        { source: "alpha", label: "Quality", value: 0, max: 10 },
        { source: "beta", label: "Quality", value: 3 },
        { source: "alpha", label: "Coverage", value: 4, max: 5 },
      ]),
      row("result-b", "Same name", [
        { source: "alpha", label: "Quality", value: "0", max: 10 },
        { source: "beta", label: "Quality", value: 5 },
        { source: "alpha", label: "Coverage", value: 2, max: 4 },
        { source: "gamma", label: "Popularity", value: 8 },
      ]),
    ],
    ["result-a", "result-b", "also-selected"],
  );
  const html = renderNodes(view.body);

  assert.match(html, /Same name \(result-a\)/);
  assert.match(html, /Same name \(result-b\)/);
  assert.match(html, /alpha: Quality/);
  assert.match(html, /alpha: Coverage/);
  assert.match(html, /Not reported/);
  assert.match(html, /0 \/ 10/);
  assert.match(html, /&quot;0&[a-z]+; \/ 10/);
  assert.match(html, /Not comparable/);
  assert.match(html, /beta: Quality<\/th><td>3<\/td><td>5<\/td>/);
  assert.match(html, /gamma: Popularity 8/);
  assert.match(html, /name="selected" value="result-a"/);
  assert.match(html, /name="selected" value="result-b"/);
  assert.match(html, /name="selected" value="also-selected"/);
  assert.doesNotMatch(html, /composite|overall score|trusted/i);
});

test("shows a dropped source after an offline refresh as missing, never as zero", () => {
  const view = resultScoreComparisonView(
    [
      row("old-result", "A", [
        { source: "alpha", label: "Quality", value: 7, max: 10 },
        { source: "beta", label: "Quality", value: 0, max: 10 },
      ]),
      row("fresh-result", "B", [
        { source: "alpha", label: "Quality", value: 6, max: 10 },
      ]),
    ],
    ["old-result", "fresh-result"],
  );
  const html = renderNodes(view.body);

  assert.match(html, /alpha: Quality/);
  assert.match(html, /beta: Quality 0 \/ 10/);
  assert.match(html, /Not reported/);
  assert.match(html, /No score was returned/);
});

test("requires two distinct rows and preserves same-name rows by id", () => {
  assert.throws(
    () =>
      resultScoreComparisonView(
        [row("one", "A", []), row("one", "B", [])],
        ["one"],
      ),
    /different result ids/,
  );
  assert.throws(
    () => resultScoreComparisonView([row("one", "A", [])], ["one"]),
    /two result rows/,
  );
});
