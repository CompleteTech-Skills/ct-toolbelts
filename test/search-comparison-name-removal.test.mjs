import assert from "node:assert/strict";
import test from "node:test";
import { plainTextSearch } from "../experiments/index-comparison.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  compareNameRemoval,
  nameRemovalMarkdown,
  replaceDisplayNamesWithNeutralLabels,
  selectNameRemovalJobs,
} from "../packages/core/src/search-comparison-name-removal.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES,
} from "./fixtures/search-choice-samples.mjs";

const MAX_RESULTS = 5;

function buildIndexSearch(entries) {
  const store = { all: () => entries.map((entry) => structuredClone(entry)) };
  return async (query) => {
    const session = startLocalQuery(store, { text: query, limit: MAX_RESULTS });
    assert.ok(session.result.hits.length <= MAX_RESULTS);
    return {
      ids: session.result.hits.map((hit) => hit.id),
      text: session.result.hits.map((hit) => hit.line).join("\n"),
    };
  };
}

function buildPlainSearch(entries) {
  const search = plainTextSearch(
    entries.map((entry) => structuredClone(entry)),
  );
  return async (query) => {
    const answer = await search(query);
    assert.ok(answer.ids.length <= MAX_RESULTS);
    return answer;
  };
}

function withoutName(entry) {
  const copy = structuredClone(entry);
  delete copy.name;
  return copy;
}

test("replaceDisplayNamesWithNeutralLabels assigns unique neutral labels and keeps all other fields unchanged", () => {
  const sourceSnapshot = structuredClone(SYNTHETIC_INDEX_ENTRIES);
  const { entries: neutralized, labels } = replaceDisplayNamesWithNeutralLabels(
    SYNTHETIC_INDEX_ENTRIES,
  );

  assert.deepEqual(SYNTHETIC_INDEX_ENTRIES, sourceSnapshot);
  assert.equal(neutralized.length, SYNTHETIC_INDEX_ENTRIES.length);
  assert.equal(labels.length, SYNTHETIC_INDEX_ENTRIES.length);

  const uniqueNeutralNames = new Set(neutralized.map((entry) => entry.name));
  assert.equal(uniqueNeutralNames.size, neutralized.length);

  const sourceById = new Map(sourceSnapshot.map((entry) => [entry.id, entry]));
  for (const entry of neutralized) {
    const original = sourceById.get(entry.id);
    assert.ok(original, `missing original entry for ${entry.id}`);
    assert.match(entry.name, /^neutral-\d{3,}$/);
    assert.notEqual(entry.name, original.name);
    assert.deepEqual(withoutName(entry), withoutName(original));
  }

  const reversed = [...SYNTHETIC_INDEX_ENTRIES].reverse();
  const neutralizedReversed = replaceDisplayNamesWithNeutralLabels(reversed);
  assert.deepEqual(neutralizedReversed, { entries: neutralized, labels });
});

test("selectNameRemovalJobs separates literal and paraphrase wording and excludes no-search cases", () => {
  const sampleSnapshot = structuredClone(SEARCH_CHOICE_SAMPLES);
  const { jobs, excludedNoSearchIds } = selectNameRemovalJobs(
    SEARCH_CHOICE_SAMPLES,
  );

  assert.deepEqual(SEARCH_CHOICE_SAMPLES, sampleSnapshot);
  assert.equal(excludedNoSearchIds.length, 6);
  assert.equal(jobs.length, 21);

  const literal = jobs.filter((job) => job.wording === "literal");
  const paraphrase = jobs.filter((job) => job.wording === "paraphrase");
  assert.equal(literal.length, 14);
  assert.equal(paraphrase.length, 7);

  for (const id of excludedNoSearchIds) {
    assert.ok(jobs.every((job) => job.id !== id));
  }
});

test("compareNameRemoval reports hits lost/gained, tokens, worse jobs, and keeps fixtures unchanged", async () => {
  const entrySnapshot = structuredClone(SYNTHETIC_INDEX_ENTRIES);
  const sampleSnapshot = structuredClone(SEARCH_CHOICE_SAMPLES);
  const { jobs, excludedNoSearchIds } = selectNameRemovalJobs(
    SEARCH_CHOICE_SAMPLES,
  );

  const report = await compareNameRemoval({
    entries: SYNTHETIC_INDEX_ENTRIES,
    jobs,
    excludedNoSearchIds,
    buildIndex: buildIndexSearch,
    buildPlain: buildPlainSearch,
  });

  assert.deepEqual(SYNTHETIC_INDEX_ENTRIES, entrySnapshot);
  assert.deepEqual(SEARCH_CHOICE_SAMPLES, sampleSnapshot);

  assert.equal(report.synthetic, true);
  assert.match(report.scopeNote, /synthetic/i);
  assert.equal(report.corpusSize, SYNTHETIC_INDEX_ENTRIES.length);
  assert.deepEqual(report.excludedNoSearchIds, excludedNoSearchIds);

  assert.equal(report.groups.all.jobs, 21);
  assert.equal(report.groups.literal.jobs, 14);
  assert.equal(report.groups.paraphrase.jobs, 7);

  assert.equal(
    report.groups.all.original.indexHits,
    report.groups.literal.original.indexHits +
      report.groups.paraphrase.original.indexHits,
  );
  assert.equal(
    report.groups.all.neutral.indexHits,
    report.groups.literal.neutral.indexHits +
      report.groups.paraphrase.neutral.indexHits,
  );
  assert.equal(
    report.groups.all.original.plainTokens,
    report.groups.literal.original.plainTokens +
      report.groups.paraphrase.original.plainTokens,
  );
  assert.equal(
    report.groups.all.neutral.plainTokens,
    report.groups.literal.neutral.plainTokens +
      report.groups.paraphrase.neutral.plainTokens,
  );

  assert.equal(
    report.groups.all.indexHitsLost,
    report.jobs.filter((job) => job.indexChange === "lost").length,
  );
  assert.equal(
    report.groups.all.indexHitsGained,
    report.jobs.filter((job) => job.indexChange === "gained").length,
  );
  assert.equal(
    report.groups.all.plainHitsLost,
    report.jobs.filter((job) => job.plainChange === "lost").length,
  );
  assert.equal(
    report.groups.all.plainHitsGained,
    report.jobs.filter((job) => job.plainChange === "gained").length,
  );
  assert.equal(
    report.groups.all.indexTokenDelta,
    report.groups.all.neutral.indexTokens -
      report.groups.all.original.indexTokens,
  );
  assert.equal(
    report.groups.all.plainTokenDelta,
    report.groups.all.neutral.plainTokens -
      report.groups.all.original.plainTokens,
  );

  const md = nameRemovalMarkdown(report);
  assert.match(md, /synthetic/i);
  assert.match(md, /\| literal \| 14 \|/);
  assert.match(md, /\| paraphrase \| 7 \|/);
  assert.match(md, /\| all \| 21 \|/);
  assert.match(md, /## Jobs where the index fares worse \(neutral names\)/);
  for (const id of excludedNoSearchIds) {
    assert.ok(!md.includes(`| ${id} |`), `excluded ${id} appeared in report`);
  }
});

test("compareNameRemoval output is reproducible regardless of input order", async () => {
  const { jobs, excludedNoSearchIds } = selectNameRemovalJobs(
    SEARCH_CHOICE_SAMPLES,
  );

  const first = await compareNameRemoval({
    entries: SYNTHETIC_INDEX_ENTRIES,
    jobs,
    excludedNoSearchIds,
    buildIndex: buildIndexSearch,
    buildPlain: buildPlainSearch,
  });

  const second = await compareNameRemoval({
    entries: [...SYNTHETIC_INDEX_ENTRIES].reverse(),
    jobs: [...jobs].reverse(),
    excludedNoSearchIds: [...excludedNoSearchIds].reverse(),
    buildIndex: buildIndexSearch,
    buildPlain: buildPlainSearch,
  });

  assert.deepEqual(second, first);
  assert.equal(nameRemovalMarkdown(second), nameRemovalMarkdown(first));
});

test("compareNameRemoval handles empty job groups and empty job list cleanly", async () => {
  const { jobs } = selectNameRemovalJobs(SEARCH_CHOICE_SAMPLES);
  const literalOnly = jobs.filter((job) => job.wording === "literal");
  const paraphraseOnly = jobs.filter((job) => job.wording === "paraphrase");

  const emptyAll = await compareNameRemoval({
    entries: SYNTHETIC_INDEX_ENTRIES,
    jobs: [],
    buildIndex: buildIndexSearch,
    buildPlain: buildPlainSearch,
  });
  assert.equal(emptyAll.groups.all.jobs, 0);
  assert.equal(emptyAll.groups.literal.jobs, 0);
  assert.equal(emptyAll.groups.paraphrase.jobs, 0);
  assert.equal(emptyAll.jobs.length, 0);
  const emptyMd = nameRemovalMarkdown(emptyAll);
  assert.match(emptyMd, /## Per-job results\n\nNone/);
  assert.match(
    emptyMd,
    /## Jobs where the index fares worse \(neutral names\)\n\nNone/,
  );

  const literalReport = await compareNameRemoval({
    entries: SYNTHETIC_INDEX_ENTRIES,
    jobs: literalOnly,
    buildIndex: buildIndexSearch,
    buildPlain: buildPlainSearch,
  });
  assert.equal(literalReport.groups.literal.jobs, literalOnly.length);
  assert.equal(literalReport.groups.paraphrase.jobs, 0);
  assert.deepEqual(literalReport.groups.paraphrase.indexLostJobIds, []);
  assert.deepEqual(literalReport.groups.paraphrase.plainLostJobIds, []);

  const paraphraseReport = await compareNameRemoval({
    entries: SYNTHETIC_INDEX_ENTRIES,
    jobs: paraphraseOnly,
    buildIndex: buildIndexSearch,
    buildPlain: buildPlainSearch,
  });
  assert.equal(paraphraseReport.groups.literal.jobs, 0);
  assert.equal(paraphraseReport.groups.paraphrase.jobs, paraphraseOnly.length);
  assert.deepEqual(paraphraseReport.groups.literal.indexLostJobIds, []);
  assert.deepEqual(paraphraseReport.groups.literal.plainLostJobIds, []);
});

test("compareNameRemoval reports synthetic hit loss and gain when display names matter", async () => {
  const entries = [
    {
      id: "skill:alpha",
      name: "Widget Wizard",
      description: "Processes records.",
      kind: { value: "skill", origin: "stated" },
      sources: { value: ["https://example.test/alpha"], origin: "stated" },
      private: false,
      mayBeSaved: true,
    },
    {
      id: "skill:beta",
      name: "Gadget Helper",
      description: "Handles widget records.",
      kind: { value: "skill", origin: "stated" },
      sources: { value: ["https://example.test/beta"], origin: "stated" },
      private: false,
      mayBeSaved: true,
    },
  ];
  const jobs = [
    {
      id: "job-lose",
      query: "wizard",
      rightIds: ["skill:alpha"],
      wording: "literal",
    },
    {
      id: "job-gain",
      query: "widget",
      rightIds: ["skill:beta"],
      wording: "paraphrase",
    },
  ];

  // With original names: "wizard" hits alpha; "widget" hits only alpha (beta not top-1).
  // With neutral names: "wizard" misses; "widget" hits beta (index returns beta).
  const mockIndex = (corpus) => async (query) => {
    const names = new Map(corpus.map((entry) => [entry.id, entry.name]));
    const isNeutral = names.get("skill:alpha") === "neutral-001";
    if (query === "wizard") {
      return isNeutral
        ? { ids: [], text: "" }
        : { ids: ["skill:alpha"], text: "Widget Wizard: Processes records." };
    }
    return isNeutral
      ? { ids: ["skill:beta"], text: "neutral-002: Handles widget records." }
      : { ids: [], text: "" };
  };
  const mockPlain = () => async (query) => {
    if (query === "wizard") {
      return {
        ids: ["skill:alpha"],
        text: "Widget Wizard: Processes records with extra detail.",
      };
    }
    return { ids: [], text: "" };
  };

  const report = await compareNameRemoval({
    entries,
    jobs,
    buildIndex: mockIndex,
    buildPlain: mockPlain,
  });

  assert.equal(report.groups.literal.indexHitsLost, 1);
  assert.deepEqual(report.groups.literal.indexLostJobIds, ["job-lose"]);
  assert.equal(report.groups.paraphrase.indexHitsGained, 1);
  assert.deepEqual(report.groups.paraphrase.indexGainedJobIds, ["job-gain"]);
  assert.deepEqual(report.groups.all.neutralIndexWorseJobIds, ["job-lose"]);
  assert.deepEqual(report.groups.all.newlyIndexWorseJobIds, ["job-lose"]);
});

test("compareNameRemoval and helpers reject invalid inputs", async () => {
  assert.throws(
    () =>
      replaceDisplayNamesWithNeutralLabels([
        SYNTHETIC_INDEX_ENTRIES[0],
        SYNTHETIC_INDEX_ENTRIES[0],
      ]),
    /repeated entry id/,
  );

  await assert.rejects(
    () =>
      compareNameRemoval({
        entries: SYNTHETIC_INDEX_ENTRIES,
        jobs: [
          {
            id: "bad-wording",
            query: "test",
            rightIds: ["skill:house-style-lint"],
            wording: "other",
          },
        ],
        buildIndex: buildIndexSearch,
        buildPlain: buildPlainSearch,
      }),
    /invalid wording/,
  );

  await assert.rejects(
    () =>
      compareNameRemoval({
        entries: SYNTHETIC_INDEX_ENTRIES,
        jobs: [
          {
            id: "blank-query",
            query: "   ",
            rightIds: ["skill:house-style-lint"],
            wording: "literal",
          },
        ],
        buildIndex: buildIndexSearch,
        buildPlain: buildPlainSearch,
      }),
    /blank query/,
  );
});
