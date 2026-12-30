import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";

function memoryFile(initial = undefined) {
  let content = initial;
  const writes = [];
  let reads = 0;
  return {
    get content() {
      return content;
    },
    get writes() {
      return writes;
    },
    get reads() {
      return reads;
    },
    setContent(next) {
      content = next;
    },
    async read() {
      reads += 1;
      return content;
    },
    async replace(text) {
      writes.push(text);
      content = text;
    },
  };
}

async function withTempDir(run) {
  const raw = await mkdtemp(join(tmpdir(), "ct-pin-store-"));
  const dir = await realpath(raw);
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("pin survives reopening and can be unpinned", async () => {
  await withTempDir(async (dir) => {
    const settingsDir = join(dir, "settings");
    const projectDir = join(dir, "project-a");
    const store1 = openPinStore(nodePinFile(settingsDir, projectDir));

    const created = await store1.pin({
      belt: "team/alpha",
      project: projectDir,
      madeIn: "claude-code",
    });
    assert.deepEqual(created, [
      {
        belt: "team/alpha",
        agent: "claude-code",
        project: resolve(projectDir),
      },
    ]);

    const raw = await readFile(join(settingsDir, "pins.json"), "utf8");
    const parsed = JSON.parse(raw);
    assert.equal(parsed.format, 1);
    assert.deepEqual(parsed.pins, created);

    // Reopen from disk
    const store2 = openPinStore(nodePinFile(settingsDir, projectDir));
    assert.deepEqual(await store2.list(), created);
    assert.deepEqual(await store2.forSession("claude-code", projectDir), [
      "team/alpha",
    ]);

    const removed = await store2.unpin(created[0]);
    assert.equal(removed, true);
    assert.equal(await store2.unpin(created[0]), false);

    // Reopen again after unpin
    const store3 = openPinStore(nodePinFile(settingsDir, projectDir));
    assert.deepEqual(await store3.list(), []);
    assert.deepEqual(await store3.forSession("claude-code", projectDir), []);
  });
});

test("pin applies only to madeIn when alsoIn is omitted", async () => {
  const file = memoryFile();
  const store = openPinStore(file);
  const project = resolve(join(tmpdir(), "proj-only-one"));

  const created = await store.pin({
    belt: "belt-one",
    project,
    madeIn: "codex",
  });
  assert.deepEqual(created, [{ belt: "belt-one", agent: "codex", project }]);

  assert.deepEqual(await store.forSession("codex", project), ["belt-one"]);
  assert.deepEqual(await store.forSession("claude-code", project), []);
  assert.deepEqual(await store.forSession("antigravity", project), []);
  assert.deepEqual(await store.forSession("pi", project), []);
});

test("alsoIn writes one line per unique agent and returns exactly those", async () => {
  const file = memoryFile();
  const store = openPinStore(file);
  const project = resolve(join(tmpdir(), "proj-also-in"));

  const created = await store.pin({
    belt: "belt-shared",
    project,
    madeIn: "claude-code",
    alsoIn: ["codex", "antigravity", "claude-code", "codex"],
  });
  assert.deepEqual(created, [
    { belt: "belt-shared", agent: "claude-code", project },
    { belt: "belt-shared", agent: "codex", project },
    { belt: "belt-shared", agent: "antigravity", project },
  ]);

  assert.deepEqual(await store.list(), created);
  assert.deepEqual(await store.forSession("claude-code", project), [
    "belt-shared",
  ]);
  assert.deepEqual(await store.forSession("codex", project), ["belt-shared"]);
  assert.deepEqual(await store.forSession("antigravity", project), [
    "belt-shared",
  ]);
  assert.deepEqual(await store.forSession("pi", project), []);
});

test("forSession returns every-session plus project pins once in pin order", async () => {
  const file = memoryFile();
  const store = openPinStore(file);
  const project = resolve(join(tmpdir(), "proj-order"));
  const otherProject = resolve(join(tmpdir(), "proj-other"));

  await store.pin({ belt: "global-first", project: null, madeIn: "pi" });
  await store.pin({ belt: "project-second", project, madeIn: "pi" });
  await store.pin({
    belt: "other-project",
    project: otherProject,
    madeIn: "pi",
  });
  await store.pin({ belt: "global-first", project, madeIn: "pi" });
  await store.pin({ belt: "global-third", project: null, madeIn: "pi" });

  assert.deepEqual(await store.forSession("pi", project), [
    "global-first",
    "project-second",
    "global-third",
  ]);
  assert.deepEqual(await store.forSession("pi", null), [
    "global-first",
    "global-third",
  ]);
});

test("parent and sibling folders do not match", async () => {
  const file = memoryFile();
  const store = openPinStore(file);
  const parent = resolve(join(tmpdir(), "workspace"));
  const child = join(parent, "app");
  const sibling = join(parent, "app-2");

  await store.pin({ belt: "parent-belt", project: parent, madeIn: "codex" });
  await store.pin({ belt: "child-belt", project: child, madeIn: "codex" });

  assert.deepEqual(await store.forSession("codex", child), ["child-belt"]);
  assert.deepEqual(await store.forSession("codex", sibling), []);
  assert.deepEqual(await store.forSession("codex", parent), ["parent-belt"]);
});

test("pinning twice adds nothing and unpin removes only the exact line", async () => {
  const file = memoryFile();
  const store = openPinStore(file);
  const project = resolve(join(tmpdir(), "proj-dup"));

  const first = await store.pin({
    belt: "dup-belt",
    project,
    madeIn: "claude-code",
  });
  const second = await store.pin({
    belt: "dup-belt",
    project,
    madeIn: "claude-code",
  });
  assert.deepEqual(first, second);
  assert.equal((await store.list()).length, 1);
  assert.equal(file.writes.length, 1);

  await store.pin({ belt: "dup-belt", project: null, madeIn: "claude-code" });
  await store.pin({ belt: "dup-belt", project, madeIn: "codex" });
  assert.equal((await store.list()).length, 3);

  assert.equal(
    await store.unpin({ belt: "dup-belt", agent: "claude-code", project }),
    true,
  );
  assert.deepEqual(await store.list(), [
    { belt: "dup-belt", agent: "claude-code", project: null },
    { belt: "dup-belt", agent: "codex", project },
  ]);
});

test("normalizes project paths with resolve and compares case only off win32", async () => {
  const file = memoryFile();
  const store = openPinStore(file);
  const base = resolve(join(tmpdir(), "CaseProj"));
  const unnormalized = join(base, "sub", "..");

  const created = await store.pin({
    belt: "norm-belt",
    project: unnormalized,
    madeIn: "claude-code",
  });
  assert.equal(created[0].project, base);

  const differentCase = join(tmpdir(), "caseproj");
  const expected = process.platform === "win32" ? ["norm-belt"] : [];
  assert.deepEqual(
    await store.forSession("claude-code", differentCase),
    expected,
  );
});

test("invalid agents, belts, and projects throw TypeError before any write", async () => {
  const file = memoryFile();
  const store = openPinStore(file);
  const project = resolve(join(tmpdir(), "valid-proj"));

  const badBelts = [
    "",
    "a".repeat(201),
    "has space",
    "has\ttab",
    "has\nnewline",
    "has\u0000nul",
    "has\u007fdel",
    123,
    null,
  ];
  for (const belt of badBelts) {
    await assert.rejects(
      () => store.pin({ belt, project, madeIn: "claude-code" }),
      TypeError,
    );
  }

  for (const agent of ["unknown", "", null, 42]) {
    await assert.rejects(
      () => store.pin({ belt: "ok", project, madeIn: agent }),
      TypeError,
    );
    await assert.rejects(
      () =>
        store.pin({
          belt: "ok",
          project,
          madeIn: "claude-code",
          alsoIn: [agent],
        }),
      TypeError,
    );
    await assert.rejects(
      () => store.unpin({ belt: "ok", agent, project }),
      TypeError,
    );
    await assert.rejects(() => store.forSession(agent, project), TypeError);
  }

  for (const badProject of ["relative/path", "", 123]) {
    await assert.rejects(
      () => store.pin({ belt: "ok", project: badProject, madeIn: "codex" }),
      TypeError,
    );
    await assert.rejects(
      () => store.unpin({ belt: "ok", agent: "codex", project: badProject }),
      TypeError,
    );
    await assert.rejects(
      () => store.forSession("codex", badProject),
      TypeError,
    );
  }

  assert.equal(file.writes.length, 0);
  assert.equal(file.reads, 0);

  // Max allowed length (200) succeeds.
  const ok = await store.pin({
    belt: "b".repeat(200),
    project: null,
    madeIn: "pi",
  });
  assert.equal(ok[0].belt.length, 200);
});

test("damaged file or unknown format rejects every method and is never overwritten", async () => {
  const project = resolve(join(tmpdir(), "proj-bad"));
  const badContents = [
    "{not json",
    "[]",
    JSON.stringify({ format: 2, pins: [] }),
    JSON.stringify({ format: 1, pins: "nope" }),
    JSON.stringify({
      format: 1,
      pins: [{ belt: "bad space", agent: "codex", project: null }],
    }),
    JSON.stringify({
      format: 1,
      pins: [{ belt: "ok", agent: "bogus", project: null }],
    }),
    JSON.stringify({
      format: 1,
      pins: [{ belt: "ok", agent: "codex", project: "relative/dir" }],
    }),
  ];

  for (const bad of badContents) {
    const file = memoryFile(bad);
    const store = openPinStore(file);

    await assert.rejects(() => store.list());
    await assert.rejects(() => store.forSession("codex", project));
    await assert.rejects(() =>
      store.pin({ belt: "ok", project, madeIn: "codex" }),
    );
    await assert.rejects(() =>
      store.unpin({ belt: "ok", agent: "codex", project }),
    );

    assert.equal(file.content, bad);
    assert.equal(file.writes.length, 0);
  }
});

test("parallel pins on the same instance and across disk instances are both kept", async () => {
  const mem = memoryFile();
  const memStore = openPinStore(mem);

  await Promise.all([
    memStore.pin({ belt: "one", project: null, madeIn: "claude-code" }),
    memStore.pin({ belt: "two", project: null, madeIn: "codex" }),
    memStore.pin({ belt: "three", project: null, madeIn: "pi" }),
  ]);

  assert.deepEqual(
    (await memStore.list()).map((p) => p.belt),
    ["one", "two", "three"],
  );

  await withTempDir(async (dir) => {
    const settingsDir = join(dir, "settings");
    const s1 = openPinStore(nodePinFile(settingsDir, null));
    const s2 = openPinStore(nodePinFile(settingsDir, null));

    await Promise.all([
      s1.pin({ belt: "disk-a", project: null, madeIn: "claude-code" }),
      s2.pin({ belt: "disk-b", project: null, madeIn: "codex" }),
    ]);

    const belts = (await s1.list()).map((p) => p.belt).sort();
    assert.deepEqual(belts, ["disk-a", "disk-b"]);
  });
});

test("reads again before each write so external updates are preserved", async () => {
  const file = memoryFile();
  const store = openPinStore(file);

  file.setContent(
    JSON.stringify({
      format: 1,
      pins: [{ belt: "external", agent: "codex", project: null }],
    }),
  );

  await store.pin({ belt: "mine", project: null, madeIn: "pi" });
  assert.deepEqual(await store.list(), [
    { belt: "external", agent: "codex", project: null },
    { belt: "mine", agent: "pi", project: null },
  ]);
});

test("nodePinFile refuses non-absolute paths, .agents segments, and settings inside project", async () => {
  await withTempDir(async (dir) => {
    const project = join(dir, "project");
    const sibling = join(dir, "project-settings");

    // Non-absolute settingsRoot
    assert.throws(() => nodePinFile("relative/settings", null));
    assert.throws(() => nodePinFile("", null));

    // .agents path segment
    assert.throws(() => nodePinFile(join(dir, ".agents"), null));
    assert.throws(() => nodePinFile(join(dir, ".agents", "toolbelts"), null));
    assert.throws(() => nodePinFile(join(dir, "a", ".agents", "b"), project));

    // Inside or equal to projectRoot
    assert.throws(() => nodePinFile(project, project));
    assert.throws(() => nodePinFile(join(project, "settings"), project));
    assert.throws(() => nodePinFile(join(project, "..hidden"), project));

    // Non-absolute projectRoot
    assert.throws(() => nodePinFile(sibling, "relative/project"));

    // Sibling with shared string prefix IS allowed
    const file = nodePinFile(sibling, project);
    const store = openPinStore(file);
    await store.pin({ belt: "safe", project, madeIn: "antigravity" });
    const raw = await readFile(join(sibling, "pins.json"), "utf8");
    assert.equal(JSON.parse(raw).pins[0].belt, "safe");
  });
});

test("nodePinFile does not overwrite a damaged pins.json on disk", async () => {
  await withTempDir(async (dir) => {
    const settingsDir = join(dir, "settings");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(settingsDir, { recursive: true });
    const target = join(settingsDir, "pins.json");
    await writeFile(target, "{corrupt", "utf8");

    const store = openPinStore(nodePinFile(settingsDir, null));
    await assert.rejects(() =>
      store.pin({ belt: "new", project: null, madeIn: "codex" }),
    );
    assert.equal(await readFile(target, "utf8"), "{corrupt");
  });
});
