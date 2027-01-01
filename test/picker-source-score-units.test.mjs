import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

function row(id, source, score) {
  return {
    id,
    kind: "skill",
    name: `Result ${id}`,
    provider: `provider-${id}`,
    sources: [source],
    trust: "Trust not known",
    scores: score === undefined ? [] : [{ source, ...score }],
  };
}

const rows = [
  row("zero", "site-a", { label: "Rating", value: 0 }),
  row("fraction", "site-b", { label: "Rating", value: 0.75, max: 1 }),
  row("string", "site-c", { label: "Rating", value: "94%" }),
  row("none", "site-d"),
];

function resultRowHtml(html, id) {
  const marker = `value="${id}"`;
  const position = html.indexOf(marker);
  assert.notEqual(position, -1, `missing result id ${id}`);
  const start = html.lastIndexOf('<li id="result-', position);
  const next = html.indexOf('<li id="result-', position + marker.length);
  return html.slice(start, next === -1 ? html.length : next);
}

function rendered(state, orderedRows) {
  const searchState = state === "offline" ? "offline" : "results";
  const view = searchView({
    state: searchState,
    text: "rating",
    rows: orderedRows,
    skipped:
      state === "partial" || state === "offline"
        ? [{ source: "site-e", reason: "offline", message: "Offline." }]
        : [],
    selectedIds: ["fraction"],
  });
  return renderNodes(view.body);
}

test("keeps same-label scores attached to their source and result in every search state", () => {
  const arrangements = [rows, [...rows].reverse()];

  for (const state of ["complete", "partial", "offline"]) {
    for (const orderedRows of arrangements) {
      const html = rendered(state, orderedRows);

      if (state === "complete") {
        assert.doesNotMatch(html, /Skipped sources|site-e: Offline/);
      } else {
        assert.match(html, /site-e: Offline/);
        assert.match(html, /Skipped sources/);
        assert.doesNotMatch(resultRowHtml(html, "none"), /site-e: Offline/);
      }

      assert.match(resultRowHtml(html, "zero"), /site-a: Rating 0(?:<|\s)/);
      assert.match(
        resultRowHtml(html, "fraction"),
        /site-b: Rating 0\.75 \/ 1/,
      );
      assert.match(resultRowHtml(html, "string"), /site-c: Rating 94%(?:<|\s)/);
      assert.doesNotMatch(resultRowHtml(html, "none"), /aria-label="Scores"/);

      const selected = resultRowHtml(html, "fraction");
      assert.match(selected, /site-b: Rating 0\.75 \/ 1/);
      assert.match(selected, /value="fraction"[^>]*checked/);
    }
  }
});

test("complete results keep source score units through row and score order changes", () => {
  const combined = {
    ...row("both", "site-a", { label: "Rating", value: 0 }),
    sources: ["site-a", "site-b", "site-c"],
    scores: [
      { source: "site-a", label: "Rating", value: 0 },
      { source: "site-b", label: "Rating", value: 0.75, max: 1 },
      { source: "site-c", label: "Rating", value: "94%" },
    ],
  };
  const reordered = {
    ...combined,
    scores: [...combined.scores].reverse(),
  };

  for (const orderedRows of [
    [combined, rows[3]],
    [rows[3], reordered],
  ]) {
    const html = rendered("complete", orderedRows);
    const result = resultRowHtml(html, "both");
    assert.match(result, /site-a: Rating 0(?:<|\s)/);
    assert.match(result, /site-b: Rating 0\.75 \/ 1/);
    assert.match(result, /site-c: Rating 94%(?:<|\s)/);
  }
});
