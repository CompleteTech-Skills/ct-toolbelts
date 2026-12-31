import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { filterActiveChoiceSummary } from "../packages/picker/src/filter-active-choice-summary.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
} from "../packages/picker/src/filtered-result-navigation.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function entry(
  id,
  name,
  {
    task = "Write tests",
    taskOrigin = "stated",
    category = "testing-and-quality",
    categoryOrigin = "stated",
    kind = "skill",
    kindOrigin = "stated",
  } = {},
) {
  return {
    id,
    name,
    description: "write useful tests",
    kind: marked(kind, kindOrigin),
    tasks: marked(
      [
        {
          verb: task.split(" ")[0].toLowerCase(),
          object: task.split(" ").slice(1).join(" ").toLowerCase(),
        },
      ],
      taskOrigin,
    ),
    category: marked(category, categoryOrigin),
    sources: marked(["https://example.test"]),
    private: false,
    mayBeSaved: true,
  };
}

function find(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    find(node.children, predicate, found);
  }
  return found;
}

function formValues(form) {
  const values = {};
  for (const input of find(
    form.children,
    (node) => node.tag === "input" && node.attrs.type === "hidden",
  )) {
    values[input.attrs.name] = [
      ...(values[input.attrs.name] ?? []),
      input.attrs.value,
    ];
  }
  return values;
}

function formFor(view, id) {
  return find(view.body, (node) => node.tag === "form").find(
    (form) =>
      find(
        form.children,
        (child) => child.tag === "button" && child.attrs.id === id,
      ).length > 0,
  );
}

function memoryFile() {
  let value = "";
  return {
    async read() {
      return value;
    },
    async replace(next) {
      value = next;
    },
  };
}

test("active choice removal preserves the query and other filters, resets paging, and reports origins", async () => {
  const index = await openLocalIndex(memoryFile());
  const repeated = [
    entry("one", "One", { taskOrigin: "stated" }),
    entry("two", "Two", {
      taskOrigin: "worked-out",
      categoryOrigin: "worked-out",
    }),
    entry("three", "Three", { taskOrigin: "stated" }),
  ];
  await index.add("synthetic", repeated);
  const laterPage = startFilteredNavigation(index, {
    filters: {
      task: "write tests",
      category: "testing-and-quality",
      kind: "skill",
    },
    limit: 1,
  });
  const state = handleFilteredNavigation(
    index,
    {
      action: ["filter-index"],
      task: ["write tests"],
      category: ["testing-and-quality"],
      kind: ["skill"],
      offset: ["1"],
    },
    { previous: laterPage },
  );
  assert.equal(state.ok, true);
  if (!state.ok) return;
  assert.equal(state.state.offset, 1);
  const summary = filterActiveChoiceSummary(
    repeated,
    state.state.filters,
    state.state.text,
  );
  assert.ok(summary && typeof summary !== "string");
  assert.match(
    find([summary], (node) => node.tag === "button")
      .map((button) => button.children.join(""))
      .join(" "),
    /mixed stated and worked out by Tool Belts/,
  );
  assert.equal(find([summary], (node) => node.tag === "button").length, 3);

  const removeCategory = formFor({ body: [summary] }, "remove-active-category");
  assert.deepEqual(formValues(removeCategory), {
    action: ["filter-index"],
    task: ["write tests"],
    kind: ["skill"],
  });
  const next = handleFilteredNavigation(index, formValues(removeCategory), {
    previous: state.state,
  });
  assert.equal(next.ok, true);
  if (next.ok) {
    assert.equal(next.state.offset, 0);
    assert.deepEqual(next.state.filters, {
      task: "write tests",
      kind: "skill",
    });
    assert.match(next.view.announcement, /page 1/);
  }
});

test("a single active choice has its own removal action and removing the final filter keeps text", async () => {
  const index = await openLocalIndex(memoryFile());
  const rows = [entry("a", "Alpha"), entry("b", "Beta")];
  await index.add("synthetic", rows);
  const state = startFilteredNavigation(index, {
    text: "write",
    filters: { category: "testing-and-quality" },
    limit: 1,
  });
  const summary = filterActiveChoiceSummary(rows, state.filters, state.text);
  assert.ok(summary && typeof summary !== "string");
  const buttons = find([summary], (node) => node.tag === "button");
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].attrs.id, "remove-active-category");

  const values = formValues(
    formFor({ body: [summary] }, "remove-active-category"),
  );
  assert.deepEqual(values, { action: ["filter-index"], text: ["write"] });
  const next = handleFilteredNavigation(index, values, { previous: state });
  assert.equal(next.ok, true);
  if (next.ok) {
    assert.deepEqual(next.state.filters, {});
    assert.equal(next.state.text, "write");
    assert.match(next.view.announcement, /2 results, page 1/);
  }
});

test("does not render a summary for an unfiltered or empty result", () => {
  const rows = [entry("a", "Alpha")];
  assert.equal(filterActiveChoiceSummary(rows, {}), null);
  assert.equal(filterActiveChoiceSummary(rows, { category: "security" }), null);
});

test("summary count and origin use the query and navigation filter semantics", () => {
  const rows = [
    entry("a", "Alpha", { categoryOrigin: "stated" }),
    entry("b", "Beta", {
      taskOrigin: "worked-out",
      categoryOrigin: "worked-out",
    }),
  ];
  const categorySummary = filterActiveChoiceSummary(
    rows,
    { category: "testing-and-quality" },
    "Alpha",
  );
  assert.ok(categorySummary && typeof categorySummary !== "string");
  assert.match(
    find([categorySummary], (node) => node.tag === "p")[0].children.join(""),
    /1 matching result/,
  );
  assert.match(
    find([categorySummary], (node) => node.tag === "button")[0].children.join(
      "",
    ),
    /stated by the source/,
  );
  assert.doesNotMatch(
    find([categorySummary], (node) => node.tag === "button")[0].children.join(
      "",
    ),
    /mixed stated and worked out/,
  );

  const taskSummary = filterActiveChoiceSummary(rows, { task: "write" });
  assert.ok(taskSummary && typeof taskSummary !== "string");
  assert.match(
    find([taskSummary], (node) => node.tag === "p")[0].children.join(""),
    /2 matching results/,
  );
  assert.match(
    find([taskSummary], (node) => node.tag === "button")[0].children.join(""),
    /mixed stated and worked out/,
  );
});
