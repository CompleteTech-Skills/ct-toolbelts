import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  prepareSkill,
  prepareTools,
} from "../packages/server/src/belt-item-prepare.ts";

const skill = {
  kind: "skill",
  name: "sample",
  repo: "example/skills",
  path: "skills/sample",
  commit: "a".repeat(40),
};
const allowed = {
  outcome: "allowed",
  reason: "approved",
  requiresHumanApproval: false,
};
const report = {
  evidence: "passed",
  summary: "clean",
  findings: [],
  failures: [],
  skillSha256: "hash",
};

async function folderFixture(t, commit = skill.commit) {
  const path = await mkdtemp(join(tmpdir(), "belt-item-prepare-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  await writeFile(
    join(path, "SKILL.md"),
    "---\ndescription: A sample skill\n---\nBody\n",
  );
  return {
    path,
    files: ["SKILL.md"],
    identity: { repository: "example/skills", folder: skill.path, commit },
  };
}

function skillDeps(overrides = {}) {
  const calls = [];
  const added = [];
  const removed = [];
  const entries = new Map();
  return {
    calls,
    added,
    removed,
    deps: {
      async decide(operation, _item, evidence) {
        calls.push(["decide", operation, evidence]);
        return allowed;
      },
      async download() {
        calls.push(["download"]);
        return overrides.folder;
      },
      async scan() {
        calls.push(["scan"]);
        return overrides.report ?? report;
      },
      reader: {
        add(value) {
          calls.push(["add"]);
          entries.set(value.name, value);
          added.push(value);
        },
        get(name) {
          return entries.get(name);
        },
        remove(name) {
          entries.delete(name);
          removed.push(name);
        },
      },
      isLoaded: (name) => overrides.loaded?.includes(name) ?? false,
      ...overrides.deps,
    },
  };
}

test("skill preparation follows approval, download, scan, approval, describe, add order", async (t) => {
  const cached = await folderFixture(t);
  const state = skillDeps({ folder: cached });
  const prepared = await prepareSkill(skill, state.deps);
  assert.deepEqual(
    state.calls.map((call) => call[0]),
    ["decide", "download", "scan", "decide", "add"],
  );
  assert.deepEqual(state.calls[0], ["decide", "download", "missing"]);
  assert.deepEqual(state.calls[3], ["decide", "load", "passed"]);
  assert.equal(prepared.ready[0].name, "sample");
  await prepared.release();
  assert.deepEqual(state.removed, ["sample"]);
});

test("download is never called when the first approval is not allowed", async () => {
  let downloads = 0;
  const prepared = await prepareSkill(skill, {
    decide: async () => ({
      ...allowed,
      outcome: "approval-required",
      reason: "ask first",
    }),
    download: async () => {
      downloads++;
      throw new Error("unexpected");
    },
    scan: async () => report,
    reader: { add() {}, get() {}, remove() {} },
    isLoaded: () => false,
  });
  assert.equal(downloads, 0);
  assert.deepEqual(prepared.failed, [
    { label: "sample", status: "waiting", reason: "ask first" },
  ]);
});

test("thrown preparation errors return one failed entry", async () => {
  const prepared = await prepareSkill(skill, {
    decide: async () => allowed,
    download: async () => {
      throw new Error("offline download failed");
    },
    scan: async () => report,
    reader: { add() {}, get() {}, remove() {} },
    isLoaded: () => false,
  });
  assert.deepEqual(prepared.failed, [
    { label: "sample", status: "failed", reason: "offline download failed" },
  ]);
});

test("failed scan blocks load approval even when the decision callback allows", async (t) => {
  const cached = await folderFixture(t);
  const failedReport = { ...report, evidence: "failed" };
  const state = skillDeps({ folder: cached, report: failedReport });
  const prepared = await prepareSkill(skill, state.deps);
  assert.equal(state.calls.filter((call) => call[0] === "decide").length, 1);
  assert.deepEqual(prepared.failed, [
    {
      label: "sample",
      status: "failed",
      reason: "The security scan failed; the item is paused.",
    },
  ]);
  assert.equal(state.added.length, 0);
});

test("a cached folder at the wrong commit is rejected", async (t) => {
  const state = skillDeps({ folder: await folderFixture(t, "b".repeat(40)) });
  const prepared = await prepareSkill(skill, state.deps);
  assert.equal(state.calls.filter((call) => call[0] === "decide").length, 1);
  assert.match(prepared.failed[0].reason, /commit/i);
});

test("approval-required waits while paused and unverified fail", async (t) => {
  const cached = await folderFixture(t);
  for (const [outcome, status] of [
    ["approval-required", "waiting"],
    ["paused", "failed"],
    ["unverified", "failed"],
  ]) {
    const state = skillDeps({
      folder: cached,
      deps: {
        decide: async (_op, _item, evidence) =>
          evidence === "missing"
            ? allowed
            : { ...allowed, outcome, reason: outcome },
      },
    });
    const prepared = await prepareSkill(skill, state.deps);
    assert.equal(prepared.failed[0].status, status);
    assert.equal(prepared.failed[0].reason, outcome);
  }
});

test("load soft-warning prefixes the shown description and release preserves earlier loads", async (t) => {
  const cached = await folderFixture(t);
  const state = skillDeps({
    folder: cached,
    loaded: ["sample"],
    deps: {
      decide: async (_op, _item, evidence) =>
        evidence === "missing"
          ? allowed
          : { ...allowed, outcome: "soft-warning" },
    },
  });
  const prepared = await prepareSkill(skill, state.deps);
  assert.match(prepared.ready[0].shown, /^Warning: updated since approval\. /);
  await prepared.release();
  await prepared.release();
  assert.deepEqual(state.removed, []);
});

test("releasing a same-named skill restores the previous reader entry", async (t) => {
  const cached = await folderFixture(t);
  const original = {
    kind: "skill",
    name: "sample",
    shown: "original",
    folder: cached,
  };
  const state = skillDeps({ folder: cached, loaded: ["sample"] });
  state.deps.reader.add(original);
  const prepared = await prepareSkill(skill, state.deps);
  assert.notEqual(state.deps.reader.get("sample"), original);
  await prepared.release();
  assert.equal(state.deps.reader.get("sample"), original);
});

test("tool preparation reports missing and held tools and maps loaded names", async () => {
  const item = {
    kind: "tool",
    server: "demo",
    tools: [
      { name: "one", fingerprint: "a" },
      { name: "two", fingerprint: "b" },
      { name: "three", fingerprint: "c" },
    ],
  };
  const unloaded = [];
  const loaded = new Set();
  const prepared = await prepareTools(item, {
    async load() {
      loaded.add("demo/one");
      return {
        items: [{ kind: "tool", name: "demo/one", shown: "first" }],
        missing: ["two"],
        held: ["three"],
      };
    },
    unload: (key) => {
      unloaded.push(key);
      loaded.delete(key);
    },
    isLoaded: (key) => loaded.has(key),
    listLoaded: () => [...loaded],
  });
  assert.deepEqual(prepared.ready, [
    { kind: "tool", server: "demo", name: "one", shown: "first" },
  ]);
  assert.deepEqual(
    prepared.failed.map((entry) => [entry.label, entry.status]),
    [
      ["demo/two", "failed"],
      ["demo/three", "waiting"],
    ],
  );
  await prepared.release();
  assert.deepEqual(unloaded, ["demo/one"]);
});

test("unexpected tool names fail and earlier loaded tools survive release", async () => {
  const item = {
    kind: "tool",
    server: "demo",
    tools: [{ name: "one", fingerprint: "a" }],
  };
  const unloaded = [];
  const loaded = new Set(["demo/other"]);
  const prepared = await prepareTools(item, {
    async load() {
      return {
        items: [{ kind: "tool", name: "demo/other", shown: "other" }],
        missing: [],
        held: [],
      };
    },
    unload: (key) => unloaded.push(key),
    isLoaded: (key) => loaded.has(key),
    listLoaded: () => [...loaded],
  });
  assert.equal(prepared.failed.length, 1);
  assert.match(prepared.failed[0].reason, /not requested/i);
  await prepared.release();
  assert.deepEqual(unloaded, []);
});

test("unexpected newly loaded tools are cleaned up while prior loads survive", async () => {
  const item = {
    kind: "tool",
    server: "demo",
    tools: [{ name: "one", fingerprint: "a" }],
  };
  const loaded = new Set(["demo/other"]);
  const unloaded = [];
  const prepared = await prepareTools(item, {
    async load() {
      loaded.add("demo/one");
      loaded.add("demo/new-other");
      return {
        items: [{ kind: "tool", name: "demo/new-other", shown: "other" }],
        missing: [],
        held: [],
      };
    },
    unload(key) {
      unloaded.push(key);
      loaded.delete(key);
    },
    isLoaded: (key) => loaded.has(key),
    listLoaded: () => [...loaded],
  });
  assert.match(prepared.failed[0].reason, /not requested/i);
  await prepared.release();
  assert.deepEqual(new Set(unloaded), new Set(["demo/one", "demo/new-other"]));
  assert.deepEqual([...loaded], ["demo/other"]);
});

test("tools newly loaded before a loader error are cleaned up", async () => {
  const item = {
    kind: "tool",
    server: "demo",
    tools: [{ name: "one", fingerprint: "a" }],
  };
  const loaded = new Set();
  const unloaded = [];
  const prepared = await prepareTools(item, {
    async load() {
      loaded.add("demo/one");
      loaded.add("demo/other");
      throw new Error("loader failed after installing tools");
    },
    unload(key) {
      unloaded.push(key);
      loaded.delete(key);
    },
    isLoaded: (key) => loaded.has(key),
    listLoaded: () => [...loaded],
  });
  await prepared.release();
  assert.deepEqual(new Set(unloaded), new Set(["demo/one", "demo/other"]));
  assert.deepEqual([...loaded], []);
});
