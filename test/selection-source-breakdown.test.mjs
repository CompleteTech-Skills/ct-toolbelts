import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { selectionSourceBreakdown } from "../packages/picker/src/selection-source-breakdown.ts";

function row(id, name, sources, kind = "skill") {
  return { id, name, sources, kind };
}

function markup(target, skipped = []) {
  return renderNodes([
    selectionSourceBreakdown({ snapshot: { skipped }, target }),
  ]);
}

test("groups overlapping attributions while counting each selected result once", () => {
  const first = row("one", "Shared label", ["alpha", "beta"]);
  const second = row("two", "Shared label", ["alpha"]);
  const html = markup(
    { kind: "items", ids: ["one", "two"], rows: [first, second], listings: [] },
    [{ source: "gamma", reason: "timeout", message: "timeout details" }],
  );

  assert.match(html, /Selected results: 2\./);
  assert.match(html, /alpha: 2 selected results/);
  assert.match(html, /beta: 1 selected result/);
  assert.match(html, /Appeared on several sites/);
  assert.equal((html.match(/skill: Shared label/g) ?? []).length, 4);
  assert.match(html, /Skipped sites/);
  assert.match(html, /gamma: Timed out/);
  assert.doesNotMatch(html, /timeout details/);
});

test("keeps local-only results visible and counts duplicate source labels once per result", () => {
  const html = markup({
    kind: "items",
    ids: ["local", "listed"],
    rows: [
      row("local", "Offline helper", []),
      row("listed", "Listed helper", ["catalog", "catalog"]),
    ],
    listings: [],
  });

  assert.match(html, /Selected results: 2\./);
  assert.match(html, /Local results: 1 selected result/);
  assert.match(html, /catalog: 1 selected result/);
  assert.doesNotMatch(html, /Appeared on several sites/);
});

test("treats a selected belt as one selection, separate from its contents", () => {
  const belt = row("belt", "Build belt", ["saved belts"], "belt");
  const html = markup({
    kind: "belt",
    id: "belt",
    row: belt,
    match: {},
  });

  assert.match(html, /Selected results: 1\./);
  assert.match(html, /Selected belt: Build belt/);
  assert.match(html, /contents are not counted as separate selections/);
  assert.doesNotMatch(html, /tool:|skill:/);
});

test("shows unavailable selection and keeps skipped-site explanations separate", () => {
  const html = markup(null, [
    { source: "private catalog", reason: "sign-in-needed", message: "details" },
    { source: "broken catalog", reason: "error", message: "details" },
  ]);

  assert.match(html, /Selected results: 0\./);
  assert.match(html, /Selection unavailable\./);
  assert.match(html, /private catalog: Sign-in needed/);
  assert.match(html, /broken catalog: Search failed/);
  assert.doesNotMatch(html, /details/);
});
