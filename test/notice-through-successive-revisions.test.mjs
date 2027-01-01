import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNoticeFromEvidence } from "../packages/core/src/version-notice-evidence.ts";

const repository = "github.com/example-org/revision-skills";
const otherRepository = "github.com/another-org/revision-skills";
const itemId = "github.com/example-org/revision-skills/skills/review";
const otherItemId = "github.com/another-org/revision-skills/skills/review";
const name = "review";
const revision = (hex) => hex.repeat(40);

function item(currentCommit, repo = repository, id = itemId) {
  return {
    kind: "skill",
    itemId: id,
    name,
    repository: repo,
    currentCommit,
  };
}

function facts({
  id = itemId,
  approved,
  current,
  setting = "one-time-plus-updates",
}) {
  return {
    operation: "load",
    scope: setting === "one-time" ? "skill" : "belt",
    scopeId: setting === "one-time" ? id : "belt:review",
    setting,
    itemId: id,
    currentVersion: current,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: setting === "one-time" ? "skill" : "belt",
      scopeId: setting === "one-time" ? id : "belt:review",
      setting,
      operations: ["load"],
      itemId: id,
      approvedVersion: approved,
    },
  };
}

function compareUrl(repo, previous, current) {
  return `https://${repo}/compare/${previous}...${current}`;
}

test("successive reviews use each supplied prior revision without retaining history", () => {
  const a = revision("a");
  const b = revision("b");
  const c = revision("c");

  const evidenceAB = facts({ approved: a, current: b });
  const itemB = item(b);
  const evidenceBefore = structuredClone(evidenceAB);
  const itemBefore = structuredClone(itemB);

  const firstAB = createUpdateNoticeFromEvidence(evidenceAB, itemB);
  const repeatedAB = createUpdateNoticeFromEvidence(evidenceAB, itemB);
  for (const result of [firstAB, repeatedAB]) {
    assert.equal(result.decision.outcome, "soft-warning");
    assert.equal(result.itemId, itemId);
    assert.equal(result.repository, repository);
    assert.equal(result.previousVersion, a);
    assert.equal(result.currentVersion, b);
    assert.equal(result.notice.changesUrl, compareUrl(repository, a, b));
    assert.equal(result.changedItem.previousCommit, a);
    assert.equal(result.changedItem.currentCommit, b);
  }
  assert.deepEqual(repeatedAB, firstAB);
  assert.deepEqual(evidenceAB, evidenceBefore);
  assert.deepEqual(itemB, itemBefore);

  const evidenceBC = facts({ approved: b, current: c });
  const resultBC = createUpdateNoticeFromEvidence(evidenceBC, item(c));
  assert.equal(resultBC.previousVersion, b);
  assert.equal(resultBC.currentVersion, c);
  assert.equal(resultBC.notice.changesUrl, compareUrl(repository, b, c));
  assert.equal(resultBC.changedItem.previousCommit, b);
  assert.equal(resultBC.changedItem.currentCommit, c);

  const returningToA = createUpdateNoticeFromEvidence(
    facts({ approved: c, current: a }),
    item(a),
  );
  assert.equal(returningToA.previousVersion, c);
  assert.equal(returningToA.currentVersion, a);
  assert.equal(returningToA.notice.changesUrl, compareUrl(repository, c, a));
});

test("matching display names in different repositories keep separate comparison identity", () => {
  const a = revision("d");
  const b = revision("e");
  const result = createUpdateNoticeFromEvidence(
    facts({ id: otherItemId, approved: a, current: b }),
    item(b, otherRepository, otherItemId),
  );

  assert.equal(result.name, name);
  assert.equal(result.itemId, otherItemId);
  assert.equal(result.repository, otherRepository);
  assert.equal(result.previousVersion, a);
  assert.equal(result.currentVersion, b);
  assert.equal(result.notice.changesUrl, compareUrl(otherRepository, a, b));
});

test("unchanged revisions are allowed without a notice and one-time updates ask again", () => {
  const a = revision("f");
  const unchanged = createUpdateNoticeFromEvidence(
    facts({ approved: a, current: a }),
    item(a),
  );
  assert.equal(unchanged.decision.outcome, "allowed");
  assert.equal(unchanged.previousVersion, null);
  assert.equal(unchanged.currentVersion, a);
  assert.equal(unchanged.changedItem, null);
  assert.equal(unchanged.notice, null);

  const changed = createUpdateNoticeFromEvidence(
    facts({ approved: a, current: revision("0"), setting: "one-time" }),
    item(revision("0")),
  );
  assert.equal(changed.decision.outcome, "approval-required");
  assert.equal(changed.decision.requiresHumanApproval, true);
  assert.equal(changed.previousVersion, null);
  assert.equal(changed.changedItem, null);
  assert.equal(changed.notice, null);
});
