import assert from "node:assert/strict";
import test from "node:test";
import { createPiFilterOriginInspector } from "../packages/adapters/pi/src/pi-filter-origin-inspector.ts";

function makeEntry(overrides = {}) {
  return {
    id: "belt:release-checks",
    name: "Release checks",
    kind: { value: "belt", origin: "stated" },
    category: { value: "testing-and-quality", origin: "worked-out" },
    tasks: {
      value: [
        { verb: "check", object: "a website" },
        { verb: "scan", object: "dependencies" },
        { verb: "summarize", object: "test failures" },
      ],
      origin: "worked-out",
    },
    sources: { value: ["local"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

function enterRows(inspector) {
  inspector.handleInput("\t");
}

function enterActions(inspector) {
  inspector.handleInput("\t");
}

test("returns null when there are no populated filter results", () => {
  const intents = [];
  const inspector = createPiFilterOriginInspector(
    {
      entries: [],
      filters: { category: "testing-and-quality" },
    },
    (intent) => intents.push(intent),
  );
  assert.equal(inspector, null);
  assert.deepEqual(intents, []);
});

test("inspects a belt with multiple tasks and keeps active filters visible when switching tasks", () => {
  const entry = makeEntry();
  const filters = {
    task: "scan dependencies",
    category: "testing-and-quality",
    kind: "belt",
  };
  const intents = [];
  const inspector = createPiFilterOriginInspector(
    { entries: [entry], filters },
    (intent) => intents.push(intent),
  );
  assert.ok(inspector);

  let rendered = inspector.render(220).join("\n");
  assert.match(
    rendered,
    /Active filters: task=scan dependencies, category=testing-and-quality, type=belt/,
  );
  assert.match(rendered, /Release checks \[belt: stated by the source\]/);
  assert.match(
    rendered,
    /Category: testing-and-quality \(worked out by Tool Belts\)/,
  );
  assert.match(rendered, /Tasks: 3 tasks \(worked out by Tool Belts\)/);

  // Open details for the focused result.
  enterRows(inspector);
  enterActions(inspector);
  inspector.handleInput("\r");
  assert.equal(inspector.mode(), "details");
  assert.equal(inspector.activeEntryId(), "belt:release-checks");

  rendered = inspector.render(160).join("\n");
  assert.match(rendered, /Field origins: Release checks/);
  assert.match(
    rendered,
    /Active filters: task=scan dependencies, category=testing-and-quality, type=belt/,
  );
  assert.match(rendered, /Type: belt - stated by the source/);
  assert.match(
    rendered,
    /Category: testing-and-quality - worked out by Tool Belts/,
  );
  assert.match(rendered, /Task: check a website - worked out by Tool Belts/);
  assert.match(
    rendered,
    /Task: scan dependencies \[matches active task filter\] - worked out by Tool Belts/,
  );
  assert.match(
    rendered,
    /Task: summarize test failures - worked out by Tool Belts/,
  );

  // Focus task 1 (check a website) and inspect it.
  enterRows(inspector);
  inspector.handleInput("\x1b[B");
  inspector.handleInput("\x1b[B");
  inspector.handleInput(" ");
  rendered = inspector.render(160).join("\n");
  assert.match(
    rendered,
    /Active filters: task=scan dependencies, category=testing-and-quality, type=belt/,
  );
  assert.match(
    rendered,
    /Inspecting task 1 of 3: check a website \(worked out by Tool Belts\) \| does not match active task filter/,
  );

  // Move to task 2 (scan dependencies) and inspect it via action button.
  inspector.handleInput("\x1b[B");
  enterActions(inspector);
  inspector.handleInput("\r");
  rendered = inspector.render(160).join("\n");
  assert.match(
    rendered,
    /Active filters: task=scan dependencies, category=testing-and-quality, type=belt/,
  );
  assert.match(
    rendered,
    /Inspecting task 2 of 3: scan dependencies \(worked out by Tool Belts\) \| matches active task filter/,
  );

  // Move to task 3 (summarize test failures) and verify filters remain visible.
  inspector.handleInput("\x1b[Z");
  inspector.handleInput("\x1b[B");
  inspector.handleInput(" ");
  rendered = inspector.render(160).join("\n");
  assert.match(
    rendered,
    /Active filters: task=scan dependencies, category=testing-and-quality, type=belt/,
  );
  assert.match(
    rendered,
    /Inspecting task 3 of 3: summarize test failures \(worked out by Tool Belts\) \| does not match active task filter/,
  );

  // Close details with Escape and return to the same result ID.
  inspector.handleInput("\x1b");
  assert.equal(inspector.mode(), "results");
  assert.equal(inspector.selectedId(), "belt:release-checks");
  assert.deepEqual(intents, [
    { type: "return-to-result", entryId: "belt:release-checks" },
  ]);

  // Closing from results emits close.
  inspector.handleInput("\x1b");
  assert.deepEqual(intents, [
    { type: "return-to-result", entryId: "belt:release-checks" },
    { type: "close" },
  ]);
});

test("updates an inferred category when later corrected by its source", () => {
  const inferred = makeEntry({
    id: "skill:site-audit",
    name: "Site audit",
    kind: { value: "skill", origin: "stated" },
    category: { value: "other", origin: "worked-out" },
  });
  const inspector = createPiFilterOriginInspector(
    {
      entries: [inferred],
      filters: { category: "other" },
      initialEntryId: "skill:site-audit",
    },
    () => {},
  );
  assert.ok(inspector);

  let rendered = inspector.render(220).join("\n");
  assert.match(rendered, /Category: other - worked out by Tool Belts/);

  const corrected = makeEntry({
    id: "skill:site-audit",
    name: "Site audit",
    kind: { value: "skill", origin: "stated" },
    category: { value: "testing-and-quality", origin: "stated" },
  });
  inspector.refresh([corrected], { category: "testing-and-quality" });

  rendered = inspector.render(160).join("\n");
  assert.match(
    rendered,
    /Category: testing-and-quality - stated by the source/,
  );
  assert.doesNotMatch(rendered, /Category: other/);
  assert.match(rendered, /Active filters: category=testing-and-quality/);
});

test("distinguishes duplicate display names and returns to the exact result ID", () => {
  const first = makeEntry({
    id: 'skill:["repo","github.com/org-a/skills","skills/lint"]',
    name: "Lint helper",
    kind: { value: "skill", origin: "stated" },
    category: { value: "testing-and-quality", origin: "stated" },
  });
  const second = makeEntry({
    id: 'skill:["repo","github.com/org-b/skills","skills/lint"]',
    name: "Lint helper",
    kind: { value: "skill", origin: "worked-out" },
    category: { value: "software-development", origin: "worked-out" },
  });
  const intents = [];
  const inspector = createPiFilterOriginInspector(
    { entries: [first, second], filters: { kind: "skill" } },
    (intent) => intents.push(intent),
  );
  assert.ok(inspector);

  let rendered = inspector.render(180).join("\n");
  assert.match(rendered, /org-a\/skills/);
  assert.match(rendered, /org-b\/skills/);

  // Move focus to the second duplicate display name and inspect it.
  enterRows(inspector);
  inspector.handleInput("\x1b[B");
  enterActions(inspector);
  inspector.handleInput("\r");
  assert.equal(inspector.mode(), "details");
  assert.equal(inspector.activeEntryId(), second.id);

  rendered = inspector.render(180).join("\n");
  assert.match(rendered, /Type: skill - worked out by Tool Belts/);
  assert.match(
    rendered,
    /Category: software-development - worked out by Tool Belts/,
  );
  assert.match(rendered, /org-b\/skills/);

  // Use the Back to results action button (Tab: query -> rows -> actions).
  enterRows(inspector);
  enterActions(inspector);
  inspector.handleInput("\x1b[B");
  inspector.handleInput("\r");
  assert.equal(inspector.mode(), "results");
  assert.equal(inspector.selectedId(), second.id);
  assert.deepEqual(intents, [{ type: "return-to-result", entryId: second.id }]);

  // Verify the second row is marked selected with [x].
  const selectedLine = inspector
    .render(180)
    .find((line) => line.includes("org-b/skills"));
  assert.ok(selectedLine);
  assert.match(selectedLine, /\[x\]/);
});

test("handles an entry disappearing on refresh while inspecting details or selected in results", () => {
  const keep = makeEntry({
    id: "skill:keep",
    name: "Keep me",
    kind: { value: "skill", origin: "stated" },
  });
  const gone = makeEntry({
    id: "skill:gone",
    name: "Disappearing entry",
    kind: { value: "skill", origin: "stated" },
  });
  const intents = [];
  const inspector = createPiFilterOriginInspector(
    {
      entries: [keep, gone],
      filters: { kind: "skill" },
      initialEntryId: "skill:gone",
    },
    (intent) => intents.push(intent),
  );
  assert.ok(inspector);
  assert.equal(inspector.mode(), "details");

  // Refresh without the inspected entry.
  inspector.refresh([keep]);
  assert.equal(inspector.mode(), "results");
  assert.equal(inspector.activeEntryId(), null);
  assert.equal(inspector.selectedId(), null);
  assert.deepEqual(intents, [
    { type: "entry-unavailable", entryId: "skill:gone" },
  ]);
  const afterGone = inspector.render(160).join("\n");
  assert.match(afterGone, /no longer available/i);
  assert.match(afterGone, /Keep me/);
  assert.doesNotMatch(afterGone, /Disappearing entry/);

  // Select the remaining entry and refresh with an empty list.
  enterRows(inspector);
  inspector.handleInput("\x1b[B");
  inspector.handleInput(" ");
  assert.equal(inspector.selectedId(), "skill:keep");
  inspector.refresh([]);
  assert.equal(inspector.selectedId(), null);
  assert.deepEqual(intents, [
    { type: "entry-unavailable", entryId: "skill:gone" },
    { type: "entry-unavailable", entryId: "skill:keep" },
  ]);
  const afterEmpty = inspector.render(160).join("\n");
  assert.match(afterEmpty, /no results remain after refresh/i);
  assert.match(afterEmpty, /\(no items\)/);
  assert.match(afterEmpty, /Inspect details \(not available\)/);
  // Attempting to run the disabled inspect action emits nothing.
  enterActions(inspector);
  inspector.handleInput("\r");
  assert.equal(intents.length, 2);
});

test("shows missing category and tasks honestly without inventing origins", () => {
  const minimal = {
    id: "tool:minimal",
    name: "Minimal tool",
    kind: { value: "tool", origin: "stated" },
    sources: { value: ["catalog"], origin: "stated" },
    private: false,
    mayBeSaved: false,
  };
  const inspector = createPiFilterOriginInspector(
    {
      entries: [minimal],
      filters: {},
      initialEntryId: "tool:minimal",
    },
    () => {},
  );
  assert.ok(inspector);

  const rendered = inspector.render(160).join("\n");
  assert.match(rendered, /Active filters: none/);
  assert.match(rendered, /Type: tool - stated by the source/);
  assert.match(rendered, /Category: not provided \(missing\)/);
  assert.match(rendered, /Tasks: not provided \(missing\)/);
  assert.match(rendered, /Inspect task \(not available\)/);
});

test("does not mutate caller entries or filters on refresh or inspection", () => {
  const original = makeEntry();
  const originalSnapshot = structuredClone(original);
  const filters = { category: "testing-and-quality" };
  const filtersSnapshot = structuredClone(filters);

  const inspector = createPiFilterOriginInspector(
    { entries: [original], filters },
    () => {},
  );
  assert.ok(inspector);

  original.category.value = "other";
  filters.category = "security";

  const rendered = inspector.render(160).join("\n");
  assert.match(rendered, /Active filters: category=testing-and-quality/);
  assert.match(rendered, /Category: testing-and-quality/);

  assert.notDeepEqual(original, originalSnapshot);
  assert.notDeepEqual(filters, filtersSnapshot);
});
