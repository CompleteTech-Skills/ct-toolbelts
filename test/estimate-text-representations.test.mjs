import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import {
  estimateItemSize,
  estimateItemsSize,
} from "../packages/core/src/item-size.ts";

function withCodePointLength(text, length) {
  return `${"x".repeat(length - [...text].length)}${text}`;
}

function expectedEstimate(text) {
  return Math.ceil([...text].length / 4);
}

test("estimates visually similar Unicode and newline representations by code point", () => {
  const pairs = [
    {
      label: "composed and decomposed accent descriptions",
      kind: "skill",
      first: withCodePointLength("é", 4),
      second: withCodePointLength("e\u0301", 5),
    },
    {
      label: "variation selector instructions",
      kind: "skill",
      first: withCodePointLength("✈", 4),
      second: withCodePointLength("✈️", 5),
    },
    {
      label: "emoji sequence descriptions",
      kind: "tool",
      first: withCodePointLength("💻", 4),
      second: withCodePointLength("👩‍💻", 5),
    },
    {
      label: "LF and CRLF instructions",
      kind: "skill",
      first: withCodePointLength("\n", 4),
      second: withCodePointLength("\r\n", 5),
    },
  ];

  for (const [pairIndex, pair] of pairs.entries()) {
    const firstCount = [...pair.first].length;
    const secondCount = [...pair.second].length;
    assert.equal(firstCount, 4, pair.label);
    assert.equal(secondCount, 5, pair.label);
    assert.notEqual(
      expectedEstimate(pair.first),
      expectedEstimate(pair.second),
    );
    assert.equal(estimateItemSize(pair.first), expectedEstimate(pair.first));
    assert.equal(estimateItemSize(pair.second), expectedEstimate(pair.second));

    const firstId = `first-${pairIndex}`;
    const secondId = `second-${pairIndex}`;
    assert.equal(
      estimateItemsSize([
        { id: firstId, context: pair.first },
        { id: secondId, context: pair.second },
      ]),
      expectedEstimate(pair.first) + expectedEstimate(pair.second),
      pair.label,
    );

    const usage = contextUsage({
      events: [
        {
          kind: pair.kind,
          ...(pair.kind === "tool" ? { serverId: "synthetic" } : {}),
          name: firstId,
          event: "loaded",
          text: pair.first,
          textMode: "current",
          resident: true,
        },
        {
          kind: pair.kind,
          ...(pair.kind === "tool" ? { serverId: "synthetic" } : {}),
          name: secondId,
          event: "instructions-read",
          text: pair.second,
          textMode: "current",
          resident: true,
        },
      ],
    });
    assert.equal(usage.basis, "estimated", pair.label);
    assert.deepEqual(
      usage.items.map(({ name, tokens, residentTokens }) => ({
        name,
        tokens,
        residentTokens,
      })),
      [
        {
          name: firstId,
          tokens: expectedEstimate(pair.first),
          residentTokens: expectedEstimate(pair.first),
        },
        {
          name: secondId,
          tokens: expectedEstimate(pair.second),
          residentTokens: expectedEstimate(pair.second),
        },
      ],
      pair.label,
    );
  }

  const duplicateText = withCodePointLength("é", 4);
  assert.equal(
    estimateItemsSize([
      { id: "duplicate-a", context: duplicateText },
      { id: "duplicate-b", context: duplicateText },
    ]),
    2 * expectedEstimate(duplicateText),
  );
  const duplicateUsage = contextUsage({
    events: [
      {
        kind: "skill",
        name: "duplicate-a",
        event: "loaded",
        text: duplicateText,
        textMode: "current",
        resident: true,
      },
      {
        kind: "skill",
        name: "duplicate-b",
        event: "loaded",
        text: duplicateText,
        textMode: "current",
        resident: true,
      },
    ],
  });
  assert.equal(duplicateUsage.basis, "estimated");
  assert.deepEqual(
    duplicateUsage.items.map(({ name, tokens }) => ({ name, tokens })),
    [
      { name: "duplicate-a", tokens: expectedEstimate(duplicateText) },
      { name: "duplicate-b", tokens: expectedEstimate(duplicateText) },
    ],
  );
});
