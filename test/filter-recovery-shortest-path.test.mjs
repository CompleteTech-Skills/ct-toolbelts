import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { startFilteredNavigation } from "../packages/picker/src/filtered-result-navigation.ts";
import { createFilterRecoveryShortestPath } from "../packages/picker/src/filter-recovery-shortest-path.ts";
import { suggestRemoval } from "../packages/picker/src/index-filters.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const stated = (value) => ({ value, origin: "stated" });
const text = "Ａmber  & Quartz";
const category = "data-and-analysis";
const filters = { task: "Sort reports", category, kind: "skill" };
const task = stated([{ verb: "sort", object: "report" }]);

function entry(id, fields = {}) {
  return {
    id,
    name: "Amber CSV",
    description: "Analyze CSV tables.",
    kind: stated("tool"),
    sources: stated(["Example"]),
    private: false,
    mayBeSaved: true,
    ...fields,
  };
}

function navigation(entries, options = {}) {
  return startFilteredNavigation(
    { all: () => entries },
    { text, filters, limit: 2, ...options },
  );
}

function nodes(body, tag) {
  return body.flatMap((node) =>
    typeof node === "string"
      ? []
      : [...(node.tag === tag ? [node] : []), ...nodes(node.children, tag)],
  );
}

function form(picker, buttonId) {
  const form = nodes(picker.view.body, "form").find(({ children }) =>
    nodes(children, "button").some(
      ({ attrs }) => attrs.id === buttonId && attrs.type === "submit",
    ),
  );
  assert.ok(form, buttonId);
  return Object.fromEntries(
    nodes(form.children, "input").map(({ attrs }) => [
      attrs.name,
      [attrs.value],
    ]),
  );
}

function choose(picker, id) {
  const select = nodes(picker.view.body, "select").find(
    ({ attrs }) => attrs.name === "target",
  );
  assert.ok(select.children.some(({ attrs }) => attrs.value === id));
  assert.equal(
    picker.handle({ ...form(picker, "preview-recovery"), target: [id] }),
    true,
  );
  assert.deepEqual(accessibilityProblems(picker.view), []);
}

test("only the chosen match determines which filters to drop, even beyond the hidden shortlist", () => {
  const others = Array.from({ length: 4 }, (_, i) =>
    entry("a" + i, {
      category: stated("other"),
      tasks: stated([{ verb: "sort", object: "reports" }]),
      kind: stated("skill"),
    }),
  );
  const entries = [
    ...others,
    entry("target"),
    entry("unrelated", { name: "Blue", description: "Other words" }),
  ];
  const state = navigation(entries);
  const original = structuredClone({
    entries,
    view: state.view,
    result: state.result,
    filters: state.filters,
  });
  assert.equal(state.result.total, 0);
  assert.equal(
    state.result.hidden.best.some((hit) => hit.id === "target"),
    false,
  );
  assert.equal(
    searchIndex(entries.map(inferFields), {
      text,
      filters: { task: filters.task, kind: "skill" },
    }).total,
    4,
  );
  const suggestions = suggestRemoval(entries.map(inferFields), filters);
  assert.deepEqual(suggestions, [{ filter: "category", found: 4 }]);
  const picker = createFilterRecoveryShortestPath(state, entries);
  assert.deepEqual(accessibilityProblems(picker.view), []);
  assert.deepEqual(
    picker.view.body.slice(0, state.view.body.length),
    state.view.body,
  );
  assert.equal(picker.view.announcement, state.view.announcement);
  const choices = nodes(picker.view.body, "select").find(
    (n) => n.attrs.name === "target",
  ).children;
  assert.deepEqual(
    choices.map((n) => n.attrs.value),
    [...others.map((e) => e.id), "target"],
  );
  assert.equal(new Set(choices.map((n) => n.children[0])).size, choices.length);
  choose(picker, "target");
  assert.deepEqual(picker.steps, [
    {
      removed: "task",
      text,
      filters: { category, kind: "skill" },
      visibleCount: 0,
      targetRank: null,
    },
    {
      removed: "kind",
      text,
      filters: { category },
      visibleCount: 1,
      targetRank: 1,
    },
  ]);
  const page = renderPage(picker.view);
  assert.match(page, /Ａmber  &amp; Quartz/);
  assert.match(page, /analyze CSV tables \(inferred by Tool Belts\)/);
  assert.match(page, /data-and-analysis \(inferred by Tool Belts\)/);
  assert.match(page, /tool \(stated by the source\)/);
  assert.match(page, /The task and type filters each hide this match/);
  assert.match(page, /task “Sort reports”.*0 results.*type “skill”.*1 result/);
  assert.doesNotMatch(page, /value="filter-index"/);
  assert.match(
    picker.view.announcement,
    /Step 1 of 2.*0 results.*still hidden/i,
  );
  assert.equal(picker.handle(form(picker, "inspect-recovery-kind")), true);
  assert.match(
    picker.view.announcement,
    /Step 2 of 2.*task “Sort reports” and type “skill”.*1 result.*visible/i,
  );
  assert.deepEqual(accessibilityProblems(picker.view), []);
  assert.equal(picker.handle(form(picker, "inspect-recovery-task")), true);
  assert.match(picker.view.announcement, /Step 1 of 2/);
  assert.equal(picker.handle(form(picker, "return-from-recovery")), true);
  assert.deepEqual(picker.steps, []);
  assert.deepEqual(
    { entries, view: state.view, result: state.result, filters: state.filters },
    original,
  );
  assert.deepEqual(
    suggestRemoval(entries.map(inferFields), filters),
    suggestions,
  );
});

test("equally short routes follow picker order and count all results in core rank order", () => {
  const entries = [
    entry("z"),
    entry("b", { kind: stated("skill") }),
    entry("a", { kind: stated("skill") }),
    entry("c", { tasks: task }),
    entry("d", { name: "Amber Quartz CSV", kind: stated("skill") }),
  ];
  for (const ordered of [entries, entries.toReversed()]) {
    const picker = createFilterRecoveryShortestPath(
      navigation(ordered),
      ordered,
    );
    choose(picker, "z");
    assert.deepEqual(
      picker.steps.map((s) => [s.removed, s.visibleCount, s.targetRank]),
      [
        ["task", 3, null],
        ["kind", 5, 5],
      ],
    );
    const snapshot = ordered.map(inferFields);
    assert.equal(
      searchIndex(snapshot, { text, filters: { category, task: filters.task } })
        .total,
      1,
    );
    for (const step of picker.steps) {
      const result = searchIndex(snapshot, step);
      assert.equal(step.visibleCount, result.total);
      assert.equal(
        step.targetRank,
        result.hits.findIndex((hit) => hit.id === "z") + 1 || null,
      );
    }
    assert.match(renderPage(picker.view), /Amber Quartz CSV/);
    assert.equal(picker.handle(form(picker, "inspect-recovery-kind")), true);
    assert.match(picker.view.announcement, /5 results.*visible.*5/);
  }
});

test("refresh recomputes the same ID and rejects old forms even when the step survives", () => {
  const entries = [entry("target", { category: stated("other") })];
  const picker = createFilterRecoveryShortestPath(navigation(entries), entries);
  choose(picker, "target");
  assert.deepEqual(
    picker.steps.map((s) => s.removed),
    ["task", "category", "kind"],
  );
  assert.equal(picker.handle(form(picker, "inspect-recovery-category")), true);
  assert.match(
    picker.view.announcement,
    /Step 2 of 3.*task “Sort reports” and category “data-and-analysis”.*0 results.*still hidden/,
  );
  assert.match(renderPage(picker.view), /Keep type “skill”/);
  const old = form(picker, "inspect-recovery-kind");
  const changed = [entry("target", { tasks: task }), entry("other")];
  picker.refresh(navigation(changed), changed);
  assert.deepEqual(picker.steps, [
    {
      removed: "kind",
      text,
      filters: { task: filters.task, category },
      visibleCount: 1,
      targetRank: 1,
    },
  ]);
  assert.equal(picker.handle(old), false);
  const missing = [entry("other")];
  picker.refresh(navigation(missing), missing);
  assert.deepEqual(picker.steps, []);
  assert.doesNotMatch(renderPage(picker.view), /inspect-recovery/);
  choose(picker, "other");
  const visible = [entry("other", { tasks: task, kind: stated("skill") })];
  const next = navigation(visible);
  picker.refresh(next, visible);
  assert.deepEqual(picker.view, next.view);
  assert.deepEqual(picker.steps, []);
});

test("no preview for absent words, no matching text or any visible results", () => {
  const entries = [entry("a"), entry("b", { kind: stated("skill") })];
  for (const options of [
    { text: "" },
    { text: "..." },
    { text: "Zircon" },
    { filters: { kind: "tool" } },
    { filters: {} },
  ]) {
    const state = navigation(entries, options);
    const picker = createFilterRecoveryShortestPath(state, entries);
    assert.deepEqual(picker.view, state.view);
    assert.deepEqual(picker.steps, []);
    assert.equal(
      picker.handle({
        action: ["preview-recovery"],
        target: ["a"],
        version: ["1"],
      }),
      false,
    );
  }
});

test("only current preview controls work and inspections never edit the original search", () => {
  const entries = [entry("chosen"), entry("excluded", { name: "Blue" })];
  const state = navigation(entries);
  const picker = createFilterRecoveryShortestPath(state, entries);
  const open = { ...form(picker, "preview-recovery"), target: ["chosen"] };
  const before = structuredClone(picker.view);
  for (const values of [
    { ...open, target: ["excluded"] },
    { ...open, target: ["chosen", "chosen"] },
    { ...open, kind: ["tool"] },
    { ...open, action: ["filter-index"] },
    { ...open, action: ["inspect-recovery-task"] },
    { ...open, version: [] },
  ])
    assert.equal(picker.handle(values), false);
  assert.deepEqual(picker.view, before);
  assert.equal(picker.handle(open), true);
  const inspect = form(picker, "inspect-recovery-kind");
  const preview = structuredClone(picker.view);
  for (const values of [
    open,
    { ...inspect, action: ["inspect-recovery-category"] },
    { ...inspect, action: [...inspect.action, ...inspect.action] },
    { ...inspect, text: ["changed"] },
    { ...inspect, action: ["filter-index"] },
  ])
    assert.equal(picker.handle(values), false);
  assert.deepEqual(picker.view, preview);
  assert.equal(picker.handle(inspect), true);
  assert.equal(picker.handle(inspect), false);
  assert.deepEqual(state.filters, filters);
  assert.equal(state.text, text);
  assert.equal(state.result.total, 0);
});

test("a refreshed count follows the index while a new search requires a fresh choice", () => {
  const entries = [entry("target")];
  const picker = createFilterRecoveryShortestPath(navigation(entries), entries);
  choose(picker, "target");
  const formBeforeRefresh = form(picker, "inspect-recovery-kind");
  const previous = picker.steps;
  entries.push(entry("added", { kind: stated("skill") }));
  assert.deepEqual(picker.steps, previous);
  picker.refresh(navigation(entries), entries);
  assert.deepEqual(
    picker.steps.map((s) => s.visibleCount),
    [1, 2],
  );
  assert.equal(picker.handle(formBeforeRefresh), false);
  picker.refresh(navigation(entries, { text: "CSV" }), entries);
  assert.deepEqual(picker.steps, []);
  choose(picker, "target");
  assert.equal(picker.steps[0].text, "CSV");
});
