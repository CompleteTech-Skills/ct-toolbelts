import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import {
  beltItemRef,
  createCommandEventRecorder,
  toItemRef,
} from "../packages/server/src/command-event-records.ts";
import { planUnload } from "../packages/server/src/unload-plan.ts";

function createIsolatedFiles() {
  const locks = new Map();
  return {
    async mkdir(path) {
      await mkdir(path, { recursive: true });
    },
    async read(path) {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        if (error && error.code === "ENOENT") return null;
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

async function createTempRoot(t) {
  const raw = await mkdtemp(join(tmpdir(), "cmd-event-records-"));
  const root = await realpath(raw);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function createClock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
}

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

async function reopenAndRead(root, sessionId, files, now) {
  const reopened = await openSessionEvents({ root, sessionId, files, now });
  return reopened.list();
}

test("records a mixed belt load with belt membership, user vs automatic cause, and individual additions", async (t) => {
  const root = await createTempRoot(t);
  const files = createIsolatedFiles();
  const now = createClock();
  const sessionId = "session-mixed-belt";
  const events = await openSessionEvents({ root, sessionId, files, now });
  const recorder = createCommandEventRecorder(events);

  const mixedBelt = await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "web-check",
    cause: "automatic",
    isBelt: true,
    items: [
      { kind: "skill", name: "audit" },
      { kind: "tool", server: "browser", name: "snapshot" },
      { kind: "skill", name: "audit" },
    ],
  });
  assert.equal(mixedBelt.length, 3);

  const individual = await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "notes",
    items: [{ kind: "skill", name: "notes" }],
  });
  assert.equal(individual.length, 1);

  const persisted = await reopenAndRead(root, sessionId, files, now);
  assert.deepEqual(
    persisted.map(({ type, item, cause, round }) => ({
      type,
      item,
      cause,
      round,
    })),
    [
      {
        type: "load",
        item: { kind: "belt", id: "belt:web-check" },
        cause: "automatic",
        round: 1,
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:audit" },
        cause: "automatic",
        round: 1,
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:browser/snapshot" },
        cause: "automatic",
        round: 1,
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:notes" },
        cause: "user",
        round: 1,
      },
    ],
  );
});

test("records repeated skill reads only once using the event log's first-use handling", async (t) => {
  const root = await createTempRoot(t);
  const files = createIsolatedFiles();
  const now = createClock();
  const sessionId = "session-repeat-read";
  const events = await openSessionEvents({ root, sessionId, files, now });
  const recorder = createCommandEventRecorder(events);

  await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "writer",
    cause: "user",
    items: [{ kind: "skill", name: "writer" }],
  });

  const first = await recorder.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: "writer",
  });
  const second = await recorder.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: "writer",
  });

  assert.equal(first.length, 1);
  assert.equal(second.length, 0);

  const persisted = await reopenAndRead(root, sessionId, files, now);
  assert.deepEqual(
    persisted.map(({ type, item, cause }) => ({
      type,
      item,
      ...(cause ? { cause } : {}),
    })),
    [
      {
        type: "load",
        item: { kind: "skill", id: "skill:writer" },
        cause: "user",
      },
      {
        type: "use",
        item: { kind: "skill", id: "skill:writer" },
      },
    ],
  );
});

test("distinguishes same-named tools on two servers across load, use, and reopen", async (t) => {
  const root = await createTempRoot(t);
  const files = createIsolatedFiles();
  const now = createClock();
  const sessionId = "session-two-servers";
  const events = await openSessionEvents({ root, sessionId, files, now });
  const recorder = createCommandEventRecorder(events);

  await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "alpha/search",
    cause: "user",
    items: [{ kind: "tool", server: "alpha", name: "search" }],
  });
  await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "beta/search",
    cause: "automatic",
    items: [{ kind: "tool", server: "beta", name: "search" }],
  });

  const useAlpha = await recorder.recordOutcome({
    command: "run_tool",
    status: "ok",
    server: "alpha",
    name: "search",
  });
  const useAlphaAgain = await recorder.recordOutcome({
    command: "run_tool",
    status: "ok",
    server: "alpha",
    name: "search",
  });
  const useBeta = await recorder.recordOutcome({
    command: "run_tool",
    status: "ok",
    server: "beta",
    name: "search",
  });

  assert.equal(useAlpha.length, 1);
  assert.equal(useAlphaAgain.length, 0);
  assert.equal(useBeta.length, 1);

  assert.notEqual(
    toItemRef({ kind: "tool", server: "alpha", name: "search" }).id,
    toItemRef({ kind: "tool", server: "beta", name: "search" }).id,
  );

  const persisted = await reopenAndRead(root, sessionId, files, now);
  assert.deepEqual(
    persisted.map(({ type, item, cause }) => ({
      type,
      item,
      ...(cause ? { cause } : {}),
    })),
    [
      {
        type: "load",
        item: { kind: "tool", id: "tool:alpha/search" },
        cause: "user",
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:beta/search" },
        cause: "automatic",
      },
      {
        type: "use",
        item: { kind: "tool", id: "tool:alpha/search" },
      },
      {
        type: "use",
        item: { kind: "tool", id: "tool:beta/search" },
      },
    ],
  );
});

test("keeps a shared item loaded after unloading one of two belts", async (t) => {
  const root = await createTempRoot(t);
  const files = createIsolatedFiles();
  const now = createClock();
  const sessionId = "session-shared-unload";
  const events = await openSessionEvents({ root, sessionId, files, now });
  const recorder = createCommandEventRecorder(events);

  const sharedSkill = { kind: "skill", name: "shared-guide", shown: "guide" };
  const alphaOnly = {
    kind: "tool",
    server: "alpha",
    name: "lint",
    shown: "lint",
  };
  const betaOnly = {
    kind: "tool",
    server: "beta",
    name: "test",
    shown: "test",
  };

  await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "belt-a",
    cause: "user",
    isBelt: true,
    items: [sharedSkill, alphaOnly],
  });
  await recorder.recordOutcome({
    command: "load",
    status: "loaded",
    name: "belt-b",
    cause: "automatic",
    isBelt: true,
    items: [sharedSkill, betaOnly],
  });

  const state = {
    loads: {
      "belt-a": [sharedSkill, alphaOnly],
      "belt-b": [sharedSkill, betaOnly],
    },
    inContext: {},
  };
  const plan = planUnload(state, "belt-a");
  assert.deepEqual(plan.sharedKept, ["shared-guide"]);

  const unloaded = await recorder.recordOutcome({
    command: "unload",
    status: "unloaded",
    belts: ["belt-a"],
    removed: plan.removed,
  });
  assert.equal(unloaded.length, 2);

  // Shared item remains loaded and can still be recorded as used.
  const useShared = await recorder.recordOutcome({
    command: "read_skill",
    status: "ok",
    name: "shared-guide",
  });
  assert.equal(useShared.length, 1);

  const persisted = await reopenAndRead(root, sessionId, files, now);
  assert.deepEqual(
    persisted.map(({ type, item, cause }) => ({
      type,
      item,
      ...(cause ? { cause } : {}),
    })),
    [
      {
        type: "load",
        item: beltItemRef("belt-a"),
        cause: "user",
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:shared-guide" },
        cause: "user",
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:alpha/lint" },
        cause: "user",
      },
      {
        type: "load",
        item: beltItemRef("belt-b"),
        cause: "automatic",
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:shared-guide" },
        cause: "automatic",
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:beta/test" },
        cause: "automatic",
      },
      {
        type: "unload",
        item: beltItemRef("belt-a"),
      },
      {
        type: "unload",
        item: { kind: "tool", id: "tool:alpha/lint" },
      },
      {
        type: "use",
        item: { kind: "skill", id: "skill:shared-guide" },
      },
    ],
  );
});

test("does not record unsuccessful commands or leak arguments, output, instructions, or conversation", async (t) => {
  const root = await createTempRoot(t);
  const files = createIsolatedFiles();
  const now = createClock();
  const sessionId = "session-unsuccessful-and-private";
  const events = await openSessionEvents({ root, sessionId, files, now });
  const recorder = createCommandEventRecorder(events);

  for (const status of ["waiting", "refused", "failed", "timed-out"]) {
    const out = await recorder.recordOutcome({
      command: "load",
      status,
      name: "secret-belt",
      cause: "user",
      isBelt: true,
    });
    assert.deepEqual(out, []);
  }
  assert.deepEqual(
    await recorder.recordOutcome({ command: "unload", status: "failed" }),
    [],
  );
  assert.deepEqual(
    await recorder.recordOutcome({ command: "unload", status: "refused" }),
    [],
  );
  assert.deepEqual(
    await recorder.recordOutcome({ command: "run_tool", status: "error" }),
    [],
  );
  assert.deepEqual(
    await recorder.recordOutcome({ command: "read_skill", status: "error" }),
    [],
  );

  // Runtime extra fields representing private content must never be persisted.
  const loadOutcome = {
    command: "load",
    status: "loaded",
    name: "safe-tool",
    cause: "user",
    items: [
      {
        kind: "tool",
        server: "docs",
        name: "lookup",
        shown: "SECRET_SHOWN_TEXT",
      },
    ],
    instructions: "SECRET_INSTRUCTIONS",
    conversation: "SECRET_CONVERSATION",
  };
  const useOutcome = {
    command: "run_tool",
    status: "ok",
    server: "docs",
    name: "lookup",
    arguments: { query: "SECRET_ARGUMENT" },
    output: "SECRET_OUTPUT",
    conversation: "SECRET_CONVERSATION_2",
  };

  await recorder.recordOutcome(loadOutcome);
  await recorder.recordOutcome(useOutcome);

  const rawText = await readFile(sessionFilePath(root, sessionId), "utf8");
  const lines = rawText.split(/\r?\n/).filter((line) => line.length > 0);
  assert.equal(lines.length, 2);
  for (const forbidden of [
    "secret-belt",
    "SECRET_SHOWN_TEXT",
    "SECRET_INSTRUCTIONS",
    "SECRET_CONVERSATION",
    "SECRET_ARGUMENT",
    "SECRET_OUTPUT",
    "SECRET_CONVERSATION_2",
    "arguments",
    "output",
    "instructions",
    "conversation",
  ]) {
    assert.equal(rawText.includes(forbidden), false, `must omit ${forbidden}`);
  }

  const persisted = await reopenAndRead(root, sessionId, files, now);
  assert.deepEqual(
    persisted.map(({ type, item, cause, round }) => ({
      type,
      item,
      ...(cause ? { cause } : {}),
      round,
    })),
    [
      {
        type: "load",
        item: { kind: "tool", id: "tool:docs/lookup" },
        cause: "user",
        round: 1,
      },
      {
        type: "use",
        item: { kind: "tool", id: "tool:docs/lookup" },
        round: 1,
      },
    ],
  );
});

test("rejects invalid event stores and outcomes without writing events", async (t) => {
  const root = await createTempRoot(t);
  const files = createIsolatedFiles();
  const now = createClock();
  const sessionId = "session-invalid";
  const events = await openSessionEvents({ root, sessionId, files, now });
  const recorder = createCommandEventRecorder(events);

  assert.throws(() => createCommandEventRecorder({}), TypeError);
  await assert.rejects(
    () =>
      recorder.recordOutcome({
        command: "load",
        status: "loaded",
        name: "bad",
        cause: "unknown",
        items: [{ kind: "skill", name: "x" }],
      }),
    TypeError,
  );
  await assert.rejects(
    () =>
      recorder.recordOutcome({
        command: "load",
        status: "loaded",
        name: "bad",
        items: [{ kind: "skill", name: "" }],
      }),
    TypeError,
  );
  await assert.rejects(
    () => recorder.recordOutcome({ command: "unknown", status: "ok" }),
    TypeError,
  );

  const persisted = await reopenAndRead(root, sessionId, files, now);
  assert.deepEqual(persisted, []);
});

test("serializes concurrent command outcomes without interleaving belt loads", async (t) => {
  const root = await createTempRoot(t);
  const files = createIsolatedFiles();
  const now = createClock();
  const sessionId = "session-concurrent";
  const events = await openSessionEvents({ root, sessionId, files, now });
  const recorder = createCommandEventRecorder(events);

  const [first, second] = await Promise.all([
    recorder.recordOutcome({
      command: "load",
      status: "loaded",
      name: "first-belt",
      cause: "user",
      isBelt: true,
      items: [
        { kind: "skill", name: "one" },
        { kind: "tool", server: "srv", name: "a" },
      ],
    }),
    recorder.recordOutcome({
      command: "load",
      status: "loaded",
      name: "second-belt",
      cause: "automatic",
      isBelt: true,
      items: [{ kind: "skill", name: "two" }],
    }),
  ]);

  assert.equal(first.length, 3);
  assert.equal(second.length, 2);

  const persisted = await reopenAndRead(root, sessionId, files, now);
  assert.deepEqual(
    persisted.map(({ type, item, cause }) => ({ type, item, cause })),
    [
      {
        type: "load",
        item: { kind: "belt", id: "belt:first-belt" },
        cause: "user",
      },
      { type: "load", item: { kind: "skill", id: "skill:one" }, cause: "user" },
      { type: "load", item: { kind: "tool", id: "tool:srv/a" }, cause: "user" },
      {
        type: "load",
        item: { kind: "belt", id: "belt:second-belt" },
        cause: "automatic",
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:two" },
        cause: "automatic",
      },
    ],
  );
});
