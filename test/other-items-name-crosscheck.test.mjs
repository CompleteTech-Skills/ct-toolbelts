import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import {
  crosscheckOtherItemNames,
  loadedItemsWithNameCrosscheckView,
  otherItemsNameCrosscheckSection,
} from "../packages/picker/src/other-items-name-crosscheck.ts";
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

function collectButtons(view) {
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

function findCrosscheckSection(view) {
  return view.body.find(
    (node) =>
      node.tag === "section" &&
      node.children.some(
        (child) =>
          child.tag === "h2" &&
          textContent(child) === "Shared names across sections",
      ),
  );
}

function makeSnapshot(overrides = {}) {
  return {
    loaded: [
      { id: "belt-tool-1", kind: "tool", name: "search", tokens: 300 },
      { id: "belt-tool-2", kind: "tool", name: "search", tokens: 150 },
      { id: "belt-skill-1", kind: "skill", name: "review", tokens: 200 },
    ],
    staying: [],
    warning: {
      score: "6.5",
      level: "good",
      label: "Good",
      symbol: "+",
      message: null,
      note: "Estimate: item sizes are estimated.",
      confirm: "none",
    },
    ...overrides,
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

test("compares repeated names on both sides without merging identities or subtracting sizes", () => {
  const snapshot = makeSnapshot();
  const report = {
    supported: true,
    items: [
      { kind: "tool", name: "search", tokens: 120 },
      { kind: "tool", name: "search", tokens: null },
      { kind: "tool", name: "unrelated", tokens: 90 },
    ],
  };

  const result = crosscheckOtherItemNames(report, snapshot);
  assert.equal(result.supported, true);
  assert.deepEqual(result.summary, {
    sharedNameCount: 1,
    loadedOccurrenceCount: 2,
    stayingOccurrenceCount: 0,
    outsideOccurrenceCount: 2,
    outsideKnownTokens: 120,
    outsideUnknownSizes: 1,
    crossKindNameCount: 0,
  });

  assert.equal(result.matches.length, 1);
  const match = result.matches[0];
  assert.equal(match.name, "search");
  assert.equal(match.matchKind, "same-kind");
  assert.equal(match.loadedEntries.length, 2);
  assert.equal(match.stayingEntries.length, 0);
  assert.equal(match.outsideEntries.length, 2);
  assert.equal(match.canUnloadFromLoaded, true);
  assert.deepEqual(match.outsideByKind, [
    {
      kind: "tool",
      count: 2,
      knownTokens: 120,
      unknownSizes: 1,
      entries: [
        { kind: "tool", name: "search", tokens: 120 },
        { kind: "tool", name: "search", tokens: null },
      ],
    },
  ]);

  const html = renderNodes([otherItemsNameCrosscheckSection(report, snapshot)]);
  assert.match(html, /without merging identities or subtracting either size/);
  assert.match(
    html,
    /Loaded items \(2\): tool about 300 tokens \(estimate\), tool about 150 tokens \(estimate\)/,
  );
  assert.match(
    html,
    /Not loaded by Tool Belts tool \(2 occurrences\): about 120 tokens \(estimate\), Size not known/,
  );
  assert.match(
    html,
    /Tool Belts can unload only from Loaded items, not from Not loaded by Tool Belts\./,
  );
  // Original inputs untouched.
  assert.equal(snapshot.loaded.length, 3);
  assert.equal(report.items.length, 3);
});

test("detects cross-kind matches and combined same-kind plus cross-kind matches", () => {
  const snapshot = makeSnapshot({
    loaded: [
      { id: "t1", kind: "tool", name: "search", tokens: 100 },
      { id: "s1", kind: "skill", name: "format", tokens: 80 },
    ],
  });
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "search", tokens: 50 },
      { kind: "tool", name: "search", tokens: null },
      { kind: "tool", name: "format", tokens: 40 },
    ],
  };

  const result = crosscheckOtherItemNames(report, snapshot);
  assert.equal(result.supported, true);
  assert.equal(result.summary.sharedNameCount, 2);
  assert.equal(result.summary.crossKindNameCount, 2);

  const formatMatch = result.matches.find((m) => m.name === "format");
  assert.ok(formatMatch);
  assert.equal(formatMatch.matchKind, "cross-kind");
  assert.match(
    formatMatch.explanation,
    /Different kinds share this displayed name\./,
  );
  assert.deepEqual(
    formatMatch.outsideByKind.map((g) => ({
      kind: g.kind,
      count: g.count,
      knownTokens: g.knownTokens,
    })),
    [{ kind: "tool", count: 1, knownTokens: 40 }],
  );

  const searchMatch = result.matches.find((m) => m.name === "search");
  assert.ok(searchMatch);
  assert.equal(searchMatch.matchKind, "both");
  assert.match(
    searchMatch.explanation,
    /Both same-kind and different-kind entries share this displayed name\./,
  );
  assert.deepEqual(
    searchMatch.outsideByKind.map((g) => ({
      kind: g.kind,
      count: g.count,
      knownTokens: g.knownTokens,
      unknownSizes: g.unknownSizes,
    })),
    [
      { kind: "skill", count: 1, knownTokens: 50, unknownSizes: 0 },
      { kind: "tool", count: 1, knownTokens: 0, unknownSizes: 1 },
    ],
  );
});

test("explains retained items separately and never suggests unloading them", () => {
  const snapshot = makeSnapshot({
    loaded: [{ id: "live-1", kind: "tool", name: "shared", tokens: 100 }],
    staying: [
      { id: "old-1", kind: "tool", name: "shared", tokens: 75 },
      { id: "old-2", kind: "skill", name: "retained-only", tokens: 60 },
    ],
  });
  const report = {
    supported: true,
    items: [
      { kind: "tool", name: "shared", tokens: 30 },
      { kind: "skill", name: "retained-only", tokens: null },
    ],
  };

  const result = crosscheckOtherItemNames(report, snapshot);
  assert.equal(result.supported, true);
  assert.equal(result.summary.loadedOccurrenceCount, 1);
  assert.equal(result.summary.stayingOccurrenceCount, 2);

  const retainedOnly = result.matches.find((m) => m.name === "retained-only");
  assert.ok(retainedOnly);
  assert.equal(retainedOnly.canUnloadFromLoaded, false);
  assert.match(
    retainedOnly.explanation,
    /Tool Belts cannot unload from Unloaded, but still counting \(a new session clears them\) or from Not loaded by Tool Belts\./,
  );

  const shared = result.matches.find((m) => m.name === "shared");
  assert.ok(shared);
  assert.equal(shared.canUnloadFromLoaded, true);
  assert.match(
    shared.explanation,
    /Tool Belts can unload only from Loaded items; Unloaded, but still counting entries clear in a new session, and Tool Belts cannot unload from Not loaded by Tool Belts\./,
  );
});

test("distinguishes unsupported reports from supported reports with no matches", () => {
  const snapshot = makeSnapshot();
  const unsupported = { supported: false, reason: "agent omits outside list" };
  const noMatches = {
    supported: true,
    items: [{ kind: "tool", name: "other-only", tokens: 25 }],
  };

  assert.deepEqual(
    crosscheckOtherItemNames(unsupported, snapshot),
    unsupported,
  );
  const emptyResult = crosscheckOtherItemNames(noMatches, snapshot);
  assert.equal(emptyResult.supported, true);
  assert.equal(emptyResult.matches.length, 0);

  const unsupportedHtml = renderNodes([
    otherItemsNameCrosscheckSection(unsupported, snapshot),
  ]);
  const emptyHtml = renderNodes([
    otherItemsNameCrosscheckSection(noMatches, snapshot),
  ]);

  assert.match(
    unsupportedHtml,
    /Cannot compare outside names because this agent does not report them: agent omits outside list/,
  );
  assert.doesNotMatch(
    unsupportedHtml,
    /No displayed names appear in both sections/,
  );
  assert.match(emptyHtml, /No displayed names appear in both sections\./);
  assert.match(emptyHtml, /Tool Belts can unload only from Loaded items\./);
});

test("updates match counts and disappears when a refresh removes one occurrence", () => {
  const snapshot = makeSnapshot({
    loaded: [{ id: "t1", kind: "tool", name: "search", tokens: 200 }],
  });
  const firstReport = {
    supported: true,
    items: [
      { kind: "tool", name: "search", tokens: 120 },
      { kind: "tool", name: "search", tokens: 80 },
    ],
  };
  const refreshedReport = {
    supported: true,
    items: [{ kind: "tool", name: "search", tokens: 120 }],
  };
  const clearedReport = {
    supported: true,
    items: [],
  };

  const first = crosscheckOtherItemNames(firstReport, snapshot);
  const refreshed = crosscheckOtherItemNames(refreshedReport, snapshot);
  const cleared = crosscheckOtherItemNames(clearedReport, snapshot);

  assert.equal(first.supported, true);
  assert.equal(first.summary.outsideOccurrenceCount, 2);
  assert.equal(first.summary.outsideKnownTokens, 200);

  assert.equal(refreshed.supported, true);
  assert.equal(refreshed.summary.outsideOccurrenceCount, 1);
  assert.equal(refreshed.summary.outsideKnownTokens, 120);

  assert.equal(cleared.supported, true);
  assert.equal(cleared.summary.sharedNameCount, 0);
  assert.equal(cleared.matches.length, 0);

  const refreshedHtml = renderNodes([
    otherItemsNameCrosscheckSection(refreshedReport, snapshot),
  ]);
  assert.match(refreshedHtml, /1 outside occurrence/);
  assert.doesNotMatch(refreshedHtml, /about 80 tokens/);
});

test("adds no unload actions to outside rows and keeps warning score identical", () => {
  const snapshot = makeSnapshot();
  const report = {
    supported: true,
    items: [
      { kind: "tool", name: "search", tokens: 500 },
      { kind: "skill", name: "search", tokens: null },
      { kind: "skill", name: "review", tokens: 900 },
    ],
  };

  const scoreBefore = managedScore(snapshot);
  const baseView = loadedItemsView(snapshot);
  const combinedView = loadedItemsWithNameCrosscheckView(snapshot, report);
  const scoreAfter = managedScore(snapshot);

  assert.deepEqual(scoreAfter, scoreBefore);
  assert.equal(combinedView.title, baseView.title);
  assert.equal(combinedView.announcement, baseView.announcement);
  assert.deepEqual(
    combinedView.body.slice(0, baseView.body.length),
    baseView.body,
  );
  assert.deepEqual(collectButtons(combinedView), collectButtons(baseView));

  const section = findCrosscheckSection(combinedView);
  assert.ok(section);
  const forbiddenTags = new Set(["button", "form", "input", "select", "a"]);
  for (const tag of collectTags(section)) {
    assert.equal(forbiddenTags.has(tag), false, `Forbidden tag found: ${tag}`);
  }
});

test("escapes hostile names and reasons and refuses invalid token sizes", () => {
  const hostile = `<img src=x onerror=alert(1)>&"`;
  const snapshot = makeSnapshot({
    loaded: [{ id: "h1", kind: "tool", name: hostile, tokens: 10 }],
  });
  const html = renderNodes([
    otherItemsNameCrosscheckSection(
      {
        supported: true,
        items: [{ kind: "tool", name: hostile, tokens: null }],
      },
      snapshot,
    ),
  ]);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;&amp;&quot;/);

  const reasonHtml = renderNodes([
    otherItemsNameCrosscheckSection(
      { supported: false, reason: hostile },
      snapshot,
    ),
  ]);
  assert.doesNotMatch(reasonHtml, /<img/);

  for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, "12"]) {
    assert.throws(
      () =>
        crosscheckOtherItemNames(
          {
            supported: true,
            items: [{ kind: "tool", name: "x", tokens: bad }],
          },
          snapshot,
        ),
      RangeError,
    );
    assert.throws(
      () =>
        crosscheckOtherItemNames(
          { supported: true, items: [] },
          makeSnapshot({
            loaded: [{ id: "bad", kind: "tool", name: "x", tokens: bad }],
          }),
        ),
      RangeError,
    );
  }
});

test("uses no load-score module or extra agent calls", async () => {
  const source = await readFile(
    new URL(
      "../packages/picker/src/other-items-name-crosscheck.ts",
      import.meta.url,
    ),
    "utf8",
  );
  assert.doesNotMatch(source, /load-score/);
  assert.doesNotMatch(source, /LoadItem/);
  assert.doesNotMatch(source, /\bawait\b/);
  assert.doesNotMatch(source, /\bPromise\b/);
});

test("keeps the ambiguous outside-name view unwired from production picker code", async () => {
  const pickerSource = new URL("../packages/picker/src/", import.meta.url);
  const files = await readdir(pickerSource);
  const consumers = [];
  for (const file of files) {
    if (!file.endsWith(".ts") || file === "other-items-name-crosscheck.ts") {
      continue;
    }
    const source = await readFile(new URL(file, pickerSource), "utf8");
    if (/other-items-name-crosscheck/.test(source)) consumers.push(file);
  }
  assert.deepEqual(consumers, []);
});
