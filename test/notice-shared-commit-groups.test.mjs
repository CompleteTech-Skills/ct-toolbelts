import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  groupSharedCommitNotices,
  sharedCommitGroupsSection,
} from "../packages/picker/src/notice-shared-commit-groups.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const softWarning = {
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
};

function skillNotice(name, repository, previousCommit, currentCommit) {
  return createUpdateNotice(softWarning, {
    kind: "skill",
    name,
    repository,
    previousCommit,
    currentCommit,
  });
}

function toolNotice(name, server, previousHex, currentHex, changedFields = []) {
  return createUpdateNotice(softWarning, {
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

function extractLinks(html) {
  return [...html.matchAll(/<a ([^>]*)>([\s\S]*?)<\/a>/g)].map((match) => {
    const attrs = {};
    for (const attr of match[1].matchAll(/([a-z][a-z0-9:_-]*)="([^"]*)"/gi)) {
      attrs[attr[1].toLowerCase()] = unescapeHtml(attr[2]);
    }
    return {
      attrs,
      text: unescapeHtml(match[2]),
      accessibleName: attrs["aria-label"] ?? unescapeHtml(match[2]),
    };
  });
}

function extractTopLevelRows(html) {
  const section = html.match(
    /<section><h2>[\s\S]*?<\/h2><ul>([\s\S]*)<\/ul><\/section>/,
  );
  assert.ok(section !== null, "expected rendered section with top-level list");
  const inner = section[1];
  const rows = [];
  let depth = 0;
  let start = -1;
  const tagPattern = /<\/?(?:li|ul)\b[^>]*>/g;
  for (const match of inner.matchAll(tagPattern)) {
    const token = match[0];
    if (token === "<li" || token.startsWith("<li>")) {
      if (depth === 0) start = match.index;
      depth += 1;
    } else if (token === "</li>") {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        rows.push(inner.slice(start, match.index + token.length));
        start = -1;
      }
    }
  }
  return rows;
}

test("groups two folders moving together under one comparison link", () => {
  const prev = "a".repeat(40);
  const curr = "b".repeat(40);
  const first = skillNotice("site-check", "acme/skills", prev, curr);
  const second = skillNotice("link-audit", "acme/skills", prev, curr);
  const inputs = [
    { notice: first, folder: "skills/site-check" },
    { notice: second, folder: "skills/link-audit" },
  ];
  const snapshot = JSON.stringify(inputs);

  const grouped = groupSharedCommitNotices(inputs);
  assert.equal(grouped.groups.length, 1);
  assert.equal(grouped.individual.length, 0);
  assert.equal(grouped.groups[0].repository, "github.com/acme/skills");
  assert.equal(grouped.groups[0].previousVersion, prev);
  assert.equal(grouped.groups[0].currentVersion, curr);
  assert.equal(grouped.groups[0].changesUrl, first.changesUrl);
  assert.deepEqual(
    grouped.groups[0].items.map((item) => ({
      name: item.name,
      folder: item.folder,
    })),
    [
      { name: "site-check", folder: "skills/site-check" },
      { name: "link-audit", folder: "skills/link-audit" },
    ],
  );

  const section = sharedCommitGroupsSection(inputs);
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
  const rows = extractTopLevelRows(html);
  assert.equal(rows.length, 1);

  const links = extractLinks(html);
  assert.equal(links.length, 1);
  assert.equal(links[0].attrs.href, first.changesUrl);
  assert.equal(links[0].attrs.rel, "noopener noreferrer");
  assert.equal(links[0].attrs.target, "_blank");
  assert.equal(
    links[0].accessibleName,
    `Compare versions for github.com/acme/skills from ${prev.slice(0, 12)} to ${curr.slice(0, 12)} (2 skills)`,
  );
  assert.ok(html.includes(prev));
  assert.ok(html.includes(curr));
  assert.ok(html.includes("site-check"));
  assert.ok(html.includes("skills/site-check"));
  assert.ok(html.includes("link-audit"));
  assert.ok(html.includes("skills/link-audit"));
  assert.equal(JSON.stringify(inputs), snapshot);
});

test("keeps one folder lagging behind separate from folders moving together", () => {
  const prev = "1".repeat(40);
  const mid = "2".repeat(40);
  const curr = "3".repeat(40);
  const togetherA = skillNotice("alpha", "acme/skills", prev, curr);
  const togetherB = skillNotice("beta", "acme/skills", prev, curr);
  const lagging = skillNotice("gamma", "acme/skills", prev, mid);

  const inputs = [
    { notice: togetherA, folder: "skills/alpha" },
    { notice: lagging, folder: "skills/gamma" },
    { notice: togetherB, folder: "skills/beta" },
  ];

  const grouped = groupSharedCommitNotices(inputs);
  assert.equal(grouped.groups.length, 2);
  assert.equal(grouped.individual.length, 0);
  assert.equal(grouped.groups[0].items.length, 2);
  assert.equal(grouped.groups[1].items.length, 1);
  assert.equal(grouped.groups[1].currentVersion, mid);

  const section = sharedCommitGroupsSection(inputs);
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
  const rows = extractTopLevelRows(html);
  assert.equal(rows.length, 2);

  const links = extractLinks(html);
  assert.equal(links.length, 2);
  assert.deepEqual(
    links.map((link) => link.attrs.href),
    [togetherA.changesUrl, lagging.changesUrl],
  );
  assert.equal(
    new Set(links.map((link) => link.accessibleName)).size,
    links.length,
  );
  assert.ok(rows[0].includes("skills/alpha"));
  assert.ok(rows[0].includes("skills/beta"));
  assert.ok(!rows[0].includes("skills/gamma"));
  assert.ok(rows[1].includes("skills/gamma"));
  assert.ok(rows[1].includes(mid));
});

test("keeps reversed ranges and same labels from different repositories distinct", () => {
  const prev = "c".repeat(40);
  const curr = "d".repeat(40);
  const repoOneForward = skillNotice("shared-label", "acme/one", prev, curr);
  const repoOneReversed = skillNotice("shared-label", "acme/one", curr, prev);
  const repoTwoForward = skillNotice("shared-label", "acme/two", prev, curr);

  const inputs = [
    { notice: repoOneForward, folder: "skills/shared" },
    { notice: repoOneReversed, folder: "skills/shared" },
    { notice: repoTwoForward, folder: "skills/shared" },
  ];

  const grouped = groupSharedCommitNotices(inputs);
  assert.equal(grouped.groups.length, 3);
  assert.equal(grouped.individual.length, 0);

  const section = sharedCommitGroupsSection(inputs);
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
  const rows = extractTopLevelRows(html);
  assert.equal(rows.length, 3);

  const links = extractLinks(html);
  assert.equal(links.length, 3);
  assert.deepEqual(
    links.map((link) => link.attrs.href),
    [
      repoOneForward.changesUrl,
      repoOneReversed.changesUrl,
      repoTwoForward.changesUrl,
    ],
  );
  assert.equal(
    new Set(links.map((link) => link.accessibleName)).size,
    links.length,
  );
  assert.ok(rows[0].includes("github.com/acme/one"));
  assert.ok(rows[1].includes("github.com/acme/one"));
  assert.ok(rows[2].includes("github.com/acme/two"));
});

test("handles a mixed tool update and unavailable links without constructing destinations", () => {
  const prev = "e".repeat(40);
  const curr = "f".repeat(40);
  const skillA = skillNotice("lint", "acme/skills", prev, curr);
  const skillB = skillNotice("format", "acme/skills", prev, curr);
  const unavailableSkill = {
    kind: "skill",
    name: "offline-skill",
    server: null,
    previousVersion: "4".repeat(40),
    currentVersion: "5".repeat(40),
    changesUrl: null,
    changedFields: [],
    text: "offline-skill changed. No comparison is available.",
  };
  const mismatchedSkill = {
    kind: "skill",
    name: "mismatched-skill",
    server: null,
    previousVersion: "6".repeat(40),
    currentVersion: "7".repeat(40),
    changesUrl: `https://github.com/acme/skills/compare/${"7".repeat(40)}...${"6".repeat(40)}`,
    changedFields: [],
    text: "mismatched-skill changed.",
  };
  const toolWithFields = toolNotice(
    "check_links",
    "site-tools",
    "1".repeat(64),
    "2".repeat(64),
    ["description", "inputSchema"],
  );
  const toolWithExternalUrl = {
    kind: "tool",
    name: "search",
    server: "docs-tools",
    previousVersion: `sha256:${"8".repeat(64)}`,
    currentVersion: `sha256:${"9".repeat(64)}`,
    changesUrl: "https://github.com/acme/docs-tools/releases/tag/v2.0.0",
    changedFields: ["description"],
    text: "search on server docs-tools changed.",
  };

  const inputs = [
    { notice: skillA, folder: "skills/lint" },
    toolWithFields,
    { notice: skillB, folder: "skills/format" },
    { notice: unavailableSkill, folder: "skills/offline" },
    { notice: mismatchedSkill, folder: "skills/mismatched" },
    toolWithExternalUrl,
  ];

  const grouped = groupSharedCommitNotices(inputs);
  assert.equal(grouped.groups.length, 1);
  assert.equal(grouped.individual.length, 4);

  const section = sharedCommitGroupsSection(inputs);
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
  const rows = extractTopLevelRows(html);
  assert.equal(rows.length, 5);

  const links = extractLinks(html);
  assert.equal(links.length, 3);
  assert.deepEqual(
    links.map((link) => link.attrs.href),
    [
      skillA.changesUrl,
      mismatchedSkill.changesUrl,
      toolWithExternalUrl.changesUrl,
    ],
  );
  assert.equal(
    new Set(links.map((link) => link.accessibleName)).size,
    links.length,
  );
  assert.match(html, /tool: check_links on server site-tools/);
  assert.match(html, /Changed fields: description, inputSchema\./);
  assert.match(html, /No comparison is available\./);
  assert.ok(html.includes(unavailableSkill.previousVersion));
  assert.ok(html.includes(unavailableSkill.currentVersion));
});

test("escapes HTML-significant characters and strips unsafe control characters", () => {
  const prev = `${"a".repeat(12)}${"1".repeat(28)}`;
  const curr = `${"a".repeat(12)}${"2".repeat(28)}`;
  const trickyName = `check <&> "quoted" 'single'\u202e`;
  const trickyFolder = `skills/<dir>&"a"\u0007`;
  const first = skillNotice(trickyName, "acme/skills", prev, curr);
  const second = skillNotice("plain", "acme/skills", prev, curr);

  const section = sharedCommitGroupsSection([
    { notice: first, folder: trickyFolder },
    { notice: second, folder: "skills/plain" },
  ]);
  assert.ok(section !== null);
  const html = renderNodes([section]);

  assert.ok(!html.includes("<dir>"));
  assert.ok(!html.includes("\u202e"));
  assert.ok(!html.includes("\u0007"));
  assert.ok(html.includes("&lt;&amp;&gt; &quot;quoted&quot; &#39;single&#39;"));
  assert.ok(html.includes("skills/&lt;dir&gt;&amp;&quot;a&quot;"));
  assert.doesNotMatch(html, /aria-label="[^"]*<[^"]*"/);

  // Single skill sharing a 12-char prefix falls back to full versions in aria-label
  const singleHtml = renderNodes([
    sharedCommitGroupsSection([{ notice: first, folder: trickyFolder }]),
  ]);
  const singleLinks = extractLinks(singleHtml);
  assert.equal(singleLinks.length, 1);
  assert.ok(singleLinks[0].accessibleName.includes(prev));
  assert.ok(singleLinks[0].accessibleName.includes(curr));
});

test("returns null for empty, null, or undefined inputs and never alters approval outcomes", () => {
  assert.equal(sharedCommitGroupsSection([]), null);
  assert.equal(sharedCommitGroupsSection(null), null);
  assert.equal(sharedCommitGroupsSection(undefined), null);
  assert.deepEqual(groupSharedCommitNotices([]), {
    groups: [],
    individual: [],
  });

  const decision = decideApproval({
    operation: "load",
    itemId: "acme/skills/skills/a",
    scope: "belt",
    scopeId: "sample-belt",
    setting: "one-time",
    currentVersion: "b".repeat(40),
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "sample-belt",
      setting: "one-time",
      operations: ["load"],
      itemId: "acme/skills/skills/a",
      approvedVersion: "a".repeat(40),
    },
  });
  const decisionSnapshot = JSON.stringify(decision);
  assert.equal(decision.outcome, "approval-required");
  assert.equal(
    createUpdateNotice(decision, {
      kind: "skill",
      name: "a",
      repository: "acme/skills",
      previousCommit: "a".repeat(40),
      currentCommit: "b".repeat(40),
    }),
    null,
  );
  assert.equal(JSON.stringify(decision), decisionSnapshot);
});
