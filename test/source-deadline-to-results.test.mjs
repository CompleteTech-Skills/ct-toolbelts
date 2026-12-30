import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

const TIME_LIMIT_MS = 50;

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function controlledTimer(expectedMs) {
  let fire;
  let cleared = false;
  return {
    startTimer(callback, ms) {
      assert.equal(ms, expectedMs);
      fire = callback;
      return () => {
        cleared = true;
      };
    },
    fire() {
      assert.equal(typeof fire, "function");
      fire();
    },
    get cleared() {
      return cleared;
    },
  };
}

function controlledSource(name) {
  const gate = deferred();
  let signal;
  return {
    source: name,
    search(_input, receivedSignal) {
      signal = receivedSignal;
      return gate.promise;
    },
    respond(answer) {
      gate.resolve(answer);
    },
    get signal() {
      return signal;
    },
  };
}

const sharedListing = (source, repo, description) => ({
  source,
  name: "shared-skill",
  listingUrl: `https://${source}.example/shared-skill`,
  repo,
  path: "skills/shared-skill",
  description,
  scores: [],
});

async function flushReplies() {
  await new Promise((resolve) => setImmediate(resolve));
}

async function runDeadlineScenario(successOrder) {
  const timer = controlledTimer(TIME_LIMIT_MS);
  const failing = controlledSource("alpha-down");
  const stalled = controlledSource("beta-slow");
  const gamma = controlledSource("gamma-ok");
  const delta = controlledSource("delta-ok");

  const responses = new Map([
    [
      "gamma-ok",
      {
        source: gamma,
        answer: {
          ok: true,
          results: [
            sharedListing(
              "gamma-ok",
              "github.com/example/shared-skill",
              "Gamma listing.",
            ),
          ],
          more: true,
        },
      },
    ],
    [
      "delta-ok",
      {
        source: delta,
        answer: {
          ok: true,
          results: [
            sharedListing(
              "delta-ok",
              "GITHUB.COM/EXAMPLE/SHARED-SKILL",
              "Delta listing.",
            ),
          ],
          more: false,
        },
      },
    ],
  ]);

  const pending = searchAllSources(
    [failing, stalled, gamma, delta],
    { text: "shared" },
    { timeLimitMs: TIME_LIMIT_MS, startTimer: timer.startTimer },
  );

  // One source fails immediately; the two healthy sources respond in caller order.
  failing.respond({
    ok: false,
    kind: "offline",
    message: "Source detail replaced by coordinator.",
  });
  await flushReplies();

  for (const name of successOrder) {
    const entry = responses.get(name);
    assert.ok(entry);
    entry.source.respond(entry.answer);
    await flushReplies();
  }

  assert.equal(timer.cleared, false);
  assert.equal(stalled.signal?.aborted, false);

  // Deadline fires while beta-slow is still pending.
  timer.fire();
  const searchResult = await pending;
  const searchSnapshot = structuredClone(searchResult);
  const combined = combineSearchResults(searchResult);
  const combinedSnapshot = structuredClone(combined);

  assert.equal(timer.cleared, true);
  assert.equal(stalled.signal?.aborted, true);

  assert.equal(combined.results.length, 1);
  assert.equal(combined.results[0].name, "shared-skill");
  assert.deepEqual(combined.results[0].origin, {
    repo: "github.com/example/shared-skill",
    path: "skills/shared-skill",
  });
  assert.deepEqual(combined.results[0].foundOn, ["delta-ok", "gamma-ok"]);
  assert.equal(combined.results[0].listings.length, 2);
  assert.deepEqual(
    combined.results[0].listings.map((item) => item.source),
    ["delta-ok", "gamma-ok"],
  );

  assert.deepEqual(combined.moreSources, ["gamma-ok"]);
  assert.deepEqual(combined.skipped, [
    {
      source: "alpha-down",
      reason: "offline",
      message: "Source is offline.",
    },
    {
      source: "beta-slow",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  // Late reply with a completely different listing must not alter returned results.
  stalled.respond({
    ok: true,
    results: [
      {
        source: "beta-slow",
        name: "late-only-skill",
        listingUrl: "https://beta-slow.example/late-only-skill",
        repo: "github.com/example/late-only-skill",
        path: "skills/late-only-skill",
        scores: [],
      },
    ],
    more: true,
  });
  await flushReplies();

  assert.deepEqual(searchResult, searchSnapshot);
  assert.deepEqual(combined, combinedSnapshot);

  return combined;
}

test("merges responding sources and records skipped reasons when a deadline falls between replies", async () => {
  const forward = await runDeadlineScenario(["gamma-ok", "delta-ok"]);
  const reversed = await runDeadlineScenario(["delta-ok", "gamma-ok"]);

  assert.deepEqual(forward, reversed);
});
