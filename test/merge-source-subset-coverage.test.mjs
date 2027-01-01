import assert from "node:assert/strict";
import test from "node:test";
import {
  FIRST_RELEASE_SOURCES,
  analyzeSourceSubsetCoverage,
} from "../packages/core/src/merge-source-subset-coverage.ts";

const listing = (source, name, overrides = {}) => ({
  source,
  name,
  listingUrl: `https://${source}.example.test/skills/${name}`,
  ...overrides,
});

function findSubset(report, sources) {
  const key = [...sources].sort().join("|");
  const entry = report.subsets.find((item) => item.sources.join("|") === key);
  assert.ok(entry, `Missing subset for [${sources.join(", ")}]`);
  return entry;
}

await test("merge-source-subset-coverage", async (t) => {
  await t.test(
    "three copies of one skill collapse to one result and separate raw counts from verified coverage",
    () => {
      const repo = "github.com/example-org/toolkit";
      const path = "skills/audit";
      const contentHash = "sha256:audit-v1";
      const batch = [
        listing("skillsmp", "audit", { repo, path, contentHash }),
        listing("skills.sh", "audit", { repo, path, contentHash }),
        listing("skills-directory", "audit", { contentHash }),
      ];

      const report = analyzeSourceSubsetCoverage(batch);

      assert.equal(report.subsets.length, 16);
      assert.deepEqual(
        [...report.sources].sort(),
        [...FIRST_RELEASE_SOURCES].sort(),
      );
      assert.equal(report.excludedRowCount, 0);
      assert.deepEqual(report.excludedSources, []);

      assert.equal(report.baseline.rawRowCount, 3);
      assert.equal(report.baseline.distinctResultCount, 1);
      assert.equal(report.baseline.resolvedOriginCount, 1);
      assert.equal(report.baseline.ambiguousResultCount, 0);
      assert.equal(report.baseline.unknownOriginResultCount, 0);
      assert.deepEqual(report.baseline.resolvedOrigins, [{ repo, path }]);
      assert.deepEqual(report.baseline.emptySources, ["agentskill.sh"]);

      // Dropping skills.sh keeps verified coverage even though raw row count drops.
      const withoutSkillsSh = findSubset(report, [
        "skillsmp",
        "skills-directory",
        "agentskill.sh",
      ]);
      assert.equal(withoutSkillsSh.rawRowCount, 2);
      assert.equal(withoutSkillsSh.rawRowDelta, -1);
      assert.equal(withoutSkillsSh.distinctResultCount, 1);
      assert.equal(withoutSkillsSh.distinctResultDelta, 0);
      assert.equal(withoutSkillsSh.resolvedOriginCount, 1);
      assert.equal(withoutSkillsSh.unknownOriginResultCount, 0);
      assert.equal(withoutSkillsSh.ambiguousResultCount, 0);
      assert.deepEqual(withoutSkillsSh.retainedOrigins, [{ repo, path }]);
      assert.deepEqual(withoutSkillsSh.lostOrigins, []);
      assert.deepEqual(withoutSkillsSh.emptySourcesInSubset, ["agentskill.sh"]);
      assert.equal(withoutSkillsSh.reclassifiedHiddenRowCount, 0);

      // Only the repo-less copy keeps 1 distinct result, but loses verified origin.
      const hiddenOnly = findSubset(report, ["skills-directory"]);
      assert.equal(hiddenOnly.rawRowCount, 1);
      assert.equal(hiddenOnly.distinctResultCount, 1);
      assert.equal(hiddenOnly.resolvedOriginCount, 0);
      assert.equal(hiddenOnly.unknownOriginResultCount, 1);
      assert.equal(hiddenOnly.ambiguousResultCount, 0);
      assert.deepEqual(hiddenOnly.retainedOrigins, []);
      assert.deepEqual(hiddenOnly.lostOrigins, [{ repo, path }]);
      assert.deepEqual(hiddenOnly.vanishedOrigins, []);
      assert.deepEqual(hiddenOnly.newlyAmbiguousOrigins, []);
      assert.deepEqual(hiddenOnly.newlyUnknownOrigins, [
        {
          repo,
          path,
          reason: "no-original-repository",
          survivingSources: ["skills-directory"],
        },
      ]);
      assert.equal(hiddenOnly.reclassifiedHiddenRowCount, 1);

      // A site with no rows yields zero coverage and reports itself empty.
      const emptySiteOnly = findSubset(report, ["agentskill.sh"]);
      assert.equal(emptySiteOnly.rawRowCount, 0);
      assert.equal(emptySiteOnly.distinctResultCount, 0);
      assert.equal(emptySiteOnly.resolvedOriginCount, 0);
      assert.deepEqual(emptySiteOnly.vanishedOrigins, [{ repo, path }]);
      assert.deepEqual(emptySiteOnly.emptySourcesInSubset, ["agentskill.sh"]);
    },
  );

  await t.test("same-name unrelated folders never merge across sources", () => {
    const batch = [
      listing("skillsmp", "deploy", {
        repo: "github.com/org-a/tools",
        path: "skills/deploy",
      }),
      listing("skills.sh", "deploy", {
        repo: "github.com/org-b/tools",
        path: "skills/deploy",
      }),
    ];

    const report = analyzeSourceSubsetCoverage(batch);

    assert.equal(report.baseline.rawRowCount, 2);
    assert.equal(report.baseline.distinctResultCount, 2);
    assert.equal(report.baseline.resolvedOriginCount, 2);

    const skillsmpOnly = findSubset(report, ["skillsmp"]);
    assert.equal(skillsmpOnly.rawRowCount, 1);
    assert.equal(skillsmpOnly.distinctResultCount, 1);
    assert.equal(skillsmpOnly.resolvedOriginCount, 1);
    assert.deepEqual(skillsmpOnly.retainedOrigins, [
      { repo: "github.com/org-a/tools", path: "skills/deploy" },
    ]);
    assert.deepEqual(skillsmpOnly.lostOrigins, [
      { repo: "github.com/org-b/tools", path: "skills/deploy" },
    ]);
    assert.deepEqual(skillsmpOnly.vanishedOrigins, [
      { repo: "github.com/org-b/tools", path: "skills/deploy" },
    ]);
  });

  await t.test(
    "removing a competing repo changes how an ambiguous content-hash listing resolves",
    () => {
      const contentHash = "sha256:shared-content";
      const batch = [
        listing("skillsmp", "helper", {
          repo: "github.com/org-a/repo",
          path: "skills/helper",
          contentHash,
        }),
        listing("skills.sh", "helper", {
          repo: "github.com/org-b/repo",
          path: "skills/helper",
          contentHash,
        }),
        listing("skills-directory", "helper", {
          contentHash,
        }),
      ];

      const report = analyzeSourceSubsetCoverage(batch);

      // In full batch, the hidden listing cannot pick between org-a and org-b,
      // so it stays separate with an unknown origin.
      assert.equal(report.baseline.rawRowCount, 3);
      assert.equal(report.baseline.distinctResultCount, 3);
      assert.equal(report.baseline.resolvedOriginCount, 2);
      assert.equal(report.baseline.unknownOriginResultCount, 1);

      // Removing skills.sh leaves only org-a with that hash, so mergeListings
      // merges the hidden listing into org-a and reduces distinct results to 1.
      const withoutOrgB = findSubset(report, ["skillsmp", "skills-directory"]);
      assert.equal(withoutOrgB.rawRowCount, 2);
      assert.equal(withoutOrgB.distinctResultCount, 1);
      assert.equal(withoutOrgB.distinctResultDelta, -2);
      assert.equal(withoutOrgB.resolvedOriginCount, 1);
      assert.equal(withoutOrgB.unknownOriginResultCount, 0);
      assert.equal(withoutOrgB.reclassifiedHiddenRowCount, 1);
      assert.deepEqual(withoutOrgB.retainedOrigins, [
        { repo: "github.com/org-a/repo", path: "skills/helper" },
      ]);
      assert.deepEqual(withoutOrgB.vanishedOrigins, [
        { repo: "github.com/org-b/repo", path: "skills/helper" },
      ]);
    },
  );

  await t.test(
    "removing explicit folder evidence reports newly ambiguous branch-path origins separately",
    () => {
      const repo = "github.com/example-org/monorepo";
      const path = "skills/lint";
      const batch = [
        listing("skillsmp", "lint", { repo, path }),
        listing("skills.sh", "lint", { repo, refAndPath: "main/skills/lint" }),
      ];

      const report = analyzeSourceSubsetCoverage(batch);

      assert.equal(report.baseline.distinctResultCount, 1);
      assert.equal(report.baseline.resolvedOriginCount, 1);
      assert.equal(report.baseline.ambiguousResultCount, 0);

      const refOnly = findSubset(report, ["skills.sh"]);
      assert.equal(refOnly.rawRowCount, 1);
      assert.equal(refOnly.distinctResultCount, 1);
      assert.equal(refOnly.resolvedOriginCount, 0);
      assert.equal(refOnly.ambiguousResultCount, 1);
      assert.equal(refOnly.unknownOriginResultCount, 0);
      assert.deepEqual(refOnly.retainedOrigins, []);
      assert.deepEqual(refOnly.lostOrigins, [{ repo, path }]);
      assert.deepEqual(refOnly.vanishedOrigins, []);
      assert.deepEqual(refOnly.newlyUnknownOrigins, []);
      assert.deepEqual(refOnly.newlyAmbiguousOrigins, [
        {
          repo,
          path,
          reason: "unresolved-branch-path",
          survivingSources: ["skills.sh"],
        },
      ]);
      assert.equal(refOnly.reclassifiedHiddenRowCount, 1);
    },
  );

  await t.test("output is identical across input order permutations", () => {
    const batch = [
      listing("skillsmp", "alpha", {
        repo: "github.com/org-a/repo",
        path: "skills/alpha",
        contentHash: "sha256:alpha",
      }),
      listing("skills.sh", "alpha", {
        repo: "github.com/org-a/repo",
        refAndPath: "main/skills/alpha",
      }),
      listing("skills-directory", "alpha", {
        contentHash: "sha256:alpha",
      }),
      listing("agentskill.sh", "beta", {
        repo: "github.com/org-b/repo",
        path: "skills/beta",
      }),
      listing("skillsmp", "mystery", {}),
    ];

    const forward = analyzeSourceSubsetCoverage(batch);
    const reversed = analyzeSourceSubsetCoverage([...batch].reverse());
    const rotated = analyzeSourceSubsetCoverage([
      batch[2],
      batch[4],
      batch[0],
      batch[3],
      batch[1],
    ]);

    assert.deepEqual(reversed, forward);
    assert.deepEqual(rotated, forward);
  });

  await t.test(
    "unknown origins stay distinct from verified coverage and non-first-release sources are excluded explicitly",
    () => {
      const batch = [
        listing("skillsmp", "mystery", {}),
        listing("lobehub", "extra", {
          repo: "github.com/org-c/repo",
          path: "skills/extra",
        }),
      ];

      const report = analyzeSourceSubsetCoverage(batch);

      assert.deepEqual(report.excludedSources, ["lobehub"]);
      assert.equal(report.excludedRowCount, 1);
      assert.equal(report.baseline.rawRowCount, 1);
      assert.equal(report.baseline.distinctResultCount, 1);
      assert.equal(report.baseline.resolvedOriginCount, 0);
      assert.equal(report.baseline.unknownOriginResultCount, 1);
      assert.deepEqual(report.baseline.resolvedOrigins, []);

      for (const subset of report.subsets) {
        assert.equal(subset.resolvedOriginCount, 0);
        assert.equal(
          subset.distinctResultCount,
          subset.resolvedOriginCount +
            subset.ambiguousResultCount +
            subset.unknownOriginResultCount,
        );
        assert.equal(
          subset.vanishedOrigins.length +
            subset.newlyAmbiguousOrigins.length +
            subset.newlyUnknownOrigins.length,
          subset.lostOrigins.length,
        );
      }
    },
  );
});
