import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateFirstWarningCapacities } from "../packages/core/src/score-first-warning-capacity.ts";
import { calculateScoreDisplayCapacityBand } from "../packages/core/src/score-display-capacity-band.ts";
import { prepareLoadScoreCapacity } from "../packages/core/src/score-capacity-samples.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

function scoreAt(input, capacity) {
  return calculateLoadScore({
    ...input,
    totalContext: input.freeContext === undefined ? capacity : undefined,
    freeContext: input.freeContext === undefined ? undefined : capacity,
  });
}

function withAccessCounter(items) {
  let elementReads = 0;
  const proxy = new Proxy(items, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && /^\d+$/.test(prop)) {
        elementReads += 1;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return {
    items: proxy,
    getElementReads: () => elementReads,
  };
}

test("matches the five documented raw scores and verifies both helpers at boundaries", () => {
  const cases = [
    {
      input: { items: loadedTools(20, 900), totalContext: 1_000_000 },
      raw: 14.5,
      display: "14.5",
    },
    {
      input: { items: loadedTools(20, 300), totalContext: 200_000 },
      raw: 17.5,
      display: "17.5",
    },
    {
      input: { items: loadedTools(20, 900), totalContext: 200_000 },
      raw: 32.5,
      display: "32.5",
    },
    {
      input: { items: loadedTools(20, 300), freeContext: 32_000 },
      raw: 56.875,
      display: "56.9",
    },
    {
      input: { items: loadedTools(20, 900), freeContext: 60_000 },
      raw: 85,
      display: "85",
    },
  ];

  for (const { input, raw, display } of cases) {
    const direct = calculateLoadScore(input);
    assert.equal(direct.rawScore, raw);
    assert.equal(direct.display, display);

    const prepared = prepareLoadScoreCapacity(input);
    assert.deepEqual(prepared.current, direct);

    const warnings = calculateFirstWarningCapacities(input);
    assert.deepEqual(
      warnings.map((w) => w.threshold),
      [25, 50, 75],
    );
    for (const warning of warnings) {
      assert.equal(warning.status, "possible");
      assert.ok(Number.isInteger(warning.availableContext));
      assert.ok(
        Number(scoreAt(input, warning.availableContext).display) <
          warning.threshold,
      );
      if (warning.availableContext > 0) {
        assert.ok(
          Number(scoreAt(input, warning.availableContext - 1).display) >=
            warning.threshold,
        );
      }
    }

    const band = calculateScoreDisplayCapacityBand(input);
    assert.equal(band.status, "bounded");
    assert.equal(band.display, display);
    assert.equal(scoreAt(input, band.lowerCapacity).display, display);
    assert.equal(scoreAt(input, band.upperCapacity).display, display);
    assert.notEqual(scoreAt(input, band.lowerCapacity - 1).display, display);
    assert.notEqual(scoreAt(input, band.upperCapacity + 1).display, display);
  }
});

test("checks half-up ties on both sides of returned boundaries", () => {
  // With 1 item, 100 tokens, multiplier 5:
  // rawScore = (1 + 50000 / C) / 2 = 0.5 + 25000 / C
  // At C = 2000: rawScore = 13.0 -> "13"
  // Exact half-up tie for 24.95 -> "25": 0.5 + 25000 / C = 24.95 => C = 25000 / 24.45
  // Construct exact integer tie: 1 item, 49 tokens, multiplier 5, totalContext 100:
  // rawScore = (1 + 5 * 49) / 2 = 123. Better: 1 item, 999 tokens, multiplier 5:
  // At C = 10000: rawScore = (1 + 49.95) / 2 = 25.475 -> "25.5"
  // Exact half-up tie at threshold 25 (24.95):
  // 2 * 24.95 = 49.9; with count = 1, 5 * 100 * T / C = 48.9 => T = 489, C = 5000
  const tieAtWarning = {
    items: loadedTools(1, 489),
    totalContext: 5000,
    multiplier: 5,
  };
  assert.equal(calculateLoadScore(tieAtWarning).rawScore, 24.95);
  assert.equal(calculateLoadScore(tieAtWarning).display, "25");

  const warnings = calculateFirstWarningCapacities(tieAtWarning);
  const at25 = warnings.find((w) => w.threshold === 25);
  assert.equal(at25.status, "possible");
  assert.equal(at25.availableContext, 5001);
  assert.equal(scoreAt(tieAtWarning, 5000).display, "25");
  assert.equal(scoreAt(tieAtWarning, 5001).display, "24.9");

  const band = calculateScoreDisplayCapacityBand(tieAtWarning);
  assert.equal(band.status, "bounded");
  assert.equal(band.display, "25");
  assert.equal(band.upperCapacity, 5000);
  assert.equal(scoreAt(tieAtWarning, band.lowerCapacity).display, "25");
  assert.equal(scoreAt(tieAtWarning, band.lowerCapacity - 1).display, "25.1");
  assert.equal(scoreAt(tieAtWarning, band.upperCapacity).display, "25");
  assert.equal(scoreAt(tieAtWarning, band.upperCapacity + 1).display, "24.9");

  // Also check a fractional half-up tie where compacting falls back to direct scoring.
  const fractionalTie = {
    items: [
      { kind: "tool", tokens: 0.1, loaded: true },
      { kind: "skill", tokens: 0.2, loaded: true },
    ],
    totalContext: 10,
    multiplier: 0.1,
  };
  assert.equal(calculateLoadScore(fractionalTie).display, "1.2");
  const fracBand = calculateScoreDisplayCapacityBand(fractionalTie);
  assert.equal(fracBand.status, "bounded");
  assert.equal(scoreAt(fractionalTie, fracBand.lowerCapacity).display, "1.2");
  assert.equal(scoreAt(fractionalTie, fracBand.upperCapacity).display, "1.2");
  assert.notEqual(
    scoreAt(fractionalTie, fracBand.lowerCapacity - 1).display,
    "1.2",
  );
  assert.notEqual(
    scoreAt(fractionalTie, fracBand.upperCapacity + 1).display,
    "1.2",
  );
});

test("preserves domains for zero free space, residents, hidden definitions, retained text, multipliers, and unknown context", () => {
  // Zero free space with hidden resident tool carrying explicit residentTokens (itemCount === 0)
  const hiddenResidentOnly = {
    items: [
      {
        kind: "tool",
        tokens: 900,
        loaded: true,
        resident: true,
        definitionInContext: false,
        residentTokens: 250,
      },
    ],
    freeContext: 0,
  };
  const hiddenDirect = calculateLoadScore(hiddenResidentOnly);
  assert.equal(hiddenDirect.itemCount, 0);
  assert.equal(hiddenDirect.tokensUsed, 0);
  assert.equal(hiddenDirect.contextCapacity, 250);
  assert.equal(hiddenDirect.display, "0");
  assert.deepEqual(
    prepareLoadScoreCapacity(hiddenResidentOnly).current,
    hiddenDirect,
  );
  assert.ok(
    calculateFirstWarningCapacities(hiddenResidentOnly).every(
      (r) => r.status === "possible" && r.availableContext === 0,
    ),
  );
  assert.deepEqual(calculateScoreDisplayCapacityBand(hiddenResidentOnly), {
    status: "unbounded",
    display: "0",
    lowerCapacity: 1,
    upperCapacity: null,
  });

  // Mixed residents, retained text, hidden definition, custom multiplier
  const mixed = {
    items: [
      {
        kind: "tool",
        tokens: 80,
        loaded: false,
        resident: true,
        residentTokens: 240,
      },
      { kind: "skill", tokens: 500, loaded: false, inContext: true },
      { kind: "tool", tokens: 200, loaded: true, definitionInContext: false },
      { kind: "tool", tokens: 300, loaded: true, inContext: false },
    ],
    freeContext: 900,
    residentTokens: 300,
    residentCount: 2,
    multiplier: 2,
  };
  const mixedBand = calculateScoreDisplayCapacityBand(mixed);
  assert.equal(mixedBand.status, "bounded");
  assert.equal(
    scoreAt(mixed, mixedBand.lowerCapacity).display,
    mixedBand.display,
  );
  assert.equal(
    scoreAt(mixed, mixedBand.upperCapacity).display,
    mixedBand.display,
  );
  assert.notEqual(
    scoreAt(mixed, mixedBand.lowerCapacity - 1).display,
    mixedBand.display,
  );
  assert.notEqual(
    scoreAt(mixed, mixedBand.upperCapacity + 1).display,
    mixedBand.display,
  );

  for (const w of calculateFirstWarningCapacities(mixed)) {
    assert.equal(w.status, "possible");
    assert.ok(Number(scoreAt(mixed, w.availableContext).display) < w.threshold);
    if (w.availableContext > 0) {
      assert.ok(
        Number(scoreAt(mixed, w.availableContext - 1).display) >= w.threshold,
      );
    }
  }

  // Zero free space with no resident items -> unknown at 0, starts search at 1
  const emptyZero = { items: [], freeContext: 0 };
  assert.ok(
    calculateFirstWarningCapacities(emptyZero).every(
      (r) => r.status === "possible" && r.availableContext === 1,
    ),
  );
  assert.deepEqual(calculateScoreDisplayCapacityBand(emptyZero), {
    status: "no-whole-capacity",
    display: "unknown",
    lowerCapacity: null,
    upperCapacity: null,
  });

  // Unknown context (no totalContext or freeContext)
  const unknown = { items: loadedTools(3, 100) };
  assert.ok(
    calculateFirstWarningCapacities(unknown).every(
      (r) => r.status === "unknown" && r.availableContext === null,
    ),
  );
  assert.deepEqual(calculateScoreDisplayCapacityBand(unknown), {
    status: "unknown-capacity",
    display: "unknown",
    lowerCapacity: null,
    upperCapacity: null,
  });

  // Zero multiplier
  const zeroMult = {
    items: mixed.items,
    freeContext: 0,
    residentTokens: 300,
    residentCount: 2,
    multiplier: 0,
  };
  assert.ok(
    calculateFirstWarningCapacities(zeroMult).every(
      (r) => r.status === "possible" && r.availableContext === 0,
    ),
  );
  assert.equal(calculateScoreDisplayCapacityBand(zeroMult).status, "unbounded");
});

test("falls back cleanly for large integer sums and preserves validation errors", () => {
  const huge = {
    items: [
      { kind: "tool", tokens: Number.MAX_SAFE_INTEGER, loaded: true },
      { kind: "tool", tokens: Number.MAX_SAFE_INTEGER, loaded: true },
    ],
    totalContext: Number.MAX_SAFE_INTEGER,
  };
  const direct = calculateLoadScore(huge);
  const prepared = prepareLoadScoreCapacity(huge);
  assert.deepEqual(prepared.current, direct);
  assert.deepEqual(
    prepared.scoreAt(Number.MAX_SAFE_INTEGER - 1),
    scoreAt(huge, Number.MAX_SAFE_INTEGER - 1),
  );

  const invalidCases = [
    { items: [], residentTokens: 10 },
    { items: [], residentCount: 2 },
    { items: [], residentTokens: 10, residentCount: 0 },
    { items: [{ kind: "tool", tokens: -1, loaded: true }], totalContext: 100 },
    { items: [{ kind: "tool", tokens: NaN, loaded: true }], totalContext: 100 },
    {
      items: [
        {
          kind: "tool",
          tokens: 10,
          loaded: true,
          resident: true,
          residentTokens: -5,
        },
      ],
      freeContext: 100,
    },
    { items: loadedTools(1, 10), totalContext: 100, multiplier: -1 },
    { items: loadedTools(1, 10), totalContext: 100, multiplier: NaN },
  ];

  for (const invalid of invalidCases) {
    assert.throws(() => calculateLoadScore(invalid), RangeError);
    assert.throws(() => calculateFirstWarningCapacities(invalid), RangeError);
    assert.throws(() => calculateScoreDisplayCapacityBand(invalid), RangeError);
  }
});

test("visits a large mixed item array only once per capacity search", () => {
  const count = 2000;
  const rawItems = Array.from({ length: count }, (_, index) => {
    const mode = index % 5;
    if (mode === 0) {
      return {
        kind: "tool",
        tokens: 120 + (index % 30),
        loaded: true,
        resident: true,
        residentTokens: 100 + (index % 20),
      };
    }
    if (mode === 1) {
      return {
        kind: "skill",
        tokens: 80 + (index % 15),
        loaded: false,
        inContext: true,
      };
    }
    if (mode === 2) {
      return {
        kind: "tool",
        tokens: 500,
        loaded: true,
        definitionInContext: false,
      };
    }
    if (mode === 3) {
      return { kind: "tool", tokens: 60 + (index % 10), loaded: true };
    }
    return { kind: "skill", tokens: 200, loaded: false };
  });

  const warningTracked = withAccessCounter(rawItems);
  const warningInput = {
    items: warningTracked.items,
    freeContext: 250_000,
    residentTokens: 500,
    residentCount: 3,
    multiplier: 3,
  };
  const warnings = calculateFirstWarningCapacities(warningInput);
  assert.equal(warningTracked.getElementReads(), count);
  for (const w of warnings) {
    if (w.status === "possible") {
      assert.ok(
        Number(
          scoreAt({ ...warningInput, items: rawItems }, w.availableContext)
            .display,
        ) < w.threshold,
      );
      if (w.availableContext > 0) {
        assert.ok(
          Number(
            scoreAt(
              { ...warningInput, items: rawItems },
              w.availableContext - 1,
            ).display,
          ) >= w.threshold,
        );
      }
    }
  }

  const bandTracked = withAccessCounter(rawItems);
  const bandInput = {
    items: bandTracked.items,
    freeContext: 250_000,
    residentTokens: 500,
    residentCount: 3,
    multiplier: 3,
  };
  const band = calculateScoreDisplayCapacityBand(bandInput);
  assert.equal(bandTracked.getElementReads(), count);
  assert.equal(band.status, "bounded");
  assert.equal(
    scoreAt({ ...bandInput, items: rawItems }, band.lowerCapacity).display,
    band.display,
  );
  assert.equal(
    scoreAt({ ...bandInput, items: rawItems }, band.upperCapacity).display,
    band.display,
  );
  assert.notEqual(
    scoreAt({ ...bandInput, items: rawItems }, band.lowerCapacity - 1).display,
    band.display,
  );
  assert.notEqual(
    scoreAt({ ...bandInput, items: rawItems }, band.upperCapacity + 1).display,
    band.display,
  );
});
