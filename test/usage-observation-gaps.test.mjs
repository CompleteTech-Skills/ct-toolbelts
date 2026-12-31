import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";

function withoutDistances(items) {
  const strip = ({
    charactersUntilNextToken: _charactersUntilNextToken,
    trailingCharactersToRemoveForOneToken:
      _trailingCharactersToRemoveForOneToken,
    ...item
  }) => item;
  return Array.isArray(items) ? items.map(strip) : strip(items);
}

function independentTokenCount(text) {
  let codePoints = 0;
  for (const _ of text) {
    codePoints += 1;
  }
  return Math.ceil(codePoints / 4);
}

test("intermittent reports override only their checkpoint while later estimates use full cumulative events", () => {
  // Lengths chosen so each item rounds up separately and differs from combined rounding.
  const skillDescription = "alpha desc 13"; // 13 code points -> 4 tokens
  const skillInstructions = " full steps 18chr."; // 18 code points; combined 31 -> 8 tokens
  const toolDefinition = "tool schema 17chr"; // 17 code points -> 5 tokens
  const skillFullText = skillDescription + skillInstructions;

  assert.equal([...skillDescription].length, 13);
  assert.equal([...skillInstructions].length, 18);
  assert.equal([...skillFullText].length, 31);
  assert.equal([...toolDefinition].length, 17);

  const skillExpectedInitial = independentTokenCount(skillDescription);
  const skillExpectedExpanded = independentTokenCount(skillFullText);
  const toolExpected = independentTokenCount(toolDefinition);

  assert.equal(skillExpectedInitial, 4);
  assert.equal(skillExpectedExpanded, 8);
  assert.equal(toolExpected, 5);
  assert.notEqual(
    skillExpectedExpanded + toolExpected,
    independentTokenCount(skillFullText + toolDefinition),
  );

  const events = [
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      text: skillDescription,
    },
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: skillInstructions,
    },
    {
      kind: "tool",
      serverId: "srv-a",
      name: "lookup",
      event: "loaded",
      text: toolDefinition,
    },
    {
      kind: "tool",
      serverId: "srv-a",
      name: "lookup",
      event: "called",
      text: toolDefinition,
    },
    {
      kind: "skill",
      name: "alpha",
      event: "unloaded",
    },
    {
      kind: "tool",
      serverId: "srv-a",
      name: "lookup",
      event: "unloaded",
    },
  ];

  const firstReportItem = {
    kind: "skill",
    name: "alpha",
    tokens: 99,
    loaded: true,
    resident: true,
    residentTokens: 99,
    inContext: true,
  };
  const firstReport = [firstReportItem];

  const finalReportItem = {
    kind: "tool",
    serverId: "srv-a",
    name: "lookup",
    tokens: 42,
    loaded: false,
    resident: true,
    residentTokens: 42,
    inContext: true,
    definitionInContext: true,
  };
  const finalReport = [finalReportItem];

  const timeline = [];

  // Checkpoint 1: skill loaded, no report -> estimated from prefix [0..1).
  timeline.push(contextUsage({ events: events.slice(0, 1) }));

  // Checkpoint 2: skill expanded, complete report -> reported wins.
  timeline.push(
    contextUsage({ reported: firstReport, events: events.slice(0, 2) }),
  );
  // Mutate the caller's report input afterwards to confirm kept snapshots stay intact.
  firstReportItem.tokens = 777;
  firstReport.push({
    kind: "skill",
    name: "injected-later",
    tokens: 55,
    loaded: true,
    resident: false,
    inContext: true,
  });

  // Checkpoint 3: ordinary tool loaded, no report -> estimated from full prefix [0..3).
  timeline.push(contextUsage({ events: events.slice(0, 3) }));

  // Checkpoint 4: tool called, explicitly empty report -> empty report wins.
  timeline.push(contextUsage({ reported: [], events: events.slice(0, 4) }));

  // Checkpoint 5: skill unloaded (retained), no report -> estimated from full prefix [0..5).
  timeline.push(contextUsage({ events: events.slice(0, 5) }));

  // Checkpoint 6: tool unloaded (retained), complete report -> reported wins.
  timeline.push(
    contextUsage({ reported: finalReport, events: events.slice(0, 6) }),
  );
  finalReportItem.tokens = 888;

  // Checkpoint 7: same full event prefix, no report -> estimated from full prefix [0..6).
  timeline.push(contextUsage({ events: events.slice(0, 6) }));

  // Assert basis labels across all checkpoints.
  assert.deepEqual(
    timeline.map((entry) => entry.basis),
    [
      "estimated",
      "reported",
      "estimated",
      "reported",
      "estimated",
      "reported",
      "estimated",
    ],
  );

  // Checkpoint 1: skill description only.
  assert.deepEqual(withoutDistances(timeline[0].items), [
    {
      kind: "skill",
      name: "alpha",
      tokens: skillExpectedInitial,
      loaded: true,
      resident: false,
      inContext: true,
    },
  ]);

  // Checkpoint 2: complete reported snapshot wins and is unaffected by later mutation.
  assert.deepEqual(withoutDistances(timeline[1].items), [
    {
      kind: "skill",
      name: "alpha",
      tokens: 99,
      loaded: true,
      resident: true,
      residentTokens: 99,
      inContext: true,
    },
  ]);

  // Checkpoint 3: later estimate still includes pre-report skill expansion plus new tool definition.
  assert.deepEqual(withoutDistances(timeline[2].items), [
    {
      kind: "skill",
      name: "alpha",
      tokens: skillExpectedExpanded,
      loaded: true,
      resident: false,
      inContext: true,
    },
    {
      kind: "tool",
      serverId: "srv-a",
      name: "lookup",
      tokens: toolExpected,
      loaded: true,
      resident: false,
      inContext: true,
      definitionInContext: true,
    },
  ]);

  // Checkpoint 4: explicitly empty report overrides non-empty events.
  assert.deepEqual(timeline[3].items, []);

  // Checkpoint 5: retained skill unload flips loaded to false but keeps tokens and inContext.
  assert.deepEqual(withoutDistances(timeline[4].items), [
    {
      kind: "skill",
      name: "alpha",
      tokens: skillExpectedExpanded,
      loaded: false,
      resident: false,
      inContext: true,
    },
    {
      kind: "tool",
      serverId: "srv-a",
      name: "lookup",
      tokens: toolExpected,
      loaded: true,
      resident: false,
      inContext: true,
      definitionInContext: true,
    },
  ]);

  // Checkpoint 6: second reported snapshot wins and is unaffected by later mutation.
  assert.deepEqual(withoutDistances(timeline[5].items), [
    {
      kind: "tool",
      serverId: "srv-a",
      name: "lookup",
      tokens: 42,
      loaded: false,
      resident: true,
      residentTokens: 42,
      inContext: true,
      definitionInContext: true,
    },
  ]);

  // Checkpoint 7: after the report gap, full estimate retains both unloaded items and their sizes.
  assert.deepEqual(withoutDistances(timeline[6].items), [
    {
      kind: "skill",
      name: "alpha",
      tokens: skillExpectedExpanded,
      loaded: false,
      resident: false,
      inContext: true,
    },
    {
      kind: "tool",
      serverId: "srv-a",
      name: "lookup",
      tokens: toolExpected,
      loaded: false,
      resident: false,
      inContext: true,
      definitionInContext: true,
    },
  ]);

  // Compare earlier and later estimated totals: skill grew from expansion and stayed after unload.
  assert.ok(timeline[2].items[0].tokens > timeline[0].items[0].tokens);
  assert.equal(timeline[4].items[0].tokens, timeline[2].items[0].tokens);
  assert.equal(timeline[6].items[0].tokens, timeline[2].items[0].tokens);
  assert.equal(timeline[6].items[1].tokens, timeline[2].items[1].tokens);

  // Sum of per-item estimates preserves separate ceiling rounding.
  const perItemSum = timeline[6].items.reduce(
    (sum, item) => sum + item.tokens,
    0,
  );
  assert.equal(perItemSum, 13);
  assert.equal(independentTokenCount(skillFullText + toolDefinition), 12);
});

test("empty report checkpoint does not discard astral code-point sizing in later estimates", () => {
  const skillText = "ab😀"; // 3 Unicode code points (4 UTF-16 units) -> 1 token
  const toolText = "cd🧪ef"; // 5 Unicode code points (6 UTF-16 units) -> 2 tokens

  const events = [
    { kind: "skill", name: "beta", event: "loaded", text: skillText },
    {
      kind: "tool",
      serverId: "srv-b",
      name: "run",
      event: "loaded",
      text: toolText,
    },
    { kind: "skill", name: "beta", event: "unloaded" },
  ];

  const duringEmptyReport = contextUsage({
    reported: [],
    events: events.slice(0, 2),
  });
  const afterGap = contextUsage({ events });

  assert.equal(duringEmptyReport.basis, "reported");
  assert.deepEqual(duringEmptyReport.items, []);

  assert.equal(afterGap.basis, "estimated");
  assert.deepEqual(
    afterGap.items.map((item) => ({
      kind: item.kind,
      ...(item.kind === "tool" ? { serverId: item.serverId } : {}),
      name: item.name,
      tokens: item.tokens,
      loaded: item.loaded,
      inContext: item.inContext,
    })),
    [
      {
        kind: "skill",
        name: "beta",
        tokens: independentTokenCount(skillText),
        loaded: false,
        inContext: true,
      },
      {
        kind: "tool",
        serverId: "srv-b",
        name: "run",
        tokens: independentTokenCount(toolText),
        loaded: true,
        inContext: true,
      },
    ],
  );
  assert.equal(afterGap.items[0].tokens + afterGap.items[1].tokens, 3);
  assert.equal(independentTokenCount(skillText + toolText), 2);
});
