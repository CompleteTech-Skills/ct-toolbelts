import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  buildFilterRecoveryPagePreview,
  filterRecoveryPagePreviewView,
} from "../packages/picker/src/filter-recovery-page-preview.ts";
import {
  buildFilterRecoveryPreserveStated,
  filterRecoveryPreserveStatedView,
} from "../packages/picker/src/filter-recovery-preserve-stated.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
} from "../packages/picker/src/filtered-result-navigation.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const text = "release";
const kept = { category: "testing-and-quality", kind: "skill" };
const filters = { ...kept, task: "check spelling" };
const stated = (value) => ({ value, origin: "stated" });
const task = (object) => stated([{ verb: "check", object }]);

function entry(id, name, fields = {}) {
  return checkIndexEntry({
    id,
    name,
    category: stated(kept.category),
    kind: stated(kept.kind),
    sources: stated(["Sample"]),
    private: false,
    mayBeSaved: true,
    ...fields,
  });
}

function catalog(includeMissing) {
  // Name hits outrank description hits, even when the latter have earlier IDs.
  // The same task text can be inferred on one item and stated on another.
  return [
    entry("copy", "Copy review", {
      description: "Release notes.",
      tasks: task("links"),
    }),
    entry("titles", "Release titles", { description: "Check titles." }),
    entry("links", "Release links", { description: "Check links." }),
    entry("dates", "Release dates", { description: "Check dates." }),
    ...(includeMissing
      ? [entry("notes", "Notes overview", { description: "Release notes." })]
      : []),
    entry("proof", "Final review", {
      description: "Release notes.",
      tasks: task("dates"),
    }),
    // Each would leak into the recovery if another constraint were dropped.
    entry("newspaper", "Newspaper", { tasks: task("spelling") }),
    entry("calendar", "Release calendar", {
      category: stated("communication"),
    }),
    entry("tool", "Release tool", { kind: stated("tool") }),
  ];
}

function elements(nodes, tag) {
  return nodes.flatMap((node) =>
    typeof node === "string"
      ? []
      : [...(node.tag === tag ? [node] : []), ...elements(node.children, tag)],
  );
}

function removal(view) {
  assert.deepEqual(accessibilityProblems(view), []);
  const { keyboardOrder } = checkKeyboardReadingOrder(view);
  assert.equal(keyboardOrder.length, 1);
  const forms = elements(view.body, "form");
  assert.equal(forms.length, 1);
  const [button] = elements(forms[0].children, "button");
  assert.equal(button.attrs.type, "submit");
  assert.equal(button.attrs.id, keyboardOrder[0].id);

  const values = {};
  for (const { attrs } of elements(forms[0].children, "input")) {
    assert.equal(attrs.type, "hidden");
    (values[attrs.name] ??= []).push(attrs.value);
  }
  assert.deepEqual(values, {
    action: ["filter-index"],
    text: [text],
    category: [kept.category],
    kind: [kept.kind],
  });
  const paragraphs = elements(view.body, "p");
  const description = button.attrs["aria-describedby"]
    .split(" ")
    .map((id) => {
      const paragraph = paragraphs.find((p) => p.attrs.id === id);
      assert.ok(paragraph, id);
      return renderNodes(paragraph.children);
    })
    .join(" ");
  return { values, description, label: keyboardOrder[0].label };
}

function checkOriginCounts(recovery, view, action, added) {
  const counts = {
    inferred: added.filter(({ tasks }) => tasks?.origin === "worked-out")
      .length,
    stated: added.filter(({ tasks }) => tasks?.origin === "stated").length,
    absent: added.filter(({ tasks }) => tasks === undefined).length,
  };
  assert.deepEqual(recovery, {
    hasEmptyResults: true,
    currentCount: 0,
    suggestions: [{ filter: "task", found: added.length, counts }],
  });
  const breakdown = `${counts.inferred} inferred, ${counts.stated} stated, ${counts.absent} absent`;
  assert.equal(
    action.label,
    `Remove the task filter (${added.length} results)`,
  );
  assert.equal(action.description, `Removed task field: ${breakdown}.`);
  assert.equal(
    view.announcement,
    `0 results; remove the task filter (${added.length} results: ${breakdown}).`,
  );
}

function checkPageItems(view, firstPage, later) {
  const [list] = elements(view.body, "ul");
  const [button] = elements(view.body, "button");
  assert.ok(list.attrs.id);
  assert.equal(button.attrs["aria-details"], list.attrs.id);
  const items = elements(list.children, "li");
  assert.equal(items.length, firstPage.length);
  for (const [position, { name, tasks }] of firstPage.entries()) {
    const item = items[position];
    const [heading] = elements(item.children, "strong");
    assert.equal(
      renderNodes(heading.children),
      `Rank ${position + 1}. ${name}`,
    );
    const label =
      tasks?.origin === "worked-out"
        ? "worked out by Tool Belts"
        : "stated by the source";
    const expected = tasks
      ? `check ${tasks.value[0].object} (${label})`
      : "None listed";
    const taskIndex = elements(item.children, "dt").findIndex(
      (dt) => renderNodes(dt.children) === "Tasks",
    );
    assert.notEqual(taskIndex, -1, name);
    const field = elements(item.children, "dd")[taskIndex];
    assert.equal(renderNodes(field.children), expected, name);
  }
  const html = renderNodes(view.body);
  for (const { name } of later) assert.ok(!html.includes(name), name);
}

for (const includeMissing of [false, true]) {
  const scenario = includeMissing
    ? "with a missing task at rank five"
    : "with tasks on every match";
  for (const limit of [3, 4, 5]) {
    test(`task recovery counts stated matches from rank four, page size ${limit}, ${scenario}`, () => {
      const entries = catalog(includeMissing);
      const index = { all: () => entries };
      const current = startFilteredNavigation(index, { text, filters, limit });
      assert.equal(current.result.total, 0);
      const before = new Set(
        current.session.rankedEvidence().map(({ id }) => id),
      );
      const original = structuredClone({
        entries,
        result: current.result,
        view: current.view,
      });

      // Only the count builder expects entries with inference already applied.
      const prepared = entries.map(inferFields);
      const recovery = buildFilterRecoveryPreserveStated(prepared, current);
      const preview = buildFilterRecoveryPagePreview(index, current);
      const originsView = filterRecoveryPreserveStatedView(entries, current);
      const pageView = filterRecoveryPagePreviewView(preview);
      const origins = removal(originsView);
      const page = removal(pageView);

      assert.deepEqual(prepared, entries.map(inferFields));
      assert.deepEqual(
        { entries, result: current.result, view: current.view },
        original,
      );
      assert.deepEqual(current.filters, filters);
      assert.equal(current.text, text);
      assert.equal(current.limit, limit);
      assert.equal(current.offset, 0);
      assert.equal(current.selectedEntry, null);
      assert.deepEqual(current.session.rankedEvidence(), []);

      // Submit the actual button's fields only after checking the empty state.
      const next = handleFilteredNavigation(index, page.values, {
        previous: current,
      });
      assert.equal(next.ok, true, next.message);
      assert.equal(next.kind, "results");
      const { result, session } = next.state;
      assert.equal(next.state.text, text);
      assert.deepEqual(next.state.filters, kept);
      assert.equal(next.state.limit, limit);
      assert.equal(next.state.offset, 0);

      // Ranked evidence covers all pages, including entries outside the
      // empty result's short list of hidden examples.
      const all = session.rankedEvidence().map(({ id }) => session.details(id));
      assert.equal(all.length, result.total);
      const added = all.filter(({ id }) => !before.has(id));
      assert.deepEqual(
        added.map(({ id, tasks }) => [id, tasks?.origin]),
        [
          ["dates", "worked-out"],
          ["links", "worked-out"],
          ["titles", "worked-out"],
          ["copy", "stated"],
          ...(includeMissing ? [["notes", undefined]] : []),
          ["proof", "stated"],
        ],
      );

      checkOriginCounts(recovery, originsView, origins, added);

      const first = result.hits.map(({ id }) => session.details(id));
      assert.deepEqual(first, all.slice(0, limit));
      const later = all.slice(limit);
      const newLater = later.filter(({ id }) => !before.has(id));
      assert.equal(preview.currentCount, 0);
      assert.deepEqual(preview.filters, filters);
      assert.equal(preview.text, text);
      assert.equal(preview.limit, limit);
      assert.equal(preview.suggestions.length, 1);
      const [row] = preview.suggestions;
      assert.equal(row.filter, "task");
      assert.deepEqual(row.remainingFilters, kept);
      assert.equal(row.total, result.total);
      assert.deepEqual(
        row.newOnFirstPage,
        first.map(({ id, name, kind, category, tasks }, i) => ({
          id,
          name,
          kind,
          category,
          tasks,
          rank: i + 1,
        })),
      );
      assert.equal(row.beyondFirstPage, later.length);
      assert.equal(row.newBeyondFirstPage, newLater.length);

      const unit = later.length === 1 ? "match" : "matches";
      const extra = later.length ? ` (${newLater.length} newly visible)` : "";
      const summary = `${first.length} new matches on the first page. ${later.length} ${unit} beyond the first page${extra}.`;
      assert.equal(page.label, `Remove the task filter “${filters.task}”`);
      assert.equal(
        pageView.announcement,
        `Preview without the task filter. ${summary}`,
      );
      assert.equal(
        page.description,
        `Keep the search “${text}”, category “${kept.category}”, and type “${kept.kind}”. ${summary}`,
      );
      checkPageItems(pageView, first, later);
    });
  }
}
