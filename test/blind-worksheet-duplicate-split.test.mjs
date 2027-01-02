import assert from "node:assert/strict";
import test from "node:test";
import { resumeCategoryReviewWorksheet } from "../packages/core/src/category-review-resume.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { auditWorksheetIndistinguishableListings } from "../packages/core/src/worksheet-indistinguishable-listings.ts";

const ALLOWED_ITEM_KEYS = ["id", "name", "description", "category", "reason"];

function makeEntry(id, name, description, source, extra = {}) {
  return {
    id,
    name,
    ...(description === undefined ? {} : { description }),
    kind: { value: "skill", origin: "stated" },
    sources: { value: [source], origin: "stated" },
    provider: { value: `provider-for-${id}`, origin: "stated" },
    sourceTags: [`tag-${source}`],
    sourceCategories: ["security"],
    category: { value: "security", origin: "worked-out" },
    version: "1.0.0",
    private: false,
    mayBeSaved: true,
    ...extra,
  };
}

function assertBlindWorksheet(worksheet) {
  for (const key of ["reviewer1", "reviewer2"]) {
    for (const item of worksheet.reviewers[key].items) {
      for (const field of Object.keys(item)) {
        assert.equal(
          ALLOWED_ITEM_KEYS.includes(field),
          true,
          `unexpected non-blind field ${field} on ${key} item ${item.id}`,
        );
      }
      assert.equal(Object.hasOwn(item, "sources"), false);
      assert.equal(Object.hasOwn(item, "sourceTags"), false);
      assert.equal(Object.hasOwn(item, "sourceCategories"), false);
      assert.equal(Object.hasOwn(item, "provider"), false);
      assert.equal(Object.hasOwn(item, "version"), false);
    }
  }
  const byId = new Map(
    worksheet.reviewers.reviewer2.items.map((item) => [item.id, item]),
  );
  for (const item of worksheet.reviewers.reviewer1.items) {
    assert.notEqual(item, byId.get(item.id));
  }
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function expectedReportFromTable(tableById) {
  const groups = new Map();
  for (const [id, row] of tableById) {
    const key = JSON.stringify([row.name, row.hasDescription, row.description]);
    const list = groups.get(key) ?? [];
    list.push({ id, ...row });
    groups.set(key, list);
  }

  const compareVisible = (left, right) =>
    compareText(left.name, right.name) ||
    Number(Object.hasOwn(left, "description")) -
      Number(Object.hasOwn(right, "description")) ||
    compareText(left.description ?? "", right.description ?? "") ||
    compareText(left.ids[0] ?? "", right.ids[0] ?? "");

  const indistinguishableRows = [];
  const withinReviewerDisagreements = [];
  const betweenReviewerDisagreements = [];

  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => compareText(a.id, b.id));
    const base = {
      name: group[0].name,
      ...(group[0].hasDescription ? { description: group[0].description } : {}),
      ids: group.map((entry) => entry.id),
    };
    indistinguishableRows.push(base);

    for (const [reviewer, field] of [
      ["reviewer-1", "reviewer1Category"],
      ["reviewer-2", "reviewer2Category"],
    ]) {
      const choices = new Map();
      for (const entry of group) {
        const category = entry[field];
        const ids = choices.get(category) ?? [];
        ids.push(entry.id);
        choices.set(category, ids);
      }
      if (choices.size > 1) {
        withinReviewerDisagreements.push({
          ...base,
          reviewer,
          choices: [...choices]
            .sort(([left], [right]) => compareText(left, right))
            .map(([category, ids]) => ({
              category,
              ids: ids.sort(compareText),
            })),
        });
      }
    }

    for (const entry of group) {
      if (entry.reviewer1Category !== entry.reviewer2Category) {
        betweenReviewerDisagreements.push({
          ...base,
          entryId: entry.id,
          reviewer1Category: entry.reviewer1Category,
          reviewer2Category: entry.reviewer2Category,
        });
      }
    }
  }

  indistinguishableRows.sort(compareVisible);
  withinReviewerDisagreements.sort(
    (left, right) =>
      compareVisible(left, right) || compareText(left.reviewer, right.reviewer),
  );
  betweenReviewerDisagreements.sort(
    (left, right) =>
      compareVisible(left, right) || compareText(left.entryId, right.entryId),
  );

  return {
    indistinguishableRows,
    withinReviewerDisagreements,
    betweenReviewerDisagreements,
  };
}

function assignChoices(worksheet, reviewerKey, choicesById) {
  for (const item of worksheet.reviewers[reviewerKey].items) {
    const choice = choicesById.get(item.id);
    if (choice) {
      item.category = choice.category;
      item.reason = choice.reason;
    }
  }
}

test("splits an indistinguishable group when one description changes and retains unchanged answers", () => {
  const sharedName = "Shared Helper";
  const sharedDescription = "Reads a synthetic file.";

  const rev1Entries = [
    makeEntry("skill:alpha", sharedName, sharedDescription, "source-a"),
    makeEntry("skill:beta", sharedName, sharedDescription, "source-b"),
    makeEntry("skill:gamma", sharedName, sharedDescription, "source-c"),
    makeEntry(
      "skill:control",
      "Distinct Tool",
      "Checks a synthetic link.",
      "source-d",
    ),
  ];

  const rev1 = createCategoryReviewWorksheet(rev1Entries);
  assertBlindWorksheet(rev1);

  const reviewer1Choices = new Map([
    [
      "skill:alpha",
      { category: "documents-and-files", reason: "Synthetic note r1 alpha" },
    ],
    [
      "skill:beta",
      { category: "research-and-search", reason: "Synthetic note r1 beta" },
    ],
    [
      "skill:gamma",
      { category: "documents-and-files", reason: "Synthetic note r1 gamma" },
    ],
    [
      "skill:control",
      { category: "testing-and-quality", reason: "Synthetic note r1 control" },
    ],
  ]);
  const reviewer2Choices = new Map([
    ["skill:alpha", { category: "other", reason: "Synthetic note r2 alpha" }],
    ["skill:beta", { category: "other", reason: "Synthetic note r2 beta" }],
    [
      "skill:gamma",
      { category: "documents-and-files", reason: "Synthetic note r2 gamma" },
    ],
    [
      "skill:control",
      { category: "testing-and-quality", reason: "Synthetic note r2 control" },
    ],
  ]);

  assignChoices(rev1, "reviewer1", reviewer1Choices);
  assignChoices(rev1, "reviewer2", reviewer2Choices);

  const rev1Report = auditWorksheetIndistinguishableListings(rev1);
  assert.deepEqual(rev1Report.indistinguishableRows, [
    {
      name: sharedName,
      description: sharedDescription,
      ids: ["skill:alpha", "skill:beta", "skill:gamma"],
    },
  ]);

  // Revision 2: change only skill:beta's description, bump non-visible metadata
  // on skill:alpha, and reorder all inputs.
  const rev2Entries = [
    makeEntry("skill:gamma", sharedName, sharedDescription, "source-c"),
    makeEntry(
      "skill:control",
      "Distinct Tool",
      "Checks a synthetic link.",
      "source-d",
    ),
    makeEntry(
      "skill:beta",
      sharedName,
      "Formats a synthetic report.",
      "source-b",
    ),
    makeEntry(
      "skill:alpha",
      sharedName,
      sharedDescription,
      "source-a-updated",
      {
        version: "2.0.0",
        sourceCategories: ["infrastructure"],
        category: { value: "infrastructure", origin: "stated" },
      },
    ),
  ];

  const rev2 = resumeCategoryReviewWorksheet(rev2Entries, rev1);
  assertBlindWorksheet(rev2);
  assert.deepEqual(rev2.retiredIdentifiers, []);

  assert.deepEqual(
    rev2.reviewers.reviewer1.items.map(({ id, category, reason }) => ({
      id,
      category,
      reason,
    })),
    [
      {
        id: "skill:alpha",
        category: "documents-and-files",
        reason: "Synthetic note r1 alpha",
      },
      { id: "skill:beta", category: "", reason: "" },
      {
        id: "skill:control",
        category: "testing-and-quality",
        reason: "Synthetic note r1 control",
      },
      {
        id: "skill:gamma",
        category: "documents-and-files",
        reason: "Synthetic note r1 gamma",
      },
    ],
  );
  assert.deepEqual(
    rev2.reviewers.reviewer2.items.map(({ id, category, reason }) => ({
      id,
      category,
      reason,
    })),
    [
      {
        id: "skill:alpha",
        category: "other",
        reason: "Synthetic note r2 alpha",
      },
      { id: "skill:beta", category: "", reason: "" },
      {
        id: "skill:control",
        category: "testing-and-quality",
        reason: "Synthetic note r2 control",
      },
      {
        id: "skill:gamma",
        category: "documents-and-files",
        reason: "Synthetic note r2 gamma",
      },
    ],
  );

  const rev2Report = auditWorksheetIndistinguishableListings(rev2);
  const rev2ExpectedTable = new Map([
    [
      "skill:alpha",
      {
        name: sharedName,
        hasDescription: true,
        description: sharedDescription,
        reviewer1Category: "documents-and-files",
        reviewer2Category: "other",
      },
    ],
    [
      "skill:beta",
      {
        name: sharedName,
        hasDescription: true,
        description: "Formats a synthetic report.",
        reviewer1Category: "",
        reviewer2Category: "",
      },
    ],
    [
      "skill:gamma",
      {
        name: sharedName,
        hasDescription: true,
        description: sharedDescription,
        reviewer1Category: "documents-and-files",
        reviewer2Category: "documents-and-files",
      },
    ],
    [
      "skill:control",
      {
        name: "Distinct Tool",
        hasDescription: true,
        description: "Checks a synthetic link.",
        reviewer1Category: "testing-and-quality",
        reviewer2Category: "testing-and-quality",
      },
    ],
  ]);

  assert.deepEqual(rev2Report, expectedReportFromTable(rev2ExpectedTable));
  assert.deepEqual(rev2Report.indistinguishableRows, [
    {
      name: sharedName,
      description: sharedDescription,
      ids: ["skill:alpha", "skill:gamma"],
    },
  ]);

  // Verify resuming with reversed order produces identical worksheet and audit.
  const rev2Reversed = resumeCategoryReviewWorksheet(
    [...rev2Entries].reverse(),
    rev1,
  );
  assert.deepEqual(rev2Reversed, rev2);
  assert.deepEqual(
    auditWorksheetIndistinguishableListings(rev2Reversed),
    rev2Report,
  );
});

test("restores the original description in a later revision and matches an independent ID-keyed table", () => {
  const sharedName = "Shared Helper";
  const originalDescription = "Reads a synthetic file.";

  const rev1 = createCategoryReviewWorksheet([
    makeEntry("skill:one", sharedName, originalDescription, "source-1"),
    makeEntry("skill:two", sharedName, originalDescription, "source-2"),
    makeEntry("skill:three", sharedName, originalDescription, "source-3"),
  ]);
  assignChoices(
    rev1,
    "reviewer1",
    new Map([
      ["skill:one", { category: "documents-and-files", reason: "r1-1" }],
      ["skill:two", { category: "security", reason: "r1-2" }],
      ["skill:three", { category: "documents-and-files", reason: "r1-3" }],
    ]),
  );
  assignChoices(
    rev1,
    "reviewer2",
    new Map([
      ["skill:one", { category: "other", reason: "r2-1" }],
      ["skill:two", { category: "documents-and-files", reason: "r2-2" }],
      ["skill:three", { category: "documents-and-files", reason: "r2-3" }],
    ]),
  );

  // Split skill:two in revision 2.
  const rev2 = resumeCategoryReviewWorksheet(
    [
      makeEntry("skill:three", sharedName, originalDescription, "source-3"),
      makeEntry(
        "skill:two",
        sharedName,
        "Temporary different description.",
        "source-2",
      ),
      makeEntry("skill:one", sharedName, originalDescription, "source-1"),
    ],
    rev1,
  );
  assertBlindWorksheet(rev2);

  // Restore skill:two's original description in revision 3 (reordered).
  const rev3Entries = [
    makeEntry("skill:two", sharedName, originalDescription, "source-2"),
    makeEntry("skill:one", sharedName, originalDescription, "source-1"),
    makeEntry("skill:three", sharedName, originalDescription, "source-3"),
  ];
  const rev3 = resumeCategoryReviewWorksheet(rev3Entries, rev2);
  assertBlindWorksheet(rev3);
  assert.deepEqual(rev3.retiredIdentifiers, []);

  // skill:two changed between rev2 and rev3, so it stays blank on resume.
  const expectedAfterRestore = new Map([
    [
      "skill:one",
      {
        name: sharedName,
        hasDescription: true,
        description: originalDescription,
        reviewer1Category: "documents-and-files",
        reviewer2Category: "other",
      },
    ],
    [
      "skill:two",
      {
        name: sharedName,
        hasDescription: true,
        description: originalDescription,
        reviewer1Category: "",
        reviewer2Category: "",
      },
    ],
    [
      "skill:three",
      {
        name: sharedName,
        hasDescription: true,
        description: originalDescription,
        reviewer1Category: "documents-and-files",
        reviewer2Category: "documents-and-files",
      },
    ],
  ]);

  assert.deepEqual(
    auditWorksheetIndistinguishableListings(rev3),
    expectedReportFromTable(expectedAfterRestore),
  );

  // After reviewers re-answer the restored row, grouping and disagreements still
  // match the independent ID-keyed table.
  assignChoices(
    rev3,
    "reviewer1",
    new Map([["skill:two", { category: "security", reason: "r1-2-restored" }]]),
  );
  assignChoices(
    rev3,
    "reviewer2",
    new Map([["skill:two", { category: "other", reason: "r2-2-restored" }]]),
  );

  expectedAfterRestore.set("skill:two", {
    ...expectedAfterRestore.get("skill:two"),
    reviewer1Category: "security",
    reviewer2Category: "other",
  });

  assert.deepEqual(
    auditWorksheetIndistinguishableListings(rev3),
    expectedReportFromTable(expectedAfterRestore),
  );
});

test("distinguishes omitted versus explicitly supplied descriptions across resume cycles", () => {
  const sharedName = "Twin Listing";
  const explicitDescription = "Explicit synthetic description.";

  const rev1 = createCategoryReviewWorksheet([
    makeEntry("skill:omit-1", sharedName, undefined, "source-omit-1"),
    makeEntry("skill:omit-2", sharedName, undefined, "source-omit-2"),
    makeEntry(
      "skill:explicit-1",
      sharedName,
      explicitDescription,
      "source-exp-1",
    ),
  ]);
  assertBlindWorksheet(rev1);

  for (const reviewerKey of ["reviewer1", "reviewer2"]) {
    const byId = new Map(
      rev1.reviewers[reviewerKey].items.map((item) => [item.id, item]),
    );
    assert.equal(Object.hasOwn(byId.get("skill:omit-1"), "description"), false);
    assert.equal(Object.hasOwn(byId.get("skill:omit-2"), "description"), false);
    assert.equal(
      Object.hasOwn(byId.get("skill:explicit-1"), "description"),
      true,
    );
  }

  assignChoices(
    rev1,
    "reviewer1",
    new Map([
      ["skill:omit-1", { category: "other", reason: "r1-o1" }],
      ["skill:omit-2", { category: "security", reason: "r1-o2" }],
      [
        "skill:explicit-1",
        { category: "documents-and-files", reason: "r1-e1" },
      ],
    ]),
  );
  assignChoices(
    rev1,
    "reviewer2",
    new Map([
      ["skill:omit-1", { category: "other", reason: "r2-o1" }],
      ["skill:omit-2", { category: "other", reason: "r2-o2" }],
      ["skill:explicit-1", { category: "security", reason: "r2-e1" }],
    ]),
  );

  const rev1Expected = new Map([
    [
      "skill:omit-1",
      {
        name: sharedName,
        hasDescription: false,
        description: undefined,
        reviewer1Category: "other",
        reviewer2Category: "other",
      },
    ],
    [
      "skill:omit-2",
      {
        name: sharedName,
        hasDescription: false,
        description: undefined,
        reviewer1Category: "security",
        reviewer2Category: "other",
      },
    ],
    [
      "skill:explicit-1",
      {
        name: sharedName,
        hasDescription: true,
        description: explicitDescription,
        reviewer1Category: "documents-and-files",
        reviewer2Category: "security",
      },
    ],
  ]);
  assert.deepEqual(
    auditWorksheetIndistinguishableListings(rev1),
    expectedReportFromTable(rev1Expected),
  );

  // Revision 2: give skill:omit-2 the explicit description and reorder inputs.
  const rev2 = resumeCategoryReviewWorksheet(
    [
      makeEntry(
        "skill:explicit-1",
        sharedName,
        explicitDescription,
        "source-exp-1",
      ),
      makeEntry(
        "skill:omit-2",
        sharedName,
        explicitDescription,
        "source-omit-2",
      ),
      makeEntry("skill:omit-1", sharedName, undefined, "source-omit-1"),
    ],
    rev1,
  );
  assertBlindWorksheet(rev2);

  for (const reviewerKey of ["reviewer1", "reviewer2"]) {
    const byId = new Map(
      rev2.reviewers[reviewerKey].items.map((item) => [item.id, item]),
    );
    assert.equal(Object.hasOwn(byId.get("skill:omit-1"), "description"), false);
    assert.equal(Object.hasOwn(byId.get("skill:omit-2"), "description"), true);
    assert.equal(byId.get("skill:omit-2").category, "");
    assert.equal(byId.get("skill:omit-2").reason, "");
  }

  const rev2Expected = new Map([
    [
      "skill:omit-1",
      {
        name: sharedName,
        hasDescription: false,
        description: undefined,
        reviewer1Category: "other",
        reviewer2Category: "other",
      },
    ],
    [
      "skill:omit-2",
      {
        name: sharedName,
        hasDescription: true,
        description: explicitDescription,
        reviewer1Category: "",
        reviewer2Category: "",
      },
    ],
    [
      "skill:explicit-1",
      {
        name: sharedName,
        hasDescription: true,
        description: explicitDescription,
        reviewer1Category: "documents-and-files",
        reviewer2Category: "security",
      },
    ],
  ]);
  assert.deepEqual(
    auditWorksheetIndistinguishableListings(rev2),
    expectedReportFromTable(rev2Expected),
  );

  // Revision 3: omit skill:omit-2's description again and verify it rejoins
  // skill:omit-1 with omitted description property absent.
  const rev3 = resumeCategoryReviewWorksheet(
    [
      makeEntry("skill:omit-2", sharedName, undefined, "source-omit-2"),
      makeEntry("skill:omit-1", sharedName, undefined, "source-omit-1"),
      makeEntry(
        "skill:explicit-1",
        sharedName,
        explicitDescription,
        "source-exp-1",
      ),
    ],
    rev2,
  );
  assertBlindWorksheet(rev3);

  for (const reviewerKey of ["reviewer1", "reviewer2"]) {
    const byId = new Map(
      rev3.reviewers[reviewerKey].items.map((item) => [item.id, item]),
    );
    assert.equal(Object.hasOwn(byId.get("skill:omit-2"), "description"), false);
    assert.equal(byId.get("skill:omit-2").category, "");
    assert.equal(byId.get("skill:omit-2").reason, "");
  }

  const rev3Expected = new Map([
    [
      "skill:omit-1",
      {
        name: sharedName,
        hasDescription: false,
        description: undefined,
        reviewer1Category: "other",
        reviewer2Category: "other",
      },
    ],
    [
      "skill:omit-2",
      {
        name: sharedName,
        hasDescription: false,
        description: undefined,
        reviewer1Category: "",
        reviewer2Category: "",
      },
    ],
    [
      "skill:explicit-1",
      {
        name: sharedName,
        hasDescription: true,
        description: explicitDescription,
        reviewer1Category: "documents-and-files",
        reviewer2Category: "security",
      },
    ],
  ]);
  assert.deepEqual(
    auditWorksheetIndistinguishableListings(rev3),
    expectedReportFromTable(rev3Expected),
  );
});
