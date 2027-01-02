import assert from "node:assert/strict";
import test from "node:test";
import { plainTextSearch } from "../experiments/index-comparison.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import {
  buildDuplicateCostCorpora,
  compareDuplicateSiteCost,
  duplicateCostMarkdown,
} from "../packages/core/src/search-comparison-duplicate-cost.ts";
import {
  compareSearchAnswerDiversity,
  searchAnswerDiversityMarkdown,
} from "../packages/core/src/search-comparison-answer-diversity.ts";

const TOP_FIVE = 5;

function independentTokens(text) {
  return Math.ceil(Array.from(text).length / 4);
}

function independentMeasure(answer, originsByEntryId, rightOriginKeys) {
  const topIds = answer.ids.slice(0, TOP_FIVE);
  const acceptable = new Set(rightOriginKeys);
  const seenOrigins = new Set();
  const seenCorrectOrigins = new Set();
  let earliestCorrectRank = null;
  let duplicateSlotsTopFive = 0;

  for (let index = 0; index < topIds.length; index += 1) {
    const origins = originsByEntryId.get(topIds[index]);
    if (!origins || origins.length === 0) continue;
    const before = seenOrigins.size;
    for (const origin of origins) {
      seenOrigins.add(origin);
      if (acceptable.has(origin)) {
        seenCorrectOrigins.add(origin);
        if (earliestCorrectRank === null) {
          earliestCorrectRank = index + 1;
        }
      }
    }
    if (seenOrigins.size === before) {
      duplicateSlotsTopFive += 1;
    }
  }

  return {
    hit: earliestCorrectRank !== null,
    earliestCorrectRank,
    resultCount: topIds.length,
    distinctOriginsTopFive: seenOrigins.size,
    distinctCorrectOriginsTopFive: seenCorrectOrigins.size,
    duplicateSlotsTopFive,
    topFiveOriginKeys: [...seenOrigins].sort(),
    topFiveCorrectOriginKeys: [...seenCorrectOrigins].sort(),
    returnedIds: [...topIds],
    tokens: independentTokens(answer.text),
  };
}

function indexSearchWithCapture(captured) {
  return (entries) => {
    const isMerged = entries.every((entry) => !entry.id.includes("#"));
    const side = isMerged ? "merged" : "separate";
    return async (query) => {
      const result = searchIndex(entries, { text: query, limit: TOP_FIVE });
      const answer = {
        ids: result.hits.map((hit) => hit.id),
        text: result.hits.map((hit) => hit.line).join("\n"),
      };
      captured.set(`${side}:index:${query}`, answer);
      return answer;
    };
  };
}

function plainSearchWithCapture(captured) {
  return (entries) => {
    const isMerged = entries.every((entry) => !entry.id.includes("#"));
    const side = isMerged ? "merged" : "separate";
    const run = plainTextSearch(entries);
    return async (query) => {
      const answer = await run(query);
      captured.set(`${side}:plain:${query}`, answer);
      return answer;
    };
  };
}

function makeFixedAliasListings() {
  return [
    // Acceptable folder #1: four site aliases sharing one original folder.
    // All four match all four query terms (gamma, alpha, delta, omega).
    {
      source: "site-a",
      name: "Ledger Sheet Mapper",
      listingUrl: "https://site-a.example.test/skills/ledger-sheet-mapper",
      repo: "github.com/example-org/ledger-tools",
      path: "skills/ledger-sheet-mapper",
      originKey: "folder:ledger-sheet-mapper",
      description:
        "Reconcile quarterly spreadsheet columns into normalized archive tables.",
      tags: ["spreadsheet", "tables", "archive"],
      categories: ["documents-and-files"],
    },
    {
      source: "site-b",
      name: "Ledger Sheet Mapper",
      listingUrl: "https://site-b.example.test/skills/ledger-sheet-mapper",
      repo: "github.com/Example-Org/ledger-tools",
      path: "skills/ledger-sheet-mapper",
      originKey: "folder:ledger-sheet-mapper",
      description:
        "Reconcile quarterly spreadsheet columns into normalized archive tables.",
      tags: ["spreadsheet", "tables", "archive"],
      categories: ["documents-and-files"],
    },
    {
      source: "site-c",
      name: "Ledger Sheet Mapper",
      listingUrl: "https://site-c.example.test/skills/ledger-sheet-mapper",
      repo: "github.com/example-org/ledger-tools",
      path: "skills/ledger-sheet-mapper",
      originKey: "folder:ledger-sheet-mapper",
      description:
        "Reconcile quarterly spreadsheet columns into normalized archive tables.",
      tags: ["spreadsheet", "tables", "archive"],
      categories: ["documents-and-files"],
    },
    {
      source: "site-d",
      name: "Ledger Sheet Mapper",
      listingUrl: "https://site-d.example.test/skills/ledger-sheet-mapper",
      repo: "github.com/example-org/ledger-tools",
      path: "skills/ledger-sheet-mapper",
      originKey: "folder:ledger-sheet-mapper",
      description:
        "Reconcile quarterly spreadsheet columns into normalized archive tables.",
      tags: ["spreadsheet", "tables", "archive"],
      categories: ["documents-and-files"],
    },
    // Three distractors matching three of the four query terms so they sit
    // between the four aliases of folder #1 and acceptable folder #2.
    {
      source: "site-a",
      name: "Budget Grid Cleaner",
      listingUrl: "https://site-a.example.test/skills/budget-grid-cleaner",
      repo: "github.com/other-org/budget-tools",
      path: "skills/budget-grid-cleaner",
      originKey: "folder:distractor-budget",
      description: "Clean quarterly spreadsheet columns for review decks.",
      tags: ["budget"],
      categories: ["documents-and-files"],
    },
    {
      source: "site-a",
      name: "Forecast Matrix Helper",
      listingUrl: "https://site-a.example.test/skills/forecast-matrix-helper",
      repo: "github.com/other-org/forecast-tools",
      path: "skills/forecast-matrix-helper",
      originKey: "folder:distractor-forecast",
      description: "Check quarterly spreadsheet columns before publishing.",
      tags: ["forecast"],
      categories: ["documents-and-files"],
    },
    {
      source: "site-a",
      name: "Variance Audit Script",
      listingUrl: "https://site-a.example.test/skills/variance-audit-script",
      repo: "github.com/other-org/variance-tools",
      path: "skills/variance-audit-script",
      originKey: "folder:distractor-variance",
      description: "Flag quarterly spreadsheet columns that drift over time.",
      tags: ["audit"],
      categories: ["documents-and-files"],
    },
    // Acceptable folder #2: distinct legitimate answer matching two query terms,
    // listed on two sites sharing an alternate name.
    {
      source: "site-a",
      name: "Archive Row Exporter",
      listingUrl: "https://site-a.example.test/skills/archive-row-exporter",
      repo: "github.com/example-org/archive-tools",
      path: "skills/archive-row-exporter",
      originKey: "folder:archive-row-exporter",
      description: "Produce normalized tables from billing statements.",
      tags: ["export", "billing"],
      categories: ["documents-and-files"],
    },
    {
      source: "site-b",
      name: "Archive Row Exporter",
      listingUrl: "https://site-b.example.test/skills/archive-row-exporter",
      repo: "github.com/example-org/archive-tools",
      path: "skills/archive-row-exporter",
      originKey: "folder:archive-row-exporter",
      description: "Produce normalized tables from billing statements.",
      tags: ["export", "billing"],
      categories: ["documents-and-files"],
    },
    // Counterexample group: an accepted alias carries the distinguishing words
    // in site-b, while site-a shares the same merged repo/path without them.
    {
      source: "site-a",
      name: "Notebook Digest Helper",
      listingUrl: "https://site-a.example.test/skills/notebook-digest-helper",
      repo: "github.com/example-org/notebook-tools",
      path: "skills/notebook-digest-helper",
      originKey: "folder:notebook-digest-alias",
      description: "Summarize local notes into plain outlines.",
      tags: ["notes"],
      categories: ["writing-and-content"],
    },
    {
      source: "site-b",
      name: "Notebook Digest Helper",
      listingUrl: "https://site-b.example.test/skills/notebook-digest-helper",
      repo: "github.com/example-org/notebook-tools",
      path: "skills/notebook-digest-helper",
      originKey: "folder:notebook-digest-alias",
      description: "Extract pelican barometer telemetry from field logs.",
      tags: ["telemetry"],
      categories: ["writing-and-content"],
    },
    // Five unrelated distractors matching the counterexample query terms so the
    // merged entry drops below fifth place even when returned in a ranked list.
    ...[1, 2, 3, 4, 5].map((n) => ({
      source: "site-a",
      name: `Field Log Reader ${n}`,
      listingUrl: `https://site-a.example.test/skills/field-log-reader-${n}`,
      repo: `github.com/other-org/field-log-${n}`,
      path: `skills/field-log-reader-${n}`,
      originKey: `folder:distractor-field-${n}`,
      description: "Parse pelican barometer telemetry notes for archiving.",
      tags: ["logs"],
      categories: ["writing-and-content"],
    })),
  ];
}

test("buildDuplicateCostCorpora preserves a fixed mapping from site listing IDs to original folders without leaking originKey", () => {
  const listings = makeFixedAliasListings();
  const forward = buildDuplicateCostCorpora(listings);
  const reversed = buildDuplicateCostCorpora([...listings].reverse());

  assert.deepEqual(forward, reversed);
  assert.equal(forward.separate.entries.length, listings.length);
  assert.equal(forward.merged.entries.length, 11);
  assert.equal(forward.separate.originCount, 11);
  assert.equal(forward.merged.originCount, 11);
  assert.equal(forward.merged.multiListingGroups, 3);
  assert.equal(forward.merged.multiOriginGroups, 0);

  for (const entry of forward.separate.entries) {
    const origins = forward.separate.originsByEntryId.get(entry.id);
    assert.equal(origins?.length, 1);
    assert.equal("originKey" in entry, false);
  }
  for (const entry of forward.merged.entries) {
    const origins = forward.merged.originsByEntryId.get(entry.id);
    assert.ok(origins && origins.length >= 1);
    assert.equal("originKey" in entry, false);
  }

  const ledgerMergedIds = forward.merged.entries
    .filter((entry) =>
      forward.merged.originsByEntryId
        .get(entry.id)
        ?.includes("folder:ledger-sheet-mapper"),
    )
    .map((entry) => entry.id);
  const ledgerSeparateIds = forward.separate.entries
    .filter((entry) =>
      forward.separate.originsByEntryId
        .get(entry.id)
        ?.includes("folder:ledger-sheet-mapper"),
    )
    .map((entry) => entry.id);
  assert.equal(ledgerMergedIds.length, 1);
  assert.equal(ledgerSeparateIds.length, 4);
  for (const id of ledgerSeparateIds) {
    assert.ok(id.startsWith(`${ledgerMergedIds[0]}#`));
  }
});

test("paraphrase promotes a second distinct correct folder into fifth place while repeated aliases count once", async () => {
  const listings = makeFixedAliasListings();
  const corpora = buildDuplicateCostCorpora(listings);
  const captured = new Map();
  const query = "quarterly spreadsheet columns normalized tables";
  const rightOriginKeys = [
    "folder:ledger-sheet-mapper",
    "folder:archive-row-exporter",
  ];

  const report = await compareDuplicateSiteCost({
    listings,
    jobs: [
      {
        id: "paraphrased-ledger-promotion",
        query,
        rightOriginKeys,
        wording: "different",
        note: "Merging four aliases of the first folder promotes a second distinct folder into rank 5.",
      },
    ],
    indexSearch: indexSearchWithCapture(captured),
    plainSearch: plainSearchWithCapture(captured),
  });

  const job = report.jobs[0];
  assert.equal(job.wording, "different");

  for (const methodName of ["index", "plain"]) {
    const method = job[methodName];
    const sepAnswer = captured.get(`separate:${methodName}:${query}`);
    const merAnswer = captured.get(`merged:${methodName}:${query}`);
    const sepCheck = independentMeasure(
      sepAnswer,
      corpora.separate.originsByEntryId,
      rightOriginKeys,
    );
    const merCheck = independentMeasure(
      merAnswer,
      corpora.merged.originsByEntryId,
      rightOriginKeys,
    );

    assert.equal(method.separate.hit, sepCheck.hit);
    assert.equal(
      method.separate.earliestCorrectRank,
      sepCheck.earliestCorrectRank,
    );
    assert.equal(
      method.separate.distinctOriginsTopFive,
      sepCheck.distinctOriginsTopFive,
    );
    assert.equal(
      method.separate.duplicateSlotsTopFive,
      sepCheck.duplicateSlotsTopFive,
    );
    assert.deepEqual(
      method.separate.topFiveOriginKeys,
      sepCheck.topFiveOriginKeys,
    );
    assert.equal(method.separate.tokens, sepCheck.tokens);

    assert.equal(method.merged.hit, merCheck.hit);
    assert.equal(
      method.merged.earliestCorrectRank,
      merCheck.earliestCorrectRank,
    );
    assert.equal(
      method.merged.distinctOriginsTopFive,
      merCheck.distinctOriginsTopFive,
    );
    assert.equal(
      method.merged.duplicateSlotsTopFive,
      merCheck.duplicateSlotsTopFive,
    );
    assert.deepEqual(
      method.merged.topFiveOriginKeys,
      merCheck.topFiveOriginKeys,
    );
    assert.equal(method.merged.tokens, merCheck.tokens);

    // Separate corpus fills slots 1..4 with repeated aliases of the first folder.
    assert.equal(sepCheck.duplicateSlotsTopFive, 3);
    assert.equal(sepCheck.distinctCorrectOriginsTopFive, 1);
    assert.deepEqual(sepCheck.topFiveCorrectOriginKeys, [
      "folder:ledger-sheet-mapper",
    ]);

    // Merged corpus removes the 3 duplicate slots and promotes the second
    // legitimate folder into exact fifth place.
    assert.equal(merCheck.duplicateSlotsTopFive, 0);
    assert.equal(merCheck.distinctCorrectOriginsTopFive, 2);
    assert.deepEqual(merCheck.topFiveCorrectOriginKeys, [
      "folder:archive-row-exporter",
      "folder:ledger-sheet-mapper",
    ]);
    const fifthOrigin = corpora.merged.originsByEntryId.get(
      merCheck.returnedIds[4],
    );
    assert.deepEqual(fifthOrigin, ["folder:archive-row-exporter"]);
    assert.ok(
      method.merged.distinctOriginsTopFive >
        method.separate.distinctOriginsTopFive,
    );
  }
});

test("counterexample where an accepted alias drops below fifth is preserved as a losing example", async () => {
  const listings = makeFixedAliasListings();
  const corpora = buildDuplicateCostCorpora(listings);
  const query = "pelican barometer telemetry";
  const rightOriginKeys = ["folder:notebook-digest-alias"];

  const aliasSeparateId = corpora.separate.entries.find(
    (entry) =>
      entry.description &&
      entry.description.includes("pelican barometer telemetry") &&
      corpora.separate.originsByEntryId
        .get(entry.id)
        ?.includes("folder:notebook-digest-alias"),
  )?.id;
  const aliasMergedId = corpora.merged.entries.find((entry) =>
    corpora.merged.originsByEntryId
      .get(entry.id)
      ?.includes("folder:notebook-digest-alias"),
  )?.id;
  const distractorsSeparate = corpora.separate.entries
    .filter((entry) =>
      corpora.separate.originsByEntryId
        .get(entry.id)?.[0]
        ?.startsWith("folder:distractor-field-"),
    )
    .map((entry) => entry.id);
  const distractorsMerged = corpora.merged.entries
    .filter((entry) =>
      corpora.merged.originsByEntryId
        .get(entry.id)?.[0]
        ?.startsWith("folder:distractor-field-"),
    )
    .map((entry) => entry.id);

  assert.ok(aliasSeparateId);
  assert.ok(aliasMergedId);
  assert.equal(distractorsSeparate.length, 5);
  assert.equal(distractorsMerged.length, 5);

  const separateAnswer = {
    ids: [...distractorsSeparate.slice(0, 4), aliasSeparateId],
    text: [...distractorsSeparate.slice(0, 4), aliasSeparateId]
      .map((id) => `${id}: synthetic row`)
      .join("\n"),
  };
  // In the merged corpus the accepted alias sits at rank 6 (outside top five).
  const mergedAnswer = {
    ids: [...distractorsMerged, aliasMergedId],
    text: [...distractorsMerged, aliasMergedId]
      .map((id) => `${id}: synthetic row`)
      .join("\n"),
  };

  const report = await compareDuplicateSiteCost({
    listings,
    jobs: [
      {
        id: "accepted-alias-drops-below-fifth",
        query,
        rightOriginKeys,
        wording: "different",
        note: "Counterexample: accepted alias moves from rank 5 to rank 6 after consolidation.",
      },
    ],
    indexSearch: (entries) => {
      const isMerged = entries.every((entry) => !entry.id.includes("#"));
      return async () => (isMerged ? mergedAnswer : separateAnswer);
    },
    plainSearch: (entries) => {
      const isMerged = entries.every((entry) => !entry.id.includes("#"));
      return async () => (isMerged ? mergedAnswer : separateAnswer);
    },
  });

  const job = report.jobs[0];
  const sepCheck = independentMeasure(
    separateAnswer,
    corpora.separate.originsByEntryId,
    rightOriginKeys,
  );
  const merCheck = independentMeasure(
    mergedAnswer,
    corpora.merged.originsByEntryId,
    rightOriginKeys,
  );

  assert.equal(sepCheck.hit, true);
  assert.equal(sepCheck.earliestCorrectRank, 5);
  assert.equal(merCheck.hit, false);
  assert.equal(merCheck.earliestCorrectRank, null);
  assert.equal(merCheck.distinctCorrectOriginsTopFive, 0);

  assert.equal(job.index.separate.hit, sepCheck.hit);
  assert.equal(job.index.merged.hit, merCheck.hit);
  assert.equal(job.index.hitChange, "lost");
  assert.equal(job.index.consolidationLostRightAnswer, true);
  assert.equal(job.index.separate.tokens, sepCheck.tokens);
  assert.equal(job.index.merged.tokens, merCheck.tokens);

  assert.ok(
    report.consolidationRegressions.some(
      (item) =>
        item.jobId === "accepted-alias-drops-below-fifth" &&
        item.method === "index" &&
        item.reason.includes("lost right answer"),
    ),
  );

  const md = duplicateCostMarkdown(report);
  assert.match(md, /HOLD pending #186, #83/);
  assert.match(md, /accepted-alias-drops-below-fifth/);
  assert.match(md, /lost right answer/);
});

test("natural merge loses the distinguishing alias description in searchIndex and plainTextSearch", async () => {
  const listings = makeFixedAliasListings();
  const report = await compareDuplicateSiteCost({
    listings,
    jobs: [
      {
        id: "natural-alias-description-loss",
        query: "pelican barometer telemetry",
        rightOriginKeys: ["folder:notebook-digest-alias"],
        wording: "different",
      },
    ],
  });

  const job = report.jobs[0];
  // Separate corpus contains the site-b alias with the matching description;
  // merged corpus keeps site-a's first-defined description without those terms.
  assert.equal(job.index.separate.hit, true);
  assert.equal(job.index.merged.hit, false);
  assert.equal(job.index.hitChange, "lost");
  assert.equal(job.plain.separate.hit, true);
  assert.equal(job.plain.merged.hit, false);
  assert.equal(job.plain.hitChange, "lost");

  assert.equal(report.consolidationRegressions.length, 2);
  const md = duplicateCostMarkdown(report);
  assert.match(md, /natural-alias-description-loss/);
  assert.match(md, /lost right answer/);
});

test("compareSearchAnswerDiversity separates repeated aliases from multiple legitimate original folders", async () => {
  const listings = makeFixedAliasListings();
  const corpora = buildDuplicateCostCorpora(listings);
  const ledgerQuery = "quarterly spreadsheet columns normalized tables";
  const rightOrigins = [
    "folder:ledger-sheet-mapper",
    "folder:archive-row-exporter",
  ];

  const separateSearch = searchIndex(corpora.separate.entries, {
    text: ledgerQuery,
    limit: TOP_FIVE,
  });
  const mergedSearch = searchIndex(corpora.merged.entries, {
    text: ledgerQuery,
    limit: TOP_FIVE,
  });

  const mapAnswerToOrigins = (result, originsByEntryId) => ({
    ids: result.hits.map((hit) => originsByEntryId.get(hit.id)?.[0] ?? hit.id),
    text: result.hits.map((hit) => hit.line).join("\n"),
  });

  const separateMapped = mapAnswerToOrigins(
    separateSearch,
    corpora.separate.originsByEntryId,
  );
  const mergedMapped = mapAnswerToOrigins(
    mergedSearch,
    corpora.merged.originsByEntryId,
  );

  // Also include a raw-ID view showing that without origin mapping the four
  // separate aliases would look like four separate matched IDs.
  const separateRawIds = separateSearch.hits
    .filter((hit) =>
      rightOrigins.includes(corpora.separate.originsByEntryId.get(hit.id)?.[0]),
    )
    .map((hit) => hit.id);
  assert.equal(separateRawIds.length, 4);

  const report = await compareSearchAnswerDiversity(
    [
      {
        id: "mapped-origins-promotion",
        query: ledgerQuery,
        rightIds: rightOrigins,
        wording: "different",
        synthetic: true,
        note: "Mapped to original folders: four repeated aliases count as one answer.",
      },
      {
        id: "losing-alias-drop-rank-six",
        query: "losing alias drop",
        rightIds: ["folder:notebook-digest-alias"],
        wording: "different",
        synthetic: true,
        note: "Counterexample kept visible when accepted alias drops to rank six.",
      },
    ],
    async (query) =>
      query === ledgerQuery
        ? separateMapped
        : {
            ids: ["d1", "d2", "d3", "d4", "d5", "folder:notebook-digest-alias"],
            text: "d1\nd2\nd3\nd4\nd5\nfolder:notebook-digest-alias",
          },
    async (query) =>
      query === ledgerQuery
        ? mergedMapped
        : {
            ids: ["d1", "d2", "d3", "d4", "folder:notebook-digest-alias"],
            text: "d1\nd2\nd3\nd4\nfolder:notebook-digest-alias",
          },
  );

  const promotion = report.jobs[0];
  assert.deepEqual(promotion.index.matchedAlternatives, [
    "folder:ledger-sheet-mapper",
  ]);
  assert.deepEqual(promotion.index.missedAlternatives, [
    "folder:archive-row-exporter",
  ]);
  assert.equal(promotion.index.tokens, independentTokens(separateMapped.text));

  assert.deepEqual(promotion.plain.matchedAlternatives, [
    "folder:ledger-sheet-mapper",
    "folder:archive-row-exporter",
  ]);
  assert.deepEqual(promotion.plain.missedAlternatives, []);
  assert.equal(promotion.plain.tokens, independentTokens(mergedMapped.text));
  assert.equal(promotion.bothHitOnlyOneHasExtraChoice, true);

  const losing = report.jobs[1];
  assert.equal(losing.index.hit, false);
  assert.equal(losing.plain.hit, true);
  assert.equal(losing.worse, true);
  assert.deepEqual(losing.index.missedAlternatives, [
    "folder:notebook-digest-alias",
  ]);

  assert.equal(report.syntheticTotals.jobs, 2);
  assert.equal(report.syntheticTotals.indexHits, 1);
  assert.equal(report.syntheticTotals.plainHits, 2);
  assert.equal(report.syntheticBothHitOnlyOneHasExtraChoice, 1);

  const md = searchAnswerDiversityMarkdown(report);
  assert.match(md, /Held pending #186 and #83/);
  assert.match(md, /mapped-origins-promotion/);
  assert.match(md, /losing-alias-drop-rank-six/);
});
