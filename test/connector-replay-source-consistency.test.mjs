import assert from "node:assert/strict";
import test from "node:test";
import { diagnoseConnectorReplaySourceConsistency } from "../packages/connectors/src/connector-replay-source-consistency.ts";

const listing = (source, name) => ({
  source,
  name,
  listingUrl: `https://items.example.test/${name.toLowerCase()}`,
  scores: [{ label: "fit", value: 1 }],
});

const success = (...rows) => ({ ok: true, candidates: rows });
const failure = (kind) => ({ ok: false, kind });

test("keeps interleaved fixture pages and swapped source names separate", () => {
  const report = diagnoseConnectorReplaySourceConsistency([
    {
      name: "alpha replay",
      source: "alpha-catalog",
      pages: [
        success(listing("beta-catalog", "shared")),
        success(listing("alpha-catalog", "later")),
      ],
    },
    {
      name: "beta replay",
      source: "beta-catalog",
      pages: [
        success(listing("alpha-catalog", "shared")),
        success(listing("beta-catalog", "later")),
      ],
    },
  ]);

  assert.deepEqual(report.misattributions, [
    {
      fixture: "alpha replay",
      page: 1,
      row: 1,
      expectedSource: "alpha-catalog",
      actualSource: "beta-catalog",
    },
    {
      fixture: "beta replay",
      page: 1,
      row: 1,
      expectedSource: "beta-catalog",
      actualSource: "alpha-catalog",
    },
  ]);
  assert.deepEqual(
    report.fixtures.map(({ name, pages }) => [
      name,
      pages.map(({ outcome }) => outcome),
    ]),
    [
      ["alpha replay", ["listings", "listings"]],
      ["beta replay", ["listings", "listings"]],
    ],
  );
});

test("reports empty success, declared failures, drops, and mixed rows distinctly", () => {
  const report = diagnoseConnectorReplaySourceConsistency([
    {
      name: "mixed",
      source: "alpha-catalog",
      pages: [
        success(),
        failure("offline"),
        success(
          listing("alpha-catalog", "good"),
          { name: "invalid" },
          listing("beta-catalog", "wrong"),
        ),
      ],
    },
  ]);

  assert.deepEqual(report.fixtures[0].pages, [
    {
      page: 1,
      outcome: "empty",
      acceptedRows: [],
      droppedRows: [],
      misattributedRows: [],
    },
    {
      page: 2,
      outcome: "failure",
      acceptedRows: [],
      droppedRows: [],
      misattributedRows: [],
    },
    {
      page: 3,
      outcome: "listings",
      acceptedRows: [1],
      droppedRows: [2],
      misattributedRows: [3],
    },
  ]);
  assert.deepEqual(report.misattributions, [
    {
      fixture: "mixed",
      page: 3,
      row: 3,
      expectedSource: "alpha-catalog",
      actualSource: "beta-catalog",
    },
  ]);
});

test("collects multiple row disagreements without hiding dropped rows", () => {
  const report = diagnoseConnectorReplaySourceConsistency([
    {
      name: "two wrong rows",
      source: "alpha-catalog",
      pages: [
        success(
          listing("beta-catalog", "one"),
          null,
          listing("beta-catalog", "two"),
        ),
      ],
    },
  ]);

  assert.deepEqual(report.fixtures[0].pages[0].droppedRows, [2]);
  assert.deepEqual(report.fixtures[0].pages[0].misattributedRows, [1, 3]);
  assert.equal(report.misattributions.length, 2);
});
