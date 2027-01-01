import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { noticeComparisonTextSelectionView } from "../packages/picker/src/notice-comparison-text-selection.ts";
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

function decodeHtml(value) {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function extractLabeledInputs(html) {
  const fields = [];
  const pattern =
    /<label\s+for="([^"]+)">([^<]+)<\/label>\s*<input\s+([^>]+)>/g;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    const [, forId, label, attrText] = match;
    const idMatch = attrText.match(/\bid="([^"]+)"/);
    const typeMatch = attrText.match(/\btype="([^"]+)"/);
    const valueMatch = attrText.match(/\bvalue="([^"]*)"/);
    assert.ok(idMatch, `Expected id attribute in <input ${attrText}>`);
    assert.equal(idMatch[1], forId);
    assert.ok(typeMatch, `Expected type attribute in <input ${attrText}>`);
    assert.equal(typeMatch[1], "text");
    assert.match(attrText, /(?:^|\s)readonly(?:\s|$)/);
    assert.ok(valueMatch, `Expected value attribute in <input ${attrText}>`);
    fields.push({
      id: forId,
      label: decodeHtml(label),
      value: decodeHtml(valueMatch[1]),
    });
  }
  return fields;
}

function assertUniqueIds(fields) {
  const ids = fields.map((field) => field.id);
  assert.equal(new Set(ids).size, ids.length, "Expected unique input IDs");
}

test("renders full values in labelled read-only inputs when short prefixes match", () => {
  const sharedCommitPrefix = "abcdef012345";
  const oldCommit = `${sharedCommitPrefix}${"1".repeat(52)}`;
  const newCommit = `${sharedCommitPrefix}${"2".repeat(52)}`;
  assert.equal(oldCommit.slice(0, 12), newCommit.slice(0, 12));

  const skill = makeSkill("acme/skills", "deploy-check", oldCommit, newCommit);
  const view = noticeComparisonTextSelectionView([skill]);
  assert.ok(view !== null);

  const html = renderNodes([view]);
  const fields = extractLabeledInputs(html);
  assertUniqueIds(fields);

  assert.deepEqual(
    fields.map(({ label, value }) => ({ label, value })),
    [
      { label: "Previous version", value: oldCommit },
      { label: "Current version", value: newCommit },
      { label: "Comparison address", value: skill.changesUrl },
    ],
  );
  assert.doesNotMatch(html, /<a\b/i);
  assert.doesNotMatch(html, /\bhref=/i);
});

test("keeps same-name tools on different servers distinct with full fingerprints and no invented link", () => {
  const sharedPrefix = "0123456789ab";
  const fpOld = `${sharedPrefix}${"a".repeat(52)}`;
  const fpNew = `${sharedPrefix}${"b".repeat(52)}`;

  const alphaTool = makeTool("inspect", "alpha-mcp", fpOld, fpNew, [
    "description",
    "inputSchema",
  ]);
  const betaTool = makeTool("inspect", "beta-mcp", fpNew, fpOld, [
    "outputSchema",
  ]);

  const view = noticeComparisonTextSelectionView([alphaTool, betaTool]);
  assert.ok(view !== null);

  const html = renderNodes([view]);
  const fields = extractLabeledInputs(html);
  assertUniqueIds(fields);

  assert.ok(html.includes("tool: inspect on server alpha-mcp"));
  assert.ok(html.includes("tool: inspect on server beta-mcp"));

  assert.deepEqual(
    fields.map(({ label, value }) => ({ label, value })),
    [
      { label: "Server", value: "alpha-mcp" },
      { label: "Previous version (fingerprint)", value: `sha256:${fpOld}` },
      { label: "Current version (fingerprint)", value: `sha256:${fpNew}` },
      { label: "Changed fields", value: "description, inputSchema" },
      { label: "Server", value: "beta-mcp" },
      { label: "Previous version (fingerprint)", value: `sha256:${fpNew}` },
      { label: "Current version (fingerprint)", value: `sha256:${fpOld}` },
      { label: "Changed fields", value: "outputSchema" },
    ],
  );
  assert.doesNotMatch(html, /<a\b/i);
  assert.doesNotMatch(html, /https:\/\//i);
  assert.equal(
    (html.match(/Comparison address: Not available\./g) ?? []).length,
    2,
  );
});

test("preserves swapped version direction without collapsing repeated entries", () => {
  const sharedPrefix = "deadbeef0123";
  const commitA = `${sharedPrefix}${"0".repeat(28)}`;
  const commitB = `${sharedPrefix}${"f".repeat(28)}`;

  const forward = makeSkill("acme/one", "review", commitA, commitB);
  const reversed = makeSkill("acme/one", "review", commitB, commitA);

  const view = noticeComparisonTextSelectionView([forward, reversed]);
  assert.ok(view !== null);

  const html = renderNodes([view]);
  const fields = extractLabeledInputs(html);
  assertUniqueIds(fields);

  assert.deepEqual(
    fields.map(({ label, value }) => ({ label, value })),
    [
      { label: "Previous version", value: commitA },
      { label: "Current version", value: commitB },
      { label: "Comparison address", value: forward.changesUrl },
      { label: "Previous version", value: commitB },
      { label: "Current version", value: commitA },
      { label: "Comparison address", value: reversed.changesUrl },
    ],
  );
});

test("handles absent changes, missing optional fields, and identical versions without inventing links", () => {
  const toolWithoutChanges = makeTool(
    "check",
    "local-server",
    "1".repeat(64),
    "2".repeat(64),
  );
  const toolMissingServer = {
    kind: "tool",
    name: "orphan",
    server: null,
    previousVersion: `sha256:${"3".repeat(64)}`,
    currentVersion: `sha256:${"3".repeat(64)}`,
    changesUrl: null,
    changedFields: [],
    text: "orphan",
  };
  const skillWithoutUrl = {
    kind: "skill",
    name: "audit",
    server: null,
    previousVersion: "a".repeat(40),
    currentVersion: "b".repeat(40),
    changesUrl: null,
    changedFields: [],
    text: "audit",
  };

  const notices = [toolWithoutChanges, toolMissingServer, skillWithoutUrl];
  const snapshot = notices.map((notice) => JSON.stringify(notice));
  const view = noticeComparisonTextSelectionView(notices);
  assert.ok(view !== null);

  const html = renderNodes([view]);
  const fields = extractLabeledInputs(html);
  assertUniqueIds(fields);

  assert.ok(html.includes("Changed fields: None provided."));
  assert.ok(html.includes("Server: Not provided."));
  assert.ok(html.includes("No version difference reported."));
  assert.equal(
    (html.match(/Comparison address: Not available\./g) ?? []).length,
    3,
  );
  assert.doesNotMatch(html, /<a\b/i);
  assert.doesNotMatch(html, /https:\/\//i);

  assert.deepEqual(
    notices.map((notice) => JSON.stringify(notice)),
    snapshot,
  );
});

test("sanitizes unsafe control characters and omits links, forms, clipboard, storage, and approval actions", () => {
  const notice = {
    kind: "tool",
    name: "lint\nspoof\u202e",
    server: "ci\rserver",
    previousVersion: `sha256:${"4".repeat(64)}`,
    currentVersion: `sha256:${"5".repeat(64)}`,
    changesUrl: "https://github.com/acme/tools/compare/v1...v2",
    changedFields: ["description\nfake", "   ", ""],
    text: "lint",
  };

  const view = noticeComparisonTextSelectionView([notice]);
  assert.ok(view !== null);

  const html = renderNodes([view]);
  const fields = extractLabeledInputs(html);
  assertUniqueIds(fields);

  assert.ok(html.includes("tool: lint spoof  on server ci server"));
  assert.deepEqual(
    fields.map(({ label, value }) => ({ label, value })),
    [
      { label: "Server", value: "ci server" },
      {
        label: "Previous version (fingerprint)",
        value: notice.previousVersion,
      },
      { label: "Current version (fingerprint)", value: notice.currentVersion },
      { label: "Changed fields", value: "description fake" },
      { label: "Comparison address", value: notice.changesUrl },
    ],
  );

  assert.doesNotMatch(html, /<a\b/i);
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /<script\b/i);
  assert.doesNotMatch(
    html,
    /clipboard|localStorage|sessionStorage|approve|accept/i,
  );
});

test("returns null for null, undefined, and empty notice lists", () => {
  assert.equal(noticeComparisonTextSelectionView(undefined), null);
  assert.equal(noticeComparisonTextSelectionView(null), null);
  assert.equal(noticeComparisonTextSelectionView([]), null);
});
