import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import {
  buildDistinctComparisonTargets,
  distinctComparisonTargetsSection,
  distinctComparisonTargetsView,
} from "../packages/picker/src/notice-distinct-comparison-targets.ts";
import {
  analyzeRevertedVersionHistory,
  revertedVersionHistorySection,
} from "../packages/picker/src/notice-reverted-version-history.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const sharedCommitPrefix = "abcdef012345";
const commitA = `${sharedCommitPrefix}${"0".repeat(27)}1`;
const commitB = `${sharedCommitPrefix}${"0".repeat(27)}2`;

const sharedToolPrefix = "1234567890ab";
const toolPrev = `sha256:${sharedToolPrefix}${"0".repeat(51)}1`;
const toolCurr = `sha256:${sharedToolPrefix}${"0".repeat(51)}2`;

const repo = "github.com/example-org/shared-skills";
const folderAlpha = "skills/alpha";
const folderBeta = "skills/beta";
const forwardUrl = `https://${repo}/compare/${commitA}...${commitB}`;
const reverseUrl = `https://${repo}/compare/${commitB}...${commitA}`;

const softWarning = Object.freeze({
  outcome: "soft-warning",
  reason:
    "The approved item changed; updates remain covered with a soft warning.",
  requiresHumanApproval: false,
});

const allowedDecision = Object.freeze({
  outcome: "allowed",
  reason: "Already approved at this version.",
  requiresHumanApproval: false,
});

function skillIdentity(path) {
  return Object.freeze({ kind: "skill", repo, path });
}

function toolIdentity(server, name) {
  return Object.freeze({ kind: "tool", server, name });
}

function rowId(identity) {
  return identity.kind === "skill"
    ? JSON.stringify(["skill", identity.repo, identity.path])
    : JSON.stringify(["tool", identity.server, identity.name]);
}

function makeFacts(itemId, currentVersion, approvedVersion) {
  return Object.freeze({
    operation: "load",
    scope: "belt",
    scopeId: "belt:reversion-demo",
    setting: "one-time-plus-updates",
    itemId,
    currentVersion,
    isNewItem: false,
    scan: "passed",
    evidence: Object.freeze({
      valid: true,
      scope: "belt",
      scopeId: "belt:reversion-demo",
      setting: "one-time-plus-updates",
      operations: Object.freeze(["load"]),
      itemId,
      approvedVersion,
    }),
  });
}

function makeSkillEvidence(path, name, previousCommit, currentCommit) {
  const identity = skillIdentity(path);
  const itemId = `${repo}/${path}`;
  return Object.freeze({
    identity,
    facts: makeFacts(itemId, currentCommit, previousCommit),
    item: Object.freeze({
      kind: "skill",
      itemId,
      name,
      repository: repo,
      currentCommit,
    }),
  });
}

function makeToolEvidence(
  server,
  name,
  previousFingerprint,
  currentFingerprint,
  changedFields = [],
) {
  const identity = toolIdentity(server, name);
  const itemId = `${server}/${name}`;
  return Object.freeze({
    identity,
    facts: makeFacts(itemId, currentFingerprint, previousFingerprint),
    item: Object.freeze({
      kind: "tool",
      itemId,
      name,
      server,
      currentFingerprint,
      changedFields: Object.freeze([...changedFields]),
    }),
  });
}

function makeRow(identity, name, version, decision = softWarning) {
  return Object.freeze({
    id: rowId(identity),
    kind: identity.kind,
    name,
    version,
    decision,
  });
}

function makeSkillNotice(name, previousCommit, currentCommit) {
  const notice = createUpdateNotice(softWarning, {
    kind: "skill",
    name,
    repository: repo,
    previousCommit,
    currentCommit,
  });
  assert.notEqual(notice, null);
  return notice;
}

function makeToolNotice(
  server,
  name,
  previousFingerprint,
  currentFingerprint,
  changedFields = [],
) {
  const notice = createUpdateNotice(softWarning, {
    kind: "tool",
    name,
    server,
    previousFingerprint,
    currentFingerprint,
    changedFields,
  });
  assert.notEqual(notice, null);
  return notice;
}

function extractLinks(html) {
  return [...html.matchAll(/<a ([^>]+)>([\s\S]*?)<\/a>/g)].map((match) => ({
    href: match[1].match(/href="([^"]+)"/)?.[1] ?? null,
    ariaLabel: match[1].match(/aria-label="([^"]+)"/)?.[1] ?? null,
    text: match[2],
  }));
}

function assertValidCompareTextUrl(url) {
  assert.equal(typeof url, "string");
  assert.match(
    url,
    /^https:\/\/github\.com\/example-org\/shared-skills\/compare\/[0-9a-f]{40}\.\.\.[0-9a-f]{40}$/,
  );
}

test("two skills moving forward share one comparison link while keeping separate history entries and tool fallback", () => {
  const alphaId = skillIdentity(folderAlpha);
  const betaId = skillIdentity(folderBeta);
  const toolId = toolIdentity("local-tools", "inspect-files");

  const rows = Object.freeze([
    makeRow(alphaId, "alpha-skill", commitB),
    makeRow(betaId, "beta-skill", commitB),
    makeRow(toolId, "inspect-files", toolCurr),
  ]);
  const binding = Object.freeze({
    operation: "load",
    evidence: Object.freeze([
      makeSkillEvidence(folderAlpha, "alpha-skill", commitA, commitB),
      makeSkillEvidence(folderBeta, "beta-skill", commitA, commitB),
      makeToolEvidence("local-tools", "inspect-files", toolPrev, toolCurr, [
        "description",
      ]),
    ]),
  });

  const targetsResult = buildDistinctComparisonTargets(rows, binding);
  assert.equal(targetsResult.targets.length, 1);
  assert.equal(targetsResult.targets[0].changesUrl, forwardUrl);
  assert.equal(targetsResult.targets[0].members.length, 2);
  assert.deepEqual(
    targetsResult.targets[0].members.map((member) => [
      member.name,
      member.folder,
    ]),
    [
      ["alpha-skill", folderAlpha],
      ["beta-skill", folderBeta],
    ],
  );

  assert.equal(targetsResult.notices.length, 3);
  assert.equal(targetsResult.notices[0].targetNumber, 1);
  assert.equal(targetsResult.notices[1].targetNumber, 1);
  assert.equal(
    targetsResult.notices[0].targetKey,
    targetsResult.notices[1].targetKey,
  );
  assert.equal(targetsResult.unlinked.length, 1);
  assert.equal(targetsResult.unlinked[0].kind, "tool");
  assert.equal(targetsResult.unlinked[0].name, "inspect-files");
  assert.equal(targetsResult.unlinked[0].server, "local-tools");
  assert.equal(targetsResult.unlinked[0].changesUrl, null);
  assert.equal(targetsResult.unlinked[0].previousVersion, toolPrev);
  assert.equal(targetsResult.unlinked[0].currentVersion, toolCurr);
  assert.deepEqual(targetsResult.unlinked[0].changedFields, ["description"]);

  const historyInput = Object.freeze([
    Object.freeze({
      notice: makeSkillNotice("alpha-skill", commitA, commitB),
      folder: folderAlpha,
    }),
    Object.freeze({
      notice: makeSkillNotice("beta-skill", commitA, commitB),
      folder: folderBeta,
    }),
    Object.freeze({
      notice: makeToolNotice(
        "local-tools",
        "inspect-files",
        toolPrev,
        toolCurr,
        ["description"],
      ),
    }),
  ]);
  const history = analyzeRevertedVersionHistory(historyInput);
  assert.equal(history.entries.length, 3);
  assert.equal(history.returnedCount, 0);
  assert.equal(history.gapCount, 0);
  assert.equal(history.repeatedEdgeCount, 0);
  assert.notEqual(history.entries[0].itemKey, history.entries[1].itemKey);
  assert.equal(history.entries[0].changesUrl, forwardUrl);
  assert.equal(history.entries[1].changesUrl, forwardUrl);
  assert.equal(history.entries[2].changesUrl, null);

  const distinctHtml = renderNodes([
    distinctComparisonTargetsSection(rows, binding),
  ]);
  const distinctLinks = extractLinks(distinctHtml);
  assert.equal(distinctLinks.length, 1);
  assertValidCompareTextUrl(distinctLinks[0].href);
  assert.equal(distinctLinks[0].href, forwardUrl);
  assert.match(distinctHtml, /No comparison is available\./);
  assert.match(distinctHtml, /Changed fields: description\./);

  const historyHtml = renderNodes([
    revertedVersionHistorySection(historyInput),
  ]);
  const historyLinks = extractLinks(historyHtml);
  assert.equal(historyLinks.length, 2);
  for (const link of historyLinks) {
    assertValidCompareTextUrl(link.href);
    assert.equal(link.href, forwardUrl);
  }
  assert.match(historyHtml, /Changed fields: description\./);
});

test("reversing only one skill splits comparison links into forward and reverse directions", () => {
  const historyInput = Object.freeze([
    Object.freeze({
      notice: makeSkillNotice("alpha-skill", commitA, commitB),
      folder: folderAlpha,
    }),
    Object.freeze({
      notice: makeSkillNotice("beta-skill", commitA, commitB),
      folder: folderBeta,
    }),
    Object.freeze({
      notice: makeSkillNotice("alpha-skill", commitB, commitA),
      folder: folderAlpha,
    }),
    Object.freeze({
      notice: makeToolNotice(
        "local-tools",
        "inspect-files",
        toolPrev,
        toolCurr,
        ["description"],
      ),
    }),
  ]);

  const history = analyzeRevertedVersionHistory(historyInput);
  assert.equal(history.entries.length, 4);
  assert.equal(history.returnedCount, 1);
  assert.equal(history.gapCount, 0);
  assert.equal(history.repeatedEdgeCount, 0);

  assert.equal(history.entries[0].status, "initial");
  assert.equal(history.entries[0].changesUrl, forwardUrl);
  assert.equal(history.entries[1].status, "initial");
  assert.equal(history.entries[1].changesUrl, forwardUrl);
  assert.equal(history.entries[2].status, "returned-to-earlier-version");
  assert.equal(history.entries[2].previousOccurrence?.index, 0);
  assert.equal(history.entries[2].previousOccurrence?.role, "previousVersion");
  assert.equal(history.entries[2].changesUrl, reverseUrl);
  assert.equal(history.entries[3].status, "initial");
  assert.equal(history.entries[3].changesUrl, null);

  const alphaId = skillIdentity(folderAlpha);
  const betaId = skillIdentity(folderBeta);
  const toolId = toolIdentity("local-tools", "inspect-files");

  const currentRows = Object.freeze([
    makeRow(alphaId, "alpha-skill", commitA),
    makeRow(betaId, "beta-skill", commitB),
    makeRow(toolId, "inspect-files", toolCurr),
  ]);
  const currentBinding = Object.freeze({
    operation: "load",
    evidence: Object.freeze([
      makeSkillEvidence(folderAlpha, "alpha-skill", commitB, commitA),
      makeSkillEvidence(folderBeta, "beta-skill", commitA, commitB),
      makeToolEvidence("local-tools", "inspect-files", toolPrev, toolCurr, [
        "description",
      ]),
    ]),
  });

  const targetsResult = buildDistinctComparisonTargets(
    currentRows,
    currentBinding,
  );
  assert.equal(targetsResult.targets.length, 2);
  assert.equal(targetsResult.targets[0].changesUrl, reverseUrl);
  assert.deepEqual(
    targetsResult.targets[0].members.map((member) => member.name),
    ["alpha-skill"],
  );
  assert.equal(targetsResult.targets[1].changesUrl, forwardUrl);
  assert.deepEqual(
    targetsResult.targets[1].members.map((member) => member.name),
    ["beta-skill"],
  );
  assert.notEqual(
    targetsResult.notices[0].targetKey,
    targetsResult.notices[1].targetKey,
  );
  assert.equal(targetsResult.unlinked.length, 1);
  assert.equal(targetsResult.unlinked[0].changesUrl, null);

  const links = extractLinks(
    renderNodes([
      distinctComparisonTargetsSection(currentRows, currentBinding),
    ]),
  );
  assert.deepEqual(
    links.map((link) => link.href),
    [reverseUrl, forwardUrl],
  );
  for (const link of links) {
    assertValidCompareTextUrl(link.href);
  }
});

test("repeating an earlier update reconciles back to the shared forward target and records the repeated edge", () => {
  const historyInput = Object.freeze([
    Object.freeze({
      notice: makeSkillNotice("alpha-skill", commitA, commitB),
      folder: folderAlpha,
    }),
    Object.freeze({
      notice: makeSkillNotice("beta-skill", commitA, commitB),
      folder: folderBeta,
    }),
    Object.freeze({
      notice: makeSkillNotice("alpha-skill", commitB, commitA),
      folder: folderAlpha,
    }),
    Object.freeze({
      notice: makeSkillNotice("alpha-skill", commitA, commitB),
      folder: folderAlpha,
    }),
    Object.freeze({
      notice: makeToolNotice(
        "local-tools",
        "inspect-files",
        toolPrev,
        toolCurr,
      ),
    }),
  ]);

  const history = analyzeRevertedVersionHistory(historyInput);
  assert.equal(history.entries.length, 5);
  assert.equal(history.returnedCount, 2);
  assert.equal(history.gapCount, 0);
  assert.equal(history.repeatedEdgeCount, 1);

  const repeatedEntry = history.entries[3];
  assert.equal(repeatedEntry.status, "returned-to-earlier-version");
  assert.equal(repeatedEntry.repeatedEdge, true);
  assert.equal(repeatedEntry.previousMatchingEdgeIndex, 0);
  assert.equal(repeatedEntry.changesUrl, forwardUrl);
  assert.match(
    repeatedEntry.historyNote,
    new RegExp(
      `Exact transition ${commitA} to ${commitB} also appeared at notice 1\\.`,
    ),
  );

  // Across history, forward rows share forwardUrl and only the reversal uses reverseUrl.
  const skillUrls = history.entries
    .filter((entry) => entry.kind === "skill")
    .map((entry) => entry.changesUrl);
  assert.deepEqual(skillUrls, [forwardUrl, forwardUrl, reverseUrl, forwardUrl]);

  // Beta was never reversed and stays at its initial forward entry.
  assert.equal(history.entries[1].status, "initial");
  assert.equal(history.entries[1].repeatedEdge, false);
  assert.equal(history.entries[1].hasGapBefore, false);

  // Tool with no changedFields preserves its no-comparison fallback.
  assert.equal(history.entries[4].changesUrl, null);
  assert.match(history.entries[4].notice.text, /No comparison is available\.$/);

  const alphaId = skillIdentity(folderAlpha);
  const betaId = skillIdentity(folderBeta);
  const toolId = toolIdentity("local-tools", "inspect-files");
  const rowsAfterRepeat = Object.freeze([
    makeRow(alphaId, "alpha-skill", commitB),
    makeRow(betaId, "beta-skill", commitB),
    makeRow(toolId, "inspect-files", toolCurr),
  ]);
  const bindingAfterRepeat = Object.freeze({
    operation: "load",
    evidence: Object.freeze([
      makeSkillEvidence(folderAlpha, "alpha-skill", commitA, commitB),
      makeSkillEvidence(folderBeta, "beta-skill", commitA, commitB),
      makeToolEvidence("local-tools", "inspect-files", toolPrev, toolCurr),
    ]),
  });

  const reconciled = buildDistinctComparisonTargets(
    rowsAfterRepeat,
    bindingAfterRepeat,
  );
  assert.equal(reconciled.targets.length, 1);
  assert.equal(reconciled.targets[0].changesUrl, forwardUrl);
  assert.equal(reconciled.targets[0].members.length, 2);
  assert.equal(reconciled.unlinked.length, 1);
  assert.equal(reconciled.unlinked[0].changesUrl, null);

  const distinctHtml = renderNodes([
    distinctComparisonTargetsSection(rowsAfterRepeat, bindingAfterRepeat),
  ]);
  assert.match(distinctHtml, /No comparison is available\./);
  assert.equal(extractLinks(distinctHtml).length, 1);
});

test("colliding abbreviated identifiers retain full versions and item names in both views", () => {
  assert.equal(commitA.slice(0, 12), commitB.slice(0, 12));
  assert.equal(toolPrev.slice(0, 19), toolCurr.slice(0, 19));

  const alphaId = skillIdentity(folderAlpha);
  const betaId = skillIdentity(folderBeta);
  const toolId = toolIdentity("local-tools", "inspect-files");

  const rows = Object.freeze([
    makeRow(alphaId, "alpha-skill", commitA),
    makeRow(betaId, "beta-skill", commitB),
    makeRow(toolId, "inspect-files", toolCurr),
  ]);
  const binding = Object.freeze({
    operation: "load",
    evidence: Object.freeze([
      makeSkillEvidence(folderAlpha, "alpha-skill", commitB, commitA),
      makeSkillEvidence(folderBeta, "beta-skill", commitA, commitB),
      makeToolEvidence("local-tools", "inspect-files", toolPrev, toolCurr),
    ]),
  });

  const view = distinctComparisonTargetsView(rows, binding);
  assert.equal(view.announcement, "2 distinct comparison links available.");
  const distinctHtml = renderNodes(view.body);
  const distinctLinks = extractLinks(distinctHtml);
  assert.equal(distinctLinks.length, 2);
  assert.match(distinctLinks[0].ariaLabel ?? "", new RegExp(commitB));
  assert.match(distinctLinks[0].ariaLabel ?? "", new RegExp(commitA));
  assert.match(distinctLinks[1].ariaLabel ?? "", new RegExp(commitA));
  assert.match(distinctLinks[1].ariaLabel ?? "", new RegExp(commitB));

  assert.match(distinctHtml, /alpha-skill/);
  assert.match(distinctHtml, /beta-skill/);
  assert.match(distinctHtml, /inspect-files on server local-tools/);
  assert.match(distinctHtml, new RegExp(toolPrev));
  assert.match(distinctHtml, new RegExp(toolCurr));
  assert.match(distinctHtml, /No comparison is available\./);

  const historyInput = Object.freeze([
    Object.freeze({
      notice: makeSkillNotice("alpha-skill", commitB, commitA),
      folder: folderAlpha,
    }),
    Object.freeze({
      notice: makeSkillNotice("beta-skill", commitA, commitB),
      folder: folderBeta,
    }),
    Object.freeze({
      notice: makeToolNotice(
        "local-tools",
        "inspect-files",
        toolPrev,
        toolCurr,
      ),
    }),
  ]);
  const historyHtml = renderNodes([
    revertedVersionHistorySection(historyInput),
  ]);
  const historyLinks = extractLinks(historyHtml);
  assert.equal(historyLinks.length, 2);
  for (const link of historyLinks) {
    assertValidCompareTextUrl(link.href);
    assert.match(link.ariaLabel ?? "", new RegExp(commitA));
    assert.match(link.ariaLabel ?? "", new RegExp(commitB));
  }
  assert.match(historyHtml, /alpha-skill/);
  assert.match(historyHtml, /beta-skill/);
  assert.match(historyHtml, /inspect-files on server local-tools/);
  assert.match(historyHtml, new RegExp(toolPrev));
  assert.match(historyHtml, new RegExp(toolCurr));
  assert.match(historyHtml, /No comparison is available\./);
});

test("approval decisions are preserved and non-warning rows are excluded without mutating inputs", () => {
  const alphaId = skillIdentity(folderAlpha);
  const unchangedId = skillIdentity("skills/unchanged");
  const rows = Object.freeze([
    makeRow(alphaId, "alpha-skill", commitB, softWarning),
    makeRow(unchangedId, "unchanged-skill", commitA, allowedDecision),
  ]);
  const binding = Object.freeze({
    operation: "load",
    evidence: Object.freeze([
      makeSkillEvidence(folderAlpha, "alpha-skill", commitA, commitB),
    ]),
  });

  const result = buildDistinctComparisonTargets(rows, binding);
  assert.equal(result.targets.length, 1);
  assert.equal(result.notices.length, 1);
  assert.equal(result.notices[0].decision, softWarning);
  assert.equal(rows[0].decision, softWarning);
  assert.equal(rows[1].decision, allowedDecision);
});
