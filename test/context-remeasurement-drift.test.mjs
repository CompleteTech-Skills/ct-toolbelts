import test from "node:test";
import assert from "node:assert/strict";
import { explainContextRemeasurementDrift } from "../packages/core/src/context-remeasurement-drift.ts";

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

test("attributes expansion and partial release from the prior resident snapshot", () => {
  const result = explainContextRemeasurementDrift({
    previous: snapshot(7_000, [item("guide", 1_000), item("tool", 2_000)]),
    next: report(7_500),
    currentVisibleItems: [item("guide", 2_500)],
  });
  assert.deepEqual(result, {
    status: "measured",
    observedFreeSpaceChange: 500,
    expectedFreeSpaceChange: 500,
    unexplainedFreeSpaceChange: 0,
    estimated: false,
    estimatedInputs: [],
  });
});

test("retained unloaded text stays resident in the comparison", () => {
  const result = explainContextRemeasurementDrift({
    previous: snapshot(7_000, [item("guide", 1_000)]),
    next: report(6_500),
    currentVisibleItems: [item("guide", 1_500)],
  });
  assert.equal(result.expectedFreeSpaceChange, -500);
  assert.equal(result.unexplainedFreeSpaceChange, 0);
});

test("a newly visible tool definition counts as new resident context", () => {
  const result = explainContextRemeasurementDrift({
    previous: snapshot(7_000, [item("guide", 1_000)]),
    next: report(6_400),
    currentVisibleItems: [item("guide", 1_000), item("lookup", 600)],
  });
  assert.equal(result.expectedFreeSpaceChange, -600);
  assert.equal(result.unexplainedFreeSpaceChange, 0);
});

test("accounts for a changed total window and keeps the residual separate", () => {
  const result = explainContextRemeasurementDrift({
    previous: snapshot(7_000, [item("guide", 1_000)], 10_000),
    next: report(7_900, 11_000),
    currentVisibleItems: [item("guide", 1_100)],
  });
  assert.equal(result.expectedFreeSpaceChange, 900);
  assert.equal(result.unexplainedFreeSpaceChange, 0);
});

test("preserves measured zero and marks estimated inputs", () => {
  const result = explainContextRemeasurementDrift({
    previous: snapshot(0, [item("guide", 100, true)], null),
    next: report(0, null),
    currentVisibleItems: [item("guide", 100, true)],
  });
  assert.equal(result.status, "measured");
  assert.equal(result.observedFreeSpaceChange, 0);
  assert.equal(result.expectedFreeSpaceChange, 0);
  assert.equal(result.unexplainedFreeSpaceChange, 0);
  assert.equal(result.estimated, true);
  assert.deepEqual(result.estimatedInputs, ["guide", "total-window-change"]);
});

test("reports missing prior evidence separately from a measured zero", () => {
  const result = explainContextRemeasurementDrift({
    previous: null,
    next: report(0),
    currentVisibleItems: [],
  });
  assert.deepEqual(result, {
    status: "missing-prior-measurement",
    observedFreeSpaceChange: null,
    expectedFreeSpaceChange: null,
    unexplainedFreeSpaceChange: null,
    estimated: false,
    estimatedInputs: [],
  });
});

test("returns unexplained report drift without assigning it a cause", () => {
  const result = explainContextRemeasurementDrift({
    previous: snapshot(7_000, [item("guide", 1_000)]),
    next: report(6_400),
    currentVisibleItems: [item("guide", 1_500)],
  });
  assert.equal(result.expectedFreeSpaceChange, -500);
  assert.equal(result.unexplainedFreeSpaceChange, -100);
});

test("does not mutate supplied snapshots or visible items", () => {
  const previous = snapshot(7_000, [item("guide", 1_000)]);
  const next = snapshot(6_900, [item("guide", 1_100)]);
  const currentVisibleItems = [item("guide", 1_100)];
  const before = structuredClone({ previous, next, currentVisibleItems });
  explainContextRemeasurementDrift({ previous, next, currentVisibleItems });
  assert.deepEqual({ previous, next, currentVisibleItems }, before);
});
