import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { accessibleSearchScoreContext } from "../packages/picker/src/accessible-search-score-context.ts";

function row(id, name, kind, scores = []) {
  return {
    id,
    kind,
    name,
    provider: null,
    sources: scores.map((score) => score.source),
    trust: "Trust not known",
    scores,
  };
}

function state(rows, selectedIds = [], name = "results") {
  return {
    state: name,
    text: "search term",
    rows,
    skipped:
      name === "offline"
        ? [{ source: "source", reason: "offline", message: "Offline" }]
        : [],
    selectedIds,
  };
}

function elements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    elements(node.children, predicate, found);
  }
  return found;
}

function text(node) {
  return typeof node === "string" ? node : node.children.map(text).join("");
}

function assertScoreListsNamedByContext(view) {
  const byId = new Map(
    elements(view.body, (node) => typeof node.attrs.id === "string").map(
      (node) => [node.attrs.id, node],
    ),
  );
  const lists = elements(
    view.body,
    (node) => node.tag === "ul" && node.attrs.id?.startsWith("result-scores-"),
  );
  const names = lists.map((list) => {
    const refs = list.attrs["aria-labelledby"].split(/\s+/);
    assert.equal(list.attrs["aria-label"], undefined);
    assert.ok(
      refs.every((id) => byId.has(id)),
      "all score name references resolve",
    );
    return refs.map((id) => text(byId.get(id))).join(" ");
  });
  assert.equal(
    new Set(names).size,
    names.length,
    "score list names are distinct",
  );
  return { lists, names };
}

test("duplicate names and mixed result kinds get distinct score list names with readable scores", () => {
  const view = accessibleSearchScoreContext(
    state(
      [
        row("skill-one", "Repeated", "skill", [
          { source: "Alpha", label: "Stars", value: 7, max: 10 },
        ]),
        row("belt", "Repeated", "belt", [
          { source: "Beta", label: "Quality", value: 81 },
        ]),
        row("skill-two", "Repeated", "skill", [
          { source: "Gamma", label: "Popularity", value: 12, max: 100 },
        ]),
      ],
      ["skill-two"],
    ),
  );
  const { names } = assertScoreListsNamedByContext(view);
  assert.match(names[0], /Repeated Result 1 skill site scores/);
  assert.match(names[1], /Repeated Result 2 belt site scores/);
  assert.match(names[2], /Repeated Result 3 skill site scores/);
  const html = renderNodes(view.body);
  for (const score of [
    "Alpha: Stars 7 / 10",
    "Beta: Quality 81",
    "Gamma: Popularity 12 / 100",
  ])
    assert.ok(html.includes(score), `keeps score text: ${score}`);
  assert.equal(view.title, "Search skills, tools and belts");
  assert.match(html, /Select Repeated/);
  assert.match(html, /View belt/);
  assert.deepEqual(
    accessibilityProblems(view).filter(({ rule }) =>
      ["reference", "duplicate-id"].includes(rule),
    ),
    [],
  );
});

test("rows without scores add no list and offline result controls remain present", () => {
  const view = accessibleSearchScoreContext(
    state(
      [
        row("plain", "No score", "skill"),
        row("scored", "With score", "tool", [
          { source: "Offline source", label: "Rating", value: 3, max: 5 },
        ]),
      ],
      ["plain"],
      "offline",
    ),
  );
  const { lists, names } = assertScoreListsNamedByContext(view);
  assert.equal(lists.length, 1);
  assert.match(names[0], /With score Result 2 tool site scores/);
  const html = renderNodes(view.body);
  assert.match(html, /search-text/);
  assert.match(html, /Offline source: Rating 3 \/ 5/);
  assert.match(html, /Select No score/);
  assert.deepEqual(
    accessibilityProblems(view).filter(({ rule }) =>
      ["reference", "duplicate-id"].includes(rule),
    ),
    [],
  );
});

test("context follows changed page order and preserves the owning result name", () => {
  const first = row("one", "Same", "skill", [
    { source: "One", label: "Stars", value: 1, max: 5 },
  ]);
  const second = row("two", "Same", "skill", [
    { source: "Two", label: "Likes", value: 8, max: 10 },
  ]);
  const view = accessibleSearchScoreContext(state([second, first]));
  const { names } = assertScoreListsNamedByContext(view);
  assert.match(names[0], /Same Result 1 skill site scores/);
  assert.match(names[1], /Same Result 2 skill site scores/);
  const html = renderNodes(view.body);
  assert.ok(html.indexOf("Two: Likes") < html.indexOf("One: Stars"));
});
