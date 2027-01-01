import test from "node:test";
import assert from "node:assert/strict";
import { pickerTableHeaderProblems } from "../packages/picker/src/picker-accessible-table-headers.ts";
import {
  compareDynamicTableOrientation,
  extractTableCellOrientations,
  pickerDynamicTableOrientationProblems,
} from "../packages/picker/src/picker-dynamic-table-orientation.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { pickerSourceScoreCoverageView } from "../packages/picker/src/picker-source-score-coverage.ts";
import { el } from "../packages/picker/src/picker-view.ts";
import { resultScoreComparisonView } from "../packages/picker/src/result-score-comparability.ts";
import { withdrawalVersionTransitionTable } from "../packages/picker/src/withdrawal-version-transition-table.ts";

function skill(id, name, scores) {
  return {
    id,
    name,
    kind: "skill",
    provider: "Studio",
    trust: "Unknown",
    sources: ["North", "South"],
    scores,
  };
}

function tableBody(view) {
  const table = view.body[0].children.find((node) => node.tag === "table");
  return table.children.find((node) => node.tag === "tbody");
}

function button(cell) {
  const form = cell.children.find((node) => node.tag === "form");
  return form.children.find((node) => node.tag === "button");
}

function coverageSnapshot(sources) {
  const view = pickerSourceScoreCoverageView({
    state: "results",
    text: "lint",
    skipped: [],
    rows: [
      {
        id: "lint",
        kind: "skill",
        name: "Linter",
        provider: null,
        trust: "Trust not known",
        sources,
        scores: [],
      },
    ],
  });
  const rows = tableBody(view).children;
  for (const row of rows) {
    const [header, listed] = row.children;
    const [source] = header.children;
    header.attrs.id = `source-${source}`;
    listed.attrs.headers = header.attrs.id;
  }
  return {
    view,
    snapshot: {
      nodes: view.body,
      tables: [
        {
          rowIds: ["header", ...sources.map((source) => `source:${source}`)],
          columnIds: ["col:source", "col:listed", "col:scored", "col:unscored"],
        },
      ],
    },
  };
}

test("real score comparison view preserves orientation across omitted columns, reordering, and empty results", () => {
  const kit = skill("kit", "Lint Kit", [
    { source: "North", label: "Rating", value: 4, max: 5 },
    { source: "South", label: "Rating", value: 82, max: 100 },
    { source: "East", label: "Votes", value: 10 },
  ]);
  const pro = skill("pro", "Lint Kit Pro", [
    { source: "North", label: "Rating", value: 3, max: 5 },
    { source: "South", label: "Rating", value: 91, max: 100 },
    { source: "East", label: "Votes", value: 12 },
  ]);

  const beforeView = resultScoreComparisonView([kit, pro], [kit.id, pro.id]);
  const before = {
    nodes: beforeView.body,
    tables: [
      {
        rowIds: [
          "header",
          "measure:north:rating:5",
          "measure:south:rating:100",
          "measure:east:votes",
        ],
        columnIds: ["col:measure", "result:kit", "result:pro"],
      },
    ],
  };

  // Reorder the compared results and omit the East measure.
  const kitAfter = skill("kit", "Lint Kit", [
    { source: "North", label: "Rating", value: 4, max: 5 },
    { source: "South", label: "Rating", value: 82, max: 100 },
  ]);
  const proAfter = skill("pro", "Lint Kit Pro", [
    { source: "North", label: "Rating", value: 3, max: 5 },
    { source: "South", label: "Rating", value: 91, max: 100 },
  ]);
  const afterView = resultScoreComparisonView(
    [proAfter, kitAfter],
    [proAfter.id, kitAfter.id],
  );
  const after = {
    nodes: afterView.body,
    tables: [
      {
        rowIds: [
          "header",
          "measure:north:rating:5",
          "measure:south:rating:100",
        ],
        columnIds: ["col:measure", "result:pro", "result:kit"],
      },
    ],
  };

  const report = compareDynamicTableOrientation(before, after);
  assert.equal(report.ok, true);
  assert.deepEqual(report.problems, []);
  assert.equal(report.retainedCount, 4);
  assert.equal(report.matchedMeaningCount, 4);

  // Empty comparison result (colspan placeholder row) stays valid.
  const emptyView = resultScoreComparisonView(
    [
      skill("kit", "Lint Kit", [
        { source: "North", label: "Rating", value: 4, max: 5 },
      ]),
      skill("pro", "Lint Kit Pro", [
        { source: "South", label: "Rating", value: 91, max: 100 },
      ]),
    ],
    ["kit", "pro"],
  );
  const empty = {
    nodes: emptyView.body,
    tables: [
      {
        rowIds: ["header", "empty-row"],
        columnIds: ["col:measure", "result:kit", "result:pro"],
      },
    ],
  };
  const emptyReport = compareDynamicTableOrientation(before, empty);
  assert.equal(emptyReport.ok, true);
  assert.equal(emptyReport.retainedCount, 0);
  assert.deepEqual(emptyReport.problems, []);
});

test("real withdrawal version transition table keeps orientation when revisions reorder", () => {
  const now = new Date("2026-12-30T12:00:00Z");
  const beforeData = withdrawalVersionTransitionTable({
    belt: "lint-belt",
    currentVersion: "1.0.0",
    availableVersions: ["1.1.0", "2.0.0"],
    saved: null,
    now,
    maxAgeMs: 60_000,
  });
  const afterData = withdrawalVersionTransitionTable({
    belt: "lint-belt",
    currentVersion: "2.0.0",
    availableVersions: ["1.0.0"],
    saved: null,
    now,
    maxAgeMs: 60_000,
  });

  const before = {
    nodes: beforeData.view.body,
    tables: [
      {
        rowIds: ["header", ...beforeData.rows.map((r) => `ver:${r.version}`)],
        columnIds: ["col:version", "col:notice", "col:checked"],
      },
    ],
  };
  const after = {
    nodes: afterData.view.body,
    tables: [
      {
        rowIds: ["header", ...afterData.rows.map((r) => `ver:${r.version}`)],
        columnIds: ["col:version", "col:notice", "col:checked"],
      },
    ],
  };

  const report = compareDynamicTableOrientation(before, after);
  assert.equal(report.ok, true);
  assert.deepEqual(report.problems, []);
  assert.equal(report.retainedCount, 4);
  assert.equal(report.matchedMeaningCount, 4);
});

test("flags cells whose header reference still resolves but now names another measure or version", () => {
  const beforeTree = [
    el(
      "table",
      {},
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", { id: "col-measure", scope: "col" }, "Measure"),
          el("th", { id: "col-v1", scope: "col" }, "v1.0"),
          el("th", { id: "col-v2", scope: "col" }, "v2.0"),
          el("th", { id: "col-v3", scope: "col" }, "v3.0"),
        ),
      ),
      el(
        "tbody",
        {},
        el(
          "tr",
          {},
          el("th", { id: "row-rating", scope: "row" }, "Rating"),
          el("td", { headers: "row-rating col-v1" }, "4/5"),
          el("td", { headers: "row-rating col-v2" }, "5/5"),
          el("td", { headers: "row-rating col-v3" }, "3/5"),
        ),
      ),
    ),
  ];

  // After refresh, v2.0 is omitted, and the v3.0 cell mistakenly still points
  // to col-v1 (which resolves to a valid nonempty th, passing static checks).
  const afterTree = [
    el(
      "table",
      {},
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", { id: "col-measure", scope: "col" }, "Measure"),
          el("th", { id: "col-v1", scope: "col" }, "v1.0"),
          el("th", { id: "col-v3", scope: "col" }, "v3.0"),
        ),
      ),
      el(
        "tbody",
        {},
        el(
          "tr",
          {},
          el("th", { id: "row-rating", scope: "row" }, "Rating"),
          el("td", { headers: "row-rating col-v1" }, "4/5"),
          el("td", { headers: "row-rating col-v1" }, "3/5"),
        ),
      ),
    ),
  ];

  // The existing static check sees only resolving references.
  assert.deepEqual(pickerTableHeaderProblems(beforeTree), []);
  assert.deepEqual(pickerTableHeaderProblems(afterTree), []);

  const before = {
    nodes: beforeTree,
    tables: [
      {
        rowIds: ["header", "measure:rating"],
        columnIds: ["col:measure", "ver:1", "ver:2", "ver:3"],
      },
    ],
  };
  const after = {
    nodes: afterTree,
    tables: [
      {
        rowIds: ["header", "measure:rating"],
        columnIds: ["col:measure", "ver:1", "ver:3"],
      },
    ],
  };

  const report = compareDynamicTableOrientation(before, after);
  assert.equal(report.ok, false);
  const kinds = report.problems.map((p) => p.kind);
  assert.ok(kinds.includes("header-identity-mismatch"));
  assert.ok(kinds.includes("header-meaning-drift"));
  assert.match(
    report.problems.map((p) => p.message).join("\n"),
    /ver:3.*ver:1|col-v1/,
  );

  const companionProblems = pickerDynamicTableOrientationProblems(
    before,
    after,
  );
  assert.ok(companionProblems.length >= 2);
  assert.ok(companionProblems.every((p) => p.rule === "table-header"));
});

test("flags drift when repeated visible labels swap identities behind valid references", () => {
  const makeTable = (secondHeaderId, secondCellHeaders) => [
    el(
      "table",
      {},
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", { id: "c0", scope: "col" }, "Measure"),
          el("th", { id: "c1", scope: "col" }, "Score"),
          el("th", { id: secondHeaderId, scope: "col" }, "Score"),
        ),
      ),
      el(
        "tbody",
        {},
        el(
          "tr",
          {},
          el("th", { id: "r1", scope: "row" }, "Rating"),
          el("td", { headers: "r1 c1" }, "4"),
          el("td", { headers: secondCellHeaders }, "9"),
        ),
      ),
    ),
  ];

  const beforeTree = makeTable("c2", "r1 c2");
  // Same visible text ("Score"), valid header reference ("c1"), wrong column identity.
  const afterTree = makeTable("c2", "r1 c1");

  assert.deepEqual(pickerTableHeaderProblems(afterTree), []);

  const before = {
    nodes: beforeTree,
    tables: [
      {
        rowIds: ["header", "measure:rating"],
        columnIds: ["col:measure", "source:north", "source:south"],
      },
    ],
  };
  const after = {
    nodes: afterTree,
    tables: [
      {
        rowIds: ["header", "measure:rating"],
        columnIds: ["col:measure", "source:north", "source:south"],
      },
    ],
  };

  const report = compareDynamicTableOrientation(before, after);
  assert.equal(report.ok, false);
  const drift = report.problems.find((p) => p.kind === "header-meaning-drift");
  assert.ok(drift !== undefined);
  assert.match(drift.message, /visible header labels look identical/);
});

test("flags deliberately misassociated row header reference even when it resolves", () => {
  const beforeTree = [
    el(
      "table",
      {},
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", { id: "h-m", scope: "col" }, "Measure"),
          el("th", { id: "h-v", scope: "col" }, "Value"),
        ),
      ),
      el(
        "tbody",
        {},
        el(
          "tr",
          {},
          el("th", { id: "r-a", scope: "row" }, "Rating"),
          el("td", { headers: "r-a h-v" }, "4"),
        ),
        el(
          "tr",
          {},
          el("th", { id: "r-b", scope: "row" }, "Votes"),
          el("td", { headers: "r-b h-v" }, "12"),
        ),
      ),
    ),
  ];

  // Row b's cell mistakenly points to row a's valid header id.
  const afterTree = [
    el(
      "table",
      {},
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", { id: "h-m", scope: "col" }, "Measure"),
          el("th", { id: "h-v", scope: "col" }, "Value"),
        ),
      ),
      el(
        "tbody",
        {},
        el(
          "tr",
          {},
          el("th", { id: "r-a", scope: "row" }, "Rating"),
          el("td", { headers: "r-a h-v" }, "4"),
        ),
        el(
          "tr",
          {},
          el("th", { id: "r-b", scope: "row" }, "Votes"),
          el("td", { headers: "r-a h-v" }, "12"),
        ),
      ),
    ),
  ];

  assert.deepEqual(pickerTableHeaderProblems(afterTree), []);

  const identity = {
    rowIds: ["header", "measure:rating", "measure:votes"],
    columnIds: ["col:measure", "col:value"],
  };
  const report = compareDynamicTableOrientation(
    { nodes: beforeTree, tables: [identity] },
    { nodes: afterTree, tables: [identity] },
  );
  assert.equal(report.ok, false);
  assert.ok(report.problems.some((p) => p.kind === "header-identity-mismatch"));
  assert.ok(report.problems.some((p) => p.kind === "header-meaning-drift"));
});

test("valid controls keep the same keyboard reading order and row/column meaning after refresh", () => {
  const before = coverageSnapshot(["alpha", "beta", "zulu"]);
  const after = coverageSnapshot(["alpha", "zulu"]);

  const report = compareDynamicTableOrientation(
    before.snapshot,
    after.snapshot,
  );
  assert.equal(report.ok, true);
  assert.deepEqual(report.problems, []);
  assert.equal(report.retainedCount, 6);
  assert.equal(report.matchedMeaningCount, 6);

  const beforeOrder = checkKeyboardReadingOrder(before.view);
  const afterOrder = checkKeyboardReadingOrder(after.view);
  assert.equal(beforeOrder.matchesDocumentOrder, true);
  assert.equal(afterOrder.matchesDocumentOrder, true);

  const beforeOrientations = extractTableCellOrientations(before.snapshot);
  const afterOrientations = extractTableCellOrientations(after.snapshot);
  for (const cell of afterOrientations) {
    const previous = beforeOrientations.find(
      (candidate) =>
        candidate.rowId === cell.rowId && candidate.columnId === cell.columnId,
    );
    assert.ok(previous !== undefined);
    assert.deepEqual(cell.rowHeaderIds, previous.rowHeaderIds);
    assert.deepEqual(cell.columnHeaderIds, previous.columnHeaderIds);
  }

  // Positive tabindex breaks keyboard reading order independently of header orientation.
  const reordered = coverageSnapshot(["alpha", "zulu"]);
  button(tableBody(reordered.view).children[1].children[1]).attrs.tabindex =
    "1";
  const orderReport = checkKeyboardReadingOrder(reordered.view);
  assert.equal(orderReport.matchesDocumentOrder, false);
  assert.equal(orderReport.hasPositiveTabindex, true);
});

test("rejects missing, mismatched, and duplicate fixture identities and propagates static header errors", () => {
  const validTree = [
    el(
      "table",
      {},
      el("tr", {}, el("th", {}, "Name"), el("th", {}, "Value")),
      el("tr", {}, el("th", {}, "First"), el("td", {}, "One")),
    ),
  ];

  const missingIdentity = compareDynamicTableOrientation(
    { nodes: validTree, tables: [] },
    { nodes: validTree, tables: [] },
  );
  assert.equal(missingIdentity.ok, false);
  assert.ok(
    missingIdentity.problems.every((p) => p.kind === "missing-identity"),
  );

  const duplicateIdentity = compareDynamicTableOrientation(
    {
      nodes: validTree,
      tables: [{ rowIds: ["same", "same"], columnIds: ["c1", "c2"] }],
    },
    {
      nodes: validTree,
      tables: [{ rowIds: ["header", "r1"], columnIds: ["c1", "c1"] }],
    },
  );
  assert.equal(duplicateIdentity.ok, false);
  assert.ok(
    duplicateIdentity.problems.some((p) => p.kind === "duplicate-identity"),
  );

  const staticBad = [
    el(
      "table",
      {},
      el("tr", {}, el("th", { id: "ok" }, "Name")),
      el("tr", {}, el("td", { headers: "missing" }, "Value")),
    ),
  ];
  const staticReport = compareDynamicTableOrientation(
    {
      nodes: staticBad,
      tables: [{ rowIds: ["header", "r1"], columnIds: ["c1"] }],
    },
    {
      nodes: staticBad,
      tables: [{ rowIds: ["header", "r1"], columnIds: ["c1"] }],
    },
  );
  assert.equal(staticReport.ok, false);
  assert.ok(staticReport.problems.some((p) => p.kind === "static-header"));
});
