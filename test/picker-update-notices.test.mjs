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

  assert.equal((html.match(/<h3>tool:/g) ?? []).length, 2);
  assert.equal((html.match(/<ul>/g) ?? []).length, 3);
  assert.match(html, /search on server alpha/);
  assert.match(html, /search on server beta/);
  assert.match(html, /<li><code>description<\/code><\/li>/);
  assert.match(html, /<li><code>inputSchema<\/code><\/li>/);
  assert.match(html, /<li><code>outputSchema<\/code><\/li>/);
  assert.ok(html.includes(first.previousVersion));
  assert.ok(html.includes(first.currentVersion));
  assert.ok(html.includes(second.previousVersion));
  assert.ok(html.includes(second.currentVersion));
  assert.doesNotMatch(html, /<a\b/);
});

test("keeps field punctuation and field boundaries distinct per tool row", () => {
  const prefix = "e".repeat(12);
  const commaField = tool(
    "comma-server",
    ["description, <inputSchema>"],
    `${prefix}${"1".repeat(52)}`,
    `${prefix}${"2".repeat(52)}`,
  );
  const separateFields = tool(
    "separate-server",
    ["description", "inputSchema"],
    `${prefix}${"3".repeat(52)}`,
    `${prefix}${"4".repeat(52)}`,
  );
  const unavailable = tool(
    "unknown-server",
    [],
    `${prefix}${"5".repeat(52)}`,
    `${prefix}${"6".repeat(52)}`,
  );
  const adjacentSkill = skill("writer <&>", "a".repeat(40), "b".repeat(40));
  const html = renderNodes([
    updateNoticesSection([
      commaField,
      separateFields,
      unavailable,
      adjacentSkill,
    ]),
  ]);
  const noticeHeads = [...html.matchAll(/<h3>[\s\S]*?<\/h3>/g)];
  const noticeSections = noticeHeads.map((head, index) =>
    html.slice(head.index, noticeHeads[index + 1]?.index ?? html.length),
  );

  assert.match(
    noticeSections[0],
    /<h3>tool: search on server comma-server<\/h3>[\s\S]*?<li><code>description, &lt;inputSchema&gt;<\/code><\/li>/,
  );
  assert.match(
    noticeSections[1],
    /<h3>tool: search on server separate-server<\/h3>[\s\S]*?<li><code>description<\/code><\/li><li><code>inputSchema<\/code><\/li>/,
  );
  assert.match(
    noticeSections[2],
    /<h3>tool: search on server unknown-server<\/h3>[\s\S]*?Changed fields: Field evidence unavailable\./,
  );
  assert.match(
    noticeSections[3],
    /<h3>skill: writer &lt;&amp;&gt;<\/h3>[\s\S]*?<a href="https:\/\/github\.com\/example\/skills\/compare\//,
  );
  for (const notice of [
    commaField,
    separateFields,
    unavailable,
    adjacentSkill,
  ]) {
    assert.ok(html.includes(notice.previousVersion));
    assert.ok(html.includes(notice.currentVersion));
  }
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
