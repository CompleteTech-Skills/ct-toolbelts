import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { openPinStore } from "../packages/core/src/pin-store.ts";
import { comparePinCoverageAcrossProjects } from "../packages/picker/src/pin-coverage-project-intersection.ts";

const alpha = resolve("/synthetic/alpha");
const beta = resolve("/synthetic/beta");

function changingStore(revisions) {
  let readCount = 0;
  return {
    get readCount() {
      return readCount;
    },
    async list() {
      const revision = revisions[Math.min(readCount, revisions.length - 1)];
      readCount += 1;
      return revision.map((pin) => ({ ...pin }));
    },
    async forSession(agent, project) {
      const revision = revisions[Math.min(readCount, revisions.length - 1)];
      readCount += 1;
      const selectedProject = project === null ? null : resolve(project);
      const seen = new Set();
      const belts = [];
      for (const pin of revision) {
        if (pin.agent !== agent) continue;
        if (pin.project !== null && resolve(pin.project) !== selectedProject)
          continue;
        if (!seen.has(pin.belt)) {
          seen.add(pin.belt);
          belts.push(pin.belt);
        }
      }
      return belts;
    },
  };
}

function memoryStore(pins) {
  let contents = JSON.stringify({ format: 1, pins });
  let readCount = 0;
  const store = openPinStore({
    async read() {
      readCount += 1;
      return contents;
    },
    async replace(next) {
      contents = next;
    },
  });
  return {
    store,
    get readCount() {
      return readCount;
    },
  };
}

test("uses one saved pin revision for every selected project", async () => {
  const before = [{ belt: "shared", agent: "codex", project: alpha }];
  const after = [{ belt: "shared", agent: "codex", project: beta }];
  const store = changingStore([before, after]);

  const result = await comparePinCoverageAcrossProjects({
    store,
    agent: "codex",
    projects: [
      { name: "Alpha", path: alpha },
      { name: "Beta", path: beta },
    ],
  });

  assert.deepEqual(result.projects, [
    { name: "Alpha", path: alpha, belts: ["shared"] },
    { name: "Beta", path: beta, belts: [] },
  ]);
  assert.deepEqual(result.shared, []);
  assert.deepEqual(result.onlySome, [{ belt: "shared", projects: ["Alpha"] }]);
  assert.equal(store.readCount, 1);
});

test("matches pin store session semantics from one snapshot", async () => {
  const pins = [
    { belt: "project", agent: "codex", project: alpha },
    { belt: "global", agent: "codex", project: null },
    {
      belt: "other-project",
      agent: "codex",
      project: resolve("/synthetic/other"),
    },
    { belt: "other-agent", agent: "pi", project: alpha },
    { belt: "project", agent: "codex", project: alpha },
  ];
  const snapshot = memoryStore(pins);
  const { store } = snapshot;
  const expectedStore = memoryStore(pins).store;
  const projects = [
    { name: "Alpha", path: `${alpha}/../alpha` },
    { name: "Beta", path: beta },
  ];
  const expected = await Promise.all(
    projects.map(async (project) => ({
      ...project,
      belts: await expectedStore.forSession("codex", project.path),
    })),
  );
  const result = await comparePinCoverageAcrossProjects({
    store,
    agent: "codex",
    projects,
  });

  assert.deepEqual(result.projects, expected);
  assert.deepEqual(result.shared, [
    { belt: "global", source: "every-session", projectPins: [] },
  ]);
  assert.deepEqual(result.onlySome, [{ belt: "project", projects: ["Alpha"] }]);
  assert.equal(snapshot.readCount, 1);
});

test("reads the backing store once for a nonempty selection and not for an empty one", async () => {
  const snapshot = memoryStore([
    { belt: "alpha", agent: "codex", project: alpha },
    { belt: "beta", agent: "codex", project: beta },
  ]);

  await comparePinCoverageAcrossProjects({
    store: snapshot.store,
    agent: "codex",
    projects: [
      { name: "Alpha", path: alpha },
      { name: "Beta", path: beta },
    ],
  });
  assert.equal(snapshot.readCount, 1);

  const empty = memoryStore([]);
  const result = await comparePinCoverageAcrossProjects({
    store: empty.store,
    agent: "codex",
    projects: [],
  });
  assert.equal(result.emptySelection, true);
  assert.equal(empty.readCount, 0);
});
