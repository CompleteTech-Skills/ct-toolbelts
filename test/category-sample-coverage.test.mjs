import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import {
  CURRENT_SOURCES,
  reportCategorySampleCoverage,
} from "../packages/core/src/category-sample-coverage.ts";

function makeRow(overrides = {}) {
  return {
    name: "synthetic-skill",
    sources: ["skillsmp"],
    ...overrides,
  };
}

test("empty sample reports zero counts for all four sources, all categories, and uncategorized", () => {
  const report = reportCategorySampleCoverage([]);

  assert.equal(report.rowCount, 0);
  assert.equal(report.identifiedRowCount, 0);
  assert.equal(report.unidentifiedRowCount, 0);
  assert.equal(report.distinctSkillCount, 0);
  assert.equal(report.repeatedSkillCount, 0);
  assert.deepEqual(report.repeatedSkills, []);
  assert.deepEqual(report.unidentifiedRows, []);
  assert.deepEqual(report.skillLabelConflicts, []);

  assert.deepEqual(
    report.bySource.map((item) => item.source),
    [...CURRENT_SOURCES],
  );
  for (const source of report.bySource) {
    assert.deepEqual(
      {
        rowCount: source.rowCount,
        identifiedRowCount: source.identifiedRowCount,
        unidentifiedRowCount: source.unidentifiedRowCount,
        distinctSkillCount: source.distinctSkillCount,
        uniqueSkillCount: source.uniqueSkillCount,
        sharedSkillCount: source.sharedSkillCount,
      },
      {
        rowCount: 0,
        identifiedRowCount: 0,
        unidentifiedRowCount: 0,
        distinctSkillCount: 0,
        uniqueSkillCount: 0,
        sharedSkillCount: 0,
      },
    );
  }

  assert.deepEqual(
    report.byCategory.map((item) => item.category),
    [...CATEGORIES],
  );
  for (const category of report.byCategory) {
    assert.equal(category.rowCount, 0);
    assert.equal(category.distinctSkillCount, 0);
    assert.equal(category.unidentifiedRowCount, 0);
  }
  assert.deepEqual(report.uncategorized, {
    rowCount: 0,
    distinctSkillCount: 0,
    unidentifiedRowCount: 0,
  });

  assert.deepEqual(report.reviewerReview, {
    pairedRowCount: 0,
    agreedRowCount: 0,
    disagreedRowCount: 0,
    partialRowCount: 0,
    unreviewedRowCount: 0,
    disagreements: [],
  });
});

test("overlapping sources count rows separately from distinct skills and track unique contributions", () => {
  const rows = [
    makeRow({
      name: "alpha",
      repo: "github.com/Example-Org/Skills/",
      path: "./skills/alpha/",
      sources: ["skillsmp"],
      category: "documents-and-files",
    }),
    makeRow({
      name: "alpha (mirror label)",
      repo: "github.com/example-org/skills",
      path: "skills/alpha",
      sources: ["skills.sh"],
      category: "documents-and-files",
    }),
    makeRow({
      name: "alpha",
      repo: "github.com/example-org/skills",
      path: "skills/alpha",
      sources: ["skills-directory", "agentskill.sh"],
      category: "documents-and-files",
    }),
    makeRow({
      name: "beta",
      repo: "github.com/example-org/skills",
      path: "skills/beta",
      sources: ["skillsmp"],
      category: "testing-and-quality",
    }),
    makeRow({
      name: "gamma",
      repo: "github.com/example-org/skills",
      path: "skills/gamma",
      sources: ["skills.sh"],
      category: "security",
    }),
    makeRow({
      name: "delta",
      repo: "github.com/example-org/skills",
      path: "skills/delta",
      sources: ["skills-directory"],
      category: "infrastructure",
    }),
    makeRow({
      name: "epsilon",
      repo: "github.com/example-org/skills",
      path: "skills/epsilon",
      sources: ["agentskill.sh"],
      category: "data-and-analysis",
    }),
  ];

  const report = reportCategorySampleCoverage(rows);

  assert.equal(report.rowCount, 7);
  assert.equal(report.identifiedRowCount, 7);
  assert.equal(report.unidentifiedRowCount, 0);
  assert.equal(report.distinctSkillCount, 5);
  assert.equal(report.repeatedSkillCount, 1);
  assert.deepEqual(report.repeatedSkills, [
    {
      identityKey: JSON.stringify([
        "github.com/example-org/skills",
        "skills/alpha",
      ]),
      repo: "github.com/example-org/skills",
      path: "skills/alpha",
      sources: ["agentskill.sh", "skills-directory", "skills.sh", "skillsmp"],
      rowCount: 3,
    },
  ]);

  const bySource = Object.fromEntries(
    report.bySource.map((item) => [item.source, item]),
  );
  assert.deepEqual(bySource.skillsmp, {
    source: "skillsmp",
    rowCount: 2,
    identifiedRowCount: 2,
    unidentifiedRowCount: 0,
    distinctSkillCount: 2,
    uniqueSkillCount: 1,
    sharedSkillCount: 1,
  });
  assert.deepEqual(bySource["skills.sh"], {
    source: "skills.sh",
    rowCount: 2,
    identifiedRowCount: 2,
    unidentifiedRowCount: 0,
    distinctSkillCount: 2,
    uniqueSkillCount: 1,
    sharedSkillCount: 1,
  });
  assert.deepEqual(bySource["skills-directory"], {
    source: "skills-directory",
    rowCount: 2,
    identifiedRowCount: 2,
    unidentifiedRowCount: 0,
    distinctSkillCount: 2,
    uniqueSkillCount: 1,
    sharedSkillCount: 1,
  });
  assert.deepEqual(bySource["agentskill.sh"], {
    source: "agentskill.sh",
    rowCount: 2,
    identifiedRowCount: 2,
    unidentifiedRowCount: 0,
    distinctSkillCount: 2,
    uniqueSkillCount: 1,
    sharedSkillCount: 1,
  });

  const docs = report.byCategory.find(
    (item) => item.category === "documents-and-files",
  );
  assert.deepEqual(docs, {
    category: "documents-and-files",
    rowCount: 3,
    distinctSkillCount: 1,
    unidentifiedRowCount: 0,
  });
});

test("repeated rows from the same source deduplicate distinct skills without marking cross-source repetition", () => {
  const rows = [
    makeRow({
      name: "repeat-in-source",
      repo: "github.com/example-org/repo",
      path: "skills/repeat",
      sources: ["skillsmp"],
      category: "software-development",
    }),
    makeRow({
      name: "repeat-in-source",
      repo: "github.com/example-org/repo",
      path: "skills/repeat",
      sources: ["skillsmp", "skillsmp"],
      category: "software-development",
    }),
  ];

  const report = reportCategorySampleCoverage(rows);

  assert.equal(report.rowCount, 2);
  assert.equal(report.distinctSkillCount, 1);
  assert.equal(report.repeatedSkillCount, 0);
  assert.deepEqual(report.repeatedSkills, []);

  const skillsmp = report.bySource.find((item) => item.source === "skillsmp");
  assert.deepEqual(skillsmp, {
    source: "skillsmp",
    rowCount: 2,
    identifiedRowCount: 2,
    unidentifiedRowCount: 0,
    distinctSkillCount: 1,
    uniqueSkillCount: 1,
    sharedSkillCount: 0,
  });
});

test("same-name listings in different folders or repositories stay distinct", () => {
  const rows = [
    makeRow({
      name: "helper",
      repo: "github.com/example-org/skills",
      path: "skills/helper-a",
      sources: ["skillsmp"],
      category: "other",
    }),
    makeRow({
      name: "helper",
      repo: "github.com/example-org/skills",
      path: "skills/helper-b",
      sources: ["skills.sh"],
      category: "other",
    }),
    makeRow({
      name: "helper",
      repo: "github.com/other-org/skills",
      path: "skills/helper-a",
      sources: ["skills-directory"],
      category: "other",
    }),
  ];

  const report = reportCategorySampleCoverage(rows);

  assert.equal(report.rowCount, 3);
  assert.equal(report.distinctSkillCount, 3);
  assert.equal(report.repeatedSkillCount, 0);
  assert.equal(report.unidentifiedRowCount, 0);

  const other = report.byCategory.find((item) => item.category === "other");
  assert.deepEqual(other, {
    category: "other",
    rowCount: 3,
    distinctSkillCount: 3,
    unidentifiedRowCount: 0,
  });
  assert.deepEqual(report.uncategorized, {
    rowCount: 0,
    distinctSkillCount: 0,
    unidentifiedRowCount: 0,
  });
});

test("absent origin evidence stays unidentified and never merges by display name", () => {
  const rows = [
    makeRow({
      name: "pdf-tool",
      sources: ["skillsmp"],
      category: "documents-and-files",
    }),
    makeRow({
      name: "pdf-tool",
      repo: "github.com/example-org/repo",
      sources: ["skills.sh"],
      category: "documents-and-files",
    }),
    makeRow({
      name: "pdf-tool",
      path: "skills/pdf-tool",
      sources: ["skills-directory"],
    }),
    makeRow({
      name: "pdf-tool",
      repo: "   ",
      path: " / ",
      sources: ["agentskill.sh"],
      category: "other",
    }),
  ];

  const report = reportCategorySampleCoverage(rows);

  assert.equal(report.rowCount, 4);
  assert.equal(report.identifiedRowCount, 0);
  assert.equal(report.unidentifiedRowCount, 4);
  assert.equal(report.distinctSkillCount, 0);
  assert.equal(report.repeatedSkillCount, 0);

  assert.deepEqual(report.unidentifiedRows, [
    {
      rowIndex: 0,
      name: "pdf-tool",
      sources: ["skillsmp"],
      reason: "missing-repo-and-path",
    },
    {
      rowIndex: 1,
      name: "pdf-tool",
      sources: ["skills.sh"],
      reason: "missing-path",
    },
    {
      rowIndex: 2,
      name: "pdf-tool",
      sources: ["skills-directory"],
      reason: "missing-repo",
    },
    {
      rowIndex: 3,
      name: "pdf-tool",
      sources: ["agentskill.sh"],
      reason: "missing-repo-and-path",
    },
  ]);

  const docs = report.byCategory.find(
    (item) => item.category === "documents-and-files",
  );
  assert.deepEqual(docs, {
    category: "documents-and-files",
    rowCount: 2,
    distinctSkillCount: 0,
    unidentifiedRowCount: 2,
  });

  const other = report.byCategory.find((item) => item.category === "other");
  assert.deepEqual(other, {
    category: "other",
    rowCount: 1,
    distinctSkillCount: 0,
    unidentifiedRowCount: 1,
  });

  assert.deepEqual(report.uncategorized, {
    rowCount: 1,
    distinctSkillCount: 0,
    unidentifiedRowCount: 1,
  });
});

test("keeps uncategorized separate from other and records reviewer label disagreements", () => {
  const rows = [
    makeRow({
      name: "agreed-doc",
      repo: "github.com/example-org/skills",
      path: "skills/agreed-doc",
      sources: ["skillsmp"],
      category: "documents-and-files",
      reviewer1Category: "documents-and-files",
      reviewer2Category: "documents-and-files",
    }),
    makeRow({
      name: "disagreed-no-final",
      repo: "github.com/example-org/skills",
      path: "skills/disagreed",
      sources: ["skills.sh"],
      reviewer1Category: "writing-and-content",
      reviewer2Category: "documents-and-files",
    }),
    makeRow({
      name: "disagreed-with-final",
      repo: "github.com/example-org/skills",
      path: "skills/resolved",
      sources: ["skills-directory"],
      category: "other",
      reviewer1Category: "communication",
      reviewer2Category: "other",
    }),
    makeRow({
      name: "partial-review",
      repo: "github.com/example-org/skills",
      path: "skills/partial",
      sources: ["agentskill.sh"],
      reviewer1Category: "research-and-search",
    }),
    makeRow({
      name: "unreviewed-row",
      sources: ["skillsmp"],
    }),
  ];

  const report = reportCategorySampleCoverage(rows);

  assert.deepEqual(report.uncategorized, {
    rowCount: 3,
    distinctSkillCount: 2,
    unidentifiedRowCount: 1,
  });
  const other = report.byCategory.find((item) => item.category === "other");
  assert.deepEqual(other, {
    category: "other",
    rowCount: 1,
    distinctSkillCount: 1,
    unidentifiedRowCount: 0,
  });

  assert.deepEqual(report.reviewerReview, {
    pairedRowCount: 3,
    agreedRowCount: 1,
    disagreedRowCount: 2,
    partialRowCount: 1,
    unreviewedRowCount: 1,
    disagreements: [
      {
        rowIndex: 1,
        name: "disagreed-no-final",
        identityKey: JSON.stringify([
          "github.com/example-org/skills",
          "skills/disagreed",
        ]),
        reviewer1Category: "writing-and-content",
        reviewer2Category: "documents-and-files",
      },
      {
        rowIndex: 2,
        name: "disagreed-with-final",
        identityKey: JSON.stringify([
          "github.com/example-org/skills",
          "skills/resolved",
        ]),
        reviewer1Category: "communication",
        reviewer2Category: "other",
        category: "other",
      },
    ],
  });
});

test("reports cross-row category conflicts for the same distinct identified skill", () => {
  const rows = [
    makeRow({
      name: "shared-skill",
      repo: "github.com/example-org/skills",
      path: "skills/shared",
      sources: ["skillsmp"],
      category: "security",
    }),
    makeRow({
      name: "shared-skill",
      repo: "github.com/example-org/skills",
      path: "skills/shared",
      sources: ["skills.sh"],
      category: "testing-and-quality",
    }),
  ];

  const report = reportCategorySampleCoverage(rows);

  assert.equal(report.distinctSkillCount, 1);
  assert.deepEqual(report.skillLabelConflicts, [
    {
      identityKey: JSON.stringify([
        "github.com/example-org/skills",
        "skills/shared",
      ]),
      repo: "github.com/example-org/skills",
      path: "skills/shared",
      categories: ["security", "testing-and-quality"],
    },
  ]);

  const security = report.byCategory.find(
    (item) => item.category === "security",
  );
  const testing = report.byCategory.find(
    (item) => item.category === "testing-and-quality",
  );
  assert.equal(security.distinctSkillCount, 1);
  assert.equal(testing.distinctSkillCount, 1);
});

test("rejects invalid inputs and leaves caller data untouched", () => {
  assert.throws(() => reportCategorySampleCoverage(null), TypeError);
  assert.throws(
    () => reportCategorySampleCoverage("not-an-array"),
    /rows must be an array/i,
  );

  const sparse = [makeRow()];
  sparse.length = 2;
  assert.throws(
    () => reportCategorySampleCoverage(sparse),
    /rows\[1\] is missing/i,
  );

  assert.throws(
    () => reportCategorySampleCoverage([makeRow({ extraField: true })]),
    /unknown key extraField/i,
  );
  assert.throws(
    () => reportCategorySampleCoverage([makeRow({ name: "   " })]),
    /name/i,
  );
  assert.throws(
    () => reportCategorySampleCoverage([makeRow({ sources: [] })]),
    /sources/i,
  );
  assert.throws(
    () => reportCategorySampleCoverage([makeRow({ sources: ["lobehub"] })]),
    /sources\[0\]/i,
  );
  assert.throws(
    () => reportCategorySampleCoverage([makeRow({ category: "unknown" })]),
    /category/i,
  );
  assert.throws(
    () =>
      reportCategorySampleCoverage([makeRow({ reviewer1Category: "invalid" })]),
    /reviewer1Category/i,
  );
  assert.throws(
    () => reportCategorySampleCoverage([makeRow({ repo: 123 })]),
    /repo/i,
  );

  const valid = [
    makeRow({
      name: "immutable",
      repo: "github.com/example-org/skills",
      path: "skills/immutable",
      sources: ["skillsmp"],
      category: "other",
    }),
  ];
  const snapshot = structuredClone(valid);
  const report = reportCategorySampleCoverage(valid);
  report.bySource[0].rowCount = 999;
  report.byCategory[0].rowCount = 999;
  assert.deepEqual(valid, snapshot);
});
