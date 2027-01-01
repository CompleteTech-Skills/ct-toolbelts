import test from "node:test";
import assert from "node:assert/strict";
import { buildSearchSourcePageReceipts } from "../packages/core/src/search-source-page-receipts.ts";
import { compareSelectionSourceCoverage } from "../packages/picker/src/picker-selection-source-coverage.ts";
import { pickerSourceStatusBySelection } from "../packages/picker/src/picker-source-status-by-selection.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function makeRow(id, name, provider, sources, trust, scores) {
  return {
    id,
    kind: "skill",
    name,
    provider,
    sources,
    trust,
    scores,
  };
}

function makePreviousSelection(rows) {
  return rows.map((entry) => ({
    id: entry.id,
    name: entry.name,
    kind: entry.kind,
    sources: entry.sources,
  }));
}

function makeSearchState(rows, skipped) {
  return {
    state: "results",
    text: "format",
    rows,
    skipped,
    selectedIds: rows.map((entry) => entry.id),
  };
}

function buildContrastingReceipts() {
  const alphaPage1 = [{ id: "alpha-1" }, { id: "alpha-2" }];
  const alphaPage2 = [...alphaPage1, { id: "alpha-3" }];
  const betaPage1 = [{ id: "beta-1" }];
  const betaPage3 = [...betaPage1, { id: "beta-2" }];

  const snapshots = [
    {
      round: 1,
      hasMore: true,
      found: [
        { source: "site-alpha", results: alphaPage1, more: true },
        { source: "site-beta", results: betaPage1, more: true },
      ],
      progress: [
        { source: "site-alpha", page: 1, results: alphaPage1, more: true },
        { source: "site-beta", page: 1, results: betaPage1, more: true },
      ],
      skipped: [
        {
          source: "site-gamma",
          reason: "offline",
          message: "private gamma offline detail",
        },
      ],
    },
    {
      round: 2,
      hasMore: true,
      found: [
        { source: "site-alpha", results: alphaPage2, more: true },
        { source: "site-beta", results: betaPage1, more: true },
      ],
      progress: [
        { source: "site-alpha", page: 2, results: alphaPage2, more: true },
        { source: "site-beta", page: 2, results: betaPage1, more: true },
      ],
      skipped: [
        {
          source: "site-gamma",
          reason: "offline",
          message: "private gamma offline detail",
        },
      ],
    },
    {
      round: 3,
      hasMore: true,
      found: [
        { source: "site-alpha", results: alphaPage2, more: true },
        { source: "site-beta", results: betaPage3, more: false },
      ],
      progress: [
        { source: "site-alpha", page: 3, results: alphaPage2, more: true },
        { source: "site-beta", page: 3, results: betaPage3, more: false },
      ],
      skipped: [
        {
          source: "site-gamma",
          reason: "offline",
          message: "private gamma offline detail",
        },
      ],
    },
    {
      round: 4,
      hasMore: true,
      found: [
        { source: "site-alpha", results: alphaPage2, more: true },
        { source: "site-beta", results: betaPage3, more: false },
      ],
      progress: [
        { source: "site-alpha", page: 4, results: alphaPage2, more: true },
        { source: "site-beta", page: 3, results: betaPage3, more: false },
      ],
      skipped: [
        {
          source: "site-beta",
          reason: "limit-reached",
          message: "private beta rate limit detail",
        },
        {
          source: "site-gamma",
          reason: "offline",
          message: "private gamma offline detail",
        },
      ],
    },
    {
      round: 5,
      hasMore: false,
      found: [
        { source: "site-alpha", results: alphaPage2, more: true },
        { source: "site-beta", results: betaPage3, more: false },
      ],
      progress: [
        { source: "site-alpha", page: 5, results: alphaPage2, more: true },
        { source: "site-beta", page: 3, results: betaPage3, more: false },
      ],
      skipped: [
        {
          source: "site-alpha",
          reason: "timeout",
          message: "private alpha timeout detail",
        },
        {
          source: "site-beta",
          reason: "limit-reached",
          message: "private beta rate limit detail",
        },
        {
          source: "site-gamma",
          reason: "offline",
          message: "private gamma offline detail",
        },
      ],
    },
  ];

  return buildSearchSourcePageReceipts(snapshots);
}

test("uses the last page with new results after empty continuations and contrasts contributing and never-succeeded sites", () => {
  const receipts = buildContrastingReceipts();
  const receiptBySource = new Map(
    receipts.sources.map((entry) => [entry.source, entry]),
  );

  const alphaReceipt = receiptBySource.get("site-alpha");
  assert.equal(alphaReceipt.firstSuccessfulPage, 1);
  assert.equal(alphaReceipt.lastSuccessfulPage, 5);
  assert.deepEqual(alphaReceipt.steps, [
    { page: 1, newResultCount: 2 },
    { page: 2, newResultCount: 1 },
    { page: 3, newResultCount: 0 },
    { page: 4, newResultCount: 0 },
    { page: 5, newResultCount: 0 },
  ]);

  const betaReceipt = receiptBySource.get("site-beta");
  assert.equal(betaReceipt.firstSuccessfulPage, 1);
  assert.equal(betaReceipt.lastSuccessfulPage, 3);
  assert.deepEqual(betaReceipt.steps, [
    { page: 1, newResultCount: 1 },
    { page: 2, newResultCount: 0 },
    { page: 3, newResultCount: 1 },
  ]);

  const gammaReceipt = receiptBySource.get("site-gamma");
  assert.equal(gammaReceipt.firstSuccessfulPage, null);
  assert.equal(gammaReceipt.lastSuccessfulPage, null);
  assert.deepEqual(gammaReceipt.steps, []);

  const alphaRow = makeRow(
    "item-alpha",
    "Alpha formatter",
    "alpha-org",
    ["site-alpha"],
    "Community",
    [{ source: "site-alpha", label: "rating", value: 4.5, max: 5 }],
  );
  const betaRow = makeRow(
    "item-beta",
    "Beta formatter",
    "beta-org",
    ["site-beta"],
    "Verified",
    [{ source: "site-beta", label: "stars", value: 92, max: 100 }],
  );
  const gammaRow = makeRow(
    "item-gamma",
    "Gamma formatter",
    "gamma-org",
    ["site-gamma"],
    "Unverified",
    [{ source: "site-gamma", label: "rating", value: 3.9, max: 5 }],
  );
  const rows = [alphaRow, betaRow, gammaRow];
  const skipped = [
    {
      source: "site-alpha",
      reason: "timeout",
      message: "private alpha timeout detail",
    },
    {
      source: "site-beta",
      reason: "limit-reached",
      message: "private beta rate limit detail",
    },
    {
      source: "site-gamma",
      reason: "offline",
      message: "private gamma offline detail",
    },
    {
      source: "site-unrelated",
      reason: "error",
      message: "private unrelated detail",
    },
  ];

  const selection = compareSelectionSourceCoverage({
    previousText: "format",
    previousSelection: makePreviousSelection(rows),
    currentState: makeSearchState(rows, skipped),
  });
  const status = pickerSourceStatusBySelection({ selection, receipts });

  assert.deepEqual(status.summary.items, [
    {
      id: "item-alpha",
      name: "Alpha formatter",
      sources: [
        {
          source: "site-alpha",
          lastContributingPage: 2,
          skipReason: "timeout",
        },
      ],
    },
    {
      id: "item-beta",
      name: "Beta formatter",
      sources: [
        {
          source: "site-beta",
          lastContributingPage: 3,
          skipReason: "limit-reached",
        },
      ],
    },
    {
      id: "item-gamma",
      name: "Gamma formatter",
      sources: [
        {
          source: "site-gamma",
          lastContributingPage: null,
          skipReason: "offline",
        },
      ],
    },
  ]);

  assert.deepEqual(status.rows, rows);
  assert.equal(status.rows[0].provider, "alpha-org");
  assert.equal(status.rows[1].provider, "beta-org");
  assert.equal(status.rows[2].provider, "gamma-org");
  assert.deepEqual(status.rows[0].scores, alphaRow.scores);
  assert.deepEqual(status.rows[1].scores, betaRow.scores);
  assert.deepEqual(status.rows[2].scores, gammaRow.scores);

  const html = renderNodes([status.section]);
  assert.match(
    html,
    /Alpha formatter — site-alpha: contributed through page 2; currently Timed out/,
  );
  assert.match(
    html,
    /Beta formatter — site-beta: contributed through page 3; currently Rate limit reached/,
  );
  assert.match(
    html,
    /Gamma formatter — site-gamma: last contributing page unknown; currently Offline/,
  );
  assert.doesNotMatch(html, /contributed through page 5/);
  assert.doesNotMatch(html, /site-unrelated/);
  assert.doesNotMatch(html, /private /);
});

test("scopes warnings when two selections share a skipped site and one moves to an alternate origin, then clears only the recovered status on retry", () => {
  const receipts = buildContrastingReceipts();
  const sharedOne = makeRow(
    "shared-one",
    "Shared formatter one",
    "shared-org-a",
    ["site-alpha"],
    "Community",
    [{ source: "site-alpha", label: "rating", value: 4.4, max: 5 }],
  );
  const sharedTwoInitial = makeRow(
    "shared-two",
    "Shared formatter two",
    "shared-org-b",
    ["site-alpha"],
    "Community",
    [{ source: "site-alpha", label: "rating", value: 4.6, max: 5 }],
  );
  const betaRow = makeRow(
    "item-beta",
    "Beta formatter",
    "beta-org",
    ["site-beta"],
    "Verified",
    [{ source: "site-beta", label: "stars", value: 92, max: 100 }],
  );
  const gammaRow = makeRow(
    "item-gamma",
    "Gamma formatter",
    "gamma-org",
    ["site-gamma"],
    "Unverified",
    [{ source: "site-gamma", label: "rating", value: 3.9, max: 5 }],
  );

  const initialSkipped = [
    {
      source: "site-alpha",
      reason: "timeout",
      message: "private alpha timeout detail",
    },
    {
      source: "site-beta",
      reason: "limit-reached",
      message: "private beta rate limit detail",
    },
    {
      source: "site-gamma",
      reason: "offline",
      message: "private gamma offline detail",
    },
  ];

  // Step 1: Both shared selections point to site-alpha while it is skipped.
  const step1Rows = [sharedOne, sharedTwoInitial, betaRow, gammaRow];
  const step1Coverage = compareSelectionSourceCoverage({
    previousText: "format",
    previousSelection: makePreviousSelection(step1Rows),
    currentState: makeSearchState(step1Rows, initialSkipped),
  });
  const step1Status = pickerSourceStatusBySelection({
    selection: step1Coverage,
    receipts,
  });

  assert.deepEqual(
    step1Status.summary.items.map((item) => ({
      id: item.id,
      sources: item.sources,
    })),
    [
      {
        id: "shared-one",
        sources: [
          {
            source: "site-alpha",
            lastContributingPage: 2,
            skipReason: "timeout",
          },
        ],
      },
      {
        id: "shared-two",
        sources: [
          {
            source: "site-alpha",
            lastContributingPage: 2,
            skipReason: "timeout",
          },
        ],
      },
      {
        id: "item-beta",
        sources: [
          {
            source: "site-beta",
            lastContributingPage: 3,
            skipReason: "limit-reached",
          },
        ],
      },
      {
        id: "item-gamma",
        sources: [
          {
            source: "site-gamma",
            lastContributingPage: null,
            skipReason: "offline",
          },
        ],
      },
    ],
  );
  assert.deepEqual(step1Status.rows, step1Rows);

  const step1Html = renderNodes([step1Status.section]);
  assert.match(
    step1Html,
    /Shared formatter one — site-alpha: contributed through page 2; currently Timed out/,
  );
  assert.match(
    step1Html,
    /Shared formatter two — site-alpha: contributed through page 2; currently Timed out/,
  );

  // Step 2: Move only shared-two to an alternate responding origin while site-alpha stays skipped.
  const sharedTwoMoved = makeRow(
    "shared-two",
    "Shared formatter two",
    "shared-org-b",
    ["site-alt"],
    "Community",
    [{ source: "site-alt", label: "rating", value: 4.6, max: 5 }],
  );
  const step2Rows = [sharedOne, sharedTwoMoved, betaRow, gammaRow];
  const step2Coverage = compareSelectionSourceCoverage({
    previousText: "format",
    previousSelection: makePreviousSelection(step2Rows),
    currentState: makeSearchState(step2Rows, initialSkipped),
  });
  const step2Status = pickerSourceStatusBySelection({
    selection: step2Coverage,
    receipts,
  });

  assert.deepEqual(
    step2Status.summary.items.map((item) => ({
      id: item.id,
      sources: item.sources,
    })),
    [
      {
        id: "shared-one",
        sources: [
          {
            source: "site-alpha",
            lastContributingPage: 2,
            skipReason: "timeout",
          },
        ],
      },
      { id: "shared-two", sources: [] },
      {
        id: "item-beta",
        sources: [
          {
            source: "site-beta",
            lastContributingPage: 3,
            skipReason: "limit-reached",
          },
        ],
      },
      {
        id: "item-gamma",
        sources: [
          {
            source: "site-gamma",
            lastContributingPage: null,
            skipReason: "offline",
          },
        ],
      },
    ],
  );
  assert.deepEqual(step2Status.rows, step2Rows);
  assert.equal(step2Status.rows[1].name, "Shared formatter two");
  assert.equal(step2Status.rows[1].provider, "shared-org-b");
  assert.deepEqual(step2Status.rows[1].scores, sharedTwoMoved.scores);

  const step2Html = renderNodes([step2Status.section]);
  assert.match(
    step2Html,
    /Shared formatter one — site-alpha: contributed through page 2; currently Timed out/,
  );
  assert.doesNotMatch(step2Html, /Shared formatter two — site-alpha/);
  assert.match(
    step2Html,
    /Beta formatter — site-beta: contributed through page 3; currently Rate limit reached/,
  );
  assert.match(
    step2Html,
    /Gamma formatter — site-gamma: last contributing page unknown; currently Offline/,
  );

  // Step 3: Retry recovers site-alpha only; site-beta and site-gamma stay skipped.
  const retrySkipped = [
    {
      source: "site-beta",
      reason: "limit-reached",
      message: "private beta rate limit detail",
    },
    {
      source: "site-gamma",
      reason: "offline",
      message: "private gamma offline detail",
    },
  ];
  const step3Coverage = compareSelectionSourceCoverage({
    previousText: "format",
    previousSelection: makePreviousSelection(step2Rows),
    currentState: makeSearchState(step2Rows, retrySkipped),
  });
  const step3Status = pickerSourceStatusBySelection({
    selection: step3Coverage,
    receipts,
  });

  assert.deepEqual(
    step3Status.summary.items.map((item) => ({
      id: item.id,
      sources: item.sources,
    })),
    [
      { id: "shared-one", sources: [] },
      { id: "shared-two", sources: [] },
      {
        id: "item-beta",
        sources: [
          {
            source: "site-beta",
            lastContributingPage: 3,
            skipReason: "limit-reached",
          },
        ],
      },
      {
        id: "item-gamma",
        sources: [
          {
            source: "site-gamma",
            lastContributingPage: null,
            skipReason: "offline",
          },
        ],
      },
    ],
  );
  assert.deepEqual(step3Status.rows, step2Rows);

  const step3Html = renderNodes([step3Status.section]);
  assert.doesNotMatch(step3Html, /site-alpha/);
  assert.doesNotMatch(step3Html, /Shared formatter one/);
  assert.doesNotMatch(step3Html, /Shared formatter two/);
  assert.match(
    step3Html,
    /Beta formatter — site-beta: contributed through page 3; currently Rate limit reached/,
  );
  assert.match(
    step3Html,
    /Gamma formatter — site-gamma: last contributing page unknown; currently Offline/,
  );
  assert.doesNotMatch(step3Html, /private /);
});
