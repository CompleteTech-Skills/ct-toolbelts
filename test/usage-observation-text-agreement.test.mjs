import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { compareItemEstimates } from "../packages/core/src/item-estimate-comparison.ts";

function codePointCount(text) {
  let count = 0;
  for (const _ of text) {
    count += 1;
  }
  return count;
}

function expectedTokenEstimate(text) {
  return Math.ceil(codePointCount(text) / 4);
}

function itemKey(item) {
  return item.kind === "tool"
    ? `tool:${item.serverId}:${item.name}`
    : `skill:${item.name}`;
}

function compareExpectedTexts(expectedByKey, source = "synthetic-unmeasured") {
  const observations = [...expectedByKey.entries()].map(([id, context]) => ({
    id,
    context,
    source,
  }));
  return compareItemEstimates(observations);
}

test("agrees with explicit expected text across interleaved histories with summary replacement, repeated reads, changed parts, and partial lookups", () => {
  const name = "lookup";
  const skillKey = `skill:${name}`;
  const serverAKey = `tool:server-a:${name}`;
  const serverBKey = `tool:server-b:${name}`;

  const skillDesc = "Skill header."; // 13 chars -> 4 tokens
  const partA1 = "File A v1."; // 10 chars
  const partA2 = "File A v2!"; // 10 chars (changed part)
  const sharedChunk = "SHARED."; // 7 chars
  const summarySkill = "SUM:File A v1."; // retains partA1, drops skillDesc and partA2

  const toolADefPart1 = "param:query;"; // 12 chars
  const toolADefPart2 = "param:limit;"; // 12 chars
  const toolAFullUnseen =
    "param:query;param:limit;param:verbose_unseen_docs_never_shown";

  const toolBDefInitial = "Tool B full schema."; // 19 chars
  const toolBSummary = "B:sum."; // 6 chars (drops initial)

  const checkpoints = [
    {
      label: "initial interleaved loads (server-a is codeMode with no text)",
      events: [
        { kind: "skill", name, event: "loaded", text: skillDesc },
        {
          kind: "tool",
          serverId: "server-a",
          name,
          event: "loaded",
          codeMode: true,
        },
        {
          kind: "tool",
          serverId: "server-b",
          name,
          event: "loaded",
          text: toolBDefInitial,
        },
      ],
      expected: new Map([
        [skillKey, skillDesc],
        [serverAKey, ""],
        [serverBKey, toolBDefInitial],
      ]),
      states: {
        [skillKey]: { loaded: true, inContext: true },
        [serverAKey]: {
          loaded: true,
          inContext: true,
          definitionInContext: false,
        },
        [serverBKey]: {
          loaded: true,
          inContext: true,
          definitionInContext: true,
        },
      },
    },
    {
      label:
        "repeated file read on same part is deduplicated; partial code-mode lookup charges only shown slice",
      events: [
        {
          kind: "skill",
          name,
          event: "instructions-read",
          part: "a.md",
          text: partA1,
        },
        {
          kind: "skill",
          name,
          event: "instructions-read",
          part: "a.md",
          text: partA1,
        },
        {
          kind: "tool",
          serverId: "server-a",
          name,
          event: "definition-shown",
          text: toolADefPart1,
        },
        {
          kind: "tool",
          serverId: "server-a",
          name,
          event: "definition-shown",
          text: toolADefPart1,
        },
      ],
      expected: new Map([
        [skillKey, skillDesc + partA1],
        [serverAKey, toolADefPart1],
        [serverBKey, toolBDefInitial],
      ]),
      states: {
        [skillKey]: { loaded: true, inContext: true },
        [serverAKey]: {
          loaded: true,
          inContext: true,
          definitionInContext: true,
        },
        [serverBKey]: {
          loaded: true,
          inContext: true,
          definitionInContext: true,
        },
      },
    },
    {
      label:
        "changed part appends new text; equal text under a distinct part charges again; second partial lookup grows tool-a",
      events: [
        {
          kind: "skill",
          name,
          event: "instructions-read",
          part: "a.md",
          text: partA2,
        },
        {
          kind: "skill",
          name,
          event: "instructions-read",
          part: "shared-1.md",
          text: sharedChunk,
        },
        {
          kind: "skill",
          name,
          event: "instructions-read",
          part: "shared-2.md",
          text: sharedChunk,
        },
        {
          kind: "tool",
          serverId: "server-a",
          name,
          event: "definition-shown",
          text: toolADefPart2,
        },
      ],
      expected: new Map([
        [skillKey, skillDesc + partA1 + partA2 + sharedChunk + sharedChunk],
        [serverAKey, toolADefPart1 + toolADefPart2],
        [serverBKey, toolBDefInitial],
      ]),
      states: {
        [skillKey]: { loaded: true, inContext: true },
        [serverAKey]: {
          loaded: true,
          inContext: true,
          definitionInContext: true,
        },
        [serverBKey]: {
          loaded: true,
          inContext: true,
          definitionInContext: true,
        },
      },
    },
    {
      label:
        "summary replacement keeps contained fragments deduplicated and drops uncontained ones",
      events: [
        {
          kind: "skill",
          name,
          event: "instructions-read",
          text: summarySkill,
          textMode: "current",
        },
        {
          kind: "tool",
          serverId: "server-b",
          name,
          event: "definition-shown",
          text: toolBSummary,
          textMode: "current",
        },
      ],
      expected: new Map([
        [skillKey, summarySkill],
        [serverAKey, toolADefPart1 + toolADefPart2],
        [serverBKey, toolBSummary],
      ]),
      states: {
        [skillKey]: { loaded: true, inContext: true },
        [serverAKey]: {
          loaded: true,
          inContext: true,
          definitionInContext: true,
        },
        [serverBKey]: {
          loaded: true,
          inContext: true,
          definitionInContext: true,
        },
      },
    },
    {
      label:
        "re-reading retained fragment does not double-count; re-reading dropped fragment charges again",
      events: [
        {
          kind: "skill",
          name,
          event: "instructions-read",
          part: "a.md",
          text: partA1,
        },
        {
          kind: "skill",
          name,
          event: "instructions-read",
          part: "a.md",
          text: partA2,
        },
        {
          kind: "tool",
          serverId: "server-b",
          name,
          event: "definition-shown",
          text: toolBDefInitial,
        },
      ],
      expected: new Map([
        [skillKey, summarySkill + partA2],
        [serverAKey, toolADefPart1 + toolADefPart2],
        [serverBKey, toolBSummary + toolBDefInitial],
      ]),
      states: {
        [skillKey]: { loaded: true, inContext: true },
        [serverAKey]: {
          loaded: true,
          inContext: true,
          definitionInContext: true,
        },
        [serverBKey]: {
          loaded: true,
          inContext: true,
          definitionInContext: true,
        },
      },
    },
  ];

  const history = [];
  for (const checkpoint of checkpoints) {
    history.push(...checkpoint.events);

    const usage = contextUsage({ events: history });
    assert.equal(usage.basis, "estimated", checkpoint.label);
    assert.equal(usage.items.length, 3, checkpoint.label);

    const comparison = compareExpectedTexts(checkpoint.expected);
    assert.equal(comparison.sampleCount, 0, checkpoint.label);
    assert.equal(comparison.unknownCount, 3, checkpoint.label);
    assert.equal(comparison.totalAbsoluteError, 0, checkpoint.label);
    assert.equal(comparison.meanAbsoluteError, null, checkpoint.label);

    const comparedById = new Map(
      comparison.items.map((item) => [item.id, item]),
    );

    for (const usageItem of usage.items) {
      const id = itemKey(usageItem);
      const expectedText = checkpoint.expected.get(id);
      const compared = comparedById.get(id);
      const expectedState = checkpoint.states[id];

      assert.ok(expectedText !== undefined, `missing expected text for ${id}`);
      assert.ok(compared !== undefined, `missing comparison entry for ${id}`);

      const expectedTokens = expectedTokenEstimate(expectedText);
      assert.equal(
        usageItem.tokens,
        expectedTokens,
        `${checkpoint.label}: ${id} contextUsage tokens`,
      );
      assert.equal(
        compared.estimatedTokens,
        expectedTokens,
        `${checkpoint.label}: ${id} compareItemEstimates tokens`,
      );
      assert.equal(compared.status, "unknown", `${checkpoint.label}: ${id}`);
      assert.equal(compared.measuredTokens, null);
      assert.equal(compared.signedError, null);
      assert.equal(compared.absoluteError, null);

      assert.equal(usageItem.loaded, expectedState.loaded);
      assert.equal(usageItem.inContext, expectedState.inContext);
      if (usageItem.kind === "tool") {
        assert.equal(
          usageItem.definitionInContext,
          expectedState.definitionInContext,
        );
      }
    }
  }

  // Code-mode tool must remain strictly smaller than the full unseen definition.
  assert.ok(
    expectedTokenEstimate(toolADefPart1 + toolADefPart2) <
      expectedTokenEstimate(toolAFullUnseen),
  );
});

test("matches per-item Unicode code-point rounding including split surrogate pairs", () => {
  const name = "unicode-item";
  const highSurrogate = "\uD83D";
  const lowSurrogate = "\uDE00";

  const skillText = "ab😀"; // 3 code points (4 UTF-16 units) -> 1 token
  const serverAText = "cd🧪ef"; // 5 code points (6 UTF-16 units) -> 2 tokens
  const serverBText = "gh𝄞"; // 3 code points (4 UTF-16 units) -> 1 token

  const events = [
    { kind: "skill", name, event: "loaded", text: "ab" + highSurrogate },
    { kind: "skill", name, event: "instructions-read", text: lowSurrogate },
    {
      kind: "tool",
      serverId: "server-a",
      name,
      event: "loaded",
      text: serverAText,
    },
    {
      kind: "tool",
      serverId: "server-b",
      name,
      event: "loaded",
      text: serverBText,
    },
  ];

  const expectedByKey = new Map([
    [`skill:${name}`, skillText],
    [`tool:server-a:${name}`, serverAText],
    [`tool:server-b:${name}`, serverBText],
  ]);

  const usage = contextUsage({ events });
  const comparison = compareExpectedTexts(expectedByKey);

  assert.equal(usage.basis, "estimated");
  assert.equal(comparison.sampleCount, 0);
  assert.equal(comparison.unknownCount, 3);
  assert.equal(comparison.meanAbsoluteError, null);

  let perItemTotal = 0;
  let totalCodePoints = 0;
  for (const item of usage.items) {
    const id = itemKey(item);
    const expectedText = expectedByKey.get(id);
    const compared = comparison.items.find((entry) => entry.id === id);

    assert.equal(item.tokens, compared.estimatedTokens);
    assert.equal(item.tokens, expectedTokenEstimate(expectedText));
    assert.equal(compared.signedError, null);
    assert.equal(compared.absoluteError, null);

    perItemTotal += item.tokens;
    totalCodePoints += codePointCount(expectedText);
  }

  // Per-item ceiling rounding (1 + 2 + 1 = 4) differs from combined rounding (ceil(11 / 4) = 3).
  assert.equal(perItemTotal, 4);
  assert.equal(totalCodePoints, 11);
  assert.notEqual(perItemTotal, Math.ceil(totalCodePoints / 4));
});

test("keeps expected estimates after unload and falls back cleanly after a supplied report disappears", () => {
  const name = "shared";
  const skillText = "Skill body stays 21ch"; // 21 chars -> 6 tokens
  const toolAText = "Tool A retained text."; // 21 chars -> 6 tokens
  const toolBText = "Tool B cleared text.."; // 21 chars -> 6 tokens

  const events = [
    { kind: "skill", name, event: "loaded", text: skillText },
    {
      kind: "tool",
      serverId: "server-a",
      name,
      event: "loaded",
      text: toolAText,
    },
    {
      kind: "tool",
      serverId: "server-b",
      name,
      event: "loaded",
      text: toolBText,
    },
    { kind: "skill", name, event: "unloaded" },
    { kind: "tool", serverId: "server-a", name, event: "unloaded" },
    {
      kind: "tool",
      serverId: "server-b",
      name,
      event: "unloaded",
      text: "",
      textMode: "current",
    },
  ];

  // Supplied report overrides estimate while present.
  const duringReport = contextUsage({
    reported: [
      {
        kind: "skill",
        name,
        tokens: 99,
        loaded: true,
        resident: true,
        inContext: true,
      },
    ],
    events: events.slice(0, 3),
  });
  assert.equal(duringReport.basis, "reported");
  assert.equal(duringReport.items.length, 1);
  assert.equal(duringReport.items[0].tokens, 99);

  // Explicitly empty report is a genuine reported zero, not a fallback.
  const duringEmptyReport = contextUsage({
    reported: [],
    events: events.slice(0, 3),
  });
  assert.equal(duringEmptyReport.basis, "reported");
  assert.deepEqual(duringEmptyReport.items, []);

  // Once the supplied report disappears, contextUsage falls back to estimating full history.
  const afterFallback = contextUsage({ events });
  assert.equal(afterFallback.basis, "estimated");

  const expectedByKey = new Map([
    [`skill:${name}`, skillText],
    [`tool:server-a:${name}`, toolAText],
    [`tool:server-b:${name}`, ""],
  ]);
  const comparison = compareExpectedTexts(expectedByKey);

  assert.equal(comparison.sampleCount, 0);
  assert.equal(comparison.unknownCount, 3);
  assert.equal(comparison.meanAbsoluteError, null);

  for (const item of afterFallback.items) {
    const id = itemKey(item);
    const compared = comparison.items.find((entry) => entry.id === id);
    assert.equal(item.loaded, false);
    assert.equal(item.tokens, compared.estimatedTokens);
    assert.equal(item.tokens, expectedTokenEstimate(expectedByKey.get(id)));
    assert.equal(compared.status, "unknown");
    assert.equal(compared.measuredTokens, null);
    assert.equal(compared.signedError, null);
    assert.equal(compared.absoluteError, null);

    if (id === `tool:server-b:${name}`) {
      assert.equal(item.inContext, false);
      assert.equal(item.definitionInContext, false);
      assert.equal(item.tokens, 0);
    } else {
      assert.equal(item.inContext, true);
    }
  }
});

test("distinguishes genuine reported zero from missing information without calibration claims", () => {
  const sampleText = "alpha beta"; // 10 chars -> 3 tokens

  // In contextUsage, an explicit zero report is distinct from missing report data.
  const reportedZero = contextUsage({
    reported: [
      {
        kind: "skill",
        name: "empty-item",
        tokens: 0,
        loaded: true,
        resident: false,
        inContext: false,
      },
    ],
    events: [
      { kind: "skill", name: "empty-item", event: "loaded", text: sampleText },
    ],
  });
  assert.equal(reportedZero.basis, "reported");
  assert.equal(reportedZero.items[0].tokens, 0);

  const missingReport = contextUsage({
    events: [
      { kind: "skill", name: "empty-item", event: "loaded", text: sampleText },
    ],
  });
  assert.equal(missingReport.basis, "estimated");
  assert.equal(
    missingReport.items[0].tokens,
    expectedTokenEstimate(sampleText),
  );

  // In compareItemEstimates, absent/null measurements leave error fields unknown.
  const unmeasured = compareItemEstimates([
    { id: "omitted", context: sampleText, source: "synthetic-no-measurement" },
    {
      id: "null-reading",
      context: sampleText,
      measuredTokens: null,
      source: "synthetic-no-measurement",
    },
  ]);
  assert.equal(unmeasured.sampleCount, 0);
  assert.equal(unmeasured.unknownCount, 2);
  assert.equal(unmeasured.totalAbsoluteError, 0);
  assert.equal(unmeasured.meanAbsoluteError, null);
  for (const item of unmeasured.items) {
    assert.equal(item.status, "unknown");
    assert.equal(item.measuredTokens, null);
    assert.equal(item.signedError, null);
    assert.equal(item.absoluteError, null);
  }

  // A genuine measured zero is counted as measured and distinguished from missing readings.
  const mixed = compareItemEstimates([
    {
      id: "zero-measured",
      context: sampleText,
      measuredTokens: 0,
      source: "synthetic-reported-zero",
    },
    { id: "omitted", context: sampleText, source: "synthetic-no-measurement" },
    {
      id: "null-reading",
      context: sampleText,
      measuredTokens: null,
      source: "synthetic-no-measurement",
    },
  ]);
  assert.equal(mixed.sampleCount, 1);
  assert.equal(mixed.unknownCount, 2);
  assert.equal(mixed.totalAbsoluteError, 3);
  assert.equal(mixed.meanAbsoluteError, 3);

  assert.deepEqual(mixed.items[0], {
    id: "zero-measured",
    source: "synthetic-reported-zero",
    status: "measured",
    estimatedTokens: 3,
    measuredTokens: 0,
    signedError: 3,
    absoluteError: 3,
  });
  assert.equal(mixed.items[1].status, "unknown");
  assert.equal(mixed.items[1].signedError, null);
  assert.equal(mixed.items[1].absoluteError, null);
  assert.equal(mixed.items[2].status, "unknown");
  assert.equal(mixed.items[2].signedError, null);
  assert.equal(mixed.items[2].absoluteError, null);
});
