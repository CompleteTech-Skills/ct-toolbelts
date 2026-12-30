import test from "node:test";
import assert from "node:assert/strict";
import {
  estimateItemSize,
  estimateItemsSize,
} from "../packages/core/src/item-size.ts";

test("empty context estimates to zero", () => {
  assert.equal(estimateItemSize(""), 0);
});

test("counts Unicode code points at token boundaries", () => {
  assert.equal(estimateItemSize("a\u{10437}bc"), 1);
  assert.equal(estimateItemSize("a\u{10437}bcd"), 2);
  assert.equal(estimateItemSize("e\u0301abc"), 2);
});

test("rounds each item upward at four-character boundaries", () => {
  assert.equal(estimateItemSize("a"), 1);
  assert.equal(estimateItemSize("abcd"), 1);
  assert.equal(estimateItemSize("abcde"), 2);
  assert.equal(estimateItemSize("12345678"), 2);
});

test("rounds separate short items before summing", () => {
  assert.equal(
    estimateItemsSize([
      { id: "first", context: "a" },
      { id: "second", context: "b" },
    ]),
    2,
  );
  assert.equal(estimateItemSize("ab"), 1);
});

test("uses only the context actually supplied for each item", () => {
  const skillSummary = "name and description";
  const skillExpanded = `${skillSummary} full instructions`;
  const toolDefinition =
    "name description input schema output schema annotations metadata";
  const toolLookedUp = "name and fields looked up";

  assert.ok(estimateItemSize(skillExpanded) > estimateItemSize(skillSummary));
  assert.notEqual(
    estimateItemSize(toolDefinition),
    estimateItemSize(toolLookedUp),
  );
  assert.equal(
    estimateItemsSize([
      { id: "untouched-tool", context: "" },
      { id: "consulted-tool", context: toolLookedUp },
    ]),
    estimateItemSize(toolLookedUp),
  );
});

test("estimates repeated tool lookups once per tool ID, not once per call or distinct text", () => {
  const context = "search by name";
  const estimate = estimateItemsSize([
    { id: "books.search", context },
    { id: "films.search", context },
    { id: "books.search", context },
  ]);

  assert.equal(estimate, 2 * estimateItemSize(context));
});

test("a repeated item expansion replaces its earlier context instead of double counting", () => {
  const expanded = estimateItemsSize([
    { id: "skill", context: "name and description" },
    { id: "skill", context: "name description and full instructions" },
  ]);

  assert.equal(
    expanded,
    estimateItemSize("name description and full instructions"),
  );
});
