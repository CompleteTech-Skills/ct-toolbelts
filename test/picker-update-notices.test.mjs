import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { updateNoticesSection } from "../packages/picker/src/picker-update-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const decision = {
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
};
const skill = (name, previousCommit, currentCommit) =>
  createUpdateNotice(decision, {
    kind: "skill",
    name,
    repository: "example/skills",
    previousCommit,
    currentCommit,
  });
const tool = (server, changedFields, previousHex, currentHex) =>
  createUpdateNotice(decision, {
    kind: "tool",
    name: "search",
    server,
    previousFingerprint: `sha256:${previousHex}`,
    currentFingerprint: `sha256:${currentHex}`,
    changedFields,
  });

test("renders a skill notice with complete versions and its comparison link", () => {
  const previous = `${"a".repeat(12)}${"1".repeat(28)}`;
  const current = `${"a".repeat(12)}${"2".repeat(28)}`;
  const notice = skill("writer", previous, current);
  const html = renderNodes([updateNoticesSection([notice])]);

  assert.match(html, /<h2>Updates covered by your approval<\/h2>/);
  assert.ok(html.includes(previous));
  assert.ok(html.includes(current));
  assert.match(
    html,
    /<a href="https:\/\/github\.com\/example\/skills\/compare\//,
  );
  assert.match(html, />Compare versions<\/a>/);
});

test("renders same-name tools on separate server rows without a comparison URL", () => {
  const prefix = "b".repeat(12);
  const first = tool(
    "alpha",
    ["description", "inputSchema"],
    `${prefix}${"1".repeat(52)}`,
    `${prefix}${"2".repeat(52)}`,
  );
  const second = tool(
    "beta",
    ["outputSchema"],
    `${prefix}${"3".repeat(52)}`,
    `${prefix}${"4".repeat(52)}`,
  );
  const html = renderNodes([updateNoticesSection([first, second])]);

  assert.equal((html.match(/<li>/g) ?? []).length, 2);
  assert.match(html, /search on server alpha/);
  assert.match(html, /search on server beta/);
  assert.match(html, /Changed fields: description, inputSchema/);
  assert.match(html, /Changed fields: outputSchema/);
  assert.ok(html.includes(first.previousVersion));
  assert.ok(html.includes(first.currentVersion));
  assert.ok(html.includes(second.previousVersion));
  assert.ok(html.includes(second.currentVersion));
  assert.doesNotMatch(html, /<a\b/);
});

test("escapes literal punctuation through renderNodes", () => {
  const notice = skill(`writer <&> "quoted"`, "c".repeat(40), "d".repeat(40));
  const html = renderNodes([updateNoticesSection([notice])]);

  assert.match(html, /writer &lt;&amp;&gt; &quot;quoted&quot;/);
});

test("returns no section for absent or empty notices", () => {
  assert.equal(updateNoticesSection([]), null);
  assert.equal(updateNoticesSection(null), null);
  assert.equal(updateNoticesSection(undefined), null);
});
