import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  auditExternalFormControls,
  resolveFormControlOwnership,
} from "../packages/picker/src/picker-external-form-controls.ts";
import { actionForm, el } from "../packages/picker/src/picker-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

const view = (...body) => ({
  title: "Radio Form Ownership",
  body,
  announcement: null,
});

const radio = (attrs, label) =>
  el("label", {}, label, el("input", { type: "radio", ...attrs }));

const SAMPLE_ROWS = [
  {
    id: "skill:lint-check",
    kind: "skill",
    name: "Lint Check",
    description: "Checks repository lint rules.",
    provider: "Example Org",
    sources: ["local", "registry"],
    trust: "verified",
    scores: [{ source: "registry", label: "fit", value: 9, max: 10 }],
  },
  {
    id: "belt:web-release",
    kind: "belt",
    name: "Web Release Belt",
    description: "Release checklist belt.",
    provider: "Example Org",
    sources: ["registry"],
    trust: "verified",
    scores: [],
  },
  {
    id: "tool:link-audit",
    kind: "tool",
    name: "Link Audit",
    description: "Audits outbound links.",
    provider: "Example Org",
    sources: ["local"],
    trust: "local",
    scores: [],
  },
];

const BELT_ONLY_ROWS = [
  {
    id: "belt:docs-check",
    kind: "belt",
    name: "Docs Check Belt",
    description: "Documentation check belt.",
    provider: "Example Org",
    sources: ["local"],
    trust: "local",
    scores: [],
  },
];

test("identical radio names in separate forms are grouped independently", () => {
  const valid = view(
    el(
      "form",
      { id: "first-form" },
      el(
        "fieldset",
        {},
        el("legend", {}, "First choice"),
        radio({ name: "choice", value: "a" }, "Alpha"),
        radio({ name: "choice", value: "b" }, "Beta"),
      ),
    ),
    el(
      "form",
      { id: "second-form" },
      el(
        "fieldset",
        {},
        el("legend", {}, "Second choice"),
        radio({ name: "choice", value: "x" }, "X-ray"),
        radio({ name: "choice", value: "y" }, "Yankee"),
      ),
    ),
  );
  assert.deepEqual(accessibilityProblems(valid), []);
  assert.deepEqual(auditExternalFormControls(valid), []);

  const oneUnfielded = view(
    el(
      "form",
      { id: "first-form" },
      el(
        "fieldset",
        {},
        el("legend", {}, "First choice"),
        radio({ name: "choice", value: "a" }, "Alpha"),
      ),
    ),
    el(
      "form",
      { id: "second-form" },
      radio({ name: "choice", value: "x" }, "X-ray"),
      radio({ name: "choice", value: "y" }, "Yankee"),
    ),
  );
  assert.deepEqual(
    accessibilityProblems(oneUnfielded).map((problem) => problem.rule),
    ["group"],
  );
});

test("one outlying radio tied back to its form must share a fieldset and readable legend", () => {
  const split = view(
    el(
      "form",
      { id: "plan-form" },
      el(
        "fieldset",
        {},
        el("legend", {}, "Plan"),
        radio({ name: "plan", value: "free" }, "Free"),
        radio({ name: "plan", value: "team" }, "Team"),
      ),
    ),
    radio(
      { id: "outlying-plan", name: "plan", value: "custom", form: "plan-form" },
      "Custom",
    ),
  );
  const splitProblems = accessibilityProblems(split);
  assert.deepEqual(
    splitProblems.map((problem) => problem.rule),
    ["group"],
  );
  assert.match(splitProblems[0].message, /Radio group "plan"/);
  assert.deepEqual(auditExternalFormControls(split), []);

  const sharedFieldset = view(
    el(
      "fieldset",
      {},
      el("legend", {}, "Plan"),
      el(
        "form",
        { id: "plan-form" },
        radio({ name: "plan", value: "free" }, "Free"),
        radio({ name: "plan", value: "team" }, "Team"),
      ),
      radio(
        {
          id: "outlying-plan",
          name: "plan",
          value: "custom",
          FORM: "plan-form",
        },
        "Custom",
      ),
    ),
  );
  assert.deepEqual(accessibilityProblems(sharedFieldset), []);
  assert.deepEqual(auditExternalFormControls(sharedFieldset), []);
});

test("control reassigned from its ancestor form joins the target form's group", () => {
  const reassignedIntoOtherGroup = view(
    el(
      "form",
      { id: "form-a" },
      el(
        "fieldset",
        {},
        el("legend", {}, "Group A"),
        radio({ id: "a1", name: "scope", value: "a1" }, "A1"),
        radio(
          { id: "a2-to-b", name: "scope", value: "a2", form: "form-b" },
          "A2 moved to B",
        ),
      ),
    ),
    el(
      "form",
      { id: "form-b" },
      el(
        "fieldset",
        {},
        el("legend", {}, "Group B"),
        radio({ id: "b1", name: "scope", value: "b1" }, "B1"),
      ),
    ),
  );
  const problems = accessibilityProblems(reassignedIntoOtherGroup);
  assert.deepEqual(
    problems.map((problem) => problem.rule),
    ["group"],
  );
  assert.match(problems[0].message, /Radio group "scope"/);
  assert.deepEqual(auditExternalFormControls(reassignedIntoOtherGroup), []);

  const adjacentSplitNoFieldset = view(
    el(
      "form",
      { id: "form-a" },
      radio({ id: "stay", name: "mode", value: "stay" }, "Stay"),
      radio(
        { id: "move", name: "mode", value: "move", form: "form-b" },
        "Move",
      ),
    ),
    el("form", { id: "form-b" }),
  );
  assert.deepEqual(
    accessibilityProblems(adjacentSplitNoFieldset).map(
      (problem) => problem.rule,
    ),
    ["group", "group"],
  );

  const ownership = resolveFormControlOwnership(reassignedIntoOtherGroup);
  assert.equal(ownership.problems.length, 0);
  assert.equal(ownership.associations.length, 1);
  assert.equal(ownership.associations[0].controlId, "a2-to-b");
  assert.equal(ownership.associations[0].targetId, "form-b");
  assert.equal(ownership.associations[0].external, true);
});

test("re-rendering without a referenced form reports missing-target and avoids fallback to ancestor form", () => {
  const beforeRender = view(
    el("form", { id: "choice-form" }),
    el(
      "fieldset",
      {},
      el("legend", {}, "Format"),
      radio(
        { id: "fmt-json", name: "format", value: "json", form: "choice-form" },
        "JSON",
      ),
      radio(
        { id: "fmt-yaml", name: "format", value: "yaml", form: "choice-form" },
        "YAML",
      ),
    ),
  );
  assert.deepEqual(accessibilityProblems(beforeRender), []);

  const afterFormRemoved = view(
    el(
      "fieldset",
      {},
      el("legend", {}, "Format"),
      radio(
        { id: "fmt-json", name: "format", value: "json", form: "choice-form" },
        "JSON",
      ),
      radio(
        { id: "fmt-yaml", name: "format", value: "yaml", form: "choice-form" },
        "YAML",
      ),
    ),
  );
  const removedAudit = auditExternalFormControls(afterFormRemoved);
  assert.deepEqual(
    removedAudit.map((problem) => problem.kind),
    ["missing-target", "missing-target"],
  );
  const removedA11y = accessibilityProblems(afterFormRemoved);
  assert.deepEqual(
    removedA11y.map((problem) => problem.rule),
    ["reference", "reference"],
  );
  for (const problem of removedA11y) {
    assert.match(problem.message, /missing form target "choice-form"/);
  }

  const noFallbackToAncestor = view(
    el(
      "form",
      { id: "outer-form" },
      radio({ id: "outer-r", name: "pick", value: "outer" }, "Outer"),
      radio(
        { id: "orphan-r", name: "pick", value: "orphan", form: "gone-form" },
        "Orphan",
      ),
    ),
  );
  const orphanProblems = accessibilityProblems(noFallbackToAncestor);
  assert.deepEqual(
    orphanProblems.map((problem) => problem.rule),
    ["group", "group", "reference"],
  );
  assert.match(orphanProblems[2].message, /missing form target "gone-form"/);
});

test("keeps missing, duplicate, and non-form target diagnostics distinct", () => {
  const mixed = view(
    el(
      "fieldset",
      {},
      el("legend", {}, "Targets"),
      radio(
        { id: "r-missing", name: "m", value: "1", form: "no-such-form" },
        "Missing",
      ),
      radio({ id: "r-empty", name: "e", value: "1", form: "" }, "Empty"),
      radio({ id: "r-bool", name: "b", value: "1", form: true }, "Boolean"),
      radio(
        { id: "r-dup", name: "d", value: "1", form: "dup-target" },
        "Duplicate",
      ),
      radio(
        { id: "r-nonform", name: "n", value: "1", form: "not-a-form" },
        "Non-form",
      ),
    ),
    el("form", { id: "dup-target" }),
    el("div", { id: "dup-target" }),
    el("section", { id: "not-a-form" }),
  );

  const formProblems = auditExternalFormControls(mixed);
  assert.deepEqual(
    formProblems.map((problem) => problem.kind),
    [
      "missing-target",
      "missing-target",
      "missing-target",
      "duplicate-target",
      "non-form-target",
    ],
  );

  const a11yProblems = accessibilityProblems(mixed);
  const refMessages = a11yProblems
    .filter((problem) => problem.rule === "reference")
    .map((problem) => problem.message);
  assert.equal(refMessages.length, 5);
  assert.match(refMessages[0], /missing form target "no-such-form"/);
  assert.match(refMessages[1], /missing form target \(empty\)/);
  assert.match(refMessages[2], /missing form target \(empty\)/);
  assert.match(refMessages[3], /duplicate target ID "dup-target"/);
  assert.match(refMessages[4], /on a <section> element, not a <form>/);
});

test("requires a readable legend on the shared fieldset", () => {
  const emptyLegend = view(
    el(
      "form",
      { id: "f" },
      el(
        "fieldset",
        {},
        el("legend", {}, "   "),
        radio({ name: "size", value: "s" }, "Small"),
        radio({ name: "size", value: "l" }, "Large"),
      ),
    ),
  );
  assert.deepEqual(
    accessibilityProblems(emptyLegend).map((problem) => problem.rule),
    ["group"],
  );
});

test("ordinary picker views produce no spurious radio group or form reference warnings", () => {
  const views = [
    searchView({
      state: "results",
      text: "check",
      rows: SAMPLE_ROWS,
      skipped: [],
      selectedIds: ["skill:lint-check"],
    }),
    searchView({
      state: "results",
      text: "check",
      rows: SAMPLE_ROWS,
      skipped: [{ source: "remote-index", reason: "timeout" }],
      selectedIds: ["tool:link-audit"],
    }),
    searchView({
      state: "offline",
      text: "check",
      rows: SAMPLE_ROWS,
      skipped: [{ source: "remote-index", reason: "offline" }],
      selectedIds: [],
    }),
    searchView({
      state: "results",
      text: "belt",
      rows: BELT_ONLY_ROWS,
      skipped: [],
      selectedIds: [],
    }),
    view(
      actionForm(
        "save",
        { name: "demo" },
        el("button", { type: "submit" }, "Save"),
      ),
    ),
  ];

  for (const candidate of views) {
    const problems = accessibilityProblems(candidate);
    assert.deepEqual(
      problems.filter(
        (problem) => problem.rule === "group" || problem.rule === "reference",
      ),
      [],
    );
    assert.deepEqual(auditExternalFormControls(candidate), []);
  }
});
