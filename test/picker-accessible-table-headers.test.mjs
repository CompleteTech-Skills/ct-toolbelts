import test from "node:test";
import assert from "node:assert/strict";
import { pickerTableHeaderProblems } from "../packages/picker/src/picker-accessible-table-headers.ts";
import { importReviewView } from "../packages/picker/src/import-review-screen.ts";
import { approvalChoiceExamplesView } from "../packages/picker/src/approval-choice-examples.ts";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { scoreSettingsExampleCalibrationSection } from "../packages/picker/src/score-settings-example-calibration.ts";
import { el } from "../packages/picker/src/picker-view.ts";

test("real picker table layouts have identifiable row and column headings", () => {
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

test("accepts simple row and column headings and empty tables", () => {
  const table = el(
    "table",
    {},
    el("tr", {}, el("th", {}, "Name"), el("th", {}, "Value")),
    el("tr", {}, el("th", {}, "First"), el("td", {}, "One")),
  );
  assert.deepEqual(pickerTableHeaderProblems([table]), []);
  assert.deepEqual(
    pickerTableHeaderProblems([el("table", {}, el("tbody", {}))]),
    [],
  );
});

test("reports missing and empty headings with table and cell locations", () => {
  const table = el(
    "table",
    {},
    el("tr", {}, el("th", {}, "Name"), el("th", {}, "")),
    el("tr", {}, el("td", {}, "first"), el("td", {}, "second")),
  );
  const problems = pickerTableHeaderProblems([table]);
  assert.equal(problems.length, 1);
  assert.match(problems[0].message, /table 1, row 2, cell 2/);
  const missing = pickerTableHeaderProblems([
    el(
      "table",
      {},
      el("tr", {}, el("td", {}, "first"), el("td", {}, "second")),
    ),
  ]);
  assert.equal(missing.length, 2);
  assert.match(missing[0].message, /table 1, row 1, cell 1/);
});

test("explicit headers must resolve to nonempty header cells in the same table", () => {
  const tree = [
    el(
      "table",
      {},
      el(
        "tr",
        {},
        el("th", { id: "good" }, "Heading"),
        el("th", { id: "blank" }, "  "),
      ),
      el(
        "tr",
        {},
        el("td", { headers: "good" }, "valid"),
        el("td", { headers: "blank absent" }, "invalid"),
        el("td", { headers: "outside" }, "other table"),
      ),
    ),
    el("table", {}, el("tr", {}, el("th", { id: "outside" }, "Outside"))),
  ];
  const problems = pickerTableHeaderProblems(tree);
  assert.equal(problems.length, 3);
  assert.match(problems[0].message, /table 1, row 2, cell 2/);
  assert.match(problems[0].message, /blank/);
  assert.match(problems[1].message, /absent/);
  assert.match(problems[2].message, /outside/);
});

test("hidden tables and hidden headings do not supply associations", () => {
  const tree = [
    el("table", { hidden: true }, el("tr", {}, el("td", {}, "ignored"))),
    el(
      "table",
      {},
      el("tr", {}, el("th", { "aria-hidden": "true" }, "Hidden")),
      el("tr", {}, el("td", {}, "visible data")),
    ),
  ];
  const problems = pickerTableHeaderProblems(tree);
  assert.equal(problems.length, 1);
  assert.match(problems[0].message, /table 2, row 2, cell 1/);
});
