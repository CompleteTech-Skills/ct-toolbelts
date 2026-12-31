import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

function distances(text) {
  const points = [...text];
  const tokens = estimateItemSize(text);
  const steps = [1, 2, 3, 4];
  return {
    tokens,
    charactersUntilNextToken: steps.find(
      (n) => estimateItemSize(text + "😀".repeat(n)) === tokens + 1,
    ),
    trailingCharactersToRemoveForOneToken:
      steps.find(
        (n) => estimateItemSize(points.slice(0, -n).join("")) === tokens - 1,
      ) ?? null,
  };
}

test("headroom follows the ceiling estimate at each four-code-point boundary", () => {
  for (const [text, expected] of [
    ["", 1],
    ["a", 4],
    ["abc", 2],
    ["abcd", 1],
    ["abcde", 4],
  ]) {
    const usage = contextUsage({
      events: [{ kind: "skill", name: "guide", event: "loaded", text }],
    });
    assert.equal(item(usage, "guide").charactersUntilNextToken, expected, text);
  }
});

test("traced replacements keep both distances through a clear and Unicode regrowth", () => {
  const tool = {
    kind: "tool",
    serverId: "s",
    name: "lookup",
    event: "definition-shown",
    textMode: "current",
  };
  const events = [{ ...tool, text: "previous definition" }];
  for (let length = 0; length <= 9; length++) {
    const text = "😀".repeat(length);
    events.push({ ...tool, text });
    const usage = contextUsage({ events, trace: true });
    const current = length > 0;
    assert.deepEqual(usage.items, [
      {
        kind: "tool",
        serverId: "s",
        name: "lookup",
        loaded: false,
        resident: false,
        inContext: current,
        definitionInContext: current,
        ...distances(text),
      },
    ]);
    assert.equal(usage.eventTrace.at(-1).afterTokens, usage.items[0].tokens);
  }
});

function item(usage, name, serverId) {
  const found = usage.items.find(
    (candidate) =>
      candidate.name === name &&
      (serverId === undefined || candidate.serverId === serverId),
  );
  assert.ok(found, `missing ${name}${serverId ? ` on ${serverId}` : ""}`);
  return found;
}

test("reports per-item next-token distances for expanded and retained text", () => {
  const summary = "short summary";
  const read = "file contents here";
  const replacement = "replacement text with emoji 😀";
  const events = [
    {
      kind: "skill",
      name: "guide",
      event: "loaded",
      text: summary,
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: "file-a",
      text: read,
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: "file-a",
      text: read,
      textMode: "additional",
    },
    {
      kind: "tool",
      serverId: "one",
      name: "lookup",
      event: "definition-shown",
      text: "abc😀",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "two",
      name: "lookup",
      event: "definition-shown",
      text: "another tool definition",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: replacement,
      textMode: "current",
    },
    { kind: "skill", name: "guide", event: "unloaded" },
  ];
  const usage = contextUsage({ events });

  assert.deepEqual(
    (({
      tokens,
      charactersUntilNextToken,
      trailingCharactersToRemoveForOneToken,
    }) => ({
      tokens,
      charactersUntilNextToken,
      trailingCharactersToRemoveForOneToken,
    }))(item(usage, "guide")),
    distances(replacement),
  );
  for (const [serverId, text] of [
    ["one", "abc😀"],
    ["two", "another tool definition"],
  ]) {
    const actual = item(usage, "lookup", serverId);
    assert.equal(actual.tokens, estimateItemSize(text));
    assert.equal(
      actual.charactersUntilNextToken,
      distances(text).charactersUntilNextToken,
    );
    assert.equal(
      actual.trailingCharactersToRemoveForOneToken,
      distances(text).trailingCharactersToRemoveForOneToken,
    );
  }
  assert.equal(item(usage, "guide").loaded, false);
  assert.equal(item(usage, "guide").tokens, estimateItemSize(replacement));
});

test("distinguishes hidden tools, visible empty text, and reported totals", () => {
  const usage = contextUsage({
    events: [
      {
        kind: "tool",
        serverId: "s",
        name: "hidden",
        event: "loaded",
        codeMode: true,
      },
      {
        kind: "tool",
        serverId: "s",
        name: "empty",
        event: "definition-shown",
        text: "",
        textMode: "current",
      },
    ],
  });
  assert.equal(item(usage, "hidden").definitionInContext, false);
  assert.equal(item(usage, "hidden").charactersUntilNextToken, null);
  assert.equal(
    item(usage, "hidden").trailingCharactersToRemoveForOneToken,
    null,
  );
  assert.equal(item(usage, "empty").definitionInContext, false);
  assert.equal(item(usage, "empty").tokens, 0);
  assert.equal(item(usage, "empty").charactersUntilNextToken, 1);
  assert.equal(
    item(usage, "empty").trailingCharactersToRemoveForOneToken,
    null,
  );
  assert.equal(
    calculateLoadScore({ items: usage.items, totalContext: 1000 }).itemCount,
    0,
  );

  const reported = contextUsage({
    reported: [
      {
        kind: "skill",
        name: "from-agent",
        tokens: 2,
        loaded: true,
        resident: true,
      },
    ],
    events: [],
  });
  assert.equal(item(reported, "from-agent").charactersUntilNextToken, null);
  assert.equal(
    item(reported, "from-agent").trailingCharactersToRemoveForOneToken,
    null,
  );
});
