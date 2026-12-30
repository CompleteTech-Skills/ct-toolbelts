import test from "node:test";
import assert from "node:assert/strict";
import { modelSettingsExampleWithLimits } from "../packages/picker/src/model-example-limits.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function snapshot(candidates) {
  return {
    receiver: { id: "receiver-a", name: "Jev", host: "a.example" },
    hosted: true,
    job: "Find a local test helper",
    candidates,
  };
}

test("applies private preview before the text budget and hides private text", () => {
  const data = snapshot([
    {
      id: "private-long",
      kind: "skill",
      name: "private-long",
      description: "private description ".repeat(2_000),
      visibility: "private",
    },
    {
      id: "public-kept",
      kind: "tool",
      name: "public-kept",
      description: "Short public description",
      visibility: "public",
    },
    {
      id: "public-large",
      kind: "belt",
      name: "public-large",
      description: "large public description ".repeat(2_000),
      visibility: "public",
    },
  ]);
  const view = modelSettingsExampleWithLimits(data, false);
  const html = renderNodes(view.body);
  assert.match(html, /tool: public-kept — Short public description/);
  assert.doesNotMatch(html, /private-long|private description/);
  assert.match(html, /1 private candidate omitted/);
  assert.match(html, /1 public candidate left out for size/);
});

test("bounds a large option count while preserving the prepared option order", () => {
  const many = Array.from({ length: 260 }, (_, index) => ({
    id: `option-${index}`,
    kind: "tool",
    name: `option-${index}`,
    visibility: "public",
  }));
  const view = modelSettingsExampleWithLimits(snapshot(many), false);
  const html = renderNodes(view.body);
  assert.match(html, /tool: option-0/);
  assert.match(html, /tool: option-254/);
  assert.doesNotMatch(html, /tool: option-255/);
  assert.match(html, /5 public candidates left out for size/);
});

test("renders an empty shortlist with explicit zero omissions", () => {
  const view = modelSettingsExampleWithLimits(snapshot([]), false);
  const html = renderNodes(view.body);
  assert.match(html, /No private candidates omitted/);
  assert.match(html, /0 public candidates left out for size/);
  assert.match(view.announcement, /0 public candidates left out for size/);
});

test("switching private inclusion back off refreshes the bounded preview", () => {
  const data = snapshot([
    {
      id: "public-one",
      kind: "skill",
      name: "public-one",
      visibility: "public",
    },
    {
      id: "private-one",
      kind: "belt",
      name: "private-one",
      description: "Private example detail",
      visibility: "private",
    },
  ]);
  const included = modelSettingsExampleWithLimits(data, true);
  const excluded = modelSettingsExampleWithLimits(data, false);
  assert.match(
    renderNodes(included.body),
    /private-one — Private example detail/,
  );
  const html = renderNodes(excluded.body);
  assert.doesNotMatch(html, /private-one|Private example detail/);
  assert.match(html, /1 private candidate omitted/);
  assert.match(excluded.announcement, /private candidates excluded/);
});
