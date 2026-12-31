import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeWarningLevelDistance } from "../packages/picker/src/warning-level-distance.ts";
import { compareWarningPreviewWithResult } from "../packages/picker/src/warning-preview-versus-result.ts";

const TOTAL_CONTEXT = 100_000;

const CUSTOM_SETTINGS = {
  warning: 30.5,
  slowDown: 60.5,
  strongWarning: 80.5,
  multiplier: 5,
};

const requestedMembers = [
  { id: "large-tool", name: "Large Analyzer", kind: "tool" },
  { id: "expanding-skill", name: "Expanding Skill", kind: "skill" },
  { id: "retained-tool", name: "Retained Helper", kind: "tool" },
];

const deliveredIds = ["expanding-skill", "retained-tool"];

const knownOptions = (personPresent) => ({
  estimate: false,
  personPresent,
  usageBasis: "reported",
  contextBasis: "free-space",
  usageEstimate: false,
  contextEstimate: false,
});

const unknownOptions = (personPresent) => ({
  estimate: true,
  personPresent,
  usageBasis: "estimated",
  contextBasis: "unknown",
  usageEstimate: true,
  contextEstimate: true,
});

function buildReport({ items, totalContext, settings, options }) {
  const input = totalContext === null ? { items } : { items, totalContext };
  return {
    score: scoreWithSettings(input, settings),
    options,
  };
}

function previewItems(retainedTokens) {
  return [
    { kind: "tool", tokens: 12_000, loaded: true },
    { kind: "skill", tokens: 8_000, loaded: true },
    { kind: "tool", tokens: retainedTokens, loaded: true },
  ];
}

function partialDeliveryItems(expandedTokens, retainedTokens) {
  return [
    { kind: "skill", tokens: expandedTokens, loaded: true },
    { kind: "tool", tokens: retainedTokens, loaded: true },
  ];
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join(" ");
}

function assertComparisonAndDistanceAgree({
  preview,
  actual,
  settings,
  expectedScore,
  expectedLevel,
  expectedLabel,
  expectedConfirm,
  expectedBoundary,
  expectedTarget,
  expectedDistance,
  expectedLowerLabel,
}) {
  const comparison = compareWarningPreviewWithResult({
    preview,
    actual,
    requested: requestedMembers,
    deliveredIds,
  });
  const distance = describeWarningLevelDistance(
    actual.score,
    actual.options,
    settings,
  );

  // Both helpers must report the exact same warning state for the actual score.
  assert.deepEqual(comparison.actualWarning, distance.warning);
  assert.equal(distance.warning.score, expectedScore);
  assert.equal(distance.warning.level, expectedLevel);
  assert.equal(distance.warning.label, expectedLabel);
  assert.equal(distance.warning.confirm, expectedConfirm);

  const comparisonBody = renderNodes(comparison.view.body);
  const distanceBody = textOf(distance.section);

  // Displayed number and label agree across comparison view, distance view, and spoken output.
  assert.ok(comparisonBody.includes(`${expectedLabel}: ${expectedScore}`));
  assert.ok(distanceBody.includes(`${expectedLabel}: ${expectedScore}`));
  assert.ok(
    comparison.view.announcement.startsWith(
      `${expectedScore} ${expectedLabel}`,
    ),
  );
  assert.ok(
    distance.spokenText.startsWith(`${expectedScore} ${expectedLabel}`),
  );

  // Omitted large item is named in both visible body and announcement.
  assert.deepEqual(comparison.omitted, [requestedMembers[0]]);
  assert.match(comparisonBody, /2 of 3 requested members arrived/);
  assert.match(comparisonBody, /tool: Large Analyzer/);
  assert.match(
    comparison.view.announcement,
    /Omitted members: tool: Large Analyzer\./,
  );

  // Results are simulated only; no confirmation or retry controls appear.
  assert.doesNotMatch(comparisonBody, /Load anyway|Retry/);

  // Distance explanation matches the active threshold and lower level.
  if (expectedBoundary === null) {
    assert.doesNotMatch(distanceBody, /limit just reached|fall by/);
    assert.doesNotMatch(distance.spokenText, /limit just reached|fall by/);
  } else {
    assert.match(
      distanceBody,
      new RegExp(`${expectedLabel} limit just reached: ${expectedBoundary}\\.`),
    );
    assert.match(
      distanceBody,
      new RegExp(
        `The score must fall by ${expectedDistance} to ${expectedTarget} to enter ${expectedLowerLabel}\\.`,
      ),
    );
    assert.match(
      distanceBody,
      new RegExp(
        `At exactly ${expectedBoundary}, the score stays at ${expectedLabel}\\.`,
      ),
    );
    assert.match(
      distance.spokenText,
      new RegExp(`${expectedLabel} limit just reached: ${expectedBoundary}\\.`),
    );
    assert.match(
      distance.spokenText,
      new RegExp(
        `The score must fall by ${expectedDistance} to ${expectedTarget} to enter ${expectedLowerLabel}\\.`,
      ),
    );
  }

  // Confirmation requirement agrees with the actual rounded score and presence state.
  if (expectedConfirm === "click") {
    assert.match(distanceBody, /A confirmation click is required\./);
    assert.match(distance.spokenText, /A confirmation click is required\./);
  } else if (expectedConfirm === "waiting") {
    assert.match(distanceBody, /Waiting for a person to confirm\./);
    assert.match(distance.spokenText, /Waiting for a person to confirm\./);
  } else {
    assert.doesNotMatch(
      distanceBody,
      /confirmation click is required|Waiting for a person to confirm/,
    );
    assert.doesNotMatch(
      distance.spokenText,
      /confirmation click is required|Waiting for a person to confirm/,
    );
  }

  return { comparison, distance, comparisonBody, distanceBody };
}

test("default thresholds: omitting a large item while a skill expands can fall below, land on, or rise above 75", () => {
  const cases = [
    {
      name: "falls below 75 after rounding down (74.94 -> 74.9)",
      expandedTokens: 20_176,
      personPresent: true,
      expectedScore: "74.9",
      expectedLevel: "slow-down",
      expectedLabel: "Slow down",
      expectedConfirm: "none",
      expectedBoundary: "50",
      expectedTarget: "49.9",
      expectedDistance: "25",
      expectedLowerLabel: "Warning",
    },
    {
      name: "lands on 75 after rounding half up (74.95 -> 75), person present",
      expandedTokens: 20_180,
      personPresent: true,
      expectedScore: "75",
      expectedLevel: "strong-warning",
      expectedLabel: "Strong warning",
      expectedConfirm: "click",
      expectedBoundary: "75",
      expectedTarget: "74.9",
      expectedDistance: "0.1",
      expectedLowerLabel: "Slow down",
    },
    {
      name: "lands on 75 after rounding half up (74.95 -> 75), person absent",
      expandedTokens: 20_180,
      personPresent: false,
      expectedScore: "75",
      expectedLevel: "strong-warning",
      expectedLabel: "Strong warning",
      expectedConfirm: "waiting",
      expectedBoundary: "75",
      expectedTarget: "74.9",
      expectedDistance: "0.1",
      expectedLowerLabel: "Slow down",
    },
    {
      name: "rises above 75 (75.4), person present",
      expandedTokens: 20_360,
      personPresent: true,
      expectedScore: "75.4",
      expectedLevel: "strong-warning",
      expectedLabel: "Strong warning",
      expectedConfirm: "click",
      expectedBoundary: "75",
      expectedTarget: "74.9",
      expectedDistance: "0.5",
      expectedLowerLabel: "Slow down",
    },
  ];

  for (const tc of cases) {
    const preview = buildReport({
      items: previewItems(9_400),
      totalContext: TOTAL_CONTEXT,
      settings: DEFAULT_SCORE_SETTINGS,
      options: knownOptions(tc.personPresent),
    });
    assert.equal(preview.score.display, "75", tc.name);
    assert.equal(preview.score.level, "strong-warning", tc.name);

    const actual = buildReport({
      items: partialDeliveryItems(tc.expandedTokens, 9_400),
      totalContext: TOTAL_CONTEXT,
      settings: DEFAULT_SCORE_SETTINGS,
      options: knownOptions(tc.personPresent),
    });

    assertComparisonAndDistanceAgree({
      preview,
      actual,
      settings: DEFAULT_SCORE_SETTINGS,
      ...tc,
    });
  }
});

test("default thresholds: falling below 25 enters Good with no distance claim", () => {
  // Preview at 25 (3 items: 1.5 + tokens / 400 = 25 => tokens = 9_400).
  const preview = buildReport({
    items: [
      { kind: "tool", tokens: 6_000, loaded: true },
      { kind: "skill", tokens: 2_000, loaded: true },
      { kind: "tool", tokens: 1_400, loaded: true },
    ],
    totalContext: TOTAL_CONTEXT,
    settings: DEFAULT_SCORE_SETTINGS,
    options: knownOptions(true),
  });
  assert.equal(preview.score.display, "25");
  assert.equal(preview.score.level, "warning");

  // Omit large tool (6_000), expand skill to 8_176 (2 items: 1 + 9_576 / 400 = 24.94 -> 24.9).
  const actual = buildReport({
    items: partialDeliveryItems(8_176, 1_400),
    totalContext: TOTAL_CONTEXT,
    settings: DEFAULT_SCORE_SETTINGS,
    options: knownOptions(true),
  });

  assertComparisonAndDistanceAgree({
    preview,
    actual,
    settings: DEFAULT_SCORE_SETTINGS,
    expectedScore: "24.9",
    expectedLevel: "good",
    expectedLabel: "Good",
    expectedConfirm: "none",
    expectedBoundary: null,
    expectedTarget: null,
    expectedDistance: null,
    expectedLowerLabel: null,
  });
});

test("custom thresholds: partial delivery falls below, lands on, or rises above 80.5", () => {
  const cases = [
    {
      name: "falls below 80.5 after rounding down (80.44 -> 80.4)",
      expandedTokens: 20_176,
      personPresent: true,
      expectedScore: "80.4",
      expectedLevel: "slow-down",
      expectedLabel: "Slow down",
      expectedConfirm: "none",
      expectedBoundary: "60.5",
      expectedTarget: "60.4",
      expectedDistance: "20",
      expectedLowerLabel: "Warning",
    },
    {
      name: "lands on 80.5 after rounding half up (80.45 -> 80.5), person present",
      expandedTokens: 20_180,
      personPresent: true,
      expectedScore: "80.5",
      expectedLevel: "strong-warning",
      expectedLabel: "Strong warning",
      expectedConfirm: "click",
      expectedBoundary: "80.5",
      expectedTarget: "80.4",
      expectedDistance: "0.1",
      expectedLowerLabel: "Slow down",
    },
    {
      name: "lands on 80.5 after rounding half up (80.45 -> 80.5), person absent",
      expandedTokens: 20_180,
      personPresent: false,
      expectedScore: "80.5",
      expectedLevel: "strong-warning",
      expectedLabel: "Strong warning",
      expectedConfirm: "waiting",
      expectedBoundary: "80.5",
      expectedTarget: "80.4",
      expectedDistance: "0.1",
      expectedLowerLabel: "Slow down",
    },
    {
      name: "rises above 80.5 (81.2), person present",
      expandedTokens: 20_480,
      personPresent: true,
      expectedScore: "81.2",
      expectedLevel: "strong-warning",
      expectedLabel: "Strong warning",
      expectedConfirm: "click",
      expectedBoundary: "80.5",
      expectedTarget: "80.4",
      expectedDistance: "0.8",
      expectedLowerLabel: "Slow down",
    },
  ];

  for (const tc of cases) {
    const preview = buildReport({
      items: previewItems(11_600),
      totalContext: TOTAL_CONTEXT,
      settings: CUSTOM_SETTINGS,
      options: knownOptions(tc.personPresent),
    });
    assert.equal(preview.score.display, "80.5", tc.name);
    assert.equal(preview.score.level, "strong-warning", tc.name);

    const actual = buildReport({
      items: partialDeliveryItems(tc.expandedTokens, 11_600),
      totalContext: TOTAL_CONTEXT,
      settings: CUSTOM_SETTINGS,
      options: knownOptions(tc.personPresent),
    });

    assertComparisonAndDistanceAgree({
      preview,
      actual,
      settings: CUSTOM_SETTINGS,
      ...tc,
    });
  }
});

test("transition to unknown capacity omits the large item, keeps unknown note, and makes no distance claim", () => {
  for (const settings of [DEFAULT_SCORE_SETTINGS, CUSTOM_SETTINGS]) {
    const retainedTokens = settings === CUSTOM_SETTINGS ? 11_600 : 9_400;
    const preview = buildReport({
      items: previewItems(retainedTokens),
      totalContext: TOTAL_CONTEXT,
      settings,
      options: knownOptions(true),
    });
    const actual = buildReport({
      items: partialDeliveryItems(20_360, retainedTokens),
      totalContext: null,
      settings,
      options: unknownOptions(false),
    });

    const { comparisonBody, distance } = assertComparisonAndDistanceAgree({
      preview,
      actual,
      settings,
      expectedScore: "unknown",
      expectedLevel: null,
      expectedLabel: "Unknown",
      expectedConfirm: "none",
      expectedBoundary: null,
      expectedTarget: null,
      expectedDistance: null,
      expectedLowerLabel: null,
    });

    assert.match(comparisonBody, /context capacity changed/i);
    assert.match(
      comparisonBody,
      /does not assign the whole score difference to omitted members/,
    );
    assert.match(
      distance.spokenText,
      /The context size is not known, so there is no score\./,
    );
    assert.match(distance.spokenText, /context capacity is unknown/);
  }
});
