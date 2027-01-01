import assert from "node:assert/strict";
import test from "node:test";
import { reportCategorySampleCoverage } from "../packages/core/src/category-sample-coverage.ts";

const repo = "github.com/example-org/kit.v2";
const shortRepo = "Example-Org/Kit.v2";
const disagreement = {
  reviewer1Category: "security",
  reviewer2Category: "other",
};

test("root and nested aliases share folder keys across coverage, conflicts and review rows", () => {
  const report = reportCategorySampleCoverage([
    {
      name: "root alias",
      sources: ["skillsmp"],
      repo: ` ${shortRepo}/ `,
      path: " ./ ",
      category: "other",
      ...disagreement,
    },
    {
      name: "check",
      sources: ["agentskill.sh"],
      repo,
      path: "././skills/Check/",
      category: "testing-and-quality",
    },
    {
      name: "check",
      sources: ["skills.sh"],
      repo,
      path: ".",
      category: "security",
    },
    {
      name: "nested alias",
      sources: ["skills-directory"],
      repo: shortRepo,
      path: "skills/Check",
      category: "security",
      ...disagreement,
    },
    {
      name: "check",
      sources: ["skillsmp"],
      repo,
      path: "./",
      category: "other",
    },
    {
      name: "check",
      sources: ["agentskill.sh"],
      repo,
      path: "skills/Check",
    },
  ]);

  const root = { repo, path: ".", identityKey: JSON.stringify([repo, "."]) };
  const nested = {
    repo,
    path: "skills/Check",
    identityKey: JSON.stringify([repo, "skills/Check"]),
  };
  assert.equal(report.rowCount, 6);
  assert.equal(report.identifiedRowCount, 6);
  assert.equal(report.distinctSkillCount, 2);
  assert.equal(report.repeatedSkillCount, 2);
  assert.deepEqual(report.repeatedSkills, [
    { ...root, sources: ["skills.sh", "skillsmp"], rowCount: 3 },
    { ...nested, sources: ["agentskill.sh", "skills-directory"], rowCount: 3 },
  ]);
  for (const source of report.bySource) {
    assert.equal(source.distinctSkillCount, 1, source.source);
    assert.equal(source.sharedSkillCount, 1, source.source);
    assert.equal(source.uniqueSkillCount, 0, source.source);
  }
  assert.deepEqual(report.skillLabelConflicts, [
    { ...root, categories: ["other", "security"] },
    { ...nested, categories: ["security", "testing-and-quality"] },
  ]);
  assert.deepEqual(report.reviewerReview.disagreements, [
    {
      ...disagreement,
      rowIndex: 0,
      name: "root alias",
      identityKey: root.identityKey,
      category: "other",
    },
    {
      ...disagreement,
      rowIndex: 3,
      name: "nested alias",
      identityKey: nested.identityKey,
      category: "security",
    },
  ]);
  assert.deepEqual(
    report.byCategory.find((item) => item.category === "other"),
    {
      category: "other",
      rowCount: 2,
      distinctSkillCount: 1,
      unidentifiedRowCount: 0,
    },
  );
  assert.deepEqual(report.uncategorized, {
    rowCount: 1,
    distinctSkillCount: 1,
    unidentifiedRowCount: 0,
  });
});

test("same-source aliases count once while nearby folders and other hosts stay distinct", () => {
  const check = { name: "check", path: "skills/Check", sources: ["skillsmp"] };
  const report = reportCategorySampleCoverage([
    { ...check, repo: shortRepo, category: "other" },
    { ...check, repo },
    { ...check, repo, path: "skills/check", sources: ["skills.sh"] },
    { ...check, repo, path: "skills/Check-v2", sources: ["skills-directory"] },
    {
      ...check,
      repo: "forge.example/example-org/kit.v2",
      sources: ["agentskill.sh"],
    },
    { ...check, repo: "forge.example/kit.v2", ...disagreement },
  ]);

  assert.equal(report.distinctSkillCount, 5);
  assert.equal(report.repeatedSkillCount, 0);
  assert.deepEqual(report.skillLabelConflicts, []);
  assert.equal(
    report.reviewerReview.disagreements[0].identityKey,
    JSON.stringify(["forge.example/kit.v2", "skills/Check"]),
  );
});

test("only an explicit root identifies a folder when same-name rows lack a path", () => {
  const row = { name: "check", sources: ["skills.sh"], repo };
  const report = reportCategorySampleCoverage([
    { ...row, path: "./" },
    { ...row, ...disagreement },
    { ...row, path: "   " },
    { ...row, path: " /// " },
    { name: row.name, sources: ["skillsmp"], path: "./" },
  ]);

  assert.equal(report.identifiedRowCount, 1);
  assert.equal(report.distinctSkillCount, 1);
  assert.equal(report.unidentifiedRowCount, 4);
  assert.deepEqual(
    report.unidentifiedRows.map(({ rowIndex, reason }) => [rowIndex, reason]),
    [
      [1, "missing-path"],
      [2, "missing-path"],
      [3, "missing-path"],
      [4, "missing-repo"],
    ],
  );
  assert.deepEqual(report.reviewerReview.disagreements, [
    { ...disagreement, rowIndex: 1, name: row.name },
  ]);
});
