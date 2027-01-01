import assert from "node:assert/strict";
import test from "node:test";
import { compareItemEstimates } from "../packages/core/src/item-estimate-comparison.ts";

const instructions = "Check every link 🧭";
const lookup = "find";
const definition = `${lookup}(query: string)`;

// Synthetic readings exercise the comparison arithmetic only.
function reading(id, context, source, measuredTokens) {
  return { id, context, source: `synthetic-${source}`, measuredTokens };
}

test("repeated deliveries keep the results and totals of separate comparisons", () => {
  const observations = [
    reading("guide", instructions, "a", 0),
    reading("search", definition, "a", null),
    reading("search", lookup, "a", 3),
    reading("guide", instructions, "b", 8),
    reading("search", definition, "b", 4),
    reading("copy", instructions, "a"),
    reading("search", lookup, "b", 0),
    reading("search", definition, "b", 7),
    reading("empty", "", "a", -0),
    reading("empty", "", "b", 2),
  ];
  const singles = observations.map((row) => compareItemEstimates([row]));
  const sampleCount = singles.reduce((sum, row) => sum + row.sampleCount, 0);
  const totalAbsoluteError = singles.reduce(
    (sum, row) => sum + row.totalAbsoluteError,
    0,
  );

  const result = compareItemEstimates(observations);
  assert.deepEqual(result, {
    items: singles.flatMap((row) => row.items),
    sampleCount,
    unknownCount: observations.length - sampleCount,
    totalAbsoluteError,
    meanAbsoluteError: totalAbsoluteError / sampleCount,
  });
  assert.deepEqual(
    result.items.map((item) => item.signedError),
    [5, null, -2, -3, 1, null, 1, -2, 0, -2],
  );
  const output = JSON.stringify(result);
  for (const text of [instructions, definition, lookup]) {
    assert.equal(output.includes(text), false);
  }
});

// estimateItemSize iterates its string once, even when it yields no code points.
function countScans(run) {
  const original = String.prototype[Symbol.iterator];
  const scans = new Map();
  try {
    String.prototype[Symbol.iterator] = function () {
      scans.set(this, (scans.get(this) ?? 0) + 1);
      return original.call(this);
    };
    run();
    return scans;
  } finally {
    String.prototype[Symbol.iterator] = original;
  }
}

test("each call scans each exact string once across ids and sources", () => {
  const texts = [
    instructions,
    definition,
    lookup,
    "",
    "café",
    "cafe\u0301",
    "abc🧭",
    "abcde",
  ];
  const observations = [];
  for (let pass = 0; pass < 16; pass++) {
    const measuredTokens = pass === 0 ? null : pass;
    for (const text of texts) {
      observations.push(reading(`item-${pass}`, text, pass, measuredTokens));
    }
  }

  const separate = countScans(() => {
    for (const row of observations) compareItemEstimates([row]);
  });
  assert.deepEqual(separate, new Map(texts.map((text) => [text, 16])));

  const once = new Map(texts.map((text) => [text, 1]));
  for (let call = 0; call < 2; call++) {
    assert.deepEqual(
      countScans(() => compareItemEstimates(observations)),
      once,
    );
  }
});

test("matching ids, UTF-16 lengths or normalized text do not conflate estimates", () => {
  const rows = ["abc🧭", "abcde", "café", "cafe\u0301"].map((text) =>
    reading("same", text, "a", 0),
  );
  assert.deepEqual(
    compareItemEstimates(rows).items.map((item) => item.estimatedTokens),
    [1, 2, 1, 2],
  );
});

test("repeated text still triggers validation and overflow without disclosing it", () => {
  const zero = reading("guide", instructions, "b", 0);
  for (const [row, errorType] of [
    [{ ...zero, id: "" }, TypeError],
    [{ ...zero, source: "" }, TypeError],
    [{ ...zero, measuredTokens: -1 }, RangeError],
  ]) {
    assert.throws(
      () => compareItemEstimates([zero, row]),
      (error) => {
        assert.ok(error instanceof errorType);
        assert.equal(error.message.includes(instructions), false);
        return true;
      },
    );
  }

  const first = reading("guide", instructions, "a", Number.MAX_SAFE_INTEGER);
  assert.equal(
    compareItemEstimates([first, zero]).totalAbsoluteError,
    Number.MAX_SAFE_INTEGER,
  );
  assert.throws(() => compareItemEstimates([first, zero, zero]), {
    name: "RangeError",
    message: "Aggregate absolute error exceeds safe integer precision",
  });
});
