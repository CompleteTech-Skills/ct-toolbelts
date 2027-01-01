import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { explainQueryPhraseFieldBoundaries } from "../packages/core/src/query-phrase-field-boundaries.ts";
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
  const values = Object.fromEntries(
    nodes(form.children, "input").map(({ attrs }) => [
      attrs.name,
      [attrs.value],
    ]),
  );
  for (const select of nodes(form.children, "select")) {
    const options = nodes(select.children, "option");
    const selected = options.filter(({ attrs }) => attrs.selected);
    assert.ok(selected.length <= 1);
    // A native single select defaults to its first option ("Any").
    values[select.attrs.name] = [(selected[0] ?? options[0]).attrs.value];
  }
  return values;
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
  const page = filterRecoveryValueBoundariesView(state, index);
  const { view } = page;
  const section = recoverySection(view);
  assert.ok(section);
  const standalone = buildFilterRecoveryValueBoundaries(
    index.all(),
    state.text,
    state.filters,
  );
  assert.deepEqual(
    standalone?.candidates[0].tasks,
    state.session.details(sharedVerb.id).tasks.value,
  );
  assert.deepEqual(standalone.section, section);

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
  const next = handleFilteredNavigation(index, values, { previous: page });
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
  const { view } = filterRecoveryValueBoundariesView(state, index);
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
  const { view } = filterRecoveryValueBoundariesView(state, index);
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

test("the task filter keeps IT in its label but only requires review and documentation", async () => {
  const guide = entry("skill:guide", {
    name: "Guide",
    tasks: stated([{ verb: "review", object: "IT documentation" }]),
  });
  const widget = entry("skill:widget", {
    name: "Widget",
    tasks: stated([
      { verb: "review", object: "code" },
      { verb: "update", object: "documentation" },
    ]),
  });
  const index = await makeIndex([guide, widget]);
  const text = "widget";
  const filters = { task: "review IT documentation" };
  const state = startFilteredNavigation(index, { text, filters });
  assert.deepEqual(formValues(state.view, "filter-submit").task, [
    filters.task,
  ]);
  assert.equal(state.result.total, 0);
  const page = filterRecoveryValueBoundariesView(state, index);
  const recovery = buildFilterRecoveryValueBoundaries(
    index.all(),
    text,
    filters,
  );
  const section = recoverySection(page.view);
  assert.deepEqual(section, recovery.section);
  const html = renderNodes([section]);
  for (const message of [html, page.view.announcement]) {
    assert.match(
      message,
      /For the task filter “review IT documentation”, one indexed task must match all the search terms \(“review” and “documentation”\)\./,
    );
    assert.doesNotMatch(
      message,
      /contains all the words|the words in (task )?“review IT documentation”/i,
    );
  }
  assert.match(
    html,
    /The terms “review” and “documentation” are split across these indexed tasks\./,
  );
  assert.match(html, /review — code \(matched: review\)/);
  assert.match(html, /update — documentation \(matched: documentation\)/);

  const tasks = stated([{ verb: "review", object: "documentation" }]);
  await index.refresh("saved", [guide, { ...widget, tasks }]);
  const refreshed = filterRecoveryValueBoundariesView(page, index);
  assert.deepEqual(refreshed.filters, filters);
  assert.deepEqual(
    refreshed.result.hits.map(({ id }) => id),
    [widget.id],
  );
  assert.equal(recoverySection(refreshed.view), undefined);
  assert.equal(
    buildFilterRecoveryValueBoundaries(index.all(), text, filters),
    null,
  );
});

const splitQuery = {
  text: "review",
  filters: { task: "review documentation" },
};

test("large recovery lists keep every hidden match in ranked order", () => {
  // More rows than Node can accept as arguments to a single function call.
  const count = 140_000;
  const skill = entry("skill:template");
  const entries = Array.from({ length: count }, (_, i) => {
    const number = count - 1 - i;
    return {
      ...skill,
      id: `skill:${String(number).padStart(6, "0")}`,
      name: `Helper ${number}`,
    };
  });
  const recovery = buildFilterRecoveryValueBoundaries(
    entries,
    splitQuery.text,
    splitQuery.filters,
    "prepared",
  );
  assert.equal(recovery.restoredCount, count);
  assert.equal(recovery.candidates.length, count);
  const list = recovery.section.children.find(({ tag }) => tag === "ol");
  assert.equal(list.children.length, count);
  for (const [i, row] of list.children.entries()) {
    assert.equal(row.tag, "li");
    const heading = row.children.find(({ tag }) => tag === "h3");
    assert.equal(heading.children[0], `Helper ${i} — skill`);
  }
});

test("large prepared task lists keep all matching pairs in source order", () => {
  // The standalone builder can receive prepared entries directly, without
  // the local index's limit of 20 tasks per entry.
  const tasks = Array.from({ length: 140_000 }, (_, i) => ({
    verb: "review",
    object: `file ${i}`,
  }));
  tasks.push({ verb: "update", object: "documentation" });
  const recovery = buildFilterRecoveryValueBoundaries(
    [entry("skill:many-tasks", { tasks: stated(tasks) })],
    splitQuery.text,
    splitQuery.filters,
    "prepared",
  );
  const list = recovery.section.children.find(({ tag }) => tag === "ol");
  const pairs = list.children[0].children.find(({ tag }) => tag === "ul");
  assert.equal(pairs.children.length, tasks.length);
  assert.equal(
    pairs.children[0].children[0],
    "review — file 0 (matched: review)",
  );
  assert.equal(
    pairs.children.at(-1).children[0],
    "update — documentation (matched: documentation)",
  );
});

test("an exact task match hidden only by type is not attributed to split tasks", async () => {
  const split = entry("skill:a", { name: "Widget Alpha" });
  const exact = entry("skill:b", {
    name: "Widget Beta",
    tasks: stated([{ verb: "review", object: "documentation" }]),
  });
  const index = await makeIndex([split, exact]);
  const text = "widget";
  const filters = { ...splitQuery.filters, kind: "tool" };
  const state = startFilteredNavigation(index, { text, filters });
  assert.equal(state.result.total, 0);
  assert.equal(state.result.hidden.total, 2);
  const recovery = buildFilterRecoveryValueBoundaries(
    index.all(),
    text,
    filters,
  );
  assert.deepEqual(
    recovery.candidates.map(({ id }) => id),
    [split.id],
  );
  assert.equal(recovery.restoredCount, 0);
  const page = filterRecoveryValueBoundariesView(state, index);
  const { view } = page;
  assert.deepEqual(recoverySection(view), recovery.section);
  assert.ok(view.announcement.includes(recovery.announcement));
  assert.match(
    recovery.announcement,
    /^No results match all active filters\. 1 hidden match has/,
  );
  assert.doesNotMatch(view.announcement, /task filter returns 0 results/i);

  const withoutTask = handleFilteredNavigation(
    index,
    formValues(view, "remove-task-filter"),
    { previous: page },
  );
  assert.equal(withoutTask.state.result.total, 0);
  const withoutType = handleFilteredNavigation(
    index,
    formValues(view, "clear-hidden-kind"),
    { previous: page },
  );
  assert.deepEqual(
    withoutType.state.result.hits.map(({ id }) => id),
    [exact.id],
  );
});

async function checkTaskEvidence(skill, task, expectedWords) {
  const index = await makeIndex([skill]);
  const text = "code";
  const filters = { task };
  const state = startFilteredNavigation(index, { text, filters });
  assert.equal(state.result.hidden.total, 1);
  const detail = explainQueryPhraseFieldBoundaries(index.all(), skill.id, {
    text: task,
  });
  assert.equal(detail.status, "available");
  const boundary = detail.fields.find(({ field }) => field === "task");
  const words = boundary?.values.map(({ matchedWords }) => matchedWords);
  assert.deepEqual(words, expectedWords);

  const recovery = buildFilterRecoveryValueBoundaries(
    index.all(),
    text,
    filters,
  );
  const { view } = filterRecoveryValueBoundariesView(state, index);
  assert.deepEqual(
    recovery?.candidates[0].matchedWords,
    boundary?.matchedWords,
  );
  assert.deepEqual(
    recovery?.candidates[0].matchedTasks.map(({ words }) => words),
    words,
  );
  const section = recoverySection(view);
  assert.deepEqual(section, recovery?.section);
  if (words) {
    const html = renderNodes([section]);
    for (const matched of words) {
      assert.ok(html.includes(`(matched: ${matched.join(", ")})`), html);
    }
  }
}

for (const [first, second] of [
  ["requests", "request"],
  ["request", "requests"],
]) {
  test(`split tasks keep the first spelling of “${first} and ${second}” from core evidence`, async () => {
    await checkTaskEvidence(
      entry("skill:requests"),
      `review ${first} and ${second} documentation`,
      [["review", first], ["documentation"]],
    );
  });
}

test("a word found only outside the task field prevents recovery", () => {
  const skill = entry("skill:partial");
  const recovery = buildFilterRecoveryValueBoundaries([skill], "code", {
    task: "review documentation code",
  });
  assert.equal(recovery, null);
});

for (const [object, split] of [
  ["J\u030c", true],
  ["\u01f0", false],
]) {
  test(`split-task recovery agrees with core evidence for “write ${object}”`, async () => {
    const skill = entry("skill:caron", {
      tasks: stated([
        { verb: "review", object: "code" },
        { verb: "write", object },
      ]),
    });
    await checkTaskEvidence(
      skill,
      "review J\u030c",
      split ? [["review"], ["j\u030c"]] : undefined,
    );
  });
}

test("symbol-only search text cannot create hidden text matches through normalization", async () => {
  const index = await makeIndex([
    entry("skill:tm", { name: "TM Helper" }),
    entry("skill:plain", { name: "Helper" }),
  ]);
  const text = " ™ ";
  const filters = { ...splitQuery.filters, kind: "skill" };
  const state = startFilteredNavigation(index, { text, filters });
  assert.equal(state.text, "");
  assert.equal(state.result.hidden.total, 0);
  assert.equal(
    buildFilterRecoveryValueBoundaries(index.all(), text, filters),
    null,
  );
});

test("a symbol-only task is inactive even when its normalized words span two tasks", async () => {
  const index = await makeIndex([
    entry("skill:symbols", {
      tasks: stated([
        { verb: "review", object: "tm" },
        { verb: "write", object: "sm" },
      ]),
    }),
  ]);
  const text = "review";
  const filters = { task: "™ ℠", kind: "skill" };
  const state = startFilteredNavigation(index, { text, filters });
  assert.deepEqual(state.filters, { kind: "skill" });
  assert.equal(state.result.total, 1);
  assert.equal(
    buildFilterRecoveryValueBoundaries(index.all(), text, filters),
    null,
  );
});

test("recovery skips search text too long to submit", async () => {
  const index = await makeIndex([entry("skill:split")]);
  const text = "review".padEnd(201, ".");
  assert.equal(handleFilteredNavigation(index, { text: [text] }).ok, false);
  assert.equal(
    buildFilterRecoveryValueBoundaries(index.all(), text, splitQuery.filters),
    null,
  );
});

test("a core useCase filter cannot hide a visible exact task match in the picker", async () => {
  const index = await makeIndex([
    entry("skill:split"),
    entry("skill:exact", {
      tasks: stated([{ verb: "review", object: "documentation" }]),
    }),
  ]);
  const filters = { ...splitQuery.filters, kind: "skill", useCase: "calendar" };
  const state = startFilteredNavigation(index, {
    text: splitQuery.text,
    filters,
  });
  assert.deepEqual(
    state.result.hits.map(({ id }) => id),
    ["skill:exact"],
  );
  assert.equal(
    buildFilterRecoveryValueBoundaries(index.all(), splitQuery.text, filters),
    null,
  );
});

test("a 200-character trimmed search previews and submits only the remaining picker filters", async () => {
  const index = await makeIndex([entry("skill:split")]);
  const text = "  " + "review".padEnd(200, ".") + "  ";
  const kept = { category: "software-development", kind: "skill" };
  const filters = { ...splitQuery.filters, ...kept, useCase: "calendar" };
  const state = startFilteredNavigation(index, { text, filters });
  const recovery = buildFilterRecoveryValueBoundaries(
    index.all(),
    text,
    filters,
  );
  assert.ok(recovery);
  assert.deepEqual(recovery.preservedFilters, kept);
  const values = formValues({ body: [recovery.section] }, "remove-task-filter");
  assert.deepEqual(values.text, [state.text]);
  const next = handleFilteredNavigation(index, values, { previous: state });
  assert.equal(next.ok, true);
  assert.deepEqual(next.state.filters, kept);
  assert.equal(next.state.result.total, 1);
  assert.equal(recovery.restoredCount, next.state.result.total);
});

test("standalone recovery infers the category before ranking and previews the submitted result", async () => {
  const skill = entry("skill:security", {
    name: "Review security vulnerabilities",
  });
  delete skill.category;
  const index = await makeIndex([skill]);
  const filters = { ...splitQuery.filters, category: "security" };
  const state = startFilteredNavigation(index, {
    text: splitQuery.text,
    filters,
  });
  assert.equal(state.result.total, 0);
  assert.deepEqual(
    state.session.details(skill.id).category,
    inferred("security"),
  );

  const recovery = buildFilterRecoveryValueBoundaries(
    index.all(),
    state.text,
    filters,
  );
  assert.ok(recovery);
  const values = formValues({ body: [recovery.section] }, "remove-task-filter");
  const next = handleFilteredNavigation(index, values, { previous: state });
  assert.equal(next.ok, true);
  assert.deepEqual(next.state.filters, { category: "security" });
  assert.equal(next.state.text, "review");
  assert.equal(next.state.result.total, 1);
  assert.equal(recovery.restoredCount, next.state.result.total);
  assert.deepEqual(recovery.candidates[0].stillHiddenBy, []);
  assert.match(
    renderNodes([recovery.section]),
    /Removing the task filter would show this match/,
  );
  assert.equal(recovery.label, "Remove task filter (1 result)");
  assert.match(recovery.announcement, /previews 1 result\./);
});

test("a retained session uses one current snapshot for the hidden list, announcement and preview", async () => {
  const kept = entry("skill:a", { name: "Widget Alpha" });
  const removed = entry("skill:b", { name: "Widget Beta" });
  const index = await makeIndex([kept, removed]);
  const query = { ...splitQuery, text: "widget" };
  const state = startFilteredNavigation(index, query);
  assert.equal(state.result.hidden.total, 2);
  await index.refresh("saved", [kept]);

  let reads = 0;
  const page = filterRecoveryValueBoundariesView(state, {
    all() {
      reads += 1;
      return index.all();
    },
  });
  assert.equal(reads, 1);
  assert.equal(page.result.hidden.total, 1);
  assert.equal(page.session.details(removed.id), undefined);
  const { view } = page;
  assert.doesNotMatch(renderNodes(view.body), /Widget Beta/);
  const hidden = nodes(view.body, "section").find(
    ({ attrs }) => attrs["aria-label"] === "Hidden matches",
  );
  assert.match(renderNodes([hidden]), /Widget Alpha/);
  assert.match(
    view.announcement,
    /1 text match is hidden by the task filter\./,
  );
  assert.match(view.announcement, /previews 1 result\./);
  const fresh = startFilteredNavigation(index, query);
  assert.deepEqual(view, filterRecoveryValueBoundariesView(fresh, index).view);
  for (const button of ["clear-hidden-task", "remove-task-filter"]) {
    const next = handleFilteredNavigation(index, formValues(view, button), {
      previous: page,
    });
    assert.equal(next.state.result.total, 1);
    assert.equal(next.state.result.hits[0].id, kept.id);
  }
});

async function widgetSearch(limit) {
  const split = entry("skill:alpha", { name: "Widget Alpha" });
  const source = entry("skill:beta", {
    name: "Beta",
    tasks: stated([{ verb: "review", object: "documentation" }]),
  });
  const index = await makeIndex([split, source]);
  const query = {
    limit,
    text: "widget",
    filters: {
      ...splitQuery.filters,
      category: "software-development",
      kind: "skill",
    },
  };
  const state = startFilteredNavigation(index, query);
  assert.equal(state.result.total, 0);
  assert.equal(state.result.hidden.total, 1);
  assert.deepEqual(formValues(state.view, "filter-submit").task, [
    query.filters.task,
  ]);
  return { index, split, source, query, state };
}

test("View details opens the updated task when a hidden match becomes visible", async () => {
  const { index, split, source, query, state } = await widgetSearch();
  await index.refresh("saved", [{ ...split, tasks: source.tasks }, source]);

  const page = filterRecoveryValueBoundariesView(state, index);
  assert.match(page.view.announcement, /1 of 1 result/);
  assert.equal(recoverySection(page.view), undefined);
  const values = formValues(page.view, "select-result-0");
  const selected = handleFilteredNavigation(index, values, { previous: page });
  assert.equal(selected.ok, true, selected.message);
  assert.equal(selected.kind, "selected");
  assert.equal(selected.selectedEntry.id, split.id);
  assert.deepEqual(selected.selectedEntry.tasks, source.tasks);
  assert.deepEqual(selected.state.filters, query.filters);
  assert.equal(selected.state.text, query.text);
  assert.equal(state.result.total, 0);
  assert.deepEqual(state.session.details(split.id).tasks, split.tasks);
});

test("deleting a newly visible result restores recovery and rejects its old selection", async () => {
  const { index, split, source, state } = await widgetSearch();
  const empty = filterRecoveryValueBoundariesView(state, index);
  assert.ok(recoverySection(empty.view));
  const exact = { ...source, id: "skill:exact", name: "Widget Exact" };
  await index.add("saved", [exact]);
  const visible = filterRecoveryValueBoundariesView(empty, index);
  assert.equal(visible.result.total, 1);
  assert.equal(recoverySection(visible.view), undefined);
  const selection = formValues(visible.view, "select-result-0");
  assert.deepEqual(selection.id, [exact.id]);

  await index.refresh("saved", [split, source]);
  let reads = 0;
  const refreshed = filterRecoveryValueBoundariesView(visible, {
    all() {
      reads += 1;
      return index.all();
    },
  });
  assert.equal(reads, 1);
  assert.deepEqual(refreshed.result, empty.result);
  assert.deepEqual(refreshed.view, empty.view);
  assert.equal(refreshed.session.details(exact.id), undefined);
  assert.equal(
    handleFilteredNavigation(index, selection, { previous: refreshed }).ok,
    false,
  );
});

test("refreshing a visible page keeps its offset until the page disappears", async () => {
  const { index, split, source, query } = await widgetSearch(1);
  const beta = { ...source, name: "Widget Beta" };
  const gamma = { ...source, id: "skill:gamma", name: "Widget Gamma" };
  await index.refresh("saved", [split, beta, gamma]);
  const first = startFilteredNavigation(index, query);
  const next = handleFilteredNavigation(
    index,
    formValues(first.view, "page-next"),
    {
      previous: first,
    },
  );
  assert.equal(next.ok, true, next.message);
  assert.equal(next.state.offset, 1);
  const oldSelection = formValues(next.view, "select-result-0");
  assert.deepEqual(oldSelection.id, [gamma.id]);

  const replacement = { ...gamma, id: "skill:zeta", name: "Widget Zeta" };
  await index.refresh("saved", [split, beta, replacement]);
  const page = filterRecoveryValueBoundariesView(next.state, index);
  assert.equal(page.offset, 1);
  assert.equal(page.limit, 1);
  assert.deepEqual(page.filters, query.filters);
  assert.equal(page.result.hits[0].id, replacement.id);
  assert.match(page.view.announcement, /1 of 2 results, page 2/);
  assert.equal(page.session.details(gamma.id), undefined);
  assert.equal(
    handleFilteredNavigation(index, oldSelection, { previous: page }).ok,
    false,
  );
  const selected = handleFilteredNavigation(
    index,
    formValues(page.view, "select-result-0"),
    { previous: page },
  );
  assert.equal(selected.ok, true, selected.message);
  assert.equal(selected.selectedEntry.id, replacement.id);

  await index.refresh("saved", [split, beta]);
  const last = filterRecoveryValueBoundariesView(page, index);
  assert.equal(last.offset, 0);
  assert.deepEqual(last.view, startFilteredNavigation(index, query).view);
  assert.equal(last.result.hits[0].id, beta.id);
  assert.equal(last.session.details(replacement.id), undefined);
});

test("a refresh with new matches keeps selection on the displayed page", async () => {
  const { index, split, source, state } = await widgetSearch(1);
  await index.refresh("saved", [
    split,
    { ...source, name: "Widget Beta" },
    { ...source, id: "skill:gamma", name: "Widget Gamma" },
  ]);

  const first = filterRecoveryValueBoundariesView(state, index);
  assert.equal(first.result.total, 2);
  assert.equal(first.result.hidden.total, 1);
  assert.equal(first.result.hits.length, 1);
  const selected = handleFilteredNavigation(
    index,
    formValues(first.view, "select-result-0"),
    { previous: first },
  );
  assert.equal(selected.ok, true, selected.message);
  assert.equal(selected.selectedEntry.id, first.result.hits[0].id);
  assert.equal(selected.view.title, "Widget Beta");

  const next = handleFilteredNavigation(
    index,
    formValues(first.view, "page-next"),
    {
      previous: first,
    },
  );
  assert.equal(next.ok, true, next.message);
  assert.equal(next.state.offset, 1);
  const secondValues = formValues(next.view, "select-result-0");
  assert.deepEqual(
    handleFilteredNavigation(index, secondValues, { previous: first }),
    {
      ok: false,
      message: "Selected result is not on the current page",
    },
  );
});

test("deleting the last split match removes its name, count and clear-filter advice", async () => {
  const { index, source, query, state } = await widgetSearch();
  await index.refresh("saved", [source]);

  const page = filterRecoveryValueBoundariesView(state, index);
  const { view } = page;
  const fresh = startFilteredNavigation(index, query);
  assert.equal(fresh.result.hidden.total, 0);
  assert.deepEqual(page.result, fresh.result);
  assert.equal(page.session.details("skill:alpha"), undefined);
  assert.doesNotMatch(
    renderNodes(view.body),
    /Widget Alpha|Hidden matches|clear-hidden-task|remove-task-filter/,
  );
  assert.doesNotMatch(view.announcement, /hidden|clear the task filter/i);
  assert.deepEqual(view, fresh.view);
});

test("deleting the selected task's source keeps Show results distinct from removing the task", async () => {
  const { index, split, query, state } = await widgetSearch();
  await index.refresh("saved", [split]);

  const page = filterRecoveryValueBoundariesView(state, index);
  const unchanged = handleFilteredNavigation(
    index,
    formValues(page.view, "filter-submit"),
    { previous: page },
  );
  assert.equal(unchanged.ok, true);
  assert.equal(unchanged.state.result.total, 0);
  assert.deepEqual(unchanged.state.filters, query.filters);
  assert.equal(unchanged.state.text, query.text);

  const removed = handleFilteredNavigation(
    index,
    formValues(page.view, "remove-task-filter"),
    { previous: page },
  );
  assert.equal(removed.ok, true);
  assert.equal(removed.state.result.total, 1);
  assert.equal(removed.state.result.hits[0].id, split.id);
  assert.deepEqual(removed.state.filters, {
    category: query.filters.category,
    kind: query.filters.kind,
  });
  assert.equal(removed.state.text, query.text);
});

test("a fresh session after a partial deletion previews only surviving results", async () => {
  const kept = entry("skill:a", { name: "Alpha" });
  const index = await makeIndex([kept, entry("skill:b")]);
  const before = index.all();
  await index.refresh("saved", [kept]);
  const state = startFilteredNavigation(index, splitQuery);
  assert.equal(state.result.hidden.total, 1);

  // An array from an older caller cannot establish which results still exist.
  const stale = filterRecoveryValueBoundariesView(state, before);
  assert.equal(stale, state);
  assert.ok(!recoverySection(stale.view), stale.view.announcement);

  const page = filterRecoveryValueBoundariesView(state, index);
  const { view } = page;
  const section = recoverySection(view);
  assert.ok(section);
  assert.deepEqual(
    nodes(section.children, "h3").map(({ children }) => children),
    [["Alpha — skill"]],
  );
  assert.match(renderNodes([section]), /Remove task filter \(1 result\)/);
  assert.match(view.announcement, /previews 1 result\./);
  const next = handleFilteredNavigation(
    index,
    formValues(view, "remove-task-filter"),
    { previous: page },
  );
  assert.equal(next.ok, true);
  assert.equal(next.state.result.total, 1);
  assert.equal(next.state.result.hits[0].id, kept.id);
});

for (const count of [3, 4]) {
  test(`refresh removes all ${count} hidden matches from recovery even with a retained session`, async () => {
    const index = await makeIndex(
      Array.from({ length: count }, (_, i) => entry(`skill:${i}`)),
    );
    const state = startFilteredNavigation(index, splitQuery);
    assert.equal(state.result.hidden.total, count);
    const section = recoverySection(
      filterRecoveryValueBoundariesView(state, index).view,
    );
    assert.equal(nodes(section.children, "h3").length, count);

    await index.refresh("saved", []);
    assert.ok(state.session.details("skill:0"));
    const { view } = filterRecoveryValueBoundariesView(state, index);
    assert.equal(recoverySection(view), undefined);
    const fresh = startFilteredNavigation(index, splitQuery);
    assert.equal(view.announcement, fresh.view.announcement);
    assert.doesNotMatch(renderNodes(view.body), /Code Helper|Hidden matches/);
    assert.deepEqual(formValues(view, "filter-submit").task, [
      splitQuery.filters.task,
    ]);
    assert.deepEqual(
      view,
      filterRecoveryValueBoundariesView(fresh, index).view,
    );
  });

  test(`changed task pairs are skipped in both directions at ${count} hidden hits`, async () => {
    const index = await makeIndex(
      Array.from({ length: count }, (_, i) => entry(`skill:${i}`)),
    );
    const before = index.all();
    const retained = startFilteredNavigation(index, splitQuery);
    await index.refresh(
      "saved",
      before.map(({ id }) =>
        entry(id, { tasks: stated([{ verb: "review", object: "code" }]) }),
      ),
    );
    const refreshed = startFilteredNavigation(index, splitQuery);
    assert.equal(refreshed.result.hidden.total, count);
    const changed = filterRecoveryValueBoundariesView(retained, index).view;
    assert.equal(recoverySection(changed), undefined);
    assert.match(renderNodes(changed.body), /value="review code"/);

    await index.refresh("saved", before);
    const restored = filterRecoveryValueBoundariesView(refreshed, index).view;
    assert.equal(recoverySection(restored), undefined);
    assert.match(renderNodes(restored.body), /value="review pull requests"/);
  });
}

test("a description-only refresh skips one row without changing the split match count", async () => {
  const { index, split, source, query } = await widgetSearch();
  const other = entry("skill:other", { name: "Widget Other" });
  await index.add("saved", [other]);
  const state = startFilteredNavigation(index, query);
  await index.refresh("saved", [
    split,
    source,
    { ...other, description: "New description" },
  ]);

  const retained = filterRecoveryValueBoundariesView(state, index);
  const current = filterRecoveryValueBoundariesView(retained, index);
  for (const [page, expected] of [
    [retained, ["Widget Alpha — skill"]],
    [current, ["Widget Alpha — skill", "Widget Other — skill"]],
  ]) {
    const section = recoverySection(page.view);
    assert.deepEqual(
      nodes(section.children, "h3").map(({ children }) => children[0]),
      expected,
    );
    for (const message of [page.view.announcement, renderNodes([section])]) {
      assert.match(message, /2 hidden matches have the required terms split/);
      assert.match(message, /previews 2 results\./);
    }
    const removed = handleFilteredNavigation(
      index,
      formValues(page.view, "remove-task-filter"),
      { previous: page },
    );
    assert.equal(removed.ok, true, removed.message);
    assert.equal(removed.state.result.total, 2);
  }
  assert.match(retained.view.announcement, /1 unchanged match/);
  assert.doesNotMatch(current.view.announcement, /unchanged match/);
});

test("the refreshed split count, blockers and origins exclude an exact match hidden only by type", async () => {
  const { index, source, state } = await widgetSearch();
  const blocked = entry("tool:blocked", {
    name: "Widget Blocked",
    kind: stated("tool"),
    description: "Check code review. Write documentation.",
  });
  delete blocked.tasks;
  const exact = {
    ...blocked,
    id: "tool:exact",
    name: "Widget Exact",
    tasks: source.tasks,
  };
  await index.add("saved", [blocked, exact]);

  const page = filterRecoveryValueBoundariesView(state, index);
  assert.equal(page.result.hidden.total, 3);
  const section = recoverySection(page.view);
  assert.doesNotMatch(renderNodes([section]), /Widget Blocked|Widget Exact/);
  assert.match(
    page.view.announcement,
    /2 hidden matches have the required terms split/,
  );
  assert.match(
    page.view.announcement,
    /Another active filter still excludes 1 of them/,
  );
  assert.match(page.view.announcement, /Some task values were inferred/);
  assert.match(page.view.announcement, /previews 1 result\./);
});

test("a partial refresh keeps unchanged evidence beyond the top three and previews all current results", async () => {
  const unchanged = entry("skill:z", { name: "Zinc" });
  const index = await makeIndex([
    entry("skill:a"),
    entry("skill:b"),
    entry("skill:c"),
    unchanged,
  ]);
  const state = startFilteredNavigation(index, splitQuery);
  assert.ok(!state.result.hidden.best.some(({ id }) => id === unchanged.id));

  await index.refresh("saved", [
    unchanged,
    entry("skill:a", {
      tasks: stated([
        { verb: "review", object: "code" },
        { verb: "write", object: "documentation" },
      ]),
    }),
    // The new namesake counts as a split match, but has no retained evidence.
    entry("skill:new", { name: unchanged.name }),
  ]);
  const page = filterRecoveryValueBoundariesView(state, index);
  const { view } = page;
  const section = recoverySection(view);
  assert.ok(section);
  assert.deepEqual(
    nodes(section.children, "h3").map(({ children }) => children),
    [["Zinc — skill (skill:z)"]],
  );
  assert.match(view.announcement, /3 hidden matches have/);
  assert.match(view.announcement, /1 unchanged match/);
  assert.match(view.announcement, /previews 3 results\./);
  assert.match(renderNodes([section]), /Remove task filter \(3 results\)/);
  const next = handleFilteredNavigation(
    index,
    formValues(view, "remove-task-filter"),
    { previous: page },
  );
  assert.equal(next.state.result.total, 3);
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
    "prepared",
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

test("raw entries are re-evaluated while prepared evidence keeps its inferred tasks without mutation", () => {
  const original = [
    entry("skill:immutable", {
      tasks: inferred([
        { verb: "review", object: "pull requests" },
        { verb: "update", object: "documentation" },
      ]),
    }),
  ];
  const snapshot = structuredClone(original);
  const { text, filters } = splitQuery;
  const recovery = buildFilterRecoveryValueBoundaries(
    original,
    text,
    filters,
    "prepared",
  );
  assert.deepEqual(recovery.candidates[0].tasks, snapshot[0].tasks.value);
  assert.equal(recovery.candidates[0].taskOrigin, "worked-out");
  assert.equal(
    buildFilterRecoveryValueBoundaries(original, text, filters),
    null,
  );
  assert.deepEqual(original, snapshot);
});
