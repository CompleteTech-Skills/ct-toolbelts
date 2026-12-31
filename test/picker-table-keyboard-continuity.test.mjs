import test from "node:test";
import assert from "node:assert/strict";
import { pickerTableHeaderProblems } from "../packages/picker/src/picker-accessible-table-headers.ts";
import {
  checkKeyboardReadingOrder,
  keyboardReadingOrderProblems,
} from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { pickerSourceScoreCoverageView } from "../packages/picker/src/picker-source-score-coverage.ts";

function tableBody(view) {
  const table = view.body[0].children.find((node) => node.tag === "table");
  return table.children.find((node) => node.tag === "tbody");
}

function button(cell) {
  const form = cell.children.find((node) => node.tag === "form");
  return form.children.find((node) => node.tag === "button");
}

function coverage(sources) {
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
  assert.deepEqual(
    rows.map(({ children: [header] }) => [
      header.tag,
      header.attrs.scope,
      ...header.children,
    ]),
    sources.map((source) => ["th", "row", source]),
  );
  for (const row of rows) {
    const [header, listed] = row.children;
    const [source] = header.children;
    header.attrs.id = `source-${source}`;
    listed.attrs.headers = header.attrs.id;
    assert.deepEqual(button(listed).children, ["1"]);
  }
  button(rows[0].children[3]).attrs.disabled = true;
  // Document order includes the disabled button and any rows later hidden.
  assert.deepEqual(
    rows.flatMap(({ children: [, listed, , unscored] }) => [
      button(listed).attrs.id,
      button(unscored).attrs.id,
    ]),
    sources.flatMap((source) => [
      `coverage-${source}-listed`,
      `coverage-${source}-unscored`,
    ]),
  );
  return view;
}

function refreshedCoverage() {
  const view = coverage(["alpha", "beta", "zulu"]);
  tableBody(view).children[1].attrs.hidden = true;
  return view;
}

// The reading-order checker walks descendants of hidden rows. Model the
// visible rows separately, keeping disabled controls for the checker to handle.
function visibleRows(view) {
  const visible = structuredClone(view);
  const body = tableBody(visible);
  body.children = body.children.filter((row) => !row.attrs.hidden);
  return visible;
}

const ids = (controls) => controls.map((control) => control.id);

function assertOrder(view, expected) {
  assert.deepEqual(keyboardReadingOrderProblems(view), []);
  const report = checkKeyboardReadingOrder(view);
  assert.equal(report.matchesDocumentOrder, true);
  assert.equal(report.firstDivergence, null);
  assert.equal(report.hasPositiveTabindex, false);
  assert.deepEqual(ids(report.documentOrder), expected);
  assert.deepEqual(ids(report.keyboardOrder), expected);
  return report;
}

const remaining = [
  "coverage-alpha-listed",
  "coverage-zulu-listed",
  "coverage-zulu-unscored",
];

test("equal count buttons keep their row context and order when refresh hides beta and removes echo", () => {
  const before = coverage(["alpha", "beta", "echo", "zulu"]);
  const after = refreshedCoverage();
  for (const view of [before, after]) {
    assert.deepEqual(pickerTableHeaderProblems(view.body), []);
    assert.deepEqual(keyboardReadingOrderProblems(view), []);
  }
  const initial = assertOrder(before, [
    "coverage-alpha-listed",
    "coverage-beta-listed",
    "coverage-beta-unscored",
    "coverage-echo-listed",
    "coverage-echo-unscored",
    "coverage-zulu-listed",
    "coverage-zulu-unscored",
  ]);
  const refreshed = assertOrder(visibleRows(after), remaining);
  const identity = ({ id, label }) => [id, label];
  assert.deepEqual(
    refreshed.keyboardOrder.map(identity),
    initial.keyboardOrder
      .filter(({ id }) => remaining.includes(id))
      .map(identity),
  );
  assert.deepEqual(
    refreshed.keyboardOrder.map(({ label }) => label),
    [
      "Show 1 listed result for alpha",
      "Show 1 listed result for zulu",
      "Show 1 result listed by zulu with no published score",
    ],
  );
});

test("a stale header reference affects only the table diagnostic", () => {
  for (const missing of ["source-echo", "source-beta"]) {
    const view = refreshedCoverage();
    const zulu = tableBody(view).children[2];
    zulu.children[1].attrs.headers = missing;
    const problems = pickerTableHeaderProblems(view.body);
    assert.deepEqual(
      problems.map(({ rule }) => rule),
      ["table-header"],
    );
    assert.match(problems[0].message, /table 1, row 3, cell 2/);
    assert.ok(problems[0].message.includes(missing));
    assert.deepEqual(keyboardReadingOrderProblems(view), []);
    assertOrder(visibleRows(view), remaining);
  }
});

test("a positive tabindex on the later count button affects only keyboard order", () => {
  const view = refreshedCoverage();
  const zulu = tableBody(view).children[2];
  button(zulu.children[1]).attrs.tabindex = "1";
  assert.deepEqual(pickerTableHeaderProblems(view.body), []);
  const report = checkKeyboardReadingOrder(visibleRows(view));
  assert.equal(report.matchesDocumentOrder, false);
  assert.equal(report.hasPositiveTabindex, true);
  assert.deepEqual(ids(report.documentOrder), remaining);
  assert.deepEqual(ids(report.keyboardOrder), [
    "coverage-zulu-listed",
    "coverage-alpha-listed",
    "coverage-zulu-unscored",
  ]);
  const divergence = report.firstDivergence;
  assert.equal(divergence.index, 0);
  assert.equal(divergence.expected.id, "coverage-alpha-listed");
  assert.equal(divergence.actual.id, "coverage-zulu-listed");
  assert.deepEqual(keyboardReadingOrderProblems(view), [
    { rule: "keyboard", message: divergence.message },
  ]);
});
