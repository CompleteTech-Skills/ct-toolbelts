import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  searchStateFrom,
  searchView,
} from "../packages/picker/src/search-view.ts";

const SOURCE_NAMES = ["source-a", "source-b", "source-c", "source-d"];
const TIME_LIMIT_MS = 2_500;

const SAVED_ROWS = [
  {
    id: "saved-skill-1",
    kind: "skill",
    name: "Saved lint helper",
    description: "Cached skill from an earlier search.",
    provider: "Example Org",
    sources: ["source-a"],
    trust: "verified",
    scores: [{ source: "source-a", label: "Stars", value: 12, max: 100 }],
  },
  {
    id: "saved-tool-1",
    kind: "tool",
    name: "Saved JSON checker",
    provider: null,
    sources: ["source-c"],
    trust: "unknown",
    scores: [],
  },
];

const REASON_LABELS = {
  offline: "Offline",
  "limit-reached": "Rate limit reached",
  "sign-in-needed": "Sign-in needed",
  "bad-response": "Invalid response",
  "not-installed": "Not installed",
  timeout: "Timed out",
  error: "Search failed",
};

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createManualTimer() {
  let callback;
  let ms;
  let cleared = false;
  let fires = 0;

  return {
    startTimer(cb, delay) {
      callback = cb;
      ms = delay;
      return () => {
        cleared = true;
      };
    },
    get ms() {
      return ms;
    },
    get cleared() {
      return cleared;
    },
    get fires() {
      return fires;
    },
    fire() {
      assert.equal(
        typeof callback,
        "function",
        "timer must be registered before firing",
      );
      fires += 1;
      callback();
    },
  };
}

function flushMicrotasks(turns = 6) {
  let chain = Promise.resolve();
  for (let i = 0; i < turns; i += 1) {
    chain = chain.then(() => undefined);
  }
  return chain;
}

function extractSkippedItems(html) {
  const matches = [...html.matchAll(/<li id="skipped-(\d+)">([^<]*)<\/li>/g)];
  return matches.map((match) => ({
    index: Number(match[1]),
    text: match[2],
  }));
}

function assertSkippedNamedOnce(html, skipped) {
  const items = extractSkippedItems(html);
  assert.equal(items.length, skipped.length);
  const seenSources = new Set();
  for (let i = 0; i < skipped.length; i += 1) {
    const entry = skipped[i];
    const item = items[i];
    assert.equal(item.index, i);
    assert.equal(item.text, `${entry.source}: ${REASON_LABELS[entry.reason]}`);
    assert.equal(
      seenSources.has(entry.source),
      false,
      `skipped source ${entry.source} must appear only once`,
    );
    seenSources.add(entry.source);
  }
}

function assertVisibleResults(html, rows) {
  if (rows.length === 0) {
    assert.doesNotMatch(html, /id="search-results"/);
    return;
  }
  assert.match(html, /<ol id="search-results">/);
  for (let i = 0; i < rows.length; i += 1) {
    assert.match(html, new RegExp(`id="result-${i}"`));
    assert.ok(
      html.includes(rows[i].name),
      `expected visible saved row ${rows[i].name}`,
    );
  }
}

function plural(count, singular, pluralForm) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function buildScenario(kind) {
  const handles = SOURCE_NAMES.map((name) => ({
    name,
    gate: deferred(),
    signal: undefined,
  }));

  const specs = {
    "all-offline": [
      { type: "offline" },
      { type: "offline" },
      { type: "offline" },
      { type: "offline" },
    ],
    "mixed-timeout-and-offline": [
      { type: "offline" },
      { type: "timeout" },
      { type: "offline" },
      { type: "timeout" },
    ],
    "all-successful-empty": [
      { type: "empty" },
      { type: "empty" },
      { type: "empty" },
      { type: "empty" },
    ],
    "one-empty-among-offline": [
      { type: "offline" },
      { type: "empty" },
      { type: "offline" },
      { type: "offline" },
    ],
    "one-empty-among-mixed-failures": [
      { type: "offline" },
      { type: "limit-reached" },
      { type: "empty" },
      { type: "timeout" },
    ],
  }[kind];

  const sources = handles.map((handle) => ({
    source: handle.name,
    search(_input, signal) {
      handle.signal = signal;
      return handle.gate.promise;
    },
  }));

  function settle(spec, handle) {
    if (spec.type === "empty") {
      handle.gate.resolve({ ok: true, results: [] });
    } else if (spec.type === "offline") {
      handle.gate.resolve({
        ok: false,
        kind: "offline",
        message: "private offline detail",
      });
    } else if (spec.type === "limit-reached") {
      handle.gate.resolve({
        ok: false,
        kind: "limit-reached",
        message: "private limit detail",
      });
    }
  }

  return { handles, specs, sources, settle };
}

async function runScenario({ kind, rows, reverseOrder }) {
  const timer = createManualTimer();
  const { handles, specs, sources, settle } = buildScenario(kind);

  const pending = searchAllSources(sources, "docs", {
    timeLimitMs: TIME_LIMIT_MS,
    startTimer: timer.startTimer,
  });

  await flushMicrotasks();
  assert.equal(timer.ms, TIME_LIMIT_MS);

  const indices = [0, 1, 2, 3];
  if (reverseOrder) indices.reverse();

  const timedOutIndices = [];
  for (const index of indices) {
    const spec = specs[index];
    if (spec.type === "timeout") {
      timedOutIndices.push(index);
      assert.equal(handles[index].signal.aborted, false);
    } else {
      settle(spec, handles[index]);
      await Promise.resolve();
    }
  }

  await flushMicrotasks();

  if (timedOutIndices.length > 0) {
    timer.fire();
    for (const index of timedOutIndices) {
      assert.equal(handles[index].signal.aborted, true);
    }
  }

  const result = await pending;
  assert.equal(timer.cleared, true);

  // Late answers from timed-out sources must be ignored.
  for (const index of timedOutIndices) {
    handles[index].gate.resolve({ ok: true, results: [{ id: "late" }] });
  }
  await flushMicrotasks();

  const state = searchStateFrom(
    "docs",
    rows,
    result.skipped,
    result.found.length,
  );
  const view = searchView(state);
  const html = renderNodes(view.body);

  return { result, state, view, html, specs };
}

const SCENARIO_KINDS = [
  "all-offline",
  "mixed-timeout-and-offline",
  "all-successful-empty",
  "one-empty-among-offline",
  "one-empty-among-mixed-failures",
];

test("distinguishes total offline outage from empty successes and mixed failures", async (t) => {
  for (const kind of SCENARIO_KINDS) {
    for (const hasSavedRows of [false, true]) {
      const rows = hasSavedRows ? SAVED_ROWS : [];
      const rowLabel = hasSavedRows ? "with saved rows" : "without saved rows";

      await t.test(`${kind} (${rowLabel})`, async () => {
        const forward = await runScenario({ kind, rows, reverseOrder: false });
        const reversed = await runScenario({ kind, rows, reverseOrder: true });

        // Completion order must not affect source ordering, state, HTML, or announcement.
        assert.deepEqual(reversed.result, forward.result);
        assert.deepEqual(reversed.state, forward.state);
        assert.equal(reversed.html, forward.html);
        assert.equal(reversed.view.announcement, forward.view.announcement);

        const { result, state, view, html, specs } = forward;

        const expectedFoundSources = SOURCE_NAMES.filter(
          (_, i) => specs[i].type === "empty",
        );
        const expectedSkipped = SOURCE_NAMES.map((name, i) => ({
          name,
          reason: specs[i].type,
        })).filter((entry) => entry.reason !== "empty");

        assert.deepEqual(
          result.found.map((entry) => entry.source),
          expectedFoundSources,
        );
        for (const entry of result.found) {
          assert.deepEqual(entry.results, []);
          assert.equal(entry.more, false);
        }

        assert.deepEqual(
          result.skipped.map(({ source, reason }) => ({
            name: source,
            reason,
          })),
          expectedSkipped,
        );

        assertSkippedNamedOnce(html, result.skipped);
        assertVisibleResults(html, rows);

        // Ensure no successful source ever appears in the skipped list.
        for (const okSource of expectedFoundSources) {
          assert.doesNotMatch(
            html,
            new RegExp(`<li id="skipped-\\d+">${okSource}:`),
          );
        }

        const countPart = `${plural(rows.length, "result", "results")}, ${plural(result.skipped.length, "skipped source", "skipped sources")}.`;

        if (kind === "all-offline") {
          assert.equal(state.state, "offline");
          assert.match(html, /<h2>Offline<\/h2>/);
          assert.match(html, /You are offline\. Showing saved results\./);
          assert.doesNotMatch(html, /<h2>Partial results<\/h2>/);
          assert.equal(view.announcement, `Offline. ${countPart}`);
          if (!hasSavedRows) {
            assert.match(html, /No saved results\./);
          } else {
            assert.doesNotMatch(html, /No saved results\./);
          }
        } else if (kind === "all-successful-empty") {
          assert.equal(state.state, "results");
          assert.doesNotMatch(html, /<h2>Offline<\/h2>/);
          assert.doesNotMatch(html, /You are offline/i);
          assert.doesNotMatch(html, /<h2>Partial results<\/h2>/);
          assert.doesNotMatch(html, /Skipped sources/);
          assert.equal(view.announcement, countPart);
          if (!hasSavedRows) {
            assert.match(html, /<p>No results<\/p>/);
          } else {
            assert.doesNotMatch(html, /No results/);
          }
        } else if (kind === "mixed-timeout-and-offline") {
          // With no successful response, the view names the complete outage.
          assert.equal(state.state, "results");
          assert.equal(state.allSourcesFailed, true);
          assert.match(html, /<h2>All sources failed<\/h2>/);
          assert.match(
            html,
            hasSavedRows
              ? /Every attempted source failed\. Showing available local results\./
              : /Every attempted source failed\. No sources responded\./,
          );
          assert.doesNotMatch(html, /<h2>Partial results<\/h2>/);
          assert.equal(view.announcement, `All sources failed. ${countPart}`);
        } else {
          // Mixed outage or one empty success among failures must never show the offline label.
          assert.equal(state.state, "results");
          assert.doesNotMatch(html, /<h2>Offline<\/h2>/);
          assert.doesNotMatch(html, /You are offline/i);
          assert.match(html, /<h2>Partial results<\/h2>/);
          assert.equal(view.announcement, countPart);
          assert.doesNotMatch(view.announcement ?? "", /offline/i);
          if (!hasSavedRows) {
            assert.match(html, /No results from the sources that responded\./);
          } else {
            assert.doesNotMatch(
              html,
              /No results from the sources that responded\./,
            );
          }
        }
      });
    }
  }
});

test("counts a single empty success as a response even when all other sources are offline", async () => {
  const result = await searchAllSources(
    [
      {
        source: "source-a",
        search: async () => ({
          ok: false,
          kind: "offline",
          message: "offline",
        }),
      },
      {
        source: "source-b",
        search: async () => ({
          ok: false,
          kind: "offline",
          message: "offline",
        }),
      },
      {
        source: "source-c",
        search: async () => ({ ok: true, results: [] }),
      },
      {
        source: "source-d",
        search: async () => ({
          ok: false,
          kind: "offline",
          message: "offline",
        }),
      },
    ],
    "docs",
    { timeLimitMs: TIME_LIMIT_MS, startTimer: createManualTimer().startTimer },
  );

  // Without counting the empty success, the skipped entries alone would look all-offline.
  const withoutCountingEmpty = searchStateFrom("docs", [], result.skipped, 0);
  assert.equal(withoutCountingEmpty.state, "offline");

  const withCountingEmpty = searchStateFrom(
    "docs",
    [],
    result.skipped,
    result.found.length,
  );
  assert.equal(withCountingEmpty.state, "results");

  const view = searchView(withCountingEmpty);
  const html = renderNodes(view.body);
  assertSkippedNamedOnce(html, result.skipped);
  assert.doesNotMatch(html, /<h2>Offline<\/h2>/);
  assert.match(html, /<h2>Partial results<\/h2>/);
  assert.match(html, /No results from the sources that responded\./);
  assert.equal(view.announcement, "0 results, 3 skipped sources.");
});

test("reserves offline message strictly for respondingSources === 0 and all skipped reasons offline", async () => {
  const skippedAllOffline = SOURCE_NAMES.map((source) => ({
    source,
    reason: "offline",
    message: "Source is offline.",
  }));
  const skippedWithTimeout = [
    ...skippedAllOffline.slice(0, 3),
    {
      source: "source-d",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ];

  assert.equal(
    searchStateFrom("docs", [], skippedAllOffline, 0).state,
    "offline",
  );
  assert.equal(
    searchStateFrom("docs", SAVED_ROWS, skippedAllOffline, 0).state,
    "offline",
  );
  assert.equal(
    searchStateFrom("docs", [], skippedAllOffline, 1).state,
    "results",
  );
  assert.equal(
    searchStateFrom("docs", SAVED_ROWS, skippedAllOffline, 1).state,
    "results",
  );
  assert.equal(
    searchStateFrom("docs", [], skippedWithTimeout, 0).state,
    "results",
  );
  assert.equal(
    searchStateFrom("docs", SAVED_ROWS, skippedWithTimeout, 0).state,
    "results",
  );
  assert.equal(searchStateFrom("docs", [], [], 0).state, "results");
});
