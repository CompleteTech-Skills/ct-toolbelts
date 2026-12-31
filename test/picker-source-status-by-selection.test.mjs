import test from "node:test";
import assert from "node:assert/strict";
import { buildSearchSourcePageReceipts } from "../packages/core/src/search-source-page-receipts.ts";
import { pickerSourceStatusBySelection } from "../packages/picker/src/picker-source-status-by-selection.ts";
import { compareSelectionSourceCoverage } from "../packages/picker/src/picker-selection-source-coverage.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function row(id, name, sources, extra = {}) {
  return {
    id,
    kind: "skill",
    name,
    provider: "example-org",
    sources,
    trust: "Community",
    scores: [{ source: "site-b", label: "rating", value: 4.8, max: 5 }],
    ...extra,
  };
}

function state(kind, rows, skipped = []) {
  return { state: kind, text: "lint", rows, skipped, selectedIds: ["merged"] };
}

function coverage(currentState, previousSources = ["site-a", "site-b"]) {
  return compareSelectionSourceCoverage({
    previousText: "lint",
    previousSelection: [
      {
        id: "merged",
        name: "Lint helper",
        kind: "skill",
        sources: previousSources,
      },
    ],
    currentState,
  });
}

function receipts(sources) {
  return { sources };
}

test("explains an earlier selected contribution followed by a later timeout", () => {
  const resultRow = row("merged", "Lint helper", ["site-a", "site-b"]);
  const result = pickerSourceStatusBySelection({
    selection: coverage(
      state(
        "results",
        [resultRow],
        [
          { source: "site-a", reason: "timeout", message: "private detail" },
          { source: "unrelated", reason: "offline", message: "private detail" },
        ],
      ),
    ),
    receipts: receipts([
      {
        source: "site-a",
        lastSuccessfulPage: 2,
        steps: [
          { page: 1, newResultCount: 1 },
          { page: 2, newResultCount: 0 },
        ],
      },
      {
        source: "site-b",
        lastSuccessfulPage: 1,
        steps: [{ page: 1, newResultCount: 1 }],
      },
    ]),
  });

  assert.deepEqual(result.rows, [resultRow]);
  assert.equal(result.rows[0].provider, "example-org");
  assert.equal(result.rows[0].trust, "Community");
  assert.deepEqual(result.rows[0].scores, [
    { source: "site-b", label: "rating", value: 4.8, max: 5 },
  ]);
  assert.deepEqual(result.summary.items, [
    {
      id: "merged",
      name: "Lint helper",
      sources: [
        { source: "site-a", lastContributingPage: 1, skipReason: "timeout" },
      ],
    },
  ]);
  const html = renderNodes([result.section]);
  assert.match(html, /site-a: contributed through page 1; currently Timed out/);
  assert.doesNotMatch(html, /unrelated/);
  assert.doesNotMatch(html, /private detail/);
});

test("does not infer a page from source labels alone", () => {
  const result = pickerSourceStatusBySelection({
    selection: coverage(
      state(
        "results",
        [row("merged", "Lint helper", ["site-b"])],
        [{ source: "site-a", reason: "timeout", message: "timeout" }],
      ),
    ),
    receipts: receipts([]),
  });
  assert.deepEqual(result.summary.items[0].sources, [
    { source: "site-a", lastContributingPage: null, skipReason: "timeout" },
  ]);
  assert.match(renderNodes([result.section]), /last contributing page unknown/);
});

test("shows recovered sources without a current skip reason", () => {
  const result = pickerSourceStatusBySelection({
    selection: coverage(
      state("results", [row("merged", "Lint helper", ["site-a", "site-b"])]),
    ),
    receipts: receipts([
      {
        source: "site-a",
        lastSuccessfulPage: 3,
        steps: [
          { page: 1, newResultCount: 1 },
          { page: 3, newResultCount: 1 },
        ],
      },
    ]),
  });
  assert.deepEqual(result.summary.items[0].sources, []);
  assert.match(
    renderNodes([result.section]),
    /No selected source is currently skipped/,
  );
});

test("works with offline snapshots and scopes skipped sources to selected origins", () => {
  const result = pickerSourceStatusBySelection({
    selection: coverage(
      state(
        "offline",
        [row("merged", "Lint helper", ["site-b"])],
        [
          { source: "site-a", reason: "offline", message: "offline" },
          { source: "other", reason: "offline", message: "offline" },
        ],
      ),
      ["site-a"],
    ),
    receipts: receipts([
      {
        source: "site-a",
        lastSuccessfulPage: 1,
        steps: [{ page: 1, newResultCount: 1 }],
      },
    ]),
  });
  assert.equal(result.summary.state, "offline");
  assert.deepEqual(result.summary.items[0].sources, [
    { source: "site-a", lastContributingPage: 1, skipReason: "offline" },
  ]);
  assert.doesNotMatch(renderNodes([result.section]), /other:/);
});

test("accepts page receipts built from synthetic snapshots", () => {
  const first = {
    round: 1,
    hasMore: true,
    found: [{ source: "site-a", results: [{ id: "first" }], more: true }],
    progress: [
      { source: "site-a", page: 1, results: [{ id: "first" }], more: true },
    ],
    skipped: [],
  };
  const second = {
    round: 2,
    hasMore: false,
    found: [
      {
        source: "site-a",
        results: [{ id: "first" }],
        more: false,
      },
    ],
    progress: [
      {
        source: "site-a",
        page: 2,
        results: [{ id: "first" }],
        more: false,
      },
    ],
    skipped: [{ source: "site-a", reason: "timeout", message: "timed out" }],
  };
  const built = buildSearchSourcePageReceipts([first, second]);
  const result = pickerSourceStatusBySelection({
    selection: coverage(
      state(
        "results",
        [row("merged", "Lint helper", ["site-a", "site-b"])],
        [{ source: "site-a", reason: "timeout", message: "timed out" }],
      ),
    ),
    receipts: built,
  });
  assert.equal(result.summary.items[0].sources[0].lastContributingPage, 1);
});
