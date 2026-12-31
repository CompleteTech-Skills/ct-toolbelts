import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  readPicks,
  searchStateFrom,
  searchView,
} from "../packages/picker/src/search-view.ts";

const LOCAL_ROWS = [
  {
    id: "local-skill-1",
    kind: "skill",
    name: "Local helper",
    description: "Available offline",
    provider: "local",
    sources: ["local-cache"],
    trust: "local",
    scores: [],
  },
  {
    id: "local-tool-2",
    kind: "tool",
    name: "Local tool",
    provider: "local",
    sources: ["local-cache"],
    trust: "local",
    scores: [],
  },
];

const RETRY_AT = Date.UTC(2026, 11, 30, 18, 0, 0, 0);

const MIXED_SKIPPED = [
  {
    source: "source-alpha",
    reason: "timeout",
    message: "Source search timed out.",
  },
  {
    source: "source-beta",
    reason: "limit-reached",
    message: "Source rate limit reached.",
    retryAt: RETRY_AT,
  },
  {
    source: "source-gamma",
    reason: "offline",
    message: "Source is offline.",
  },
];

test("distinguishes mixed timeouts and rate limits from an empty search", () => {
  const state = searchStateFrom("deploy", [], MIXED_SKIPPED, 0);
  assert.equal(state.state, "results");
  assert.equal(state.allSourcesFailed, true);

  const view = searchView(state);
  const html = renderNodes(view.body);

  assert.match(html, /<h2>All sources failed<\/h2>/);
  assert.match(
    html,
    /<p class="error">Every attempted source failed\. No sources responded\.<\/p>/,
  );
  assert.doesNotMatch(html, /<h2>Offline<\/h2>/);
  assert.doesNotMatch(html, /<h2>Partial results<\/h2>/);
  assert.doesNotMatch(html, /<p>No results<\/p>/);
  assert.doesNotMatch(html, /No results from the sources that responded\./);

  assert.match(html, /source-alpha: Timed out/);
  assert.match(
    html,
    /source-beta: Rate limit reached \(retry at 2026-12-30T18:00:00\.000Z\)/,
  );
  assert.match(html, /source-gamma: Offline/);

  assert.equal(
    view.announcement,
    "All sources failed. 0 results, 3 skipped sources.",
  );
});

test("treats a successful empty response alongside failures as partial results, not all-sources-failed", () => {
  const state = searchStateFrom("deploy", [], MIXED_SKIPPED, 1);
  assert.equal(state.state, "results");
  assert.equal(state.allSourcesFailed, undefined);

  const view = searchView(state);
  const html = renderNodes(view.body);

  assert.doesNotMatch(html, /<h2>All sources failed<\/h2>/);
  assert.doesNotMatch(html, /Every attempted source failed/);
  assert.match(html, /<h2>Partial results<\/h2>/);
  assert.match(html, /No results from the sources that responded\./);

  assert.match(html, /source-alpha: Timed out/);
  assert.match(html, /source-beta: Rate limit reached/);
  assert.match(html, /source-gamma: Offline/);

  assert.equal(view.announcement, "0 results, 3 skipped sources.");
});

test("treats no attempted sources as a plain no-results search", () => {
  const state = searchStateFrom("deploy", [], [], 0);
  assert.equal(state.state, "results");
  assert.equal(state.allSourcesFailed, undefined);

  const view = searchView(state);
  const html = renderNodes(view.body);

  assert.doesNotMatch(html, /<h2>All sources failed<\/h2>/);
  assert.doesNotMatch(html, /<h2>Partial results<\/h2>/);
  assert.doesNotMatch(html, /<h2>Offline<\/h2>/);
  assert.doesNotMatch(html, /Skipped sources/);
  assert.match(html, /<p>No results<\/p>/);
  assert.equal(view.announcement, "0 results, 0 skipped sources.");
});

test("keeps local rows visible and selectable when every attempted source fails", () => {
  const baseState = searchStateFrom("deploy", LOCAL_ROWS, MIXED_SKIPPED, 0);
  assert.equal(baseState.state, "results");
  assert.equal(baseState.allSourcesFailed, true);

  const stateWithSelection = {
    ...baseState,
    selectedIds: ["local-tool-2"],
  };
  const view = searchView(stateWithSelection);
  const html = renderNodes(view.body);

  assert.match(html, /<h2>All sources failed<\/h2>/);
  assert.match(
    html,
    /<p class="error">Every attempted source failed\. Showing available local results\.<\/p>/,
  );
  assert.doesNotMatch(html, /No sources responded\./);

  assert.match(html, /source-alpha: Timed out/);
  assert.match(html, /source-beta: Rate limit reached/);
  assert.match(html, /source-gamma: Offline/);

  assert.match(html, /id="result-item-0"[^>]*value="local-skill-1"/);
  assert.match(html, /id="result-item-1"[^>]*value="local-tool-2"/);
  assert.match(html, /id="pick-items-form"/);
  assert.match(html, /id="pick-items-submit"/);

  assert.equal(
    view.announcement,
    "All sources failed. 2 results, 3 skipped sources.",
  );

  const picks = readPicks(
    { item: ["local-skill-1", "local-tool-2"] },
    stateWithSelection.rows,
  );
  assert.deepEqual(picks, {
    ok: true,
    ids: ["local-skill-1", "local-tool-2"],
  });
});

test("clears all-sources-failed state and message when the next search recovers", () => {
  const failedState = searchStateFrom("deploy", [], MIXED_SKIPPED, 0);
  assert.equal(failedState.state, "results");
  assert.equal(failedState.allSourcesFailed, true);
  assert.match(
    renderNodes(searchView(failedState).body),
    /<h2>All sources failed<\/h2>/,
  );

  const recoveredState = searchStateFrom("deploy", LOCAL_ROWS, [], 2);
  assert.equal(recoveredState.state, "results");
  assert.equal(recoveredState.allSourcesFailed, undefined);

  const recoveredView = searchView(recoveredState);
  const recoveredHtml = renderNodes(recoveredView.body);

  assert.doesNotMatch(recoveredHtml, /All sources failed/);
  assert.doesNotMatch(recoveredHtml, /Every attempted source failed/);
  assert.doesNotMatch(recoveredHtml, /Partial results/);
  assert.doesNotMatch(recoveredHtml, /Skipped sources/);
  assert.match(recoveredHtml, /Local helper/);
  assert.match(recoveredHtml, /Local tool/);
  assert.equal(recoveredView.announcement, "2 results, 0 skipped sources.");
});

test("preserves existing offline state when every skipped source is offline", () => {
  const offlineOnly = [
    {
      source: "source-a",
      reason: "offline",
      message: "Source is offline.",
    },
    {
      source: "source-b",
      reason: "offline",
      message: "Source is offline.",
    },
  ];

  const state = searchStateFrom("deploy", LOCAL_ROWS, offlineOnly, 0);
  assert.equal(state.state, "offline");

  const view = searchView(state);
  const html = renderNodes(view.body);

  assert.match(html, /<h2>Offline<\/h2>/);
  assert.match(html, /You are offline\. Showing saved results\./);
  assert.doesNotMatch(html, /All sources failed/);
  assert.match(html, /source-a: Offline/);
  assert.match(html, /source-b: Offline/);
  assert.equal(view.announcement, "Offline. 2 results, 2 skipped sources.");
});

test("ignores allSourcesFailed flag when no skipped sources are present", () => {
  const view = searchView({
    state: "results",
    text: "deploy",
    rows: [],
    skipped: [],
    allSourcesFailed: true,
  });
  const html = renderNodes(view.body);

  assert.doesNotMatch(html, /All sources failed/);
  assert.match(html, /<p>No results<\/p>/);
  assert.equal(view.announcement, "0 results, 0 skipped sources.");
});
