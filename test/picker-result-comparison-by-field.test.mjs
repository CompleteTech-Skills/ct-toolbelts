import assert from "node:assert/strict";
import test from "node:test";
import { pickerResultComparisonByField } from "../packages/picker/src/picker-result-comparison-by-field.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

test("compares selected mixed results by labelled field in selection order", () => {
  const rows = [
    {
      id: "skill-id",
      kind: "skill",
      name: "Same name",
      description: "Skill description",
      provider: null,
      sources: ["catalog-a", "catalog-b"],
      trust: "Community",
      scores: [{ source: "catalog-a", label: "quality", value: 0.7, max: 1 }],
    },
    {
      id: "belt-id",
      kind: "belt",
      name: "Same name",
      provider: "Belt author",
      sources: ["catalog-b"],
      trust: "Verified",
      scores: [],
    },
    {
      id: "tool-id",
      kind: "tool",
      name: "Tool",
      description: "<script>plain text</script>",
      provider: "Tools Org",
      sources: ["catalog-a"],
      trust: "Not verified",
      scores: [
        { source: "catalog-a", label: "stars", value: 12, max: 50 },
        { source: "catalog-a", label: "downloads per week", value: 900 },
      ],
    },
  ];
  const view = pickerResultComparisonByField(
    rows,
    ["tool-id", "gone-id", "belt-id", "skill-id"],
    [{ source: "catalog-c", reason: "timeout", message: "Search timed out" }],
  );
  const html = renderNodes(view.body);

  assert.equal(view.title, "Compare selected results");
  assert.ok(html.indexOf("Tool (tool-id)") < html.indexOf("gone-id"));
  assert.ok(html.indexOf("gone-id") < html.indexOf("belt-id"));
  assert.ok(html.indexOf("belt-id") < html.indexOf("skill-id"));
  assert.match(html, /<th scope="row">Item kind<\/th>/);
  assert.match(html, /<td>tool<\/td>/);
  assert.match(html, /<td>belt<\/td>/);
  assert.match(html, /<td>skill<\/td>/);
  assert.match(html, /Provider not known/);
  assert.match(html, /No description supplied/);
  assert.match(html, /No score reported/);
  assert.match(html, /catalog-a: stars 12 \/ 50/);
  assert.match(html, /catalog-a: downloads per week 900/);
  assert.match(html, /catalog-c: Timed out: Search timed out/);
  assert.match(html, /&lt;script&gt;plain text&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /Same name \(belt-id\)/);
  assert.match(html, /Same name \(skill-id\)/);
});

test("an empty selection has a compact read-only explanation", () => {
  const view = pickerResultComparisonByField([], []);
  assert.match(renderNodes(view.body), /No results selected/);
});
