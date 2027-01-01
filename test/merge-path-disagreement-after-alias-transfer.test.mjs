import assert from "node:assert/strict";
import test from "node:test";
import { collectAlternateNameProvenance } from "../packages/core/src/merge-alternate-name-provenance.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { compareSourcePathsAcrossSnapshots } from "../packages/core/src/merge-source-path-disagreement.ts";

const repo = "github.com/example/skills";
const otherRepo = "github.com/other/skills";
const current = "skills/audit";
const legacy = "skills/legacy";

function listing(source, path, name = "audit", page = "main") {
  return {
    source,
    repo,
    path,
    name,
    listingUrl: `https://${source}.example/${page}`,
  };
}

const alpha = listing("alpha", current);
const beta = listing("beta", legacy);
const betaAlias = listing("beta", legacy, "review", "second");
const gamma = listing("gamma", current);
const unrelated = { ...listing("zeta", current), repo: otherRepo };

// Only the names move. Both pages keep their URLs and folders.
const betaSecond = { ...betaAlias, name: gamma.name };
const gammaAlias = { ...gamma, name: betaAlias.name };
const correctedSecond = { ...betaSecond, path: current };
const correctedMain = { ...beta, path: current };

function evidence(
  paths,
  disagreeingSources = [],
  sourcesWithMultipleFolders = [],
) {
  return {
    paths,
    sourcesWithoutPath: [],
    sourcesWithMultipleFolders,
    disagreeingSources,
    disagrees: disagreeingSources.length > 0,
  };
}

const split = evidence(
  [
    { path: current, sources: ["alpha"] },
    { path: legacy, sources: ["beta"] },
  ],
  ["alpha", "beta"],
);
const beforeTransfer = evidence([{ path: legacy, sources: ["beta"] }]);
const afterTransfer = evidence([{ path: current, sources: ["gamma"] }]);
const control = evidence([{ path: current, sources: ["zeta"] }]);

const stages = [
  {
    label: "two sites disagree",
    currentRows: [alpha],
    legacyRows: [beta, betaAlias],
    audit: split,
    review: beforeTransfer,
  },
  {
    label: "gamma corroborates alpha",
    currentRows: [alpha, gamma],
    legacyRows: [beta, betaAlias],
    audit: evidence(
      [
        { path: current, sources: ["alpha", "gamma"] },
        { path: legacy, sources: ["beta"] },
      ],
      ["alpha", "beta", "gamma"],
    ),
    review: beforeTransfer,
  },
  {
    label: "the review alias moves from beta to gamma",
    currentRows: [alpha, gammaAlias],
    legacyRows: [beta, betaSecond],
    audit: split,
    review: afterTransfer,
  },
  {
    label: "beta corrects only its former alias page",
    currentRows: [alpha, correctedSecond, gammaAlias],
    legacyRows: [beta],
    audit: evidence(
      [
        { path: current, sources: ["alpha", "beta"] },
        { path: legacy, sources: ["beta"] },
      ],
      ["alpha", "beta"],
      ["beta"],
    ),
    review: afterTransfer,
  },
  {
    label: "both beta pages now agree with alpha",
    currentRows: [alpha, correctedMain, correctedSecond, gammaAlias],
    legacyRows: [],
    audit: evidence([{ path: current, sources: ["alpha", "beta"] }]),
    review: afterTransfer,
  },
];

function inspect(previousRows, rows) {
  const previous = mergeListings(structuredClone(previousRows));
  const merged = mergeListings(structuredClone(rows));
  return {
    merged,
    names: collectAlternateNameProvenance(merged),
    paths: compareSourcePathsAcrossSnapshots(previous, merged),
  };
}

function sites(rows) {
  return [...new Set(rows.map((row) => row.source))].sort();
}

function assertFolder({ merged, names }, origin, rows) {
  const result = merged.find(
    (item) =>
      item.origin?.repo === origin.repo && item.origin.path === origin.path,
  );
  assert.ok(result, `missing ${origin.repo} at ${origin.path}`);
  assert.deepEqual(result.origin, origin);
  assert.deepEqual(result.listings, rows);
  assert.deepEqual(result.foundOn, sites(rows));
  assert.equal(result.name, "audit");
  const expectedNames = [];
  for (const name of ["audit", "review"]) {
    const contributors = rows.filter((row) => row.name === name);
    if (contributors.length === 0) continue;
    expectedNames.push({
      name,
      isCanonical: name === "audit",
      sources: sites(contributors),
      listingCount: contributors.length,
      listingUrls: contributors.map((row) => row.listingUrl).sort(),
    });
  }
  const report = names.find((entry) => entry.id === result.id);
  assert.deepEqual(report, {
    id: result.id,
    name: "audit",
    origin,
    foundOn: sites(rows),
    names: expectedNames,
  });
}

test("an alias transfer leaves the folder conflict until the last stale listing is corrected", async (t) => {
  let previousRows = [];
  let previous = { audit: evidence([]), review: evidence([]) };
  for (const stage of stages) {
    const rows = [...stage.currentRows, ...stage.legacyRows, unrelated];
    await t.test(stage.label, () => {
      const forward = inspect(previousRows, rows);
      const reversed = inspect(previousRows.toReversed(), rows.toReversed());
      assert.deepEqual(reversed, forward);

      const expectedCount = stage.legacyRows.length ? 3 : 2;
      assert.equal(forward.merged.length, expectedCount);
      assert.equal(forward.names.length, expectedCount);
      assertFolder(forward, { repo, path: current }, stage.currentRows);
      if (stage.legacyRows.length) {
        assertFolder(forward, { repo, path: legacy }, stage.legacyRows);
      }
      assertFolder(forward, { repo: otherRepo, path: current }, [unrelated]);

      assert.deepEqual(forward.paths.comparisons, [
        {
          repo,
          name: "audit",
          previous: previous.audit,
          refreshed: stage.audit,
          suppliedPreviouslyMissingFolder: [],
        },
        {
          repo,
          name: "review",
          previous: previous.review,
          refreshed: stage.review,
          suppliedPreviouslyMissingFolder: [],
        },
        {
          repo: otherRepo,
          name: "audit",
          previous: previousRows.length ? control : evidence([]),
          refreshed: control,
          suppliedPreviouslyMissingFolder: [],
        },
      ]);
    });
    previousRows = rows;
    previous = stage;
  }
});
