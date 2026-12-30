import assert from "node:assert/strict";
import test from "node:test";
import { diagnoseConnectorReplayDrops } from "../packages/connectors/src/connector-replay-drop-diagnostics.ts";

const listing = (name) => ({
  source: "synthetic-catalog",
  name,
  listingUrl: `https://items.example.test/${name.toLowerCase()}`,
  scores: [{ label: "fit", value: 1 }],
});
const successful = (results, dropped) => ({
  ok: true,
  results,
  dropped,
  more: false,
});

test("reports mixed mapping rows by position, including duplicate names", () => {
  const report = diagnoseConnectorReplayDrops(
    [
      {
        candidates: [
          listing("Same"),
          { ...listing("incomplete"), scores: undefined },
          listing("Same"),
        ],
      },
    ],
    successful([listing("Same"), listing("Same")], 1),
  );

  assert.deepEqual(report, {
    comparable: true,
    pages: [
      {
        page: 1,
        outcome: "listings",
        candidateCount: 3,
        acceptedRows: [1, 3],
        droppedRows: [2],
      },
    ],
    replay: { accepted: 2, dropped: 1 },
    connector: { accepted: 2, dropped: 1 },
    differences: [],
  });
  assert.equal(JSON.stringify(report).includes("items.example.test"), false);
});

test("distinguishes an empty page from a completely dropped page", () => {
  const report = diagnoseConnectorReplayDrops(
    [{ candidates: [] }, { candidates: [{ name: "unmapped" }, null] }],
    successful([], 2),
  );

  assert.deepEqual(
    report.pages.map(({ page, outcome, candidateCount, droppedRows }) => ({
      page,
      outcome,
      candidateCount,
      droppedRows,
    })),
    [
      { page: 1, outcome: "empty", candidateCount: 0, droppedRows: [] },
      {
        page: 2,
        outcome: "all-dropped",
        candidateCount: 2,
        droppedRows: [1, 2],
      },
    ],
  );
});

test("reports accepted and dropped count mismatches across a later successful page", () => {
  const report = diagnoseConnectorReplayDrops(
    [
      { candidates: [listing("first"), {}] },
      { candidates: [listing("later")] },
    ],
    successful([listing("first")], 0),
  );

  assert.deepEqual(report.replay, { accepted: 2, dropped: 1 });
  assert.deepEqual(report.connector, { accepted: 1, dropped: 0 });
  assert.deepEqual(report.differences, [
    { field: "accepted", replay: 2, connector: 1 },
    { field: "dropped", replay: 1, connector: 0 },
  ]);
  assert.deepEqual(report.pages[1], {
    page: 2,
    outcome: "listings",
    candidateCount: 1,
    acceptedRows: [1],
    droppedRows: [],
  });
});

test("does not compare row counts to a connector failure", () => {
  const report = diagnoseConnectorReplayDrops(
    [{ candidates: [listing("candidate"), {}] }],
    { ok: false, kind: "offline", message: "synthetic failure" },
  );

  assert.equal(report.comparable, false);
  assert.equal(report.connector, null);
  assert.deepEqual(report.differences, []);
  assert.deepEqual(report.pages[0], {
    page: 1,
    outcome: "failure",
    candidateCount: 2,
    acceptedRows: [1],
    droppedRows: [2],
  });
  assert.equal(JSON.stringify(report).includes("synthetic failure"), false);
});
