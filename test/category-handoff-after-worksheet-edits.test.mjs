import assert from "node:assert/strict";
import test from "node:test";
import { buildCategoryReviewAdjudication } from "../packages/core/src/category-review-adjudication.ts";
import { handoffCategoryReviewLabels } from "../packages/core/src/category-review-label-handoff.ts";
import { resumeCategoryReviewWorksheet } from "../packages/core/src/category-review-resume.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { checkCategoryWorksheetRevision } from "../packages/core/src/category-worksheet-revision-check.ts";

function listing(id, name, description) {
  return {
    id,
    name,
    ...(description === undefined ? {} : { description }),
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-source"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function review({ reviewers }, id, first, second = first) {
  for (const [sheet, [category, reason]] of [
    [reviewers.reviewer1, first],
    [reviewers.reviewer2, second],
  ]) {
    const item = sheet.items.find((row) => row.id === id);
    assert.ok(item, `Missing ${id} in ${sheet.reviewer}`);
    Object.assign(item, { category, reason });
  }
}

function accepted(entry, expectedCategory, status) {
  return { id: entry.id, entry, expectedCategory, status };
}

function assertSample(adjudication, snapshot, acceptedRows, excludedRows) {
  const before = structuredClone({ adjudication, snapshot });
  const result = handoffCategoryReviewLabels(adjudication, snapshot);
  assert.deepEqual({ adjudication, snapshot }, before);
  assert.deepEqual(result.accepted, acceptedRows);
  assert.deepEqual(result.excluded, excludedRows);
  const acceptedByStatus = { agreed: 0, resolved: 0 };
  const excludedByReason = {
    "missing-review": 0,
    "unresolved-review": 0,
    "outdated-listing": 0,
    "unmatched-adjudication": 0,
    "unmatched-snapshot": 0,
  };
  for (const { status } of acceptedRows) acceptedByStatus[status]++;
  for (const { reason } of excludedRows) excludedByReason[reason]++;
  assert.deepEqual(result.counts, {
    accepted: acceptedRows.length,
    excluded: excludedRows.length,
    total: acceptedRows.length + excludedRows.length,
    acceptedByStatus,
    excludedByReason,
  });
}

test("resuming a synthetic review keeps labels on the right listings through edits and correction", () => {
  const digest = listing("skill:digest", "Digest", "Find recent articles.");
  const old = listing("skill:old", "Invoice helper");
  const open = listing("skill:open", "Notes", "Draft a reply.");
  const twinA = {
    ...listing("skill:twin-a", "Report helper", "Check and edit a report."),
    category: { value: "documents-and-files", origin: "stated" },
  };
  const twinB = {
    ...twinA,
    id: "skill:twin-b",
    category: { value: "other", origin: "worked-out" },
  };
  const original = [digest, twinA, twinB, old, open];
  const previous = createCategoryReviewWorksheet(original);
  review(previous, digest.id, ["research-and-search", "Finds articles."]);
  review(previous, old.id, ["business-and-finance", "Handles invoices."]);
  review(
    previous,
    open.id,
    ["communication", "Replies."],
    ["writing-and-content", "Drafts text."],
  );
  review(previous, twinA.id, ["writing-and-content", "Edits prose."]);
  review(
    previous,
    twinB.id,
    ["data-and-analysis", "Checks figures."],
    ["writing-and-content", "Edits text."],
  );
  const decision = {
    id: twinB.id,
    category: "testing-and-quality",
    reason: "Checking the report is the primary task.",
  };
  const prior = buildCategoryReviewAdjudication(previous, [decision]);
  const twins = [
    accepted(twinA, "writing-and-content", "agreed"),
    accepted(twinB, "testing-and-quality", "resolved"),
  ];
  const unresolved = {
    id: open.id,
    reason: "unresolved-review",
    entry: open,
    reviewedListing: { name: "Notes", description: "Draft a reply." },
  };
  assertSample(
    prior,
    original,
    [
      accepted(digest, "research-and-search", "agreed"),
      accepted(old, "business-and-finance", "agreed"),
      ...twins,
    ],
    [unresolved],
  );

  const refreshed = { ...digest, description: "Email the selected articles." };
  const replacement = { ...old, id: "skill:new" };
  const current = [twinB, twinA, replacement, open, refreshed];
  const { retiredIdentifiers, ...resumed } = resumeCategoryReviewWorksheet(
    current,
    previous,
  );
  assert.deepEqual(retiredIdentifiers, [old.id]);
  // The worksheet generator sorts by ID. Also swap the twins on one returned sheet.
  resumed.reviewers.reviewer2.items.reverse();

  const revision = checkCategoryWorksheetRevision(previous, resumed);
  assert.deepEqual(
    revision.needsFreshReview.map(({ id, reasons }) => [id, reasons]),
    [
      [digest.id, ["edited-description", "incomplete-answer"]],
      [replacement.id, ["added-listing", "incomplete-answer"]],
      [old.id, ["missing-listing"]],
    ],
  );
  assert.deepEqual(
    revision.unchangedPairs.map(({ id }) => id),
    [open.id, twinA.id, twinB.id],
  );
  assert.deepEqual(
    revision.disagreements,
    prior.items
      .filter(({ id }) => id === open.id || id === twinB.id)
      .map(({ id, reviewer1, reviewer2 }) => ({ id, reviewer1, reviewer2 })),
  );
  assert.deepEqual(revision.agreement, { eligible: 3, agreed: 1, rate: 1 / 3 });

  assertSample(prior, current, twins, [
    {
      id: digest.id,
      reason: "outdated-listing",
      entry: refreshed,
      reviewedListing: { name: "Digest", description: "Find recent articles." },
    },
    { id: replacement.id, reason: "unmatched-snapshot", entry: replacement },
    {
      id: old.id,
      reason: "unmatched-adjudication",
      reviewedListing: { name: "Invoice helper" },
    },
    unresolved,
  ]);

  // On the current worksheet both new answers are still pending.
  const pending = buildCategoryReviewAdjudication(resumed, [decision]);
  assertSample(pending, current, twins, [
    {
      id: digest.id,
      reason: "missing-review",
      entry: refreshed,
      reviewedListing: {
        name: "Digest",
        description: "Email the selected articles.",
      },
    },
    {
      id: replacement.id,
      reason: "missing-review",
      entry: replacement,
      reviewedListing: { name: "Invoice helper" },
    },
    unresolved,
  ]);

  review(resumed, digest.id, ["communication", "Sends the digest by email."]);
  review(resumed, replacement.id, [
    "documents-and-files",
    "Organizes invoice files.",
  ]);
  const baseline = createCategoryReviewWorksheet(current);
  const corrected = checkCategoryWorksheetRevision(baseline, resumed);
  assert.deepEqual(corrected.needsFreshReview, []);
  assert.deepEqual(
    corrected.unchangedPairs.map(({ id }) => id),
    [digest.id, replacement.id, open.id, twinA.id, twinB.id],
  );
  assert.deepEqual(corrected.disagreements, revision.disagreements);
  assert.deepEqual(corrected.agreement, {
    eligible: 5,
    agreed: 3,
    rate: 3 / 5,
  });
  const updated = buildCategoryReviewAdjudication(resumed, [decision]);
  assertSample(
    updated,
    current,
    [
      accepted(refreshed, "communication", "agreed"),
      accepted(replacement, "documents-and-files", "agreed"),
      ...twins,
    ],
    [unresolved],
  );
});

test("complete answers go stale on visible edits but survive a version change", () => {
  const chart = listing("skill:chart", "Chart", "Plot sales.");
  const files = listing("skill:files", "Files", "Group files.");
  const notes = listing("skill:notes", "Notes", "Edit notes.");
  const renamed = { ...files, name: "Folders" };
  const withoutDescription = listing(chart.id, chart.name);
  const upgraded = { ...notes, version: "2.0.0" };
  const current = [upgraded, renamed, withoutDescription];
  const original = createCategoryReviewWorksheet([chart, files, notes]);
  const returned = createCategoryReviewWorksheet(current);
  for (const pair of [original, returned]) {
    review(
      pair,
      chart.id,
      ["design-and-media", "Draws a chart."],
      ["data-and-analysis", "Plots sales."],
    );
    review(pair, files.id, ["documents-and-files", "Groups files."]);
    review(pair, notes.id, ["writing-and-content", "Edits notes."]);
  }
  const prior = buildCategoryReviewAdjudication(original, [
    {
      id: chart.id,
      category: "data-and-analysis",
      reason: "Compares sales figures.",
    },
  ]);
  const revision = checkCategoryWorksheetRevision(original, returned);
  assert.deepEqual(
    revision.needsFreshReview.map(({ id, reasons }) => [id, reasons]),
    [
      [chart.id, ["edited-description"]],
      [files.id, ["edited-name"]],
    ],
  );
  assert.deepEqual(
    revision.unchangedPairs.map(({ id }) => id),
    [notes.id],
  );
  assert.deepEqual(revision.disagreements, []);
  assert.deepEqual(revision.agreement, { eligible: 1, agreed: 1, rate: 1 });

  const handoff = handoffCategoryReviewLabels(prior, current);
  assert.deepEqual(handoff.accepted, [
    accepted(upgraded, "writing-and-content", "agreed"),
  ]);
  assert.deepEqual(
    handoff.excluded.map(({ id, reason }) => [id, reason]),
    revision.needsFreshReview.map(({ id }) => [id, "outdated-listing"]),
  );
});
