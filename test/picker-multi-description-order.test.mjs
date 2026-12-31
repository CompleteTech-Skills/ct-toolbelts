import assert from "node:assert/strict";
import test from "node:test";
import { approvalChoiceFields } from "../packages/picker/src/approval-choices.ts";
import { auditPickerFormErrors } from "../packages/picker/src/picker-form-error-associations.ts";
import { pickerResultControlContext } from "../packages/picker/src/picker-result-control-context.ts";
import {
  el,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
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

function result(kind, id, name, sources) {
  return {
    id,
    kind,
    name,
    provider: "Example provider",
    sources,
    trust: "unknown",
    scores: [],
  };
}

function pickerView(rows) {
  return pickerResultControlContext({
    state: "results",
    text: "example",
    rows,
    skipped: [],
  });
}

function describedControls(view, predicate) {
  const nodes = elements(el("main", {}, ...view.body));
  const byId = new Map();
  for (const node of nodes) {
    const { id } = node.attrs;
    if (typeof id !== "string") continue;
    assert.ok(!byId.has(id), `duplicate picker id ${id}`);
    byId.set(id, node);
  }
  return nodes.filter(predicate).map((control) => {
    const ids = String(control.attrs["aria-describedby"] ?? "")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    const descriptions = ids.map((id) => {
      const target = byId.get(id);
      assert.ok(target, `description ${id} is present in the picker view`);
      return textOf(target);
    });
    return { control, ids, descriptions };
  });
}

function resultControls(view) {
  return describedControls(
    view,
    (node) =>
      (node.tag === "input" && node.attrs.type === "checkbox") ||
      (node.tag === "button" &&
        node.attrs.type === "submit" &&
        node.attrs.id?.startsWith("view-belt-")),
  );
}

test("duplicate and unique results reference their own sources", () => {
  const view = pickerView([
    result("skill", "skill-a", "shared-name", ["catalog-a"]),
    result("belt", "belt-a", "shared-belt", ["belt-source-a"]),
    result("skill", "unique", "unique-skill", ["one"]),
    result("belt", "belt-b", "shared-belt", ["belt-source-b"]),
    result("skill", "skill-b", "shared-name", ["catalog-b"]),
  ]);
  const controls = resultControls(view);
  assert.deepEqual(
    controls.map(({ control, ids }) => [control.attrs.id, ids]),
    [
      ["result-item-0", ["result-0-details"]],
      ["view-belt-1", ["result-1-details"]],
      ["result-item-2", ["result-2-details"]],
      ["view-belt-3", ["result-3-details"]],
      ["result-item-4", ["result-4-details"]],
    ],
  );
  assert.match(controls[0].descriptions[0], /catalog-a/);
  assert.match(controls[1].descriptions[0], /belt-source-a/);
  assert.match(controls[2].descriptions[0], /Sources one Trust/);
  assert.match(controls[3].descriptions[0], /belt-source-b/);
  assert.match(controls[4].descriptions[0], /catalog-b/);
  const page = renderPage(view);
  for (const index of controls.keys()) {
    assert.ok(page.includes(`aria-describedby="result-${index}-details"`));
  }
});

test("identical tool checkboxes and belt buttons include their result positions", () => {
  for (const kind of ["tool", "belt"]) {
    const view = pickerView([
      result(kind, "a", "same-name", ["same-source"]),
      result(kind, "b", "same-name", ["same-source"]),
    ]);
    const controls = resultControls(view);
    const prefix = kind === "tool" ? "result-item" : "view-belt";
    assert.deepEqual(
      controls.map(({ control, ids }) => [control.attrs.id, ids]),
      [
        [`${prefix}-0`, ["result-0-details"]],
        [`${prefix}-1`, ["result-1-details"]],
      ],
    );
    assert.match(controls[0].descriptions[0], /Result 1 of 2/);
    assert.match(controls[1].descriptions[0], /Result 2 of 2/);
    const page = renderPage(view);
    assert.match(page, /aria-describedby="result-0-details"/);
    assert.match(page, /aria-describedby="result-1-details"/);
    assert.match(page, /Result 1 of 2/);
    assert.match(page, /Result 2 of 2/);
  }
});

test("picker pages and updates preserve ordered hints and field errors until correction", () => {
  const hint = el("p", { id: "hint" }, "Use distinct names.");
  const firstError = el(
    "p",
    { id: "first-error", class: "error" },
    "Name taken.",
  );
  const secondError = el(
    "p",
    { id: "second-error", class: "error" },
    "Name required.",
  );
  function form(first, second, ...messages) {
    return {
      title: "Belt names",
      announcement: null,
      body: [
        el(
          "form",
          {},
          el("label", { for: "first" }, "First belt"),
          el("input", { id: "first", ...first }),
          el("label", { for: "second" }, "Second belt"),
          el("input", { id: "second", ...second }),
          ...messages,
          hint,
        ),
      ],
    };
  }

  // The hint comes last in the document but first in the first field's ID list.
  const firstInvalid = {
    "aria-invalid": "true",
    "aria-describedby": "hint first-error",
  };
  const invalid = form(
    firstInvalid,
    {
      "aria-invalid": "true",
      "aria-describedby": "second-error hint second-error",
    },
    firstError,
    secondError,
  );
  const audit = auditPickerFormErrors(invalid);
  assert.equal(audit.invalidFieldsInspected, 2);
  assert.deepEqual(audit.problems, []);
  const inputs = describedControls(invalid, (node) => node.tag === "input");
  assert.deepEqual(
    inputs.map(({ descriptions }) => descriptions),
    [
      ["Use distinct names.", "Name taken."],
      ["Name required.", "Use distinct names.", "Name required."],
    ],
  );
  for (const html of [renderPage(invalid), renderUpdate(invalid).main]) {
    assert.match(
      html,
      /<input(?=[^>]* id="first")[^>]* aria-describedby="hint first-error"/,
    );
    assert.match(
      html,
      /<input(?=[^>]* id="second")[^>]* aria-describedby="second-error hint second-error"/,
    );
  }

  const hintOnly = { "aria-describedby": "hint" };
  const stale = form(firstInvalid, hintOnly);
  assert.deepEqual(
    auditPickerFormErrors(stale).problems.map(({ kind, field, targetId }) => [
      kind,
      field.label,
      targetId,
    ]),
    [
      ["missing-error-target", "First belt", "first-error"],
      ["unspecific-error-message", "First belt", "hint"],
    ],
  );

  const corrected = form(hintOnly, hintOnly);
  assert.equal(auditPickerFormErrors(corrected).invalidFieldsInspected, 0);
  const update = renderUpdate(corrected).main;
  assert.doesNotMatch(
    update,
    /first-error|second-error|Name taken|Name required|aria-invalid/,
  );
  assert.equal(update.match(/aria-describedby="hint"/g)?.length, 2);
  assert.match(update, /<p id="hint">Use distinct names\.<\/p>/);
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
  const saveItem = describedControls(
    saveView,
    (node) => node.tag === "input" && node.attrs.type === "checkbox",
  )[0];
  const saveLabel = elements(el("main", {}, ...saveView.body)).find(
    (node) => node.tag === "label" && node.children.includes(saveItem.control),
  );
  assert.ok(saveLabel);
  assert.match(textOf(saveLabel), /^sample-skill\b/);
  assert.doesNotMatch(textOf(saveLabel), /Used in this session/);
  assert.deepEqual(saveItem.descriptions, ["Used in this session"]);

  const approvalRoot = approvalChoiceFields("belt", null);
  const approval = describedControls(
    { title: "", body: [approvalRoot], announcement: null },
    (node) => node.tag === "input" && node.attrs.type === "radio",
  )[0];
  const approvalLabel = elements(approvalRoot).find(
    (node) =>
      node.tag === "label" && node.attrs.for === approval.control.attrs.id,
  );
  assert.ok(approvalLabel);
  assert.equal(textOf(approvalLabel), "One time");
  assert.match(approval.descriptions.join(" "), /asks again when this belt/);
});
