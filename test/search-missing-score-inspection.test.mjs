import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  inspectMissingScoreResult,
  searchMissingScoreInspectionView,
} from "../packages/picker/src/search-missing-score-inspection.ts";

const rows = [
  {
    id: "skill-a",
    kind: "skill",
    name: "<img src=x onerror=alert(1)>",
    description: "description <script>text</script>",
    provider: null,
    sources: ["catalog-a", "catalog-b"],
    trust: "Unknown",
    scores: [{ source: "catalog-a", label: "Quality", value: 0, max: 10 }],
  },
  {
    id: "tool-b",
    kind: "tool",
    name: "Formatter",
    description: "Formats text",
    provider: "Example",
    sources: ["catalog-a"],
    trust: "Reviewed",
    scores: [
      { source: "catalog-a", label: "Quality", value: "0", max: 10 },
      { source: "catalog-a", label: "Coverage", value: 3, max: 5 },
    ],
  },
  {
    id: "skill-c",
    kind: "skill",
    name: "Third result",
    provider: "Example",
    sources: ["catalog-b"],
    trust: "Unknown",
    scores: [],
  },
];

function state(overrides = {}) {
  return {
    state: "results",
    text: "format text",
    rows,
    skipped: [{ source: "catalog-c", reason: "timeout", message: "timed out" }],
    selectedIds: ["skill-a", "tool-b"],
    ...overrides,
  };
}

test("combines selected mixed-kind metadata, score coverage, and comparable measures", () => {
  const html = renderNodes(searchMissingScoreInspectionView(state()).body);

  assert.match(html, /Published score coverage/);
  assert.match(html, /Score comparison/);
  assert.match(html, /catalog-b: Listed this item without a score/);
  assert.match(html, /catalog-c: Timed out/);
  assert.match(html, /Not comparable: value type or maximum differs/);
  assert.match(html, /catalog-a: Coverage/);
  assert.match(html, /0 \/ 10/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /description &lt;script&gt;text&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<img|<script>/);
  assert.doesNotMatch(html, /Third result/);
});

test("returns from an unexplained blank to its result explanation with query and checks intact", () => {
  const current = state();
  const returned = inspectMissingScoreResult(current, {
    action: ["inspect-missing-score-result"],
    text: ["format text"],
    result: ["skill-a"],
    selected: ["skill-a", "tool-b"],
  });

  assert.equal(returned.ok, true);
  assert.equal(returned.state.text, "format text");
  assert.deepEqual(returned.state.selectedIds, ["skill-a", "tool-b"]);
  const html = renderNodes(returned.view.body);
  assert.match(html, /Missing metadata details/);
  assert.match(html, /catalog-b: Listed this item without a score/);
  assert.match(html, /Return to score comparison/);
});

test("returns from the generated explanation form to the same comparison", () => {
  const current = state();
  const explanation = inspectMissingScoreResult(current, {
    action: ["inspect-missing-score-result"],
    text: ["format text"],
    result: ["skill-a"],
    selected: ["skill-a", "tool-b"],
  });
  assert.equal(explanation.ok, true);
  const html = renderNodes(explanation.view.body);
  assert.match(html, /name="action" value="return-to-score-comparison"/);
  const returned = inspectMissingScoreResult(explanation.state, {
    action: ["return-to-score-comparison"],
    text: ["format text"],
    selected: ["skill-a", "tool-b"],
  });

  assert.equal(returned.ok, true);
  assert.equal(returned.state.text, "format text");
  assert.deepEqual(returned.state.selectedIds, ["skill-a", "tool-b"]);
  assert.match(renderNodes(returned.view.body), /Score comparison/);
});

test("rejects stale query, changed checks, and results after partial state changes", () => {
  const current = state();
  for (const values of [
    {
      action: ["inspect-missing-score-result"],
      text: ["different query"],
      result: ["skill-a"],
      selected: ["skill-a", "tool-b"],
    },
    {
      action: ["inspect-missing-score-result"],
      text: ["format text"],
      result: ["skill-a"],
      selected: ["skill-a"],
    },
  ]) {
    assert.equal(inspectMissingScoreResult(current, values).ok, false);
  }

  const partial = state({ state: "offline", rows: rows.slice(1) });
  assert.equal(
    inspectMissingScoreResult(partial, {
      action: ["inspect-missing-score-result"],
      text: ["format text"],
      result: ["skill-a"],
      selected: ["skill-a", "tool-b"],
    }).ok,
    false,
  );
});

test("rejects inspection when the other checked result disappeared", () => {
  const partial = state({ state: "offline", rows: [rows[0]] });
  const result = inspectMissingScoreResult(partial, {
    action: ["inspect-missing-score-result"],
    text: ["format text"],
    result: ["skill-a"],
    selected: ["skill-a", "tool-b"],
  });

  assert.equal(result.ok, false);
  assert.match(result.message, /selected result is no longer available/i);
});
