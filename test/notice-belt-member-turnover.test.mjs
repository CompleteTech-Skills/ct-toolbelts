import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { createUpdateNoticeFromEvidence } from "../packages/core/src/version-notice-evidence.ts";
import { bindNoticeReviewChanges } from "../packages/picker/src/notice-review-binding.ts";
import { beltApprovalView } from "../packages/picker/src/belt-approval.ts";
import { updateNoticesSection } from "../packages/picker/src/picker-update-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const BELT_SCOPE_ID = "belt:member-turnover";
const commit = (ch) => ch.repeat(40);
const fingerprint = (ch) => `sha256:${ch.repeat(64)}`;

function skillId(repo, path) {
  return JSON.stringify(["skill", repo, path]);
}

function toolId(server, name) {
  return JSON.stringify(["tool", server, name]);
}

function buildSkillMember({
  repo,
  path,
  name,
  previousCommit,
  currentCommit,
  setting = "one-time-plus-updates",
  isNewItem = false,
  evidenceOverrides = {},
  factsOverrides = {},
  includeEvidence = true,
}) {
  const itemId = `${repo}/${path}`;
  const evidence = includeEvidence
    ? {
        valid: true,
        scope: "belt",
        scopeId: BELT_SCOPE_ID,
        setting,
        operations: ["load"],
        itemId,
        ...(previousCommit === undefined
          ? {}
          : { approvedVersion: previousCommit }),
        ...evidenceOverrides,
      }
    : undefined;
  const facts = {
    operation: "load",
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    setting,
    itemId,
    currentVersion: currentCommit,
    isNewItem,
    scan: "passed",
    ...(evidence === undefined ? {} : { evidence }),
    ...factsOverrides,
  };
  const item = {
    kind: "skill",
    itemId,
    name,
    repository: repo,
    currentCommit,
  };
  const derived = createUpdateNoticeFromEvidence(facts, item);
  const decision = decideApproval(facts);
  const row = {
    id: skillId(repo, path),
    kind: "skill",
    name,
    version: currentCommit,
    provider: "Example",
    trust: "Community",
    flags: [],
    decision,
  };
  return {
    row,
    evidenceEntry: {
      identity: { kind: "skill", repo, path },
      facts,
      item,
    },
    derived,
    compareUrl:
      previousCommit === undefined
        ? null
        : `https://github.com/${repo.slice("github.com/".length)}/compare/${previousCommit}...${currentCommit}`,
  };
}

function buildToolMember({
  server,
  name,
  previousFingerprint,
  currentFingerprint,
  changedFields = ["description"],
}) {
  const itemId = `${server}/${name}`;
  const facts = {
    operation: "load",
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    setting: "one-time-plus-updates",
    itemId,
    currentVersion: currentFingerprint,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: BELT_SCOPE_ID,
      setting: "one-time-plus-updates",
      operations: ["load"],
      itemId,
      approvedVersion: previousFingerprint,
    },
  };
  const item = {
    kind: "tool",
    itemId,
    name,
    server,
    currentFingerprint,
    changedFields,
  };
  const decision = decideApproval(facts);
  const row = {
    id: toolId(server, name),
    kind: "tool",
    name,
    version: currentFingerprint,
    provider: "Example",
    trust: "Community",
    flags: [],
    decision,
  };
  return {
    row,
    evidenceEntry: {
      identity: { kind: "tool", server, name },
      facts,
      item,
    },
  };
}

function renderRefreshedBelt(members, extraEvidence = [], requestId = "req-1") {
  const rows = members.map((member) => member.row);
  const evidence = [
    ...members.map((member) => member.evidenceEntry),
    ...extraEvidence,
  ];
  const changes = bindNoticeReviewChanges(rows, {
    operation: "load",
    evidence,
  });
  const notices = rows.flatMap((row) => {
    const changed = changes.get(row.id);
    if (!changed) return [];
    const notice = createUpdateNotice(row.decision, changed);
    return notice ? [notice] : [];
  });
  const section = updateNoticesSection(notices);
  const sectionHtml = section === null ? "" : renderNodes([section]);
  const viewHtml = renderNodes(
    beltApprovalView({ requestId, belt: "member-turnover", items: rows }, [], {
      operation: "load",
      evidence,
    }).body,
  );
  return { changes, notices, sectionHtml, viewHtml };
}

function extractHrefs(html) {
  return [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
}

function retainedTool() {
  return buildToolMember({
    server: "ops-tools",
    name: "status_check",
    previousFingerprint: fingerprint("1"),
    currentFingerprint: fingerprint("2"),
    changedFields: ["description", "inputSchema"],
  });
}

test("replacing an updated skill drops its comparison link when the replacement lacks a prior version", () => {
  const original = buildSkillMember({
    repo: "github.com/acme/alpha-skills",
    path: "skills/deploy",
    name: "Deploy",
    previousCommit: commit("a"),
    currentCommit: commit("b"),
  });
  const tool = retainedTool();

  const before = renderRefreshedBelt([original, tool], [], "before");
  assert.deepEqual(extractHrefs(before.sectionHtml), [original.compareUrl]);
  assert.deepEqual(extractHrefs(before.viewHtml), [original.compareUrl]);
  assert.ok(before.sectionHtml.includes(fingerprint("1")));
  assert.ok(before.sectionHtml.includes(fingerprint("2")));
  assert.match(before.sectionHtml, /<li><code>description<\/code><\/li>/);
  assert.match(before.sectionHtml, /<li><code>inputSchema<\/code><\/li>/);
  assert.match(
    before.viewHtml,
    /status_check on server ops-tools changed from sha256:1{12} to sha256:2{12}/,
  );

  // Replace original with another skill bearing the same display name and no prior version.
  const replacementWithoutPrior = buildSkillMember({
    repo: "github.com/beta/beta-skills",
    path: "skills/deploy",
    name: "Deploy",
    previousCommit: undefined,
    currentCommit: commit("d"),
  });
  assert.equal(replacementWithoutPrior.row.decision.outcome, "unverified");
  assert.equal(replacementWithoutPrior.derived.notice, null);

  // Pass stale evidence from the original skill alongside the refreshed belt.
  const after = renderRefreshedBelt(
    [replacementWithoutPrior, tool],
    [original.evidenceEntry],
    "after",
  );
  assert.equal(after.changes.has(original.row.id), false);
  assert.equal(after.changes.has(replacementWithoutPrior.row.id), false);
  assert.deepEqual(extractHrefs(after.sectionHtml), []);
  assert.deepEqual(extractHrefs(after.viewHtml), []);
  assert.ok(!after.sectionHtml.includes(original.compareUrl));
  assert.ok(!after.viewHtml.includes(original.compareUrl));
  assert.ok(!after.sectionHtml.includes("alpha-skills"));
  assert.ok(after.sectionHtml.includes(fingerprint("1")));
  assert.ok(after.sectionHtml.includes(fingerprint("2")));
  assert.match(after.sectionHtml, /<li><code>description<\/code><\/li>/);
  assert.match(after.sectionHtml, /<li><code>inputSchema<\/code><\/li>/);
  assert.match(
    after.viewHtml,
    /status_check on server ops-tools changed from sha256:1{12} to sha256:2{12}/,
  );
});

test("replacement with its own exact identity and prior version receives its own comparison link only", () => {
  const original = buildSkillMember({
    repo: "github.com/acme/alpha-skills",
    path: "skills/deploy",
    name: "Deploy",
    previousCommit: commit("a"),
    currentCommit: commit("b"),
  });
  const replacement = buildSkillMember({
    repo: "github.com/beta/beta-skills",
    path: "skills/deploy",
    name: "Deploy",
    previousCommit: commit("c"),
    currentCommit: commit("d"),
  });
  const tool = retainedTool();

  const before = renderRefreshedBelt([original, tool], [], "before");
  assert.deepEqual(extractHrefs(before.sectionHtml), [original.compareUrl]);
  assert.deepEqual(extractHrefs(before.viewHtml), [original.compareUrl]);

  const after = renderRefreshedBelt(
    [replacement, tool],
    [original.evidenceEntry],
    "after",
  );
  assert.equal(after.changes.has(original.row.id), false);
  assert.equal(after.changes.has(replacement.row.id), true);
  assert.equal(after.changes.has(tool.row.id), true);
  assert.deepEqual(extractHrefs(after.sectionHtml), [replacement.compareUrl]);
  assert.deepEqual(extractHrefs(after.viewHtml), [replacement.compareUrl]);
  assert.ok(!after.sectionHtml.includes(original.compareUrl));
  assert.ok(!after.viewHtml.includes(original.compareUrl));
  assert.ok(after.sectionHtml.includes(fingerprint("1")));
  assert.ok(after.sectionHtml.includes(fingerprint("2")));
  assert.match(
    after.viewHtml,
    /status_check on server ops-tools changed from sha256:1{12} to sha256:2{12}/,
  );
});

test("reintroducing the original alongside the replacement keeps both comparison destinations independent", () => {
  const original = buildSkillMember({
    repo: "github.com/acme/alpha-skills",
    path: "skills/deploy",
    name: "Deploy",
    previousCommit: commit("a"),
    currentCommit: commit("b"),
  });
  const replacement = buildSkillMember({
    repo: "github.com/beta/beta-skills",
    path: "skills/deploy",
    name: "Deploy",
    previousCommit: commit("c"),
    currentCommit: commit("d"),
  });
  const tool = retainedTool();

  const combined = renderRefreshedBelt(
    [original, replacement, tool],
    [],
    "both",
  );
  assert.equal(combined.changes.size, 3);
  assert.deepEqual(extractHrefs(combined.sectionHtml), [
    original.compareUrl,
    replacement.compareUrl,
  ]);
  assert.deepEqual(extractHrefs(combined.viewHtml), [
    original.compareUrl,
    replacement.compareUrl,
  ]);
  assert.equal(
    combined.changes.get(original.row.id).previousCommit,
    commit("a"),
  );
  assert.equal(
    combined.changes.get(original.row.id).currentCommit,
    commit("b"),
  );
  assert.equal(
    combined.changes.get(replacement.row.id).previousCommit,
    commit("c"),
  );
  assert.equal(
    combined.changes.get(replacement.row.id).currentCommit,
    commit("d"),
  );
  assert.ok(combined.sectionHtml.includes(fingerprint("1")));
  assert.ok(combined.sectionHtml.includes(fingerprint("2")));

  const reversed = renderRefreshedBelt(
    [replacement, original, tool],
    [],
    "both-reversed",
  );
  assert.deepEqual(extractHrefs(reversed.sectionHtml), [
    replacement.compareUrl,
    original.compareUrl,
  ]);
  assert.deepEqual(extractHrefs(reversed.viewHtml), [
    replacement.compareUrl,
    original.compareUrl,
  ]);
  assert.ok(reversed.sectionHtml.includes(fingerprint("1")));
  assert.ok(reversed.sectionHtml.includes(fingerprint("2")));
});

test("reintroducing the original alongside an unverified replacement links only the original", () => {
  const original = buildSkillMember({
    repo: "github.com/acme/alpha-skills",
    path: "skills/deploy",
    name: "Deploy",
    previousCommit: commit("a"),
    currentCommit: commit("b"),
  });
  const replacementNoPrior = buildSkillMember({
    repo: "github.com/beta/beta-skills",
    path: "skills/deploy",
    name: "Deploy",
    previousCommit: undefined,
    currentCommit: commit("d"),
  });
  const tool = retainedTool();

  const combined = renderRefreshedBelt(
    [original, replacementNoPrior, tool],
    [],
    "original-plus-unverified",
  );
  assert.equal(combined.changes.has(original.row.id), true);
  assert.equal(combined.changes.has(replacementNoPrior.row.id), false);
  assert.deepEqual(extractHrefs(combined.sectionHtml), [original.compareUrl]);
  assert.deepEqual(extractHrefs(combined.viewHtml), [original.compareUrl]);
  assert.ok(combined.sectionHtml.includes(fingerprint("1")));
  assert.ok(combined.sectionHtml.includes(fingerprint("2")));
});

test("cross-identity, never-ask, new-item, and ambiguous evidence do not bind a replacement comparison link", () => {
  const tool = retainedTool();

  // Evidence tied to the original itemId cannot authorize the replacement.
  const crossIdentity = buildSkillMember({
    repo: "github.com/beta/beta-skills",
    path: "skills/deploy",
    name: "Deploy",
    previousCommit: commit("a"),
    currentCommit: commit("d"),
    evidenceOverrides: {
      itemId: "github.com/acme/alpha-skills/skills/deploy",
    },
  });
  assert.equal(crossIdentity.row.decision.outcome, "approval-required");
  assert.equal(crossIdentity.derived.notice, null);

  // Under never-ask, observedVersions only for the original must not spill onto the replacement.
  const neverAskReplacement = buildSkillMember({
    repo: "github.com/beta/beta-skills",
    path: "skills/deploy",
    name: "Deploy",
    previousCommit: undefined,
    currentCommit: commit("d"),
    setting: "never-ask",
    evidenceOverrides: {
      itemId: undefined,
      observedVersions: [
        {
          itemId: "github.com/acme/alpha-skills/skills/deploy",
          version: commit("a"),
        },
      ],
    },
  });
  assert.equal(neverAskReplacement.row.decision.outcome, "unverified");
  assert.equal(neverAskReplacement.derived.notice, null);

  // A newly added replacement requires approval instead of a soft-warning comparison.
  const newReplacement = buildSkillMember({
    repo: "github.com/gamma/gamma-skills",
    path: "skills/deploy",
    name: "Deploy",
    previousCommit: commit("e"),
    currentCommit: commit("f"),
    isNewItem: true,
  });
  assert.equal(newReplacement.row.decision.outcome, "approval-required");
  assert.equal(newReplacement.derived.notice, null);

  // Duplicate evidence entries for the same replacement identity fail closed.
  const ambiguousReplacement = buildSkillMember({
    repo: "github.com/delta/delta-skills",
    path: "skills/deploy",
    name: "Deploy",
    previousCommit: commit("7"),
    currentCommit: commit("8"),
  });

  const result = renderRefreshedBelt(
    [
      crossIdentity,
      neverAskReplacement,
      newReplacement,
      ambiguousReplacement,
      tool,
    ],
    [ambiguousReplacement.evidenceEntry],
    "fail-closed",
  );
  assert.equal(result.changes.size, 1);
  assert.equal(result.changes.has(tool.row.id), true);
  assert.deepEqual(extractHrefs(result.sectionHtml), []);
  assert.deepEqual(extractHrefs(result.viewHtml), []);
  assert.ok(result.sectionHtml.includes(fingerprint("1")));
  assert.ok(result.sectionHtml.includes(fingerprint("2")));
});

test("same-repository folder turnover with identical display name tracks each path independently", () => {
  const firstFolder = buildSkillMember({
    repo: "github.com/acme/shared-skills",
    path: "skills/v1/deploy",
    name: "Deploy",
    previousCommit: commit("1"),
    currentCommit: commit("2"),
  });
  const secondFolder = buildSkillMember({
    repo: "github.com/acme/shared-skills",
    path: "skills/v2/deploy",
    name: "Deploy",
    previousCommit: commit("3"),
    currentCommit: commit("4"),
  });
  const tool = retainedTool();

  const before = renderRefreshedBelt([firstFolder, tool], [], "v1");
  assert.deepEqual(extractHrefs(before.sectionHtml), [firstFolder.compareUrl]);

  const replaced = renderRefreshedBelt(
    [secondFolder, tool],
    [firstFolder.evidenceEntry],
    "v2",
  );
  assert.deepEqual(extractHrefs(replaced.sectionHtml), [
    secondFolder.compareUrl,
  ]);
  assert.ok(!replaced.sectionHtml.includes(firstFolder.compareUrl));

  const both = renderRefreshedBelt(
    [firstFolder, secondFolder, tool],
    [],
    "v1-and-v2",
  );
  assert.deepEqual(extractHrefs(both.sectionHtml), [
    firstFolder.compareUrl,
    secondFolder.compareUrl,
  ]);
  assert.ok(both.sectionHtml.includes(fingerprint("1")));
  assert.ok(both.sectionHtml.includes(fingerprint("2")));
});
