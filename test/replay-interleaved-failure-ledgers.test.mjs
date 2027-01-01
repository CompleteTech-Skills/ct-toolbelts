import assert from "node:assert/strict";
import test from "node:test";
import {
  UnexpectedRequestError,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { createConnectorReplayRequestLedger } from "../packages/connectors/src/connector-replay-request-ledger.ts";

const endpoint = "https://synthetic.catalog.test/search";
const query = "same words";
const options = { now: () => Date.UTC(2026, 11, 31, 12, 0, 0) };

function request(owner, page) {
  const url = new URL(endpoint);
  url.searchParams.set("q", query);
  url.searchParams.set("owner", owner);
  url.searchParams.set("limit", "2");
  url.searchParams.set("page", String(page));
  return { method: "GET", url: url.href, auth: "none" };
}

function exchange(owner, page, status, body) {
  return {
    request: request(owner, page),
    response: { status, headers: { "content-type": "application/json" }, body },
  };
}

function fixture(exchanges) {
  return { exchanges: structuredClone(exchanges) };
}

function fetchPage(ledger, owner, page) {
  return requestJson(ledger.fetch, request(owner, page).url, options);
}

function makeBarrier(participants) {
  let arrived = 0;
  let release;
  let turn = new Promise((resolve) => {
    release = resolve;
  });
  return async () => {
    const currentTurn = turn;
    arrived += 1;
    if (arrived === participants) {
      arrived = 0;
      const open = release;
      const next = new Promise((resolve) => {
        release = resolve;
      });
      turn = next;
      open();
    }
    await currentTurn;
  };
}

test("interleaved same-query searches keep failure ledgers, retries, and unused pages isolated", async () => {
  const cedarFixture = [
    exchange("cedar-team", 1, 200, {
      items: [{ id: "cedar-first" }],
      more: true,
    }),
    exchange("cedar-team", 2, 503, { error: "synthetic offline page" }),
  ];
  const birchFixture = [
    exchange("birch-team", 1, 200, {
      items: [{ id: "birch-first" }],
      more: true,
    }),
    exchange("birch-team", 2, 200, { items: [], more: true }),
  ];

  const mismatchCedar = createConnectorReplayRequestLedger(
    fixture([
      ...cedarFixture,
      exchange("cedar-team", 2, 200, { items: [], more: false }),
    ]),
  );
  const mismatchBirch = createConnectorReplayRequestLedger(
    fixture([
      ...birchFixture,
      exchange("birch-team", 3, 200, { items: [], more: false }),
    ]),
  );
  assert.equal((await fetchPage(mismatchCedar, "cedar-team", 1)).ok, true);
  assert.equal((await fetchPage(mismatchBirch, "birch-team", 1)).ok, true);
  const cedarBeforeMismatch = mismatchCedar.compare();
  const birchBeforeMismatch = mismatchBirch.compare();

  await assert.rejects(
    fetchPage(mismatchCedar, "other-team", 3),
    UnexpectedRequestError,
  );
  assert.deepEqual(mismatchCedar.compare(), {
    equal: false,
    difference: {
      position: 2,
      kind: "request-mismatch",
      dimensions: ["owner", "page"],
    },
  });
  assert.deepEqual(mismatchBirch.compare(), birchBeforeMismatch);

  await assert.rejects(
    fetchPage(mismatchBirch, "birch-team", 4),
    UnexpectedRequestError,
  );
  assert.deepEqual(mismatchBirch.compare(), {
    equal: false,
    difference: { position: 2, kind: "request-mismatch", dimensions: ["page"] },
  });
  assert.deepEqual(mismatchCedar.compare(), {
    equal: false,
    difference: {
      position: 2,
      kind: "request-mismatch",
      dimensions: ["owner", "page"],
    },
  });
  assert.deepEqual(cedarBeforeMismatch, {
    equal: false,
    difference: { position: 2, kind: "unused-response", dimensions: [] },
  });

  // Rebuild each ledger from its original script so the corrected replay starts fresh.
  const cedar = createConnectorReplayRequestLedger(
    fixture([
      ...cedarFixture,
      exchange("cedar-team", 2, 200, {
        items: [{ id: "cedar-retry" }],
        more: true,
      }),
      exchange("cedar-team", 3, 200, {
        items: [{ id: "cedar-abandoned" }],
        more: false,
      }),
    ]),
  );
  const birch = createConnectorReplayRequestLedger(
    fixture([
      ...birchFixture,
      exchange("birch-team", 3, 429, { error: "synthetic limit" }),
      exchange("birch-team", 3, 200, {
        items: [{ id: "birch-retry" }],
        more: true,
      }),
      exchange("birch-team", 4, 200, {
        items: [{ id: "birch-abandoned" }],
        more: false,
      }),
    ]),
  );
  const barrier = makeBarrier(2);
  const cedarResults = [];
  const birchResults = [];

  const runCedar = async () => {
    cedarResults.push(await fetchPage(cedar, "cedar-team", 1));
    await barrier();
    cedarResults.push(await fetchPage(cedar, "cedar-team", 2));
    await barrier();
    await barrier();
    cedarResults.push(await fetchPage(cedar, "cedar-team", 2));
    await barrier();
  };
  const runBirch = async () => {
    birchResults.push(await fetchPage(birch, "birch-team", 1));
    await barrier();
    birchResults.push(await fetchPage(birch, "birch-team", 2));
    await barrier();
    birchResults.push(await fetchPage(birch, "birch-team", 3));
    await barrier();
    birchResults.push(await fetchPage(birch, "birch-team", 3));
    await barrier();
  };

  await Promise.all([runCedar(), runBirch()]);

  assert.deepEqual(cedarResults, [
    { ok: true, body: { items: [{ id: "cedar-first" }], more: true } },
    { ok: false, kind: "offline", message: "The source could not be reached." },
    { ok: true, body: { items: [{ id: "cedar-retry" }], more: true } },
  ]);
  assert.deepEqual(birchResults, [
    { ok: true, body: { items: [{ id: "birch-first" }], more: true } },
    { ok: true, body: { items: [], more: true } },
    {
      ok: false,
      kind: "limit-reached",
      message: "The source rate limit was reached.",
    },
    { ok: true, body: { items: [{ id: "birch-retry" }], more: true } },
  ]);
  assert.deepEqual(cedar.compare(), {
    equal: false,
    difference: { position: 4, kind: "unused-response", dimensions: [] },
  });
  const cedarDiagnostics = cedar.compare();
  assert.deepEqual(birch.compare(), {
    equal: false,
    difference: { position: 5, kind: "unused-response", dimensions: [] },
  });
  assert.deepEqual(cedar.compare(), cedarDiagnostics);
  assert.deepEqual(mismatchCedar.compare(), {
    equal: false,
    difference: {
      position: 2,
      kind: "request-mismatch",
      dimensions: ["owner", "page"],
    },
  });
  assert.deepEqual(mismatchBirch.compare(), {
    equal: false,
    difference: { position: 2, kind: "request-mismatch", dimensions: ["page"] },
  });
});
