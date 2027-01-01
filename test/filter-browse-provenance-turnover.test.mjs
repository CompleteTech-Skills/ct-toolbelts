import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry, taskText } from "../packages/core/src/index-entry.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { buildCategoryBrowseCounts } from "../packages/picker/src/filter-browse-category-counts.ts";
import {
  buildCategoryKindBreakdown,
  categoryKindBreakdownView,
} from "../packages/picker/src/filter-category-kind-breakdown.ts";
import { filterCategoryProvenanceReviewView } from "../packages/picker/src/filter-category-provenance-review.ts";
import { categoryTaskNavigationSection } from "../packages/picker/src/filter-category-task-navigation.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
} from "../packages/picker/src/filtered-result-navigation.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";

const documents = "documents-and-files";
const media = "design-and-media";
const text = "Atlas";
const task = "check links";
const alternate = "compare notes";
const limit = 2;
const stated = (value) => ({ value, origin: "stated" });

// Only the source's field declarations change. Names and descriptions supply
// the same values to inference, including a longer task that still matches.
function snapshot(mostlyStatedForLinks) {
  return [documents, media].flatMap((category) => {
    const prefix = category === documents ? "pdf" : "image";
    const majority = category === mostlyStatedForLinks;
    function entry(id, kind, label, categoryStated, taskStated, name = text) {
      const [verb, ...words] = label.split(" ");
      return checkIndexEntry({
        id: prefix + "-" + id,
        name: `${name} ${prefix} ${id}`,
        description: label + ".",
        kind: stated(kind),
        ...(categoryStated && { category: stated(category) }),
        ...(taskStated && {
          tasks: stated([{ verb, object: words.join(" ") }]),
        }),
        sources: stated(["Sample"]),
        private: false,
        mayBeSaved: true,
      });
    }
    return [
      entry("a", "skill", task, majority, !majority),
      entry("b", "skill", task, majority, majority),
      entry("c", "skill", task, !majority, !majority),
      entry("d", "tool", "check release links", majority, !majority),
      entry("e", "belt", task, !majority, majority),
      entry("f", "skill", alternate, !majority, majority),
      entry("g", "skill", alternate, !majority, majority),
      entry("h", "skill", alternate, !majority, majority),
      entry("i", "tool", alternate, !majority, majority),
      entry("j", "belt", alternate, !majority, majority),
      entry("outside", "skill", task, true, true, "Notebook"),
    ];
  });
}

function elements(nodes, tag) {
  return nodes.flatMap((node) =>
    typeof node === "string"
      ? []
      : [...(node.tag === tag ? [node] : []), ...elements(node.children, tag)],
  );
}

const content = (node) => node.children.join("");

function keyboardForm(view, label) {
  assert.deepEqual(accessibilityProblems(view), []);
  const order = checkKeyboardReadingOrder(view);
  assert.ok(order.matchesDocumentOrder);
  const buttons = order.keyboardOrder.filter((item) => item.tag === "button");
  assert.equal(
    buttons.filter((button) => button.label === label).length,
    1,
    label,
  );
  const form = elements(view.body, "form").find((form) =>
    elements([form], "button").some(
      (button) => button.attrs.type === "submit" && content(button) === label,
    ),
  );
  assert.ok(form, label);
  return form;
}

// Post only values from the chosen form. A task change moves from the
// currently selected option, so a stale selection cannot silently pass.
function submit(index, previous, form, filters, { offset = 0, key } = {}) {
  const values = {};
  for (const { attrs } of elements([form], "input")) {
    assert.equal(attrs.type, "hidden");
    assert.equal(attrs.disabled, undefined);
    (values[attrs.name] ??= []).push(attrs.value);
  }
  if (key) {
    const [select] = elements([form], "select");
    assert.equal(select.attrs.name, "task");
    const options = elements([select], "option").filter(
      (item) => !item.attrs.disabled,
    );
    const selected = options.filter((item) => item.attrs.selected);
    assert.deepEqual(
      selected.map((item) => item.attrs.value),
      [previous.filters.task],
    );
    const current = options.indexOf(selected[0]);
    const delta = { ArrowDown: 1, ArrowUp: -1 }[key];
    values[select.attrs.name] = [options[current + delta].attrs.value];
  }
  assert.deepEqual(values.action, ["filter-index"]);
  const outcome = handleFilteredNavigation(index, values, { previous });
  assert.ok(outcome.ok, outcome.message);
  assert.equal(outcome.kind, "results");
  assert.deepEqual(outcome.state.filters, filters);
  assert.equal(outcome.state.text, text);
  assert.equal(outcome.state.offset, offset);
  assert.equal(outcome.state.limit, limit);
  return outcome.state;
}

function counts(entries, field = "category") {
  const stated = entries.filter(
    (entry) => entry[field].origin === "stated",
  ).length;
  return { total: entries.length, stated, workedOut: entries.length - stated };
}

function labelled(value, field) {
  const origin =
    field.origin === "stated"
      ? "stated by the source"
      : "worked out by Tool Belts";
  return `${value} (${origin})`;
}

function checkRow(row, entry) {
  const { name, kind, category, tasks } = entry;
  assert.equal(content(elements([row], "h3")[0]), name);
  const terms = elements([row], "dt").map(content);
  const values = elements([row], "dd").map(content);
  const field = (term) => values[terms.indexOf(term)];
  assert.equal(field("Category"), labelled(category.value, category), name);
  assert.equal(field("Tasks"), labelled(taskText(tasks.value[0]), tasks), name);
  assert.equal(field("Type"), labelled(kind.value, kind), name);
  const line = content(elements([row], "p")[0]);
  assert.equal(
    line.includes("(worked out)"),
    category.origin === "worked-out",
    name,
  );
}

function checkReview(page, visible) {
  const review = filterCategoryProvenanceReviewView(page);
  const { stated, workedOut } = counts(visible);
  assert.equal(
    review.announcement,
    `Category origins for ${page.filters.category} on this page. ${stated} stated by the source, ${workedOut} worked out by Tool Belts. Clear category filter.`,
  );
  const headings = elements(review.body, "h3").map(content);
  const groups = elements(review.body, "ul");
  for (const [i, entry] of visible.entries()) {
    const heading =
      entry.category.origin === "stated"
        ? `Category stated by the source (${stated})`
        : `Category worked out by Tool Belts (${workedOut})`;
    const group = groups[headings.indexOf(heading)];
    assert.ok(group, heading);
    const expected = `Result ${page.offset + i + 1}. ${entry.name} (${entry.kind.value})`;
    assert.ok(
      elements([group], "li").map(content).includes(expected),
      expected,
    );
  }
}

// Compare the activated control with a separate search large enough to
// return every hit. Keep hidden matches out of the per-row assertions.
function checkPages(index, first) {
  const { filters } = first;
  const entries = index.all().map(inferFields);
  const { hits, total } = searchIndex(entries, { text, filters, limit: 50 });
  assert.ok(total > 0);
  assert.equal(hits.length, total);
  const matches = hits.map(({ id }) =>
    entries.find((entry) => entry.id === id),
  );
  let page = first;
  for (let offset = 0; offset < total; offset += limit) {
    if (offset) {
      page = submit(
        index,
        page,
        keyboardForm(page.view, "Next page"),
        filters,
        { offset },
      );
    }
    const visible = matches.slice(offset, offset + limit);
    assert.equal(page.result.total, total);
    const quantity = total === 1 ? "1 result" : `${total} results`;
    assert.ok(
      page.view.announcement.startsWith(
        `${visible.length} of ${quantity}, page ${offset / limit + 1}.`,
      ),
    );
    assert.deepEqual(page.result.hits, hits.slice(offset, offset + limit));
    assert.equal(
      page.result.nextOffset,
      offset + limit < total ? offset + limit : undefined,
    );
    const rows = elements(page.view.body, "ol").find(
      (node) => node.attrs.id === "filtered-results",
    ).children;
    assert.equal(rows.length, visible.length);
    for (const [i, entry] of visible.entries()) {
      assert.deepEqual(page.session.details(entry.id), entry);
      checkRow(rows[i], entry);
    }
    checkReview(page, visible);
  }
  return matches;
}

function browse(index, previous, category, total) {
  const { filters, view } = previous;
  const summary = buildCategoryBrowseCounts(index.all(), text, filters);
  const form = keyboardForm(view, `${category} (${total})`);
  const state = submit(index, previous, form, { ...filters, category });
  const matches = checkPages(index, state);
  const split = counts(matches);
  assert.equal(split.total, total);
  assert.deepEqual(
    summary.categories.find((row) => row.category === category),
    { category, ...split },
  );
  const [origins] = elements([form], "p");
  assert.equal(origins.attrs["aria-label"], `${category} category origins`);
  assert.equal(
    content(origins),
    `${split.stated} stated, ${split.workedOut} worked out by Tool Belts`,
  );
  return state;
}

function checkKinds(index, state) {
  const { filters } = state;
  const summary = buildCategoryKindBreakdown(index.all(), filters, text);
  const view = categoryKindBreakdownView(index.all(), filters, text);
  const kinds = ["skill", "tool", "belt"];
  assert.equal(summary.category, filters.category);
  assert.equal(summary.kinds.length, kinds.length);
  const buttons = elements(view.body, "button");
  const labels = [];
  let skills;
  for (const [i, kind] of kinds.entries()) {
    const label = content(buttons[i]);
    const selected = kind === filters.kind;
    const next = submit(index, state, keyboardForm(view, label), {
      ...filters,
      kind,
    });
    const split = counts(checkPages(index, next));
    assert.equal(split.total, kind === "skill" ? 3 : 1);
    assert.deepEqual(summary.kinds[i], { kind, selected, ...split });
    assert.equal(
      buttons[i].attrs["aria-current"],
      selected ? "true" : undefined,
    );
    const origin =
      split.workedOut === 0
        ? "stated by the source"
        : split.stated === 0
          ? "worked out by Tool Belts"
          : `stated for ${split.stated}, worked out by Tool Belts for ${split.workedOut}`;
    const name = kind === "skill" ? "3 skills" : `1 ${kind}`;
    assert.equal(
      label,
      `${name}${selected ? " (selected)" : ""}. Category ${origin}`,
    );
    labels.push(label);
    if (kind === "skill") skills = next;
  }

  const { category } = filters;
  if (filters.kind) {
    const clear = "Clear type filter to show 5 results";
    labels.push(clear);
    const all = submit(index, state, keyboardForm(view, clear), {
      category,
      task: filters.task,
    });
    assert.equal(all.result.total, summary.total);
  }
  assert.equal(summary.total, 5);
  assert.equal(
    view.announcement,
    `Result types in ${category}. 5 results across all types. ${labels.join(". ")}.`,
  );
  return skills;
}

test("category and type controls keep the same hits while their origin counts trade places", () => {
  let entries = snapshot(documents);
  const index = { all: () => entries };
  let page = startFilteredNavigation(index, { text, filters: { task }, limit });
  function inspect() {
    const results = [];
    for (const category of [documents, media]) {
      page = browse(index, page, category, 5);
      const skills = checkKinds(index, page);
      const other = category === documents ? media : documents;
      browse(index, skills, other, 3);
      const ids = page.session.rankedEvidence().map(({ id }) => id);
      results.push({
        ids,
        ...counts(ids.map((id) => page.session.details(id))),
      });
    }
    return results;
  }
  const before = inspect();
  entries = snapshot(media);
  page = submit(
    index,
    page,
    keyboardForm(page.view, `${media} (5)`),
    page.filters,
  );
  const after = inspect();
  assert.deepEqual(
    before.map((row) => row.stated),
    [3, 2],
  );
  assert.deepEqual(
    after,
    before.map(({ ids, total, stated, workedOut }) => ({
      ids,
      total,
      stated: workedOut,
      workedOut: stated,
    })),
  );
});

test("keyboard task changes return to refreshed option labels and spoken origins", () => {
  let entries = snapshot(documents);
  const index = { all: () => entries };
  const filters = { category: documents, kind: "skill", task };
  const original = startFilteredNavigation(index, { text, filters, limit });
  checkKinds(index, original);

  function changeTask(page, key, target) {
    const section = categoryTaskNavigationSection(
      entries.map(inferFields),
      page.filters,
      text,
    );
    const view = { ...page.view, body: [...page.view.body, section] };
    const form = keyboardForm(view, "Apply task filter");
    const order = checkKeyboardReadingOrder(view).keyboardOrder;
    const position = order.findIndex(({ id }) => id === "category-task");
    assert.equal(order[position].label, `Task in ${documents}`);
    assert.equal(order[position + 1].id, "apply-category-task");
    const next = submit(
      index,
      page,
      form,
      { ...filters, task: target },
      { key },
    );
    const matches = checkPages(index, next);
    const split = counts(matches, "tasks");
    const option = elements([form], "option").find(
      ({ attrs }) => attrs.value === target,
    );
    const origins = [];
    if (split.stated) origins.push(`${split.stated} stated by the source`);
    if (split.workedOut)
      origins.push(`${split.workedOut} inferred by Tool Belts`);
    assert.equal(content(option), `${target} (3 items, ${origins.join(", ")})`);
    browse(index, next, media, 3);
    checkKinds(index, next);
    return next;
  }

  const later = submit(
    index,
    original,
    keyboardForm(original.view, "Next page"),
    filters,
    { offset: limit },
  );
  const away = changeTask(later, "ArrowDown", alternate);
  entries = snapshot(media);
  const refreshed = submit(
    index,
    away,
    keyboardForm(away.view, `${documents} (3)`),
    away.filters,
  );
  checkKinds(index, refreshed);
  const returned = changeTask(refreshed, "ArrowUp", task);
  assert.deepEqual(
    returned.session.rankedEvidence(),
    original.session.rankedEvidence(),
  );
  assert.equal(original.session.details("pdf-c").category.origin, "worked-out");
  assert.equal(returned.session.details("pdf-c").category.origin, "stated");
});
