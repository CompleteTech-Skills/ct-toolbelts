import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  compareSourceRecoverySelection,
  sourceRecoverySelectionSection,
  sourceRecoverySelectionView,
} from "../packages/picker/src/picker-source-recovery-selection.ts";

function row(id, name, sources, scores = [], extra = {}) {
  return {
    id,
    kind: "skill",
    name,
    provider: "example-org",
    sources,
    trust: "Trust not known",
    scores,
    ...extra,
  };
}

function offlineState(text, rows, skipped, selectedIds = undefined) {
  return {
    state: "offline",
    text,
    rows,
    skipped,
    ...(selectedIds === undefined ? {} : { selectedIds }),
  };
}

function resultsState(text, rows, skipped = [], selectedIds = undefined) {
  return {
    state: "results",
    text,
    rows,
    skipped,
    ...(selectedIds === undefined ? {} : { selectedIds }),
  };
}

function toPickerView(recoveryView) {
  return {
    title: "Recovered source changes",
    body: recoveryView.section === null ? [] : [recoveryView.section],
    announcement: recoveryView.announcement,
  };
}

test("handles offline to partial transition with new results, new listings, and selected scores", () => {
  const previous = offlineState(
    "lint",
    [
      row(
        "skill-1",
        "Lint helper",
        ["site-a"],
        [{ source: "site-a", label: "rating", value: 4.2, max: 5 }],
      ),
      row("skill-2", "Style guide", ["site-a"]),
    ],
    [
      { source: "site-b", reason: "offline", message: "offline" },
      { source: "site-c", reason: "offline", message: "offline" },
    ],
    ["skill-1"],
  );

  const current = resultsState(
    "lint",
    [
      row(
        "skill-1",
        "Lint helper",
        ["site-a", "site-b"],
        [
          { source: "site-a", label: "rating", value: 4.2, max: 5 },
          { source: "site-b", label: "coverage", value: "94%" },
          { source: "site-b", label: "stars", value: 120 },
        ],
      ),
      row(
        "skill-2",
        "Style guide",
        ["site-a", "site-b"],
        [{ source: "site-b", label: "stars", value: 40 }],
      ),
      row(
        "skill-3",
        "Fresh linter",
        ["site-b"],
        [{ source: "site-b", label: "rating", value: 4.8, max: 5 }],
      ),
    ],
    [{ source: "site-c", reason: "timeout", message: "timed out" }],
    ["skill-1"],
  );

  const result = sourceRecoverySelectionView({ previous, current });
  assert.equal(result.summary.comparable, true);
  assert.equal(result.summary.previousState, "offline");
  assert.equal(result.summary.currentState, "results");
  assert.equal(result.summary.selectionChanged, false);
  assert.equal(result.summary.requestsInitiated, false);
  assert.deepEqual(result.summary.selectedIds, ["skill-1"]);

  assert.deepEqual(result.summary.recoveredSources, [
    {
      source: "site-b",
      previousReason: "offline",
      status: "recovered-with-additions",
      newResultCount: 1,
      updatedExistingCount: 2,
      addedScoreCount: 4,
    },
  ]);
  assert.deepEqual(result.summary.stillUnavailableSources, [
    {
      source: "site-c",
      previousReason: "offline",
      currentReason: "timeout",
    },
  ]);
  assert.deepEqual(result.summary.newlySkippedSources, []);

  assert.deepEqual(
    result.summary.newResults.map((item) => item.id),
    ["skill-3"],
  );
  assert.deepEqual(
    result.summary.updatedExistingRows.map((item) => item.id),
    ["skill-1", "skill-2"],
  );
  assert.deepEqual(
    result.summary.selectedItemsWithNewScores.map((item) => item.id),
    ["skill-1"],
  );
  assert.deepEqual(result.summary.selectedItemsWithNewScores[0].addedScores, [
    { source: "site-b", label: "coverage", value: "94%" },
    { source: "site-b", label: "stars", value: 120 },
  ]);

  assert.ok(result.section !== null);
  const html = renderNodes([result.section]);
  assert.match(html, /Transition: offline to partial results/);
  assert.match(html, /site-b: Recovered \(was Offline\)/);
  assert.match(
    html,
    /site-c: Still unavailable \(Timed out, previously Offline\)/,
  );
  assert.match(html, /Fresh linter/);
  assert.match(html, /site-b: rating 4\.8 \/ 5/);
  assert.match(html, /site-b: coverage 94%/);
  assert.match(html, /site-b: stars 120/);
  assert.match(result.announcement ?? "", /Selection unchanged/);
  assert.deepEqual(accessibilityProblems(toPickerView(result)), []);
});

test("distinguishes a successful empty response from a still-unavailable source", () => {
  const previous = resultsState(
    "audit",
    [row("skill-1", "Audit base", ["site-a"])],
    [
      { source: "site-empty", reason: "timeout", message: "timeout" },
      { source: "site-down", reason: "limit-reached", message: "429" },
    ],
    ["skill-1"],
  );

  const current = resultsState(
    "audit",
    [row("skill-1", "Audit base", ["site-a"])],
    [{ source: "site-down", reason: "limit-reached", message: "429" }],
    ["skill-1"],
  );

  const result = sourceRecoverySelectionView({ previous, current });
  assert.equal(result.summary.comparable, true);
  assert.deepEqual(result.summary.recoveredSources, [
    {
      source: "site-empty",
      previousReason: "timeout",
      status: "recovered-empty",
      newResultCount: 0,
      updatedExistingCount: 0,
      addedScoreCount: 0,
    },
  ]);
  assert.deepEqual(result.summary.stillUnavailableSources, [
    {
      source: "site-down",
      previousReason: "limit-reached",
      currentReason: "limit-reached",
    },
  ]);

  const html = renderNodes([result.section]);
  assert.match(
    html,
    /site-empty: Recovered with empty response \(was Timed out\)\. No results added\./,
  );
  assert.match(
    html,
    /site-down: Still unavailable \(Rate limit reached, previously Rate limit reached\)\./,
  );
});

test("matches recovered merged listings whose IDs changed and retains prior selection", () => {
  const previous = offlineState(
    "lint",
    [
      row(
        "merged-before",
        "Lint helper",
        ["site-a"],
        [{ source: "site-a", label: "rating", value: 4.2, max: 5 }],
        { provider: "example-org" },
      ),
    ],
    [{ source: "site-b", reason: "offline", message: "offline" }],
    ["merged-before"],
  );
  const current = resultsState("lint", [
    row(
      "merged-after",
      "Lint helper",
      ["site-a", "site-b"],
      [
        { source: "site-a", label: "rating", value: 4.2, max: 5 },
        { source: "site-b", label: "coverage", value: "94%" },
      ],
      { provider: "example-org" },
    ),
  ]);

  const result = compareSourceRecoverySelection({ previous, current });
  assert.deepEqual(result.newResults, []);
  assert.equal(result.updatedExistingRows.length, 1);
  assert.equal(result.updatedExistingRows[0].id, "merged-after");
  assert.deepEqual(result.updatedExistingRows[0].addedSources, ["site-b"]);
  assert.equal(result.updatedExistingRows[0].selected, true);
  assert.deepEqual(
    result.selectedItemsWithNewScores.map((item) => item.id),
    ["merged-after"],
  );
  assert.deepEqual(result.recoveredSources[0], {
    source: "site-b",
    previousReason: "offline",
    status: "recovered-with-additions",
    newResultCount: 0,
    updatedExistingCount: 1,
    addedScoreCount: 1,
  });
});

test("distinguishes a recovered source with unchanged listings from an empty response", () => {
  const snapshotRows = [
    row(
      "saved-row",
      "Saved helper",
      ["site-a", "site-b"],
      [{ source: "site-b", label: "rating", value: 4 }],
    ),
  ];
  const previous = offlineState("lint", snapshotRows, [
    { source: "site-b", reason: "offline", message: "offline" },
  ]);
  const current = resultsState("lint", snapshotRows);

  const result = sourceRecoverySelectionView({ previous, current });
  assert.deepEqual(result.summary.recoveredSources, [
    {
      source: "site-b",
      previousReason: "offline",
      status: "recovered-without-additions",
      newResultCount: 0,
      updatedExistingCount: 0,
      addedScoreCount: 0,
    },
  ]);
  assert.match(
    renderNodes([result.section]),
    /Recovered; its existing listings added no new results or scores/,
  );
});

test("keeps duplicate names with distinct stable row identities separate", () => {
  const previous = resultsState(
    "format",
    [row("skill-alpha", "Format helper", ["site-a"])],
    [{ source: "site-b", reason: "error", message: "500" }],
    ["skill-alpha"],
  );

  const current = resultsState(
    "format",
    [
      row(
        "skill-alpha",
        "Format helper",
        ["site-a", "site-b"],
        [{ source: "site-b", label: "rank", value: 3, max: 10 }],
      ),
      row(
        "skill-beta",
        "Format helper",
        ["site-b"],
        [{ source: "site-b", label: "rank", value: 1, max: 10 }],
      ),
    ],
    [],
    ["skill-alpha"],
  );

  const summary = compareSourceRecoverySelection({ previous, current });
  assert.equal(summary.comparable, true);
  assert.deepEqual(
    summary.newResults.map((item) => ({ id: item.id, name: item.name })),
    [{ id: "skill-beta", name: "Format helper" }],
  );
  assert.deepEqual(
    summary.updatedExistingRows.map((item) => ({
      id: item.id,
      name: item.name,
      gainedListing: item.gainedListing,
      selected: item.selected,
    })),
    [
      {
        id: "skill-alpha",
        name: "Format helper",
        gainedListing: true,
        selected: true,
      },
    ],
  );
});

test("keeps ambiguous same-name merged rows out of new results and marks selection as possible", () => {
  const previous = offlineState(
    "format",
    [
      row("skill-m1", "Format helper", ["site-a"]),
      row("skill-m2", "Format helper", ["site-a"]),
    ],
    [{ source: "site-b", reason: "offline", message: "offline" }],
    ["skill-m1"],
  );
  const current = resultsState("format", [
    row("skill-m1-merged", "Format helper", ["site-a", "site-b"]),
    row("skill-m2", "Format helper", ["site-a"]),
  ]);

  const result = sourceRecoverySelectionView({ previous, current });
  assert.deepEqual(result.summary.newResults, []);
  assert.deepEqual(result.summary.updatedExistingRows, []);
  assert.deepEqual(result.summary.unsureResults, [
    {
      id: "skill-m1-merged",
      kind: "skill",
      name: "Format helper",
      provider: "example-org",
      sources: ["site-a", "site-b"],
      selectedCandidate: true,
    },
  ]);
  assert.deepEqual(result.summary.recoveredSources[0], {
    source: "site-b",
    previousReason: "offline",
    status: "recovered-with-uncertain-results",
    newResultCount: 0,
    updatedExistingCount: 0,
    addedScoreCount: 0,
  });
  const html = renderNodes([result.section]);
  assert.match(html, /Results with uncertain matches/);
  assert.match(html, /May match a selected item/);
  assert.match(html, /could not be matched to earlier rows/);
});

test("reports a second source failing during recovery", () => {
  const previous = resultsState(
    "deploy",
    [row("skill-1", "Deploy helper", ["site-a", "site-c"])],
    [{ source: "site-b", reason: "offline", message: "offline" }],
    ["skill-1"],
  );

  const current = resultsState(
    "deploy",
    [
      row("skill-1", "Deploy helper", ["site-a"]),
      row("skill-2", "Release helper", ["site-b"]),
    ],
    [{ source: "site-c", reason: "limit-reached", message: "rate limited" }],
    ["skill-1"],
  );

  const result = sourceRecoverySelectionView({ previous, current });
  assert.equal(result.summary.comparable, true);
  assert.deepEqual(result.summary.recoveredSources, [
    {
      source: "site-b",
      previousReason: "offline",
      status: "recovered-with-additions",
      newResultCount: 1,
      updatedExistingCount: 0,
      addedScoreCount: 0,
    },
  ]);
  assert.deepEqual(result.summary.newlySkippedSources, [
    { source: "site-c", reason: "limit-reached" },
  ]);

  const html = renderNodes([result.section]);
  assert.match(
    html,
    /site-c: Unavailable during recovery \(Rate limit reached\)\./,
  );
  assert.match(result.announcement ?? "", /1 source failed during recovery/);
});

test("returns no comparison when the query differs or states cannot be compared", () => {
  const previous = resultsState(
    "format",
    [row("skill-1", "Format helper", ["site-a"])],
    [{ source: "site-b", reason: "offline", message: "offline" }],
    ["skill-1"],
  );
  const differentQuery = resultsState(
    "deploy",
    [row("skill-2", "Deploy helper", ["site-b"])],
    [],
    [],
  );

  const changed = sourceRecoverySelectionView({
    previous,
    current: differentQuery,
  });
  assert.deepEqual(changed.summary, {
    comparable: false,
    reason: "query-changed",
    previousState: "results",
    currentState: "results",
    selectionChanged: false,
    requestsInitiated: false,
  });
  assert.equal(changed.section, null);
  assert.equal(changed.announcement, null);
  assert.equal(
    sourceRecoverySelectionSection({ previous, current: differentQuery }),
    null,
  );

  const loading = sourceRecoverySelectionView({
    previous,
    current: { state: "loading", text: "format" },
  });
  assert.equal(loading.summary.comparable, false);
  assert.equal(loading.summary.reason, "state-unavailable");
  assert.equal(loading.section, null);
  assert.equal(loading.announcement, null);

  const errored = sourceRecoverySelectionView({
    previous: { state: "error", text: "format", message: "failed" },
    current: previous,
  });
  assert.equal(errored.summary.comparable, false);
  assert.equal(errored.summary.reason, "state-unavailable");
  assert.equal(errored.section, null);
});

test("renders untrusted text as escaped plain text and never mutates inputs", () => {
  const previous = Object.freeze(
    offlineState(
      "<b>query</b>",
      Object.freeze([
        Object.freeze(
          row(
            "skill-xss",
            "<script>alert(1)</script>",
            Object.freeze(["site-a"]),
            Object.freeze([
              Object.freeze({
                source: "site-a",
                label: "<em>old</em>",
                value: "10%",
              }),
            ]),
          ),
        ),
      ]),
      Object.freeze([
        Object.freeze({
          source: "site-<img src=x onerror=alert(1)>",
          reason: "offline",
          message: "offline",
        }),
      ]),
      Object.freeze(["skill-xss"]),
    ),
  );

  const current = Object.freeze(
    resultsState(
      "<b>query</b>",
      Object.freeze([
        Object.freeze(
          row(
            "skill-xss",
            "<script>alert(1)</script>",
            Object.freeze(["site-a", "site-<img src=x onerror=alert(1)>"]),
            Object.freeze([
              Object.freeze({
                source: "site-a",
                label: "<em>old</em>",
                value: "10%",
              }),
              Object.freeze({
                source: "site-<img src=x onerror=alert(1)>",
                label: "<svg onload=alert(1)>score</svg>",
                value: 4.5,
                max: 5,
              }),
            ]),
          ),
        ),
        Object.freeze(
          row(
            "skill-new",
            "Safe <b>name</b>",
            Object.freeze(["site-<img src=x onerror=alert(1)>"]),
            Object.freeze([]),
            { description: "<img src=x onerror=alert(2)>" },
          ),
        ),
      ]),
      Object.freeze([]),
      Object.freeze(["skill-xss"]),
    ),
  );

  const snapshotBefore = JSON.stringify({ previous, current });
  const result = sourceRecoverySelectionView({ previous, current });
  assert.equal(JSON.stringify({ previous, current }), snapshotBefore);

  const html = renderNodes([result.section]);
  assert.doesNotMatch(html, /<script>|<img |<svg |<b>|<em>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /&lt;b&gt;query&lt;\/b&gt;/);
  assert.match(
    html,
    /&lt;svg onload=alert\(1\)&gt;score&lt;\/svg&gt; 4\.5 \/ 5/,
  );
  assert.match(html, /&lt;img src=x onerror=alert\(2\)&gt;/);
  assert.deepEqual(accessibilityProblems(toPickerView(result)), []);
});
