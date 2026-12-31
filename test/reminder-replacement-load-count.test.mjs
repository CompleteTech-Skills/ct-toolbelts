import test from "node:test";
import assert from "node:assert/strict";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import {
  newStarState,
  readStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";
import { createCommandEventRecorder } from "../packages/server/src/command-event-records.ts";

function createIsolatedEventFiles() {
  const locks = new Map();
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async append(path, text) {
      await appendFile(path, text, "utf8");
    },
    async truncate(path, byteLength) {
      const handle = await open(path, "r+");
      try {
        await handle.truncate(byteLength);
      } finally {
        await handle.close();
      }
    },
    async withLock(path, action) {
      const previous = locks.get(path) ?? Promise.resolve();
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
      });
      locks.set(path, current);
      await previous;
      try {
        return await action();
      } finally {
        if (locks.get(path) === current) locks.delete(path);
        release();
      }
    },
  };
}

function createLocalReminderStore(filePath) {
  let locked = Promise.resolve();
  let replaces = 0;

  const file = {
    async read() {
      try {
        return await readFile(filePath, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
      }
    },
    async replace(text) {
      replaces += 1;
      await writeFile(filePath, text, "utf8");
    },
    async withLock(action) {
      const previous = locked;
      let release;
      locked = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await action();
      } finally {
        release();
      }
    },
  };

  return {
    file,
    get replaces() {
      return replaces;
    },
    async readState() {
      return readStarState(await file.read());
    },
  };
}

async function createTempRoot(t, prefix) {
  const raw = await mkdtemp(join(tmpdir(), prefix));
  const root = await realpath(raw);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function createClock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++));
}

async function openHarness({ eventsRoot, sessionId, eventFiles, now, store }) {
  const events = await openSessionEvents({
    root: eventsRoot,
    sessionId,
    files: eventFiles,
    now,
  });
  const recorder = createCommandEventRecorder(events);
  const counter = openCommandReminderCount(store.file);
  return { events, recorder, counter };
}

function beltLoadItems(useNumber) {
  const mode = (useNumber - 1) % 3;
  // Rotate across unchanged reload, partial member overlap, and total replacement.
  if (mode === 0) {
    // Unchanged reload of the baseline pair.
    return {
      mode: "unchanged",
      items: [
        { kind: "skill", name: "alpha" },
        { kind: "tool", server: "srv-a", name: "read_alpha" },
      ],
    };
  }
  if (mode === 1) {
    // Partial overlap: keeps skill "alpha", replaces the tool member.
    return {
      mode: "partial-overlap",
      items: [
        { kind: "skill", name: "alpha" },
        { kind: "tool", server: "srv-b", name: `check_${useNumber}` },
      ],
    };
  }
  // Total replacement: no shared members with the previous pair.
  return {
    mode: "total-replacement",
    items: [
      { kind: "skill", name: `beta-${useNumber}` },
      { kind: "tool", server: "srv-c", name: `run_${useNumber}` },
    ],
  };
}

function buildScenario(useSameBeltName) {
  const steps = [];
  let lastItems = [
    { kind: "skill", name: "alpha" },
    { kind: "tool", server: "srv-a", name: "read_alpha" },
  ];
  const beltNameFor = (label, useNumber) =>
    useSameBeltName ? "shared-belt" : `${label}-${useNumber}`;

  for (let useNumber = 1; useNumber <= 30; useNumber++) {
    // Intersperse automatic startup loads before selected uses.
    if (useNumber === 1 || useNumber % 4 === 1) {
      steps.push({
        label: `auto-startup-${useNumber}`,
        expectedCounted: false,
        outcome: {
          command: "load",
          status: "loaded",
          name: beltNameFor("startup-belt", useNumber),
          cause: "automatic",
          isBelt: true,
          items: lastItems,
        },
      });
    }

    // Intersperse automatic replacements under the belt name before user actions.
    if (
      useNumber === 6 ||
      useNumber === 11 ||
      useNumber === 21 ||
      useNumber === 26
    ) {
      steps.push({
        label: `auto-replace-${useNumber}`,
        expectedCounted: false,
        outcome: {
          command: "load",
          status: "loaded",
          name: beltNameFor("auto-belt", useNumber),
          cause: "automatic",
          isBelt: true,
          items: [
            { kind: "skill", name: `auto-skill-${useNumber}` },
            {
              kind: "tool",
              server: "srv-auto",
              name: `auto_tool_${useNumber}`,
            },
          ],
        },
      });
    }

    // Intersperse single-item removals via separate unload commands.
    if (useNumber % 3 === 0) {
      steps.push({
        label: `remove-single-${useNumber}`,
        expectedCounted: false,
        outcome: {
          command: "unload",
          status: "unloaded",
          removed: [lastItems[lastItems.length - 1]],
        },
      });
    }

    // Separate belt unload before selected replacements.
    if (useNumber === 10 || useNumber === 20 || useNumber === 30) {
      steps.push({
        label: `unload-belt-${useNumber}`,
        expectedCounted: false,
        outcome: {
          command: "unload",
          status: "unloaded",
          belts: [beltNameFor("belt", useNumber - 1)],
          removed: [lastItems[0]],
        },
      });
    }

    // User replacement / reload under the same or distinct belt name.
    const { mode, items } = beltLoadItems(useNumber);
    lastItems = items;
    steps.push({
      label: `user-${mode}-${useNumber}`,
      expectedCounted: true,
      expectedUse: useNumber,
      outcome: {
        command: "load",
        status: "loaded",
        name: beltNameFor("belt", useNumber),
        cause: "user",
        isBelt: true,
        items,
      },
    });
  }

  return steps;
}

async function runScenario({
  t,
  sessionId,
  useSameBeltName,
  initialStarState,
  reopenAfterUses,
}) {
  const root = await createTempRoot(t, `reminder-replace-${sessionId}-`);
  const eventsRoot = join(root, "events");
  const statePath = join(root, "star-state.json");
  if (initialStarState !== null) {
    await writeFile(statePath, writeStarState(initialStarState), "utf8");
  }

  const eventFiles = createIsolatedEventFiles();
  const now = createClock();
  const store = createLocalReminderStore(statePath);
  let harness = await openHarness({
    eventsRoot,
    sessionId,
    eventFiles,
    now,
    store,
  });

  const steps = buildScenario(useSameBeltName);
  const results = [];
  const milestones = [];
  const reopenSet = new Set(reopenAfterUses);

  for (const step of steps) {
    const replacesBefore = store.replaces;
    const usesBefore = (await harness.counter.read()).uses;

    const batch = await harness.recorder.recordOutcome(step.outcome);
    assert.ok(batch.length >= 1, `${step.label} should produce command events`);

    if (!step.expectedCounted) {
      if (step.outcome.command === "unload") {
        assert.ok(
          batch.every((event) => event.type === "unload"),
          `${step.label} must only emit unload events`,
        );
      } else {
        assert.ok(
          batch.every(
            (event) => event.type === "load" && event.cause === "automatic",
          ),
          `${step.label} must only emit automatic load events`,
        );
      }
    }

    const result = await harness.counter.recordCommandBatch(batch);
    assert.equal(
      result.counted,
      step.expectedCounted,
      `${step.label} counted mismatch`,
    );

    if (step.expectedCounted) {
      assert.equal(result.state.uses, step.expectedUse);
      assert.equal(store.replaces, replacesBefore + 1);
      if (result.message !== null) {
        milestones.push([result.state.uses, result.message]);
      }
    } else {
      assert.equal(result.state.uses, usesBefore);
      assert.equal(result.message, null);
      assert.equal(store.replaces, replacesBefore);
    }

    results.push({
      label: step.label,
      counted: result.counted,
      uses: result.state.uses,
      message: result.message,
    });

    if (step.expectedCounted && reopenSet.has(step.expectedUse)) {
      const persistedEventCount = harness.events.list().length;
      const replacesAtReopen = store.replaces;
      const stateAtReopen = await store.readState();

      // Reopen both event log and reminder counter from local disk.
      harness = await openHarness({
        eventsRoot,
        sessionId,
        eventFiles,
        now,
        store,
      });

      assert.equal(harness.events.list().length, persistedEventCount);
      assert.deepEqual(await harness.counter.read(), stateAtReopen);
      assert.equal(store.replaces, replacesAtReopen);
    }
  }

  return { results, milestones, finalState: await store.readState() };
}

test("same-belt-name replacements match distinct belt names through use 30 (unstarred)", async (t) => {
  const reopenPoints = [4, 14, 24];

  const sameName = await runScenario({
    t,
    sessionId: "same-name-unstarred",
    useSameBeltName: true,
    initialStarState: null,
    reopenAfterUses: reopenPoints,
  });

  const distinctNames = await runScenario({
    t,
    sessionId: "distinct-names-unstarred",
    useSameBeltName: false,
    initialStarState: null,
    reopenAfterUses: reopenPoints,
  });

  assert.deepEqual(sameName.results, distinctNames.results);
  assert.deepEqual(sameName.milestones, [
    [5, "ask-tool-belts"],
    [10, "ask-author"],
    [15, "ask-tool-belts"],
    [20, "ask-author"],
    [25, "ask-tool-belts"],
    [30, "ask-author"],
  ]);
  assert.deepEqual(sameName.finalState, {
    ...newStarState,
    uses: 30,
  });
  assert.deepEqual(distinctNames.finalState, sameName.finalState);
});

test("same-belt-name replacements match distinct belt names through use 30 (supplied starred state)", async (t) => {
  const suppliedStarredState = {
    ...newStarState,
    toolBeltsStarred: true,
    thanked: true,
  };
  const reopenPoints = [4, 19, 29];

  const sameName = await runScenario({
    t,
    sessionId: "same-name-starred",
    useSameBeltName: true,
    initialStarState: suppliedStarredState,
    reopenAfterUses: reopenPoints,
  });

  const distinctNames = await runScenario({
    t,
    sessionId: "distinct-names-starred",
    useSameBeltName: false,
    initialStarState: suppliedStarredState,
    reopenAfterUses: reopenPoints,
  });

  assert.deepEqual(sameName.results, distinctNames.results);
  assert.deepEqual(sameName.milestones, [
    [5, "credit-author"],
    [10, "credit-author"],
    [15, "credit-author"],
    [20, "credit-author"],
    [25, "credit-author"],
    [30, "credit-author"],
  ]);
  assert.deepEqual(sameName.finalState, {
    ...suppliedStarredState,
    uses: 30,
  });
  assert.deepEqual(distinctNames.finalState, sameName.finalState);
});

test("unchanged reload, partial overlap, total replacement, automatic replacement, and separate removal", async (t) => {
  const root = await createTempRoot(t, "reminder-replace-focused-");
  const eventsRoot = join(root, "events");
  const statePath = join(root, "star-state.json");
  const eventFiles = createIsolatedEventFiles();
  const now = createClock();
  const store = createLocalReminderStore(statePath);

  const { recorder, counter } = await openHarness({
    eventsRoot,
    sessionId: "focused-sequence",
    eventFiles,
    now,
    store,
  });

  // 1. Initial user load under "work-belt" -> use 1
  const initialBatch = await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "work-belt",
    cause: "user",
    isBelt: true,
    items: [
      { kind: "skill", name: "notes" },
      { kind: "tool", server: "fs", name: "read_file" },
    ],
  });
  const initial = await counter.recordCommandBatch(initialBatch);
  assert.equal(initial.counted, true);
  assert.equal(initial.state.uses, 1);

  // 2. Unchanged reload under the same belt name -> use 2
  const unchangedBatch = await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "work-belt",
    cause: "user",
    isBelt: true,
    items: [
      { kind: "skill", name: "notes" },
      { kind: "tool", server: "fs", name: "read_file" },
    ],
  });
  const unchanged = await counter.recordCommandBatch(unchangedBatch);
  assert.equal(unchanged.counted, true);
  assert.equal(unchanged.state.uses, 2);

  // 3. Automatic replacement under the same belt name -> ignored
  const replacesBeforeAuto = store.replaces;
  const autoReplaceBatch = await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "work-belt",
    cause: "automatic",
    isBelt: true,
    items: [
      { kind: "skill", name: "other" },
      { kind: "tool", server: "net", name: "fetch" },
    ],
  });
  const autoReplace = await counter.recordCommandBatch(autoReplaceBatch);
  assert.equal(autoReplace.counted, false);
  assert.equal(autoReplace.state.uses, 2);
  assert.equal(autoReplace.message, null);
  assert.equal(store.replaces, replacesBeforeAuto);

  // 4. Separate single-item removal command -> ignored
  const removeSingleBatch = await recorder.recordOutcome({
    command: "unload",
    status: "unloaded",
    removed: [{ kind: "tool", server: "fs", name: "read_file" }],
  });
  const removeSingle = await counter.recordCommandBatch(removeSingleBatch);
  assert.equal(removeSingle.counted, false);
  assert.equal(removeSingle.state.uses, 2);
  assert.equal(removeSingle.message, null);
  assert.equal(store.replaces, replacesBeforeAuto);

  // 5. Partial member overlap replacement under same belt name -> use 3
  const partialBatch = await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "work-belt",
    cause: "user",
    isBelt: true,
    items: [
      { kind: "skill", name: "notes" },
      { kind: "tool", server: "search", name: "grep" },
    ],
  });
  const partial = await counter.recordCommandBatch(partialBatch);
  assert.equal(partial.counted, true);
  assert.equal(partial.state.uses, 3);

  // 6. Total replacement under same belt name -> use 4
  const totalBatch = await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "work-belt",
    cause: "user",
    isBelt: true,
    items: [
      { kind: "skill", name: "lint" },
      { kind: "tool", server: "ci", name: "run_checks" },
    ],
  });
  const total = await counter.recordCommandBatch(totalBatch);
  assert.equal(total.counted, true);
  assert.equal(total.state.uses, 4);

  // 7. Reopen across milestone 5, then load unchanged again -> use 5 asks for Tool Belts
  const reopened = await openHarness({
    eventsRoot,
    sessionId: "focused-sequence",
    eventFiles,
    now,
    store,
  });
  assert.equal((await reopened.counter.read()).uses, 4);

  const milestoneBatch = await reopened.recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "work-belt",
    cause: "user",
    isBelt: true,
    items: [
      { kind: "skill", name: "lint" },
      { kind: "tool", server: "ci", name: "run_checks" },
    ],
  });
  const milestone = await reopened.counter.recordCommandBatch(milestoneBatch);
  assert.equal(milestone.counted, true);
  assert.equal(milestone.state.uses, 5);
  assert.equal(milestone.message, "ask-tool-belts");
});
