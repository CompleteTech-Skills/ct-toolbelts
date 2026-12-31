import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import { readPicks, searchView } from "../packages/picker/src/search-view.ts";

function findElements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    findElements(node.children, predicate, found);
  }
  return found;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("").trim();
}

function keyboardSubmitSearch(view, text) {
  const form = findElements(
    view.body,
    (node) =>
      node.tag.toLowerCase() === "form" &&
      findElements(
        node.children,
        (child) =>
          child.tag.toLowerCase() === "input" &&
          child.attrs.name === "action" &&
          child.attrs.value === "search",
      ).length > 0,
  )[0];
  assert.ok(form, "search form is reachable for keyboard submission");
  const searchInput = findElements(
    form.children,
    (node) => node.tag.toLowerCase() === "input" && node.attrs.name === "text",
  )[0];
  const submit = findElements(
    form.children,
    (node) =>
      node.tag.toLowerCase() === "button" && node.attrs.type === "submit",
  )[0];
  assert.ok(searchInput, "search text control exists");
  assert.ok(submit, "native submit button exists");
  assert.notEqual(searchInput.attrs.disabled, true, "search input is enabled");
  assert.notEqual(submit.attrs.disabled, true, "search submit is enabled");
  const action = findElements(
    form.children,
    (node) =>
      node.tag.toLowerCase() === "input" && node.attrs.name === "action",
  )[0];
  assert.ok(action, "search action is rendered in the form");
  searchInput.attrs.value = text;
  return { action: action.attrs.value, text: searchInput.attrs.value };
}

function submittedPickValues(view) {
  const pickForm = findElements(
    view.body,
    (node) =>
      node.tag.toLowerCase() === "form" && node.attrs.id === "pick-items-form",
  )[0];
  assert.ok(pickForm, "pick submission form is rendered");
  const labels = findElements(
    view.body,
    (node) => node.tag.toLowerCase() === "label",
  );
  const replacementLabel = labels.find((label) =>
    textOf(label).includes("Gamma Diagrammer"),
  );
  assert.ok(replacementLabel, "replacement checkbox has its visible label");
  const checkbox = findElements(
    view.body,
    (node) =>
      node.tag.toLowerCase() === "input" &&
      node.attrs.id === replacementLabel.attrs.for,
  )[0];
  assert.ok(checkbox, "replacement label resolves to a checkbox");
  assert.equal(checkbox.attrs.type, "checkbox");
  assert.equal(checkbox.attrs.name, "item");
  assert.equal(checkbox.attrs.form, pickForm.attrs.id);
  assert.notEqual(
    checkbox.attrs.disabled,
    true,
    "replacement checkbox is enabled",
  );
  const checked = findElements(
    view.body,
    (node) =>
      node.tag.toLowerCase() === "input" &&
      node.attrs.type === "checkbox" &&
      node.attrs.name === checkbox.attrs.name &&
      node.attrs.form === pickForm.attrs.id &&
      node.attrs.checked === true,
  );
  return { item: checked.map((node) => node.attrs.value) };
}

function assertRenderedState(state, expectedAnnouncement) {
  const view = searchView(state);
  assert.deepEqual(accessibilityProblems(view), []);
  const update = renderUpdate(view);
  assert.equal(update.announcement, expectedAnnouncement);

  const ids = new Set(
    findElements(view.body, (node) => typeof node.attrs.id === "string").map(
      (node) => node.attrs.id,
    ),
  );
  const labels = findElements(
    view.body,
    (node) => node.tag.toLowerCase() === "label",
  );
  const labelTargets = new Map(
    labels.map((label) => [label.attrs.for, textOf(label)]),
  );
  const inputs = findElements(
    view.body,
    (node) =>
      node.tag.toLowerCase() === "input" && node.attrs.type !== "hidden",
  );
  for (const input of inputs) {
    assert.ok(
      ids.has(input.attrs.id),
      "input id is present in this rendered state",
    );
    assert.ok(labelTargets.get(input.attrs.id), "input has a resolving label");
  }

  const focusable = findElements(
    view.body,
    (node) =>
      ["input", "button", "select"].includes(node.tag.toLowerCase()) &&
      node.attrs.type !== "hidden" &&
      node.attrs.disabled !== true,
  );
  assert.ok(focusable.length > 0, "state has native keyboard controls");
  assert.ok(
    focusable.some(
      (node) =>
        node.tag.toLowerCase() === "input" && node.attrs.type === "search",
    ),
    "search control remains keyboard reachable",
  );
  return { view, update, focusable };
}

function row(id, name, sources) {
  return {
    id,
    kind: "skill",
    name,
    provider: null,
    sources,
    trust: "unknown",
    scores: [],
  };
}

test("keyboard search reentry replaces same-count results and announces each state", () => {
  const initial = assertRenderedState({ state: "empty" }, null);
  const firstSubmission = keyboardSubmitSearch(initial.view, "format");
  assert.deepEqual(firstSubmission, { action: "search", text: "format" });

  assertRenderedState(
    { state: "loading", text: firstSubmission.text },
    "Searching for format.",
  );
  const firstRows = [
    row("old-alpha", "Alpha Formatter", ["Alpha"]),
    row("old-beta", "Beta Formatter", ["Alpha"]),
  ];
  const first = assertRenderedState(
    {
      state: "results",
      text: "format",
      rows: firstRows,
      skipped: [{ source: "Beta", reason: "timeout", message: "Timed out" }],
    },
    "2 results, 1 skipped source.",
  );
  assert.match(first.update.main, /Alpha Formatter/);
  assert.match(first.update.main, /Beta Formatter/);

  const secondSubmission = keyboardSubmitSearch(first.view, "diagram");
  assert.deepEqual(secondSubmission, { action: "search", text: "diagram" });
  assertRenderedState(
    { state: "loading", text: secondSubmission.text },
    "Searching for diagram.",
  );
  const failed = assertRenderedState(
    {
      state: "error",
      text: "diagram",
      message: "All sources failed",
    },
    "Search failed: All sources failed",
  );
  assert.match(failed.update.main, /All sources failed/);

  const retrySubmission = keyboardSubmitSearch(failed.view, "diagram");
  assert.deepEqual(retrySubmission, { action: "search", text: "diagram" });
  assertRenderedState(
    { state: "loading", text: retrySubmission.text },
    "Searching for diagram.",
  );
  const replacements = [
    row("new-gamma", "Gamma Diagrammer", ["Gamma"]),
    row("new-delta", "Delta Diagrammer", ["Delta"]),
  ];
  const recovered = assertRenderedState(
    {
      state: "results",
      text: "diagram",
      rows: replacements,
      selectedIds: ["new-gamma"],
      skipped: [{ source: "Epsilon", reason: "offline", message: "Offline" }],
    },
    "2 results, 1 skipped source.",
  );
  assert.match(recovered.update.main, /Gamma Diagrammer/);
  assert.match(recovered.update.main, /Delta Diagrammer/);
  assert.doesNotMatch(recovered.update.main, /Alpha Formatter|Beta Formatter/);
  for (const control of recovered.focusable) {
    assert.doesNotMatch(control.attrs.value ?? "", /^old-/);
  }

  const replacementChoice = readPicks(
    submittedPickValues(recovered.view),
    replacements,
  );
  assert.deepEqual(replacementChoice, { ok: true, ids: ["new-gamma"] });
});
