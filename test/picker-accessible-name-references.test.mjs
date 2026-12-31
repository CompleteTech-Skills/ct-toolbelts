import test from "node:test";
import assert from "node:assert/strict";
import {
  pickerAccessibleNameReferenceAudit,
  pickerAccessibleNameReferenceProblems,
} from "../packages/picker/src/picker-accessible-name-references.ts";
import { searchView } from "../packages/picker/src/search-view.ts";
import { el } from "../packages/picker/src/picker-view.ts";

const result = (id, name) => ({
  id,
  kind: "skill",
  name,
  provider: null,
  sources: ["local"],
  trust: "unknown",
  scores: [],
});

test("combines labelled-by references in declared order for actual result controls", () => {
  const rendered = searchView({
    state: "results",
    text: "same",
    rows: [result("one", "Same result"), result("two", "Same result")],
    skipped: [],
  });
  const controls = rendered.body.find(
    (node) => typeof node !== "string" && node.tag === "ol",
  );
  assert.ok(controls);

  const view = [
    el("p", { id: "shared-context" }, el("strong", {}, "Pick"), " result"),
    ...controls.children.map((row, index) =>
      typeof row === "string"
        ? row
        : el("input", {
            type: "checkbox",
            id: `choice-${index}`,
            "aria-labelledby": `shared-context result-name-${index}`,
          }),
    ),
    ...controls.children.flatMap((row) =>
      typeof row === "string"
        ? []
        : row.children.filter(
            (child) => typeof child !== "string" && child.tag === "h3",
          ),
    ),
  ];

  assert.deepEqual(pickerAccessibleNameReferenceProblems(view), []);
});

test("reports unresolved, ambiguous, and empty references with control locations", () => {
  const problems = pickerAccessibleNameReferenceProblems([
    el("span", { id: "duplicate" }, "First"),
    el("span", { id: "duplicate" }, "Second"),
    el("input", {
      id: "filtered-row-choice",
      type: "checkbox",
      "aria-labelledby": "shared-context missing-row-heading",
    }),
    el("span", { id: "shared-context" }, "   "),
    el("button", { "aria-labelledby": "duplicate" }, "Fallback"),
  ]);

  assert.deepEqual(
    problems.map(({ rule, message }) => [rule, message]),
    [
      [
        "reference",
        'input#filtered-row-choice aria-labelledby refers to missing id "missing-row-heading".',
      ],
      [
        "name",
        "input#filtered-row-choice has an empty combined aria-labelledby name.",
      ],
      [
        "reference",
        'button at view/button[5] aria-labelledby refers to ambiguous id "duplicate" (2 matching nodes).',
      ],
      [
        "name",
        "button at view/button[5] has an empty combined aria-labelledby name.",
      ],
    ],
  );
});

test("reports a result heading reference left behind after filtering", () => {
  const rendered = searchView({
    state: "results",
    text: "same",
    rows: [result("filtered", "Same result")],
    skipped: [],
  });
  const withoutFilteredHeading = (nodes) =>
    nodes.flatMap((node) => {
      if (typeof node === "string") return [node];
      if (node.tag === "h3" && node.attrs.id === "result-name-0") return [];
      return [
        el(node.tag, node.attrs, ...withoutFilteredHeading(node.children)),
      ];
    });
  const view = [
    ...withoutFilteredHeading(rendered.body),
    el("span", { id: "shared-context" }, "Select"),
    el("input", {
      id: "filtered-row-choice",
      type: "checkbox",
      "aria-labelledby": "shared-context result-name-0",
    }),
  ];

  assert.deepEqual(
    pickerAccessibleNameReferenceProblems(view).map(({ rule, message }) => [
      rule,
      message,
    ]),
    [
      [
        "reference",
        'input#filtered-row-choice aria-labelledby refers to missing id "result-name-0".',
      ],
    ],
  );
});

test("reads nested text and preserves reordered references", () => {
  const audit = pickerAccessibleNameReferenceAudit([
    el("span", { id: "row" }, el("em", {}, "Export")),
    el("span", { id: "context" }, el("span", {}, "Choose")),
    el("button", { id: "first", "aria-labelledby": "context row" }),
    el("button", { id: "second", "aria-labelledby": "row context" }),
  ]);
  assert.deepEqual(audit.problems, []);
  assert.deepEqual(audit.names, [
    { control: "button#first", name: "Choose Export" },
    { control: "button#second", name: "Export Choose" },
  ]);
});

test("preserves spaces contributed by nested label elements", () => {
  const audit = pickerAccessibleNameReferenceAudit([
    el(
      "span",
      { id: "label" },
      el("em", {}, "Choose "),
      el("strong", {}, "result"),
    ),
    el("button", { "aria-labelledby": "label" }),
  ]);

  assert.deepEqual(audit.problems, []);
  assert.deepEqual(audit.names, [
    { control: "button at view/button[2]", name: "Choose result" },
  ]);
});

test("visible native labels remain valid without ARIA references", () => {
  assert.deepEqual(
    pickerAccessibleNameReferenceProblems([
      el("label", { for: "native-choice" }, "Choose result"),
      el("input", { id: "native-choice", type: "checkbox" }),
      el("label", {}, "Wrapped choice", el("select", {})),
    ]),
    [],
  );
});

test("reports hidden and non-control references as unsupported", () => {
  assert.deepEqual(
    pickerAccessibleNameReferenceProblems([
      el("span", { id: "hidden-label", hidden: true }, "Hidden"),
      el("input", {
        id: "choice",
        type: "checkbox",
        "aria-labelledby": "hidden-label",
      }),
    ]).map(({ rule, message }) => [rule, message]),
    [
      [
        "unsupported",
        'input#choice aria-labelledby references hidden id "hidden-label"; hidden referenced text is not evaluated by this check.',
      ],
    ],
  );
});

test("reports references inside hidden ancestors as unsupported", () => {
  const problems = pickerAccessibleNameReferenceProblems([
    el(
      "div",
      { hidden: true },
      el("span", { id: "hidden-parent-label" }, "Hidden text"),
    ),
    el(
      "div",
      { "aria-hidden": "true" },
      el(
        "span",
        { id: "aria-hidden-parent-label" },
        el("span", { hidden: true }),
      ),
    ),
    el("button", { "aria-labelledby": "hidden-parent-label" }),
    el("button", { "aria-labelledby": "aria-hidden-parent-label" }),
  ]);

  assert.deepEqual(
    problems.map(({ rule, message }) => [rule, message]),
    [
      [
        "unsupported",
        'button at view/button[3] aria-labelledby references hidden id "hidden-parent-label"; hidden referenced text is not evaluated by this check.',
      ],
      [
        "unsupported",
        'button at view/button[4] aria-labelledby references hidden id "aria-hidden-parent-label"; hidden referenced text is not evaluated by this check.',
      ],
    ],
  );
});
