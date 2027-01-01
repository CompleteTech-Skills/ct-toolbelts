import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateWholeGroupDeferrals } from "../packages/core/src/score-whole-group-deferrals.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});

const skill = (tokens, extra = {}) => ({
  kind: "skill",
  tokens,
  loaded: true,
  ...extra,
});

function replay(input, groups, ids) {
  const removed = new Set(
    groups
      .filter(({ id }) => ids.includes(id))
      .flatMap(({ itemIndexes }) => itemIndexes),
  );
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) =>
      removed.has(index) ? { ...item, loaded: false } : item,
    ),
  });
}

function bruteForce(input, boundary, groups) {
  const baseline = calculateLoadScore(input);
  if (baseline.display === "unknown") {
    return { status: "unknown", count: null, projectedScore: "unknown" };
  }
  if (Number(baseline.display) < boundary) {
    return {
      status: "target-met",
      count: 0,
      projectedScore: baseline.display,
    };
  }

  let bestCount = null;
  let bestDisplay = null;
  let attainableDisplays = [];
  for (let mask = 1; mask < 1 << groups.length; mask += 1) {
    const selectedIds = groups
      .filter((_, index) => mask & (1 << index))
      .map(({ id }) => id);
    const display = replay(input, groups, selectedIds).display;
    if (Number(display) < boundary) {
      attainableDisplays.push(Number(display));
      if (bestCount === null || selectedIds.length < bestCount) {
        bestCount = selectedIds.length;
        bestDisplay = display;
      } else if (
        selectedIds.length === bestCount &&
        Number(display) < Number(bestDisplay)
      ) {
        bestDisplay = display;
      }
    }
  }

  if (bestCount === null) {
    const allIds = groups.map(({ id }) => id);
    return {
      status: "impossible",
      count: null,
      projectedScore: replay(input, groups, allIds).display,
      attainableFloor: replay(input, groups, allIds).display,
    };
  }

  return {
    status: "possible",
    count: bestCount,
    projectedScore: bestDisplay,
    attainableFloor: Math.min(...attainableDisplays).toString(),
  };
}

function lowestAttainableDisplay(input, groups) {
  const allIds = groups.map(({ id }) => id);
  return replay(input, groups, allIds).display;
}

/**
 * Only unchanged residents (no separate residentTokens override) may be
 * compressed into the aggregate (residentTokens, residentCount) pair.
 */
function isCompressibleResident(item) {
  return (
    item.loaded === true &&
    item.resident === true &&
    item.inContext === undefined &&
    item.residentTokens === undefined &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

/**
 * Build an equivalent representation with fixed removable group identities,
 * background rows placed at different positions, and remapped itemIndexes.
 */
function buildRepresentation({
  removableGroups,
  unchangedResidents,
  compressedMask,
  fixedBackground = [],
  freeContext,
  multiplier,
  layout,
  includeZeroPair = false,
}) {
  const listedResidents = [];
  let residentTokens = 0;
  let residentCount = 0;
  for (let index = 0; index < unchangedResidents.length; index += 1) {
    const item = unchangedResidents[index];
    assert.equal(
      isCompressibleResident(item),
      true,
      "only unchanged residents may be moved into the aggregate pair",
    );
    if (compressedMask & (1 << index)) {
      residentTokens += item.tokens;
      residentCount += 1;
    } else {
      listedResidents.push({ ...item });
    }
  }

  // Fixed background items (such as an expanded skill with its original
  // measured residentTokens) always stay separately listed.
  const background = [
    ...fixedBackground.map((item) => ({ ...item })),
    ...listedResidents,
  ];
  const orderedGroups =
    layout === "reversed-groups"
      ? [...removableGroups].reverse()
      : removableGroups;

  const items = [];
  const groupIndexMap = new Map(orderedGroups.map(({ id }) => [id, []]));
  const pushGroupItem = (id, item) => {
    groupIndexMap.get(id).push(items.length);
    items.push({ ...item });
  };

  if (layout === "before") {
    for (const row of background) items.push(row);
    for (const group of orderedGroups) {
      for (const item of group.items) pushGroupItem(group.id, item);
    }
  } else if (layout === "after") {
    for (const group of orderedGroups) {
      for (const item of group.items) pushGroupItem(group.id, item);
    }
    for (const row of background) items.push(row);
  } else if (layout === "interleaved") {
    let bgIndex = 0;
    for (const group of orderedGroups) {
      for (const item of group.items) {
        if (bgIndex < background.length) {
          items.push(background[bgIndex]);
          bgIndex += 1;
        }
        pushGroupItem(group.id, item);
      }
    }
    while (bgIndex < background.length) {
      items.push(background[bgIndex]);
      bgIndex += 1;
    }
  } else if (layout === "reversed-groups") {
    // Interleave from the end of background into reversed removable groups.
    const reversedBg = [...background].reverse();
    let bgIndex = 0;
    for (const group of orderedGroups) {
      if (bgIndex < reversedBg.length) {
        items.push(reversedBg[bgIndex]);
        bgIndex += 1;
      }
      for (const item of group.items) pushGroupItem(group.id, item);
    }
    while (bgIndex < reversedBg.length) {
      items.push(reversedBg[bgIndex]);
      bgIndex += 1;
    }
  } else {
    throw new Error(`unknown layout: ${layout}`);
  }

  const input = {
    items,
    freeContext,
    ...(multiplier !== undefined ? { multiplier } : {}),
  };
  if (residentCount > 0 || includeZeroPair) {
    input.residentTokens = residentTokens;
    input.residentCount = residentCount;
  }

  const groups = orderedGroups.map(({ id }) => ({
    id,
    itemIndexes: groupIndexMap.get(id),
  }));

  return { input, groups };
}

function assertParityAcrossRepresentations(representations, boundary) {
  let referenceBaseline = null;
  let referenceResult = null;
  let referenceFloor = null;

  for (const { label, input, groups } of representations) {
    const inputSnapshot = structuredClone(input);
    const groupsSnapshot = structuredClone(groups);

    const baseline = calculateLoadScore(input);
    const actual = calculateWholeGroupDeferrals(input, boundary, groups);
    const expected = bruteForce(input, boundary, groups);
    const floor = lowestAttainableDisplay(input, groups);

    assert.deepEqual(input, inputSnapshot, `${label}: input must not mutate`);
    assert.deepEqual(
      groups,
      groupsSnapshot,
      `${label}: groups must not mutate`,
    );

    // Compare against direct rescoring after each candidate omission.
    assert.equal(actual.status, expected.status, `${label}: status`);
    assert.equal(actual.count, expected.count, `${label}: count`);
    if (actual.status === "possible") {
      assert.equal(
        actual.groupIds.length,
        actual.count,
        `${label}: groupIds length`,
      );
      assert.equal(
        replay(input, groups, actual.groupIds).display,
        actual.projectedScore,
        `${label}: projectedScore matches replay`,
      );
      assert.equal(
        Number(actual.projectedScore) < boundary,
        true,
        `${label}: projectedScore must be below boundary`,
      );
    } else if (actual.status === "impossible") {
      assert.deepEqual(actual.groupIds, [], `${label}: impossible groupIds`);
      assert.equal(
        actual.projectedScore,
        expected.projectedScore,
        `${label}: floor score`,
      );
    } else if (actual.status === "target-met") {
      assert.deepEqual(actual.groupIds, [], `${label}: target-met groupIds`);
      assert.equal(
        actual.projectedScore,
        baseline.display,
        `${label}: baseline score`,
      );
    }

    if (referenceBaseline === null) {
      referenceBaseline = baseline;
      referenceResult = actual;
      referenceFloor = floor;
    } else {
      assert.deepEqual(
        baseline,
        referenceBaseline,
        `${label}: baseline parity`,
      );
      assert.deepEqual(actual, referenceResult, `${label}: result parity`);
      assert.equal(
        floor,
        referenceFloor,
        `${label}: attainable boundary parity`,
      );
    }
  }

  return {
    baseline: referenceBaseline,
    result: referenceResult,
    floor: referenceFloor,
  };
}

test("keeps whole-group deferrals identical when unchanged residents move between listed and aggregate", () => {
  const unchangedResidents = [
    tool(120, { resident: true }),
    skill(0, { resident: true }),
    tool(80, { resident: true }),
    tool(0, { resident: true }),
  ];
  // Separately listed expanded skill: current tokens (260) > measured residentTokens (90).
  const expandedSkill = skill(260, { resident: true, residentTokens: 90 });
  const removableGroups = [
    { id: "g-large", items: [tool(140)] },
    { id: "g-pair", items: [tool(50), skill(40)] },
    { id: "g-mid", items: [tool(75)] },
    { id: "g-tiny", items: [tool(10)] },
  ];
  const layouts = ["before", "after", "interleaved", "reversed-groups"];

  const representations = [];
  for (let mask = 0; mask < 1 << unchangedResidents.length; mask += 1) {
    const layout = layouts[mask % layouts.length];
    representations.push({
      label: `mask=${mask}, layout=${layout}`,
      ...buildRepresentation({
        removableGroups,
        unchangedResidents,
        compressedMask: mask,
        fixedBackground: [expandedSkill],
        freeContext: 710,
        layout,
      }),
    });
  }
  // Also include the explicit zero aggregate pair when all unchanged residents are listed.
  representations.push({
    label: "all-listed-zero-pair",
    ...buildRepresentation({
      removableGroups,
      unchangedResidents,
      compressedMask: 0,
      fixedBackground: [expandedSkill],
      freeContext: 710,
      layout: "interleaved",
      includeZeroPair: true,
    }),
  });

  // Capacity = 710 free + (120 + 0 + 80 + 0 + 90) measured residents = 1000.
  const first = calculateLoadScore(representations[0].input);
  assert.equal(first.contextCapacity, 1_000);
  // Expanded skill uses 260 tokens while its resident measurement contributed 90.
  assert.equal(
    first.tokensUsed,
    120 + 0 + 80 + 0 + 260 + 140 + 50 + 40 + 75 + 10,
  );

  // Target already met above baseline.
  const met = assertParityAcrossRepresentations(
    representations,
    Number(first.display) + 0.1,
  );
  assert.equal(met.result.status, "target-met");
  assert.equal(met.result.count, 0);

  // Tight possible targets spanning 1, 2, 3, and 4 omitted groups.
  const possibleResults = new Map();
  for (const boundary of [190, 150, 130, 118]) {
    const checked = assertParityAcrossRepresentations(
      representations,
      boundary,
    );
    if (checked.result.status === "possible") {
      possibleResults.set(checked.result.count, checked.result);
    }
  }
  assert.ok(possibleResults.size >= 2);

  // Impossible targets: at and below the attainable floor after omitting all removable groups.
  const floorScore = lowestAttainableDisplay(
    representations[0].input,
    representations[0].groups,
  );
  const impossibleAtFloor = assertParityAcrossRepresentations(
    representations,
    Number(floorScore),
  );
  assert.equal(impossibleAtFloor.result.status, "impossible");
  assert.equal(impossibleAtFloor.result.count, null);
  assert.equal(impossibleAtFloor.result.projectedScore, floorScore);

  // Just above the floor, omitting all 4 removable groups becomes possible.
  const possibleJustAboveFloor = assertParityAcrossRepresentations(
    representations,
    Number((Number(floorScore) + 0.1).toFixed(1)),
  );
  assert.equal(possibleJustAboveFloor.result.status, "possible");
  assert.equal(possibleJustAboveFloor.result.count, 4);
  assert.equal(possibleJustAboveFloor.result.projectedScore, floorScore);
});

test("preserves deterministic tie-breaking for equal group costs across representations", () => {
  const unchangedResidents = [
    tool(100, { resident: true }),
    skill(0, { resident: true }),
    tool(50, { resident: true }),
  ];
  const expandedSkill = skill(180, { resident: true, residentTokens: 50 });
  // Capacity = 800 free + (100 + 0 + 50 + 50) measured residents = 1000.
  // With multiplier = 5, contribution = itemCount * 1000 + 500 * tokens:
  //   "z-single": 1 * 1000 + 500 * 2 = 2000
  //   "m-pair":   2 * 1000 + 500 * 0 = 2000
  //   "a-single": 1 * 1000 + 500 * 2 = 2000
  // All three removable groups have identical cost; ids break ties in lexical order.
  const removableGroups = [
    { id: "z-single", items: [tool(2)] },
    { id: "m-pair", items: [tool(0), skill(0)] },
    { id: "a-single", items: [tool(2)] },
  ];
  const layouts = ["before", "after", "interleaved", "reversed-groups"];

  const representations = [];
  for (let mask = 0; mask < 1 << unchangedResidents.length; mask += 1) {
    for (const layout of layouts) {
      representations.push({
        label: `mask=${mask}, layout=${layout}`,
        ...buildRepresentation({
          removableGroups,
          unchangedResidents,
          compressedMask: mask,
          fixedBackground: [expandedSkill],
          freeContext: 800,
          multiplier: 5,
          layout,
        }),
      });
    }
  }

  const baseline = calculateLoadScore(representations[0].input);
  assert.equal(baseline.contextCapacity, 1_000);
  assert.equal(baseline.display, "87.5");

  // Removing any one equal-cost group drops score by 1.0 (from 87.5 to 86.5).
  const oneGroup = assertParityAcrossRepresentations(representations, 87);
  assert.equal(oneGroup.result.status, "possible");
  assert.equal(oneGroup.result.count, 1);
  assert.deepEqual(oneGroup.result.groupIds, ["a-single"]);
  assert.equal(oneGroup.result.projectedScore, "86.5");

  // Exact boundary equals projectedScore -> requires two groups.
  const twoGroups = assertParityAcrossRepresentations(representations, 86.5);
  assert.equal(twoGroups.result.status, "possible");
  assert.equal(twoGroups.result.count, 2);
  assert.deepEqual(twoGroups.result.groupIds, ["a-single", "m-pair"]);
  assert.equal(twoGroups.result.projectedScore, "85.5");

  // Floor after removing all three equal-cost groups is 84.5.
  const impossible = assertParityAcrossRepresentations(representations, 84.5);
  assert.equal(impossible.result.status, "impossible");
  assert.equal(impossible.result.count, null);
  assert.equal(impossible.result.projectedScore, "84.5");
});

test("handles zero-token-only movable residents alongside an expanded skill", () => {
  const unchangedResidents = [
    tool(0, { resident: true }),
    skill(0, { resident: true }),
  ];
  const expandedSkill = skill(200, { resident: true, residentTokens: 100 });
  const removableGroups = [
    { id: "r1", items: [tool(90)] },
    { id: "r2", items: [skill(60)] },
  ];
  const layouts = ["before", "after", "interleaved", "reversed-groups"];

  const representations = [];
  for (let mask = 0; mask < 1 << unchangedResidents.length; mask += 1) {
    for (const layout of layouts) {
      representations.push({
        label: `zero-mask=${mask}, layout=${layout}`,
        ...buildRepresentation({
          removableGroups,
          unchangedResidents,
          compressedMask: mask,
          fixedBackground: [expandedSkill],
          freeContext: 900,
          layout,
          includeZeroPair: mask === 0,
        }),
      });
    }
  }

  // Capacity = 900 free + 100 measured from expanded skill = 1000.
  const baseline = calculateLoadScore(representations[0].input);
  assert.equal(baseline.contextCapacity, 1_000);
  assert.equal(baseline.itemCount, 5);
  assert.equal(baseline.tokensUsed, 350);

  const floor = lowestAttainableDisplay(
    representations[0].input,
    representations[0].groups,
  );
  // After omitting r1 and r2: 3 items (2 zero-token residents + expanded skill), 200 tokens / 1000 = 20%.
  // Raw score = (3 + 5 * 20) / 2 = 51.5.
  assert.equal(floor, "51.5");

  const one = assertParityAcrossRepresentations(representations, 70);
  assert.equal(one.result.status, "possible");
  assert.equal(one.result.count, 1);

  const two = assertParityAcrossRepresentations(representations, 51.6);
  assert.equal(two.result.status, "possible");
  assert.equal(two.result.count, 2);
  assert.equal(two.result.projectedScore, "51.5");

  const impossible = assertParityAcrossRepresentations(representations, 51.5);
  assert.equal(impossible.result.status, "impossible");
  assert.equal(impossible.result.projectedScore, "51.5");
});

test("keeps exact half-up rounding boundaries identical across resident representations", () => {
  const unchangedResidents = [tool(100, { resident: true })];
  const expandedSkill = skill(97.8, { resident: true, residentTokens: 50 });
  const removableGroups = [{ id: "removable", items: [tool(50)] }];
  // Capacity = 850 + 100 + 50 = 1000.
  // Floor after removing "removable": 2 items, tokens = 197.8.
  // Raw score = (2 + 5 * 19.78) / 2 = (2 + 98.9) / 2 = 50.45 -> half-up "50.5".
  const representations = [];
  for (const compressedMask of [0, 1]) {
    for (const layout of ["before", "after", "interleaved"]) {
      representations.push({
        label: `mask=${compressedMask}, layout=${layout}`,
        ...buildRepresentation({
          removableGroups,
          unchangedResidents,
          compressedMask,
          fixedBackground: [expandedSkill],
          freeContext: 850,
          layout,
        }),
      });
    }
  }

  const atRoundedBoundary = assertParityAcrossRepresentations(
    representations,
    50.5,
  );
  assert.equal(atRoundedBoundary.result.status, "impossible");
  assert.equal(atRoundedBoundary.result.projectedScore, "50.5");

  const justAboveBoundary = assertParityAcrossRepresentations(
    representations,
    50.6,
  );
  assert.equal(justAboveBoundary.result.status, "possible");
  assert.equal(justAboveBoundary.result.count, 1);
  assert.deepEqual(justAboveBoundary.result.groupIds, ["removable"]);
  assert.equal(justAboveBoundary.result.projectedScore, "50.5");
});
