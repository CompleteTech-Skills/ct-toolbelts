import assert from "node:assert/strict";
import test from "node:test";
import { createSkillsmpConnector } from "../packages/connectors/src/skillsmp.ts";
import { createConnectorReplayRequestLedger } from "../packages/connectors/src/connector-replay-request-ledger.ts";

const endpoint = "https://skillsmp.com/api/v1/skills/search";
const now = () => 1_800_000_000_000;

function requestUrl(text, page) {
  const url = new URL(endpoint);
  url.searchParams.set("q", text);
  url.searchParams.set("limit", "10");
  if (page > 1) url.searchParams.set("page", String(page));
  return url.href;
}

function listing(name, path) {
  return {
    name,
    description: `${name} description`,
    author: `${name} studio`,
    skillUrl: `https://skillsmp.com/creators/${path}`,
    githubUrl: `https://github.com/example-org/${path}`,
    stars: 17,
  };
}

function body(skills, hasNext, total, totalIsExact) {
  return {
    success: true,
    data: {
      skills,
      pagination: { hasNext, total, totalIsExact },
    },
  };
}

function exchange(text, page, status, responseBody) {
  return {
    request: { method: "GET", url: requestUrl(text, page), auth: "none" },
    response: { status, body: responseBody },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function controlledRun(exchanges) {
  const ledger = createConnectorReplayRequestLedger({ exchanges });
  const gates = exchanges.map(() => deferred());
  const allStarted = deferred();
  const requested = [];
  const connector = createSkillsmpConnector({
    now,
    fetch: async (url, init) => {
      const position = requested.length;
      requested.push(new URL(url).searchParams.get("q"));
      const response = await ledger.fetch(url, init);
      if (requested.length === exchanges.length) allStarted.resolve();
      return {
        status: response.status,
        headers: response.headers,
        text: () => gates[position].promise,
      };
    },
  });
  return {
    connector,
    gates,
    allStarted: allStarted.promise,
    requested,
    ledger,
  };
}

const amberOne = listing("Amber One", "amber-repo/amber-one");
const amberTwo = listing("Amber Two", "amber-repo/amber-two");
const violetOne = listing("Violet One", "violet-repo/violet-one");
const violetTwo = listing("Violet Two", "violet-repo/violet-two");
const rejected = {
  name: "Dropped",
  skillUrl: "http://invalid.example.test/drop",
};

const sharedExchanges = [
  exchange("amber", 1, 200, body([amberOne, rejected], true, 5, true)),
  exchange("violet", 1, 200, body([violetOne], true, 3, false)),
  exchange("amber", 2, 200, body([amberTwo], false, 5, true)),
  exchange("violet", 2, 503, { error: "synthetic continuation failure" }),
];

function expectedListing(name, path) {
  return {
    source: "skillsmp",
    name,
    listingUrl: `https://skillsmp.com/creators/${path}`,
    scores: [{ label: "GitHub stars", value: 17 }],
    description: `${name} description`,
    provider: `${name} studio`,
    repo: `github.com/example-org/${path.split("/")[0]}`,
  };
}

test("one connector preserves complete answers across interleaved query pages", async () => {
  const interleaved = controlledRun(sharedExchanges);

  const amberPageOne = interleaved.connector.search({ text: "amber", page: 1 });
  const violetPageOne = interleaved.connector.search({
    text: "violet",
    page: 1,
  });
  const amberPageTwo = interleaved.connector.search({ text: "amber", page: 2 });
  const violetPageTwo = interleaved.connector.search({
    text: "violet",
    page: 2,
  });
  await interleaved.allStarted;
  assert.deepEqual(interleaved.requested, [
    "amber",
    "violet",
    "amber",
    "violet",
  ]);

  // Resolve every body in reverse request order, including the failed continuation.
  interleaved.gates[3].resolve(
    JSON.stringify({ error: "synthetic continuation failure" }),
  );
  interleaved.gates[2].resolve(
    JSON.stringify(sharedExchanges[2].response.body),
  );
  interleaved.gates[1].resolve(
    JSON.stringify(sharedExchanges[1].response.body),
  );
  interleaved.gates[0].resolve(
    JSON.stringify(sharedExchanges[0].response.body),
  );

  const [amberFirst, violetFirst, amberLater, violetLater] = await Promise.all([
    amberPageOne,
    violetPageOne,
    amberPageTwo,
    violetPageTwo,
  ]);

  assert.deepEqual(amberFirst, {
    ok: true,
    results: [expectedListing("Amber One", "amber-repo/amber-one")],
    more: true,
    total: { count: 5, exact: true },
    dropped: 1,
  });
  assert.deepEqual(amberLater, {
    ok: true,
    results: [expectedListing("Amber Two", "amber-repo/amber-two")],
    more: false,
    total: { count: 5, exact: true },
    dropped: 0,
  });
  assert.deepEqual(violetFirst, {
    ok: true,
    results: [expectedListing("Violet One", "violet-repo/violet-one")],
    more: true,
    total: { count: 3, exact: false },
    dropped: 0,
  });
  assert.deepEqual(violetLater, {
    ok: false,
    kind: "offline",
    message: "The source could not be reached.",
  });
  assert.deepEqual(interleaved.ledger.compare(), { equal: true });

  const isolatedAmber = createConnectorReplayRequestLedger({
    exchanges: [sharedExchanges[0], sharedExchanges[2]],
  });
  const amberConnector = createSkillsmpConnector({
    fetch: isolatedAmber.fetch,
    now,
  });
  const isolatedAmberAnswer = [
    await amberConnector.search({ text: "amber", page: 1 }),
    await amberConnector.search({ text: "amber", page: 2 }),
  ];

  const isolatedViolet = createConnectorReplayRequestLedger({
    exchanges: [sharedExchanges[1], sharedExchanges[3]],
  });
  const violetConnector = createSkillsmpConnector({
    fetch: isolatedViolet.fetch,
    now,
  });
  const isolatedVioletAnswer = [
    await violetConnector.search({ text: "violet", page: 1 }),
    await violetConnector.search({ text: "violet", page: 2 }),
  ];

  assert.deepEqual([amberFirst, amberLater], isolatedAmberAnswer);
  assert.deepEqual([violetFirst, violetLater], isolatedVioletAnswer);
  assert.deepEqual(isolatedAmber.compare(), { equal: true });
  assert.deepEqual(isolatedViolet.compare(), { equal: true });
});
