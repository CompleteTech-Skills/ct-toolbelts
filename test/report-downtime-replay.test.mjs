import assert from "node:assert/strict";
import test from "node:test";
import { sortReports } from "../packages/core/src/report-intake.ts";

const belts = [
  {
    name: "sample-belt",
    version: "1.0.0",
    skills: [
      { name: "sample-skill", repo: "example/sample", path: "skills/sample" },
    ],
  },
];

const arrivals = [
  {
    phase: "before downtime",
    report: {
      id: "report-before",
      text: "sample-belt 1.0.0 example/sample/skills/sample has a broken link.",
    },
  },
  {
    phase: "during downtime",
    report: {
      id: "report-during-a",
      text: "sample-belt 1.0.0 example/sample/skills/sample has a typo.",
    },
  },
  {
    phase: "during downtime",
    report: {
      id: "report-during-b",
      text: "sample-belt 1.0.0 example/sample/skills/sample has an unclear note.",
    },
  },
  {
    phase: "after restart",
    report: {
      id: "report-after",
      text: "sample-belt 1.0.0 example/sample/skills/sample has a stale example.",
    },
  },
];

function caseReportIds(cases) {
  return cases.flatMap((item) => item.reportIds).sort();
}

test("restart replay compares connected-only delivery with a retained inbox", async () => {
  const uninterrupted = arrivals.map(({ report }) => report);

  // Explicit fixture assumption: delivery-only intake sees arrivals only while
  // the worker is connected. Its in-memory state is discarded at shutdown.
  const connectedOnly = arrivals
    .filter(({ phase }) => phase !== "during downtime")
    .map(({ report }) => report);

  // Explicit fixture assumption: an external retained inbox keeps every
  // arrival and is readable after restart. Worker memory starts empty here.
  const retainedInbox = arrivals.map(({ report }) => report);
  const workerMemoryAfterRestart = [];
  assert.deepEqual(workerMemoryAfterRestart, []);
  const [firstRead, overlappingRead] = await Promise.all([
    Promise.resolve([...retainedInbox]),
    Promise.resolve([...retainedInbox]),
  ]);

  const expectedCases = sortReports(uninterrupted, belts);
  const connectedCases = sortReports(connectedOnly, belts);
  const replayedCases = sortReports(
    [...workerMemoryAfterRestart, ...firstRead, ...overlappingRead],
    belts,
  );
  const expectedIds = caseReportIds(expectedCases);
  const connectedIds = caseReportIds(connectedCases);
  const replayedIds = caseReportIds(replayedCases);
  const missingWithoutRetention = expectedIds.filter(
    (id) => !connectedIds.includes(id),
  );

  assert.deepEqual(expectedIds, [
    "report-after",
    "report-before",
    "report-during-a",
    "report-during-b",
  ]);
  assert.deepEqual(missingWithoutRetention, [
    "report-during-a",
    "report-during-b",
  ]);
  assert.deepEqual(replayedIds, expectedIds);
  assert.equal(new Set(replayedIds).size, replayedIds.length);
  assert.equal(replayedCases.length, 1);
  assert.equal(replayedCases[0].belt, "sample-belt");
  assert.equal(replayedCases[0].version, "1.0.0");
});
