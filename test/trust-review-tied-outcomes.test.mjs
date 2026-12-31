import test from "node:test";
import assert from "node:assert/strict";
import { decideByTrust } from "../packages/core/src/trust-levels.ts";
import {
  compareTrustScopesSideBySide,
  trustScopeSideBySideView,
} from "../packages/picker/src/trust-scope-side-by-side.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const proposals = {
  skill: {
    reviewId: "review-tied",
    scope: "skill",
    subjectId: "skill:cedar",
    subjectName: "Cedar helper",
  },
  provider: {
    reviewId: "review-tied",
    scope: "provider",
    subjectId: "publisher:maple",
    subjectName: "Maple publisher",
  },
  source: {
    reviewId: "review-tied",
    scope: "source",
    subjectId: "catalog:birch",
    subjectName: "Birch catalog",
  },
};

const grants = [
  {
    valid: true,
    scope: "skill",
    scopeId: "skill:cedar",
    setting: "one-time",
    operations: ["load"],
    itemId: "skill:cedar",
    approvedVersion: "1.0.0",
  },
  {
    valid: true,
    scope: "provider",
    scopeId: "publisher:maple",
    setting: "never-ask",
    operations: ["load"],
    observedVersions: [{ itemId: "skill:cedar", version: "1.0.0" }],
  },
  {
    valid: true,
    scope: "source",
    scopeId: "catalog:birch",
    setting: "never-ask",
    operations: ["load"],
    observedVersions: [{ itemId: "skill:cedar", version: "1.0.0" }],
  },
];

const tiedItem = {
  itemId: "skill:cedar",
  version: "1.0.0",
  operation: "load",
  isNewItem: true,
  scan: "passed",
  source: "catalog:birch",
  publisher: { status: "official", providerId: "publisher:maple" },
  commitOnDefaultBranch: true,
};

function listing(overrides = {}) {
  return {
    listingId: "cedar-main",
    skillId: "skill:cedar",
    skillName: "Cedar helper",
    repo: "github.com/example/cedar",
    path: "skills/cedar",
    version: "1.0.0",
    publisher: {
      status: "official",
      providerId: "publisher:maple",
      name: "Maple publisher",
    },
    commitOnDefaultBranch: true,
    sources: ["catalog:birch"],
    scan: "passed",
    ...overrides,
  };
}

test("tied trust outcomes remain independently reviewable across evidence order and removals", () => {
  const orderings = [
    grants,
    [grants[1], grants[2], grants[0]],
    [grants[2], grants[0], grants[1]],
    [...grants].reverse(),
  ];
  const tiedDecisions = orderings.map((evidence) =>
    decideByTrust(tiedItem, evidence),
  );
  assert.deepEqual(
    tiedDecisions.map((decision) => decision?.outcome),
    ["allowed", "allowed", "allowed", "allowed"],
  );
  const independentGrantDecisions = grants.map((grant) =>
    decideByTrust(tiedItem, [grant]),
  );
  assert.deepEqual(
    independentGrantDecisions.map((decision) => decision?.outcome),
    ["allowed", "allowed", "allowed"],
  );
  assert.equal(
    independentGrantDecisions[0]?.reason,
    "The new item and exact version were explicitly approved.",
  );
  assert.equal(
    independentGrantDecisions[1]?.reason,
    "The matching scope approval covers this new item.",
  );
  assert.equal(
    independentGrantDecisions[2]?.reason,
    "The matching scope approval covers this new item.",
  );

  const fixtures = [
    listing(),
    listing({
      listingId: "cedar-version-two",
      version: "2.0.0",
    }),
    listing({
      listingId: "cedar-unavailable-publisher",
      skillId: "skill:unknown-publisher",
      skillName: "Unknown publisher helper",
      publisher: { status: "unknown" },
      sources: ["catalog:birch"],
    }),
    listing({
      listingId: "cedar-unrelated-source",
      skillId: "skill:cedar",
      skillName: "Other catalog helper",
      sources: ["catalog:willow"],
    }),
  ];
  const comparison = compareTrustScopesSideBySide(proposals, fixtures);
  const tiedRow = comparison.items.find(
    (item) => item.listingId === "cedar-main",
  );
  assert.ok(tiedRow);
  assert.deepEqual(tiedRow.coveredByScopes, ["skill", "provider", "source"]);
  assert.equal(tiedRow.category, "shared");

  const versionRow = comparison.items.find(
    (item) => item.listingId === "cedar-version-two",
  );
  assert.ok(versionRow);
  assert.deepEqual(versionRow.coveredByScopes, ["skill", "provider", "source"]);
  assert.equal(
    decideByTrust({ ...tiedItem, version: "2.0.0", isNewItem: false }, [
      grants[0],
    ])?.outcome,
    "approval-required",
  );
  assert.equal(
    decideByTrust({ ...tiedItem, version: "2.0.0", isNewItem: false }, [
      grants[1],
    ])?.outcome,
    "soft-warning",
  );
  assert.equal(
    decideByTrust({ ...tiedItem, version: "2.0.0", isNewItem: false }, [
      grants[2],
    ])?.outcome,
    "soft-warning",
  );

  const unavailablePublisher = comparison.items.find(
    (item) => item.listingId === "cedar-unavailable-publisher",
  );
  assert.ok(unavailablePublisher);
  assert.deepEqual(unavailablePublisher.coveredByScopes, ["source"]);
  assert.equal(unavailablePublisher.providerIdentity, "unknown");

  const unrelatedSource = comparison.items.find(
    (item) => item.listingId === "cedar-unrelated-source",
  );
  assert.ok(unrelatedSource);
  assert.deepEqual(unrelatedSource.coveredByScopes, ["skill", "provider"]);

  assert.deepEqual(comparison.warnings.skill, { level: "none", text: null });
  assert.deepEqual(comparison.warnings.provider, {
    level: "confirm",
    text: "Confirm that you trust provider Maple publisher.",
  });
  assert.deepEqual(comparison.warnings.source, {
    level: "strong",
    text: "Anyone can be listed on Birch catalog.",
  });
  const html = renderNodes(trustScopeSideBySideView(proposals, fixtures).body);
  assert.match(html, /Confirm that you trust provider Maple publisher\./);
  assert.match(html, /Anyone can be listed on Birch catalog\./);

  for (const removedScope of ["skill", "provider", "source"]) {
    const remaining = grants.filter((grant) => grant.scope !== removedScope);
    const decision = decideByTrust(tiedItem, remaining);
    assert.equal(decision?.outcome, "allowed", `${removedScope} removal`);
    assert.equal(decision?.requiresHumanApproval, false);
  }

  const independentRows = [
    decideByTrust(tiedItem, grants),
    decideByTrust({ ...tiedItem, version: "2.0.0" }, [grants[0]]),
    decideByTrust({ ...tiedItem, scan: "failed" }, []),
  ];
  assert.deepEqual(
    independentRows.map((decision) => decision?.requiresHumanApproval),
    [false, true, true],
  );
  assert.equal(
    independentRows.some((decision) => decision?.requiresHumanApproval),
    true,
  );
});
