import assert from "node:assert/strict";
import test from "node:test";
import { auditListingFit } from "../packages/core/src/listing-fit-audit.ts";

function listing(overrides = {}) {
  return {
    name: "Synthetic listing",
    listingUrl: "https://catalog.test/synthetic",
    sources: ["synthetic"],
    ...overrides,
  };
}

test("reports accepted and rejected rows per source at their input positions", () => {
  const repeated = listing({ tags: ["kept"], categories: ["other"] });
  const report = auditListingFit([
    {
      source: "alpha",
      listings: [
        listing({
          description: "A description",
          provider: "Synthetic Org",
          version: "1.0",
          tags: ["kept"],
          categories: ["documents-and-files"],
        }),
        listing({ tags: Array(21).fill("too many") }),
        repeated,
      ],
    },
    { source: "beta", listings: [repeated] },
  ]);

  assert.deepEqual(report.sources, [
    {
      source: "alpha",
      accepted: 2,
      rejected: 1,
      records: [
        {
          position: 0,
          status: "accepted",
          missingOptionalMetadata: [],
          missingTags: [],
          missingCategories: [],
        },
        { position: 1, status: "rejected" },
        {
          position: 2,
          status: "accepted",
          missingOptionalMetadata: ["description", "provider", "version"],
          missingTags: [],
          missingCategories: [],
        },
      ],
    },
    {
      source: "beta",
      accepted: 1,
      rejected: 0,
      records: [
        {
          position: 0,
          status: "accepted",
          missingOptionalMetadata: ["description", "provider", "version"],
          missingTags: [],
          missingCategories: [],
        },
      ],
    },
  ]);
  assert.deepEqual(report.totals, { accepted: 3, rejected: 1 });
  assert.equal(JSON.stringify(report).includes("A description"), false);
  assert.equal(JSON.stringify(report).includes("Synthetic listing"), false);
});

test("keeps ambiguous category labels and repeated tags when conversion preserves them", () => {
  const report = auditListingFit([
    {
      source: "alpha",
      listings: [
        listing({
          tags: ["kept", "kept", "lost"],
          categories: ["documents-and-files", "security"],
        }),
      ],
    },
  ]);
  assert.deepEqual(report.sources[0].records[0], {
    position: 0,
    status: "accepted",
    missingOptionalMetadata: ["description", "provider", "version"],
    missingTags: [],
    missingCategories: [],
  });
});

test("accepts empty input and empty source lists", () => {
  assert.deepEqual(auditListingFit([]), {
    sources: [],
    totals: { accepted: 0, rejected: 0 },
  });
  assert.deepEqual(auditListingFit([{ source: "empty", listings: [] }]), {
    sources: [{ source: "empty", accepted: 0, rejected: 0, records: [] }],
    totals: { accepted: 0, rejected: 0 },
  });
});

test("accepts the index label-list limit and rejects one over", () => {
  const report = auditListingFit([
    {
      source: "boundary",
      listings: [
        listing({ tags: Array(20).fill("tag"), categories: ["other"] }),
        listing({ categories: Array(21).fill("other") }),
      ],
    },
  ]);
  assert.deepEqual(
    report.sources[0].records.map(({ position, status }) => ({
      position,
      status,
    })),
    [
      { position: 0, status: "accepted" },
      { position: 1, status: "rejected" },
    ],
  );
});
