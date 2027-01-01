import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { accountUsageText } from "../packages/core/src/usage-text-accounting.ts";
import { usagePartResetBoundaries } from "../packages/core/src/usage-part-reset-boundaries.ts";

function codePoints(text) {
  return [...text].length;
}

function ceilingTokens(cp) {
  return Math.ceil(cp / 4);
}

function charsUntilNextToken(cp) {
  return 4 * ceilingTokens(cp) - cp + 1;
}

test("reconciles accountUsageText, usagePartResetBoundaries, and contextUsage on an interleaved history", () => {
  // Synthetic history only; all values are estimates (ceil(codePoints / 4)),
  // with no tokenizer accuracy claim and no provider calls.
  const events = [
    // 0: skill alpha description, marked resident
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      text: "descA",
      textMode: "additional",
      part: "SKILL.md",
      resident: true,
    },
    // 1: skill beta description
    {
      kind: "skill",
      name: "beta",
      event: "loaded",
      text: "betaD",
      textMode: "additional",
      part: "SKILL.md",
      resident: true,
    },
    // 2: namesake tool alpha (must stay separate from skill alpha)
    {
      kind: "tool",
      serverId: "srv-a",
      name: "alpha",
      event: "definition-shown",
      text: "toolDef12345",
      textMode: "current",
    },
    // 3: skill alpha expands with instruction part "guide.md"
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "guideOne",
      textMode: "additional",
      part: "guide.md",
    },
    // 4: skill alpha adds second instruction part "ref.md"
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "refOne",
      textMode: "additional",
      part: "ref.md",
    },
    // 5: skill beta expands with its own part
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      text: "bodyB",
      textMode: "additional",
      part: "notes.md",
    },
    // 6: skill alpha replaces full text (19 cp -> 10 cp, 5 tokens -> 3 tokens)
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "resetBase1",
      textMode: "current",
    },
    // 7: namesake tool alpha replaced (must not affect skill alpha reset)
    {
      kind: "tool",
      serverId: "srv-a",
      name: "alpha",
      event: "definition-shown",
      text: "toolNew",
      textMode: "current",
    },
    // 8: skill alpha reuses previously seen part id "guide.md" after reset
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "tail",
      textMode: "additional",
      part: "guide.md",
    },
    // 9: skill alpha replaces text changing chars (14 cp -> 13 cp) WITHOUT changing rounded estimate (4 -> 4)
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "sameBucket123",
      textMode: "current",
    },
    // 10: skill alpha reuses "guide.md" again and explicitly remeasures resident
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "more",
      textMode: "additional",
      part: "guide.md",
      resident: true,
    },
    // 11: skill alpha clears text with empty replacement (17 cp -> 0 cp, 5 -> 0 tokens)
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "",
      textMode: "current",
    },
    // 12: skill alpha reuses "guide.md" after clearing
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "postClear",
      textMode: "additional",
      part: "guide.md",
    },
    // 13: unload skill alpha (context remains)
    {
      kind: "skill",
      name: "alpha",
      event: "unloaded",
    },
  ];

  // Explicit expected delivered text string at every checkpoint.
  const expected = [
    {
      kind: "skill",
      name: "alpha",
      text: "descA",
      delta: 2,
      residentText: "descA",
    },
    {
      kind: "skill",
      name: "beta",
      text: "betaD",
      delta: 2,
      residentText: "betaD",
    },
    {
      kind: "tool",
      serverId: "srv-a",
      name: "alpha",
      text: "toolDef12345",
      delta: 3,
      residentText: undefined,
    },
    {
      kind: "skill",
      name: "alpha",
      text: "descA" + "guideOne",
      delta: 2,
      residentText: "descA",
    },
    {
      kind: "skill",
      name: "alpha",
      text: "descA" + "guideOne" + "refOne",
      delta: 1,
      residentText: "descA",
    },
    {
      kind: "skill",
      name: "beta",
      text: "betaD" + "bodyB",
      delta: 1,
      residentText: "betaD",
    },
    {
      kind: "skill",
      name: "alpha",
      text: "resetBase1",
      delta: -2,
      residentText: "descA",
    },
    {
      kind: "tool",
      serverId: "srv-a",
      name: "alpha",
      text: "toolNew",
      delta: -1,
      residentText: undefined,
    },
    {
      kind: "skill",
      name: "alpha",
      text: "resetBase1" + "tail",
      delta: 1,
      residentText: "descA",
    },
    {
      kind: "skill",
      name: "alpha",
      text: "sameBucket123",
      delta: 0,
      residentText: "descA",
    },
    {
      kind: "skill",
      name: "alpha",
      text: "sameBucket123" + "more",
      delta: 1,
      residentText: "sameBucket123" + "more",
    },
    {
      kind: "skill",
      name: "alpha",
      text: "",
      delta: -5,
      residentText: "sameBucket123" + "more",
    },
    {
      kind: "skill",
      name: "alpha",
      text: "postClear",
      delta: 3,
      residentText: "sameBucket123" + "more",
    },
    {
      kind: "skill",
      name: "alpha",
      text: "postClear",
      delta: 0,
      residentText: "sameBucket123" + "more",
    },
  ];

  const snapshot = structuredClone(events);

  const textResult = accountUsageText(events);
  const resetResult = usagePartResetBoundaries(events);
  const usageResult = contextUsage({ events, trace: true });

  // No mutation of input events.
  assert.deepEqual(events, snapshot);

  // All results are labelled as estimates.
  assert.equal(textResult.basis, "estimated");
  assert.equal(usageResult.basis, "estimated");
  assert.equal(textResult.checkpoints.length, expected.length);
  assert.equal(usageResult.eventTrace.length, expected.length);

  // Check every checkpoint across accountUsageText and contextUsage trace.
  for (let i = 0; i < expected.length; i += 1) {
    const exp = expected[i];
    const cp = codePoints(exp.text);
    const tokens = ceilingTokens(cp);
    const resCp =
      exp.residentText === undefined ? undefined : codePoints(exp.residentText);
    const resTokens = resCp === undefined ? undefined : ceilingTokens(resCp);

    const textCp = textResult.checkpoints[i];
    assert.equal(textCp.position, i);
    assert.equal(textCp.kind, exp.kind);
    assert.equal(textCp.name, exp.name);
    if (exp.kind === "tool") {
      assert.equal(textCp.serverId, exp.serverId);
    }
    assert.equal(
      textCp.estimatedCodePoints,
      cp,
      `checkpoint ${i} (${exp.kind}:${exp.name}) code points`,
    );
    assert.equal(
      textCp.estimatedTokens,
      tokens,
      `checkpoint ${i} (${exp.kind}:${exp.name}) token ceiling`,
    );
    assert.equal(
      textCp.estimatedCharactersUntilNextToken,
      charsUntilNextToken(cp),
      `checkpoint ${i} characters until next token`,
    );
    assert.equal(
      textCp.residentEstimatedCodePoints,
      resCp,
      `checkpoint ${i} frozen resident code points`,
    );
    assert.equal(
      textCp.residentEstimatedTokens,
      resTokens,
      `checkpoint ${i} frozen resident tokens`,
    );

    const trace = usageResult.eventTrace[i];
    assert.equal(trace.position, i);
    assert.equal(trace.kind, exp.kind);
    assert.equal(trace.name, exp.name);
    assert.equal(trace.afterTokens, tokens, `trace ${i} afterTokens`);
    assert.equal(trace.tokenDelta, exp.delta, `trace ${i} signed delta`);
    assert.equal(
      trace.afterTokens - trace.beforeTokens,
      trace.tokenDelta,
      `trace ${i} delta consistency`,
    );
  }

  // Verify resident code points stay frozen while alpha's reset baseline changes,
  // then update only at the explicit remeasurement (index 10).
  assert.equal(textResult.checkpoints[6].residentEstimatedCodePoints, 5);
  assert.equal(textResult.checkpoints[9].residentEstimatedCodePoints, 5);
  assert.equal(textResult.checkpoints[10].residentEstimatedCodePoints, 17);
  assert.equal(textResult.checkpoints[11].residentEstimatedCodePoints, 17);
  assert.equal(textResult.checkpoints[12].residentEstimatedCodePoints, 17);

  // Verify usagePartResetBoundaries excludes the namesake tool and matches prefixes.
  assert.deepEqual(
    resetResult.map((r) => r.name),
    ["alpha", "beta"],
  );

  const alphaReset = resetResult.find((r) => r.name === "alpha");
  const betaReset = resetResult.find((r) => r.name === "beta");
  assert.ok(alphaReset);
  assert.ok(betaReset);

  // Final alpha reset is the clearing replacement at index 11.
  assert.equal(alphaReset.beforeReplacementTokens, 5);
  assert.deepEqual(alphaReset.lastReset, {
    eventIndex: 11,
    empty: true,
    deltaTokens: -5,
    totalTokens: 0,
  });
  assert.deepEqual(alphaReset.subsequentParts, { "guide.md": 3 });
  assert.equal(alphaReset.subsequentUnattributedTokens, 0);
  assert.equal(alphaReset.totalTokens, 3);

  // Check intermediate reset boundaries by running all three on matching prefixes.
  // Prefix ending at index 6: first non-empty replacement (19 cp -> 10 cp).
  const prefix6 = events.slice(0, 7);
  const alphaAt6 = usagePartResetBoundaries(prefix6).find(
    (r) => r.name === "alpha",
  );
  assert.equal(alphaAt6.beforeReplacementTokens, 5);
  assert.deepEqual(alphaAt6.lastReset, {
    eventIndex: 6,
    empty: false,
    deltaTokens: -2,
    totalTokens: 3,
  });
  assert.equal(
    accountUsageText(prefix6).checkpoints[6].residentEstimatedCodePoints,
    5,
  );
  assert.equal(
    contextUsage({ events: prefix6 }).items.find(
      (item) => item.kind === "skill" && item.name === "alpha",
    ).residentTokens,
    2,
  );

  // Prefix ending at index 9: replacement changing characters (14 -> 13) with 0 token delta.
  const prefix9 = events.slice(0, 10);
  const alphaAt9 = usagePartResetBoundaries(prefix9).find(
    (r) => r.name === "alpha",
  );
  assert.equal(alphaAt9.beforeReplacementTokens, 4);
  assert.deepEqual(alphaAt9.lastReset, {
    eventIndex: 9,
    empty: false,
    deltaTokens: 0,
    totalTokens: 4,
  });
  assert.equal(
    accountUsageText(prefix9).checkpoints[9].estimatedCodePoints,
    13,
  );
  assert.equal(
    accountUsageText(prefix9).checkpoints[8].estimatedCodePoints,
    14,
  );
  assert.equal(
    accountUsageText(prefix9).checkpoints[9].residentEstimatedCodePoints,
    5,
  );

  // Prefix ending at index 10: reused part id "guide.md" after zero-delta reset + remeasurement.
  const prefix10 = events.slice(0, 11);
  const alphaAt10 = usagePartResetBoundaries(prefix10).find(
    (r) => r.name === "alpha",
  );
  assert.deepEqual(alphaAt10.subsequentParts, { "guide.md": 1 });
  assert.equal(alphaAt10.totalTokens, 5);
  assert.equal(
    contextUsage({ events: prefix10 }).items.find(
      (item) => item.kind === "skill" && item.name === "alpha",
    ).residentTokens,
    5,
  );

  // Every step in usagePartResetBoundaries matches accountUsageText and contextUsage.
  for (const summary of resetResult) {
    for (const step of summary.steps) {
      const textCp = textResult.checkpoints[step.eventIndex];
      const trace = usageResult.eventTrace[step.eventIndex];
      assert.equal(step.totalTokens, textCp.estimatedTokens);
      assert.equal(step.totalTokens, trace.afterTokens);
      assert.equal(step.deltaTokens, trace.tokenDelta);
    }
  }

  // Tool totals are kept separate in contextUsage final items.
  const skillAlpha = usageResult.items.find(
    (item) => item.kind === "skill" && item.name === "alpha",
  );
  const skillBeta = usageResult.items.find(
    (item) => item.kind === "skill" && item.name === "beta",
  );
  const toolAlpha = usageResult.items.find(
    (item) =>
      item.kind === "tool" &&
      item.serverId === "srv-a" &&
      item.name === "alpha",
  );
  assert.equal(skillAlpha.tokens, 3);
  assert.equal(skillAlpha.loaded, false);
  assert.equal(skillAlpha.inContext, true);
  assert.equal(skillAlpha.residentTokens, 5);

  assert.equal(skillBeta.tokens, 3);
  assert.equal(skillBeta.loaded, true);
  assert.equal(skillBeta.residentTokens, 2);

  assert.equal(toolAlpha.tokens, 2);
  assert.equal(toolAlpha.definitionInContext, true);
});

test("keeps namesake tool totals on multiple servers separate from skill reset accounting", () => {
  const events = [
    {
      kind: "skill",
      name: "lookup",
      event: "loaded",
      text: "abc",
      textMode: "additional",
      part: "SKILL.md",
      resident: true,
    },
    {
      kind: "tool",
      serverId: "server-1",
      name: "lookup",
      event: "definition-shown",
      text: "12345678",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "server-2",
      name: "lookup",
      event: "definition-shown",
      text: "1234",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "lookup",
      event: "instructions-read",
      text: "d",
      textMode: "additional",
      part: "SKILL.md",
    },
    {
      kind: "tool",
      serverId: "server-1",
      name: "lookup",
      event: "definition-shown",
      text: "",
      textMode: "current",
    },
  ];

  const textResult = accountUsageText(events);
  const resetResult = usagePartResetBoundaries(events);
  const usageResult = contextUsage({ events });

  assert.equal(textResult.basis, "estimated");
  assert.equal(usageResult.basis, "estimated");

  // Only the skill appears in reset boundaries.
  assert.equal(resetResult.length, 1);
  assert.equal(resetResult[0].name, "lookup");
  assert.equal(resetResult[0].lastReset, undefined);
  assert.equal(resetResult[0].totalTokens, 1);

  // Explicit expected code points: skill stays "abcd" (4 cp -> 1 token),
  // tool server-1 clears to "" (0 cp -> 0 tokens), tool server-2 stays "1234" (4 cp -> 1 token).
  assert.deepEqual(
    textResult.checkpoints.map((c) => c.estimatedCodePoints),
    [3, 8, 4, 4, 0],
  );
  assert.equal(textResult.checkpoints[3].residentEstimatedCodePoints, 3);
  assert.equal(
    usageResult.items.find((i) => i.kind === "skill" && i.name === "lookup")
      .tokens,
    1,
  );
  assert.equal(
    usageResult.items.find(
      (i) => i.kind === "tool" && i.serverId === "server-1",
    ).tokens,
    0,
  );
  assert.equal(
    usageResult.items.find(
      (i) => i.kind === "tool" && i.serverId === "server-2",
    ).tokens,
    1,
  );
});

test("rejects invalid events in contextUsage and usagePartResetBoundaries without mutation", () => {
  const badEvents = [
    { kind: "tool", serverId: "", name: "alpha", event: "called" },
  ];
  const before = structuredClone(badEvents);
  assert.throws(() => contextUsage({ events: badEvents }), TypeError);
  assert.throws(() => usagePartResetBoundaries(badEvents), TypeError);
  assert.deepEqual(badEvents, before);
});
