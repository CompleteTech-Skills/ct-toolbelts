import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  compareSourceIdentifiers,
  searchSourceCoverageSection,
  summarizeSearchSourceCoverage,
} from "../packages/picker/src/search-source-coverage.ts";
import {
  FOCUS_COVERAGE_RESULTS_ACTION,
  navigateSourceScoreCoverage,
  sourceScoreCoverageSection,
  summarizeSourceScoreCoverage,
} from "../packages/picker/src/picker-source-score-coverage.ts";
import {
  compareSearchRetries,
  searchRetryTurnoverSection,
} from "../packages/picker/src/source-failure-reason-turnover.ts";

function row(id, name, sources, scores = [], kind = "skill") {
  return {
    id,
    kind,
    name,
    provider: null,
    sources,
    trust: "Trust not known",
    scores,
  };
}

function collectListItems(node, headingText) {
  const results = [];
  function walk(current) {
    if (!current || typeof current !== "object") return;
    if (Array.isArray(current.children)) {
      for (let i = 0; i < current.children.length; i += 1) {
        const child = current.children[i];
        if (
          child &&
          typeof child === "object" &&
          (child.tag === "h2" || child.tag === "h3") &&
          child.children?.join("") === headingText
        ) {
          const list = current.children[i + 1];
          if (list && list.tag === "ul") {
            for (const item of list.children) {
              if (item && typeof item === "object" && item.tag === "li") {
                results.push(item.children.join(""));
              }
            }
          }
        }
        walk(child);
      }
    }
  }
  walk(node);
  return results;
}

function collectNavButtons(node) {
  const buttons = [];
  function walk(current) {
    if (!current || typeof current !== "object") return;
    if (current.tag === "form" && Array.isArray(current.children)) {
      const fields = {};
      let button = null;
      for (const child of current.children) {
        if (child?.tag === "input" && child.attrs?.name) {
          fields[child.attrs.name] = child.attrs.value;
        } else if (child?.tag === "button") {
          button = child;
        }
      }
      if (button && fields.action === FOCUS_COVERAGE_RESULTS_ACTION) {
        buttons.push({
          id: button.attrs.id,
          ariaLabel: button.attrs["aria-label"],
          text: fields.text,
          source: fields.source,
          bucket: fields.bucket,
          count: button.children.join(""),
        });
      }
    }
    if (Array.isArray(current.children)) {
      for (const child of current.children) walk(child);
    }
  }
  walk(node);
  return buttons;
}

function withCollationOverride(impl, fn) {
  const original = String.prototype.localeCompare;
  String.prototype.localeCompare = impl;
  try {
    return fn();
  } finally {
    String.prototype.localeCompare = original;
  }
}

const MIXED_SOURCES = ["alpha", "a_b", "a-b", "Alpha", "a.b", "a:b", "Zeta"];
const EXPECTED_EXACT_ORDER = [
  "Alpha",
  "Zeta",
  "a-b",
  "a.b",
  "a:b",
  "a_b",
  "alpha",
];

function syntheticRows() {
  return [
    row(
      "r-shared",
      "Same name",
      ["alpha", "Alpha", "a-b"],
      [
        { source: "Alpha", label: "Stars", value: 10 },
        { source: "Unlisted-Score", label: "Rank", value: 0 },
      ],
      "skill",
    ),
    row(
      "r-punct",
      "Same name",
      ["a_b", "a.b", "a:b"],
      [{ source: "a.b", label: "Rating", value: "A" }],
      "belt",
    ),
    row(
      "r-zeta",
      "Zeta helper",
      ["Zeta"],
      [{ source: "Zeta", label: "Stars", value: 3 }],
      "skill",
    ),
    row("r-none", "No source row", [], [], "skill"),
  ];
}

const EXPLICIT_SKIPPED = [
  { source: "alpha", reason: "timeout", message: "timed out" },
  { source: "Zeta", reason: "offline", message: "offline" },
  { source: "a_b", reason: "limit-reached", message: "rate limited" },
];

test("compareSourceIdentifiers orders by exact UTF-16 code units", () => {
  const sorted = [...MIXED_SOURCES].sort(compareSourceIdentifiers);
  assert.deepEqual(sorted, EXPECTED_EXACT_ORDER);
  assert.equal(compareSourceIdentifiers("a-b", "a-b"), 0);
  assert.equal(compareSourceIdentifiers("Alpha", "alpha"), -1);
  assert.equal(compareSourceIdentifiers("alpha", "Alpha"), 1);
  assert.equal(compareSourceIdentifiers("a-b", "a.b"), -1);
  assert.equal(compareSourceIdentifiers("a.b", "a:b"), -1);
  assert.equal(compareSourceIdentifiers("a:b", "a_b"), -1);
});

test("orders sources consistently across coverage, score coverage, and retry comparison regardless of collation", () => {
  const state = {
    state: "results",
    text: "lint",
    rows: syntheticRows(),
    skipped: EXPLICIT_SKIPPED,
    selectedIds: ["r-shared"],
  };
  const previousRetry = {
    query: "lint",
    result: {
      found: [],
      skipped: MIXED_SOURCES.map((source) => ({
        source,
        reason: "offline",
        message: `${source} offline`,
      })),
    },
  };
  const latestRetry = {
    query: "lint",
    result: {
      found: [],
      skipped: MIXED_SOURCES.map((source) => ({
        source,
        reason: "timeout",
        message: `${source} timeout`,
      })),
    },
  };

  // Host collation must not be consulted at all, and an inverted/folding collation
  // must not change any of the sorted outputs.
  const collations = [
    function throwingCollate() {
      throw new Error("host localeCompare must not be used");
    },
    function reverseFoldedCollate(other) {
      const left = String(this)
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "");
      const right = String(other)
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "");
      if (left === right) return 0;
      return left < right ? 1 : -1;
    },
  ];

  for (const collate of collations) {
    withCollationOverride(collate, () => {
      const coverage = summarizeSearchSourceCoverage(state);
      const scoreCoverage = summarizeSourceScoreCoverage(state);
      const retry = compareSearchRetries(previousRetry, latestRetry);

      assert.deepEqual(
        coverage.sources.map((entry) => entry.source),
        EXPECTED_EXACT_ORDER,
      );
      assert.deepEqual(
        scoreCoverage.sources.map((entry) => entry.source),
        [
          "Alpha",
          "Unlisted-Score",
          "Zeta",
          "a-b",
          "a.b",
          "a:b",
          "a_b",
          "alpha",
        ],
      );
      assert.deepEqual(
        scoreCoverage.sources
          .filter((entry) => entry.listedRows > 0)
          .map((entry) => entry.source),
        EXPECTED_EXACT_ORDER,
      );
      assert.deepEqual(
        retry.changedReasons.map((entry) => entry.source),
        EXPECTED_EXACT_ORDER,
      );

      // Explicit skip order must be preserved verbatim.
      assert.deepEqual(
        coverage.skipped.map((entry) => entry.source),
        ["alpha", "Zeta", "a_b"],
      );
      assert.deepEqual(
        scoreCoverage.skipped.map((entry) => entry.source),
        ["alpha", "Zeta", "a_b"],
      );
    });
  }
});

test("preserves sorted source order across arrival orders while keeping original row order and identities", () => {
  const forwardRows = syntheticRows();
  const reversedRows = [...forwardRows].reverse();

  const forwardState = {
    state: "results",
    text: "lint",
    rows: forwardRows,
    skipped: EXPLICIT_SKIPPED,
    selectedIds: ["r-punct"],
  };
  const reversedState = {
    state: "results",
    text: "lint",
    rows: reversedRows,
    skipped: [...EXPLICIT_SKIPPED].reverse(),
    selectedIds: ["r-punct"],
  };

  const forwardCoverage = summarizeSearchSourceCoverage(forwardState);
  const reversedCoverage = summarizeSearchSourceCoverage(reversedState);
  assert.deepEqual(forwardCoverage.sources, reversedCoverage.sources);
  assert.deepEqual(
    forwardCoverage.skipped.map((s) => s.source),
    ["alpha", "Zeta", "a_b"],
  );
  assert.deepEqual(
    reversedCoverage.skipped.map((s) => s.source),
    ["a_b", "Zeta", "alpha"],
  );

  const forwardScore = summarizeSourceScoreCoverage(forwardState);
  const reversedScore = summarizeSourceScoreCoverage(reversedState);
  assert.deepEqual(
    forwardScore.sources.map((s) => s.source),
    reversedScore.sources.map((s) => s.source),
  );

  // Result row order and identities match each state's own arrival order.
  const unlistedForward = forwardScore.sources.find(
    (s) => s.source === "Unlisted-Score",
  );
  assert.deepEqual(unlistedForward.unlistedScoredRowIds, ["r-shared"]);
  const unlistedReversed = reversedScore.sources.find(
    (s) => s.source === "Unlisted-Score",
  );
  assert.deepEqual(unlistedReversed.unlistedScoredRowIds, ["r-shared"]);

  // Verify keyboard navigation targets resolve to each state's row index.
  const navForward = navigateSourceScoreCoverage(forwardState, {
    action: [FOCUS_COVERAGE_RESULTS_ACTION],
    text: ["lint"],
    source: ["a.b"],
    bucket: ["scored"],
  });
  assert.equal(navForward.ok, true);
  assert.deepEqual(navForward.target.rowIds, ["r-punct"]);
  assert.deepEqual(navForward.target.targetElementIds, ["result-1"]);
  assert.equal(navForward.target.focusId, "view-belt-1");
  assert.deepEqual(navForward.state.selectedIds, ["r-punct"]);

  const navReversed = navigateSourceScoreCoverage(reversedState, {
    action: [FOCUS_COVERAGE_RESULTS_ACTION],
    text: ["lint"],
    source: ["a.b"],
    bucket: ["scored"],
  });
  assert.equal(navReversed.ok, true);
  assert.deepEqual(navReversed.target.rowIds, ["r-punct"]);
  assert.deepEqual(navReversed.target.targetElementIds, ["result-2"]);
  assert.equal(navReversed.target.focusId, "view-belt-2");
  assert.deepEqual(navReversed.state.selectedIds, ["r-punct"]);

  // Colliding slugs ("Alpha" vs "alpha", "a-b" vs "a.b" vs "a:b" vs "a_b")
  // receive deterministic button ids matching the exact sorted source order.
  const forwardButtons = collectNavButtons(
    sourceScoreCoverageSection(forwardState),
  );
  const reversedButtons = collectNavButtons(
    sourceScoreCoverageSection(reversedState),
  );
  assert.deepEqual(forwardButtons, reversedButtons);

  const alphaListed = forwardButtons.find(
    (button) => button.source === "Alpha" && button.bucket === "listed",
  );
  const lowerAlphaListed = forwardButtons.find(
    (button) => button.source === "alpha" && button.bucket === "listed",
  );
  assert.notEqual(alphaListed.id, lowerAlphaListed.id);
  assert.match(alphaListed.ariaLabel, /for Alpha$/);
  assert.match(lowerAlphaListed.ariaLabel, /for alpha$/);

  const skippedHtml = renderNodes([searchSourceCoverageSection(forwardState)]);
  assert.ok(
    skippedHtml.indexOf("alpha: Timed out") <
      skippedHtml.indexOf("Zeta: Offline"),
  );
  assert.ok(
    skippedHtml.indexOf("Zeta: Offline") <
      skippedHtml.indexOf("a_b: Rate limit reached"),
  );
});

test("keeps recovery and changed failure reasons attached to exact sources under arrival permutations", () => {
  const previousBase = {
    found: [],
    skipped: [
      { source: "alpha", reason: "offline", message: "lower alpha down" },
      { source: "Alpha", reason: "timeout", message: "upper Alpha slow" },
      { source: "a_b", reason: "error", message: "underscore failed" },
      { source: "a-b", reason: "sign-in-needed", message: "hyphen auth" },
    ],
  };
  const latestBase = {
    found: [
      { source: "alpha", results: [{ id: "r1" }, { id: "r2" }], more: false },
      { source: "a-b", results: [{ id: "r3" }], more: false },
    ],
    skipped: [
      {
        source: "Alpha",
        reason: "limit-reached",
        message: "upper Alpha quota",
      },
      { source: "a_b", reason: "bad-response", message: "underscore bad json" },
    ],
  };

  const forward = compareSearchRetries(
    { query: "lint", result: previousBase },
    { query: "lint", result: latestBase },
  );
  const reversed = compareSearchRetries(
    {
      query: "lint",
      result: { found: [], skipped: [...previousBase.skipped].reverse() },
    },
    {
      query: "lint",
      result: {
        found: [...latestBase.found].reverse(),
        skipped: [...latestBase.skipped].reverse(),
      },
    },
  );

  assert.deepEqual(forward, reversed);
  assert.deepEqual(
    forward.recovered.map((entry) => ({
      source: entry.source,
      previousReason: entry.previous.reason,
      previousMessage: entry.previous.message,
      results: entry.results,
    })),
    [
      {
        source: "a-b",
        previousReason: "sign-in-needed",
        previousMessage: "hyphen auth",
        results: 1,
      },
      {
        source: "alpha",
        previousReason: "offline",
        previousMessage: "lower alpha down",
        results: 2,
      },
    ],
  );
  assert.deepEqual(
    forward.changedReasons.map((entry) => ({
      source: entry.source,
      from: entry.previous.reason,
      to: entry.latest.reason,
    })),
    [
      { source: "Alpha", from: "timeout", to: "limit-reached" },
      { source: "a_b", from: "error", to: "bad-response" },
    ],
  );

  const section = searchRetryTurnoverSection(forward);
  assert.deepEqual(collectListItems(section, "Changed failure reasons"), [
    "Alpha: Timed out: upper Alpha slow → Rate limit reached: upper Alpha quota",
    "a_b: Search failed: underscore failed → Invalid response: underscore bad json",
  ]);
  assert.deepEqual(collectListItems(section, "Recovered sources"), [
    "a-b: recovered from Sign-in needed: hyphen auth; 1 result returned",
    "alpha: recovered from Offline: lower alpha down; 2 results returned",
  ]);
});

test("refuses stale or unknown source navigation without mutating state", () => {
  const state = {
    state: "results",
    text: "lint",
    rows: syntheticRows(),
    skipped: EXPLICIT_SKIPPED,
    selectedIds: ["r-shared"],
  };
  const snapshot = structuredClone(state);

  const stale = navigateSourceScoreCoverage(state, {
    action: [FOCUS_COVERAGE_RESULTS_ACTION],
    text: ["other-query"],
    source: ["Alpha"],
    bucket: ["listed"],
  });
  assert.equal(stale.ok, false);
  assert.deepEqual(state, snapshot);

  const wrongCase = navigateSourceScoreCoverage(state, {
    action: [FOCUS_COVERAGE_RESULTS_ACTION],
    text: ["lint"],
    source: ["ALPHA"],
    bucket: ["listed"],
  });
  assert.equal(wrongCase.ok, false);
  assert.deepEqual(state, snapshot);
});
