import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNoticeFromEvidence } from "../packages/core/src/version-notice-evidence.ts";
import { updateNoticesSection } from "../packages/picker/src/picker-update-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const oldSkillCommit = "1".repeat(40);
const newSkillCommit = "2".repeat(40);
const oldToolFingerprint = `sha256:${"3".repeat(64)}`;
const newToolFingerprint = `sha256:${"4".repeat(64)}`;
const unchangedFingerprint = `sha256:${"5".repeat(64)}`;

const skill = {
  kind: "skill",
  itemId: "skill:writer",
  name: "writer",
  repository: "github.com/example/skills",
  currentCommit: newSkillCommit,
};
const tool = {
  kind: "tool",
  itemId: "tool:search-server:search",
  name: "search",
  server: "search-server",
  currentFingerprint: newToolFingerprint,
  changedFields: ["description", "inputSchema"],
};
const unchanged = {
  kind: "tool",
  itemId: "tool:steady-server:steady",
  name: "steady",
  server: "steady-server",
  currentFingerprint: unchangedFingerprint,
};

function factsFor(item, evidence) {
  return {
    operation: "load",
    scope: "belt",
    scopeId: "belt:review",
    setting: "never-ask",
    itemId: item.itemId,
    currentVersion:
      item.kind === "skill" ? item.currentCommit : item.currentFingerprint,
    isNewItem: false,
    scan: "passed",
    evidence,
  };
}

function evidenceWith(observedVersions) {
  return {
    valid: true,
    scope: "belt",
    scopeId: "belt:review",
    setting: "never-ask",
    operations: ["load"],
    itemId: "belt:review",
    approvedVersion: "belt-version-is-not-item-history",
    observedVersions,
  };
}

function rowsFor(order, observedVersions) {
  const evidence = evidenceWith(observedVersions);
  const items = { skill, tool, unchanged };
  return order.map((key) => {
    const item = items[key];
    const itemEvidence =
      key === "skill"
        ? {
            ...evidence,
            itemId: skill.itemId,
            approvedVersion: oldSkillCommit,
          }
        : evidence;
    return {
      key,
      item,
      result: createUpdateNoticeFromEvidence(
        factsFor(item, itemEvidence),
        item,
      ),
    };
  });
}

function render(rows) {
  const section = updateNoticesSection(
    rows.flatMap(({ result }) => (result.notice ? [result.notice] : [])),
  );
  return renderNodes(section === null ? [] : [section]);
}

test("renders mixed exact and scope history and withdraws only one comparison", async (t) => {
  const observedVersions = [
    { itemId: tool.itemId, version: oldToolFingerprint },
    { itemId: unchanged.itemId, version: unchangedFingerprint },
  ];

  for (const order of [
    ["skill", "tool", "unchanged"],
    ["unchanged", "tool", "skill"],
  ]) {
    await t.test(`row order: ${order.join(", ")}`, () => {
      const initial = rowsFor(order, observedVersions);
      const initialByKey = new Map(initial.map((row) => [row.key, row.result]));
      const skillResult = initialByKey.get("skill");
      const toolResult = initialByKey.get("tool");
      const unchangedResult = initialByKey.get("unchanged");

      assert.equal(skillResult.decision.outcome, "soft-warning");
      assert.equal(skillResult.versionSource, "exact-item");
      assert.equal(skillResult.previousVersion, oldSkillCommit);
      assert.equal(skillResult.currentVersion, newSkillCommit);
      assert.equal(
        skillResult.notice.changesUrl,
        `https://github.com/example/skills/compare/${oldSkillCommit}...${newSkillCommit}`,
      );

      assert.equal(toolResult.decision.outcome, "soft-warning");
      assert.equal(toolResult.versionSource, "observed-scope");
      assert.equal(toolResult.previousVersion, oldToolFingerprint);
      assert.equal(toolResult.currentVersion, newToolFingerprint);
      assert.equal(toolResult.notice.changesUrl, null);

      assert.equal(unchangedResult.decision.outcome, "allowed");
      assert.equal(unchangedResult.notice, null);

      const initialHtml = render(initial);
      assert.ok(initialHtml.includes(oldSkillCommit));
      assert.ok(initialHtml.includes(newSkillCommit));
      assert.ok(initialHtml.includes(oldToolFingerprint));
      assert.ok(initialHtml.includes(newToolFingerprint));
      assert.match(initialHtml, /writer/);
      assert.match(initialHtml, /search on server search-server/);
      assert.equal((initialHtml.match(/Compare versions/g) ?? []).length, 1);

      const withdrawn = rowsFor(
        order,
        observedVersions.filter((entry) => entry.itemId !== tool.itemId),
      );
      const withdrawnByKey = new Map(
        withdrawn.map((row) => [row.key, row.result]),
      );
      const withdrawnTool = withdrawnByKey.get("tool");
      assert.equal(withdrawnTool.decision.outcome, "unverified");
      assert.equal(withdrawnTool.previousVersion, null);
      assert.equal(withdrawnTool.notice, null);
      assert.equal(
        withdrawnByKey.get("skill").notice.previousVersion,
        oldSkillCommit,
      );
      assert.equal(withdrawnByKey.get("unchanged").decision.outcome, "allowed");

      const withdrawnHtml = render(withdrawn);
      assert.ok(withdrawnHtml.includes(oldSkillCommit));
      assert.ok(withdrawnHtml.includes(newSkillCommit));
      assert.doesNotMatch(withdrawnHtml, /search on server search-server/);
      assert.doesNotMatch(withdrawnHtml, new RegExp(oldToolFingerprint));
      assert.equal((withdrawnHtml.match(/Compare versions/g) ?? []).length, 1);
    });
  }
});
