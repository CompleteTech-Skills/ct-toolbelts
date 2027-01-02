import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { accountUsageText } from "../packages/core/src/usage-text-accounting.ts";

function itemKey(entry) {
  return entry.kind === "tool"
    ? `tool:${entry.serverId}:${entry.name}`
    : `skill:${entry.name}`;
}

function assertIdentity(actual, expected, label) {
  assert.equal(actual.kind, expected.kind, `${label}: kind`);
  assert.equal(actual.name, expected.name, `${label}: name`);
  if (expected.kind === "tool") {
    assert.equal(actual.serverId, expected.serverId, `${label}: serverId`);
  } else {
    assert.equal("serverId" in actual, false, `${label}: unexpected serverId`);
  }
}

test("same-name tools across servers and a skill keep isolated estimated part ledgers", () => {
  // All fixture values below are character-based estimates (ceil(codePoints / 4)),
  // not real token counts.
  const events = [
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "definition-shown",
      part: "spec",
      text: "abcd",
    },
    {
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "definition-shown",
      part: "spec",
      text: "abcd",
    },
    {
      kind: "skill",
      name: "lookup",
      event: "instructions-read",
      part: "spec",
      text: "abcd",
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "called",
      part: "spec",
      text: "abcd",
    },
    // Measurement between deliveries on tool:beta:lookup.
    {
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "called",
      resident: true,
    },
    // Delivery after measurement grows estimated totals without changing resident snapshot.
    {
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "loaded",
      part: "notes",
      text: "e",
    },
    {
      kind: "skill",
      name: "lookup",
      event: "instructions-read",
      part: "notes",
      text: "😀f",
      resident: true,
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "definition-shown",
      part: "notes",
      text: "gh",
    },
    {
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "called",
      part: "notes",
      text: "e",
    },
    // Replace only tool:alpha:lookup's definition.
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "definition-shown",
      text: "12345",
      textMode: "current",
    },
    // Re-delivering the dropped part fragment on alpha adds it back.
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "definition-shown",
      part: "spec",
      text: "abcd",
    },
    // Unload alpha's namesake (tool:beta:lookup) without removing observed context.
    {
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "unloaded",
    },
    // Skill's identical part fragment is still retained and deduplicates.
    {
      kind: "skill",
      name: "lookup",
      event: "instructions-read",
      part: "spec",
      text: "abcd",
    },
    // Clearing resident snapshot on beta leaves skill's resident snapshot intact.
    {
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "called",
      resident: false,
    },
    {
      kind: "skill",
      name: "lookup",
      event: "loaded",
      part: "notes",
      text: "xyz",
    },
  ];

  // Hand-calculated per-event estimated ledger (not real token counts).
  const ledger = [
    {
      position: 0,
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "definition-shown",
      estimatedCodePoints: 4,
      estimatedTokens: 1,
      estimatedCharactersUntilNextToken: 1,
      beforeTokens: 0,
      afterTokens: 1,
      tokenDelta: 1,
      contentEffect: "added",
      resident: false,
      residentEstimatedCodePoints: undefined,
      residentEstimatedTokens: undefined,
      loaded: false,
      inContext: true,
      definitionInContext: true,
    },
    {
      position: 1,
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "definition-shown",
      estimatedCodePoints: 4,
      estimatedTokens: 1,
      estimatedCharactersUntilNextToken: 1,
      beforeTokens: 0,
      afterTokens: 1,
      tokenDelta: 1,
      contentEffect: "added",
      resident: false,
      residentEstimatedCodePoints: undefined,
      residentEstimatedTokens: undefined,
      loaded: false,
      inContext: true,
      definitionInContext: true,
    },
    {
      position: 2,
      kind: "skill",
      name: "lookup",
      event: "instructions-read",
      estimatedCodePoints: 4,
      estimatedTokens: 1,
      estimatedCharactersUntilNextToken: 1,
      beforeTokens: 0,
      afterTokens: 1,
      tokenDelta: 1,
      contentEffect: "added",
      resident: false,
      residentEstimatedCodePoints: undefined,
      residentEstimatedTokens: undefined,
      loaded: false,
      inContext: true,
    },
    {
      position: 3,
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "called",
      estimatedCodePoints: 4,
      estimatedTokens: 1,
      estimatedCharactersUntilNextToken: 1,
      beforeTokens: 1,
      afterTokens: 1,
      tokenDelta: 0,
      contentEffect: "repeated",
      resident: false,
      residentEstimatedCodePoints: undefined,
      residentEstimatedTokens: undefined,
      loaded: false,
      inContext: true,
      definitionInContext: true,
    },
    {
      position: 4,
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "called",
      estimatedCodePoints: 4,
      estimatedTokens: 1,
      estimatedCharactersUntilNextToken: 1,
      beforeTokens: 1,
      afterTokens: 1,
      tokenDelta: 0,
      contentEffect: "none",
      resident: true,
      residentEstimatedCodePoints: 4,
      residentEstimatedTokens: 1,
      loaded: false,
      inContext: true,
      definitionInContext: true,
    },
    {
      position: 5,
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "loaded",
      estimatedCodePoints: 5,
      estimatedTokens: 2,
      estimatedCharactersUntilNextToken: 4,
      beforeTokens: 1,
      afterTokens: 2,
      tokenDelta: 1,
      contentEffect: "added",
      resident: true,
      residentEstimatedCodePoints: 4,
      residentEstimatedTokens: 1,
      loaded: true,
      inContext: true,
      definitionInContext: true,
    },
    {
      position: 6,
      kind: "skill",
      name: "lookup",
      event: "instructions-read",
      estimatedCodePoints: 6,
      estimatedTokens: 2,
      estimatedCharactersUntilNextToken: 3,
      beforeTokens: 1,
      afterTokens: 2,
      tokenDelta: 1,
      contentEffect: "added",
      resident: true,
      residentEstimatedCodePoints: 6,
      residentEstimatedTokens: 2,
      loaded: false,
      inContext: true,
    },
    {
      position: 7,
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "definition-shown",
      estimatedCodePoints: 6,
      estimatedTokens: 2,
      estimatedCharactersUntilNextToken: 3,
      beforeTokens: 1,
      afterTokens: 2,
      tokenDelta: 1,
      contentEffect: "added",
      resident: false,
      residentEstimatedCodePoints: undefined,
      residentEstimatedTokens: undefined,
      loaded: false,
      inContext: true,
      definitionInContext: true,
    },
    {
      position: 8,
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "called",
      estimatedCodePoints: 5,
      estimatedTokens: 2,
      estimatedCharactersUntilNextToken: 4,
      beforeTokens: 2,
      afterTokens: 2,
      tokenDelta: 0,
      contentEffect: "repeated",
      resident: true,
      residentEstimatedCodePoints: 4,
      residentEstimatedTokens: 1,
      loaded: true,
      inContext: true,
      definitionInContext: true,
    },
    {
      position: 9,
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "definition-shown",
      estimatedCodePoints: 5,
      estimatedTokens: 2,
      estimatedCharactersUntilNextToken: 4,
      beforeTokens: 2,
      afterTokens: 2,
      tokenDelta: 0,
      contentEffect: "replaced",
      resident: false,
      residentEstimatedCodePoints: undefined,
      residentEstimatedTokens: undefined,
      loaded: false,
      inContext: true,
      definitionInContext: true,
    },
    {
      position: 10,
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "definition-shown",
      estimatedCodePoints: 9,
      estimatedTokens: 3,
      estimatedCharactersUntilNextToken: 4,
      beforeTokens: 2,
      afterTokens: 3,
      tokenDelta: 1,
      contentEffect: "added",
      resident: false,
      residentEstimatedCodePoints: undefined,
      residentEstimatedTokens: undefined,
      loaded: false,
      inContext: true,
      definitionInContext: true,
    },
    {
      position: 11,
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "unloaded",
      estimatedCodePoints: 5,
      estimatedTokens: 2,
      estimatedCharactersUntilNextToken: 4,
      beforeTokens: 2,
      afterTokens: 2,
      tokenDelta: 0,
      contentEffect: "none",
      resident: true,
      residentEstimatedCodePoints: 4,
      residentEstimatedTokens: 1,
      loaded: false,
      inContext: true,
      definitionInContext: true,
    },
    {
      position: 12,
      kind: "skill",
      name: "lookup",
      event: "instructions-read",
      estimatedCodePoints: 6,
      estimatedTokens: 2,
      estimatedCharactersUntilNextToken: 3,
      beforeTokens: 2,
      afterTokens: 2,
      tokenDelta: 0,
      contentEffect: "repeated",
      resident: true,
      residentEstimatedCodePoints: 6,
      residentEstimatedTokens: 2,
      loaded: false,
      inContext: true,
    },
    {
      position: 13,
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "called",
      estimatedCodePoints: 5,
      estimatedTokens: 2,
      estimatedCharactersUntilNextToken: 4,
      beforeTokens: 2,
      afterTokens: 2,
      tokenDelta: 0,
      contentEffect: "none",
      resident: false,
      residentEstimatedCodePoints: undefined,
      residentEstimatedTokens: undefined,
      loaded: false,
      inContext: true,
      definitionInContext: true,
    },
    {
      position: 14,
      kind: "skill",
      name: "lookup",
      event: "loaded",
      estimatedCodePoints: 9,
      estimatedTokens: 3,
      estimatedCharactersUntilNextToken: 4,
      beforeTokens: 2,
      afterTokens: 3,
      tokenDelta: 1,
      contentEffect: "added",
      resident: true,
      residentEstimatedCodePoints: 6,
      residentEstimatedTokens: 2,
      loaded: true,
      inContext: true,
    },
  ];

  const accounting = accountUsageText(events);
  assert.equal(accounting.basis, "estimated");
  assert.equal(accounting.checkpoints.length, ledger.length);

  const fullUsage = contextUsage({ events, trace: true });
  assert.equal(fullUsage.basis, "estimated");
  assert.equal(fullUsage.eventTrace.length, ledger.length);

  for (const expected of ledger) {
    const label = `event ${expected.position} (${itemKey(expected)} ${expected.event})`;
    const checkpoint = accounting.checkpoints[expected.position];
    const trace = fullUsage.eventTrace[expected.position];

    assertIdentity(checkpoint, expected, `${label} checkpoint`);
    assert.equal(checkpoint.position, expected.position, label);
    assert.equal(checkpoint.event, expected.event, label);
    assert.equal(
      checkpoint.estimatedCodePoints,
      expected.estimatedCodePoints,
      `${label}: estimatedCodePoints`,
    );
    assert.equal(
      checkpoint.estimatedTokens,
      expected.estimatedTokens,
      `${label}: estimatedTokens`,
    );
    assert.equal(
      checkpoint.estimatedCharactersUntilNextToken,
      expected.estimatedCharactersUntilNextToken,
      `${label}: estimatedCharactersUntilNextToken`,
    );
    assert.equal(
      checkpoint.residentEstimatedCodePoints,
      expected.residentEstimatedCodePoints,
      `${label}: residentEstimatedCodePoints`,
    );
    assert.equal(
      checkpoint.residentEstimatedTokens,
      expected.residentEstimatedTokens,
      `${label}: residentEstimatedTokens`,
    );

    assertIdentity(trace, expected, `${label} trace`);
    assert.equal(trace.position, expected.position, label);
    assert.equal(trace.event, expected.event, label);
    assert.equal(
      trace.beforeTokens,
      expected.beforeTokens,
      `${label}: beforeTokens`,
    );
    assert.equal(
      trace.afterTokens,
      expected.afterTokens,
      `${label}: afterTokens`,
    );
    assert.equal(trace.tokenDelta, expected.tokenDelta, `${label}: tokenDelta`);
    assert.equal(
      trace.contentEffect,
      expected.contentEffect,
      `${label}: contentEffect`,
    );
    assert.equal(
      trace.afterTokens,
      checkpoint.estimatedTokens,
      `${label}: checkpoint/trace estimated token agreement`,
    );

    // Check prefix snapshot item state separately after each event.
    const prefixUsage = contextUsage({
      events: events.slice(0, expected.position + 1),
      trace: true,
    });
    assert.equal(prefixUsage.basis, "estimated");
    assert.equal(prefixUsage.eventTrace.length, expected.position + 1);
    const activeItem = prefixUsage.items.find(
      (item) => itemKey(item) === itemKey(expected),
    );
    assert.ok(activeItem, `${label}: item present`);
    assert.equal(
      activeItem.tokens,
      expected.estimatedTokens,
      `${label}: item estimated tokens`,
    );
    assert.equal(activeItem.loaded, expected.loaded, `${label}: loaded`);
    assert.equal(activeItem.resident, expected.resident, `${label}: resident`);
    assert.equal(
      activeItem.inContext,
      expected.inContext,
      `${label}: inContext`,
    );
    if (expected.kind === "tool") {
      assert.equal(
        activeItem.definitionInContext,
        expected.definitionInContext,
        `${label}: definitionInContext`,
      );
    }
    if (expected.residentEstimatedTokens === undefined) {
      assert.equal(
        "residentTokens" in activeItem,
        false,
        `${label}: residentTokens omitted when unmeasured or cleared`,
      );
    } else {
      assert.equal(
        activeItem.residentTokens,
        expected.residentEstimatedTokens,
        `${label}: residentTokens`,
      );
    }
  }

  // Final resident estimates are checked separately from cumulative estimates.
  const finalByKey = new Map(
    fullUsage.items.map((item) => [itemKey(item), item]),
  );
  assert.deepEqual(
    {
      alpha: finalByKey.get("tool:alpha:lookup").tokens,
      beta: finalByKey.get("tool:beta:lookup").tokens,
      skill: finalByKey.get("skill:lookup").tokens,
    },
    { alpha: 3, beta: 2, skill: 3 },
  );
  assert.equal("residentTokens" in finalByKey.get("tool:alpha:lookup"), false);
  assert.equal("residentTokens" in finalByKey.get("tool:beta:lookup"), false);
  assert.equal(finalByKey.get("skill:lookup").residentTokens, 2);
});

test("rebalancing lengths changes which same-name item rounds up without changing total characters", () => {
  // All fixture values are character-based estimates (ceil(codePoints / 4)),
  // not real token counts. Every distribution totals exactly 12 code points.
  const distributions = [
    {
      label: "balanced (4, 4, 4)",
      alpha: "abcd",
      beta: "efgh",
      skill: "ijkl",
      expectedCodePoints: { alpha: 4, beta: 4, skill: 4 },
      expectedEstimatedTokens: { alpha: 1, beta: 1, skill: 1 },
      expectedTotalEstimatedTokens: 3,
    },
    {
      label: "alpha rounds up (5, 3, 4)",
      alpha: "abcde",
      beta: "fgh",
      skill: "ijkl",
      expectedCodePoints: { alpha: 5, beta: 3, skill: 4 },
      expectedEstimatedTokens: { alpha: 2, beta: 1, skill: 1 },
      expectedTotalEstimatedTokens: 4,
    },
    {
      label: "beta rounds up (3, 5, 4)",
      alpha: "abc",
      beta: "defgh",
      skill: "ijkl",
      expectedCodePoints: { alpha: 3, beta: 5, skill: 4 },
      expectedEstimatedTokens: { alpha: 1, beta: 2, skill: 1 },
      expectedTotalEstimatedTokens: 4,
    },
    {
      label: "skill rounds up (4, 3, 5)",
      alpha: "abcd",
      beta: "efg",
      skill: "hijkl",
      expectedCodePoints: { alpha: 4, beta: 3, skill: 5 },
      expectedEstimatedTokens: { alpha: 1, beta: 1, skill: 2 },
      expectedTotalEstimatedTokens: 4,
    },
    {
      label: "all three round up (1, 1, 10)",
      alpha: "a",
      beta: "b",
      skill: "cdefghijkl",
      expectedCodePoints: { alpha: 1, beta: 1, skill: 10 },
      expectedEstimatedTokens: { alpha: 1, beta: 1, skill: 3 },
      expectedTotalEstimatedTokens: 5,
    },
  ];

  for (const fixture of distributions) {
    const events = [
      {
        kind: "tool",
        serverId: "alpha",
        name: "lookup",
        event: "definition-shown",
        part: "spec",
        text: fixture.alpha,
        resident: true,
      },
      {
        kind: "tool",
        serverId: "beta",
        name: "lookup",
        event: "definition-shown",
        part: "spec",
        text: fixture.beta,
        resident: true,
      },
      {
        kind: "skill",
        name: "lookup",
        event: "instructions-read",
        part: "spec",
        text: fixture.skill,
        resident: true,
      },
    ];

    const accounting = accountUsageText(events);
    const usage = contextUsage({ events, trace: true });
    assert.equal(accounting.basis, "estimated", fixture.label);
    assert.equal(usage.basis, "estimated", fixture.label);

    const totalCodePoints = accounting.checkpoints.reduce(
      (sum, checkpoint) => sum + checkpoint.estimatedCodePoints,
      0,
    );
    assert.equal(totalCodePoints, 12, `${fixture.label}: total code points`);

    const expectedOrder = [
      [
        "alpha",
        fixture.expectedCodePoints.alpha,
        fixture.expectedEstimatedTokens.alpha,
      ],
      [
        "beta",
        fixture.expectedCodePoints.beta,
        fixture.expectedEstimatedTokens.beta,
      ],
      [
        "skill",
        fixture.expectedCodePoints.skill,
        fixture.expectedEstimatedTokens.skill,
      ],
    ];

    for (const [
      index,
      [slot, codePoints, estimatedTokens],
    ] of expectedOrder.entries()) {
      const checkpoint = accounting.checkpoints[index];
      const trace = usage.eventTrace[index];
      const item = usage.items[index];

      assert.equal(
        checkpoint.estimatedCodePoints,
        codePoints,
        `${fixture.label} ${slot}: estimatedCodePoints`,
      );
      assert.equal(
        checkpoint.estimatedTokens,
        estimatedTokens,
        `${fixture.label} ${slot}: checkpoint estimatedTokens`,
      );
      assert.equal(
        checkpoint.residentEstimatedCodePoints,
        codePoints,
        `${fixture.label} ${slot}: residentEstimatedCodePoints`,
      );
      assert.equal(
        checkpoint.residentEstimatedTokens,
        estimatedTokens,
        `${fixture.label} ${slot}: residentEstimatedTokens`,
      );
      assert.equal(
        trace.afterTokens,
        estimatedTokens,
        `${fixture.label} ${slot}: trace afterTokens`,
      );
      assert.equal(
        trace.tokenDelta,
        estimatedTokens,
        `${fixture.label} ${slot}: trace tokenDelta`,
      );
      assert.equal(
        item.tokens,
        estimatedTokens,
        `${fixture.label} ${slot}: item estimated tokens`,
      );
      assert.equal(
        item.residentTokens,
        estimatedTokens,
        `${fixture.label} ${slot}: item residentTokens`,
      );
    }

    const totalEstimatedTokens = usage.items.reduce(
      (sum, item) => sum + item.tokens,
      0,
    );
    assert.equal(
      totalEstimatedTokens,
      fixture.expectedTotalEstimatedTokens,
      `${fixture.label}: total estimated tokens`,
    );
  }
});
