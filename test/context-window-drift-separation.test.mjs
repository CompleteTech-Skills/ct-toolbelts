import test from "node:test";
import assert from "node:assert/strict";
import { separateContextWindowDrift } from "../packages/core/src/context-window-drift-separation.ts";

const snapshot = (freeSpace, residentItems, totalWindow = 10_000) => ({
  freeSpace,
  totalWindow,
  residentItems,
});
const report = (freeSpace, totalWindow = 10_000) => ({
  freeSpace,
  totalWindow,
});
const item = (id, tokens, estimated = false) => ({ id, tokens, estimated });
const input = (previous, next, currentVisibleItems) => ({
  previous,
  next,
  currentVisibleItems,
});

test("separates window growth with unchanged Tool Belts occupancy", () => {
  const result = separateContextWindowDrift(
    input(snapshot(7_000, [item("guide", 1_000)]), report(8_000, 11_000), [
      item("guide", 1_000),
    ]),
  );
  assert.equal(result.unadjusted.expectedFreeSpaceChange, 1_000);
  assert.equal(result.totalCapacityChange, 1_000);
  assert.equal(result.toolBeltsFreeSpaceContribution, 0);
  assert.equal(result.residualFreeSpaceChange, 0);
});

test("separates window shrinkage from unchanged occupancy", () => {
  const result = separateContextWindowDrift(
    input(snapshot(7_000, [item("guide", 1_000)]), report(6_000, 9_000), [
      item("guide", 1_000),
    ]),
  );
  assert.equal(result.totalCapacityChange, -1_000);
  assert.equal(result.toolBeltsFreeSpaceContribution, 0);
  assert.equal(result.residualFreeSpaceChange, 0);
});

test("accounts for a skill expansion during window growth", () => {
  const result = separateContextWindowDrift(
    input(snapshot(7_000, [item("guide", 1_000)]), report(7_400, 11_000), [
      item("guide", 1_600),
    ]),
  );
  assert.equal(result.totalCapacityChange, 1_000);
  assert.equal(result.toolBeltsFreeSpaceContribution, -600);
  assert.equal(result.residualFreeSpaceChange, 0);
});

test("counts unloaded text that remains visible", () => {
  const result = separateContextWindowDrift(
    input(
      snapshot(7_000, [item("guide", 1_000), item("old-tool", 500)]),
      report(7_000),
      [item("guide", 1_000), item("old-tool", 500)],
    ),
  );
  assert.equal(result.toolBeltsFreeSpaceContribution, 0);
  assert.equal(result.residualFreeSpaceChange, 0);
});

test("keeps the original report and marks estimates", () => {
  const result = separateContextWindowDrift(
    input(
      snapshot(7_000, [item("guide", 1_000, true)]),
      report(7_400, 11_000),
      [item("guide", 1_600, true)],
    ),
  );
  assert.equal(result.unadjusted.expectedFreeSpaceChange, 400);
  assert.equal(result.unadjusted.unexplainedFreeSpaceChange, 0);
  assert.equal(result.toolBeltsFreeSpaceContribution, -600);
  assert.equal(result.residualFreeSpaceChange, 0);
  assert.equal(result.estimated, true);
  assert.deepEqual(result.estimatedInputs, ["guide"]);
});

test("leaves adjusted values unavailable when either window is unknown", () => {
  const result = separateContextWindowDrift(
    input(snapshot(7_000, [item("guide", 1_000)], null), report(7_000), [
      item("guide", 1_000),
    ]),
  );
  assert.equal(result.unadjusted.status, "measured");
  assert.equal(result.totalCapacityChange, null);
  assert.equal(result.toolBeltsFreeSpaceContribution, null);
  assert.equal(result.residualFreeSpaceChange, null);
  assert.equal(result.estimated, true);
});

test("keeps missing free space unavailable, then accepts a later complete reading", () => {
  const previous = snapshot(7_000, [item("guide", 1_000)]);
  const missing = separateContextWindowDrift(
    input(previous, report(null), [item("guide", 1_200)]),
  );
  assert.equal(missing.unadjusted.status, "missing-next-measurement");
  assert.equal(missing.residualFreeSpaceChange, null);

  const complete = separateContextWindowDrift(
    input(previous, report(7_800, 11_000), [item("guide", 1_200)]),
  );
  assert.equal(complete.totalCapacityChange, 1_000);
  assert.equal(complete.toolBeltsFreeSpaceContribution, -200);
  assert.equal(complete.residualFreeSpaceChange, 0);
});
