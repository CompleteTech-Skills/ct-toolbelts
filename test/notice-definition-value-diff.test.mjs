import assert from "node:assert/strict";
import test from "node:test";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  compareToolDescriptionDetail,
  formatToolDescriptionDiff,
} from "../packages/picker/src/notice-definition-value-diff.ts";

const softWarningDecision = Object.freeze({
  outcome: "soft-warning",
  reason:
    "The approved item changed; updates remain covered with a soft warning.",
  requiresHumanApproval: false,
});

const approvalRequiredDecision = Object.freeze({
  outcome: "approval-required",
  reason: "This version differs from the exact approved version.",
  requiresHumanApproval: true,
});

async function makeFixture({
  server = "alpha",
  name = "lookup",
  beforeDef,
  afterDef,
  changedFields,
}) {
  const previousFingerprint = await toolFingerprint(beforeDef);
  const currentFingerprint = await toolFingerprint(afterDef);
  const notice = createUpdateNotice(softWarningDecision, {
    kind: "tool",
    server,
    name,
    previousFingerprint,
    currentFingerprint,
    changedFields,
  });
  assert.ok(notice, "expected a soft-warning update notice");
  return {
    notice,
    previousFingerprint,
    currentFingerprint,
    before: { server, definition: beforeDef },
    after: { server, definition: afterDef },
  };
}

function collectTags(node, found = []) {
  if (typeof node === "string" || !node) return found;
  found.push(node.tag);
  for (const child of node.children) collectTags(child, found);
  return found;
}

test("stays closed unless the detail view is explicitly opened", async () => {
  const { notice, before, after } = await makeFixture({
    beforeDef: { name: "lookup", description: "Old secret text." },
    afterDef: { name: "lookup", description: "New secret text." },
    changedFields: ["description"],
  });

  const result = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before,
    after,
    open: false,
  });

  assert.equal(result.status, "closed");
  assert.equal(result.open, false);
  assert.equal(result.view, null);
  assert.equal(result.previousDescription, null);
  assert.equal(result.currentDescription, null);
  assert.equal(result.plainText, "");
  assert.equal(result.previousVersion, notice.previousVersion);
  assert.equal(result.currentVersion, notice.currentVersion);
});

test("denies comparison when the decision is not a soft warning", async () => {
  const { notice, before, after } = await makeFixture({
    beforeDef: { name: "lookup", description: "Old description." },
    afterDef: { name: "lookup", description: "New description." },
    changedFields: ["description"],
  });

  const result = await compareToolDescriptionDetail({
    decision: approvalRequiredDecision,
    notice,
    before,
    after,
    open: true,
  });

  assert.equal(result.status, "not-soft-warning");
  assert.equal(result.view, null);
  assert.equal(result.previousDescription, null);
  assert.equal(result.currentDescription, null);
  assert.equal(result.plainText, "");
});

test("renders multiline description changes in plain text with retained version labels and no links", async () => {
  const beforeDef = {
    name: "lookup",
    description: "Line one\nOld second line\nLine three",
  };
  const afterDef = {
    name: "lookup",
    description: "Line one\nNew second line\nLine three\nLine four",
  };
  const { notice, before, after } = await makeFixture({
    beforeDef,
    afterDef,
    changedFields: ["description"],
  });

  const result = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before,
    after,
    open: true,
  });

  assert.equal(result.status, "changed");
  assert.equal(result.truncated, false);
  assert.match(result.plainText, new RegExp(notice.previousVersion));
  assert.match(result.plainText, new RegExp(notice.currentVersion));
  assert.match(result.plainText, /  Line one/);
  assert.match(result.plainText, /- Old second line/);
  assert.match(result.plainText, /\+ New second line/);
  assert.match(result.plainText, /  Line three/);
  assert.match(result.plainText, /\+ Line four/);
  assert.doesNotMatch(result.plainText, /https?:\/\//);

  assert.ok(result.view);
  const tags = collectTags(result.view);
  assert.ok(!tags.includes("a"), "must not invent links");
  assert.ok(!tags.includes("form"), "must not render approval forms");
  assert.ok(!tags.includes("button"), "must not render approval controls");

  const html = renderNodes([result.view]);
  assert.ok(html.includes(notice.previousVersion));
  assert.ok(html.includes(notice.currentVersion));
  assert.ok(html.includes("- Old second line"));
  assert.ok(html.includes("+ New second line"));
});

test("detects a whitespace-only change and displays visible markers", async () => {
  const { notice, before, after } = await makeFixture({
    beforeDef: { name: "lookup", description: "Read local records." },
    afterDef: { name: "lookup", description: "Read  local records.  \n" },
    changedFields: ["description"],
  });

  const result = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before,
    after,
    open: true,
  });

  assert.equal(result.status, "whitespace-only");
  assert.match(result.summary, /whitespace-only/i);
  assert.match(result.plainText, /Whitespace-only change/i);
  assert.match(
    result.plainText,
    /Previous \(escaped\): "Read local records\."/,
  );
  assert.match(
    result.plainText,
    /Current \(escaped\): "Read  local records\.  \\n"/,
  );
});

test("compares original descriptions and visibly escapes unsafe display characters", async () => {
  const { notice, before, after } = await makeFixture({
    beforeDef: { name: "lookup", description: "First\u2028Second" },
    afterDef: { name: "lookup", description: "First Second" },
    changedFields: ["description"],
  });

  const result = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before,
    after,
    open: true,
    fullText: true,
  });

  assert.equal(result.status, "whitespace-only");
  assert.equal(result.previousDescription, "First\\u2028Second");
  assert.equal(result.currentDescription, "First Second");
  assert.match(result.plainText, /First\\u2028Second/);
  assert.doesNotMatch(result.plainText, /\u2028/);
  assert.ok(result.view);
});

test("distinguishes literal escape text from an escaped control character", async () => {
  const { notice, before, after } = await makeFixture({
    beforeDef: {
      name: "lookup",
      description: "Use the code \\u2028 for breaks.",
    },
    afterDef: {
      name: "lookup",
      description: "Use the code \u2028 for breaks.",
    },
    changedFields: ["description"],
  });

  const result = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before,
    after,
    open: true,
    fullText: true,
  });

  assert.equal(result.status, "changed");
  assert.equal(
    result.lines.filter((line) => line.kind === "removed").length,
    1,
  );
  assert.equal(result.lines.filter((line) => line.kind === "added").length, 1);
  assert.match(result.plainText, /- Use the code \\\\u2028 for breaks\./);
  assert.match(result.plainText, /\+ Use the code \\u2028 for breaks\./);
  assert.doesNotMatch(result.plainText, /\u2028/);
});

test("distinguishes a removed description from missing historical evidence", async () => {
  const removedFixture = await makeFixture({
    beforeDef: { name: "lookup", description: "Searches indexed notes." },
    afterDef: { name: "lookup" },
    changedFields: ["description"],
  });

  const removed = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice: removedFixture.notice,
    before: removedFixture.before,
    after: removedFixture.after,
    open: true,
  });

  assert.equal(removed.status, "removed");
  assert.match(removed.summary, /removed/i);
  assert.match(removed.plainText, /- Searches indexed notes\./);
  assert.match(removed.plainText, /removed/i);

  const missingHistorical = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice: removedFixture.notice,
    before: null,
    after: removedFixture.after,
    open: true,
  });

  assert.equal(missingHistorical.status, "missing-historical-evidence");
  assert.match(missingHistorical.summary, /missing/i);
  assert.match(missingHistorical.summary, /historical/i);
  assert.doesNotMatch(missingHistorical.summary, /^Description was removed/i);
  assert.equal(missingHistorical.previousDescription, null);
  assert.equal(missingHistorical.lines.length, 0);
});

test("distinguishes missing current evidence without claiming removal", async () => {
  const { notice, before } = await makeFixture({
    beforeDef: { name: "lookup", description: "Searches indexed notes." },
    afterDef: { name: "lookup", description: "Searches all notes." },
    changedFields: ["description"],
  });

  const result = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before,
    after: null,
    open: true,
  });

  assert.equal(result.status, "missing-current-evidence");
  assert.match(result.summary, /current definition evidence is missing/i);
  assert.equal(result.currentDescription, null);
  assert.equal(result.lines.length, 0);
});

test("preserves null as a present description when it is removed", async () => {
  const { notice, before, after } = await makeFixture({
    beforeDef: { name: "lookup", description: null },
    afterDef: { name: "lookup" },
    changedFields: ["description"],
  });

  const result = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before,
    after,
    open: true,
    fullText: true,
  });

  assert.equal(result.status, "removed");
  assert.equal(result.previousDescription, "null");
  assert.equal(result.currentDescription, null);
  assert.match(result.summary, /removed/i);
});

test("compares non-string description values with their JSON types", async () => {
  const { notice, before, after } = await makeFixture({
    beforeDef: { name: "lookup", description: 5 },
    afterDef: { name: "lookup", description: "5" },
    changedFields: ["description"],
  });

  const result = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before,
    after,
    open: true,
    fullText: true,
  });

  assert.equal(result.status, "changed");
  assert.equal(result.previousDescription, "5");
  assert.equal(result.currentDescription, "5");
  assert.match(result.summary, /changed/i);
});

test("reports added description when historical definition omitted it", async () => {
  const { notice, before, after } = await makeFixture({
    beforeDef: { name: "lookup" },
    afterDef: { name: "lookup", description: "Finds matching entries." },
    changedFields: ["description"],
  });

  const result = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before,
    after,
    open: true,
  });

  assert.equal(result.status, "added");
  assert.match(result.summary, /added/i);
  assert.match(result.plainText, /\+ Finds matching entries\./);
});

test("binds comparison to exact server and rejects similar tool names on separate servers", async () => {
  const alphaDefBefore = {
    name: "search_notes",
    description: "Alpha old description.",
  };
  const alphaDefAfter = {
    name: "search_notes",
    description: "Alpha new description.",
  };
  const { notice, before, after } = await makeFixture({
    server: "alpha",
    name: "search_notes",
    beforeDef: alphaDefBefore,
    afterDef: alphaDefAfter,
    changedFields: ["description"],
  });

  const wrongServerResult = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before: { server: "beta", definition: alphaDefBefore },
    after: { server: "alpha", definition: alphaDefAfter },
    open: true,
  });
  assert.equal(wrongServerResult.status, "evidence-mismatch");
  assert.doesNotMatch(wrongServerResult.plainText, /Alpha old description/);
  assert.doesNotMatch(wrongServerResult.plainText, /Alpha new description/);
  assert.ok(wrongServerResult.plainText.includes(notice.previousVersion));
  assert.ok(wrongServerResult.plainText.includes(notice.currentVersion));

  const similarNameResult = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before: {
      server: "alpha",
      definition: { ...alphaDefBefore, name: "search_note" },
    },
    after,
    open: true,
  });
  assert.equal(similarNameResult.status, "evidence-mismatch");
  assert.doesNotMatch(similarNameResult.plainText, /Alpha old description/);

  const exactResult = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before,
    after,
    open: true,
  });
  assert.equal(exactResult.status, "changed");
  assert.match(exactResult.plainText, /server alpha/);
});

test("rejects swapped before and after evidence snapshots", async () => {
  const { notice, before, after } = await makeFixture({
    beforeDef: { name: "lookup", description: "Version one." },
    afterDef: { name: "lookup", description: "Version two." },
    changedFields: ["description"],
  });

  const swapped = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before: after,
    after: before,
    open: true,
  });

  assert.equal(swapped.status, "evidence-mismatch");
  assert.match(swapped.summary, /swapped/i);
  assert.equal(swapped.previousDescription, null);
  assert.equal(swapped.currentDescription, null);
  assert.doesNotMatch(swapped.plainText, /Version one\./);
  assert.doesNotMatch(swapped.plainText, /Version two\./);
  assert.ok(swapped.plainText.includes(notice.previousVersion));
  assert.ok(swapped.plainText.includes(notice.currentVersion));
});

test("reports unchanged description when only annotations changed", async () => {
  const { notice, before, after } = await makeFixture({
    beforeDef: {
      name: "lookup",
      description: "Read local records.",
      annotations: { readOnlyHint: true },
    },
    afterDef: {
      name: "lookup",
      description: "Read local records.",
      annotations: { readOnlyHint: false },
    },
    changedFields: ["annotations"],
  });

  const result = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before,
    after,
    open: true,
  });

  assert.equal(result.status, "unchanged");
  assert.match(result.summary, /unchanged/i);
  assert.match(result.summary, /annotations/i);
  assert.match(result.plainText, /Changed fields: annotations/);
  assert.ok(result.plainText.includes(notice.previousVersion));
  assert.ok(result.plainText.includes(notice.currentVersion));
});

test("preserves full text on demand and truncates in preview mode", async () => {
  const longPrefix = "Shared context. ".repeat(35);
  const { notice, before, after } = await makeFixture({
    beforeDef: { name: "lookup", description: `${longPrefix}OLD_END` },
    afterDef: { name: "lookup", description: `${longPrefix}NEW_END` },
    changedFields: ["description"],
  });

  const preview = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before,
    after,
    open: true,
    fullText: false,
    previewLimit: 120,
  });
  assert.equal(preview.status, "changed");
  assert.equal(preview.truncated, true);
  assert.match(preview.plainText, /Preview truncated/);
  assert.doesNotMatch(preview.plainText, /NEW_END/);

  const full = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before,
    after,
    open: true,
    fullText: true,
    previewLimit: 120,
  });
  assert.equal(full.status, "changed");
  assert.equal(full.truncated, false);
  assert.match(full.plainText, /OLD_END/);
  assert.match(full.plainText, /NEW_END/);
  assert.doesNotMatch(full.plainText, /Preview truncated/);
});

test("escapes HTML-like description content safely in rendered view", async () => {
  const { notice, before, after } = await makeFixture({
    beforeDef: { name: "lookup", description: "<script>alert(1)</script>" },
    afterDef: { name: "lookup", description: "<a href='https://bad'>x</a>" },
    changedFields: ["description"],
  });

  const result = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice,
    before,
    after,
    open: true,
  });

  const html = renderNodes([result.view]);
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("<a href="));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
});

test("formatToolDescriptionDiff handles CRLF line endings cleanly", () => {
  const lines = formatToolDescriptionDiff(
    "alpha\r\nbeta\r\ngamma",
    "alpha\r\nBETA\r\ngamma",
  );
  assert.deepEqual(lines, [
    { kind: "context", text: "alpha" },
    { kind: "removed", text: "beta" },
    { kind: "added", text: "BETA" },
    { kind: "context", text: "gamma" },
  ]);
});

test("rejects invalid non-tool notices and leaves inputs unmutated", async () => {
  const skillNotice = Object.freeze({
    kind: "skill",
    name: "site-check",
    server: null,
    previousVersion: "0".repeat(40),
    currentVersion: "1".repeat(40),
    changesUrl: null,
    changedFields: Object.freeze([]),
    text: "site-check changed.",
  });

  const result = await compareToolDescriptionDetail({
    decision: softWarningDecision,
    notice: skillNotice,
    open: true,
  });
  assert.equal(result.status, "invalid-notice");
  assert.equal(result.view, null);
});
