import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateFileReadMargins } from "../packages/core/src/estimate-file-read-margins.ts";
import { usagePartResetBoundaries } from "../packages/core/src/usage-part-reset-boundaries.ts";

function skillTokens(events, name) {
  return (
    contextUsage({ events }).items.find(
      (item) => item.kind === "skill" && item.name === name,
    )?.tokens ?? 0
  );
}

function sumValues(record) {
  return Object.values(record).reduce((sum, value) => sum + value, 0);
}

test("reconciles file-read margins and part reset boundaries across interleaved skills", () => {
  const sharedPart = "shared.md";
  const secretFragments = [
    "KEEP",
    "DROP",
    "😀a",
    "KEEPz",
    "B😀",
    "xy",
    "TOOLONLY",
  ];

  const events = [
    // 0: alpha initial fragment (4 cp -> 1 tok)
    {
      kind: "skill",
      name: "alpha",
      event: "loaded",
      text: "KEEP",
      textMode: "additional",
      part: sharedPart,
    },
    // 1: beta initial fragment with supplementary character (2 cp -> 1 tok)
    {
      kind: "skill",
      name: "beta",
      event: "loaded",
      text: "B😀",
      textMode: "additional",
      part: sharedPart,
    },
    // 2: alpha second fragment (8 cp -> 2 tok)
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "DROP",
      textMode: "additional",
      part: sharedPart,
    },
    // 3: alpha supplementary fragment (10 cp -> 3 tok)
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "😀a",
      textMode: "additional",
      part: sharedPart,
    },
    // 4: beta growth absorbed by rounding (4 cp -> 1 tok, delta 0)
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      text: "xy",
      textMode: "additional",
      part: sharedPart,
    },
    // 5: tool observation with same name as alpha between reads
    {
      kind: "tool",
      serverId: "srv",
      name: "alpha",
      event: "definition-shown",
      text: "TOOLONLY",
      textMode: "current",
    },
    // 6: alpha replacement retaining only "KEEP" (5 cp -> 2 tok, delta -1)
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "KEEPz",
      textMode: "current",
    },
    // 7: repeat retained fragment in same part (5 cp -> 2 tok, delta 0)
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "KEEP",
      textMode: "additional",
      part: sharedPart,
    },
    // 8: reintroduce discarded fragment in same part (9 cp -> 3 tok, delta +1)
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "DROP",
      textMode: "additional",
      part: sharedPart,
    },
    // 9: alpha growth absorbed by rounding (10 cp -> 3 tok, delta 0)
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "q",
      textMode: "additional",
      part: sharedPart,
    },
    // 10: beta crosses rounding boundary (5 cp -> 2 tok, delta +1)
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      text: "w",
      textMode: "additional",
      part: sharedPart,
    },
    // 11: alpha reset to empty (0 cp -> 0 tok, delta -3)
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "",
      textMode: "current",
    },
    // 12: alpha supplementary char after empty reset (1 cp -> 1 tok, delta +1)
    {
      kind: "skill",
      name: "alpha",
      event: "instructions-read",
      text: "😀",
      textMode: "additional",
      part: sharedPart,
    },
    // 13: beta replacement retaining only "B😀" (2 cp -> 1 tok, delta -1)
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      text: "B😀",
      textMode: "current",
    },
    // 14: beta repeats retained fragment in same part (2 cp -> 1 tok, delta 0)
    {
      kind: "skill",
      name: "beta",
      event: "instructions-read",
      text: "B😀",
      textMode: "additional",
      part: sharedPart,
    },
  ];

  // Hand-counted Unicode code points and last replacement positions per prefix.
  const expectedByPrefix = [
    // prefixLength 0
    {
      alpha: { cp: 0, lastReset: undefined },
      beta: { cp: 0, lastReset: undefined },
    },
    // 1 (after idx 0: alpha "KEEP")
    {
      alpha: { cp: 4, lastReset: undefined },
      beta: { cp: 0, lastReset: undefined },
    },
    // 2 (after idx 1: beta "B😀")
    {
      alpha: { cp: 4, lastReset: undefined },
      beta: { cp: 2, lastReset: undefined },
    },
    // 3 (after idx 2: alpha "KEEP"+"DROP")
    {
      alpha: { cp: 8, lastReset: undefined },
      beta: { cp: 2, lastReset: undefined },
    },
    // 4 (after idx 3: alpha "KEEP"+"DROP"+"😀a")
    {
      alpha: { cp: 10, lastReset: undefined },
      beta: { cp: 2, lastReset: undefined },
    },
    // 5 (after idx 4: beta "B😀"+"xy")
    {
      alpha: { cp: 10, lastReset: undefined },
      beta: { cp: 4, lastReset: undefined },
    },
    // 6 (after idx 5: tool alpha "TOOLONLY")
    {
      alpha: { cp: 10, lastReset: undefined },
      beta: { cp: 4, lastReset: undefined },
    },
    // 7 (after idx 6: alpha current "KEEPz")
    {
      alpha: {
        cp: 5,
        lastReset: {
          eventIndex: 6,
          empty: false,
          deltaTokens: -1,
          totalTokens: 2,
        },
      },
      beta: { cp: 4, lastReset: undefined },
    },
    // 8 (after idx 7: alpha repeated "KEEP")
    {
      alpha: {
        cp: 5,
        lastReset: {
          eventIndex: 6,
          empty: false,
          deltaTokens: -1,
          totalTokens: 2,
        },
      },
      beta: { cp: 4, lastReset: undefined },
    },
    // 9 (after idx 8: alpha reintroduced "DROP")
    {
      alpha: {
        cp: 9,
        lastReset: {
          eventIndex: 6,
          empty: false,
          deltaTokens: -1,
          totalTokens: 2,
        },
      },
      beta: { cp: 4, lastReset: undefined },
    },
    // 10 (after idx 9: alpha absorbed "q")
    {
      alpha: {
        cp: 10,
        lastReset: {
          eventIndex: 6,
          empty: false,
          deltaTokens: -1,
          totalTokens: 2,
        },
      },
      beta: { cp: 4, lastReset: undefined },
    },
    // 11 (after idx 10: beta "B😀"+"xy"+"w")
    {
      alpha: {
        cp: 10,
        lastReset: {
          eventIndex: 6,
          empty: false,
          deltaTokens: -1,
          totalTokens: 2,
        },
      },
      beta: { cp: 5, lastReset: undefined },
    },
    // 12 (after idx 11: alpha reset "")
    {
      alpha: {
        cp: 0,
        lastReset: {
          eventIndex: 11,
          empty: true,
          deltaTokens: -3,
          totalTokens: 0,
        },
      },
      beta: { cp: 5, lastReset: undefined },
    },
    // 13 (after idx 12: alpha "😀")
    {
      alpha: {
        cp: 1,
        lastReset: {
          eventIndex: 11,
          empty: true,
          deltaTokens: -3,
          totalTokens: 0,
        },
      },
      beta: { cp: 5, lastReset: undefined },
    },
    // 14 (after idx 13: beta current "B😀")
    {
      alpha: {
        cp: 1,
        lastReset: {
          eventIndex: 11,
          empty: true,
          deltaTokens: -3,
          totalTokens: 0,
        },
      },
      beta: {
        cp: 2,
        lastReset: {
          eventIndex: 13,
          empty: false,
          deltaTokens: -1,
          totalTokens: 1,
        },
      },
    },
    // 15 (after idx 14: beta repeated "B😀")
    {
      alpha: {
        cp: 1,
        lastReset: {
          eventIndex: 11,
          empty: true,
          deltaTokens: -3,
          totalTokens: 0,
        },
      },
      beta: {
        cp: 2,
        lastReset: {
          eventIndex: 13,
          empty: false,
          deltaTokens: -1,
          totalTokens: 1,
        },
      },
    },
  ];

  for (let prefixLength = 0; prefixLength <= events.length; prefixLength += 1) {
    const prefix = events.slice(0, prefixLength);
    const margins = estimateFileReadMargins(prefix);
    const boundaries = usagePartResetBoundaries(prefix);
    const usage = contextUsage({ events: prefix });
    const serializedMargins = JSON.stringify(margins);
    const serializedBoundaries = JSON.stringify(boundaries);

    for (const secret of secretFragments) {
      assert.equal(serializedMargins.includes(secret), false);
      assert.equal(serializedBoundaries.includes(secret), false);
    }

    assert.deepEqual(
      margins.map((entry) => entry.name),
      boundaries.map((entry) => entry.name),
    );

    const expected = expectedByPrefix[prefixLength];
    for (const name of ["alpha", "beta"]) {
      const margin = margins.find((entry) => entry.name === name);
      const boundary = boundaries.find((entry) => entry.name === name);
      const item = usage.items.find(
        (entry) => entry.kind === "skill" && entry.name === name,
      );
      const expectedTokens = Math.ceil(expected[name].cp / 4);

      assert.equal(item?.tokens ?? 0, expectedTokens);
      if (margin === undefined) {
        assert.equal(boundary, undefined);
        assert.equal(expected[name].cp, 0);
        continue;
      }
      assert.ok(boundary);

      assert.equal(margin.totalTokens, expectedTokens);
      assert.equal(boundary.totalTokens, expectedTokens);
      assert.equal(boundary.totalTokens, skillTokens(prefix, name));
      assert.deepEqual(boundary.lastReset, expected[name].lastReset);

      // Signed code-point changes across recorded steps sum to hand-counted code points.
      const totalCodePoints = margin.steps.reduce(
        (sum, step) => sum + step.codePointDelta,
        0,
      );
      assert.equal(totalCodePoints, expected[name].cp);

      // Margin and boundary steps agree on signed changes and running totals.
      assert.deepEqual(
        margin.steps.map(({ eventIndex, deltaTokens, totalTokens }) => ({
          eventIndex,
          deltaTokens,
          totalTokens,
        })),
        boundary.steps,
      );

      // Per-margin totals reconcile.
      assert.equal(
        margin.sumDeltaTokens,
        margin.steps.reduce((sum, step) => sum + step.deltaTokens, 0),
      );
      assert.equal(margin.sumDeltaTokens, margin.totalTokens);
      assert.equal(
        margin.totalMarginTokens,
        margin.standaloneTotalTokens - margin.sumDeltaTokens,
      );

      // Per-part totals after the last reset reconcile to the current item estimate.
      if (boundary.lastReset !== undefined) {
        assert.equal(
          boundary.lastReset.totalTokens +
            sumValues(boundary.subsequentParts) +
            boundary.subsequentUnattributedTokens,
          boundary.totalTokens,
        );
      } else {
        assert.deepEqual(boundary.subsequentParts, {});
        assert.equal(boundary.subsequentUnattributedTokens, 0);
      }
    }
  }

  // Final classifications and reset summaries.
  const finalMargins = estimateFileReadMargins(events);
  const finalBoundaries = usagePartResetBoundaries(events);
  const alphaMargins = finalMargins.find((entry) => entry.name === "alpha");
  const betaMargins = finalMargins.find((entry) => entry.name === "beta");
  const alphaBoundary = finalBoundaries.find((entry) => entry.name === "alpha");
  const betaBoundary = finalBoundaries.find((entry) => entry.name === "beta");

  assert.ok(alphaMargins && betaMargins && alphaBoundary && betaBoundary);
  assert.deepEqual(alphaMargins.absorbedEventIndices, [9]);
  assert.deepEqual(alphaMargins.repeatedEventIndices, [7]);
  assert.deepEqual(alphaMargins.shrunkEventIndices, [6, 11]);
  assert.deepEqual(betaMargins.absorbedEventIndices, [4]);
  assert.deepEqual(betaMargins.repeatedEventIndices, [14]);
  assert.deepEqual(betaMargins.shrunkEventIndices, [13]);

  assert.equal(alphaBoundary.beforeReplacementTokens, 3);
  assert.deepEqual(alphaBoundary.subsequentParts, { [sharedPart]: 1 });
  assert.equal(alphaBoundary.subsequentUnattributedTokens, 0);
  assert.equal(betaBoundary.beforeReplacementTokens, 2);
  assert.deepEqual(betaBoundary.subsequentParts, { [sharedPart]: 0 });
  assert.equal(betaBoundary.subsequentUnattributedTokens, 0);

  // Explicit check that repeated retained fragment (idx 7) and reintroduced
  // discarded fragment (idx 8) in the same part are classified accurately.
  const step7 = alphaMargins.steps.find((step) => step.eventIndex === 7);
  const step8 = alphaMargins.steps.find((step) => step.eventIndex === 8);
  assert.equal(step7?.classification, "repeated");
  assert.equal(step7?.codePointDelta, 0);
  assert.equal(step7?.deltaTokens, 0);
  assert.equal(step8?.classification, "expanded");
  assert.equal(step8?.codePointDelta, 4);
  assert.equal(step8?.deltaTokens, 1);
});
