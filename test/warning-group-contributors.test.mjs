import assert from "node:assert/strict";
import test from "node:test";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import { mayLoad } from "../packages/picker/src/score-warning.ts";
import { explainWarningGroupContributors } from "../packages/picker/src/warning-group-contributors.ts";

const initial = { items: [], totalContext: 100_000 };
const options = { estimate: false, personPresent: true };
const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});
const group = (name, ...items) => ({ name, items });
const slowMessage =
  "Hey bro, slow down. This may not perform as well as you think.";

function preview(groups, start = initial, settings = options) {
  const input = { initial: start, groups, options: settings };
  const before = structuredClone(input);
  const result = explainWarningGroupContributors(input);
  assert.deepEqual(input, before);
  const { main, announcement } = renderUpdate(result.view);
  assert.doesNotMatch(main, /<(?:button|input|form|a|select)\b/);
  assert.equal(
    announcement,
    result.view.body.map((node) => node.children.join("")).join(" "),
  );
  return { ...result, main, announcement };
}

test("a single jump names the group once and counts only its visible additions", () => {
  const result = preview(
    [
      group("Earlier", tool(1_000)),
      group(
        "Maps & <routes>",
        tool(80_000, { definitionInContext: false }),
        tool(12_000),
        { kind: "skill", tokens: 16_400, loaded: true },
      ),
      group("Later", tool(400)),
    ],
    initial,
    { ...options, estimate: true, usageBasis: "estimated" },
  );
  assert.deepEqual(result.alreadyReached, []);
  assert.equal(result.crossings.length, 1);
  const [crossing] = result.crossings;
  assert.equal(crossing.step, 2);
  assert.deepEqual(crossing.limits, [25, 50, 75]);
  assert.equal(crossing.prior.warning.score, "3");
  assert.equal(crossing.current.warning.score, "75");
  assert.equal(crossing.addedItems, 2);
  assert.equal(crossing.addedTokens, 28_400);
  assert.equal(result.final.warning.score, "76.5");
  assert.match(result.announcement, /Final score 76\.5 \(Strong warning\)/);
  assert.match(
    result.main,
    /Group 2 \(Maps &amp; &lt;routes&gt;\) first reaches 25, 50, and 75/,
  );
  assert.match(
    result.announcement,
    /Maps & <routes>.*adds 2 items and 28400 tokens/,
  );
  assert.match(
    result.announcement,
    /from 3 \(Good\) to 75 \(Strong warning\).*from 1 to 3/,
  );
  assert.doesNotMatch(result.announcement, /Earlier|Later|80000/);
  for (const text of [
    "Maps & <routes>",
    slowMessage,
    "item sizes are estimated",
    "Confirm with a click before loading.",
  ]) {
    assert.equal(result.announcement.split(text).length, 2);
  }
  assert.equal(mayLoad(result.final.warning, false), false);
  assert.equal(mayLoad(result.final.warning, true), true);
});

test("rounds half up at each displayed limit and preserves the level's message", () => {
  for (const [limit, lower, level, message] of [
    [25, "good", "warning", "Results may suffer with this much loaded."],
    [50, "warning", "slow-down", slowMessage],
    [75, "slow-down", "strong-warning", slowMessage],
  ]) {
    // One item contributes 0.5 and every four tokens contribute 0.01.
    const tokens = limit * 400 - 220;
    const below = preview([group("Below", tool(tokens - 4))]);
    assert.equal(below.final.warning.score, String(limit - 0.1));
    assert.equal(below.final.warning.level, lower);
    assert.ok(!below.crossings.some(({ limits }) => limits.includes(limit)));
    for (const amount of [tokens, tokens + 4]) {
      const result = preview([group("At limit", tool(amount))]);
      const [crossing] = result.crossings;
      assert.equal(crossing.limits.at(-1), limit);
      assert.equal(crossing.current.warning.score, String(limit));
      assert.equal(crossing.current.warning.level, level);
      assert.equal(crossing.current.warning.message, message);
      assert.ok(result.announcement.includes(message));
      assert.equal(
        result.final.warning.confirm,
        limit === 75 ? "click" : "none",
      );
      assert.equal(mayLoad(result.final.warning, false), limit < 75);
    }
  }
});

test("retained context already warns and only later levels belong to new groups", () => {
  const result = preview(
    [
      group("Unseen", tool(90_000, { definitionInContext: false })),
      group("Reports", tool(9_600, { resident: true })),
      group("Reports", tool(9_800)),
    ],
    {
      items: [tool(10_000, { resident: true, loaded: false, inContext: true })],
      freeContext: 90_000,
    },
    { ...options, personPresent: false },
  );
  assert.deepEqual(result.alreadyReached, [25]);
  assert.deepEqual(
    result.crossings.map(({ step, limits, prior, current, addedTokens }) => [
      step,
      limits,
      prior.warning.score,
      current.warning.score,
      prior.itemCount,
      current.itemCount,
      addedTokens,
    ]),
    [
      [2, [50], "25.5", "50", 1, 2, 9_600],
      [3, [75], "50", "75", 2, 3, 9_800],
    ],
  );
  assert.match(result.announcement, /already.*25.*before the preview/i);
  assert.match(
    result.announcement,
    /Group 2 \(Reports\) first reaches 50.*Group 3 \(Reports\) first reaches 75/,
  );
  assert.doesNotMatch(result.announcement, /Unseen|Confirm with a click/);
  assert.match(
    result.announcement,
    /Waiting for a person to confirm before loading, or request fewer items\./,
  );
  assert.equal(result.final.warning.confirm, "waiting");
  assert.equal(mayLoad(result.final.warning, true), false);
});

test("no group gets credit for a pre-existing strong warning or a good score", () => {
  for (const groups of [[], [group("Small", tool(1))]]) {
    const strong = preview(groups, { ...initial, items: [tool(30_000)] });
    assert.deepEqual(strong.alreadyReached, [25, 50, 75]);
    assert.deepEqual(strong.crossings, []);
    assert.match(
      strong.announcement,
      /already.*25, 50, and 75.*before the preview/i,
    );
    assert.match(strong.announcement, /Confirm with a click/);
    assert.doesNotMatch(strong.announcement, /Small|adds/);
    const good = preview(groups);
    assert.deepEqual(good.alreadyReached, []);
    assert.deepEqual(good.crossings, []);
    assert.match(good.announcement, /Good/);
    assert.doesNotMatch(good.announcement, /Small|already|adds|confirm/i);
  }
});

test("unknown and exhausted capacity cannot establish a warning or a good score", () => {
  for (const [start, reason] of [
    [{ items: [] }, /context size is not known/],
    [{ ...initial, freeContext: 0 }, /No context space remains/],
  ]) {
    const result = preview([group("Large", tool(100_000))], start);
    assert.deepEqual(result.alreadyReached, []);
    assert.deepEqual(result.crossings, []);
    assert.equal(result.final.warning.level, null);
    assert.match(result.announcement, reason);
    assert.doesNotMatch(
      result.announcement,
      /Large|Good|already|no new warning|confirm/i,
    );
  }
});

test("a preview rejects missing names and invalid sizes without changing the request", () => {
  for (const invalid of [group(" ", tool(2)), group("Invalid", tool(-1))]) {
    const input = {
      initial,
      groups: [group("First", tool(30_000)), invalid],
      options,
    };
    const before = structuredClone(input);
    assert.throws(
      () => explainWarningGroupContributors(input),
      /group name|item tokens/i,
    );
    assert.deepEqual(input, before);
  }
});

test("a small fractional addition stays precise beside an existing token total", () => {
  const result = preview([group("Next", tool(0.1))], {
    ...initial,
    items: [tool(9_600)],
  });
  assert.equal(result.crossings[0].addedTokens, 0.1);
  assert.match(result.announcement, /adds 1 item and 0\.1 tokens\./);
});

test("an item alone can reach a limit without adding tokens or repeating the final score", () => {
  const result = preview(
    [group("One more", tool(0), tool(800, { loaded: false, resident: true }))],
    { ...initial, residentCount: 49, residentTokens: 1_000, multiplier: 0 },
  );
  assert.match(result.announcement, /adds 1 item and 0 tokens/);
  assert.match(
    result.announcement,
    /from 24\.5 \(Good\) to 25 \(Warning\).*from 49 to 50/,
  );
  assert.equal(result.announcement.split("25 (Warning)").length, 2);
});
