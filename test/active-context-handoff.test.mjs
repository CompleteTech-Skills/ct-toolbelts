import assert from "node:assert/strict";
import test from "node:test";
import {
  applyUsageContext,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import { handoffUsageContext } from "../packages/server/src/active-context-handoff.ts";
import { itemKey } from "../packages/server/src/unload-plan.ts";

const skillItem = (tokens, options = {}) => ({
  kind: "skill",
  name: "guide",
  tokens,
  loaded: true,
  resident: false,
  ...options,
});
const loadedSkill = (shown) => ({ kind: "skill", name: "guide", shown });

test("hands a start observation to projected load with total window", () => {
  const usage = startUsageContext({
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting: null,
  });
  const handoff = handoffUsageContext(usage);

  assert.deepEqual(handoff.context, { totalContext: 10_000 });
  assert.equal(handoff.estimates.contextBasis, "total-window");
  assert.equal(handoff.estimates.estimate, false);
});

test("maps usage identity and preserves measured residents through load, expansion, and unload", () => {
  const initial = startUsageContext({
    report: { totalWindow: 20_000, freeSpace: null },
    userSetting: null,
  });
  const loaded = applyUsageContext(
    initial,
    { basis: "reported", items: [skillItem(100)] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 19_000 },
      userSetting: null,
    },
  );
  assert.deepEqual(handoffUsageContext(loaded).context, {
    freeContext: 19_000,
    residentTokens: {},
  });

  const key = itemKey(loadedSkill("x".repeat(400)));
  assert.equal(key, "skill:guide");
  assert.equal(
    usageItemId({ kind: "skill", name: "guide" }),
    '["skill","guide"]',
  );

  const expanded = applyUsageContext(
    loaded,
    { basis: "reported", items: [skillItem(300)] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 18_900 },
      userSetting: null,
    },
  );
  const expansionHandoff = handoffUsageContext(expanded);
  assert.equal(expansionHandoff.context.freeContext, 18_900);
  assert.equal(expansionHandoff.context.residentTokens[key], 100);

  const unloaded = applyUsageContext(
    expanded,
    {
      basis: "reported",
      items: [
        skillItem(300, { loaded: false, resident: true, inContext: true }),
      ],
    },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 18_700 },
      userSetting: null,
    },
  );
  const unloadHandoff = handoffUsageContext(unloaded);
  assert.equal(unloadHandoff.context.freeContext, 18_700);
  assert.equal(unloadHandoff.context.residentTokens[key], 300);
});

test("chat-only observation retains the measurement and estimate metadata", () => {
  const start = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: 8_000,
  });
  const before = handoffUsageContext(start);
  const afterChat = applyUsageContext(start, {
    basis: "reported",
    items: [],
  });
  assert.equal(afterChat, start);
  assert.deepEqual(handoffUsageContext(afterChat), before);
  assert.deepEqual(before.context, { totalContext: 8_000 });
  assert.equal(before.estimates.contextBasis, "user-setting");
  assert.equal(before.estimates.estimate, true);
});

test("zero free space is retained and unknown capacity stays unknown", () => {
  const start = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: null,
  });
  const zero = applyUsageContext(
    start,
    { basis: "reported", items: [skillItem(10)] },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 0 },
      userSetting: null,
    },
  );
  assert.deepEqual(handoffUsageContext(zero).context, {
    freeContext: 0,
    residentTokens: {},
  });
  assert.deepEqual(handoffUsageContext(start).context, {});
  assert.equal(handoffUsageContext(start).estimates.estimate, true);
});
