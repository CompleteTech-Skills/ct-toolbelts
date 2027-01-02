import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import {
  buildNoticeCompareScopeLabels,
  noticeCompareScopeLabelsSection,
  noticeCompareScopeLabelsView,
} from "../packages/picker/src/notice-compare-scope-labels.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const decision = {
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
};

const commitA = `${"a".repeat(12)}${"1".repeat(28)}`;
const commitB = `${"a".repeat(12)}${"2".repeat(28)}`;
const commitC = `${"c".repeat(12)}${"3".repeat(28)}`;
const commitD = `${"d".repeat(12)}${"4".repeat(28)}`;

const skillNotice = (name, repository, previousCommit, currentCommit) =>
  createUpdateNotice(decision, {
    kind: "skill",
    name,
    repository,
    previousCommit,
    currentCommit,
  });

const toolNotice = (name, server, changedFields, prevHex, currHex) =>
  createUpdateNotice(decision, {
    kind: "tool",
    name,
    server,
    previousFingerprint: `sha256:${prevHex}`,
    currentFingerprint: `sha256:${currHex}`,
    changedFields,
  });

function extractLinks(html) {
  const links = [];
  const pattern = /<a\s+([^>]*)>([\s\S]*?)<\/a>/g;
  for (const match of html.matchAll(pattern)) {
    const attrs = match[1] ?? "";
    const text = match[2] ?? "";
    const hrefMatch = /href="([^"]*)"/.exec(attrs);
    const ariaMatch = /aria-label="([^"]*)"/.exec(attrs);
    links.push({
      href: hrefMatch?.[1] ?? null,
      ariaLabel: ariaMatch?.[1] ?? null,
      text,
    });
  }
  return links;
}

test("labels a single folder skill notice with exact versions and repository-wide scope", () => {
  const notice = skillNotice("site-check", "example/skills", commitA, commitB);
  const facts = [
    { folder: "skills/site-check", repository: "github.com/example/skills" },
  ];

  const result = buildNoticeCompareScopeLabels([notice], facts);
  assert.equal(result.items.length, 1);
  assert.equal(result.sharedDestinations.length, 0);

  const item = result.items[0];
  assert.equal(item.folderStatus, "provided");
  assert.equal(item.folder, "skills/site-check");
  assert.equal(item.destination, "example/skills");
  assert.equal(item.previousVersion, commitA);
  assert.equal(item.currentVersion, commitB);
  assert.ok(item.accessibleLinkName.startsWith(item.visibleLinkText));

  const html = renderNodes([noticeCompareScopeLabelsSection([notice], facts)]);
  const links = extractLinks(html);
  assert.equal(links.length, 1);
  assert.equal(
    links[0].href,
    `https://github.com/example/skills/compare/${commitA}...${commitB}`,
  );
  assert.ok(links[0].text.includes("site-check"));
  assert.ok(links[0].text.includes("skills/site-check"));
  assert.ok(links[0].text.includes(commitA));
  assert.ok(links[0].text.includes(commitB));
  assert.ok(links[0].text.includes("example/skills"));
  assert.ok(links[0].text.includes("repository-wide"));
  assert.ok(links[0].ariaLabel.includes(links[0].text));
  assert.match(html, /not a folder-only diff/i);
  assert.match(html, /not every change.*necessarily concerns this skill/i);
});

test("distinguishes two folders with identical skill names sharing one destination", () => {
  const first = skillNotice(
    "shared-skill",
    "example/monorepo",
    commitA,
    commitB,
  );
  const second = skillNotice(
    "shared-skill",
    "example/monorepo",
    commitA,
    commitB,
  );
  const facts = [
    { folder: "skills/alpha", repository: "example/monorepo" },
    { folder: "skills/beta", repository: "github.com/example/monorepo" },
  ];

  const result = buildNoticeCompareScopeLabels([first, second], facts);
  assert.equal(result.items.length, 2);
  assert.equal(result.sharedDestinations.length, 1);
  assert.equal(result.sharedDestinations[0].noticeCount, 2);
  assert.deepEqual(result.sharedDestinations[0].distinctFolders, [
    "skills/alpha",
    "skills/beta",
  ]);
  assert.equal(result.sharedDestinations[0].hasMissingFolder, false);
  assert.match(
    result.sharedDestinations[0].explanation,
    /not every change necessarily concerns each skill/i,
  );

  const html = renderPage(noticeCompareScopeLabelsView([first, second], facts));
  const links = extractLinks(html);
  assert.equal(links.length, 2);
  assert.equal(links[0].href, links[1].href);
  assert.notEqual(links[0].text, links[1].text);
  assert.notEqual(links[0].ariaLabel, links[1].ariaLabel);

  assert.ok(links[0].text.includes("skills/alpha"));
  assert.ok(links[1].text.includes("skills/beta"));
  assert.ok(links[0].ariaLabel.includes("skills/alpha"));
  assert.ok(links[1].ariaLabel.includes("skills/beta"));
  assert.ok(
    links[0].ariaLabel.includes("shared destination used by 2 notices"),
  );
  assert.ok(
    links[1].ariaLabel.includes("shared destination used by 2 notices"),
  );
  assert.ok(links[0].ariaLabel.startsWith(links[0].text));
  assert.ok(links[1].ariaLabel.startsWith(links[1].text));
  assert.match(html, /Shared comparison destinations/);
  assert.match(html, /2 notices share the repository-wide comparison/);
  assert.match(
    html,
    /2 shared|1 shared repository-wide comparison destination/,
  );
});

test("keeps reversed version pairs as distinct comparison destinations", () => {
  const forward = skillNotice("parser", "example/skills", commitA, commitB);
  const reverse = skillNotice("parser", "example/skills", commitB, commitA);
  const facts = [
    { folder: "skills/parser", repository: "example/skills" },
    { folder: "skills/parser", repository: "example/skills" },
  ];

  const result = buildNoticeCompareScopeLabels([forward, reverse], facts);
  assert.equal(result.sharedDestinations.length, 0);
  assert.equal(result.items[0].sharedCount, 1);
  assert.equal(result.items[1].sharedCount, 1);

  const html = renderNodes([
    noticeCompareScopeLabelsSection([forward, reverse], facts),
  ]);
  const links = extractLinks(html);
  assert.equal(links.length, 2);
  assert.notEqual(links[0].href, links[1].href);
  assert.notEqual(links[0].text, links[1].text);
  assert.notEqual(links[0].ariaLabel, links[1].ariaLabel);
  assert.ok(links[0].text.includes(`from ${commitA} to ${commitB}`));
  assert.ok(links[1].text.includes(`from ${commitB} to ${commitA}`));
  assert.doesNotMatch(html, /Shared comparison destinations/);
});

test("handles missing folder evidence without guessing a folder", () => {
  const first = skillNotice("alpha", "example/skills", commitA, commitB);
  const second = skillNotice("alpha", "example/skills", commitA, commitB);
  const third = skillNotice("beta", "example/skills", commitC, commitD);
  const facts = [
    { folder: "skills/alpha", repository: "example/skills" },
    { folder: "   ", repository: "example/skills" },
    null,
  ];

  const result = buildNoticeCompareScopeLabels([first, second, third], facts);
  assert.equal(result.items[0].folderStatus, "provided");
  assert.equal(result.items[1].folderStatus, "missing");
  assert.equal(result.items[1].folder, null);
  assert.equal(result.items[2].folderStatus, "missing");
  assert.equal(result.sharedDestinations.length, 1);
  assert.equal(result.sharedDestinations[0].hasMissingFolder, true);
  assert.deepEqual(result.sharedDestinations[0].distinctFolders, [
    "skills/alpha",
  ]);

  const html = renderNodes([
    noticeCompareScopeLabelsSection([first, second, third], facts),
  ]);
  const links = extractLinks(html);
  assert.equal(links.length, 3);
  assert.ok(links[0].text.includes("in folder skills/alpha"));
  assert.ok(links[1].text.includes("(folder not provided)"));
  assert.ok(links[2].text.includes("(folder not provided)"));
  assert.match(html, /Folder: Not provided \(evidence missing\)\./);
  assert.match(html, /Some notices do not have matching folder evidence\./);
});

test("does not assume folder scope when folder fact repository mismatches destination", () => {
  const notice = skillNotice("lint", "example/repo-one", commitA, commitB);
  const facts = [{ folder: "skills/lint", repository: "example/repo-two" }];

  const result = buildNoticeCompareScopeLabels([notice], facts);
  assert.equal(result.items[0].folderStatus, "mismatch");
  assert.equal(result.items[0].folder, null);
  assert.ok(
    result.items[0].visibleLinkText.includes("folder repository mismatch"),
  );
  assert.match(
    result.items[0].scopeNote,
    /does not match the comparison destination example\/repo-one/,
  );

  const html = renderNodes([noticeCompareScopeLabelsSection([notice], facts)]);
  assert.match(html, /Folder: Not assumed/);
});

test("renders tool notices with no URL without links and preserves exact fingerprints", () => {
  const prevHex = `${"b".repeat(12)}${"1".repeat(52)}`;
  const currHex = `${"b".repeat(12)}${"2".repeat(52)}`;
  const tool = toolNotice(
    "search",
    "docs-mcp",
    ["description", "inputSchema"],
    prevHex,
    currHex,
  );
  const skill = skillNotice("search", "example/skills", commitA, commitB);
  // Supplying a folder fact for a tool notice must not attach a folder to it.
  const facts = [
    { folder: "should/be-ignored", repository: "example/skills" },
    { folder: "skills/search", repository: "example/skills" },
  ];

  const result = buildNoticeCompareScopeLabels([tool, skill], facts);
  assert.equal(result.items[0].kind, "tool");
  assert.equal(result.items[0].folderStatus, "not-applicable");
  assert.equal(result.items[0].folder, null);
  assert.equal(result.items[0].changesUrl, null);
  assert.equal(result.items[0].visibleLinkText, null);
  assert.equal(result.items[0].accessibleLinkName, null);

  const html = renderNodes([
    noticeCompareScopeLabelsSection([tool, skill], facts),
  ]);
  const links = extractLinks(html);
  assert.equal(links.length, 1);
  assert.ok(links[0].text.includes("skills/search"));
  assert.match(html, /tool: search on server docs-mcp/);
  assert.ok(html.includes(`sha256:${prevHex}`));
  assert.ok(html.includes(`sha256:${currHex}`));
  assert.match(html, /Changed fields: description, inputSchema\./);
  assert.match(html, /No comparison link is available for this tool notice\./);
  assert.doesNotMatch(html, /should\/be-ignored/);
});

test("rejects unsafe non-https or credentialed URLs without throwing during render", () => {
  const unsafeNotices = [
    {
      kind: "skill",
      name: "bad-scheme",
      server: null,
      previousVersion: commitA,
      currentVersion: commitB,
      changesUrl: `http://github.com/example/skills/compare/${commitA}...${commitB}`,
      changedFields: [],
      text: "bad scheme",
    },
    {
      kind: "skill",
      name: "has-creds",
      server: null,
      previousVersion: commitA,
      currentVersion: commitB,
      changesUrl: `https://user:pass@github.com/example/skills/compare/${commitA}...${commitB}`,
      changedFields: [],
      text: "has creds",
    },
  ];

  const result = buildNoticeCompareScopeLabels(unsafeNotices, [
    { folder: "skills/a" },
    { folder: "skills/b" },
  ]);
  assert.equal(result.items[0].changesUrl, null);
  assert.equal(result.items[1].changesUrl, null);

  const html = renderNodes([
    noticeCompareScopeLabelsSection(unsafeNotices, [
      { folder: "skills/a" },
      { folder: "skills/b" },
    ]),
  ]);
  assert.doesNotMatch(html, /<a\b/);
});

test("labels root folder as Root folder (.) and sanitizes control characters and HTML", () => {
  const notice = skillNotice(
    `writer\u202e <&> "quoted"`,
    "example/skills",
    commitA,
    commitB,
  );
  const facts = [{ folder: "." }];

  const result = buildNoticeCompareScopeLabels([notice], facts);
  assert.equal(result.items[0].folderLabel, "Root folder (.)");
  assert.ok(!result.items[0].name.includes("\u202e"));

  const html = renderNodes([noticeCompareScopeLabelsSection([notice], facts)]);
  assert.ok(html.includes("Root folder (.)"));
  assert.match(html, /writer\s+&lt;&amp;&gt; &quot;quoted&quot;/);
});

test("handles null, undefined, and empty notice lists and does not mutate inputs", () => {
  assert.deepEqual(buildNoticeCompareScopeLabels(null), {
    items: [],
    sharedDestinations: [],
  });
  assert.deepEqual(buildNoticeCompareScopeLabels(undefined), {
    items: [],
    sharedDestinations: [],
  });
  assert.deepEqual(buildNoticeCompareScopeLabels([]), {
    items: [],
    sharedDestinations: [],
  });
  assert.equal(noticeCompareScopeLabelsSection([]), null);

  const emptyView = noticeCompareScopeLabelsView([]);
  assert.equal(emptyView.title, "Update comparison link scope");
  assert.equal(emptyView.announcement, null);
  assert.match(renderPage(emptyView), /No update notices to display\./);

  const notice = skillNotice("immut", "example/skills", commitA, commitB);
  const notices = Object.freeze([notice]);
  const facts = Object.freeze([
    Object.freeze({ folder: "skills/immut", repository: "example/skills" }),
  ]);
  const result = buildNoticeCompareScopeLabels(notices, facts);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.items), true);
  assert.equal(Object.isFrozen(result.sharedDestinations), true);
  assert.equal(Object.isFrozen(result.items[0]), true);
});
