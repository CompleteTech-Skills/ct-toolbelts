import assert from "node:assert/strict";
import test from "node:test";
import { estimateJsonEscapeDeliveryCost } from "../packages/core/src/estimate-json-escape-delivery-cost.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

test("pairs mixed literal and escaped non-ASCII text and supplementary characters", () => {
  const mixedLiteral = '{"name":"café \\u00e9","desc":"😀"}';
  const mixedEscaped = '{"name":"caf\\u00e9 \\u00e9","desc":"\\uD83D\\uDE00"}';
  const keyLiteral = '{"é":"ok"}';
  const keyEscaped = '{"\\u00e9":"ok"}';

  const result = estimateJsonEscapeDeliveryCost([
    {
      source: "synthetic:alpha",
      id: "tool-key",
      revision: "v1",
      encoding: "escaped",
      json: keyEscaped,
    },
    {
      source: "synthetic:alpha",
      id: "tool-mixed",
      revision: "v1",
      encoding: "literal",
      json: mixedLiteral,
    },
    {
      source: "synthetic:alpha",
      id: "tool-key",
      revision: "v1",
      encoding: "literal",
      json: keyLiteral,
    },
    {
      source: "synthetic:alpha",
      id: "tool-mixed",
      revision: "v1",
      encoding: "escaped",
      json: mixedEscaped,
    },
  ]);

  assert.equal(result.estimateBasis, "estimate-only");
  assert.deepEqual(
    result.pairs.map((p) => [p.source, p.id, p.revision, p.status]),
    [
      ["synthetic:alpha", "tool-key", "v1", "paired"],
      ["synthetic:alpha", "tool-mixed", "v1", "paired"],
    ],
  );

  const keyPair = result.pairs[0];
  assert.equal(keyPair.literalCodePoints, 10);
  assert.equal(keyPair.escapedCodePoints, 15);
  assert.equal(keyPair.codePointDifference, 5);
  assert.equal(keyPair.literalEstimatedTokens, estimateItemSize(keyLiteral));
  assert.equal(keyPair.escapedEstimatedTokens, estimateItemSize(keyEscaped));
  assert.equal(
    keyPair.estimatedTokenDifference,
    estimateItemSize(keyEscaped) - estimateItemSize(keyLiteral),
  );
  assert.equal(keyPair.estimateBasis, "estimate-only");

  // Supplementary character 😀 is 1 Unicode code point (2 UTF-16 code units).
  const mixedPair = result.pairs[1];
  assert.equal(mixedPair.literalCodePoints, 33);
  assert.equal(mixedPair.escapedCodePoints, 49);
  assert.equal(mixedPair.codePointDifference, 16);
  assert.equal(
    mixedPair.literalEstimatedTokens,
    estimateItemSize(mixedLiteral),
  );
  assert.equal(
    mixedPair.escapedEstimatedTokens,
    estimateItemSize(mixedEscaped),
  );
  assert.equal(mixedPair.estimatedTokenDifference, 4);

  assert.deepEqual(result.totals, {
    pairedCount: 2,
    missingCounterpartCount: 0,
    literalCodePoints: 43,
    escapedCodePoints: 64,
    codePointDifference: 21,
    literalEstimatedTokens:
      estimateItemSize(keyLiteral) + estimateItemSize(mixedLiteral),
    escapedEstimatedTokens:
      estimateItemSize(keyEscaped) + estimateItemSize(mixedEscaped),
    estimatedTokenDifference:
      estimateItemSize(keyEscaped) -
      estimateItemSize(keyLiteral) +
      (estimateItemSize(mixedEscaped) - estimateItemSize(mixedLiteral)),
  });

  // Never echoes source JSON text or invents measured token fields.
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("café"), false);
  assert.equal(serialized.includes("measuredTokens"), false);
});

test("handles repeated backslashes and equal rounded sizes", () => {
  // Both decode to {"path":"a\\b"} (two backslashes between a and b).
  const backslashLiteral = '{"path":"a\\\\\\\\b"}';
  const backslashEscaped = '{"path":"a\\u005c\\u005cb"}';
  // Solidus escape adds 1 code point (11 -> 12) without changing ceil(n/4) = 3.
  const solidusLiteral = '{"p":"a/b"}';
  const solidusEscaped = '{"p":"a\\/b"}';

  const result = estimateJsonEscapeDeliveryCost([
    {
      source: "synthetic:bs",
      id: "backslash",
      revision: "r1",
      encoding: "literal",
      json: backslashLiteral,
    },
    {
      source: "synthetic:bs",
      id: "backslash",
      revision: "r1",
      encoding: "escaped",
      json: backslashEscaped,
    },
    {
      source: "synthetic:bs",
      id: "equal-rounded",
      revision: "r1",
      encoding: "literal",
      json: solidusLiteral,
    },
    {
      source: "synthetic:bs",
      id: "equal-rounded",
      revision: "r1",
      encoding: "escaped",
      json: solidusEscaped,
    },
  ]);

  const bsPair = result.pairs[0];
  assert.equal(bsPair.status, "paired");
  assert.equal(bsPair.codePointDifference, 8);
  assert.equal(
    bsPair.estimatedTokenDifference,
    estimateItemSize(backslashEscaped) - estimateItemSize(backslashLiteral),
  );

  const roundedPair = result.pairs[1];
  assert.equal(roundedPair.status, "paired");
  assert.equal(roundedPair.literalCodePoints, 11);
  assert.equal(roundedPair.escapedCodePoints, 12);
  assert.equal(roundedPair.codePointDifference, 1);
  assert.equal(roundedPair.literalEstimatedTokens, 3);
  assert.equal(roundedPair.escapedEstimatedTokens, 3);
  assert.equal(roundedPair.estimatedTokenDifference, 0);
});

test("reports missing counterparts separately and excludes them from paired totals", () => {
  const onlyLiteral = '{"t":"é"}';
  const onlyEscaped = '{"t":"\\u00e9"}';
  const pairedLiteral = '{"p":"a/b"}';
  const pairedEscaped = '{"p":"a\\/b"}';

  const result = estimateJsonEscapeDeliveryCost([
    {
      source: "synthetic:s",
      id: "a-only-lit",
      revision: "r1",
      encoding: "literal",
      json: onlyLiteral,
    },
    {
      source: "synthetic:s",
      id: "b-only-esc",
      revision: "r1",
      encoding: "escaped",
      json: onlyEscaped,
    },
    {
      source: "synthetic:s",
      id: "c-paired",
      revision: "r1",
      encoding: "literal",
      json: pairedLiteral,
    },
    {
      source: "synthetic:s",
      id: "c-paired",
      revision: "r1",
      encoding: "escaped",
      json: pairedEscaped,
    },
    {
      source: "synthetic:s",
      id: "c-paired",
      revision: "r2",
      encoding: "literal",
      json: onlyLiteral,
    },
  ]);

  assert.deepEqual(
    result.pairs.map((p) => [p.id, p.revision, p.status]),
    [
      ["a-only-lit", "r1", "missing-escaped"],
      ["b-only-esc", "r1", "missing-literal"],
      ["c-paired", "r1", "paired"],
      ["c-paired", "r2", "missing-escaped"],
    ],
  );
  assert.equal(result.pairs[0].literalCodePoints, 9);
  assert.equal(result.pairs[0].escapedCodePoints, null);
  assert.equal(result.pairs[0].codePointDifference, null);
  assert.equal(result.pairs[0].estimatedTokenDifference, null);

  assert.equal(result.pairs[1].literalCodePoints, null);
  assert.equal(result.pairs[1].escapedCodePoints, 14);
  assert.equal(result.pairs[1].codePointDifference, null);
  assert.equal(result.pairs[1].estimatedTokenDifference, null);

  assert.deepEqual(result.totals, {
    pairedCount: 1,
    missingCounterpartCount: 3,
    literalCodePoints: 11,
    escapedCodePoints: 12,
    codePointDifference: 1,
    literalEstimatedTokens: 3,
    escapedEstimatedTokens: 3,
    estimatedTokenDifference: 0,
  });
});

test("rejects mismatched definitions, repeated backslash confusion, key reordering, and indentation differences", () => {
  // Decoded values differ.
  assert.throws(
    () =>
      estimateJsonEscapeDeliveryCost([
        {
          source: "synthetic:s",
          id: "t",
          revision: "r1",
          encoding: "literal",
          json: '{"a":"é"}',
        },
        {
          source: "synthetic:s",
          id: "t",
          revision: "r1",
          encoding: "escaped",
          json: '{"a":"è"}',
        },
      ]),
    /decode to the same JSON value/,
  );

  // Literal backslash + "u00e9" is NOT the same decoded string as escaped "\u00e9".
  assert.throws(
    () =>
      estimateJsonEscapeDeliveryCost([
        {
          source: "synthetic:s",
          id: "bs-mismatch",
          revision: "r1",
          encoding: "literal",
          json: '{"a":"\\\\u00e9"}',
        },
        {
          source: "synthetic:s",
          id: "bs-mismatch",
          revision: "r1",
          encoding: "escaped",
          json: '{"a":"\\u00e9"}',
        },
      ]),
    /decode to the same JSON value/,
  );

  // Same canonical definition, different key order.
  assert.throws(
    () =>
      estimateJsonEscapeDeliveryCost([
        {
          source: "synthetic:s",
          id: "reordered",
          revision: "r1",
          encoding: "literal",
          json: '{"a":"é","b":"x"}',
        },
        {
          source: "synthetic:s",
          id: "reordered",
          revision: "r1",
          encoding: "escaped",
          json: '{"b":"x","a":"\\u00e9"}',
        },
      ]),
    /key order and structure/,
  );

  // Same canonical definition and key order, different indentation/layout.
  assert.throws(
    () =>
      estimateJsonEscapeDeliveryCost([
        {
          source: "synthetic:s",
          id: "indented",
          revision: "r1",
          encoding: "literal",
          json: '{"a":"é"}',
        },
        {
          source: "synthetic:s",
          id: "indented",
          revision: "r1",
          encoding: "escaped",
          json: '{\n  "a": "\\u00e9"\n}',
        },
      ]),
    /same layout outside strings; compare indentation separately/,
  );

  // Same canonical definition, different numeric literal layout (1 vs 1.0).
  assert.throws(
    () =>
      estimateJsonEscapeDeliveryCost([
        {
          source: "synthetic:s",
          id: "num-layout",
          revision: "r1",
          encoding: "literal",
          json: '{"n":1}',
        },
        {
          source: "synthetic:s",
          id: "num-layout",
          revision: "r1",
          encoding: "escaped",
          json: '{"n":1.0}',
        },
      ]),
    /same layout outside strings; compare indentation separately/,
  );
});

test("rejects malformed inputs and duplicate counterparts", () => {
  assert.throws(
    () => estimateJsonEscapeDeliveryCost(/** @type {any} */ (null)),
    /Entries must be an array/,
  );
  assert.throws(
    () =>
      estimateJsonEscapeDeliveryCost([
        {
          source: " ",
          id: "t",
          revision: "r1",
          encoding: "literal",
          json: "{}",
        },
      ]),
    /Entry source must be a non-empty string/,
  );
  assert.throws(
    () =>
      estimateJsonEscapeDeliveryCost([
        {
          source: "s",
          id: "t",
          revision: "r1",
          encoding: /** @type {any} */ ("compact"),
          json: "{}",
        },
      ]),
    /Entry encoding must be literal or escaped/,
  );
  assert.throws(
    () =>
      estimateJsonEscapeDeliveryCost([
        {
          source: "s",
          id: "t",
          revision: "r1",
          encoding: "literal",
          json: "{not-json",
        },
      ]),
    /valid JSON/,
  );
  assert.throws(
    () =>
      estimateJsonEscapeDeliveryCost([
        {
          source: "s",
          id: "t",
          revision: "r1",
          encoding: "literal",
          json: '{"a":"x"}',
        },
        {
          source: "s",
          id: "t",
          revision: "r1",
          encoding: "literal",
          json: '{"a":"x"}',
        },
      ]),
    /Duplicate literal entry/,
  );
});
