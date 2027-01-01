import assert from "node:assert/strict";
import test from "node:test";
import { plainTextSearch } from "../experiments/index-comparison.ts";
import {
  compareDescriptionLoss,
  descriptionLossMarkdown,
  removeDescriptionsFromEntries,
} from "../packages/core/src/search-comparison-description-loss.ts";

const stated = (value) => ({ value, origin: "stated" });
const workedOut = (value) => ({ value, origin: "worked-out" });

function makeEntry(overrides) {
  return {
    id: "skill:default",
    name: "Default Helper",
    kind: stated("skill"),
    sources: stated(["https://example.test/default"]),
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

function makeCorpus() {
  return [
    makeEntry({
      id: "skill:alpha",
      name: "Report Builder",
      description:
        "Summarize quarterly spreadsheets and export clean PDF summaries. Use this skill when preparing board decks.",
      category: stated("documents-and-files"),
      tasks: workedOut([
        { verb: "summarize", object: "quarterly spreadsheets" },
      ]),
      useCases: workedOut(["preparing board decks"]),
      sourceTags: ["reports", "pdf"],
    }),
    makeEntry({
      id: "skill:alpha-alt",
      name: "Deck Formatter",
      description: "Format executive board decks from monthly markdown notes.",
      category: workedOut("writing-and-content"),
      tasks: workedOut([{ verb: "format", object: "executive board decks" }]),
      sourceTags: ["slides", "markdown"],
    }),
    makeEntry({
      id: "skill:no-desc",
      name: "Lint Checker",
      category: stated("testing-and-quality"),
      tasks: stated([{ verb: "check", object: "code style" }]),
      useCases: workedOut(["stale hint from removed description"]),
      sourceTags: ["lint", "style"],
    }),
    makeEntry({
      id: "skill:distractor-1",
      name: "Archive Tool",
      description: "Bundle old logs into compressed zip archives.",
      category: stated("documents-and-files"),
      tasks: workedOut([{ verb: "bundle", object: "old logs" }]),
      sourceTags: ["archive", "zip"],
    }),
    makeEntry({
      id: "skill:distractor-2",
      name: "Board Calendar",
      description: "Schedule board meetings and send calendar invites.",
      category: stated("communication"),
      sourceTags: ["calendar", "meetings"],
    }),
    makeEntry({
      id: "skill:recover-target",
      name: "Audit Helper",
      description: "Review invoice files for duplicate charges and tax notes.",
      category: workedOut("business-and-finance"),
      tasks: workedOut([{ verb: "review", object: "invoice files" }]),
      sourceTags: ["audit", "invoice"],
    }),
  ];
}

test("removeDescriptionsFromEntries strips target descriptions, rebuilds inference, preserves stated metadata, and leaves distractors untouched", () => {
  const corpus = makeCorpus();
  const snapshot = structuredClone(corpus);

  const result = removeDescriptionsFromEntries(corpus, [
    "skill:alpha",
    "skill:no-desc",
    "skill:missing",
  ]);

  assert.deepEqual(corpus, snapshot);
  assert.deepEqual(result.removedDescriptionIds, ["skill:alpha"]);
  assert.deepEqual(result.alreadyMissingDescriptionIds, ["skill:no-desc"]);
  assert.deepEqual(result.missingEntryIds, ["skill:missing"]);

  const byId = new Map(result.entries.map((entry) => [entry.id, entry]));

  const alpha = byId.get("skill:alpha");
  assert.equal("description" in alpha, false);
  // Independent stated category is preserved.
  assert.deepEqual(alpha.category, stated("documents-and-files"));
  assert.deepEqual(alpha.sourceTags, ["reports", "pdf"]);
  // Description-derived worked-out hints are cleared and rebuilt without description.
  assert.equal(alpha.useCases, undefined);
  assert.equal(alpha.tasks, undefined);

  const noDesc = byId.get("skill:no-desc");
  assert.equal("description" in noDesc, false);
  // Stated fields are preserved.
  assert.deepEqual(noDesc.category, stated("testing-and-quality"));
  assert.deepEqual(
    noDesc.tasks,
    stated([{ verb: "check", object: "code style" }]),
  );
  // Stale worked-out hint is removed when inference is rebuilt.
  assert.equal(noDesc.useCases, undefined);

  // Distractors are completely untouched, including their description and worked-out fields.
  const distractor1 = byId.get("skill:distractor-1");
  assert.deepEqual(distractor1, snapshot[3]);
  const distractor2 = byId.get("skill:distractor-2");
  assert.deepEqual(distractor2, snapshot[4]);
});

test("removeDescriptionsFromEntries rebuilds worked-out tasks from name when description is removed", () => {
  const entry = makeEntry({
    id: "skill:name-task",
    name: "Convert Invoices",
    description: "Parse PDF receipts into spreadsheet rows.",
    tasks: workedOut([{ verb: "extract", object: "pdf receipts" }]),
    useCases: workedOut(["receipt parsing"]),
  });

  const result = removeDescriptionsFromEntries([entry], ["skill:name-task"]);
  const reduced = result.entries[0];

  assert.equal("description" in reduced, false);
  assert.equal(reduced.useCases, undefined);
  assert.deepEqual(
    reduced.tasks,
    workedOut([{ verb: "convert", object: "Invoices" }]),
  );
  assert.equal(reduced.category?.origin, "worked-out");
});

test("compareDescriptionLoss measures hits, tokens, lost hits, and splits by wording with multiple acceptable IDs and unchanged distractors", async () => {
  const corpus = makeCorpus();
  const corpusSnapshot = structuredClone(corpus);
  const jobs = [
    {
      id: "job-multi-same",
      query: "quarterly spreadsheets monthly",
      rightIds: ["skill:alpha", "skill:alpha-alt"],
      wording: "same",
    },
    {
      id: "job-already-missing",
      query: "code style lint",
      rightIds: ["skill:no-desc"],
      wording: "same",
    },
    {
      id: "job-desc-only-diff",
      query: "preparing board decks",
      rightIds: ["skill:alpha"],
      wording: "different",
    },
  ];
  const jobsSnapshot = structuredClone(jobs);

  const report = await compareDescriptionLoss({
    entries: corpus,
    jobs,
  });

  assert.deepEqual(corpus, corpusSnapshot);
  assert.deepEqual(jobs, jobsSnapshot);
  assert.equal(report.synthetic, true);
  assert.match(report.scopeNote, /#186/);
  assert.match(report.scopeNote, /#83/);
  assert.equal(report.corpusSize, corpus.length);

  assert.equal(report.groups.all.jobs, 3);
  assert.equal(report.groups.same.jobs, 2);
  assert.equal(report.groups.different.jobs, 1);

  const byJobId = new Map(report.jobs.map((job) => [job.id, job]));

  const multi = byJobId.get("job-multi-same");
  assert.deepEqual(multi.removedDescriptionIds, [
    "skill:alpha",
    "skill:alpha-alt",
  ]);
  assert.deepEqual(multi.alreadyMissingDescriptionIds, []);
  assert.equal(multi.complete.index.hit, true);
  assert.equal(multi.withoutDescription.index.hit, false);
  assert.equal(multi.indexChange, "lost");

  const alreadyMissing = byJobId.get("job-already-missing");
  assert.deepEqual(alreadyMissing.removedDescriptionIds, []);
  assert.deepEqual(alreadyMissing.alreadyMissingDescriptionIds, [
    "skill:no-desc",
  ]);
  assert.equal(alreadyMissing.complete.index.hit, true);
  assert.equal(alreadyMissing.withoutDescription.index.hit, true);
  assert.equal(alreadyMissing.indexChange, "unchanged");

  const descOnly = byJobId.get("job-desc-only-diff");
  assert.deepEqual(descOnly.removedDescriptionIds, ["skill:alpha"]);
  assert.equal(descOnly.complete.index.hit, true);
  assert.equal(descOnly.withoutDescription.index.hit, false);
  assert.equal(descOnly.indexChange, "lost");

  assert.equal(
    report.groups.all.indexHitsLost,
    report.groups.same.indexHitsLost + report.groups.different.indexHitsLost,
  );
  assert.equal(
    report.groups.all.complete.indexTokens,
    report.groups.same.complete.indexTokens +
      report.groups.different.complete.indexTokens,
  );
  assert.equal(
    report.groups.all.withoutDescription.indexTokens,
    report.groups.same.withoutDescription.indexTokens +
      report.groups.different.withoutDescription.indexTokens,
  );
  assert.equal(report.groups.all.indexRetentionRate, 1 / 3);
  assert.deepEqual(report.groups.same.indexLostJobIds, ["job-multi-same"]);
  assert.deepEqual(report.groups.different.indexLostJobIds, [
    "job-desc-only-diff",
  ]);

  const md = descriptionLossMarkdown(report);
  assert.match(md, /# Search comparison under description loss \(synthetic\)/);
  assert.match(md, /\| same \| 2 \|/);
  assert.match(md, /\| different \| 1 \|/);
  assert.match(md, /\| all \| 3 \|/);
  assert.match(md, /job-multi-same/);
  assert.match(md, /job-desc-only-diff/);
});

test("compareDescriptionLoss detects recovered hits and index regressions with custom indexSearch while keeping distractors unchanged", async () => {
  const corpus = makeCorpus();
  const seenCorpora = [];

  // Custom index search that demonstrates:
  // 1) a regression when description is removed for job-regression (complete hits, reduced misses)
  // 2) a recovered hit when description is removed for job-recover (complete misses, reduced hits)
  // 3) distractors remain identical in both complete and reduced corpora
  const customIndexSearch = (entries) => {
    seenCorpora.push(entries);
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const alphaHasDesc = byId.get("skill:alpha")?.description !== undefined;
    const recoverHasDesc =
      byId.get("skill:recover-target")?.description !== undefined;
    return async (query) => {
      if (query === "regression query") {
        return alphaHasDesc
          ? { ids: ["skill:alpha"], text: "Report Builder" }
          : {
              ids: ["skill:distractor-1"],
              text: "Archive Tool: verbose distractor result line",
            };
      }
      if (query === "recover query") {
        return recoverHasDesc
          ? { ids: [], text: "" }
          : { ids: ["skill:recover-target"], text: "Audit Helper" };
      }
      return { ids: [], text: "" };
    };
  };

  const jobs = [
    {
      id: "job-regression",
      query: "regression query",
      rightIds: ["skill:alpha"],
      wording: "same",
    },
    {
      id: "job-recover",
      query: "recover query",
      rightIds: ["skill:recover-target"],
      wording: "different",
    },
  ];

  // Ensure plain search hits "regression query" on complete? Use plainTextSearch via default.
  const report = await compareDescriptionLoss({
    entries: corpus,
    jobs,
    indexSearch: customIndexSearch,
    plainSearch: (entries) => {
      const plain = plainTextSearch(entries);
      return async (query) => {
        if (query === "regression query") {
          return { ids: ["skill:alpha"], text: "Report Builder" };
        }
        return plain(query);
      };
    },
  });

  // Verify distractors were unchanged in every reduced corpus copy passed to indexSearch.
  const originalDistractor1 = corpus.find((e) => e.id === "skill:distractor-1");
  const originalDistractor2 = corpus.find((e) => e.id === "skill:distractor-2");
  assert.ok(seenCorpora.length >= 3);
  for (const snapshot of seenCorpora) {
    assert.deepEqual(
      snapshot.find((e) => e.id === "skill:distractor-1"),
      originalDistractor1,
    );
    assert.deepEqual(
      snapshot.find((e) => e.id === "skill:distractor-2"),
      originalDistractor2,
    );
  }

  assert.equal(report.groups.all.indexRetentionRate, 0);
  assert.equal(report.groups.all.plainRetentionRate, 1);
  assert.equal(report.groups.same.indexHitsLost, 1);
  assert.deepEqual(report.groups.same.indexLostJobIds, ["job-regression"]);
  assert.deepEqual(report.groups.same.newlyIndexWorseJobIds, [
    "job-regression",
  ]);

  assert.equal(report.groups.different.indexHitsRecovered, 1);
  assert.deepEqual(report.groups.different.indexRecoveredJobIds, [
    "job-recover",
  ]);

  const byId = new Map(report.jobs.map((job) => [job.id, job]));
  assert.equal(byId.get("job-regression").indexChange, "lost");
  assert.equal(byId.get("job-regression").newlyIndexWorse, true);
  assert.equal(byId.get("job-recover").indexChange, "recovered");
  assert.equal(byId.get("job-recover").newlyIndexWorse, false);
});

test("retention excludes recovered hits in each wording group and overall", async () => {
  const entry = makeEntry({ description: "Build reports" });
  const search =
    ([target]) =>
    async (query) => {
      const hit = target.description ? query === "before" : query === "after";
      return hit
        ? { ids: [target.id], text: target.name }
        : { ids: [], text: "" };
    };
  const report = await compareDescriptionLoss({
    entries: [entry],
    jobs: [
      { id: "lost", query: "before", rightIds: [entry.id], wording: "same" },
      { id: "gained", query: "after", rightIds: [entry.id], wording: "same" },
      { id: "new", query: "after", rightIds: [entry.id], wording: "different" },
    ],
    indexSearch: search,
    plainSearch: search,
  });

  const { same, different, all } = report.groups;
  for (const group of [same, all]) {
    assert.equal(group.indexRetentionRate, 0);
    assert.equal(group.plainRetentionRate, 0);
  }
  assert.equal(different.indexRetentionRate, null);
  assert.equal(different.plainRetentionRate, null);

  const md = descriptionLossMarkdown(report);
  assert.ok(
    md.includes("| same | 2 | 1 | 1 | 0% | 1 | 1 | 1 | 1 | 0% | 1 | 1 |"),
  );
  assert.ok(
    md.includes(
      "| different | 1 | 0 | 1 | n/a | 0 | 1 | 0 | 1 | n/a | 0 | 1 |",
    ),
  );
  assert.ok(
    md.includes("| all | 3 | 1 | 2 | 0% | 1 | 2 | 1 | 2 | 0% | 1 | 2 |"),
  );
});

test("compareDescriptionLoss output is deterministic regardless of input order", async () => {
  const corpus = makeCorpus();
  const jobs = [
    {
      id: "job-b",
      query: "quarterly board decks",
      rightIds: ["skill:alpha", "skill:alpha-alt"],
      wording: "same",
    },
    {
      id: "job-a",
      query: "code style lint",
      rightIds: ["skill:no-desc"],
      wording: "different",
    },
  ];

  const first = await compareDescriptionLoss({ entries: corpus, jobs });
  const second = await compareDescriptionLoss({
    entries: [...corpus].reverse(),
    jobs: [...jobs].reverse(),
  });

  assert.deepEqual(second, first);
  assert.equal(descriptionLossMarkdown(second), descriptionLossMarkdown(first));
});

test("compareDescriptionLoss and removeDescriptionsFromEntries reject invalid inputs", async () => {
  const corpus = makeCorpus();

  assert.throws(
    () =>
      removeDescriptionsFromEntries([corpus[0], corpus[0]], ["skill:alpha"]),
    /repeated entry id/,
  );

  await assert.rejects(
    () => compareDescriptionLoss({ entries: corpus, jobs: [] }),
    /jobs must not be empty/,
  );

  await assert.rejects(
    () =>
      compareDescriptionLoss({
        entries: corpus,
        jobs: [
          {
            id: "bad-wording",
            query: "test",
            rightIds: ["skill:alpha"],
            wording: "other",
          },
        ],
      }),
    /invalid wording/,
  );

  await assert.rejects(
    () =>
      compareDescriptionLoss({
        entries: corpus,
        jobs: [
          {
            id: "empty-right",
            query: "test",
            rightIds: [],
            wording: "same",
          },
        ],
      }),
    /empty rightIds/,
  );
});
