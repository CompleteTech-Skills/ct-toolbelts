import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { noticeBeltVersionComparisonSummary } from "../packages/picker/src/notice-belt-version-comparison.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const decision = {
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
};

function skillNotice(repository, name, previousCommit, currentCommit) {
  return createUpdateNotice(decision, {
    kind: "skill",
    name,
    repository,
    previousCommit,
    currentCommit,
  });
}

function toolNotice(name, server, previousHex, currentHex) {
  return createUpdateNotice(decision, {
    kind: "tool",
    name,
    server,
    previousFingerprint: `sha256:${previousHex}`,
    currentFingerprint: `sha256:${currentHex}`,
    changedFields: ["description"],
  });
}

test("groups repeated skills by their exact comparison link", () => {
  const previous = "a".repeat(40);
  const current = "b".repeat(40);
  const first = skillNotice("acme/skills", "review", previous, current);
  const second = skillNotice("acme/skills", "review", previous, current);
  const html = renderNodes([
    noticeBeltVersionComparisonSummary([first, second]),
  ]);

  assert.equal((html.match(/Repository:/g) ?? []).length, 1);
  assert.equal((html.match(/Previous version:/g) ?? []).length, 1);
  assert.equal((html.match(/Current version:/g) ?? []).length, 1);
  assert.equal((html.match(/<li>/g) ?? []).length, 3);
  assert.equal((html.match(/>review<\/li>/g) ?? []).length, 2);
  assert.equal((html.match(/<a\b/g) ?? []).length, 1);
  assert.ok(html.includes("github.com/acme/skills"));
  assert.ok(html.includes(first.changesUrl));
  assert.ok(html.includes(previous));
  assert.ok(html.includes(current));
});

test("keeps repositories and reversed revision pairs in separate groups", () => {
  const previous = "c".repeat(40);
  const current = "d".repeat(40);
  const notices = [
    skillNotice("acme/one", "same", previous, current),
    skillNotice("acme/two", "same", previous, current),
    skillNotice("acme/one", "same", current, previous),
  ];
  const html = renderNodes([noticeBeltVersionComparisonSummary(notices)]);

  assert.equal((html.match(/Repository:/g) ?? []).length, 3);
  assert.equal((html.match(/Previous version:/g) ?? []).length, 3);
  assert.equal((html.match(/Current version:/g) ?? []).length, 3);
  assert.equal((html.match(/<a\b/g) ?? []).length, 3);
  for (const notice of notices) assert.ok(html.includes(notice.changesUrl));
  assert.match(html, /github\.com\/acme\/one/);
  assert.match(html, /github\.com\/acme\/two/);
});

test("keeps unique skill comparisons grouped and preserves tool notices", () => {
  const unchanged = skillNotice(
    "acme/skills",
    "single",
    "e".repeat(40),
    "f".repeat(40),
  );
  const tool = toolNotice("check", "server-a", "1".repeat(64), "2".repeat(64));
  const html = renderNodes([
    noticeBeltVersionComparisonSummary([unchanged, tool]),
  ]);

  assert.equal((html.match(/<li>/g) ?? []).length, 3);
  assert.equal((html.match(/<a\b/g) ?? []).length, 1);
  assert.match(html, /Repository: github\.com\/acme\/skills/);
  assert.ok(html.includes(unchanged.previousVersion));
  assert.ok(html.includes(unchanged.currentVersion));
  assert.match(html, /tool: check on server server-a/);
  assert.match(html, /Changed fields: description/);
  assert.ok(html.includes(tool.text));
});

test("returns no summary for an empty input", () => {
  assert.equal(noticeBeltVersionComparisonSummary([]), null);
});
