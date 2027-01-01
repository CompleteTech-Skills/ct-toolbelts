import assert from "node:assert/strict";
import test from "node:test";
import { requestJson } from "../packages/connectors/src/connector-contract.ts";
import { createReplayInterruptionFixture } from "../packages/connectors/src/connector-replay-interruption-contract.ts";
import { createConnectorReplayRequestLedger } from "../packages/connectors/src/connector-replay-request-ledger.ts";

const endpoint = "https://catalog.example.test/search";

function requestUrl({ text = "amber", owner, page = 1 }) {
  const url = new URL(endpoint);
  url.searchParams.set("q", text);
  if (owner !== undefined) url.searchParams.set("owner", owner);
  url.searchParams.set("page", String(page));
  return url.href;
}

function transcriptExchange(url, answer) {
  return {
    request: { method: "GET", url, auth: "none" },
    response: { status: 200, body: { answer } },
  };
}

function fixture(url, pause) {
  return createReplayInterruptionFixture({
    url,
    status: 200,
    body: { answer: "synthetic" },
    ...(pause === undefined ? {} : { pause }),
  });
}

async function fetchAndRead(fetch, url, signal) {
  const result = await requestJson(fetch, url, {
    now: () => 1_800_000_000_000,
    signal,
  });
  return result;
}

function recordedStarts(fixtures) {
  return fixtures.flatMap((entry) => entry.requestsStarted);
}

function recordedSettlements(fixtures) {
  return fixtures.flatMap((entry) => entry.requestsSettled);
}

async function replayStarts(urls, exchanges) {
  const ledger = createConnectorReplayRequestLedger({ exchanges });
  for (const url of urls) {
    const response = await ledger.fetch(url, {
      method: "GET",
      headers: {},
      redirect: "error",
    });
    await response.text();
  }
  return ledger;
}

for (const pause of ["before-response", "during-body"]) {
  test(`accounts for an interrupted ${pause} request and same-page retry`, async () => {
    const firstUrl = requestUrl({ text: "amber", page: 1 });
    const interrupted = fixture(firstUrl, pause);
    const controller = new AbortController();
    let markBodyReadStarted;
    const bodyReadStarted = new Promise((resolve) => {
      markBodyReadStarted = resolve;
    });
    const fetch =
      pause === "during-body"
        ? async (...args) => {
            const response = await interrupted.fetch(...args);
            return {
              status: response.status,
              headers: response.headers,
              text: () => {
                markBodyReadStarted();
                return response.text();
              },
            };
          }
        : interrupted.fetch;
    const cancelled = fetchAndRead(fetch, firstUrl, controller.signal);

    assert.deepEqual(interrupted.requestsStarted, [firstUrl]);
    assert.deepEqual(interrupted.requestsSettled, []);
    if (pause === "during-body") await bodyReadStarted;
    controller.abort(new Error("synthetic cancellation"));
    assert.deepEqual(await cancelled, {
      ok: false,
      kind: "offline",
      message: "The source could not be reached.",
    });
    assert.deepEqual(interrupted.requestsSettled, [
      { url: firstUrl, outcome: "aborted" },
    ]);
    interrupted.release();
    assert.deepEqual(interrupted.requestsSettled, [
      { url: firstUrl, outcome: "aborted" },
    ]);

    const retry = fixture(firstUrl);
    const ownerControlUrl = requestUrl({
      text: "amber",
      owner: "control",
      page: 1,
    });
    const ownerControl = fixture(ownerControlUrl);
    const nextPageUrl = requestUrl({ text: "amber", page: 2 });
    const nextPage = fixture(nextPageUrl);
    assert.equal((await fetchAndRead(retry.fetch, firstUrl)).ok, true);
    assert.equal(
      (await fetchAndRead(ownerControl.fetch, ownerControlUrl)).ok,
      true,
    );
    assert.equal((await fetchAndRead(nextPage.fetch, nextPageUrl)).ok, true);

    const allFixtures = [interrupted, retry, ownerControl, nextPage];
    const starts = recordedStarts(allFixtures);
    assert.deepEqual(starts, [
      firstUrl,
      firstUrl,
      ownerControlUrl,
      nextPageUrl,
    ]);
    assert.deepEqual(recordedSettlements(allFixtures), [
      { url: firstUrl, outcome: "aborted" },
      { url: firstUrl, outcome: "completed" },
      { url: ownerControlUrl, outcome: "completed" },
      { url: nextPageUrl, outcome: "completed" },
    ]);

    const expected = [
      transcriptExchange(firstUrl, "interrupted attempt"),
      transcriptExchange(firstUrl, "retry"),
      transcriptExchange(ownerControlUrl, "owner control"),
      transcriptExchange(nextPageUrl, "page two"),
    ];
    const completeReplay = await replayStarts(starts, expected);
    assert.deepEqual(completeReplay.compare(), { equal: true });

    const omittedRetry = await replayStarts([starts[0]], expected.slice(0, 2));
    assert.deepEqual(omittedRetry.compare(), {
      equal: false,
      difference: { position: 2, kind: "unused-response", dimensions: [] },
    });

    const extraRequest = createConnectorReplayRequestLedger({
      exchanges: expected.slice(0, 1),
    });
    await extraRequest.fetch(starts[0], {
      method: "GET",
      headers: {},
      redirect: "error",
    });
    await assert.rejects(
      extraRequest.fetch(starts[1], {
        method: "GET",
        headers: {},
        redirect: "error",
      }),
    );
    assert.deepEqual(extraRequest.compare(), {
      equal: false,
      difference: { position: 2, kind: "extra-call", dimensions: [] },
    });

    const changedPage = createConnectorReplayRequestLedger({
      exchanges: expected.slice(0, 2),
    });
    await changedPage.fetch(firstUrl, {
      method: "GET",
      headers: {},
      redirect: "error",
    });
    await assert.rejects(
      changedPage.fetch(requestUrl({ text: "amber", page: 3 }), {
        method: "GET",
        headers: {},
        redirect: "error",
      }),
    );
    assert.deepEqual(changedPage.compare(), {
      equal: false,
      difference: {
        position: 2,
        kind: "request-mismatch",
        dimensions: ["page"],
      },
    });
  });
}

test("a fixture with no request start is unused, not interrupted", async () => {
  const url = requestUrl({ text: "unused", page: 1 });
  const unused = fixture(url, "before-response");
  const startedAndAborted = fixture(url, "before-response");
  const controller = new AbortController();
  const request = fetchAndRead(startedAndAborted.fetch, url, controller.signal);
  controller.abort(new Error("synthetic cancellation"));
  await request;

  assert.deepEqual(unused.requestsStarted, []);
  assert.deepEqual(unused.requestsSettled, []);
  assert.deepEqual(startedAndAborted.requestsStarted, [url]);
  assert.deepEqual(startedAndAborted.requestsSettled, [
    { url, outcome: "aborted" },
  ]);
});
