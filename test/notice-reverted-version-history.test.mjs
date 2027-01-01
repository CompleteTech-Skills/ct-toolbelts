import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  analyzeRevertedVersionHistory,
  revertedVersionHistorySection,
} from "../packages/picker/src/notice-reverted-version-history.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const repo = "github.com/example-org/sample-skills";
const softWarning = {
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
};

function commit(fill) {
  return fill.repeat(40);
}

function fp(fill) {
  return `sha256:${fill.repeat(64)}`;
}

function skillNotice(name, previousCommit, currentCommit, repository = repo) {
  return createUpdateNotice(softWarning, {
    kind: "skill",
    name,
    repository,
    previousCommit,
    currentCommit,
  });
}

function toolNotice(
  name,
  server,
  previousFingerprint,
  currentFingerprint,
  changedFields = ["description"],
) {
  return createUpdateNotice(softWarning, {
    kind: "tool",
    name,
    server,
    previousFingerprint,
    currentFingerprint,
    changedFields,
  });
}

function extractHrefs(html) {
  return [...html.matchAll(/<a [^>]*href="([^"]*)"[^>]*>/g)].map((m) =>
    m[1].replaceAll("&amp;", "&"),
  );
}

test("empty, null, and undefined inputs return empty result and null section", () => {
  for (const input of [[], null, undefined]) {
    const result = analyzeRevertedVersionHistory(input);
    assert.deepEqual(result.entries, []);
    assert.equal(result.returnedCount, 0);
    assert.equal(result.gapCount, 0);
    assert.equal(result.repeatedEdgeCount, 0);
    assert.equal(revertedVersionHistorySection(input), null);
  }
});

test("A to B to C to A forms a continuous chain and identifies return to A", () => {
  const revA = commit("a");
  const revB = commit("b");
  const revC = commit("c");
  const n1 = skillNotice("site-check", revA, revB);
  const n2 = skillNotice("site-check", revB, revC);
  const n3 = skillNotice("site-check", revC, revA);
  const inputs = [
    { notice: n1, folder: "skills/site-check" },
    { notice: n2, folder: "skills/site-check" },
    { notice: n3, folder: "skills/site-check" },
  ];
  const snapshot = structuredClone(inputs);

  const result = analyzeRevertedVersionHistory(inputs);
  assert.deepEqual(inputs, snapshot);
  assert.equal(result.entries.length, 3);
  assert.equal(result.returnedCount, 1);
  assert.equal(result.gapCount, 0);
  assert.equal(result.repeatedEdgeCount, 0);

  assert.equal(result.entries[0].status, "initial");
  assert.equal(result.entries[0].stepInChain, 1);
  assert.equal(result.entries[0].previousOccurrence, null);

  assert.equal(result.entries[1].status, "new-version");
  assert.equal(result.entries[1].stepInChain, 2);
  assert.equal(result.entries[1].previousOccurrence, null);

  const ret = result.entries[2];
  assert.equal(ret.status, "returned-to-earlier-version");
  assert.equal(ret.stepInChain, 3);
  assert.equal(ret.hasGapBefore, false);
  assert.equal(ret.priorOccurrenceBeforeGap, null);
  assert.ok(ret.previousOccurrence !== null);
  assert.equal(ret.previousOccurrence.index, 0);
  assert.equal(ret.previousOccurrence.role, "previousVersion");
  assert.equal(ret.previousOccurrence.version, revA);
  assert.match(ret.historyNote, new RegExp(revA));
  assert.match(ret.historyNote, /notice 1/i);

  // Every existing comparison target is preserved in the rendered view.
  const section = revertedVersionHistorySection(inputs);
  assert.ok(section !== null);
  const html = renderNodes([section]);
  assert.deepEqual(extractHrefs(html), [
    n1.changesUrl,
    n2.changesUrl,
    n3.changesUrl,
  ]);
  assert.doesNotMatch(html, /<(?:form|button|input|select)\b/i);
  assert.deepEqual(
    accessibilityProblems({
      title: "Version return history",
      body: [section],
      announcement: null,
    }),
    [],
  );
});

test("repeated edge is detected both in a continuous loop and across a gap", () => {
  const revA = commit("1");
  const revB = commit("2");

  // Continuous loop: A -> B -> A -> B
  const loopInputs = [
    skillNotice("loop-skill", revA, revB),
    skillNotice("loop-skill", revB, revA),
    skillNotice("loop-skill", revA, revB),
  ];
  const loopResult = analyzeRevertedVersionHistory(loopInputs);
  assert.equal(loopResult.returnedCount, 2);
  assert.equal(loopResult.gapCount, 0);
  assert.equal(loopResult.repeatedEdgeCount, 1);

  assert.equal(loopResult.entries[1].status, "returned-to-earlier-version");
  assert.equal(loopResult.entries[1].previousOccurrence.index, 0);
  assert.equal(loopResult.entries[1].repeatedEdge, false);

  assert.equal(loopResult.entries[2].status, "returned-to-earlier-version");
  assert.equal(loopResult.entries[2].repeatedEdge, true);
  assert.equal(loopResult.entries[2].previousMatchingEdgeIndex, 0);
  assert.match(loopResult.entries[2].historyNote, /also appeared at notice 1/i);

  // Immediate duplicate edge: A -> B, A -> B (gap: missing B -> A)
  const dupInputs = [
    skillNotice("dup-skill", revA, revB),
    skillNotice("dup-skill", revA, revB),
  ];
  const dupResult = analyzeRevertedVersionHistory(dupInputs);
  assert.equal(dupResult.returnedCount, 0);
  assert.equal(dupResult.gapCount, 1);
  assert.equal(dupResult.repeatedEdgeCount, 1);

  assert.equal(dupResult.entries[1].status, "evidence-gap");
  assert.equal(dupResult.entries[1].hasGapBefore, true);
  assert.equal(dupResult.entries[1].previousOccurrence, null);
  assert.equal(dupResult.entries[1].repeatedEdge, true);
  assert.equal(dupResult.entries[1].previousMatchingEdgeIndex, 0);
  assert.match(dupResult.entries[1].historyNote, /Evidence gap/i);
  assert.match(dupResult.entries[1].historyNote, /not inferred/i);
});

test("equal short prefixes do not trigger false returns for skills or tools", () => {
  const prefix = "abcdef012345";
  const revA1 = `${prefix}${"1".repeat(28)}`;
  const revB = `${prefix}${"2".repeat(28)}`;
  const revA2 = `${prefix}${"3".repeat(28)}`;

  const skillResult = analyzeRevertedVersionHistory([
    skillNotice("prefix-skill", revA1, revB),
    skillNotice("prefix-skill", revB, revA2),
    skillNotice("prefix-skill", revA2, revA1),
  ]);
  assert.equal(skillResult.entries[1].status, "new-version");
  assert.equal(skillResult.entries[1].previousOccurrence, null);
  assert.equal(skillResult.entries[2].status, "returned-to-earlier-version");
  assert.equal(skillResult.entries[2].previousOccurrence.index, 0);
  assert.equal(skillResult.entries[2].previousOccurrence.version, revA1);
  assert.match(skillResult.entries[2].historyNote, new RegExp(revA1));

  // Equal short prefixes on tool SHA-256 fingerprints
  const fpPrefix = `sha256:${"9876543210ab"}`;
  const fp1 = `${fpPrefix}${"a".repeat(52)}`;
  const fp2 = `${fpPrefix}${"b".repeat(52)}`;
  const fp3 = `${fpPrefix}${"c".repeat(52)}`;
  const toolResult = analyzeRevertedVersionHistory([
    toolNotice("check_links", "site-tools", fp1, fp2),
    toolNotice("check_links", "site-tools", fp2, fp3),
  ]);
  assert.equal(toolResult.entries[1].status, "new-version");
  assert.equal(toolResult.entries[1].previousOccurrence, null);
  assert.equal(toolResult.returnedCount, 0);
  assert.match(toolResult.entries[1].historyNote, new RegExp(fp3));
});

test("raw skill notices without an operation keep different names isolated", () => {
  const revA = commit("a");
  const revB = commit("b");
  const alpha = skillNotice("alpha", revA, revB);
  const beta = skillNotice("beta", revB, revA);

  const result = analyzeRevertedVersionHistory([alpha, beta]);

  assert.deepEqual(
    result.entries.map((entry) => entry.status),
    ["initial", "initial"],
  );
  assert.equal(result.returnedCount, 0);
});

test("unrelated siblings with different folders, servers, or kinds stay isolated", () => {
  const revA = commit("a");
  const revB = commit("b");
  const fpA = fp("a");
  const fpB = fp("b");

  const inputs = [
    {
      notice: skillNotice("shared", revA, revB),
      folder: "skills/alpha",
    },
    // Sibling skill: same name and repo, different folder, reverse transition.
    {
      notice: skillNotice("shared", revB, revA),
      folder: "skills/beta",
    },
    // Tool with same name on server-one.
    toolNotice("shared", "server-one", fpA, fpB),
    // Sibling tool: same name on server-two, reverse transition.
    toolNotice("shared", "server-two", fpB, fpA),
    // Sibling tool: same server-one, different name.
    toolNotice("other-tool", "server-one", fpB, fpA),
  ];

  const result = analyzeRevertedVersionHistory(inputs);
  assert.equal(result.entries.length, 5);
  assert.equal(result.returnedCount, 0);
  assert.equal(result.gapCount, 0);
  for (const entry of result.entries) {
    assert.equal(entry.status, "initial");
    assert.equal(entry.previousOccurrence, null);
  }
  const uniqueKeys = new Set(result.entries.map((entry) => entry.itemKey));
  assert.equal(uniqueKeys.size, 5);
});

test("gap before apparent return labels evidence gap without inferring changes", () => {
  const revA = commit("a");
  const revB = commit("b");
  const revC = commit("c");
  const revD = commit("d");

  const inputs = [
    skillNotice("gap-skill", revA, revB),
    skillNotice("gap-skill", revC, revA),
    // Continuous step after gap starts a new chain segment at C -> A -> D.
    skillNotice("gap-skill", revA, revD),
  ];
  const result = analyzeRevertedVersionHistory(inputs);
  assert.equal(result.returnedCount, 0);
  assert.equal(result.gapCount, 1);

  const gapped = result.entries[1];
  assert.equal(gapped.status, "evidence-gap");
  assert.equal(gapped.hasGapBefore, true);
  assert.equal(gapped.gapPreviousCurrentVersion, revB);
  assert.equal(gapped.previousOccurrence, null);
  assert.ok(gapped.priorOccurrenceBeforeGap !== null);
  assert.equal(gapped.priorOccurrenceBeforeGap.index, 0);
  assert.equal(gapped.priorOccurrenceBeforeGap.version, revA);
  assert.match(gapped.historyNote, /Evidence gap/i);
  assert.match(gapped.historyNote, new RegExp(revB));
  assert.match(gapped.historyNote, new RegExp(revC));
  assert.match(gapped.historyNote, /not confirmed as a continuous return/i);
  assert.match(gapped.historyNote, /not inferred/i);

  assert.equal(result.entries[2].status, "new-version");
  assert.equal(result.entries[2].stepInChain, 2);
});

test("analysis never alters approval decisions or suppresses soft warnings", () => {
  const revA = commit("a");
  const revB = commit("b");
  const facts = {
    operation: "load",
    scope: "skill",
    scopeId: "skill:check",
    setting: "one-time-plus-updates",
    itemId: "skill:check",
    currentVersion: revB,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "skill",
      scopeId: "skill:check",
      setting: "one-time-plus-updates",
      operations: ["download", "load"],
      itemId: "skill:check",
      approvedVersion: revA,
    },
  };
  const decision = decideApproval(facts);
  assert.equal(decision.outcome, "soft-warning");

  const n1 = createUpdateNotice(decision, {
    kind: "skill",
    name: "check",
    repository: repo,
    previousCommit: revA,
    currentCommit: revB,
  });
  const n2 = createUpdateNotice(decision, {
    kind: "skill",
    name: "check",
    repository: repo,
    previousCommit: revB,
    currentCommit: revA,
  });

  const result = analyzeRevertedVersionHistory([n1, n2]);
  assert.equal(result.entries.length, 2);
  assert.equal(result.entries[0].notice, n1);
  assert.equal(result.entries[1].notice, n2);
  assert.equal(decision.outcome, "soft-warning");
  assert.equal(decision.requiresHumanApproval, false);

  const html = renderNodes([revertedVersionHistorySection([n1, n2])]);
  assert.deepEqual(extractHrefs(html), [n1.changesUrl, n2.changesUrl]);
});
