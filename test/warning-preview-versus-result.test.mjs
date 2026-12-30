import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { compareWarningPreviewWithResult } from "../packages/picker/src/warning-preview-versus-result.ts";

const knownOptions = {
  estimate: false,
  personPresent: true,
  usageBasis: "reported",
  contextBasis: "free-space",
  usageEstimate: false,
  contextEstimate: false,
};

function report(display, level, capacity, options = knownOptions) {
  return {
    score: {
      itemCount: capacity === null ? 0 : 2,
      tokensUsed: 4000,
      contextCapacity: capacity,
      percentUsed: capacity === null ? null : (4000 / capacity) * 100,
      rawScore: capacity === null ? null : Number(display),
      display,
      level,
    },
    options,
  };
}

const requested = [
  { id: "alpha", name: "Alpha", kind: "skill" },
  { id: "beta", name: "Beta", kind: "tool" },
  { id: "gamma", name: "Gamma", kind: "skill" },
];

function copy(result) {
  return renderNodes(result.view.body);
}

test("shows partial delivery at the 75 and 50 warning boundaries", () => {
  const result = compareWarningPreviewWithResult({
    preview: report("75", "strong-warning", 8000),
    actual: report("50", "slow-down", 8000),
    requested,
    deliveredIds: ["alpha", "beta"],
  });
  const text = copy(result);

  assert.match(text, /Strong warning.*75/);
  assert.match(text, /Slow down.*50/);
  assert.match(text, /Level changed from Strong warning to Slow down/);
  assert.match(text, /Gamma/);
  assert.match(text, /2 of 3 requested members arrived/);
  assert.doesNotMatch(text, /Load anyway|Retry/);
  assert.equal(result.view.announcement.includes("Slow down"), true);
});

test("lists omitted identities even when rounded scores are unchanged", () => {
  const result = compareWarningPreviewWithResult({
    preview: report("50", "slow-down", 8000),
    actual: report("50", "slow-down", 8000),
    requested,
    deliveredIds: ["beta", "gamma"],
  });

  assert.match(copy(result), /50/);
  assert.match(copy(result), /Alpha/);
  assert.match(copy(result), /Scores are unchanged/);
});

test("reports capacity change separately from omissions and preserves unknown capacity notes", () => {
  const unknownOptions = {
    estimate: true,
    personPresent: true,
    usageBasis: "estimated",
    contextBasis: "unknown",
    usageEstimate: true,
    contextEstimate: true,
  };
  const result = compareWarningPreviewWithResult({
    preview: report("75", "strong-warning", 8000),
    actual: report("unknown", null, null, unknownOptions),
    requested,
    deliveredIds: ["alpha"],
  });
  const text = copy(result);

  assert.match(text, /context capacity changed/i);
  assert.match(text, /context capacity is unknown/);
  assert.match(text, /Beta/);
  assert.match(text, /Gamma/);
  assert.match(
    text,
    /does not assign the whole score difference to omitted members/,
  );
});

test("full delivery is stated and duplicate or unrequested delivery IDs are rejected", () => {
  const input = {
    preview: report("24.9", "good", 8000),
    actual: report("24.9", "good", 8000),
    requested,
    deliveredIds: requested.map((item) => item.id),
  };
  assert.match(
    copy(compareWarningPreviewWithResult(input)),
    /All 3 requested members arrived/,
  );
  assert.throws(
    () =>
      compareWarningPreviewWithResult({
        ...input,
        deliveredIds: ["alpha", "alpha"],
      }),
    /duplicate/i,
  );
  assert.throws(
    () =>
      compareWarningPreviewWithResult({ ...input, deliveredIds: ["other"] }),
    /requested/i,
  );
});
