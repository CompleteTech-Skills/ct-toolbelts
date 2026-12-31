import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

function memoryFile(initial) {
  let content = initial;
  let readCount = 0;
  const writes = [];
  return {
    get content() {
      return content;
    },
    get readCount() {
      return readCount;
    },
    get writeCount() {
      return writes.length;
    },
    get writes() {
      return [...writes];
    },
    async read() {
      readCount += 1;
      return content;
    },
    async replace(text) {
      writes.push(text);
      content = text;
    },
  };
}

const CUSTOM_SETTINGS = {
  warning: 15,
  slowDown: 35,
  strongWarning: 65,
  multiplier: 4,
};

const PREVIEW_CASES = [
  {
    name: "zero-items",
    loadInput: { items: [], totalContext: 200_000 },
    estimate: false,
    personPresent: true,
  },
  {
    name: "unknown-capacity",
    loadInput: { items: loadedTools(5, 400) },
    estimate: true,
    contextBasis: "unknown",
    personPresent: false,
  },
  {
    name: "mid-session-resident",
    loadInput: {
      items: [
        ...loadedTools(10, 800).map((item) => ({ ...item, resident: true })),
        ...loadedTools(10, 300),
      ],
      freeContext: 32_000,
    },
    estimate: true,
    usageBasis: "estimated",
    contextBasis: "free-space",
    personPresent: true,
  },
  {
    name: "example-1-1m-total",
    loadInput: { items: loadedTools(20, 900), totalContext: 1_000_000 },
    estimate: false,
    personPresent: true,
    defaultDisplay: "14.5",
    defaultLevel: "good",
  },
  {
    name: "example-2-200k-total-small",
    loadInput: { items: loadedTools(20, 300), totalContext: 200_000 },
    estimate: true,
    personPresent: true,
    defaultDisplay: "17.5",
    defaultLevel: "good",
  },
  {
    name: "example-3-200k-total-large",
    loadInput: { items: loadedTools(20, 900), totalContext: 200_000 },
    estimate: true,
    contextBasis: "user-setting",
    personPresent: false,
    defaultDisplay: "32.5",
    defaultLevel: "warning",
  },
  {
    name: "example-4-32k-free",
    loadInput: { items: loadedTools(20, 300), freeContext: 32_000 },
    estimate: false,
    contextBasis: "free-space",
    personPresent: true,
    defaultDisplay: "56.9",
    defaultLevel: "slow-down",
  },
  {
    name: "example-5-60k-free",
    loadInput: { items: loadedTools(20, 900), freeContext: 60_000 },
    estimate: true,
    contextBasis: "total-window",
    personPresent: false,
    defaultDisplay: "85",
    defaultLevel: "strong-warning",
  },
];

function makeFlow(file, preview) {
  return createScorePreferencesFlow({
    file,
    loadInput: preview.loadInput,
    estimate: preview.estimate,
    personPresent: preview.personPresent,
    ...(preview.usageBasis !== undefined
      ? { usageBasis: preview.usageBasis }
      : {}),
    ...(preview.contextBasis !== undefined
      ? { contextBasis: preview.contextBasis }
      : {}),
  });
}

function assertPreviewMatches(state, preview, expectedSettings) {
  const expectedScore = scoreWithSettings(preview.loadInput, expectedSettings);
  const expectedWarning = describeScore(expectedScore, {
    estimate: preview.estimate,
    personPresent: preview.personPresent,
    usageBasis: preview.usageBasis,
    contextBasis: preview.contextBasis,
  });

  assert.deepEqual(state.settings, expectedSettings, preview.name);
  assert.deepEqual(state.score, expectedScore, preview.name);
  assert.deepEqual(state.warning, expectedWarning, preview.name);
  assert.equal(state.warning.level, expectedScore.level, preview.name);
  assert.equal(state.warning.note, expectedWarning.note, preview.name);
  assert.deepEqual(state.problems, [], preview.name);
}

test("read-only preview opens across different load orders never modify saved settings", async () => {
  const file = memoryFile(undefined);

  // Save custom thresholds and multiplier once.
  const writerFlow = makeFlow(file, PREVIEW_CASES[0]);
  const initial = await writerFlow.open();
  assert.deepEqual(initial.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(file.writeCount, 0);

  const saved = await writerFlow.handle({
    action: ["save-levels"],
    warning: [String(CUSTOM_SETTINGS.warning)],
    slowDown: [String(CUSTOM_SETTINGS.slowDown)],
    strongWarning: [String(CUSTOM_SETTINGS.strongWarning)],
    multiplier: [String(CUSTOM_SETTINGS.multiplier)],
  });
  assert.deepEqual(saved.settings, CUSTOM_SETTINGS);
  assert.equal(file.writeCount, 1);
  const savedContent = file.content;

  // Open independent previews in forward, reverse, and interleaved orders.
  const forwardOrder = PREVIEW_CASES;
  const reverseOrder = [...PREVIEW_CASES].reverse();
  const interleavedOrder = [
    PREVIEW_CASES[7],
    PREVIEW_CASES[1],
    PREVIEW_CASES[4],
    PREVIEW_CASES[0],
    PREVIEW_CASES[6],
    PREVIEW_CASES[2],
    PREVIEW_CASES[5],
    PREVIEW_CASES[3],
  ];

  let expectedReads = file.readCount;
  for (const order of [forwardOrder, reverseOrder, interleavedOrder]) {
    for (const preview of order) {
      const flow = makeFlow(file, preview);
      const state = await flow.open();
      expectedReads += 1;
      assertPreviewMatches(state, preview, CUSTOM_SETTINGS);
      assert.equal(file.readCount, expectedReads);
      assert.equal(file.writeCount, 1);
      assert.equal(file.content, savedContent);
    }
  }

  // Spot-check expected warning levels and estimate notes under custom settings.
  const byName = Object.fromEntries(PREVIEW_CASES.map((p) => [p.name, p]));
  const zeroState = await makeFlow(file, byName["zero-items"]).open();
  assert.equal(zeroState.warning.level, "good");
  assert.equal(zeroState.warning.note, null);

  const unknownState = await makeFlow(file, byName["unknown-capacity"]).open();
  assert.equal(unknownState.warning.level, null);
  assert.equal(unknownState.warning.label, "Unknown");
  assert.equal(
    unknownState.warning.note,
    "The context size is not known, so there is no score. Estimate: context capacity is unknown.",
  );

  const residentState = await makeFlow(
    file,
    byName["mid-session-resident"],
  ).open();
  assert.equal(residentState.score.display, "65");
  assert.equal(residentState.warning.level, "strong-warning");
  assert.equal(residentState.warning.confirm, "click");
  assert.equal(
    residentState.warning.note,
    "Estimate: item sizes are estimated.",
  );

  // Submit an invalid ordering from one preview and verify no write occurs.
  const editingPreview = byName["example-3-200k-total-large"];
  const editingFlow = makeFlow(file, editingPreview);
  await editingFlow.open();
  const readsBeforeInvalid = file.readCount;
  const invalid = await editingFlow.handle({
    action: ["save-levels"],
    warning: ["50"],
    slowDown: ["30"],
    strongWarning: ["65"],
    multiplier: ["4"],
  });
  assert.ok(invalid.problems.length > 0);
  assert.match(invalid.problems[0], /lower than slow down limit/i);
  assert.deepEqual(invalid.settings, CUSTOM_SETTINGS);
  assert.equal(file.readCount, readsBeforeInvalid);
  assert.equal(file.writeCount, 1);
  assert.equal(file.content, savedContent);

  // Reopen every other preview and confirm the last good values persist.
  for (const preview of PREVIEW_CASES) {
    if (preview.name === editingPreview.name) continue;
    const state = await makeFlow(file, preview).open();
    assertPreviewMatches(state, preview, CUSTOM_SETTINGS);
    assert.equal(file.writeCount, 1);
    assert.equal(file.content, savedContent);
  }

  // Explicitly restore defaults and verify fresh previews agree.
  const restored = await editingFlow.handle({ action: ["reset-levels"] });
  assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(restored.problems, []);
  assert.equal(file.writeCount, 2);
  assert.deepEqual(JSON.parse(file.content), DEFAULT_SCORE_SETTINGS);
  const resetContent = file.content;

  for (const preview of reverseOrder) {
    const state = await makeFlow(file, preview).open();
    assertPreviewMatches(state, preview, DEFAULT_SCORE_SETTINGS);
    if (preview.defaultDisplay !== undefined) {
      assert.equal(state.score.display, preview.defaultDisplay, preview.name);
      assert.equal(state.warning.level, preview.defaultLevel, preview.name);
    }
    assert.equal(file.writeCount, 2);
    assert.equal(file.content, resetContent);
  }
});

test("opening read-only previews on an absent settings file issues no writes", async () => {
  const file = memoryFile(undefined);

  for (const preview of PREVIEW_CASES) {
    const state = await makeFlow(file, preview).open();
    assertPreviewMatches(state, preview, DEFAULT_SCORE_SETTINGS);
    assert.equal(file.writeCount, 0);
    assert.equal(file.content, undefined);
  }

  assert.equal(file.readCount, PREVIEW_CASES.length);
});
