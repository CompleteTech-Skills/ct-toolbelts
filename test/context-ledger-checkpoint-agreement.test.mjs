import assert from "node:assert/strict";
import test from "node:test";
import { breakdownContextCapacity } from "../packages/core/src/context-capacity-ledger.ts";
import { diagnoseUsageCheckpoints } from "../packages/core/src/context-usage-checkpoints.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  updateUsageContextSetting,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";

const TOTAL_WINDOW = 10_000;
const INITIAL_FREE = 8_750;
const CHAT_ONLY_FREE = 8_150;
const FRESH_FREE = 7_900;
const USER_SETTING = 12_000;

const skill = (name, tokens, extra = {}) => ({
  kind: "skill",
  name,
  tokens,
  loaded: true,
  inContext: true,
  resident: false,
  ...extra,
});

const tool = (name, tokens, extra = {}) => ({
  kind: "tool",
  serverId: "local",
  name,
  tokens,
  loaded: true,
  inContext: true,
  resident: false,
  ...extra,
});

const midSession = (freeSpace, userSetting = null) => ({
  phase: "mid-session",
  report: { totalWindow: null, freeSpace },
  userSetting,
});

const reported = (items) => ({ basis: "reported", items });

const ALPHA_ID = usageItemId({ kind: "skill", name: "alpha" });
const BETA_ID = usageItemId({ kind: "tool", serverId: "local", name: "beta" });
const RETIRED_ID = usageItemId({ kind: "skill", name: "retired" });
const HIDDEN_ID = usageItemId({
  kind: "tool",
  serverId: "local",
  name: "hidden",
});
const MARKER_ID = usageItemId({ kind: "skill", name: "marker" });

function sumByKind(rows) {
  const totals = { skill: 0, tool: 0 };
  for (const row of rows) totals[row.kind] += row.tokens;
  return totals;
}

function handComputeLedger(expected) {
  const currentByKind = sumByKind(expected.currentItems);
  const currentResident = currentByKind.skill + currentByKind.tool;

  if (expected.freeSpaceTokens === null) {
    return {
      basis: expected.ledgerBasis,
      availableTokens: expected.capacityTokens,
      freeSpaceTokens: null,
      measured: null,
      current: { residentTokens: currentResident, byKind: currentByKind },
      sinceMeasurement: null,
    };
  }

  const measuredByKind = sumByKind(expected.measuredItems);
  const measuredResident = measuredByKind.skill + measuredByKind.tool;
  const measuredById = new Map(
    expected.measuredItems.map((entry) => [entry.id, entry]),
  );
  const currentById = new Map(
    expected.currentItems.map((entry) => [entry.id, entry]),
  );
  const additions = { skill: 0, tool: 0 };
  const expansions = { skill: 0, tool: 0 };
  const released = { skill: 0, tool: 0 };

  for (const entry of expected.measuredItems) {
    const current = currentById.get(entry.id);
    if (!current) {
      released[entry.kind] += entry.tokens;
    } else if (current.kind !== entry.kind) {
      released[entry.kind] += entry.tokens;
      additions[current.kind] += current.tokens;
    } else if (current.tokens > entry.tokens) {
      expansions[entry.kind] += current.tokens - entry.tokens;
    } else if (current.tokens < entry.tokens) {
      released[entry.kind] += entry.tokens - current.tokens;
    }
  }
  for (const entry of expected.currentItems) {
    if (!measuredById.has(entry.id)) additions[entry.kind] += entry.tokens;
  }

  return {
    basis: "measurement",
    availableTokens: expected.freeSpaceTokens + measuredResident,
    freeSpaceTokens: expected.freeSpaceTokens,
    measured: { residentTokens: measuredResident, byKind: measuredByKind },
    current: { residentTokens: currentResident, byKind: currentByKind },
    sinceMeasurement: { additions, expansions, released },
  };
}

function assertAgreement(state, checkpoint, historyEntry, expected, label) {
  const handLedger = handComputeLedger(expected);
  const actualLedger = breakdownContextCapacity(state.context);
  const scoreReport = getScoreInput(state);

  assert.deepEqual(actualLedger, handLedger, `${label}: ledger matches hand`);
  assert.equal(
    checkpoint.capacityTokens,
    actualLedger.availableTokens,
    `${label}: checkpoint capacity matches ledger`,
  );
  assert.equal(
    checkpoint.capacityBasis,
    expected.checkpointBasis,
    `${label}: checkpoint capacity basis`,
  );
  assert.equal(
    checkpoint.estimate,
    expected.estimate,
    `${label}: checkpoint estimate label`,
  );
  assert.equal(
    scoreReport.estimate,
    expected.estimate,
    `${label}: bridge estimate label`,
  );
  assert.equal(
    checkpoint.score.contextCapacity,
    handLedger.availableTokens,
    `${label}: score capacity matches hand ledger`,
  );
  assert.equal(
    checkpoint.score.tokensUsed,
    handLedger.current.residentTokens,
    `${label}: score usage matches hand ledger`,
  );

  const historyCapacitySum = historyEntry.items.reduce(
    (sum, item) => sum + item.capacityTokens,
    0,
  );
  assert.equal(
    historyEntry.residentTokens,
    historyCapacitySum,
    `${label}: history resident total matches sum of capacityTokens`,
  );
  assert.equal(
    historyEntry.residentTokens,
    actualLedger.measured ? actualLedger.measured.residentTokens : 0,
    `${label}: history resident total matches ledger measured total`,
  );

  if (expected.freeSpaceTokens !== null) {
    assert.equal(
      handLedger.measured.residentTokens +
        handLedger.sinceMeasurement.additions.skill +
        handLedger.sinceMeasurement.additions.tool +
        handLedger.sinceMeasurement.expansions.skill +
        handLedger.sinceMeasurement.expansions.tool -
        handLedger.sinceMeasurement.released.skill -
        handLedger.sinceMeasurement.released.tool,
      handLedger.current.residentTokens,
      `${label}: ledger conservation identity`,
    );
    assert.equal(
      expected.freeSpaceTokens + historyEntry.residentTokens,
      checkpoint.capacityTokens,
      `${label}: free space plus history residents equals capacity`,
    );
  }

  assert.deepEqual(
    checkpoint.items,
    expected.checkpointItems,
    `${label}: per-identity checkpoint items`,
  );
  assert.deepEqual(
    historyEntry.items,
    expected.historyItems,
    `${label}: per-identity history contributions`,
  );
}

test("capacity ledger and usage checkpoints agree across resident role swap, hidden tool reveal, chat interval, fresh observation, and user-setting fallback", () => {
  const start = startUsageContext({
    report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
    userSetting: null,
  });

  const initialMeasured = applyUsageContext(
    start,
    reported([
      skill("alpha", 300, { resident: true, residentTokens: 300 }),
      tool("beta", 700, { resident: true, residentTokens: 700 }),
      skill("retired", 250, { resident: true, residentTokens: 250 }),
      tool("hidden", 500, {
        definitionInContext: false,
        inContext: false,
        resident: false,
      }),
    ]),
    midSession(INITIAL_FREE),
  );

  // Two measured residents exchange their size roles (alpha 300 -> 700, beta 700 -> 300),
  // alpha expands after measurement, retired leaves context while staying in capacity,
  // and the previously hidden tool definition enters context.
  const afterChanges = applyUsageContext(
    initialMeasured,
    reported([
      skill("alpha", 700, { resident: true, residentTokens: 300 }),
      tool("beta", 300, { resident: true, residentTokens: 700 }),
      skill("retired", 250, {
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 250,
      }),
      tool("hidden", 500, {
        definitionInContext: true,
        inContext: true,
        resident: false,
      }),
    ]),
    midSession(INITIAL_FREE),
  );

  // A chat-only interval reports lower free space with no context change.
  const afterChat = applyUsageContext(
    afterChanges,
    reported([
      skill("alpha", 700, { resident: true, residentTokens: 300 }),
      tool("beta", 300, { resident: true, residentTokens: 700 }),
      skill("retired", 250, {
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 250,
      }),
      tool("hidden", 500, {
        definitionInContext: true,
        inContext: true,
        resident: false,
      }),
    ]),
    midSession(CHAT_ONLY_FREE),
  );
  assert.equal(afterChat, afterChanges, "chat-only interval is a no-op");
  assert.equal(afterChat.context.measurement.freeSpace, INITIAL_FREE);

  const prefixStates = [start, initialMeasured, afterChanges, afterChat];
  const prefixReport = diagnoseUsageCheckpoints(prefixStates);
  const prefixSnapshot = JSON.stringify(prefixReport);

  // A fresh free-space observation arrives alongside a zero-token marker item.
  const freshMeasured = applyUsageContext(
    afterChat,
    reported([
      skill("alpha", 700, { resident: true, residentTokens: 700 }),
      tool("beta", 300, { resident: true, residentTokens: 300 }),
      skill("retired", 250, {
        loaded: false,
        inContext: false,
        resident: false,
      }),
      tool("hidden", 500, {
        definitionInContext: true,
        inContext: true,
        resident: true,
        residentTokens: 500,
      }),
      skill("marker", 0, { resident: false }),
    ]),
    midSession(FRESH_FREE),
  );

  // Fall back to the user's setting when the agent stops reporting sizes.
  const fallback = updateUsageContextSetting(freshMeasured, USER_SETTING);

  const fullStates = [...prefixStates, freshMeasured, fallback];
  const fullReport = diagnoseUsageCheckpoints(fullStates);

  // Earlier checkpoints and history rows remain unchanged when later states arrive.
  assert.deepEqual(
    fullReport.checkpoints.slice(0, prefixStates.length),
    prefixReport.checkpoints,
    "historical checkpoints stay unchanged",
  );
  assert.deepEqual(
    fullReport.history.slice(0, prefixStates.length),
    prefixReport.history,
    "historical capacity traces stay unchanged",
  );
  assert.equal(JSON.stringify(prefixReport), prefixSnapshot);

  const initialMeasuredItems = [
    { id: ALPHA_ID, kind: "skill", tokens: 300 },
    { id: BETA_ID, kind: "tool", tokens: 700 },
    { id: RETIRED_ID, kind: "skill", tokens: 250 },
  ];

  const expectations = [
    {
      label: "start",
      ledgerBasis: "total-window",
      checkpointBasis: "total-window",
      estimate: false,
      capacityTokens: TOTAL_WINDOW,
      freeSpaceTokens: null,
      measuredItems: [],
      currentItems: [],
      checkpointItems: [],
      historyItems: [],
    },
    {
      label: "initial free-space observation",
      ledgerBasis: "measurement",
      checkpointBasis: "free-space",
      estimate: false,
      capacityTokens: TOTAL_WINDOW,
      freeSpaceTokens: INITIAL_FREE,
      measuredItems: initialMeasuredItems,
      currentItems: initialMeasuredItems,
      checkpointItems: [
        {
          id: ALPHA_ID,
          kind: "skill",
          status: "measured-resident",
          measuredTokens: 300,
          currentTokens: 300,
          currentInContext: true,
          released: false,
        },
        {
          id: BETA_ID,
          kind: "tool",
          status: "measured-resident",
          measuredTokens: 700,
          currentTokens: 700,
          currentInContext: true,
          released: false,
        },
        {
          id: RETIRED_ID,
          kind: "skill",
          status: "measured-resident",
          measuredTokens: 250,
          currentTokens: 250,
          currentInContext: true,
          released: false,
        },
        {
          id: HIDDEN_ID,
          kind: "tool",
          status: "definition-not-in-context",
          measuredTokens: null,
          currentTokens: 500,
          currentInContext: false,
          released: false,
        },
      ],
      historyItems: [
        {
          id: ALPHA_ID,
          kind: "skill",
          presence: "present-in-context",
          measuredTokens: 300,
          capacityTokens: 300,
        },
        {
          id: BETA_ID,
          kind: "tool",
          presence: "present-in-context",
          measuredTokens: 700,
          capacityTokens: 700,
        },
        {
          id: RETIRED_ID,
          kind: "skill",
          presence: "present-in-context",
          measuredTokens: 250,
          capacityTokens: 250,
        },
      ],
    },
    {
      label: "after role swap, expansion, release, and hidden tool reveal",
      ledgerBasis: "measurement",
      checkpointBasis: "free-space",
      estimate: false,
      capacityTokens: TOTAL_WINDOW,
      freeSpaceTokens: INITIAL_FREE,
      measuredItems: initialMeasuredItems,
      currentItems: [
        { id: ALPHA_ID, kind: "skill", tokens: 700 },
        { id: BETA_ID, kind: "tool", tokens: 300 },
        { id: HIDDEN_ID, kind: "tool", tokens: 500 },
      ],
      checkpointItems: [
        {
          id: ALPHA_ID,
          kind: "skill",
          status: "measured-resident",
          measuredTokens: 300,
          currentTokens: 700,
          currentInContext: true,
          released: false,
        },
        {
          id: BETA_ID,
          kind: "tool",
          status: "measured-resident",
          measuredTokens: 700,
          currentTokens: 300,
          currentInContext: true,
          released: false,
        },
        {
          id: RETIRED_ID,
          kind: "skill",
          status: "measured-resident",
          measuredTokens: 250,
          currentTokens: 250,
          currentInContext: false,
          released: true,
        },
        {
          id: HIDDEN_ID,
          kind: "tool",
          status: "arrived-after-measurement",
          measuredTokens: null,
          currentTokens: 500,
          currentInContext: true,
          released: false,
        },
      ],
      historyItems: [
        {
          id: ALPHA_ID,
          kind: "skill",
          presence: "present-in-context",
          measuredTokens: 300,
          capacityTokens: 300,
        },
        {
          id: BETA_ID,
          kind: "tool",
          presence: "present-in-context",
          measuredTokens: 700,
          capacityTokens: 700,
        },
        {
          id: RETIRED_ID,
          kind: "skill",
          presence: "present-out-of-context",
          measuredTokens: 250,
          capacityTokens: 250,
        },
      ],
    },
    {
      label: "chat-only interval",
      ledgerBasis: "measurement",
      checkpointBasis: "free-space",
      estimate: false,
      capacityTokens: TOTAL_WINDOW,
      freeSpaceTokens: INITIAL_FREE,
      measuredItems: initialMeasuredItems,
      currentItems: [
        { id: ALPHA_ID, kind: "skill", tokens: 700 },
        { id: BETA_ID, kind: "tool", tokens: 300 },
        { id: HIDDEN_ID, kind: "tool", tokens: 500 },
      ],
      checkpointItems: [
        {
          id: ALPHA_ID,
          kind: "skill",
          status: "measured-resident",
          measuredTokens: 300,
          currentTokens: 700,
          currentInContext: true,
          released: false,
        },
        {
          id: BETA_ID,
          kind: "tool",
          status: "measured-resident",
          measuredTokens: 700,
          currentTokens: 300,
          currentInContext: true,
          released: false,
        },
        {
          id: RETIRED_ID,
          kind: "skill",
          status: "measured-resident",
          measuredTokens: 250,
          currentTokens: 250,
          currentInContext: false,
          released: true,
        },
        {
          id: HIDDEN_ID,
          kind: "tool",
          status: "arrived-after-measurement",
          measuredTokens: null,
          currentTokens: 500,
          currentInContext: true,
          released: false,
        },
      ],
      historyItems: [
        {
          id: ALPHA_ID,
          kind: "skill",
          presence: "present-in-context",
          measuredTokens: 300,
          capacityTokens: 300,
        },
        {
          id: BETA_ID,
          kind: "tool",
          presence: "present-in-context",
          measuredTokens: 700,
          capacityTokens: 700,
        },
        {
          id: RETIRED_ID,
          kind: "skill",
          presence: "present-out-of-context",
          measuredTokens: 250,
          capacityTokens: 250,
        },
      ],
    },
    {
      label: "fresh free-space observation",
      ledgerBasis: "measurement",
      checkpointBasis: "free-space",
      estimate: false,
      capacityTokens: FRESH_FREE + 1_500,
      freeSpaceTokens: FRESH_FREE,
      measuredItems: [
        { id: ALPHA_ID, kind: "skill", tokens: 700 },
        { id: BETA_ID, kind: "tool", tokens: 300 },
        { id: HIDDEN_ID, kind: "tool", tokens: 500 },
      ],
      currentItems: [
        { id: ALPHA_ID, kind: "skill", tokens: 700 },
        { id: BETA_ID, kind: "tool", tokens: 300 },
        { id: HIDDEN_ID, kind: "tool", tokens: 500 },
        { id: MARKER_ID, kind: "skill", tokens: 0 },
      ],
      checkpointItems: [
        {
          id: ALPHA_ID,
          kind: "skill",
          status: "measured-resident",
          measuredTokens: 700,
          currentTokens: 700,
          currentInContext: true,
          released: false,
        },
        {
          id: BETA_ID,
          kind: "tool",
          status: "measured-resident",
          measuredTokens: 300,
          currentTokens: 300,
          currentInContext: true,
          released: false,
        },
        {
          id: RETIRED_ID,
          kind: "skill",
          status: "arrived-after-measurement",
          measuredTokens: null,
          currentTokens: 250,
          currentInContext: false,
          released: false,
        },
        {
          id: HIDDEN_ID,
          kind: "tool",
          status: "measured-resident",
          measuredTokens: 500,
          currentTokens: 500,
          currentInContext: true,
          released: false,
        },
        {
          id: MARKER_ID,
          kind: "skill",
          status: "arrived-after-measurement",
          measuredTokens: null,
          currentTokens: 0,
          currentInContext: true,
          released: false,
        },
      ],
      historyItems: [
        {
          id: ALPHA_ID,
          kind: "skill",
          presence: "present-in-context",
          measuredTokens: 700,
          capacityTokens: 700,
        },
        {
          id: BETA_ID,
          kind: "tool",
          presence: "present-in-context",
          measuredTokens: 300,
          capacityTokens: 300,
        },
        {
          id: RETIRED_ID,
          kind: "skill",
          presence: "present-out-of-context",
          measuredTokens: 250,
          capacityTokens: 0,
        },
        {
          id: HIDDEN_ID,
          kind: "tool",
          presence: "present-in-context",
          measuredTokens: 500,
          capacityTokens: 500,
        },
      ],
    },
    {
      label: "fallback to user setting",
      ledgerBasis: "estimate",
      checkpointBasis: "user-setting",
      estimate: true,
      capacityTokens: USER_SETTING,
      freeSpaceTokens: null,
      measuredItems: [],
      currentItems: [
        { id: ALPHA_ID, kind: "skill", tokens: 700 },
        { id: BETA_ID, kind: "tool", tokens: 300 },
        { id: HIDDEN_ID, kind: "tool", tokens: 500 },
        { id: MARKER_ID, kind: "skill", tokens: 0 },
      ],
      checkpointItems: [
        {
          id: ALPHA_ID,
          kind: "skill",
          status: "capacity-unmeasured",
          measuredTokens: null,
          currentTokens: 700,
          currentInContext: true,
          released: false,
        },
        {
          id: BETA_ID,
          kind: "tool",
          status: "capacity-unmeasured",
          measuredTokens: null,
          currentTokens: 300,
          currentInContext: true,
          released: false,
        },
        {
          id: RETIRED_ID,
          kind: "skill",
          status: "capacity-unmeasured",
          measuredTokens: null,
          currentTokens: 250,
          currentInContext: false,
          released: false,
        },
        {
          id: HIDDEN_ID,
          kind: "tool",
          status: "capacity-unmeasured",
          measuredTokens: null,
          currentTokens: 500,
          currentInContext: true,
          released: false,
        },
        {
          id: MARKER_ID,
          kind: "skill",
          status: "capacity-unmeasured",
          measuredTokens: null,
          currentTokens: 0,
          currentInContext: true,
          released: false,
        },
      ],
      historyItems: [
        {
          id: ALPHA_ID,
          kind: "skill",
          presence: "present-in-context",
          measuredTokens: 700,
          capacityTokens: 0,
        },
        {
          id: BETA_ID,
          kind: "tool",
          presence: "present-in-context",
          measuredTokens: 300,
          capacityTokens: 0,
        },
        {
          id: RETIRED_ID,
          kind: "skill",
          presence: "present-out-of-context",
          measuredTokens: 250,
          capacityTokens: 0,
        },
        {
          id: HIDDEN_ID,
          kind: "tool",
          presence: "present-in-context",
          measuredTokens: 500,
          capacityTokens: 0,
        },
      ],
    },
  ];

  for (const [index, expected] of expectations.entries()) {
    assertAgreement(
      fullStates[index],
      fullReport.checkpoints[index],
      fullReport.history[index],
      expected,
      expected.label,
    );
  }

  // Spot-check the released item's contribution before and after the fresh observation.
  const beforeFresh = breakdownContextCapacity(afterChanges.context);
  assert.deepEqual(beforeFresh.sinceMeasurement, {
    additions: { skill: 0, tool: 500 },
    expansions: { skill: 400, tool: 0 },
    released: { skill: 250, tool: 400 },
  });
  const retiredBefore = fullReport.history[2].items.find(
    (entry) => entry.id === RETIRED_ID,
  );
  const retiredAfter = fullReport.history[4].items.find(
    (entry) => entry.id === RETIRED_ID,
  );
  assert.equal(retiredBefore.capacityTokens, 250);
  assert.equal(retiredAfter.capacityTokens, 0);
  assert.equal(retiredAfter.measuredTokens, 250);

  // Confirm a user-setting-only start is also labelled as an estimate.
  const estimatedStart = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: USER_SETTING,
  });
  const [estimatedCheckpoint] = diagnoseUsageCheckpoints([
    estimatedStart,
  ]).checkpoints;
  assert.equal(
    breakdownContextCapacity(estimatedStart.context).basis,
    "estimate",
  );
  assert.equal(estimatedCheckpoint.capacityBasis, "user-setting");
  assert.equal(estimatedCheckpoint.estimate, true);
  assert.equal(estimatedCheckpoint.capacityTokens, USER_SETTING);
});
