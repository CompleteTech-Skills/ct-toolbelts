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
import { subscribeRoundEvents } from "../packages/adapters/src/round-event-subscription.ts";

function createFakeAdapter(supported = true, reason = "no round hook") {
  const listeners = new Set();
  let unsubscribes = 0;
  return {
    adapter: {
      rounds: supported
        ? {
            supported: true,
            use(onEnd) {
              listeners.add(onEnd);
              return () => {
                unsubscribes += 1;
                listeners.delete(onEnd);
              };
            },
          }
        : { supported: false, reason },
    },
    emit(event) {
      for (const listener of [...listeners]) {
        listener(event);
      }
    },
    listenerCount() {
      return listeners.size;
    },
    unsubscribeCount() {
      return unsubscribes;
    },
  };
}

function createIsolatedFiles({ onAppend } = {}) {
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
      if (onAppend) await onAppend(path, text);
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
  const raw = await mkdtemp(join(tmpdir(), "round-event-sub-"));
  const root = await realpath(raw);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

function sessionFilePath(root, sessionId) {
  return join(
    root,
    `${createHash("sha256").update(sessionId).digest("hex")}.jsonl`,
  );
}

function createClock() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++));
}

async function readJsonLines(path) {
  const text = await readFile(path, "utf8");
  return text
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
}

test("scopes round-end events to the active session across interleaved sessions", async (t) => {
  const root = await createTempRoot(t);
  const files = createIsolatedFiles();
  const now = createClock();
  const fake = createFakeAdapter();

  const eventsA = await openSessionEvents({
    root,
    sessionId: "session-a",
    files,
    now,
  });
  const eventsB = await openSessionEvents({
    root,
    sessionId: "session-b",
    files,
    now,
  });

  const subA = subscribeRoundEvents({
    adapter: fake.adapter,
    sessionId: "session-a",
    events: eventsA,
  });
  const subB = subscribeRoundEvents({
    adapter: fake.adapter,
    sessionId: "session-b",
    events: eventsB,
  });

  assert.equal(subA.subscribed, true);
  assert.equal(subB.subscribed, true);
  assert.equal(fake.listenerCount(), 2);

  fake.emit({ sessionId: "session-a" });
  fake.emit({ sessionId: "session-other" });
  fake.emit({ sessionId: "session-b" });
  fake.emit({ sessionId: "session-a" });
  fake.emit(null);
  fake.emit({});

  await subA.dispose();
  await subB.dispose();

  const listA = eventsA.list();
  const listB = eventsB.list();
  assert.equal(listA.length, 2);
  assert.deepEqual(
    listA.map((e) => [e.type, e.round]),
    [
      ["round-end", 1],
      ["round-end", 2],
    ],
  );
  assert.equal(listB.length, 1);
  assert.deepEqual(
    listB.map((e) => [e.type, e.round]),
    [["round-end", 1]],
  );
});

test("queues two quick completions in order and lets outstanding writes settle on dispose", async (t) => {
  const root = await createTempRoot(t);
  let releaseFirst;
  const firstStarted = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  let unblockFirst;
  const firstGate = new Promise((resolve) => {
    unblockFirst = resolve;
  });
  const appendOrder = [];

  const files = createIsolatedFiles({
    async onAppend(_path, text) {
      const parsed = JSON.parse(text.trim());
      appendOrder.push(parsed.round);
      if (parsed.round === 1) {
        releaseFirst();
        await firstGate;
      }
    },
  });

  const events = await openSessionEvents({
    root,
    sessionId: "quick-session",
    files,
    now: createClock(),
  });
  const fake = createFakeAdapter();
  const sub = subscribeRoundEvents({
    adapter: fake.adapter,
    sessionId: "quick-session",
    events,
  });

  fake.emit({ sessionId: "quick-session" });
  fake.emit({ sessionId: "quick-session" });

  await firstStarted;

  let disposed = false;
  const disposing = sub.dispose().then(() => {
    disposed = true;
  });

  // Listener is detached immediately even before queued writes finish.
  assert.equal(fake.listenerCount(), 0);
  assert.equal(fake.unsubscribeCount(), 1);
  assert.equal(disposed, false);

  // Late events after dispose must not be enqueued.
  fake.emit({ sessionId: "quick-session" });

  unblockFirst();
  await disposing;

  // Calling dispose again is idempotent.
  await sub.dispose();
  assert.equal(fake.unsubscribeCount(), 1);

  assert.deepEqual(appendOrder, [1, 2]);
  const stored = await readJsonLines(sessionFilePath(root, "quick-session"));
  assert.deepEqual(
    stored.map((e) => [e.type, e.round]),
    [
      ["round-end", 1],
      ["round-end", 2],
    ],
  );
});

test("reports unsupported round hooks explicitly without writing events", async (t) => {
  const root = await createTempRoot(t);
  let appends = 0;
  const files = createIsolatedFiles({
    async onAppend() {
      appends += 1;
    },
  });
  const events = await openSessionEvents({
    root,
    sessionId: "unsupported-session",
    files,
    now: createClock(),
  });
  const fake = createFakeAdapter(false, "host does not emit round completion");

  const sub = subscribeRoundEvents({
    adapter: fake.adapter,
    sessionId: "unsupported-session",
    events,
  });

  assert.equal(sub.subscribed, false);
  assert.equal(sub.reason, "host does not emit round completion");
  assert.equal(fake.listenerCount(), 0);

  await sub.dispose();
  assert.equal(appends, 0);
  assert.equal(events.list().length, 0);
});

test("writes only round metadata and ignores extra fields on the adapter payload", async (t) => {
  const root = await createTempRoot(t);
  const files = createIsolatedFiles();
  const events = await openSessionEvents({
    root,
    sessionId: "meta-only",
    files,
    now: createClock(),
  });
  const fake = createFakeAdapter();
  const sub = subscribeRoundEvents({
    adapter: fake.adapter,
    sessionId: "meta-only",
    events,
  });

  fake.emit({
    sessionId: "meta-only",
    prompt: "secret user conversation text",
    response: "private assistant output",
    toolCalls: [{ name: "shell", args: { cmd: "cat ~/.ssh/id_rsa" } }],
  });

  await sub.dispose();

  const filePath = sessionFilePath(root, "meta-only");
  const raw = await readFile(filePath, "utf8");
  assert.equal(raw.includes("secret"), false);
  assert.equal(raw.includes("private"), false);
  assert.equal(raw.includes("toolCalls"), false);
  assert.equal(raw.includes("meta-only"), false);

  const stored = await readJsonLines(filePath);
  assert.equal(stored.length, 1);
  assert.deepEqual(Object.keys(stored[0]).sort(), ["round", "time", "type"]);
  assert.equal(stored[0].type, "round-end");
  assert.equal(stored[0].round, 1);
});

test("surfaces append failures via onError without blocking later writes", async (t) => {
  const root = await createTempRoot(t);
  let attempt = 0;
  const files = createIsolatedFiles({
    async onAppend() {
      attempt += 1;
      if (attempt === 1) throw new Error("disk full");
    },
  });
  const events = await openSessionEvents({
    root,
    sessionId: "error-callback",
    files,
    now: createClock(),
  });
  const fake = createFakeAdapter();
  const errors = [];
  const sub = subscribeRoundEvents({
    adapter: fake.adapter,
    sessionId: "error-callback",
    events,
    onError(error) {
      errors.push(error);
    },
  });

  fake.emit({ sessionId: "error-callback" });
  fake.emit({ sessionId: "error-callback" });

  await sub.dispose();

  assert.equal(errors.length, 1);
  assert.match(String(errors[0]), /disk full/);
  const list = events.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].type, "round-end");
  assert.equal(list[0].round, 1);
});

test("surfaces append failures from dispose when onError is omitted", async (t) => {
  const root = await createTempRoot(t);
  let attempt = 0;
  const files = createIsolatedFiles({
    async onAppend() {
      attempt += 1;
      if (attempt === 1) throw new Error("append denied");
    },
  });
  const events = await openSessionEvents({
    root,
    sessionId: "error-dispose",
    files,
    now: createClock(),
  });
  const fake = createFakeAdapter();
  const sub = subscribeRoundEvents({
    adapter: fake.adapter,
    sessionId: "error-dispose",
    events,
  });

  fake.emit({ sessionId: "error-dispose" });
  fake.emit({ sessionId: "error-dispose" });

  await assert.rejects(() => sub.dispose(), /append denied/);
  assert.equal(events.list().length, 1);
  assert.equal(events.list()[0].round, 1);
});

test("rejects invalid session ids and non-function unsubscribe handles", async (t) => {
  const root = await createTempRoot(t);
  const files = createIsolatedFiles();
  const events = await openSessionEvents({
    root,
    sessionId: "valid",
    files,
    now: createClock(),
  });
  const fake = createFakeAdapter();

  assert.throws(
    () =>
      subscribeRoundEvents({
        adapter: fake.adapter,
        sessionId: "   ",
        events,
      }),
    TypeError,
  );
  assert.throws(
    () =>
      subscribeRoundEvents({
        adapter: fake.adapter,
        sessionId: "bad\nid",
        events,
      }),
    TypeError,
  );
  assert.throws(
    () =>
      subscribeRoundEvents({
        adapter: {
          rounds: {
            supported: true,
            use() {
              return null;
            },
          },
        },
        sessionId: "valid",
        events,
      }),
    TypeError,
  );
  assert.equal(fake.listenerCount(), 0);
});
