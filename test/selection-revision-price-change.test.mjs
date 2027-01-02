import assert from "node:assert/strict";
import test from "node:test";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { pickerSelectionCostDelta } from "../packages/picker/src/picker-selection-cost-delta.ts";
import {
  compareSelectionVersionRefresh,
  pickerSelectionVersionRefreshView,
} from "../packages/picker/src/picker-selection-version-refresh.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const START_MEASUREMENT = {
  phase: "start",
  report: { totalWindow: 10_000, freeSpace: null },
  userSetting: null,
};

const UNKNOWN_MEASUREMENT = {
  phase: "start",
  report: { totalWindow: null, freeSpace: null },
  userSetting: null,
};

const NO_CONTROLS_PATTERN =
  /<(?:form|button|input|select|a)\b|name="(?:action|confirmed)"/i;

function makeRow(id, provider, sources, name = "release-check") {
  return {
    id,
    kind: "skill",
    name,
    provider,
    sources,
    trust: "Trusted",
    scores: [],
  };
}

function makeListing(source, provider, sourceVersion, overrides = {}) {
  return {
    source,
    name: "release-check",
    provider,
    listingUrl: `https://${source}.example/${provider}/release-check`,
    scores: [],
    ...(sourceVersion === undefined ? {} : { sourceVersion }),
    ...overrides,
  };
}

function makeSearchState(rows, { selectedIds = [], skipped = [] } = {}) {
  return {
    state: "results",
    text: "release-check",
    rows,
    skipped,
    selectedIds,
  };
}

/**
 * Resolve each selected result identity from a listing map into its
 * context item cost, attributing cost strictly by result ID and version.
 */
function itemsForSelected(
  selectedIds,
  rows,
  listingsByResult,
  tokensByIdentityVersion,
) {
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const items = [];
  for (const id of selectedIds) {
    const row = rowById.get(id);
    if (row === undefined) continue;
    const listings = listingsByResult.get(id) ?? [];
    const primary = listings[0];
    if (primary === undefined) continue;
    const key = `${id}@${primary.sourceVersion ?? ""}`;
    const tokens = tokensByIdentityVersion.get(key);
    if (tokens === undefined) continue;
    items.push({ id, kind: row.kind, tokens });
  }
  return items;
}

function previewForItems(
  items,
  measurement = START_MEASUREMENT,
  personPresent = true,
) {
  const state = changeContext(
    startContext(measurement),
    { type: "load", items },
    measurement,
  );
  return {
    score: calculateLoadScore(toLoadScoreInput(state)),
    estimate: state.available.estimate,
    contextBasis: state.available.basis,
    contextEstimate: state.available.estimate,
    personPresent,
  };
}

function renderDelta(current, projected) {
  const fragment = pickerSelectionCostDelta({ current, projected });
  const html = renderNodes([fragment]);
  assert.doesNotMatch(html, NO_CONTROLS_PATTERN);
  return html;
}

test("attributes a sub-tenth cost change to the revised same-named provider after reorder and partial response", () => {
  const alphaRow = makeRow("skill:alpha/release-check", "alpha", [
    "registry-a",
    "registry-b",
  ]);
  const betaRow = makeRow("skill:beta/release-check", "beta", ["registry-a"]);
  const selectedIds = [alphaRow.id, betaRow.id];

  const previous = makeSearchState([alphaRow, betaRow], { selectedIds });
  // Reorder results and drop registry-b as a skipped source in a partial response.
  const current = makeSearchState(
    [
      makeRow("skill:beta/release-check", "beta", ["registry-a"]),
      makeRow("skill:alpha/release-check", "alpha", ["registry-a"]),
    ],
    {
      skipped: [
        {
          source: "registry-b",
          reason: "timeout",
          message: "Source timed out",
        },
      ],
    },
  );

  const previousListings = new Map([
    [
      alphaRow.id,
      [
        makeListing("registry-a", "alpha", "1.0.0"),
        makeListing("registry-b", "alpha", "1.0.0"),
      ],
    ],
    [betaRow.id, [makeListing("registry-a", "beta", "1.0.0")]],
  ]);

  const currentListings = new Map([
    [betaRow.id, [makeListing("registry-a", "beta", "1.0.0")]],
    [alphaRow.id, [makeListing("registry-a", "alpha", "1.1.0")]],
  ]);

  const refreshView = pickerSelectionVersionRefreshView({
    previous,
    current,
    previousListings,
    currentListings,
  });

  assert.equal(refreshView.summary.selectionChanged, false);
  assert.equal(refreshView.summary.loadInvoked, false);
  assert.deepEqual(
    refreshView.summary.changed.map((item) => [
      item.resultId,
      item.provider,
      item.source,
      item.previousVersion,
      item.currentVersion,
    ]),
    [[alphaRow.id, "alpha", "registry-a", "1.0.0", "1.1.0"]],
  );
  assert.deepEqual(
    refreshView.summary.unchanged.map((item) => [
      item.resultId,
      item.provider,
      item.source,
      item.currentVersion,
    ]),
    [[betaRow.id, "beta", "registry-a", "1.0.0"]],
  );
  assert.deepEqual(
    refreshView.summary.unavailableSources.map((item) => [
      item.resultId,
      item.provider,
      item.source,
      item.previousVersion,
      item.currentVersion,
      item.status,
    ]),
    [[alphaRow.id, "alpha", "registry-b", "1.0.0", null, "unavailable"]],
  );
  assert.deepEqual(refreshView.summary.disappearedSources, []);

  assert.ok(refreshView.section !== null);
  const refreshHtml = renderNodes([refreshView.section]);
  assert.doesNotMatch(refreshHtml, NO_CONTROLS_PATTERN);
  assert.match(
    refreshHtml,
    /release-check — alpha, release-check \(registry-a\): Version changed from 1\.0\.0 to 1\.1\.0\./,
  );
  assert.match(
    refreshHtml,
    /release-check — alpha, release-check \(registry-b\): Source unavailable; previous version 1\.0\.0\./,
  );
  assert.match(
    refreshHtml,
    /release-check — beta, release-check \(registry-a\): Version unchanged: 1\.0\.0\./,
  );

  // Small revision cost increase: both raw scores differ but round to "21".
  const tokens = new Map([
    [`${alphaRow.id}@1.0.0`, 400],
    [`${alphaRow.id}@1.1.0`, 401],
    [`${betaRow.id}@1.0.0`, 400],
  ]);

  const beforeItems = itemsForSelected(
    selectedIds,
    previous.rows,
    previousListings,
    tokens,
  );
  const afterItems = itemsForSelected(
    selectedIds,
    current.rows,
    currentListings,
    tokens,
  );
  assert.deepEqual(beforeItems, [
    { id: alphaRow.id, kind: "skill", tokens: 400 },
    { id: betaRow.id, kind: "skill", tokens: 400 },
  ]);
  assert.deepEqual(afterItems, [
    { id: alphaRow.id, kind: "skill", tokens: 401 },
    { id: betaRow.id, kind: "skill", tokens: 400 },
  ]);

  // Verify attribution per identity.
  const alphaDelta =
    previewForItems([afterItems[0]]).score.rawScore -
    previewForItems([beforeItems[0]]).score.rawScore;
  const betaDelta =
    previewForItems([afterItems[1]]).score.rawScore -
    previewForItems([beforeItems[1]]).score.rawScore;
  assert.ok(alphaDelta > 0);
  assert.equal(betaDelta, 0);

  const beforePreview = previewForItems(beforeItems);
  const afterPreview = previewForItems(afterItems);
  assert.notEqual(beforePreview.score.rawScore, afterPreview.score.rawScore);
  assert.equal(beforePreview.score.display, afterPreview.score.display);
  assert.equal(beforePreview.score.display, "21");

  const deltaHtml = renderDelta(beforePreview, afterPreview);
  assert.match(deltaHtml, /Current load score is 21 \(Good\)\./);
  assert.match(deltaHtml, /Projected load score is 21 \(Good\)\./);
  assert.doesNotMatch(deltaHtml, /confirm|Waiting/i);
});

test("ignores a costly revision change on an unselected same-named provider", () => {
  const alphaRow = makeRow("skill:alpha/release-check", "alpha", [
    "registry-a",
  ]);
  const betaRow = makeRow("skill:beta/release-check", "beta", ["registry-a"]);
  const selectedIds = [betaRow.id];

  const previous = makeSearchState([alphaRow, betaRow], { selectedIds });
  const current = makeSearchState([betaRow, alphaRow]);

  const previousListings = new Map([
    [alphaRow.id, [makeListing("registry-a", "alpha", "1.0.0")]],
    [betaRow.id, [makeListing("registry-a", "beta", "1.0.0")]],
  ]);
  const currentListings = new Map([
    [betaRow.id, [makeListing("registry-a", "beta", "1.0.0")]],
    [alphaRow.id, [makeListing("registry-a", "alpha", "2.0.0")]],
  ]);

  const summary = compareSelectionVersionRefresh({
    previous,
    current,
    previousListings,
    currentListings,
  });

  assert.equal(summary.items.length, 1);
  assert.equal(summary.items[0].resultId, betaRow.id);
  assert.equal(summary.items[0].status, "unchanged");
  assert.deepEqual(summary.changed, []);
  assert.equal(summary.selectionChanged, false);
  assert.equal(summary.loadInvoked, false);

  const tokens = new Map([
    [`${alphaRow.id}@1.0.0`, 400],
    [`${alphaRow.id}@2.0.0`, 4000],
    [`${betaRow.id}@1.0.0`, 300],
  ]);
  const beforePreview = previewForItems(
    itemsForSelected(selectedIds, previous.rows, previousListings, tokens),
  );
  const afterPreview = previewForItems(
    itemsForSelected(selectedIds, current.rows, currentListings, tokens),
  );
  assert.equal(beforePreview.score.rawScore, afterPreview.score.rawScore);
  assert.equal(beforePreview.score.display, afterPreview.score.display);
});

test("renders warning level crossing when a selected revision grows substantially", () => {
  const alphaRow = makeRow("skill:alpha/release-check", "alpha", [
    "registry-a",
  ]);
  const betaRow = makeRow("skill:beta/release-check", "beta", ["registry-a"]);
  const selectedIds = [alphaRow.id, betaRow.id];

  const previous = makeSearchState([alphaRow, betaRow], { selectedIds });
  const current = makeSearchState([betaRow, alphaRow]);

  const previousListings = new Map([
    [alphaRow.id, [makeListing("registry-a", "alpha", "1.0.0")]],
    [betaRow.id, [makeListing("registry-a", "beta", "1.0.0")]],
  ]);
  const currentListings = new Map([
    [betaRow.id, [makeListing("registry-a", "beta", "1.0.0")]],
    [alphaRow.id, [makeListing("registry-a", "alpha", "2.0.0")]],
  ]);

  const refreshView = pickerSelectionVersionRefreshView({
    previous,
    current,
    previousListings,
    currentListings,
  });
  assert.deepEqual(
    refreshView.summary.changed.map((item) => item.resultId),
    [alphaRow.id],
  );
  assert.match(
    renderNodes([refreshView.section]),
    /alpha, release-check \(registry-a\): Version changed from 1\.0\.0 to 2\.0\.0\./,
  );

  // Good -> Warning
  const warningTokens = new Map([
    [`${alphaRow.id}@1.0.0`, 400],
    [`${alphaRow.id}@2.0.0`, 1000],
    [`${betaRow.id}@1.0.0`, 400],
  ]);
  const goodPreview = previewForItems(
    itemsForSelected(
      selectedIds,
      previous.rows,
      previousListings,
      warningTokens,
    ),
  );
  const warningPreview = previewForItems(
    itemsForSelected(selectedIds, current.rows, currentListings, warningTokens),
  );
  const warningHtml = renderDelta(goodPreview, warningPreview);
  assert.match(warningHtml, /Current load score is 21 \(Good\)\./);
  assert.match(warningHtml, /Projected load score is 36 \(Warning\)\./);
  assert.match(warningHtml, /Results may suffer with this much loaded\./);
  assert.doesNotMatch(warningHtml, /confirm|Waiting/i);

  // Slow down -> Strong warning (person present vs absent)
  const strongTokens = new Map([
    [`${alphaRow.id}@1.0.0`, 2500],
    [`${alphaRow.id}@2.0.0`, 2600],
    [`${betaRow.id}@1.0.0`, 400],
  ]);
  const beforeStrong = previewForItems(
    itemsForSelected(
      selectedIds,
      previous.rows,
      previousListings,
      strongTokens,
    ),
    START_MEASUREMENT,
    true,
  );
  const afterStrongClick = previewForItems(
    itemsForSelected(selectedIds, current.rows, currentListings, strongTokens),
    START_MEASUREMENT,
    true,
  );
  const strongHtml = renderDelta(beforeStrong, afterStrongClick);
  assert.match(strongHtml, /Current load score is 73\.5 \(Slow down\)\./);
  assert.match(strongHtml, /Projected load score is 76 \(Strong warning\)\./);
  assert.match(
    strongHtml,
    /Hey bro, slow down\. This may not perform as well as you think\./,
  );
  assert.match(strongHtml, /Confirm with a click before loading\./);

  const afterStrongWaiting = previewForItems(
    itemsForSelected(selectedIds, current.rows, currentListings, strongTokens),
    START_MEASUREMENT,
    false,
  );
  const waitingHtml = renderDelta(beforeStrong, afterStrongWaiting);
  assert.match(
    waitingHtml,
    /Waiting for a person to confirm before loading, or request fewer items\./,
  );
  assert.doesNotMatch(waitingHtml, /Confirm with a click/);
});

test("shows an unavailable preview when context size becomes unknown after refresh", () => {
  const alphaRow = makeRow("skill:alpha/release-check", "alpha", [
    "registry-a",
  ]);
  const betaRow = makeRow("skill:beta/release-check", "beta", ["registry-a"]);
  const selectedIds = [alphaRow.id, betaRow.id];

  const previous = makeSearchState([alphaRow, betaRow], { selectedIds });
  const current = makeSearchState([betaRow, alphaRow]);

  const previousListings = new Map([
    [alphaRow.id, [makeListing("registry-a", "alpha", "1.0.0")]],
    [betaRow.id, [makeListing("registry-a", "beta", "1.0.0")]],
  ]);
  const currentListings = new Map([
    [betaRow.id, [makeListing("registry-a", "beta", "1.0.0")]],
    [alphaRow.id, [makeListing("registry-a", "alpha", "1.2.0")]],
  ]);

  const refreshView = pickerSelectionVersionRefreshView({
    previous,
    current,
    previousListings,
    currentListings,
  });
  assert.equal(refreshView.summary.changed.length, 1);
  assert.equal(refreshView.summary.selectionChanged, false);
  assert.equal(refreshView.summary.loadInvoked, false);

  const tokens = new Map([
    [`${alphaRow.id}@1.0.0`, 400],
    [`${alphaRow.id}@1.2.0`, 500],
    [`${betaRow.id}@1.0.0`, 400],
  ]);

  const knownBefore = previewForItems(
    itemsForSelected(selectedIds, previous.rows, previousListings, tokens),
    START_MEASUREMENT,
  );
  const unavailableAfter = previewForItems(
    itemsForSelected(selectedIds, current.rows, currentListings, tokens),
    UNKNOWN_MEASUREMENT,
  );

  const html = renderDelta(knownBefore, unavailableAfter);
  assert.match(html, /Current load score is 21 \(Good\)\./);
  assert.match(html, /Projected load score is unknown\./);
  assert.match(html, /The context size is not known, so there is no score\./);
  assert.doesNotMatch(html, /NaN|Infinity|confirm/i);
});

test("reports a disappeared selected result distinctly from a skipped source", () => {
  const alphaRow = makeRow("skill:alpha/release-check", "alpha", [
    "registry-a",
  ]);
  const betaRow = makeRow("skill:beta/release-check", "beta", ["registry-a"]);
  const selectedIds = [alphaRow.id, betaRow.id];

  const previous = makeSearchState([alphaRow, betaRow], { selectedIds });
  // Alpha disappears completely with no skipped source explaining it.
  const current = makeSearchState([betaRow], { skipped: [] });

  const previousListings = new Map([
    [alphaRow.id, [makeListing("registry-a", "alpha", "1.0.0")]],
    [betaRow.id, [makeListing("registry-a", "beta", "1.0.0")]],
  ]);
  const currentListings = new Map([
    [betaRow.id, [makeListing("registry-a", "beta", "1.0.0")]],
  ]);

  const refreshView = pickerSelectionVersionRefreshView({
    previous,
    current,
    previousListings,
    currentListings,
  });

  assert.deepEqual(
    refreshView.summary.disappearedSources.map((item) => [
      item.resultId,
      item.provider,
      item.source,
      item.previousVersion,
      item.currentVersion,
      item.status,
    ]),
    [[alphaRow.id, "alpha", "registry-a", "1.0.0", null, "disappeared-source"]],
  );
  assert.deepEqual(refreshView.summary.unavailableSources, []);
  assert.deepEqual(
    refreshView.summary.unchanged.map((item) => item.resultId),
    [betaRow.id],
  );
  assert.equal(refreshView.summary.selectionChanged, false);
  assert.equal(refreshView.summary.loadInvoked, false);

  const refreshHtml = renderNodes([refreshView.section]);
  assert.doesNotMatch(refreshHtml, NO_CONTROLS_PATTERN);
  assert.match(
    refreshHtml,
    /alpha, release-check \(registry-a\): Source listing disappeared; previous version 1\.0\.0\./,
  );
  assert.doesNotMatch(refreshHtml, /Source unavailable/);

  const tokens = new Map([
    [`${alphaRow.id}@1.0.0`, 400],
    [`${betaRow.id}@1.0.0`, 400],
  ]);
  const beforePreview = previewForItems(
    itemsForSelected(selectedIds, previous.rows, previousListings, tokens),
  );
  const afterPreview = previewForItems(
    itemsForSelected(selectedIds, current.rows, currentListings, tokens),
  );
  const deltaHtml = renderDelta(beforePreview, afterPreview);
  assert.match(deltaHtml, /Current load score is 21 \(Good\)\./);
  assert.match(deltaHtml, /Projected load score is 10\.5 \(Good\)\./);
});

test("escapes untrusted result text offline and keeps preview empty during non-result states", () => {
  const alphaRow = makeRow(
    "skill:alpha/unsafe",
    "<alpha>",
    ["registry-a"],
    "<script>release</script>",
  );
  const previous = makeSearchState([alphaRow], { selectedIds: [alphaRow.id] });
  const current = makeSearchState([alphaRow]);
  const previousListings = new Map([
    [
      alphaRow.id,
      [
        makeListing("registry-a", "<alpha>", "<v1>", {
          name: "<script>release</script>",
        }),
      ],
    ],
  ]);
  const currentListings = new Map([
    [
      alphaRow.id,
      [
        makeListing("registry-a", "<alpha>", "<v2>", {
          name: "<script>release</script>",
        }),
      ],
    ],
  ]);

  const refreshView = pickerSelectionVersionRefreshView({
    previous,
    current,
    previousListings,
    currentListings,
  });
  const html = renderNodes([refreshView.section]);
  assert.doesNotMatch(html, /<script>|<alpha>|<v1>|<v2>/);
  assert.match(html, /&lt;script&gt;release&lt;\/script&gt;/);
  assert.match(html, /&lt;alpha&gt;/);
  assert.match(html, /Version changed from &lt;v1&gt; to &lt;v2&gt;\./);

  for (const state of [
    { state: "loading", text: "release-check" },
    { state: "error", text: "release-check", message: "network down" },
    { state: "empty" },
  ]) {
    const view = pickerSelectionVersionRefreshView({
      previous,
      current: state,
      previousListings,
      currentListings: new Map(),
    });
    assert.deepEqual(view.summary.items, []);
    assert.deepEqual(view.summary.disappearedSources, []);
    assert.equal(view.section, null);
  }
});
