import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { accountUsageText } from "../packages/core/src/usage-text-accounting.ts";

test("prefix growth, interior contraction, and fragment replay match independent text accounting", () => {
  // Synthetic text only; every token value below is a character-based estimate.
  const events = [
    {
      kind: "skill",
      name: "guide",
      event: "loaded",
      text: "abc",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "abcd",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "abcde",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "abcde\ud83d",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "abcde🙂f",
      textMode: "current",
      resident: true,
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "cde🙂",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "abcde",
      textMode: "additional",
      part: "summary",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "abcde",
      textMode: "additional",
      part: "summary",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "abcde",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "abcd",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "cde🙂",
      textMode: "additional",
    },
  ];
  const before = structuredClone(events);
  const usage = contextUsage({ events, trace: true });
  const replay = accountUsageText(events);

  assert.equal(usage.basis, "estimated");
  assert.equal(replay.basis, "estimated");
  assert.deepEqual(
    usage.eventTrace.map(
      ({ beforeTokens, afterTokens, tokenDelta, contentEffect }) => ({
        beforeTokens,
        afterTokens,
        tokenDelta,
        contentEffect,
      }),
    ),
    [
      {
        beforeTokens: 0,
        afterTokens: 1,
        tokenDelta: 1,
        contentEffect: "replaced",
      },
      {
        beforeTokens: 1,
        afterTokens: 1,
        tokenDelta: 0,
        contentEffect: "replaced",
      },
      {
        beforeTokens: 1,
        afterTokens: 2,
        tokenDelta: 1,
        contentEffect: "replaced",
      },
      {
        beforeTokens: 2,
        afterTokens: 2,
        tokenDelta: 0,
        contentEffect: "replaced",
      },
      {
        beforeTokens: 2,
        afterTokens: 2,
        tokenDelta: 0,
        contentEffect: "replaced",
      },
      {
        beforeTokens: 2,
        afterTokens: 1,
        tokenDelta: -1,
        contentEffect: "replaced",
      },
      {
        beforeTokens: 1,
        afterTokens: 3,
        tokenDelta: 2,
        contentEffect: "added",
      },
      {
        beforeTokens: 3,
        afterTokens: 3,
        tokenDelta: 0,
        contentEffect: "repeated",
      },
      {
        beforeTokens: 3,
        afterTokens: 3,
        tokenDelta: 0,
        contentEffect: "repeated",
      },
      {
        beforeTokens: 3,
        afterTokens: 4,
        tokenDelta: 1,
        contentEffect: "added",
      },
      {
        beforeTokens: 4,
        afterTokens: 4,
        tokenDelta: 0,
        contentEffect: "repeated",
      },
    ],
  );
  assert.deepEqual(
    usage.eventTrace.map((checkpoint) => checkpoint.afterTokens),
    replay.checkpoints.map((checkpoint) => checkpoint.estimatedTokens),
  );
  assert.deepEqual(usage.items, [
    {
      kind: "skill",
      name: "guide",
      tokens: 4,
      loaded: true,
      resident: true,
      residentTokens: 2,
      inContext: true,
    },
  ]);
  assert.deepEqual(events, before);
});
