import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { groupSharedCommitNotices } from "../packages/picker/src/notice-shared-commit-groups.ts";
import { formatGroupedNoticeVersionCopyList } from "../packages/picker/src/notice-version-copy.ts";
import { el, renderNodes } from "../packages/picker/src/picker-view.ts";

const softWarning = {
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
};

function skill(name, previousCommit, currentCommit) {
  return createUpdateNotice(softWarning, {
    kind: "skill",
    name,
    repository: "acme/skills",
    previousCommit,
    currentCommit,
  });
}

function tool(name, server, previousHex, currentHex) {
  return createUpdateNotice(softWarning, {
    kind: "tool",
    name,
    server,
    previousFingerprint: `sha256:${previousHex}`,
    currentFingerprint: `sha256:${currentHex}`,
    changedFields: ["description"],
  });
}

test("formats every grouped comparison with its folder and full direction as inert text", () => {
  const oldVersion = "a".repeat(40);
  const newVersion = "b".repeat(40);
  const toolOld = "1".repeat(64);
  const toolNew = "2".repeat(64);
  const sameNameOne = skill("shared-name", oldVersion, newVersion);
  const sameNameTwo = skill("shared-name", oldVersion, newVersion);
  const reverse = skill("shared-name", newVersion, oldVersion);
  const unknown = skill("unknown-folder", newVersion, oldVersion);
  const unrelatedTool = tool("inspect", "ops-server", toolOld, toolNew);
  const grouped = groupSharedCommitNotices([
    { notice: sameNameOne, folder: "skills/one" },
    { notice: sameNameTwo, folder: "skills/two" },
    { notice: reverse, folder: "skills/one" },
    { notice: sameNameOne, folder: "skills/one" },
    { notice: unknown },
    unrelatedTool,
  ]);

  const text = formatGroupedNoticeVersionCopyList(grouped);
  assert.equal((text.match(/^Comparison \d+ of 6$/gm) ?? []).length, 6);
  assert.match(text, /Folder: skills\/one\nItem: shared-name \(skill\)/);
  assert.match(text, /Folder: skills\/two\nItem: shared-name \(skill\)/);
  assert.match(
    text,
    /Folder: Unattributed \(unknown folder\)\.\nItem: unknown-folder/,
  );
  assert.match(
    text,
    /Folder: Not applicable \(tool comparison\)\.\nItem: inspect \(tool\)/,
  );
  assert.ok(text.includes(`Previous version: ${oldVersion}`));
  assert.ok(text.includes(`Current version: ${newVersion}`));
  assert.ok(
    text.includes(
      `Previous version: ${newVersion}\nCurrent version: ${oldVersion}`,
    ),
  );
  assert.ok(text.includes(`Previous version: sha256:${toolOld}`));
  assert.ok(text.includes(`Current version: sha256:${toolNew}`));
  assert.equal(text.split("Item: shared-name (skill)").length - 1, 4);
  assert.ok(
    text.includes(
      `Folder: skills/one\nItem: shared-name (skill)\nPrevious version: ${newVersion}\nCurrent version: ${oldVersion}`,
    ),
  );

  const html = renderNodes([el("pre", {}, text)]);
  assert.match(html, /^<pre>[\s\S]*<\/pre>$/);
  assert.doesNotMatch(html, /<a\b|<button\b|<form\b/i);
  assert.ok(!html.includes("<a"));
});
