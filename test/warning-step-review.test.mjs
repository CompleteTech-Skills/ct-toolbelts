import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { reviewWarningSteps } from "../packages/picker/src/warning-step-review.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});
const initial = { items: [], totalContext: 100_000 };
const options = { estimate: false, personPresent: true };

function review(input) {
  const before = structuredClone(input);
  const result = reviewWarningSteps(input);
  assert.deepEqual(input, before);
  const html = renderNodes([result.section]);
  assert.match(html, /^<section aria-label=/);
  assert.doesNotMatch(html, /<(?:form|button|input|select|a)\b/);
  return { ...result, html };
}

test("one named group can reach all three limits without showing unrelated groups", () => {
  const result = review({
    initial,
    groups: [
      { name: "Hidden", items: [tool(80_000, { definitionInContext: false })] },
      { name: "Maps & <routes>", items: [tool(15_000), tool(15_000)] },
      { name: "Extra", items: [tool(400)] },
    ],
    options: {
      ...options,
      estimate: true,
      usageBasis: "estimated",
      contextBasis: "user-setting",
    },
  });
  assert.deepEqual(result.alreadyReached, []);
  assert.equal(result.crossings.length, 1);
  const [crossing] = result.crossings;
  assert.equal(crossing.step, 2);
  assert.equal(crossing.name, "Maps & <routes>");
  assert.deepEqual(crossing.limits, [25, 50, 75]);
  assert.equal(crossing.warning.score, "76");
  assert.equal(result.final.score, "77.5");
  assert.match(
    result.html,
    /Starting score 0 .*\+ Good.*Group 2.*Maps &amp; &lt;routes&gt;.*25, 50, and 75.*76 .*!! Strong warning.*Final score 77\.5/,
  );
  assert.doesNotMatch(result.html, /Hidden|Extra/);
  assert.equal(result.html.split("Maps &amp;").length, 2);
  assert.match(
    result.html,
    /item sizes are estimated and context size uses your setting/,
  );
  assert.ok(result.html.includes(result.final.message));
  assert.match(result.html, /Confirm with a click/);
});

test("74.95 displays as 75 and waits for an absent person", () => {
  const result = review({
    initial: { ...initial, items: [tool(28_000)] },
    groups: [{ name: "Planning", items: [tool(1_580)] }],
    options: { ...options, personPresent: false },
  });
  assert.deepEqual(result.alreadyReached, [25, 50]);
  assert.equal(result.initial.level, "slow-down");
  assert.deepEqual(
    result.crossings.map(({ limits }) => limits),
    [[75]],
  );
  assert.equal(result.final.score, "75");
  assert.equal(result.final.level, "strong-warning");
  assert.equal(result.final.confirm, "waiting");
  assert.match(
    result.html,
    /Already reached 25 and 50.*Planning.*first reaches 75/,
  );
  assert.match(result.html, /Waiting for a person to confirm/);
  assert.doesNotMatch(result.html, /74\.95|Confirm with a click/);
});

test("successive crossings agree with one combined preview against measured free space", () => {
  const resident = tool(10_000, { loaded: false, resident: true });
  const start = { items: [resident], freeContext: 90_000 };
  const result = review({
    initial: start,
    groups: [
      { name: "Reports", items: [tool(9_600, { resident: true })] },
      { name: "Reports", items: [tool(9_800)] },
      { name: "Notes", items: [tool(200)] },
    ],
    options,
  });
  assert.deepEqual(result.alreadyReached, [25]);
  assert.deepEqual(
    result.crossings.map(({ step, limits, warning }) => [
      step,
      limits,
      warning.score,
    ]),
    [
      [1, [50], "50"],
      [2, [75], "75"],
    ],
  );
  assert.match(
    result.html,
    /! Warning.*Group 1.*Reports.*&gt; Slow down.*Group 2.*Reports.*!! Strong warning/,
  );
  const combined = calculateLoadScore({
    ...start,
    items: [resident, tool(9_600), tool(9_800), tool(200)],
  });
  assert.deepEqual(result.final, describeScore(combined, options));
});

test("an unchanged level never attributes an existing warning to a group", () => {
  for (const groups of [
    [],
    [{ name: "Empty", items: [] }],
    [{ name: "Small", items: [tool(1)] }],
  ]) {
    const result = review({
      initial: { ...initial, items: [tool(30_000)] },
      groups,
      options,
    });
    assert.deepEqual(result.alreadyReached, [25, 50, 75]);
    assert.deepEqual(result.crossings, []);
    assert.match(
      result.html,
      /Already reached 25, 50, and 75.*No new warning level/,
    );
    assert.doesNotMatch(result.html, /Empty|Small|first reaches/);
    if (!groups.length || !groups[0].items.length)
      assert.deepEqual(result.initial, result.final);
  }
});

test("unknown or exhausted capacity cannot establish a crossing or an unchanged level", () => {
  for (const [start, reason] of [
    [{ items: [] }, /context size is not known/],
    [{ items: [], freeContext: 0 }, /No context space remains/],
  ]) {
    const result = review({
      initial: start,
      groups: [{ name: "Extras", items: [tool(100_000)] }],
      options,
    });
    assert.deepEqual(result.alreadyReached, []);
    assert.deepEqual(result.crossings, []);
    assert.equal(result.initial.level, null);
    assert.equal(result.final.level, null);
    assert.match(result.html, /\? Unknown/);
    assert.match(result.html, reason);
    assert.doesNotMatch(
      result.html,
      /Extras|Good|No new warning level|Already reached|first reaches/,
    );
  }
});

test("only the group that rounds up to each displayed limit gets credit", () => {
  for (const limit of [25, 50, 75]) {
    const result = review({
      initial,
      groups: [
        // Each item adds 0.5 and every 400 tokens adds 1. The second step adds 0.51.
        { name: "Below", items: [tool(limit * 400 - 424)] },
        { name: "At limit", items: [tool(4)] },
      ],
      options,
    });
    assert.equal(result.crossings.at(-1).step, 2);
    assert.deepEqual(result.crossings.at(-1).limits, [limit]);
    assert.equal(result.final.score, String(limit));
  }
});

test("group names must be nonempty text", () => {
  for (const name of [null, {}, "  "]) {
    assert.throws(
      () =>
        reviewWarningSteps({
          initial,
          groups: [{ name, items: [tool(10_000)] }],
          options,
        }),
      /group name/i,
    );
  }
});
