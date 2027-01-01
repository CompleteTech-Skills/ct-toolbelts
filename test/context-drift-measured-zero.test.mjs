import assert from "node:assert/strict";
import test from "node:test";
import { breakdownContextCapacity } from "../packages/core/src/context-capacity-ledger.ts";
import {
  changeContext,
  startContext,
} from "../packages/core/src/available-context.ts";
import { explainContextRemeasurementDrift } from "../packages/core/src/context-remeasurement-drift.ts";

const measurement = (totalWindow, freeSpace, phase = "mid-session") => ({
  phase,
  report: { totalWindow, freeSpace },
  userSetting: null,
});

const item = (id, tokens, estimated = false) => ({ id, tokens, estimated });

test("zero free space stays measured through a missing report and changed-window recovery", () => {
  const started = startContext({
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting: null,
  });
  const resident = changeContext(
    started,
    { type: "load", items: [{ id: "guide", kind: "skill", tokens: 500 }] },
    measurement(10_000, 9_500),
    [{ id: "guide", kind: "skill", tokens: 500 }],
  );

  const initialLedger = breakdownContextCapacity(resident);
  assert.equal(initialLedger.basis, "measurement");
  assert.equal(initialLedger.availableTokens, 10_000);
  assert.equal(initialLedger.measured.residentTokens, 500);

  const expanded = changeContext(
    resident,
    { type: "expand", items: [{ id: "guide", kind: "skill", tokens: 1_200 }] },
    measurement(10_000, 0),
    [{ id: "guide", kind: "skill", tokens: 1_200 }],
  );
  const zeroLedger = breakdownContextCapacity(expanded);
  const zeroDrift = explainContextRemeasurementDrift({
    previous: {
      totalWindow: 10_000,
      freeSpace: 9_500,
      residentItems: [item("guide", 500)],
    },
    next: { totalWindow: 10_000, freeSpace: 0 },
    currentVisibleItems: [item("guide", 1_200, true)],
  });
  assert.deepEqual(zeroDrift, {
    status: "measured",
    observedFreeSpaceChange: -9_500,
    expectedFreeSpaceChange: -700,
    unexplainedFreeSpaceChange: -8_800,
    estimated: true,
    estimatedInputs: ["guide"],
  });
  assert.equal(zeroLedger.basis, "measurement");
  assert.equal(zeroLedger.freeSpaceTokens, 0);
  assert.equal(zeroLedger.measured.residentTokens, 1_200);
  assert.equal(zeroLedger.availableTokens, 1_200);
  assert.equal(zeroLedger.availableTokens, 1_200);

  const missing = changeContext(
    expanded,
    { type: "unload", ids: ["guide"], removedIds: ["guide"] },
    measurement(12_000, null),
  );
  const missingLedger = breakdownContextCapacity(missing);
  const missingDrift = explainContextRemeasurementDrift({
    previous: {
      totalWindow: 10_000,
      freeSpace: 0,
      residentItems: [item("guide", 1_200, true)],
    },
    next: { totalWindow: 12_000, freeSpace: null },
    currentVisibleItems: [],
  });
  assert.equal(missingLedger.basis, "total-window");
  assert.equal(missingLedger.availableTokens, 12_000);
  assert.equal(missingLedger.measured, null);
  assert.deepEqual(missingDrift, {
    status: "missing-next-measurement",
    observedFreeSpaceChange: null,
    expectedFreeSpaceChange: null,
    unexplainedFreeSpaceChange: null,
    estimated: false,
    estimatedInputs: [],
  });

  const recovered = changeContext(
    missing,
    { type: "load", items: [{ id: "guide-v2", kind: "skill", tokens: 700 }] },
    measurement(12_000, 2_500),
    [{ id: "guide-v2", kind: "skill", tokens: 700 }],
  );
  const recoveredLedger = breakdownContextCapacity(recovered);
  const recoveredDrift = explainContextRemeasurementDrift({
    previous: {
      totalWindow: 10_000,
      freeSpace: 0,
      residentItems: [item("guide", 1_200, true)],
    },
    next: { totalWindow: 12_000, freeSpace: 2_500 },
    currentVisibleItems: [item("guide-v2", 700)],
  });
  assert.deepEqual(recoveredDrift, {
    status: "measured",
    observedFreeSpaceChange: 2_500,
    expectedFreeSpaceChange: 2_500,
    unexplainedFreeSpaceChange: 0,
    estimated: true,
    estimatedInputs: ["guide"],
  });
  assert.equal(recoveredLedger.basis, "measurement");
  assert.equal(recoveredLedger.freeSpaceTokens, 2_500);
  assert.equal(recoveredLedger.measured.residentTokens, 700);
  assert.equal(recoveredLedger.availableTokens, 3_200);
  assert.equal(recoveredLedger.availableTokens, 3_200);
});
