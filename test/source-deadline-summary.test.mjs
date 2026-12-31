import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { summarizeSourceDeadline } from "../packages/core/src/source-deadline-summary.ts";

const FOUR_SITES = [
  "skillsmp",
  "skills.sh",
  "skills-directory",
  "agentskill.sh",
];

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function manualTimer() {
  let callback;
  let cleared = 0;
  let delayMs;
  return {
    startTimer(next, ms) {
      callback = next;
      delayMs = ms;
      return () => {
        cleared += 1;
      };
    },
    fire() {
      assert.equal(typeof callback, "function");
      callback();
    },
    get cleared() {
      return cleared;
    },
    get delayMs() {
      return delayMs;
    },
  };
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
}

test("summarizes all four sites with items, empty, more pages, and timeout", async () => {
  const timer = manualTimer();
  const pending = new Map(FOUR_SITES.map((name) => [name, deferred()]));
  const sources = FOUR_SITES.map((name) => ({
    source: name,
    search: () => pending.get(name).promise,
  }));

  const searchPromise = searchAllSources(sources, "lint", {
    timeLimitMs: 100,
    startTimer: timer.startTimer,
  });

  // Duplicate id across skillsmp and skills.sh to confirm counts stay before merging.
  pending.get("skillsmp").resolve({
    ok: true,
    results: [{ id: "shared-1" }, { id: "mp-2" }],
    more: false,
  });
  pending.get("skills.sh").resolve({
    ok: true,
    results: [{ id: "shared-1" }],
    more: true,
  });
  pending.get("skills-directory").resolve({
    ok: true,
    results: [],
    more: false,
  });
  await flushMicrotasks();

  timer.fire();
  const result = await searchPromise;
  const summary = summarizeSourceDeadline(result, FOUR_SITES);
  const beforeLateReply = structuredClone(summary);

  // Late reply after deadline and after summary creation must not change anything.
  pending.get("agentskill.sh").resolve({
    ok: true,
    results: [{ id: "late-item" }],
    more: true,
  });
  await flushMicrotasks();

  assert.equal(timer.delayMs, 100);
  assert.equal(timer.cleared, 1);
  assert.deepEqual(summary, beforeLateReply);
  assert.equal(summary.complete, false);
  assert.equal(summary.partial, true);
  assert.equal(summary.hasMore, true);
  assert.deepEqual(summary.counts, {
    requested: 4,
    completed: 3,
    empty: 1,
    items: 1,
    more: 1,
    skipped: 1,
    rawItemsBeforeMerge: 3,
  });
  assert.deepEqual(
    summary.sources.map((entry) => entry.source),
    FOUR_SITES,
  );
  assert.deepEqual(
    summary.sources.map((entry) => entry.outcome),
    ["items", "more", "empty", "skipped"],
  );
  assert.deepEqual(summary.skipped, [
    {
      source: "agentskill.sh",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.match(summary.summary, /partial/i);
  assert.match(summary.summary, /3 items before duplicate merging/);
  assert.match(
    summary.summary,
    /Completed with items: skillsmp \(2 items before merge\)/,
  );
  assert.match(summary.summary, /Empty: skills-directory/);
  assert.match(
    summary.summary,
    /More pages: skills\.sh \(1 item before merge, more pages\)/,
  );
  assert.match(summary.summary, /Skipped: agentskill\.sh \(timeout\)/);
});

test("preserves requested order when all four sites complete in reverse order", async () => {
  const timer = manualTimer();
  const pending = new Map(FOUR_SITES.map((name) => [name, deferred()]));
  const sources = FOUR_SITES.map((name) => ({
    source: name,
    search: () => pending.get(name).promise,
  }));

  const searchPromise = searchAllSources(sources, "format", {
    timeLimitMs: 250,
    startTimer: timer.startTimer,
  });

  // Resolve in strict reverse order.
  pending.get("agentskill.sh").resolve({ ok: true, results: [{ id: "a" }] });
  await flushMicrotasks();
  pending.get("skills-directory").resolve({ ok: true, results: [] });
  await flushMicrotasks();
  pending.get("skills.sh").resolve({
    ok: true,
    results: [{ id: "s1" }, { id: "s2" }],
    more: true,
  });
  await flushMicrotasks();
  pending.get("skillsmp").resolve({
    ok: false,
    kind: "limit-reached",
    message: "ignored source message",
    retryAt: 1_767_120_010_000,
  });

  const result = await searchPromise;
  const summary = summarizeSourceDeadline(result, FOUR_SITES);

  assert.equal(timer.cleared, 1);
  assert.deepEqual(
    summary.sources.map((entry) => entry.source),
    FOUR_SITES,
  );
  assert.deepEqual(
    summary.sources.map((entry) => entry.outcome),
    ["skipped", "more", "empty", "items"],
  );
  assert.equal(summary.counts.rawItemsBeforeMerge, 3);
  assert.match(
    summary.summary,
    /Skipped: skillsmp \(limit-reached, retry at 2025-12-30T18:40:10\.000Z\)/,
  );
});

test("never presents mixed empty and timed-out results as proof that nothing exists", async () => {
  const timer = manualTimer();
  const pending = new Map(FOUR_SITES.map((name) => [name, deferred()]));
  const sources = FOUR_SITES.map((name) => ({
    source: name,
    search: () => pending.get(name).promise,
  }));

  const searchPromise = searchAllSources(sources, "rare-query", {
    timeLimitMs: 50,
    startTimer: timer.startTimer,
  });

  pending.get("skillsmp").resolve({ ok: true, results: [] });
  pending.get("skills-directory").resolve({ ok: true, results: [] });
  await flushMicrotasks();

  timer.fire();
  const result = await searchPromise;
  const summary = summarizeSourceDeadline(result, FOUR_SITES);
  const snapshot = structuredClone(summary);

  // Late replies must not alter the already returned summary.
  pending.get("skills.sh").resolve({ ok: true, results: [{ id: "late-1" }] });
  pending.get("agentskill.sh").resolve({ ok: true, results: [] });
  await flushMicrotasks();

  assert.deepEqual(summary, snapshot);
  assert.equal(summary.complete, false);
  assert.equal(summary.partial, true);
  assert.equal(summary.counts.empty, 2);
  assert.equal(summary.counts.skipped, 2);
  assert.equal(summary.counts.rawItemsBeforeMerge, 0);
  assert.deepEqual(
    summary.skipped.map((entry) => `${entry.source}:${entry.reason}`),
    ["skills.sh:timeout", "agentskill.sh:timeout"],
  );
  assert.match(summary.summary, /Empty: skillsmp, skills-directory/);
  assert.match(
    summary.summary,
    /Skipped: skills\.sh \(timeout\), agentskill\.sh \(timeout\)/,
  );
  assert.match(summary.summary, /does not show that nothing exists/i);
});

test("names every skipped source with its supplied reason and retry time when present", () => {
  const retryAt = 1_767_120_045_000;
  const result = {
    found: [],
    skipped: [
      {
        source: "skillsmp",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt,
      },
      {
        source: "skills.sh",
        reason: "offline",
        message: "Source is offline.",
      },
      {
        source: "skills-directory",
        reason: "sign-in-needed",
        message: "Source requires sign-in.",
      },
      {
        source: "agentskill.sh",
        reason: "bad-response",
        message: "Source returned an invalid response.",
      },
    ],
  };

  const summary = summarizeSourceDeadline(result, FOUR_SITES);
  assert.equal(summary.complete, false);
  assert.equal(summary.counts.skipped, 4);
  assert.equal(summary.counts.rawItemsBeforeMerge, 0);
  assert.match(
    summary.summary,
    /skillsmp \(limit-reached, retry at 2025-12-30T18:40:45\.000Z\)/,
  );
  assert.match(summary.summary, /skills\.sh \(offline\)/);
  assert.match(summary.summary, /skills-directory \(sign-in-needed\)/);
  assert.match(summary.summary, /agentskill\.sh \(bad-response\)/);
  assert.match(summary.summary, /does not show that nothing exists/i);
});

test("distinguishes complete empty results across all four sites", () => {
  const result = {
    found: FOUR_SITES.map((source) => ({ source, results: [], more: false })),
    skipped: [],
  };

  const summary = summarizeSourceDeadline(result, FOUR_SITES);
  assert.equal(summary.complete, true);
  assert.equal(summary.partial, false);
  assert.equal(summary.counts.empty, 4);
  assert.equal(summary.counts.skipped, 0);
  assert.equal(summary.counts.rawItemsBeforeMerge, 0);
  assert.match(summary.summary, /All requested sources returned empty replies/);
});

test("classifies an empty reply with more pages as more while keeping empty true", () => {
  const summary = summarizeSourceDeadline(
    {
      found: [{ source: "skills.sh", results: [], more: true }],
      skipped: [],
    },
    ["skills.sh"],
  );

  assert.equal(summary.hasMore, true);
  assert.equal(summary.counts.more, 1);
  assert.equal(summary.counts.empty, 0);
  assert.equal(summary.sources[0].outcome, "more");
  assert.equal(summary.sources[0].empty, true);
  assert.equal(summary.sources[0].more, true);
  assert.equal(summary.sources[0].itemCount, 0);
});

test("handles empty requested source list", () => {
  const summary = summarizeSourceDeadline({ found: [], skipped: [] }, []);
  assert.equal(summary.complete, true);
  assert.equal(summary.partial, false);
  assert.equal(summary.hasMore, false);
  assert.equal(summary.counts.requested, 0);
  assert.equal(summary.summary, "No sources were requested.");
});

test("freezes returned data and isolates from later input mutation", () => {
  const result = {
    found: [{ source: "skillsmp", results: [{ id: "1" }], more: false }],
    skipped: [
      {
        source: "skills.sh",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  };

  const summary = summarizeSourceDeadline(result, ["skillsmp", "skills.sh"]);
  assert.equal(Object.isFrozen(summary), true);
  assert.equal(Object.isFrozen(summary.counts), true);
  assert.equal(Object.isFrozen(summary.sources), true);
  assert.equal(Object.isFrozen(summary.sources[0]), true);
  assert.equal(Object.isFrozen(summary.skipped), true);
  assert.equal(Object.isFrozen(summary.skipped[0]), true);

  result.found[0].results.push({ id: "2" });
  result.skipped[0].reason = "error";
  assert.equal(summary.counts.rawItemsBeforeMerge, 1);
  assert.equal(summary.skipped[0].reason, "timeout");
});

test("rejects malformed, duplicate, missing, or unknown source entries", () => {
  assert.throws(
    () => summarizeSourceDeadline({ found: [], skipped: [] }, ["a", "a"]),
    RangeError,
  );
  assert.throws(
    () => summarizeSourceDeadline({ found: [], skipped: [] }, ["a"]),
    RangeError,
  );
  assert.throws(
    () =>
      summarizeSourceDeadline(
        {
          found: [{ source: "extra", results: [], more: false }],
          skipped: [],
        },
        [],
      ),
    RangeError,
  );
  assert.throws(
    () =>
      summarizeSourceDeadline(
        {
          found: [{ source: "a", results: [], more: false }],
          skipped: [{ source: "a", reason: "timeout", message: "timed out" }],
        },
        ["a"],
      ),
    RangeError,
  );
  assert.throws(
    () =>
      summarizeSourceDeadline(
        {
          found: [],
          skipped: [
            {
              source: "a",
              reason: "limit-reached",
              message: "limited",
              retryAt: Number.POSITIVE_INFINITY,
            },
          ],
        },
        ["a"],
      ),
    RangeError,
  );
  assert.throws(
    () =>
      summarizeSourceDeadline(
        {
          found: [],
          skipped: [{ source: "a", reason: "unknown", message: "bad" }],
        },
        ["a"],
      ),
    RangeError,
  );
  assert.throws(() => summarizeSourceDeadline(null, []), TypeError);
});
