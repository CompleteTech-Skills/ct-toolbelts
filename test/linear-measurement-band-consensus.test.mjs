import test from "node:test";
import assert from "node:assert/strict";
import { reportEstimateMeasurementResolution } from "../packages/core/src/estimate-measurement-resolution.ts";

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function oracleDistinctItemsDisagree(observations) {
  const groups = new Map();

  for (const observation of observations) {
    let codePoints = 0;
    for (const _ of observation.context) {
      codePoints += 1;
    }
    const estimatedTokens = Math.ceil(codePoints / 4);
    const key = JSON.stringify([observation.source, estimatedTokens]);
    let group = groups.get(key);
    if (!group) {
      group = {
        source: observation.source,
        estimatedTokens,
        items: new Map(),
      };
      groups.set(key, group);
    }

    let item = group.items.get(observation.id);
    if (!item) {
      item = {
        id: observation.id,
        knownCount: 0,
        unknownCount: 0,
        minMeasured: null,
        maxMeasured: null,
      };
      group.items.set(observation.id, item);
    }

    if (
      observation.measuredTokens === null ||
      observation.measuredTokens === undefined
    ) {
      item.unknownCount += 1;
      continue;
    }

    const measured =
      observation.measuredTokens === 0 ? 0 : observation.measuredTokens;
    item.knownCount += 1;
    if (item.minMeasured === null || measured < item.minMeasured) {
      item.minMeasured = measured;
    }
    if (item.maxMeasured === null || measured > item.maxMeasured) {
      item.maxMeasured = measured;
    }
  }

  return [...groups.values()]
    .filter((group) => group.items.size > 1)
    .sort(
      (left, right) =>
        compareText(left.source, right.source) ||
        left.estimatedTokens - right.estimatedTokens,
    )
    .map((group) => {
      const measuredItems = [...group.items.values()].filter(
        (item) => item.knownCount > 0,
      );
      let distinctItemsDisagree = false;
      for (let i = 0; i < measuredItems.length; i += 1) {
        for (let j = i + 1; j < measuredItems.length; j += 1) {
          const left = measuredItems[i];
          const right = measuredItems[j];
          if (
            left.minMeasured !== right.minMeasured ||
            left.minMeasured !== right.maxMeasured ||
            left.maxMeasured !== right.minMeasured ||
            left.maxMeasured !== right.maxMeasured
          ) {
            distinctItemsDisagree = true;
          }
        }
      }

      const items = [...group.items.values()]
        .sort((left, right) => compareText(left.id, right.id))
        .map((item) => ({
          id: item.id,
          knownCount: item.knownCount,
          unknownCount: item.unknownCount,
          measuredRange:
            item.minMeasured === null
              ? null
              : { min: item.minMeasured, max: item.maxMeasured },
          measurementsDisagree:
            item.minMeasured !== null &&
            item.maxMeasured !== null &&
            item.minMeasured !== item.maxMeasured,
        }));

      let minMeasured = null;
      let maxMeasured = null;
      let knownCount = 0;
      let unknownCount = 0;
      for (const item of group.items.values()) {
        knownCount += item.knownCount;
        unknownCount += item.unknownCount;
        if (item.minMeasured !== null) {
          if (minMeasured === null || item.minMeasured < minMeasured) {
            minMeasured = item.minMeasured;
          }
          if (maxMeasured === null || item.maxMeasured > maxMeasured) {
            maxMeasured = item.maxMeasured;
          }
        }
      }

      const measuredRange =
        minMeasured === null ? null : { min: minMeasured, max: maxMeasured };
      return {
        source: group.source,
        estimatedTokens: group.estimatedTokens,
        itemCount: group.items.size,
        knownCount,
        unknownCount,
        measuredRange,
        measurementsDisagree:
          measuredRange !== null && measuredRange.min !== measuredRange.max,
        distinctItemsDisagree,
        items,
      };
    });
}

test("matches exhaustive pair oracle across repeated observations, unknowns, measured zero, and source splits", () => {
  const secretMarker = "synthetic-secret-context-marker";
  const observations = [
    // Four-character boundary: 4 chars -> 1 token
    {
      id: "skill-b",
      source: "synthetic:alpha",
      context: "abcd",
      measuredTokens: 0,
    },
    {
      id: "skill-a",
      source: "synthetic:alpha",
      context: "wxyz",
      measuredTokens: undefined,
    },
    // Expanded skill instructions: 17 chars -> 5 tokens
    {
      id: "skill-expanded-1",
      source: "synthetic:alpha",
      context: "instruction-line1",
      measuredTokens: 4,
    },
    {
      id: "skill-expanded-1",
      source: "synthetic:alpha",
      context: "instruction-line1",
      measuredTokens: 6,
    },
    {
      id: "skill-expanded-2",
      source: "synthetic:alpha",
      context: "instruction-line2",
      measuredTokens: null,
    },
    // Source split with same estimate band (5 chars -> 2 tokens)
    {
      id: "item-2",
      source: "synthetic:beta",
      context: "12345",
      measuredTokens: 2,
    },
    {
      id: "item-1",
      source: "synthetic:beta",
      context: "abcde",
      measuredTokens: 2,
    },
    {
      id: "item-1",
      source: "synthetic:beta",
      context: "abcde",
      measuredTokens: 3,
    },
    {
      id: "item-1",
      source: "synthetic:alpha",
      context: "12345",
      measuredTokens: 2,
    },
    {
      id: "item-2",
      source: "synthetic:alpha",
      context: "abcde",
      measuredTokens: 2,
    },
    // Equal measured zero across distinct items in same source/band
    {
      id: "zero-b",
      source: "synthetic:zero",
      context: "",
      measuredTokens: 0,
    },
    {
      id: "zero-a",
      source: "synthetic:zero",
      context: "",
      measuredTokens: 0,
    },
    {
      id: "zero-a",
      source: "synthetic:zero",
      context: "",
      measuredTokens: -0,
    },
    // Single distinct item with secret marker should be omitted from groups and output
    {
      id: "single-secret",
      source: "synthetic:private",
      context: secretMarker,
      measuredTokens: 8,
    },
  ];

  const report = reportEstimateMeasurementResolution(observations);
  const expectedGroups = oracleDistinctItemsDisagree(observations);

  assert.equal(report.observationCount, observations.length);
  assert.equal(report.knownCount, 12);
  assert.equal(report.unknownCount, 2);
  assert.deepEqual(report.groups, expectedGroups);
  assert.equal(JSON.stringify(report).includes(secretMarker), false);
});

test("matches exhaustive pair oracle for all small 3-item measurement combinations", () => {
  const choices = [null, 0, 1, 2];
  const repeatedChoices = [null, 0, 1, 2];

  for (const a1 of choices) {
    for (const a2 of repeatedChoices) {
      for (const b1 of choices) {
        for (const c1 of choices) {
          const observations = [
            {
              id: "id-c",
              source: "synthetic:matrix",
              context: "abcd",
              measuredTokens: c1,
            },
            {
              id: "id-a",
              source: "synthetic:matrix",
              context: "efgh",
              measuredTokens: a1,
            },
            {
              id: "id-b",
              source: "synthetic:matrix",
              context: "ijkl",
              measuredTokens: b1,
            },
            {
              id: "id-a",
              source: "synthetic:matrix",
              context: "efgh",
              measuredTokens: a2,
            },
          ];

          const report = reportEstimateMeasurementResolution(observations);
          const expectedGroups = oracleDistinctItemsDisagree(observations);
          assert.deepEqual(report.groups, expectedGroups);
        }
      }
    }
  }
});

test("handles a large unanimous group with expanded instructions and a single late outlier", () => {
  const count = 2500;
  const baseContext = "Synthetic skill instruction block spanning boundaries.";
  const secretSuffix = "do-not-leak-this-context";
  const observations = [];

  for (let i = 0; i < count; i += 1) {
    observations.push({
      id: `item-${String(i).padStart(4, "0")}`,
      source: "synthetic:large",
      context: `${baseContext}${secretSuffix}`,
      measuredTokens: 19,
    });
  }

  const unanimous = reportEstimateMeasurementResolution(observations);
  assert.equal(unanimous.observationCount, count);
  assert.equal(unanimous.knownCount, count);
  assert.equal(unanimous.unknownCount, 0);
  assert.equal(unanimous.groups.length, 1);

  const unanimousGroup = unanimous.groups[0];
  assert.equal(unanimousGroup.source, "synthetic:large");
  assert.equal(unanimousGroup.itemCount, count);
  assert.equal(unanimousGroup.knownCount, count);
  assert.equal(unanimousGroup.unknownCount, 0);
  assert.deepEqual(unanimousGroup.measuredRange, { min: 19, max: 19 });
  assert.equal(unanimousGroup.measurementsDisagree, false);
  assert.equal(unanimousGroup.distinctItemsDisagree, false);
  assert.equal(unanimousGroup.items[0].id, "item-0000");
  assert.equal(unanimousGroup.items[count - 1].id, `item-${count - 1}`);
  assert.equal(JSON.stringify(unanimous).includes(secretSuffix), false);

  observations.push({
    id: `item-${String(count).padStart(4, "0")}`,
    source: "synthetic:large",
    context: `${baseContext}${secretSuffix}`,
    measuredTokens: 20,
  });

  const withLateOutlier = reportEstimateMeasurementResolution(observations);
  assert.equal(withLateOutlier.observationCount, count + 1);
  assert.equal(withLateOutlier.knownCount, count + 1);
  assert.equal(withLateOutlier.unknownCount, 0);
  assert.equal(withLateOutlier.groups.length, 1);

  const outlierGroup = withLateOutlier.groups[0];
  assert.equal(outlierGroup.itemCount, count + 1);
  assert.deepEqual(outlierGroup.measuredRange, { min: 19, max: 20 });
  assert.equal(outlierGroup.measurementsDisagree, true);
  assert.equal(outlierGroup.distinctItemsDisagree, true);
  assert.equal(
    outlierGroup.items.every((item) => item.measurementsDisagree === false),
    true,
  );
  assert.equal(outlierGroup.items[count].id, `item-${count}`);
  assert.deepEqual(outlierGroup.items[count].measuredRange, {
    min: 20,
    max: 20,
  });
  assert.equal(JSON.stringify(withLateOutlier).includes(secretSuffix), false);
});

test("keeps a repeated outlier on one ID distinct from other unanimous IDs", () => {
  const count = 500;
  const observations = [];
  for (let i = 0; i < count; i += 1) {
    observations.push({
      id: `item-${String(i).padStart(4, "0")}`,
      source: "synthetic:repeat-outlier",
      context: "abcdefgh",
      measuredTokens: 2,
    });
  }
  observations.push({
    id: "item-0000",
    source: "synthetic:repeat-outlier",
    context: "abcdefgh",
    measuredTokens: 5,
  });

  const report = reportEstimateMeasurementResolution(observations);
  assert.equal(report.groups.length, 1);

  const group = report.groups[0];
  assert.equal(group.itemCount, count);
  assert.equal(group.knownCount, count + 1);
  assert.deepEqual(group.measuredRange, { min: 2, max: 5 });
  assert.equal(group.measurementsDisagree, true);
  assert.equal(group.distinctItemsDisagree, true);
  assert.equal(group.items[0].id, "item-0000");
  assert.equal(group.items[0].measurementsDisagree, true);
  assert.deepEqual(group.items[0].measuredRange, { min: 2, max: 5 });
  assert.equal(group.items[1].measurementsDisagree, false);
});
