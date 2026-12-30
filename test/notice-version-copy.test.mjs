import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import {
  formatNoticeVersionCopy,
  formatNoticeVersionCopyList,
  noticeVersionCopyView,
} from "../packages/picker/src/notice-version-copy.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const softWarning = {
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
};

function makeSkill(repository, name, previousCommit, currentCommit) {
  return createUpdateNotice(softWarning, {
    kind: "skill",
    name,
    repository,
    previousCommit,
    currentCommit,
  });
}

function makeTool(
  name,
  server,
  previousHex,
  currentHex,
  changedFields = undefined,
) {
  return createUpdateNotice(softWarning, {
    kind: "tool",
    name,
    server,
    previousFingerprint: `sha256:${previousHex}`,
    currentFingerprint: `sha256:${currentHex}`,
    ...(changedFields === undefined ? {} : { changedFields }),
  });
}

function parseBlocks(text) {
  if (text.length === 0) return [];
  return text.split("\n\n").map((block) => block.split("\n"));
}

test("preserves full long identifiers even when abbreviated 12-char prefixes match", () => {
  const sharedCommitPrefix = "abcdef012345";
  const oldCommit = `${sharedCommitPrefix}${"1".repeat(52)}`;
  const newCommit = `${sharedCommitPrefix}${"2".repeat(52)}`;
  assert.equal(oldCommit.slice(0, 12), newCommit.slice(0, 12));
  assert.equal(oldCommit.length, 64);

  const skill = makeSkill("acme/skills", "deploy-check", oldCommit, newCommit);
  const skillText = formatNoticeVersionCopy(skill);
  assert.ok(skillText.includes(`Previous version: ${oldCommit}`));
  assert.ok(skillText.includes(`Current version: ${newCommit}`));
  assert.ok(skillText.includes(`Comparison link: ${skill.changesUrl}`));

  const sharedFpPrefix = "0123456789ab";
  const oldHex = `${sharedFpPrefix}${"a".repeat(52)}`;
  const newHex = `${sharedFpPrefix}${"b".repeat(52)}`;
  const tool = makeTool("inspect", "ops-server", oldHex, newHex, [
    "description",
    "inputSchema",
  ]);
  const toolText = formatNoticeVersionCopy(tool);
  assert.ok(toolText.includes(`Server: ops-server`));
  assert.ok(toolText.includes(`Previous version: sha256:${oldHex}`));
  assert.ok(toolText.includes(`Current version: sha256:${newHex}`));
  assert.ok(toolText.includes("Changed fields: description, inputSchema"));
  assert.ok(toolText.includes("Comparison link: Not available."));
});

test("mixed review keeps reversed transitions, missing optional details, long ids, and repeated names separate", () => {
  const sharedPrefix = "deadbeef0123";
  const commitA = `${sharedPrefix}${"0".repeat(28)}`;
  const commitB = `${sharedPrefix}${"f".repeat(28)}`;
  const fpOld = `${"1".repeat(12)}${"3".repeat(52)}`;
  const fpNew = `${"1".repeat(12)}${"4".repeat(52)}`;

  const forwardSkill = makeSkill("acme/one", "review", commitA, commitB);
  const reversedSkill = makeSkill("acme/one", "review", commitB, commitA);
  const toolWithFields = makeTool("review", "alpha-mcp", fpOld, fpNew, [
    "description",
    "outputSchema",
  ]);
  const toolWithoutFields = makeTool("review", "beta-mcp", fpOld, fpNew);
  const toolMissingOptional = {
    kind: "tool",
    name: "review",
    server: null,
    previousVersion: `sha256:${fpNew}`,
    currentVersion: `sha256:${fpOld}`,
    changesUrl: null,
    changedFields: [],
    text: "review changed.",
  };

  const notices = [
    forwardSkill,
    reversedSkill,
    toolWithFields,
    toolWithoutFields,
    toolMissingOptional,
  ];
  const snapshot = notices.map((notice) => JSON.stringify(notice));
  const text = formatNoticeVersionCopyList(notices);
  const blocks = parseBlocks(text);

  assert.equal(blocks.length, 5);
  assert.equal(blocks[0][0], "Comparison 1 of 5");
  assert.ok(blocks[0].includes("Item: review (skill)"));
  assert.ok(blocks[0].includes(`Previous version: ${commitA}`));
  assert.ok(blocks[0].includes(`Current version: ${commitB}`));
  assert.ok(blocks[0].includes(`Comparison link: ${forwardSkill.changesUrl}`));

  assert.equal(blocks[1][0], "Comparison 2 of 5");
  assert.ok(blocks[1].includes("Item: review (skill)"));
  assert.ok(blocks[1].includes(`Previous version: ${commitB}`));
  assert.ok(blocks[1].includes(`Current version: ${commitA}`));
  assert.ok(blocks[1].includes(`Comparison link: ${reversedSkill.changesUrl}`));

  assert.equal(blocks[2][0], "Comparison 3 of 5");
  assert.ok(blocks[2].includes("Item: review (tool)"));
  assert.ok(blocks[2].includes("Server: alpha-mcp"));
  assert.ok(blocks[2].includes(`Previous version: sha256:${fpOld}`));
  assert.ok(blocks[2].includes(`Current version: sha256:${fpNew}`));
  assert.ok(blocks[2].includes("Changed fields: description, outputSchema"));
  assert.ok(blocks[2].includes("Comparison link: Not available."));

  assert.equal(blocks[3][0], "Comparison 4 of 5");
  assert.ok(blocks[3].includes("Item: review (tool)"));
  assert.ok(blocks[3].includes("Server: beta-mcp"));
  assert.ok(
    blocks[3].includes(
      "Changed fields: None provided (no comparison available).",
    ),
  );
  assert.ok(blocks[3].includes("Comparison link: Not available."));

  assert.equal(blocks[4][0], "Comparison 5 of 5");
  assert.ok(blocks[4].includes("Item: review (tool)"));
  assert.ok(blocks[4].includes("Server: Not provided."));
  assert.ok(blocks[4].includes(`Previous version: sha256:${fpNew}`));
  assert.ok(blocks[4].includes(`Current version: sha256:${fpOld}`));
  assert.ok(
    blocks[4].includes(
      "Changed fields: None provided (no comparison available).",
    ),
  );
  assert.ok(blocks[4].includes("Comparison link: Not available."));

  // Verify inputs were not mutated.
  assert.deepEqual(
    notices.map((notice) => JSON.stringify(notice)),
    snapshot,
  );
});

test("does not turn a missing comparison or identical versions into a claimed change", () => {
  const missingSkillLink = {
    kind: "skill",
    name: "audit",
    server: null,
    previousVersion: "a".repeat(40),
    currentVersion: "b".repeat(40),
    changesUrl: null,
    changedFields: [],
    text: "audit",
  };
  const missingText = formatNoticeVersionCopy(missingSkillLink);
  assert.ok(missingText.includes("Comparison link: Not available."));
  assert.doesNotMatch(missingText, /\bchanged from\b/i);

  const sameVersionTool = {
    kind: "tool",
    name: "check",
    server: "local-server",
    previousVersion: `sha256:${"c".repeat(64)}`,
    currentVersion: `sha256:${"c".repeat(64)}`,
    changesUrl: null,
    changedFields: [],
    text: "check",
  };
  const sameText = formatNoticeVersionCopy(sameVersionTool);
  assert.ok(
    sameText.includes("Comparison status: No version difference reported."),
  );
  assert.ok(
    sameText.includes(
      "Changed fields: None provided (no comparison available).",
    ),
  );
  assert.doesNotMatch(sameText, /\bchanged from\b/i);
});

test("includes a tool comparison link when provided and sanitizes unsafe control characters", () => {
  const toolWithLink = {
    kind: "tool",
    name: "lint\nItem: spoofed (skill)",
    server: "ci\rserver\u202e",
    previousVersion: `sha256:${"4".repeat(64)}`,
    currentVersion: `sha256:${"5".repeat(64)}`,
    changesUrl: "https://github.com/acme/tools/compare/v1...v2",
    changedFields: ["description\nfake", "   ", ""],
    text: "lint",
  };
  const lines = formatNoticeVersionCopy(toolWithLink).split("\n");
  assert.equal(lines.length, 6);
  assert.equal(lines[0], "Item: lint Item: spoofed (skill) (tool)");
  assert.equal(lines[1], "Server: ci server");
  assert.equal(lines[4], "Changed fields: description fake");
  assert.equal(
    lines[5],
    "Comparison link: https://github.com/acme/tools/compare/v1...v2",
  );
});

test("renders readable plain text without links, forms, clipboard, or approval actions", () => {
  const skill = makeSkill(
    "acme/skills",
    "verify",
    "1".repeat(40),
    "2".repeat(40),
  );
  const view = noticeVersionCopyView([skill]);
  assert.ok(view !== null);

  const html = renderNodes([view]);
  assert.match(html, /<pre>[\s\S]*<\/pre>/);
  assert.ok(html.includes(skill.previousVersion));
  assert.ok(html.includes(skill.currentVersion));
  assert.ok(html.includes(skill.changesUrl));
  assert.doesNotMatch(html, /<a\b/i);
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /<input\b/i);
  assert.doesNotMatch(html, /clipboard|approve|accept/i);
});

test("handles null, undefined, and empty inputs cleanly", () => {
  assert.equal(formatNoticeVersionCopyList(undefined), "");
  assert.equal(formatNoticeVersionCopyList(null), "");
  assert.equal(formatNoticeVersionCopyList([]), "");
  assert.equal(noticeVersionCopyView(undefined), null);
  assert.equal(noticeVersionCopyView(null), null);
  assert.equal(noticeVersionCopyView([]), null);
});
