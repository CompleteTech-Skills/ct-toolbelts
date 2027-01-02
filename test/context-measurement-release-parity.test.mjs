import assert from "node:assert/strict";
import test from "node:test";
import { breakdownContextCapacity } from "../packages/core/src/context-capacity-ledger.ts";
import { diagnoseUsageCheckpoints } from "../packages/core/src/context-usage-checkpoints.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";

const measurement = (freeSpace, userSetting = null) => ({
  phase: "mid-session",
  report: { totalWindow: null, freeSpace },
  userSetting,
});

const repeated = (character, count) => character.repeat(count);

test("capacity breakdown and usage checkpoints reconcile one event history", () => {
  const initialEvents = [
    {
      kind: "skill",
      name: "guide",
      event: "loaded",
      text: repeated("g", 400),
      resident: true,
    },
    {
      kind: "tool",
      serverId: "local",
      name: "lookup",
      event: "loaded",
      codeMode: true,
    },
  ];
  const start = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: null,
  });
  const measured = applyUsageContext(
    start,
    { events: initialEvents },
    measurement(900),
  );

  const shorter = applyUsageContext(
    measured,
    {
      events: [
        ...initialEvents,
        {
          kind: "skill",
          name: "guide",
          event: "instructions-read",
          text: repeated("s", 200),
          textMode: "current",
        },
        {
          kind: "tool",
          serverId: "local",
          name: "lookup",
          event: "definition-shown",
          text: repeated("t", 120),
        },
      ],
    },
    measurement(900),
  );
  const unloaded = applyUsageContext(
    shorter,
    {
      events: [
        ...initialEvents,
        {
          kind: "skill",
          name: "guide",
          event: "instructions-read",
          text: repeated("s", 200),
          textMode: "current",
        },
        {
          kind: "tool",
          serverId: "local",
          name: "lookup",
          event: "definition-shown",
          text: repeated("t", 120),
        },
        { kind: "skill", name: "guide", event: "unloaded" },
        {
          kind: "skill",
          name: "guide",
          event: "instructions-read",
          text: "",
          textMode: "current",
        },
      ],
    },
    measurement(900),
  );

  // Chat by itself has no context event, so neither measurement nor state moves.
  const chatOnly = applyUsageContext(
    unloaded,
    { events: [] },
    measurement(700),
  );
  assert.equal(chatOnly, unloaded);

  const fresh = applyUsageContext(
    chatOnly,
    {
      events: [
        ...initialEvents,
        {
          kind: "skill",
          name: "guide",
          event: "instructions-read",
          text: repeated("s", 200),
          textMode: "current",
        },
        {
          kind: "tool",
          serverId: "local",
          name: "lookup",
          event: "definition-shown",
          text: repeated("t", 240),
          textMode: "current",
        },
        { kind: "skill", name: "guide", event: "unloaded" },
        {
          kind: "skill",
          name: "guide",
          event: "instructions-read",
          text: "",
          textMode: "current",
        },
      ],
    },
    measurement(700),
  );

  const states = [measured, shorter, unloaded, chatOnly, fresh];
  const diagnosis = diagnoseUsageCheckpoints(states);
  for (const [index, state] of states.entries()) {
    const breakdown = breakdownContextCapacity(state.context);
    const checkpoint = diagnosis.checkpoints[index];
    assert.equal(breakdown.availableTokens, checkpoint.capacityTokens);
    assert.equal(
      checkpoint.capacityTokens,
      getScoreInput(state).input.freeContext +
        diagnosis.history[index].residentTokens,
    );
    assert.equal(breakdown.basis, "measurement");
  }

  assert.equal(measured.context.measurement.freeSpace, 900);
  assert.equal(measured.context.measurement.residentItems[0].tokens, 100);
  assert.equal(shorter.items.find((item) => item.name === "guide").tokens, 50);
  assert.equal(
    breakdownContextCapacity(shorter.context).availableTokens,
    1_000,
  );
  assert.equal(
    diagnosis.checkpoints[2].items.find(
      (item) => item.id === '["skill","guide"]',
    ).released,
    true,
  );
  assert.equal(
    diagnosis.checkpoints[3].capacityTokens,
    diagnosis.checkpoints[2].capacityTokens,
  );
  assert.equal(
    diagnosis.checkpoints[4].capacityTokens,
    700 + diagnosis.history[4].residentTokens,
  );
  assert.equal(
    diagnosis.checkpoints[4].items.find((item) => item.kind === "tool").status,
    "measured-resident",
  );

  const missing = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: null,
  });
  const zero = applyUsageContext(
    missing,
    {
      events: [{ kind: "skill", name: "zero-size", event: "loaded", text: "" }],
    },
    measurement(0),
  );
  assert.equal(breakdownContextCapacity(missing.context).availableTokens, null);
  assert.equal(
    diagnoseUsageCheckpoints([missing]).checkpoints[0].capacityTokens,
    null,
  );
  assert.equal(breakdownContextCapacity(zero.context).availableTokens, 0);
  assert.equal(
    diagnoseUsageCheckpoints([zero]).checkpoints[0].capacityTokens,
    0,
  );

  const estimate = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 2_000,
  });
  assert.equal(breakdownContextCapacity(estimate.context).basis, "estimate");
  assert.equal(
    diagnoseUsageCheckpoints([estimate]).checkpoints[0].estimate,
    true,
  );
});
