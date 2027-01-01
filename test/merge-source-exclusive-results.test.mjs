import assert from "node:assert/strict";
import test from "node:test";
import { analyzeSourceExclusiveResults } from "../packages/core/src/merge-source-exclusive-results.ts";

const listing = (source, name, overrides = {}) => ({
  source,
  name,
  listingUrl: `https://${source}.example.test/skills/${name}`,
  ...overrides,
});

await test("merge-source-exclusive-results", async (t) => {
  await t.test(
    "three-site duplicate stays represented with preserved origin when one site is skipped",
    () => {
      const repo = "github.com/example-org/toolkit";
      const path = "skills/release-audit";
      const baseline = [
        listing("alpha", "release-audit", { repo, path }),
        listing("beta", "release-audit", { repo, path }),
        listing("gamma", "release-audit", { repo, path }),
      ];
      const current = [
        listing("alpha", "release-audit", { repo, path }),
        listing("beta", "release-audit", { repo, path }),
      ];

      const report = analyzeSourceExclusiveResults(baseline, current);

      assert.deepEqual(report.baselineSources, ["alpha", "beta", "gamma"]);
      assert.deepEqual(report.currentSources, ["alpha", "beta"]);
      assert.deepEqual(report.skippedSources, ["gamma"]);
      assert.deepEqual(report.addedSources, []);
      assert.equal(report.disappeared.length, 0);
      assert.equal(report.originLost.length, 0);
      assert.equal(report.unmatchedCurrent.length, 0);
      assert.equal(report.stillRepresented.length, 1);

      const [entry] = report.stillRepresented;
      assert.equal(entry.name, "release-audit");
      assert.equal(entry.matchKind, "origin-repo-path");
      assert.equal(entry.originStatus, "preserved");
      assert.equal(entry.coverageKind, "skipped-source-only");
      assert.equal(entry.upstreamRemovalEvidence, false);
      assert.deepEqual(entry.baselineFoundOn, ["alpha", "beta", "gamma"]);
      assert.deepEqual(entry.currentFoundOn, ["alpha", "beta"]);
      assert.deepEqual(entry.lostSites, ["gamma"]);
      assert.deepEqual(entry.remainingSites, ["alpha", "beta"]);
      assert.deepEqual(entry.gainedSites, []);
      assert.deepEqual(entry.baselineOrigin, {
        status: "resolved",
        repo,
        path,
        foundOn: ["alpha", "beta", "gamma"],
      });
      assert.deepEqual(entry.currentOrigin, {
        status: "resolved",
        repo,
        path,
        foundOn: ["alpha", "beta"],
      });

      assert.deepEqual(report.summary, {
        baselineResultCount: 1,
        currentResultCount: 1,
        disappearedCount: 0,
        stillRepresentedCount: 1,
        originLostCount: 0,
        unchangedCount: 0,
        coverageAffectedCount: 1,
        unmatchedCurrentCount: 0,
        upstreamRemovalProven: false,
      });
    },
  );

  await t.test(
    "results unique to a skipped site disappear as coverage change, not upstream removal",
    () => {
      const baseline = [
        listing("alpha", "only-alpha", {
          repo: "github.com/example-org/alpha-only",
          path: "skills/only-alpha",
        }),
        listing("alpha", "shared", {
          repo: "github.com/example-org/shared",
          path: "skills/shared",
        }),
        listing("beta", "shared", {
          repo: "github.com/example-org/shared",
          path: "skills/shared",
        }),
      ];
      const current = [
        listing("beta", "shared", {
          repo: "github.com/example-org/shared",
          path: "skills/shared",
        }),
      ];

      const report = analyzeSourceExclusiveResults(baseline, current);

      assert.deepEqual(report.skippedSources, ["alpha"]);
      assert.equal(report.disappeared.length, 1);
      assert.equal(report.stillRepresented.length, 1);
      assert.equal(report.originLost.length, 0);

      const [gone] = report.disappeared;
      assert.equal(gone.name, "only-alpha");
      assert.equal(gone.matchKind, "unmatched");
      assert.equal(gone.originStatus, "disappeared");
      assert.equal(gone.coverageKind, "skipped-source-only");
      assert.equal(gone.upstreamRemovalEvidence, false);
      assert.deepEqual(gone.baselineFoundOn, ["alpha"]);
      assert.deepEqual(gone.lostSites, ["alpha"]);
      assert.deepEqual(gone.currentFoundOn, []);
      assert.equal(gone.currentId, null);
      assert.equal(gone.currentOrigin, null);

      assert.equal(report.summary.disappearedCount, 1);
      assert.equal(report.summary.stillRepresentedCount, 1);
      assert.equal(report.summary.coverageAffectedCount, 2);
      assert.equal(report.summary.upstreamRemovalProven, false);
    },
  );

  await t.test(
    "hidden origin losing its only witness stays represented and is flagged in originLost",
    () => {
      const repo = "github.com/example-org/tools";
      const path = "skills/audit";
      const contentHash = "a".repeat(64);
      const baseline = [
        listing("alpha", "audit", { repo, path, contentHash }),
        listing("beta", "audit", { contentHash }),
      ];
      const current = [listing("beta", "audit", { contentHash })];

      const report = analyzeSourceExclusiveResults(baseline, current);

      assert.deepEqual(report.skippedSources, ["alpha"]);
      assert.equal(report.disappeared.length, 0);
      assert.equal(report.stillRepresented.length, 1);
      assert.equal(report.originLost.length, 1);

      const [lost] = report.originLost;
      assert.equal(lost, report.stillRepresented[0]);
      assert.equal(lost.matchKind, "content-hash");
      assert.equal(lost.originStatus, "lost");
      assert.equal(lost.coverageKind, "skipped-source-only");
      assert.equal(lost.upstreamRemovalEvidence, false);
      assert.deepEqual(lost.baselineFoundOn, ["alpha", "beta"]);
      assert.deepEqual(lost.currentFoundOn, ["beta"]);
      assert.deepEqual(lost.lostSites, ["alpha"]);
      assert.deepEqual(lost.remainingSites, ["beta"]);
      assert.deepEqual(lost.baselineOrigin, {
        status: "resolved",
        repo,
        path,
        foundOn: ["alpha", "beta"],
      });
      assert.deepEqual(lost.currentOrigin, {
        status: "unresolved",
        reason: "no-original-repository",
        foundOn: ["beta"],
      });
      assert.equal(report.summary.originLostCount, 1);
      assert.equal(report.summary.upstreamRemovalProven, false);
    },
  );

  await t.test(
    "equal names with different folders never match across snapshots",
    () => {
      const repo = "github.com/example-org/suite";
      const baseline = [
        listing("alpha", "lint", { repo, path: "skills/lint-a" }),
        listing("beta", "lint", { repo, path: "skills/lint-b" }),
      ];
      const current = [
        listing("beta", "lint", { repo, path: "skills/lint-b" }),
      ];

      const report = analyzeSourceExclusiveResults(baseline, current);

      assert.equal(report.disappeared.length, 1);
      assert.equal(report.stillRepresented.length, 1);
      assert.equal(report.originLost.length, 0);

      assert.deepEqual(report.disappeared[0].baselineOrigin, {
        status: "resolved",
        repo,
        path: "skills/lint-a",
        foundOn: ["alpha"],
      });
      assert.equal(report.disappeared[0].coverageKind, "skipped-source-only");

      assert.deepEqual(report.stillRepresented[0].baselineOrigin, {
        status: "resolved",
        repo,
        path: "skills/lint-b",
        foundOn: ["beta"],
      });
      assert.equal(report.stillRepresented[0].coverageKind, "unchanged");
      assert.equal(report.summary.unchangedCount, 1);
    },
  );

  await t.test(
    "distinguishes missing result from a present source versus a skipped source",
    () => {
      const baseline = [
        listing("alpha", "kept", {
          repo: "github.com/example-org/r",
          path: "skills/kept",
        }),
        listing("alpha", "dropped", {
          repo: "github.com/example-org/r",
          path: "skills/dropped",
        }),
      ];
      const current = [
        listing("alpha", "kept", {
          repo: "github.com/example-org/r",
          path: "skills/kept",
        }),
      ];

      const report = analyzeSourceExclusiveResults(baseline, current, {
        skippedSources: [],
      });

      assert.deepEqual(report.skippedSources, []);
      assert.equal(report.disappeared.length, 1);
      assert.equal(
        report.disappeared[0].coverageKind,
        "missing-from-present-source",
      );
      assert.equal(report.disappeared[0].upstreamRemovalEvidence, false);
      assert.equal(report.summary.coverageAffectedCount, 1);
      assert.equal(report.summary.upstreamRemovalProven, false);
    },
  );

  await t.test(
    "ambiguous shared content hash is not used to force a false match",
    () => {
      const sharedHash = "c".repeat(64);
      const baseline = [
        listing("alpha", "copy-one", {
          repo: "github.com/org-one/repo",
          path: "skills/one",
          contentHash: sharedHash,
        }),
        listing("beta", "copy-two", {
          repo: "github.com/org-two/repo",
          path: "skills/two",
          contentHash: sharedHash,
        }),
      ];
      const current = [
        listing("gamma", "unknown-copy", { contentHash: sharedHash }),
      ];

      const report = analyzeSourceExclusiveResults(baseline, current);

      assert.equal(report.disappeared.length, 2);
      assert.equal(report.stillRepresented.length, 0);
      assert.equal(report.originLost.length, 0);
      assert.equal(report.unmatchedCurrent.length, 1);
      assert.deepEqual(report.addedSources, ["gamma"]);
    },
  );

  await t.test(
    "ordering is stable across input permutations and inputs are not mutated",
    () => {
      const baseline = [
        listing("zeta", "same", {
          repo: "github.com/example-org/r",
          path: "skills/z",
        }),
        listing("alpha", "same", {
          repo: "github.com/example-org/r",
          path: "skills/a",
        }),
        listing("beta", "same", {
          repo: "github.com/example-org/r",
          path: "skills/a",
        }),
      ];
      const current = [
        listing("beta", "same", {
          repo: "github.com/example-org/r",
          path: "skills/a",
        }),
        listing("gamma", "new-skill", {
          repo: "github.com/example-org/r",
          path: "skills/new",
        }),
      ];

      const baselineSnapshot = structuredClone(baseline);
      const currentSnapshot = structuredClone(current);

      const forward = analyzeSourceExclusiveResults(baseline, current);
      const reversed = analyzeSourceExclusiveResults(
        [...baseline].reverse(),
        [...current].reverse(),
      );

      assert.deepEqual(reversed, forward);
      assert.deepEqual(baseline, baselineSnapshot);
      assert.deepEqual(current, currentSnapshot);
    },
  );

  await t.test("handles empty snapshots cleanly", () => {
    const report = analyzeSourceExclusiveResults([], []);
    assert.deepEqual(report, {
      baselineSources: [],
      currentSources: [],
      skippedSources: [],
      addedSources: [],
      disappeared: [],
      stillRepresented: [],
      originLost: [],
      unmatchedCurrent: [],
      summary: {
        baselineResultCount: 0,
        currentResultCount: 0,
        disappearedCount: 0,
        stillRepresentedCount: 0,
        originLostCount: 0,
        unchangedCount: 0,
        coverageAffectedCount: 0,
        unmatchedCurrentCount: 0,
        upstreamRemovalProven: false,
      },
    });
  });
});
