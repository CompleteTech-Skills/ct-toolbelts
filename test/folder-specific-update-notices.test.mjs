import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNoticeFromEvidence } from "../packages/core/src/version-notice-evidence.ts";
import {
  buildFolderSpecificUpdateNotices,
  folderSpecificUpdateNoticesSection,
} from "../packages/picker/src/folder-specific-update-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const commit = (letter, suffix = "") =>
  `${letter.repeat(40 - suffix.length)}${suffix}`;

const makeSkill = (repo, path, currentCommit, name = "shared-skill") => ({
  kind: "skill",
  name,
  repo,
  path,
  commit: currentCommit,
});

const makeSkillEvidence = ({
  repo,
  path,
  previousCommit,
  currentCommit,
  name = "shared-skill",
  itemId = `${repo}/${path}`,
  setting = "one-time-plus-updates",
  approvedVersion = previousCommit,
  scan = "passed",
}) =>
  createUpdateNoticeFromEvidence(
    {
      operation: "load",
      scope: "belt",
      scopeId: "belt:demo",
      setting,
      itemId,
      currentVersion: currentCommit,
      isNewItem: false,
      scan,
      evidence: {
        valid: true,
        scope: "belt",
        scopeId: "belt:demo",
        setting,
        operations: ["load"],
        itemId,
        approvedVersion,
      },
    },
    {
      kind: "skill",
      itemId,
      name,
      repository: repo,
      currentCommit,
    },
  );

const makeToolEvidence = (server, name, previousHex, currentHex) =>
  createUpdateNoticeFromEvidence(
    {
      operation: "load",
      scope: "belt",
      scopeId: "belt:demo",
      setting: "one-time-plus-updates",
      itemId: `${server}/${name}`,
      currentVersion: `sha256:${currentHex}`,
      isNewItem: false,
      scan: "passed",
      evidence: {
        valid: true,
        scope: "belt",
        scopeId: "belt:demo",
        setting: "one-time-plus-updates",
        operations: ["load"],
        itemId: `${server}/${name}`,
        approvedVersion: `sha256:${previousHex}`,
      },
    },
    {
      kind: "tool",
      itemId: `${server}/${name}`,
      name,
      server,
      currentFingerprint: `sha256:${currentHex}`,
      changedFields: ["description"],
    },
  );

test("distinguishes two same-name skills in different folders with full versions and links", () => {
  const repo = "github.com/acme/skills";
  const oldA = commit("a", "1");
  const newA = commit("b", "2");
  const oldB = commit("c", "3");
  const newB = commit("d", "4");

  const skills = [
    makeSkill(repo, "skills/alpha", newA, "helper"),
    makeSkill(repo, "skills/beta", newB, "helper"),
  ];
  const evidence = [
    makeSkillEvidence({
      repo,
      path: "skills/alpha",
      previousCommit: oldA,
      currentCommit: newA,
      name: "helper",
    }),
    makeSkillEvidence({
      repo,
      path: "skills/beta",
      previousCommit: oldB,
      currentCommit: newB,
      name: "helper",
    }),
  ];

  const result = buildFolderSpecificUpdateNotices(skills, evidence);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.notices), true);
  assert.equal(result.unattributed.length, 0);
  assert.equal(result.notices.length, 2);

  assert.equal(result.notices[0].folder, "skills/alpha");
  assert.equal(result.notices[0].previousVersion, oldA);
  assert.equal(result.notices[0].currentVersion, newA);
  assert.equal(result.notices[0].changesUrl, evidence[0].notice.changesUrl);
  assert.match(result.notices[0].text, /skills\/alpha/);
  assert.ok(result.notices[0].text.includes(oldA));
  assert.ok(result.notices[0].text.includes(newA));

  assert.equal(result.notices[1].folder, "skills/beta");
  assert.equal(result.notices[1].previousVersion, oldB);
  assert.equal(result.notices[1].currentVersion, newB);
  assert.equal(result.notices[1].changesUrl, evidence[1].notice.changesUrl);
  assert.match(result.notices[1].text, /skills\/beta/);
  assert.ok(result.notices[1].text.includes(oldB));
  assert.ok(result.notices[1].text.includes(newB));

  const html = renderNodes([
    folderSpecificUpdateNoticesSection(skills, evidence),
  ]);
  assert.equal((html.match(/<li>/g) ?? []).length, 2);
  assert.match(html, /skills\/alpha/);
  assert.match(html, /skills\/beta/);
  assert.ok(html.includes(oldA));
  assert.ok(html.includes(newA));
  assert.ok(html.includes(oldB));
  assert.ok(html.includes(newB));
  assert.ok(html.includes(evidence[0].notice.changesUrl));
  assert.ok(html.includes(evidence[1].notice.changesUrl));
});

test("distinguishes simultaneous updates to the same commit with an identical comparison link", () => {
  const repo = "github.com/acme/monorepo";
  const oldCommit = commit("1");
  const newCommit = commit("2");
  const expectedUrl = `https://github.com/acme/monorepo/compare/${oldCommit}...${newCommit}`;

  const skills = [
    makeSkill(repo, "packages/one/skill", newCommit, "review"),
    makeSkill(repo, "packages/two/skill", newCommit, "review"),
  ];
  const evidence = [
    makeSkillEvidence({
      repo,
      path: "packages/one/skill",
      previousCommit: oldCommit,
      currentCommit: newCommit,
      name: "review",
    }),
    makeSkillEvidence({
      repo,
      path: "packages/two/skill",
      previousCommit: oldCommit,
      currentCommit: newCommit,
      name: "review",
    }),
  ];

  assert.equal(evidence[0].notice.changesUrl, expectedUrl);
  assert.equal(evidence[1].notice.changesUrl, expectedUrl);

  const result = buildFolderSpecificUpdateNotices(skills, evidence);
  assert.equal(result.unattributed.length, 0);
  assert.equal(result.notices.length, 2);
  assert.deepEqual(
    result.notices.map((row) => row.folder),
    ["packages/one/skill", "packages/two/skill"],
  );
  assert.equal(result.notices[0].changesUrl, expectedUrl);
  assert.equal(result.notices[1].changesUrl, expectedUrl);

  const html = renderNodes([
    folderSpecificUpdateNoticesSection(skills, evidence),
  ]);
  assert.equal((html.match(/<li>/g) ?? []).length, 2);
  assert.equal(
    (
      html.match(
        new RegExp(`href="${expectedUrl.replaceAll(".", "\\.")}"`, "g"),
      ) ?? []
    ).length,
    2,
  );
  assert.match(html, /review \(packages\/one\/skill\)/);
  assert.match(html, /review \(packages\/two\/skill\)/);
});

test("produces identical output when skills and evidence rows are reordered", () => {
  const repo = "github.com/acme/skills";
  const oldA = commit("a");
  const newA = commit("b");
  const oldB = commit("c");
  const newB = commit("d");

  const skillsForward = [
    makeSkill(repo, "dir/alpha", newA, "same"),
    makeSkill(repo, "dir/beta", newB, "same"),
  ];
  const evidenceForward = [
    makeSkillEvidence({
      repo,
      path: "dir/alpha",
      previousCommit: oldA,
      currentCommit: newA,
      name: "same",
    }),
    makeSkillEvidence({
      repo,
      path: "dir/beta",
      previousCommit: oldB,
      currentCommit: newB,
      name: "same",
    }),
  ];

  const skillsReversed = [...skillsForward].reverse();
  const evidenceReversed = [...evidenceForward].reverse();

  const forward = buildFolderSpecificUpdateNotices(
    skillsForward,
    evidenceForward,
  );
  const reversed = buildFolderSpecificUpdateNotices(
    skillsReversed,
    evidenceReversed,
  );
  const mixed = buildFolderSpecificUpdateNotices(
    skillsForward,
    evidenceReversed,
  );

  assert.deepEqual(reversed, forward);
  assert.deepEqual(mixed, forward);

  const htmlForward = renderNodes([
    folderSpecificUpdateNoticesSection(skillsForward, evidenceForward),
  ]);
  const htmlReversed = renderNodes([
    folderSpecificUpdateNoticesSection(skillsReversed, evidenceReversed),
  ]);
  assert.equal(htmlReversed, htmlForward);
});

test("omits an unchanged sibling that shares the same display name", () => {
  const repo = "github.com/acme/skills";
  const oldA = commit("1");
  const newA = commit("2");
  const unchangedCommit = commit("3");

  const skills = [
    makeSkill(repo, "folders/updated", newA, "same"),
    makeSkill(repo, "folders/unchanged", unchangedCommit, "same"),
  ];
  const evidence = [
    makeSkillEvidence({
      repo,
      path: "folders/updated",
      previousCommit: oldA,
      currentCommit: newA,
      name: "same",
    }),
    makeSkillEvidence({
      repo,
      path: "folders/unchanged",
      previousCommit: unchangedCommit,
      currentCommit: unchangedCommit,
      name: "same",
    }),
  ];

  assert.equal(evidence[1].decision.outcome, "allowed");
  assert.equal(evidence[1].notice, null);

  const result = buildFolderSpecificUpdateNotices(skills, evidence);
  assert.equal(result.unattributed.length, 0);
  assert.equal(result.notices.length, 1);
  assert.equal(result.notices[0].folder, "folders/updated");

  const html = renderNodes([
    folderSpecificUpdateNoticesSection(skills, evidence),
  ]);
  assert.equal((html.match(/<li>/g) ?? []).length, 1);
  assert.match(html, /folders\/updated/);
  assert.doesNotMatch(html, /folders\/unchanged/);
});

test("does not guess a folder from display name when attribution is missing", () => {
  const repo = "github.com/acme/skills";
  const oldCommit = commit("a");
  const newCommit = commit("b");

  const skills = [makeSkill(repo, "real/folder", newCommit, "same")];
  const evidence = [
    makeSkillEvidence({
      repo,
      path: "other/folder",
      previousCommit: oldCommit,
      currentCommit: newCommit,
      name: "same",
    }),
  ];

  const result = buildFolderSpecificUpdateNotices(skills, evidence);
  assert.equal(result.notices.length, 0);
  assert.equal(result.unattributed.length, 1);
  assert.equal(result.unattributed[0].reason, "missing-skill");
  assert.equal(result.unattributed[0].itemId, `${repo}/other/folder`);
  assert.equal(result.unattributed[0].previousVersion, oldCommit);
  assert.equal(result.unattributed[0].currentVersion, newCommit);
  assert.equal(
    result.unattributed[0].changesUrl,
    evidence[0].notice.changesUrl,
  );
  assert.doesNotMatch(result.unattributed[0].text, /real\/folder/);

  const html = renderNodes([
    folderSpecificUpdateNoticesSection(skills, evidence),
  ]);
  assert.match(html, /Unattributed skill: same/);
  assert.match(html, /folder not guessed/);
  assert.doesNotMatch(html, /folder: <code>/);
  assert.doesNotMatch(html, /real\/folder/);
  assert.ok(html.includes(oldCommit));
  assert.ok(html.includes(newCommit));
  assert.ok(html.includes(evidence[0].notice.changesUrl));
});

test("marks revision mismatches and ambiguous identities as unattributed", () => {
  const repo = "github.com/acme/skills";
  const oldCommit = commit("a");
  const newCommit = commit("b");
  const otherCommit = commit("c");

  const mismatch = buildFolderSpecificUpdateNotices(
    [makeSkill(repo, "folder/one", otherCommit, "one")],
    [
      makeSkillEvidence({
        repo,
        path: "folder/one",
        previousCommit: oldCommit,
        currentCommit: newCommit,
        name: "one",
      }),
    ],
  );
  assert.equal(mismatch.notices.length, 0);
  assert.equal(mismatch.unattributed.length, 1);
  assert.equal(mismatch.unattributed[0].reason, "revision-mismatch");

  const ambiguousSkill = buildFolderSpecificUpdateNotices(
    [
      makeSkill(repo, "folder/dup", newCommit, "dup"),
      makeSkill(repo, "folder/dup", newCommit, "dup"),
    ],
    [
      makeSkillEvidence({
        repo,
        path: "folder/dup",
        previousCommit: oldCommit,
        currentCommit: newCommit,
        name: "dup",
      }),
    ],
  );
  assert.equal(ambiguousSkill.notices.length, 0);
  assert.equal(ambiguousSkill.unattributed.length, 1);
  assert.equal(ambiguousSkill.unattributed[0].reason, "ambiguous-skill");

  const ambiguousEvidence = buildFolderSpecificUpdateNotices(
    [makeSkill(repo, "folder/two", newCommit, "two")],
    [
      makeSkillEvidence({
        repo,
        path: "folder/two",
        previousCommit: oldCommit,
        currentCommit: newCommit,
        name: "two",
      }),
      makeSkillEvidence({
        repo,
        path: "folder/two",
        previousCommit: commit("d"),
        currentCommit: newCommit,
        name: "two",
      }),
    ],
  );
  assert.equal(ambiguousEvidence.notices.length, 0);
  assert.equal(ambiguousEvidence.unattributed.length, 2);
  assert.ok(
    ambiguousEvidence.unattributed.every(
      (entry) => entry.reason === "ambiguous-evidence",
    ),
  );
});

test("ignores non-skill and non-soft-warning records and returns null when empty", () => {
  const repo = "github.com/acme/skills";
  const oldCommit = commit("1");
  const newCommit = commit("2");

  const skills = [makeSkill(repo, "folder/one", newCommit, "one")];
  const evidence = [
    makeToolEvidence("server-a", "search", "1".repeat(64), "2".repeat(64)),
    makeSkillEvidence({
      repo,
      path: "folder/one",
      previousCommit: oldCommit,
      currentCommit: newCommit,
      name: "one",
      setting: "one-time",
    }),
  ];

  assert.equal(evidence[0].decision.outcome, "soft-warning");
  assert.equal(evidence[1].decision.outcome, "approval-required");

  const result = buildFolderSpecificUpdateNotices(skills, evidence);
  assert.equal(result.notices.length, 0);
  assert.equal(result.unattributed.length, 0);
  assert.equal(folderSpecificUpdateNoticesSection(skills, evidence), null);
});

test("escapes HTML punctuation and sanitizes control characters without altering versions", () => {
  const repo = "github.com/acme/skills";
  const oldCommit = commit("a");
  const newCommit = commit("b");
  const name = `helper <&> "quoted"\u202e`;
  const folder = `dir/<one>`;

  const skills = [makeSkill(repo, folder, newCommit, name)];
  const evidence = [
    makeSkillEvidence({
      repo,
      path: folder,
      previousCommit: oldCommit,
      currentCommit: newCommit,
      name,
    }),
  ];

  const result = buildFolderSpecificUpdateNotices(skills, evidence);
  assert.equal(result.notices.length, 1);
  assert.doesNotMatch(result.notices[0].text, /\u202e/);
  assert.ok(result.notices[0].text.includes(oldCommit));
  assert.ok(result.notices[0].text.includes(newCommit));

  const html = renderNodes([
    folderSpecificUpdateNoticesSection(skills, evidence),
  ]);
  assert.match(html, /helper &lt;&amp;&gt; &quot;quoted&quot;/);
  assert.match(html, /dir\/&lt;one&gt;/);
});
