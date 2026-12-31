import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  loadedItemsWithSizeCoverage,
  otherItemsSizeCoverageSection,
  summarizeOtherItemsSizeCoverage,
} from "../packages/picker/src/other-items-size-coverage.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const warning = Object.freeze({
  score: "18",
  level: "good",
  label: "Good",
  symbol: "✓",
  message: "The load is small.",
  note: "Estimate.",
  confirm: "none",
});

const row = (id, kind, name, tokens) =>
  Object.freeze({ id, kind, name, tokens });
const snapshot = (loaded, staying = []) =>
  Object.freeze({
    loaded: Object.freeze(loaded),
    staying: Object.freeze(staying),
    warning,
  });
const score = (value) =>
  calculateLoadScore({
    items: [...value.loaded, ...value.staying].map(({ kind, tokens }) => ({
      kind,
      tokens,
      loaded: true,
    })),
    totalContext: 10_000,
  });

function hasInteractiveAction(node) {
  if (typeof node === "string") return false;
  const tag = node.tag.toLowerCase();
  if (tag === "form" || tag === "button" || tag === "input") return true;
  return node.children.some(hasInteractiveAction);
}

test("summarizes mixed partial reports after excluding loaded and retained Tool Belts rows", () => {
  const current = snapshot(
    [row("s1", "skill", "shared", 100)],
    [row("t1", "tool", "retained-tool", 900)],
  );
  const report = Object.freeze({
    supported: true,
    items: Object.freeze([
      Object.freeze({ kind: "skill", name: "shared", tokens: 500 }),
      Object.freeze({ kind: "tool", name: "shared", tokens: 120 }),
      Object.freeze({ kind: "tool", name: "retained-tool", tokens: 700 }),
      Object.freeze({ kind: "skill", name: "retained-tool", tokens: 60 }),
      Object.freeze({ kind: "skill", name: "missing-skill", tokens: null }),
      Object.freeze({ kind: "tool", name: "missing-tool", tokens: null }),
      Object.freeze({ kind: "tool", name: "zero-tool", tokens: 0 }),
    ]),
  });

  const beforeScore = score(current);
  const beforeLoaded = [...current.loaded];
  const beforeStaying = [...current.staying];

  const coverage = summarizeOtherItemsSizeCoverage(report, current);
  assert.deepEqual(coverage, {
    supported: true,
    skills: {
      kind: "skill",
      totalCount: 2,
      knownCount: 1,
      knownTokens: 60,
      unknownCount: 1,
    },
    tools: {
      kind: "tool",
      totalCount: 3,
      knownCount: 2,
      knownTokens: 120,
      unknownCount: 1,
    },
    totalCount: 5,
    knownCount: 3,
    knownTokens: 180,
    unknownCount: 2,
  });

  const section = otherItemsSizeCoverageSection(report, current);
  assert.equal(hasInteractiveAction(section), false);
  const sectionHtml = renderNodes([section]);
  assert.match(sectionHtml, /Size coverage for items not loaded by Tool Belts/);
  assert.match(
    sectionHtml,
    /Partial reporting: about 180 tokens \(estimate\) from 3 entries; 2 entries without size\./,
  );
  assert.match(
    sectionHtml,
    /Skills: about 60 tokens \(estimate\) from 1 entry; 1 entry without size/,
  );
  assert.match(
    sectionHtml,
    /Tools: about 120 tokens \(estimate\) from 2 entries; 1 entry without size/,
  );
  assert.match(sectionHtml, /Tool Belts cannot unload them\./);
  assert.doesNotMatch(sectionHtml, /<(form|button|input)\b/i);

  const view = loadedItemsWithSizeCoverage(current, report);
  const viewHtml = renderNodes(view.body);
  assert.match(viewHtml, /Size coverage for items not loaded by Tool Belts/);
  assert.doesNotMatch(viewHtml, /skill shared: about 500/);
  assert.doesNotMatch(viewHtml, /tool retained-tool: about 700/);
  assert.match(viewHtml, /tool shared: about 120/);
  assert.match(viewHtml, /skill retained-tool: about 60/);
  assert.equal(hasInteractiveAction(view.body.at(-1)), false);
  assert.equal(hasInteractiveAction(view.body.at(-2)), false);
  assert.match(viewHtml, /name="item" value="s1".*?>Unload shared<\/button>/);
  assert.doesNotMatch(
    viewHtml,
    /Unload retained-tool|Unload missing-skill|Unload missing-tool|Unload zero-tool/,
  );
  assert.deepEqual(score(current), beforeScore);
  assert.deepEqual(current.loaded, beforeLoaded);
  assert.deepEqual(current.staying, beforeStaying);
  assert.deepEqual(current.warning, warning);
});

test("keeps zero measurements distinct from missing size information", () => {
  const current = snapshot([]);
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "zero-skill", tokens: 0 },
      { kind: "tool", name: "unknown-tool", tokens: null },
    ],
  };

  const coverage = summarizeOtherItemsSizeCoverage(report, current);
  assert.deepEqual(coverage, {
    supported: true,
    skills: {
      kind: "skill",
      totalCount: 1,
      knownCount: 1,
      knownTokens: 0,
      unknownCount: 0,
    },
    tools: {
      kind: "tool",
      totalCount: 1,
      knownCount: 0,
      knownTokens: 0,
      unknownCount: 1,
    },
    totalCount: 2,
    knownCount: 1,
    knownTokens: 0,
    unknownCount: 1,
  });

  const html = renderNodes([otherItemsSizeCoverageSection(report, current)]);
  assert.match(
    html,
    /Skills: about 0 tokens \(estimate\) from 1 entry; 0 entries without size/,
  );
  assert.match(
    html,
    /Tools: size not known \(0 entries measured; 1 entry without size\)/,
  );
});

test("handles entirely unknown sizes without reporting zero tokens", () => {
  const current = snapshot([row("a", "skill", "active", 250)]);
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "ext-skill", tokens: null },
      { kind: "tool", name: "ext-tool", tokens: null },
    ],
  };

  const coverage = summarizeOtherItemsSizeCoverage(report, current);
  assert.equal(coverage.supported, true);
  assert.equal(coverage.knownCount, 0);
  assert.equal(coverage.unknownCount, 2);

  const section = otherItemsSizeCoverageSection(report, current);
  assert.equal(hasInteractiveAction(section), false);
  const html = renderNodes([section]);
  assert.match(html, /Size not known for all 2 entries\./);
  assert.match(
    html,
    /Skills: size not known \(0 entries measured; 1 entry without size\)/,
  );
  assert.match(
    html,
    /Tools: size not known \(0 entries measured; 1 entry without size\)/,
  );
  assert.doesNotMatch(html, /0 tokens/);
});

test("keeps unsupported inventories distinct from empty and all-filtered inventories", () => {
  const current = snapshot([row("a", "skill", "only-loaded", 100)]);
  const unsupportedReport = { supported: false, reason: "not exposed" };
  const emptyReport = { supported: true, items: [] };
  const allFilteredReport = {
    supported: true,
    items: [{ kind: "skill", name: "only-loaded", tokens: 100 }],
  };

  const unsupportedCoverage = summarizeOtherItemsSizeCoverage(
    unsupportedReport,
    current,
  );
  const emptyCoverage = summarizeOtherItemsSizeCoverage(emptyReport, current);
  const filteredCoverage = summarizeOtherItemsSizeCoverage(
    allFilteredReport,
    current,
  );

  assert.deepEqual(unsupportedCoverage, {
    supported: false,
    reason: "not exposed",
  });
  assert.deepEqual(emptyCoverage, {
    supported: true,
    skills: {
      kind: "skill",
      totalCount: 0,
      knownCount: 0,
      knownTokens: 0,
      unknownCount: 0,
    },
    tools: {
      kind: "tool",
      totalCount: 0,
      knownCount: 0,
      knownTokens: 0,
      unknownCount: 0,
    },
    totalCount: 0,
    knownCount: 0,
    knownTokens: 0,
    unknownCount: 0,
  });
  assert.deepEqual(filteredCoverage, emptyCoverage);

  const unsupportedHtml = renderNodes([
    otherItemsSizeCoverageSection(unsupportedReport, current),
  ]);
  const emptyHtml = renderNodes([
    otherItemsSizeCoverageSection(emptyReport, current),
  ]);
  const filteredHtml = renderNodes([
    otherItemsSizeCoverageSection(allFilteredReport, current),
  ]);

  assert.match(
    unsupportedHtml,
    /Size coverage unavailable: this agent does not report them \(not exposed\)\./,
  );
  assert.doesNotMatch(unsupportedHtml, /None reported/);
  assert.match(
    emptyHtml,
    /None reported after excluding items loaded by Tool Belts\./,
  );
  assert.match(emptyHtml, /Skills: none reported \(0 entries\)/);
  assert.match(emptyHtml, /Tools: none reported \(0 entries\)/);
  assert.match(
    filteredHtml,
    /None reported after excluding items loaded by Tool Belts\./,
  );
});

test("rejects negative or non-finite token sizes before counting", () => {
  const current = snapshot([]);
  assert.throws(
    () =>
      summarizeOtherItemsSizeCoverage(
        {
          supported: true,
          items: [{ kind: "tool", name: "bad", tokens: -1 }],
        },
        current,
      ),
    RangeError,
  );
  assert.throws(
    () =>
      summarizeOtherItemsSizeCoverage(
        {
          supported: true,
          items: [{ kind: "skill", name: "bad", tokens: Number.NaN }],
        },
        current,
      ),
    RangeError,
  );
});

test("reports complete coverage clearly when all entries have known sizes", () => {
  const current = snapshot([]);
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "one", tokens: 40 },
      { kind: "skill", name: "two", tokens: 60 },
      { kind: "tool", name: "three", tokens: 0 },
    ],
  };

  const html = renderNodes([otherItemsSizeCoverageSection(report, current)]);
  assert.match(
    html,
    /Estimated sizes reported for all 3 entries: about 100 tokens \(estimate\)\./,
  );
  assert.match(
    html,
    /Skills: about 100 tokens \(estimate\) from 2 entries; 0 entries without size/,
  );
  assert.match(
    html,
    /Tools: about 0 tokens \(estimate\) from 1 entry; 0 entries without size/,
  );
});
