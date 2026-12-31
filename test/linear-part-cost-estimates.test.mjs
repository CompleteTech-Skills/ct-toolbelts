import test from "node:test";
import assert from "node:assert/strict";
import { usagePartRoundingAttribution } from "../packages/core/src/usage-part-rounding-attribution.ts";

const codePoints = (text) => Array.from(text).length;
const estimate = (length) => Math.ceil(length / 4);

function allOrders(parts) {
  if (parts.length === 0) return [[]];
  return parts.flatMap((part, index) =>
    allOrders(parts.filter((_, other) => other !== index)).map((tail) => [
      part,
      ...tail,
    ]),
  );
}

function bruteForceBounds(summary, parts) {
  const unique = [];
  const seen = new Map();
  for (const part of parts) {
    if (seen.has(part.name)) continue;
    seen.set(part.name, part.text);
    unique.push(part);
  }
  const observed = new Map(unique.map(({ name }) => [name, []]));
  const summaryLen = codePoints(summary);
  for (const order of allOrders(unique)) {
    let runningLen = summaryLen;
    let prevTokens = estimate(runningLen);
    for (const part of order) {
      runningLen += codePoints(part.text);
      const nextTokens = estimate(runningLen);
      observed.get(part.name).push(nextTokens - prevTokens);
      prevTokens = nextTokens;
    }
  }
  return {
    summaryEstimatedTokens: estimate(summaryLen),
    parts: unique.map(({ name }) => {
      const increases = observed.get(name);
      return {
        name,
        minimumMarginalEstimatedTokens: Math.min(...increases),
        maximumMarginalEstimatedTokens: Math.max(...increases),
      };
    }),
  };
}

test("matches all reading orders for small fixtures including emoji and empty parts", () => {
  const fixtures = [
    { summary: "", parts: [] },
    { summary: "", parts: [{ name: "empty", text: "" }] },
    { summary: "a", parts: [{ name: "empty", text: "" }] },
    {
      summary: "😀",
      parts: [
        { name: "two", text: "xy" },
        { name: "empty", text: "" },
        { name: "pair", text: "😀" },
      ],
    },
    {
      summary: "ab",
      parts: [
        { name: "r1", text: "a" },
        { name: "r2", text: "bc" },
        { name: "r3", text: "😀😀😀" },
        { name: "r0", text: "defg" },
      ],
    },
    {
      summary: "abc",
      parts: [
        { name: "first", text: "aa" },
        { name: "second", text: "bb" },
        { name: "third", text: "c" },
        { name: "fourth", text: "" },
        { name: "fifth", text: "😀😀😀😀" },
      ],
    },
  ];

  for (const fixture of fixtures) {
    assert.deepEqual(
      usagePartRoundingAttribution(fixture),
      bruteForceBounds(fixture.summary, fixture.parts),
    );
  }
});

test("preserves first occurrence order and duplicate identity rules", () => {
  const result = usagePartRoundingAttribution({
    summary: "a",
    parts: [
      { name: "first", text: "bb" },
      { name: "second", text: "😀" },
      { name: "first", text: "bb" },
      { name: "third", text: "" },
      { name: "fourth", text: "bb" },
    ],
  });

  assert.deepEqual(result, {
    summaryEstimatedTokens: 1,
    parts: [
      {
        name: "first",
        minimumMarginalEstimatedTokens: 0,
        maximumMarginalEstimatedTokens: 1,
      },
      {
        name: "second",
        minimumMarginalEstimatedTokens: 0,
        maximumMarginalEstimatedTokens: 0,
      },
      {
        name: "third",
        minimumMarginalEstimatedTokens: 0,
        maximumMarginalEstimatedTokens: 0,
      },
      {
        name: "fourth",
        minimumMarginalEstimatedTokens: 0,
        maximumMarginalEstimatedTokens: 1,
      },
    ],
  });

  assert.throws(
    () =>
      usagePartRoundingAttribution({
        summary: "a",
        parts: [
          { name: "dup", text: "xy" },
          { name: "dup", text: "xz" },
        ],
      }),
    TypeError,
  );
});

test("handles thousands of mixed-length parts including empty parts with linear access", () => {
  const makeFixture = (count) => {
    const parts = [];
    for (let i = 0; i < count; i += 1) {
      const bucket = i % 6;
      const text =
        bucket === 0
          ? ""
          : bucket === 1
            ? "a"
            : bucket === 2
              ? "😀😀"
              : bucket === 3
                ? "abc"
                : bucket === 4
                  ? "abcd"
                  : "a".repeat(9);
      parts.push({ name: `ref-${i}`, text });
    }
    return parts;
  };

  for (const count of [2000, 5000]) {
    const parts = makeFixture(count);
    let partReads = 0;
    const trackedParts = parts.map((part) => ({
      get name() {
        partReads += 1;
        return part.name;
      },
      get text() {
        partReads += 1;
        return part.text;
      },
    }));

    const result = usagePartRoundingAttribution({
      summary: "s",
      parts: trackedParts,
    });

    assert.equal(result.summaryEstimatedTokens, 1);
    assert.equal(result.parts.length, count);
    // Each part's name and text are read only a bounded constant number of times.
    assert.equal(partReads / count <= 8, true);

    for (let i = 0; i < count; i += 1) {
      const bucket = i % 6;
      const entry = result.parts[i];
      assert.equal(entry.name, `ref-${i}`);
      if (bucket === 0) {
        assert.equal(entry.minimumMarginalEstimatedTokens, 0);
        assert.equal(entry.maximumMarginalEstimatedTokens, 0);
      } else if (bucket === 4) {
        assert.equal(entry.minimumMarginalEstimatedTokens, 1);
        assert.equal(entry.maximumMarginalEstimatedTokens, 1);
      } else if (bucket === 5) {
        assert.equal(entry.minimumMarginalEstimatedTokens, 2);
        assert.equal(entry.maximumMarginalEstimatedTokens, 3);
      } else {
        assert.equal(entry.minimumMarginalEstimatedTokens, 0);
        assert.equal(entry.maximumMarginalEstimatedTokens, 1);
      }
    }
  }
});

test("handles single-remainder parity groups analytically at scale", () => {
  const count = 4000;
  // Summary length 0, all parts have remainder 2 (two code points each).
  // Reachable remainders before any part are only {0, 2}.
  // Adding remainder 2 from 0 gives +1 token; from 2 gives +0 tokens.
  const parts = Array.from({ length: count }, (_, i) => ({
    name: `even-${i}`,
    text: i % 2 === 0 ? "ab" : "😀😀",
  }));

  const result = usagePartRoundingAttribution({ summary: "", parts });
  assert.equal(result.summaryEstimatedTokens, 0);
  assert.equal(result.parts.length, count);
  for (const entry of result.parts) {
    assert.equal(entry.minimumMarginalEstimatedTokens, 0);
    assert.equal(entry.maximumMarginalEstimatedTokens, 1);
  }

  // Only one non-zero remainder part of length 1, all others empty or length 4.
  // Summary length 3: unique part always sees remainder 3 -> ceil(4/4) - ceil(3/4) = 0.
  const singleRemainderParts = Array.from({ length: count }, (_, i) => ({
    name: `fixed-${i}`,
    text: i === 2000 ? "z" : i % 2 === 0 ? "" : "wxyz",
  }));
  const fixedResult = usagePartRoundingAttribution({
    summary: "abc",
    parts: singleRemainderParts,
  });
  assert.equal(fixedResult.summaryEstimatedTokens, 1);
  assert.equal(fixedResult.parts[2000].minimumMarginalEstimatedTokens, 0);
  assert.equal(fixedResult.parts[2000].maximumMarginalEstimatedTokens, 0);
  assert.equal(fixedResult.parts[0].minimumMarginalEstimatedTokens, 0);
  assert.equal(fixedResult.parts[0].maximumMarginalEstimatedTokens, 0);
  assert.equal(fixedResult.parts[1].minimumMarginalEstimatedTokens, 1);
  assert.equal(fixedResult.parts[1].maximumMarginalEstimatedTokens, 1);
});

test("demonstrates linear scaling of prefix/suffix work via access ratio", () => {
  const measureAccesses = (count) => {
    let nameReads = 0;
    let textReads = 0;
    const parts = Array.from({ length: count }, (_, i) => {
      const name = `p-${i}`;
      const text = i % 3 === 0 ? "" : "a".repeat((i % 4) + 1);
      return {
        get name() {
          nameReads += 1;
          return name;
        },
        get text() {
          textReads += 1;
          return text;
        },
      };
    });
    const out = usagePartRoundingAttribution({ summary: "hi", parts });
    assert.equal(out.parts.length, count);
    return { nameReads, textReads };
  };

  const small = measureAccesses(1000);
  const large = measureAccesses(10000);
  assert.equal(large.nameReads / small.nameReads, 10);
  assert.equal(large.textReads / small.textReads, 10);
});
