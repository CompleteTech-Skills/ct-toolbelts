import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import {
  handleUnload,
  loadedItemsView,
} from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import {
  buildLoadedSnapshot,
  createUsageUnloadDeps,
} from "../packages/picker/src/usage-unload-snapshot.ts";

const TOTAL_WINDOW = 10_000;
const MEASURE = {
  phase: "start",
  report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
  userSetting: null,
};

const EDITED_SETTINGS = {
  warning: 15,
  slowDown: 30,
  strongWarning: 45,
  multiplier: 4,
};

const BIG_TOOL_ID = usageItemId({
  kind: "tool",
  serverId: "alpha",
  name: "big",
});
const RETAINED_SKILL_ID = usageItemId({ kind: "skill", name: "writer" });
const SWING_TOOL_ID = usageItemId({
  kind: "tool",
  serverId: "gamma",
  name: "swing",
});
const NOTES_SKILL_ID = usageItemId({ kind: "skill", name: "notes" });

function createMemorySettingsFile(initialText) {
  let content = initialText;
  return {
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
    },
    snapshot() {
      return content;
    },
  };
}

function collectElements(node, tag, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.tag === tag) out.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectElements(child, tag, out);
  }
  return out;
}

function textContent(node) {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object" || !Array.isArray(node.children)) {
    return "";
  }
  return node.children.map(textContent).join("");
}

function findSectionByHeading(view, heading) {
  for (const node of view.body) {
    const h2 = collectElements(node, "h2").find(
      (element) => textContent(element) === heading,
    );
    if (h2 !== undefined) return node;
  }
  return undefined;
}

function loadedActionIds(section) {
  return collectElements(section, "form").map((form) => {
    const hidden = collectElements(form, "input").find(
      (input) => input.attrs.name === "item",
    );
    return hidden?.attrs.value;
  });
}

function extractUnloadFormValues(view, itemId) {
  const loadedSection = findSectionByHeading(view, "Loaded items");
  assert.ok(loadedSection, "expected Loaded items section");
  const forms = collectElements(loadedSection, "form");
  const form = forms.find((candidate) =>
    collectElements(candidate, "input").some(
      (input) => input.attrs.name === "item" && input.attrs.value === itemId,
    ),
  );
  assert.ok(form, `expected rendered unload form for ${itemId}`);
  const values = {};
  for (const input of collectElements(form, "input")) {
    const name = input.attrs.name;
    const value = input.attrs.value;
    if (typeof name === "string" && typeof value === "string") {
      if (!Object.hasOwn(values, name)) values[name] = [];
      values[name].push(value);
    }
  }
  return values;
}

function assertDescendingSize(rows, label) {
  for (let i = 1; i < rows.length; i += 1) {
    assert.ok(
      rows[i - 1].tokens >= rows[i].tokens,
      `${label}: expected largest-first order at index ${i}: ${rows
        .map((r) => `${r.name}:${r.tokens}`)
        .join(", ")}`,
    );
  }
}

function stateFromUsage(usage) {
  const initial = startUsageContext({
    report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
    userSetting: null,
  });
  return applyUsageContext(initial, usage, MEASURE);
}

function expectedScoreAndWarning(state, settings, personPresent = true) {
  const report = getScoreInput(state);
  const { multiplier: _ignored, ...loadInput } = report.input;
  const score = scoreWithSettings(loadInput, settings);
  const warning = describeScore(score, {
    estimate: report.estimate,
    usageBasis: report.usageBasis,
    contextBasis: report.contextBasis,
    usageEstimate: report.usageEstimate,
    contextEstimate: report.contextEstimate,
    personPresent,
  });
  return { score, warning };
}

function toSettingsActionValues(settings) {
  return {
    action: ["save-levels"],
    warning: [String(settings.warning)],
    slowDown: [String(settings.slowDown)],
    strongWarning: [String(settings.strongWarning)],
    multiplier: [String(settings.multiplier)],
  };
}

function buildEstimatedEvents({
  swingUnloaded = false,
  writerUnloaded = false,
} = {}) {
  const events = [
    {
      kind: "tool",
      serverId: "alpha",
      name: "big",
      event: "loaded",
      text: "b".repeat(2_400),
    },
    {
      kind: "skill",
      name: "writer",
      event: "loaded",
      text: "w".repeat(1_600),
    },
    {
      kind: "tool",
      serverId: "gamma",
      name: "swing",
      event: "loaded",
      text: "s".repeat(1_200),
    },
    {
      kind: "skill",
      name: "notes",
      event: "loaded",
      text: "n".repeat(400),
    },
  ];
  if (swingUnloaded) {
    // Code-mode tool whose definition is not left in context after unload.
    events.splice(2, 1, {
      kind: "tool",
      serverId: "gamma",
      name: "swing",
      event: "loaded",
      codeMode: true,
    });
    events.push({
      kind: "tool",
      serverId: "gamma",
      name: "swing",
      event: "unloaded",
    });
  }
  if (writerUnloaded) {
    events.push({
      kind: "skill",
      name: "writer",
      event: "unloaded",
    });
  }
  return events;
}

function buildReportedItems({
  swingUnloaded = false,
  writerUnloaded = false,
} = {}) {
  const items = [
    {
      kind: "tool",
      serverId: "alpha",
      name: "big",
      tokens: 600,
      loaded: true,
      resident: false,
      inContext: true,
    },
    {
      kind: "skill",
      name: "writer",
      tokens: 400,
      loaded: !writerUnloaded,
      resident: false,
      inContext: true,
    },
    {
      kind: "skill",
      name: "notes",
      tokens: 100,
      loaded: true,
      resident: false,
      inContext: true,
    },
  ];
  if (!swingUnloaded) {
    items.splice(2, 0, {
      kind: "tool",
      serverId: "gamma",
      name: "swing",
      tokens: 300,
      loaded: true,
      resident: false,
      inContext: true,
    });
  }
  return items;
}

test("largest-first unload view across preference edit, unload, and reset with estimated items", async () => {
  const settingsFile = createMemorySettingsFile(undefined);
  const initialState = stateFromUsage({ events: buildEstimatedEvents() });
  const afterSwingUnload = stateFromUsage({
    events: buildEstimatedEvents({ swingUnloaded: true }),
  });
  const afterBothUnloads = stateFromUsage({
    events: buildEstimatedEvents({ swingUnloaded: true, writerUnloaded: true }),
  });

  const initialReport = getScoreInput(initialState);
  assert.equal(initialReport.usageBasis, "estimated");
  assert.equal(initialReport.usageEstimate, true);
  const { multiplier: _ignored, ...initialLoadInput } = initialReport.input;

  const prefs = createScorePreferencesFlow({
    file: settingsFile,
    loadInput: initialLoadInput,
    estimate: initialReport.estimate,
    usageBasis: initialReport.usageBasis,
    contextBasis: initialReport.contextBasis,
    usageEstimate: initialReport.usageEstimate,
    contextEstimate: initialReport.contextEstimate,
    personPresent: true,
  });

  // 1. Open defaults and verify initial largest-first unload view.
  const opened = await prefs.open();
  assert.deepEqual(opened.settings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(opened.problems, []);

  const defaultSnapshot = buildLoadedSnapshot(initialState, {
    settings: opened.settings,
  });
  const defaultExpected = expectedScoreAndWarning(
    initialState,
    DEFAULT_SCORE_SETTINGS,
  );
  assert.deepEqual(defaultSnapshot.warning, defaultExpected.warning);
  assert.equal(defaultExpected.score.display, "37");
  assert.equal(defaultExpected.score.level, "warning");
  assertDescendingSize(defaultSnapshot.loaded, "initial defaults");
  assert.deepEqual(
    defaultSnapshot.loaded.map((row) => row.id),
    [BIG_TOOL_ID, RETAINED_SKILL_ID, SWING_TOOL_ID, NOTES_SKILL_ID],
  );

  // Under defaults, removing gamma/swing leaves the warning level unchanged (37 -> 29, both warning).
  const defaultAfterSwing = expectedScoreAndWarning(
    afterSwingUnload,
    DEFAULT_SCORE_SETTINGS,
  );
  assert.equal(defaultAfterSwing.score.display, "29");
  assert.equal(defaultAfterSwing.score.level, "warning");

  // 2. Apply new multiplier and warning thresholds while the same items remain loaded.
  const edited = await prefs.handle(toSettingsActionValues(EDITED_SETTINGS));
  assert.deepEqual(edited.problems, []);
  assert.deepEqual(edited.settings, EDITED_SETTINGS);
  assert.equal(edited.score.display, "30");
  assert.equal(edited.score.level, "slow-down");

  const editedSnapshot = buildLoadedSnapshot(initialState, {
    settings: edited.settings,
  });
  const editedExpected = expectedScoreAndWarning(initialState, EDITED_SETTINGS);
  assert.deepEqual(editedSnapshot.warning, editedExpected.warning);
  assertDescendingSize(editedSnapshot.loaded, "edited before unload");
  assert.deepEqual(
    editedSnapshot.loaded.map((row) => row.id),
    [BIG_TOOL_ID, RETAINED_SKILL_ID, SWING_TOOL_ID, NOTES_SKILL_ID],
  );

  // 3. Render the unload view under edited settings and submit the rendered unload action for gamma/swing.
  const editedView = loadedItemsView(editedSnapshot);
  const unloadSwingValues = extractUnloadFormValues(editedView, SWING_TOOL_ID);

  let currentState = initialState;
  const unloadedIds = [];
  const deps = createUsageUnloadDeps({
    settings: edited.settings,
    readState() {
      return currentState;
    },
    async unload(id) {
      unloadedIds.push(id);
      if (id === SWING_TOOL_ID) {
        currentState = afterSwingUnload;
      } else if (id === RETAINED_SKILL_ID) {
        currentState = afterBothUnloads;
      }
      return { ok: true };
    },
  });

  const viewAfterSwing = await handleUnload(unloadSwingValues, deps);
  const expectedAfterSwing = expectedScoreAndWarning(
    afterSwingUnload,
    EDITED_SETTINGS,
  );
  assert.deepEqual(unloadedIds, [SWING_TOOL_ID]);
  assert.equal(expectedAfterSwing.score.display, "23.5");
  assert.equal(expectedAfterSwing.score.level, "warning");
  assert.notEqual(
    editedExpected.score.level,
    expectedAfterSwing.score.level,
    "removing gamma/swing must change the warning level under edited settings",
  );

  const htmlAfterSwing = renderNodes(viewAfterSwing.body);
  assert.ok(htmlAfterSwing.includes(expectedAfterSwing.warning.score));
  assert.ok(htmlAfterSwing.includes(expectedAfterSwing.warning.label));
  if (expectedAfterSwing.warning.message !== null) {
    assert.ok(htmlAfterSwing.includes(expectedAfterSwing.warning.message));
  }
  const loadedAfterSwing = findSectionByHeading(viewAfterSwing, "Loaded items");
  assert.deepEqual(loadedActionIds(loadedAfterSwing), [
    BIG_TOOL_ID,
    RETAINED_SKILL_ID,
    NOTES_SKILL_ID,
  ]);
  assert.equal(
    findSectionByHeading(viewAfterSwing, "Unloaded, but still counting"),
    undefined,
  );

  // 4. Submit rendered unload action for writer, which stays in context and still counts.
  const unloadWriterValues = extractUnloadFormValues(
    viewAfterSwing,
    RETAINED_SKILL_ID,
  );
  const viewAfterWriter = await handleUnload(unloadWriterValues, deps);
  const expectedAfterWriter = expectedScoreAndWarning(
    afterBothUnloads,
    EDITED_SETTINGS,
  );
  assert.deepEqual(unloadedIds, [SWING_TOOL_ID, RETAINED_SKILL_ID]);

  const refreshedSnapshot = buildLoadedSnapshot(afterBothUnloads, {
    settings: edited.settings,
  });
  assert.deepEqual(refreshedSnapshot.warning, expectedAfterWriter.warning);
  assert.equal(expectedAfterWriter.score.itemCount, 3);
  assert.equal(expectedAfterWriter.score.tokensUsed, 1100);
  assert.equal(expectedAfterWriter.score.display, "23.5");
  assert.equal(expectedAfterWriter.score.level, "warning");
  assertDescendingSize(refreshedSnapshot.loaded, "edited after writer unload");
  assertDescendingSize(
    refreshedSnapshot.staying,
    "edited staying after writer unload",
  );
  assert.deepEqual(
    refreshedSnapshot.loaded.map((row) => row.id),
    [BIG_TOOL_ID, NOTES_SKILL_ID],
  );
  assert.deepEqual(
    refreshedSnapshot.staying.map((row) => row.id),
    [RETAINED_SKILL_ID],
  );

  const htmlAfterWriter = renderNodes(viewAfterWriter.body);
  assert.ok(htmlAfterWriter.includes(expectedAfterWriter.warning.score));
  assert.ok(htmlAfterWriter.includes(expectedAfterWriter.warning.label));
  const stayingSection = findSectionByHeading(
    viewAfterWriter,
    "Unloaded, but still counting",
  );
  assert.ok(stayingSection);
  assert.deepEqual(collectElements(stayingSection, "button"), []);
  assert.match(textContent(stayingSection), /writer/);
  assert.match(viewAfterWriter.announcement ?? "", /Still counting: writer\./);

  // 5. Restore defaults and confirm score reverts and order stays largest-first.
  const reset = await prefs.handle({ action: ["reset-levels"] });
  assert.deepEqual(reset.problems, []);
  assert.deepEqual(reset.settings, DEFAULT_SCORE_SETTINGS);

  const restoredSnapshot = buildLoadedSnapshot(afterBothUnloads, {
    settings: reset.settings,
  });
  const restoredExpected = expectedScoreAndWarning(
    afterBothUnloads,
    DEFAULT_SCORE_SETTINGS,
  );
  assert.deepEqual(restoredSnapshot.warning, restoredExpected.warning);
  assert.equal(restoredExpected.score.display, "29");
  assert.equal(restoredExpected.score.level, "warning");
  assertDescendingSize(restoredSnapshot.loaded, "restored defaults loaded");
  assertDescendingSize(restoredSnapshot.staying, "restored defaults staying");
  assert.deepEqual(
    restoredSnapshot.loaded.map((row) => row.id),
    [BIG_TOOL_ID, NOTES_SKILL_ID],
  );
  assert.deepEqual(
    restoredSnapshot.staying.map((row) => row.id),
    [RETAINED_SKILL_ID],
  );

  const restoredView = loadedItemsView(restoredSnapshot);
  assert.deepEqual(
    loadedActionIds(findSectionByHeading(restoredView, "Loaded items")),
    [BIG_TOOL_ID, NOTES_SKILL_ID],
  );
});

test("measured (reported) snapshot agrees with scoreWithSettings across preference edit, unload, and reset", async () => {
  const settingsFile = createMemorySettingsFile(undefined);
  const initialState = stateFromUsage({
    reported: buildReportedItems(),
    events: [],
  });
  const afterSwingUnload = stateFromUsage({
    reported: buildReportedItems({ swingUnloaded: true }),
    events: [],
  });
  const afterBothUnloads = stateFromUsage({
    reported: buildReportedItems({ swingUnloaded: true, writerUnloaded: true }),
    events: [],
  });

  const initialReport = getScoreInput(initialState);
  assert.equal(initialReport.usageBasis, "reported");
  assert.equal(initialReport.usageEstimate, false);
  const { multiplier: _ignored, ...initialLoadInput } = initialReport.input;

  const prefs = createScorePreferencesFlow({
    file: settingsFile,
    loadInput: initialLoadInput,
    estimate: initialReport.estimate,
    usageBasis: initialReport.usageBasis,
    contextBasis: initialReport.contextBasis,
    usageEstimate: initialReport.usageEstimate,
    contextEstimate: initialReport.contextEstimate,
    personPresent: false,
  });

  const opened = await prefs.open();
  assert.deepEqual(opened.settings, DEFAULT_SCORE_SETTINGS);

  const edited = await prefs.handle(toSettingsActionValues(EDITED_SETTINGS));
  assert.deepEqual(edited.problems, []);
  assert.deepEqual(edited.settings, EDITED_SETTINGS);

  const beforeView = loadedItemsView(
    buildLoadedSnapshot(initialState, {
      settings: edited.settings,
      personPresent: false,
    }),
  );
  const swingValues = extractUnloadFormValues(beforeView, SWING_TOOL_ID);

  let currentState = initialState;
  const deps = createUsageUnloadDeps({
    settings: edited.settings,
    personPresent: false,
    readState() {
      return currentState;
    },
    async unload(id) {
      if (id === SWING_TOOL_ID) currentState = afterSwingUnload;
      if (id === RETAINED_SKILL_ID) currentState = afterBothUnloads;
      return { ok: true };
    },
  });

  const afterSwingView = await handleUnload(swingValues, deps);
  const writerValues = extractUnloadFormValues(
    afterSwingView,
    RETAINED_SKILL_ID,
  );
  const afterBothView = await handleUnload(writerValues, deps);

  const expectedEdited = expectedScoreAndWarning(
    afterBothUnloads,
    EDITED_SETTINGS,
    false,
  );
  const snapshotEdited = buildLoadedSnapshot(afterBothUnloads, {
    settings: edited.settings,
    personPresent: false,
  });
  assert.deepEqual(snapshotEdited.warning, expectedEdited.warning);
  assert.equal(expectedEdited.score.display, "23.5");
  assert.equal(expectedEdited.score.level, "warning");
  assert.equal(expectedEdited.warning.note, null);
  assertDescendingSize(snapshotEdited.loaded, "measured edited loaded");
  assertDescendingSize(snapshotEdited.staying, "measured edited staying");
  assert.deepEqual(
    loadedActionIds(findSectionByHeading(afterBothView, "Loaded items")),
    [BIG_TOOL_ID, NOTES_SKILL_ID],
  );
  assert.match(afterBothView.announcement ?? "", /Still counting: writer\./);

  // Restore defaults and verify order and scoreWithSettings agreement.
  const reset = await prefs.handle({ action: ["reset-levels"] });
  assert.deepEqual(reset.settings, DEFAULT_SCORE_SETTINGS);

  const snapshotReset = buildLoadedSnapshot(afterBothUnloads, {
    settings: reset.settings,
    personPresent: false,
  });
  const expectedReset = expectedScoreAndWarning(
    afterBothUnloads,
    DEFAULT_SCORE_SETTINGS,
    false,
  );
  assert.deepEqual(snapshotReset.warning, expectedReset.warning);
  assert.equal(expectedReset.score.display, "29");
  assert.equal(expectedReset.score.level, "warning");
  assertDescendingSize(snapshotReset.loaded, "measured reset loaded");
  assertDescendingSize(snapshotReset.staying, "measured reset staying");
  assert.deepEqual(
    snapshotReset.loaded.map((row) => row.id),
    [BIG_TOOL_ID, NOTES_SKILL_ID],
  );
  assert.deepEqual(
    snapshotReset.staying.map((row) => row.id),
    [RETAINED_SKILL_ID],
  );
});
