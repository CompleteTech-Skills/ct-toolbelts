import test from "node:test";
import assert from "node:assert/strict";
import { previewOrganizationRemovalByRepo } from "../packages/core/src/organization-removal-impact-by-repo.ts";
import { noOrganizations } from "../packages/core/src/own-organization.ts";

function orgGrant(owner, extra = {}) {
  return {
    valid: true,
    scope: "organization",
    scopeId: owner.toLowerCase(),
    setting: "never-ask",
    operations: ["download", "load"],
    ...extra,
  };
}

function makeItem(overrides) {
  return {
    repository: "github.com/acme/alpha",
    itemId: "skill:acme:alpha",
    version: "1.0.0",
    operation: "download",
    isNewItem: true,
    scan: "passed",
    setting: "never-ask",
    evidence: orgGrant("acme"),
    ...overrides,
  };
}

test("empty starting list gives no coverage and requires ordinary evaluation", () => {
  const items = [
    makeItem({ operation: "download" }),
    makeItem({ operation: "load" }),
  ];

  const preview = previewOrganizationRemovalByRepo({
    organizations: noOrganizations,
    removeLogin: "acme",
    items,
  });

  assert.equal(preview.removedMark, null);
  assert.deepEqual(preview.beforeOrganizations, []);
  assert.deepEqual(preview.afterOrganizations, []);
  assert.deepEqual(preview.affectedRepositories, []);
  assert.equal(preview.otherRepositories.length, 1);
  assert.equal(preview.summary.startingMarkCount, 0);
  assert.equal(preview.summary.remainingMarkCount, 0);
  assert.equal(preview.summary.coveredBeforeCount, 0);
  assert.equal(preview.summary.coveredAfterCount, 0);
  assert.equal(preview.summary.affectedItemCount, 0);
  assert.equal(preview.summary.affectedRepositoryCount, 0);

  const repo = preview.otherRepositories[0];
  assert.equal(repo.repository, "github.com/acme/alpha");
  assert.equal(repo.lostOwnOrganizationPath, false);
  assert.equal(repo.download.length, 1);
  assert.equal(repo.load.length, 1);
  assert.equal(repo.download[0].before, null);
  assert.equal(repo.download[0].after, null);
  assert.equal(repo.download[0].requiresOrdinaryEvaluation, true);
  assert.match(repo.download[0].note, /ordinary rules/i);
  assert.match(repo.download[0].note, /no prediction/i);
  assert.equal(repo.load[0].before, null);
  assert.equal(repo.load[0].after, null);
  assert.equal(repo.load[0].requiresOrdinaryEvaluation, true);
});

test("removing a confirmed mark groups affected download and load separately", () => {
  const organizations = [
    { login: "acme", membership: "confirmed" },
    { login: "other-org", membership: "confirmed" },
  ];
  const items = [
    makeItem({
      repository: "github.com/acme/alpha",
      itemId: "skill:acme:alpha",
      operation: "download",
    }),
    makeItem({
      repository: "github.com/acme/alpha",
      itemId: "skill:acme:alpha",
      operation: "load",
    }),
    makeItem({
      repository: "github.com/other-org/beta",
      itemId: "skill:other-org:beta",
      operation: "download",
      evidence: orgGrant("other-org"),
    }),
  ];

  const preview = previewOrganizationRemovalByRepo({
    organizations,
    removeLogin: "ACME",
    items,
  });

  assert.deepEqual(preview.removedMark, {
    login: "acme",
    membership: "confirmed",
  });
  assert.equal(preview.summary.startingMarkCount, 2);
  assert.equal(preview.summary.remainingMarkCount, 1);
  assert.equal(preview.summary.coveredBeforeCount, 3);
  assert.equal(preview.summary.coveredAfterCount, 1);
  assert.equal(preview.summary.affectedItemCount, 2);
  assert.equal(preview.summary.affectedRepositoryCount, 1);

  assert.equal(preview.affectedRepositories.length, 1);
  const affected = preview.affectedRepositories[0];
  assert.equal(affected.repository, "github.com/acme/alpha");
  assert.equal(affected.lostOwnOrganizationPath, true);
  assert.equal(affected.download.length, 1);
  assert.equal(affected.load.length, 1);

  for (const result of [affected.download[0], affected.load[0]]) {
    assert.equal(result.before?.outcome, "allowed");
    assert.equal(result.after, null);
    assert.equal(result.lostOwnOrganizationPath, true);
    assert.equal(result.requiresOrdinaryEvaluation, true);
    assert.match(result.note, /ordinary rules/i);
    assert.match(result.note, /no prediction/i);
  }

  assert.equal(preview.otherRepositories.length, 1);
  const unaffected = preview.otherRepositories[0];
  assert.equal(unaffected.repository, "github.com/other-org/beta");
  assert.equal(unaffected.lostOwnOrganizationPath, false);
  assert.equal(unaffected.download[0].before?.outcome, "allowed");
  assert.equal(unaffected.download[0].after?.outcome, "allowed");
  assert.equal(unaffected.download[0].requiresOrdinaryEvaluation, false);
});

test("removing an unchecked mark reports its unchecked status", () => {
  const organizations = [{ login: "temp-org", membership: "unchecked" }];
  const items = [
    makeItem({
      repository: "github.com/temp-org/tools",
      itemId: "skill:temp-org:tools",
      operation: "download",
      evidence: orgGrant("temp-org"),
    }),
  ];

  const preview = previewOrganizationRemovalByRepo({
    organizations,
    removeLogin: "temp-org",
    items,
  });

  assert.deepEqual(preview.removedMark, {
    login: "temp-org",
    membership: "unchecked",
  });
  assert.equal(preview.summary.remainingMarkCount, 0);
  assert.equal(preview.summary.affectedItemCount, 1);
  assert.equal(preview.affectedRepositories[0].download[0].after, null);
  assert.equal(
    preview.affectedRepositories[0].download[0].before?.outcome,
    "allowed",
  );
  assert.equal(
    preview.affectedRepositories[0].download[0].requiresOrdinaryEvaluation,
    true,
  );
});

test("several repositories sharing an owner are grouped separately and sorted", () => {
  const organizations = [{ login: "shared-org", membership: "confirmed" }];
  const items = [
    makeItem({
      repository: "github.com/shared-org/zeta",
      itemId: "skill:shared-org:zeta",
      operation: "load",
      evidence: orgGrant("shared-org"),
    }),
    makeItem({
      repository: "github.com/shared-org/alpha",
      itemId: "skill:shared-org:alpha",
      operation: "download",
      evidence: orgGrant("shared-org"),
    }),
    makeItem({
      repository: "github.com/shared-org/alpha",
      itemId: "skill:shared-org:alpha",
      operation: "load",
      evidence: orgGrant("shared-org"),
    }),
    makeItem({
      repository: "github.com/shared-org/middle",
      itemId: "skill:shared-org:middle",
      operation: "download",
      evidence: orgGrant("shared-org"),
    }),
  ];

  const preview = previewOrganizationRemovalByRepo({
    organizations,
    removeLogin: "shared-org",
    items,
  });

  assert.deepEqual(
    preview.affectedRepositories.map((group) => group.repository),
    [
      "github.com/shared-org/alpha",
      "github.com/shared-org/middle",
      "github.com/shared-org/zeta",
    ],
  );
  assert.equal(preview.affectedRepositories[0].download.length, 1);
  assert.equal(preview.affectedRepositories[0].load.length, 1);
  assert.equal(preview.affectedRepositories[1].download.length, 1);
  assert.equal(preview.affectedRepositories[1].load.length, 0);
  assert.equal(preview.affectedRepositories[2].download.length, 0);
  assert.equal(preview.affectedRepositories[2].load.length, 1);
  assert.equal(preview.summary.affectedRepositoryCount, 3);
  assert.equal(preview.summary.affectedItemCount, 4);
});

test("similar owner names are not conflated when one mark is removed", () => {
  const organizations = [
    { login: "acme", membership: "confirmed" },
    { login: "acme-labs", membership: "confirmed" },
    { login: "acme2", membership: "unchecked" },
  ];
  const items = [
    makeItem({
      repository: "github.com/acme/repo",
      itemId: "skill:acme:repo",
      operation: "download",
      evidence: orgGrant("acme"),
    }),
    makeItem({
      repository: "github.com/acme-labs/repo",
      itemId: "skill:acme-labs:repo",
      operation: "download",
      evidence: orgGrant("acme-labs"),
    }),
    makeItem({
      repository: "github.com/acme2/repo",
      itemId: "skill:acme2:repo",
      operation: "load",
      evidence: orgGrant("acme2"),
    }),
  ];

  const preview = previewOrganizationRemovalByRepo({
    organizations,
    removeLogin: "acme",
    items,
  });

  assert.deepEqual(
    preview.affectedRepositories.map((group) => group.repository),
    ["github.com/acme/repo"],
  );
  assert.deepEqual(
    preview.otherRepositories.map((group) => group.repository),
    ["github.com/acme-labs/repo", "github.com/acme2/repo"],
  );
  for (const group of preview.otherRepositories) {
    assert.equal(group.lostOwnOrganizationPath, false);
    const itemsInGroup = [...group.download, ...group.load];
    for (const item of itemsInGroup) {
      assert.equal(item.before?.outcome, "allowed");
      assert.equal(item.after?.outcome, "allowed");
    }
  }
});

test("failed evidence remains visible for affected, unaffected, and unmarked repositories", () => {
  const organizations = [
    { login: "acme", membership: "confirmed" },
    { login: "keep-org", membership: "confirmed" },
  ];
  const items = [
    makeItem({
      repository: "github.com/acme/bad",
      itemId: "skill:acme:bad",
      operation: "download",
      scan: "failed",
      evidence: orgGrant("acme"),
    }),
    makeItem({
      repository: "github.com/keep-org/bad",
      itemId: "skill:keep-org:bad",
      operation: "load",
      scan: "failed",
      evidence: orgGrant("keep-org"),
    }),
    makeItem({
      repository: "github.com/unmarked/bad",
      itemId: "skill:unmarked:bad",
      operation: "download",
      scan: "failed",
      evidence: orgGrant("unmarked"),
    }),
  ];

  const preview = previewOrganizationRemovalByRepo({
    organizations,
    removeLogin: "acme",
    items,
  });

  assert.equal(preview.summary.failedEvidenceItemCount, 3);

  const affected = preview.affectedRepositories[0];
  assert.equal(affected.repository, "github.com/acme/bad");
  assert.equal(affected.hasFailedEvidence, true);
  assert.equal(affected.download[0].before?.outcome, "paused");
  assert.equal(affected.download[0].after, null);
  assert.equal(affected.download[0].failedEvidenceVisible, true);
  assert.equal(affected.download[0].requiresOrdinaryEvaluation, true);
  assert.match(affected.download[0].note, /failed scan evidence/i);
  assert.match(affected.download[0].note, /ordinary rules/i);

  const keepGroup = preview.otherRepositories.find(
    (group) => group.repository === "github.com/keep-org/bad",
  );
  assert.ok(keepGroup);
  assert.equal(keepGroup.hasFailedEvidence, true);
  assert.equal(keepGroup.load[0].before?.outcome, "paused");
  assert.equal(keepGroup.load[0].after?.outcome, "paused");
  assert.equal(keepGroup.load[0].failedEvidenceVisible, true);
  assert.match(keepGroup.load[0].note, /failed scan evidence/i);

  const unmarkedGroup = preview.otherRepositories.find(
    (group) => group.repository === "github.com/unmarked/bad",
  );
  assert.ok(unmarkedGroup);
  assert.equal(unmarkedGroup.hasFailedEvidence, true);
  assert.equal(unmarkedGroup.download[0].before, null);
  assert.equal(unmarkedGroup.download[0].after, null);
  assert.equal(unmarkedGroup.download[0].failedEvidenceVisible, true);
  assert.match(unmarkedGroup.download[0].note, /failed scan evidence/i);
});

test("invalid removal login leaves all marks intact and does not mutate inputs", () => {
  const organizations = [{ login: "acme", membership: "confirmed" }];
  const evidence = orgGrant("acme", {
    observedVersions: [{ itemId: "skill:acme:alpha", version: "1.0.0" }],
  });
  const items = [makeItem({ isNewItem: false, evidence })];

  const orgSnapshot = structuredClone(organizations);
  const itemsSnapshot = structuredClone(items);

  const preview = previewOrganizationRemovalByRepo({
    organizations,
    removeLogin: "-bad-login-",
    items,
  });

  assert.equal(preview.removedMark, null);
  assert.equal(preview.summary.startingMarkCount, 1);
  assert.equal(preview.summary.remainingMarkCount, 1);
  assert.equal(preview.summary.affectedItemCount, 0);
  assert.deepEqual(organizations, orgSnapshot);
  assert.deepEqual(items, itemsSnapshot);
  assert.equal(Object.isFrozen(preview), true);
  assert.equal(Object.isFrozen(preview.beforeOrganizations), true);
  assert.equal(Object.isFrozen(preview.afterOrganizations), true);
  assert.equal(Object.isFrozen(preview.repositories), true);
});
