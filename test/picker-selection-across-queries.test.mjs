import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  compareSelectionsAcrossQueries,
  readCurrentQueryPicks,
} from "../packages/picker/src/picker-selection-across-queries.ts";

function makeRow(overrides = {}) {
  return {
    id: "skill-1",
    kind: "skill",
    name: "Lint helper",
    provider: "example",
    sources: ["skills.sh"],
    trust: "Trust not known",
    scores: [],
    ...overrides,
  };
}

function cloneState(state) {
  return structuredClone(state);
}

test("narrowing a query accounts for still-visible, absent, and source-skipped picks without confirming deletion", () => {
  const kept = makeRow({
    id: "skill-kept",
    name: "ESLint helper",
    sources: ["skills.sh"],
  });
  const absent = makeRow({
    id: "skill-absent",
    name: "Biome helper",
    sources: ["skills.sh"],
  });
  const skipped = makeRow({
    id: "skill-skipped",
    name: "Registry lint",
    sources: ["registry-a"],
  });
  const other = makeRow({
    id: "skill-other",
    name: "Extra lint",
    sources: ["skills.sh"],
  });

  const previous = {
    state: "results",
    text: "lint",
    rows: [kept, absent, skipped],
    skipped: [],
    selectedIds: [kept.id, absent.id, skipped.id],
  };
  const current = {
    state: "results",
    text: "lint eslint",
    rows: [other, kept],
    skipped: [
      { source: "registry-a", reason: "timeout", message: "Timed out." },
    ],
    selectedIds: [kept.id],
  };
  const beforePrevious = cloneState(previous);
  const beforeCurrent = cloneState(current);

  const comparison = compareSelectionsAcrossQueries({ previous, current });

  // Read-only: neither state nor ranking is modified.
  assert.deepEqual(previous, beforePrevious);
  assert.deepEqual(current, beforeCurrent);
  assert.equal(comparison.previousQuery, "lint");
  assert.equal(comparison.currentQuery, "lint eslint");
  assert.equal(comparison.returnToQuery, "lint");
  assert.equal(comparison.queryChanged, true);
  assert.deepEqual(comparison.confirmedDeletions, []);

  assert.deepEqual(
    comparison.stillVisible.map((p) => p.id),
    [kept.id],
  );
  assert.deepEqual(
    comparison.absent.map((p) => p.id),
    [absent.id],
  );
  assert.deepEqual(
    comparison.sourceSkipped.map((p) => p.id),
    [skipped.id],
  );
  assert.equal(
    comparison.sourceSkipped[0].skippedSources[0].source,
    "registry-a",
  );
  assert.equal(comparison.sourceSkipped[0].skippedSources[0].reason, "timeout");
  assert.equal(comparison.absent[0].deletionConfirmed, false);
  assert.equal(comparison.sourceSkipped[0].deletionConfirmed, false);

  const html = renderNodes(comparison.view.body);
  // Preserves current result ordering (other before kept).
  const resultsHtml = html.slice(html.indexOf('id="search-results"'));
  assert.ok(
    resultsHtml.indexOf("Extra lint") < resultsHtml.indexOf("ESLint helper"),
  );
  assert.match(html, /id="earlier-picks-still-visible"/);
  assert.match(html, /id="earlier-picks-absent"/);
  assert.match(html, /id="earlier-picks-source-skipped"/);
  assert.match(html, /Absent from this page does not mean deleted\./);
  assert.match(html, /registry-a: Timed out/);
  // Keeps original query available for return.
  assert.match(html, /id="return-to-original-query"/);
  assert.match(html, /name="text" value="lint"/);
  // Never silently adds absent/skipped picks as checked inputs.
  assert.doesNotMatch(html, /value="skill-absent"/);
  assert.doesNotMatch(html, /value="skill-skipped"/);
  assert.match(
    comparison.view.announcement ?? "",
    /Earlier picks: 1 still visible, 1 absent from this page, 1 from skipped sources/,
  );

  // Submission validation accepts only current rows.
  assert.deepEqual(readCurrentQueryPicks({ item: [kept.id] }, current), {
    ok: true,
    ids: [kept.id],
  });
  assert.deepEqual(
    readCurrentQueryPicks({ item: [kept.id, absent.id] }, current),
    {
      ok: false,
      message: "Unknown item: skill-absent.",
    },
  );
});

test("broadening a query keeps earlier picks visible and preserves new results", () => {
  const originalPick = makeRow({
    id: "skill-1",
    name: "Focused lint",
    sources: ["skills.sh"],
  });
  const broaderOne = makeRow({
    id: "skill-2",
    name: "General lint",
    sources: ["skills.sh"],
  });
  const broaderTwo = makeRow({
    id: "skill-3",
    name: "Formatter",
    sources: ["github"],
  });

  const previous = {
    state: "results",
    text: "focused lint",
    rows: [originalPick],
    skipped: [],
    selectedIds: [originalPick.id],
  };
  const current = {
    state: "results",
    text: "lint",
    rows: [broaderOne, originalPick, broaderTwo],
    skipped: [],
  };

  const comparison = compareSelectionsAcrossQueries({ previous, current });

  assert.equal(comparison.queryChanged, true);
  assert.equal(comparison.returnToQuery, "focused lint");
  assert.deepEqual(
    comparison.stillVisible.map((p) => p.id),
    [originalPick.id],
  );
  assert.equal(comparison.absent.length, 0);
  assert.equal(comparison.sourceSkipped.length, 0);

  const html = renderNodes(comparison.view.body);
  assert.match(html, /id="earlier-picks-still-visible"/);
  assert.match(html, /id="return-to-original-query"/);
  // Original pick is not silently pre-checked in the broader query.
  assert.doesNotMatch(html, /value="skill-1"[^>]*checked/);
});

test("distinguishes equal names with different ids strictly by id", () => {
  const first = makeRow({
    id: "org-a/lint",
    name: "Lint helper",
    provider: "org-a",
  });
  const second = makeRow({
    id: "org-b/lint",
    name: "Lint helper",
    provider: "org-b",
  });

  const previous = {
    state: "results",
    text: "lint",
    rows: [first, second],
    skipped: [],
    selectedIds: [first.id],
  };
  const current = {
    state: "results",
    text: "lint b",
    rows: [second],
    skipped: [],
  };

  const comparison = compareSelectionsAcrossQueries({ previous, current });

  assert.equal(comparison.stillVisible.length, 0);
  assert.deepEqual(
    comparison.absent.map((p) => p.id),
    [first.id],
  );
  assert.equal(comparison.absent[0].deletionConfirmed, false);

  const html = renderNodes(comparison.view.body);
  assert.match(html, /id: org-a\/lint/);
  assert.match(html, /provider: org-a/);
  assert.deepEqual(readCurrentQueryPicks({ item: [first.id] }, current), {
    ok: false,
    message: "Unknown item: org-a/lint.",
  });
});

test("compares against offline results and reports skipped offline sources", () => {
  const cached = makeRow({
    id: "skill-cached",
    name: "Cached tool",
    sources: ["local-cache"],
  });
  const onlineOnly = makeRow({
    id: "skill-online",
    name: "Online tool",
    sources: ["skills.sh"],
  });

  const previous = {
    state: "results",
    text: "tools",
    rows: [cached, onlineOnly],
    skipped: [],
    selectedIds: [cached.id, onlineOnly.id],
  };
  const current = {
    state: "offline",
    text: "tools offline",
    rows: [cached],
    skipped: [{ source: "skills.sh", reason: "offline", message: "Offline." }],
  };

  const comparison = compareSelectionsAcrossQueries({ previous, current });

  assert.equal(comparison.currentState, "offline");
  assert.deepEqual(
    comparison.stillVisible.map((p) => p.id),
    [cached.id],
  );
  assert.deepEqual(
    comparison.sourceSkipped.map((p) => p.id),
    [onlineOnly.id],
  );
  assert.equal(comparison.absent.length, 0);

  const html = renderNodes(comparison.view.body);
  assert.match(html, /Offline/);
  assert.match(html, /Compared against saved offline results\./);
  assert.match(html, /skills\.sh: Offline/);
  assert.match(html, /id="return-to-original-query"/);
});

test("handles a loading transition without marking earlier picks absent or deleted", () => {
  const pick = makeRow({ id: "skill-1", name: "Lint helper" });
  const previous = {
    state: "results",
    text: "lint",
    rows: [pick],
    skipped: [],
    selectedIds: [pick.id],
  };
  const current = {
    state: "loading",
    text: "lint fast",
  };

  const comparison = compareSelectionsAcrossQueries({ previous, current });

  assert.equal(comparison.currentState, "loading");
  assert.equal(comparison.stillVisible.length, 0);
  assert.equal(comparison.absent.length, 0);
  assert.equal(comparison.sourceSkipped.length, 0);
  assert.deepEqual(
    comparison.pending.map((p) => p.id),
    [pick.id],
  );
  assert.equal(comparison.pending[0].deletionConfirmed, false);

  const html = renderNodes(comparison.view.body);
  assert.match(html, /Searching for /);
  assert.match(html, /id="earlier-picks-pending"/);
  assert.match(html, /not confirmed absent or deleted/);
  assert.match(html, /id="return-to-original-query"/);
  assert.deepEqual(readCurrentQueryPicks({ item: [pick.id] }, current), {
    ok: false,
    message: "No search results are available to pick from.",
  });
});

test("handles a failed replacement query without confirming deletion and keeps original query", () => {
  const pick = makeRow({ id: "skill-1", name: "Lint helper" });
  const previous = {
    state: "results",
    text: "lint",
    rows: [pick],
    skipped: [],
    selectedIds: [pick.id],
  };
  const current = {
    state: "error",
    text: "lint broken",
    message: "Network error",
  };

  const comparison = compareSelectionsAcrossQueries({ previous, current });

  assert.equal(comparison.currentState, "error");
  assert.equal(comparison.stillVisible.length, 0);
  assert.equal(comparison.absent.length, 0);
  assert.deepEqual(
    comparison.unavailable.map((p) => p.id),
    [pick.id],
  );
  assert.equal(comparison.unavailable[0].deletionConfirmed, false);
  assert.equal(comparison.returnToQuery, "lint");

  const html = renderNodes(comparison.view.body);
  assert.match(html, /Search failed: /);
  assert.match(html, /id="earlier-picks-unavailable"/);
  assert.match(html, /not confirmed deleted/);
  assert.match(html, /id="return-to-original-query"/);
  assert.deepEqual(readCurrentQueryPicks({ item: [pick.id] }, current), {
    ok: false,
    message: "No search results are available to pick from.",
  });
});

test("escapes hostile query text and skill names as plain text and validates earlier picks via readPicks", () => {
  const hostile = makeRow({
    id: "skill-x",
    name: '<img src=x onerror="alert(1)">',
    provider: "<script>bad()</script>",
  });
  const previous = {
    state: "results",
    text: '<b>"lint"</b>',
    rows: [hostile],
    skipped: [],
  };
  const current = {
    state: "results",
    text: "other",
    rows: [],
    skipped: [],
  };

  const comparison = compareSelectionsAcrossQueries({
    previous,
    current,
    previousSelectedIds: [hostile.id],
  });
  const html = renderNodes(comparison.view.body);
  assert.doesNotMatch(html, /<img /);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(html, /&lt;b&gt;&quot;lint&quot;&lt;\/b&gt;/);

  // Rejects unknown or belt ids supplied as previous picks.
  assert.throws(
    () =>
      compareSelectionsAcrossQueries({
        previous,
        current,
        previousSelectedIds: ["missing-id"],
      }),
    /Unknown item: missing-id\./,
  );
  assert.throws(
    () =>
      compareSelectionsAcrossQueries({
        previous: {
          state: "results",
          text: "belt",
          rows: [makeRow({ id: "belt-1", kind: "belt", name: "My belt" })],
          skipped: [],
          selectedIds: ["belt-1"],
        },
        current,
      }),
    /Belts cannot be picked as items/,
  );
});
