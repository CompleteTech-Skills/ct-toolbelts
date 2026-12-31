import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNoticeFromEvidence } from "../packages/core/src/version-notice-evidence.ts";
import { folderSpecificUpdateNoticesSection } from "../packages/picker/src/folder-specific-update-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const revision = (digit) => digit.repeat(40);
const itemId = (repository, folder) => `${repository}/${folder}`;

function skill(repository, folder, commit, name = "same-name") {
  return { kind: "skill", name, repo: repository, path: folder, commit };
}

function evidence(repository, folder, previous, current, name = "same-name") {
  const id = itemId(repository, folder);
  return createUpdateNoticeFromEvidence(
    {
      operation: "load",
      scope: "belt",
      scopeId: "belt:synthetic",
      setting: "one-time-plus-updates",
      itemId: id,
      currentVersion: current,
      isNewItem: false,
      scan: "passed",
      evidence: {
        valid: true,
        scope: "belt",
        scopeId: "belt:synthetic",
        setting: "one-time-plus-updates",
        operations: ["load"],
        itemId: id,
        approvedVersion: previous,
      },
    },
    {
      kind: "skill",
      itemId: id,
      name,
      repository,
      currentCommit: current,
    },
  );
}

function assertRenderedComparisons(skills, records, expected) {
  const html = renderNodes([
    folderSpecificUpdateNoticesSection(skills, records),
  ]);
  const rows = html.match(/<li>.*?<\/li>/g) ?? [];
  assert.equal(rows.length, expected.length);
  for (const row of expected) {
    const url = `https://${row.repository}/compare/${row.previous}...${row.current}`;
    const attributedRows = rows.filter(
      (rendered) =>
        rendered.includes(`Repository: <code>${row.repository}</code>;`) &&
        rendered.includes(`folder: <code>${row.folder}</code>`),
    );
    assert.equal(
      attributedRows.length,
      1,
      `expected one row for ${row.folder}`,
    );
    const [rendered] = attributedRows;
    assert.ok(
      rendered.includes(
        `Previous version: <code>${row.previous}</code>; current version: <code>${row.current}</code>`,
      ),
      `wrong visible versions for ${row.folder}`,
    );
    assert.ok(
      rendered.includes(`href="${url}"`),
      `missing directed comparison ${url} in ${row.folder} row`,
    );
  }
  return html;
}

test("keeps same-target warnings tied to each folder and its comparison direction", () => {
  const repository = "github.com/example-org/monorepo";
  const independentRepository = "github.com/other-org/monorepo";
  const target = revision("f");
  const oldOne = revision("1");
  const oldTwo = revision("2");
  const unchanged = revision("3");
  const independentOld = revision("4");
  const folders = [
    "packages/one/skill",
    "packages/two/skill",
    "packages/stable/skill",
  ];
  const skills = [
    skill(repository, folders[0], target),
    skill(repository, folders[1], target),
    skill(repository, folders[2], unchanged),
    skill(independentRepository, folders[0], target),
  ];

  const firstReviews = [
    evidence(repository, folders[0], oldOne, target),
    evidence(repository, folders[1], oldTwo, target),
    evidence(repository, folders[2], unchanged, unchanged),
    evidence(independentRepository, folders[0], independentOld, target),
  ];
  assert.ok(
    firstReviews
      .slice(0, 2)
      .every((entry) => entry.decision.outcome === "soft-warning"),
  );
  assert.equal(firstReviews[2].decision.outcome, "allowed");
  assert.ok(firstReviews[2].notice === null);
  assert.equal(firstReviews[3].decision.outcome, "soft-warning");

  const expectedFirst = [
    { repository, folder: folders[0], previous: oldOne, current: target },
    { repository, folder: folders[1], previous: oldTwo, current: target },
    {
      repository: independentRepository,
      folder: folders[0],
      previous: independentOld,
      current: target,
    },
  ];
  const htmlFirst = assertRenderedComparisons(
    skills,
    firstReviews,
    expectedFirst,
  );
  const reordered = assertRenderedComparisons(
    [...skills].reverse(),
    [...firstReviews].reverse(),
    expectedFirst,
  );
  assert.equal(reordered, htmlFirst);

  const caughtUpReviews = [
    evidence(repository, folders[0], target, target),
    evidence(repository, folders[1], oldTwo, target),
    evidence(repository, folders[2], unchanged, unchanged),
    evidence(independentRepository, folders[0], independentOld, target),
  ];
  assert.equal(caughtUpReviews[0].decision.outcome, "allowed");
  assert.equal(caughtUpReviews[0].notice, null);
  const expectedAfterCatchUp = [expectedFirst[1], expectedFirst[2]];
  const htmlAfterCatchUp = assertRenderedComparisons(
    skills,
    caughtUpReviews,
    expectedAfterCatchUp,
  );
  assert.doesNotMatch(htmlAfterCatchUp, new RegExp(oldOne));
  assert.equal(
    assertRenderedComparisons(
      [...skills].reverse(),
      [...caughtUpReviews].reverse(),
      expectedAfterCatchUp,
    ),
    htmlAfterCatchUp,
  );
});
