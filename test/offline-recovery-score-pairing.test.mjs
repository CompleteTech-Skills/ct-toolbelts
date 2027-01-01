import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  compareSearchResults,
  searchResultsWithChangesView,
} from "../packages/picker/src/picker-search-result-changes.ts";

const QUERY = "deploy";
const QUERY_KEY = "deploy|scope=all";
const PROVIDER = "Example Org";
const NAME = "Deploy helper";
const ALPHA_ID = "deploy-alpha";
const BETA_ID = "deploy-beta";
const ALPHA_DESC = 'Runs checks <script>alert("a")</script> & verifies steps.';
const BETA_DESC = 'Prepares release <img src="x" onerror="alert(1)"> notes.';

function makeAlpha(scores, description = ALPHA_DESC) {
  return {
    id: ALPHA_ID,
    kind: "skill",
    name: NAME,
    description,
    provider: PROVIDER,
    sources: ["source-a", "source-b"],
    trust: "verified",
    scores,
  };
}

function makeBeta(sources, scores, description = BETA_DESC) {
  return {
    id: BETA_ID,
    kind: "skill",
    name: NAME,
    description,
    provider: PROVIDER,
    sources,
    trust: "unknown",
    scores,
  };
}

const partialAlpha = makeAlpha([
  { source: "source-a", label: "Quality", value: 9, max: 10 },
  { source: "source-b", label: "Quality", value: 4, max: 10 },
]);
const partialBeta = makeBeta(
  ["source-a"],
  [{ source: "source-a", label: "Quality", value: 6, max: 10 }],
);

const retryAlphaSwapped = makeAlpha([
  { source: "source-a", label: "Quality", value: 4, max: 10 },
  { source: "source-b", label: "Quality", value: 9, max: 10 },
]);
const retryBetaReturned = makeBeta(
  ["source-a", "source-c"],
  [
    { source: "source-a", label: "Quality", value: 6, max: 10 },
    { source: "source-c", label: "Quality", value: 8, max: 10 },
  ],
);

const PARTIAL_SKIPPED = [
  { source: "source-c", reason: "timeout", message: "Timed out" },
];
const OFFLINE_SKIPPED = [
  { source: "source-a", reason: "offline", message: "Offline" },
  { source: "source-b", reason: "offline", message: "Offline" },
  { source: "source-c", reason: "offline", message: "Offline" },
];

function snapshot(state) {
  return { state, page: 1, queryKey: QUERY_KEY };
}

function findNode(node, predicate) {
  if (typeof node === "string") return null;
  if (predicate(node)) return node;
  for (const child of node.children) {
    const found = findNode(child, predicate);
    if (found !== null) return found;
  }
  return null;
}

function findNodes(node, predicate, out = []) {
  if (typeof node === "string") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) {
    findNodes(child, predicate, out);
  }
  return out;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function getRowDetailsMap(body) {
  const rows = new Map();
  const list = findNodes(
    body,
    (n) => n.tag === "li" && /^result-\d+$/.test(n.attrs.id ?? ""),
  );
  for (const item of list) {
    const checkbox = findNode(
      item,
      (n) => n.tag === "input" && n.attrs.type === "checkbox",
    );
    const id = checkbox?.attrs.value;
    if (typeof id !== "string") continue;
    const dts = findNodes(item, (n) => n.tag === "dt").map(textOf);
    const dds = findNodes(item, (n) => n.tag === "dd").map(textOf);
    const fields = {};
    for (let i = 0; i < dts.length; i += 1) {
      fields[dts[i]] = dds[i];
    }
    const descNode = findNode(
      item,
      (n) =>
        n.tag === "p" && (n.attrs.id ?? "").startsWith("result-description-"),
    );
    const scoreItems = findNodes(
      findNode(
        item,
        (n) =>
          n.tag === "ul" && (n.attrs.id ?? "").startsWith("result-scores-"),
      ) ?? { tag: "ul", attrs: {}, children: [] },
      (n) => n.tag === "li",
    ).map(textOf);
    const labelNode = findNode(item, (n) => n.tag === "label");
    rows.set(id, {
      fields,
      description: descNode ? textOf(descNode) : null,
      scores: scoreItems,
      checkbox,
      label: labelNode ? textOf(labelNode) : null,
    });
  }
  return rows;
}

function wrapBody(body) {
  return { tag: "div", attrs: {}, children: body };
}

test("transitions from partial results to reordered offline copy to successful retry", () => {
  const partial = snapshot({
    state: "results",
    text: QUERY,
    rows: [partialAlpha, partialBeta],
    skipped: PARTIAL_SKIPPED,
    selectedIds: [ALPHA_ID],
  });
  const offline = snapshot({
    state: "offline",
    text: QUERY,
    rows: [partialBeta, partialAlpha],
    skipped: OFFLINE_SKIPPED,
    selectedIds: [ALPHA_ID],
  });
  const retry = snapshot({
    state: "results",
    text: QUERY,
    rows: [retryAlphaSwapped, retryBetaReturned],
    skipped: [],
    selectedIds: [ALPHA_ID, BETA_ID],
  });

  // 1. Initial partial results page (no previous snapshot)
  const partialView = searchResultsWithChangesView(undefined, partial);
  assert.deepEqual(partialView.comparison, {
    status: "omitted",
    reason: "no-previous",
  });
  const partialHtml = renderNodes(partialView.view.body);
  assert.match(partialHtml, /Partial results/);
  assert.match(partialHtml, /source-c: Timed out/);
  assert.doesNotMatch(partialHtml, /id="search-result-changes"/);
  assert.doesNotMatch(partialHtml, /<script>/i);
  assert.doesNotMatch(partialHtml, /<img\b/i);
  assert.match(
    partialHtml,
    /&lt;script&gt;alert\(&quot;a&quot;\)&lt;\/script&gt;/,
  );
  assert.match(
    partialHtml,
    /&lt;img src=&quot;x&quot; onerror=&quot;alert\(1\)&quot;&gt;/,
  );
  assert.match(
    partialView.view.announcement ?? "",
    /2 results, 1 skipped source\./,
  );

  const partialRows = getRowDetailsMap(wrapBody(partialView.view.body));
  assert.equal(partialRows.get(ALPHA_ID).fields.Provider, PROVIDER);
  assert.equal(partialRows.get(ALPHA_ID).fields.Sources, "source-a, source-b");
  assert.deepEqual(partialRows.get(ALPHA_ID).scores, [
    "source-a: Quality 9 / 10",
    "source-b: Quality 4 / 10",
  ]);
  assert.equal(partialRows.get(ALPHA_ID).description, ALPHA_DESC);
  assert.equal(partialRows.get(ALPHA_ID).checkbox.attrs.checked, true);
  assert.equal(
    partialRows.get(ALPHA_ID).checkbox.attrs.form,
    "pick-items-form",
  );
  assert.equal(partialRows.get(ALPHA_ID).label, `Select ${NAME}`);
  assert.match(
    partialRows.get(ALPHA_ID).checkbox.attrs["aria-describedby"],
    /result-0-details result-description-0 result-scores-0/,
  );

  assert.equal(partialRows.get(BETA_ID).fields.Provider, PROVIDER);
  assert.equal(partialRows.get(BETA_ID).fields.Sources, "source-a");
  assert.deepEqual(partialRows.get(BETA_ID).scores, [
    "source-a: Quality 6 / 10",
  ]);
  assert.equal(partialRows.get(BETA_ID).description, BETA_DESC);
  assert.equal(partialRows.get(BETA_ID).checkbox.attrs.checked, undefined);
  assert.match(
    partialRows.get(BETA_ID).checkbox.attrs["aria-describedby"],
    /result-1-details result-description-1 result-scores-1/,
  );

  // 2. Partial results -> offline copy (pure row reordering)
  const offlineResult = searchResultsWithChangesView(partial, offline);
  assert.equal(offlineResult.comparison.status, "compared");
  assert.equal(offlineResult.comparison.nowOffline, true);
  assert.equal(offlineResult.comparison.returnedFromOffline, false);
  assert.equal(offlineResult.comparison.currentHasSkippedSources, true);
  assert.equal(offlineResult.comparison.orderChanged, true);
  assert.deepEqual(offlineResult.comparison.appeared, []);
  assert.deepEqual(offlineResult.comparison.absent, []);
  assert.deepEqual(offlineResult.comparison.changed, []);

  const offlineHtml = renderNodes(offlineResult.view.body);
  assert.match(offlineHtml, /<h2>Offline<\/h2>/);
  assert.match(offlineHtml, /You are offline\. Showing saved results\./);
  assert.match(
    offlineHtml,
    /Showing saved offline results compared with the previous view\./,
  );
  assert.match(
    offlineHtml,
    /No entries appeared, became absent, or changed provider or scores\. Display order changed\./,
  );
  assert.doesNotMatch(offlineHtml, /id="changes-changed"/);
  assert.match(offlineHtml, /3 skipped sources · Offline \(3\)/);
  assert.match(offlineHtml, /source-a: Offline/);
  assert.match(offlineHtml, /source-b: Offline/);
  assert.match(offlineHtml, /source-c: Offline/);
  assert.doesNotMatch(offlineHtml, /<script>/i);
  assert.doesNotMatch(offlineHtml, /<img\b/i);

  const offlineRows = getRowDetailsMap(wrapBody(offlineResult.view.body));
  assert.equal(offlineRows.get(BETA_ID).checkbox.attrs.id, "result-item-0");
  assert.equal(offlineRows.get(BETA_ID).checkbox.attrs.checked, undefined);
  assert.equal(offlineRows.get(BETA_ID).fields.Sources, "source-a");
  assert.equal(offlineRows.get(ALPHA_ID).checkbox.attrs.id, "result-item-1");
  assert.equal(offlineRows.get(ALPHA_ID).checkbox.attrs.checked, true);
  assert.equal(offlineRows.get(ALPHA_ID).fields.Sources, "source-a, source-b");
  assert.equal(offlineRows.get(ALPHA_ID).description, ALPHA_DESC);
  assert.equal(offlineRows.get(BETA_ID).description, BETA_DESC);

  // 3. Offline copy -> successful retry (swapped score pairing + returning skipped source)
  const retryResult = searchResultsWithChangesView(offline, retry);
  assert.equal(retryResult.comparison.status, "compared");
  assert.equal(retryResult.comparison.returnedFromOffline, true);
  assert.equal(retryResult.comparison.nowOffline, false);
  assert.equal(retryResult.comparison.currentHasSkippedSources, false);
  assert.equal(retryResult.comparison.orderChanged, true);
  assert.deepEqual(retryResult.comparison.appeared, []);
  assert.deepEqual(retryResult.comparison.absent, []);
  assert.equal(retryResult.comparison.changed.length, 2);

  const alphaChange = retryResult.comparison.changed.find(
    (c) => c.id === ALPHA_ID,
  );
  const betaChange = retryResult.comparison.changed.find(
    (c) => c.id === BETA_ID,
  );
  assert.ok(alphaChange);
  assert.ok(betaChange);

  assert.equal(alphaChange.name, NAME);
  assert.equal(alphaChange.providerChanged, false);
  assert.equal(alphaChange.scoresChanged, true);
  assert.deepEqual(
    alphaChange.previousScores.map((s) => s.value).sort((a, b) => a - b),
    alphaChange.currentScores.map((s) => s.value).sort((a, b) => a - b),
  );
  assert.deepEqual(alphaChange.previousScores, [
    { source: "source-a", label: "Quality", value: 9, max: 10 },
    { source: "source-b", label: "Quality", value: 4, max: 10 },
  ]);
  assert.deepEqual(alphaChange.currentScores, [
    { source: "source-a", label: "Quality", value: 4, max: 10 },
    { source: "source-b", label: "Quality", value: 9, max: 10 },
  ]);

  assert.equal(betaChange.name, NAME);
  assert.equal(betaChange.providerChanged, false);
  assert.equal(betaChange.scoresChanged, true);
  assert.deepEqual(betaChange.previousScores, [
    { source: "source-a", label: "Quality", value: 6, max: 10 },
  ]);
  assert.deepEqual(betaChange.currentScores, [
    { source: "source-a", label: "Quality", value: 6, max: 10 },
    { source: "source-c", label: "Quality", value: 8, max: 10 },
  ]);

  const retryHtml = renderNodes(retryResult.view.body);
  assert.match(retryHtml, /Returned from offline\./);
  assert.doesNotMatch(retryHtml, /Partial results/);
  assert.doesNotMatch(retryHtml, /Skipped sources/);
  assert.match(retryHtml, /id="changes-changed"/);
  assert.match(
    retryHtml,
    /Deploy helper \(id: deploy-alpha\) - scores: source-a: Quality 9 \/ 10; source-b: Quality 4 \/ 10 to source-a: Quality 4 \/ 10; source-b: Quality 9 \/ 10/,
  );
  assert.match(
    retryHtml,
    /Deploy helper \(id: deploy-beta\) - scores: source-a: Quality 6 \/ 10 to source-a: Quality 6 \/ 10; source-c: Quality 8 \/ 10/,
  );
  assert.doesNotMatch(retryHtml, /<script>/i);
  assert.doesNotMatch(retryHtml, /<img\b/i);
  assert.match(
    retryHtml,
    /&lt;script&gt;alert\(&quot;a&quot;\)&lt;\/script&gt;/,
  );
  assert.match(
    retryHtml,
    /&lt;img src=&quot;x&quot; onerror=&quot;alert\(1\)&quot;&gt;/,
  );
  assert.match(
    retryResult.view.announcement ?? "",
    /2 results, 0 skipped sources\. Returned from offline\. 2 changed provider or scores\./,
  );

  const retryRows = getRowDetailsMap(wrapBody(retryResult.view.body));
  assert.equal(retryRows.get(ALPHA_ID).fields.Sources, "source-a, source-b");
  assert.deepEqual(retryRows.get(ALPHA_ID).scores, [
    "source-a: Quality 4 / 10",
    "source-b: Quality 9 / 10",
  ]);
  assert.equal(retryRows.get(ALPHA_ID).checkbox.attrs.checked, true);
  assert.equal(retryRows.get(BETA_ID).fields.Sources, "source-a, source-c");
  assert.deepEqual(retryRows.get(BETA_ID).scores, [
    "source-a: Quality 6 / 10",
    "source-c: Quality 8 / 10",
  ]);
  assert.equal(retryRows.get(BETA_ID).checkbox.attrs.checked, true);
  assert.match(retryHtml, /data-selected-id="deploy-alpha"/);
  assert.match(retryHtml, /data-selected-id="deploy-beta"/);
});

test("compareSearchResults detects swapped source-value pairing only on the affected namesake row", () => {
  const prev = snapshot({
    state: "results",
    text: QUERY,
    rows: [partialAlpha, partialBeta],
    skipped: [],
  });
  const curr = snapshot({
    state: "results",
    text: QUERY,
    rows: [retryAlphaSwapped, partialBeta],
    skipped: [],
  });

  const comparison = compareSearchResults(prev, curr);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.orderChanged, false);
  assert.deepEqual(comparison.appeared, []);
  assert.deepEqual(comparison.absent, []);
  assert.deepEqual(
    comparison.changed.map((c) => ({
      id: c.id,
      providerChanged: c.providerChanged,
      scoresChanged: c.scoresChanged,
    })),
    [{ id: ALPHA_ID, providerChanged: false, scoresChanged: true }],
  );
  assert.deepEqual(comparison.changed[0].previousScores, [
    { source: "source-a", label: "Quality", value: 9, max: 10 },
    { source: "source-b", label: "Quality", value: 4, max: 10 },
  ]);
  assert.deepEqual(comparison.changed[0].currentScores, [
    { source: "source-a", label: "Quality", value: 4, max: 10 },
    { source: "source-b", label: "Quality", value: 9, max: 10 },
  ]);
});

test("pure reordering of namesake rows with identical provider reports orderChanged without field changes", () => {
  const prev = snapshot({
    state: "results",
    text: QUERY,
    rows: [partialAlpha, partialBeta],
    skipped: [],
  });
  const curr = snapshot({
    state: "results",
    text: QUERY,
    rows: [partialBeta, partialAlpha],
    skipped: [],
  });

  const comparison = compareSearchResults(prev, curr);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.orderChanged, true);
  assert.deepEqual(comparison.appeared, []);
  assert.deepEqual(comparison.absent, []);
  assert.deepEqual(comparison.changed, []);

  const view = searchResultsWithChangesView(prev, curr);
  const html = renderNodes(view.view.body);
  assert.match(
    html,
    /No entries appeared, became absent, or changed provider or scores\. Display order changed\./,
  );
  assert.doesNotMatch(html, /id="changes-changed"/);
});

test("partial retry preserves skipped reason details including retry time before full recovery", () => {
  const retryAt = Date.UTC(2027, 0, 1, 18, 30, 0);
  const partialWithLimit = snapshot({
    state: "results",
    text: QUERY,
    rows: [partialAlpha, partialBeta],
    skipped: [
      {
        source: "source-c",
        reason: "limit-reached",
        retryAt,
        message: "Limited",
      },
    ],
  });
  const recovered = snapshot({
    state: "results",
    text: QUERY,
    rows: [retryAlphaSwapped, retryBetaReturned],
    skipped: [],
  });

  const before = searchResultsWithChangesView(undefined, partialWithLimit);
  const beforeHtml = renderNodes(before.view.body);
  assert.match(beforeHtml, /Partial results/);
  assert.match(beforeHtml, /Rate limit reached \(1\)/);
  assert.match(
    beforeHtml,
    /source-c: Rate limit reached \(retry at 2027-01-01T18:30:00\.000Z\)/,
  );

  const after = searchResultsWithChangesView(partialWithLimit, recovered);
  assert.equal(after.comparison.status, "compared");
  assert.equal(after.comparison.orderChanged, false);
  assert.equal(after.comparison.currentHasSkippedSources, false);
  assert.deepEqual(
    after.comparison.changed.map((c) => c.id),
    [ALPHA_ID, BETA_ID],
  );
  const afterHtml = renderNodes(after.view.body);
  assert.doesNotMatch(afterHtml, /Rate limit reached/);
  assert.doesNotMatch(afterHtml, /Skipped sources/);
  assert.match(afterHtml, /source-a, source-c/);
});
