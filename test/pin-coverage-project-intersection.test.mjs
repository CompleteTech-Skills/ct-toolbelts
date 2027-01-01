import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { openPinStore } from "../packages/core/src/pin-store.ts";
import { comparePinCoverageAcrossProjects } from "../packages/picker/src/pin-coverage-project-intersection.ts";

const alpha = resolve("/synthetic/alpha");
const beta = resolve("/synthetic/beta");
const gamma = resolve("/synthetic/gamma");

function memoryStore(pins) {
  let contents = JSON.stringify({ format: 1, pins });
  return openPinStore({
    async read() {
      return contents;
    },
    async replace(next) {
      contents = next;
    },
  });
}

test("reports common pins, their source, and belts present in only some projects", async () => {
  const store = memoryStore([
    { belt: "separate", agent: "codex", project: alpha },
    { belt: "separate", agent: "codex", project: beta },
    { belt: "global", agent: "codex", project: null },
    { belt: "global", agent: "codex", project: alpha },
    { belt: "alpha-only", agent: "codex", project: alpha },
    { belt: "other-agent", agent: "pi", project: alpha },
  ]);

  const result = await comparePinCoverageAcrossProjects({
    store,
    agent: "codex",
    projects: [
      { name: "Alpha", path: alpha },
      { name: "Beta", path: beta },
    ],
  });

  assert.equal(result.emptySelection, false);
  assert.deepEqual(result.projects, [
    { name: "Alpha", path: alpha, belts: ["separate", "global", "alpha-only"] },
    { name: "Beta", path: beta, belts: ["separate", "global"] },
  ]);
  assert.deepEqual(result.shared, [
    {
      belt: "separate",
      source: "project-pins",
      projectPins: ["Alpha", "Beta"],
    },
    {
      belt: "global",
      source: "every-session-and-project-pins",
      projectPins: ["Alpha"],
    },
  ]);
  assert.deepEqual(result.onlySome, [
    { belt: "alpha-only", projects: ["Alpha"] },
  ]);
  assert.deepEqual(await store.forSession("pi", alpha), ["other-agent"]);
});

test("removing a project recomputes the intersection and differences", async () => {
  const store = memoryStore([
    { belt: "alpha-and-beta", agent: "codex", project: alpha },
    { belt: "alpha-and-beta", agent: "codex", project: beta },
    { belt: "beta-only", agent: "codex", project: beta },
  ]);

  const result = await comparePinCoverageAcrossProjects({
    store,
    agent: "codex",
    projects: [{ name: "Beta", path: beta }],
  });

  assert.deepEqual(result.shared, [
    { belt: "alpha-and-beta", source: "project-pins", projectPins: ["Beta"] },
    { belt: "beta-only", source: "project-pins", projectPins: ["Beta"] },
  ]);
  assert.deepEqual(result.onlySome, []);
});

test("returns an explicit empty-selection result", async () => {
  const result = await comparePinCoverageAcrossProjects({
    store: memoryStore([{ belt: "anything", agent: "codex", project: gamma }]),
    agent: "codex",
    projects: [],
  });

  assert.deepEqual(result, {
    emptySelection: true,
    projects: [],
    shared: [],
    onlySome: [],
  });
});
