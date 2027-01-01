import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  analyzeRevertedVersionHistory,
  revertedVersionHistorySection,
} from "../packages/picker/src/notice-reverted-version-history.ts";
import { buildNoticeSharedLinkFolderStatus } from "../packages/picker/src/notice-shared-link-folder-status.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const repo = "github.com/example-org/shared-skills";
const folderA = "skills/alpha";
const folderB = "skills/beta";
const sharedName = "shared-skill";
const cacheRoot = "/synthetic/cache";

const revA = "a".repeat(40);
const revB = "b".repeat(40);
const revC = "c".repeat(40);
const revD = "d".repeat(40);

function compareUrl(fromCommit, toCommit) {
  return `https://${repo}/compare/${fromCommit}...${toCommit}`;
}

function makeApprovalFacts(folder, previousCommit, currentCommit) {
  const itemId = `${repo}/${folder}`;
  return {
    operation: "load",
    scope: "belt",
    scopeId: "belt:divergent-sample",
    setting: "one-time-plus-updates",
    itemId,
    currentVersion: currentCommit,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:divergent-sample",
      setting: "one-time-plus-updates",
      operations: ["load"],
      itemId,
      approvedVersion: previousCommit,
    },
  };
}

function makeReviewEntry(folder, name, previousCommit, currentCommit) {
  const facts = makeApprovalFacts(folder, previousCommit, currentCommit);
  const decision = decideApproval(facts);
  assert.equal(decision.outcome, "soft-warning");
  assert.equal(decision.requiresHumanApproval, false);

  const item = {
    kind: "skill",
    itemId: `${repo}/${folder}`,
    name,
    repository: repo,
    currentCommit,
  };
  const notice = createUpdateNotice(decision, {
    kind: "skill",
    name,
    repository: repo,
    previousCommit,
    currentCommit,
  });

  return {
    facts,
    decision,
    notice,
    row: {
      id: JSON.stringify(["skill", repo, folder]),
      kind: "skill",
      name,
      version: currentCommit,
      decision,
    },
    evidence: {
      identity: { kind: "skill", repo, path: folder },
      facts,
      item,
    },
  };
}

function extractAnchorTags(html) {
  return [...html.matchAll(/<a\b([^>]*)>/gi)].map((match) => match[1]);
}

function extractHrefs(html) {
  return extractAnchorTags(html).map((attrs) => {
    const hrefMatch = attrs.match(/\bhref="([^"]*)"/i);
    assert.ok(hrefMatch !== null, `expected href attribute in <a${attrs}>`);
    return hrefMatch[1].replaceAll("&amp;", "&");
  });
}

function assertLinksAreInert(html) {
  for (const attrs of extractAnchorTags(html)) {
    assert.doesNotMatch(attrs, /\bon[a-z]+\s*=/i);
    assert.doesNotMatch(attrs, /javascript:/i);
    if (/\btarget\s*=/i.test(attrs)) {
      assert.match(attrs, /\brel="noopener noreferrer"/i);
      assert.match(attrs, /\btarget="_blank"/i);
    }
  }
  assert.doesNotMatch(html, /<script\b/i);
}

function makeCompareRevisions(changedByKey) {
  const requests = [];
  const compareRevisions = async ({ from, to, cacheRoot: root }) => {
    requests.push({ from, to, cacheRoot: root });
    const key = `${from.folder}:${from.commit}->${to.commit}`;
    const added = changedByKey.get(key) ?? [];
    return {
      complete: true,
      identities: { from, to },
      added,
      removed: [],
      byteChanged: [],
      executableOnly: [],
      executableChanged: [],
    };
  };
  return { compareRevisions, requests };
}

test("shared initial link diverges when only one folder reverts, then both advance", async () => {
  // Stage 1: both folders share repo and comparison link A -> B.
  const s1A = makeReviewEntry(folderA, sharedName, revA, revB);
  const s1B = makeReviewEntry(folderB, sharedName, revA, revB);

  // Stage 2: alpha reverts B -> A; beta moves forward B -> C.
  const s2A = makeReviewEntry(folderA, sharedName, revB, revA);
  const s2B = makeReviewEntry(folderB, sharedName, revB, revC);

  // Stage 3: alpha advances again A -> B (repeating the shared initial edge).
  const s3A = makeReviewEntry(folderA, sharedName, revA, revB);

  // Alternate Stage 3: alpha advances to a new revision A -> D.
  const s3AD = makeReviewEntry(folderA, sharedName, revA, revD);

  const stage2Changed = new Map([
    [`${folderA}:${revB}->${revA}`, ["reverted.md"]],
    [`${folderB}:${revB}->${revC}`, ["forward.md"]],
  ]);
  const stage3Changed = new Map([
    [`${folderA}:${revA}->${revB}`, ["reapplied.md"]],
    [`${folderB}:${revB}->${revC}`, ["forward.md"]],
  ]);

  // Run shared-link folder status for Stage 1.
  const s1Rows = [s1A.row, s1B.row];
  const s1Binding = {
    operation: "load",
    evidence: [s1A.evidence, s1B.evidence],
  };
  const s1Snapshot = structuredClone({ rows: s1Rows, binding: s1Binding });
  const s1Compare = makeCompareRevisions(
    new Map([[`${folderA}:${revA}->${revB}`, ["initial.md"]]]),
  );
  const s1Status = await buildNoticeSharedLinkFolderStatus({
    rows: s1Rows,
    binding: s1Binding,
    cacheRoot,
    compareRevisions: s1Compare.compareRevisions,
  });

  assert.deepEqual({ rows: s1Rows, binding: s1Binding }, s1Snapshot);
  assert.equal(s1Status.comparisons.targets.length, 1);
  assert.equal(
    s1Status.comparisons.targets[0].changesUrl,
    compareUrl(revA, revB),
  );
  assert.deepEqual(
    s1Status.comparisons.targets[0].members.map((m) => [
      m.folder,
      m.previousVersion,
      m.currentVersion,
    ]),
    [
      [folderA, revA, revB],
      [folderB, revA, revB],
    ],
  );
  assert.deepEqual(
    s1Status.folderEvidence.map(({ evidence }) => [
      evidence.folder,
      evidence.status,
      evidence.previousVersion,
      evidence.currentVersion,
    ]),
    [
      [folderA, "changed", revA, revB],
      [folderB, "unchanged", revA, revB],
    ],
  );
  const s1Html = renderNodes(s1Status.view.body);
  assert.deepEqual(extractHrefs(s1Html), [compareUrl(revA, revB)]);
  assertLinksAreInert(s1Html);
  assert.match(s1Html, /Compare versions for 2 items/);
  assert.match(s1Html, /skills\/alpha/);
  assert.match(s1Html, /skills\/beta/);

  // Run shared-link folder status for Stage 2 in normal order.
  const s2Compare = makeCompareRevisions(stage2Changed);
  const s2Status = await buildNoticeSharedLinkFolderStatus({
    rows: [s2A.row, s2B.row],
    binding: { operation: "load", evidence: [s2A.evidence, s2B.evidence] },
    cacheRoot,
    compareRevisions: s2Compare.compareRevisions,
  });

  assert.deepEqual(
    s2Status.comparisons.targets.map((t) => ({
      url: t.changesUrl,
      folders: t.members.map((m) => m.folder),
      from: t.previousVersion,
      to: t.currentVersion,
    })),
    [
      { url: compareUrl(revB, revA), folders: [folderA], from: revB, to: revA },
      { url: compareUrl(revB, revC), folders: [folderB], from: revB, to: revC },
    ],
  );
  assert.deepEqual(
    s2Status.folderEvidence.map(({ evidence }) => [
      evidence.folder,
      evidence.status,
      evidence.previousVersion,
      evidence.currentVersion,
      evidence.warningText,
    ]),
    [
      [folderA, "changed", revB, revA, s2A.notice.text],
      [folderB, "changed", revB, revC, s2B.notice.text],
    ],
  );
  const s2Html = renderNodes(s2Status.view.body);
  assert.deepEqual(extractHrefs(s2Html), [
    compareUrl(revB, revA),
    compareUrl(revB, revC),
  ]);
  assertLinksAreInert(s2Html);
  assert.match(
    s2Html,
    new RegExp(
      `Previous version: <code>${revB}</code>; current version: <code>${revA}</code>`,
    ),
  );
  assert.match(
    s2Html,
    new RegExp(
      `Previous version: <code>${revB}</code>; current version: <code>${revC}</code>`,
    ),
  );
  assert.deepEqual(s2Status.comparisons.unlinked, []);

  // Reversed presentation order keeps exact folder attribution, versions, and directions.
  const s2ReversedCompare = makeCompareRevisions(stage2Changed);
  const s2ReversedStatus = await buildNoticeSharedLinkFolderStatus({
    rows: [s2B.row, s2A.row],
    binding: { operation: "load", evidence: [s2B.evidence, s2A.evidence] },
    cacheRoot,
    compareRevisions: s2ReversedCompare.compareRevisions,
  });

  assert.deepEqual(
    s2ReversedStatus.comparisons.targets.map((t) => ({
      url: t.changesUrl,
      folders: t.members.map((m) => m.folder),
      from: t.previousVersion,
      to: t.currentVersion,
    })),
    [
      { url: compareUrl(revB, revC), folders: [folderB], from: revB, to: revC },
      { url: compareUrl(revB, revA), folders: [folderA], from: revB, to: revA },
    ],
  );
  assert.deepEqual(
    s2ReversedStatus.folderEvidence.map(({ evidence }) => [
      evidence.folder,
      evidence.previousVersion,
      evidence.currentVersion,
      evidence.changesUrl,
    ]),
    [
      [folderB, revB, revC, compareUrl(revB, revC)],
      [folderA, revB, revA, compareUrl(revB, revA)],
    ],
  );
  const s2RevHtml = renderNodes(s2ReversedStatus.view.body);
  assert.deepEqual(extractHrefs(s2RevHtml), [
    compareUrl(revB, revC),
    compareUrl(revB, revA),
  ]);
  assertLinksAreInert(s2RevHtml);

  // Stage 3: alpha returns to A -> B (the shared initial destination);
  // beta's B -> C folder-specific warning must remain distinct and intact.
  const s3Compare = makeCompareRevisions(stage3Changed);
  const s3Status = await buildNoticeSharedLinkFolderStatus({
    rows: [s3A.row, s2B.row],
    binding: { operation: "load", evidence: [s3A.evidence, s2B.evidence] },
    cacheRoot,
    compareRevisions: s3Compare.compareRevisions,
  });

  assert.deepEqual(
    s3Status.comparisons.targets.map((t) => ({
      url: t.changesUrl,
      folders: t.members.map((m) => m.folder),
    })),
    [
      { url: compareUrl(revA, revB), folders: [folderA] },
      { url: compareUrl(revB, revC), folders: [folderB] },
    ],
  );
  assert.deepEqual(
    s3Status.folderEvidence.map(({ evidence }) => [
      evidence.folder,
      evidence.status,
      evidence.changesUrl,
    ]),
    [
      [folderA, "changed", compareUrl(revA, revB)],
      [folderB, "changed", compareUrl(revB, revC)],
    ],
  );
  const s3Html = renderNodes(s3Status.view.body);
  assert.deepEqual(extractHrefs(s3Html), [
    compareUrl(revA, revB),
    compareUrl(revB, revC),
  ]);
  assertLinksAreInert(s3Html);

  // Reverted-version history across the full timeline (A -> B, B -> A, A -> B for alpha;
  // A -> B, B -> C for beta).
  const historyInputs = [
    { notice: s1A.notice, folder: folderA, repository: repo },
    { notice: s1B.notice, folder: folderB, repository: repo },
    { notice: s2A.notice, folder: folderA, repository: repo },
    { notice: s2B.notice, folder: folderB, repository: repo },
    { notice: s3A.notice, folder: folderA, repository: repo },
  ];
  const historySnapshot = structuredClone(historyInputs);
  const history = analyzeRevertedVersionHistory(historyInputs);

  assert.deepEqual(historyInputs, historySnapshot);
  assert.equal(history.entries.length, 5);
  assert.equal(history.gapCount, 0);
  assert.equal(history.returnedCount, 2);
  assert.equal(history.repeatedEdgeCount, 1);

  const [e0, e1, e2, e3, e4] = history.entries;
  assert.notEqual(e0.itemKey, e1.itemKey);

  // Alpha: initial (A -> B)
  assert.equal(e0.folder, folderA);
  assert.equal(e0.status, "initial");
  assert.equal(e0.previousVersion, revA);
  assert.equal(e0.currentVersion, revB);
  assert.equal(e0.changesUrl, compareUrl(revA, revB));

  // Beta: initial (A -> B)
  assert.equal(e1.folder, folderB);
  assert.equal(e1.status, "initial");
  assert.equal(e1.previousVersion, revA);
  assert.equal(e1.currentVersion, revB);
  assert.equal(e1.changesUrl, compareUrl(revA, revB));

  // Alpha: reverted to A (B -> A)
  assert.equal(e2.folder, folderA);
  assert.equal(e2.status, "returned-to-earlier-version");
  assert.equal(e2.previousVersion, revB);
  assert.equal(e2.currentVersion, revA);
  assert.equal(e2.changesUrl, compareUrl(revB, revA));
  assert.equal(e2.previousOccurrence?.index, 0);
  assert.equal(e2.previousOccurrence?.version, revA);
  assert.equal(e2.repeatedEdge, false);
  assert.match(e2.historyNote, new RegExp(revA));

  // Beta: forward change (B -> C), unaffected by alpha's revert
  assert.equal(e3.folder, folderB);
  assert.equal(e3.status, "new-version");
  assert.equal(e3.previousVersion, revB);
  assert.equal(e3.currentVersion, revC);
  assert.equal(e3.changesUrl, compareUrl(revB, revC));
  assert.equal(e3.previousOccurrence, null);
  assert.equal(e3.repeatedEdge, false);
  assert.match(e3.historyNote, new RegExp(revC));

  // Alpha: advances again (A -> B), repeating its own earlier edge only
  assert.equal(e4.folder, folderA);
  assert.equal(e4.status, "returned-to-earlier-version");
  assert.equal(e4.previousVersion, revA);
  assert.equal(e4.currentVersion, revB);
  assert.equal(e4.changesUrl, compareUrl(revA, revB));
  assert.equal(e4.repeatedEdge, true);
  assert.equal(e4.previousMatchingEdgeIndex, 0);
  assert.match(e4.historyNote, /also appeared at notice 1/i);

  const section = revertedVersionHistorySection(historyInputs);
  assert.ok(section !== null);
  const historyHtml = renderNodes([section]);
  assert.deepEqual(extractHrefs(historyHtml), [
    compareUrl(revA, revB),
    compareUrl(revA, revB),
    compareUrl(revB, revA),
    compareUrl(revB, revC),
    compareUrl(revA, revB),
  ]);
  assertLinksAreInert(historyHtml);
  assert.doesNotMatch(historyHtml, /<(?:form|button|input|select)\b/i);
  assert.deepEqual(
    accessibilityProblems({
      title: "Divergent version return history",
      body: [section],
      announcement: null,
    }),
    [],
  );

  // Alternate Stage 3: alpha advances forward to a new revision D after reverting to A.
  const forwardHistory = analyzeRevertedVersionHistory([
    { notice: s1A.notice, folder: folderA, repository: repo },
    { notice: s1B.notice, folder: folderB, repository: repo },
    { notice: s2A.notice, folder: folderA, repository: repo },
    { notice: s2B.notice, folder: folderB, repository: repo },
    { notice: s3AD.notice, folder: folderA, repository: repo },
  ]);
  assert.equal(forwardHistory.returnedCount, 1);
  assert.equal(forwardHistory.gapCount, 0);
  assert.equal(forwardHistory.repeatedEdgeCount, 0);
  assert.equal(forwardHistory.entries[4].folder, folderA);
  assert.equal(forwardHistory.entries[4].status, "new-version");
  assert.equal(forwardHistory.entries[4].previousVersion, revA);
  assert.equal(forwardHistory.entries[4].currentVersion, revD);
  assert.equal(forwardHistory.entries[4].changesUrl, compareUrl(revA, revD));

  // Reversed sibling presentation order inside history preserves exact attribution and counts.
  const reversedHistoryInputs = [
    { notice: s1B.notice, folder: folderB, repository: repo },
    { notice: s1A.notice, folder: folderA, repository: repo },
    { notice: s2B.notice, folder: folderB, repository: repo },
    { notice: s2A.notice, folder: folderA, repository: repo },
    { notice: s3A.notice, folder: folderA, repository: repo },
  ];
  const reversedHistory = analyzeRevertedVersionHistory(reversedHistoryInputs);
  assert.equal(reversedHistory.returnedCount, 2);
  assert.equal(reversedHistory.gapCount, 0);
  assert.equal(reversedHistory.repeatedEdgeCount, 1);
  assert.equal(reversedHistory.entries[2].folder, folderB);
  assert.equal(reversedHistory.entries[2].status, "new-version");
  assert.equal(reversedHistory.entries[3].folder, folderA);
  assert.equal(
    reversedHistory.entries[3].status,
    "returned-to-earlier-version",
  );
  assert.equal(reversedHistory.entries[3].previousOccurrence?.index, 1);
  assert.equal(reversedHistory.entries[4].folder, folderA);
  assert.equal(reversedHistory.entries[4].repeatedEdge, true);
  assert.equal(reversedHistory.entries[4].previousMatchingEdgeIndex, 1);

  const reversedSection = revertedVersionHistorySection(reversedHistoryInputs);
  assert.ok(reversedSection !== null);
  const reversedHtml = renderNodes([reversedSection]);
  assert.deepEqual(extractHrefs(reversedHtml), [
    compareUrl(revA, revB),
    compareUrl(revA, revB),
    compareUrl(revB, revC),
    compareUrl(revB, revA),
    compareUrl(revA, revB),
  ]);
  assertLinksAreInert(reversedHtml);

  // Original approval decisions remain soft warnings with no saved state or rule changes.
  for (const entry of [s1A, s1B, s2A, s2B, s3A, s3AD]) {
    assert.equal(entry.decision.outcome, "soft-warning");
    assert.equal(entry.decision.requiresHumanApproval, false);
  }
});
