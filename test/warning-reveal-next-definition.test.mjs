import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { explainWarningRevealNextDefinition } from "../packages/picker/src/warning-reveal-next-definition.ts";

function textOf(node) {
  return typeof node === "string" ? node : node.children.map(textOf).join(" ");
}

function viewText(view) {
  return view.body.map(textOf).join(" ");
}

function hasInteractiveTag(node) {
  if (typeof node === "string") return false;
  if (["form", "button", "input", "select", "script"].includes(node.tag)) {
    return true;
  }
  return node.children.some(hasInteractiveTag);
}

test("distinguishes equal token cost reveals with different item counts", () => {
  const options = {
    estimate: true,
    personPresent: true,
    usageBasis: "estimated",
    contextBasis: "total-window",
  };

  // Both start with one visible tool (1,000 tokens) and one hidden code-mode tool (2,000 tokens).
  const before = {
    totalContext: 100_000,
    items: [
      {
        id: "tool-alpha",
        name: "alpha",
        kind: "tool",
        tokens: 1_000,
        loaded: true,
        definitionInContext: true,
      },
      {
        id: "tool-beta",
        name: "beta",
        kind: "tool",
        tokens: 2_000,
        loaded: true,
        definitionInContext: false,
      },
    ],
  };

  // Reveal A: expand alpha by +2,000 tokens (already counted -> +0 items, +2,000 tokens).
  const afterExpansion = {
    totalContext: 100_000,
    items: [{ ...before.items[0], tokens: 3_000 }, { ...before.items[1] }],
  };

  // Reveal B: reveal beta's first definition (+1 item, +2,000 tokens).
  const afterFirstDefinition = {
    totalContext: 100_000,
    items: [
      { ...before.items[0] },
      { ...before.items[1], definitionInContext: true },
    ],
  };

  const expanded = explainWarningRevealNextDefinition({
    before,
    after: afterExpansion,
    options,
  });
  const firstDef = explainWarningRevealNextDefinition({
    before,
    after: afterFirstDefinition,
    options,
  });

  // Token delta is identical (+2000), item count delta differs (0 vs 1).
  assert.equal(expanded.tokenDelta, 2_000);
  assert.equal(firstDef.tokenDelta, 2_000);
  assert.equal(expanded.itemCountDelta, 0);
  assert.equal(firstDef.itemCountDelta, 1);

  assert.equal(expanded.changes.length, 1);
  assert.equal(expanded.changes[0].kind, "expansion");
  assert.equal(expanded.changes[0].name, "alpha");
  assert.equal(expanded.changes[0].itemCountDelta, 0);
  assert.equal(expanded.changes[0].tokenDelta, 2_000);

  assert.equal(firstDef.changes.length, 1);
  assert.equal(firstDef.changes[0].kind, "first-definition");
  assert.equal(firstDef.changes[0].name, "beta");
  assert.equal(firstDef.changes[0].wasHidden, true);
  assert.equal(firstDef.changes[0].itemCountDelta, 1);
  assert.equal(firstDef.changes[0].tokenDelta, 2_000);

  // Real score calculation produces a higher score when an additional item is counted.
  assert.deepEqual(expanded.afterScore, calculateLoadScore(afterExpansion));
  assert.deepEqual(
    firstDef.afterScore,
    calculateLoadScore(afterFirstDefinition),
  );
  assert.ok(firstDef.afterScore.rawScore > expanded.afterScore.rawScore);

  const expandedText = viewText(expanded.view);
  const firstDefText = viewText(firstDef.view);
  assert.match(expandedText, /alpha/);
  assert.match(expandedText, /already counted/i);
  assert.match(expandedText, /items: 1 to 1 \(0\)/);
  assert.match(expandedText, /tokens: 1000 to 3000 \(\+2000\)/);
  assert.ok(expandedText.includes(scoreWarningText(expanded.afterWarning)));

  assert.match(firstDefText, /beta/);
  assert.match(firstDefText, /first definition/i);
  assert.match(firstDefText, /items: 1 to 2 \(\+1\)/);
  assert.match(firstDefText, /tokens: 1000 to 3000 \(\+2000\)/);
  assert.ok(firstDefText.includes(scoreWarningText(firstDef.afterWarning)));
});

test("handles a repeated reveal with no change and with expansion", () => {
  const options = { estimate: false, personPresent: true };
  const visible = {
    totalContext: 100_000,
    items: [
      {
        id: "tool-search",
        name: "search_docs",
        kind: "tool",
        tokens: 1_500,
        loaded: true,
        definitionInContext: true,
      },
    ],
  };

  // Identical repeated reveal.
  const unchanged = explainWarningRevealNextDefinition({
    before: visible,
    after: {
      totalContext: 100_000,
      items: [{ ...visible.items[0] }],
    },
    options,
  });

  assert.equal(unchanged.itemCountDelta, 0);
  assert.equal(unchanged.tokenDelta, 0);
  assert.equal(unchanged.changes.length, 0);
  assert.equal(unchanged.levelChanged, false);
  const unchangedText = viewText(unchanged.view);
  assert.match(unchangedText, /No new tool definitions became visible/i);
  assert.ok(unchangedText.includes(scoreWarningText(unchanged.afterWarning)));

  // Repeated reveal that expands the already-visible definition.
  const expanded = explainWarningRevealNextDefinition({
    before: visible,
    after: {
      totalContext: 100_000,
      items: [{ ...visible.items[0], tokens: 2_250 }],
    },
    options,
  });

  assert.equal(expanded.itemCountDelta, 0);
  assert.equal(expanded.tokenDelta, 750);
  assert.equal(expanded.changes.length, 1);
  assert.equal(expanded.changes[0].kind, "expansion");
  assert.equal(expanded.changes[0].wasHidden, false);
  const expandedText = viewText(expanded.view);
  assert.match(expandedText, /search_docs/);
  assert.match(expandedText, /expanded/i);
  assert.match(expandedText, /already counted/i);
  assert.ok(expandedText.includes(scoreWarningText(expanded.afterWarning)));
});

test("keeps unknown window explanation, estimate note, and tool changes visible", () => {
  const options = {
    estimate: true,
    personPresent: false,
    usageBasis: "estimated",
    contextBasis: "unknown",
  };
  const before = {
    items: [
      {
        id: "tool-1",
        name: "read_file",
        kind: "tool",
        tokens: 800,
        loaded: true,
        definitionInContext: false,
      },
    ],
  };
  const after = {
    items: [{ ...before.items[0], definitionInContext: true }],
  };

  const result = explainWarningRevealNextDefinition({
    before,
    after,
    options,
  });

  assert.equal(result.beforeScore.display, "unknown");
  assert.equal(result.afterScore.display, "unknown");
  assert.equal(result.afterScore.level, null);
  assert.equal(result.afterWarning.level, null);
  assert.equal(result.itemCountDelta, 1);
  assert.equal(result.tokenDelta, 800);
  assert.equal(result.changes[0].kind, "first-definition");

  const expectedWarning = describeScore(result.afterScore, options);
  const text = viewText(result.view);
  assert.ok(text.includes(scoreWarningText(expectedWarning)));
  assert.match(text, /read_file/);
  assert.match(text, /The context size is not known, so there is no score\./);
  assert.match(text, /context capacity is unknown/);
  assert.match(text, /item sizes are estimated/);
  assert.match(text, /items: 0 to 1 \(\+1\)/);
  assert.match(text, /tokens: 0 to 800 \(\+800\)/);
});

test("explains crossing to 75 with and without a person using exact warning text", () => {
  // With totalContext = 100,000, multiplier = 5:
  // Before: 1 visible tool with 29,760 tokens -> (1 + 5 * 29.76) / 2 = 74.9 -> "74.9" (slow-down).
  // After: hidden tool with 0 tokens enters context -> (2 + 5 * 29.76) / 2 = 75.4 -> "75.4" (strong-warning).
  // For an exact rounded 75 boundary:
  // Before: 1 visible tool with 29,720 tokens -> (1 + 148.6) / 2 = 74.8 -> "74.8" (slow-down).
  // After: 2nd tool with 40 tokens -> (2 + 148.8) / 2 = 75.4; use 29,600 tokens before:
  // Wait: to hit exactly 75.0 with 2 items, (2 + 5 * pct) / 2 = 75 => pct = 29.6% => 29,600 total tokens.
  const before = {
    totalContext: 100_000,
    items: [
      {
        id: "tool-base",
        name: "base_tool",
        kind: "tool",
        tokens: 29_400,
        loaded: true,
        definitionInContext: true,
      },
      {
        id: "tool-trigger",
        name: "trigger_tool",
        kind: "tool",
        tokens: 200,
        loaded: true,
        definitionInContext: false,
      },
    ],
  };
  const after = {
    totalContext: 100_000,
    items: [
      { ...before.items[0] },
      { ...before.items[1], definitionInContext: true },
    ],
  };

  // Sanity check exact displayed scores from calculateLoadScore:
  // before: (1 + 5 * 29.4) / 2 = 74 -> "74" (slow-down)
  // after:  (2 + 5 * 29.6) / 2 = 75 -> "75" (strong-warning)
  const withPerson = explainWarningRevealNextDefinition({
    before,
    after,
    options: { estimate: true, personPresent: true },
  });
  const withoutPerson = explainWarningRevealNextDefinition({
    before,
    after,
    options: { estimate: true, personPresent: false },
  });

  assert.equal(withPerson.beforeScore.display, "74");
  assert.equal(withPerson.beforeWarning.level, "slow-down");
  assert.equal(withPerson.afterScore.display, "75");
  assert.equal(withPerson.afterWarning.level, "strong-warning");
  assert.equal(withPerson.afterWarning.confirm, "click");
  assert.equal(withPerson.levelChanged, true);

  assert.equal(withoutPerson.afterScore.display, "75");
  assert.equal(withoutPerson.afterWarning.level, "strong-warning");
  assert.equal(withoutPerson.afterWarning.confirm, "waiting");

  const withPersonText = viewText(withPerson.view);
  const withoutPersonText = viewText(withoutPerson.view);

  for (const text of [withPersonText, withoutPersonText]) {
    assert.match(text, /trigger_tool/);
    assert.match(
      text,
      /Hey bro, slow down\. This may not perform as well as you think\./,
    );
    assert.match(text, /Estimate: the agent did not report its context size\./);
    assert.match(text, /!! Strong warning: 75/);
  }

  assert.ok(withPersonText.includes(scoreWarningText(withPerson.afterWarning)));
  assert.match(withPersonText, /A person must confirm before loading\./);
  assert.equal(mayLoad(withPerson.afterWarning, false), false);
  assert.equal(mayLoad(withPerson.afterWarning, true), true);

  assert.ok(
    withoutPersonText.includes(scoreWarningText(withoutPerson.afterWarning)),
  );
  assert.match(
    withoutPersonText,
    /Waiting for a person to confirm before loading\./,
  );
  assert.equal(mayLoad(withoutPerson.afterWarning, true), false);

  // Purely descriptive: no interactive elements, forms, buttons, or scripts.
  assert.equal(
    hasInteractiveTag({
      tag: "div",
      attrs: {},
      children: withPerson.view.body,
    }),
    false,
  );
  assert.equal(
    hasInteractiveTag({
      tag: "div",
      attrs: {},
      children: withoutPerson.view.body,
    }),
    false,
  );
  const html = renderPage(withPerson.view);
  assert.match(html, /75 Strong warning/);
});

test("disambiguates repeated tool names using IDs and preserves input immutability", () => {
  const before = {
    totalContext: 100_000,
    items: [
      {
        id: "server-a/query",
        name: "query",
        kind: "tool",
        tokens: 500,
        loaded: true,
        definitionInContext: false,
      },
      {
        id: "server-b/query",
        name: "query",
        kind: "tool",
        tokens: 700,
        loaded: true,
        definitionInContext: false,
      },
    ],
  };
  const after = {
    totalContext: 100_000,
    items: [
      { ...before.items[0], definitionInContext: true },
      { ...before.items[1] },
    ],
  };
  const beforeCopy = structuredClone(before);
  const afterCopy = structuredClone(after);

  const result = explainWarningRevealNextDefinition({
    before,
    after,
    options: { estimate: false, personPresent: true },
  });

  assert.deepEqual(before, beforeCopy);
  assert.deepEqual(after, afterCopy);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.changes), true);
  assert.match(viewText(result.view), /query \(id: server-a\/query\)/);
});

test("rejects duplicate IDs and missing names", () => {
  const options = { estimate: false, personPresent: true };
  assert.throws(
    () =>
      explainWarningRevealNextDefinition({
        before: {
          totalContext: 100_000,
          items: [
            { id: "dup", name: "a", kind: "tool", tokens: 10, loaded: true },
            { id: "dup", name: "b", kind: "tool", tokens: 20, loaded: true },
          ],
        },
        after: { totalContext: 100_000, items: [] },
        options,
      }),
    TypeError,
  );

  assert.throws(
    () =>
      explainWarningRevealNextDefinition({
        before: {
          totalContext: 100_000,
          items: [
            { id: "ok", name: "", kind: "tool", tokens: 10, loaded: true },
          ],
        },
        after: { totalContext: 100_000, items: [] },
        options,
      }),
    TypeError,
  );
});
