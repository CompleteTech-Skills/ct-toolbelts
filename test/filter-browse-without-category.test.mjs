import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
} from "../packages/picker/src/filtered-result-navigation.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function entry(id, kind, options = {}) {
  return {
    id,
    name: `Bundle ${id}`,
    kind: marked(kind, options.kindOrigin ?? "stated"),
    sources: marked([`https://example.test/${id}`]),
    private: false,
    mayBeSaved: true,
    ...(options.category === undefined ? {} : { category: options.category }),
    ...(options.tasks === undefined ? {} : { tasks: options.tasks }),
    description: "A bundle entry for the same offline browse task.",
  };
}

function findNodes(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    if (Array.isArray(node.children))
      findNodes(node.children, predicate, found);
  }
  return found;
}

function textOf(node) {
  return typeof node === "string"
    ? node
    : (node.children ?? []).map(textOf).join("");
}

function fieldsOf(form) {
  const fields = {};
  for (const input of findNodes(
    form.children,
    (node) => node.tag === "input",
  )) {
    fields[input.attrs.name] = [String(input.attrs.value ?? "")];
  }
  return fields;
}

function formForButton(view, id) {
  return findNodes(view.body, (node) => node.tag === "form").find(
    (form) =>
      findNodes(
        form.children,
        (node) => node.tag === "button" && node.attrs.id === id,
      ).length > 0,
  );
}

function filterFormValues(view, category, kind) {
  const form = findNodes(view.body, (node) => node.tag === "form").find(
    (candidate) =>
      findNodes([candidate], (node) => node.tag === "select").length === 3,
  );
  assert.ok(form, "picker filter form is present");
  const values = { action: ["filter-index"] };
  const search = findNodes(
    [form],
    (node) => node.tag === "input" && node.attrs.name === "text",
  )[0];
  if (search?.attrs.value) values.text = [search.attrs.value];
  values.category = [category];
  values.kind = [kind];
  return values;
}

function resultRows(view) {
  return findNodes(
    view.body,
    (node) =>
      node.tag === "li" &&
      String(node.attrs.id ?? "").startsWith("result-item-"),
  ).map((item) => {
    const terms = findNodes([item], (node) => node.tag === "dt").map(textOf);
    const definitions = findNodes([item], (node) => node.tag === "dd").map(
      textOf,
    );
    const heading = findNodes([item], (node) => node.tag === "h3")[0];
    return {
      name: textOf(heading),
      category: definitions[terms.indexOf("Category")],
      kind: definitions[terms.indexOf("Type")],
      task: definitions[terms.indexOf("Tasks")],
    };
  });
}

test("other browsing keeps uncategorized matches recoverable and preserves text, kind, origins, and pages", () => {
  const entries = [
    entry("unknown-tool-a", "tool", {
      kindOrigin: "worked-out",
      tasks: marked([{ verb: "check", object: "bundle labels" }], "worked-out"),
    }),
    entry("explicit-other-tool-a", "tool", {
      category: marked("other", "stated"),
      tasks: marked([{ verb: "check", object: "bundle labels" }], "stated"),
    }),
    entry("unknown-tool-b", "tool", {
      tasks: marked([{ verb: "check", object: "bundle labels" }], "stated"),
    }),
    entry("explicit-other-tool-b", "tool", {
      category: marked("other", "stated"),
      tasks: marked([{ verb: "check", object: "bundle labels" }], "worked-out"),
    }),
    entry("unknown-skill", "skill", {
      tasks: marked([{ verb: "organize", object: "bundle notes" }], "stated"),
    }),
    entry("other-belt", "belt", {
      category: marked("other", "stated"),
      tasks: marked([{ verb: "check", object: "bundle labels" }], "worked-out"),
    }),
  ];
  const index = { all: () => structuredClone(entries) };
  const initial = startFilteredNavigation(index, { text: "bundle", limit: 1 });
  assert.equal(initial.result?.total, entries.length);
  assert.deepEqual(accessibilityProblems(initial.view), []);

  const otherForm = formForButton(initial.view, "browse-category-other");
  assert.ok(otherForm, "other has a keyboard reachable browse form");
  const chosenOther = handleFilteredNavigation(index, fieldsOf(otherForm), {
    previous: initial,
  });
  assert.equal(chosenOther.ok, true);
  assert.equal(chosenOther.state.result?.total, 6);
  const otherIds = [];
  let otherPage = chosenOther.state;
  while (true) {
    otherIds.push(...otherPage.result.hits.map((hit) => hit.id));
    if (otherPage.result.nextOffset === undefined) break;
    const next = handleFilteredNavigation(
      index,
      fieldsOf(formForButton(otherPage.view, "page-next")),
      { previous: otherPage },
    );
    assert.equal(next.ok, true);
    otherPage = next.state;
  }
  assert.deepEqual(
    otherIds.sort(),
    [
      "explicit-other-tool-a",
      "explicit-other-tool-b",
      "other-belt",
      "unknown-tool-a",
      "unknown-skill",
      "unknown-tool-b",
    ].sort(),
  );

  const narrowed = handleFilteredNavigation(
    index,
    {
      action: ["filter-index"],
      text: ["bundle"],
      category: ["other"],
      kind: ["tool"],
    },
    { previous: chosenOther.state },
  );
  assert.equal(narrowed.ok, true);
  assert.deepEqual(
    narrowed.state.result?.hits.map((hit) => hit.id),
    ["explicit-other-tool-a"],
  );
  assert.equal(narrowed.state.result?.total, 4);
  assert.equal(narrowed.state.result?.nextOffset, 1);
  assert.equal(narrowed.state.text, "bundle");
  assert.deepEqual(narrowed.state.filters, { category: "other", kind: "tool" });
  assert.deepEqual(accessibilityProblems(narrowed.view), []);

  const firstRow = resultRows(narrowed.view)[0];
  assert.deepEqual(firstRow, {
    name: "Bundle explicit-other-tool-a",
    category: "other (stated by the source)",
    kind: "tool (stated by the source)",
    task: "check bundle labels (stated by the source)",
  });

  const resetFields = filterFormValues(narrowed.view, "", "tool");
  assert.deepEqual(resetFields, {
    action: ["filter-index"],
    text: ["bundle"],
    category: [""],
    kind: ["tool"],
  });
  const recovered = handleFilteredNavigation(index, resetFields, {
    previous: narrowed.state,
  });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.state.text, "bundle");
  assert.deepEqual(recovered.state.filters, { kind: "tool" });
  assert.equal(recovered.state.result?.total, 4);
  assert.deepEqual(
    recovered.state.result?.hits.map((hit) => hit.id),
    ["explicit-other-tool-a"],
  );
  assert.equal(recovered.state.result?.nextOffset, 1);
  assert.deepEqual(accessibilityProblems(recovered.view), []);

  const pageIds = [];
  let page = recovered.state;
  while (true) {
    assert.equal(page.text, "bundle");
    assert.deepEqual(page.filters, { kind: "tool" });
    assert.equal(page.result?.hits.length, 1);
    pageIds.push(...page.result.hits.map((hit) => hit.id));
    const rows = resultRows(page.view);
    assert.equal(rows.length, 1);
    const id = page.result.hits[0].id;
    const categoryOrigin = id.startsWith("explicit-other")
      ? "stated by the source"
      : "worked out by Tool Belts";
    assert.equal(rows[0].category, `other (${categoryOrigin})`);
    const html = renderNodes(page.view.body);
    assert.match(
      html,
      /tool \((stated by the source|worked out by Tool Belts)\)/,
    );
    if (rows[0].task !== "None listed") {
      assert.match(
        rows[0].task,
        /check bundle labels \((stated by the source|worked out by Tool Belts)\)/,
      );
    }
    if (page.result.nextOffset === undefined) break;
    const nextForm = formForButton(page.view, "page-next");
    assert.ok(nextForm);
    const next = handleFilteredNavigation(index, fieldsOf(nextForm), {
      previous: page,
    });
    assert.equal(next.ok, true);
    page = next.state;
  }
  assert.deepEqual(
    pageIds.sort(),
    [
      "explicit-other-tool-a",
      "explicit-other-tool-b",
      "unknown-tool-a",
      "unknown-tool-b",
    ].sort(),
  );
  const explicitOther = handleFilteredNavigation(
    index,
    {
      action: ["filter-index"],
      text: ["bundle"],
      category: ["other"],
      kind: ["tool"],
    },
    { previous: recovered.state },
  );
  assert.equal(explicitOther.ok, true);
  assert.equal(explicitOther.state.result?.total, 4);
  assert.deepEqual(
    explicitOther.state.result?.hits.map((hit) => hit.id),
    ["explicit-other-tool-a"],
  );
  const explicitOtherNext = handleFilteredNavigation(
    index,
    fieldsOf(formForButton(explicitOther.view, "page-next")),
    { previous: explicitOther.state },
  );
  assert.equal(explicitOtherNext.ok, true);
  assert.deepEqual(
    explicitOtherNext.state.result?.hits.map((hit) => hit.id),
    ["explicit-other-tool-b"],
  );
});
