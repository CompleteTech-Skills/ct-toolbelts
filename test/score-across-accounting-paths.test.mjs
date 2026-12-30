import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";
import { openSession } from "../packages/server/src/session-state.ts";
import { toSessionScoreInput } from "../packages/server/src/session-score-input.ts";
import { itemKey } from "../packages/server/src/unload-plan.ts";

const TOTAL_WINDOW = 10_000;
const INITIAL_FREE_SPACE = 3_700;
const POST_EXPAND_FREE_SPACE = 3_400;
const FRACTIONAL_MULTIPLIER = 2.5;

const GUIDE_BASE_TEXT = "g".repeat(400); // 100 tokens
const GUIDE_EXTRA_TEXT = "e".repeat(1_200); // +300 tokens -> 400 total
const SEARCH_TEXT = "s".repeat(800); // 200 tokens

const GUIDE_BASE_TOKENS = 100;
const GUIDE_EXPANDED_TOKENS = 400;
const SEARCH_TOKENS = 200;

const skillRecord = (name, shown) => ({ kind: "skill", name, shown });
const toolRecord = (server, name, shown) => ({
  kind: "tool",
  server,
  name,
  shown,
});

const startMeasure = (totalWindow) => ({
  phase: "start",
  report: { totalWindow, freeSpace: null },
  userSetting: null,
});

const midMeasure = (freeSpace, totalWindow = TOTAL_WINDOW) => ({
  phase: "mid-session",
  report: { totalWindow, freeSpace },
  userSetting: null,
});

const unknownMeasure = (phase = "start") => ({
  phase,
  report: { totalWindow: null, freeSpace: null },
  userSetting: null,
});

function assertScore(actual, expected, label) {
  assert.equal(actual.itemCount, expected.itemCount, `${label}: itemCount`);
  assert.equal(actual.tokensUsed, expected.tokensUsed, `${label}: tokensUsed`);
  assert.equal(
    actual.contextCapacity,
    expected.contextCapacity,
    `${label}: contextCapacity`,
  );
  if (expected.percentUsed === null) {
    assert.equal(actual.percentUsed, null, `${label}: percentUsed`);
  } else {
    assert.ok(
      Math.abs(actual.percentUsed - expected.percentUsed) < 1e-9,
      `${label}: percentUsed expected ${expected.percentUsed}, got ${actual.percentUsed}`,
    );
  }
  if (expected.rawScore === null) {
    assert.equal(actual.rawScore, null, `${label}: rawScore`);
  } else {
    assert.ok(
      Math.abs(actual.rawScore - expected.rawScore) < 1e-9,
      `${label}: rawScore expected ${expected.rawScore}, got ${actual.rawScore}`,
    );
  }
  assert.equal(actual.display, expected.display, `${label}: display`);
  assert.equal(actual.level, expected.level, `${label}: level`);
}

function scoreFromUsage(state, multiplier) {
  const report = getScoreInput(state);
  const input =
    multiplier === undefined ? report.input : { ...report.input, multiplier };
  return calculateLoadScore(input);
}

function scoreFromSession(state, context) {
  return calculateLoadScore(toSessionScoreInput(state, context));
}

async function createTempDir(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "ct-toolbelts-score-paths-")),
  );
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

function makeBaseEvents() {
  return [
    {
      kind: "skill",
      name: "guide",
      event: "loaded",
      text: GUIDE_BASE_TEXT,
      resident: true,
    },
    {
      kind: "tool",
      serverId: "docs",
      name: "search",
      event: "loaded",
      text: SEARCH_TEXT,
      resident: true,
    },
  ];
}

function makeExpandedEvents() {
  return [
    ...makeBaseEvents(),
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: GUIDE_EXTRA_TEXT,
    },
  ];
}

async function runLifecycle(t, { multiplier, unknown = false }) {
  const dir = await createTempDir(t);
  const guide = skillRecord("guide", GUIDE_BASE_TEXT);
  const search = toolRecord("docs", "search", SEARCH_TEXT);
  const guideKey = itemKey(guide);
  const searchKey = itemKey(search);

  const sessionId = unknown
    ? "lifecycle-unknown"
    : `lifecycle-m-${multiplier ?? "default"}`;
  const session = await openSession(dir, sessionId);

  // Step 1: initial small mixed load (1 skill + 1 tool).
  session.state.loads.starter = [guide, search];
  session.state.inContext[guideKey] = {
    kind: "skill",
    name: "guide",
    tokens: GUIDE_BASE_TOKENS,
  };
  session.state.inContext[searchKey] = {
    kind: "tool",
    name: "docs/search",
    tokens: SEARCH_TOKENS,
  };
  await session.save();
  const s1 = await openSession(dir, sessionId);

  let usage = startUsageContext({
    report: { totalWindow: unknown ? null : TOTAL_WINDOW, freeSpace: null },
    userSetting: null,
  });
  const u1 = applyUsageContext(
    usage,
    { events: makeBaseEvents() },
    unknown ? unknownMeasure("start") : startMeasure(TOTAL_WINDOW),
  );

  // Step 2: measure free space mid-session (capacity = 3700 + 100 + 200 = 4000).
  const u2 = unknown
    ? u1
    : applyUsageContext(
        startUsageContext({
          report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
          userSetting: null,
        }),
        { events: makeBaseEvents() },
        midMeasure(INITIAL_FREE_SPACE),
      );

  // Step 3: expand resident skill guide (100 -> 400 tokens) with measurement aligned.
  session.state.loads.starter = [
    skillRecord("guide", GUIDE_BASE_TEXT + GUIDE_EXTRA_TEXT),
    search,
  ];
  session.state.inContext[guideKey] = {
    kind: "skill",
    name: "guide",
    tokens: GUIDE_EXPANDED_TOKENS,
  };
  await session.save();
  const s3 = await openSession(dir, sessionId);

  const u3 = applyUsageContext(
    unknown ? u1 : u2,
    { events: makeExpandedEvents() },
    unknown ? unknownMeasure("mid-session") : midMeasure(INITIAL_FREE_SPACE),
  );

  // Step 4: remove tool docs/search while retaining its definition in context.
  session.state.loads.starter = [
    skillRecord("guide", GUIDE_BASE_TEXT + GUIDE_EXTRA_TEXT),
  ];
  await session.save();
  const s4 = await openSession(dir, sessionId);

  const u4 = applyUsageContext(
    u3,
    {
      events: [
        ...makeExpandedEvents(),
        { kind: "tool", serverId: "docs", name: "search", event: "unloaded" },
      ],
    },
    unknown
      ? unknownMeasure("mid-session")
      : midMeasure(POST_EXPAND_FREE_SPACE),
  );

  // Step 5 (separate case from expanded state): remove tool and its definition.
  const defGoneId = unknown
    ? "def-gone-unknown"
    : `def-gone-m-${multiplier ?? "default"}`;
  const defGoneSession = await openSession(dir, defGoneId);
  defGoneSession.state.loads.starter = [
    skillRecord("guide", GUIDE_BASE_TEXT + GUIDE_EXTRA_TEXT),
  ];
  defGoneSession.state.inContext[guideKey] = {
    kind: "skill",
    name: "guide",
    tokens: GUIDE_EXPANDED_TOKENS,
  };
  await defGoneSession.save();
  const s5 = await openSession(dir, defGoneId);

  const u5 = applyUsageContext(
    u3,
    {
      events: [
        ...makeExpandedEvents(),
        {
          kind: "tool",
          serverId: "docs",
          name: "search",
          event: "unloaded",
          text: "",
          textMode: "current",
        },
      ],
    },
    unknown
      ? unknownMeasure("mid-session")
      : midMeasure(POST_EXPAND_FREE_SPACE),
  );

  const multOpt = multiplier === undefined ? {} : { multiplier };
  const s1Score = scoreFromSession(s1.state, {
    ...(unknown ? {} : { totalContext: TOTAL_WINDOW }),
    ...multOpt,
  });
  const s2Score = unknown
    ? null
    : scoreFromSession(s1.state, {
        freeContext: INITIAL_FREE_SPACE,
        residentTokens: {
          [guideKey]: GUIDE_BASE_TOKENS,
          [searchKey]: SEARCH_TOKENS,
        },
        ...multOpt,
      });
  const s3Score = scoreFromSession(s3.state, {
    ...(unknown
      ? {}
      : {
          freeContext: INITIAL_FREE_SPACE,
          residentTokens: {
            [guideKey]: GUIDE_BASE_TOKENS,
            [searchKey]: SEARCH_TOKENS,
          },
        }),
    ...multOpt,
  });
  const s4Score = scoreFromSession(s4.state, {
    ...(unknown
      ? {}
      : {
          freeContext: POST_EXPAND_FREE_SPACE,
          residentTokens: {
            [guideKey]: GUIDE_EXPANDED_TOKENS,
            [searchKey]: SEARCH_TOKENS,
          },
        }),
    ...multOpt,
  });
  const s5Score = scoreFromSession(s5.state, {
    ...(unknown
      ? {}
      : {
          freeContext: POST_EXPAND_FREE_SPACE,
          residentTokens: {
            [guideKey]: GUIDE_EXPANDED_TOKENS,
            [searchKey]: SEARCH_TOKENS,
          },
        }),
    ...multOpt,
  });

  return {
    step1: { session: s1Score, usage: scoreFromUsage(u1, multiplier) },
    step2: unknown
      ? null
      : { session: s2Score, usage: scoreFromUsage(u2, multiplier) },
    step3: { session: s3Score, usage: scoreFromUsage(u3, multiplier) },
    step4: { session: s4Score, usage: scoreFromUsage(u4, multiplier) },
    step5: { session: s5Score, usage: scoreFromUsage(u5, multiplier) },
  };
}

test("default multiplier (5): both accounting paths match hand calculations across lifecycle", async (t) => {
  const results = await runLifecycle(t, {});

  // Step 1: 2 items, 300 tokens, capacity 10000 -> pct 3%, (2 + 5 * 3) / 2 = 8.5 -> "8.5", good
  const exp1 = {
    itemCount: 2,
    tokensUsed: 300,
    contextCapacity: 10_000,
    percentUsed: 3,
    rawScore: 8.5,
    display: "8.5",
    level: "good",
  };
  assertScore(results.step1.session, exp1, "step1 session");
  assertScore(results.step1.usage, exp1, "step1 usage");
  assert.deepEqual(results.step1.session, results.step1.usage);

  // Step 2: 2 items, 300 tokens, capacity 3700+300=4000 -> pct 7.5%, (2 + 5 * 7.5) / 2 = 19.75 -> "19.8", good
  const exp2 = {
    itemCount: 2,
    tokensUsed: 300,
    contextCapacity: 4_000,
    percentUsed: 7.5,
    rawScore: 19.75,
    display: "19.8",
    level: "good",
  };
  assertScore(results.step2.session, exp2, "step2 session");
  assertScore(results.step2.usage, exp2, "step2 usage");
  assert.deepEqual(results.step2.session, results.step2.usage);

  // Step 3: guide expanded to 400 -> 2 items, 600 tokens, capacity 3700+100+200=4000 -> pct 15%, (2 + 5 * 15) / 2 = 38.5 -> "38.5", warning
  const exp3 = {
    itemCount: 2,
    tokensUsed: 600,
    contextCapacity: 4_000,
    percentUsed: 15,
    rawScore: 38.5,
    display: "38.5",
    level: "warning",
  };
  assertScore(results.step3.session, exp3, "step3 session");
  assertScore(results.step3.usage, exp3, "step3 usage");
  assert.deepEqual(results.step3.session, results.step3.usage);

  // Step 4: tool unloaded with definition retained -> still 2 items, 600 tokens, capacity 3400+400+200=4000 -> 38.5, warning
  assertScore(results.step4.session, exp3, "step4 session");
  assertScore(results.step4.usage, exp3, "step4 usage");
  assert.deepEqual(results.step4.session, results.step4.usage);

  // Step 5 (separate case): tool definition leaves context after the step-3 measurement.
  // getScoreInput retains the cleared resident tool's 200 tokens in capacity (3400+400+200=4000).
  const exp5Usage = {
    itemCount: 1,
    tokensUsed: 400,
    contextCapacity: 4_000,
    percentUsed: 10,
    rawScore: 25.5,
    display: "25.5",
    level: "warning",
  };
  // toSessionScoreInput ignores residentTokens keys absent from both loads and inContext (3400+400=3800).
  const exp5Session = {
    itemCount: 1,
    tokensUsed: 400,
    contextCapacity: 3_800,
    percentUsed: (400 / 3_800) * 100,
    rawScore: 1019 / 38,
    display: "26.8",
    level: "warning",
  };
  assertScore(results.step5.usage, exp5Usage, "step5 usage");
  assertScore(results.step5.session, exp5Session, "step5 session");
});

test("fractional multiplier (2.5): both accounting paths match hand calculations across lifecycle", async (t) => {
  const results = await runLifecycle(t, { multiplier: FRACTIONAL_MULTIPLIER });

  // Step 1: (2 + 2.5 * 3) / 2 = 4.75 -> "4.8", good
  const exp1 = {
    itemCount: 2,
    tokensUsed: 300,
    contextCapacity: 10_000,
    percentUsed: 3,
    rawScore: 4.75,
    display: "4.8",
    level: "good",
  };
  assertScore(results.step1.session, exp1, "step1 session");
  assertScore(results.step1.usage, exp1, "step1 usage");
  assert.deepEqual(results.step1.session, results.step1.usage);

  // Step 2: (2 + 2.5 * 7.5) / 2 = 10.375 -> "10.4", good
  const exp2 = {
    itemCount: 2,
    tokensUsed: 300,
    contextCapacity: 4_000,
    percentUsed: 7.5,
    rawScore: 10.375,
    display: "10.4",
    level: "good",
  };
  assertScore(results.step2.session, exp2, "step2 session");
  assertScore(results.step2.usage, exp2, "step2 usage");
  assert.deepEqual(results.step2.session, results.step2.usage);

  // Step 3: (2 + 2.5 * 15) / 2 = 19.75 -> "19.8", good
  const exp3 = {
    itemCount: 2,
    tokensUsed: 600,
    contextCapacity: 4_000,
    percentUsed: 15,
    rawScore: 19.75,
    display: "19.8",
    level: "good",
  };
  assertScore(results.step3.session, exp3, "step3 session");
  assertScore(results.step3.usage, exp3, "step3 usage");
  assert.deepEqual(results.step3.session, results.step3.usage);

  // Step 4: tool unloaded with definition retained -> unchanged
  assertScore(results.step4.session, exp3, "step4 session");
  assertScore(results.step4.usage, exp3, "step4 usage");
  assert.deepEqual(results.step4.session, results.step4.usage);

  // Step 5 (separate case): tool definition leaves context.
  const exp5Usage = {
    itemCount: 1,
    tokensUsed: 400,
    contextCapacity: 4_000,
    percentUsed: 10,
    rawScore: 13,
    display: "13",
    level: "good",
  };
  const exp5Session = {
    itemCount: 1,
    tokensUsed: 400,
    contextCapacity: 3_800,
    percentUsed: (400 / 3_800) * 100,
    rawScore: 519 / 38,
    display: "13.7",
    level: "good",
  };
  assertScore(results.step5.usage, exp5Usage, "step5 usage");
  assertScore(results.step5.session, exp5Session, "step5 session");
});

test("unknown capacity: both accounting paths agree on counts, tokens, display and null level", async (t) => {
  for (const multiplier of [undefined, FRACTIONAL_MULTIPLIER]) {
    const label = multiplier === undefined ? "default" : `m=${multiplier}`;
    await t.test(label, async (st) => {
      const results = await runLifecycle(st, { multiplier, unknown: true });

      const expBase = {
        itemCount: 2,
        tokensUsed: 300,
        contextCapacity: null,
        percentUsed: null,
        rawScore: null,
        display: "unknown",
        level: null,
      };
      assertScore(results.step1.session, expBase, `${label} step1 session`);
      assertScore(results.step1.usage, expBase, `${label} step1 usage`);
      assert.deepEqual(results.step1.session, results.step1.usage);

      const expExpanded = { ...expBase, tokensUsed: 600 };
      assertScore(results.step3.session, expExpanded, `${label} step3 session`);
      assertScore(results.step3.usage, expExpanded, `${label} step3 usage`);
      assert.deepEqual(results.step3.session, results.step3.usage);

      assertScore(results.step4.session, expExpanded, `${label} step4 session`);
      assertScore(results.step4.usage, expExpanded, `${label} step4 usage`);
      assert.deepEqual(results.step4.session, results.step4.usage);

      const expRemoved = { ...expBase, itemCount: 1, tokensUsed: 400 };
      assertScore(results.step5.session, expRemoved, `${label} step5 session`);
      assertScore(results.step5.usage, expRemoved, `${label} step5 usage`);
      assert.deepEqual(results.step5.session, results.step5.usage);
    });
  }
});
