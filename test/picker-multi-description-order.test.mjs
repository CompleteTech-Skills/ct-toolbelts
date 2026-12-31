import assert from "node:assert/strict";
import test from "node:test";
import { approvalChoiceFields } from "../packages/picker/src/approval-choices.ts";
import { pickerResultControlContext } from "../packages/picker/src/picker-result-control-context.ts";
import { el, renderPage } from "../packages/picker/src/picker-view.ts";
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
  const byId = new Map(
    nodes
      .filter((node) => typeof node.attrs.id === "string")
      .map((node) => [node.attrs.id, node]),
  );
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

test("real duplicate item controls reference their own rendered details in order", () => {
  const view = pickerView([
    result("skill", "skill-a", "shared-name", ["catalog-a"]),
    result("skill", "skill-b", "shared-name", ["catalog-b"]),
  ]);
  const controls = describedControls(
    view,
    (node) => node.tag === "input" && node.attrs.type === "checkbox",
  );

  assert.deepEqual(
    controls.map(({ ids }) => ids),
    [["result-0-details"], ["result-1-details"]],
  );
  assert.match(controls[0].descriptions[0], /catalog-a/);
  assert.match(controls[1].descriptions[0], /catalog-b/);
  assert.match(renderPage(view), /aria-describedby="result-0-details"/);
  assert.match(renderPage(view), /aria-describedby="result-1-details"/);
});

test("real identical duplicate item controls include their result positions", () => {
  const view = pickerView([
    result("tool", "tool-a", "same-tool", ["same-source"]),
    result("tool", "tool-b", "same-tool", ["same-source"]),
  ]);
  const controls = describedControls(
    view,
    (node) => node.tag === "input" && node.attrs.type === "checkbox",
  );

  assert.deepEqual(
    controls.map(({ ids }) => ids),
    [["result-0-details"], ["result-1-details"]],
  );
  assert.match(controls[0].descriptions[0], /Result 1 of 2/);
  assert.match(controls[1].descriptions[0], /Result 2 of 2/);
  assert.match(renderPage(view), /Result 1 of 2/);
  assert.match(renderPage(view), /Result 2 of 2/);
});

test("real identical duplicate belt buttons include their result positions", () => {
  const view = pickerView([
    result("belt", "belt-a", "same-belt", ["same-source"]),
    result("belt", "belt-b", "same-belt", ["same-source"]),
  ]);
  const controls = describedControls(
    view,
    (node) =>
      node.tag === "button" &&
      node.attrs.type === "submit" &&
      typeof node.attrs.id === "string" &&
      node.attrs.id.startsWith("view-belt-"),
  );

  assert.deepEqual(
    controls.map(({ ids }) => ids),
    [["result-0-details"], ["result-1-details"]],
  );
  assert.match(controls[0].descriptions[0], /Result 1 of 2/);
  assert.match(controls[1].descriptions[0], /Result 2 of 2/);
  assert.match(renderPage(view), /aria-describedby="result-0-details"/);
  assert.match(renderPage(view), /aria-describedby="result-1-details"/);
});

test("unique search results stay undescribed while duplicate belt buttons get details", () => {
  const view = pickerView([
    result("skill", "unique", "unique-skill", ["one"]),
    result("belt", "belt-a", "shared-belt", ["belt-source-a"]),
    result("belt", "belt-b", "shared-belt", ["belt-source-b"]),
  ]);
  const controls = describedControls(
    view,
    (node) =>
      (node.tag === "input" && node.attrs.type === "checkbox") ||
      (node.tag === "button" &&
        node.attrs.type === "submit" &&
        typeof node.attrs.id === "string" &&
        node.attrs.id.startsWith("view-belt-")),
  );

  assert.equal(controls[0].control.attrs.id, "result-item-0");
  assert.deepEqual(controls[0].ids, []);
  assert.deepEqual(
    controls.slice(1).map(({ ids }) => ids),
    [["result-1-details"], ["result-2-details"]],
  );
  assert.match(controls[1].descriptions[0], /belt-source-a/);
  assert.match(controls[2].descriptions[0], /belt-source-b/);
  assert.match(renderPage(view), /aria-describedby="result-1-details"/);
  assert.match(renderPage(view), /aria-describedby="result-2-details"/);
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
  const saveItem = describedControls(
    { ...saveView, body: [saveRoot] },
    (node) => node.tag === "input" && node.attrs.type === "checkbox",
  )[0];
  assert.match(textOf(saveRoot), /sample-skill/);
  assert.deepEqual(saveItem.descriptions, ["Used in this session"]);

  const approvalRoot = approvalChoiceFields("belt", null);
  const approvalNode = el("main", {}, approvalRoot);
  const approval = describedControls(
    { title: "", body: [approvalNode], announcement: null },
    (node) => node.tag === "input" && node.attrs.type === "radio",
  )[0];
  assert.match(textOf(approvalNode), /One time/);
  assert.match(approval.descriptions.join(" "), /asks again when this belt/);
});
