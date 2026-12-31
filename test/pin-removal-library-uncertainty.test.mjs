import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { checkPinnedBeltsAgainstLibrary } from "../packages/core/src/pin-library-orphans.ts";
import { openPinStore } from "../packages/core/src/pin-store.ts";
import { previewPinEffectiveScope } from "../packages/picker/src/pin-effective-scope.ts";

const projectA = resolve("/workspace/project-a");
const otherProject = resolve("/workspace/project-b");
const beltName = "site-check";

function createMemoryPinFixture() {
  let contents = undefined;
  let replaceCount = 0;
  const file = {
    async read() {
      return contents;
    },
    async replace(next) {
      replaceCount += 1;
      contents = next;
    },
  };
  return {
    file,
    open: () => openPinStore(file),
    writes: () => replaceCount,
    snapshot: () => contents,
  };
}

function libraryEntry(origin, name, version, id) {
  return {
    id,
    origin,
    name,
    version,
  };
}

function sortedScopes(pins) {
  return [...pins]
    .map(({ agent, project }) => ({ agent, project }))
    .sort((a, b) => {
      if (a.agent !== b.agent) return a.agent < b.agent ? -1 : 1;
      if (a.project === b.project) return 0;
      if (a.project === null) return -1;
      if (b.project === null) return 1;
      return a.project < b.project ? -1 : 1;
    });
}

function createListings() {
  const savedEntry = libraryEntry("saved", beltName, "1.0.0", "a".repeat(64));
  const importedEntry = libraryEntry(
    "imported",
    beltName,
    "1.1.0",
    "b".repeat(64),
  );
  const unrelatedEntry = libraryEntry(
    "saved",
    "other-belt",
    "2.0.0",
    "c".repeat(64),
  );

  return {
    unreadable: {
      entries: [],
      unreadable: ["corrupt-z.json", "corrupt-a.json", "corrupt-a.json"],
    },
    completeWithoutBelt: {
      entries: [unrelatedEntry],
      unreadable: [],
    },
    repairedTwoOrigins: {
      entries: [savedEntry, importedEntry],
      unreadable: [],
    },
    expectedEntries: [importedEntry, savedEntry],
    expectedUnreadable: ["corrupt-a.json", "corrupt-z.json"],
  };
}

function assertAllListingsMatchScopes(pins, expectedPins, listings) {
  const scopes = sortedScopes(expectedPins);

  const unreadableReport = checkPinnedBeltsAgainstLibrary(
    pins,
    listings.unreadable,
  );
  assert.deepEqual(unreadableReport, {
    found: [],
    unmatched: [],
    inconclusive: [
      {
        belt: beltName,
        scopes,
        unreadable: listings.expectedUnreadable,
      },
    ],
    unreadable: listings.expectedUnreadable,
  });

  const missingReport = checkPinnedBeltsAgainstLibrary(
    pins,
    listings.completeWithoutBelt,
  );
  assert.deepEqual(missingReport, {
    found: [],
    unmatched: [{ belt: beltName, scopes }],
    inconclusive: [],
    unreadable: [],
  });

  const repairedReport = checkPinnedBeltsAgainstLibrary(
    pins,
    listings.repairedTwoOrigins,
  );
  assert.deepEqual(repairedReport, {
    found: [
      {
        belt: beltName,
        scopes,
        entries: listings.expectedEntries,
      },
    ],
    unmatched: [],
    inconclusive: [],
    unreadable: [],
  });
}

async function seedFixture(fixture) {
  const store = fixture.open();
  await store.pin({ belt: beltName, project: null, madeIn: "codex" });
  await store.pin({ belt: beltName, project: projectA, madeIn: "codex" });
  await store.pin({ belt: beltName, project: projectA, madeIn: "pi" });
  return {
    store,
    everySessionPin: { belt: beltName, agent: "codex", project: null },
    projectPin: { belt: beltName, agent: "codex", project: projectA },
    otherAgentPin: { belt: beltName, agent: "pi", project: projectA },
  };
}

test("preview matches library discovery before and after removing project pin then every-session pin", async () => {
  const fixture = createMemoryPinFixture();
  const { store, everySessionPin, projectPin, otherAgentPin } =
    await seedFixture(fixture);
  const listings = createListings();

  const initialPins = await store.list();
  const initialSnapshot = structuredClone(initialPins);
  const initialWrites = fixture.writes();
  const initialRaw = fixture.snapshot();

  // Before any removal: library uncertainty never writes or alters scopes.
  assertAllListingsMatchScopes(initialPins, initialPins, listings);
  const previewRemoveProject = await previewPinEffectiveScope({
    pins: initialPins,
    agent: "codex",
    project: projectA,
    removing: projectPin,
  });

  assert.deepEqual(previewRemoveProject, {
    currentBelts: [beltName],
    nextSessionBelts: [beltName],
    belts: [
      {
        belt: beltName,
        remainsPinned: true,
        remainingScopes: [{ kind: "every-session", project: null }],
      },
    ],
    unaffectedAgents: [otherAgentPin],
  });
  assert.deepEqual(initialPins, initialSnapshot);
  assert.equal(fixture.writes(), initialWrites);
  assert.equal(fixture.snapshot(), initialRaw);

  // Remove project scope for codex and reopen the fixture store.
  assert.equal(await store.unpin(projectPin), true);
  const afterProjectWrites = fixture.writes();
  const reopenedAfterProject = fixture.open();
  const afterProjectPins = await reopenedAfterProject.list();

  assert.deepEqual(afterProjectPins, [everySessionPin, otherAgentPin]);
  assert.deepEqual(
    await reopenedAfterProject.forSession("codex", projectA),
    previewRemoveProject.nextSessionBelts,
  );
  assert.deepEqual(await reopenedAfterProject.forSession("pi", projectA), [
    beltName,
  ]);
  assertAllListingsMatchScopes(afterProjectPins, afterProjectPins, listings);

  // Preview removing the remaining every-session scope for codex.
  const previewRemoveEverySession = await previewPinEffectiveScope({
    pins: afterProjectPins,
    agent: "codex",
    project: projectA,
    removing: everySessionPin,
  });
  assert.deepEqual(previewRemoveEverySession, {
    currentBelts: [beltName],
    nextSessionBelts: [],
    belts: [
      {
        belt: beltName,
        remainsPinned: false,
        remainingScopes: [],
      },
    ],
    unaffectedAgents: [otherAgentPin],
  });
  assert.equal(fixture.writes(), afterProjectWrites);

  // Remove every-session scope for codex; only the independent agent scope survives.
  assert.equal(await reopenedAfterProject.unpin(everySessionPin), true);
  const reopenedAfterBoth = fixture.open();
  const survivingPins = await reopenedAfterBoth.list();

  assert.deepEqual(survivingPins, [otherAgentPin]);
  assert.deepEqual(
    await reopenedAfterBoth.forSession("codex", projectA),
    previewRemoveEverySession.nextSessionBelts,
  );
  assert.deepEqual(await reopenedAfterBoth.forSession("codex", null), []);
  assert.deepEqual(await reopenedAfterBoth.forSession("pi", projectA), [
    beltName,
  ]);
  assert.deepEqual(await reopenedAfterBoth.forSession("pi", otherProject), []);
  assertAllListingsMatchScopes(survivingPins, survivingPins, listings);

  // Confirm removing the independent agent scope leaves an empty store across all listings.
  const previewRemoveOtherAgent = await previewPinEffectiveScope({
    pins: survivingPins,
    agent: "pi",
    project: projectA,
    removing: otherAgentPin,
  });
  assert.deepEqual(previewRemoveOtherAgent, {
    currentBelts: [beltName],
    nextSessionBelts: [],
    belts: [{ belt: beltName, remainsPinned: false, remainingScopes: [] }],
    unaffectedAgents: [],
  });

  assert.equal(await reopenedAfterBoth.unpin(otherAgentPin), true);
  const reopenedEmpty = fixture.open();
  assert.deepEqual(await reopenedEmpty.list(), []);
  assert.deepEqual(
    checkPinnedBeltsAgainstLibrary(
      await reopenedEmpty.list(),
      listings.unreadable,
    ),
    {
      found: [],
      unmatched: [],
      inconclusive: [],
      unreadable: listings.expectedUnreadable,
    },
  );
  assert.deepEqual(
    checkPinnedBeltsAgainstLibrary(
      await reopenedEmpty.list(),
      listings.completeWithoutBelt,
    ),
    { found: [], unmatched: [], inconclusive: [], unreadable: [] },
  );
  assert.deepEqual(
    checkPinnedBeltsAgainstLibrary(
      await reopenedEmpty.list(),
      listings.repairedTwoOrigins,
    ),
    { found: [], unmatched: [], inconclusive: [], unreadable: [] },
  );
});

test("preview matches library discovery before and after removing every-session pin then project pin", async () => {
  const fixture = createMemoryPinFixture();
  const { store, everySessionPin, projectPin, otherAgentPin } =
    await seedFixture(fixture);
  const listings = createListings();

  const initialPins = await store.list();
  const initialWrites = fixture.writes();

  const previewRemoveEverySession = await previewPinEffectiveScope({
    pins: initialPins,
    agent: "codex",
    project: projectA,
    removing: everySessionPin,
  });
  assert.deepEqual(previewRemoveEverySession, {
    currentBelts: [beltName],
    nextSessionBelts: [beltName],
    belts: [
      {
        belt: beltName,
        remainsPinned: true,
        remainingScopes: [{ kind: "project", project: projectA }],
      },
    ],
    unaffectedAgents: [otherAgentPin],
  });
  assertAllListingsMatchScopes(initialPins, initialPins, listings);
  assert.equal(fixture.writes(), initialWrites);

  // Removing every-session leaves project scope active for projectA, not for otherProject.
  assert.equal(await store.unpin(everySessionPin), true);
  const reopenedAfterEvery = fixture.open();
  const afterEveryPins = await reopenedAfterEvery.list();

  assert.deepEqual(afterEveryPins, [projectPin, otherAgentPin]);
  assert.deepEqual(
    await reopenedAfterEvery.forSession("codex", projectA),
    previewRemoveEverySession.nextSessionBelts,
  );
  assert.deepEqual(
    await reopenedAfterEvery.forSession("codex", otherProject),
    [],
  );
  assert.deepEqual(await reopenedAfterEvery.forSession("pi", projectA), [
    beltName,
  ]);
  assertAllListingsMatchScopes(afterEveryPins, afterEveryPins, listings);

  // Preview and remove the surviving project scope for codex.
  const previewRemoveProject = await previewPinEffectiveScope({
    pins: afterEveryPins,
    agent: "codex",
    project: projectA,
    removing: projectPin,
  });
  assert.deepEqual(previewRemoveProject, {
    currentBelts: [beltName],
    nextSessionBelts: [],
    belts: [{ belt: beltName, remainsPinned: false, remainingScopes: [] }],
    unaffectedAgents: [otherAgentPin],
  });

  assert.equal(await reopenedAfterEvery.unpin(projectPin), true);
  const reopenedFinal = fixture.open();
  const finalPins = await reopenedFinal.list();

  assert.deepEqual(finalPins, [otherAgentPin]);
  assert.deepEqual(
    await reopenedFinal.forSession("codex", projectA),
    previewRemoveProject.nextSessionBelts,
  );
  assert.deepEqual(await reopenedFinal.forSession("pi", projectA), [beltName]);
  assertAllListingsMatchScopes(finalPins, finalPins, listings);
});

test("uncertainty never silently removes or transfers pins to another agent", async () => {
  const fixture = createMemoryPinFixture();
  const { store, everySessionPin, projectPin, otherAgentPin } =
    await seedFixture(fixture);
  const listings = createListings();

  const beforePins = await store.list();
  const beforeWrites = fixture.writes();
  const beforeRaw = fixture.snapshot();

  // Repeated checks with unreadable, empty, and repaired listings have zero side effects.
  assertAllListingsMatchScopes(beforePins, beforePins, listings);

  // Previewing a removal for an agent that has no matching scope leaves all pins intact.
  const previewWrongAgent = await previewPinEffectiveScope({
    pins: beforePins,
    agent: "pi",
    project: projectA,
    removing: { belt: beltName, agent: "pi", project: null },
  });
  assert.deepEqual(previewWrongAgent, {
    currentBelts: [beltName],
    nextSessionBelts: [beltName],
    belts: [
      {
        belt: beltName,
        remainsPinned: true,
        remainingScopes: [{ kind: "project", project: projectA }],
      },
    ],
    unaffectedAgents: [everySessionPin, projectPin],
  });

  // Unrelated agents never gain any of the pinned scopes.
  assert.deepEqual(await store.forSession("claude-code", projectA), []);
  assert.deepEqual(await store.forSession("antigravity", null), []);

  // Reopen the store to confirm nothing was mutated, removed, or transferred.
  const reopened = fixture.open();
  assert.equal(fixture.writes(), beforeWrites);
  assert.equal(fixture.snapshot(), beforeRaw);
  assert.deepEqual(await reopened.list(), [
    everySessionPin,
    projectPin,
    otherAgentPin,
  ]);
});
