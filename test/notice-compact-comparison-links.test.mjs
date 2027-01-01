import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { updateNoticesSection } from "../packages/picker/src/picker-update-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const decision = {
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
};

function skillNotice(name, repository, previousCommit, currentCommit) {
  return createUpdateNotice(decision, {
    kind: "skill",
    name,
    repository,
    previousCommit,
    currentCommit,
  });
}

function toolNotice(name, server, changedFields, previousHex, currentHex) {
  return createUpdateNotice(decision, {
    kind: "tool",
    name,
    server,
    previousFingerprint: `sha256:${previousHex}`,
    currentFingerprint: `sha256:${currentHex}`,
    changedFields,
  });
}

function unescapeHtml(value) {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

function parseRows(html) {
  const rows = [];
  const headings = [...html.matchAll(/<h3>[\s\S]*?<\/h3>/g)];
  for (let index = 0; index < headings.length; index += 1) {
    const nextRow = headings[index + 1]
      ? html.lastIndexOf("<li>", headings[index + 1].index)
      : html.indexOf("</ul></section>", headings[index].index);
    const content = html.slice(
      headings[index].index,
      nextRow < 0 ? undefined : nextRow,
    );
    const headingMatch = content.match(/<h3>([\s\S]*?)<\/h3>/);
    const versionText =
      content.match(/<p>Previous version:[\s\S]*?<\/p>/)?.[0] ?? "";
    const codes = [...versionText.matchAll(/<code>([\s\S]*?)<\/code>/g)].map(
      (m) => unescapeHtml(m[1]),
    );
    const links = [...content.matchAll(/<a ([^>]*)>([\s\S]*?)<\/a>/g)].map(
      (m) => {
        const attrs = {};
        for (const attr of m[1].matchAll(/([a-z][a-z0-9:_-]*)="([^"]*)"/gi)) {
          attrs[attr[1].toLowerCase()] = unescapeHtml(attr[2]);
        }
        return {
          attrs,
          text: unescapeHtml(m[2]),
          accessibleName: attrs["aria-label"] ?? unescapeHtml(m[2]),
        };
      },
    );
    rows.push({
      heading: headingMatch ? unescapeHtml(headingMatch[1]) : "",
      codes,
      links,
      content,
    });
  }
  return rows;
}

function buildMixedNotices() {
  const shared12 = "abcdef012345";
  const shared8 = "abcdef01";

  const firstSkill = skillNotice(
    "site-check",
    "org-alpha/web-skills",
    `${shared12}${"1".repeat(28)}`,
    `${shared12}${"2".repeat(28)}`,
  );
  const secondSkill = skillNotice(
    "site-check-plus",
    "org-beta/audit-skills",
    `${shared8}1111${"a".repeat(28)}`,
    `${shared8}2222${"b".repeat(28)}`,
  );
  const toolWithFields = toolNotice(
    "check_links",
    "alpha-server",
    ["description", "inputSchema"],
    `${shared12}${"3".repeat(52)}`,
    `${shared12}${"4".repeat(52)}`,
  );
  const toolWithoutFields = toolNotice(
    "check_links",
    "beta-server",
    [],
    `${shared12}${"5".repeat(52)}`,
    `${shared12}${"6".repeat(52)}`,
  );

  return {
    firstSkill,
    secondSkill,
    toolWithFields,
    toolWithoutFields,
    shared12,
    shared8,
  };
}

test("mixed list gives each comparison link unique accessible text and preserves full versions and destinations", () => {
  const { firstSkill, secondSkill, toolWithFields, toolWithoutFields } =
    buildMixedNotices();
  const notices = [firstSkill, toolWithFields, secondSkill, toolWithoutFields];

  const section = updateNoticesSection(notices);
  assert.ok(section !== null);
  assert.deepEqual(
    accessibilityProblems({
      title: "Updates",
      body: [section],
      announcement: null,
    }),
    [],
  );

  const html = renderNodes([section]);
  const rows = parseRows(html);
  assert.equal(rows.length, 4);

  // Row 0: the accessible label identifies the skill, repository, and full versions
  assert.equal(rows[0].heading, "skill: site-check");
  assert.deepEqual(rows[0].codes, [
    firstSkill.previousVersion,
    firstSkill.currentVersion,
  ]);
  assert.equal(rows[0].links.length, 1);
  assert.equal(rows[0].links[0].text, "Compare versions");
  assert.equal(rows[0].links[0].attrs.href, firstSkill.changesUrl);
  assert.equal(rows[0].links[0].attrs.rel, "noopener noreferrer");
  assert.equal(rows[0].links[0].attrs.target, "_blank");
  assert.equal(
    rows[0].links[0].accessibleName,
    `Compare versions for skill site-check in org-alpha/web-skills from ${firstSkill.previousVersion} to ${firstSkill.currentVersion}`,
  );

  // Row 1: tool with changed fields has no link and keeps field descriptions
  assert.equal(rows[1].heading, "tool: check_links on server alpha-server");
  assert.deepEqual(rows[1].codes, [
    toolWithFields.previousVersion,
    toolWithFields.currentVersion,
  ]);
  assert.equal(rows[1].links.length, 0);
  assert.match(rows[1].content, /<li><code>description<\/code><\/li>/);
  assert.match(rows[1].content, /<li><code>inputSchema<\/code><\/li>/);

  // Row 2: a different repository and full versions remain visible in the label
  assert.equal(rows[2].heading, "skill: site-check-plus");
  assert.deepEqual(rows[2].codes, [
    secondSkill.previousVersion,
    secondSkill.currentVersion,
  ]);
  assert.equal(rows[2].links.length, 1);
  assert.equal(rows[2].links[0].text, "Compare versions");
  assert.equal(rows[2].links[0].attrs.href, secondSkill.changesUrl);
  assert.equal(
    rows[2].links[0].accessibleName,
    `Compare versions for skill site-check-plus in org-beta/audit-skills from ${secondSkill.previousVersion} to ${secondSkill.currentVersion}`,
  );

  // Row 3: tool without changed fields has no link
  assert.equal(rows[3].heading, "tool: check_links on server beta-server");
  assert.deepEqual(rows[3].codes, [
    toolWithoutFields.previousVersion,
    toolWithoutFields.currentVersion,
  ]);
  assert.equal(rows[3].links.length, 0);
  assert.match(rows[3].content, /Changed fields: Field evidence unavailable\./);

  // Navigating by links alone yields distinct, descriptive labels and distinct destinations
  const allLinks = rows.flatMap((row) => row.links);
  assert.equal(allLinks.length, 2);
  assert.equal(
    new Set(allLinks.map((link) => link.accessibleName)).size,
    allLinks.length,
  );
  assert.equal(
    new Set(allLinks.map((link) => link.attrs.href)).size,
    allLinks.length,
  );
});

test("reordering notices keeps each row associated with its own link text, destination, versions, and fields", () => {
  const { firstSkill, secondSkill, toolWithFields, toolWithoutFields } =
    buildMixedNotices();

  const originalOrder = [
    firstSkill,
    secondSkill,
    toolWithFields,
    toolWithoutFields,
  ];
  const reordered = [
    toolWithoutFields,
    secondSkill,
    toolWithFields,
    firstSkill,
  ];
  const snapshot = JSON.stringify(reordered);

  const originalRows = parseRows(
    renderNodes([updateNoticesSection(originalOrder)]),
  );
  const reorderedRows = parseRows(
    renderNodes([updateNoticesSection(reordered)]),
  );

  const keyFor = (row) => row.heading;
  const originalByKey = new Map(originalRows.map((row) => [keyFor(row), row]));
  const reorderedByKey = new Map(
    reorderedRows.map((row) => [keyFor(row), row]),
  );

  assert.equal(reorderedRows.length, 4);
  assert.equal(
    reorderedRows[0].heading,
    "tool: check_links on server beta-server",
  );
  assert.equal(reorderedRows[1].heading, "skill: site-check-plus");
  assert.equal(
    reorderedRows[2].heading,
    "tool: check_links on server alpha-server",
  );
  assert.equal(reorderedRows[3].heading, "skill: site-check");

  for (const [heading, row] of originalByKey) {
    assert.deepEqual(reorderedByKey.get(heading), row);
  }

  // Rendering does not mutate inputs
  assert.equal(JSON.stringify(reordered), snapshot);
});

test("escapes HTML-significant characters in comparison link aria-label", () => {
  const name = `check <&> "quoted" 'single'`;
  const previous = `${"a".repeat(12)}${"1".repeat(28)}`;
  const current = `${"a".repeat(12)}${"2".repeat(28)}`;
  const notice = skillNotice(name, "org-alpha/web-skills", previous, current);

  const html = renderNodes([updateNoticesSection([notice])]);
  const rows = parseRows(html);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].links.length, 1);
  assert.equal(
    rows[0].links[0].accessibleName,
    `Compare versions for skill ${name} in org-alpha/web-skills from ${previous} to ${current}`,
  );
  assert.doesNotMatch(html, /aria-label="[^"]*<[^"]*"/);
});

test("handles tool notice with a comparison URL when provided directly", () => {
  const previous = `sha256:${"a".repeat(12)}${"1".repeat(52)}`;
  const current = `sha256:${"a".repeat(12)}${"2".repeat(52)}`;
  const notice = {
    kind: "tool",
    name: "search",
    server: "docs",
    previousVersion: previous,
    currentVersion: current,
    changesUrl: "https://github.com/org-alpha/tools/releases/tag/v2.0.0",
    changedFields: ["description"],
    text: "search on server docs changed.",
  };

  const rows = parseRows(renderNodes([updateNoticesSection([notice])]));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].links.length, 1);
  assert.equal(rows[0].links[0].text, "Compare versions");
  assert.equal(rows[0].links[0].attrs.href, notice.changesUrl);
  assert.equal(
    rows[0].links[0].accessibleName,
    `Compare versions for tool search on server docs in unknown repository from ${previous} to ${current}`,
  );
  assert.match(rows[0].content, /<li><code>description<\/code><\/li>/);
});
