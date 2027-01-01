import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { buildSearchSelection } from "../packages/picker/src/search-result-selection.ts";
import {
  analyzeSelectionSourceSubstitution,
  selectionSourceSubstitutionNotices,
  selectionSourceSubstitutionSection,
  selectionSourceSubstitutionView,
} from "../packages/picker/src/selection-source-substitution.ts";

function listing({
  source,
  name,
  repo = "github.com/example-org/sample-skills",
  path = "skills/format-check",
  description,
  scores = [],
}) {
  return {
    source,
    name,
    listingUrl: `https://${source}.example/${name}`,
    ...(repo === null ? {} : { repo }),
    ...(path === null ? {} : { path }),
    ...(description === undefined ? {} : { description }),
    scores,
  };
}

function makeSnapshot({
  text = "format",
  listings = [],
  skipped = [],
  respondingSources = 2,
}) {
  const results = mergeListings(listings);
  return buildSearchSelection({
    text,
    combined: { results, skipped },
    respondingSources,
  });
}

function idForOrigin(snapshot, repo, path) {
  const targetRepo = repo.toLowerCase();
  for (const row of snapshot.rows) {
    const merged = snapshot.skillsById.get(row.id);
    if (
      merged?.origin?.repo.toLowerCase() === targetRepo &&
      merged?.origin?.path === path
    ) {
      return row.id;
    }
  }
  return undefined;
}

test("detects substitution with equal numeric scores from different sites and leaves unrelated choices intact", () => {
  const previous = makeSnapshot({
    listings: [
      listing({
        source: "site-a",
        name: "format-check",
        path: "skills/format-check",
        description: "Checks formatting.",
        scores: [{ label: "stars", value: 42 }],
      }),
      listing({
        source: "site-a",
        name: "link-check",
        path: "skills/link-check",
        description: "Checks links.",
        scores: [{ label: "stars", value: 10 }],
      }),
    ],
  });

  const current = makeSnapshot({
    listings: [
      listing({
        source: "site-b",
        name: "format-check",
        path: "skills/format-check",
        description: "Checks formatting from mirror.",
        scores: [{ label: "stars", value: 42 }],
      }),
      listing({
        source: "site-a",
        name: "link-check",
        path: "skills/link-check",
        description: "Checks links.",
        scores: [{ label: "stars", value: 10 }],
      }),
    ],
  });

  const formatId = idForOrigin(
    previous,
    "github.com/example-org/sample-skills",
    "skills/format-check",
  );
  const linkId = idForOrigin(
    previous,
    "github.com/example-org/sample-skills",
    "skills/link-check",
  );
  assert.ok(formatId);
  assert.ok(linkId);

  const result = analyzeSelectionSourceSubstitution({
    previous,
    current,
    selectedIds: [formatId, linkId],
  });

  assert.equal(result.queryChanged, false);
  assert.equal(result.affectedCount, 1);
  assert.equal(result.substitutedCount, 1);
  assert.deepEqual(result.selectedIds, [formatId, linkId]);
  assert.deepEqual(result.unrelatedSelectedIds, [linkId]);

  const formatItem = result.items.find((item) => item.previousId === formatId);
  assert.ok(formatItem);
  assert.equal(formatItem.status, "substituted");
  assert.equal(formatItem.affected, true);
  assert.equal(formatItem.sameSiteCount, true);
  assert.deepEqual(formatItem.substitutedEvidence, ["description", "score"]);
  assert.deepEqual(formatItem.previousSites, ["site-a"]);
  assert.deepEqual(formatItem.currentSites, ["site-b"]);
  assert.deepEqual(formatItem.attributable.descriptionSites, []);
  assert.deepEqual(formatItem.attributable.scoreSites, []);
  assert.deepEqual(formatItem.attributable.unretainedPreviousSites, ["site-a"]);
  assert.ok(formatItem.notice);
  assert.match(formatItem.notice, /Same 1 site/);
  assert.match(formatItem.notice, /description and score/);

  const notices = selectionSourceSubstitutionNotices(result);
  assert.equal(notices.size, 1);
  assert.equal(notices.has(formatId), true);
  assert.equal(notices.has(linkId), false);

  const view = selectionSourceSubstitutionView({
    previous,
    current,
    selectedIds: [formatId, linkId],
  });
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes(view.body);
  assert.match(html, /format-check/);
  assert.match(html, /1 unrelated choice unchanged/);
  assert.doesNotMatch(html, /link-check/);
});

test("reports when an unchanged site now omits its score", () => {
  const previous = makeSnapshot({
    listings: [
      listing({
        source: "site-a",
        name: "format-check",
        description: "Checks formatting.",
        scores: [{ label: "stars", value: 0 }],
      }),
      listing({
        source: "site-b",
        name: "format-check",
        scores: [],
      }),
    ],
  });

  const current = makeSnapshot({
    listings: [
      listing({
        source: "site-a",
        name: "format-check",
        description: "Checks formatting.",
        scores: [],
      }),
      listing({
        source: "site-b",
        name: "format-check",
        scores: [],
      }),
    ],
  });

  const formatId = idForOrigin(
    previous,
    "github.com/example-org/sample-skills",
    "skills/format-check",
  );
  assert.ok(formatId);

  const result = analyzeSelectionSourceSubstitution({
    previous,
    current,
    selectedIds: [formatId],
  });

  assert.equal(result.affectedCount, 1);
  const item = result.items[0];
  assert.ok(item);
  assert.equal(item.status, "evidence-omitted");
  assert.equal(item.sameSiteCount, true);
  assert.deepEqual(item.attributable.descriptionSites, ["site-a"]);
  assert.deepEqual(item.attributable.scoreSites, []);
  assert.deepEqual(item.attributable.omittedScoreSites, ["site-a"]);
  assert.equal(item.scoreEvidence.evidenceLost, true);
  assert.ok(
    item.scoreEvidence.changes.some(
      (change) =>
        change.source === "site-a" && change.kind === "dropped-by-source",
    ),
  );
  assert.ok(item.notice);
  assert.match(item.notice, /site-a now omits its score/);
});

test("records skipped source details when a previous site is replaced after skip", () => {
  const previous = makeSnapshot({
    listings: [
      listing({
        source: "site-a",
        name: "format-check",
        description: "Original description.",
        scores: [{ label: "stars", value: 15 }],
      }),
    ],
  });

  const current = makeSnapshot({
    listings: [
      listing({
        source: "site-b",
        name: "format-check",
        description: "Mirror description.",
        scores: [{ label: "stars", value: 15 }],
      }),
    ],
    skipped: [
      { source: "site-a", reason: "timeout", message: "request timed out" },
    ],
  });

  const formatId = idForOrigin(
    previous,
    "github.com/example-org/sample-skills",
    "skills/format-check",
  );
  assert.ok(formatId);

  const result = analyzeSelectionSourceSubstitution({
    previous,
    current,
    selectedIds: [formatId],
  });

  const item = result.items[0];
  assert.ok(item);
  assert.equal(item.status, "substituted");
  assert.deepEqual(item.skippedCurrentSources, [
    { source: "site-a", reason: "timeout" },
  ]);
  assert.deepEqual(item.scoreEvidence.skippedPreviousSites, [
    { source: "site-a", reason: "timeout" },
  ]);
  assert.equal(item.coverage?.foundElsewhere, true);
  assert.ok(item.notice);
  assert.match(item.notice, /Skipped: site-a: Timed out/);
});

test("recognizes a restored listing after a previous skip without false substitution", () => {
  const previous = makeSnapshot({
    listings: [
      listing({
        source: "site-b",
        name: "format-check",
        description: "Fallback description.",
        scores: [{ label: "stars", value: 5 }],
      }),
    ],
    skipped: [
      { source: "site-a", reason: "offline", message: "network offline" },
    ],
  });

  const current = makeSnapshot({
    listings: [
      listing({
        source: "site-a",
        name: "format-check",
        description: "Original description.",
        scores: [{ label: "stars", value: 20 }],
      }),
      listing({
        source: "site-b",
        name: "format-check",
        description: "Fallback description.",
        scores: [{ label: "stars", value: 5 }],
      }),
    ],
  });

  const formatId = idForOrigin(
    previous,
    "github.com/example-org/sample-skills",
    "skills/format-check",
  );
  assert.ok(formatId);

  const result = analyzeSelectionSourceSubstitution({
    previous,
    current,
    selectedIds: [formatId],
  });

  const item = result.items[0];
  assert.ok(item);
  assert.equal(item.status, "unchanged");
  assert.equal(item.affected, false);
  assert.equal(item.restoredAfterSkip, true);
  assert.deepEqual(item.scoreEvidence.restoredAfterSkipSites, ["site-a"]);
  assert.deepEqual(item.attributable.descriptionSites, ["site-b"]);
  assert.deepEqual(item.attributable.scoreSites, ["site-b"]);
  assert.ok(
    item.scoreEvidence.changes.some(
      (change) =>
        change.source === "site-a" && change.kind === "added-after-skip",
    ),
  );
  assert.equal(item.notice, null);
});

test("does not match a namesake at a different path", () => {
  const previous = makeSnapshot({
    listings: [
      listing({
        source: "site-a",
        name: "format-check",
        repo: "github.com/example-org/sample-skills",
        path: "skills/original",
        description: "Original skill.",
        scores: [{ label: "stars", value: 10 }],
      }),
    ],
  });

  const current = makeSnapshot({
    listings: [
      listing({
        source: "site-b",
        name: "format-check",
        repo: "github.com/example-org/sample-skills",
        path: "skills/namesake",
        description: "Different skill with same name.",
        scores: [{ label: "stars", value: 10 }],
      }),
    ],
  });

  const originalId = idForOrigin(
    previous,
    "github.com/example-org/sample-skills",
    "skills/original",
  );
  assert.ok(originalId);

  const result = analyzeSelectionSourceSubstitution({
    previous,
    current,
    selectedIds: [originalId],
  });

  const item = result.items[0];
  assert.ok(item);
  assert.equal(item.status, "missing");
  assert.equal(item.currentId, null);
  assert.equal(item.affected, false);
  assert.deepEqual(item.attributable.descriptionSites, []);
  assert.deepEqual(item.attributable.scoreSites, []);
  assert.equal(item.notice, null);
});

test("keeps description substitution flagged when score site stays the same", () => {
  const previous = makeSnapshot({
    listings: [
      listing({
        source: "site-a",
        name: "format-check",
        description: "Old description.",
        scores: [],
      }),
      listing({
        source: "site-b",
        name: "format-check",
        scores: [{ label: "stars", value: 8 }],
      }),
    ],
  });

  const current = makeSnapshot({
    listings: [
      listing({
        source: "site-c",
        name: "format-check",
        description: "New description.",
        scores: [],
      }),
      listing({
        source: "site-b",
        name: "format-check",
        scores: [{ label: "stars", value: 8 }],
      }),
    ],
  });

  const formatId = idForOrigin(
    previous,
    "github.com/example-org/sample-skills",
    "skills/format-check",
  );
  assert.ok(formatId);

  const result = analyzeSelectionSourceSubstitution({
    previous,
    current,
    selectedIds: [formatId],
  });

  const item = result.items[0];
  assert.ok(item);
  assert.equal(item.status, "substituted");
  assert.deepEqual(item.substitutedEvidence, ["description"]);
  assert.deepEqual(item.attributable.descriptionSites, []);
  assert.deepEqual(item.attributable.scoreSites, ["site-b"]);
});

test("escapes untrusted text and handles query changes and unresolved origins", () => {
  const previous = makeSnapshot({
    text: "format",
    listings: [
      listing({
        source: "site-a",
        name: "<script>alert(1)</script>",
        path: "skills/xss",
        description: "Desc",
        scores: [{ label: "stars", value: 1 }],
      }),
      listing({
        source: "site-a",
        name: "no-origin",
        repo: null,
        path: null,
        description: "No origin.",
      }),
    ],
  });

  const current = makeSnapshot({
    text: "format",
    listings: [
      listing({
        source: "site-b",
        name: "<script>alert(1)</script>",
        path: "skills/xss",
        description: "Desc 2",
        scores: [{ label: "stars", value: 1 }],
      }),
    ],
  });

  const xssId = idForOrigin(
    previous,
    "github.com/example-org/sample-skills",
    "skills/xss",
  );
  const noOriginId = previous.rows.find((row) => row.name === "no-origin")?.id;
  assert.ok(xssId);
  assert.ok(noOriginId);

  const section = selectionSourceSubstitutionSection({
    previous,
    current,
    selectedIds: [xssId, noOriginId],
  });
  const html = renderNodes([section]);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);

  const result = analyzeSelectionSourceSubstitution({
    previous,
    current,
    selectedIds: [xssId, noOriginId],
  });
  const noOriginItem = result.items.find(
    (item) => item.previousId === noOriginId,
  );
  assert.equal(noOriginItem?.status, "unresolved-origin");

  const differentQueryCurrent = makeSnapshot({
    text: "other query",
    listings: [],
  });
  const queryChangedResult = analyzeSelectionSourceSubstitution({
    previous,
    current: differentQueryCurrent,
    selectedIds: [xssId],
  });
  assert.equal(queryChangedResult.queryChanged, true);
  assert.equal(queryChangedResult.items[0]?.status, "query-changed");
});
