import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { usagePartResetBoundaries } from "../packages/core/src/usage-part-reset-boundaries.ts";
import { usagePartRoundingAttribution } from "../packages/core/src/usage-part-rounding-attribution.ts";

const codePointLength = (text) => [...text].length;
const estimateTokens = (text) => Math.ceil(codePointLength(text) / 4);

function allOrders(parts) {
  if (parts.length === 0) return [[]];
  return parts.flatMap((part, index) =>
    allOrders(parts.filter((_, other) => other !== index)).map((tail) => [
      part,
      ...tail,
    ]),
  );
}

function replayAndCompare({
  oldSummary,
  oldParts,
  replacement,
  freshParts,
  otherParts,
  repeatFreshPart = false,
}) {
  const attribution = usagePartRoundingAttribution({
    summary: replacement,
    parts: freshParts,
  });
  assert.equal(attribution.summaryEstimatedTokens, estimateTokens(replacement));

  const oldCombined = oldSummary + oldParts.map((part) => part.text).join("");
  const expectedBeforeReplacement = estimateTokens(oldCombined);
  const otherCombined = otherParts.map((part) => part.text).join("");
  const expectedOtherTokens = estimateTokens(otherCombined);

  const observed = new Map(freshParts.map((part) => [part.name, []]));

  for (const order of allOrders(freshParts)) {
    const events = [
      {
        kind: "skill",
        name: "alpha",
        event: "loaded",
        part: "summary",
        text: oldSummary,
        textMode: "additional",
      },
      {
        kind: "skill",
        name: "other",
        event: "loaded",
        part: otherParts[0].name,
        text: otherParts[0].text,
        textMode: "additional",
      },
      ...oldParts.map((part) => ({
        kind: "skill",
        name: "alpha",
        event: "instructions-read",
        part: part.name,
        text: part.text,
        textMode: "additional",
      })),
    ];

    const resetIndex = events.length;
    events.push({
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: replacement,
      textMode: "current",
    });

    if (otherParts.length > 1) {
      events.push({
        kind: "skill",
        name: "other",
        event: "instructions-read",
        part: otherParts[1].name,
        text: otherParts[1].text,
        textMode: "additional",
      });
    }

    for (let index = 0; index < order.length; index += 1) {
      const part = order[index];
      events.push({
        kind: "skill",
        name: "alpha",
        event: "instructions-read",
        part: part.name,
        text: part.text,
        textMode: "additional",
      });
      if (repeatFreshPart && index === 0) {
        events.push({
          kind: "skill",
          name: "alpha",
          event: "instructions-read",
          part: part.name,
          text: part.text,
          textMode: "additional",
        });
      }
      if (otherParts.length > index + 2) {
        events.push({
          kind: "skill",
          name: "other",
          event: "instructions-read",
          part: otherParts[index + 2].name,
          text: otherParts[index + 2].text,
          textMode: "additional",
        });
      } else {
        // Re-read the first part of the other skill while interleaving.
        events.push({
          kind: "skill",
          name: "other",
          event: "instructions-read",
          part: otherParts[0].name,
          text: otherParts[0].text,
          textMode: "additional",
        });
      }
    }

    const boundaries = usagePartResetBoundaries(events);
    const alpha = boundaries.find((item) => item.name === "alpha");
    const other = boundaries.find((item) => item.name === "other");
    assert.ok(alpha);
    assert.ok(other);

    assert.equal(alpha.beforeReplacementTokens, expectedBeforeReplacement);
    assert.deepEqual(alpha.lastReset, {
      eventIndex: resetIndex,
      empty: replacement.length === 0,
      deltaTokens:
        attribution.summaryEstimatedTokens - expectedBeforeReplacement,
      totalTokens: attribution.summaryEstimatedTokens,
    });
    assert.equal(alpha.subsequentUnattributedTokens, 0);

    const expectedAlphaTotal = estimateTokens(
      replacement + order.map((part) => part.text).join(""),
    );
    assert.equal(alpha.totalTokens, expectedAlphaTotal);
    assert.equal(other.lastReset, undefined);
    assert.equal(other.totalTokens, expectedOtherTokens);

    const finalUsage = contextUsage({ events });
    assert.equal(finalUsage.basis, "estimated");
    assert.equal(
      finalUsage.items.reduce((sum, item) => sum + item.tokens, 0),
      expectedAlphaTotal + expectedOtherTokens,
    );

    assert.deepEqual(
      Object.keys(alpha.subsequentParts).sort(),
      freshParts.map((part) => part.name).sort(),
    );

    for (const part of freshParts) {
      observed.get(part.name).push(alpha.subsequentParts[part.name]);
    }

    for (const step of alpha.steps) {
      assert.equal(
        step.totalTokens,
        contextUsage({
          events: events.slice(0, step.eventIndex + 1),
        }).items.find((item) => item.kind === "skill" && item.name === "alpha")
          ?.tokens ?? 0,
      );
    }
  }

  for (const part of attribution.parts) {
    const increases = observed.get(part.name);
    assert.equal(
      Math.min(...increases),
      part.minimumMarginalEstimatedTokens,
      `min mismatch for ${part.name} after replacement ${JSON.stringify(replacement)}`,
    );
    assert.equal(
      Math.max(...increases),
      part.maximumMarginalEstimatedTokens,
      `max mismatch for ${part.name} after replacement ${JSON.stringify(replacement)}`,
    );
  }
}

test("part attribution matches reset replay across empty, boundary, combining, and supplementary replacements", () => {
  const oldSummary = "old summary";
  const oldParts = [
    { name: "shared.md", text: "legacy-shared-payload" },
    { name: "dropped.md", text: "removed-after-reset" },
  ];
  const freshParts = [
    { name: "shared.md", text: "n" }, // 1 code point, reuses old part name
    { name: "combining.md", text: "e\u0301a" }, // 3 code points (combining mark)
    { name: "emoji.md", text: "😀x" }, // 2 code points (supplementary char)
    { name: "boundary.md", text: "1234" }, // exact 4-code-point boundary
  ];
  const otherParts = [
    { name: "shared.md", text: "o\u0301" },
    { name: "notes.md", text: "🧭z" },
    { name: "tail.md", text: "qq" },
  ];

  const replacements = [
    "", // empty replacement
    "a", // remainder 1
    "ab", // remainder 2
    "abc", // remainder 3
    "abcd", // exact 4-character boundary (remainder 0)
    "abcde", // 4 + 1 boundary crossing
    "e\u0301", // 2 code points with combining mark
    "e\u0301\u0323", // 3 code points with two combining marks
    "😀", // 1 supplementary code point (2 UTF-16 code units)
    "😀𐐷🛰", // 3 supplementary code points (6 UTF-16 code units)
    "😀a\u0301", // mixed supplementary + combining (3 code points)
  ];

  for (const replacement of replacements) {
    replayAndCompare({
      oldSummary,
      oldParts,
      replacement,
      freshParts,
      otherParts,
    });
  }
});

test("empty replacement with an empty part and repeated reads keeps exact attribution bounds", () => {
  replayAndCompare({
    oldSummary: "prior-context-text",
    oldParts: [{ name: "shared.md", text: "previous-body-1234" }],
    replacement: "",
    freshParts: [
      { name: "empty.md", text: "" },
      { name: "shared.md", text: "e\u0301" },
      { name: "supp.md", text: "😀𐐷" },
      { name: "three.md", text: "xyz" },
    ],
    otherParts: [
      { name: "SKILL.md", text: "β\u0301" },
      { name: "ref.md", text: "k" },
    ],
    repeatFreshPart: true,
  });
});

test("interleaved replacement of another skill does not alter per-item attribution ranges", () => {
  const oldSummary = "alpha-old";
  const oldParts = [{ name: "shared.md", text: "old-alpha-part" }];
  const replacement = "a\u0301😀"; // 3 code points
  const freshParts = [
    { name: "shared.md", text: "ab" },
    { name: "comb.md", text: "c\u0301" },
    { name: "four.md", text: "wxyz" },
  ];
  const attribution = usagePartRoundingAttribution({
    summary: replacement,
    parts: freshParts,
  });
  const observed = new Map(freshParts.map((part) => [part.name, []]));

  for (const order of allOrders(freshParts)) {
    const events = [
      {
        kind: "skill",
        name: "alpha",
        event: "loaded",
        part: "summary",
        text: oldSummary,
        textMode: "additional",
      },
      {
        kind: "skill",
        name: "other",
        event: "loaded",
        part: "shared.md",
        text: "other-old-text",
        textMode: "additional",
      },
      ...oldParts.map((part) => ({
        kind: "skill",
        name: "alpha",
        event: "instructions-read",
        part: part.name,
        text: part.text,
        textMode: "additional",
      })),
      {
        kind: "skill",
        name: "alpha",
        event: "instructions-read",
        text: replacement,
        textMode: "current",
      },
      // Replace the other skill with a 1-code-point text right after alpha's reset.
      {
        kind: "skill",
        name: "other",
        event: "instructions-read",
        text: "q",
        textMode: "current",
      },
      ...order.flatMap((part, index) => [
        {
          kind: "skill",
          name: "alpha",
          event: "instructions-read",
          part: part.name,
          text: part.text,
          textMode: "additional",
        },
        {
          kind: "skill",
          name: "other",
          event: "instructions-read",
          part: "shared.md",
          text: `t${index}`,
          textMode: "additional",
        },
      ]),
    ];

    const boundaries = usagePartResetBoundaries(events);
    const alpha = boundaries.find((item) => item.name === "alpha");
    const other = boundaries.find((item) => item.name === "other");
    assert.ok(alpha);
    assert.ok(other);
    assert.equal(alpha.lastReset?.totalTokens, estimateTokens(replacement));
    assert.equal(other.lastReset?.totalTokens, 1);
    assert.equal(
      alpha.totalTokens,
      estimateTokens(replacement + order.map((part) => part.text).join("")),
    );
    assert.equal(other.totalTokens, estimateTokens("qt0t1t2"));

    for (const part of freshParts) {
      observed.get(part.name).push(alpha.subsequentParts[part.name]);
    }
  }

  for (const part of attribution.parts) {
    const increases = observed.get(part.name);
    assert.equal(Math.min(...increases), part.minimumMarginalEstimatedTokens);
    assert.equal(Math.max(...increases), part.maximumMarginalEstimatedTokens);
  }
});
