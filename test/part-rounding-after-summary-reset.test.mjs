import test from "node:test";
import assert from "node:assert/strict";
import { usagePartResetBoundaries } from "../packages/core/src/usage-part-reset-boundaries.ts";
import { usagePartRoundingAttribution } from "../packages/core/src/usage-part-rounding-attribution.ts";

function codePoints(text) {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      i + 1 < text.length &&
      text.charCodeAt(i + 1) >= 0xdc00 &&
      text.charCodeAt(i + 1) <= 0xdfff
    ) {
      i += 1;
    }
    count += 1;
  }
  return count;
}

function estimateFromCodePoints(count) {
  return Math.ceil(count / 4);
}

function allOrders(items) {
  if (items.length === 0) return [[]];
  return items.flatMap((item, index) =>
    allOrders(items.filter((_, other) => other !== index)).map((rest) => [
      item,
      ...rest,
    ]),
  );
}

function replayAndVerify({
  initialParts,
  replacement,
  newParts,
  unrelatedEvents,
  unrelatedExpectedTokens,
  label,
}) {
  const attribution = usagePartRoundingAttribution({
    summary: replacement,
    parts: newParts,
  });
  const replacementCodePoints = codePoints(replacement);
  const replacementTokens = estimateFromCodePoints(replacementCodePoints);
  assert.equal(
    attribution.summaryEstimatedTokens,
    replacementTokens,
    `${label}: summary estimate`,
  );

  const preResetCodePoints = initialParts.reduce(
    (sum, part) => sum + codePoints(part.text),
    0,
  );
  const preResetTokens = estimateFromCodePoints(preResetCodePoints);
  const postResetCodePoints = newParts.reduce(
    (sum, part) => sum + codePoints(part.text),
    0,
  );
  const expectedFinalTokens = estimateFromCodePoints(
    replacementCodePoints + postResetCodePoints,
  );

  const observed = new Map(newParts.map(({ name }) => [name, []]));

  for (const order of allOrders(newParts)) {
    const events = [];
    for (let i = 0; i < initialParts.length; i += 1) {
      const part = initialParts[i];
      events.push({
        kind: "skill",
        name: "target",
        event: i === 0 ? "loaded" : "instructions-read",
        part: part.name,
        text: part.text,
        textMode: "additional",
      });
      if (i === 0 && unrelatedEvents.length > 0) {
        events.push(unrelatedEvents[0]);
      }
    }

    const resetIndex = events.length;
    events.push({
      kind: "skill",
      name: "target",
      event: "instructions-read",
      text: replacement,
      textMode: "current",
    });

    if (unrelatedEvents.length > 1) {
      events.push(unrelatedEvents[1]);
    }

    const readEventIndices = new Map();
    for (let i = 0; i < order.length; i += 1) {
      const part = order[i];
      readEventIndices.set(part.name, events.length);
      events.push({
        kind: "skill",
        name: "target",
        event: "instructions-read",
        part: part.name,
        text: part.text,
        textMode: "additional",
      });
      if (i === 0 && unrelatedEvents.length > 2) {
        events.push(unrelatedEvents[2]);
      }
    }

    const boundaries = usagePartResetBoundaries(events);
    const target = boundaries.find((item) => item.name === "target");
    assert.ok(target, `${label}: target boundary missing`);
    assert.equal(
      target.beforeReplacementTokens,
      preResetTokens,
      `${label}: pre-reset tokens`,
    );
    assert.deepEqual(
      target.lastReset,
      {
        eventIndex: resetIndex,
        empty: replacement.length === 0,
        deltaTokens: replacementTokens - preResetTokens,
        totalTokens: replacementTokens,
      },
      `${label}: lastReset metadata`,
    );
    assert.equal(
      target.subsequentUnattributedTokens,
      0,
      `${label}: no unattributed post-reset tokens`,
    );
    assert.equal(
      target.totalTokens,
      expectedFinalTokens,
      `${label}: final total matches independent code-point estimate`,
    );

    let sumSubsequent = 0;
    for (const part of order) {
      const delta = target.subsequentParts[part.name];
      const step = target.steps.find(
        (candidate) => candidate.eventIndex === readEventIndices.get(part.name),
      );
      assert.ok(step, `${label}: step missing for ${part.name}`);
      assert.equal(
        delta,
        step.deltaTokens,
        `${label}: subsequentParts agrees with step delta for ${part.name}`,
      );
      observed.get(part.name).push(delta);
      sumSubsequent += delta;
    }
    assert.equal(
      sumSubsequent,
      target.totalTokens - target.lastReset.totalTokens,
      `${label}: post-reset part deltas sum to total increase after reset`,
    );

    for (const [name, expected] of Object.entries(unrelatedExpectedTokens)) {
      const unrelated = boundaries.find((item) => item.name === name);
      assert.ok(unrelated, `${label}: unrelated skill ${name} missing`);
      assert.equal(
        unrelated.lastReset,
        undefined,
        `${label}: unrelated skill ${name} should not be reset`,
      );
      assert.equal(
        unrelated.totalTokens,
        expected,
        `${label}: unrelated skill ${name} total`,
      );
    }

    assert.equal(
      JSON.stringify(boundaries).includes("target-secret"),
      false,
      `${label}: raw text is not leaked`,
    );
  }

  for (const part of attribution.parts) {
    const samples = observed.get(part.name);
    assert.equal(
      part.minimumMarginalEstimatedTokens,
      Math.min(...samples),
      `${label}: min marginal for ${part.name}`,
    );
    assert.equal(
      part.maximumMarginalEstimatedTokens,
      Math.max(...samples),
      `${label}: max marginal for ${part.name}`,
    );
  }
}

test("matches rounding attribution across empty and nonempty replacements with reused part names", () => {
  const initialParts = [
    { name: "SKILL.md", text: "old-skill-body" },
    { name: "ref.md", text: "old-ref-text-12345" },
    { name: "notes.md", text: "target-secret-old" },
  ];

  const cases = [
    {
      label: "empty replacement",
      replacement: "",
      newParts: [
        { name: "SKILL.md", text: "a" },
        { name: "ref.md", text: "bc" },
        { name: "notes.md", text: "def" },
      ],
    },
    {
      label: "replacement residue 1",
      replacement: "S",
      newParts: [
        { name: "SKILL.md", text: "w" },
        { name: "ref.md", text: "xy" },
        { name: "notes.md", text: "zzz" },
      ],
    },
    {
      label: "replacement residue 2",
      replacement: "SS",
      newParts: [
        { name: "SKILL.md", text: "1" },
        { name: "ref.md", text: "22" },
        { name: "notes.md", text: "3333" },
      ],
    },
    {
      label: "replacement residue 3",
      replacement: "SSS",
      newParts: [
        { name: "SKILL.md", text: "p" },
        { name: "ref.md", text: "qq" },
        { name: "notes.md", text: "rrr" },
      ],
    },
    {
      label: "replacement residue 0 (4 code points)",
      replacement: "SSSS",
      newParts: [
        { name: "SKILL.md", text: "u" },
        { name: "ref.md", text: "vv" },
        { name: "notes.md", text: "www" },
      ],
    },
  ];

  const unrelatedA = ["alpha-1", "alpha-22"];
  const unrelatedB = ["beta-😀"];
  const unrelatedEvents = [
    {
      kind: "skill",
      name: "unrelated-a",
      event: "loaded",
      part: "SKILL.md",
      text: unrelatedA[0],
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "unrelated-b",
      event: "loaded",
      part: "ref.md",
      text: unrelatedB[0],
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "unrelated-a",
      event: "instructions-read",
      part: "notes.md",
      text: unrelatedA[1],
      textMode: "additional",
    },
  ];
  const unrelatedExpectedTokens = {
    "unrelated-a": estimateFromCodePoints(
      codePoints(unrelatedA[0]) + codePoints(unrelatedA[1]),
    ),
    "unrelated-b": estimateFromCodePoints(codePoints(unrelatedB[0])),
  };

  for (const fixture of cases) {
    replayAndVerify({
      initialParts,
      replacement: fixture.replacement,
      newParts: fixture.newParts,
      unrelatedEvents,
      unrelatedExpectedTokens,
      label: fixture.label,
    });
  }
});

test("counts supplementary Unicode code points consistently after resets", () => {
  const initialParts = [
    { name: "SKILL.md", text: "😀😀" },
    { name: "ref.md", text: "𐐷𐐷𐐷" },
    { name: "guide.md", text: "old 🚀" },
  ];

  const cases = [
    {
      label: "empty replacement with supplementary parts",
      replacement: "",
      newParts: [
        { name: "SKILL.md", text: "😀" },
        { name: "ref.md", text: "𐐷a" },
        { name: "guide.md", text: "🚀🛰️" },
      ],
    },
    {
      label: "supplementary replacement residue 1",
      replacement: "🧭",
      newParts: [
        { name: "SKILL.md", text: "😀x" },
        { name: "ref.md", text: "𐐷" },
        { name: "guide.md", text: "🚀y" },
      ],
    },
    {
      label: "supplementary replacement residue 2 with empty part",
      replacement: "😀𐐷",
      newParts: [
        { name: "SKILL.md", text: "k" },
        { name: "ref.md", text: "" },
        { name: "guide.md", text: "🚀𐐷" },
      ],
    },
    {
      label: "supplementary replacement residue 3",
      replacement: "😀𐐷🚀",
      newParts: [
        { name: "SKILL.md", text: "🧩" },
        { name: "ref.md", text: "ab" },
        { name: "guide.md", text: "𐐷𐐷" },
      ],
    },
  ];

  const unrelatedEvents = [
    {
      kind: "skill",
      name: "other-unicode",
      event: "loaded",
      part: "SKILL.md",
      text: "🛰️x",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "other-unicode",
      event: "instructions-read",
      part: "guide.md",
      text: "🧭yz",
      textMode: "additional",
    },
  ];
  const unrelatedExpectedTokens = {
    "other-unicode": estimateFromCodePoints(
      codePoints("🛰️x") + codePoints("🧭yz"),
    ),
  };

  for (const fixture of cases) {
    replayAndVerify({
      initialParts,
      replacement: fixture.replacement,
      newParts: fixture.newParts,
      unrelatedEvents,
      unrelatedExpectedTokens,
      label: fixture.label,
    });
  }
});

test("uses the latest replacement as the base when a second reset clears earlier post-reset reads", () => {
  const events = [
    {
      kind: "skill",
      name: "target",
      event: "loaded",
      part: "SKILL.md",
      text: "initial-1",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "target",
      event: "instructions-read",
      text: "first",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "target",
      event: "instructions-read",
      part: "ref.md",
      text: "middle-data",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "target",
      event: "instructions-read",
      text: "😀",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "target",
      event: "instructions-read",
      part: "ref.md",
      text: "ab",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "target",
      event: "instructions-read",
      part: "ref.md",
      text: "ab",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "target",
      event: "instructions-read",
      part: "notes.md",
      text: "𐐷𐐷",
      textMode: "additional",
    },
  ];

  const [target] = usagePartResetBoundaries(events);
  const attribution = usagePartRoundingAttribution({
    summary: "😀",
    parts: [
      { name: "ref.md", text: "ab" },
      { name: "notes.md", text: "𐐷𐐷" },
    ],
  });

  assert.equal(target.lastReset.eventIndex, 3);
  assert.equal(target.lastReset.empty, false);
  assert.equal(
    target.lastReset.totalTokens,
    attribution.summaryEstimatedTokens,
  );
  assert.equal(
    target.beforeReplacementTokens,
    estimateFromCodePoints(codePoints("first") + codePoints("middle-data")),
  );
  assert.equal(
    target.totalTokens,
    estimateFromCodePoints(
      codePoints("😀") + codePoints("ab") + codePoints("𐐷𐐷"),
    ),
  );
  assert.equal(target.subsequentParts["ref.md"], 0);
  assert.equal(target.subsequentParts["notes.md"], 1);
  assert.equal(target.steps[5].deltaTokens, 0);
  assert.equal(JSON.stringify(attribution).includes("𐐷𐐷"), false);
});
