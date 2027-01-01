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
import { previewPinRemovalEffective } from "../packages/picker/src/pin-removal-effective-preview.ts";
import { previewPinEffectiveScope } from "../packages/picker/src/pin-effective-scope.ts";

const projectA = resolve("/work/project-a");
const projectB = resolve("/work/project-b");

const baseContexts = [
  { agent: "codex", project: projectA },
  { agent: "codex", project: projectB },
  { agent: "pi", project: projectA },
  { agent: "pi", project: projectB },
];

const otherEntry = {
  id: "a".repeat(64),
  origin: "saved",
  name: "other-agent-belt",
  version: "1.0.0",
};

const restoredSharedEntry = {
  id: "b".repeat(64),
  origin: "imported",
  name: "shared-belt",
  version: "1.2.0",
};

const incompleteListing = {
  entries: [otherEntry],
  unreadable: ["corrupt-z.json", "corrupt-a.json", "corrupt-a.json"],
};

const completeMissingListing = {
  entries: [otherEntry],
  unreadable: [],
};

const completeRestoredListing = {
  entries: [otherEntry, restoredSharedEntry],
  unreadable: [],
};

function makeBasePins() {
  return [
    { belt: "shared-belt", agent: "codex", project: null },
    { belt: "shared-belt", agent: "codex", project: projectA },
    { belt: "other-agent-belt", agent: "pi", project: projectA },
  ];
}

function createMemoryPinStore(initialPins) {
  let content = JSON.stringify({ format: 1, pins: initialPins });
  let writes = 0;
  const store = openPinStore({
    async read() {
      return content;
    },
    async replace(next) {
      writes += 1;
      content = next;
    },
  });
  return {
    store,
    getWrites() {
      return writes;
    },
  };
}

async function computeCoverage(store, contexts) {
  const coverage = [];
  for (const context of contexts) {
    coverage.push({
      agent: context.agent,
      project: context.project,
      belts: await store.forSession(context.agent, context.project),
    });
  }
  return coverage;
}

async function listTree(root, prefix = "") {
  const entries = await readdir(root, { withFileTypes: true });
  const names = [];
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    names.push(entry.isDirectory() ? `${rel}/` : rel);
    if (entry.isDirectory()) {
      names.push(...(await listTree(join(root, entry.name), rel)));
    }
  }
  return names;
}

test("removing the project scope keeps the unreadable belt pinned globally and matches store listing", async () => {
  const pins = makeBasePins();
  const snapshot = structuredClone(pins);
  const removing = { belt: "shared-belt", agent: "codex", project: projectA };

  const preview = previewPinRemovalEffective({
    pins,
    removing,
    contexts: baseContexts,
  });
  assert.deepEqual(pins, snapshot);

  const memory = createMemoryPinStore(pins);
  const removed = await memory.store.unpin(removing);
  assert.equal(removed, true);
  assert.equal(memory.getWrites(), 1);

  const actualPins = await memory.store.list();
  assert.deepEqual(preview.remainingPins, actualPins);
  assert.deepEqual(preview.unaffectedAgentPins, [
    { belt: "other-agent-belt", agent: "pi", project: projectA },
  ]);

  const actualCoverage = await computeCoverage(memory.store, baseContexts);
  assert.deepEqual(
    preview.contexts.map((c) => ({
      agent: c.agent,
      project: c.project,
      belts: c.nextSessionBelts,
    })),
    actualCoverage,
  );
  assert.deepEqual(preview.contexts[0].noLongerStarts, []);
  assert.deepEqual(preview.contexts[1].noLongerStarts, []);
  assert.deepEqual(actualCoverage, [
    { agent: "codex", project: projectA, belts: ["shared-belt"] },
    { agent: "codex", project: projectB, belts: ["shared-belt"] },
    { agent: "pi", project: projectA, belts: ["other-agent-belt"] },
    { agent: "pi", project: projectB, belts: [] },
  ]);

  // Cross-check with previewPinEffectiveScope for both projects.
  const scopeA = await previewPinEffectiveScope({
    pins,
    agent: "codex",
    project: projectA,
    removing,
  });
  assert.deepEqual(scopeA.nextSessionBelts, ["shared-belt"]);
  assert.deepEqual(scopeA.belts, [
    {
      belt: "shared-belt",
      remainsPinned: true,
      remainingScopes: [{ kind: "every-session", project: null }],
    },
  ]);

  const scopeB = await previewPinEffectiveScope({
    pins,
    agent: "codex",
    project: projectB,
    removing,
  });
  assert.deepEqual(scopeB.nextSessionBelts, ["shared-belt"]);
  assert.deepEqual(scopeB.belts, [
    {
      belt: "shared-belt",
      remainsPinned: true,
      remainingScopes: [{ kind: "every-session", project: null }],
    },
  ]);

  // Incomplete library listing marks the remaining global pin inconclusive, not absent.
  const report = checkPinnedBeltsAgainstLibrary(actualPins, incompleteListing);
  assert.deepEqual(report, {
    found: [
      {
        belt: "other-agent-belt",
        scopes: [{ agent: "pi", project: projectA }],
        entries: [otherEntry],
      },
    ],
    unmatched: [],
    inconclusive: [
      {
        belt: "shared-belt",
        scopes: [{ agent: "codex", project: null }],
        unreadable: ["corrupt-a.json", "corrupt-z.json"],
      },
    ],
    unreadable: ["corrupt-a.json", "corrupt-z.json"],
  });
});

test("removing the global scope keeps the unreadable belt pinned in projectA only and drops projectB", async () => {
  const pins = makeBasePins();
  const snapshot = structuredClone(pins);
  const removing = { belt: "shared-belt", agent: "codex", project: null };

  const preview = previewPinRemovalEffective({
    pins,
    removing,
    contexts: baseContexts,
  });
  assert.deepEqual(pins, snapshot);

  const memory = createMemoryPinStore(pins);
  const removed = await memory.store.unpin(removing);
  assert.equal(removed, true);
  assert.equal(memory.getWrites(), 1);

  const actualPins = await memory.store.list();
  assert.deepEqual(preview.remainingPins, actualPins);
  assert.deepEqual(preview.unaffectedAgentPins, [
    { belt: "other-agent-belt", agent: "pi", project: projectA },
  ]);

  const actualCoverage = await computeCoverage(memory.store, baseContexts);
  assert.deepEqual(
    preview.contexts.map((c) => ({
      agent: c.agent,
      project: c.project,
      belts: c.nextSessionBelts,
    })),
    actualCoverage,
  );
  assert.deepEqual(preview.contexts[0].noLongerStarts, []);
  assert.deepEqual(preview.contexts[1].noLongerStarts, ["shared-belt"]);
  assert.deepEqual(actualCoverage, [
    { agent: "codex", project: projectA, belts: ["shared-belt"] },
    { agent: "codex", project: projectB, belts: [] },
    { agent: "pi", project: projectA, belts: ["other-agent-belt"] },
    { agent: "pi", project: projectB, belts: [] },
  ]);

  const scopeA = await previewPinEffectiveScope({
    pins,
    agent: "codex",
    project: projectA,
    removing,
  });
  assert.deepEqual(scopeA.nextSessionBelts, ["shared-belt"]);
  assert.deepEqual(scopeA.belts, [
    {
      belt: "shared-belt",
      remainsPinned: true,
      remainingScopes: [{ kind: "project", project: projectA }],
    },
  ]);

  const scopeB = await previewPinEffectiveScope({
    pins,
    agent: "codex",
    project: projectB,
    removing,
  });
  assert.deepEqual(scopeB.nextSessionBelts, []);
  assert.deepEqual(scopeB.belts, [
    {
      belt: "shared-belt",
      remainsPinned: false,
      remainingScopes: [],
    },
  ]);

  const report = checkPinnedBeltsAgainstLibrary(actualPins, incompleteListing);
  assert.deepEqual(report, {
    found: [
      {
        belt: "other-agent-belt",
        scopes: [{ agent: "pi", project: projectA }],
        entries: [otherEntry],
      },
    ],
    unmatched: [],
    inconclusive: [
      {
        belt: "shared-belt",
        scopes: [{ agent: "codex", project: projectA }],
        unreadable: ["corrupt-a.json", "corrupt-z.json"],
      },
    ],
    unreadable: ["corrupt-a.json", "corrupt-z.json"],
  });
});

test("removing the other agent's pin leaves both unreadable belt scopes untouched", async () => {
  const pins = makeBasePins();
  const removing = {
    belt: "other-agent-belt",
    agent: "pi",
    project: projectA,
  };

  const preview = previewPinRemovalEffective({
    pins,
    removing,
    contexts: baseContexts,
  });

  const memory = createMemoryPinStore(pins);
  assert.equal(await memory.store.unpin(removing), true);

  const actualPins = await memory.store.list();
  assert.deepEqual(preview.remainingPins, actualPins);
  assert.deepEqual(preview.unaffectedAgentPins, [
    { belt: "shared-belt", agent: "codex", project: null },
    { belt: "shared-belt", agent: "codex", project: projectA },
  ]);

  const actualCoverage = await computeCoverage(memory.store, baseContexts);
  assert.deepEqual(
    preview.contexts.map((c) => ({
      agent: c.agent,
      project: c.project,
      belts: c.nextSessionBelts,
    })),
    actualCoverage,
  );
  assert.deepEqual(preview.contexts[2].noLongerStarts, ["other-agent-belt"]);
  assert.deepEqual(actualCoverage, [
    { agent: "codex", project: projectA, belts: ["shared-belt"] },
    { agent: "codex", project: projectB, belts: ["shared-belt"] },
    { agent: "pi", project: projectA, belts: [] },
    { agent: "pi", project: projectB, belts: [] },
  ]);

  const report = checkPinnedBeltsAgainstLibrary(actualPins, incompleteListing);
  assert.deepEqual(report, {
    found: [],
    unmatched: [],
    inconclusive: [
      {
        belt: "shared-belt",
        scopes: [
          { agent: "codex", project: null },
          { agent: "codex", project: projectA },
        ],
        unreadable: ["corrupt-a.json", "corrupt-z.json"],
      },
    ],
    unreadable: ["corrupt-a.json", "corrupt-z.json"],
  });
});

test("resolving the library read alone distinguishes inconclusive from confirmed absence without changing scope", async () => {
  const memory = createMemoryPinStore(makeBasePins());
  const beforePins = await memory.store.list();
  const beforeCoverage = await computeCoverage(memory.store, baseContexts);

  const inconclusiveReport = checkPinnedBeltsAgainstLibrary(
    await memory.store.list(),
    incompleteListing,
  );
  assert.equal(inconclusiveReport.inconclusive.length, 1);
  assert.equal(inconclusiveReport.inconclusive[0].belt, "shared-belt");
  assert.deepEqual(inconclusiveReport.unmatched, []);
  assert.deepEqual(inconclusiveReport.unreadable, [
    "corrupt-a.json",
    "corrupt-z.json",
  ]);

  // Complete read with belt still missing confirms absence.
  const absentReport = checkPinnedBeltsAgainstLibrary(
    await memory.store.list(),
    completeMissingListing,
  );
  assert.deepEqual(absentReport.inconclusive, []);
  assert.deepEqual(absentReport.unreadable, []);
  assert.deepEqual(absentReport.unmatched, [
    {
      belt: "shared-belt",
      scopes: [
        { agent: "codex", project: null },
        { agent: "codex", project: projectA },
      ],
    },
  ]);

  // Complete read with belt restored moves it to found.
  const restoredReport = checkPinnedBeltsAgainstLibrary(
    await memory.store.list(),
    completeRestoredListing,
  );
  assert.deepEqual(restoredReport.inconclusive, []);
  assert.deepEqual(restoredReport.unmatched, []);
  assert.deepEqual(restoredReport.unreadable, []);
  assert.deepEqual(restoredReport.found, [
    {
      belt: "other-agent-belt",
      scopes: [{ agent: "pi", project: projectA }],
      entries: [otherEntry],
    },
    {
      belt: "shared-belt",
      scopes: [
        { agent: "codex", project: null },
        { agent: "codex", project: projectA },
      ],
      entries: [restoredSharedEntry],
    },
  ]);

  // None of the library checks mutated pins, scopes, or coverage.
  assert.equal(memory.getWrites(), 0);
  assert.deepEqual(await memory.store.list(), beforePins);
  assert.deepEqual(
    await computeCoverage(memory.store, baseContexts),
    beforeCoverage,
  );
});

test("previewing and removing pins with an unreadable library leaves agent and project files untouched", async () => {
  const temp = await realpath(
    await mkdtemp(join(tmpdir(), "ct-toolbelts-pin-unreadable-")),
  );
  try {
    const settingsRoot = join(temp, "settings");
    const localProjectA = join(temp, "project-a");
    const localProjectB = join(temp, "project-b");
    const skillsDirA = join(localProjectA, ".agents", "skills");
    const skillsDirB = join(localProjectB, ".agents", "skills");
    await mkdir(skillsDirA, { recursive: true });
    await mkdir(skillsDirB, { recursive: true });

    const sentinelA = join(skillsDirA, "keep.txt");
    const sentinelB = join(skillsDirB, "keep.txt");
    await writeFile(sentinelA, "project-a-agent-data\n", "utf8");
    await writeFile(sentinelB, "project-b-agent-data\n", "utf8");

    const beforeTreeA = await listTree(localProjectA);
    const beforeTreeB = await listTree(localProjectB);

    const store = openPinStore(nodePinFile(settingsRoot, localProjectA));
    await store.pin({ belt: "shared-belt", project: null, madeIn: "codex" });
    await store.pin({
      belt: "shared-belt",
      project: localProjectA,
      madeIn: "codex",
    });
    await store.pin({
      belt: "other-agent-belt",
      project: localProjectA,
      madeIn: "pi",
    });

    const beforePins = await store.list();
    const preview = previewPinRemovalEffective({
      pins: beforePins,
      removing: { belt: "shared-belt", agent: "codex", project: localProjectA },
      contexts: [
        { agent: "codex", project: localProjectA },
        { agent: "codex", project: localProjectB },
        { agent: "pi", project: localProjectA },
        { agent: "pi", project: localProjectB },
      ],
    });
    const orphanReport = checkPinnedBeltsAgainstLibrary(
      beforePins,
      incompleteListing,
    );
    assert.equal(orphanReport.inconclusive.length, 1);

    assert.equal(
      await store.unpin({
        belt: "shared-belt",
        agent: "codex",
        project: localProjectA,
      }),
      true,
    );
    assert.deepEqual(await store.list(), preview.remainingPins);

    // Agent and project directories remain completely unchanged.
    assert.deepEqual(await listTree(localProjectA), beforeTreeA);
    assert.deepEqual(await listTree(localProjectB), beforeTreeB);
    assert.equal(await readFile(sentinelA, "utf8"), "project-a-agent-data\n");
    assert.equal(await readFile(sentinelB, "utf8"), "project-b-agent-data\n");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
