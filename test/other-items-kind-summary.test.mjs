import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { summarizeOtherItems } from "../packages/picker/src/other-items.ts";
import {
  filterOtherItems,
  loadedItemsWithOtherView,
} from "../packages/picker/src/other-usage-summary.ts";
import {
  loadedItemsWithKindSummary,
  otherItemsKindSummarySection,
  summarizeOtherItemsByKind,
} from "../packages/picker/src/other-items-kind-summary.ts";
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

test("separates skills and tools when sharing names and excludes loaded and retained items", () => {
  const current = snapshot(
    [row("s1", "skill", "shared", 100)],
    [row("t1", "tool", "retained", 400)],
  );
  const report = Object.freeze({
    supported: true,
    items: Object.freeze([
      Object.freeze({ kind: "skill", name: "shared", tokens: 500 }),
      Object.freeze({ kind: "tool", name: "shared", tokens: 120 }),
      Object.freeze({ kind: "tool", name: "retained", tokens: 400 }),
      Object.freeze({ kind: "skill", name: "retained", tokens: 80 }),
      Object.freeze({ kind: "skill", name: "extra-skill", tokens: null }),
      Object.freeze({ kind: "tool", name: "zero-tool", tokens: 0 }),
      Object.freeze({ kind: "tool", name: "unknown-tool", tokens: null }),
    ]),
  });

  const beforeScore = score(current);
  const filtered = filterOtherItems(report, current);
  assert.equal(filtered.supported, true);
  const expectedTotal = summarizeOtherItems(filtered.items);

  const byKind = summarizeOtherItemsByKind(report, current);
  assert.deepEqual(byKind, {
    supported: true,
    skills: { count: 2, knownTokens: 80, unknownSizes: 1 },
    tools: { count: 3, knownTokens: 120, unknownSizes: 1 },
    total: expectedTotal,
  });
  assert.equal(byKind.skills.count + byKind.tools.count, byKind.total.count);
  assert.equal(
    byKind.skills.knownTokens + byKind.tools.knownTokens,
    byKind.total.knownTokens,
  );
  assert.equal(
    byKind.skills.unknownSizes + byKind.tools.unknownSizes,
    byKind.total.unknownSizes,
  );

  const section = otherItemsKindSummarySection(report, current);
  assert.equal(hasInteractiveAction(section), false);
  const html = renderNodes([section]);
  assert.match(html, /Outside usage by kind/);
  assert.match(
    html,
    /5 items: about 200 tokens \(estimate\), plus 2 sizes unavailable/,
  );
  assert.match(
    html,
    /Skills: 2 items: about 80 tokens \(estimate\), plus 1 size unavailable/,
  );
  assert.match(
    html,
    /Tools: 3 items: about 120 tokens \(estimate\), plus 1 size unavailable/,
  );
  assert.match(html, /Tool Belts cannot unload them\./);
  assert.doesNotMatch(html, /<(form|button|input)\b/i);

  assert.deepEqual(score(current), beforeScore);
  assert.deepEqual(current.warning, warning);
});

test("keeps an all-unknown group without treating missing measurements as zero", () => {
  const current = snapshot([row("s1", "skill", "active", 200)]);
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "mystery-skill", tokens: null },
      { kind: "tool", name: "mystery-tool-1", tokens: null },
      { kind: "tool", name: "mystery-tool-2", tokens: null },
    ],
  };

  const byKind = summarizeOtherItemsByKind(report, current);
  assert.deepEqual(byKind, {
    supported: true,
    skills: { count: 1, knownTokens: 0, unknownSizes: 1 },
    tools: { count: 2, knownTokens: 0, unknownSizes: 2 },
    total: { count: 3, knownTokens: 0, unknownSizes: 3 },
  });

  const html = renderNodes([otherItemsKindSummarySection(report, current)]);
  assert.match(html, /3 items: size not known \(3 sizes unavailable\)/);
  assert.match(html, /Skills: 1 item: size not known \(1 size unavailable\)/);
  assert.match(html, /Tools: 2 items: size not known \(2 sizes unavailable\)/);
  assert.doesNotMatch(html, /0 tokens/);
});

test("keeps zero-token known items distinct from missing measurements", () => {
  const current = snapshot([]);
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "zero-skill", tokens: 0 },
      { kind: "tool", name: "missing-tool", tokens: null },
    ],
  };

  const byKind = summarizeOtherItemsByKind(report, current);
  assert.deepEqual(byKind, {
    supported: true,
    skills: { count: 1, knownTokens: 0, unknownSizes: 0 },
    tools: { count: 1, knownTokens: 0, unknownSizes: 1 },
    total: { count: 2, knownTokens: 0, unknownSizes: 1 },
  });

  const html = renderNodes([otherItemsKindSummarySection(report, current)]);
  assert.match(html, /Skills: 1 item: about 0 tokens \(estimate\)/);
  assert.match(html, /Tools: 1 item: size not known \(1 size unavailable\)/);
  assert.match(
    html,
    /2 items: about 0 tokens \(estimate\), plus 1 size unavailable/,
  );
});

test("keeps unsupported reporting distinct from supported empty and all-filtered inventories", () => {
  const current = snapshot([row("s1", "skill", "only-loaded", 100)]);
  const unsupportedReport = { supported: false, reason: "not exposed" };
  const emptyReport = { supported: true, items: [] };
  const allFilteredReport = {
    supported: true,
    items: [{ kind: "skill", name: "only-loaded", tokens: 100 }],
  };

  const unsupported = summarizeOtherItemsByKind(unsupportedReport, current);
  const empty = summarizeOtherItemsByKind(emptyReport, current);
  const allFiltered = summarizeOtherItemsByKind(allFilteredReport, current);

  assert.deepEqual(unsupported, { supported: false, reason: "not exposed" });
  assert.deepEqual(empty, {
    supported: true,
    skills: { count: 0, knownTokens: 0, unknownSizes: 0 },
    tools: { count: 0, knownTokens: 0, unknownSizes: 0 },
    total: { count: 0, knownTokens: 0, unknownSizes: 0 },
  });
  assert.deepEqual(allFiltered, empty);

  const unsupportedHtml = renderNodes([
    otherItemsKindSummarySection(unsupportedReport, current),
  ]);
  const emptyHtml = renderNodes([
    otherItemsKindSummarySection(emptyReport, current),
  ]);
  const allFilteredHtml = renderNodes([
    otherItemsKindSummarySection(allFilteredReport, current),
  ]);

  assert.match(
    unsupportedHtml,
    /Breakdown unavailable: this agent does not report them: not exposed/,
  );
  assert.doesNotMatch(unsupportedHtml, /None reported/);
  assert.match(emptyHtml, /None reported/);
  assert.match(emptyHtml, /Skills: none reported \(0 items\)/);
  assert.match(emptyHtml, /Tools: none reported \(0 items\)/);
  assert.match(allFilteredHtml, /None reported/);
});

test("reflects size corrections after refresh and reconciles totals", () => {
  const current = snapshot([row("s1", "skill", "loaded-skill", 100)]);
  const beforeReport = {
    supported: true,
    items: [
      { kind: "skill", name: "ext-skill", tokens: null },
      { kind: "tool", name: "ext-tool", tokens: 250 },
    ],
  };
  const afterReport = {
    supported: true,
    items: [
      { kind: "skill", name: "ext-skill", tokens: 90 },
      { kind: "tool", name: "ext-tool", tokens: 175 },
    ],
  };

  const before = summarizeOtherItemsByKind(beforeReport, current);
  assert.deepEqual(before, {
    supported: true,
    skills: { count: 1, knownTokens: 0, unknownSizes: 1 },
    tools: { count: 1, knownTokens: 250, unknownSizes: 0 },
    total: { count: 2, knownTokens: 250, unknownSizes: 1 },
  });

  const after = summarizeOtherItemsByKind(afterReport, current);
  assert.deepEqual(after, {
    supported: true,
    skills: { count: 1, knownTokens: 90, unknownSizes: 0 },
    tools: { count: 1, knownTokens: 175, unknownSizes: 0 },
    total: { count: 2, knownTokens: 265, unknownSizes: 0 },
  });
  const afterFiltered = filterOtherItems(afterReport, current);
  assert.equal(afterFiltered.supported, true);
  assert.deepEqual(after.total, summarizeOtherItems(afterFiltered.items));

  const afterHtml = renderNodes([
    otherItemsKindSummarySection(afterReport, current),
  ]);
  assert.match(afterHtml, /2 items: about 265 tokens \(estimate\)/);
  assert.match(afterHtml, /Skills: 1 item: about 90 tokens \(estimate\)/);
  assert.match(afterHtml, /Tools: 1 item: about 175 tokens \(estimate\)/);
  assert.doesNotMatch(afterHtml, /unavailable/);
});

test("composed view adds no unload actions or changes to the load warning", () => {
  const current = snapshot(
    [row("s1", "skill", "loaded-skill", 100)],
    [row("t1", "tool", "staying-tool", 300)],
  );
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "outside-skill", tokens: 150 },
      { kind: "tool", name: "outside-tool", tokens: null },
    ],
  };

  const baseView = loadedItemsWithOtherView(current, report);
  const composedView = loadedItemsWithKindSummary(current, report);

  assert.equal(composedView.title, baseView.title);
  assert.equal(composedView.announcement, baseView.announcement);
  assert.equal(composedView.body.length, baseView.body.length + 1);
  assert.deepEqual(composedView.body.slice(0, -1), baseView.body);
  assert.equal(hasInteractiveAction(composedView.body.at(-1)), false);

  const baseHtml = renderNodes(baseView.body);
  const composedHtml = renderNodes(composedView.body);
  const formCount = (html) => (html.match(/<form\b/gi) ?? []).length;
  const buttonCount = (html) => (html.match(/<button\b/gi) ?? []).length;
  assert.equal(formCount(composedHtml), formCount(baseHtml));
  assert.equal(buttonCount(composedHtml), buttonCount(baseHtml));
  assert.match(composedHtml, /Outside usage by kind/);
  assert.doesNotMatch(composedHtml, /Unload outside-skill|Unload outside-tool/);
  assert.deepEqual(current.warning, warning);
});

test("rejects negative or non-finite token sizes and reuses filterOtherItems and summarizeOtherItems", async () => {
  const current = snapshot([]);
  assert.throws(
    () =>
      summarizeOtherItemsByKind(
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
      summarizeOtherItemsByKind(
        {
          supported: true,
          items: [{ kind: "skill", name: "bad", tokens: Number.NaN }],
        },
        current,
      ),
    RangeError,
  );

  const source = await readFile(
    new URL(
      "../packages/picker/src/other-items-kind-summary.ts",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(source, /\bfilterOtherItems\b/);
  assert.match(source, /\bsummarizeOtherItems\b/);
});
