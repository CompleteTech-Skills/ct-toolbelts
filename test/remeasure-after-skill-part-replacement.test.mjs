import test from "node:test";
import assert from "node:assert/strict";
import { usagePartRoundingAttribution } from "../packages/core/src/usage-part-rounding-attribution.ts";
import { reconcileUsageRemeasurement } from "../packages/core/src/usage-remeasurement-reconciliation.ts";

/**
 * Independent Unicode code point counter using codePointAt stepping.
 * Synthetic heuristic only: ceil(codePoints / 4) makes no claim of real tokenizer accuracy.
 */
function countCodePoints(text) {
  let count = 0;
  for (let i = 0; i < text.length;) {
    const cp = text.codePointAt(i);
    assert.notEqual(cp, undefined, "expected well-formed UTF-16 input");
    i += cp > 0xffff ? 2 : 1;
    count += 1;
  }
  return count;
}

const estimateFromCodePoints = (text) => Math.ceil(countCodePoints(text) / 4);

function allOrders(parts) {
  if (parts.length === 0) return [[]];
  return parts.flatMap((part, index) =>
    allOrders(parts.filter((_, other) => other !== index)).map((tail) => [
      part,
      ...tail,
    ]),
  );
}

function findItem(result, kind, name, serverId) {
  return result.sizeChanges.find(
    (entry) =>
      entry.identity.kind === kind &&
      entry.identity.name === name &&
      (kind === "skill" || entry.identity.serverId === serverId),
  );
}

test("remeasurement estimates match rounding attribution across all orders after summary and section replacement", () => {
  const skillName = "helper";
  const toolServerId = "synthetic-srv";

  const initialSummary = "init😀"; // 5 code points, 6 UTF-16 code units
  const initialGuide = "long-initial-guide-section-text-123456"; // 38 code points
  const initialLegacy = "dropped-legacy-part"; // 19 code points
  const toolDefinition = "tool-def-🧭-payload"; // 18 code points, 19 UTF-16 code units

  const replacementSummary = "s😀!"; // 3 code points, 4 UTF-16 code units
  const postReplacementParts = [
    { name: "guide.md", text: "ok" }, // 2 code points (shorter than initialGuide)
    { name: "boundary.md", text: "abcde" }, // 5 code points (crosses 4-char boundary)
    { name: "supp.md", text: "𐐷🧭x" }, // 3 code points, 5 UTF-16 code units
    { name: "one.md", text: "z" }, // 1 code point
  ];

  assert.ok(
    countCodePoints(postReplacementParts[0].text) <
      countCodePoints(initialGuide),
    "replaced section must be shorter than its previous text",
  );
  assert.ok(
    countCodePoints(postReplacementParts[1].text) > 4,
    "added section must cross a four-character boundary",
  );

  // Confirm UTF-16 length diverges from code point count on the final combined skill.
  const combinedText =
    replacementSummary + postReplacementParts.map((part) => part.text).join("");
  assert.equal(countCodePoints(combinedText), 14);
  assert.equal(combinedText.length, 17);
  assert.equal(estimateFromCodePoints(combinedText), 4);
  assert.notEqual(
    Math.ceil(combinedText.length / 4),
    estimateFromCodePoints(combinedText),
  );

  // Synthetic supplied size reports; reported size changes differ from estimate changes.
  const previousReport = [
    {
      kind: "skill",
      name: skillName,
      tokens: 20,
      loaded: true,
      resident: true,
    },
    {
      kind: "tool",
      serverId: toolServerId,
      name: skillName,
      tokens: 12,
      loaded: true,
      resident: true,
      definitionInContext: true,
    },
  ];
  const currentReport = [
    {
      kind: "skill",
      name: skillName,
      tokens: 15,
      loaded: true,
      resident: true,
    },
    {
      kind: "tool",
      serverId: toolServerId,
      name: skillName,
      tokens: 16,
      loaded: true,
      resident: true,
      definitionInContext: true,
    },
  ];

  const attribution = usagePartRoundingAttribution({
    summary: replacementSummary,
    parts: postReplacementParts,
  });
  assert.equal(
    attribution.summaryEstimatedTokens,
    estimateFromCodePoints(replacementSummary),
  );
  const boundsByName = new Map(
    attribution.parts.map((part) => [part.name, part]),
  );
  const observedIncreases = new Map(
    postReplacementParts.map((part) => [part.name, []]),
  );

  const expectedInitialSkillTokens = estimateFromCodePoints(
    initialSummary + initialGuide + initialLegacy,
  );
  const expectedToolTokens = estimateFromCodePoints(toolDefinition);

  const orders = allOrders(postReplacementParts);
  assert.equal(orders.length, 24);

  for (const order of orders) {
    const events = [
      {
        kind: "skill",
        name: skillName,
        event: "loaded",
        part: "summary",
        text: initialSummary,
        textMode: "additional",
      },
      {
        kind: "tool",
        serverId: toolServerId,
        name: skillName,
        event: "definition-shown",
        text: toolDefinition,
        textMode: "additional",
      },
      {
        kind: "skill",
        name: skillName,
        event: "instructions-read",
        part: "guide.md",
        text: initialGuide,
        textMode: "additional",
      },
      {
        kind: "skill",
        name: skillName,
        event: "instructions-read",
        part: "legacy.md",
        text: initialLegacy,
        textMode: "additional",
      },
    ];

    // Check pre-replacement prefix separates reported change from initial estimate.
    const beforeReset = reconcileUsageRemeasurement({
      events,
      previous: previousReport,
      current: currentReport,
    });
    assert.equal(beforeReset.status, "available");
    assert.equal(beforeReset.totalSizeChange, -1);
    assert.deepEqual(beforeReset.newlyReported, []);
    assert.deepEqual(beforeReset.noLongerReported, []);

    const beforeSkill = findItem(beforeReset, "skill", skillName);
    const beforeTool = findItem(beforeReset, "tool", skillName, toolServerId);
    assert.ok(beforeSkill);
    assert.ok(beforeTool);
    assert.equal(beforeSkill.previousTokens, 20);
    assert.equal(beforeSkill.currentTokens, 15);
    assert.equal(beforeSkill.changeTokens, -5);
    assert.equal(beforeSkill.estimatedTokens, expectedInitialSkillTokens);
    assert.equal(
      beforeSkill.previousDifferenceTokens,
      20 - expectedInitialSkillTokens,
    );
    assert.equal(
      beforeSkill.currentDifferenceTokens,
      15 - expectedInitialSkillTokens,
    );
    assert.equal(beforeTool.estimatedTokens, expectedToolTokens);

    // Replace the skill summary and clear prior sections.
    events.push({
      kind: "skill",
      name: skillName,
      event: "instructions-read",
      text: replacementSummary,
      textMode: "current",
    });

    const atReset = reconcileUsageRemeasurement({
      events,
      previous: previousReport,
      current: currentReport,
    });
    assert.equal(atReset.status, "available");
    assert.equal(atReset.totalSizeChange, -1);
    const resetSkill = findItem(atReset, "skill", skillName);
    const resetTool = findItem(atReset, "tool", skillName, toolServerId);
    assert.ok(resetSkill);
    assert.ok(resetTool);
    assert.equal(
      resetSkill.estimatedTokens,
      attribution.summaryEstimatedTokens,
    );
    assert.equal(resetSkill.changeTokens, -5);
    assert.equal(
      resetSkill.currentDifferenceTokens - resetSkill.previousDifferenceTokens,
      resetSkill.changeTokens,
    );
    assert.equal(resetTool.estimatedTokens, expectedToolTokens);

    let previousSkillEstimate = resetSkill.estimatedTokens;
    let combinedSkillText = replacementSummary;

    for (const part of order) {
      events.push({
        kind: "skill",
        name: skillName,
        event: "instructions-read",
        part: part.name,
        text: part.text,
        textMode: "additional",
      });
      combinedSkillText += part.text;

      const stepResult = reconcileUsageRemeasurement({
        events,
        previous: previousReport,
        current: currentReport,
      });
      assert.equal(stepResult.status, "available");
      assert.equal(stepResult.totalSizeChange, -1);

      const stepSkill = findItem(stepResult, "skill", skillName);
      const stepTool = findItem(stepResult, "tool", skillName, toolServerId);
      assert.ok(stepSkill);
      assert.ok(stepTool);

      // Reported change stays fixed while the estimate updates for each added section.
      assert.equal(stepSkill.previousTokens, 20);
      assert.equal(stepSkill.currentTokens, 15);
      assert.equal(stepSkill.changeTokens, -5);
      assert.equal(
        stepSkill.previousDifferenceTokens,
        20 - stepSkill.estimatedTokens,
      );
      assert.equal(
        stepSkill.currentDifferenceTokens,
        15 - stepSkill.estimatedTokens,
      );
      assert.equal(
        stepSkill.currentDifferenceTokens - stepSkill.previousDifferenceTokens,
        stepSkill.changeTokens,
      );

      // Same-name tool stays isolated from skill updates.
      assert.equal(stepTool.estimatedTokens, expectedToolTokens);
      assert.equal(stepTool.changeTokens, 4);

      const marginalIncrease =
        stepSkill.estimatedTokens - previousSkillEstimate;
      const bounds = boundsByName.get(part.name);
      assert.ok(bounds);
      assert.ok(
        marginalIncrease >= bounds.minimumMarginalEstimatedTokens &&
          marginalIncrease <= bounds.maximumMarginalEstimatedTokens,
        `${part.name} marginal increase ${marginalIncrease} out of [${bounds.minimumMarginalEstimatedTokens}, ${bounds.maximumMarginalEstimatedTokens}]`,
      );
      observedIncreases.get(part.name).push(marginalIncrease);
      previousSkillEstimate = stepSkill.estimatedTokens;

      // Prefix estimate matches independent code point count of the accumulated skill text.
      assert.equal(
        stepSkill.estimatedTokens,
        estimateFromCodePoints(combinedSkillText),
      );
    }

    // Verify final combined skill count independently.
    assert.equal(
      previousSkillEstimate,
      estimateFromCodePoints(combinedSkillText),
    );
    assert.equal(countCodePoints(combinedSkillText), 14);
  }

  // Across all orders, observed min and max match the attributed rounding bounds exactly.
  for (const part of attribution.parts) {
    const increases = observedIncreases.get(part.name);
    assert.equal(increases.length, orders.length);
    assert.equal(
      Math.min(...increases),
      part.minimumMarginalEstimatedTokens,
      `minimum mismatch for ${part.name}`,
    );
    assert.equal(
      Math.max(...increases),
      part.maximumMarginalEstimatedTokens,
      `maximum mismatch for ${part.name}`,
    );
  }
});

test("unchanged reported sizes stay distinct from estimate changes and missing reports remain unknown", () => {
  const skillName = "shared-name";
  const serverId = "srv-a";
  const sameReport = [
    {
      kind: "skill",
      name: skillName,
      tokens: 10,
      loaded: true,
      resident: true,
    },
    {
      kind: "tool",
      serverId,
      name: skillName,
      tokens: 7,
      loaded: true,
      resident: true,
      definitionInContext: true,
    },
  ];

  const baseEvents = [
    {
      kind: "skill",
      name: skillName,
      event: "loaded",
      part: "summary",
      text: "old-summary-text",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: skillName,
      event: "instructions-read",
      part: "sec.md",
      text: "longer-previous-section-text",
      textMode: "additional",
    },
    {
      kind: "tool",
      serverId,
      name: skillName,
      event: "definition-shown",
      text: "t😀",
      textMode: "additional",
    },
  ];

  const before = reconcileUsageRemeasurement({
    events: baseEvents,
    previous: sameReport,
    current: sameReport,
  });
  const after = reconcileUsageRemeasurement({
    events: [
      ...baseEvents,
      {
        kind: "skill",
        name: skillName,
        event: "instructions-read",
        text: "s1",
        textMode: "current",
      },
      {
        kind: "skill",
        name: skillName,
        event: "instructions-read",
        part: "sec.md",
        text: "a",
        textMode: "additional",
      },
      {
        kind: "skill",
        name: skillName,
        event: "instructions-read",
        part: "extra.md",
        text: "𐐷abcd", // 5 code points, 6 UTF-16 code units
        textMode: "additional",
      },
    ],
    previous: sameReport,
    current: sameReport,
  });

  assert.equal(before.status, "available");
  assert.equal(after.status, "available");
  assert.equal(before.totalSizeChange, 0);
  assert.equal(after.totalSizeChange, 0);

  const beforeSkill = findItem(before, "skill", skillName);
  const afterSkill = findItem(after, "skill", skillName);
  assert.ok(beforeSkill);
  assert.ok(afterSkill);
  assert.equal(beforeSkill.changeTokens, 0);
  assert.equal(afterSkill.changeTokens, 0);
  assert.equal(
    beforeSkill.estimatedTokens,
    estimateFromCodePoints("old-summary-textlonger-previous-section-text"),
  );
  assert.equal(afterSkill.estimatedTokens, estimateFromCodePoints("s1a𐐷abcd"));
  assert.notEqual(beforeSkill.estimatedTokens, afterSkill.estimatedTokens);
  assert.equal(
    afterSkill.previousDifferenceTokens,
    beforeSkill.previousDifferenceTokens +
      (beforeSkill.estimatedTokens - afterSkill.estimatedTokens),
  );

  // Tool with the same name is unaffected by skill replacement.
  const beforeTool = findItem(before, "tool", skillName, serverId);
  const afterTool = findItem(after, "tool", skillName, serverId);
  assert.ok(beforeTool);
  assert.ok(afterTool);
  assert.equal(beforeTool.estimatedTokens, estimateFromCodePoints("t😀"));
  assert.equal(afterTool.estimatedTokens, estimateFromCodePoints("t😀"));

  // Missing report keeps status unknown without fabricating a change.
  const missing = reconcileUsageRemeasurement({
    events: baseEvents,
    previous: sameReport,
    current: null,
  });
  assert.deepEqual(missing, {
    status: "unknown",
    totalSizeChange: null,
    sizeChanges: [],
    newlyReported: [],
    noLongerReported: [],
  });
});

test("interleaved same-name tool replacement does not perturb skill rounding bounds", () => {
  const sharedName = "atlas";
  const serverId = "srv-atlas";
  const summary = "🧭"; // 1 code point, 2 UTF-16 code units
  const parts = [
    { name: "replace.md", text: "hi" }, // 2 code points
    { name: "cross.md", text: "12345" }, // 5 code points
    { name: "tail.md", text: "😀" }, // 1 code point, 2 UTF-16 code units
  ];

  const attribution = usagePartRoundingAttribution({ summary, parts });
  const observed = new Map(parts.map((part) => [part.name, []]));

  const previous = [
    {
      kind: "skill",
      name: sharedName,
      tokens: 9,
      loaded: true,
      resident: true,
    },
    {
      kind: "tool",
      serverId,
      name: sharedName,
      tokens: 5,
      loaded: true,
      resident: true,
      definitionInContext: true,
    },
  ];
  const current = [
    {
      kind: "skill",
      name: sharedName,
      tokens: 14,
      loaded: true,
      resident: true,
    },
    {
      kind: "tool",
      serverId,
      name: sharedName,
      tokens: 3,
      loaded: true,
      resident: true,
      definitionInContext: true,
    },
  ];

  for (const order of allOrders(parts)) {
    const events = [
      {
        kind: "skill",
        name: sharedName,
        event: "loaded",
        part: "summary",
        text: "original-summary",
        textMode: "additional",
      },
      {
        kind: "skill",
        name: sharedName,
        event: "instructions-read",
        part: "replace.md",
        text: "much-longer-original-replace-section",
        textMode: "additional",
      },
      {
        kind: "tool",
        serverId,
        name: sharedName,
        event: "definition-shown",
        text: "old-tool-definition",
        textMode: "additional",
      },
      {
        kind: "skill",
        name: sharedName,
        event: "instructions-read",
        text: summary,
        textMode: "current",
      },
    ];

    let prevTokens = attribution.summaryEstimatedTokens;
    let combined = summary;

    for (let index = 0; index < order.length; index += 1) {
      const part = order[index];
      // Replace the same-name tool right before each skill section event.
      const toolText = "t".repeat(index + 1) + "🛰";
      events.push({
        kind: "tool",
        serverId,
        name: sharedName,
        event: "definition-shown",
        text: toolText,
        textMode: "current",
      });
      events.push({
        kind: "skill",
        name: sharedName,
        event: "instructions-read",
        part: part.name,
        text: part.text,
        textMode: "additional",
      });
      combined += part.text;

      const result = reconcileUsageRemeasurement({ events, previous, current });
      assert.equal(result.status, "available");
      assert.equal(result.totalSizeChange, 3); // (14 - 9) + (3 - 5)

      const skill = findItem(result, "skill", sharedName);
      const tool = findItem(result, "tool", sharedName, serverId);
      assert.ok(skill);
      assert.ok(tool);
      assert.equal(skill.estimatedTokens, estimateFromCodePoints(combined));
      assert.equal(tool.estimatedTokens, estimateFromCodePoints(toolText));

      observed.get(part.name).push(skill.estimatedTokens - prevTokens);
      prevTokens = skill.estimatedTokens;
    }
  }

  for (const part of attribution.parts) {
    const increases = observed.get(part.name);
    assert.equal(Math.min(...increases), part.minimumMarginalEstimatedTokens);
    assert.equal(Math.max(...increases), part.maximumMarginalEstimatedTokens);
  }
});
