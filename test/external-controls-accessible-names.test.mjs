import assert from "node:assert/strict";
import test from "node:test";
import { pickerAccessibleNameReferenceAudit } from "../packages/picker/src/picker-accessible-name-references.ts";
import { inspectExternalFormControls } from "../packages/picker/src/picker-external-form-controls.ts";
import { actionForm, el } from "../packages/picker/src/picker-view.ts";
import { readPicks, searchView } from "../packages/picker/src/search-view.ts";

const view = (...body) => ({
  title: "External Controls and Accessible Names",
  body,
  announcement: null,
});

const makeRow = (id, kind, name, provider = "Example Org") => ({
  id,
  kind,
  name,
  provider,
  sources: ["local"],
  trust: "local",
  scores: [],
});

function transformNodes(nodes, visit) {
  return nodes.flatMap((node) => {
    if (typeof node === "string") return [node];
    const next = visit(node);
    if (next === null) return [];
    const list = Array.isArray(next) ? next : [next];
    return list.map((item) =>
      typeof item === "string"
        ? item
        : { ...item, children: transformNodes(item.children, visit) },
    );
  });
}

function withContextualLabels(renderedView, contextByRowId) {
  const rowIndexById = new Map();

  const body = transformNodes(renderedView.body, (node) => {
    if (node.tag === "li" && typeof node.attrs.id === "string") {
      const match = /^result-(\d+)$/.exec(node.attrs.id);
      if (match) {
        const index = match[1];
        const control = findFirst(
          node.children,
          (child) =>
            (child.tag === "input" && child.attrs.type === "checkbox") ||
            child.tag === "button",
        );
        const rowId =
          control && typeof control.attrs.value === "string"
            ? control.attrs.value
            : findHiddenInputValue(node.children, "belt");
        if (rowId && contextByRowId.has(rowId)) {
          rowIndexById.set(index, rowId);
          return {
            ...node,
            children: [
              el(
                "h4",
                { id: `result-context-${index}` },
                contextByRowId.get(rowId),
              ),
              ...node.children,
            ],
          };
        }
      }
    }

    if (
      node.tag === "input" &&
      node.attrs.type === "checkbox" &&
      typeof node.attrs.id === "string"
    ) {
      const match = /^result-item-(\d+)$/.exec(node.attrs.id);
      if (match && rowIndexById.has(match[1])) {
        const index = match[1];
        return {
          ...node,
          attrs: {
            ...node.attrs,
            "aria-labelledby": `result-context-${index} result-name-${index}`,
          },
        };
      }
    }

    if (
      node.tag === "button" &&
      node.attrs.type === "submit" &&
      typeof node.attrs.id === "string"
    ) {
      const match = /^view-belt-(\d+)$/.exec(node.attrs.id);
      if (match && rowIndexById.has(match[1])) {
        const index = match[1];
        return {
          ...node,
          attrs: {
            ...node.attrs,
            "aria-labelledby": `result-context-${index} result-name-${index}`,
          },
        };
      }
    }

    return node;
  });

  return { ...renderedView, body };
}

function findFirst(nodes, predicate) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) return node;
    const nested = findFirst(node.children, predicate);
    if (nested) return nested;
  }
  return null;
}

function findHiddenInputValue(nodes, name) {
  const input = findFirst(
    nodes,
    (node) =>
      node.tag === "input" &&
      node.attrs.type === "hidden" &&
      node.attrs.name === name &&
      typeof node.attrs.value === "string",
  );
  return input ? input.attrs.value : null;
}

function collectFormsWithControls(nodes) {
  const forms = [];
  const controls = [];

  const visit = (items, enclosingFormIndex) => {
    for (const node of items) {
      if (typeof node === "string") continue;
      const tag = node.tag.toLowerCase();
      if (tag === "form") {
        const index = forms.length;
        forms.push({
          index,
          id: typeof node.attrs.id === "string" ? node.attrs.id : null,
          node,
        });
        visit(node.children, index);
        continue;
      }
      if (tag === "input" || tag === "button") {
        controls.push({ tag, attrs: node.attrs, enclosingFormIndex });
      }
      visit(node.children, enclosingFormIndex);
    }
  };

  visit(nodes, null);
  return { forms, controls };
}

function submittedValuesByForm(nodes) {
  const { forms, controls } = collectFormsWithControls(nodes);
  const formIndexById = new Map();
  for (const form of forms) {
    if (form.id !== null && !formIndexById.has(form.id)) {
      formIndexById.set(form.id, form.index);
    }
  }

  const submissions = forms.map(() => ({}));
  for (const control of controls) {
    if (control.tag !== "input") continue;
    const explicit =
      typeof control.attrs.form === "string" ? control.attrs.form : null;
    const owner =
      explicit !== null
        ? (formIndexById.get(explicit) ?? null)
        : control.enclosingFormIndex;
    if (owner === null) continue;

    const name =
      typeof control.attrs.name === "string" ? control.attrs.name : null;
    if (!name || control.attrs.disabled !== undefined) continue;

    const type =
      typeof control.attrs.type === "string"
        ? control.attrs.type.toLowerCase()
        : "text";
    if (
      (type === "checkbox" || type === "radio") &&
      control.attrs.checked === undefined
    ) {
      continue;
    }

    const value =
      typeof control.attrs.value === "string" ? control.attrs.value : "";
    const target = submissions[owner];
    if (!Object.hasOwn(target, name)) target[name] = [];
    target[name].push(value);
  }

  return { forms, submissions };
}

test("repeated item labels with distinct contextual headings keep valid names and external form ownership", () => {
  const rows = [
    makeRow("skill:lint-alpha", "skill", "Lint Check", "Alpha Team"),
    makeRow("skill:lint-beta", "skill", "Lint Check", "Beta Team"),
    makeRow("belt:release", "belt", "Lint Check", "Release Team"),
  ];
  const contexts = new Map([
    ["skill:lint-alpha", "Workspace A"],
    ["skill:lint-beta", "Workspace B"],
    ["belt:release", "Release Bundle"],
  ]);

  const rendered = withContextualLabels(
    searchView({
      state: "results",
      text: "lint",
      rows,
      skipped: [],
      selectedIds: ["skill:lint-alpha", "skill:lint-beta"],
    }),
    contexts,
  );

  const nameAudit = pickerAccessibleNameReferenceAudit(rendered.body);
  const formAudit = inspectExternalFormControls(rendered);

  assert.deepEqual(nameAudit.problems, []);
  assert.deepEqual(formAudit.problems, []);
  assert.deepEqual(nameAudit.names, [
    { control: "input#result-item-0", name: "Workspace A Lint Check" },
    { control: "input#result-item-1", name: "Workspace B Lint Check" },
    { control: "button#view-belt-2", name: "Release Bundle Lint Check" },
  ]);
  assert.deepEqual(
    formAudit.associations.map((assoc) => ({
      controlId: assoc.controlId,
      controlValue: assoc.controlValue,
      targetId: assoc.targetId,
      external: assoc.external,
    })),
    [
      {
        controlId: "result-item-0",
        controlValue: "skill:lint-alpha",
        targetId: "pick-items-form",
        external: true,
      },
      {
        controlId: "result-item-1",
        controlValue: "skill:lint-beta",
        targetId: "pick-items-form",
        external: true,
      },
    ],
  );

  const { forms, submissions } = submittedValuesByForm(rendered.body);
  const pickForm = forms.find((form) => form.id === "pick-items-form");
  assert.ok(pickForm);
  assert.deepEqual(submissions[pickForm.index], {
    action: ["pick-items"],
    item: ["skill:lint-alpha", "skill:lint-beta"],
  });
  assert.deepEqual(readPicks(submissions[pickForm.index], rows), {
    ok: true,
    ids: ["skill:lint-alpha", "skill:lint-beta"],
  });

  const beltForm = forms.find(
    (form) =>
      submissions[form.index].action?.[0] === "view-belt" &&
      submissions[form.index].belt?.[0] === "belt:release",
  );
  assert.ok(beltForm);
});

test("reordered results page keeps each control named for its visible target and bound to its form", () => {
  const initialRows = [
    makeRow("skill:alpha", "skill", "Check Links"),
    makeRow("belt:suite", "belt", "Check Links"),
    makeRow("tool:beta", "tool", "Check Links"),
  ];
  const reorderedRows = [initialRows[2], initialRows[1], initialRows[0]];
  const contexts = new Map([
    ["skill:alpha", "Docs Skill"],
    ["belt:suite", "QA Belt"],
    ["tool:beta", "CLI Tool"],
  ]);

  const initialView = withContextualLabels(
    searchView({
      state: "results",
      text: "check",
      rows: initialRows,
      skipped: [],
      selectedIds: ["skill:alpha"],
    }),
    contexts,
  );
  const reorderedView = withContextualLabels(
    searchView({
      state: "results",
      text: "check",
      rows: reorderedRows,
      skipped: [],
      selectedIds: ["skill:alpha"],
    }),
    contexts,
  );

  for (const [candidate, rows, expectedNames] of [
    [
      initialView,
      initialRows,
      [
        { control: "input#result-item-0", name: "Docs Skill Check Links" },
        { control: "button#view-belt-1", name: "QA Belt Check Links" },
        { control: "input#result-item-2", name: "CLI Tool Check Links" },
      ],
    ],
    [
      reorderedView,
      reorderedRows,
      [
        { control: "input#result-item-0", name: "CLI Tool Check Links" },
        { control: "button#view-belt-1", name: "QA Belt Check Links" },
        { control: "input#result-item-2", name: "Docs Skill Check Links" },
      ],
    ],
  ]) {
    const nameAudit = pickerAccessibleNameReferenceAudit(candidate.body);
    const formAudit = inspectExternalFormControls(candidate);

    assert.deepEqual(nameAudit.problems, []);
    assert.deepEqual(formAudit.problems, []);
    assert.deepEqual(nameAudit.names, expectedNames);
    assert.equal(formAudit.associations.length, 2);
    assert.ok(
      formAudit.associations.every(
        (assoc) => assoc.external && assoc.targetId === "pick-items-form",
      ),
    );

    const { forms, submissions } = submittedValuesByForm(candidate.body);
    const pickForm = forms.find((form) => form.id === "pick-items-form");
    assert.ok(pickForm);
    assert.deepEqual(readPicks(submissions[pickForm.index], rows), {
      ok: true,
      ids: ["skill:alpha"],
    });
  }
});

test("removed row stays clean when re-rendered and flags the orphaned naming reference when left behind", () => {
  const fullRows = [
    makeRow("skill:keep-one", "skill", "Audit One"),
    makeRow("skill:drop-me", "skill", "Audit Two"),
    makeRow("tool:keep-two", "tool", "Audit Three"),
  ];
  const remainingRows = [fullRows[0], fullRows[2]];
  const contexts = new Map([
    ["skill:keep-one", "Primary"],
    ["skill:drop-me", "Removed"],
    ["tool:keep-two", "Secondary"],
  ]);

  const cleanAfterRemoval = withContextualLabels(
    searchView({
      state: "results",
      text: "audit",
      rows: remainingRows,
      skipped: [],
      selectedIds: ["tool:keep-two"],
    }),
    contexts,
  );
  assert.deepEqual(
    pickerAccessibleNameReferenceAudit(cleanAfterRemoval.body).problems,
    [],
  );
  assert.deepEqual(inspectExternalFormControls(cleanAfterRemoval).problems, []);
  assert.deepEqual(
    pickerAccessibleNameReferenceAudit(cleanAfterRemoval.body).names,
    [
      { control: "input#result-item-0", name: "Primary Audit One" },
      { control: "input#result-item-1", name: "Secondary Audit Three" },
    ],
  );
  const cleanForms = submittedValuesByForm(cleanAfterRemoval.body);
  const cleanPickForm = cleanForms.forms.find(
    (form) => form.id === "pick-items-form",
  );
  assert.ok(cleanPickForm);
  assert.deepEqual(
    readPicks(cleanForms.submissions[cleanPickForm.index], remainingRows),
    { ok: true, ids: ["tool:keep-two"] },
  );

  // Drop row 1's heading while leaving its external checkbox in place.
  const fullWithLabels = withContextualLabels(
    searchView({
      state: "results",
      text: "audit",
      rows: fullRows,
      skipped: [],
      selectedIds: ["skill:keep-one", "skill:drop-me"],
    }),
    contexts,
  );
  const missingHeadingBody = transformNodes(fullWithLabels.body, (node) =>
    node.tag === "h3" && node.attrs.id === "result-name-1" ? null : node,
  );
  const missingHeadingView = { ...fullWithLabels, body: missingHeadingBody };

  const headingNameAudit = pickerAccessibleNameReferenceAudit(
    missingHeadingView.body,
  );
  const headingFormAudit = inspectExternalFormControls(missingHeadingView);
  assert.deepEqual(
    headingNameAudit.problems.map((problem) => problem.rule),
    ["reference"],
  );
  assert.match(headingNameAudit.problems[0].message, /result-name-1/);
  assert.deepEqual(headingFormAudit.problems, []);
  assert.equal(headingFormAudit.associations.length, 3);
});

test("fixture variations isolate missing naming reference from missing form association", () => {
  const buildFixture = ({ labelledBy, formTarget, includeForm = true }) =>
    view(
      el("h3", { id: "row-context" }, "Workspace A"),
      el("h3", { id: "row-heading" }, "Lint Check"),
      el("input", {
        id: "external-pick",
        type: "checkbox",
        name: "item",
        value: "skill:lint",
        form: formTarget,
        "aria-labelledby": labelledBy,
        checked: true,
      }),
      ...(includeForm
        ? [
            {
              ...actionForm(
                "pick-items",
                {},
                el(
                  "button",
                  { type: "submit", id: "submit-picks" },
                  "Choose selected",
                ),
              ),
              attrs: { id: "pick-items-form" },
            },
          ]
        : []),
    );

  // Baseline: both audits pass.
  const valid = buildFixture({
    labelledBy: "row-context row-heading",
    formTarget: "pick-items-form",
  });
  const validNameAudit = pickerAccessibleNameReferenceAudit(valid.body);
  const validFormAudit = inspectExternalFormControls(valid);
  assert.deepEqual(validNameAudit.problems, []);
  assert.deepEqual(validNameAudit.names, [
    { control: "input#external-pick", name: "Workspace A Lint Check" },
  ]);
  assert.deepEqual(validFormAudit.problems, []);
  assert.equal(validFormAudit.associations[0].external, true);

  // Only naming reference is missing.
  const missingNameOnly = buildFixture({
    labelledBy: "row-context missing-heading",
    formTarget: "pick-items-form",
  });
  const missingNameAudit = pickerAccessibleNameReferenceAudit(
    missingNameOnly.body,
  );
  const missingNameFormAudit = inspectExternalFormControls(missingNameOnly);
  assert.deepEqual(
    missingNameAudit.problems.map((p) => p.rule),
    ["reference"],
  );
  assert.match(missingNameAudit.problems[0].message, /missing-heading/);
  assert.deepEqual(missingNameAudit.names, []);
  assert.deepEqual(missingNameFormAudit.problems, []);
  assert.equal(
    missingNameFormAudit.associations[0].targetId,
    "pick-items-form",
  );

  // Only form association is missing (removed form target).
  const missingFormOnly = buildFixture({
    labelledBy: "row-context row-heading",
    formTarget: "missing-form",
  });
  const missingFormNameAudit = pickerAccessibleNameReferenceAudit(
    missingFormOnly.body,
  );
  const missingFormAudit = inspectExternalFormControls(missingFormOnly);
  assert.deepEqual(missingFormNameAudit.problems, []);
  assert.deepEqual(missingFormNameAudit.names, [
    { control: "input#external-pick", name: "Workspace A Lint Check" },
  ]);
  assert.deepEqual(
    missingFormAudit.problems.map((p) => p.kind),
    ["missing-target"],
  );
  assert.equal(missingFormAudit.problems[0].targetId, "missing-form");

  // Form removed completely while external control keeps its heading reference.
  const formRemoved = buildFixture({
    labelledBy: "row-context row-heading",
    formTarget: "pick-items-form",
    includeForm: false,
  });
  assert.deepEqual(
    pickerAccessibleNameReferenceAudit(formRemoved.body).problems,
    [],
  );
  assert.deepEqual(
    inspectExternalFormControls(formRemoved).problems.map((p) => p.kind),
    ["missing-target"],
  );
});

test("both audits isolate their own failure mode when combined on one view tree", () => {
  const mixed = view(
    el("h3", { id: "shared-heading" }, "Shared Heading"),
    el("h3", { id: "shared-heading" }, "Duplicate Heading"),
    el("h3", { id: "unique-heading" }, "Unique Heading"),
    el("section", { id: "not-a-form" }, "Container"),
    el("input", {
      id: "ambiguous-name-valid-form",
      type: "checkbox",
      name: "item",
      value: "skill:one",
      form: "real-form",
      "aria-labelledby": "shared-heading",
    }),
    el("input", {
      id: "valid-name-non-form",
      type: "checkbox",
      name: "item",
      value: "skill:two",
      form: "not-a-form",
      "aria-labelledby": "unique-heading",
    }),
    {
      ...actionForm(
        "pick-items",
        {},
        el("button", { type: "submit" }, "Choose"),
      ),
      attrs: { id: "real-form" },
    },
  );

  const nameAudit = pickerAccessibleNameReferenceAudit(mixed.body);
  const formAudit = inspectExternalFormControls(mixed);

  assert.deepEqual(
    nameAudit.problems.map((p) => p.rule),
    ["reference", "name"],
  );
  assert.match(nameAudit.problems[0].message, /ambiguous id "shared-heading"/);
  assert.deepEqual(nameAudit.names, [
    { control: "input#valid-name-non-form", name: "Unique Heading" },
  ]);

  assert.deepEqual(
    formAudit.problems.map((p) => [p.controlId, p.kind, p.targetId]),
    [["valid-name-non-form", "non-form-target", "not-a-form"]],
  );
});

test("untouched searchView passes both audits and routes actions to intended forms", () => {
  const rows = [
    makeRow("skill:one", "skill", "First Skill"),
    makeRow("belt:one", "belt", "First Belt"),
  ];
  const rendered = searchView({
    state: "results",
    text: "first",
    rows,
    skipped: [],
    selectedIds: ["skill:one"],
  });

  assert.deepEqual(pickerAccessibleNameReferenceAudit(rendered.body), {
    names: [],
    problems: [],
  });
  const formAudit = inspectExternalFormControls(rendered);
  assert.deepEqual(formAudit.problems, []);
  assert.deepEqual(
    formAudit.associations.map((a) => ({
      controlId: a.controlId,
      targetId: a.targetId,
      external: a.external,
    })),
    [
      {
        controlId: "result-item-0",
        targetId: "pick-items-form",
        external: true,
      },
    ],
  );

  const { forms, submissions } = submittedValuesByForm(rendered.body);
  assert.deepEqual(submissions[0], { action: ["search"], text: ["first"] });
  const pickForm = forms.find((form) => form.id === "pick-items-form");
  assert.ok(pickForm);
  assert.deepEqual(readPicks(submissions[pickForm.index], rows), {
    ok: true,
    ids: ["skill:one"],
  });
  const beltForm = forms.find(
    (form) => submissions[form.index].action?.[0] === "view-belt",
  );
  assert.ok(beltForm);
  assert.deepEqual(submissions[beltForm.index], {
    action: ["view-belt"],
    belt: ["belt:one"],
  });
});
