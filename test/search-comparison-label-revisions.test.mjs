import assert from "node:assert/strict";
import test from "node:test";
import {
  compareLabelRevision,
  labelRevisionMarkdown,
} from "../packages/core/src/search-comparison-label-revisions.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

function makeEntry(overrides) {
  return {
    id: overrides.id,
    name: overrides.name,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["https://example.test"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

function makeCorrection(overrides = {}) {
  return {
    id: "syn-rev-1",
    description: "Synthetic correction of worked-out category and tasks",
    synthetic: true,
    entryId: "skill:invoice",
    field: "tasks",
    reason: "Synthetic test fixture correction",
    ...overrides,
  };
}

test("measures gained and lost top-five hits, preserves individual regressions when net hit count is unchanged, and keeps plain baseline identical", async () => {
  const beforeEntries = [
    makeEntry({
      id: "skill:invoice",
      name: "Document helper",
      description: "Works with office files",
      tasks: {
        value: [{ verb: "summarize", object: "meeting agenda" }],
        origin: "worked-out",
      },
    }),
    makeEntry({
      id: "skill:notes",
      name: "Note helper",
      description: "Organizes text drafts",
      tasks: {
        value: [{ verb: "format", object: "release checklist" }],
        origin: "worked-out",
      },
    }),
  ];

  const afterEntries = [
    makeEntry({
      id: "skill:invoice",
      name: "Document helper",
      description: "Works with office files",
      tasks: {
        value: [{ verb: "parse", object: "vendor invoice" }],
        origin: "worked-out",
      },
    }),
    makeEntry({
      id: "skill:notes",
      name: "Note helper",
      description: "Organizes text drafts",
      tasks: {
        value: [{ verb: "format", object: "release checklist" }],
        origin: "worked-out",
      },
    }),
  ];

  const jobs = [
    {
      id: "job-gain",
      query: "vendor invoice",
      rightIds: ["skill:invoice"],
      wording: "different",
    },
    {
      id: "job-loss",
      query: "meeting agenda",
      rightIds: ["skill:invoice"],
      wording: "different",
    },
    {
      id: "job-plain-both",
      query: "office files",
      rightIds: ["skill:invoice"],
      wording: "same",
    },
  ];

  const report = await compareLabelRevision({
    correction: makeCorrection(),
    jobs,
    beforeEntries,
    afterEntries,
  });

  assert.equal(report.synthetic, true);
  assert.equal(report.populationStatus, "matched");
  assert.equal(report.plainBaselineIdentical, true);
  assert.deepEqual(report.plainBaselineMismatches, []);
  assert.deepEqual(report.gainedJobs, ["job-gain"]);
  assert.deepEqual(report.lostJobs, ["job-loss"]);

  assert.equal(report.before.totals.indexHits, 2);
  assert.equal(report.after.totals.indexHits, 2);
  assert.equal(report.advantage.hitDelta, 0);
  assert.equal(report.before.totals.plainHits, report.after.totals.plainHits);
  assert.equal(
    report.before.totals.plainTokens,
    report.after.totals.plainTokens,
  );

  const gainJob = report.jobs.find((job) => job.id === "job-gain");
  const lossJob = report.jobs.find((job) => job.id === "job-loss");
  assert.ok(gainJob);
  assert.ok(lossJob);
  assert.equal(gainJob.indexChange, "gained");
  assert.equal(gainJob.plainChange, "unchanged");
  assert.equal(lossJob.indexChange, "lost");
  assert.equal(lossJob.plainChange, "unchanged");
  assert.ok(gainJob.after.index.tokens > 0);
  assert.equal(gainJob.before.index.tokens, 0);
  assert.ok(lossJob.before.index.tokens > 0);
  assert.equal(lossJob.after.index.tokens, 0);

  const md = labelRevisionMarkdown(report);
  assert.match(md, /synthetic/i);
  assert.match(md, /does not infer real site performance/i);
  assert.ok(md.includes("job-gain"));
  assert.ok(md.includes("job-loss"));
  assert.ok(md.includes("## Gained top-five hits"));
  assert.ok(md.includes("## Lost top-five hits (regressions)"));
  assert.ok(!md.includes("## Differing entry populations"));
});

test("multiple right IDs in top five and duplicate rightIds count once per job", async () => {
  const beforeEntries = [
    makeEntry({
      id: "skill:a",
      name: "PDF tool",
      description: "Reads PDF documents",
      category: { value: "other", origin: "worked-out" },
    }),
    makeEntry({
      id: "skill:b",
      name: "PDF viewer",
      description: "Opens PDF documents",
      category: { value: "documents-and-files", origin: "worked-out" },
    }),
  ];
  const afterEntries = [
    makeEntry({
      id: "skill:a",
      name: "PDF tool",
      description: "Reads PDF documents",
      category: { value: "documents-and-files", origin: "worked-out" },
    }),
    makeEntry({
      id: "skill:b",
      name: "PDF viewer",
      description: "Opens PDF documents",
      category: { value: "documents-and-files", origin: "worked-out" },
    }),
  ];

  const report = await compareLabelRevision({
    correction: makeCorrection({
      entryId: "skill:a",
      field: "category",
    }),
    jobs: [
      {
        id: "job-multi",
        query: "PDF documents",
        rightIds: ["skill:a", "skill:b", "skill:a"],
        wording: "same",
      },
    ],
    beforeEntries,
    afterEntries,
  });

  assert.equal(report.before.totals.indexHits, 1);
  assert.equal(report.after.totals.indexHits, 1);
  assert.equal(report.before.totals.plainHits, 1);
  assert.equal(report.after.totals.plainHits, 1);
  assert.equal(report.advantage.before.hitAdvantage, 0);
  assert.equal(report.advantage.after.hitAdvantage, 0);
  assert.deepEqual(report.gainedJobs, []);
  assert.deepEqual(report.lostJobs, []);
});

test("differing entry populations are reported separately", async () => {
  const beforeEntries = [
    makeEntry({
      id: "skill:shared",
      name: "Shared tool",
      description: "Common helper",
      category: { value: "other", origin: "worked-out" },
    }),
    makeEntry({
      id: "skill:removed",
      name: "Removed tool",
      description: "Legacy helper",
    }),
  ];
  const afterEntries = [
    makeEntry({
      id: "skill:shared",
      name: "Shared tool",
      description: "Common helper",
      category: { value: "software-development", origin: "worked-out" },
    }),
    makeEntry({
      id: "skill:added",
      name: "Added tool",
      description: "New helper",
    }),
  ];

  const report = await compareLabelRevision({
    correction: makeCorrection({
      entryId: "skill:shared",
      field: "category",
    }),
    jobs: [
      {
        id: "job-pop",
        query: "helper",
        rightIds: ["skill:shared"],
        wording: "same",
      },
    ],
    beforeEntries,
    afterEntries,
  });

  assert.equal(report.populationStatus, "differing");
  assert.deepEqual(report.populationDiff.matchedIds, ["skill:shared"]);
  assert.deepEqual(report.populationDiff.addedIds, ["skill:added"]);
  assert.deepEqual(report.populationDiff.removedIds, ["skill:removed"]);

  const md = labelRevisionMarkdown(report);
  assert.ok(md.includes("## Differing entry populations"));
  assert.ok(md.includes("skill:added"));
  assert.ok(md.includes("skill:removed"));
  assert.match(md, /not a pure label-revision/i);
});

test("computes token estimates and index advantage with custom index search factory", async () => {
  const beforeEntries = [
    makeEntry({
      id: "skill:x",
      name: "Alpha tool",
      description: "Short description",
      useCases: { value: ["old case"], origin: "worked-out" },
    }),
  ];
  const afterEntries = [
    makeEntry({
      id: "skill:x",
      name: "Alpha tool",
      description: "Short description",
      useCases: { value: ["new case"], origin: "worked-out" },
    }),
  ];

  const customIndexSearch = (entries) => async () => {
    const uses = entries[0]?.useCases?.value[0] ?? "";
    const text =
      uses === "new case" ? "short" : "much longer returned text from index";
    return { ids: ["skill:x"], text };
  };

  const report = await compareLabelRevision({
    correction: makeCorrection({
      entryId: "skill:x",
      field: "useCases",
    }),
    jobs: [
      {
        id: "job-tok",
        query: "alpha",
        rightIds: ["skill:x"],
        wording: "same",
      },
    ],
    beforeEntries,
    afterEntries,
    indexSearch: customIndexSearch,
  });

  const expectedBeforeTokens = estimateItemSize(
    "much longer returned text from index",
  );
  const expectedAfterTokens = estimateItemSize("short");
  assert.equal(report.before.totals.indexTokens, expectedBeforeTokens);
  assert.equal(report.after.totals.indexTokens, expectedAfterTokens);
  assert.equal(
    report.advantage.after.tokenAdvantage -
      report.advantage.before.tokenAdvantage,
    expectedBeforeTokens - expectedAfterTokens,
  );
});

test("refuses non-synthetic corrections, changed names or descriptions, stated-only target fields, and duplicate entry IDs", async () => {
  const baseBefore = [
    makeEntry({
      id: "skill:1",
      name: "Tool One",
      description: "Original description",
      category: { value: "other", origin: "worked-out" },
      provider: { value: "acme", origin: "stated" },
    }),
  ];
  const baseAfter = [
    makeEntry({
      id: "skill:1",
      name: "Tool One",
      description: "Original description",
      category: { value: "security", origin: "worked-out" },
      provider: { value: "acme", origin: "stated" },
    }),
  ];
  const jobs = [
    { id: "j1", query: "tool", rightIds: ["skill:1"], wording: "same" },
  ];

  // Non-synthetic correction refused
  await assert.rejects(
    () =>
      compareLabelRevision({
        correction: makeCorrection({
          entryId: "skill:1",
          field: "category",
          synthetic: false,
        }),
        jobs,
        beforeEntries: baseBefore,
        afterEntries: baseAfter,
      }),
    /synthetic/i,
  );

  // Changed name refused
  await assert.rejects(
    () =>
      compareLabelRevision({
        correction: makeCorrection({ entryId: "skill:1", field: "category" }),
        jobs,
        beforeEntries: baseBefore,
        afterEntries: [makeEntry({ ...baseAfter[0], name: "Renamed Tool" })],
      }),
    /name/i,
  );

  // Changed description refused
  await assert.rejects(
    () =>
      compareLabelRevision({
        correction: makeCorrection({ entryId: "skill:1", field: "category" }),
        jobs,
        beforeEntries: baseBefore,
        afterEntries: [
          makeEntry({ ...baseAfter[0], description: "Edited description" }),
        ],
      }),
    /description/i,
  );

  // Target field is stated, not worked-out
  await assert.rejects(
    () =>
      compareLabelRevision({
        correction: makeCorrection({ entryId: "skill:1", field: "provider" }),
        jobs,
        beforeEntries: baseBefore,
        afterEntries: [
          makeEntry({
            ...baseAfter[0],
            provider: { value: "other-org", origin: "stated" },
          }),
        ],
      }),
    /worked-out/i,
  );

  // Duplicate entry IDs refused
  await assert.rejects(
    () =>
      compareLabelRevision({
        correction: makeCorrection({ entryId: "skill:1", field: "category" }),
        jobs,
        beforeEntries: [baseBefore[0], baseBefore[0]],
        afterEntries: baseAfter,
      }),
    /duplicate/i,
  );

  // Unknown correction target entry refused
  await assert.rejects(
    () =>
      compareLabelRevision({
        correction: makeCorrection({
          entryId: "skill:missing",
          field: "category",
        }),
        jobs,
        beforeEntries: baseBefore,
        afterEntries: baseAfter,
      }),
    /entryId/i,
  );
});

test("propagates search failures without counting them as misses and does not mutate inputs", async () => {
  const beforeEntries = [
    makeEntry({
      id: "skill:1",
      name: "Tool One",
      description: "Desc",
      category: { value: "other", origin: "worked-out" },
    }),
  ];
  const afterEntries = [
    makeEntry({
      id: "skill:1",
      name: "Tool One",
      description: "Desc",
      category: { value: "security", origin: "worked-out" },
    }),
  ];
  const jobs = [
    { id: "j1", query: "tool", rightIds: ["skill:1"], wording: "same" },
  ];
  const snapshotBefore = structuredClone(beforeEntries);
  const snapshotAfter = structuredClone(afterEntries);

  await assert.rejects(
    () =>
      compareLabelRevision({
        correction: makeCorrection({ entryId: "skill:1", field: "category" }),
        jobs,
        beforeEntries,
        afterEntries,
        indexSearch: () => async () => {
          throw new Error("boom");
        },
      }),
    /boom/,
  );

  assert.deepEqual(beforeEntries, snapshotBefore);
  assert.deepEqual(afterEntries, snapshotAfter);
});
