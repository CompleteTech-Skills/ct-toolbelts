import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  buildFilterRecoveryValueBoundaries,
  filterRecoveryValueBoundariesView,
} from "../packages/picker/src/filter-recovery-value-boundaries.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
} from "../packages/picker/src/filtered-result-navigation.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const stated = (value) => ({ value, origin: "stated" });
const inferred = (value) => ({ value, origin: "worked-out" });

function entry(id, overrides = {}) {
  return {
    id,
    name: "Code Helper",
    kind: stated("skill"),
    category: stated("software-development"),
    description: "Review code and update project documentation.",
    tasks: stated([
      { verb: "review", object: "pull requests" },
      { verb: "update", object: "documentation" },
    ]),
    sources: stated(["Example"]),
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

function nodes(body, tag) {
  return body.flatMap((node) =>
    typeof node === "string"
      ? []
      : [...(node.tag === tag ? [node] : []), ...nodes(node.children, tag)],
  );
}

function recoverySection(view) {
  return nodes(view.body, "section").find(
    ({ attrs }) => attrs.id === "task-value-boundary-recovery",
  );
}

function formValues(view, buttonId) {
  const form = nodes(view.body, "form").find(({ children }) =>
    nodes(children, "button").some(({ attrs }) => attrs.id === buttonId),
  );
  assert.ok(form, `Expected form containing button #${buttonId}`);
  return Object.fromEntries(
    nodes(form.children, "input").map(({ attrs }) => [
      attrs.name,
      [attrs.value],
    ]),
  );
}

async function makeIndex(initialEntries) {
  let stored = "";
  const index = await openLocalIndex({
    async read() {
      return stored;
    },
    async replace(value) {
      stored = value;
    },
  });
  await index.add("saved", initialEntries);
  return index;
}

test("two tasks sharing a verb show actual verb/object pairs and inferred origin", async () => {
  const sharedVerb = entry("skill:shared-verb", {
    name: "Security Reviewer",
    description: "Check pull requests. Check security logs.",
    tasks: undefined,
  });
  delete sharedVerb.tasks;
  const before = structuredClone([sharedVerb]);
  const index = await makeIndex([sharedVerb]);
  const state = startFilteredNavigation(index, {
    text: "check",
    filters: { task: "check pull security", category: "software-development" },
  });
  const view = filterRecoveryValueBoundariesView(state, index.all());
  const section = recoverySection(view);
  assert.ok(section);

  const html = renderNodes([section]);
  assert.match(html, /check — pull requests/);
  assert.match(html, /check — security logs/);
  assert.match(html, /inferred \(worked out by Tool Belts\)/);
  assert.match(html, /Remove task filter \(1 result\)/);
  assert.match(view.announcement ?? "", /inferred/i);
  assert.match(view.announcement ?? "", /1 result/);

  // Accessibility and keyboard reading order checks.
  assert.deepEqual(accessibilityProblems(view), []);
  const order = checkKeyboardReadingOrder(view);
  assert.equal(order.matchesDocumentOrder, true);
  assert.equal(order.hasPositiveTabindex, false);
  assert.equal(order.firstDivergence, null);

  // Submitting the keyboard-operable recovery control preserves text and category.
  const values = formValues(view, "remove-task-filter");
  assert.deepEqual(values, {
    action: ["filter-index"],
    text: ["check"],
    category: ["software-development"],
  });
  const next = handleFilteredNavigation(index, values, { previous: state });
  assert.equal(next.ok, true);
  assert.equal(next.kind, "results");
  assert.equal(next.state.result?.total, 1);
  assert.equal(next.state.filters.task, undefined);
  assert.equal(next.state.filters.category, "software-development");
  assert.equal(next.state.text, "check");

  // Index entries remain unmodified.
  assert.deepEqual(index.all(), before);
});

test("words split across tasks with different verbs explain recovery and preserve kind filter", async () => {
  const split = entry("tool:split", {
    name: "Repo Assistant",
    kind: stated("tool"),
    tasks: stated([
      { verb: "review", object: "pull requests" },
      { verb: "update", object: "documentation" },
    ]),
  });
  const otherKind = entry("skill:other-kind", {
    id: "skill:other-kind",
    name: "Other Skill",
    kind: stated("skill"),
    tasks: stated([
      { verb: "review", object: "pull requests" },
      { verb: "update", object: "documentation" },
    ]),
  });
  const index = await makeIndex([split, otherKind]);
  const state = startFilteredNavigation(index, {
    text: "review",
    filters: { task: "review documentation", kind: "tool" },
  });
  const view = filterRecoveryValueBoundariesView(state, index.all());
  const section = recoverySection(view);
  assert.ok(section);

  const html = renderNodes([section]);
  assert.match(html, /review — pull requests \(matched: review\)/);
  assert.match(html, /update — documentation \(matched: documentation\)/);
  assert.match(html, /stated by the source/);
  assert.match(html, /Remove task filter \(1 result\)/);
  assert.match(html, /Removing the task filter would show this match\./);

  const values = formValues(view, "remove-task-filter");
  assert.deepEqual(values, {
    action: ["filter-index"],
    text: ["review"],
    kind: ["tool"],
  });
  assert.deepEqual(accessibilityProblems(view), []);
});

test("second active constraint that still excludes the entry is called out explicitly", async () => {
  const blocked = entry("skill:blocked", {
    name: "Doc Reviewer",
    category: stated("documents-and-files"),
    kind: stated("skill"),
    tasks: stated([
      { verb: "review", object: "pull requests" },
      { verb: "update", object: "documentation" },
    ]),
  });
  const index = await makeIndex([blocked]);
  const state = startFilteredNavigation(index, {
    text: "review",
    filters: {
      task: "review documentation",
      category: "security",
      kind: "belt",
    },
  });
  const view = filterRecoveryValueBoundariesView(state, index.all());
  const section = recoverySection(view);
  assert.ok(section);

  const html = renderNodes([section]);
  assert.match(
    html,
    /If you remove the task filter, this match will still be hidden by category “security” and type “belt”\./,
  );
  assert.match(html, /Remove task filter \(0 results\)/);
  assert.match(
    view.announcement ?? "",
    /Another active filter still excludes it\./,
  );
  assert.match(view.announcement ?? "", /0 results/);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("exact stated match returns null and shows no split-task recovery", () => {
  const exact = entry("skill:exact", {
    tasks: stated([{ verb: "review", object: "pull requests" }]),
  });
  const recovery = buildFilterRecoveryValueBoundaries([exact], "review", {
    task: "review pull requests",
  });
  assert.equal(recovery, null);
});

test("stale candidate after refresh is skipped instead of shown", async () => {
  const split = entry("skill:stale", {
    name: "Stale Helper",
    tasks: stated([
      { verb: "review", object: "pull requests" },
      { verb: "update", object: "documentation" },
    ]),
  });
  const index = await makeIndex([split]);
  const initialState = startFilteredNavigation(index, {
    text: "review",
    filters: { task: "review documentation" },
  });
  assert.ok(
    recoverySection(
      filterRecoveryValueBoundariesView(initialState, index.all()),
    ),
  );

  // Simulate a refreshed session where the old candidate is gone.
  const staleSession = {
    ...initialState.session,
    details() {
      return undefined;
    },
  };
  const refreshedState = {
    ...initialState,
    session: staleSession,
  };
  const view = filterRecoveryValueBoundariesView(refreshedState, []);
  assert.equal(recoverySection(view), undefined);
  assert.equal(view.announcement, initialState.view.announcement);
});

test("namesakes are disambiguated by id and mixed origins are announced accurately", () => {
  const first = entry("skill:alpha", {
    name: "Twin Helper",
    tasks: stated([
      { verb: "review", object: "pull requests" },
      { verb: "update", object: "documentation" },
    ]),
  });
  const second = entry("belt:beta", {
    name: "Twin Helper",
    kind: stated("belt"),
    tasks: inferred([
      { verb: "review", object: "pull requests" },
      { verb: "update", object: "documentation" },
    ]),
  });
  const recovery = buildFilterRecoveryValueBoundaries(
    [first, second],
    "review",
    { task: "review documentation" },
  );
  assert.ok(recovery);
  const html = renderNodes([recovery.section]);
  assert.match(html, /skill:alpha/);
  assert.match(html, /belt:beta/);
  assert.match(
    recovery.announcement,
    /Some task values were inferred \(worked out by Tool Belts\) and others were stated by the source\./,
  );
  assert.equal(recovery.restoredCount, 2);
  assert.equal(recovery.label, "Remove task filter (2 results)");
});

test("buildFilterRecoveryValueBoundaries never mutates input entries", () => {
  const original = [
    entry("skill:immutable", {
      tasks: inferred([
        { verb: "review", object: "pull requests" },
        { verb: "update", object: "documentation" },
      ]),
    }),
  ];
  const snapshot = structuredClone(original);
  const recovery = buildFilterRecoveryValueBoundaries(original, "review", {
    task: "review documentation",
  });
  assert.ok(recovery);
  assert.deepEqual(original, snapshot);
});
