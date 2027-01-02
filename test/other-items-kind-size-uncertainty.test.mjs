import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  compareKindSizeUncertainty,
  loadedItemsWithKindSizeUncertainty,
  otherItemsKindSizeUncertaintyComparisonSection,
  otherItemsKindSizeUncertaintySection,
  summarizeKindSizeUncertainty,
} from "../packages/picker/src/other-items-kind-size-uncertainty.ts";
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

test("attributes known subtotals and missing counts by kind after removing managed items", () => {
  const current = snapshot(
    [row("s1", "skill", "managed-skill", 400)],
    [row("t1", "tool", "retained-tool", 250)],
  );
  const report = Object.freeze({
    supported: true,
    items: Object.freeze([
      Object.freeze({ kind: "skill", name: "managed-skill", tokens: 400 }),
      Object.freeze({ kind: "tool", name: "retained-tool", tokens: 250 }),
      Object.freeze({ kind: "skill", name: "ext-skill-a", tokens: 120 }),
      Object.freeze({ kind: "skill", name: "ext-skill-b", tokens: null }),
      Object.freeze({ kind: "tool", name: "ext-tool-a", tokens: 80 }),
      Object.freeze({ kind: "tool", name: "ext-tool-b", tokens: 100 }),
      Object.freeze({ kind: "tool", name: "ext-tool-c", tokens: null }),
    ]),
  });

  const beforeScore = score(current);
  const beforeLoaded = [...current.loaded];
  const beforeStaying = [...current.staying];

  const result = summarizeKindSizeUncertainty(report, current);
  assert.equal(result.supported, true);
  assert.deepEqual(result.incompleteKinds, ["skill", "tool"]);

  assert.equal(result.skills.status, "partial");
  assert.equal(result.skills.totalCount, 2);
  assert.equal(result.skills.knownCount, 1);
  assert.equal(result.skills.knownTokens, 120);
  assert.equal(result.skills.unknownCount, 1);
  assert.equal(result.skills.incomplete, true);

  assert.equal(result.tools.status, "partial");
  assert.equal(result.tools.totalCount, 3);
  assert.equal(result.tools.knownCount, 2);
  assert.equal(result.tools.knownTokens, 180);
  assert.equal(result.tools.unknownCount, 1);
  assert.equal(result.tools.incomplete, true);

  assert.equal(result.total.totalCount, 5);
  assert.equal(result.total.knownCount, 3);
  assert.equal(result.total.knownTokens, 300);
  assert.equal(result.total.unknownCount, 2);
  assert.equal(result.total.incomplete, true);

  assert.match(result.announcement, /skills/i);
  assert.match(result.announcement, /tools/i);
  assert.match(result.announcement, /incomplete/i);

  const section = otherItemsKindSizeUncertaintySection(report, current);
  assert.equal(hasInteractiveAction(section), false);
  const html = renderNodes([section]);
  assert.match(html, /External inventory size uncertainty by kind/);
  assert.match(
    html,
    /Skills: about 120 tokens \(estimate\) from 1 item; 1 unknown size/,
  );
  assert.match(
    html,
    /Tools: about 180 tokens \(estimate\) from 2 items; 1 unknown size/,
  );
  assert.match(html, /do not change the load score/i);
  assert.match(html, /cannot unload them/i);
  assert.doesNotMatch(html, /<(form|button|input)\b/i);

  const view = loadedItemsWithKindSizeUncertainty(current, report);
  assert.equal(hasInteractiveAction(view.body.at(-1)), false);
  assert.match(view.announcement ?? "", /skills/i);
  assert.match(view.announcement ?? "", /tools/i);
  assert.match(view.announcement ?? "", /incomplete/i);

  assert.deepEqual(score(current), beforeScore);
  assert.deepEqual(current.loaded, beforeLoaded);
  assert.deepEqual(current.staying, beforeStaying);
  assert.deepEqual(current.warning, warning);
});

test("distinguishes an entirely unknown group from a measured zero", () => {
  const current = snapshot([]);
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "unknown-skill-1", tokens: null },
      { kind: "skill", name: "unknown-skill-2", tokens: null },
      { kind: "tool", name: "zero-tool-1", tokens: 0 },
      { kind: "tool", name: "zero-tool-2", tokens: 0 },
    ],
  };

  const result = summarizeKindSizeUncertainty(report, current);
  assert.equal(result.supported, true);
  assert.equal(result.skills.status, "all-unknown");
  assert.equal(result.skills.knownCount, 0);
  assert.equal(result.skills.unknownCount, 2);
  assert.equal(result.skills.incomplete, true);

  assert.equal(result.tools.status, "measured-zero");
  assert.equal(result.tools.knownCount, 2);
  assert.equal(result.tools.knownTokens, 0);
  assert.equal(result.tools.unknownCount, 0);
  assert.equal(result.tools.incomplete, false);

  assert.deepEqual(result.incompleteKinds, ["skill"]);
  assert.match(result.announcement, /skills/i);
  assert.match(result.announcement, /incomplete/i);
  assert.match(result.announcement, /tools.*complete|tools.*measured zero/i);

  const html = renderNodes([
    otherItemsKindSizeUncertaintySection(report, current),
  ]);
  assert.match(
    html,
    /Skills: size not known \(0 items measured; 2 unknown sizes\)/,
  );
  assert.match(
    html,
    /Tools: measured 0 tokens \(estimate\) from 2 items; 0 unknown sizes/,
  );
  assert.doesNotMatch(html, /Skills:[^<]*0 tokens/);
});

test("compares successive reports where overall count and known total stay constant but missing sizes move between kinds", () => {
  const current = snapshot([row("s0", "skill", "managed", 50)]);
  const previousReport = {
    supported: true,
    items: [
      { kind: "skill", name: "managed", tokens: 50 },
      { kind: "skill", name: "s-a", tokens: null },
      { kind: "skill", name: "s-b", tokens: 100 },
      { kind: "tool", name: "t-a", tokens: 200 },
      { kind: "tool", name: "t-b", tokens: 50 },
    ],
  };
  const nextReport = {
    supported: true,
    items: [
      { kind: "skill", name: "managed", tokens: 50 },
      { kind: "skill", name: "s-a", tokens: 100 },
      { kind: "skill", name: "s-b", tokens: 100 },
      { kind: "tool", name: "t-a", tokens: 150 },
      { kind: "tool", name: "t-b", tokens: null },
    ],
  };

  const comparison = compareKindSizeUncertainty(
    previousReport,
    current,
    nextReport,
    current,
  );
  assert.equal(comparison.status, "available");
  assert.equal(comparison.overallCountConstant, true);
  assert.equal(comparison.overallKnownTokensConstant, true);
  assert.equal(comparison.overallUnknownCountConstant, true);
  assert.equal(comparison.missingSizesMovedBetweenKinds, true);
  assert.equal(comparison.direction, "skills-to-tools");

  assert.equal(comparison.skills.unknownCountDelta, -1);
  assert.equal(comparison.tools.unknownCountDelta, 1);
  assert.equal(comparison.total.totalCountDelta, 0);
  assert.equal(comparison.total.knownTokensDelta, 0);
  assert.equal(comparison.total.unknownCountDelta, 0);

  assert.match(comparison.summaryText, /stayed at 4 items/i);
  assert.match(comparison.summaryText, /350 tokens/i);
  assert.match(comparison.summaryText, /skills to tools/i);

  assert.match(comparison.announcement, /tools/i);
  assert.match(comparison.announcement, /incomplete/i);

  const section = otherItemsKindSizeUncertaintyComparisonSection(
    previousReport,
    current,
    nextReport,
    current,
  );
  assert.equal(hasInteractiveAction(section), false);
  const html = renderNodes([section]);
  assert.match(html, /skills to tools/i);
  assert.doesNotMatch(html, /<(form|button|input)\b/i);
});

test("handles duplicated names across kinds and repeated entries of the same kind", () => {
  const current = snapshot([row("s1", "skill", "dup", 100)]);
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "dup", tokens: 100 },
      { kind: "tool", name: "dup", tokens: 90 },
      { kind: "tool", name: "dup", tokens: null },
      { kind: "tool", name: "dup", tokens: 10 },
      { kind: "skill", name: "other-dup", tokens: 40 },
      { kind: "skill", name: "other-dup", tokens: null },
    ],
  };

  const result = summarizeKindSizeUncertainty(report, current);
  assert.equal(result.supported, true);
  assert.equal(result.skills.totalCount, 2);
  assert.equal(result.skills.knownCount, 1);
  assert.equal(result.skills.knownTokens, 40);
  assert.equal(result.skills.unknownCount, 1);

  assert.equal(result.tools.totalCount, 3);
  assert.equal(result.tools.knownCount, 2);
  assert.equal(result.tools.knownTokens, 100);
  assert.equal(result.tools.unknownCount, 1);

  assert.equal(result.total.totalCount, 5);
  assert.equal(result.total.knownTokens, 140);
  assert.equal(result.total.unknownCount, 2);
});

test("handles an unsupported inventory without side effects or controls", () => {
  const current = snapshot([row("s1", "skill", "active", 200)]);
  const unsupported = { supported: false, reason: "agent omits usage" };
  const supported = {
    supported: true,
    items: [{ kind: "tool", name: "ext", tokens: 50 }],
  };

  const beforeScore = score(current);
  const result = summarizeKindSizeUncertainty(unsupported, current);
  assert.deepEqual(result, {
    supported: false,
    reason: "agent omits usage",
    announcement: "External inventory unavailable: agent omits usage.",
  });

  const section = otherItemsKindSizeUncertaintySection(unsupported, current);
  assert.equal(hasInteractiveAction(section), false);
  const html = renderNodes([section]);
  assert.match(html, /agent omits usage/);
  assert.doesNotMatch(html, /<(form|button|input)\b/i);

  const comparison = compareKindSizeUncertainty(
    supported,
    current,
    unsupported,
    current,
  );
  assert.equal(comparison.status, "unavailable");
  assert.equal(comparison.previousSupported, true);
  assert.equal(comparison.currentSupported, false);
  assert.equal(comparison.reason, "agent omits usage");
  assert.match(comparison.announcement, /unavailable/i);

  const compSection = otherItemsKindSizeUncertaintyComparisonSection(
    supported,
    current,
    unsupported,
    current,
  );
  assert.equal(hasInteractiveAction(compSection), false);
  assert.deepEqual(score(current), beforeScore);
});

test("handles a report containing only managed items", () => {
  const current = snapshot(
    [row("s1", "skill", "managed-skill", 300)],
    [row("t1", "tool", "retained-tool", 150)],
  );
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "managed-skill", tokens: 300 },
      { kind: "tool", name: "retained-tool", tokens: 150 },
    ],
  };

  const beforeScore = score(current);
  const result = summarizeKindSizeUncertainty(report, current);
  assert.equal(result.supported, true);
  assert.equal(result.skills.status, "empty");
  assert.equal(result.tools.status, "empty");
  assert.equal(result.total.status, "empty");
  assert.equal(result.total.totalCount, 0);
  assert.equal(result.total.unknownCount, 0);
  assert.deepEqual(result.incompleteKinds, []);
  assert.match(result.announcement, /no external items/i);

  const section = otherItemsKindSizeUncertaintySection(report, current);
  assert.equal(hasInteractiveAction(section), false);
  const html = renderNodes([section]);
  assert.match(
    html,
    /None reported after excluding items loaded by Tool Belts\./,
  );
  assert.doesNotMatch(html, /<(form|button|input)\b/i);

  assert.deepEqual(score(current), beforeScore);
});
