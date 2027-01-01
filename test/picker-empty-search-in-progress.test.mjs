import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

const RETRY_AT = Date.UTC(2026, 11, 30, 18, 0, 0, 0);

const CACHED_SKILL = {
  id: "skill-cached",
  kind: "skill",
  name: "Cached formatter",
  description: "Saved from an earlier search.",
  provider: "local",
  sources: ["local-cache"],
  trust: "local",
  scores: [],
};

const SKIPPED_TIMEOUT = {
  source: "source-alpha",
  reason: "timeout",
  message: "Source search timed out.",
};

const SKIPPED_LIMIT = {
  source: "source-beta",
  reason: "limit-reached",
  message: "Source rate limit reached.",
  retryAt: RETRY_AT,
};

const SKIPPED_OFFLINE = {
  source: "source-gamma",
  reason: "offline",
  message: "Source is offline.",
};

test("pending search with no rows shows provisional text and matching announcement", () => {
  const view = searchView({
    state: "results",
    text: "format",
    rows: [],
    skipped: [],
    pendingSources: ["source-alpha", "source-beta"],
  });
  const html = renderNodes(view.body);

  assert.match(html, /<h2>Still searching<\/h2>/);
  assert.match(html, /source-alpha, source-beta/);
  assert.match(html, /No results yet\. Still searching remaining sources\./);
  assert.doesNotMatch(html, /<p>No results<\/p>/);
  assert.doesNotMatch(html, /<h2>All sources failed<\/h2>/);
  assert.doesNotMatch(html, /Every attempted source failed/);
  assert.equal(
    view.announcement,
    "No results yet. 0 results, 0 skipped sources. 2 sources still searching.",
  );
});

test("first failure while other sources are pending stays provisional and keeps skipped details", () => {
  const view = searchView({
    state: "results",
    text: "format",
    rows: [],
    skipped: [SKIPPED_TIMEOUT],
    pendingSources: ["source-beta", "source-gamma"],
    allSourcesFailed: true,
  });
  const html = renderNodes(view.body);

  assert.match(html, /<h2>Still searching<\/h2>/);
  assert.match(html, /source-beta, source-gamma/);
  assert.match(html, /<h2>Partial results<\/h2>/);
  assert.match(html, /source-alpha: Timed out/);
  assert.match(
    html,
    /No results yet from the sources that responded\. Still searching remaining sources\./,
  );
  assert.doesNotMatch(html, /<h2>All sources failed<\/h2>/);
  assert.doesNotMatch(html, /Every attempted source failed/);
  assert.doesNotMatch(html, /<p>No results<\/p>/);
  assert.doesNotMatch(
    html,
    /<p>No results from the sources that responded\.<\/p>/,
  );
  assert.equal(
    view.announcement,
    "No results yet. 0 results, 1 skipped source. 2 sources still searching.",
  );
});

test("transitions from first failure through last pending response to final outcomes", () => {
  const pendingAfterFirstFailure = searchView({
    state: "results",
    text: "deploy",
    rows: [],
    skipped: [SKIPPED_LIMIT],
    pendingSources: ["source-alpha"],
    allSourcesFailed: true,
  });
  const pendingHtml = renderNodes(pendingAfterFirstFailure.body);
  assert.match(pendingHtml, /<h2>Still searching<\/h2>/);
  assert.match(
    pendingHtml,
    /source-beta: Rate limit reached \(retry at 2026-12-30T18:00:00\.000Z\)/,
  );
  assert.doesNotMatch(pendingHtml, /All sources failed/);
  assert.match(
    pendingAfterFirstFailure.announcement ?? "",
    /^No results yet\./,
  );
  assert.match(
    pendingAfterFirstFailure.announcement ?? "",
    /1 source still searching\./,
  );

  const emptyCompletionWithSkipped = searchView({
    state: "results",
    text: "deploy",
    rows: [],
    skipped: [SKIPPED_LIMIT],
    pendingSources: [],
  });
  const emptyWithSkippedHtml = renderNodes(emptyCompletionWithSkipped.body);
  assert.doesNotMatch(emptyWithSkippedHtml, /Still searching/);
  assert.doesNotMatch(emptyWithSkippedHtml, /No results yet/);
  assert.match(emptyWithSkippedHtml, /<h2>Partial results<\/h2>/);
  assert.match(
    emptyWithSkippedHtml,
    /source-beta: Rate limit reached \(retry at 2026-12-30T18:00:00\.000Z\)/,
  );
  assert.match(
    emptyWithSkippedHtml,
    /<p>No results from the sources that responded\.<\/p>/,
  );
  assert.equal(
    emptyCompletionWithSkipped.announcement,
    "0 results, 1 skipped source.",
  );

  const successfulEmptyCompletion = searchView({
    state: "results",
    text: "deploy",
    rows: [],
    skipped: [],
    pendingSources: [],
  });
  const emptyHtml = renderNodes(successfulEmptyCompletion.body);
  assert.doesNotMatch(emptyHtml, /Still searching/);
  assert.doesNotMatch(emptyHtml, /No results yet/);
  assert.doesNotMatch(emptyHtml, /All sources failed/);
  assert.match(emptyHtml, /<p>No results<\/p>/);
  assert.equal(
    successfulEmptyCompletion.announcement,
    "0 results, 0 skipped sources.",
  );

  const totalFailure = searchView({
    state: "results",
    text: "deploy",
    rows: [],
    skipped: [SKIPPED_TIMEOUT, SKIPPED_LIMIT],
    pendingSources: [],
    allSourcesFailed: true,
  });
  const totalFailureHtml = renderNodes(totalFailure.body);
  assert.doesNotMatch(totalFailureHtml, /Still searching/);
  assert.doesNotMatch(totalFailureHtml, /No results yet/);
  assert.match(totalFailureHtml, /<h2>All sources failed<\/h2>/);
  assert.match(
    totalFailureHtml,
    /Every attempted source failed\. No sources responded\./,
  );
  assert.match(totalFailureHtml, /source-alpha: Timed out/);
  assert.match(totalFailureHtml, /source-beta: Rate limit reached/);
  assert.equal(
    totalFailure.announcement,
    "All sources failed. 0 results, 2 skipped sources.",
  );

  const offlineCached = searchView({
    state: "offline",
    text: "deploy",
    rows: [CACHED_SKILL],
    skipped: [SKIPPED_OFFLINE],
    selectedIds: [CACHED_SKILL.id],
  });
  const offlineHtml = renderNodes(offlineCached.body);
  assert.match(offlineHtml, /<h2>Offline<\/h2>/);
  assert.match(offlineHtml, /You are offline\. Showing saved results\./);
  assert.match(offlineHtml, /Cached formatter/);
  assert.match(offlineHtml, /source-gamma: Offline/);
  assert.match(offlineHtml, /id="result-item-0"[^>]*checked/);
  assert.equal(
    offlineCached.announcement,
    "Offline. 1 result, 1 skipped source.",
  );

  const lateMatchingResult = searchView({
    state: "results",
    text: "deploy",
    rows: [CACHED_SKILL],
    skipped: [SKIPPED_TIMEOUT],
    pendingSources: [],
  });
  const lateHtml = renderNodes(lateMatchingResult.body);
  assert.doesNotMatch(lateHtml, /Still searching/);
  assert.doesNotMatch(lateHtml, /No results yet/);
  assert.doesNotMatch(lateHtml, /All sources failed/);
  assert.match(lateHtml, /<h2>Partial results<\/h2>/);
  assert.match(lateHtml, /source-alpha: Timed out/);
  assert.match(lateHtml, /Cached formatter/);
  assert.equal(lateMatchingResult.announcement, "1 result, 1 skipped source.");
});

test("existing selection is not declared permanently lost while its source is pending", () => {
  const pending = searchView({
    state: "results",
    text: "format",
    rows: [],
    skipped: [SKIPPED_TIMEOUT],
    pendingSources: ["source-slow"],
    selectedIds: [CACHED_SKILL.id],
    unresolvedSelectionIds: [CACHED_SKILL.id],
  });
  const pendingHtml = renderNodes(pending.body);

  assert.match(pendingHtml, /<h2>Still searching<\/h2>/);
  assert.match(pendingHtml, /source-slow/);
  assert.match(pendingHtml, /source-alpha: Timed out/);
  assert.doesNotMatch(pendingHtml, /Selected items no longer available/);
  assert.doesNotMatch(pendingHtml, /could not be checked/);
  assert.doesNotMatch(pending.announcement ?? "", /no longer available/);
  assert.doesNotMatch(pending.announcement ?? "", /could not be checked/);

  const recovered = searchView({
    state: "results",
    text: "format",
    rows: [CACHED_SKILL],
    skipped: [SKIPPED_TIMEOUT],
    pendingSources: [],
    selectedIds: [CACHED_SKILL.id],
    unresolvedSelectionIds: [],
  });
  const recoveredHtml = renderNodes(recovered.body);
  assert.doesNotMatch(recoveredHtml, /Still searching/);
  assert.match(recoveredHtml, /id="result-item-0"[^>]*checked/);
  assert.match(recoveredHtml, /1 selected result: 1 skill, 0 tools\./);
  assert.doesNotMatch(recoveredHtml, /no longer available/);
  assert.doesNotMatch(recoveredHtml, /could not be checked/);

  const skippedFinal = searchView({
    state: "results",
    text: "format",
    rows: [],
    skipped: [SKIPPED_TIMEOUT],
    pendingSources: [],
    selectedIds: [CACHED_SKILL.id],
  });
  const skippedHtml = renderNodes(skippedFinal.body);
  assert.match(
    skippedHtml,
    /1 selected item could not be checked because these sources were skipped: source-alpha\./,
  );
  assert.match(
    skippedFinal.announcement ?? "",
    /1 selected item could not be checked because sources were skipped: source-alpha\./,
  );

  const unresolvedFinal = searchView({
    state: "results",
    text: "format",
    rows: [],
    skipped: [],
    pendingSources: [],
    selectedIds: [CACHED_SKILL.id],
    unresolvedSelectionIds: [CACHED_SKILL.id],
  });
  const unresolvedHtml = renderNodes(unresolvedFinal.body);
  assert.match(
    unresolvedHtml,
    /Selected items no longer available: skill-cached/,
  );
  assert.match(
    unresolvedFinal.announcement ?? "",
    /1 selected item no longer available\./,
  );
});

test("suppresses all-sources-failed with existing rows while another source is still pending", () => {
  const view = searchView({
    state: "results",
    text: "format",
    rows: [CACHED_SKILL],
    skipped: [SKIPPED_TIMEOUT],
    pendingSources: ["source-slow"],
    allSourcesFailed: true,
    selectedIds: [CACHED_SKILL.id],
  });
  const html = renderNodes(view.body);

  assert.match(html, /<h2>Still searching<\/h2>/);
  assert.match(html, /<h2>Partial results<\/h2>/);
  assert.match(html, /source-alpha: Timed out/);
  assert.match(html, /Cached formatter/);
  assert.match(html, /id="result-item-0"[^>]*checked/);
  assert.doesNotMatch(html, /<h2>All sources failed<\/h2>/);
  assert.doesNotMatch(html, /Every attempted source failed/);
  assert.doesNotMatch(html, /No results yet/);
  assert.equal(
    view.announcement,
    "1 result, 1 skipped source. 1 source still searching.",
  );
});

test("escapes pending source names as plain text", () => {
  const view = searchView({
    state: "results",
    text: "format",
    rows: [],
    skipped: [],
    pendingSources: ['<script>alert("x")</script>'],
  });
  const html = renderNodes(view.body);

  assert.doesNotMatch(html, /<script>/i);
  assert.match(html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
});
