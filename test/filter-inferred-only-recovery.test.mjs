import assert from "node:assert/strict";
import test from "node:test";
import { entryFromListing } from "../packages/core/src/index-entry.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  buildFilterInferredOnlyRecovery,
  filterInferredOnlyRecoveryView,
} from "../packages/picker/src/filter-inferred-only-recovery.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
} from "../packages/picker/src/filtered-result-navigation.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const stated = (value) => ({ value, origin: "stated" });
const inferred = (value) => ({ value, origin: "worked-out" });
const category = "documents-and-files";
const text = "Ｗorkbooks";
const tasks = stated([{ verb: "convert", object: "workbook files" }]);

function entry(id, overrides = {}) {
  return {
    id,
    name: "Workbook Converter",
    kind: stated("belt"),
    description: "Review security vulnerabilities.",
    tasks,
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

function explanation(view) {
  return nodes(view.body, "section").find(
    ({ attrs }) => attrs.id === "category-recovery",
  );
}

function formValues(view, buttonId) {
  const form = nodes(view.body, "form").find(({ children }) =>
    nodes(children, "button").some(({ attrs }) => attrs.id === buttonId),
  );
  assert.ok(form);
  return Object.fromEntries(
    nodes(form.children, "input").map(({ attrs }) => [
      attrs.name,
      [attrs.value],
    ]),
  );
}

test("a guessed belt category hides a namesake beside a correctly labelled skill until the source corrects it", async () => {
  let stored = "";
  const index = await openLocalIndex({
    async read() {
      return stored;
    },
    async replace(value) {
      stored = value;
    },
  });
  const belt = entry("belt:converter");
  const skill = entry("skill:converter", {
    kind: stated("skill"),
    category: stated(category),
  });
  await index.add("saved", [belt, skill]);
  const before = stored;
  const query = { text, filters: { category } };
  const state = startFilteredNavigation(index, query);
  assert.deepEqual(
    state.result.hits.map((hit) => hit.id),
    [skill.id],
  );
  assert.deepEqual(
    state.session.details(belt.id).category,
    inferred("security"),
  );
  const original = structuredClone([state.view, state.result, state.filters]);
  const view = filterInferredOnlyRecoveryView(state, index.all());
  assert.deepEqual(accessibilityProblems(view), []);
  assert.match(view.announcement, /1 text match.*Tool Belts worked out/);
  const html = renderNodes(view.body);
  assert.match(
    html,
    /Workbook Converter.*documents-and-files \(stated by the source\).*Why the category filter hides matches.*Workbook Converter.*belt.*Tool Belts chose.*security.*Clear the category filter/,
  );
  const section = explanation(view);
  assert.equal(nodes(section.children, "li").length, 1);
  assert.match(
    renderNodes([section]),
    /Clearing the category filter would show this match/,
  );
  assert.deepEqual([state.view, state.result, state.filters], original);
  assert.equal(stored, before);
  assert.equal(
    index.all().find((item) => item.id === belt.id).category,
    undefined,
  );

  const selected = handleFilteredNavigation(
    index,
    formValues(view, "select-result-0"),
    { previous: state },
  );
  assert.equal(selected.kind, "selected");
  assert.equal(
    filterInferredOnlyRecoveryView(selected.state, index.all()),
    selected.view,
  );
  await index.replaceScope("saved", [
    { ...belt, category: stated(category) },
    skill,
  ]);
  const corrected = stored;
  const refreshed = startFilteredNavigation(index, query);
  assert.equal(refreshed.result.total, 2);
  assert.deepEqual(
    refreshed.session.details(belt.id).category,
    stated(category),
  );
  const after = filterInferredOnlyRecoveryView(refreshed, index.all());
  assert.equal(after, refreshed.view);
  assert.doesNotMatch(
    renderNodes(after.body),
    /security \(worked out|category-recovery/,
  );
  assert.equal(stored, corrected);
});

test("hidden matches show IDs only for names that look alike after spacing collapses", () => {
  const entries = [
    entry("a"),
    entry("b", { name: "Workbook  Converter" }),
    entry("c", { name: "Workbook  Viewer" }),
  ];
  const state = startFilteredNavigation(
    { all: () => entries },
    { text: "Workbook", filters: { category } },
  );
  const view = filterInferredOnlyRecoveryView(state, entries);
  const headings = nodes(explanation(view).children, "h3");
  assert.deepEqual(
    headings.map((heading) => renderNodes(heading.children)),
    [
      "Workbook Converter — belt (a)",
      "Workbook Converter — belt (b)",
      "Workbook Viewer — belt",
    ],
  );
});

function skillListing(name, path, categories) {
  return entryFromListing(
    {
      name,
      repo: "github.com/example/tools",
      path,
      listingUrl: "https://example.org/tools",
      sources: ["Example"],
      categories,
    },
    { mayBeSaved: true },
  );
}

test("Tool Belts can choose a primary category from labels the source supplied", () => {
  const categories = ["security", "infrastructure"];
  const skill = skillListing("Workbook audit", "skills/audit", categories);
  const entries = [skill];
  const state = startFilteredNavigation(
    { all: () => entries },
    { text: "Workbook", filters: { category } },
  );
  const match = state.session.details(skill.id);
  assert.deepEqual(match.sourceCategories, categories);
  assert.deepEqual(match.category, inferred("security"));

  const section = explanation(filterInferredOnlyRecoveryView(state, entries));
  const html = renderNodes([section]);
  assert.match(html, /Tool Belts chose “security” as the primary category/);
  assert.doesNotMatch(html, /source did not supply/i);
});

function hiddenHeadings(entries) {
  const original = structuredClone(entries);
  const state = startFilteredNavigation(
    { all: () => entries },
    { text: "Workbook", filters: { category } },
  );
  const view = filterInferredOnlyRecoveryView(state, entries);
  assert.deepEqual(entries, original);
  return nodes(explanation(view).children, "h3").map((heading) =>
    renderNodes(heading.children)
      .replace(/[ \t\n\f\r]+/g, " ")
      .normalize("NFC"),
  );
}

test("canonically equivalent skill names show both distinct paths", () => {
  const headings = hiddenHeadings([
    skillListing("Workbook Café", "skills/one"),
    skillListing("Workbook Cafe\u0301", "skills/two"),
  ]);
  assert.equal(new Set(headings).size, 2);
  for (const path of ["skills/one", "skills/two"]) {
    assert.ok(headings.some((heading) => heading.includes(path)));
  }
});

test("canonically equivalent skill paths remain distinct in rendered headings", () => {
  const headings = hiddenHeadings([
    skillListing("Workbook", "skills/Café"),
    skillListing("Workbook", "skills/Cafe\u0301"),
  ]);
  assert.equal(new Set(headings).size, 2);
});

test("default-ignorable characters in names do not hide namesake IDs", () => {
  const headings = hiddenHeadings([
    skillListing("Workbook Café", "skills/one"),
    skillListing("Workbook Cafe\u200B\u0301", "skills/two"),
    skillListing("Workbook \u2060 Café", "skills/three"),
    skillListing("Workbook Viewer", "skills/viewer"),
  ]);
  for (const path of ["skills/one", "skills/two", "skills/three"]) {
    assert.ok(headings.some((heading) => heading.includes(path)));
  }
  assert.ok(headings.includes("Workbook Viewer — skill"));
});

test("name comparison preserves emoji presentation and adds no visible spaces", () => {
  const headings = hiddenHeadings([
    skillListing("Workbook ✈ Guide", "skills/plain"),
    skillListing("Workbook ✈\uFE0F Guide", "skills/emoji"),
    skillListing("Workbook ✈ Gui\uFEFFde", "skills/zero"),
  ]);
  for (const [path, name] of [
    ["skills/plain", "Workbook ✈ Guide"],
    ["skills/emoji", "Workbook ✈\uFE0F Guide"],
    ["skills/zero", "Workbook ✈ Guide"],
  ]) {
    const heading = headings.find((value) => value.includes(path));
    assert.ok(heading?.startsWith(name + " — skill"));
  }
});

test("namesake IDs visibly distinguish default-ignorable characters from literal escapes", () => {
  const headings = hiddenHeadings(
    ["BookA", "Book\u200BA", "Book%E2%80%8BA", "Book\u{E0100}A"].map((path) =>
      skillListing("Workbook", "skills/" + path),
    ),
  );
  assert.equal(headings.length, 4);
  assert.equal(
    headings.filter((heading) => heading.includes("%E2%80%8B")).length,
    1,
  );
  for (const path of [
    "BookA",
    "Book%E2%80%8BA",
    "Book%25E2%2580%258BA",
    "Book%F3%A0%84%80A",
  ]) {
    assert.ok(headings.some((heading) => heading.includes("skills/" + path)));
  }
});

test("namesake skill paths stay distinct after HTML collapses whitespace in headings", () => {
  const entries = ["skills/Book A", "skills/Book  A", "skills/Book%20A"].map(
    (path) => skillListing("Workbook Converter", path),
  );
  const headings = hiddenHeadings(entries);
  assert.equal(new Set(headings).size, entries.length);
  for (const path of [
    "skills/Book%20A",
    "skills/Book%20%20A",
    "skills/Book%2520A",
  ]) {
    assert.ok(headings.some((heading) => heading.includes(path)));
  }
});

test("all category exclusions follow search rank, with missing, stated and inferred other kept distinct", () => {
  const entries = [
    entry("e", { category: inferred("other"), name: "Workbook & Notes" }),
    entry("d"),
    entry("c", { category: stated("other") }),
    entry("b", { category: stated("security") }),
    entry("a", { category: stated("security") }),
    entry("visible", { category: inferred(category) }),
    entry("unrelated", {
      name: "Different",
      tasks: undefined,
      category: inferred("security"),
    }),
  ];
  const original = structuredClone(entries);
  const result = searchIndex(entries, { text, filters: { category } });
  assert.equal(result.hidden.total, 5);
  assert.deepEqual(
    result.hidden.best.map((hit) => hit.id),
    ["a", "b", "c"],
  );
  const { section, announcement } = buildFilterInferredOnlyRecovery(
    entries,
    text,
    { category },
  );
  assert.match(announcement, /1 text match.*Tool Belts worked out/);
  const rows = nodes(section.children, "li").map((row) => renderNodes([row]));
  assert.equal(rows.length, 5);
  assert.match(
    rows[0],
    /Workbook Converter.*belt.*\(a\).*source stated.*security/,
  );
  assert.match(
    rows[1],
    /Workbook Converter.*belt.*\(b\).*source stated.*security/,
  );
  assert.match(rows[2], /source stated.*other/);
  assert.match(rows[3], /No category/);
  assert.doesNotMatch(rows[3], /worked out|other/);
  assert.match(rows[4], /Workbook &amp; Notes.*Tool Belts chose.*other/);
  assert.doesNotMatch(rows[4], /\(e\)/);
  assert.deepEqual(entries, original);
});

test("the explanation precedes explicit controls and predicts exactly which matches clearing category restores", () => {
  const differentTask = stated([{ verb: "list", object: "records" }]);
  const entries = [
    entry("a"),
    entry("b", { tasks: differentTask }),
    entry("c", { kind: stated("skill") }),
    entry("d", { kind: stated("skill"), tasks: differentTask }),
    entry("e", { category: stated(category), tasks: differentTask }),
  ];
  const filters = { category, task: "Convert files", kind: "belt" };
  const index = { all: () => entries };
  const before = structuredClone([entries, filters]);
  const state = startFilteredNavigation(index, { text, filters, limit: 1 });
  assert.equal(state.result.total, 0);
  assert.equal(state.result.hidden.total, 5);
  const view = filterInferredOnlyRecoveryView(state, entries);
  const section = explanation(view);
  const rows = nodes(section.children, "li").map((row) => renderNodes([row]));
  assert.equal(rows.length, 4);
  assert.match(rows[0], /Clearing the category filter would show this match/);
  assert.match(rows[1], /still.*task “Convert files”/);
  assert.doesNotMatch(rows[1], /type “belt”/);
  assert.match(rows[2], /still.*type “belt”/);
  assert.doesNotMatch(rows[2], /task “Convert files”/);
  assert.match(rows[3], /still.*task “Convert files” and type “belt”/);
  assert.deepEqual(accessibilityProblems(view), []);
  const order = checkKeyboardReadingOrder(view);
  assert.equal(order.matchesDocumentOrder, true);
  assert.deepEqual(
    order.keyboardOrder.map((control) => control.id),
    checkKeyboardReadingOrder(state.view).keyboardOrder.map(
      (control) => control.id,
    ),
  );
  const html = renderNodes(view.body);
  assert.match(
    html,
    /<h2[^>]*>Why the category filter hides matches<\/h2>.*documents-and-files.*<ol>.*<li>.*<h3>.*security.*still.*<\/ol>.*clear-hidden-category/,
  );
  assert.deepEqual([entries, filters], before);
  assert.deepEqual(state.filters, filters);
  const values = formValues(view, "clear-hidden-category");
  assert.deepEqual(values, {
    action: ["filter-index"],
    text: [text],
    task: [filters.task],
    kind: [filters.kind],
  });
  const cleared = handleFilteredNavigation(index, values, { previous: state });
  assert.equal(cleared.kind, "results");
  assert.equal(cleared.state.result.total, 1);
  assert.equal(cleared.state.result.hits[0].id, "a");
  assert.equal(
    filterInferredOnlyRecoveryView(cleared.state, entries),
    cleared.view,
  );
  assert.deepEqual([entries, filters], before);
});

test("no inference warning for browsing, unrelated text, absent or stated categories, or a task-only exclusion", () => {
  const guessed = entry("guess", { category: inferred("security") });
  for (const [entries, words, filters] of [
    [[guessed], "", { category }],
    [[guessed], "?!", { category }],
    [[guessed], "oranges", { category }],
    [[guessed], text, {}],
    [[guessed], text, { category: "security", task: "list records" }],
    [
      [entry("missing"), entry("stated", { category: stated("security") })],
      text,
      { category },
    ],
  ]) {
    assert.equal(
      buildFilterInferredOnlyRecovery(entries, words, filters),
      null,
    );
  }
});

test("a source can confirm the same category without changing hidden totals or the first three hits", () => {
  const filters = { category, kind: "skill" };
  const others = ["a", "b", "c"].map((id) =>
    entry(id, { category: stated("other") }),
  );
  const target = entry("last");
  const entries = [...others, target];
  const initial = startFilteredNavigation(
    { all: () => entries },
    { text, filters },
  );
  const view = filterInferredOnlyRecoveryView(initial, entries);
  assert.match(view.announcement, /1 text match.*Tool Belts worked out/);
  const section = renderNodes([explanation(view)]);
  assert.match(
    section,
    /last.*Tool Belts chose “security” as the primary category.*still.*type “skill”/,
  );
  assert.doesNotMatch(section, /would show this match/);

  const updated = [...others, { ...target, category: stated("security") }];
  const refreshed = startFilteredNavigation(
    { all: () => updated },
    { text, filters },
  );
  assert.deepEqual(refreshed.result, initial.result);
  assert.equal(
    filterInferredOnlyRecoveryView(refreshed, updated),
    refreshed.view,
  );
  assert.deepEqual(refreshed.filters, filters);
});
