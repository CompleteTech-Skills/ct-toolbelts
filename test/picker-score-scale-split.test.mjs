import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import {
  mergeResultSplitNavigation,
  renderMergeResultSplitNavigationText,
} from "../packages/picker/src/merge-result-split-navigation.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { resultScoreComparisonView } from "../packages/picker/src/result-score-comparability.ts";

const DISPLAY_NAME = "Shared skill";

function listing(source, key, overrides = {}) {
  return {
    source,
    name: DISPLAY_NAME,
    listingUrl: `https://${source}.example/catalog/${key}`,
    contentHash: "shared-content",
    ...overrides,
  };
}

function makeRow(merged, scores) {
  return {
    id: merged.id,
    kind: "skill",
    name: merged.name,
    provider: merged.origin?.repo ?? null,
    sources: merged.foundOn,
    trust: "Unknown",
    scores,
  };
}

function extractResultIds(html) {
  return [...html.matchAll(/data-result-id="([^"]+)"/g)].map(
    (match) => match[1],
  );
}

function createSplitScenario(reverseFresh = false) {
  const originalListings = [listing("alpha", "a"), listing("beta", "b")];
  const successorListings = [
    listing("alpha", "a", {
      repo: "github.com/origin-a/skills",
      path: "skills/shared-skill",
    }),
    listing("beta", "b", {
      repo: "github.com/origin-b/skills",
      path: "skills/shared-skill",
    }),
  ];
  const stableListing = listing("gamma", "stable", {
    repo: "github.com/stable/skills",
    path: "skills/shared-skill",
    contentHash: "stable-content",
  });

  const [original] = mergeListings(originalListings);
  const orderedSuccessors = reverseFresh
    ? [...successorListings].reverse()
    : successorListings;
  const fresh = mergeListings(
    reverseFresh
      ? [stableListing, ...orderedSuccessors]
      : [...orderedSuccessors, stableListing],
  );

  const byRepo = new Map(fresh.map((item) => [item.origin?.repo, item]));
  const successorA = byRepo.get("github.com/origin-a/skills");
  const successorB = byRepo.get("github.com/origin-b/skills");
  const stable = byRepo.get("github.com/stable/skills");
  assert.ok(successorA);
  assert.ok(successorB);
  assert.ok(stable);

  const scoresByRepo = new Map([
    [
      "github.com/origin-a/skills",
      [
        { source: "alpha", label: "Quality", value: 6, max: 10 },
        { source: "beta", label: "Quality", value: "4", max: 5 },
        { source: "shared", label: "Rank", value: 5, max: 10 },
        { source: "delta", label: "Freshness", value: 9, max: 10 },
      ],
    ],
    [
      "github.com/origin-b/skills",
      [
        { source: "alpha", label: "Quality", value: 6, max: 100 },
        { source: "beta", label: "Quality", value: 3, max: 5 },
        { source: "shared", label: "Rank", value: "2" },
        { source: "epsilon", label: "Safety", value: 1, max: 5 },
      ],
    ],
    [
      "github.com/stable/skills",
      [
        { source: "alpha", label: "Quality", value: 8, max: 10 },
        { source: "beta", label: "Quality", value: 4, max: 5 },
        { source: "shared", label: "Rank", value: 2 },
        { source: "gamma", label: "Coverage", value: 7, max: 10 },
      ],
    ],
  ]);

  return {
    original,
    fresh,
    successorA,
    successorB,
    stable,
    rows: {
      a: makeRow(successorA, scoresByRepo.get("github.com/origin-a/skills")),
      b: makeRow(successorB, scoresByRepo.get("github.com/origin-b/skills")),
      stable: makeRow(stable, scoresByRepo.get("github.com/stable/skills")),
    },
  };
}

function getTableBody(html) {
  const match = html.match(/<tbody>(.*?)<\/tbody>/s);
  assert.ok(match, "expected comparable scores tbody");
  return match[1];
}

function getUnmatchedSection(html) {
  const match = html.match(
    /<section aria-label="Unmatched measures">(.*?)<\/section>/s,
  );
  assert.ok(match, "expected unmatched measures section");
  return match[1];
}

test("splits a merged result and compares each equal-name successor against the stable row", () => {
  const scenario = createSplitScenario(false);
  const splitHtml = renderNodes([
    mergeResultSplitNavigation(scenario.original, scenario.fresh),
  ]);
  const splitText = renderMergeResultSplitNavigationText(
    scenario.original,
    scenario.fresh,
  );

  // Split navigation lists only the two successors, not the unrelated stable row.
  assert.match(splitHtml, /2 results matched by preserved listing witnesses/);
  assert.deepEqual(
    extractResultIds(splitHtml).sort(),
    [scenario.successorA.id, scenario.successorB.id].sort(),
  );
  assert.doesNotMatch(splitHtml, new RegExp(scenario.stable.id));
  assert.match(
    splitHtml,
    new RegExp(`aria-label="${DISPLAY_NAME}; github\\.com/origin-a/skills`),
  );
  assert.match(
    splitHtml,
    new RegExp(`aria-label="${DISPLAY_NAME}; github\\.com/origin-b/skills`),
  );
  assert.match(
    splitText,
    /github\.com\/origin-a\/skills.*Original sites: alpha/s,
  );
  assert.match(
    splitText,
    /github\.com\/origin-b\/skills.*Original sites: beta/s,
  );
  assert.doesNotMatch(splitText, /Automatically selected/);

  const selectedIds = [
    scenario.successorA.id,
    scenario.successorB.id,
    scenario.stable.id,
  ];

  // Navigate successor A against the stable row.
  const viewA = resultScoreComparisonView(
    [scenario.rows.a, scenario.rows.stable],
    selectedIds,
  );
  const htmlA = renderNodes(viewA.body);
  const pairedA = getTableBody(htmlA);
  const unmatchedA = getUnmatchedSection(htmlA);

  assert.match(
    htmlA,
    new RegExp(`${DISPLAY_NAME} \\(${scenario.successorA.id}\\)`),
  );
  assert.match(
    htmlA,
    new RegExp(`${DISPLAY_NAME} \\(${scenario.stable.id}\\)`),
  );
  assert.equal(
    pairedA,
    "<tr><th>alpha: Quality</th><td>6 / 10</td><td>8 / 10</td></tr>",
  );
  assert.match(
    unmatchedA,
    /beta: Quality &quot;4&quot; \/ 5 — Not comparable: value type or maximum differs/,
  );
  assert.match(
    unmatchedA,
    /beta: Quality 4 \/ 5 — Not comparable: value type or maximum differs/,
  );
  assert.match(
    unmatchedA,
    /shared: Rank 5 \/ 10 — Not comparable: value type or maximum differs/,
  );
  assert.match(
    unmatchedA,
    /shared: Rank 2 — Not comparable: value type or maximum differs/,
  );
  assert.match(
    unmatchedA,
    /delta: Freshness 9 \/ 10 — Not reported\. No score was returned for this source and label\./,
  );
  assert.match(
    unmatchedA,
    /gamma: Coverage 7 \/ 10 — Not reported\. No score was returned for this source and label\./,
  );
  assert.match(htmlA, /No combined score or ranking is calculated\./);
  assert.doesNotMatch(htmlA, /composite|overall score|trusted/i);

  // Navigate successor B against the stable row.
  const viewB = resultScoreComparisonView(
    [scenario.rows.b, scenario.rows.stable],
    selectedIds,
  );
  const htmlB = renderNodes(viewB.body);
  const pairedB = getTableBody(htmlB);
  const unmatchedB = getUnmatchedSection(htmlB);

  assert.match(
    htmlB,
    new RegExp(`${DISPLAY_NAME} \\(${scenario.successorB.id}\\)`),
  );
  assert.match(
    htmlB,
    new RegExp(`${DISPLAY_NAME} \\(${scenario.stable.id}\\)`),
  );
  assert.equal(
    pairedB,
    "<tr><th>beta: Quality</th><td>3 / 5</td><td>4 / 5</td></tr>",
  );
  assert.match(
    unmatchedB,
    /alpha: Quality 6 \/ 100 — Not comparable: value type or maximum differs/,
  );
  assert.match(
    unmatchedB,
    /alpha: Quality 8 \/ 10 — Not comparable: value type or maximum differs/,
  );
  assert.match(
    unmatchedB,
    /shared: Rank &quot;2&quot; — Not comparable: value type or maximum differs/,
  );
  assert.match(
    unmatchedB,
    /shared: Rank 2 — Not comparable: value type or maximum differs/,
  );
  assert.match(
    unmatchedB,
    /epsilon: Safety 1 \/ 5 — Not reported\. No score was returned for this source and label\./,
  );
  assert.match(
    unmatchedB,
    /gamma: Coverage 7 \/ 10 — Not reported\. No score was returned for this source and label\./,
  );
  assert.match(htmlB, /No combined score or ranking is calculated\./);
  assert.doesNotMatch(htmlB, /composite|overall score|trusted/i);
  for (const id of selectedIds) {
    assert.match(htmlB, new RegExp(`name="selected" value="${id}"`));
  }
});

test("keeps split navigation and comparisons identical under reversed successor order", () => {
  const baseline = createSplitScenario(false);
  const reversed = createSplitScenario(true);

  assert.equal(reversed.successorA.id, baseline.successorA.id);
  assert.equal(reversed.successorB.id, baseline.successorB.id);
  assert.equal(reversed.stable.id, baseline.stable.id);

  assert.equal(
    renderMergeResultSplitNavigationText(reversed.original, reversed.fresh),
    renderMergeResultSplitNavigationText(baseline.original, baseline.fresh),
  );

  const selectedIds = [
    baseline.successorA.id,
    baseline.successorB.id,
    baseline.stable.id,
  ];
  assert.equal(
    renderNodes(
      resultScoreComparisonView(
        [reversed.rows.a, reversed.rows.stable],
        selectedIds,
      ).body,
    ),
    renderNodes(
      resultScoreComparisonView(
        [baseline.rows.a, baseline.rows.stable],
        selectedIds,
      ).body,
    ),
  );
  assert.equal(
    renderNodes(
      resultScoreComparisonView(
        [reversed.rows.b, reversed.rows.stable],
        selectedIds,
      ).body,
    ),
    renderNodes(
      resultScoreComparisonView(
        [baseline.rows.b, baseline.rows.stable],
        selectedIds,
      ).body,
    ),
  );
});

test("reports a partial source failure without dropping attribution or coercing missing scores to zero", () => {
  const [original] = mergeListings([
    listing("alpha", "a"),
    listing("beta", "b"),
  ]);
  const fresh = mergeListings([
    listing("alpha", "a", {
      repo: "github.com/origin-a/skills",
      path: "skills/shared-skill",
    }),
    listing("gamma", "stable", {
      repo: "github.com/stable/skills",
      path: "skills/shared-skill",
      contentHash: "stable-content",
    }),
  ]);

  const splitHtml = renderNodes([mergeResultSplitNavigation(original, fresh)]);
  const splitText = renderMergeResultSplitNavigationText(original, fresh);

  assert.match(splitHtml, /1 result matched by preserved listing witnesses/);
  assert.match(splitText, /Disappeared listing witnesses/);
  assert.match(splitText, /Site: beta \(listing no longer present\)/);

  const surviving = fresh.find(
    (item) => item.origin?.repo === "github.com/origin-a/skills",
  );
  const stable = fresh.find(
    (item) => item.origin?.repo === "github.com/stable/skills",
  );
  assert.ok(surviving);
  assert.ok(stable);

  const view = resultScoreComparisonView(
    [
      makeRow(surviving, [
        { source: "alpha", label: "Quality", value: 6, max: 10 },
      ]),
      makeRow(stable, [
        { source: "alpha", label: "Quality", value: 8, max: 10 },
        { source: "beta", label: "Quality", value: 0, max: 5 },
      ]),
    ],
    [surviving.id, stable.id],
  );
  const html = renderNodes(view.body);
  const paired = getTableBody(html);
  const unmatched = getUnmatchedSection(html);

  assert.equal(
    paired,
    "<tr><th>alpha: Quality</th><td>6 / 10</td><td>8 / 10</td></tr>",
  );
  assert.match(
    unmatched,
    /beta: Quality 0 \/ 5 — Not reported\. No score was returned for this source and label\./,
  );
  assert.doesNotMatch(paired, /beta:/);
});

test("exercises offline picker views only with no network requests or loading", () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error("Offline picker test must not call fetch");
  };
  try {
    const scenario = createSplitScenario(false);
    const splitHtml = renderNodes([
      mergeResultSplitNavigation(scenario.original, scenario.fresh),
    ]);
    assert.doesNotMatch(splitHtml, /<form\b|<a\b|\bhref=|loading/i);

    const view = resultScoreComparisonView(
      [scenario.rows.a, scenario.rows.stable],
      [scenario.successorA.id, scenario.stable.id],
    );
    const html = renderNodes(view.body);
    assert.equal(view.announcement, null);
    assert.match(html, /name="action" value="return-to-preview"/);
    assert.doesNotMatch(
      html,
      /loading|name="action" value="load"|name="action" value="search"/i,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
