import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNoticeFromEvidence } from "../packages/core/src/version-notice-evidence.ts";
import { updateNoticesSection } from "../packages/picker/src/picker-update-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const scopeId = "belt:mixed-object-id-review";
const repository40 = "github.com/example-org/forty-char-skills";
const repository64 = "github.com/example-org/sixty-four-char-skills";
const toolServer = "site-tools";

const old40 = "1".repeat(40);
const new40 = "2".repeat(40);
const old64 = "3".repeat(64);
const new64 = "4".repeat(64);
const oldTool = `sha256:${"5".repeat(64)}`;
const newTool = `sha256:${"6".repeat(64)}`;
const sameSibling = "7".repeat(40);

function skill(repository, name, path, currentCommit) {
  return {
    kind: "skill",
    itemId: `${repository}/skills/${path}`,
    name,
    repository,
    currentCommit,
  };
}

function tool() {
  return {
    kind: "tool",
    itemId: `tool:${toolServer}:check_links`,
    name: "check_links",
    server: toolServer,
    currentFingerprint: newTool,
    changedFields: ["description", "inputSchema"],
  };
}

function facts(item, observedVersions) {
  const currentVersion =
    item.kind === "skill" ? item.currentCommit : item.currentFingerprint;
  return {
    operation: "load",
    scope: "belt",
    scopeId,
    setting: "never-ask",
    itemId: item.itemId,
    currentVersion,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId,
      setting: "never-ask",
      operations: ["download", "load"],
      observedVersions,
    },
  };
}

function visibleRows(html) {
  const headings = [...html.matchAll(/<h3>[\s\S]*?<\/h3>/g)];
  return headings.map((heading, index) => {
    const nextRow = headings[index + 1]
      ? html.lastIndexOf("<li>", headings[index + 1].index)
      : html.indexOf("</ul></section>", heading.index);
    const content = html.slice(
      heading.index,
      nextRow < 0 ? undefined : nextRow,
    );
    return {
      content,
      heading: content.match(/<h3>([\s\S]*?)<\/h3>/)?.[1],
      versions: [
        ...(
          content.match(/<p>Previous version:[\s\S]*?<\/p>/)?.[0] ?? ""
        ).matchAll(/<code>([\s\S]*?)<\/code>/g),
      ].map(([, version]) => version),
      links: [...content.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map(
        ([, attributes, text]) => ({
          attributes,
          text,
          href: attributes.match(/\bhref="([^"]*)"/)?.[1],
        }),
      ),
    };
  });
}

test("mixed 40 and 64 character evidence reaches the picker with exact comparisons", () => {
  const firstSkill = skill(repository40, "link-check", "link-check", new40);
  const secondSkill = skill(
    repository64,
    "header-audit",
    "header-audit",
    new64,
  );
  const changedTool = tool();
  const unchangedSkill = skill(repository40, "guide", "guide", sameSibling);
  const observedVersions = [
    { itemId: firstSkill.itemId, version: old40 },
    { itemId: secondSkill.itemId, version: old64 },
    { itemId: changedTool.itemId, version: oldTool },
    { itemId: unchangedSkill.itemId, version: sameSibling },
  ];

  const results = [
    createUpdateNoticeFromEvidence(
      facts(firstSkill, observedVersions),
      firstSkill,
    ),
    createUpdateNoticeFromEvidence(
      facts(secondSkill, observedVersions),
      secondSkill,
    ),
    createUpdateNoticeFromEvidence(
      facts(changedTool, observedVersions),
      changedTool,
    ),
    createUpdateNoticeFromEvidence(
      facts(unchangedSkill, observedVersions),
      unchangedSkill,
    ),
  ];

  assert.deepEqual(
    results.map((result) => result.decision.outcome),
    ["soft-warning", "soft-warning", "soft-warning", "allowed"],
  );
  assert.deepEqual(
    results.map((result) => result.notice !== null),
    [true, true, true, false],
  );
  assert.deepEqual(
    results.map((result) => result.versionSource),
    ["observed-scope", "observed-scope", "observed-scope", null],
  );

  const skill40Url = `https://${repository40}/compare/${old40}...${new40}`;
  const skill64Url = `https://${repository64}/compare/${old64}...${new64}`;
  assert.equal(results[0].notice.changesUrl, skill40Url);
  assert.equal(results[1].notice.changesUrl, skill64Url);
  assert.equal(results[2].notice.changesUrl, null);
  assert.deepEqual(results[2].notice.changedFields, [
    "description",
    "inputSchema",
  ]);

  const html = renderNodes([
    updateNoticesSection(results.flatMap((result) => result.notice ?? [])),
  ]);
  const rows = visibleRows(html);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].heading, "skill: link-check");
  assert.deepEqual(rows[0].versions, [old40, new40]);
  assert.equal(rows[0].links.length, 1);
  assert.equal(rows[0].links[0].text, "Compare versions");
  assert.equal(rows[0].links[0].href, skill40Url);
  assert.equal(rows[0].links[0].attributes.includes(old40), true);
  assert.equal(rows[0].links[0].attributes.includes(new40), true);

  assert.equal(rows[1].heading, "skill: header-audit");
  assert.deepEqual(rows[1].versions, [old64, new64]);
  assert.equal(rows[1].links.length, 1);
  assert.equal(rows[1].links[0].text, "Compare versions");
  assert.equal(rows[1].links[0].href, skill64Url);
  assert.equal(rows[1].links[0].attributes.includes(old64), true);
  assert.equal(rows[1].links[0].attributes.includes(new64), true);

  assert.equal(rows[2].heading, "tool: check_links on server site-tools");
  assert.deepEqual(rows[2].versions, [oldTool, newTool]);
  assert.equal(rows[2].links.length, 0);
  assert.match(rows[2].content, /<li><code>description<\/code><\/li>/);
  assert.match(rows[2].content, /<li><code>inputSchema<\/code><\/li>/);
  assert.doesNotMatch(html, /guide/);
  assert.deepEqual(
    rows.flatMap((row) => row.links.map((link) => link.href)),
    [skill40Url, skill64Url],
  );
});
