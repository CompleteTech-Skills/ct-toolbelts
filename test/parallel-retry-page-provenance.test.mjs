import assert from "node:assert/strict";
import test from "node:test";
import { selectParallelPageRetries } from "../packages/core/src/parallel-page-retry-selection.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { continueSourcePages } from "../packages/core/src/source-page-continuation.ts";

const query = { text: "synthetic", page: 1 };
const pages = {
  single: [["single-1"]],
  shallow: [["shallow-1a", "shallow-1b"], []],
  deep: [["deep-1"], ["deep-2"], ["deep-3"], ["deep-4"]],
  steady: [["steady-1"], ["steady-2"], ["steady-3"]],
};

function createRun(script = {}) {
  const ledger = [];
  let now = 0;
  let deadline;
  const options = {
    timeLimitMs: 25,
    startTimer(callback, ms) {
      assert.equal(deadline, undefined);
      deadline = { at: now + ms, callback };
      return () => {
        deadline = undefined;
      };
    },
  };
  const sources = Object.entries(pages).map(([source, answers]) => ({
    source,
    search(input, signal) {
      const { page } = input;
      ledger.push({ source, input: { ...input }, signal });
      const override = script[`${source}-${page}`]?.shift();
      return Promise.resolve(
        override ?? {
          ok: true,
          results: [...answers[page - 1]],
          more: page < answers.length,
        },
      );
    },
  }));

  function advanceTo(time) {
    assert.ok(time >= now);
    now = time;
    if (deadline && deadline.at <= now) deadline.callback();
  }

  function next(state) {
    return continueSourcePages(sources, query, state, options);
  }

  return {
    ledger,
    advanceTo,
    next,
    async first() {
      const first = await searchAllSources(sources, query, options);
      assert.deepEqual(first.skipped, []);
      return {
        ...first,
        progress: first.found.map((entry) => ({ ...entry, page: 1 })),
      };
    },
    async expireNext(state, source) {
      const start = ledger.length;
      const pending = next(state);
      // Let the immediately fulfilled peers settle before advancing the clock.
      await Promise.resolve();
      const batch = ledger.slice(start);
      advanceTo(now + options.timeLimitMs - 1);
      assert.ok(batch.every(({ signal }) => !signal.aborted));
      advanceTo(now + 1);
      assert.deepEqual(
        batch.filter(({ signal }) => signal.aborted).map((call) => call.source),
        [source],
      );
      const result = await pending;
      assert.equal(deadline, undefined);
      return result;
    },
    selection(state) {
      // Continuation retains earlier hits in found even when a later page failed.
      // Select retries against the outcomes of the latest requests only.
      const failed = new Set(state.skipped.map((entry) => entry.source));
      const found = state.found.filter((entry) => !failed.has(entry.source));
      const latest = state.skipped.map(({ source }) =>
        ledger.findLast((call) => call.source === source),
      );
      return selectParallelPageRetries(
        sources,
        latest,
        { found, skipped: state.skipped },
        now,
      );
    },
    async retry(state, name) {
      const request = this.selection(state).requests.find(
        ({ source }) => source.source === name,
      );
      assert.ok(request, `expected a due retry for ${name}`);
      // Reopen just this source at its last successful page. Continuation
      // chooses the next page and appends its results.
      const progress = state.progress.map((entry) =>
        entry.source === name
          ? { ...entry, more: state.lastSuccessfulMoreBySource[name] }
          : entry,
      );
      const skipped = state.skipped.filter((entry) => entry.source !== name);
      const start = ledger.length;
      const result = await next({ ...state, progress, skipped });
      assert.deepEqual(
        ledger.slice(start).map(({ source, input }) => ({ source, input })),
        [{ source: name, input: request.input }],
      );
      return result;
    },
  };
}

function timeout(source) {
  return { source, reason: "timeout", message: "Source search timed out." };
}

function checkPage(state, source, page, more, results) {
  const expected = { source, results, more };
  assert.deepEqual(
    state.found.find((entry) => entry.source === source),
    expected,
  );
  assert.deepEqual(
    state.progress.find((entry) => entry.source === source),
    { ...expected, page },
  );
}

async function completeLate(attempt, marker, history) {
  const saved = structuredClone(history);
  attempt.resolve({ ok: true, results: [marker], more: true });
  await attempt.promise;
  assert.deepEqual(history, saved);
}

function requests(run) {
  return run.ledger.map(({ source, input }) => `${source}-${input.page}`);
}

test("recover page 3 before page 2 without replaying successful pages or accepting late results", async () => {
  const clean = createRun();
  let uninterrupted = await clean.first();
  for (let page = 2; page <= 4; page++) {
    uninterrupted = await clean.next(uninterrupted);
    assert.deepEqual(uninterrupted.skipped, []);
  }
  const throughThree = [
    "single-1",
    "shallow-1",
    "deep-1",
    "steady-1",
    "shallow-2",
    "deep-2",
    "steady-2",
    "deep-3",
    "steady-3",
  ];
  assert.deepEqual(requests(clean), [...throughThree, "deep-4"]);

  const shallow = Promise.withResolvers();
  const deep = Promise.withResolvers();
  const run = createRun({
    "shallow-2": [shallow.promise],
    "deep-3": [
      deep.promise,
      { ok: false, kind: "limit-reached", message: "try later", retryAt: 100 },
    ],
  });

  const first = await run.first();
  checkPage(first, "single", 1, false, ["single-1"]);
  const second = await run.expireNext(first, "shallow");
  assert.deepEqual(second.skipped, [timeout("shallow")]);
  checkPage(second, "shallow", 1, false, ["shallow-1a", "shallow-1b"]);
  checkPage(second, "deep", 2, true, ["deep-1", "deep-2"]);
  checkPage(second, "steady", 2, true, ["steady-1", "steady-2"]);

  const third = await run.expireNext(second, "deep");
  assert.deepEqual(requests(run), throughThree);
  assert.deepEqual(third.skipped, [timeout("shallow"), timeout("deep")]);
  assert.deepEqual(third.lastSuccessfulMoreBySource, {
    shallow: true,
    deep: true,
  });
  checkPage(third, "deep", 2, false, ["deep-1", "deep-2"]);
  checkPage(third, "steady", 3, false, ["steady-1", "steady-2", "steady-3"]);

  const limited = await run.retry(third, "deep");
  assert.deepEqual(limited.skipped, [
    timeout("shallow"),
    {
      source: "deep",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 100,
    },
  ]);
  checkPage(limited, "deep", 2, false, ["deep-1", "deep-2"]);
  run.advanceTo(99);
  const before = run.selection(limited);
  assert.deepEqual(before.unavailable, [
    { source: "deep", reason: "retry-not-due", retryAt: 100 },
  ]);
  assert.deepEqual(
    before.requests.map(({ source }) => source.source),
    ["shallow"],
  );
  assert.deepEqual(requests(run), [...throughThree, "deep-3"]);

  run.advanceTo(100);
  const recovered = await run.retry(limited, "deep");
  assert.deepEqual(recovered.skipped, [timeout("shallow")]);
  assert.deepEqual(recovered.lastSuccessfulMoreBySource, { shallow: true });
  checkPage(recovered, "deep", 3, true, ["deep-1", "deep-2", "deep-3"]);
  const history = [first, second, third, limited, recovered];
  await completeLate(deep, "obsolete-deep-3", history);

  const fourth = await run.next(recovered);
  assert.deepEqual(fourth.skipped, [timeout("shallow")]);
  checkPage(fourth, "deep", 4, false, ["deep-1", "deep-2", "deep-3", "deep-4"]);

  const final = await run.retry(fourth, "shallow");
  checkPage(final, "shallow", 2, false, ["shallow-1a", "shallow-1b"]);
  assert.deepEqual(final, uninterrupted);

  await completeLate(shallow, "obsolete-shallow-2", [
    ...history,
    fourth,
    final,
  ]);
  assert.deepEqual(await run.next(final), uninterrupted);
  assert.deepEqual(requests(run), [
    ...throughThree,
    "deep-3",
    "deep-3",
    "deep-4",
    "shallow-2",
  ]);
});
