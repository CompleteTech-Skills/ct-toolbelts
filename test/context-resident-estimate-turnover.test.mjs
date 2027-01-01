import test from "node:test";
import assert from "node:assert/strict";
import { explainContextResidentEstimateTurnover } from "../packages/core/src/context-resident-estimate-turnover.ts";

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

test("a same-size remeasurement moves estimate evidence to the prior endpoint", () => {
  const result = explainContextResidentEstimateTurnover({
    previous: snapshot(900, [item("guide", 100, true)]),
    next: report(900),
    currentVisibleItems: [item("guide", 100)],
  });

  assert.deepEqual(result.previous, {
    status: "known",
    availableContextTokens: 1_000,
    estimatedInputs: ["guide"],
  });
  assert.deepEqual(result.next, {
    status: "known",
    availableContextTokens: 1_000,
    estimatedInputs: [],
  });
  assert.deepEqual(result.drift.estimatedInputs, ["guide"]);
  assert.equal(result.sameTotalWithEvidenceChange, true);
});

test("an empty estimated ID differs from no estimated IDs", () => {
  const result = explainContextResidentEstimateTurnover({
    previous: snapshot(900, [item("", 100, true)]),
    next: report(900),
    currentVisibleItems: [item("", 100)],
  });

  assert.equal(result.previous.availableContextTokens, 1_000);
  assert.equal(result.next.availableContextTokens, 1_000);
  assert.deepEqual(result.previous.estimatedInputs, [""]);
  assert.deepEqual(result.next.estimatedInputs, []);
  assert.equal(result.sameTotalWithEvidenceChange, true);
});

test("a released estimated resident supports only the previous denominator", () => {
  const result = explainContextResidentEstimateTurnover({
    previous: snapshot(900, [item("released", 100, true)]),
    next: report(1_000),
    currentVisibleItems: [],
  });

  assert.deepEqual(result.previous.estimatedInputs, ["released"]);
  assert.deepEqual(result.next.estimatedInputs, []);
  assert.equal(result.previous.availableContextTokens, 1_000);
  assert.equal(result.next.availableContextTokens, 1_000);
  assert.deepEqual(result.drift.estimatedInputs, ["released"]);
  assert.equal(result.sameTotalWithEvidenceChange, true);
});

test("a retained item can be corrected to a measured size", () => {
  const result = explainContextResidentEstimateTurnover({
    previous: snapshot(900, [item("guide", 100, true)]),
    next: report(880),
    currentVisibleItems: [item("guide", 120)],
  });

  assert.equal(result.previous.availableContextTokens, 1_000);
  assert.deepEqual(result.previous.estimatedInputs, ["guide"]);
  assert.equal(result.next.availableContextTokens, 1_000);
  assert.deepEqual(result.next.estimatedInputs, []);
  assert.deepEqual(result.drift.estimatedInputs, ["guide"]);
});

test("two estimated residents lose their estimate evidence in opposite turns", () => {
  const firstCorrection = explainContextResidentEstimateTurnover({
    previous: snapshot(800, [
      item("alpha", 100, true),
      item("beta", 100, true),
    ]),
    next: report(800),
    currentVisibleItems: [item("alpha", 100), item("beta", 100, true)],
  });
  assert.deepEqual(firstCorrection.previous.estimatedInputs, ["alpha", "beta"]);
  assert.deepEqual(firstCorrection.next.estimatedInputs, ["beta"]);
  assert.deepEqual(firstCorrection.drift.estimatedInputs, ["alpha", "beta"]);

  const secondCorrection = explainContextResidentEstimateTurnover({
    previous: snapshot(800, [item("alpha", 100), item("beta", 100, true)]),
    next: report(800),
    currentVisibleItems: [item("alpha", 100), item("beta", 100)],
  });
  assert.deepEqual(secondCorrection.previous.estimatedInputs, ["beta"]);
  assert.deepEqual(secondCorrection.next.estimatedInputs, []);
  assert.deepEqual(secondCorrection.drift.estimatedInputs, ["beta"]);
});

test("an absent next free-space measurement remains unknown", () => {
  const result = explainContextResidentEstimateTurnover({
    previous: snapshot(900, [item("guide", 100, true)]),
    next: report(null),
    currentVisibleItems: [item("guide", 100)],
  });

  assert.deepEqual(result.next, {
    status: "unknown",
    availableContextTokens: null,
    estimatedInputs: [],
  });
  assert.equal(result.sameTotalWithEvidenceChange, false);
  assert.equal(result.drift.status, "missing-next-measurement");
});

test("fractional equal denominators retain changed estimate evidence", () => {
  const result = explainContextResidentEstimateTurnover({
    previous: snapshot(0.3, [
      item("estimated", 0.1, true),
      item("measured", 0.2),
    ]),
    next: report(0.3),
    currentVisibleItems: [item("measured-next", 0.3)],
  });

  assert.equal(result.previous.availableContextTokens, 0.6);
  assert.equal(result.next.availableContextTokens, 0.6);
  assert.deepEqual(result.previous.estimatedInputs, ["estimated"]);
  assert.deepEqual(result.next.estimatedInputs, []);
  assert.equal(result.sameTotalWithEvidenceChange, true);
});

test("free space and all resident sizes are summed before rounding", () => {
  const result = explainContextResidentEstimateTurnover({
    previous: snapshot(1e-16, [
      item("estimated", 1, true),
      item("small", 1e-16),
    ]),
    next: report(0),
    currentVisibleItems: [item("remeasured", 1.0000000000000002)],
  });

  assert.equal(result.previous.availableContextTokens, 1.0000000000000002);
  assert.equal(result.next.availableContextTokens, 1.0000000000000002);
  assert.deepEqual(result.previous.estimatedInputs, ["estimated"]);
  assert.deepEqual(result.next.estimatedInputs, []);
  assert.equal(result.sameTotalWithEvidenceChange, true);
});
