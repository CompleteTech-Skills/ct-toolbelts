import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  buildNoticeChangeLinkAccessibility,
  noticeChangeLinkAccessibilitySection,
  noticeChangeLinkAccessibilityView,
} from "../packages/picker/src/notice-change-link-accessibility.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const softWarning = Object.freeze({
  outcome: "soft-warning",
  reason:
    "The approved item changed; updates remain covered with a soft warning.",
  requiresHumanApproval: false,
});

const allowed = Object.freeze({
  outcome: "allowed",
  reason: "The exact approved version matches.",
  requiresHumanApproval: false,
});

const approvalRequired = Object.freeze({
  outcome: "approval-required",
  reason: "This item needs approval.",
  requiresHumanApproval: true,
});

function skillIdentity(repo, path) {
  return { kind: "skill", repo, path };
}

function toolIdentity(server, name) {
  return { kind: "tool", server, name };
}

function rowId(identity) {
  return identity.kind === "skill"
    ? JSON.stringify(["skill", identity.repo, identity.path])
    : JSON.stringify(["tool", identity.server, identity.name]);
}

function makeFacts(itemId, currentVersion, approvedVersion, overrides = {}) {
  return {
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time-plus-updates",
    itemId,
    currentVersion,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:demo",
      setting: "one-time-plus-updates",
      operations: ["load"],
      itemId,
      approvedVersion,
    },
    ...overrides,
  };
}

function makeSkillEvidence(
  repo,
  path,
  name,
  previousCommit,
  currentCommit,
  factOverrides = {},
) {
  const identity = skillIdentity(repo, path);
  const itemId = `${repo}/${path}`;
  return {
    identity,
    facts: makeFacts(itemId, currentCommit, previousCommit, factOverrides),
    item: {
      kind: "skill",
      itemId,
      name,
      repository: repo,
      currentCommit,
    },
  };
}

function makeToolEvidence(
  server,
  name,
  previousFingerprint,
  currentFingerprint,
  changedFields = [],
  factOverrides = {},
) {
  const identity = toolIdentity(server, name);
  const itemId = `${server}/${name}`;
  return {
    identity,
    facts: makeFacts(
      itemId,
      currentFingerprint,
      previousFingerprint,
      factOverrides,
    ),
    item: {
      kind: "tool",
      itemId,
      name,
      server,
      currentFingerprint,
      changedFields,
    },
  };
}

function makeRow(identity, name, version, decision = softWarning) {
  return {
    id: rowId(identity),
    kind: identity.kind,
    name,
    version,
    decision,
  };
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

test("forward and reverse updates produce distinct links with direction and visible warnings", () => {
  const prev = "a".repeat(40);
  const curr = "b".repeat(40);
  const repo = "github.com/acme/skills";
  const forwardId = skillIdentity(repo, "skills/forward");
  const reverseId = skillIdentity(repo, "skills/reverse");

  const rows = [
    makeRow(forwardId, "site-check", curr),
    makeRow(reverseId, "site-check", prev),
  ];
  const binding = {
    operation: "load",
    evidence: [
      makeSkillEvidence(repo, "skills/forward", "site-check", prev, curr),
      makeSkillEvidence(repo, "skills/reverse", "site-check", curr, prev),
    ],
  };

  const rowsSnapshot = JSON.stringify(rows);
  const bindingSnapshot = JSON.stringify(binding);

  const result = buildNoticeChangeLinkAccessibility(rows, binding);
  assert.equal(result.links.length, 2);
  assert.equal(result.notices.length, 2);
  assert.equal(result.textOnlyNotices.length, 0);

  const view = noticeChangeLinkAccessibilityView(rows, binding);
  assert.deepEqual(accessibilityProblems(view), []);

  const html = renderPage(view);
  const links = extractLinks(html);
  assert.equal(links.length, 2);

  // Names read in isolation must be distinct and carry item, folder, repo, and direction.
  assert.equal(
    new Set(links.map((link) => link.accessibleName)).size,
    links.length,
  );
  assert.equal(
    links[0].attrs.href,
    `https://github.com/acme/skills/compare/${prev}...${curr}`,
  );
  assert.equal(
    links[1].attrs.href,
    `https://github.com/acme/skills/compare/${curr}...${prev}`,
  );
  assert.equal(links[0].attrs.rel, "noopener noreferrer");
  assert.equal(links[0].attrs.target, "_blank");

  assert.ok(links[0].accessibleName.includes("site-check"));
  assert.ok(links[0].accessibleName.includes("skills/forward"));
  assert.ok(links[0].accessibleName.includes(repo));
  assert.match(links[0].accessibleName, /from a{12} to b{12}/);

  assert.ok(links[1].accessibleName.includes("site-check"));
  assert.ok(links[1].accessibleName.includes("skills/reverse"));
  assert.ok(links[1].accessibleName.includes(repo));
  assert.match(links[1].accessibleName, /from b{12} to a{12}/);

  // Visible warnings include item name, folder, repo, and both full versions.
  assert.ok(html.includes("site-check"));
  assert.ok(html.includes("skills/forward"));
  assert.ok(html.includes("skills/reverse"));
  assert.ok(html.includes(prev));
  assert.ok(html.includes(curr));

  // Inputs are untouched and approval decisions are unchanged.
  assert.equal(JSON.stringify(rows), rowsSnapshot);
  assert.equal(JSON.stringify(binding), bindingSnapshot);
});

test("two folders sharing one comparison reuse one destination and name both folders", () => {
  const prev = "1".repeat(40);
  const curr = "2".repeat(40);
  const repo = "github.com/acme/skills";
  const alpha = skillIdentity(repo, "skills/alpha");
  const beta = skillIdentity(repo, "skills/beta");

  const rows = [
    makeRow(alpha, "shared-check", curr),
    makeRow(beta, "shared-check", curr),
  ];
  const binding = {
    operation: "load",
    evidence: [
      makeSkillEvidence(repo, "skills/alpha", "shared-check", prev, curr),
      makeSkillEvidence(repo, "skills/beta", "shared-check", prev, curr),
    ],
  };

  const result = buildNoticeChangeLinkAccessibility(rows, binding);
  assert.equal(result.links.length, 1);
  assert.equal(result.notices.length, 2);
  assert.equal(result.textOnlyNotices.length, 0);

  const view = noticeChangeLinkAccessibilityView(rows, binding);
  assert.deepEqual(accessibilityProblems(view), []);

  const html = renderNodes(view.body);
  const links = extractLinks(html);
  assert.equal(links.length, 1);
  assert.equal(
    links[0].attrs.href,
    `https://github.com/acme/skills/compare/${prev}...${curr}`,
  );
  assert.ok(links[0].accessibleName.includes("shared-check"));
  assert.ok(links[0].accessibleName.includes("skills/alpha"));
  assert.ok(links[0].accessibleName.includes("skills/beta"));
  assert.ok(links[0].accessibleName.includes(repo));
  assert.match(links[0].accessibleName, /from 1{12} to 2{12}/);

  // Visible warnings still show each folder and both versions.
  assert.ok(html.includes("skills/alpha"));
  assert.ok(html.includes("skills/beta"));
  assert.ok(html.includes(prev));
  assert.ok(html.includes(curr));
});

test("equal names across different repositories and colliding short commit prefixes are disambiguated", () => {
  const sharedPrefix = "deadbeef0123";
  const prevA = `${sharedPrefix}${"1".repeat(28)}`;
  const currA = `${sharedPrefix}${"2".repeat(28)}`;
  const prevB = `${sharedPrefix}${"3".repeat(28)}`;
  const currB = `${sharedPrefix}${"4".repeat(28)}`;

  const repoOne = "github.com/acme/one";
  const repoTwo = "github.com/acme/two";

  const oneA = skillIdentity(repoOne, "skills/check");
  const twoA = skillIdentity(repoTwo, "skills/check");
  const oneB = skillIdentity(repoOne, "skills/check-next");

  const rows = [
    makeRow(oneA, "check", currA),
    makeRow(twoA, "check", currA),
    makeRow(oneB, "check", currB),
  ];
  const binding = {
    operation: "load",
    evidence: [
      makeSkillEvidence(repoOne, "skills/check", "check", prevA, currA),
      makeSkillEvidence(repoTwo, "skills/check", "check", prevA, currA),
      makeSkillEvidence(repoOne, "skills/check-next", "check", prevB, currB),
    ],
  };

  const view = noticeChangeLinkAccessibilityView(rows, binding);
  assert.deepEqual(accessibilityProblems(view), []);

  const links = extractLinks(renderNodes(view.body));
  assert.equal(links.length, 3);
  assert.equal(
    new Set(links.map((link) => link.accessibleName)).size,
    links.length,
  );

  // Same repo/folder/name pair vs other repo: repository disambiguates.
  assert.ok(links[0].accessibleName.includes(repoOne));
  assert.ok(links[1].accessibleName.includes(repoTwo));
  assert.ok(links[2].accessibleName.includes("skills/check-next"));

  // Colliding 12-char prefix forces full commit identifiers in accessible names.
  assert.ok(links[0].accessibleName.includes(prevA));
  assert.ok(links[0].accessibleName.includes(currA));
  assert.ok(links[1].accessibleName.includes(prevA));
  assert.ok(links[1].accessibleName.includes(currA));
  assert.ok(links[2].accessibleName.includes(prevB));
  assert.ok(links[2].accessibleName.includes(currB));
});

test("distinct links with equal short prefixes across pairs escalate to full commits", () => {
  const prevPrefix = "abcdef012345";
  const currPrefix = "9876543210fe";
  const prevOne = `${prevPrefix}${"0".repeat(28)}`;
  const prevTwo = `${prevPrefix}${"f".repeat(28)}`;
  const currOne = `${currPrefix}${"1".repeat(28)}`;
  const currTwo = `${currPrefix}${"2".repeat(28)}`;
  const repo = "github.com/acme/skills";

  const first = skillIdentity(repo, "skills/tool");
  const second = skillIdentity(repo, "skills/tool-b");

  const rows = [
    makeRow(first, "tool", currOne),
    makeRow(second, "tool", currTwo),
  ];
  const binding = {
    operation: "load",
    evidence: [
      makeSkillEvidence(repo, "skills/tool", "tool", prevOne, currOne),
      makeSkillEvidence(repo, "skills/tool-b", "tool", prevTwo, currTwo),
    ],
  };

  const links = extractLinks(
    renderNodes(noticeChangeLinkAccessibilityView(rows, binding).body),
  );
  assert.equal(links.length, 2);
  assert.equal(new Set(links.map((link) => link.accessibleName)).size, 2);
  assert.ok(links[0].accessibleName.includes(prevOne));
  assert.ok(links[0].accessibleName.includes(currOne));
  assert.ok(links[1].accessibleName.includes(prevTwo));
  assert.ok(links[1].accessibleName.includes(currTwo));
});

test("notices without comparison destinations remain readable as text and non-warnings are excluded", () => {
  const prev = "3".repeat(40);
  const curr = "4".repeat(40);
  const prevFp = `sha256:${"5".repeat(64)}`;
  const currFp = `sha256:${"6".repeat(64)}`;
  const repo = "github.com/acme/skills";

  const linked = skillIdentity(repo, "skills/lint");
  const unverified = skillIdentity(repo, "skills/missing-evidence");
  const tool = toolIdentity("server-a", "check_links");
  const unchanged = skillIdentity(repo, "skills/unchanged");
  const needsApproval = skillIdentity(repo, "skills/new");

  const rows = [
    makeRow(linked, "lint", curr, softWarning),
    makeRow(unverified, "missing-evidence", curr, softWarning),
    makeRow(tool, "check_links", currFp, softWarning),
    makeRow(unchanged, "unchanged", prev, allowed),
    makeRow(needsApproval, "new", curr, approvalRequired),
  ];
  const binding = {
    operation: "load",
    evidence: [
      makeSkillEvidence(repo, "skills/lint", "lint", prev, curr),
      makeToolEvidence("server-a", "check_links", prevFp, currFp, [
        "description",
      ]),
      makeSkillEvidence(repo, "skills/unchanged", "unchanged", prev, prev),
      makeSkillEvidence(repo, "skills/new", "new", prev, curr),
    ],
  };

  const result = buildNoticeChangeLinkAccessibility(rows, binding);
  assert.equal(result.links.length, 1);
  assert.equal(result.notices.length, 3);
  assert.equal(result.textOnlyNotices.length, 2);

  const view = noticeChangeLinkAccessibilityView(rows, binding);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes(view.body);
  const links = extractLinks(html);
  assert.equal(links.length, 1);
  assert.equal(
    links[0].attrs.href,
    `https://github.com/acme/skills/compare/${prev}...${curr}`,
  );

  // Readable text-only warnings preserved with no invented links.
  assert.match(html, /missing-evidence/);
  assert.match(html, /No comparison link is available\./);
  assert.match(html, /check_links on server server-a/);
  assert.match(html, /Changed fields: description\./);
  assert.ok(html.includes(prevFp));
  assert.ok(html.includes(currFp));
  assert.doesNotMatch(html, /skills\/unchanged/);
  assert.doesNotMatch(html, /skills\/new/);

  // Approval decisions stay unchanged.
  assert.equal(rows[3].decision.outcome, "allowed");
  assert.equal(rows[4].decision.outcome, "approval-required");
});

test("reordering rows preserves destinations and keeps accessible names stable", () => {
  const prev = "7".repeat(40);
  const curr = "8".repeat(40);
  const repoOne = "github.com/acme/one";
  const repoTwo = "github.com/acme/two";

  const sharedA = skillIdentity(repoOne, "skills/alpha");
  const sharedB = skillIdentity(repoOne, "skills/beta");
  const reversed = skillIdentity(repoOne, "skills/gamma");
  const otherRepo = skillIdentity(repoTwo, "skills/alpha");
  const tool = toolIdentity("server-x", "lint");
  const prevFp = `sha256:${"a".repeat(64)}`;
  const currFp = `sha256:${"b".repeat(64)}`;

  const originalRows = [
    makeRow(sharedA, "alpha", curr),
    makeRow(sharedB, "beta", curr),
    makeRow(reversed, "gamma", prev),
    makeRow(otherRepo, "alpha", curr),
    makeRow(tool, "lint", currFp),
  ];
  const reorderedRows = [
    originalRows[4],
    originalRows[3],
    originalRows[1],
    originalRows[2],
    originalRows[0],
  ];
  const binding = {
    operation: "load",
    evidence: [
      makeSkillEvidence(repoOne, "skills/alpha", "alpha", prev, curr),
      makeSkillEvidence(repoOne, "skills/beta", "beta", prev, curr),
      makeSkillEvidence(repoOne, "skills/gamma", "gamma", curr, prev),
      makeSkillEvidence(repoTwo, "skills/alpha", "alpha", prev, curr),
      makeToolEvidence("server-x", "lint", prevFp, currFp, ["title"]),
    ],
  };

  const mapByHref = (rows) => {
    const html = renderNodes(
      noticeChangeLinkAccessibilityView(rows, binding).body,
    );
    return new Map(
      extractLinks(html).map((link) => [link.attrs.href, link.accessibleName]),
    );
  };

  const firstMap = mapByHref(originalRows);
  const secondMap = mapByHref(reorderedRows);
  assert.equal(firstMap.size, 3);
  assert.equal(secondMap.size, 3);
  for (const [href, name] of firstMap) {
    assert.equal(secondMap.get(href), name);
  }
});

test("handles empty input, unavailable-only reviews, and strips unsafe control characters", () => {
  assert.equal(noticeChangeLinkAccessibilitySection([], null), null);
  assert.equal(
    noticeChangeLinkAccessibilitySection(undefined, undefined),
    null,
  );
  assert.deepEqual(buildNoticeChangeLinkAccessibility([], null), {
    links: [],
    textOnlyNotices: [],
    notices: [],
  });

  const emptyView = noticeChangeLinkAccessibilityView([], null);
  assert.deepEqual(accessibilityProblems(emptyView), []);
  assert.equal(extractLinks(renderNodes(emptyView.body)).length, 0);

  const prev = "9".repeat(40);
  const curr = "0".repeat(40);
  const repo = "github.com/acme/skills";
  const trickyName = `check <&> "q"\u202e\u0007`;
  const trickyPath = `skills/<dir>&"x"`;
  const id = skillIdentity(repo, trickyPath);
  const rows = [makeRow(id, trickyName, curr)];
  const binding = {
    operation: "load",
    evidence: [makeSkillEvidence(repo, trickyPath, trickyName, prev, curr)],
  };

  const view = noticeChangeLinkAccessibilityView(rows, binding);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes(view.body);
  assert.ok(!html.includes("<dir>"));
  assert.ok(!html.includes("\u202e"));
  assert.ok(!html.includes("\u0007"));
  assert.ok(html.includes("&lt;&amp;&gt; &quot;q&quot;"));
  assert.ok(html.includes("skills/&lt;dir&gt;&amp;&quot;x&quot;"));
});
