import assert from "node:assert/strict";
import test from "node:test";
import { approvalChoiceFields } from "../packages/picker/src/approval-choices.ts";
import { el } from "../packages/picker/src/picker-view.ts";
import { saveQuestionView } from "../packages/picker/src/save-belt-screen.ts";

function elements(node, found = []) {
  if (typeof node === "string") return found;
  found.push(node);
  for (const child of node.children) elements(child, found);
  return found;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join(" ").replace(/\s+/g, " ").trim();
}

function referencedText(root, control, attribute) {
  const byId = new Map();
  for (const node of elements(root)) {
    if (typeof node.attrs.id !== "string") continue;
    byId.set(node.attrs.id, [...(byId.get(node.attrs.id) ?? []), node]);
  }
  const ids = String(control.attrs[attribute] ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const targets = ids.map((id) => {
    const matches = byId.get(id) ?? [];
    assert.equal(
      matches.length,
      1,
      `${attribute} reference ${id} resolves once`,
    );
    return { id, text: textOf(matches[0]) };
  });
  return { ids, text: targets.map((target) => target.text).join(" "), targets };
}

function accessibleName(root, control) {
  const id = control.attrs.id;
  const labels = elements(root).filter(
    (node) =>
      typeof id === "string" && node.tag === "label" && node.attrs.for === id,
  );
  const nestedLabels = elements(root).filter(
    (node) =>
      node.tag === "label" && elements(node).some((child) => child === control),
  );
  const label = labels[0] ?? nestedLabels[0];
  assert.ok(label, `control ${id ?? control.attrs.name} has a label`);
  return textOf({
    ...label,
    children: label.children.filter((child) => child !== control),
  });
}

function namedControl(root, predicate) {
  const control = elements(root).find(predicate);
  assert.ok(control, "expected control is present");
  return {
    control,
    name: accessibleName(root, control),
    description: referencedText(root, control, "aria-describedby"),
  };
}

test("resolves shared and individual descriptions in reference order without changing names", () => {
  const makeRow = (id, errorId, error) =>
    el(
      "div",
      {},
      el("label", { for: id }, `Choose ${id}`),
      el("input", {
        id,
        type: "checkbox",
        "aria-describedby": `shared-hint ${errorId}`,
      }),
      ...(error ? [el("p", { id: errorId, class: "error" }, error)] : []),
    );
  const root = el(
    "section",
    {},
    el("p", { id: "shared-hint" }, "Select the row you want to keep."),
    makeRow("first", "first-error", "First row needs a choice."),
    makeRow("second", "second-error", "Second row needs a choice."),
  );
  const first = namedControl(root, (node) => node.attrs.id === "first");
  const second = namedControl(root, (node) => node.attrs.id === "second");

  assert.equal(first.name, "Choose first");
  assert.equal(
    first.description.text,
    "Select the row you want to keep. First row needs a choice.",
  );
  assert.deepEqual(first.description.ids, ["shared-hint", "first-error"]);
  assert.equal(second.name, "Choose second");
  assert.equal(
    second.description.text,
    "Select the row you want to keep. Second row needs a choice.",
  );
  assert.deepEqual(second.description.ids, ["shared-hint", "second-error"]);
});

test("keeps repeated aria-describedby references in their declared order", () => {
  const root = el(
    "div",
    {},
    el("label", { for: "repeat" }, "Repeated reference"),
    el("input", {
      id: "repeat",
      "aria-describedby": "hint detail hint",
    }),
    el("p", { id: "hint" }, "Shared hint."),
    el("p", { id: "detail" }, "Row detail."),
  );
  const result = namedControl(root, (node) => node.attrs.id === "repeat");

  assert.equal(result.name, "Repeated reference");
  assert.deepEqual(result.description.ids, ["hint", "detail", "hint"]);
  assert.equal(
    result.description.text,
    "Shared hint. Row detail. Shared hint.",
  );
});

test("clearing an individual error on redisplay preserves the shared hint", () => {
  const render = (error) =>
    el(
      "section",
      {},
      el("p", { id: "shared" }, "Use a distinct name for each belt."),
      el("label", { for: "belt-name" }, "Belt name"),
      el("input", {
        id: "belt-name",
        "aria-describedby": error ? "shared name-error" : "shared",
      }),
      ...(error ? [el("p", { id: "name-error" }, error)] : []),
    );
  const invalid = namedControl(
    render("That name is already taken."),
    (node) => node.attrs.id === "belt-name",
  );
  const corrected = namedControl(
    render(null),
    (node) => node.attrs.id === "belt-name",
  );

  assert.equal(invalid.name, corrected.name);
  assert.equal(
    invalid.description.text,
    "Use a distinct name for each belt. That name is already taken.",
  );
  assert.deepEqual(corrected.description.ids, ["shared"]);
  assert.equal(
    corrected.description.text,
    "Use a distinct name for each belt.",
  );
});

test("reads descriptions separately from names on real save and approval choice views", () => {
  const saveView = saveQuestionView({
    suggestedName: "sample-belt",
    items: [
      {
        ref: { kind: "skill", id: "skill:sample" },
        label: "sample-skill",
        checked: true,
        item: {
          kind: "skill",
          name: "sample-skill",
          repo: "github.com/example/sample-skills",
          path: "skills/sample-skill",
          commit: "0123456789abcdef0123456789abcdef01234567",
        },
      },
    ],
    choices: ["save", "not-now", "never-in-project"],
  });
  const saveRoot = el("main", {}, ...saveView.body);
  const saveItem = namedControl(
    saveRoot,
    (node) => node.tag === "input" && node.attrs.type === "checkbox",
  );
  assert.match(saveItem.name, /sample-skill/);
  assert.equal(saveItem.description.text, "Used in this session");

  const approvalRoot = approvalChoiceFields("belt", null);
  const approval = namedControl(
    approvalRoot,
    (node) => node.tag === "input" && node.attrs.type === "radio",
  );
  assert.equal(approval.name, "One time");
  assert.match(approval.description.text, /asks again when this belt/);
});
