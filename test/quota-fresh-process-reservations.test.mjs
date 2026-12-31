import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const moduleUrl = new URL(
  "../packages/core/src/search-cache.ts",
  import.meta.url,
).href;

const workerScript = `
  import { createSearchCache, nodeCacheFile } from ${JSON.stringify(moduleUrl)};
  const config = JSON.parse(process.argv[1]);
  const cache = createSearchCache({
    file: nodeCacheFile(config.path),
    now: () => config.now,
  });
  const policy = { saveToDisk: true, keepMs: 86_400_000, dailyLimit: 1 };
  const promise = cache.search(
    config.source,
    { text: config.text },
    policy,
    async () => {
      if (config.hold) {
        console.log(JSON.stringify({ started: true }));
        await new Promise((resolve) => process.stdin.once("data", resolve));
      }
      return { ok: true, results: [config.answer] };
    },
  );
  const answer = await promise;
  console.log(JSON.stringify({ answer }));
`;

function startWorker(config) {
  const child = spawn(
    process.execPath,
    [
      "--experimental-strip-types",
      "--input-type=module",
      "--eval",
      workerScript,
      JSON.stringify(config),
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  const lines = createInterface({ input: child.stdout });
  const pending = [];
  const waiting = [];
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  lines.on("line", (line) => {
    const waiter = waiting.shift();
    if (waiter) waiter.resolve(JSON.parse(line));
    else pending.push(JSON.parse(line));
  });
  child.on("close", (code) => {
    while (waiting.length) {
      waiting
        .shift()
        .reject(new Error(`worker exited with ${code}: ${stderr}`));
    }
  });
  return {
    child,
    next() {
      if (pending.length) return Promise.resolve(pending.shift());
      return new Promise((resolve, reject) =>
        waiting.push({ resolve, reject }),
      );
    },
    release() {
      child.stdin.end("continue\n");
    },
  };
}

function runWorker(config) {
  const worker = startWorker(config);
  return worker.next().then((message) => {
    assert.ok(
      message.answer,
      `worker did not return an answer: ${JSON.stringify(message)}`,
    );
    return message.answer;
  });
}

function stopWorkerIfRunning(child) {
  if (child.exitCode === null && child.signalCode === null) child.kill();
}

test("stops a held worker during cleanup", async () => {
  const child = spawn(
    process.execPath,
    ["--input-type=module", "--eval", "process.stdin.resume()"],
    { stdio: ["pipe", "ignore", "ignore"] },
  );
  const closed = new Promise((resolve) =>
    child.once("close", (code, signal) => resolve([code, signal])),
  );

  stopWorkerIfRunning(child);

  const [code, signal] = await closed;
  assert.equal(code, null);
  assert.equal(signal, "SIGTERM");
});

test("fresh processes share reservations, cached answers, and the daily reset", async (t) => {
  const raw = await mkdtemp(join(tmpdir(), "quota-fresh-process-"));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "cache.json");
  const dayOne = Date.UTC(2026, 11, 30, 12);
  const dayTwo = Date.UTC(2026, 11, 31, 12);

  const first = startWorker({
    path,
    now: dayOne,
    source: "fixture-source",
    text: "last permitted answer",
    answer: "published answer",
    hold: true,
  });
  t.after(() => stopWorkerIfRunning(first.child));
  const started = await first.next();
  assert.deepEqual(started, { started: true });

  const blocked = await runWorker({
    path,
    now: dayOne,
    source: "fixture-source",
    text: "different question",
    answer: "must not be requested",
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.kind, "limit-reached");
  assert.match(blocked.message, /fixture-source/);
  assert.equal(blocked.retryAt, Date.UTC(2026, 11, 31));

  const otherSource = await runWorker({
    path,
    now: dayOne,
    source: "other-source",
    text: "control question",
    answer: "other source works",
  });
  assert.equal(otherSource.ok, true);
  assert.deepEqual(otherSource.results, ["other source works"]);

  first.release();
  const published = await first.next();
  assert.equal(published.answer.ok, true);
  assert.deepEqual(published.answer.results, ["published answer"]);
  await new Promise((resolve, reject) => {
    first.child.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`worker exited with ${code}`)),
    );
  });

  const cached = await runWorker({
    path,
    now: dayOne,
    source: "fixture-source",
    text: "last permitted answer",
    answer: "unexpected cache miss",
  });
  assert.equal(cached.ok, true);
  assert.equal(cached.fromCache, true);
  assert.deepEqual(cached.results, ["published answer"]);

  const nextDay = await runWorker({
    path,
    now: dayTwo,
    source: "fixture-source",
    text: "new day question",
    answer: "new day allowance",
  });
  assert.equal(nextDay.ok, true);
  assert.deepEqual(nextDay.results, ["new day allowance"]);
});
