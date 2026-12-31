import assert from "node:assert/strict";
import test from "node:test";
import {
  FIRST_RELEASE_SOURCES,
  classifySubsetOriginOutcome,
  explainMinimalSiteEvidence,
} from "../packages/core/src/merge-evidence-minimal-sites.ts";

function permute(items) {
  if (items.length <= 1) return [items.slice()];
  const out = [];
  for (let i = 0; i < items.length; i += 1) {
    const rest = items.slice(0, i).concat(items.slice(i + 1));
    for (const tail of permute(rest)) {
      out.push([items[i], ...tail]);
    }
  }
  return out;
}

test("reports shared-content ambiguity without fabricating a baseline origin", () => {
  const listings = [
    {
      source: "skillsmp",
      name: "audit",
      listingUrl: "https://skillsmp.example/audit",
      repo: "github.com/acme/alpha",
      path: "skills/audit",
      contentHash: "sha256:shared",
    },
    {
      source: "skills.sh",
      name: "audit",
      listingUrl: "https://skills.sh.example/audit",
      repo: "github.com/acme/beta",
      path: "skills/audit",
      contentHash: "sha256:shared",
    },
    {
      source: "skills-directory",
      name: "audit",
      listingUrl: "https://skills-directory.example/audit",
      contentHash: "sha256:shared",
    },
  ];

  const report = explainMinimalSiteEvidence(listings);
  assert.deepEqual(report.sources, [...FIRST_RELEASE_SOURCES]);
  assert.equal(report.excludedRowCount, 0);
  assert.equal(report.results.length, 1);

  const result = report.results[0];
  assert.equal(result.status, "unresolved");
  assert.equal(result.origin, null);
  assert.equal(result.requiresMultipleSites, false);
  assert.equal(result.hiddenListingCount, 1);

  const hidden = result.hiddenListings[0];
  assert.equal(hidden.baselineStatus, "unresolved");
  assert.equal(hidden.baselineReason, "no-original-repository");
  assert.deepEqual(hidden.minimalSupportingSets, []);
  assert.deepEqual(hidden.lostOriginSubsets, []);
  assert.deepEqual(hidden.movedOriginSubsets, []);

  assert.deepEqual(hidden.resolvedInSubsetSubsets, [
    {
      status: "resolved-in-subset",
      sources: ["skills-directory", "skills.sh"],
      origin: { repo: "github.com/acme/beta", path: "skills/audit" },
    },
    {
      status: "resolved-in-subset",
      sources: ["skills-directory", "skillsmp"],
      origin: { repo: "github.com/acme/alpha", path: "skills/audit" },
    },
  ]);

  const allThree = hidden.subsets.find((entry) => entry.sources.length === 3);
  assert.deepEqual(allThree, {
    status: "unresolved",
    sources: ["skills-directory", "skills.sh", "skillsmp"],
    reason: "no-original-repository",
  });
});

test("detects complementary source evidence requiring a combination of sites", () => {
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
      contentHash: "sha256:lint-hash",
    },
    {
      source: "skills-directory",
      name: "lint",
      listingUrl: "https://skills-directory.example/lint",
      contentHash: "sha256:lint-hash",
    },
  ];

  const report = explainMinimalSiteEvidence(listings);
  assert.equal(report.results.length, 1);

  const result = report.results[0];
  assert.equal(result.status, "resolved");
  assert.deepEqual(result.origin, {
    repo: "github.com/acme/tools",
    path: "skills/lint",
  });
  assert.equal(result.requiresMultipleSites, true);

  const hidden = result.hiddenListings[0];
  assert.deepEqual(hidden.minimalSupportingSets, [
    ["skills-directory", "skills.sh", "skillsmp"],
  ]);
  assert.equal(hidden.requiresMultipleSites, true);
  assert.deepEqual(hidden.movedOriginSubsets, []);
  assert.deepEqual(hidden.lostOriginSubsets, [
    {
      status: "lost-origin",
      sources: ["skills-directory"],
      reason: "no-original-repository",
    },
    {
      status: "lost-origin",
      sources: ["skills-directory", "skills.sh"],
      reason: "no-explicit-folder",
    },
    {
      status: "lost-origin",
      sources: ["skills-directory", "skillsmp"],
      reason: "no-original-repository",
    },
  ]);
});

test("reports all tied minimal supporting sets with three redundant sites", () => {
  const listings = [
    {
      source: "skillsmp",
      name: "deploy",
      listingUrl: "https://skillsmp.example/deploy",
      repo: "github.com/acme/ops",
      path: "skills/deploy",
      contentHash: "sha256:deploy-v1",
    },
    {
      source: "skills.sh",
      name: "deploy",
      listingUrl: "https://skills.sh.example/deploy",
      repo: "github.com/acme/ops",
      path: "skills/deploy",
      contentHash: "sha256:deploy-v1",
    },
    {
      source: "skills-directory",
      name: "deploy",
      listingUrl: "https://skills-directory.example/deploy",
      repo: "github.com/acme/ops",
      path: "skills/deploy",
      contentHash: "sha256:deploy-v1",
    },
    {
      source: "agentskill.sh",
      name: "deploy",
      listingUrl: "https://agentskill.example/deploy",
      contentHash: "sha256:deploy-v1",
    },
  ];

  const report = explainMinimalSiteEvidence(listings);
  assert.equal(report.results.length, 1);
  assert.equal(report.replayedSubsetCount, 8);

  const hidden = report.results[0].hiddenListings[0];
  assert.equal(hidden.requiresMultipleSites, true);
  assert.deepEqual(hidden.minimalSupportingSets, [
    ["agentskill.sh", "skills-directory"],
    ["agentskill.sh", "skills.sh"],
    ["agentskill.sh", "skillsmp"],
  ]);
  assert.deepEqual(hidden.lostOriginSubsets, [
    {
      status: "lost-origin",
      sources: ["agentskill.sh"],
      reason: "no-original-repository",
    },
  ]);
  assert.deepEqual(hidden.movedOriginSubsets, []);
});

test("keeps same-name unrelated skills separate", () => {
  const listings = [
    {
      source: "skillsmp",
      name: "format",
      listingUrl: "https://skillsmp.example/format-a",
      repo: "github.com/org-a/tools",
      path: "skills/format",
      contentHash: "sha256:format-a",
    },
    {
      source: "skills.sh",
      name: "format",
      listingUrl: "https://skills.sh.example/format-a",
      contentHash: "sha256:format-a",
    },
    {
      source: "skills-directory",
      name: "format",
      listingUrl: "https://skills-directory.example/format-b",
      repo: "github.com/org-b/tools",
      path: "skills/format",
      contentHash: "sha256:format-b",
    },
    {
      source: "agentskill.sh",
      name: "format",
      listingUrl: "https://agentskill.example/format-b",
      contentHash: "sha256:format-b",
    },
    {
      source: "skillsmp",
      name: "format",
      listingUrl: "https://skillsmp.example/format-c",
      repo: "github.com/org-c/tools",
      path: "skills/format",
    },
  ];

  const report = explainMinimalSiteEvidence(listings);
  // Only the two results containing hidden-origin listings are reported.
  assert.equal(report.results.length, 2);

  assert.deepEqual(report.results[0].origin, {
    repo: "github.com/org-b/tools",
    path: "skills/format",
  });
  assert.deepEqual(report.results[0].hiddenListings[0].minimalSupportingSets, [
    ["agentskill.sh", "skills-directory"],
  ]);

  assert.deepEqual(report.results[1].origin, {
    repo: "github.com/org-a/tools",
    path: "skills/format",
  });
  assert.deepEqual(report.results[1].hiddenListings[0].minimalSupportingSets, [
    ["skills.sh", "skillsmp"],
  ]);
});

test("produces identical reports across all input permutations", () => {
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
      contentHash: "sha256:lint-hash",
    },
    {
      source: "skills-directory",
      name: "lint",
      listingUrl: "https://skills-directory.example/lint",
      contentHash: "sha256:lint-hash",
    },
    {
      source: "agentskill.sh",
      name: "lint",
      listingUrl: "https://agentskill.example/lint",
      contentHash: "sha256:lint-hash",
    },
  ];

  const expected = explainMinimalSiteEvidence(listings);
  for (const ordering of permute(listings)) {
    assert.deepEqual(explainMinimalSiteEvidence(ordering), expected);
  }
});

test("tracks repeated URLs as distinct occurrences and never mutates input", () => {
  const sharedUrl = "https://skills-directory.example/repeated";
  const listings = [
    {
      source: "skillsmp",
      name: "helper",
      listingUrl: "https://skillsmp.example/helper-a",
      repo: "github.com/acme/alpha",
      path: "skills/helper",
      contentHash: "sha256:alpha",
    },
    {
      source: "skills.sh",
      name: "helper",
      listingUrl: "https://skills.sh.example/helper-b",
      repo: "github.com/acme/beta",
      path: "skills/helper",
      contentHash: "sha256:beta",
    },
    {
      source: "skills-directory",
      name: "helper",
      listingUrl: sharedUrl,
      contentHash: "sha256:alpha",
      __minimalSitesOccurrenceIndex: "caller-field-1",
    },
    {
      source: "skills-directory",
      name: "helper",
      listingUrl: sharedUrl,
      contentHash: "sha256:beta",
      __minimalSitesOccurrenceIndex: "caller-field-2",
    },
  ];

  const snapshot = JSON.stringify(listings);
  const report = explainMinimalSiteEvidence(listings);
  assert.equal(JSON.stringify(listings), snapshot);

  assert.equal(report.results.length, 2);
  const origins = report.results.map((entry) => entry.origin);
  assert.deepEqual(origins, [
    { repo: "github.com/acme/alpha", path: "skills/helper" },
    { repo: "github.com/acme/beta", path: "skills/helper" },
  ]);

  const firstHidden = report.results[0].hiddenListings[0];
  const secondHidden = report.results[1].hiddenListings[0];
  assert.notEqual(firstHidden.occurrenceIndex, secondHidden.occurrenceIndex);
  assert.equal(firstHidden.listingUrl, sharedUrl);
  assert.equal(secondHidden.listingUrl, sharedUrl);
  assert.equal(firstHidden.contentHash, "sha256:alpha");
  assert.equal(secondHidden.contentHash, "sha256:beta");
  assert.equal(
    firstHidden.listing.__minimalSitesOccurrenceIndex,
    "caller-field-1",
  );
  assert.equal(
    secondHidden.listing.__minimalSitesOccurrenceIndex,
    "caller-field-2",
  );
  assert.deepEqual(firstHidden.minimalSupportingSets, [
    ["skills-directory", "skillsmp"],
  ]);
  assert.deepEqual(secondHidden.minimalSupportingSets, [
    ["skills-directory", "skills.sh"],
  ]);
});

test("distinguishes loss of origin from movement to another origin", () => {
  const original = {
    status: "resolved",
    origin: { repo: "github.com/acme/alpha", path: "skills/a" },
  };
  const moved = {
    status: "resolved",
    origin: { repo: "github.com/acme/beta", path: "skills/b" },
  };
  const lost = {
    status: "unresolved",
    reason: "no-original-repository",
  };

  assert.deepEqual(
    classifySubsetOriginOutcome(original, original, ["skillsmp", "skills.sh"]),
    {
      status: "retained",
      sources: ["skills.sh", "skillsmp"],
      origin: original.origin,
    },
  );
  assert.deepEqual(classifySubsetOriginOutcome(original, lost, ["skills.sh"]), {
    status: "lost-origin",
    sources: ["skills.sh"],
    reason: "no-original-repository",
  });
  assert.deepEqual(
    classifySubsetOriginOutcome(original, moved, [
      "skills.sh",
      "agentskill.sh",
    ]),
    {
      status: "moved-origin",
      sources: ["agentskill.sh", "skills.sh"],
      origin: moved.origin,
    },
  );
});

test("bounds replay to the four launch sources and reports excluded rows", () => {
  const listings = [
    {
      source: "lobehub",
      name: "tool",
      listingUrl: "https://lobehub.example/tool",
      repo: "github.com/acme/tools",
      path: "skills/tool",
      contentHash: "sha256:tool",
    },
    {
      source: "other-site",
      name: "tool",
      listingUrl: "https://other.example/tool",
      contentHash: "sha256:tool",
    },
    {
      source: "skillsmp",
      name: "tool",
      listingUrl: "https://skillsmp.example/tool",
      contentHash: "sha256:tool",
    },
  ];

  const report = explainMinimalSiteEvidence(listings);
  assert.deepEqual(report.presentSources, ["skillsmp"]);
  assert.deepEqual(report.excludedSources, ["lobehub", "other-site"]);
  assert.equal(report.excludedRowCount, 2);
  assert.ok(report.replayedSubsetCount <= 15);
  assert.equal(report.results.length, 1);
  assert.equal(report.results[0].status, "unresolved");
  assert.equal(report.results[0].reason, "no-original-repository");

  const empty = explainMinimalSiteEvidence([]);
  assert.deepEqual(empty.presentSources, []);
  assert.deepEqual(empty.excludedSources, []);
  assert.equal(empty.excludedRowCount, 0);
  assert.equal(empty.replayedSubsetCount, 0);
  assert.deepEqual(empty.results, []);
});
