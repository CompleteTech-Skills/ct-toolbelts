import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import {
  filterRepeatedOtherItems,
  loadedItemsWithRepeatedOtherView,
  otherItemsRepeatedNamesSection,
  summarizeRepeatedOtherItems,
} from "../packages/picker/src/other-items-repeated-names.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function textContent(node) {
  if (typeof node === "string") return node;
  return node.children.map(textContent).join("");
}

function collectTags(node, found = []) {
  if (typeof node === "string") return found;
  found.push(node.tag.toLowerCase());
  for (const child of node.children) collectTags(child, found);
  return found;
}

function collectUnloadButtons(view) {
  const buttons = [];
  function walk(node) {
    if (typeof node === "string") return;
    if (node.tag.toLowerCase() === "button") {
      buttons.push(textContent(node));
    }
    for (const child of node.children) walk(child);
  }
  for (const node of view.body) walk(node);
  return buttons;
}

function findOtherSection(view) {
  return view.body.find(
    (node) =>
      node.tag === "section" &&
      node.children.some(
        (child) =>
          child.tag === "h2" &&
          textContent(child) === "Not loaded by Tool Belts",
      ),
  );
}

function makeSnapshot() {
  return {
    loaded: [
      { id: "belt-tool-1", kind: "tool", name: "linter", tokens: 300 },
      { id: "belt-skill-1", kind: "skill", name: "reviewer", tokens: 200 },
    ],
    staying: [],
    warning: {
      score: "5",
      level: "good",
      label: "Good",
      symbol: "✓",
      message: "The load is small.",
      note: "Estimate.",
      confirm: "none",
    },
  };
}

function managedScore(snapshot) {
  return calculateLoadScore({
    items: [...snapshot.loaded, ...snapshot.staying].map(
      ({ kind, tokens }) => ({
        kind,
        tokens,
        loaded: true,
      }),
    ),
    totalContext: 10_000,
  });
}

test("reports repeated same-name tools with equal estimates, a third unknown size, and keeps a same-name skill separate", () => {
  const snapshot = makeSnapshot();
  const report = {
    supported: true,
    items: [
      { kind: "tool", name: "search", tokens: 120 },
      { kind: "tool", name: "search", tokens: 120 },
      { kind: "tool", name: "search", tokens: null },
      { kind: "skill", name: "search", tokens: 90 },
    ],
  };

  const analyzed = filterRepeatedOtherItems(report, snapshot);
  assert.equal(analyzed.supported, true);
  assert.deepEqual(analyzed.summary, {
    count: 4,
    knownTokens: 330,
    unknownSizes: 1,
  });
  assert.deepEqual(analyzed.repeatedGroups, [
    {
      kind: "tool",
      name: "search",
      count: 3,
      knownTokens: [120, 120],
      unknownSizes: 1,
      totalKnownTokens: 240,
    },
  ]);

  const html = renderNodes([otherItemsRepeatedNamesSection(report)]);
  assert.match(
    html,
    /<p>4 items: about 330 tokens \(estimate\), plus 1 item of unknown size<\/p>/,
  );
  // Every observation remains a separate list entry without invented IDs.
  const allListItems = [...html.matchAll(/<li>([^<]*)<\/li>/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(allListItems, [
    "tool search: about 120 tokens (estimate)",
    "tool search: about 120 tokens (estimate)",
    "skill search: about 90 tokens (estimate)",
    "tool search: Size not known",
    "tool search: 3 reported entries (individual known estimates: about 120 tokens, about 120 tokens; 1 size missing)",
  ]);
  assert.match(html, /<h3>Repeated names<\/h3>/);
  assert.match(html, /no server identity is assumed/);
  // Input report is untouched.
  assert.equal(report.items.length, 4);
});

test("updates repeated multiplicity and totals when a later report has one fewer entry", () => {
  const snapshot = makeSnapshot();
  const earlier = {
    supported: true,
    items: [
      { kind: "tool", name: "search", tokens: 120 },
      { kind: "tool", name: "search", tokens: 120 },
      { kind: "tool", name: "search", tokens: null },
      { kind: "skill", name: "search", tokens: 90 },
    ],
  };
  const later = {
    supported: true,
    items: [
      { kind: "tool", name: "search", tokens: 120 },
      { kind: "tool", name: "search", tokens: null },
      { kind: "skill", name: "search", tokens: 90 },
    ],
  };

  const before = filterRepeatedOtherItems(earlier, snapshot);
  const after = filterRepeatedOtherItems(later, snapshot);

  assert.equal(before.supported, true);
  assert.equal(after.supported, true);
  assert.deepEqual(before.summary, {
    count: 4,
    knownTokens: 330,
    unknownSizes: 1,
  });
  assert.deepEqual(after.summary, {
    count: 3,
    knownTokens: 210,
    unknownSizes: 1,
  });
  assert.deepEqual(after.repeatedGroups, [
    {
      kind: "tool",
      name: "search",
      count: 2,
      knownTokens: [120],
      unknownSizes: 1,
      totalKnownTokens: 120,
    },
  ]);

  const laterHtml = renderNodes([otherItemsRepeatedNamesSection(later)]);
  assert.match(
    laterHtml,
    /tool search: 2 reported entries \(individual known estimates: about 120 tokens; 1 size missing\)/,
  );
  assert.match(
    laterHtml,
    /<p>3 items: about 210 tokens \(estimate\), plus 1 item of unknown size<\/p>/,
  );
});

test("leaves Tool Belts score, warning, and available unload controls unchanged", () => {
  const snapshot = makeSnapshot();
  const report = {
    supported: true,
    items: [
      { kind: "tool", name: "search", tokens: 120 },
      { kind: "tool", name: "search", tokens: 120 },
      { kind: "tool", name: "search", tokens: null },
      { kind: "skill", name: "search", tokens: 90 },
    ],
  };

  const scoreBefore = managedScore(snapshot);
  const baseView = loadedItemsView(snapshot);
  const withOtherView = loadedItemsWithRepeatedOtherView(snapshot, report);
  const scoreAfter = managedScore(snapshot);

  assert.deepEqual(scoreAfter, scoreBefore);
  assert.equal(withOtherView.title, baseView.title);
  assert.equal(withOtherView.announcement, baseView.announcement);
  assert.deepEqual(
    withOtherView.body.slice(0, baseView.body.length),
    baseView.body,
  );
  assert.deepEqual(
    collectUnloadButtons(withOtherView),
    collectUnloadButtons(baseView),
  );

  const otherSection = findOtherSection(withOtherView);
  assert.ok(otherSection);
  const forbiddenTags = new Set(["button", "form", "input", "select", "a"]);
  for (const tag of collectTags(otherSection)) {
    assert.equal(forbiddenTags.has(tag), false, `Forbidden tag found: ${tag}`);
  }
});

test("keeps filtered managed items out while preserving repeated entries of the other kind", () => {
  const snapshot = makeSnapshot();
  const report = {
    supported: true,
    items: [
      { kind: "tool", name: "linter", tokens: 500 },
      { kind: "tool", name: "linter", tokens: 500 },
      { kind: "skill", name: "linter", tokens: 40 },
      { kind: "skill", name: "linter", tokens: null },
    ],
  };

  const analyzed = filterRepeatedOtherItems(report, snapshot);
  assert.equal(analyzed.supported, true);
  assert.deepEqual(analyzed.summary, {
    count: 2,
    knownTokens: 40,
    unknownSizes: 1,
  });
  assert.deepEqual(analyzed.repeatedGroups, [
    {
      kind: "skill",
      name: "linter",
      count: 2,
      knownTokens: [40],
      unknownSizes: 1,
      totalKnownTokens: 40,
    },
  ]);
});

test("distinguishes unsupported reporting from an empty supported list", () => {
  const unsupported = { supported: false, reason: "agent omits duplicates" };
  const empty = { supported: true, items: [] };

  assert.deepEqual(summarizeRepeatedOtherItems(unsupported), unsupported);
  assert.deepEqual(summarizeRepeatedOtherItems(empty), {
    supported: true,
    items: [],
    summary: { count: 0, knownTokens: 0, unknownSizes: 0 },
    repeatedGroups: [],
  });

  const unsupportedHtml = renderNodes([
    otherItemsRepeatedNamesSection(unsupported),
  ]);
  const emptyHtml = renderNodes([otherItemsRepeatedNamesSection(empty)]);

  assert.notEqual(unsupportedHtml, emptyHtml);
  assert.match(
    unsupportedHtml,
    /This agent does not report them: agent omits duplicates/,
  );
  assert.doesNotMatch(unsupportedHtml, /None reported/);
  assert.match(emptyHtml, /None reported/);
  assert.doesNotMatch(emptyHtml, /Repeated names/);
});

test("omits repeated names section when all entries have distinct kind and name", () => {
  const report = {
    supported: true,
    items: [
      { kind: "tool", name: "search", tokens: 120 },
      { kind: "skill", name: "search", tokens: 120 },
    ],
  };

  const analyzed = summarizeRepeatedOtherItems(report);
  assert.equal(analyzed.supported, true);
  assert.deepEqual(analyzed.repeatedGroups, []);

  const html = renderNodes([otherItemsRepeatedNamesSection(report)]);
  assert.doesNotMatch(html, /Repeated names/);
});

test("escapes hostile names and reasons and refuses invalid token sizes", () => {
  const hostile = `<script>alert("x")</script>&'`;
  const repeatedHtml = renderNodes([
    otherItemsRepeatedNamesSection({
      supported: true,
      items: [
        { kind: "tool", name: hostile, tokens: 10 },
        { kind: "tool", name: hostile, tokens: null },
      ],
    }),
  ]);
  assert.doesNotMatch(repeatedHtml, /<script>/);
  assert.match(
    repeatedHtml,
    /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;&amp;&#39;/,
  );

  const reasonHtml = renderNodes([
    otherItemsRepeatedNamesSection({ supported: false, reason: hostile }),
  ]);
  assert.doesNotMatch(reasonHtml, /<script>/);

  for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, "12"]) {
    const invalid = {
      supported: true,
      items: [{ kind: "tool", name: "bad", tokens: bad }],
    };
    assert.throws(() => summarizeRepeatedOtherItems(invalid), RangeError);
    assert.throws(() => otherItemsRepeatedNamesSection(invalid), RangeError);
  }
});

test("does not import the load-score module or reference LoadItem", async () => {
  const source = await readFile(
    new URL(
      "../packages/picker/src/other-items-repeated-names.ts",
      import.meta.url,
    ),
    "utf8",
  );
  assert.doesNotMatch(source, /load-score/);
  assert.doesNotMatch(source, /LoadItem/);
});
