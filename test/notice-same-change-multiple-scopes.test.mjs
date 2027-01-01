import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { createUpdateNoticeFromEvidence } from "../packages/core/src/version-notice-evidence.ts";
import { folderSpecificUpdateNoticesSection } from "../packages/picker/src/folder-specific-update-notices.ts";
import { updateNoticesSection } from "../packages/picker/src/picker-update-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const repository = "github.com/example-org/monorepo";
const skillName = "review-skill";
const targetFolder = "packages/alpha/review-skill";
const unrelatedFolder = "packages/other/review-skill";
const targetItemId = `${repository}/${targetFolder}`;
const unrelatedItemId = `${repository}/${unrelatedFolder}`;

const revision = (hexDigit) => hexDigit.repeat(40);
const currentCommit = revision("f");
const exactSkillPrevious = revision("1");
const beltObservedPrevious = revision("2");
const sourceObservedPrevious = revision("3");
const unrelatedBeltPrevious = revision("9");
const unrelatedSourcePrevious = revision("8");

function makeSkillEntry(folder, commit = currentCommit, name = skillName) {
  return {
    kind: "skill",
    name,
    repo: repository,
    path: folder,
    commit,
  };
}

function makeCurrentItem(folder, commit = currentCommit, name = skillName) {
  return {
    kind: "skill",
    itemId: `${repository}/${folder}`,
    name,
    repository,
    currentCommit: commit,
  };
}

function makeExactItemFacts(previousCommit) {
  return {
    operation: "load",
    scope: "skill",
    scopeId: targetItemId,
    setting: "one-time-plus-updates",
    itemId: targetItemId,
    currentVersion: currentCommit,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "skill",
      scopeId: targetItemId,
      setting: "one-time-plus-updates",
      operations: ["download", "load"],
      itemId: targetItemId,
      approvedVersion: previousCommit,
    },
  };
}

function makeObservedScopeFacts({
  scope,
  scopeId,
  itemId = targetItemId,
  observedVersions,
}) {
  return {
    operation: "load",
    scope,
    scopeId,
    setting: "never-ask",
    itemId,
    currentVersion: currentCommit,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope,
      scopeId,
      setting: "never-ask",
      operations: ["download", "load"],
      observedVersions,
    },
  };
}

function compareUrl(previous, current = currentCommit) {
  return `https://${repository}/compare/${previous}...${current}`;
}

function assertSingleFolderReview(skills, review, expected) {
  const expectedUrl = compareUrl(expected.previous, expected.current);
  const section = folderSpecificUpdateNoticesSection(skills, [review]);
  assert.ok(section !== null, "expected rendered folder-specific section");
  const html = renderNodes([section]);
  const rows = html.match(/<li>.*?<\/li>/g) ?? [];
  assert.equal(rows.length, 1);

  const [row] = rows;
  assert.ok(row.includes(`skill: ${expected.name} (${expected.folder})`));
  assert.ok(
    row.includes(
      `Repository: <code>${repository}</code>; folder: <code>${expected.folder}</code>.`,
    ),
  );
  assert.ok(
    row.includes(
      `Previous version: <code>${expected.previous}</code>; current version: <code>${expected.current}</code>.`,
    ),
  );
  assert.ok(row.includes(`href="${expectedUrl}"`));

  for (const absentRevision of expected.absentRevisions ?? []) {
    assert.ok(
      !html.includes(absentRevision),
      `did not expect revision ${absentRevision} in rendered review`,
    );
  }
  for (const absentFolder of expected.absentFolders ?? []) {
    assert.ok(
      !html.includes(absentFolder),
      `did not expect folder ${absentFolder} in rendered review`,
    );
  }

  const noticeSection = updateNoticesSection([review.notice]);
  assert.ok(noticeSection !== null, "expected rendered notice section");
  const noticeHtml = renderNodes([noticeSection]);
  assert.ok(noticeHtml.includes(`skill: ${expected.name}`));
  assert.ok(
    noticeHtml.includes(`Previous version: <code>${expected.previous}</code>`),
  );
  assert.ok(
    noticeHtml.includes(`current version: <code>${expected.current}</code>`),
  );
  assert.ok(noticeHtml.includes(`href="${expectedUrl}"`));
  assert.ok(
    noticeHtml.includes(
      `Compare versions for skill ${expected.name} in example-org/monorepo from ${expected.previous} to ${expected.current}`,
    ),
  );

  return html;
}

test("soft warning tracks the same changed skill across scopes and returns cleanly to the first history", () => {
  const targetSkill = makeSkillEntry(targetFolder);
  const unrelatedSkill = makeSkillEntry(unrelatedFolder);
  const skills = [targetSkill, unrelatedSkill];
  const targetItem = makeCurrentItem(targetFolder);

  const exactFacts = makeExactItemFacts(exactSkillPrevious);
  const beltFacts = makeObservedScopeFacts({
    scope: "belt",
    scopeId: "belt:release-checks",
    observedVersions: [
      { itemId: targetItemId, version: beltObservedPrevious },
      { itemId: unrelatedItemId, version: unrelatedBeltPrevious },
    ],
  });
  const sourceFacts = makeObservedScopeFacts({
    scope: "source",
    scopeId: "source:example-org",
    observedVersions: [
      { itemId: targetItemId, version: sourceObservedPrevious },
      { itemId: unrelatedItemId, version: unrelatedSourcePrevious },
    ],
  });
  const noPriorFacts = makeObservedScopeFacts({
    scope: "organization",
    scopeId: "org:example-org",
    observedVersions: [
      { itemId: unrelatedItemId, version: unrelatedBeltPrevious },
    ],
  });

  const beforeSkills = structuredClone(skills);
  const beforeItem = structuredClone(targetItem);
  const beforeExactFacts = structuredClone(exactFacts);
  const beforeBeltFacts = structuredClone(beltFacts);
  const beforeSourceFacts = structuredClone(sourceFacts);
  const beforeNoPriorFacts = structuredClone(noPriorFacts);

  // 1. Exact-item history on the skill scope.
  const firstReview = createUpdateNoticeFromEvidence(exactFacts, targetItem);
  assert.deepEqual(firstReview.decision, decideApproval(exactFacts));
  assert.equal(firstReview.decision.outcome, "soft-warning");
  assert.equal(firstReview.decision.requiresHumanApproval, false);
  assert.equal(firstReview.versionSource, "exact-item");
  assert.equal(firstReview.scope, "skill");
  assert.equal(firstReview.scopeId, targetItemId);
  assert.equal(firstReview.previousVersion, exactSkillPrevious);
  assert.equal(firstReview.currentVersion, currentCommit);
  assert.equal(firstReview.notice?.changesUrl, compareUrl(exactSkillPrevious));
  assert.equal(Object.isFrozen(firstReview), true);
  assert.equal(Object.isFrozen(firstReview.notice), true);

  const firstHtml = assertSingleFolderReview(skills, firstReview, {
    name: skillName,
    folder: targetFolder,
    previous: exactSkillPrevious,
    current: currentCommit,
    absentRevisions: [
      beltObservedPrevious,
      sourceObservedPrevious,
      unrelatedBeltPrevious,
      unrelatedSourcePrevious,
    ],
    absentFolders: [unrelatedFolder],
  });

  // 2. Observed-scope history from a belt never-ask grant.
  const beltReview = createUpdateNoticeFromEvidence(beltFacts, targetItem);
  assert.deepEqual(beltReview.decision, decideApproval(beltFacts));
  assert.equal(beltReview.decision.outcome, "soft-warning");
  assert.equal(beltReview.versionSource, "observed-scope");
  assert.equal(beltReview.scope, "belt");
  assert.equal(beltReview.scopeId, "belt:release-checks");
  assert.equal(beltReview.previousVersion, beltObservedPrevious);
  assert.equal(beltReview.currentVersion, currentCommit);
  assert.equal(beltReview.notice?.changesUrl, compareUrl(beltObservedPrevious));

  const beltHtml = assertSingleFolderReview(skills, beltReview, {
    name: skillName,
    folder: targetFolder,
    previous: beltObservedPrevious,
    current: currentCommit,
    absentRevisions: [
      exactSkillPrevious,
      sourceObservedPrevious,
      unrelatedBeltPrevious,
      unrelatedSourcePrevious,
    ],
    absentFolders: [unrelatedFolder],
  });
  assert.notEqual(beltHtml, firstHtml);

  // 3. Observed-scope history from a source never-ask grant.
  const sourceReview = createUpdateNoticeFromEvidence(sourceFacts, targetItem);
  assert.deepEqual(sourceReview.decision, decideApproval(sourceFacts));
  assert.equal(sourceReview.decision.outcome, "soft-warning");
  assert.equal(sourceReview.versionSource, "observed-scope");
  assert.equal(sourceReview.scope, "source");
  assert.equal(sourceReview.scopeId, "source:example-org");
  assert.equal(sourceReview.previousVersion, sourceObservedPrevious);
  assert.equal(sourceReview.currentVersion, currentCommit);
  assert.equal(
    sourceReview.notice?.changesUrl,
    compareUrl(sourceObservedPrevious),
  );

  const sourceHtml = assertSingleFolderReview(skills, sourceReview, {
    name: skillName,
    folder: targetFolder,
    previous: sourceObservedPrevious,
    current: currentCommit,
    absentRevisions: [
      exactSkillPrevious,
      beltObservedPrevious,
      unrelatedBeltPrevious,
      unrelatedSourcePrevious,
    ],
    absentFolders: [unrelatedFolder],
  });
  assert.notEqual(sourceHtml, firstHtml);
  assert.notEqual(sourceHtml, beltHtml);

  // 4. Scope without a prior version for this folder does not guess from the same-name folder.
  const noPriorReview = createUpdateNoticeFromEvidence(
    noPriorFacts,
    targetItem,
  );
  assert.deepEqual(noPriorReview.decision, decideApproval(noPriorFacts));
  assert.equal(noPriorReview.decision.outcome, "unverified");
  assert.equal(noPriorReview.decision.requiresHumanApproval, true);
  assert.equal(noPriorReview.versionSource, null);
  assert.equal(noPriorReview.previousVersion, null);
  assert.equal(noPriorReview.changedItem, null);
  assert.equal(noPriorReview.notice, null);
  assert.equal(
    folderSpecificUpdateNoticesSection(skills, [noPriorReview]),
    null,
  );

  // 5. Return to the first exact-item history reproduces the original review and output.
  const returnedReview = createUpdateNoticeFromEvidence(exactFacts, targetItem);
  assert.deepEqual(returnedReview, firstReview);
  const returnedHtml = assertSingleFolderReview(skills, returnedReview, {
    name: skillName,
    folder: targetFolder,
    previous: exactSkillPrevious,
    current: currentCommit,
    absentRevisions: [
      beltObservedPrevious,
      sourceObservedPrevious,
      unrelatedBeltPrevious,
      unrelatedSourcePrevious,
    ],
    absentFolders: [unrelatedFolder],
  });
  assert.equal(returnedHtml, firstHtml);

  // Inputs remain unchanged across all evaluations and renders.
  assert.deepEqual(skills, beforeSkills);
  assert.deepEqual(targetItem, beforeItem);
  assert.deepEqual(exactFacts, beforeExactFacts);
  assert.deepEqual(beltFacts, beforeBeltFacts);
  assert.deepEqual(sourceFacts, beforeSourceFacts);
  assert.deepEqual(noPriorFacts, beforeNoPriorFacts);
});

test("unrelated same-name folder keeps its own history under the same observed scope", () => {
  const skills = [
    makeSkillEntry(targetFolder),
    makeSkillEntry(unrelatedFolder),
  ];
  const observedVersions = [
    { itemId: targetItemId, version: beltObservedPrevious },
    { itemId: unrelatedItemId, version: unrelatedBeltPrevious },
  ];

  const targetReview = createUpdateNoticeFromEvidence(
    makeObservedScopeFacts({
      scope: "belt",
      scopeId: "belt:release-checks",
      itemId: targetItemId,
      observedVersions,
    }),
    makeCurrentItem(targetFolder),
  );
  const unrelatedReview = createUpdateNoticeFromEvidence(
    makeObservedScopeFacts({
      scope: "belt",
      scopeId: "belt:release-checks",
      itemId: unrelatedItemId,
      observedVersions,
    }),
    makeCurrentItem(unrelatedFolder),
  );

  assert.equal(targetReview.decision.outcome, "soft-warning");
  assert.equal(unrelatedReview.decision.outcome, "soft-warning");
  assert.equal(targetReview.previousVersion, beltObservedPrevious);
  assert.equal(unrelatedReview.previousVersion, unrelatedBeltPrevious);
  assert.equal(
    targetReview.notice?.changesUrl,
    compareUrl(beltObservedPrevious),
  );
  assert.equal(
    unrelatedReview.notice?.changesUrl,
    compareUrl(unrelatedBeltPrevious),
  );

  const section = folderSpecificUpdateNoticesSection(skills, [
    targetReview,
    unrelatedReview,
  ]);
  assert.ok(section !== null);
  const html = renderNodes([section]);
  const rows = html.match(/<li>.*?<\/li>/g) ?? [];
  assert.equal(rows.length, 2);

  for (const expected of [
    { folder: targetFolder, previous: beltObservedPrevious },
    { folder: unrelatedFolder, previous: unrelatedBeltPrevious },
  ]) {
    const matching = rows.filter((row) =>
      row.includes(`folder: <code>${expected.folder}</code>.`),
    );
    assert.equal(matching.length, 1);
    assert.ok(matching[0].includes(`skill: ${skillName} (${expected.folder})`));
    assert.ok(
      matching[0].includes(
        `Previous version: <code>${expected.previous}</code>; current version: <code>${currentCommit}</code>.`,
      ),
    );
    assert.ok(matching[0].includes(`href="${compareUrl(expected.previous)}"`));
  }
});
