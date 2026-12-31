import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { formatUpdateNoticeBatch } from "../packages/core/src/notice-batch-labels.ts";

function skillNotice(name, repository, previousVersion, currentVersion) {
  const decision = decideApproval({
    operation: "load",
    scope: "skill",
    scopeId: `skill:${name}`,
    setting: "one-time-plus-updates",
    itemId: `skill:${name}`,
    currentVersion,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "skill",
      scopeId: `skill:${name}`,
      setting: "one-time-plus-updates",
      operations: ["download", "load"],
      itemId: `skill:${name}`,
      approvedVersion: previousVersion,
    },
  });
  const notice = createUpdateNotice(decision, {
    kind: "skill",
    name,
    repository,
    previousCommit: previousVersion,
    currentCommit: currentVersion,
  });
  assert.ok(notice);
  return notice;
}

function toolNotice(
  name,
  server,
  previousFingerprint,
  currentFingerprint,
  changedFields = ["description"],
) {
  const decision = decideApproval({
    operation: "load",
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "one-time-plus-updates",
    itemId: `tool:${name}`,
    currentVersion: currentFingerprint,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:alpha",
      setting: "one-time-plus-updates",
      operations: ["download", "load"],
      itemId: `tool:${name}`,
      approvedVersion: previousFingerprint,
    },
  });
  const notice = createUpdateNotice(decision, {
    kind: "tool",
    name,
    server,
    previousFingerprint,
    currentFingerprint,
    changedFields,
  });
  assert.ok(notice);
  return notice;
}

test("empty batch returns a frozen empty array", () => {
  const result = formatUpdateNoticeBatch([]);
  assert.deepEqual(result, []);
  assert.equal(Object.isFrozen(result), true);
});

test("non-colliding notices keep 12-character abbreviated labels matching createUpdateNotice", () => {
  const skill = skillNotice(
    "writer",
    "CompleteTech-Skills/ct-toolbelts",
    "1".repeat(40),
    "2".repeat(40),
  );
  const tool = toolNotice(
    "search",
    "local-server",
    `sha256:${"3".repeat(64)}`,
    `sha256:${"4".repeat(64)}`,
    ["description", "inputSchema"],
  );

  const formatted = formatUpdateNoticeBatch([skill, tool]);
  assert.equal(formatted.length, 2);
  assert.equal(formatted[0].previousLabel, "1".repeat(12));
  assert.equal(formatted[0].currentLabel, "2".repeat(12));
  assert.equal(formatted[0].text, skill.text);
  assert.equal(formatted[0].changesUrl, skill.changesUrl);
  assert.equal(formatted[0].name, "writer");
  assert.equal(formatted[0].server, null);

  assert.equal(formatted[1].previousLabel, `sha256:${"3".repeat(12)}`);
  assert.equal(formatted[1].currentLabel, `sha256:${"4".repeat(12)}`);
  assert.equal(formatted[1].text, tool.text);
  assert.equal(formatted[1].changesUrl, null);
  assert.equal(formatted[1].name, "search");
  assert.equal(formatted[1].server, "local-server");
  assert.deepEqual(formatted[1].changedFields, ["description", "inputSchema"]);

  assert.equal(Object.isFrozen(formatted), true);
  assert.equal(Object.isFrozen(formatted[0]), true);
  assert.equal(Object.isFrozen(formatted[1]), true);
  assert.equal(Object.isFrozen(formatted[1].changedFields), true);
});

test("cross-row collision between one previous and another current commit expands only colliding labels", () => {
  const sharedPrefix = "abcdef012345";
  const firstPrevious = `${sharedPrefix}${"1".repeat(28)}`;
  const firstCurrent = `${"a".repeat(40)}`;
  const secondPrevious = `${"b".repeat(40)}`;
  const secondCurrent = `${sharedPrefix}${"2".repeat(28)}`;

  const first = skillNotice(
    "alpha",
    "org-one/repo-one",
    firstPrevious,
    firstCurrent,
  );
  const second = skillNotice(
    "beta",
    "org-two/repo-two",
    secondPrevious,
    secondCurrent,
  );

  const [formattedFirst, formattedSecond] = formatUpdateNoticeBatch([
    first,
    second,
  ]);

  assert.equal(formattedFirst.previousLabel, firstPrevious);
  assert.equal(formattedFirst.currentLabel, "a".repeat(12));
  assert.equal(formattedSecond.previousLabel, "b".repeat(12));
  assert.equal(formattedSecond.currentLabel, secondCurrent);
  assert.notEqual(formattedFirst.previousLabel, formattedSecond.currentLabel);

  assert.equal(
    formattedFirst.text,
    `alpha changed from ${firstPrevious} to ${"a".repeat(12)}. Changes: ${first.changesUrl}`,
  );
  assert.equal(
    formattedSecond.text,
    `beta changed from ${"b".repeat(12)} to ${secondCurrent}. Changes: ${second.changesUrl}`,
  );
});

test("tool fingerprints with a common prefix are expanded while preserving server details", () => {
  const sharedHex = "0123456789ab";
  const prevA = `sha256:${sharedHex}${"1".repeat(52)}`;
  const currA = `sha256:${"c".repeat(64)}`;
  const prevB = `sha256:${"d".repeat(64)}`;
  const currB = `sha256:${sharedHex}${"2".repeat(52)}`;

  const first = toolNotice("search", "server-one", prevA, currA, [
    "annotations",
  ]);
  const second = toolNotice("search", "server-two", prevB, currB, []);

  const [formattedFirst, formattedSecond] = formatUpdateNoticeBatch([
    first,
    second,
  ]);

  assert.equal(formattedFirst.previousLabel, prevA);
  assert.equal(formattedFirst.currentLabel, `sha256:${"c".repeat(12)}`);
  assert.equal(formattedFirst.server, "server-one");
  assert.match(formattedFirst.text, /search on server server-one/);
  assert.match(formattedFirst.text, /Changed fields: annotations\./);
  assert.doesNotMatch(formattedFirst.text, /https?:\/\//);

  assert.equal(formattedSecond.previousLabel, `sha256:${"d".repeat(12)}`);
  assert.equal(formattedSecond.currentLabel, currB);
  assert.equal(formattedSecond.server, "server-two");
  assert.match(formattedSecond.text, /search on server server-two/);
  assert.match(formattedSecond.text, /No comparison is available\./);
  assert.doesNotMatch(formattedSecond.text, /https?:\/\//);
});

test("equal full identifiers share a label even when repeated", () => {
  const previousCommit = "1".repeat(40);
  const currentCommit = "2".repeat(40);
  const first = skillNotice(
    "writer",
    "org-one/repo-one",
    previousCommit,
    currentCommit,
  );
  const second = skillNotice(
    "writer-copy",
    "org-two/repo-two",
    previousCommit,
    currentCommit,
  );

  const [formattedFirst, formattedSecond, formattedRepeat] =
    formatUpdateNoticeBatch([first, second, first]);

  assert.equal(formattedFirst.previousLabel, "1".repeat(12));
  assert.equal(formattedFirst.currentLabel, "2".repeat(12));
  assert.equal(formattedSecond.previousLabel, formattedFirst.previousLabel);
  assert.equal(formattedSecond.currentLabel, formattedFirst.currentLabel);
  assert.deepEqual(formattedRepeat, formattedFirst);
});

test("reordering rows produces identical labels per notice", () => {
  const sharedPrefix = "deadbeefcafe";
  const a = skillNotice(
    "alpha",
    "org/repo-a",
    `${sharedPrefix}${"0".repeat(28)}`,
    "5".repeat(40),
  );
  const b = skillNotice(
    "beta",
    "org/repo-b",
    "6".repeat(40),
    `${sharedPrefix}${"9".repeat(28)}`,
  );
  const c = toolNotice(
    "fetch",
    "mcp-host",
    `sha256:${"7".repeat(64)}`,
    `sha256:${"8".repeat(64)}`,
  );

  const forward = formatUpdateNoticeBatch([a, b, c]);
  const reversed = formatUpdateNoticeBatch([c, b, a]);

  assert.deepEqual(reversed[0], forward[2]);
  assert.deepEqual(reversed[1], forward[1]);
  assert.deepEqual(reversed[2], forward[0]);
});

test("single-notice prefix collision still expands both versions", () => {
  const sharedPrefix = "fedcba987654";
  const previousCommit = `${sharedPrefix}${"1".repeat(28)}`;
  const currentCommit = `${sharedPrefix}${"2".repeat(28)}`;
  const notice = skillNotice(
    "writer",
    "org/repo",
    previousCommit,
    currentCommit,
  );

  const [formatted] = formatUpdateNoticeBatch([notice]);
  assert.equal(formatted.previousLabel, previousCommit);
  assert.equal(formatted.currentLabel, currentCommit);
  assert.equal(formatted.text, notice.text);
});

test("caller objects and arrays are not mutated", () => {
  const previousCommit = "1".repeat(40);
  const currentCommit = "2".repeat(40);
  const notice = {
    kind: "tool",
    name: "lookup",
    server: "host-a",
    previousVersion: previousCommit,
    currentVersion: currentCommit,
    changesUrl: null,
    changedFields: ["description"],
    text: "original text",
  };
  const input = [notice];
  const [formatted] = formatUpdateNoticeBatch(input);

  assert.equal(notice.text, "original text");
  assert.deepEqual(notice.changedFields, ["description"]);
  assert.notEqual(formatted.changedFields, notice.changedFields);
});
