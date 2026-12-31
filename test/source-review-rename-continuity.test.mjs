import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  buildSourceReviewRenameContinuity,
  sourceReviewRenameContinuityView,
} from "../packages/picker/src/source-review-rename-continuity.ts";

const entry = (id, name, baseUrl = `https://${id}.example`) => ({
  id,
  name,
  connector: "skillsmp",
  baseUrl,
  enabled: true,
  saveResults: false,
});

const state = (revision, sources, waiting = []) => ({
  list: { format: 1, revision, sources },
  waiting,
});

const htmlFor = (states) =>
  renderNodes(sourceReviewRenameContinuityView({ states }).body);

test("three-way name rotation stays attached to each source ID", () => {
  const states = [
    state(1, [entry("a", "Alpha"), entry("b", "Bravo"), entry("c", "Charlie")]),
    state(2, [entry("a", "Bravo"), entry("b", "Charlie"), entry("c", "Alpha")]),
    state(3, [entry("a", "Charlie"), entry("b", "Alpha"), entry("c", "Bravo")]),
  ];
  const segments = buildSourceReviewRenameContinuity({ states });
  assert.deepEqual(
    segments.map(({ sourceId, observations }) => [
      sourceId,
      observations.map(({ effectiveName }) => effectiveName),
    ]),
    [
      ["a", ["Alpha", "Bravo", "Charlie"]],
      ["b", ["Bravo", "Charlie", "Alpha"]],
      ["c", ["Charlie", "Alpha", "Bravo"]],
    ],
  );
  const view = sourceReviewRenameContinuityView({ states });
  const html = renderNodes(view.body);
  assert.match(html, /Source ID a/);
  assert.match(html, /Names observed by this ID: Alpha → Bravo → Charlie/);
  assert.match(
    html,
    /This is a different source; the IDs are not treated as equivalent/,
  );
  assert.match(view.announcement, /3 source identities by ID/);
});

test("pending address and rename keep active name distinct from waiting proposal", () => {
  const states = [
    state(4, [entry("catalog", "Old Catalog", "https://old.example")]),
    state(
      5,
      [entry("catalog", "Old Catalog", "https://old.example")],
      [entry("catalog", "New Catalog", "https://new.example")],
    ),
  ];
  const html = htmlFor(states);
  assert.match(html, /Effective name: Old Catalog/);
  assert.match(html, /Waiting proposal: New Catalog/);
  assert.match(html, /Names observed by this ID: Old Catalog\./);
  assert.doesNotMatch(html, /Names observed by this ID: [^<]*New Catalog/);
  assert.match(html, /Waiting proposals observed: New Catalog\./);
  assert.match(html, /Effective address: https:\/\/old\.example/);
  assert.match(html, /Proposed address: https:\/\/new\.example/);
  assert.match(html, /waiting proposals are shown separately/);
});

test("repeated fallback snapshots do not add duplicate observations", () => {
  const fallback = state(7, [entry("stable", "Stable")]);
  const segments = buildSourceReviewRenameContinuity({
    states: [
      fallback,
      state(8, [entry("stable", "Stable")]),
      state(9, [entry("stable", "Stable")]),
    ],
  });
  assert.equal(segments.length, 1);
  assert.equal(segments[0].observations.length, 1);
  assert.equal(segments[0].firstRevision, 7);
  assert.equal(segments[0].lastRevision, 9);
  assert.match(htmlFor([fallback, structuredClone(fallback)]), /Revision 7/);
});

test("removal ends continuity and later reuse of the ID starts a new segment", () => {
  const states = [
    state(1, [entry("reused", "Known Name")]),
    state(2, []),
    state(3, [entry("other", "Known Name")]),
    state(4, [entry("reused", "New Source")]),
  ];
  const segments = buildSourceReviewRenameContinuity({ states });
  assert.deepEqual(
    segments.map((segment) => [segment.sourceId, segment.firstRevision]),
    [
      ["reused", 1],
      ["other", 3],
      ["reused", 4],
    ],
  );
  const html = htmlFor(states);
  const view = sourceReviewRenameContinuityView({ states });
  assert.match(html, /familiar name “Known Name” also appears on source ID/);
  assert.match(
    html,
    /This is a different source; the IDs are not treated as equivalent/,
  );
  assert.match(html, /Source ID reused/);
  assert.match(html, /Source ID other/);
  assert.match(view.announcement, /2 source identities by ID/);
});
