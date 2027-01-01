import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  compareSearchResults,
  searchResultsWithChangesView,
} from "../packages/picker/src/picker-search-result-changes.ts";

const skillA = {
  id: "skill-a",
  kind: "skill",
  name: "Lint helper",
  description: "Checks formatting rules.",
  provider: "Org One",
  sources: ["skills.sh"],
  trust: "verified",
  scores: [{ source: "skills.sh", label: "Stars", value: 42, max: 100 }],
};

const skillB = {
  id: "skill-b",
  kind: "skill",
  name: "Format helper",
  description: "Formats files.",
  provider: "Org Two",
  sources: ["github"],
  trust: "unknown",
  scores: [{ source: "github", label: "Quality", value: 8, max: 10 }],
};

const toolC = {
  id: "tool-c",
  kind: "tool",
  name: "JSON check",
  provider: null,
  sources: ["npm"],
  trust: "unknown",
  scores: [{ source: "npm", label: "Health", value: "good" }],
};

test("omits comparison when there is no previous view or state is not comparable", () => {
  const current = {
    state: { state: "results", text: "lint", rows: [skillA], skipped: [] },
  };

  const none = searchResultsWithChangesView(undefined, current);
  assert.deepEqual(none.comparison, {
    status: "omitted",
    reason: "no-previous",
  });
  assert.doesNotMatch(renderNodes(none.view.body), /search-result-changes/);

  const fromEmpty = searchResultsWithChangesView(
    { state: { state: "empty" } },
    current,
  );
  assert.deepEqual(fromEmpty.comparison, {
    status: "omitted",
    reason: "non-comparable-state",
  });
  assert.doesNotMatch(
    renderNodes(fromEmpty.view.body),
    /search-result-changes/,
  );

  const fromLoading = searchResultsWithChangesView(
    { state: { state: "loading", text: "lint" } },
    current,
  );
  assert.deepEqual(fromLoading.comparison, {
    status: "omitted",
    reason: "non-comparable-state",
  });

  const fromError = searchResultsWithChangesView(
    { state: { state: "error", text: "lint", message: "boom" } },
    current,
  );
  assert.deepEqual(fromError.comparison, {
    status: "omitted",
    reason: "non-comparable-state",
  });

  const toLoading = searchResultsWithChangesView(current, {
    state: { state: "loading", text: "lint" },
  });
  assert.deepEqual(toLoading.comparison, {
    status: "omitted",
    reason: "non-comparable-state",
  });
});

test("omits comparison across different queries, queryKeys, pages, or invalid pages", () => {
  const prev = {
    state: { state: "results", text: "lint", rows: [skillA], skipped: [] },
    page: 1,
  };

  const diffQuery = searchResultsWithChangesView(prev, {
    state: { state: "results", text: "format", rows: [skillB], skipped: [] },
    page: 1,
  });
  assert.deepEqual(diffQuery.comparison, {
    status: "omitted",
    reason: "different-query",
  });
  assert.doesNotMatch(
    renderNodes(diffQuery.view.body),
    /search-result-changes/,
  );

  const diffQueryKey = searchResultsWithChangesView(
    { ...prev, queryKey: "lint|owner=alice" },
    {
      state: { state: "results", text: "lint", rows: [skillB], skipped: [] },
      page: 1,
      queryKey: "lint|owner=bob",
    },
  );
  assert.deepEqual(diffQueryKey.comparison, {
    status: "omitted",
    reason: "different-query",
  });

  const diffPage = searchResultsWithChangesView(prev, {
    state: { state: "results", text: "lint", rows: [skillB], skipped: [] },
    page: 2,
  });
  assert.deepEqual(diffPage.comparison, {
    status: "omitted",
    reason: "different-page",
  });
  assert.doesNotMatch(renderNodes(diffPage.view.body), /search-result-changes/);

  const invalidPage = searchResultsWithChangesView(prev, {
    state: { state: "results", text: "lint", rows: [skillB], skipped: [] },
    page: 0,
  });
  assert.deepEqual(invalidPage.comparison, {
    status: "omitted",
    reason: "invalid-page",
  });
});

test("order-only refresh reports no appeared, absent, or changed entries", () => {
  const prev = {
    state: {
      state: "results",
      text: "  lint  ",
      rows: [skillA, skillB],
      skipped: [],
    },
  };
  const curr = {
    state: {
      state: "results",
      text: "lint",
      rows: [skillB, skillA],
      skipped: [],
      selectedIds: ["skill-a"],
    },
  };

  const result = searchResultsWithChangesView(prev, curr);
  assert.equal(result.comparison.status, "compared");
  assert.equal(result.comparison.appeared.length, 0);
  assert.equal(result.comparison.absent.length, 0);
  assert.equal(result.comparison.changed.length, 0);
  assert.equal(result.comparison.orderChanged, true);

  const html = renderNodes(result.view.body);
  assert.match(html, /id="search-result-changes"/);
  assert.match(
    html,
    /No entries appeared, became absent, or changed provider or scores\./,
  );
  assert.match(html, /Display order changed\./);
  // Selection field is preserved
  assert.match(html, /name="item" value="skill-a"[^>]*checked/);
});

test("distinguishes equally named items with different IDs by stable ID", () => {
  const first = {
    id: "skill-1",
    kind: "skill",
    name: "Deploy helper",
    provider: "Alice",
    sources: ["skills.sh"],
    trust: "verified",
    scores: [{ source: "skills.sh", label: "Stars", value: 10 }],
  };
  const second = {
    id: "skill-2",
    kind: "skill",
    name: "Deploy helper",
    provider: "Bob",
    sources: ["github"],
    trust: "unknown",
    scores: [{ source: "github", label: "Stars", value: 3 }],
  };

  const result = searchResultsWithChangesView(
    {
      state: { state: "results", text: "deploy", rows: [first], skipped: [] },
    },
    {
      state: { state: "results", text: "deploy", rows: [second], skipped: [] },
    },
  );

  assert.equal(result.comparison.status, "compared");
  assert.deepEqual(
    result.comparison.appeared.map((r) => r.id),
    ["skill-2"],
  );
  assert.deepEqual(
    result.comparison.absent.map((r) => r.id),
    ["skill-1"],
  );
  assert.equal(result.comparison.changed.length, 0);

  const html = renderNodes(result.view.body);
  assert.match(html, /id="changes-appeared"/);
  assert.match(html, /Deploy helper \(id: skill-2\)/);
  assert.match(html, /id="changes-absent"/);
  assert.match(html, /Deploy helper \(id: skill-1\)/);
  // Disappearance described only as absence from current results
  assert.match(html, /Absent from current results/);
  assert.doesNotMatch(html, /\b(deleted|removed from source)\b/i);
});

test("separates appeared, absent, and changed entries including a numeric score of zero", () => {
  const prevChanged = {
    ...skillA,
    provider: "Org One",
    scores: [{ source: "skills.sh", label: "Stars", value: 12, max: 100 }],
  };
  const currChanged = {
    ...skillA,
    provider: "Org Renamed",
    scores: [{ source: "skills.sh", label: "Stars", value: 0, max: 100 }],
  };

  const prevAbsentZero = {
    ...skillB,
    scores: [{ source: "github", label: "Quality", value: 0, max: 10 }],
  };
  const currScoreFromZero = {
    ...skillB,
    scores: [{ source: "github", label: "Quality", value: 7, max: 10 }],
  };

  const result = searchResultsWithChangesView(
    {
      state: {
        state: "results",
        text: "helpers",
        rows: [prevChanged, prevAbsentZero, toolC],
        skipped: [],
      },
    },
    {
      state: {
        state: "results",
        text: "helpers",
        rows: [
          currChanged,
          currScoreFromZero,
          {
            id: "skill-new",
            kind: "skill",
            name: "New helper",
            provider: null,
            sources: ["skills.sh"],
            trust: "unknown",
            scores: [{ source: "skills.sh", label: "Stars", value: 0 }],
          },
        ],
        skipped: [],
        selectedIds: ["skill-new"],
      },
    },
  );

  assert.equal(result.comparison.status, "compared");
  assert.deepEqual(
    result.comparison.appeared.map((r) => r.id),
    ["skill-new"],
  );
  assert.deepEqual(
    result.comparison.absent.map((r) => r.id),
    ["tool-c"],
  );
  assert.deepEqual(
    result.comparison.changed.map((c) => ({
      id: c.id,
      providerChanged: c.providerChanged,
      scoresChanged: c.scoresChanged,
    })),
    [
      { id: "skill-a", providerChanged: true, scoresChanged: true },
      { id: "skill-b", providerChanged: false, scoresChanged: true },
    ],
  );

  const html = renderNodes(result.view.body);
  assert.match(html, /provider: Org One to Org Renamed/);
  assert.match(
    html,
    /skills\.sh: Stars 12 \/ 100 to skills\.sh: Stars 0 \/ 100/,
  );
  assert.match(html, /github: Quality 0 \/ 10 to github: Quality 7 \/ 10/);
  assert.match(html, /id="changes-appeared"/);
  assert.match(html, /id="changes-absent"/);
  assert.match(html, /id="changes-changed"/);
  assert.match(html, /name="item" value="skill-new"[^>]*checked/);
});

test("detects score added or removed involving numeric zero and string zero", () => {
  const noScore = { ...skillA, scores: [] };
  const numericZero = {
    ...skillA,
    scores: [{ source: "skills.sh", label: "Stars", value: 0 }],
  };
  const stringZero = {
    ...skillA,
    scores: [{ source: "skills.sh", label: "Stars", value: "0" }],
  };

  const added = compareSearchResults(
    { state: { state: "results", text: "lint", rows: [noScore], skipped: [] } },
    {
      state: {
        state: "results",
        text: "lint",
        rows: [numericZero],
        skipped: [],
      },
    },
  );
  assert.equal(added.status, "compared");
  assert.equal(added.changed.length, 1);
  assert.equal(added.changed[0].scoresChanged, true);

  const typeChanged = compareSearchResults(
    {
      state: {
        state: "results",
        text: "lint",
        rows: [numericZero],
        skipped: [],
      },
    },
    {
      state: {
        state: "results",
        text: "lint",
        rows: [stringZero],
        skipped: [],
      },
    },
  );
  assert.equal(typeChanged.status, "compared");
  assert.equal(typeChanged.changed.length, 1);
  assert.equal(typeChanged.changed[0].scoresChanged, true);
});

test("preserves skipped source explanations and notes partial outage", () => {
  const skipped = [
    { source: "skillsmp", reason: "timeout", message: "Timed out" },
  ];
  const result = searchResultsWithChangesView(
    {
      state: {
        state: "results",
        text: "lint",
        rows: [skillA, skillB],
        skipped: [],
      },
    },
    {
      state: {
        state: "results",
        text: "lint",
        rows: [skillA],
        skipped,
        selectedIds: ["skill-a"],
      },
    },
  );

  assert.equal(result.comparison.status, "compared");
  assert.equal(result.comparison.currentHasSkippedSources, true);

  const html = renderNodes(result.view.body);
  assert.match(html, /Partial results/);
  assert.match(html, /skillsmp: Timed out/);
  assert.match(
    html,
    /Some sources were skipped in this search, so entries absent from the current results may still exist at those sources\./,
  );
  assert.match(html, /name="item" value="skill-a"[^>]*checked/);
  assert.match(result.view.announcement ?? "", /1 skipped source/);
  assert.match(result.view.announcement ?? "", /1 absent from current results/);
});

test("handles return from offline and compares offline saved rows to live results", () => {
  const skippedOffline = [
    { source: "skills.sh", reason: "offline", message: "Offline" },
  ];
  const result = searchResultsWithChangesView(
    {
      state: {
        state: "offline",
        text: "lint",
        rows: [skillA],
        skipped: skippedOffline,
      },
    },
    {
      state: {
        state: "results",
        text: "lint",
        rows: [skillA, skillB],
        skipped: [],
        selectedIds: ["skill-b"],
      },
    },
  );

  assert.equal(result.comparison.status, "compared");
  assert.equal(result.comparison.returnedFromOffline, true);
  assert.equal(result.comparison.nowOffline, false);
  assert.deepEqual(
    result.comparison.appeared.map((r) => r.id),
    ["skill-b"],
  );

  const html = renderNodes(result.view.body);
  assert.match(html, /Returned from offline\./);
  assert.match(html, /Format helper/);
  assert.match(html, /name="item" value="skill-b"[^>]*checked/);
  assert.match(result.view.announcement ?? "", /Returned from offline/);
});

test("escapes hostile text in change summary via existing view helpers", () => {
  const hostilePrev = {
    id: 'id"<1>',
    kind: "skill",
    name: "<script>alert(1)</script>",
    provider: "<b>bad</b>",
    sources: ["src"],
    trust: "unknown",
    scores: [{ source: "src", label: "<i>s</i>", value: "<x>" }],
  };
  const hostileCurr = {
    ...hostilePrev,
    provider: "<img src=x onerror=1>",
    scores: [{ source: "src", label: "<i>s</i>", value: 0 }],
  };

  const result = searchResultsWithChangesView(
    {
      state: {
        state: "results",
        text: "hostile",
        rows: [hostilePrev],
        skipped: [],
      },
    },
    {
      state: {
        state: "results",
        text: "hostile",
        rows: [hostileCurr],
        skipped: [],
      },
    },
  );

  const html = renderNodes(result.view.body);
  assert.doesNotMatch(html, /<script>/i);
  assert.doesNotMatch(html, /<img\b/i);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /&lt;img src=x onerror=1&gt;/);
  assert.match(html, /id&quot;&lt;1&gt;/);
});

test("omits comparison when either snapshot contains duplicate row IDs", () => {
  const result = searchResultsWithChangesView(
    {
      state: {
        state: "results",
        text: "lint",
        rows: [skillA, skillA],
        skipped: [],
      },
    },
    {
      state: {
        state: "results",
        text: "lint",
        rows: [skillA],
        skipped: [],
      },
    },
  );

  assert.deepEqual(result.comparison, {
    status: "omitted",
    reason: "ambiguous-ids",
  });
  assert.doesNotMatch(renderNodes(result.view.body), /search-result-changes/);
});
