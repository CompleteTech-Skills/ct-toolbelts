import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";
import { pickerResultControlContext } from "../packages/picker/src/picker-result-control-context.ts";

const row = (id, overrides = {}) => ({
  id,
  kind: "skill",
  name: "Shared",
  provider: "Team",
  sources: ["skills.sh"],
  trust: "Unknown",
  scores: [],
  ...overrides,
});

const state = (rows) => ({
  state: "results",
  text: "shared",
  rows,
  skipped: [],
});

function elements(node, result = []) {
  if (typeof node === "string") return result;
  result.push(node);
  for (const child of node.children) elements(child, result);
  return result;
}

function inspect(view) {
  const nodes = view.body.flatMap((node) => elements(node));
  const byId = new Map();
  for (const node of nodes) {
    const id = node.attrs.id;
    if (typeof id === "string") byId.set(id, [...(byId.get(id) ?? []), node]);
  }
  const controls = nodes.filter(
    (node) =>
      (node.tag === "input" && node.attrs.type === "checkbox") ||
      (node.tag === "button" &&
        typeof node.attrs.id === "string" &&
        node.attrs.id.startsWith("view-belt-")),
  );
  for (const control of controls) {
    const refs = String(control.attrs["aria-describedby"] ?? "")
      .split(/\s+/)
      .filter(Boolean);
    for (const ref of refs)
      assert.equal(byId.get(ref)?.length, 1, `${ref} resolves once`);
  }
  return { nodes, byId, controls };
}

test("keeps row-specific descriptions for unique and repeated selection controls and belt buttons", () => {
  const rows = [
    row("skill-a", { provider: "A", sources: ["skills.sh"] }),
    row("skill-b", { kind: "tool", provider: "B", sources: ["skillsmp"] }),
    row("belt-a", { kind: "belt", provider: "C", sources: ["skills.sh"] }),
    row("belt-b", { kind: "belt", provider: "D", sources: ["skillsmp"] }),
    row("solo", { name: "Solo" }),
  ];
  const base = searchView(state(rows));
  const view = pickerResultControlContext(state(rows));
  const { byId, controls } = inspect(view);
  assert.equal(controls.length, 5);
  const baseControls = inspect(base).controls;
  for (const [index, rowValue] of rows.entries()) {
    const control = controls[index];
    const targetId = control.attrs["aria-describedby"];
    assert.equal(targetId, `result-${index}-details`);
    const details = byId.get(targetId)[0];
    const text = details.children
      .map((child) =>
        typeof child === "string"
          ? child
          : elements(child)
              .flatMap((n) => n.children)
              .join(" "),
      )
      .join(" ");
    assert.ok(text.includes(rowValue.kind));
    assert.ok(text.includes(rowValue.provider));
    assert.ok(text.includes(rowValue.sources[0]));
  }
  assert.deepEqual(
    controls.map(({ tag, attrs, children }) => ({
      tag,
      label: children.join(""),
      type: attrs.type,
      name: attrs.name,
      value: attrs.value,
      form: attrs.form,
    })),
    baseControls.map(({ tag, attrs, children }) => ({
      tag,
      label: children.join(""),
      type: attrs.type,
      name: attrs.name,
      value: attrs.value,
      form: attrs.form,
    })),
  );
});

test("adds the current row position only when same-name visible details are identical", () => {
  const rows = [row("a"), row("b"), row("c", { name: "Other" })];
  const { byId } = inspect(pickerResultControlContext(state(rows)));
  for (const index of [0, 1]) {
    const detail = byId.get(`result-${index}-details`)[0];
    assert.match(renderNodes([detail]), new RegExp(`Result ${index + 1} of 3`));
  }
  const unique = byId.get("result-2-details")?.[0];
  assert.ok(unique, "the unique row still has its own details");
  assert.doesNotMatch(renderNodes([unique]), /Result \d+ of \d+/);
});

test("tracks searchView row identities through reorder, source loss, and recovery without changing tab order", () => {
  const originalRows = [
    row("a", { sources: ["skills.sh", "skillsmp"] }),
    row("b", { sources: ["skills.sh", "skillsmp"] }),
  ];
  const states = [
    state(originalRows),
    state([...originalRows].reverse()),
    state(originalRows.map((entry) => ({ ...entry, sources: ["skills.sh"] }))),
    state(originalRows),
  ];
  for (const current of states) {
    const baseOrder = inspect(searchView(current)).controls.map(
      (node) => `${node.tag}:${node.attrs.value ?? node.children.join("")}`,
    );
    const { controls, byId } = inspect(pickerResultControlContext(current));
    assert.deepEqual(
      controls.map(
        (node) => `${node.tag}:${node.attrs.value ?? node.children.join("")}`,
      ),
      baseOrder,
    );
    for (const [index, entry] of current.rows.entries()) {
      const control = controls.find((node) => node.attrs.value === entry.id);
      assert.ok(control);
      const details = byId.get(control.attrs["aria-describedby"])[0];
      assert.equal(details.attrs.id, `result-${index}-details`);
      assert.match(
        renderNodes([details]),
        new RegExp(entry.sources.join(", ")),
      );
    }
  }
});
