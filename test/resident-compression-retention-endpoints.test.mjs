import assert from "node:assert/strict";
import test from "node:test";
import { calculateReleaseRetentionEnvelope } from "../packages/core/src/score-release-retention-envelope.ts";

test("compressed stable residents preserve both retention endpoints", () => {
  const stableResidents = [
    { kind: "skill", tokens: 100, loaded: false, resident: true },
    { kind: "tool", tokens: 0, loaded: false, resident: true },
    { kind: "skill", tokens: 250, loaded: false, resident: true },
  ];
  const explicitItems = [
    ...stableResidents,
    {
      kind: "skill",
      tokens: 500,
      loaded: false,
      resident: true,
      residentTokens: 200,
    },
    { kind: "tool", tokens: 120, loaded: false, inContext: false },
    { kind: "skill", tokens: 70, loaded: false, inContext: false },
    { kind: "tool", tokens: 300, loaded: true },
    { kind: "skill", tokens: 180, loaded: true },
    {
      kind: "tool",
      tokens: 900,
      loaded: true,
      definitionInContext: false,
      resident: true,
      residentTokens: 600,
    },
  ];
  const uncertainItemIndexes = [4, 5];
  const eligibleItemIndexes = [6, 7];
  const explicitlyTalliedMeasuredOccupancy =
    stableResidents.reduce((sum, item) => sum + item.tokens, 0) + 200 + 600;

  // Stable residents are removed from the compressed item list. All indexes
  // are translated against the resulting list, including each endpoint's
  // uncertain rows and the additions eligible for release.
  const compressedItems = explicitItems.slice(stableResidents.length);
  const compressedUncertainIndexes = uncertainItemIndexes.map(
    (index) => index - stableResidents.length,
  );
  const compressedEligibleIndexes = eligibleItemIndexes.map(
    (index) => index - stableResidents.length,
  );

  const common = {
    freeContext: 10_000,
    displayedBoundary: 25,
  };
  const expanded = calculateReleaseRetentionEnvelope({
    ...common,
    items: explicitItems,
    uncertainItemIndexes,
    eligibleItemIndexes,
  });
  const compressed = calculateReleaseRetentionEnvelope({
    ...common,
    items: compressedItems,
    residentCount: stableResidents.length,
    residentTokens: stableResidents.reduce((sum, item) => sum + item.tokens, 0),
    uncertainItemIndexes: compressedUncertainIndexes,
    eligibleItemIndexes: compressedEligibleIndexes,
  });

  for (const endpoint of ["noneRetained", "allRetained"]) {
    assert.deepEqual(compressed[endpoint], expanded[endpoint]);
    assert.equal(
      expanded[endpoint].score.contextCapacity,
      common.freeContext + explicitlyTalliedMeasuredOccupancy,
    );
  }

  assert.equal(expanded.noneRetained.score.itemCount, 6);
  assert.equal(expanded.allRetained.score.itemCount, 8);
  assert.equal(
    expanded.allRetained.score.tokensUsed -
      expanded.noneRetained.score.tokensUsed,
    190,
  );
  assert.equal(
    expanded.noneRetained.score.contextCapacity,
    expanded.allRetained.score.contextCapacity,
  );
});
