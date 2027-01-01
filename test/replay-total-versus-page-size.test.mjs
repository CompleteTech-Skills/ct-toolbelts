import assert from "node:assert/strict";
import test from "node:test";
import { compareReplayPageSizeEquivalence } from "../packages/core/src/replay-page-size-equivalence.ts";
import { compareReplayTotalCertainty } from "../packages/core/src/replay-total-certainty.ts";
import { checkListing } from "../packages/connectors/src/connector-contract.ts";

const SYNTHETIC_SOURCE = "synthetic.example";
const SYNTHETIC_ENDPOINT = "https://catalog.example.test/search";

const requestUrl = (query, limit, page) => {
  const url = new URL(SYNTHETIC_ENDPOINT);
  url.searchParams.set("q", query);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("page", String(page));
  return url.href;
};

const makeListing = (name, path, id = path.replaceAll("/", "-")) => {
  const listing = checkListing({
    source: SYNTHETIC_SOURCE,
    name,
    listingUrl: `https://items.example.test/${id}`,
    repo: "github.com/example-org/synthetic-skills",
    path,
    scores: [{ label: "match", value: 1 }],
  });
  assert.ok(listing, `expected valid synthetic listing for ${path}`);
  return listing;
};

const exchange = (query, limit, page, body, status = 200) => ({
  request: { method: "GET", url: requestUrl(query, limit, page), auth: "none" },
  response: { status, body },
});

const recording = (fixtureSet, exchanges) => ({ fixtureSet, exchanges });

const pageBody = (items, more, total) => ({
  items,
  more,
  ...(total === undefined ? {} : { total }),
});

function createSyntheticRecorder(query) {
  const requests = [];
  const entries = [];
  const replayNumbers = [];

  const factory = (fetch, replayNumber) => {
    replayNumbers.push(replayNumber);
    const run = `replay-${replayNumber}`;
    return {
      source: SYNTHETIC_SOURCE,
      async search({ text, limit, page }) {
        const url = requestUrl(text, limit, page);
        const init = {
          method: "GET",
          headers: {},
          redirect: "error",
        };
        requests.push({ replayNumber, run, url, init });
        const response = await fetch(url, init);
        if (response.status !== 200) {
          const failure = {
            ok: false,
            kind: "bad-response",
            message: "synthetic bad page",
          };
          entries.push({ query, run, page, result: failure });
          return failure;
        }
        const body = JSON.parse(await response.text());
        const result = {
          ok: true,
          results: body.items,
          more: body.more,
          dropped: 0,
          ...(body.total === undefined ? {} : { total: body.total }),
        };
        entries.push({ query, run, page, result });
        return result;
      },
    };
  };

  return { factory, requests, entries, replayNumbers };
}

const sampleListings = () => [
  makeListing("Helper", "skills/helper-a", "helper-a"),
  makeListing("Alpha", "skills/alpha", "alpha"),
  makeListing("Helper", "skills/helper-b", "helper-b"),
  makeListing("Beta", "skills/beta", "beta"),
  makeListing("Gamma", "skills/gamma", "gamma"),
];

test("equivalent ordered listings with different page sizes stay equal when only total availability varies", async () => {
  const query = "helper";
  const items = sampleListings();
  const first = recording("total-vs-page-size-v1", [
    exchange(query, 2, 1, pageBody(items.slice(0, 2), true)),
    exchange(query, 2, 2, pageBody(items.slice(2, 4), true)),
    exchange(
      query,
      2,
      3,
      pageBody(items.slice(4), false, { count: 5, exact: true }),
    ),
  ]);
  const second = recording("total-vs-page-size-v1", [
    exchange(
      query,
      3,
      1,
      pageBody(items.slice(0, 3), true, { count: 5, exact: false }),
    ),
    exchange(query, 3, 2, pageBody(items.slice(3), false)),
  ]);

  const recorder = createSyntheticRecorder(query);
  const equivalence = await compareReplayPageSizeEquivalence({
    factory: recorder.factory,
    firstRecording: first,
    secondRecording: second,
    input: { text: query },
    firstLimit: 2,
    secondLimit: 3,
  });

  assert.deepEqual(equivalence, { status: "completed", equal: true });
  assert.deepEqual(recorder.replayNumbers, [1, 2]);
  assert.deepEqual(
    recorder.requests.map((item) => ({
      run: item.run,
      url: item.url,
      method: item.init.method,
      redirect: item.init.redirect,
      headers: item.init.headers,
    })),
    [
      {
        run: "replay-1",
        url: requestUrl(query, 2, 1),
        method: "GET",
        redirect: "error",
        headers: {},
      },
      {
        run: "replay-1",
        url: requestUrl(query, 2, 2),
        method: "GET",
        redirect: "error",
        headers: {},
      },
      {
        run: "replay-1",
        url: requestUrl(query, 2, 3),
        method: "GET",
        redirect: "error",
        headers: {},
      },
      {
        run: "replay-2",
        url: requestUrl(query, 3, 1),
        method: "GET",
        redirect: "error",
        headers: {},
      },
      {
        run: "replay-2",
        url: requestUrl(query, 3, 2),
        method: "GET",
        redirect: "error",
        headers: {},
      },
    ],
  );

  // Source attribution and final short page sizes are preserved on every entry.
  const run1Entries = recorder.entries.filter((e) => e.run === "replay-1");
  const run2Entries = recorder.entries.filter((e) => e.run === "replay-2");
  assert.deepEqual(
    run1Entries.map((e) => e.result.results.length),
    [2, 2, 1],
  );
  assert.deepEqual(
    run2Entries.map((e) => e.result.results.length),
    [3, 2],
  );
  for (const entry of recorder.entries) {
    assert.equal(entry.result.ok, true);
    for (const item of entry.result.results) {
      assert.equal(item.source, SYNTHETIC_SOURCE);
    }
  }

  // Evaluated separately, only the run with an exact total can match finalExact.
  const [onlyFirst] = compareReplayTotalCertainty(run1Entries);
  assert.deepEqual(onlyFirst.finalExact, { count: 5, exact: true });
  assert.equal(onlyFirst.runs[0].complete, true);
  assert.equal(onlyFirst.runs[0].comparable, true);
  assert.equal(onlyFirst.runs[0].observed, 5);
  assert.equal(onlyFirst.runs[0].matchesFinalExact, true);
  assert.deepEqual(onlyFirst.runs[0].blockers, []);

  const [onlySecond] = compareReplayTotalCertainty(run2Entries);
  assert.equal(onlySecond.finalExact, null);
  assert.equal(onlySecond.runs[0].complete, true);
  assert.equal(onlySecond.runs[0].comparable, false);
  assert.equal(onlySecond.runs[0].observed, 5);
  assert.equal(onlySecond.runs[0].matchesFinalExact, null);
  assert.deepEqual(onlySecond.runs[0].blockers, ["no-final-exact-total"]);

  // Evaluated together under the same query, both complete runs match count 5.
  const [combined] = compareReplayTotalCertainty(recorder.entries);
  assert.deepEqual(combined.finalExact, { count: 5, exact: true });
  assert.deepEqual(
    combined.runs.map((run) => ({
      run: run.run,
      complete: run.complete,
      comparable: run.comparable,
      observed: run.observed,
      matchesFinalExact: run.matchesFinalExact,
      blockers: run.blockers,
    })),
    [
      {
        run: "replay-1",
        complete: true,
        comparable: true,
        observed: 5,
        matchesFinalExact: true,
        blockers: [],
      },
      {
        run: "replay-2",
        complete: true,
        comparable: true,
        observed: 5,
        matchesFinalExact: true,
        blockers: [],
      },
    ],
  );
});

test("equal listings without any exact total stay equal while total certainty remains unproven", async () => {
  const query = "helper-no-exact";
  const items = sampleListings();
  const first = recording("total-vs-page-size-no-exact", [
    exchange(query, 2, 1, pageBody(items.slice(0, 2), true)),
    exchange(query, 2, 2, pageBody(items.slice(2, 4), true)),
    exchange(query, 2, 3, pageBody(items.slice(4), false)),
  ]);
  const second = recording("total-vs-page-size-no-exact", [
    exchange(
      query,
      3,
      1,
      pageBody(items.slice(0, 3), true, { count: 5, exact: false }),
    ),
    exchange(
      query,
      3,
      2,
      pageBody(items.slice(3), false, { count: 5, exact: false }),
    ),
  ]);

  const recorder = createSyntheticRecorder(query);
  const equivalence = await compareReplayPageSizeEquivalence({
    factory: recorder.factory,
    firstRecording: first,
    secondRecording: second,
    input: { text: query },
    firstLimit: 2,
    secondLimit: 3,
  });

  assert.deepEqual(equivalence, { status: "completed", equal: true });

  const [certainty] = compareReplayTotalCertainty(recorder.entries);
  assert.equal(certainty.finalExact, null);
  assert.deepEqual(certainty.changes, []);
  for (const run of certainty.runs) {
    assert.equal(run.complete, true);
    assert.equal(run.comparable, false);
    assert.equal(run.observed, 5);
    assert.equal(run.matchesFinalExact, null);
    assert.deepEqual(run.blockers, ["no-final-exact-total"]);
  }
});

test("a genuine missing result with the same reported total fails both equivalence and total matching", async () => {
  const query = "helper-missing";
  const fullItems = sampleListings();
  // Drop the second listing named "Helper" (distinct path: skills/helper-b).
  const missingItems = [fullItems[0], fullItems[1], fullItems[3], fullItems[4]];
  const sameTotal = { count: 5, exact: true };

  const first = recording("total-vs-page-size-missing", [
    exchange(query, 2, 1, pageBody(fullItems.slice(0, 2), true, sameTotal)),
    exchange(query, 2, 2, pageBody(fullItems.slice(2, 4), true, sameTotal)),
    exchange(query, 2, 3, pageBody(fullItems.slice(4), false, sameTotal)),
  ]);
  const second = recording("total-vs-page-size-missing", [
    exchange(query, 3, 1, pageBody(missingItems.slice(0, 3), true, sameTotal)),
    exchange(query, 3, 2, pageBody(missingItems.slice(3), false, sameTotal)),
  ]);

  const recorder = createSyntheticRecorder(query);
  const equivalence = await compareReplayPageSizeEquivalence({
    factory: recorder.factory,
    firstRecording: first,
    secondRecording: second,
    input: { text: query },
    firstLimit: 2,
    secondLimit: 3,
  });

  assert.deepEqual(equivalence, {
    status: "completed",
    equal: false,
    difference: {
      index: 3,
      field: "listingUrl",
      first: { page: 2, row: 1 },
      second: { page: 1, row: 3 },
    },
  });

  const [certainty] = compareReplayTotalCertainty(recorder.entries);
  assert.deepEqual(certainty.finalExact, sameTotal);
  assert.deepEqual(
    certainty.runs.map((run) => ({
      run: run.run,
      complete: run.complete,
      comparable: run.comparable,
      observed: run.observed,
      matchesFinalExact: run.matchesFinalExact,
      blockers: run.blockers,
    })),
    [
      {
        run: "replay-1",
        complete: true,
        comparable: true,
        observed: 5,
        matchesFinalExact: true,
        blockers: [],
      },
      {
        run: "replay-2",
        complete: true,
        comparable: true,
        observed: 4,
        matchesFinalExact: false,
        blockers: [],
      },
    ],
  );
});

test("empty query results match across page sizes without requesting extra pages and keep total availability separate", async () => {
  const query = "no-such-skill";
  const first = recording("total-vs-page-size-empty", [
    exchange(query, 2, 1, pageBody([], false, { count: 0, exact: true })),
  ]);
  const second = recording("total-vs-page-size-empty", [
    exchange(query, 3, 1, pageBody([], false)),
  ]);

  const recorder = createSyntheticRecorder(query);
  const equivalence = await compareReplayPageSizeEquivalence({
    factory: recorder.factory,
    firstRecording: first,
    secondRecording: second,
    input: { text: query },
    firstLimit: 2,
    secondLimit: 3,
  });

  assert.deepEqual(equivalence, { status: "completed", equal: true });
  assert.deepEqual(
    recorder.requests.map((r) => r.url),
    [requestUrl(query, 2, 1), requestUrl(query, 3, 1)],
  );

  const [exactOnly] = compareReplayTotalCertainty(
    recorder.entries.filter((e) => e.run === "replay-1"),
  );
  assert.deepEqual(exactOnly.finalExact, { count: 0, exact: true });
  assert.equal(exactOnly.runs[0].observed, 0);
  assert.equal(exactOnly.runs[0].comparable, true);
  assert.equal(exactOnly.runs[0].matchesFinalExact, true);
  assert.deepEqual(exactOnly.runs[0].blockers, []);

  const [missingTotalOnly] = compareReplayTotalCertainty(
    recorder.entries.filter((e) => e.run === "replay-2"),
  );
  assert.equal(missingTotalOnly.finalExact, null);
  assert.equal(missingTotalOnly.runs[0].observed, 0);
  assert.equal(missingTotalOnly.runs[0].comparable, false);
  assert.equal(missingTotalOnly.runs[0].matchesFinalExact, null);
  assert.deepEqual(missingTotalOnly.runs[0].blockers, ["no-final-exact-total"]);
});

test("rejects unpaired fixture sets before invoking the factory and interrupts incomplete continuation", async () => {
  const query = "boundary-check";
  const recorder = createSyntheticRecorder(query);

  await assert.rejects(
    compareReplayPageSizeEquivalence({
      factory: recorder.factory,
      firstRecording: recording("set-a", []),
      secondRecording: recording("set-b", []),
      input: { text: query },
      firstLimit: 2,
      secondLimit: 3,
    }),
    /same fixture set/,
  );
  assert.equal(recorder.requests.length, 0);
  assert.equal(recorder.replayNumbers.length, 0);

  const interrupted = await compareReplayPageSizeEquivalence({
    factory: recorder.factory,
    firstRecording: recording("set-c", [
      exchange(query, 2, 1, pageBody([sampleListings()[0]], true)),
    ]),
    secondRecording: recording("set-c", [
      exchange(query, 3, 1, pageBody([sampleListings()[0]], false)),
    ]),
    input: { text: query },
    firstLimit: 2,
    secondLimit: 3,
  });

  assert.deepEqual(interrupted, {
    status: "interrupted",
    side: "first",
    message: "No saved exchange matches this request.",
  });
  assert.deepEqual(
    recorder.requests.map((r) => r.url),
    [requestUrl(query, 2, 1), requestUrl(query, 2, 2)],
  );
});
