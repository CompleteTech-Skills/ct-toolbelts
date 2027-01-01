import assert from "node:assert/strict";
import test from "node:test";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { summarizeCategoryReviewOtherReasons } from "../packages/core/src/category-review-other-reasons.ts";
import { reconcileStaggeredCategoryReturns } from "../packages/core/src/category-review-staggered-returns.ts";

function syntheticListing(id, name, description) {
  return {
    id,
    name,
    description,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-fixture"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function buildSyntheticFixtures() {
  const listings = [
    syntheticListing(
      "syn:both-other",
      "Room thermostat bridge",
      "Synthetic fixture for a both-other agreement.",
    ),
    syntheticListing(
      "syn:one-other-r1",
      "Fleet sticker printer",
      "Synthetic fixture where reviewer 1 selects other.",
    ),
    syntheticListing(
      "syn:one-other-r2",
      "Badge photo cropper",
      "Synthetic fixture where reviewer 2 selects other.",
    ),
    syntheticListing(
      "syn:dup-a",
      "Shared Display Name",
      "Synthetic listing A with a repeated display name.",
    ),
    syntheticListing(
      "syn:dup-b",
      "Shared Display Name",
      "Synthetic listing B with a repeated display name.",
    ),
    syntheticListing(
      "syn:non-other-agree",
      "CSV summarizer",
      "Synthetic fixture for a non-other agreement.",
    ),
    syntheticListing(
      "syn:non-other-disagree",
      "Doc link checker",
      "Synthetic fixture for a non-other disagreement.",
    ),
  ];

  // Synthetic choices only; these are not human review evidence.
  const answers = {
    "syn:both-other": {
      r1: { category: "other", reason: "r1: hardware control outside list" },
      r2: { category: "other", reason: "r2: physical device job has no slot" },
    },
    "syn:one-other-r1": {
      r1: { category: "other", reason: "r1: label printing is outside list" },
      r2: {
        category: "design-and-media",
        reason: "r2: prepares visual sticker layout",
      },
    },
    "syn:one-other-r2": {
      r1: {
        category: "documents-and-files",
        reason: "r1: converts image files for badges",
      },
      r2: { category: "other", reason: "r2: physical ID badging is outside" },
    },
    "syn:dup-a": {
      r1: { category: "other", reason: "r1 dup-a: custom hardware sync" },
      r2: {
        category: "infrastructure",
        reason: "r2 dup-a: runs host agent service",
      },
    },
    "syn:dup-b": {
      r1: { category: "security", reason: "r1 dup-b: checks token rotation" },
      r2: { category: "other", reason: "r2 dup-b: policy workflow outside" },
    },
    "syn:non-other-agree": {
      r1: { category: "data-and-analysis", reason: "r1: aggregates CSV rows" },
      r2: { category: "data-and-analysis", reason: "r2: summarizes datasets" },
    },
    "syn:non-other-disagree": {
      r1: { category: "testing-and-quality", reason: "r1: validates links" },
      r2: {
        category: "documents-and-files",
        reason: "r2: inspects doc files",
      },
    },
  };

  return { listings, answers };
}

function answerRow(worksheet, id, choice) {
  const row = worksheet.items.find((item) => item.id === id);
  assert.ok(row, `expected row ${id}`);
  row.category = choice.category;
  row.reason = choice.reason;
}

function buildPartialWorksheet(listings, reviewerKey, ids, answers) {
  const base = createCategoryReviewWorksheet(listings).reviewers[reviewerKey];
  const answerKey = reviewerKey === "reviewer1" ? "r1" : "r2";
  const selected = ids.map((id) => {
    const item = base.items.find((row) => row.id === id);
    assert.ok(item, `expected listing ${id} in base worksheet`);
    const choice = answers[id][answerKey];
    return { ...item, category: choice.category, reason: choice.reason };
  });
  return {
    reviewer: base.reviewer,
    categories: [...base.categories],
    items: selected,
  };
}

function fillRevisitRows(existing, revisitItems, reviewerKey, answers, order) {
  const answerKey = reviewerKey === "reviewer1" ? "r1" : "r2";
  const orderedRevisit =
    order === "reverse" ? [...revisitItems].reverse() : [...revisitItems];
  const filled = orderedRevisit.map((item) => {
    const choice = answers[item.id][answerKey];
    return {
      id: item.id,
      name: item.name,
      ...(Object.hasOwn(item, "description")
        ? { description: item.description }
        : {}),
      category: choice.category,
      reason: choice.reason,
    };
  });
  return {
    reviewer: existing.reviewer,
    categories: [...existing.categories],
    items: [...existing.items, ...filled],
  };
}

test("staggered disjoint returns filled in opposite orders preserve other reasons and match one-pass review", () => {
  const { listings, answers } = buildSyntheticFixtures();

  // Reference complete one-pass blind review.
  const onePass = createCategoryReviewWorksheet(listings);
  for (const listing of listings) {
    answerRow(onePass.reviewers.reviewer1, listing.id, answers[listing.id].r1);
    answerRow(onePass.reviewers.reviewer2, listing.id, answers[listing.id].r2);
  }
  const onePassSnapshot = structuredClone(onePass);
  const onePassReport = summarizeCategoryReviewOtherReasons(onePass);

  // First pass: strictly disjoint partial returns (no overlapping IDs).
  const r1InitialIds = [
    "syn:both-other",
    "syn:one-other-r1",
    "syn:dup-a",
    "syn:non-other-agree",
  ];
  const r2InitialIds = [
    "syn:one-other-r2",
    "syn:dup-b",
    "syn:non-other-disagree",
  ];

  assert.equal(
    r1InitialIds.some((id) => r2InitialIds.includes(id)),
    false,
    "initial returns must be disjoint",
  );

  const r1Partial = buildPartialWorksheet(
    listings,
    "reviewer1",
    r1InitialIds,
    answers,
  );
  const r2Partial = buildPartialWorksheet(
    listings,
    "reviewer2",
    r2InitialIds,
    answers,
  );
  const r1PartialSnapshot = structuredClone(r1Partial);
  const r2PartialSnapshot = structuredClone(r2Partial);

  const firstPass = reconcileStaggeredCategoryReturns(
    listings,
    r1Partial,
    r2Partial,
  );

  // Unfinished rows must never count as disagreements or compared pairs.
  assert.deepEqual(firstPass.retiredIdentifiers, []);
  assert.deepEqual(firstPass.agreement, {
    totalListings: listings.length,
    compared: 0,
    agreed: 0,
    disagreed: 0,
    pending: listings.length,
    agreementRate: null,
  });
  assert.deepEqual(firstPass.disagreements, []);

  // Revisit lists match the exact missing rows for each reviewer without leaking answers.
  const expectedR1Missing = [...r2InitialIds].sort();
  const expectedR2Missing = [...r1InitialIds].sort();
  assert.deepEqual(
    firstPass.revisit.reviewer1.items.map((item) => item.id),
    expectedR1Missing,
  );
  assert.deepEqual(
    firstPass.revisit.reviewer2.items.map((item) => item.id),
    expectedR2Missing,
  );
  for (const item of [
    ...firstPass.revisit.reviewer1.items,
    ...firstPass.revisit.reviewer2.items,
  ]) {
    assert.equal(item.revisitReason, "missing");
    assert.equal(item.category, "");
    assert.equal(item.reason, "");
    assert.deepEqual(Object.keys(item).sort(), [
      "category",
      "description",
      "id",
      "name",
      "reason",
      "revisitReason",
    ]);
  }

  // First-pass other-reason report keeps unfinished rows in unanswered, not entries.
  const firstPassOther = summarizeCategoryReviewOtherReasons(
    firstPass.worksheets,
  );
  assert.deepEqual(firstPassOther.totals, {
    population: listings.length,
    bothOther: 0,
    oneOther: 0,
    neitherOther: 0,
    unanswered: listings.length,
  });
  assert.deepEqual(firstPassOther.entries, []);
  assert.equal(firstPassOther.unanswered.length, listings.length);
  const partialBoth = firstPassOther.unanswered.find(
    (item) => item.id === "syn:both-other",
  );
  assert.deepEqual(partialBoth.reviewer1, answers["syn:both-other"].r1);
  assert.deepEqual(partialBoth.reviewer2, { category: "", reason: "" });

  // Second pass: fill each reviewer's gaps in opposite orders, with input rows reordered.
  const r1Completed = fillRevisitRows(
    r1Partial,
    firstPass.revisit.reviewer1.items,
    "reviewer1",
    answers,
    "forward",
  );
  const r2Completed = fillRevisitRows(
    r2Partial,
    firstPass.revisit.reviewer2.items,
    "reviewer2",
    answers,
    "reverse",
  );

  // Reorder both completed sheets differently to prove identity matching uses ID, not display name or position.
  r1Completed.items.reverse();
  r2Completed.items.push(...r2Completed.items.splice(0, 3));

  const reorderedListings = [
    listings[4],
    listings[0],
    listings[6],
    listings[2],
    listings[5],
    listings[3],
    listings[1],
  ];

  const finalReconciled = reconcileStaggeredCategoryReturns(
    reorderedListings,
    r1Completed,
    r2Completed,
  );

  assert.deepEqual(finalReconciled.revisit.reviewer1.items, []);
  assert.deepEqual(finalReconciled.revisit.reviewer2.items, []);
  assert.deepEqual(finalReconciled.retiredIdentifiers, []);
  assert.deepEqual(finalReconciled.agreement, {
    totalListings: 7,
    compared: 7,
    agreed: 2,
    disagreed: 5,
    pending: 0,
    agreementRate: 2 / 7,
  });

  const finalOtherReport = summarizeCategoryReviewOtherReasons(
    finalReconciled.worksheets,
  );
  assert.deepEqual(finalOtherReport, onePassReport);

  assert.deepEqual(finalOtherReport.totals, {
    population: 7,
    bothOther: 1,
    oneOther: 4,
    neitherOther: 2,
    unanswered: 0,
  });
  assert.deepEqual(finalOtherReport.unanswered, []);

  // Verify alternative categories and both reviewers' reasons stay with the correct listing ID,
  // including the pair of identical display names.
  const byId = new Map(
    finalOtherReport.entries.map((entry) => [entry.id, entry]),
  );
  assert.deepEqual(byId.get("syn:both-other"), {
    id: "syn:both-other",
    name: "Room thermostat bridge",
    description: "Synthetic fixture for a both-other agreement.",
    outcome: "both-other",
    reviewer1: answers["syn:both-other"].r1,
    reviewer2: answers["syn:both-other"].r2,
  });
  assert.deepEqual(byId.get("syn:one-other-r1"), {
    id: "syn:one-other-r1",
    name: "Fleet sticker printer",
    description: "Synthetic fixture where reviewer 1 selects other.",
    outcome: "one-other",
    reviewer1: answers["syn:one-other-r1"].r1,
    reviewer2: answers["syn:one-other-r1"].r2,
    alternativeCategory: "design-and-media",
  });
  assert.deepEqual(byId.get("syn:one-other-r2"), {
    id: "syn:one-other-r2",
    name: "Badge photo cropper",
    description: "Synthetic fixture where reviewer 2 selects other.",
    outcome: "one-other",
    reviewer1: answers["syn:one-other-r2"].r1,
    reviewer2: answers["syn:one-other-r2"].r2,
    alternativeCategory: "documents-and-files",
  });
  assert.deepEqual(byId.get("syn:dup-a"), {
    id: "syn:dup-a",
    name: "Shared Display Name",
    description: "Synthetic listing A with a repeated display name.",
    outcome: "one-other",
    reviewer1: answers["syn:dup-a"].r1,
    reviewer2: answers["syn:dup-a"].r2,
    alternativeCategory: "infrastructure",
  });
  assert.deepEqual(byId.get("syn:dup-b"), {
    id: "syn:dup-b",
    name: "Shared Display Name",
    description: "Synthetic listing B with a repeated display name.",
    outcome: "one-other",
    reviewer1: answers["syn:dup-b"].r1,
    reviewer2: answers["syn:dup-b"].r2,
    alternativeCategory: "security",
  });

  // Original inputs were not mutated.
  assert.deepEqual(onePass, onePassSnapshot);
  assert.deepEqual(r1Partial, r1PartialSnapshot);
  assert.deepEqual(r2Partial, r2PartialSnapshot);
});

test("mid-stagger return keeps unfinished other rows out of disagreements and entries", () => {
  const { listings, answers } = buildSyntheticFixtures();

  const r1Complete = buildPartialWorksheet(
    listings,
    "reviewer1",
    listings.map((item) => item.id),
    answers,
  );
  // Reviewer 2 finishes everything except syn:both-other and syn:dup-a.
  const r2FinishedIds = [
    "syn:one-other-r1",
    "syn:one-other-r2",
    "syn:dup-b",
    "syn:non-other-agree",
    "syn:non-other-disagree",
  ];
  const r2Partial = buildPartialWorksheet(
    listings,
    "reviewer2",
    r2FinishedIds,
    answers,
  );

  const mid = reconcileStaggeredCategoryReturns(
    listings,
    r1Complete,
    r2Partial,
  );

  assert.deepEqual(mid.agreement, {
    totalListings: 7,
    compared: 5,
    agreed: 1,
    disagreed: 4,
    pending: 2,
    agreementRate: 1 / 5,
  });
  assert.deepEqual(
    mid.disagreements.map((row) => row.id),
    [
      "syn:dup-b",
      "syn:non-other-disagree",
      "syn:one-other-r1",
      "syn:one-other-r2",
    ],
  );
  assert.deepEqual(
    mid.revisit.reviewer1.items.map((row) => row.id),
    [],
  );
  assert.deepEqual(
    mid.revisit.reviewer2.items.map((row) => [row.id, row.revisitReason]),
    [
      ["syn:both-other", "missing"],
      ["syn:dup-a", "missing"],
    ],
  );

  const report = summarizeCategoryReviewOtherReasons(mid.worksheets);
  assert.deepEqual(report.totals, {
    population: 7,
    bothOther: 0,
    oneOther: 3,
    neitherOther: 2,
    unanswered: 2,
  });
  assert.deepEqual(
    report.entries.map((row) => row.id),
    ["syn:dup-b", "syn:one-other-r1", "syn:one-other-r2"],
  );
  assert.deepEqual(
    report.unanswered.map((row) => row.id),
    ["syn:both-other", "syn:dup-a"],
  );
  assert.equal(
    report.entries.find((row) => row.id === "syn:dup-b").alternativeCategory,
    "security",
  );
  assert.deepEqual(
    report.unanswered.find((row) => row.id === "syn:dup-a").reviewer1,
    answers["syn:dup-a"].r1,
  );
  assert.deepEqual(
    report.unanswered.find((row) => row.id === "syn:dup-a").reviewer2,
    { category: "", reason: "" },
  );
});
