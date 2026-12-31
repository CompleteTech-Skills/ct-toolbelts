import assert from "node:assert/strict";
import test from "node:test";
import { plainTextSearch } from "../experiments/index-comparison.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import {
  buildDefaultDuplicateCostReport,
  buildDuplicateCostCorpora,
  compareDuplicateSiteCost,
  defaultDuplicateCostFixture,
  duplicateCostMarkdown,
} from "../packages/core/src/search-comparison-duplicate-cost.ts";

function makeListing(overrides) {
  return {
    source: "site-a",
    name: "PDF Table Extractor",
    listingUrl: "https://site-a.example.test/skills/pdf-table-extract",
    repo: "github.com/example-org/pdf-tools",
    path: "skills/pdf-table-extract",
    originKey: "origin:pdf-table-extract",
    description:
      "Extract tabular line items from PDF invoice documents into CSV rows.",
    tags: ["pdf", "tables", "csv"],
    categories: ["documents-and-files"],
    ...overrides,
  };
}

function makeControlledListings() {
  return [
    makeListing({
      source: "site-a",
      listingUrl: "https://site-a.example.test/skills/pdf-table-extract",
    }),
    makeListing({
      source: "site-b",
      listingUrl: "https://site-b.example.test/skills/pdf-table-extract",
      repo: "github.com/Example-Org/pdf-tools",
    }),
    makeListing({
      source: "site-c",
      listingUrl: "https://site-c.example.test/skills/pdf-table-extract",
    }),
    // Same-name unrelated skill from a different repo/path.
    makeListing({
      source: "site-a",
      name: "PDF Table Extractor",
      listingUrl: "https://site-a.example.test/skills/pdf-table-other",
      repo: "github.com/unrelated-org/woodworking-docs",
      path: "skills/pdf-table-extractor",
      originKey: "origin:same-name-unrelated",
      description:
        "Calculate dining table plank layouts and export PDF cut diagrams.",
      tags: ["woodworking", "furniture"],
      categories: ["design-and-media"],
    }),
    // Distinct relevant alternative that can be crowded out by duplicates.
    makeListing({
      source: "site-a",
      name: "Invoice CSV Parser",
      listingUrl: "https://site-a.example.test/skills/invoice-csv-parser",
      repo: "github.com/example-org/invoice-tools",
      path: "skills/invoice-csv-parser",
      originKey: "origin:invoice-csv-parser",
      description:
        "Pull comma-separated line items out of scanned billing invoices.",
      tags: ["invoice", "csv", "billing"],
      categories: ["documents-and-files"],
    }),
  ];
}

test("buildDuplicateCostCorpora keeps separate records, merges three listings for one origin, separates same-name unrelated skill, and does not mutate input", () => {
  const listings = makeControlledListings();
  const snapshot = structuredClone(listings);

  const corpora = buildDuplicateCostCorpora(listings);

  assert.deepEqual(listings, snapshot);
  assert.equal(corpora.separate.entries.length, 5);
  assert.equal(corpora.separate.originCount, 3);
  assert.equal(corpora.merged.entries.length, 3);
  assert.equal(corpora.merged.originCount, 3);
  assert.equal(corpora.merged.multiListingGroups, 1);
  assert.equal(corpora.merged.multiOriginGroups, 0);

  // Every separate entry maps to exactly one origin key.
  for (const entry of corpora.separate.entries) {
    assert.equal(corpora.separate.originsByEntryId.get(entry.id)?.length, 1);
  }

  // The three listings for origin:pdf-table-extract merge into one identity with all three sources.
  const mergedPdfEntries = corpora.merged.entries.filter((entry) =>
    corpora.merged.originsByEntryId
      .get(entry.id)
      ?.includes("origin:pdf-table-extract"),
  );
  assert.equal(mergedPdfEntries.length, 1);
  assert.deepEqual(mergedPdfEntries[0].sources.value, [
    "site-a",
    "site-b",
    "site-c",
  ]);
  assert.match(mergedPdfEntries[0].id, /^listing-[0-9a-f]{16}$/);

  // The same-name unrelated skill stays a separate merged identity.
  const unrelatedEntries = corpora.merged.entries.filter((entry) =>
    corpora.merged.originsByEntryId
      .get(entry.id)
      ?.includes("origin:same-name-unrelated"),
  );
  assert.equal(unrelatedEntries.length, 1);
  assert.notEqual(unrelatedEntries[0].id, mergedPdfEntries[0].id);

  // Ranking entries must not carry ground-truth originKey metadata.
  for (const entry of [
    ...corpora.separate.entries,
    ...corpora.merged.entries,
  ]) {
    assert.equal("originKey" in entry, false);
  }
});

test("buildDuplicateCostCorpora rejects invalid or duplicate site listings without side effects", () => {
  assert.throws(() => buildDuplicateCostCorpora([]), /non-empty array/);
  assert.throws(() => buildDuplicateCostCorpora(null), /array/);
  assert.throws(
    () => buildDuplicateCostCorpora([makeListing({ originKey: "  " })]),
    /originKey/,
  );
  assert.throws(
    () =>
      buildDuplicateCostCorpora([
        makeListing({
          source: "site-a",
          listingUrl: "https://site-a.example.test/same",
        }),
        makeListing({
          source: "site-a",
          listingUrl: "https://site-a.example.test/same",
        }),
      ]),
    /duplicate site listing/,
  );
});

function reportListing(index, originKey = String(index)) {
  return {
    source: "site",
    name: "Report",
    listingUrl: `https://example.test/${index}`,
    originKey,
  };
}

const reportJob = {
  id: "report",
  query: "report",
  rightOriginKeys: ["2"],
  wording: "same",
};

test("six tied singleton origins keep the same ranks across the top-five cutoff", async () => {
  const listings = Array.from({ length: 6 }, (_, i) => reportListing(i));
  const { separate, merged } = buildDuplicateCostCorpora(listings);
  const report = await compareDuplicateSiteCost({
    listings,
    jobs: [reportJob],
  });
  assert.equal(report.corpora.merged.multiListingGroups, 0);

  for (const method of [report.jobs[0].index, report.jobs[0].plain]) {
    // topFiveOriginKeys is sorted by key, so check the actual returned order.
    const rankedOrigins = (side, corpus) =>
      side.returnedIds.map((id) => corpus.originsByEntryId.get(id)[0]);
    assert.equal(method.separate.resultCount, 5);
    assert.deepEqual(
      rankedOrigins(method.separate, separate),
      rankedOrigins(method.merged, merged),
    );
    assert.equal(method.hitChange, "unchanged");
    assert.equal(
      method.separate.earliestCorrectRank,
      method.merged.earliestCorrectRank,
    );
  }
  assert.deepEqual(report.consolidationRegressions, []);
});

test("repeated categories on a singleton leave the response cost unchanged", async () => {
  const listings = [
    {
      ...reportListing(2),
      categories: ["documents-and-files", "documents-and-files"],
    },
  ];
  const report = await compareDuplicateSiteCost({
    listings,
    jobs: [reportJob],
  });
  for (const method of [report.jobs[0].index, report.jobs[0].plain]) {
    assert.equal(method.separate.hit, true);
    assert.equal(method.separate.tokens, method.merged.tokens);
    assert.equal(method.consolidationCostMore, false);
  }
  assert.deepEqual(report.consolidationRegressions, []);
});

test("a second merged result covering only previously seen origins costs one duplicate slot", async () => {
  const listings = ["A", "B", "A", "B"].map((origin, i) => ({
    ...reportListing(i, origin),
    contentHash: i < 2 ? "x" : "y",
  }));
  const report = await compareDuplicateSiteCost({
    listings,
    jobs: [{ ...reportJob, rightOriginKeys: ["B"] }],
  });
  assert.equal(report.corpora.merged.multiOriginGroups, 2);
  for (const method of [report.jobs[0].index, report.jobs[0].plain]) {
    assert.equal(method.separate.duplicateSlotsTopFive, 2);
    assert.equal(method.merged.resultCount, 2);
    assert.equal(method.merged.distinctOriginsTopFive, 2);
    assert.equal(method.merged.earliestCorrectRank, 1);
    assert.equal(method.merged.duplicateSlotsTopFive, 1);
  }
});

test("partial overlap and unmapped results do not count as duplicate slots", async () => {
  const listings = ["A", "B", "B", "C"].map((origin, i) => ({
    ...reportListing(i, origin),
    contentHash: i < 2 ? "x" : "y",
  }));
  const report = await compareDuplicateSiteCost({
    listings,
    jobs: [{ ...reportJob, rightOriginKeys: ["C"] }],
    indexSearch: (entries) => async () => ({
      ids: ["unknown", ...entries.map((entry) => entry.id), "unmapped"],
      text: "",
    }),
  });
  const { merged } = report.jobs[0].index;
  assert.equal(merged.distinctOriginsTopFive, 3);
  assert.equal(merged.duplicateSlotsTopFive, 0);
  assert.equal(merged.earliestCorrectRank, 3);
});

for (const [field, entryField] of [
  ["tags", "sourceTags"],
  ["categories", "sourceCategories"],
]) {
  test(`merged ${field} keep the first 20 distinct values in code-unit order`, async () => {
    const values = Array.from({ length: 24 }, (_, i) => `value-${i}`);
    const listings = [0, 1, 2].map((i) => ({
      ...reportListing(i, "2"),
      contentHash: "shared",
      [field]: ["value-0", ...values.slice(8 * i, 8 * i + 8)],
    }));
    const corpora = buildDuplicateCostCorpora(listings);
    assert.deepEqual(
      corpora.merged.entries[0][entryField],
      values.sort().slice(0, 20),
    );
    assert.deepEqual(buildDuplicateCostCorpora(listings.reverse()), corpora);
    const report = await compareDuplicateSiteCost({
      listings,
      jobs: [reportJob],
    });
    assert.equal(report.jobs[0].index.merged.hit, true);
    assert.throws(
      () =>
        buildDuplicateCostCorpora([{ ...reportListing(2), [field]: values }]),
      /at most 20/,
    );
  });
}

test("bounding merged sources keeps all member origins and separate IDs", () => {
  const listings = Array.from({ length: 21 }, (_, i) => ({
    ...reportListing(i),
    contentHash: "shared",
    source: `site-${i}`,
  }));
  const { separate, merged } = buildDuplicateCostCorpora(listings);
  assert.equal(separate.originsByEntryId.size, 21);
  const ids = separate.entries.map((entry) => entry.id);
  assert.deepEqual(ids, ids.toSorted());
  assert.deepEqual(
    merged.entries[0].sources.value,
    listings
      .map((item) => item.source)
      .sort()
      .slice(0, 20),
  );
  assert.equal(merged.originsByEntryId.get(merged.entries[0].id).length, 21);
});

test("compareDuplicateSiteCost reports distinct origins in top five, hit changes, tokens, and works identically for three listings, same-name unrelated, and paraphrased jobs", async () => {
  const listings = makeControlledListings();
  const jobs = [
    {
      id: "literal-pdf-extract",
      query: "extract pdf tables csv",
      rightOriginKeys: ["origin:pdf-table-extract"],
      wording: "same",
    },
    {
      id: "same-name-unrelated-woodworking",
      query: "dining table plank layouts cut diagrams",
      rightOriginKeys: ["origin:same-name-unrelated"],
      wording: "same",
    },
    {
      id: "paraphrased-invoice-rows",
      query: "comma-separated billing line items",
      rightOriginKeys: ["origin:invoice-csv-parser"],
      wording: "different",
    },
  ];

  const report = await compareDuplicateSiteCost({
    listings,
    jobs,
    indexSearch: (entries) => async (query) => {
      const result = searchIndex(entries, { text: query, limit: 5 });
      return {
        ids: result.hits.map((hit) => hit.id),
        text: result.hits.map((hit) => hit.line).join("\n"),
      };
    },
    plainSearch: (entries) => plainTextSearch(entries),
  });

  assert.equal(report.synthetic, true);
  assert.match(report.scopeNote, /HOLD pending #186, #83/);
  assert.equal(report.corpora.separate.entries, 5);
  assert.equal(report.corpora.merged.entries, 3);
  assert.equal(report.jobs.length, 3);

  const literal = report.jobs.find((job) => job.id === "literal-pdf-extract");
  assert.ok(literal);
  assert.equal(literal.index.separate.hit, true);
  assert.equal(literal.index.merged.hit, true);
  assert.equal(literal.index.hitChange, "unchanged");
  // Three separate copies of origin:pdf-table-extract plus the same-name unrelated entry
  // and invoice-csv-parser fill 5 slots with only 3 distinct origins in the separate corpus.
  assert.equal(literal.index.separate.distinctOriginsTopFive, 3);
  assert.equal(literal.index.separate.resultCount, 5);
  assert.equal(literal.index.separate.duplicateSlotsTopFive, 2);
  // In merged corpus, the three duplicates occupy one slot (0 duplicate slots).
  assert.equal(literal.index.merged.duplicateSlotsTopFive, 0);
  assert.ok(literal.index.merged.tokens < literal.index.separate.tokens);

  const unrelated = report.jobs.find(
    (job) => job.id === "same-name-unrelated-woodworking",
  );
  assert.ok(unrelated);
  assert.equal(unrelated.index.separate.hit, true);
  assert.equal(unrelated.index.merged.hit, true);
  assert.equal(unrelated.plain.separate.hit, true);
  assert.equal(unrelated.plain.merged.hit, true);

  const paraphrased = report.jobs.find(
    (job) => job.id === "paraphrased-invoice-rows",
  );
  assert.ok(paraphrased);
  assert.equal(paraphrased.wording, "different");
  assert.equal(paraphrased.index.merged.hit, true);
  assert.equal(paraphrased.plain.merged.hit, true);

  assert.equal(report.totals.all.jobs, 3);
  assert.equal(report.totals.same.jobs, 2);
  assert.equal(report.totals.different.jobs, 1);
  assert.equal(
    report.totals.same.index.separateHits +
      report.totals.different.index.separateHits,
    report.totals.all.index.separateHits,
  );
});

test("compareDuplicateSiteCost flags cases where consolidation loses a right answer or costs more tokens", async () => {
  const listings = makeControlledListings();
  const jobs = [
    {
      id: "lost-after-merge",
      query: "extract pdf tables",
      rightOriginKeys: ["origin:invoice-csv-parser"],
      wording: "same",
    },
    {
      id: "costs-more-after-merge",
      query: "pdf invoice csv",
      rightOriginKeys: ["origin:pdf-table-extract"],
      wording: "different",
    },
  ];

  const report = await compareDuplicateSiteCost({
    listings,
    jobs,
    indexSearch: (entries) => {
      const isMerged = entries.length === 3;
      const invoiceId = entries.find((e) => e.name.includes("Invoice"))?.id;
      const pdfId = entries.find(
        (e) =>
          e.description &&
          e.description.includes("tabular line items from PDF"),
      )?.id;
      return async (query) => {
        if (query === "extract pdf tables") {
          return isMerged
            ? { ids: [pdfId], text: "short" }
            : { ids: [invoiceId], text: "short" };
        }
        return isMerged
          ? {
              ids: [pdfId],
              text: "much longer merged response text with extra source metadata details",
            }
          : { ids: [pdfId], text: "short" };
      };
    },
    plainSearch: (entries) => {
      const pdfId = entries.find(
        (e) =>
          e.description &&
          e.description.includes("tabular line items from PDF"),
      )?.id;
      return async () => ({ ids: [pdfId], text: "same" });
    },
  });

  const lostJob = report.jobs.find((job) => job.id === "lost-after-merge");
  assert.equal(lostJob.index.hitChange, "lost");
  assert.equal(lostJob.index.consolidationLostRightAnswer, true);
  assert.equal(lostJob.index.consolidationCostMore, false);

  const costJob = report.jobs.find(
    (job) => job.id === "costs-more-after-merge",
  );
  assert.equal(costJob.index.hitChange, "unchanged");
  assert.equal(costJob.index.consolidationLostRightAnswer, false);
  assert.equal(costJob.index.consolidationCostMore, true);
  assert.ok(costJob.index.tokenDelta > 0);

  assert.equal(report.consolidationRegressions.length, 2);
  assert.deepEqual(
    report.consolidationRegressions.map((item) => item.jobId),
    ["lost-after-merge", "costs-more-after-merge"],
  );

  const md = duplicateCostMarkdown(report);
  assert.match(md, /HOLD pending #186, #83/);
  assert.match(md, /lost-after-merge/);
  assert.match(md, /costs-more-after-merge/);
  assert.match(md, /lost right answer/);
  assert.match(md, /more tokens/);
});

test("compareDuplicateSiteCost rejects invalid jobs without running searches", async () => {
  const listings = makeControlledListings();
  let calls = 0;
  const countingSearch = () => async () => {
    calls += 1;
    return { ids: [], text: "" };
  };

  await assert.rejects(
    () =>
      compareDuplicateSiteCost({
        listings,
        jobs: [],
        indexSearch: countingSearch,
        plainSearch: countingSearch,
      }),
    /empty/,
  );
  await assert.rejects(
    () =>
      compareDuplicateSiteCost({
        listings,
        jobs: [
          {
            id: "dup",
            query: "pdf",
            rightOriginKeys: ["origin:pdf-table-extract"],
            wording: "same",
          },
          {
            id: "dup",
            query: "pdf",
            rightOriginKeys: ["origin:pdf-table-extract"],
            wording: "same",
          },
        ],
        indexSearch: countingSearch,
        plainSearch: countingSearch,
      }),
    /repeated/,
  );
  await assert.rejects(
    () =>
      compareDuplicateSiteCost({
        listings,
        jobs: [
          {
            id: "bad-wording",
            query: "pdf",
            rightOriginKeys: ["origin:pdf-table-extract"],
            wording: "other",
          },
        ],
        indexSearch: countingSearch,
        plainSearch: countingSearch,
      }),
    /wording/,
  );
  assert.equal(calls, 0);
});

test("default synthetic fixture and report are deterministic across listing permutations and cover required cases", async () => {
  const fixture = defaultDuplicateCostFixture();
  assert.ok(fixture.listings.length >= 6);
  assert.ok(fixture.jobs.some((job) => job.wording === "different"));

  const reportA = await buildDefaultDuplicateCostReport();
  const reportB = await compareDuplicateSiteCost({
    listings: [...fixture.listings].reverse(),
    jobs: fixture.jobs,
  });

  assert.deepEqual(reportA, reportB);
  assert.match(
    reportA.scopeNote,
    /up to 20 distinct sources, tags and categories/,
  );

  const md = duplicateCostMarkdown(reportA);
  assert.match(md, /# Duplicate site listing comparison/);
  assert.match(md, /HOLD pending #186, #83/);
  assert.match(md, /Where consolidation loses a right answer or costs more/);
});
