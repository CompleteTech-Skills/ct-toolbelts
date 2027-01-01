import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import {
  searchStateFrom,
  searchView,
} from "../packages/picker/src/search-view.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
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
    search(_input, abortSignal) {
      signal = abortSignal;
      return gate.promise;
    },
    respond(value) {
      gate.resolve(value);
    },
    fail(error) {
      gate.reject(error);
    },
    get signal() {
      return signal;
    },
  };
}

function flushCallbacks() {
  return new Promise((resolve) => setImmediate(resolve));
}

const SHARED_REPO = "github.com/example-org/shared-tools";
const NAMESAKE_REPO = "github.com/other-org/unrelated-tools";
const SKILL_PATH = "skills/deploy-check";

function makeListing(source, repo, extra = {}) {
  return {
    source,
    name: "deploy-check",
    listingUrl: `https://${source}.example/${SKILL_PATH}`,
    repo,
    path: SKILL_PATH,
    ...extra,
  };
}

const RESPONSES = {
  "site-a": {
    ok: true,
    results: [
      makeListing("site-a", SHARED_REPO, {
        description: "Check deployments before release.",
      }),
    ],
    more: false,
  },
  "site-b": {
    ok: true,
    results: [
      makeListing("site-b", "github.com/Example-Org/shared-tools", {
        description: "Check deployments before release (mirror).",
      }),
    ],
    more: false,
  },
  "site-c": {
    ok: true,
    results: [
      makeListing("site-c", NAMESAKE_REPO, {
        description: "Unrelated namesake skill.",
      }),
    ],
    more: false,
  },
};

function toResultRows(merged) {
  return merged.map((entry) => ({
    id: entry.id,
    kind: "skill",
    name: entry.name,
    provider: entry.origin
      ? entry.origin.path
        ? `${entry.origin.repo}/${entry.origin.path}`
        : entry.origin.repo
      : null,
    sources: entry.foundOn,
    trust: "unverified",
    scores: [],
  }));
}

function renderSearchResult(text, searchResult) {
  const listings = searchResult.found.flatMap((entry) => entry.results);
  const merged = mergeListings(listings);
  const rows = toResultRows(merged);
  const state = searchStateFrom(
    text,
    rows,
    searchResult.skipped,
    searchResult.found.length,
  );
  const view = searchView(state);
  const update = renderUpdate(view);
  return { merged, rows, state, view, update };
}

function extractRenderedRows(html) {
  const matches = html.matchAll(/<li id="result-\d+">[\s\S]*?<\/li>/g);
  return [...matches].map((match) => match[0]);
}

test("deadline keeps only timely evidence, explains skipped source, and fresh attempt adds attribution without duplicating or absorbing namesake", async () => {
  const firstTimer = controlledTimer(50);
  const firstSources = [
    controlledSource("site-a"),
    controlledSource("site-b"),
    controlledSource("site-c"),
  ];

  const firstPending = searchAllSources(
    firstSources,
    { text: "deploy-check" },
    { timeLimitMs: 50, startTimer: firstTimer.startTimer },
  );

  firstSources[0].respond(RESPONSES["site-a"]);
  firstSources[2].respond(RESPONSES["site-c"]);
  await flushCallbacks();

  firstTimer.fire();
  const firstSearch = await firstPending;
  const firstRendered = renderSearchResult("deploy-check", firstSearch);
  const firstMainSnapshot = firstRendered.update.main;
  const firstAnnouncementSnapshot = firstRendered.update.announcement;

  assert.equal(firstTimer.cleared, true);
  assert.equal(firstSources[0].signal.aborted, false);
  assert.equal(firstSources[1].signal.aborted, true);
  assert.equal(firstSources[2].signal.aborted, false);

  assert.deepEqual(firstSearch.skipped, [
    {
      source: "site-b",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);

  assert.equal(firstRendered.merged.length, 2);
  const firstShared = firstRendered.merged.find(
    (entry) => entry.origin?.repo === SHARED_REPO,
  );
  const firstNamesake = firstRendered.merged.find(
    (entry) => entry.origin?.repo === NAMESAKE_REPO,
  );
  assert.ok(firstShared);
  assert.ok(firstNamesake);
  assert.deepEqual(firstShared.foundOn, ["site-a"]);
  assert.deepEqual(firstNamesake.foundOn, ["site-c"]);

  assert.match(firstRendered.update.main, /Partial results/);
  assert.match(firstRendered.update.main, /Skipped sources/);
  assert.match(firstRendered.update.main, /1 skipped source · Timed out \(1\)/);
  assert.match(firstRendered.update.main, /site-b: Timed out/);
  assert.equal(
    firstRendered.update.announcement,
    "2 results, 1 skipped source.",
  );

  const firstHtmlRows = extractRenderedRows(firstRendered.update.main);
  assert.equal(firstHtmlRows.length, 2);
  const firstSharedRow = firstHtmlRows.find((row) => row.includes(SHARED_REPO));
  const firstNamesakeRow = firstHtmlRows.find((row) =>
    row.includes(NAMESAKE_REPO),
  );
  assert.ok(firstSharedRow);
  assert.ok(firstNamesakeRow);
  assert.match(firstSharedRow, /<dt>Sources<\/dt><dd>site-a<\/dd>/);
  assert.match(firstNamesakeRow, /<dt>Sources<\/dt><dd>site-c<\/dd>/);
  assert.doesNotMatch(firstSharedRow, /site-b/);
  assert.doesNotMatch(firstNamesakeRow, /site-b/);

  // Resolve the timed-out source late; the first result and rendered view must not change.
  firstSources[1].respond(RESPONSES["site-b"]);
  await flushCallbacks();

  assert.deepEqual(firstSearch.skipped, [
    {
      source: "site-b",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.equal(firstRendered.update.main, firstMainSnapshot);
  assert.equal(firstRendered.update.announcement, firstAnnouncementSnapshot);
  assert.deepEqual(firstShared.foundOn, ["site-a"]);
  assert.equal(firstShared.listings.length, 1);

  // Fresh attempt where all three sources respond before the deadline.
  const secondTimer = controlledTimer(50);
  const secondSources = [
    controlledSource("site-a"),
    controlledSource("site-b"),
    controlledSource("site-c"),
  ];

  const secondPending = searchAllSources(
    secondSources,
    { text: "deploy-check" },
    { timeLimitMs: 50, startTimer: secondTimer.startTimer },
  );

  secondSources[1].respond(RESPONSES["site-b"]);
  secondSources[0].respond(RESPONSES["site-a"]);
  secondSources[2].respond(RESPONSES["site-c"]);
  const secondSearch = await secondPending;
  const secondRendered = renderSearchResult("deploy-check", secondSearch);

  assert.equal(secondTimer.cleared, true);
  assert.deepEqual(secondSearch.skipped, []);
  assert.equal(secondRendered.merged.length, 2);

  const secondShared = secondRendered.merged.find(
    (entry) => entry.origin?.repo === SHARED_REPO,
  );
  const secondNamesake = secondRendered.merged.find(
    (entry) => entry.origin?.repo === NAMESAKE_REPO,
  );
  assert.ok(secondShared);
  assert.ok(secondNamesake);
  assert.deepEqual(secondShared.foundOn, ["site-a", "site-b"]);
  assert.equal(secondShared.listings.length, 2);
  assert.deepEqual(secondNamesake.foundOn, ["site-c"]);
  assert.equal(secondNamesake.listings.length, 1);

  assert.doesNotMatch(secondRendered.update.main, /Skipped sources/);
  assert.doesNotMatch(secondRendered.update.main, /Partial results/);
  assert.equal(
    secondRendered.update.announcement,
    "2 results, 0 skipped sources.",
  );

  const secondHtmlRows = extractRenderedRows(secondRendered.update.main);
  assert.equal(secondHtmlRows.length, 2);
  const secondSharedRow = secondHtmlRows.find((row) =>
    row.includes(SHARED_REPO),
  );
  const secondNamesakeRow = secondHtmlRows.find((row) =>
    row.includes(NAMESAKE_REPO),
  );
  assert.ok(secondSharedRow);
  assert.ok(secondNamesakeRow);
  assert.match(secondSharedRow, /<dt>Sources<\/dt><dd>site-a, site-b<\/dd>/);
  assert.match(secondNamesakeRow, /<dt>Sources<\/dt><dd>site-c<\/dd>/);
  assert.doesNotMatch(secondNamesakeRow, /site-a|site-b/);
});

test("different callback resolution orders yield identical rendered rows and skip reasons", async () => {
  const partialOrders = [
    ["site-a", "site-c"],
    ["site-c", "site-a"],
  ];

  const partialSnapshots = [];
  for (const order of partialOrders) {
    const timer = controlledTimer(50);
    const sources = [
      controlledSource("site-a"),
      controlledSource("site-b"),
      controlledSource("site-c"),
    ];
    const byName = new Map(sources.map((entry) => [entry.source, entry]));
    const pending = searchAllSources(
      sources,
      { text: "deploy-check" },
      { timeLimitMs: 50, startTimer: timer.startTimer },
    );
    for (const name of order) {
      byName.get(name).respond(RESPONSES[name]);
      await flushCallbacks();
    }
    timer.fire();
    const result = await pending;
    const rendered = renderSearchResult("deploy-check", result);
    partialSnapshots.push({
      skipped: result.skipped,
      merged: rendered.merged,
      rowsHtml: extractRenderedRows(rendered.update.main),
      main: rendered.update.main,
      announcement: rendered.update.announcement,
    });
    byName.get("site-b").respond(RESPONSES["site-b"]);
    await flushCallbacks();
  }

  assert.deepEqual(partialSnapshots[1], partialSnapshots[0]);

  const fullOrders = [
    ["site-a", "site-b", "site-c"],
    ["site-c", "site-b", "site-a"],
    ["site-b", "site-c", "site-a"],
  ];

  const fullSnapshots = [];
  for (const order of fullOrders) {
    const timer = controlledTimer(50);
    const sources = [
      controlledSource("site-a"),
      controlledSource("site-b"),
      controlledSource("site-c"),
    ];
    const byName = new Map(sources.map((entry) => [entry.source, entry]));
    const pending = searchAllSources(
      sources,
      { text: "deploy-check" },
      { timeLimitMs: 50, startTimer: timer.startTimer },
    );
    for (const name of order) {
      byName.get(name).respond(RESPONSES[name]);
      await flushCallbacks();
    }
    const result = await pending;
    const rendered = renderSearchResult("deploy-check", result);
    fullSnapshots.push({
      skipped: result.skipped,
      merged: rendered.merged,
      rowsHtml: extractRenderedRows(rendered.update.main),
      main: rendered.update.main,
      announcement: rendered.update.announcement,
    });
  }

  for (let index = 1; index < fullSnapshots.length; index += 1) {
    assert.deepEqual(fullSnapshots[index], fullSnapshots[0]);
  }
});

test("late rejection after deadline does not replace timeout reason or alter timely rows", async () => {
  const timer = controlledTimer(50);
  const sources = [
    controlledSource("site-a"),
    controlledSource("site-b"),
    controlledSource("site-c"),
  ];

  const pending = searchAllSources(
    sources,
    { text: "deploy-check" },
    { timeLimitMs: 50, startTimer: timer.startTimer },
  );

  sources[0].respond(RESPONSES["site-a"]);
  sources[2].respond(RESPONSES["site-c"]);
  await flushCallbacks();

  timer.fire();
  const result = await pending;
  const rendered = renderSearchResult("deploy-check", result);
  const beforeMain = rendered.update.main;

  sources[1].fail(new Error("late failure"));
  await flushCallbacks();

  assert.deepEqual(result.skipped, [
    {
      source: "site-b",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.equal(rendered.update.main, beforeMain);
  assert.match(rendered.update.main, /site-b: Timed out/);
  assert.doesNotMatch(rendered.update.main, /Search failed/);
});
