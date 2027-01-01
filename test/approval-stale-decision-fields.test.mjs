import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalDownloadLoadStages } from "../packages/core/src/approval-download-load-stages.ts";

const v1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const v2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const beltId = "belt:writing";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      deepFreeze(value[key]);
    }
  }
  return value;
}

function makeEvidence(scope, scopeId, setting, operations, overrides = {}) {
  return {
    valid: true,
    scope,
    scopeId,
    setting,
    operations,
    ...overrides,
  };
}

function makeFacts({
  operation,
  scope = "belt",
  scopeId = beltId,
  setting = "one-time",
  itemId,
  currentVersion = v1,
  isNewItem = false,
  scan = operation === "download" ? "missing" : "passed",
  evidence,
}) {
  return {
    operation,
    scope,
    scopeId,
    setting,
    itemId,
    currentVersion,
    isNewItem,
    scan,
    ...(evidence === undefined ? {} : { evidence }),
  };
}

function makeStage(kind, itemId, version, facts, displayedDecision) {
  return {
    kind,
    itemId,
    version,
    facts,
    decision: displayedDecision ?? decideApproval(facts),
  };
}

test("flags stale reason when two different allowed reasons share the same outcome", () => {
  const skillId = "skill:writer";
  const toolId = "docs/search";
  const controlId = "skill:paused-control";

  const oldSkillLoadFacts = makeFacts({
    operation: "load",
    scope: "skill",
    scopeId: skillId,
    itemId: skillId,
    scan: "disabled",
    evidence: makeEvidence("skill", skillId, "one-time", ["load"], {
      itemId: skillId,
      approvedVersion: v1,
    }),
  });
  const oldSkillLoadDecision = decideApproval(oldSkillLoadFacts);

  const currentSkillLoadFacts = makeFacts({
    operation: "load",
    scope: "skill",
    scopeId: skillId,
    itemId: skillId,
    scan: "passed",
    evidence: makeEvidence("skill", skillId, "one-time", ["load"], {
      itemId: skillId,
      approvedVersion: v1,
    }),
  });
  const currentSkillLoadRule = decideApproval(currentSkillLoadFacts);

  assert.equal(oldSkillLoadDecision.outcome, "allowed");
  assert.equal(currentSkillLoadRule.outcome, "allowed");
  assert.equal(
    oldSkillLoadDecision.requiresHumanApproval,
    currentSkillLoadRule.requiresHumanApproval,
  );
  assert.notEqual(oldSkillLoadDecision.reason, currentSkillLoadRule.reason);

  const skillDownloadFacts = makeFacts({
    operation: "download",
    scope: "skill",
    scopeId: skillId,
    itemId: skillId,
    evidence: makeEvidence("skill", skillId, "one-time", ["download"], {
      itemId: skillId,
      approvedVersion: v1,
    }),
  });

  const toolDownloadFacts = makeFacts({
    operation: "download",
    itemId: toolId,
    evidence: makeEvidence("belt", beltId, "one-time", ["download"], {
      itemId: toolId,
      approvedVersion: v1,
    }),
  });
  const toolLoadFacts = makeFacts({
    operation: "load",
    itemId: toolId,
    evidence: makeEvidence("belt", beltId, "one-time", ["load"], {
      itemId: toolId,
      approvedVersion: v1,
    }),
  });

  const pausedLoadFacts = makeFacts({
    operation: "load",
    scope: "skill",
    scopeId: controlId,
    setting: "never-ask",
    itemId: controlId,
    scan: "failed",
    evidence: makeEvidence("belt", beltId, "never-ask", ["load"]),
  });
  const pausedRule = decideApproval(pausedLoadFacts);

  const input = deepFreeze({
    download: [
      makeStage("skill", skillId, v1, skillDownloadFacts),
      makeStage("tool", toolId, v1, toolDownloadFacts),
    ],
    load: [
      makeStage(
        "skill",
        skillId,
        v1,
        currentSkillLoadFacts,
        oldSkillLoadDecision,
      ),
      makeStage("tool", toolId, v1, toolLoadFacts),
      makeStage("skill", controlId, v1, pausedLoadFacts),
    ],
  });

  const rows = compareApprovalDownloadLoadStages(input);
  assert.equal(rows.length, 3);

  const [skillRow, toolRow, controlRow] = rows;
  assert.equal(skillRow.match, "paired");
  assert.deepEqual(skillRow.load, currentSkillLoadRule);
  assert.deepEqual(skillRow.download, decideApproval(skillDownloadFacts));
  assert.equal(skillRow.loadDecisionMatchesRule, false);
  assert.equal(skillRow.downloadDecisionMatchesRule, true);
  assert.equal(skillRow.requiresHumanReviewAtLoad, false);
  assert.equal(skillRow.downloadCoverage, "explicit-operation");

  assert.equal(toolRow.match, "paired");
  assert.equal(toolRow.downloadDecisionMatchesRule, true);
  assert.equal(toolRow.loadDecisionMatchesRule, true);
  assert.deepEqual(toolRow.load, decideApproval(toolLoadFacts));

  assert.equal(controlRow.match, "load-only");
  assert.deepEqual(controlRow.load, pausedRule);
  assert.equal(controlRow.load.outcome, "paused");
  assert.equal(controlRow.loadDecisionMatchesRule, true);
  assert.equal(controlRow.requiresHumanReviewAtLoad, true);
});

test("flags stale reason when two different approval-required reasons share the same outcome", () => {
  const toolId = "docs/format";
  const skillId = "skill:reviewer";
  const controlId = "server/scanner-down";

  const oldToolDownloadFacts = makeFacts({
    operation: "download",
    itemId: toolId,
    isNewItem: true,
    evidence: makeEvidence("belt", beltId, "one-time", ["download"], {
      itemId: toolId,
    }),
  });
  const oldToolDownloadDecision = decideApproval(oldToolDownloadFacts);

  const currentToolDownloadFacts = makeFacts({
    operation: "download",
    itemId: toolId,
    isNewItem: true,
    evidence: undefined,
  });
  const currentToolDownloadRule = decideApproval(currentToolDownloadFacts);

  assert.equal(oldToolDownloadDecision.outcome, "approval-required");
  assert.equal(currentToolDownloadRule.outcome, "approval-required");
  assert.equal(
    oldToolDownloadDecision.requiresHumanApproval,
    currentToolDownloadRule.requiresHumanApproval,
  );
  assert.notEqual(
    oldToolDownloadDecision.reason,
    currentToolDownloadRule.reason,
  );

  const toolLoadFacts = makeFacts({
    operation: "load",
    itemId: toolId,
    isNewItem: true,
    evidence: makeEvidence("belt", beltId, "one-time", ["load"], {
      itemId: toolId,
      approvedVersion: v1,
    }),
  });

  const oldSkillLoadFacts = makeFacts({
    operation: "load",
    scope: "skill",
    scopeId: skillId,
    itemId: skillId,
    currentVersion: v2,
    evidence: makeEvidence("skill", skillId, "one-time", ["load"], {
      itemId: skillId,
      approvedVersion: v1,
    }),
  });
  const oldSkillLoadDecision = decideApproval(oldSkillLoadFacts);

  const currentSkillLoadFacts = makeFacts({
    operation: "load",
    scope: "skill",
    scopeId: skillId,
    itemId: skillId,
    currentVersion: v2,
    evidence: makeEvidence("skill", skillId, "one-time", ["load"], {
      itemId: skillId,
      approvedVersion: v1,
      valid: false,
    }),
  });
  const currentSkillLoadRule = decideApproval(currentSkillLoadFacts);

  assert.equal(oldSkillLoadDecision.outcome, "approval-required");
  assert.equal(currentSkillLoadRule.outcome, "approval-required");
  assert.equal(
    oldSkillLoadDecision.requiresHumanApproval,
    currentSkillLoadRule.requiresHumanApproval,
  );
  assert.notEqual(oldSkillLoadDecision.reason, currentSkillLoadRule.reason);

  const skillDownloadFacts = makeFacts({
    operation: "download",
    scope: "skill",
    scopeId: skillId,
    itemId: skillId,
    currentVersion: v2,
    evidence: makeEvidence("skill", skillId, "one-time", ["download"], {
      itemId: skillId,
      approvedVersion: v2,
    }),
  });

  const controlDownloadFacts = makeFacts({
    operation: "download",
    itemId: controlId,
    scan: "failed",
    evidence: makeEvidence("belt", beltId, "one-time", ["download"], {
      itemId: controlId,
      approvedVersion: v1,
    }),
  });

  const rows = compareApprovalDownloadLoadStages(
    deepFreeze({
      download: [
        makeStage(
          "tool",
          toolId,
          v1,
          currentToolDownloadFacts,
          oldToolDownloadDecision,
        ),
        makeStage("skill", skillId, v2, skillDownloadFacts),
        makeStage("tool", controlId, v1, controlDownloadFacts),
      ],
      load: [
        makeStage("tool", toolId, v1, toolLoadFacts),
        makeStage(
          "skill",
          skillId,
          v2,
          currentSkillLoadFacts,
          oldSkillLoadDecision,
        ),
      ],
    }),
  );

  assert.equal(rows.length, 3);
  const [toolRow, skillRow, controlRow] = rows;

  assert.equal(toolRow.downloadDecisionMatchesRule, false);
  assert.equal(toolRow.loadDecisionMatchesRule, true);
  assert.deepEqual(toolRow.download, currentToolDownloadRule);
  assert.deepEqual(toolRow.load, decideApproval(toolLoadFacts));
  assert.equal(toolRow.downloadCoverage, "not-covered");
  assert.equal(toolRow.requiresHumanReviewAtLoad, false);

  assert.equal(skillRow.downloadDecisionMatchesRule, true);
  assert.equal(skillRow.loadDecisionMatchesRule, false);
  assert.deepEqual(skillRow.load, currentSkillLoadRule);
  assert.equal(skillRow.downloadCoverage, "explicit-operation");
  assert.equal(skillRow.requiresHumanReviewAtLoad, true);

  assert.equal(controlRow.match, "download-only");
  assert.equal(controlRow.download.outcome, "paused");
  assert.equal(controlRow.downloadDecisionMatchesRule, true);
  assert.equal(controlRow.loadDecisionMatchesRule, null);
});

test("flags an outdated human review flag alone without affecting counterparts or unrelated rows", () => {
  const skillId = "skill:writer";
  const toolId = "docs/search";
  const unrelatedToolId = "docs/lint";
  const controlId = "skill:paused-review";

  const skillDownloadFacts = makeFacts({
    operation: "download",
    scope: "skill",
    scopeId: skillId,
    itemId: skillId,
    evidence: makeEvidence("skill", skillId, "one-time", ["download"], {
      itemId: skillId,
      approvedVersion: v1,
    }),
  });
  const skillLoadFacts = makeFacts({
    operation: "load",
    scope: "skill",
    scopeId: skillId,
    itemId: skillId,
    evidence: makeEvidence("skill", skillId, "one-time", ["load"], {
      itemId: skillId,
      approvedVersion: v1,
    }),
  });
  const skillLoadRule = decideApproval(skillLoadFacts);
  const staleSkillLoadFlag = {
    ...skillLoadRule,
    requiresHumanApproval: !skillLoadRule.requiresHumanApproval,
  };
  assert.equal(staleSkillLoadFlag.outcome, skillLoadRule.outcome);
  assert.equal(staleSkillLoadFlag.reason, skillLoadRule.reason);
  assert.equal(staleSkillLoadFlag.requiresHumanApproval, true);
  assert.equal(skillLoadRule.requiresHumanApproval, false);

  const toolDownloadFacts = makeFacts({
    operation: "download",
    itemId: toolId,
    evidence: undefined,
  });
  const toolDownloadRule = decideApproval(toolDownloadFacts);
  const staleToolDownloadFlag = {
    ...toolDownloadRule,
    requiresHumanApproval: !toolDownloadRule.requiresHumanApproval,
  };
  assert.equal(staleToolDownloadFlag.outcome, toolDownloadRule.outcome);
  assert.equal(staleToolDownloadFlag.reason, toolDownloadRule.reason);
  assert.equal(staleToolDownloadFlag.requiresHumanApproval, false);
  assert.equal(toolDownloadRule.requiresHumanApproval, true);

  const toolLoadFacts = makeFacts({
    operation: "load",
    itemId: toolId,
    evidence: makeEvidence("belt", beltId, "one-time", ["load"], {
      itemId: toolId,
      approvedVersion: v1,
    }),
  });

  const unrelatedDownloadFacts = makeFacts({
    operation: "download",
    itemId: unrelatedToolId,
    setting: "never-ask",
    evidence: makeEvidence("belt", beltId, "never-ask", ["load"], {
      observedVersions: [{ itemId: unrelatedToolId, version: v1 }],
    }),
  });

  const controlLoadFacts = makeFacts({
    operation: "load",
    scope: "skill",
    scopeId: controlId,
    itemId: controlId,
    scan: "failed",
    evidence: makeEvidence("skill", controlId, "one-time", ["load"], {
      itemId: controlId,
      approvedVersion: v1,
    }),
  });
  const controlRule = decideApproval(controlLoadFacts);
  const staleControlFlag = {
    ...controlRule,
    requiresHumanApproval: false,
  };

  const rows = compareApprovalDownloadLoadStages(
    deepFreeze({
      download: [
        makeStage("skill", skillId, v1, skillDownloadFacts),
        makeStage("tool", toolId, v1, toolDownloadFacts, staleToolDownloadFlag),
        makeStage("tool", unrelatedToolId, v1, unrelatedDownloadFacts),
      ],
      load: [
        makeStage("skill", skillId, v1, skillLoadFacts, staleSkillLoadFlag),
        makeStage("tool", toolId, v1, toolLoadFacts),
        makeStage("skill", controlId, v1, controlLoadFacts, staleControlFlag),
      ],
    }),
  );

  assert.equal(rows.length, 4);
  const [skillRow, toolRow, unrelatedRow, controlRow] = rows;

  assert.equal(skillRow.downloadDecisionMatchesRule, true);
  assert.equal(skillRow.loadDecisionMatchesRule, false);
  assert.deepEqual(skillRow.load, skillLoadRule);
  assert.equal(skillRow.requiresHumanReviewAtLoad, false);

  assert.equal(toolRow.downloadDecisionMatchesRule, false);
  assert.equal(toolRow.loadDecisionMatchesRule, true);
  assert.deepEqual(toolRow.download, toolDownloadRule);
  assert.equal(toolRow.downloadCoverage, "not-covered");
  assert.equal(toolRow.requiresHumanReviewAtLoad, false);

  assert.equal(unrelatedRow.match, "download-only");
  assert.equal(unrelatedRow.downloadDecisionMatchesRule, true);
  assert.equal(unrelatedRow.downloadCoverage, "never-ask-download-inclusion");
  assert.equal(unrelatedRow.loadDecisionMatchesRule, null);

  assert.equal(controlRow.match, "load-only");
  assert.deepEqual(controlRow.load, controlRule);
  assert.equal(controlRow.load.outcome, "paused");
  assert.equal(controlRow.loadDecisionMatchesRule, false);
  assert.equal(controlRow.requiresHumanReviewAtLoad, true);
});

test("flags an outdated outcome alone when reason and human review flag remain current", () => {
  const skillId = "skill:writer";
  const toolId = "docs/search";
  const unrelatedSkillId = "skill:notes";
  const controlId = "docs/failed-tool";

  const skillDownloadFacts = makeFacts({
    operation: "download",
    scope: "skill",
    scopeId: skillId,
    itemId: skillId,
    evidence: makeEvidence("skill", skillId, "one-time", ["download"], {
      itemId: skillId,
      approvedVersion: v1,
    }),
  });
  const skillLoadFacts = makeFacts({
    operation: "load",
    scope: "skill",
    scopeId: skillId,
    itemId: skillId,
    evidence: makeEvidence("skill", skillId, "one-time", ["load"], {
      itemId: skillId,
      approvedVersion: v1,
    }),
  });
  const skillLoadRule = decideApproval(skillLoadFacts);
  const staleSkillOutcome = {
    ...skillLoadRule,
    outcome: "soft-warning",
  };
  assert.equal(staleSkillOutcome.reason, skillLoadRule.reason);
  assert.equal(
    staleSkillOutcome.requiresHumanApproval,
    skillLoadRule.requiresHumanApproval,
  );
  assert.notEqual(staleSkillOutcome.outcome, skillLoadRule.outcome);

  const toolDownloadFacts = makeFacts({
    operation: "download",
    itemId: toolId,
    evidence: undefined,
  });
  const toolDownloadRule = decideApproval(toolDownloadFacts);
  const staleToolOutcome = {
    ...toolDownloadRule,
    outcome: "paused",
  };
  assert.equal(staleToolOutcome.reason, toolDownloadRule.reason);
  assert.equal(
    staleToolOutcome.requiresHumanApproval,
    toolDownloadRule.requiresHumanApproval,
  );
  assert.notEqual(staleToolOutcome.outcome, toolDownloadRule.outcome);

  const toolLoadFacts = makeFacts({
    operation: "load",
    itemId: toolId,
    setting: "one-time-plus-updates",
    currentVersion: v2,
    evidence: makeEvidence("belt", beltId, "one-time-plus-updates", ["load"], {
      itemId: toolId,
      approvedVersion: v1,
    }),
  });
  const toolLoadRule = decideApproval(toolLoadFacts);

  const unrelatedLoadFacts = makeFacts({
    operation: "load",
    scope: "skill",
    scopeId: unrelatedSkillId,
    itemId: unrelatedSkillId,
    evidence: makeEvidence("skill", unrelatedSkillId, "one-time", ["load"], {
      itemId: unrelatedSkillId,
      approvedVersion: v1,
    }),
  });

  const controlLoadFacts = makeFacts({
    operation: "load",
    itemId: controlId,
    setting: "one-time-plus-updates",
    scan: "failed",
    evidence: makeEvidence("belt", beltId, "one-time-plus-updates", ["load"], {
      itemId: controlId,
      approvedVersion: v1,
    }),
  });
  const controlRule = decideApproval(controlLoadFacts);
  const staleControlOutcome = {
    ...controlRule,
    outcome: "approval-required",
  };

  const rows = compareApprovalDownloadLoadStages(
    deepFreeze({
      download: [
        makeStage("skill", skillId, v1, skillDownloadFacts),
        makeStage("tool", toolId, v1, toolDownloadFacts, staleToolOutcome),
      ],
      load: [
        makeStage("skill", skillId, v1, skillLoadFacts, staleSkillOutcome),
        makeStage("tool", toolId, v2, toolLoadFacts),
        makeStage("skill", unrelatedSkillId, v1, unrelatedLoadFacts),
        makeStage("tool", controlId, v1, controlLoadFacts, staleControlOutcome),
      ],
    }),
  );

  assert.equal(rows.length, 5);
  const [skillRow, toolDownloadRow, toolLoadRow, unrelatedRow, controlRow] =
    rows;

  assert.equal(skillRow.match, "paired");
  assert.equal(skillRow.downloadDecisionMatchesRule, true);
  assert.equal(skillRow.loadDecisionMatchesRule, false);
  assert.deepEqual(skillRow.load, skillLoadRule);
  assert.equal(skillRow.requiresHumanReviewAtLoad, false);

  assert.equal(toolDownloadRow.match, "download-only");
  assert.equal(toolDownloadRow.downloadDecisionMatchesRule, false);
  assert.equal(toolDownloadRow.loadDecisionMatchesRule, null);
  assert.deepEqual(toolDownloadRow.download, toolDownloadRule);

  assert.equal(toolLoadRow.match, "load-only");
  assert.equal(toolLoadRow.loadDecisionMatchesRule, true);
  assert.deepEqual(toolLoadRow.load, toolLoadRule);
  assert.equal(toolLoadRow.load.outcome, "soft-warning");
  assert.equal(toolLoadRow.requiresHumanReviewAtLoad, false);

  assert.equal(unrelatedRow.match, "load-only");
  assert.equal(unrelatedRow.loadDecisionMatchesRule, true);
  assert.equal(unrelatedRow.load.outcome, "allowed");

  assert.equal(controlRow.match, "load-only");
  assert.equal(controlRow.loadDecisionMatchesRule, false);
  assert.deepEqual(controlRow.load, controlRule);
  assert.equal(controlRow.load.outcome, "paused");
  assert.equal(controlRow.requiresHumanReviewAtLoad, true);
});
