import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import { handleUnload } from "../packages/picker/src/loaded-items.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import {
  buildLoadedSnapshot,
  createUsageUnloadDeps,
} from "../packages/picker/src/usage-unload-snapshot.ts";

const estimatedMeasure = (userSetting = 100_000) => ({
  phase: "start",
  report: { totalWindow: null, freeSpace: null },
  userSetting,
});

function memoryFile(initial) {
  let content = initial;
  return {
    get content() {
      return content;
    },
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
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
      (el) => textContent(el) === heading,
    );
    if (h2 !== undefined) return node;
  }
  return undefined;
}

function createEstimatedSession(initialEvents, userSetting = 100_000) {
  let state = startUsageContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting,
  });
  let events = [...initialEvents];
  let reads = 0;

  const sync = () => {
    state = applyUsageContext(state, { events }, estimatedMeasure(userSetting));
    return state;
  };
  sync();

  return {
    get reads() {
      return reads;
    },
    get state() {
      return state;
    },
    pushEvents(...more) {
      events = [...events, ...more];
    },
    readState() {
      reads += 1;
      return sync();
    },
  };
}

function expectedSnapshotEstimateNote(report) {
  if (report.usageEstimate === true && report.contextBasis === "user-setting") {
    return "Estimate: item sizes are estimated and context size uses your setting.";
  }
  return report.estimate
    ? "Estimate: the agent did not report its context size."
    : null;
}

function assertWarningsMatchExceptEstimateNote(snapshotWarning, flowWarning) {
  const { note: _snapshotNote, ...snapshotCore } = snapshotWarning;
  const { note: _flowNote, ...flowCore } = flowWarning;
  assert.deepEqual(snapshotCore, flowCore);
}

test("preferences flow and loaded snapshot share warnings across a rounded boundary, retained unload, and default restore", async () => {
  const skillId = usageItemId({ kind: "skill", name: "guide" });
  // 2 items totaling 9,584 tokens in 100,000 estimated context:
  // rawScore = (2 + 5 * 9.584) / 2 = 24.96 (< 25), display = "25".
  const session = createEstimatedSession(
    [
      {
        kind: "skill",
        name: "guide",
        event: "loaded",
        text: "g".repeat(9_384 * 4),
      },
      {
        kind: "tool",
        serverId: "docs",
        name: "read",
        event: "loaded",
        text: "d".repeat(200 * 4),
      },
    ],
    100_000,
  );

  const report = getScoreInput(session.state);
  assert.equal(report.estimate, true);
  const snapshotEstimateNote = expectedSnapshotEstimateNote(report);
  const { multiplier: _unused, ...loadInput } = report.input;

  const file = memoryFile(undefined);
  const flow = createScorePreferencesFlow({
    file,
    loadInput,
    estimate: report.estimate,
    personPresent: false,
  });

  // Defaults at the rounding boundary: rawScore < 25, displayed "25" -> warning.
  const initial = await flow.open();
  assert.deepEqual(initial.settings, DEFAULT_SCORE_SETTINGS);
  assert.ok(initial.score.rawScore < 25);
  assert.equal(initial.score.display, "25");
  assert.equal(initial.warning.level, "warning");
  assert.equal(initial.warning.confirm, "none");
  assert.equal(
    initial.warning.note,
    "Estimate: the agent did not report its context size.",
  );

  const defaultSnapshot = buildLoadedSnapshot(session.state, {
    personPresent: false,
  });
  const settingsSnapshot = buildLoadedSnapshot(session.state, {
    personPresent: false,
    settings: initial.settings,
  });
  assert.equal(defaultSnapshot.warning.note, snapshotEstimateNote);
  assert.equal(settingsSnapshot.warning.note, snapshotEstimateNote);
  assertWarningsMatchExceptEstimateNote(
    defaultSnapshot.warning,
    initial.warning,
  );
  assertWarningsMatchExceptEstimateNote(
    settingsSnapshot.warning,
    initial.warning,
  );

  // Move warning just above the displayed score "25" -> good.
  const toGood = await flow.handle({
    action: ["save-levels"],
    warning: ["25.1"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["5"],
  });
  assert.equal(toGood.warning.level, "good");
  const goodSnapshot = buildLoadedSnapshot(session.state, {
    personPresent: false,
    settings: toGood.settings,
  });
  assert.equal(goodSnapshot.warning.note, snapshotEstimateNote);
  assertWarningsMatchExceptEstimateNote(goodSnapshot.warning, toGood.warning);

  // Move slowDown to "25" -> slow-down.
  const toSlow = await flow.handle({
    action: ["save-levels"],
    warning: ["20"],
    slowDown: ["25"],
    strongWarning: ["75"],
    multiplier: ["5"],
  });
  assert.equal(toSlow.warning.level, "slow-down");
  const slowSnapshot = buildLoadedSnapshot(session.state, {
    personPresent: false,
    settings: toSlow.settings,
  });
  assert.equal(slowSnapshot.warning.note, snapshotEstimateNote);
  assertWarningsMatchExceptEstimateNote(slowSnapshot.warning, toSlow.warning);

  // Move strongWarning to "25" with personPresent: false -> strong-warning + waiting.
  const toStrong = await flow.handle({
    action: ["save-levels"],
    warning: ["10"],
    slowDown: ["20"],
    strongWarning: ["25"],
    multiplier: ["5"],
  });
  assert.equal(toStrong.warning.level, "strong-warning");
  assert.equal(toStrong.warning.confirm, "waiting");
  assert.equal(
    toStrong.warning.note,
    "Estimate: the agent did not report its context size.",
  );
  const strongSnapshot = buildLoadedSnapshot(session.state, {
    personPresent: false,
    settings: toStrong.settings,
  });
  assert.equal(strongSnapshot.warning.note, snapshotEstimateNote);
  assertWarningsMatchExceptEstimateNote(
    strongSnapshot.warning,
    toStrong.warning,
  );

  // Unload the retained skill through createUsageUnloadDeps; custom thresholds apply on reread.
  const deps = createUsageUnloadDeps({
    readState: () => session.readState(),
    personPresent: false,
    settings: toStrong.settings,
    async unload(id) {
      assert.equal(id, skillId);
      session.pushEvents({
        kind: "skill",
        name: "guide",
        event: "unloaded",
      });
      return { ok: true };
    },
  });

  const view = await handleUnload({ item: [skillId] }, deps);
  assert.equal(session.reads, 2);

  const afterUnload = buildLoadedSnapshot(session.state, {
    personPresent: false,
    settings: toStrong.settings,
  });
  assertWarningsMatchExceptEstimateNote(afterUnload.warning, toStrong.warning);
  assert.equal(afterUnload.warning.level, "strong-warning");
  assert.equal(afterUnload.warning.confirm, "waiting");
  assert.equal(
    afterUnload.warning.note,
    "Estimate: the agent did not report its context size.",
  );
  assert.deepEqual(
    afterUnload.staying.map((row) => row.id),
    [skillId],
  );
  assert.match(view.announcement ?? "", /Still counting: guide\./);
  assert.match(view.announcement ?? "", /25/);
  assert.match(
    textContent(findSectionByHeading(view, "Unloaded, but still counting")),
    /guide/,
  );
  assert.ok(
    view.body.map(textContent).join(" ").includes(snapshotEstimateNote),
  );

  // Change multiplier and verify preferences flow and snapshot still match.
  const higherMultiplier = await flow.handle({
    action: ["save-levels"],
    warning: ["25"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["10"],
  });
  assert.equal(higherMultiplier.settings.multiplier, 10);
  const higherMultiplierSnapshot = buildLoadedSnapshot(session.state, {
    personPresent: false,
    settings: higherMultiplier.settings,
  });
  assert.equal(higherMultiplierSnapshot.warning.note, snapshotEstimateNote);
  assertWarningsMatchExceptEstimateNote(
    higherMultiplierSnapshot.warning,
    higherMultiplier.warning,
  );

  // Restore defaults and verify snapshot matches both with explicit defaults and omitted settings.
  const restored = await flow.handle({ action: ["reset-levels"] });
  assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(restored.warning.score, "25");
  assert.equal(restored.warning.level, "warning");
  assert.equal(restored.warning.confirm, "none");
  assert.equal(
    restored.warning.note,
    "Estimate: the agent did not report its context size.",
  );
  const restoredSettingsSnapshot = buildLoadedSnapshot(session.state, {
    personPresent: false,
    settings: restored.settings,
  });
  assert.equal(restoredSettingsSnapshot.warning.note, snapshotEstimateNote);
  assertWarningsMatchExceptEstimateNote(
    restoredSettingsSnapshot.warning,
    restored.warning,
  );
  const restoredDefaultSnapshot = buildLoadedSnapshot(session.state, {
    personPresent: false,
  });
  assert.equal(restoredDefaultSnapshot.warning.note, snapshotEstimateNote);
  assertWarningsMatchExceptEstimateNote(
    restoredDefaultSnapshot.warning,
    restored.warning,
  );
});

test("refuses ambiguous settings + multiplier and invalid settings with no side effects", async () => {
  const session = createEstimatedSession([
    {
      kind: "skill",
      name: "notes",
      event: "loaded",
      text: "n".repeat(400),
    },
  ]);

  let reads = 0;
  let unloads = 0;
  const readState = () => {
    reads += 1;
    return session.state;
  };
  const unload = async () => {
    unloads += 1;
    return { ok: true };
  };

  assert.throws(
    () =>
      buildLoadedSnapshot(session.state, {
        settings: DEFAULT_SCORE_SETTINGS,
        multiplier: 10,
      }),
    /either settings or multiplier, not both/i,
  );

  assert.throws(
    () =>
      createUsageUnloadDeps({
        readState,
        unload,
        settings: DEFAULT_SCORE_SETTINGS,
        multiplier: 10,
      }),
    /either settings or multiplier, not both/i,
  );

  const invalid = {
    warning: 50,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5,
  };
  assert.throws(
    () => buildLoadedSnapshot(session.state, { settings: invalid }),
    /lower than slow down limit/i,
  );
  assert.throws(
    () => createUsageUnloadDeps({ readState, unload, settings: invalid }),
    /lower than slow down limit/i,
  );

  assert.equal(reads, 0);
  assert.equal(unloads, 0);
});

test("preserves legacy multiplier option and isolates deps from caller settings mutation", async () => {
  const session = createEstimatedSession(
    [
      {
        kind: "tool",
        serverId: "docs",
        name: "search",
        event: "loaded",
        text: "s".repeat(10_000 * 4),
      },
    ],
    100_000,
  );

  const snapshotLegacy = buildLoadedSnapshot(session.state, {
    multiplier: 10,
  });
  // (1 + 10 * 10) / 2 = 50.5 -> slow-down with default thresholds.
  assert.equal(snapshotLegacy.warning.score, "50.5");
  assert.equal(snapshotLegacy.warning.level, "slow-down");

  const depsLegacy = createUsageUnloadDeps({
    readState: () => session.state,
    unload: async () => ({ ok: true }),
    multiplier: 10,
  });
  assert.deepEqual((await depsLegacy.read()).warning, snapshotLegacy.warning);

  const callerSettings = {
    warning: 10,
    slowDown: 20,
    strongWarning: 30,
    multiplier: 5,
  };
  const depsWithSettings = createUsageUnloadDeps({
    readState: () => session.state,
    unload: async () => ({ ok: true }),
    personPresent: false,
    settings: callerSettings,
  });
  callerSettings.warning = 90;
  callerSettings.slowDown = 95;
  callerSettings.strongWarning = 99;
  callerSettings.multiplier = 1;

  const read = await depsWithSettings.read();
  assert.equal(read.warning.score, "25.5");
  assert.equal(read.warning.level, "slow-down");
  assert.equal(read.warning.confirm, "none");
});

test("preserves zero as a valid legacy multiplier in snapshots and unload deps", async () => {
  const session = createEstimatedSession(
    [
      {
        kind: "skill",
        name: "guide",
        event: "loaded",
        text: "g".repeat(400 * 4),
      },
    ],
    100_000,
  );

  const snapshot = buildLoadedSnapshot(session.state, { multiplier: 0 });
  assert.equal(snapshot.warning.score, "0.5");
  assert.equal(snapshot.warning.level, "good");

  const deps = createUsageUnloadDeps({
    readState: () => session.state,
    unload: async () => ({ ok: true }),
    multiplier: 0,
  });
  assert.deepEqual((await deps.read()).warning, snapshot.warning);
});
