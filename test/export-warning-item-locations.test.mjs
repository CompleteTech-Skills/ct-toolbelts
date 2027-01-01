import assert from "node:assert/strict";
import test from "node:test";
import {
  cancelExportPortabilityReview,
  reviewExportPortability,
} from "../packages/picker/src/export-portability-preflight.ts";
import {
  locateExportWarningsInSelectedBelt,
  renderExportWarningItemLocations,
} from "../packages/picker/src/export-warning-item-locations.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const COMMIT = "a".repeat(40);
const FP = `sha256:${"b".repeat(64)}`;

function entry(items, id = "selected") {
  return {
    id,
    origin: "saved",
    name: "location-belt",
    version: "1.0.0",
    storedAt: "2026-12-30T10:00:00.000Z",
    belt: { format_version: 1, name: "location-belt", version: "1.0.0", items },
  };
}

const items = [
  {
    kind: "tool",
    server: "missing-a",
    tools: [
      { name: "one", fingerprint: FP },
      { name: "two", fingerprint: FP },
    ],
  },
  {
    kind: "skill",
    name: "same",
    repo: "github.com/example/repo",
    path: "skills/first",
    commit: COMMIT,
  },
  {
    kind: "tool",
    server: "portable",
    package: "npm:portable@1.0.0",
    tools: [{ name: "safe", fingerprint: FP }],
  },
  {
    kind: "skill",
    name: "same",
    repo: "github.com/example/repo",
    path: "skills/second",
    commit: COMMIT,
  },
  {
    kind: "tool",
    server: "missing-b",
    tools: [{ name: "three", fingerprint: FP }],
  },
];

function review(selectedEntry) {
  return reviewExportPortability({
    entry: selectedEntry,
    repositoryVisibility: { "github.com/example/repo": "private" },
  });
}

test("locates interleaved warnings in belt order with repeated repositories and tool positions", () => {
  const selected = entry(items);
  const result = locateExportWarningsInSelectedBelt(review(selected), selected);
  assert.equal(result.status, "matched");
  assert.deepEqual(
    result.locations.map((location) => location.itemPosition),
    [1, 2, 4, 5],
  );
  assert.deepEqual(
    result.locations.map((location) => location.affectedToolPositions),
    [[1, 2], [], [], [1]],
  );
  assert.deepEqual(
    result.locations
      .slice(1, 3)
      .map((location) => [
        location.warning.repo,
        location.skill.folder,
        location.skill.pin,
      ]),
    [
      ["github.com/example/repo", "skills/first", COMMIT],
      ["github.com/example/repo", "skills/second", COMMIT],
    ],
  );
  const page = renderPage(renderExportWarningItemLocations(result));
  assert.match(page, /Belt item 2/);
  assert.match(page, /skills\/first/);
  assert.match(page, /skills\/second/);
  assert.match(page, /visibility: private/);
  assert.match(page, /Affected tool positions: 1, 2/);
  assert.doesNotMatch(page, /portable@1\.0\.0/);
  assert.equal(result.exported, false);
});

test("keeps unknown visibility distinct from private visibility", () => {
  const selected = entry([
    {
      kind: "skill",
      name: "unresolved",
      repo: "github.com/example/unknown",
      path: "skills/x",
      commit: COMMIT,
    },
  ]);
  const result = locateExportWarningsInSelectedBelt(
    reviewExportPortability({ entry: selected }),
    selected,
  );
  assert.equal(result.status, "matched");
  assert.equal(
    result.locations[0].warning.code,
    "unknown_repository_visibility",
  );
  assert.equal(result.locations[0].skill.visibility, "unknown");
  assert.match(
    renderPage(renderExportWarningItemLocations(result)),
    /visibility: unknown/,
  );
});

test("matches missing origins when package or url contains only whitespace", () => {
  const selected = entry([
    {
      kind: "tool",
      server: "blank-package",
      package: "   ",
      tools: [{ name: "one", fingerprint: FP }],
    },
    {
      kind: "tool",
      server: "blank-url",
      url: "\t ",
      tools: [{ name: "two", fingerprint: FP }],
    },
    {
      kind: "tool",
      server: "portable-after-blanks",
      package: "npm:portable@1.0.0",
      tools: [{ name: "three", fingerprint: FP }],
    },
  ]);
  const result = locateExportWarningsInSelectedBelt(review(selected), selected);

  assert.equal(result.status, "matched");
  assert.deepEqual(
    result.locations.map((location) => [
      location.itemPosition,
      location.warning.server,
      location.warning.originKind,
    ]),
    [
      [1, "blank-package", "missing"],
      [2, "blank-url", "missing"],
    ],
  );
});

test("treats a blank package beside a real URL as one usable origin", () => {
  const selected = entry([
    {
      kind: "tool",
      server: "url-with-blank-package",
      package: "  ",
      url: "https://tools.example.test/mcp",
      tools: [{ name: "one", fingerprint: FP }],
    },
  ]);
  const result = locateExportWarningsInSelectedBelt(review(selected), selected);

  assert.equal(result.status, "matched");
  assert.deepEqual(result.locations, []);
});

test("changed belt order makes the review stale and returns no previous positions", () => {
  const original = entry(items);
  const priorReview = review(original);
  const changed = entry([...items].reverse());
  const result = locateExportWarningsInSelectedBelt(priorReview, changed);
  assert.equal(result.status, "stale");
  assert.deepEqual(result.locations, []);
  assert.doesNotMatch(
    renderPage(renderExportWarningItemLocations(result)),
    /Belt item [1-5]/,
  );
});

test("cancelled reviews return no locations", () => {
  const selected = entry(items);
  const cancelled = cancelExportPortabilityReview(review(selected));
  const result = locateExportWarningsInSelectedBelt(cancelled, selected);
  assert.equal(result.status, "cancelled");
  assert.deepEqual(result.locations, []);
});

test("does not show positions when the selected entry identity is replaced", () => {
  const original = entry(items);
  const result = locateExportWarningsInSelectedBelt(
    review(original),
    entry(items, "replacement"),
  );
  assert.equal(result.status, "stale");
  assert.deepEqual(result.locations, []);
});
