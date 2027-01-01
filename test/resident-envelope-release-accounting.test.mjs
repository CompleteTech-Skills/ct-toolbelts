import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateReleaseRetentionEnvelope } from "../packages/core/src/score-release-retention-envelope.ts";

const fixture = [
  {
    name: "retainedResident",
    kind: "skill",
    tokens: 120,
    loaded: false,
    inContext: false,
    resident: true,
    residentTokens: 120,
  },
  {
    name: "stableSkill",
    kind: "skill",
    tokens: 80,
    loaded: false,
    resident: true,
  },
  {
    name: "stableTool",
    kind: "tool",
    tokens: 100,
    loaded: false,
    resident: true,
  },
  { name: "newSmall", kind: "tool", tokens: 40, loaded: true },
  { name: "newLarge", kind: "skill", tokens: 240, loaded: true },
  {
    name: "hiddenDefinition",
    kind: "tool",
    tokens: 500,
    loaded: true,
    definitionInContext: false,
  },
];

const uncertainNames = ["retainedResident"];
const eligibleNames = ["newSmall", "newLarge", "hiddenDefinition"];

function makeRepresentation(mode, freeContext, displayedBoundary) {
  const summarizedNames =
    mode === "explicit"
      ? []
      : mode === "partly summarized"
        ? ["stableTool"]
        : ["stableSkill", "stableTool"];
  const summarized = new Set(summarizedNames);
  const items = fixture.filter((item) => !summarized.has(item.name));
  const indexByName = new Map(items.map((item, index) => [item.name, index]));
  const omitted = fixture.filter((item) => summarized.has(item.name));

  return {
    input: {
      freeContext,
      displayedBoundary,
      items: items.map(({ name: _name, ...item }) => item),
      ...(omitted.length
        ? {
            residentCount: omitted.length,
            residentTokens: omitted.reduce((sum, item) => sum + item.tokens, 0),
          }
        : {}),
      uncertainItemIndexes: uncertainNames.map((name) => indexByName.get(name)),
      eligibleItemIndexes: eligibleNames.map((name) => indexByName.get(name)),
    },
    indexByName,
    summarizedNames,
  };
}

function referenceEndpoint(input, retainUncertain, boundary) {
  const uncertain = new Set(input.uncertainItemIndexes);
  const endpointItems = input.items.map((item, index) =>
    uncertain.has(index) ? { ...item, inContext: retainUncertain } : item,
  );
  const baseInput = { ...input, items: endpointItems };
  const baseline = calculateLoadScore(baseInput);
  const eligibleCount = input.eligibleItemIndexes.length;
  const feasibleReleases = [];
  let allReleasedScore = baseline;

  for (let mask = 0; mask < 2 ** eligibleCount; mask += 1) {
    const releasedIndexes = input.eligibleItemIndexes.filter(
      (_, bit) => mask & (1 << bit),
    );
    const released = new Set(releasedIndexes);
    const score = calculateLoadScore({
      ...baseInput,
      items: endpointItems.map((item, index) =>
        released.has(index) ? { ...item, loaded: false } : item,
      ),
    });
    if (releasedIndexes.length === eligibleCount) allReleasedScore = score;
    if (Number(score.display) < boundary) {
      feasibleReleases.push({ count: releasedIndexes.length, score });
    }
  }

  if (Number(baseline.display) < boundary) {
    return { score: baseline, minimum: { status: "target-met", count: 0 } };
  }
  if (feasibleReleases.length === 0) {
    return {
      score: baseline,
      minimum: {
        status: "impossible",
        count: null,
        projectedScore: allReleasedScore.display,
      },
    };
  }
  const minimumCount = Math.min(...feasibleReleases.map(({ count }) => count));
  return {
    score: baseline,
    minimum: { status: "possible", count: minimumCount },
  };
}

test("resident accounting preserves retention reachability across summaries", async (t) => {
  const representations = ["explicit", "partly summarized", "fully summarized"];
  const scenarios = [
    {
      label: "zero free space with positive residents",
      freeContext: 0,
      boundary: 200,
    },
    { label: "rounded display boundary", freeContext: 1_100, boundary: 25.5 },
  ];

  for (const scenario of scenarios) {
    for (const representation of representations) {
      await t.test(`${scenario.label}: ${representation}`, () => {
        const { input, indexByName, summarizedNames } = makeRepresentation(
          representation,
          scenario.freeContext,
          scenario.boundary,
        );
        assert.deepEqual(
          input.uncertainItemIndexes.map(
            (index) =>
              [...indexByName].find(([, value]) => value === index)?.[0],
          ),
          uncertainNames,
        );
        assert.deepEqual(
          input.eligibleItemIndexes.map(
            (index) =>
              [...indexByName].find(([, value]) => value === index)?.[0],
          ),
          eligibleNames,
        );
        assert.deepEqual(
          summarizedNames,
          representation === "explicit"
            ? []
            : representation === "partly summarized"
              ? ["stableTool"]
              : ["stableSkill", "stableTool"],
        );

        const actual = calculateReleaseRetentionEnvelope(input);
        for (const [endpointName, retain] of [
          ["noneRetained", false],
          ["allRetained", true],
        ]) {
          const endpoint = actual[endpointName];
          const expected = referenceEndpoint(input, retain, scenario.boundary);
          assert.equal(endpoint.score.itemCount, expected.score.itemCount);
          assert.equal(endpoint.score.tokensUsed, expected.score.tokensUsed);
          assert.equal(
            endpoint.score.contextCapacity,
            expected.score.contextCapacity,
          );
          assert.equal(
            endpoint.score.contextCapacity,
            scenario.freeContext + 300,
          );
          assert.equal(endpoint.score.display, expected.score.display);
          assert.equal(endpoint.minimumRelease.status, expected.minimum.status);
          assert.equal(endpoint.minimumRelease.count, expected.minimum.count);
          if (expected.minimum.projectedScore !== undefined) {
            assert.equal(
              endpoint.minimumRelease.projectedScore,
              expected.minimum.projectedScore,
            );
          }
          if (endpoint.minimumRelease.status === "possible") {
            assert.ok(
              Number(endpoint.minimumRelease.projectedScore) <
                scenario.boundary,
            );
          }
        }
      });
    }
  }

  const zeroFree = makeRepresentation("explicit", 0, 200).input;
  const zeroFreeResult = calculateReleaseRetentionEnvelope(zeroFree);
  assert.ok(zeroFreeResult.noneRetained.score.contextCapacity > 0);
  assert.equal(zeroFreeResult.noneRetained.minimumRelease.status, "possible");
  assert.equal(zeroFreeResult.allRetained.minimumRelease.status, "impossible");
  assert.notEqual(
    zeroFreeResult.noneRetained.minimumRelease.status,
    zeroFreeResult.allRetained.minimumRelease.status,
  );
});
