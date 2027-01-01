import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { checkPinnedBeltsAgainstLibrary } from "../packages/core/src/pin-library-orphans.ts";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { previewPinProjectScopeExceptions } from "../packages/picker/src/pin-project-scope-exceptions.ts";

const projectA = resolve("/workspace/project-a");
const projectB = resolve("/workspace/project-b");
const targetBelt = "site-check";
const unrelatedBelt = "docs-kit";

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
  return { id, origin, name, version };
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

function createAvailabilitySteps() {
  const savedCopy = libraryEntry("saved", targetBelt, "1.0.0", "a".repeat(64));
  const importedCopy = libraryEntry(
    "imported",
    targetBelt,
    "1.1.0",
    "b".repeat(64),
  );
  const restoredNewVersion = libraryEntry(
    "saved",
    targetBelt,
    "2.0.0",
    "d".repeat(64),
  );
  const docsEntry = libraryEntry(
    "saved",
    unrelatedBelt,
    "1.0.0",
    "c".repeat(64),
  );
  const unreadableFiles = [
    "corrupt-z.json",
    "corrupt-a.json",
    "corrupt-a.json",
  ];
  const expectedUnreadable = ["corrupt-a.json", "corrupt-z.json"];

  return [
    {
      label: "both saved and imported copies present",
      listing: {
        entries: [savedCopy, importedCopy, docsEntry],
        unreadable: [],
      },
      targetState: "found",
      expectedTargetEntries: [importedCopy, savedCopy],
      expectedUnreadable: [],
    },
    {
      label: "saved copy removed, imported copy remains",
      listing: {
        entries: [importedCopy, docsEntry],
        unreadable: [],
      },
      targetState: "found",
      expectedTargetEntries: [importedCopy],
      expectedUnreadable: [],
    },
    {
      label: "remaining entry unreadable",
      listing: {
        entries: [docsEntry],
        unreadable: unreadableFiles,
      },
      targetState: "inconclusive",
      expectedTargetEntries: [],
      expectedUnreadable,
    },
    {
      label: "belt absent from complete listing",
      listing: {
        entries: [docsEntry],
        unreadable: [],
      },
      targetState: "unmatched",
      expectedTargetEntries: [],
      expectedUnreadable: [],
    },
    {
      label: "restored under a new version",
      listing: {
        entries: [restoredNewVersion, docsEntry],
        unreadable: [],
      },
      targetState: "found",
      expectedTargetEntries: [restoredNewVersion],
      expectedUnreadable: [],
    },
  ];
}

function assertReportForStep(report, step, targetScopes, unrelatedScopes) {
  const docsEntry = libraryEntry(
    "saved",
    unrelatedBelt,
    "1.0.0",
    "c".repeat(64),
  );

  if (step.targetState === "found") {
    assert.deepEqual(report, {
      found: [
        {
          belt: unrelatedBelt,
          scopes: unrelatedScopes,
          entries: [docsEntry],
        },
        {
          belt: targetBelt,
          scopes: targetScopes,
          entries: step.expectedTargetEntries,
        },
      ],
      unmatched: [],
      inconclusive: [],
      unreadable: step.expectedUnreadable,
    });
  } else if (step.targetState === "inconclusive") {
    assert.deepEqual(report, {
      found: [
        {
          belt: unrelatedBelt,
          scopes: unrelatedScopes,
          entries: [docsEntry],
        },
      ],
      unmatched: [],
      inconclusive: [
        {
          belt: targetBelt,
          scopes: targetScopes,
          unreadable: step.expectedUnreadable,
        },
      ],
      unreadable: step.expectedUnreadable,
    });
  } else {
    assert.deepEqual(report, {
      found: [
        {
          belt: unrelatedBelt,
          scopes: unrelatedScopes,
          entries: [docsEntry],
        },
      ],
      unmatched: [
        {
          belt: targetBelt,
          scopes: targetScopes,
        },
      ],
      inconclusive: [],
      unreadable: [],
    });
  }
}

async function seedStore(store, targetProject = projectA) {
  await store.pin({ belt: targetBelt, project: null, madeIn: "codex" });
  await store.pin({
    belt: targetBelt,
    project: targetProject,
    madeIn: "codex",
  });
  await store.pin({ belt: unrelatedBelt, project: null, madeIn: "codex" });
  await store.pin({ belt: unrelatedBelt, project: projectB, madeIn: "codex" });
  await store.pin({ belt: targetBelt, project: null, madeIn: "pi" });
  await store.pin({ belt: targetBelt, project: targetProject, madeIn: "pi" });
}

test("project exceptions stay accurate across origin loss, unreadable entry, and restore under a new version", async () => {
  const fixture = createMemoryPinFixture();
  const store = fixture.open();
  await seedStore(store);

  const initialPins = await store.list();
  const initialSnapshot = structuredClone(initialPins);
  const initialWrites = fixture.writes();
  const initialRaw = fixture.snapshot();

  const targetScopes = sortedScopes(
    initialPins.filter((pin) => pin.belt === targetBelt),
  );
  const unrelatedScopes = sortedScopes(
    initialPins.filter((pin) => pin.belt === unrelatedBelt),
  );

  const baselinePreview = await previewPinProjectScopeExceptions({
    pins: initialPins,
    agent: "codex",
    belt: targetBelt,
  });

  assert.equal(baselinePreview.hasEverySessionPin, true);
  assert.deepEqual(baselinePreview.keptProjects, [
    {
      project: projectA,
      remainsPinned: true,
      remainingScopes: [{ kind: "project", project: projectA }],
      currentBelts: [targetBelt, unrelatedBelt],
      nextSessionBelts: [targetBelt, unrelatedBelt],
    },
  ]);
  assert.deepEqual(baselinePreview.droppedProjects, [
    {
      project: projectB,
      remainsPinned: false,
      remainingScopes: [],
      currentBelts: [targetBelt, unrelatedBelt],
      nextSessionBelts: [unrelatedBelt],
    },
  ]);
  assert.deepEqual(baselinePreview.everySessionNextSessionBelts, [
    unrelatedBelt,
  ]);
  assert.deepEqual(baselinePreview.unaffectedAgents, [
    { belt: targetBelt, agent: "pi", project: null },
    { belt: targetBelt, agent: "pi", project: projectA },
  ]);

  const html = renderPage(baselinePreview.view);
  assert.ok(html.includes(projectA));
  assert.ok(html.includes(projectB));
  assert.ok(!html.includes("<form"));
  assert.ok(!html.includes("<button"));
  assert.ok(!html.includes('name="action"'));
  assert.match(html, /No pin has been removed/);

  for (const step of createAvailabilitySteps()) {
    const report = checkPinnedBeltsAgainstLibrary(initialPins, step.listing);
    assertReportForStep(report, step, targetScopes, unrelatedScopes);

    const preview = await previewPinProjectScopeExceptions({
      pins: initialPins,
      agent: "codex",
      belt: targetBelt,
    });
    assert.deepEqual(preview, baselinePreview, step.label);

    // Other agents and unrelated agents remain strictly separate at every step.
    assert.deepEqual(await store.forSession("pi", projectA), [targetBelt]);
    assert.deepEqual(await store.forSession("pi", null), [targetBelt]);
    assert.deepEqual(await store.forSession("pi", projectB), [targetBelt]);
    assert.deepEqual(await store.forSession("claude-code", projectA), []);
    assert.deepEqual(await store.forSession("antigravity", null), []);

    // Stored pins and supplied pin rows remain completely untouched.
    assert.deepEqual(initialPins, initialSnapshot, step.label);
    assert.equal(fixture.writes(), initialWrites, step.label);
    assert.equal(fixture.snapshot(), initialRaw, step.label);
  }
});

test("project pin stays effective even when its belt cannot be resolved and other agents stay separate", async () => {
  const fixture = createMemoryPinFixture();
  const store = fixture.open();
  await seedStore(store);

  assert.equal(
    await store.unpin({ belt: targetBelt, agent: "codex", project: null }),
    true,
  );
  const afterRemovalWrites = fixture.writes();
  const afterRemovalRaw = fixture.snapshot();

  const reopened = fixture.open();
  const afterPins = await reopened.list();
  const targetScopes = sortedScopes(
    afterPins.filter((pin) => pin.belt === targetBelt),
  );
  const unrelatedScopes = sortedScopes(
    afterPins.filter((pin) => pin.belt === unrelatedBelt),
  );

  assert.deepEqual(targetScopes, [
    { agent: "codex", project: projectA },
    { agent: "pi", project: null },
    { agent: "pi", project: projectA },
  ]);

  const previewAfter = await previewPinProjectScopeExceptions({
    pins: afterPins,
    agent: "codex",
    belt: targetBelt,
  });
  assert.equal(previewAfter.hasEverySessionPin, false);
  assert.deepEqual(
    previewAfter.keptProjects.map((entry) => entry.project),
    [projectA],
  );
  assert.deepEqual(
    previewAfter.droppedProjects.map((entry) => entry.project),
    [projectB],
  );
  assert.deepEqual(previewAfter.unaffectedAgents, [
    { belt: targetBelt, agent: "pi", project: null },
    { belt: targetBelt, agent: "pi", project: projectA },
  ]);

  for (const step of createAvailabilitySteps()) {
    const report = checkPinnedBeltsAgainstLibrary(afterPins, step.listing);
    assertReportForStep(report, step, targetScopes, unrelatedScopes);

    assert.deepEqual(await reopened.forSession("codex", projectA), [
      targetBelt,
      unrelatedBelt,
    ]);
    assert.deepEqual(await reopened.forSession("codex", projectB), [
      unrelatedBelt,
    ]);
    assert.deepEqual(await reopened.forSession("codex", null), [unrelatedBelt]);

    // The other agent's global and project scopes stay independent.
    assert.deepEqual(await reopened.forSession("pi", projectA), [targetBelt]);
    assert.deepEqual(await reopened.forSession("pi", null), [targetBelt]);
    assert.deepEqual(await reopened.forSession("claude-code", projectA), []);
    assert.deepEqual(await reopened.forSession("antigravity", null), []);

    assert.equal(fixture.writes(), afterRemovalWrites, step.label);
    assert.equal(fixture.snapshot(), afterRemovalRaw, step.label);
  }
});

test("preview and library checks leave stored pin files and project files untouched", async () => {
  const rawTemp = await mkdtemp(
    join(tmpdir(), "ct-toolbelts-pin-origin-loss-"),
  );
  const temp = await realpath(rawTemp);
  try {
    const settingsDir = join(temp, "settings");
    const realProjectA = join(temp, "project-a");
    await mkdir(realProjectA, { recursive: true });
    const pinFile = nodePinFile(settingsDir, realProjectA);
    const store = openPinStore(pinFile);
    await seedStore(store, realProjectA);

    const projectFile = join(realProjectA, "notes.txt");
    await writeFile(projectFile, "synthetic project file\n", "utf8");

    const rawBefore = await pinFile.read();
    const projectEntriesBefore = (await readdir(realProjectA)).sort();
    const projectFileBefore = await readFile(projectFile, "utf8");
    const pinsBefore = await store.list();

    const targetScopes = sortedScopes(
      pinsBefore.filter((pin) => pin.belt === targetBelt),
    );
    const unrelatedScopes = sortedScopes(
      pinsBefore.filter((pin) => pin.belt === unrelatedBelt),
    );

    for (const step of createAvailabilitySteps()) {
      const report = checkPinnedBeltsAgainstLibrary(pinsBefore, step.listing);
      assertReportForStep(report, step, targetScopes, unrelatedScopes);

      const preview = await previewPinProjectScopeExceptions({
        pins: pinsBefore,
        agent: "codex",
        belt: targetBelt,
      });
      assert.equal(preview.hasEverySessionPin, true);
      assert.deepEqual(
        preview.keptProjects.map((entry) => entry.project),
        [realProjectA],
      );
    }

    assert.equal(await pinFile.read(), rawBefore);
    assert.deepEqual(
      (await readdir(realProjectA)).sort(),
      projectEntriesBefore,
    );
    assert.equal(await readFile(projectFile, "utf8"), projectFileBefore);
    assert.equal((await readdir(realProjectA)).includes(".agents"), false);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
