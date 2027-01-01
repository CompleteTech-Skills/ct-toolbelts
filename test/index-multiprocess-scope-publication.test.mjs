import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const mark = (value) => ({ value, origin: "stated" });
const skill = (id, name, version, options = {}) => ({
  id,
  name,
  version,
  kind: mark("skill"),
  tasks: mark([
    {
      verb: options.verb ?? "inspect",
      object: options.object ?? "index scopes",
    },
  ]),
  sources: mark(["offline-index-rebuild"]),
  private: options.private ?? false,
  mayBeSaved: true,
});

const oldBelt = skill("belt:personal", "Personal belt old", "1");
const oldTool = skill("tool:personal", "Personal tool old", "1", {
  verb: "query",
});
const nextBelt = skill("belt:personal", "Personal belt current", "2");
const nextTool = skill("tool:personal", "Personal tool current", "2", {
  verb: "query",
});
const contributed = skill(
  "skill:contributed",
  "Private archive inspector",
  "1",
  {
    verb: "archive",
    object: "private records",
    private: true,
  },
);

const workerSource = `
const { parentPort, workerData } = require("node:worker_threads");
(async () => {
  const { nodeIndexFile, openLocalIndex } = await import(workerData.moduleUrl);
  const baseFile = nodeIndexFile(workerData.filename);
  const file = workerData.operation === "replace"
    ? {
        ...baseFile,
        async replace(text) {
          await baseFile.replace(text);
          parentPort.postMessage({ type: "publication" });
          await new Promise((resolve) => parentPort.once("message", resolve));
        },
      }
    : baseFile;
  const index = await openLocalIndex(file);
  parentPort.postMessage({ type: "ready" });
  await new Promise((resolve) => parentPort.once("message", resolve));
  if (workerData.operation === "replace") {
    await index.replaceScopes(workerData.replacements);
  } else if (workerData.operation === "split-probe") {
    await index.replaceScope(workerData.replacements[0].scope, workerData.replacements[0].entries);
    parentPort.postMessage({ type: "partial" });
    await new Promise((resolve) => parentPort.once("message", resolve));
    await index.replaceScope(workerData.replacements[1].scope, workerData.replacements[1].entries);
  } else if (workerData.operation === "exit") {
    process.exit(17);
  } else {
    await index.add(workerData.scope, workerData.entries);
  }
  parentPort.postMessage({ type: "done" });
})().catch((error) => parentPort.postMessage({ type: "error", message: error.message }));
`;

function startWorker(data) {
  let completed = false;
  const worker = new Worker(workerSource, {
    eval: true,
    workerData: {
      ...data,
      moduleUrl: pathToFileURL(path.resolve("packages/core/src/local-index.ts"))
        .href,
    },
  });
  const messages = [];
  worker.on("message", (message) => {
    if (message.type === "done") completed = true;
    messages.push(message);
  });
  worker.on("error", (error) =>
    messages.push({ type: "error", message: error.message }),
  );
  worker.on("exit", (code) => {
    if (!completed) {
      messages.push({
        type: "error",
        message: `worker exited with code ${code} before completing`,
      });
    }
  });
  return {
    worker,
    get completed() {
      return completed;
    },
    async waitFor(type) {
      while (true) {
        const index = messages.findIndex(
          (message) => message.type === type || message.type === "error",
        );
        if (index >= 0) {
          const [message] = messages.splice(index, 1);
          if (message.type === "error") throw new Error(message.message);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
    },
  };
}

function searchOrder(entries) {
  return searchIndex(entries, {
    text: "index scopes",
    limit: 10,
  }).hits.map(({ id }) => id);
}

test("worker exit rejects a pending message wait", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "index-worker-exit-"));
  const worker = startWorker({
    filename: path.join(directory, "index.json"),
    operation: "exit",
  });
  t.after(async () => {
    await worker.worker.terminate();
    await rm(directory, { recursive: true, force: true });
  });

  await worker.waitFor("ready");
  worker.worker.postMessage("go");
  await assert.rejects(worker.waitFor("done"), /exited with code 17/);
});

test("independent workers publish complete scope replacements and retain a disjoint add", async (t) => {
  const directory = await realpath(
    await mkdtemp(
      path.join(await realpath(os.tmpdir()), "index-multiprocess-"),
    ),
  );
  const filename = path.join(directory, "index.json");
  const seed = await openLocalIndex(nodeIndexFile(filename));
  await seed.replaceScopes([
    { scope: "personal:belts", entries: [oldBelt] },
    { scope: "personal:tools", entries: [oldTool] },
  ]);

  const replaceWorker = startWorker({
    filename,
    operation: "replace",
    replacements: [
      { scope: "personal:belts", entries: [nextBelt] },
      { scope: "personal:tools", entries: [nextTool] },
    ],
  });
  const addWorker = startWorker({
    filename,
    operation: "add",
    scope: "search:private-results",
    entries: [contributed],
  });
  t.after(async () => {
    await Promise.allSettled([
      replaceWorker.worker.terminate(),
      addWorker.worker.terminate(),
    ]);
    await rm(directory, { recursive: true, force: true });
  });

  await Promise.all([
    replaceWorker.waitFor("ready"),
    addWorker.waitFor("ready"),
  ]);
  const initialReader = await openLocalIndex(nodeIndexFile(filename));
  assert.deepEqual(
    [
      initialReader.get(oldBelt.id)?.version,
      initialReader.get(oldTool.id)?.version,
    ],
    ["1", "1"],
  );

  replaceWorker.worker.postMessage("go");
  addWorker.worker.postMessage("go");
  const observations = [];
  const sample = async () => {
    const reader = await openLocalIndex(nodeIndexFile(filename));
    const pair = [
      reader.get(oldBelt.id)?.version,
      reader.get(oldTool.id)?.version,
    ];
    assert.ok(
      (pair[0] === "1" && pair[1] === "1") ||
        (pair[0] === "2" && pair[1] === "2"),
      `reader observed a partial paired publication: ${pair}`,
    );
    assert.equal(
      reader.shareable().some(({ id }) => id === contributed.id),
      false,
      "private search results never appear in shareable snapshots",
    );
    observations.push({
      pair,
      contributed: reader.get(contributed.id)?.version,
    });
  };
  await sample();
  await replaceWorker.waitFor("publication");
  await sample();
  replaceWorker.worker.postMessage("continue");
  const workersDone = Promise.all([
    replaceWorker.waitFor("done"),
    addWorker.waitFor("done"),
  ]);
  while (!replaceWorker.completed || !addWorker.completed) await sample();
  await workersDone;
  await sample();

  const reopened = await openLocalIndex(nodeIndexFile(filename));
  assert.deepEqual(
    reopened.all().map(({ id, version }) => [id, version]),
    [
      ["belt:personal", "2"],
      ["skill:contributed", "1"],
      ["tool:personal", "2"],
    ],
  );
  assert.equal(
    reopened.shareable().some(({ id }) => id === contributed.id),
    false,
  );

  const finalSources = [
    { scope: "personal:belts", entries: [nextBelt] },
    { scope: "personal:tools", entries: [nextTool] },
    { scope: "search:private-results", entries: [contributed] },
  ];
  const replay = await openLocalIndex({ async read() {}, async replace() {} });
  await replay.replaceScopes(finalSources);
  assert.deepEqual(
    reopened.all().map(({ id, version }) => [id, version]),
    replay.all().map(({ id, version }) => [id, version]),
  );
  const expectedSearchOrder = ["belt:personal", "tool:personal"];
  assert.deepEqual(searchOrder(reopened.all()), expectedSearchOrder);
  assert.deepEqual(searchOrder(replay.all()), expectedSearchOrder);
});

test("fresh reader observes the partial pair from a controlled split publication", async (t) => {
  const directory = await realpath(
    await mkdtemp(
      path.join(await realpath(os.tmpdir()), "index-multiprocess-fault-"),
    ),
  );
  const filename = path.join(directory, "index.json");
  const seed = await openLocalIndex(nodeIndexFile(filename));
  await seed.replaceScopes([
    { scope: "personal:belts", entries: [oldBelt] },
    { scope: "personal:tools", entries: [oldTool] },
  ]);

  const splitWorker = startWorker({
    filename,
    operation: "split-probe",
    replacements: [
      { scope: "personal:belts", entries: [nextBelt] },
      { scope: "personal:tools", entries: [nextTool] },
    ],
  });
  t.after(async () => {
    await splitWorker.worker.terminate();
    await rm(directory, { recursive: true, force: true });
  });

  await splitWorker.waitFor("ready");
  splitWorker.worker.postMessage("go");
  await splitWorker.waitFor("partial");
  const reader = await openLocalIndex(nodeIndexFile(filename));
  assert.deepEqual(
    [reader.get(oldBelt.id)?.version, reader.get(oldTool.id)?.version],
    ["2", "1"],
    "the reader probe must expose the partial state produced by separate scope publications",
  );
  splitWorker.worker.postMessage("continue");
  await splitWorker.waitFor("done");
});
