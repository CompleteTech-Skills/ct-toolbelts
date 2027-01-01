import assert from "node:assert/strict";
import test from "node:test";
import { el } from "../packages/picker/src/picker-view.ts";
import { pickerAccessibleNameCycleAudit } from "../packages/picker/src/picker-accessible-name-cycles.ts";

function expectCaptionProblem(nodes, control, visibleText, accessibleName) {
  assert.deepEqual(pickerAccessibleNameCycleAudit(nodes), [
    {
      rule: "unreachable-visible-caption",
      control,
      visibleText,
      accessibleName,
    },
  ]);
}

test("search control reports a replaced visible caption and accepts the repaired name", () => {
  const search = (name) => [
    el("span", { id: "search-label" }, name),
    el(
      "input",
      { id: "search-query", "aria-labelledby": "search-label" },
      "Find belts",
    ),
  ];
  expectCaptionProblem(
    search("Search catalog"),
    "input#search-query",
    "Find belts",
    "Search catalog",
  );
  assert.deepEqual(
    pickerAccessibleNameCycleAudit(search("Find belts in catalog")),
    [],
  );
});

test("filter control reports a replaced visible caption and accepts the repaired name", () => {
  const filter = (label) => [
    el("span", { id: "filter-name" }, label),
    el(
      "button",
      { id: "filter-button", "aria-labelledby": "filter-name" },
      "Filter by task",
    ),
  ];
  expectCaptionProblem(
    filter("Filter categories"),
    "button#filter-button",
    "Filter by task",
    "Filter categories",
  );
  assert.deepEqual(
    pickerAccessibleNameCycleAudit(filter("Filter by task")),
    [],
  );
});

test("warning action reports a replaced visible caption and accepts the repaired name", () => {
  const warning = (label) => [
    el("span", { id: "warning-label" }, label),
    el(
      "button",
      { id: "warning-action", "aria-labelledby": "warning-label" },
      "Review warning",
    ),
  ];
  expectCaptionProblem(
    warning("Dismiss notice"),
    "button#warning-action",
    "Review warning",
    "Dismiss notice",
  );
  assert.deepEqual(
    pickerAccessibleNameCycleAudit(warning("Review warning")),
    [],
  );
});

test("uses ordered, repeated label parts, including directly referenced hidden text", () => {
  const nodes = [
    el("span", { id: "verb", hidden: true }, "Choose"),
    el("span", { id: "item" }, "belt"),
    el(
      "button",
      { id: "valid", "aria-labelledby": "verb item verb" },
      "Choose belt",
    ),
  ];
  assert.deepEqual(pickerAccessibleNameCycleAudit(nodes), []);

  expectCaptionProblem(
    [
      el("span", { id: "verb", hidden: true }, "Choose"),
      el("span", { id: "item" }, "belt"),
      el(
        "button",
        { id: "wrong", "aria-labelledby": "verb item verb" },
        "Delete belt",
      ),
    ],
    "button#wrong",
    "Delete belt",
    "Choose belt Choose",
  );
});

test("self-reference uses its usable fallback and a two-node cycle terminates", () => {
  expectCaptionProblem(
    [
      el(
        "button",
        { id: "save", "aria-labelledby": "save", "aria-label": "Remove" },
        "Save",
      ),
    ],
    "button#save",
    "Save",
    "Remove",
  );

  expectCaptionProblem(
    [
      el("span", { id: "first", "aria-labelledby": "second" }, "Archive"),
      el("span", { id: "second", "aria-labelledby": "first" }, "entry"),
      el(
        "button",
        { id: "cycle-control", "aria-labelledby": "first" },
        "Delete entry",
      ),
    ],
    "button#cycle-control",
    "Delete entry",
    "Archive",
  );
});
