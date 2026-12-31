import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";

const NAME = "shared-worker-belt";
const PARSER = `
  try {
    const belt = JSON.parse(text);
    if (typeof belt.name === "string" && typeof belt.version === "string") {
      return { ok: true, belt };
    }
  } catch {}
  return { ok: false, problems: ["invalid"] };
`;

function beltText(version, description, task) {
  return JSON.stringify({
    name: NAME,
    version,
    description,
    tasks: [task],
    items: [{ kind: "skill", name: `${description}-skill` }],
  });
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-worker-replacement-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const options = (root, extra = {}) => ({
  root,
  read: (text) => {
    try {
      const belt = JSON.parse(text);
      if (typeof belt.name === "string" && typeof belt.version === "string") {
        return { ok: true, belt };
      }
    } catch {}
    return { ok: false, problems: ["invalid"] };
  },
  now: () => new Date("2026-12-30T12:00:00.000Z"),
  ...extra,
});

const workerSource = `
  const { parentPort, workerData } = require("node:worker_threads");
  (async () => {
  const { openBeltLibrary } = await import(workerData.libraryUrl);

  let resumePublication;
  const publicationGate = new Promise((resolve) => { resumePublication = resolve; });
  parentPort.on("message", async (message) => {
    if (message.type === "release") resumePublication();
    if (message.type === "inspect") {
      try {
        const library = openBeltLibrary({
          root: workerData.root,
          read: (text) => {
            ${PARSER}
          },
          now: () => new Date("2026-12-30T12:00:00.000Z"),
        });
        const listing = await library.list();
        const opened = await Promise.all(listing.entries.map((entry) => library.get(entry.id)));
        parentPort.postMessage({ type: "inspection", entries: listing.entries, opened, unreadable: listing.unreadable });
      } catch (error) {
        parentPort.postMessage({ type: "error", error: error.message });
      }
    }
  });

  const library = openBeltLibrary({
    root: workerData.root,
    read: (text) => {
      ${PARSER}
    },
    now: () => new Date("2026-12-30T12:00:00.000Z"),
    ...(workerData.writer ? {
      fs: {
        async rename(...args) {
          parentPort.postMessage({ type: "at-publication" });
          await publicationGate;
          if (workerData.failPublication) throw new Error("injected publication failure");
          const { rename } = await import("node:fs/promises");
          return rename(...args);
        },
      },
    } : {}),
  });

  if (workerData.writer) {
    try {
      const result = await library.replaceIfUnchanged(
        workerData.id,
        workerData.oldText,
        workerData.newText,
        "saved",
      );
      parentPort.postMessage({ type: "write-result", result });
    } catch (error) {
      parentPort.postMessage({ type: "write-error", error: error.message });
    }
  } else {
    parentPort.postMessage({ type: "ready" });
  }
  })().catch((error) => parentPort.postMessage({ type: "error", error: error.message }));
`;

function startWorker(root, data = {}) {
  const worker = new Worker(workerSource, {
    eval: true,
    execArgv: ["--experimental-strip-types"],
    workerData: {
      root,
      libraryUrl: new URL(
        "../packages/core/src/belt-library.ts",
        import.meta.url,
      ).href,
      ...data,
    },
  });
  const waiters = new Map();
  worker.on("message", (message) => {
    const queue = waiters.get(message.type);
    if (queue?.length) queue.shift()(message);
  });
  return {
    worker,
    next(type) {
      return new Promise((resolve, reject) => {
        const onError = (error) => reject(error);
        worker.once("error", onError);
        const queue = waiters.get(type) ?? [];
        queue.push((message) => {
          worker.off("error", onError);
          resolve(message);
        });
        waiters.set(type, queue);
      });
    },
  };
}

async function inspect(root, t) {
  const reader = startWorker(root);
  t.after(() => reader.worker.terminate());
  await reader.next("ready");
  reader.worker.postMessage({ type: "inspect" });
  const response = await reader.next("inspection");
  assert.deepEqual(response.unreadable, []);
  assert.equal(response.opened.length, response.entries.length);
  for (let index = 0; index < response.entries.length; index += 1) {
    assert.deepEqual(response.opened[index], response.entries[index]);
    const entry = response.entries[index];
    const parsed = JSON.parse(entry.text);
    assert.equal(parsed.name, entry.name);
    assert.equal(parsed.version, entry.version);
  }
  return response.entries;
}

function assertEntries(entries, expected) {
  assert.equal(entries.length, expected.length);
  for (const item of expected) {
    const entry = entries.find((candidate) => candidate.id === item.id);
    assert.ok(entry, `missing ${item.origin} entry`);
    assert.equal(entry.origin, item.origin);
    assert.equal(entry.text, item.text);
    assert.deepEqual(JSON.parse(entry.text), JSON.parse(item.text));
  }
}

async function seed(root) {
  const library = openBeltLibrary(options(root));
  const oldText = beltText("1.0.0", "saved-original", "review old data");
  const importedText = beltText(
    "4.0.0",
    "imported-copy",
    "review imported data",
  );
  const saved = await library.put(oldText, "saved");
  const imported = await library.put(importedText, "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.notEqual(saved.entry.id, imported.entry.id);
  return { saved: saved.entry, imported: imported.entry, oldText };
}

async function replacementScenario(t, failPublication) {
  const root = await makeRoot(t);
  const seeded = await seed(root);
  const newText = beltText("2.0.0", "saved-replacement", "audit new data");
  const writer = startWorker(root, {
    writer: true,
    failPublication,
    id: seeded.saved.id,
    oldText: seeded.oldText,
    newText,
  });
  t.after(() => writer.worker.terminate());
  await writer.next("at-publication");

  assertEntries(await inspect(root, t), [seeded.saved, seeded.imported]);

  writer.worker.postMessage({ type: "release" });
  if (failPublication) {
    const failure = await writer.next("write-error");
    assert.match(failure.error, /injected publication failure/);
    assertEntries(await inspect(root, t), [seeded.saved, seeded.imported]);
  } else {
    const completed = await writer.next("write-result");
    assert.equal(completed.result.status, "stored");
    const replacement = {
      ...completed.result.entry,
      text: newText,
      origin: "saved",
    };
    assertEntries(await inspect(root, t), [replacement, seeded.imported]);
  }
}

test("independent workers read complete old and new revisions around replacement publication", async (t) => {
  await replacementScenario(t, false);
});

test("independent workers recover the prior revision after failed publication", async (t) => {
  await replacementScenario(t, true);
});
