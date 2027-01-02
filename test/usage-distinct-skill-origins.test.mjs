import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";

const DISPLAY_NAME = "deploy-check";
const SKILL_A_ID = "github.com/org-alpha/skills:skills/deploy-check";
const SKILL_B_ID = "github.com/org-beta/skills:tools/deploy-check";

const totalWindow = (tokens) => ({
  report: { totalWindow: tokens, freeSpace: null },
  userSetting: null,
});

const startMeasure = (window = 100_000) => ({
  phase: "start",
  report: { totalWindow: window, freeSpace: null },
  userSetting: null,
});

const midSession = (freeSpace, window = 100_000) => ({
  phase: "mid-session",
  report: { totalWindow: window, freeSpace },
  userSetting: null,
});

test("keeps same-named skills with distinct skillIds separate with per-item rounding", () => {
  const summaryA = "a".repeat(5); // ceil(5 / 4) = 2
  const summaryB = "b".repeat(9); // ceil(9 / 4) = 3

  const usage = contextUsage({
    trace: true,
    events: [
      {
        kind: "skill",
        skillId: SKILL_A_ID,
        name: DISPLAY_NAME,
        event: "loaded",
        text: summaryA,
      },
      {
        kind: "skill",
        skillId: SKILL_B_ID,
        name: DISPLAY_NAME,
        event: "loaded",
        text: summaryB,
      },
    ],
  });

  assert.equal(usage.basis, "estimated");
  assert.equal(usage.items.length, 2);
  // Per-item rounding: ceil(5/4) + ceil(9/4) = 2 + 3 = 5 (not ceil(14/4) = 4).
  assert.equal(usage.items[0].skillId, SKILL_A_ID);
  assert.equal(usage.items[0].name, DISPLAY_NAME);
  assert.equal(usage.items[0].tokens, 2);
  assert.equal(usage.items[1].skillId, SKILL_B_ID);
  assert.equal(usage.items[1].name, DISPLAY_NAME);
  assert.equal(usage.items[1].tokens, 3);
  assert.equal(
    usage.items[0].tokens + usage.items[1].tokens,
    5,
    "must round each skill separately rather than pooling characters",
  );

  assert.equal(usage.eventTrace?.length, 2);
  assert.equal(usage.eventTrace[0].skillId, SKILL_A_ID);
  assert.equal(usage.eventTrace[0].name, DISPLAY_NAME);
  assert.equal(usage.eventTrace[0].afterTokens, 2);
  assert.equal(usage.eventTrace[1].skillId, SKILL_B_ID);
  assert.equal(usage.eventTrace[1].name, DISPLAY_NAME);
  assert.equal(usage.eventTrace[1].afterTokens, 3);
});

test("supports independent instruction expansion, resident measurements, unload and clear", () => {
  const summaryA = "a".repeat(5); // 2 tokens
  const summaryB = "b".repeat(9); // 3 tokens
  const instructionsA = "x".repeat(40); // +10 -> 45 chars => ceil(45/4) = 12 tokens

  const loadedEvents = [
    {
      kind: "skill",
      skillId: SKILL_A_ID,
      name: DISPLAY_NAME,
      event: "loaded",
      text: summaryA,
      resident: true,
    },
    {
      kind: "skill",
      skillId: SKILL_B_ID,
      name: DISPLAY_NAME,
      event: "loaded",
      text: summaryB,
      resident: true,
    },
  ];

  const start = startUsageContext(totalWindow(100_000));
  const loaded = applyUsageContext(
    start,
    { events: loadedEvents },
    startMeasure(100_000),
  );

  const idA = usageItemId({
    kind: "skill",
    skillId: SKILL_A_ID,
    name: DISPLAY_NAME,
  });
  const idB = usageItemId({
    kind: "skill",
    skillId: SKILL_B_ID,
    name: DISPLAY_NAME,
  });
  assert.notEqual(idA, idB);
  assert.equal(loaded.items.length, 2);
  assert.equal(new Set(loaded.items.map((item) => item.id)).size, 2);
  assert.equal(loaded.items[0].skillId, SKILL_A_ID);
  assert.equal(loaded.items[0].name, DISPLAY_NAME);
  assert.equal(loaded.items[0].residentTokens, 2);
  assert.equal(loaded.items[1].skillId, SKILL_B_ID);
  assert.equal(loaded.items[1].name, DISPLAY_NAME);
  assert.equal(loaded.items[1].residentTokens, 3);

  const loadedScore = calculateLoadScore(loaded.scoreInput);
  assert.equal(loadedScore.itemCount, 2);
  assert.equal(loadedScore.tokensUsed, 5);
  assert.equal(loaded.usageEstimate, true);
  assert.equal(loaded.estimate, true);

  // Expand only skill A's instructions.
  const expandedEvents = [
    ...loadedEvents,
    {
      kind: "skill",
      skillId: SKILL_A_ID,
      name: DISPLAY_NAME,
      event: "instructions-read",
      text: instructionsA,
    },
  ];
  const expanded = applyUsageContext(
    loaded,
    { events: expandedEvents },
    midSession(99_995, 100_000),
  );

  const expandedA = expanded.items.find((item) => item.id === idA);
  const expandedB = expanded.items.find((item) => item.id === idB);
  assert.equal(expandedA.tokens, 12);
  assert.equal(expandedA.residentTokens, 2);
  assert.equal(expandedB.tokens, 3);
  assert.equal(expandedB.residentTokens, 3);

  const expandedScore = calculateLoadScore(expanded.scoreInput);
  assert.equal(expandedScore.itemCount, 2);
  assert.equal(expandedScore.tokensUsed, 15);
  assert.equal(expandedScore.contextCapacity, 100_000);

  // Unload skill A and clear its text; skill B must remain untouched.
  const clearedEvents = [
    ...expandedEvents,
    {
      kind: "skill",
      skillId: SKILL_A_ID,
      name: DISPLAY_NAME,
      event: "unloaded",
      text: "",
      textMode: "current",
    },
  ];
  const cleared = applyUsageContext(
    expanded,
    { events: clearedEvents },
    midSession(99_985, 100_000),
  );

  const clearedA = cleared.items.find((item) => item.id === idA);
  const clearedB = cleared.items.find((item) => item.id === idB);
  assert.equal(clearedA.loaded, false);
  assert.equal(clearedA.inContext, false);
  assert.equal(clearedA.tokens, 0);
  assert.equal(clearedA.residentTokens, 2);
  assert.equal(clearedB.loaded, true);
  assert.equal(clearedB.inContext, true);
  assert.equal(clearedB.tokens, 3);
  assert.equal(clearedB.residentTokens, 3);

  // Context retains only skill B; scoreInput retains skill A's resident snapshot.
  assert.deepEqual(
    cleared.context.items.map((item) => item.id),
    [idB],
  );
  const report = getScoreInput(cleared);
  assert.equal(report.usageBasis, "estimated");
  assert.equal(report.estimate, true);
  assert.equal(report.input.freeContext, 99_985);
  const clearedScore = calculateLoadScore(report.input);
  assert.equal(clearedScore.itemCount, 1);
  assert.equal(clearedScore.tokensUsed, 3);
  assert.equal(clearedScore.contextCapacity, 100_000);
});

test("preserves legacy name-only and tool server identities without collisions", () => {
  const legacyId = usageItemId({ kind: "skill", name: DISPLAY_NAME });
  const sameAsNameId = usageItemId({
    kind: "skill",
    skillId: DISPLAY_NAME,
    name: DISPLAY_NAME,
  });
  const protoId = usageItemId({
    kind: "skill",
    skillId: "__proto__",
    name: "id",
  });
  const toolId = usageItemId({
    kind: "tool",
    serverId: "id",
    name: DISPLAY_NAME,
  });

  assert.equal(legacyId, JSON.stringify(["skill", DISPLAY_NAME]));
  assert.equal(toolId, JSON.stringify(["tool", "id", DISPLAY_NAME]));
  assert.equal(
    new Set([legacyId, sameAsNameId, protoId, toolId]).size,
    4,
    "identified skills must never collide with legacy name-only skills or tools",
  );

  const usage = contextUsage({
    events: [
      { kind: "skill", name: DISPLAY_NAME, event: "loaded", text: "aaaa" },
      {
        kind: "skill",
        skillId: DISPLAY_NAME,
        name: DISPLAY_NAME,
        event: "loaded",
        text: "bbbbbbbb",
      },
      {
        kind: "tool",
        serverId: "id",
        name: DISPLAY_NAME,
        event: "loaded",
        text: "cccccccccccc",
      },
    ],
  });

  assert.equal(usage.items.length, 3);
  assert.equal("skillId" in usage.items[0], false);
  assert.equal(usage.items[0].tokens, 1);
  assert.equal(usage.items[1].skillId, DISPLAY_NAME);
  assert.equal(usage.items[1].tokens, 2);
  assert.equal(usage.items[2].serverId, "id");
  assert.equal(usage.items[2].tokens, 3);

  const bridged = applyUsageContext(
    startUsageContext(totalWindow(100_000)),
    usage,
    startMeasure(100_000),
  );
  assert.equal(bridged.items.length, 3);
  assert.equal("skillId" in bridged.items[0], false);
  assert.equal(bridged.items[1].skillId, DISPLAY_NAME);
  assert.equal(calculateLoadScore(bridged.scoreInput).tokensUsed, 6);
});

test("keeps display name separate from stable skillId across events", () => {
  const usage = contextUsage({
    events: [
      {
        kind: "skill",
        skillId: SKILL_A_ID,
        name: "old-display-name",
        event: "loaded",
        text: "aaaa",
      },
      {
        kind: "skill",
        skillId: SKILL_A_ID,
        name: "new-display-name",
        event: "instructions-read",
        text: "bbbb",
      },
    ],
  });

  assert.equal(usage.items.length, 1);
  assert.equal(usage.items[0].skillId, SKILL_A_ID);
  assert.equal(usage.items[0].name, "old-display-name");
  assert.equal(usage.items[0].tokens, 2);
});

test("supports distinct skillIds on the reported usage path", () => {
  const reported = [
    {
      kind: "skill",
      skillId: SKILL_A_ID,
      name: DISPLAY_NAME,
      tokens: 120,
      loaded: true,
      resident: true,
      residentTokens: 20,
    },
    {
      kind: "skill",
      skillId: SKILL_B_ID,
      name: DISPLAY_NAME,
      tokens: 45,
      loaded: true,
      resident: true,
      residentTokens: 15,
    },
  ];

  const usage = contextUsage({ reported, events: [] });
  assert.equal(usage.basis, "reported");
  assert.equal(usage.items.length, 2);
  assert.equal(usage.items[0].skillId, SKILL_A_ID);
  assert.equal(usage.items[1].skillId, SKILL_B_ID);

  const start = startUsageContext(totalWindow(100_000));
  const next = applyUsageContext(start, usage, startMeasure(100_000));
  assert.equal(next.usageBasis, "reported");
  assert.equal(next.usageEstimate, false);
  assert.equal(next.estimate, false);
  assert.equal(next.items.length, 2);
  assert.equal(new Set(next.items.map((item) => item.id)).size, 2);
  assert.equal(calculateLoadScore(next.scoreInput).tokensUsed, 165);

  // Duplicate skillId must be rejected even when display names differ.
  assert.throws(
    () =>
      applyUsageContext(
        start,
        {
          reported: [
            {
              kind: "skill",
              skillId: SKILL_A_ID,
              name: "one",
              tokens: 10,
              loaded: true,
              resident: false,
            },
            {
              kind: "skill",
              skillId: SKILL_A_ID,
              name: "two",
              tokens: 10,
              loaded: true,
              resident: false,
            },
          ],
          events: [],
        },
        startMeasure(100_000),
      ),
    /Duplicate usage item id/,
  );
});

test("rejects empty, non-string, or tool-attached skillId values", () => {
  assert.throws(
    () =>
      contextUsage({
        events: [
          {
            kind: "skill",
            skillId: "",
            name: DISPLAY_NAME,
            event: "loaded",
          },
        ],
      }),
    TypeError,
  );
  assert.throws(
    () =>
      contextUsage({
        events: [
          {
            kind: "tool",
            serverId: "server-a",
            skillId: SKILL_A_ID,
            name: DISPLAY_NAME,
            event: "loaded",
          },
        ],
      }),
    TypeError,
  );
  assert.throws(
    () =>
      usageItemId({
        kind: "skill",
        skillId: "",
        name: DISPLAY_NAME,
      }),
    TypeError,
  );
  assert.throws(
    () =>
      usageItemId({
        kind: "tool",
        serverId: "server-a",
        skillId: SKILL_A_ID,
        name: DISPLAY_NAME,
      }),
    TypeError,
  );
  assert.throws(
    () =>
      applyUsageContext(
        startUsageContext(totalWindow(100_000)),
        {
          basis: "reported",
          items: [
            {
              kind: "skill",
              skillId: 123,
              name: DISPLAY_NAME,
              tokens: 1,
              loaded: true,
              resident: false,
            },
          ],
        },
        startMeasure(100_000),
      ),
    TypeError,
  );
});
