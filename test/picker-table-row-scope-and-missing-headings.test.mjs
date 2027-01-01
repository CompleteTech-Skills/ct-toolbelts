import test from "node:test";
import assert from "node:assert/strict";
import { pickerTableHeaderProblems } from "../packages/picker/src/picker-accessible-table-headers.ts";
import { importReviewView } from "../packages/picker/src/import-review-screen.ts";
import { approvalChoiceExamplesView } from "../packages/picker/src/approval-choice-examples.ts";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { scoreSettingsExampleCalibrationSection } from "../packages/picker/src/score-settings-example-calibration.ts";
import { el } from "../packages/picker/src/picker-view.ts";

test("first-row header with scope=row does not satisfy cells below it", () => {
  const table = el(
    "table",
    {},
    el(
      "tr",
      {},
      el("th", { scope: "row" }, "Item"),
      el("td", {}, "Row-labelled value"),
    ),
    el(
      "tr",
      {},
      el("td", {}, "Orphan below row label"),
      el("td", {}, "Also orphan"),
    ),
  );

  const problems = pickerTableHeaderProblems([table]);
  assert.deepEqual(
    problems.map((problem) => problem.message),
    [
      "table 1, row 2, cell 1 has no identifiable row or column heading.",
      "table 1, row 2, cell 2 has no identifiable row or column heading.",
    ],
  );
});

test("repairing one heading at a time clears diagnostics at exact positions", () => {
  const broken = el(
    "table",
    {},
    el("tr", {}, el("th", { scope: "row" }, "Row A"), el("td", {}, "Cell 1,2")),
    el("tr", {}, el("td", {}, "Cell 2,1"), el("td", {}, "Cell 2,2")),
  );
  assert.deepEqual(
    pickerTableHeaderProblems([broken]).map((p) => p.message),
    [
      "table 1, row 2, cell 1 has no identifiable row or column heading.",
      "table 1, row 2, cell 2 has no identifiable row or column heading.",
    ],
  );

  const colOneFixed = el(
    "table",
    {},
    el("tr", {}, el("th", { scope: "col" }, "Name"), el("td", {}, "Cell 1,2")),
    el("tr", {}, el("td", {}, "Cell 2,1"), el("td", {}, "Cell 2,2")),
  );
  assert.deepEqual(
    pickerTableHeaderProblems([colOneFixed]).map((p) => p.message),
    [
      "table 1, row 1, cell 2 has no identifiable row or column heading.",
      "table 1, row 2, cell 2 has no identifiable row or column heading.",
    ],
  );

  const allFixed = el(
    "table",
    {},
    el(
      "tr",
      {},
      el("th", { scope: "col" }, "Name"),
      el("th", { scope: "col" }, "Value"),
    ),
    el("tr", {}, el("td", {}, "Cell 2,1"), el("td", {}, "Cell 2,2")),
  );
  assert.deepEqual(pickerTableHeaderProblems([allFixed]), []);
});

test("mixed scopes respect declared direction and ignore non-row/col scopes for row-0 fallback", () => {
  const table = el(
    "table",
    {},
    el(
      "tr",
      {},
      el("th", { scope: " ROW " }, "Label"),
      el("th", { scope: " COL " }, "Score"),
      el("th", {}, "Fallback"),
      el("th", { scope: "rowgroup" }, "Group"),
    ),
    el(
      "tr",
      {},
      el("td", {}, "Missing col label under row scope"),
      el("td", {}, "Covered by col scope"),
      el("td", {}, "Covered by unscoped row 0"),
      el("td", {}, "Not covered by rowgroup in row 0"),
    ),
    el(
      "tr",
      {},
      el("th", { scope: "row" }, "Entry"),
      el("td", {}, "Covered by both"),
      el("td", {}, "Covered by both"),
      el("td", {}, "Covered by row scope"),
    ),
  );

  assert.deepEqual(
    pickerTableHeaderProblems([table]).map((problem) => problem.message),
    [
      "table 1, row 2, cell 1 has no identifiable row or column heading.",
      "table 1, row 2, cell 4 has no identifiable row or column heading.",
    ],
  );
});

test("hidden cells do not supply headings or shift visible cell coordinates", () => {
  const table = el(
    "table",
    {},
    el(
      "tr",
      {},
      el("th", { hidden: true, scope: "col" }, "Hidden Col"),
      el("th", { "aria-hidden": "true", scope: "row" }, "Aria Hidden Row"),
      el("th", { style: "display: none" }, "Display None"),
      el("th", { style: "visibility: hidden" }, "Visibility Hidden"),
      el("th", { scope: "row" }, "Visible Row"),
      el("td", {}, "Visible value after row label"),
    ),
    el("tr", {}, el("td", {}, "Below row label"), el("td", {}, "Second")),
  );

  assert.deepEqual(
    pickerTableHeaderProblems([table]).map((problem) => problem.message),
    [
      "table 1, row 2, cell 1 has no identifiable row or column heading.",
      "table 1, row 2, cell 2 has no identifiable row or column heading.",
    ],
  );
});

test("nested tables isolate heading associations and report exact table positions", () => {
  const inner = el(
    "table",
    {},
    el("tr", {}, el("th", { scope: "row" }, "Inner row")),
    el("tr", {}, el("td", {}, "Inner orphan")),
  );
  const outer = el(
    "table",
    {},
    el("tr", {}, el("th", { scope: "col" }, "Outer col"), el("td", {}, inner)),
    el("tr", {}, el("td", {}, "Outer covered"), el("td", {}, "Outer orphan")),
  );

  assert.deepEqual(
    pickerTableHeaderProblems([outer]).map((problem) => problem.message),
    [
      "table 1, row 1, cell 2 has no identifiable row or column heading.",
      "table 1, row 2, cell 2 has no identifiable row or column heading.",
      "table 2, row 2, cell 1 has no identifiable row or column heading.",
    ],
  );
});

test("explicit headers references stay authoritative over implicit scope", () => {
  const table = el(
    "table",
    {},
    el(
      "tr",
      {},
      el("th", { id: "col-a", scope: "col" }, "Column A"),
      el("th", { id: "dup", scope: "col" }, "Dup 1"),
      el("th", { id: "dup", scope: "col" }, "Dup 2"),
      el("th", { id: "row-label", scope: "row" }, "Row Label"),
    ),
    el(
      "tr",
      {},
      el("td", { headers: "missing-id" }, "Bad ref despite col header"),
      el("td", { headers: "dup" }, "Duplicate ref despite col header"),
      el("td", { headers: "  " }, "Empty ref despite col header"),
      el("td", { headers: "row-label" }, "Valid explicit ref"),
    ),
  );
  const other = el(
    "table",
    {},
    el("tr", {}, el("th", { id: "other-h" }, "Other")),
    el("tr", {}, el("td", { headers: "col-a" }, "Cross-table ref")),
  );

  assert.deepEqual(
    pickerTableHeaderProblems([table, other]).map((problem) => problem.message),
    [
      "table 1, row 2, cell 1 references missing-id, which is not one identifiable header cell in this table.",
      "table 1, row 2, cell 2 references dup, which is not one identifiable header cell in this table.",
      "table 1, row 2, cell 3 has an empty headers reference and no identifiable heading.",
      "table 2, row 2, cell 1 references col-a, which is not one identifiable header cell in this table.",
    ],
  );
});

test("long table with missing headings produces exact diagnostics efficiently", () => {
  const rowCount = 400;
  const rows = [
    el("tr", {}, el("th", { scope: "row" }, "Headerless column")),
    ...Array.from({ length: rowCount }, () =>
      el("tr", {}, el("td", {}, "missing")),
    ),
  ];
  const problems = pickerTableHeaderProblems([el("table", {}, ...rows)]);
  assert.equal(problems.length, rowCount);
  assert.equal(
    problems[0].message,
    "table 1, row 2, cell 1 has no identifiable row or column heading.",
  );
  assert.equal(
    problems[rowCount - 1].message,
    `table 1, row ${rowCount + 1}, cell 1 has no identifiable row or column heading.`,
  );
});

test("real picker tables pass the header audit as controls", () => {
  const nonemptyImport = {
    status: "preview",
    belt: { format_version: 1, name: "sample", version: "1.0.0", items: [] },
    text: "synthetic",
    description: null,
    rows: [
      {
        kind: "skill",
        name: "sample",
        provider: "example",
        repo: "github.com/example/sample",
        path: "skills/sample",
        commit: "0".repeat(40),
      },
    ],
  };
  const approval = approvalChoiceExamplesView({
    scope: "belt",
    subjectId: "sample",
    subjectName: "Sample",
  });
  const calibration = scoreSettingsExampleCalibrationSection(
    DEFAULT_SCORE_SETTINGS,
    DEFAULT_SCORE_SETTINGS,
  );

  assert.deepEqual(
    pickerTableHeaderProblems(importReviewView(nonemptyImport).body),
    [],
  );
  assert.deepEqual(pickerTableHeaderProblems([approval]), []);
  assert.deepEqual(pickerTableHeaderProblems([calibration]), []);
});
