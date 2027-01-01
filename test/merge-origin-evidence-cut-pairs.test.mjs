import assert from "node:assert/strict";
import test from "node:test";
import {
  FIRST_RELEASE_SOURCES,
  classifyCutPairOriginOutcome,
  explainOriginEvidenceCutPairs,
} from "../packages/core/src/merge-origin-evidence-cut-pairs.ts";

test("reports a minimal two-site cut pair for redundant site evidence", () => {
  const listings = [
    {
      source: "skillsmp",
      name: "audit",
      listingUrl: "https://skillsmp.example/audit",
      repo: "github.com/acme/repo",
      path: "skills/audit",
      contentHash: "sha256:audit",
    },
    {
      source: "skills.sh",
      name: "audit",
      listingUrl: "https://skills.sh.example/audit",
      repo: "github.com/acme/repo",
      path: "skills/audit",
      contentHash: "sha256:audit",
    },
    {
      source: "skills-directory",
      name: "audit",
      listingUrl: "https://skills-directory.example/audit",
      contentHash: "sha256:audit",
    },
  ];

  const report = explainOriginEvidenceCutPairs(listings);
  assert.deepEqual(report.sources, [...FIRST_RELEASE_SOURCES]);
  assert.deepEqual(report.presentSources, [
    "skills-directory",
    "skills.sh",
    "skillsmp",
  ]);
  assert.deepEqual(report.excludedSources, []);
  assert.equal(report.excludedRowCount, 0);
  assert.equal(report.cutPairListings.length, 1);

  const affected = report.cutPairListings[0];
  assert.equal(affected.inputPosition, 2);
  assert.equal(affected.source, "skills-directory");
  assert.deepEqual(affected.baselineOrigin, {
    repo: "github.com/acme/repo",
    path: "skills/audit",
  });
  assert.deepEqual(affected.singleSiteLosses, []);
  assert.equal(affected.requiresTwoSiteCut, true);
  assert.deepEqual(affected.minimalCutPairs, [
    {
      outcome: "disappeared",
      removedSites: ["skills.sh", "skillsmp"],
      survivingSources: ["skills-directory"],
      reason: "no-original-repository",
    },
  ]);
  assert.deepEqual(affected.disappearedCutPairs, affected.minimalCutPairs);
  assert.deepEqual(affected.reassignedCutPairs, []);
});

test("detects minimal cut pair for a surviving pathless listing", () => {
  const listings = [
    {
      source: "skillsmp",
      name: "lint",
      listingUrl: "https://skillsmp.example/lint",
      repo: "github.com/acme/tools",
      path: "skills/lint",
    },
    {
      source: "skills.sh",
      name: "lint",
      listingUrl: "https://skills.sh.example/lint",
      repo: "github.com/acme/tools",
      path: "skills/lint",
    },
    {
      source: "skills-directory",
      name: "lint",
      listingUrl: "https://skills-directory.example/lint",
      repo: "github.com/acme/tools",
    },
  ];

  const report = explainOriginEvidenceCutPairs(listings);
  assert.equal(report.cutPairListings.length, 1);

  const pathless = report.cutPairListings[0];
  assert.equal(pathless.inputPosition, 2);
  assert.equal(pathless.source, "skills-directory");
  assert.deepEqual(pathless.singleSiteLosses, []);
  assert.equal(pathless.requiresTwoSiteCut, true);
  assert.deepEqual(pathless.disappearedCutPairs, [
    {
      outcome: "disappeared",
      removedSites: ["skills.sh", "skillsmp"],
      survivingSources: ["skills-directory"],
      reason: "no-explicit-folder",
    },
  ]);
  assert.deepEqual(pathless.reassignedCutPairs, []);
});

test("keeps an unrelated namesake isolated from cut-pair evidence", () => {
  const listings = [
    {
      source: "skillsmp",
      name: "audit",
      listingUrl: "https://skillsmp.example/audit",
      repo: "github.com/acme/repo",
      path: "skills/audit",
      contentHash: "sha256:audit",
    },
    {
      source: "skills.sh",
      name: "audit",
      listingUrl: "https://skills.sh.example/audit",
      repo: "github.com/acme/repo",
      path: "skills/audit",
      contentHash: "sha256:audit",
    },
    {
      source: "skills-directory",
      name: "audit",
      listingUrl: "https://skills-directory.example/audit",
      contentHash: "sha256:audit",
    },
    {
      source: "agentskill.sh",
      name: "audit",
      listingUrl: "https://agentskill.example/unrelated-audit",
      repo: "github.com/other/fork",
      path: "skills/audit",
      contentHash: "sha256:other",
    },
  ];

  const report = explainOriginEvidenceCutPairs(listings);
  const namesake = report.listings.find((entry) => entry.inputPosition === 3);
  assert.ok(namesake !== undefined);
  assert.deepEqual(namesake.baselineOrigin, {
    repo: "github.com/other/fork",
    path: "skills/audit",
  });
  assert.deepEqual(namesake.singleSiteLosses, []);
  assert.deepEqual(namesake.minimalCutPairs, []);
  assert.equal(namesake.requiresTwoSiteCut, false);

  const affected = report.cutPairListings;
  assert.equal(affected.length, 1);
  assert.equal(affected[0].inputPosition, 2);
  assert.deepEqual(affected[0].minimalCutPairs, [
    {
      outcome: "disappeared",
      removedSites: ["skills.sh", "skillsmp"],
      survivingSources: ["skills-directory"],
      reason: "no-original-repository",
    },
  ]);
});

test("omits pairs already explained by one site alone", () => {
  const listings = [
    {
      source: "skillsmp",
      name: "scan",
      listingUrl: "https://skillsmp.example/scan",
      repo: "github.com/acme/scan",
      path: "skills/scan",
    },
    {
      source: "skills.sh",
      name: "scan",
      listingUrl: "https://skills.sh.example/scan",
      repo: "github.com/acme/scan",
      contentHash: "sha256:scan",
    },
    {
      source: "skills-directory",
      name: "scan",
      listingUrl: "https://skills-directory.example/scan",
      contentHash: "sha256:scan",
    },
  ];

  const report = explainOriginEvidenceCutPairs(listings);
  assert.deepEqual(report.cutPairListings, []);

  const hidden = report.listings.find((entry) => entry.inputPosition === 2);
  assert.ok(hidden !== undefined);
  assert.equal(hidden.requiresTwoSiteCut, false);
  assert.deepEqual(hidden.minimalCutPairs, []);
  assert.deepEqual(hidden.singleSiteLosses, [
    {
      removedSite: "skills.sh",
      survivingSources: ["skills-directory"],
      outcome: "disappeared",
      reason: "no-original-repository",
    },
    {
      removedSite: "skillsmp",
      survivingSources: ["skills-directory", "skills.sh"],
      outcome: "disappeared",
      reason: "no-explicit-folder",
    },
  ]);
});

test("reports no cut pair when three explicit sites provide triple redundancy", () => {
  const listings = [
    {
      source: "skillsmp",
      name: "check",
      listingUrl: "https://skillsmp.example/check",
      repo: "github.com/acme/check",
      path: "skills/check",
      contentHash: "sha256:check",
    },
    {
      source: "skills.sh",
      name: "check",
      listingUrl: "https://skills.sh.example/check",
      repo: "github.com/acme/check",
      path: "skills/check",
      contentHash: "sha256:check",
    },
    {
      source: "agentskill.sh",
      name: "check",
      listingUrl: "https://agentskill.example/check",
      repo: "github.com/acme/check",
      path: "skills/check",
      contentHash: "sha256:check",
    },
    {
      source: "skills-directory",
      name: "check",
      listingUrl: "https://skills-directory.example/check",
      contentHash: "sha256:check",
    },
  ];

  const report = explainOriginEvidenceCutPairs(listings);
  assert.deepEqual(report.cutPairListings, []);
  const hidden = report.listings.find((entry) => entry.inputPosition === 3);
  assert.ok(hidden !== undefined);
  assert.deepEqual(hidden.singleSiteLosses, []);
  assert.deepEqual(hidden.minimalCutPairs, []);
});

test("separates disappearance from reassignment to a different origin", () => {
  const baseline = {
    status: "resolved",
    origin: { repo: "github.com/acme/original", path: "skills/tool" },
  };
  const disappeared = {
    status: "unresolved",
    reason: "no-original-repository",
  };
  const reassigned = {
    status: "resolved",
    origin: { repo: "github.com/other/fork", path: "skills/tool" },
  };

  assert.deepEqual(
    classifyCutPairOriginOutcome(
      baseline,
      disappeared,
      ["skillsmp", "skills.sh"],
      ["skills-directory"],
    ),
    {
      outcome: "disappeared",
      removedSites: ["skills.sh", "skillsmp"],
      survivingSources: ["skills-directory"],
      reason: "no-original-repository",
    },
  );

  assert.deepEqual(
    classifyCutPairOriginOutcome(
      baseline,
      reassigned,
      ["skillsmp", "skills.sh"],
      ["skills-directory", "agentskill.sh"],
    ),
    {
      outcome: "reassigned",
      removedSites: ["skills.sh", "skillsmp"],
      survivingSources: ["agentskill.sh", "skills-directory"],
      previousOrigin: baseline.origin,
      origin: reassigned.origin,
    },
  );

  assert.deepEqual(
    classifyCutPairOriginOutcome(
      baseline,
      {
        status: "resolved",
        origin: { repo: "GITHUB.COM/ACME/ORIGINAL", path: "skills/tool" },
      },
      ["skills.sh", "agentskill.sh"],
      ["skills-directory", "skillsmp"],
    ),
    {
      outcome: "retained",
      removedSites: ["agentskill.sh", "skills.sh"],
      survivingSources: ["skills-directory", "skillsmp"],
      origin: { repo: "GITHUB.COM/ACME/ORIGINAL", path: "skills/tool" },
    },
  );

  assert.equal(
    classifyCutPairOriginOutcome(
      disappeared,
      reassigned,
      ["skills.sh", "skillsmp"],
      ["skills-directory"],
    ),
    null,
  );
});

test("bounds replay to the four release sites and tracks duplicate positions", () => {
  const listings = [
    {
      source: "lobehub",
      name: "audit",
      listingUrl: "https://lobehub.example/audit",
      repo: "github.com/acme/repo",
      path: "skills/audit",
      contentHash: "sha256:audit",
    },
    {
      source: "skillsmp",
      name: "audit",
      listingUrl: "https://skillsmp.example/audit",
      repo: "github.com/acme/repo",
      path: "skills/audit",
      contentHash: "sha256:audit",
    },
    {
      source: "skills.sh",
      name: "audit",
      listingUrl: "https://skills.sh.example/audit",
      repo: "github.com/acme/repo",
      path: "skills/audit",
      contentHash: "sha256:audit",
    },
    {
      source: "skills-directory",
      name: "audit",
      listingUrl: "https://skills-directory.example/audit",
      contentHash: "sha256:audit",
    },
    {
      source: "skills-directory",
      name: "audit",
      listingUrl: "https://skills-directory.example/audit",
      contentHash: "sha256:audit",
    },
  ];

  const report = explainOriginEvidenceCutPairs(listings);
  assert.deepEqual(report.excludedSources, ["lobehub"]);
  assert.equal(report.excludedRowCount, 1);
  assert.deepEqual(
    report.cutPairListings.map((entry) => entry.inputPosition),
    [3, 4],
  );
  assert.equal(report.replayedSubsetCount, 6);
});
