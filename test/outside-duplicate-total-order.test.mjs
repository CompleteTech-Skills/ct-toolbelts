import test from "node:test";
import assert from "node:assert/strict";
import {
  compareDuplicateOtherItemSizes,
  duplicateOtherItemSizeRangeSection,
  withDuplicateOtherItemSizeRangeSection,
} from "../packages/picker/src/other-items-duplicate-size-range.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const report = (items) => ({ supported: true, items });
const item = (kind, name, tokens) => ({ kind, name, tokens });

function html(result) {
  return renderNodes([duplicateOtherItemSizeRangeSection(result)]);
}

function permutations(values) {
  if (values.length <= 1) return [values.slice()];
  const result = [];
  for (let i = 0; i < values.length; i += 1) {
    const rest = values.slice(0, i).concat(values.slice(i + 1));
    for (const tail of permutations(rest)) {
      result.push([values[i], ...tail]);
    }
  }
  return result;
}

// Independent decimal summation using base-10 string scaling to BigInt.
function sumDecimalFixtures(decimalStrings) {
  const parsed = decimalStrings.map((text) => {
    const [mantissa, expText = "0"] = text.toLowerCase().split("e");
    const [whole, frac = ""] = mantissa.split(".");
    return {
      digits: BigInt(whole + frac),
      scale: frac.length - Number(expText),
    };
  });
  const maxScale = parsed.reduce((max, p) => Math.max(max, p.scale), 0);
  const totalDigits = parsed.reduce(
    (acc, p) => acc + p.digits * 10n ** BigInt(maxScale - p.scale),
    0n,
  );
  if (maxScale <= 0) {
    return Number((totalDigits * 10n ** BigInt(-maxScale)).toString());
  }
  const raw = totalDigits.toString().padStart(maxScale + 1, "0");
  const splitAt = raw.length - maxScale;
  return Number(`${raw.slice(0, splitAt)}.${raw.slice(splitAt)}`);
}

function snapshot() {
  return {
    loaded: [{ id: "loaded", kind: "tool", name: "kept", tokens: 300 }],
    staying: [],
    warning: {
      score: "4",
      level: "good",
      label: "Good",
      symbol: "✓",
      message: "The load is small.",
      note: "Estimate.",
      confirm: "none",
    },
  };
}

test("fractional reading permutations produce identical totals matching decimal fixtures", () => {
  const fixtures = ["0.1", "0.2", "0.3", "0.4"];
  const expectedTotal = sumDecimalFixtures(fixtures);
  assert.equal(expectedTotal, 1);

  const items = fixtures.map((text) => item("tool", "dup", Number(text)));
  const allPerms = permutations(items);
  assert.equal(allPerms.length, 24);

  const baseline = report(allPerms[0]);
  for (const perm of allPerms) {
    const result = compareDuplicateOtherItemSizes(baseline, report(perm));
    assert.equal(result.supported, true);
    assert.equal(result.previousKnownTokens, expectedTotal);
    assert.equal(result.currentKnownTokens, expectedTotal);
    assert.equal(result.previousKnownReadings, 4);
    assert.equal(result.currentKnownReadings, 4);
    assert.equal(result.previousUnknownSizes, 0);
    assert.equal(result.currentUnknownSizes, 0);
    assert.equal(result.groups.length, 1);
    assert.equal(result.groups[0].minimumChangedKnownReadings, 0);
    assert.equal(result.groups[0].unchangedKnownReadings, 4);
    assert.equal(result.groups[0].added, 0);
    assert.equal(result.groups[0].removed, 0);
    assert.match(
      html(result),
      new RegExp(
        `estimated total is unchanged at about ${expectedTotal} tokens`,
      ),
    );
  }
});

test("non-integer fractional permutations match independently summed decimal total", () => {
  const fixtures = ["0.1", "0.2", "0.05", "0.35"];
  const expectedTotal = sumDecimalFixtures(fixtures);
  assert.equal(expectedTotal, 0.7);

  const baseItems = fixtures.map((text) => item("skill", "frac", Number(text)));
  for (const perm of permutations(baseItems)) {
    const result = compareDuplicateOtherItemSizes(
      report(baseItems),
      report(perm),
    );
    assert.equal(result.previousKnownTokens, expectedTotal);
    assert.equal(result.currentKnownTokens, expectedTotal);
    assert.equal(result.groups[0].minimumChangedKnownReadings, 0);
    assert.match(
      html(result),
      /estimated total is unchanged at about 0\.7 tokens/,
    );
  }
});

test("large and small values sum identically regardless of input order", () => {
  const fixtures = ["1e16", "1", "1"];
  const expectedTotal = sumDecimalFixtures(fixtures);
  assert.equal(expectedTotal, 10000000000000002);

  const items = fixtures.map((text) => item("tool", "mixed", Number(text)));
  const allPerms = permutations(items);

  for (const perm of allPerms) {
    const result = compareDuplicateOtherItemSizes(report(items), report(perm));
    assert.equal(result.supported, true);
    assert.equal(result.previousKnownTokens, expectedTotal);
    assert.equal(result.currentKnownTokens, expectedTotal);
    assert.equal(result.groups[0].minimumChangedKnownReadings, 0);
    assert.equal(result.groups[0].unchangedKnownReadings, 3);
    assert.match(
      html(result),
      /estimated total is unchanged at about 10000000000000002 tokens/,
    );
  }
});

test("extreme small and large readings preserve order-independent totals and detect real changes", () => {
  const fixtures = ["1e15", "0.1", "0.2", "1e-4"];
  const expectedTotal = sumDecimalFixtures(fixtures);
  const items = fixtures.map((text) => item("tool", "span", Number(text)));

  const results = permutations(items).map((perm) =>
    compareDuplicateOtherItemSizes(report(items), report(perm)),
  );
  for (const result of results) {
    assert.equal(result.previousKnownTokens, expectedTotal);
    assert.equal(result.currentKnownTokens, expectedTotal);
    assert.equal(result.groups[0].minimumChangedKnownReadings, 0);
  }
});

test("repeated names across kinds keep separate groups and order-independent totals", () => {
  const fixtures = [
    ["skill", "shared", "0.1"],
    ["skill", "shared", "0.2"],
    ["tool", "shared", "1e16"],
    ["tool", "shared", "1"],
    ["tool", "shared", "1"],
  ];
  const expectedTotal = sumDecimalFixtures(fixtures.map(([, , size]) => size));
  const items = fixtures.map(([kind, name, size]) =>
    item(kind, name, Number(size)),
  );

  const forward = compareDuplicateOtherItemSizes(report(items), report(items));
  const reversed = compareDuplicateOtherItemSizes(
    report(items),
    report([...items].reverse()),
  );
  const interleaved = compareDuplicateOtherItemSizes(
    report([items[2], items[0], items[3], items[1], items[4]]),
    report([items[4], items[1], items[2], items[0], items[3]]),
  );

  for (const result of [forward, reversed, interleaved]) {
    assert.equal(result.previousKnownTokens, expectedTotal);
    assert.equal(result.currentKnownTokens, expectedTotal);
    assert.equal(result.previousKnownReadings, 5);
    assert.equal(result.currentKnownReadings, 5);
    assert.deepEqual(
      result.groups.map((g) => ({
        kind: g.kind,
        name: g.name,
        unchanged: g.unchangedKnownReadings,
        changed: g.minimumChangedKnownReadings,
        added: g.added,
        removed: g.removed,
      })),
      [
        {
          kind: "skill",
          name: "shared",
          unchanged: 2,
          changed: 0,
          added: 0,
          removed: 0,
        },
        {
          kind: "tool",
          name: "shared",
          unchanged: 3,
          changed: 0,
          added: 0,
          removed: 0,
        },
      ],
    );
  }
});

test("preserves separate unknown counts and never infers missing sizes as zero", () => {
  const baseFixtures = ["1e16", "1", "1"];
  const expectedTotal = sumDecimalFixtures(baseFixtures);
  const items = [
    item("tool", "dup", Number("1e16")),
    item("tool", "dup", null),
    item("tool", "dup", 1),
    item("skill", "missing", null),
    item("tool", "dup", 1),
  ];

  const forward = compareDuplicateOtherItemSizes(report(items), report(items));
  const reordered = compareDuplicateOtherItemSizes(
    report(items),
    report([items[4], items[2], items[1], items[3], items[0]]),
  );

  for (const result of [forward, reordered]) {
    assert.equal(result.previousKnownTokens, expectedTotal);
    assert.equal(result.currentKnownTokens, expectedTotal);
    assert.equal(result.previousKnownReadings, 3);
    assert.equal(result.currentKnownReadings, 3);
    assert.equal(result.previousUnknownSizes, 2);
    assert.equal(result.currentUnknownSizes, 2);
    assert.equal(result.groups[0].minimumChangedKnownReadings, 0);
    assert.match(
      html(result),
      /known-size subtotal is unchanged at about 10000000000000002 tokens; unknown item sizes: 2 before, 2 now/,
    );
  }

  const allUnknown = compareDuplicateOtherItemSizes(
    report([item("tool", "u", null), item("skill", "u", null)]),
    report([item("skill", "u", null), item("tool", "u", null)]),
  );
  assert.equal(allUnknown.previousKnownTokens, 0);
  assert.equal(allUnknown.currentKnownTokens, 0);
  assert.equal(allUnknown.previousKnownReadings, 0);
  assert.equal(allUnknown.currentKnownReadings, 0);
  assert.equal(allUnknown.previousUnknownSizes, 2);
  assert.equal(allUnknown.currentUnknownSizes, 2);
  assert.match(
    html(allUnknown),
    /No known item sizes are available; unknown item sizes: 2 before, 2 now/,
  );
});

test("handles unsupported reports without changing reporting semantics", () => {
  const prevUnsupported = compareDuplicateOtherItemSizes(
    { supported: false, reason: "agent omits outside items" },
    report([item("tool", "x", 10)]),
  );
  assert.deepEqual(prevUnsupported, {
    supported: false,
    previousReason: "agent omits outside items",
    currentSupported: true,
  });
  assert.match(html(prevUnsupported), /reporting is unsupported/);

  const currUnsupported = compareDuplicateOtherItemSizes(
    report([item("tool", "x", 10)]),
    { supported: false, reason: "report dropped" },
  );
  assert.deepEqual(currUnsupported, {
    supported: false,
    previousReason: "report dropped",
    currentSupported: false,
  });
  assert.match(html(currUnsupported), /reporting is unsupported/);

  const bothUnsupported = compareDuplicateOtherItemSizes(
    { supported: false, reason: "first missing" },
    { supported: false, reason: "second missing" },
  );
  assert.deepEqual(bothUnsupported, {
    supported: false,
    previousReason: "first missing",
    currentSupported: false,
  });
});

test("rejects invalid token sizes without side effects", () => {
  for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () =>
        compareDuplicateOtherItemSizes(
          report([item("tool", "bad", bad)]),
          report([]),
        ),
      RangeError,
    );
  }
});

test("keeps inventory separate from Tool Belts load scores and unload controls", () => {
  const current = snapshot();
  const warningBefore = structuredClone(current.warning);
  const base = loadedItemsView(current);
  const scoreBefore = calculateLoadScore({
    items: current.loaded.map(({ kind, tokens }) => ({
      kind,
      tokens,
      loaded: true,
    })),
    totalContext: 10_000,
  });

  const result = compareDuplicateOtherItemSizes(
    report([
      item("tool", "ext", 1e16),
      item("tool", "ext", 1),
      item("tool", "ext", 1),
    ]),
    report([
      item("tool", "ext", 1),
      item("tool", "ext", 1),
      item("tool", "ext", 1e16),
    ]),
  );
  const view = withDuplicateOtherItemSizeRangeSection(base, result);
  const scoreAfter = calculateLoadScore({
    items: current.loaded.map(({ kind, tokens }) => ({
      kind,
      tokens,
      loaded: true,
    })),
    totalContext: 10_000,
  });

  assert.deepEqual(current.warning, warningBefore);
  assert.deepEqual(scoreAfter, scoreBefore);
  assert.deepEqual(view.body.slice(0, base.body.length), base.body);
  assert.deepEqual(
    view.body.flatMap((node) => renderNodes([node]).match(/>Unload</g) ?? []),
    [],
  );
  assert.match(
    renderNodes(view.body),
    /do not change the load score, and Tool Belts cannot unload them/,
  );
});
