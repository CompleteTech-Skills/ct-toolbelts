import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { buildRetainedItemSizeShareView } from "../packages/picker/src/retained-item-size-share.ts";

const sessionItem = (id, tokens, overrides = {}) => ({
  id,
  kind: "skill",
  name: id,
  tokens,
  loaded: false,
  inContext: true,
  ...overrides,
});

const row = (id, tokens, overrides = {}) => ({
  id,
  kind: "skill",
  name: id,
  tokens,
  ...overrides,
});

test("uses less than 0.1% for a tiny retained skill against a large loaded tool", () => {
  const result = buildRetainedItemSizeShareView({
    items: [
      sessionItem("skill:tiny", 1, { name: "tiny-skill" }),
      sessionItem("tool:huge", 9999, {
        kind: "tool",
        name: "huge-tool",
        loaded: true,
        definitionInContext: true,
      }),
    ],
    loaded: [row("tool:huge", 9999, { kind: "tool", name: "huge-tool" })],
    newSession: { supported: true },
  });

  assert.equal(result.summary.loadedTokens, 9999);
  assert.equal(result.summary.retainedTokens, 1);
  assert.equal(result.summary.totalTokens, 10000);
  assert.equal(result.summary.retainedSharePercent, 0);
  assert.deepEqual(
    result.summary.contributors.map((item) => [item.id, item.sharePercent]),
    [["skill:tiny", 0]],
  );

  const html = renderNodes(result.body);
  assert.match(
    html,
    /About 1 retained tokens out of 10000 counted item tokens \(less than 0\.1% — estimate from supplied usage evidence\)\./,
  );
  assert.match(
    html,
    /skill: tiny-skill — about 1 tokens \(less than 0\.1% of counted items, estimate\)/,
  );
  assert.doesNotMatch(html, /\(0%/);
  assert.match(
    result.announcement ?? "",
    /About 1 retained tokens out of 10000 counted item tokens \(less than 0\.1% — estimate from supplied usage evidence\)\./,
  );
  assert.match(html, /Start a new session/);
  assert.match(html, /name="action" value="new-session"/);
  assert.doesNotMatch(html, /name="action" value="unload"/);
});

test("uses more than 99.9% for a dominant retained item against a tiny loaded tool", () => {
  const result = buildRetainedItemSizeShareView({
    items: [
      sessionItem("skill:dominant", 9999, { name: "dominant-skill" }),
      sessionItem("tool:tiny", 1, {
        kind: "tool",
        name: "tiny-tool",
        loaded: true,
        definitionInContext: true,
      }),
    ],
    loaded: [row("tool:tiny", 1, { kind: "tool", name: "tiny-tool" })],
    newSession: { supported: true },
  });

  assert.equal(result.summary.loadedTokens, 1);
  assert.equal(result.summary.retainedTokens, 9999);
  assert.equal(result.summary.totalTokens, 10000);
  assert.equal(result.summary.retainedSharePercent, 100);
  assert.deepEqual(
    result.summary.contributors.map((item) => [item.id, item.sharePercent]),
    [["skill:dominant", 100]],
  );

  const html = renderNodes(result.body);
  assert.match(
    html,
    /About 9999 retained tokens out of 10000 counted item tokens \(more than 99\.9% — estimate from supplied usage evidence\)\./,
  );
  assert.match(
    html,
    /skill: dominant-skill — about 9999 tokens \(more than 99\.9% of counted items, estimate\)/,
  );
  assert.doesNotMatch(html, /\(100%/);
  assert.match(
    result.announcement ?? "",
    /About 9999 retained tokens out of 10000 counted item tokens \(more than 99\.9% — estimate from supplied usage evidence\)\./,
  );
  assert.match(html, /Start a new session/);
  assert.doesNotMatch(html, /name="action" value="unload"/);
});

test("marks the top contributor more than 99.9% when a second tiny contributor is below the display limit", () => {
  const result = buildRetainedItemSizeShareView({
    items: [
      sessionItem("skill:dominant", 9999, { name: "dominant-skill" }),
      sessionItem("tool:hidden-tiny", 1, {
        kind: "tool",
        name: "hidden-tiny-tool",
        definitionInContext: true,
      }),
    ],
    loaded: [],
    newSession: { supported: true },
    topContributorsLimit: 1,
  });

  assert.equal(result.summary.loadedTokens, 0);
  assert.equal(result.summary.retainedTokens, 10000);
  assert.equal(result.summary.totalTokens, 10000);
  assert.equal(result.summary.retainedSharePercent, 100);
  assert.deepEqual(
    result.summary.contributors.map((item) => [item.id, item.sharePercent]),
    [["skill:dominant", 100]],
  );

  const html = renderNodes(result.body);
  assert.match(
    html,
    /About 10000 retained tokens out of 10000 counted item tokens \(100% — estimate from supplied usage evidence\)\./,
  );
  assert.match(
    html,
    /skill: dominant-skill — about 9999 tokens \(more than 99\.9% of counted items, estimate\)/,
  );
  assert.match(
    result.announcement ?? "",
    /About 10000 retained tokens out of 10000 counted item tokens \(100% — estimate from supplied usage evidence\)\./,
  );
  assert.match(html, /hidden-tiny-tool/);
  assert.match(html, /Start a new session/);
});

test("keeps true 0% for zero-token retained rows alongside a loaded item", () => {
  const result = buildRetainedItemSizeShareView({
    items: [
      sessionItem("skill:zero", 0, { name: "zero-skill" }),
      sessionItem("tool:loaded", 1000, {
        kind: "tool",
        name: "loaded-tool",
        loaded: true,
        definitionInContext: true,
      }),
    ],
    loaded: [row("tool:loaded", 1000, { kind: "tool", name: "loaded-tool" })],
    newSession: { supported: true },
  });

  assert.equal(result.summary.loadedTokens, 1000);
  assert.equal(result.summary.retainedTokens, 0);
  assert.equal(result.summary.totalTokens, 1000);
  assert.equal(result.summary.retainedSharePercent, 0);
  assert.deepEqual(result.summary.contributors, []);

  const html = renderNodes(result.body);
  assert.match(
    html,
    /About 0 retained tokens out of 1000 counted item tokens \(0% — estimate from supplied usage evidence\)\./,
  );
  assert.doesNotMatch(html, /less than 0\.1%/);
  assert.doesNotMatch(html, /Largest remaining contributors/);
  assert.match(
    result.announcement ?? "",
    /About 0 retained tokens out of 1000 counted item tokens \(0% — estimate from supplied usage evidence\)\./,
  );
  assert.match(html, /Start a new session/);
});

test("keeps true 100% for a session with only retained items including zero-token rows", () => {
  const result = buildRetainedItemSizeShareView({
    items: [
      sessionItem("skill:only", 500, { name: "only-skill" }),
      sessionItem("tool:zero", 0, {
        kind: "tool",
        name: "zero-tool",
        definitionInContext: true,
      }),
    ],
    loaded: [],
    newSession: {
      supported: false,
      reason: "This agent cannot start a new session.",
    },
  });

  assert.equal(result.summary.loadedTokens, 0);
  assert.equal(result.summary.retainedTokens, 500);
  assert.equal(result.summary.totalTokens, 500);
  assert.equal(result.summary.retainedSharePercent, 100);
  assert.deepEqual(
    result.summary.contributors.map((item) => [item.id, item.sharePercent]),
    [["skill:only", 100]],
  );

  const html = renderNodes(result.body);
  assert.match(
    html,
    /About 500 retained tokens out of 500 counted item tokens \(100% — estimate from supplied usage evidence\)\./,
  );
  assert.match(
    html,
    /skill: only-skill — about 500 tokens \(100% of counted items, estimate\)/,
  );
  assert.doesNotMatch(html, /more than 99\.9%/);
  assert.match(
    result.announcement ?? "",
    /About 500 retained tokens out of 500 counted item tokens \(100% — estimate from supplied usage evidence\)\./,
  );
  assert.match(html, /This agent cannot start a new session\./);
  assert.match(html, /Start a new session in your agent\./);
});

test("preserves zero-denominator behavior without percentages", () => {
  const result = buildRetainedItemSizeShareView({
    items: [sessionItem("skill:zero", 0, { name: "zero-skill" })],
    loaded: [row("tool:zero-loaded", 0, { kind: "tool", name: "zero-loaded" })],
    newSession: { supported: true },
  });

  assert.equal(result.summary.totalTokens, 0);
  assert.equal(result.summary.retainedSharePercent, null);
  assert.deepEqual(result.summary.contributors, []);

  const html = renderNodes(result.body);
  assert.match(
    html,
    /About 0 retained tokens out of 0 counted item tokens \(estimate from supplied usage evidence\)\./,
  );
  assert.doesNotMatch(html, /%/);
  assert.doesNotMatch(result.announcement ?? "", /%/);
  assert.match(html, /Start a new session/);
});

test("reloading one retained item updates bounded wording accurately", () => {
  const reloadedTiny = buildRetainedItemSizeShareView({
    items: [
      sessionItem("skill:dominant", 9999, { name: "dominant-skill" }),
      sessionItem("tool:tiny", 1, {
        kind: "tool",
        name: "tiny-tool",
        loaded: true,
        definitionInContext: true,
      }),
    ],
    loaded: [row("tool:tiny", 1, { kind: "tool", name: "tiny-tool" })],
    staying: [
      row("skill:dominant", 9999, { name: "dominant-skill" }),
      row("tool:tiny", 1, { kind: "tool", name: "tiny-tool" }),
    ],
    newSession: { supported: true },
  });

  assert.equal(reloadedTiny.summary.retainedSharePercent, 100);
  assert.match(
    reloadedTiny.announcement ?? "",
    /more than 99\.9% — estimate from supplied usage evidence/,
  );
  assert.doesNotMatch(renderNodes(reloadedTiny.body), /tiny-tool/);

  const reloadedDominant = buildRetainedItemSizeShareView({
    items: [
      sessionItem("skill:dominant", 9999, {
        name: "dominant-skill",
        loaded: true,
      }),
      sessionItem("tool:tiny", 1, {
        kind: "tool",
        name: "tiny-tool",
        definitionInContext: true,
      }),
    ],
    loaded: [row("skill:dominant", 9999, { name: "dominant-skill" })],
    staying: [
      row("skill:dominant", 9999, { name: "dominant-skill" }),
      row("tool:tiny", 1, { kind: "tool", name: "tiny-tool" }),
    ],
    newSession: { supported: true },
  });

  assert.equal(reloadedDominant.summary.retainedSharePercent, 0);
  assert.match(
    reloadedDominant.announcement ?? "",
    /less than 0\.1% — estimate from supplied usage evidence/,
  );
  assert.match(
    renderNodes(reloadedDominant.body),
    /tool: tiny-tool — about 1 tokens \(less than 0\.1% of counted items, estimate\)/,
  );
  assert.doesNotMatch(renderNodes(reloadedDominant.body), /dominant-skill/);
});

test("excludes unseen tool definitions so they do not trigger false bounded shares", () => {
  const withTinyUnseen = buildRetainedItemSizeShareView({
    items: [
      sessionItem("skill:main", 9999, { name: "main-skill" }),
      sessionItem("tool:unseen-tiny", 1, {
        kind: "tool",
        name: "unseen-tiny",
        definitionInContext: false,
      }),
    ],
    loaded: [],
    staying: [
      row("tool:unseen-tiny", 1, { kind: "tool", name: "unseen-tiny" }),
    ],
    newSession: { supported: true },
  });

  assert.equal(withTinyUnseen.summary.totalTokens, 9999);
  assert.equal(withTinyUnseen.summary.retainedSharePercent, 100);
  const tinyHtml = renderNodes(withTinyUnseen.body);
  assert.match(
    tinyHtml,
    /About 9999 retained tokens out of 9999 counted item tokens \(100% — estimate from supplied usage evidence\)\./,
  );
  assert.doesNotMatch(tinyHtml, /more than 99\.9%/);
  assert.doesNotMatch(tinyHtml, /unseen-tiny/);

  const withHugeUnseen = buildRetainedItemSizeShareView({
    items: [
      sessionItem("skill:main", 1, { name: "main-skill" }),
      sessionItem("tool:unseen-huge", 9999, {
        kind: "tool",
        name: "unseen-huge",
        definitionInContext: false,
      }),
    ],
    loaded: [],
    staying: [
      row("tool:unseen-huge", 9999, { kind: "tool", name: "unseen-huge" }),
    ],
    newSession: { supported: true },
  });

  assert.equal(withHugeUnseen.summary.totalTokens, 1);
  assert.equal(withHugeUnseen.summary.retainedSharePercent, 100);
  const hugeHtml = renderNodes(withHugeUnseen.body);
  assert.match(
    hugeHtml,
    /About 1 retained tokens out of 1 counted item tokens \(100% — estimate from supplied usage evidence\)\./,
  );
  assert.doesNotMatch(hugeHtml, /less than 0\.1%/);
  assert.doesNotMatch(hugeHtml, /unseen-huge/);
});

test("keeps ordinary rounded percentages unchanged at 0.1%, 12.5%, and 99.9%", () => {
  const tenth = buildRetainedItemSizeShareView({
    items: [sessionItem("skill:tenth", 1, { name: "tenth-skill" })],
    loaded: [row("tool:rest", 999, { kind: "tool", name: "rest-tool" })],
    newSession: { supported: true },
  });
  assert.equal(tenth.summary.retainedSharePercent, 0.1);
  assert.match(
    renderNodes(tenth.body),
    /\(0\.1% — estimate from supplied usage evidence\)\./,
  );

  const partial = buildRetainedItemSizeShareView({
    items: [sessionItem("skill:part", 125, { name: "part-skill" })],
    loaded: [row("tool:rest", 875, { kind: "tool", name: "rest-tool" })],
    newSession: { supported: true },
  });
  assert.equal(partial.summary.retainedSharePercent, 12.5);
  assert.match(
    renderNodes(partial.body),
    /\(12\.5% — estimate from supplied usage evidence\)\./,
  );

  const almostAll = buildRetainedItemSizeShareView({
    items: [sessionItem("skill:almost", 999, { name: "almost-skill" })],
    loaded: [row("tool:rest", 1, { kind: "tool", name: "rest-tool" })],
    newSession: { supported: true },
  });
  assert.equal(almostAll.summary.retainedSharePercent, 99.9);
  assert.match(
    renderNodes(almostAll.body),
    /\(99\.9% — estimate from supplied usage evidence\)\./,
  );
});
