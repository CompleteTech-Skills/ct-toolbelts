import assert from "node:assert/strict";
import test from "node:test";
import {
  applyIndexFilters,
  indexFilterView,
  readIndexFilters,
} from "../packages/picker/src/index-filters.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function makeEntry(id, name, category, tasks, taskOrigin) {
  return {
    id,
    name,
    kind: marked("skill"),
    category: marked(category),
    tasks: marked(tasks, taskOrigin),
    sources: marked(["synthetic"]),
    private: false,
    mayBeSaved: true,
  };
}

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
  return node.children.map(textOf).join("");
}

function resultTaskLists(view) {
  const resultSections = findElements(
    view.body,
    (node) =>
      node.tag === "section" &&
      node.children.some(
        (child) => typeof child !== "string" && child.tag === "h3",
      ),
  );
  return resultSections.map((section) => {
    const [list] = findElements(section.children, (node) => node.tag === "ul");
    return list === undefined
      ? []
      : findElements(list.children, (node) => node.tag === "li");
  });
}

function categoryForm(view, category) {
  return findElements(view.body, (node) => node.tag === "form").find(
    (form) =>
      findElements(
        form.children,
        (node) =>
          node.tag === "input" &&
          node.attrs.name === "category" &&
          node.attrs.value === category,
      ).length > 0,
  );
}

function hiddenValues(form) {
  const values = {};
  for (const input of findElements(
    form.children,
    (node) => node.tag === "input" && node.attrs.type === "hidden",
  )) {
    values[input.attrs.name] = [input.attrs.value];
  }
  return values;
}

test("task results render as readable separated items and remain filterable", () => {
  const entries = [
    makeEntry(
      "skill:stated",
      "Stated task collection",
      "documents-and-files",
      [
        { verb: "check", object: "labels" },
        { verb: "review", object: "S3 logs, résumé" },
        { verb: "inspect", object: "東京の鍵 🔑" },
      ],
      "stated",
    ),
    makeEntry(
      "skill:inferred",
      "Inferred task collection",
      "security",
      [
        { verb: "check", object: "labels" },
        { verb: "audit", object: "labels & tags" },
      ],
      "worked-out",
    ),
  ];

  const initial = indexFilterView(entries, {});
  const lists = resultTaskLists(initial);
  assert.deepEqual(
    lists.map((items) => items.map(textOf)),
    [
      [
        "check labels (stated by the source)",
        "review S3 logs, résumé (stated by the source)",
        "inspect 東京の鍵 🔑 (stated by the source)",
      ],
      [
        "check labels (worked out by Tool Belts)",
        "audit labels & tags (worked out by Tool Belts)",
      ],
    ],
  );
  const html = renderNodes(initial.body);
  assert.match(
    html,
    /<ul><li>check labels \(stated by the source\)<\/li><li>review S3 logs, résumé/,
  );
  assert.match(html, /<li>inspect 東京の鍵 🔑 \(stated by the source\)<\/li>/);
  assert.match(
    html,
    /<ul><li>check labels \(worked out by Tool Belts\)<\/li><li>audit labels &amp; tags/,
  );

  const selected = readIndexFilters({
    action: ["filter-index"],
    task: ["review S3 logs, résumé"],
  });
  assert.deepEqual(selected, {
    ok: true,
    filters: { task: "review S3 logs, résumé" },
  });
  const taskView = indexFilterView(entries, selected.filters);
  assert.deepEqual(
    applyIndexFilters(entries, selected.filters).map((entry) => entry.id),
    ["skill:stated"],
  );

  const browse = categoryForm(taskView, "documents-and-files");
  assert.ok(
    browse,
    "category browse action is available for the matching result",
  );
  const browsed = readIndexFilters(hiddenValues(browse));
  assert.deepEqual(browsed, {
    ok: true,
    filters: {
      task: "review S3 logs, résumé",
      category: "documents-and-files",
    },
  });
  assert.deepEqual(
    applyIndexFilters(entries, browsed.filters).map((entry) => entry.id),
    ["skill:stated"],
  );
});

test("entries without tasks retain the empty task state", () => {
  const entry = makeEntry("skill:none", "No tasks", "other", [], "stated");
  const view = indexFilterView([entry], {});
  assert.deepEqual(
    resultTaskLists(view).map((items) => items.map(textOf)),
    [["None listed"]],
  );
  assert.match(
    renderNodes(view.body),
    /<p>Tasks:<\/p><ul><li>None listed<\/li><\/ul>/,
  );
});
