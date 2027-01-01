import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  RETURN_TO_REVIEW_ACTION,
  buildDistinctComparisonTargets,
  distinctComparisonTargetsSection,
  distinctComparisonTargetsView,
} from "../packages/picker/src/notice-distinct-comparison-targets.ts";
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

test("groups shared commits across same-name items while naming every item and folder", () => {
  const prev = "a".repeat(40);
  const curr = "b".repeat(40);
  const repo = "github.com/acme/skills";
  const firstId = skillIdentity(repo, "skills/alpha");
  const secondId = skillIdentity(repo, "skills/beta");

  const rows = [
    makeRow(firstId, "shared-name", curr),
    makeRow(secondId, "shared-name", curr),
  ];
  const binding = {
    operation: "load",
    evidence: [
      makeSkillEvidence(repo, "skills/alpha", "shared-name", prev, curr),
      makeSkillEvidence(repo, "skills/beta", "shared-name", prev, curr),
    ],
  };

  const rowsSnapshot = JSON.stringify(rows);
  const bindingSnapshot = JSON.stringify(binding);

  const result = buildDistinctComparisonTargets(rows, binding);
  assert.equal(result.targets.length, 1);
  assert.equal(result.notices.length, 2);
  assert.equal(result.unlinked.length, 0);

  const target = result.targets[0];
  assert.equal(target.repository, repo);
  assert.equal(target.previousVersion, prev);
  assert.equal(target.currentVersion, curr);
  assert.equal(
    target.changesUrl,
    `https://github.com/acme/skills/compare/${prev}...${curr}`,
  );
  assert.deepEqual(
    target.members.map((member) => ({
      name: member.name,
      folder: member.folder,
    })),
    [
      { name: "shared-name", folder: "skills/alpha" },
      { name: "shared-name", folder: "skills/beta" },
    ],
  );

  // Individual notices preserve previous and current versions
  for (const notice of result.notices) {
    assert.equal(notice.previousVersion, prev);
    assert.equal(notice.currentVersion, curr);
    assert.equal(notice.targetNumber, 1);
  }

  const view = distinctComparisonTargetsView(rows, binding);
  assert.deepEqual(accessibilityProblems(view), []);

  const html = renderPage(view);
  const links = extractLinks(html);
  assert.equal(links.length, 1);
  assert.equal(links[0].attrs.href, target.changesUrl);
  assert.equal(links[0].attrs.rel, "noopener noreferrer");
  assert.equal(links[0].attrs.target, "_blank");
  assert.match(links[0].accessibleName, /2 items/);
  assert.ok(html.includes("skills/alpha"));
  assert.ok(html.includes("skills/beta"));
  assert.ok(html.includes(`name="action" value="${RETURN_TO_REVIEW_ACTION}"`));
  assert.ok(html.includes("Back to update review"));
  assert.equal(JSON.stringify(rows), rowsSnapshot);
  assert.equal(JSON.stringify(binding), bindingSnapshot);
});

test("keeps reversed revisions and different repositories separate", () => {
  const prev = "c".repeat(40);
  const curr = "d".repeat(40);
  const repoOne = "github.com/acme/one";
  const repoTwo = "github.com/acme/two";

  const forwardOne = skillIdentity(repoOne, "skills/shared");
  const reverseOne = skillIdentity(repoOne, "skills/reverted");
  const forwardTwo = skillIdentity(repoTwo, "skills/shared");

  const rows = [
    makeRow(forwardOne, "shared", curr),
    makeRow(reverseOne, "shared", prev),
    makeRow(forwardTwo, "shared", curr),
  ];
  const binding = {
    operation: "load",
    evidence: [
      makeSkillEvidence(repoOne, "skills/shared", "shared", prev, curr),
      makeSkillEvidence(repoOne, "skills/reverted", "shared", curr, prev),
      makeSkillEvidence(repoTwo, "skills/shared", "shared", prev, curr),
    ],
  };

  const result = buildDistinctComparisonTargets(rows, binding);
  assert.equal(result.targets.length, 3);
  assert.equal(result.notices.length, 3);
  assert.equal(result.unlinked.length, 0);

  assert.deepEqual(
    result.targets.map((t) => t.changesUrl),
    [
      `https://github.com/acme/one/compare/${prev}...${curr}`,
      `https://github.com/acme/one/compare/${curr}...${prev}`,
      `https://github.com/acme/two/compare/${prev}...${curr}`,
    ],
  );

  const view = distinctComparisonTargetsView(rows, binding);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes(view.body);
  const links = extractLinks(html);
  assert.equal(links.length, 3);
  assert.equal(
    new Set(links.map((link) => link.accessibleName)).size,
    links.length,
  );
  assert.ok(html.includes("Covered by comparison Link 1 above."));
  assert.ok(html.includes("Covered by comparison Link 2 above."));
  assert.ok(html.includes("Covered by comparison Link 3 above."));
});

test("keeps tools with local changes, missing evidence, and policy outcomes intact without invented links", () => {
  const prev = "1".repeat(40);
  const curr = "2".repeat(40);
  const prevFp = `sha256:${"3".repeat(64)}`;
  const currFp = `sha256:${"4".repeat(64)}`;
  const repo = "github.com/acme/skills";

  const linkedSkill = skillIdentity(repo, "skills/lint");
  const missingEvidenceSkill = skillIdentity(repo, "skills/unverified");
  const toolA = toolIdentity("server-a", "check_links");
  const toolB = toolIdentity("server-b", "check_links");
  const unchangedSkill = skillIdentity(repo, "skills/unchanged");
  const newSkill = skillIdentity(repo, "skills/new");

  const rows = [
    makeRow(linkedSkill, "lint", curr, softWarning),
    makeRow(missingEvidenceSkill, "unverified", curr, softWarning),
    makeRow(toolA, "check_links", currFp, softWarning),
    makeRow(toolB, "check_links", currFp, softWarning),
    makeRow(unchangedSkill, "unchanged", prev, allowed),
    makeRow(newSkill, "new", curr, approvalRequired),
  ];
  const binding = {
    operation: "load",
    evidence: [
      makeSkillEvidence(repo, "skills/lint", "lint", prev, curr),
      makeToolEvidence("server-a", "check_links", prevFp, currFp, [
        "description",
      ]),
      makeToolEvidence("server-b", "check_links", prevFp, currFp, [
        "inputSchema",
      ]),
      makeSkillEvidence(repo, "skills/unchanged", "unchanged", prev, prev),
      makeSkillEvidence(repo, "skills/new", "new", prev, curr),
    ],
  };

  const result = buildDistinctComparisonTargets(rows, binding);
  assert.equal(result.targets.length, 1);
  assert.equal(result.notices.length, 4);
  assert.equal(result.unlinked.length, 3);

  const view = distinctComparisonTargetsView(rows, binding);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes(view.body);
  const links = extractLinks(html);
  assert.equal(links.length, 1);
  assert.equal(
    links[0].attrs.href,
    `https://github.com/acme/skills/compare/${prev}...${curr}`,
  );
  assert.match(html, /tool: check_links on server server-a/);
  assert.match(html, /tool: check_links on server server-b/);
  assert.match(html, /Changed fields: description\./);
  assert.match(html, /Changed fields: inputSchema\./);
  assert.match(html, /No comparison evidence is available\./);
  assert.match(html, /No comparison is available\./);
  assert.ok(html.includes(prevFp));
  assert.ok(html.includes(currFp));
  assert.doesNotMatch(html, /unchanged/);
  assert.doesNotMatch(html, /skills\/new/);

  // Policy decisions on rows remain untouched
  assert.equal(rows[4].decision.outcome, "allowed");
  assert.equal(rows[5].decision.outcome, "approval-required");
});

test("refreshed review that loses a link removes the stale link while keeping the item visible", () => {
  const prev = "5".repeat(40);
  const curr = "6".repeat(40);
  const repo = "github.com/acme/skills";
  const alpha = skillIdentity(repo, "skills/alpha");
  const beta = skillIdentity(repo, "skills/beta");

  const initialRows = [
    makeRow(alpha, "alpha", curr),
    makeRow(beta, "beta", curr),
  ];
  const initialBinding = {
    operation: "load",
    evidence: [
      makeSkillEvidence(repo, "skills/alpha", "alpha", prev, curr),
      makeSkillEvidence(repo, "skills/beta", "beta", prev, curr),
    ],
  };

  const before = buildDistinctComparisonTargets(initialRows, initialBinding);
  assert.equal(before.targets.length, 1);
  assert.equal(before.targets[0].members.length, 2);

  // Refresh: alpha loses its evidence, beta's evidence disappears too
  const refreshedBinding = {
    operation: "load",
    evidence: [],
  };
  const after = buildDistinctComparisonTargets(initialRows, refreshedBinding);
  assert.equal(after.targets.length, 0);
  assert.equal(after.notices.length, 2);
  assert.equal(after.unlinked.length, 2);

  const view = distinctComparisonTargetsView(initialRows, refreshedBinding);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes(view.body);
  assert.equal(extractLinks(html).length, 0);
  assert.match(
    html,
    /No comparison links are available for this update review\./,
  );
  assert.match(html, /No comparison evidence is available\./);
  assert.ok(html.includes("alpha"));
  assert.ok(html.includes("beta"));
  assert.ok(html.includes(curr));
  assert.doesNotMatch(html, /compare\//);
});

test("escapes HTML characters, strips unsafe control characters, and handles empty reviews", () => {
  assert.equal(
    distinctComparisonTargetsSection([], { operation: "load", evidence: [] }),
    null,
  );
  assert.equal(distinctComparisonTargetsSection(null, null), null);
  assert.deepEqual(buildDistinctComparisonTargets([], null), {
    targets: [],
    notices: [],
    unlinked: [],
  });

  const prev = `${"a".repeat(12)}${"1".repeat(28)}`;
  const curr = `${"a".repeat(12)}${"2".repeat(28)}`;
  const repo = "github.com/acme/skills";
  const trickyPath = `skills/<dir>&"x"`;
  const trickyName = `check <&> "quoted" 'single'\u202e\u0007`;
  const id = skillIdentity(repo, trickyPath);
  const rows = [makeRow(id, trickyName, curr)];
  const binding = {
    operation: "load",
    evidence: [makeSkillEvidence(repo, trickyPath, trickyName, prev, curr)],
  };

  const view = distinctComparisonTargetsView(rows, binding, {
    returnAction: "back-to-belt",
    returnLabel: "Return to belt review",
    returnHidden: { request: "req-1" },
  });
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes(view.body);
  assert.ok(!html.includes("<dir>"));
  assert.ok(!html.includes("\u202e"));
  assert.ok(!html.includes("\u0007"));
  assert.ok(html.includes("&lt;&amp;&gt; &quot;quoted&quot; &#39;single&#39;"));
  assert.ok(html.includes("skills/&lt;dir&gt;&amp;&quot;x&quot;"));
  assert.ok(html.includes('name="action" value="back-to-belt"'));
  assert.ok(html.includes('name="request" value="req-1"'));
  assert.ok(html.includes("Return to belt review"));

  // Full versions used in aria-label when 12-char prefixes collide
  const links = extractLinks(html);
  assert.equal(links.length, 1);
  assert.ok(links[0].accessibleName.includes(prev));
  assert.ok(links[0].accessibleName.includes(curr));
});
