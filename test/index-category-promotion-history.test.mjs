import assert from "node:assert/strict";
import test from "node:test";
import { entryFromListing } from "../packages/core/src/index-entry.ts";
import { diffIndexEntryProvenance } from "../packages/core/src/index-entry-provenance-diff.ts";
import { auditIndexEntryRepresentationLoss } from "../packages/core/src/index-entry-representation-loss.ts";

const categoriesAt = (listing, categories) => ({
  ...listing,
  ...(categories === undefined ? {} : { categories }),
});

test("tracks stated category promotion through source label history", () => {
  const shared = {
    name: "Synthetic skill",
    listingUrl: "https://catalog.test/synthetic",
    repo: "example-org/repo",
    path: "skills/first",
    sources: ["synthetic-catalog"],
  };
  const states = [
    categoriesAt(shared, ["security"]),
    categoriesAt(shared, ["security", "security", "custom-site-category"]),
    categoriesAt(shared, ["other"]),
    categoriesAt(shared, ["security"]),
    categoriesAt(shared, undefined),
    categoriesAt(
      {
        ...shared,
        path: "skills/second",
        listingUrl: "https://catalog.test/second",
      },
      ["testing-and-quality"],
    ),
  ];
  const entries = states.map((listing) =>
    entryFromListing(listing, { mayBeSaved: true }),
  );

  assert.deepEqual(
    entries.map((entry) => entry.id),
    [
      ...Array(5).fill(
        `skill:${JSON.stringify(["repo", shared.repo, shared.path])}`,
      ),
      `skill:${JSON.stringify(["repo", shared.repo, "skills/second"])}`,
    ],
  );
  assert.deepEqual(
    entries.map((entry) => entry.sourceCategories),
    [
      ["security"],
      ["security", "security", "custom-site-category"],
      ["other"],
      ["security"],
      undefined,
      ["testing-and-quality"],
    ],
  );
  assert.deepEqual(
    entries.map((entry) => entry.category),
    [
      { value: "security", origin: "stated" },
      undefined,
      undefined,
      { value: "security", origin: "stated" },
      undefined,
      { value: "testing-and-quality", origin: "stated" },
    ],
  );

  assert.deepEqual(diffIndexEntryProvenance(entries[0], entries[1]), {
    id: entries[0].id,
    values: { category: { removed: "security" } },
    origins: {},
  });
  assert.deepEqual(diffIndexEntryProvenance(entries[1], entries[2]), {
    id: entries[1].id,
    values: {},
    origins: {},
  });
  assert.deepEqual(diffIndexEntryProvenance(entries[2], entries[3]), {
    id: entries[2].id,
    values: { category: { added: "security" } },
    origins: {},
  });
  assert.deepEqual(diffIndexEntryProvenance(entries[3], entries[4]), {
    id: entries[3].id,
    values: { category: { removed: "security" } },
    origins: {},
  });
  assert.throws(
    () => diffIndexEntryProvenance(entries[0], entries[5]),
    /same id/,
  );

  const report = auditIndexEntryRepresentationLoss(states);
  assert.equal(report.reviewedListings, states.length);
  assert.equal(report.convertedListings, states.length);
  assert.equal(report.rejectedListings, 0);
  for (const [index, rawCategories] of [
    [0, ["security"]],
    [1, ["security", "security", "custom-site-category"]],
    [2, ["other"]],
    [3, ["security"]],
    [5, ["testing-and-quality"]],
  ]) {
    const categoryAudit = report.entries[index].fields.find(
      (field) => field.field === "categories",
    );
    assert.equal(categoryAudit.status, "preserved");
    assert.equal(categoryAudit.originalCount, rawCategories.length);
    assert.equal(categoryAudit.retainedCount, rawCategories.length);
    assert.equal(categoryAudit.droppedCount, 0);
  }
  const absentCategories = report.entries[4].fields.find(
    (field) => field.field === "categories",
  );
  assert.equal(absentCategories.status, "absent");
  assert.equal(absentCategories.originalCount, null);
  assert.equal(absentCategories.retainedCount, null);
  assert.equal(absentCategories.droppedCount, 0);
});
