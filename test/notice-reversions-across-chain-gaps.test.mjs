import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  analyzeRevertedVersionHistory,
  revertedVersionHistorySection,
} from "../packages/picker/src/notice-reverted-version-history.ts";
import { reviewNoticeVersionChains } from "../packages/picker/src/notice-version-chain-review.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const repo = "github.com/example-org/sample-skills";
const skillName = "shared-check";
const folderAlpha = "skills/alpha";
const folderBeta = "skills/beta";
const softWarning = {
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
};

function commit(fill) {
  return fill.repeat(40);
}

function makeSkillNotice(previousCommit, currentCommit, name = skillName) {
  const notice = createUpdateNotice(softWarning, {
    kind: "skill",
    name,
    repository: repo,
    previousCommit,
    currentCommit,
  });
  assert.ok(notice !== null);
  return notice;
}

function extractListItems(html) {
  return [...html.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => m[1]);
}

function extractHrefs(html) {
  return [...html.matchAll(/<a [^>]*href="([^"]*)"[^>]*>/g)].map((m) =>
    m[1].replaceAll("&amp;", "&"),
  );
}

function extractCodeValues(html) {
  return [...html.matchAll(/<code>([^<]*)<\/code>/g)].map((m) => m[1]);
}

function assertCompareUrlMatchesEdge(url, expectedRepo, prev, curr) {
  assert.equal(typeof url, "string");
  assert.equal(
    url,
    `https://${expectedRepo}/compare/${prev}...${curr}`,
    `compare link must describe observed edge ${prev}...${curr}`,
  );
}

test("interleaved download and load observations compare chain gaps and continuous returns across folders", () => {
  const revA = commit("a");
  const revB = commit("b");
  const revC = commit("c");

  // download on skills/alpha: A -> B, [gap: missing B -> C], C -> A
  const alphaAB = makeSkillNotice(revA, revB);
  const alphaCA = makeSkillNotice(revC, revA);

  // load on skills/beta: A -> B, B -> C, C -> A (continuous sequence ending at revA)
  const betaAB = makeSkillNotice(revA, revB);
  const betaBC = makeSkillNotice(revB, revC);
  const betaCA = makeSkillNotice(revC, revA);

  const observations = [
    { operation: "download", folder: folderAlpha, notice: alphaAB },
    { operation: "load", folder: folderBeta, notice: betaAB },
    { operation: "load", folder: folderBeta, notice: betaBC },
    { operation: "download", folder: folderAlpha, notice: alphaCA },
    { operation: "load", folder: folderBeta, notice: betaCA },
  ];

  const historyInputs = observations.map(({ operation, folder, notice }) => ({
    operation,
    folder,
    notice,
  }));
  const observationsSnapshot = structuredClone(observations);
  const historySnapshot = structuredClone(historyInputs);

  const chains = reviewNoticeVersionChains(observations);
  const history = analyzeRevertedVersionHistory(historyInputs);

  // Inputs are not mutated.
  assert.deepEqual(observations, observationsSnapshot);
  assert.deepEqual(historyInputs, historySnapshot);

  // reviewNoticeVersionChains isolates the two (folder, operation) pairs.
  assert.equal(chains.length, 2);
  const downloadChain = chains.find(
    (c) => c.operation === "download" && c.folder === folderAlpha,
  );
  const loadChain = chains.find(
    (c) => c.operation === "load" && c.folder === folderBeta,
  );
  assert.ok(downloadChain !== undefined);
  assert.ok(loadChain !== undefined);

  assert.equal(downloadChain.name, skillName);
  assert.equal(downloadChain.entries.length, 2);
  assert.equal(downloadChain.entries[0].notice, alphaAB);
  assert.equal(downloadChain.entries[0].breakBefore, null);
  assert.equal(downloadChain.entries[1].notice, alphaCA);
  assert.deepEqual(downloadChain.entries[1].breakBefore, {
    expectedVersion: revB,
    observedPreviousVersion: revC,
  });

  assert.equal(loadChain.name, skillName);
  assert.equal(loadChain.entries.length, 3);
  assert.deepEqual(
    loadChain.entries.map((entry) => entry.notice),
    [betaAB, betaBC, betaCA],
  );
  assert.deepEqual(
    loadChain.entries.map((entry) => entry.breakBefore),
    [null, null, null],
  );

  // analyzeRevertedVersionHistory keeps the same chronological order and counts.
  assert.equal(history.entries.length, observations.length);
  assert.equal(history.returnedCount, 1);
  assert.equal(history.gapCount, 1);
  assert.equal(history.repeatedEdgeCount, 0);

  // Distinct item keys for the two (folder, operation) pairs.
  assert.notEqual(history.entries[0].itemKey, history.entries[1].itemKey);
  assert.equal(history.entries[0].itemKey, history.entries[3].itemKey);
  assert.equal(history.entries[1].itemKey, history.entries[2].itemKey);
  assert.equal(history.entries[2].itemKey, history.entries[4].itemKey);

  // Gapped return in download / skills/alpha.
  const gappedEntry = history.entries[3];
  assert.equal(gappedEntry.notice, alphaCA);
  assert.equal(gappedEntry.folder, folderAlpha);
  assert.equal(gappedEntry.repository, repo);
  assert.equal(gappedEntry.status, "evidence-gap");
  assert.equal(gappedEntry.stepInChain, 1);
  assert.equal(gappedEntry.hasGapBefore, true);
  assert.equal(gappedEntry.gapPreviousCurrentVersion, revB);
  assert.equal(gappedEntry.previousOccurrence, null);
  assert.ok(gappedEntry.priorOccurrenceBeforeGap !== null);
  assert.equal(gappedEntry.priorOccurrenceBeforeGap.index, 0);
  assert.equal(gappedEntry.priorOccurrenceBeforeGap.role, "previousVersion");
  assert.equal(gappedEntry.priorOccurrenceBeforeGap.version, revA);
  assert.match(gappedEntry.historyNote, /Evidence gap/i);
  assert.match(gappedEntry.historyNote, new RegExp(revB));
  assert.match(gappedEntry.historyNote, new RegExp(revC));
  assert.match(gappedEntry.historyNote, new RegExp(revA));
  assert.match(gappedEntry.historyNote, /not inferred/i);
  assert.match(
    gappedEntry.historyNote,
    /not confirmed as a continuous return/i,
  );

  // Continuous return in load / skills/beta.
  const returnedEntry = history.entries[4];
  assert.equal(returnedEntry.notice, betaCA);
  assert.equal(returnedEntry.folder, folderBeta);
  assert.equal(returnedEntry.repository, repo);
  assert.equal(returnedEntry.status, "returned-to-earlier-version");
  assert.equal(returnedEntry.stepInChain, 3);
  assert.equal(returnedEntry.hasGapBefore, false);
  assert.equal(returnedEntry.gapPreviousCurrentVersion, null);
  assert.equal(returnedEntry.priorOccurrenceBeforeGap, null);
  assert.ok(returnedEntry.previousOccurrence !== null);
  assert.equal(returnedEntry.previousOccurrence.index, 1);
  assert.equal(returnedEntry.previousOccurrence.role, "previousVersion");
  assert.equal(returnedEntry.previousOccurrence.version, revA);
  assert.match(returnedEntry.historyNote, new RegExp(revA));
  assert.match(returnedEntry.historyNote, /notice 2/i);

  // Cross-check agreement between both functions on every observed notice.
  const historyByNotice = new Map(
    history.entries.map((entry) => [entry.notice, entry]),
  );
  for (const chain of chains) {
    for (const chainEntry of chain.entries) {
      const historyEntry = historyByNotice.get(chainEntry.notice);
      assert.ok(historyEntry !== undefined);
      assert.equal(historyEntry.folder, chain.folder);
      assert.equal(historyEntry.hasGapBefore, chainEntry.breakBefore !== null);
      if (chainEntry.breakBefore !== null) {
        assert.equal(
          historyEntry.gapPreviousCurrentVersion,
          chainEntry.breakBefore.expectedVersion,
        );
        assert.equal(
          historyEntry.previousVersion,
          chainEntry.breakBefore.observedPreviousVersion,
        );
      } else {
        assert.equal(historyEntry.gapPreviousCurrentVersion, null);
      }
    }
  }

  // Render and inspect full old/new versions and compare links.
  const section = revertedVersionHistorySection(historyInputs);
  assert.ok(section !== null);
  const html = renderNodes([section]);
  assert.doesNotMatch(html, /<(?:form|button|input|select)\b/i);
  assert.deepEqual(
    accessibilityProblems({
      title: "Version return history",
      body: [section],
      announcement: null,
    }),
    [],
  );

  const listItems = extractListItems(html);
  assert.equal(listItems.length, history.entries.length);
  for (let i = 0; i < history.entries.length; i += 1) {
    const entry = history.entries[i];
    const rowHtml = listItems[i];
    const codes = extractCodeValues(rowHtml);
    assert.deepEqual(codes, [entry.previousVersion, entry.currentVersion]);
    assert.equal(entry.previousVersion.length, 40);
    assert.equal(entry.currentVersion.length, 40);

    const hrefs = extractHrefs(rowHtml);
    assert.equal(hrefs.length, 1);
    assert.equal(hrefs[0], entry.notice.changesUrl);
    assertCompareUrlMatchesEdge(
      hrefs[0],
      repo,
      entry.previousVersion,
      entry.currentVersion,
    );
  }

  // No gap-bridging compare link is synthesized.
  const allHrefs = extractHrefs(html);
  assert.ok(!allHrefs.includes(`https://${repo}/compare/${revB}...${revA}`));
});

test("same skill name and folder stay isolated across download and load without altering approvals", () => {
  const revA = commit("1");
  const revB = commit("2");
  const revC = commit("3");

  const facts = {
    operation: "load",
    scope: "skill",
    scopeId: `skill:${skillName}`,
    setting: "one-time-plus-updates",
    itemId: `skill:${skillName}`,
    currentVersion: revC,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "skill",
      scopeId: `skill:${skillName}`,
      setting: "one-time-plus-updates",
      operations: ["download", "load"],
      itemId: `skill:${skillName}`,
      approvedVersion: revA,
    },
  };
  const decision = decideApproval(facts);
  assert.equal(decision.outcome, "soft-warning");
  assert.equal(decision.requiresHumanApproval, false);

  const dlAB = createUpdateNotice(decision, {
    kind: "skill",
    name: skillName,
    repository: repo,
    previousCommit: revA,
    currentCommit: revB,
  });
  const dlBC = createUpdateNotice(decision, {
    kind: "skill",
    name: skillName,
    repository: repo,
    previousCommit: revB,
    currentCommit: revC,
  });
  const dlCA = createUpdateNotice(decision, {
    kind: "skill",
    name: skillName,
    repository: repo,
    previousCommit: revC,
    currentCommit: revA,
  });
  const loadAB = createUpdateNotice(decision, {
    kind: "skill",
    name: skillName,
    repository: repo,
    previousCommit: revA,
    currentCommit: revB,
  });
  const loadCA = createUpdateNotice(decision, {
    kind: "skill",
    name: skillName,
    repository: repo,
    previousCommit: revC,
    currentCommit: revA,
  });

  const sharedFolder = "skills/shared";
  const observations = [
    { operation: "download", folder: sharedFolder, notice: dlAB },
    { operation: "load", folder: sharedFolder, notice: loadAB },
    { operation: "download", folder: sharedFolder, notice: dlBC },
    { operation: "load", folder: sharedFolder, notice: loadCA },
    { operation: "download", folder: sharedFolder, notice: dlCA },
  ];

  const chains = reviewNoticeVersionChains(observations);
  const history = analyzeRevertedVersionHistory(observations);

  // Approval decision remains unchanged.
  assert.equal(decision.outcome, "soft-warning");
  assert.equal(decision.requiresHumanApproval, false);

  assert.equal(chains.length, 2);
  const dlChain = chains.find((c) => c.operation === "download");
  const loadChain = chains.find((c) => c.operation === "load");
  assert.ok(dlChain !== undefined);
  assert.ok(loadChain !== undefined);
  assert.deepEqual(
    dlChain.entries.map((e) => e.breakBefore),
    [null, null, null],
  );
  assert.deepEqual(loadChain.entries[1].breakBefore, {
    expectedVersion: revB,
    observedPreviousVersion: revC,
  });

  assert.equal(history.returnedCount, 1);
  assert.equal(history.gapCount, 1);
  assert.equal(history.entries[3].status, "evidence-gap");
  assert.equal(history.entries[3].gapPreviousCurrentVersion, revB);
  assert.equal(history.entries[4].status, "returned-to-earlier-version");
  assert.equal(history.entries[4].previousOccurrence?.index, 0);
  assert.notEqual(history.entries[0].itemKey, history.entries[1].itemKey);
});
