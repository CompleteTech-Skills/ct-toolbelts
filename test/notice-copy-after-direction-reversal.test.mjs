import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { formatUpdateNoticeBatch } from "../packages/core/src/notice-batch-labels.ts";
import { groupSharedCommitNotices } from "../packages/picker/src/notice-shared-commit-groups.ts";
import {
  formatGroupedNoticeVersionCopyList,
  formatNoticeVersionCopy,
  formatNoticeVersionCopyList,
  noticeVersionCopyView,
} from "../packages/picker/src/notice-version-copy.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const repository = "github.com/example-org/sample-skills";
const sharedPrefix = "a1b2c3d4e5f6";
const commitA = `${sharedPrefix}${"1".repeat(28)}`;
const commitB = `${sharedPrefix}${"2".repeat(28)}`;

const toolOldFingerprint = `sha256:${"3".repeat(64)}`;
const toolNewFingerprint = `sha256:${"4".repeat(64)}`;

const softWarning = Object.freeze({
  outcome: "soft-warning",
  reason:
    "The approved item changed; updates remain covered with a soft warning.",
  requiresHumanApproval: false,
});

function skillNotice(name, previousCommit, currentCommit) {
  const notice = createUpdateNotice(softWarning, {
    kind: "skill",
    name,
    repository,
    previousCommit,
    currentCommit,
  });
  assert.ok(notice !== null);
  return notice;
}

function toolNotice() {
  const notice = createUpdateNotice(softWarning, {
    kind: "tool",
    name: "check_links",
    server: "site-tools",
    previousFingerprint: toolOldFingerprint,
    currentFingerprint: toolNewFingerprint,
    changedFields: ["description", "inputSchema"],
  });
  assert.ok(notice !== null);
  return notice;
}

function compareUrl(previousCommit, currentCommit) {
  return `https://${repository}/compare/${previousCommit}...${currentCommit}`;
}

function parseCopyBlocks(text) {
  if (text.length === 0) return [];
  return text.split("\n\n").map((block) => {
    const lines = block.split("\n");
    const fields = new Map();
    for (const line of lines.slice(1)) {
      const separator = line.indexOf(": ");
      assert.ok(separator > 0, `expected labeled line, got: ${line}`);
      fields.set(line.slice(0, separator), line.slice(separator + 2));
    }
    return { header: lines[0], fields };
  });
}

test("opposite-direction commits with matching short prefixes stay full and directional across a single-folder reversal", () => {
  assert.equal(commitA.length, 40);
  assert.equal(commitB.length, 40);
  assert.equal(commitA.slice(0, 12), commitB.slice(0, 12));
  assert.notEqual(commitA, commitB);

  const unrelatedTool = toolNotice();

  // First refresh: skills/alpha moves A -> B, skills/beta moves B -> A.
  const firstAlpha = skillNotice("site-check", commitA, commitB);
  const firstBeta = skillNotice("site-check", commitB, commitA);
  const firstEntries = [
    { folder: "skills/alpha", notice: firstAlpha },
    { folder: "skills/beta", notice: firstBeta },
    { folder: null, notice: unrelatedTool },
  ];
  const firstNotices = firstEntries.map((entry) => entry.notice);
  const firstSnapshot = firstNotices.map((notice) => JSON.stringify(notice));

  const firstBatch = formatUpdateNoticeBatch(firstNotices);
  assert.equal(firstBatch.length, 3);

  // Colliding 12-char prefixes must expand to full 40-char commit IDs.
  assert.equal(firstBatch[0].previousLabel, commitA);
  assert.equal(firstBatch[0].currentLabel, commitB);
  assert.equal(firstBatch[0].changesUrl, compareUrl(commitA, commitB));
  assert.ok(
    firstBatch[0].text.includes(`changed from ${commitA} to ${commitB}.`),
  );
  assert.ok(
    firstBatch[0].text.includes(`Changes: ${compareUrl(commitA, commitB)}`),
  );

  assert.equal(firstBatch[1].previousLabel, commitB);
  assert.equal(firstBatch[1].currentLabel, commitA);
  assert.equal(firstBatch[1].changesUrl, compareUrl(commitB, commitA));
  assert.ok(
    firstBatch[1].text.includes(`changed from ${commitB} to ${commitA}.`),
  );
  assert.ok(
    firstBatch[1].text.includes(`Changes: ${compareUrl(commitB, commitA)}`),
  );

  assert.equal(firstBatch[2].previousVersion, toolOldFingerprint);
  assert.equal(firstBatch[2].currentVersion, toolNewFingerprint);
  assert.equal(firstBatch[2].changesUrl, null);
  assert.deepEqual(firstBatch[2].changedFields, ["description", "inputSchema"]);

  // Single-item copy helpers preserve full old/new values and exact direction.
  const firstCopyList = formatNoticeVersionCopyList(firstBatch);
  const firstBlocks = parseCopyBlocks(firstCopyList);
  assert.equal(firstBlocks.length, 3);

  assert.equal(firstBlocks[0].header, "Comparison 1 of 3");
  assert.equal(firstBlocks[0].fields.get("Item"), "site-check (skill)");
  assert.equal(firstBlocks[0].fields.get("Previous version"), commitA);
  assert.equal(firstBlocks[0].fields.get("Current version"), commitB);
  assert.equal(
    firstBlocks[0].fields.get("Comparison link"),
    compareUrl(commitA, commitB),
  );

  assert.equal(firstBlocks[1].header, "Comparison 2 of 3");
  assert.equal(firstBlocks[1].fields.get("Item"), "site-check (skill)");
  assert.equal(firstBlocks[1].fields.get("Previous version"), commitB);
  assert.equal(firstBlocks[1].fields.get("Current version"), commitA);
  assert.equal(
    firstBlocks[1].fields.get("Comparison link"),
    compareUrl(commitB, commitA),
  );

  assert.equal(firstBlocks[2].header, "Comparison 3 of 3");
  assert.equal(firstBlocks[2].fields.get("Item"), "check_links (tool)");
  assert.equal(firstBlocks[2].fields.get("Server"), "site-tools");
  assert.equal(
    firstBlocks[2].fields.get("Previous version"),
    toolOldFingerprint,
  );
  assert.equal(
    firstBlocks[2].fields.get("Current version"),
    toolNewFingerprint,
  );
  assert.equal(
    firstBlocks[2].fields.get("Changed fields"),
    "description, inputSchema",
  );
  assert.equal(firstBlocks[2].fields.get("Comparison link"), "Not available.");

  // Grouped copy preserves separate folder attribution for opposite directions.
  const firstGrouped = groupSharedCommitNotices(firstEntries);
  assert.equal(firstGrouped.groups.length, 2);
  assert.equal(firstGrouped.individual.length, 1);

  const firstGroupedBlocks = parseCopyBlocks(
    formatGroupedNoticeVersionCopyList(firstGrouped),
  );
  assert.equal(firstGroupedBlocks.length, 3);
  assert.equal(firstGroupedBlocks[0].fields.get("Folder"), "skills/alpha");
  assert.equal(firstGroupedBlocks[0].fields.get("Previous version"), commitA);
  assert.equal(firstGroupedBlocks[0].fields.get("Current version"), commitB);
  assert.equal(
    firstGroupedBlocks[0].fields.get("Comparison link"),
    compareUrl(commitA, commitB),
  );
  assert.equal(firstGroupedBlocks[1].fields.get("Folder"), "skills/beta");
  assert.equal(firstGroupedBlocks[1].fields.get("Previous version"), commitB);
  assert.equal(firstGroupedBlocks[1].fields.get("Current version"), commitA);
  assert.equal(
    firstGroupedBlocks[1].fields.get("Comparison link"),
    compareUrl(commitB, commitA),
  );
  assert.equal(
    firstGroupedBlocks[2].fields.get("Folder"),
    "Not applicable (tool comparison).",
  );
  assert.equal(
    firstGroupedBlocks[2].fields.get("Previous version"),
    toolOldFingerprint,
  );
  assert.equal(
    firstGroupedBlocks[2].fields.get("Current version"),
    toolNewFingerprint,
  );

  // Second refresh: only skills/alpha reverses to B -> A; skills/beta stays B -> A.
  const secondAlpha = skillNotice("site-check", commitB, commitA);
  const secondBeta = skillNotice("site-check", commitB, commitA);
  const secondEntries = [
    { folder: "skills/alpha", notice: secondAlpha },
    { folder: "skills/beta", notice: secondBeta },
    { folder: null, notice: unrelatedTool },
  ];
  const secondNotices = secondEntries.map((entry) => entry.notice);
  const secondBatch = formatUpdateNoticeBatch(secondNotices);
  assert.equal(secondBatch.length, 3);

  for (const idx of [0, 1]) {
    assert.equal(secondBatch[idx].previousLabel, commitB);
    assert.equal(secondBatch[idx].currentLabel, commitA);
    assert.equal(secondBatch[idx].changesUrl, compareUrl(commitB, commitA));
    assert.ok(
      secondBatch[idx].text.includes(`changed from ${commitB} to ${commitA}.`),
    );
    assert.ok(
      secondBatch[idx].text.includes(
        `Changes: ${compareUrl(commitB, commitA)}`,
      ),
    );
  }

  const secondGrouped = groupSharedCommitNotices(secondEntries);
  assert.equal(secondGrouped.groups.length, 1);
  assert.equal(secondGrouped.groups[0].items.length, 2);
  assert.equal(secondGrouped.individual.length, 1);

  const secondGroupedBlocks = parseCopyBlocks(
    formatGroupedNoticeVersionCopyList(secondGrouped),
  );
  assert.equal(secondGroupedBlocks.length, 3);
  assert.deepEqual(
    secondGroupedBlocks.slice(0, 2).map((b) => b.fields.get("Folder")),
    ["skills/alpha", "skills/beta"],
  );
  for (const idx of [0, 1]) {
    assert.equal(
      secondGroupedBlocks[idx].fields.get("Previous version"),
      commitB,
    );
    assert.equal(
      secondGroupedBlocks[idx].fields.get("Current version"),
      commitA,
    );
    assert.equal(
      secondGroupedBlocks[idx].fields.get("Comparison link"),
      compareUrl(commitB, commitA),
    );
  }
  assert.equal(
    secondGroupedBlocks[2].fields.get("Previous version"),
    toolOldFingerprint,
  );
  assert.equal(
    secondGroupedBlocks[2].fields.get("Current version"),
    toolNewFingerprint,
  );
  assert.equal(
    secondGroupedBlocks[2].fields.get("Comparison link"),
    "Not available.",
  );

  // Read-only view exposes plain text only with no links, forms, clipboard, or approvals.
  const view = noticeVersionCopyView(secondBatch);
  assert.ok(view !== null);
  const html = renderNodes([view]);
  assert.match(html, /<pre>[\s\S]*<\/pre>/);
  assert.ok(html.includes(commitB));
  assert.ok(html.includes(commitA));
  assert.ok(html.includes(compareUrl(commitB, commitA)));
  assert.ok(html.includes(toolOldFingerprint));
  assert.ok(html.includes(toolNewFingerprint));
  assert.doesNotMatch(html, /<a\b|<form\b|<button\b|<input\b/i);
  assert.doesNotMatch(html, /clipboard|approve|accept/i);

  // Verify the single-item helper agrees with the batch entry for the reversed folder.
  const alphaSingleText = formatNoticeVersionCopy(secondBatch[0]);
  assert.ok(alphaSingleText.includes(`Previous version: ${commitB}`));
  assert.ok(alphaSingleText.includes(`Current version: ${commitA}`));
  assert.ok(
    alphaSingleText.includes(
      `Comparison link: ${compareUrl(commitB, commitA)}`,
    ),
  );

  // Earlier inputs remain unmutated.
  assert.deepEqual(
    firstNotices.map((notice) => JSON.stringify(notice)),
    firstSnapshot,
  );
});

test("non-warning decisions produce no actionable update notice or copy output", () => {
  const nonWarningDecisions = [
    {
      outcome: "allowed",
      reason: "The exact approved version matches.",
      requiresHumanApproval: false,
    },
    {
      outcome: "approval-required",
      reason: "This version differs from the exact approved version.",
      requiresHumanApproval: true,
    },
    {
      outcome: "paused",
      reason: "The security scan failed; the item is paused.",
      requiresHumanApproval: true,
    },
    {
      outcome: "unverified",
      reason: "Scan evidence is missing, ambiguous, or invalid.",
      requiresHumanApproval: true,
    },
  ];

  const skillItem = {
    kind: "skill",
    name: "site-check",
    repository,
    previousCommit: commitA,
    currentCommit: commitB,
  };
  const toolItem = {
    kind: "tool",
    name: "check_links",
    server: "site-tools",
    previousFingerprint: toolOldFingerprint,
    currentFingerprint: toolNewFingerprint,
    changedFields: ["description"],
  };

  const produced = [];
  for (const decision of nonWarningDecisions) {
    assert.equal(createUpdateNotice(decision, skillItem), null);
    assert.equal(createUpdateNotice(decision, toolItem), null);
    const maybeSkill = createUpdateNotice(decision, skillItem);
    const maybeTool = createUpdateNotice(decision, toolItem);
    if (maybeSkill !== null) produced.push(maybeSkill);
    if (maybeTool !== null) produced.push(maybeTool);
  }

  assert.deepEqual(formatUpdateNoticeBatch(produced), []);
  assert.equal(formatNoticeVersionCopyList(produced), "");
  assert.equal(
    formatGroupedNoticeVersionCopyList(groupSharedCommitNotices(produced)),
    "",
  );
  assert.equal(noticeVersionCopyView(produced), null);
});
