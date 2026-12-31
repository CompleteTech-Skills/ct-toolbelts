import test from "node:test";
import assert from "node:assert/strict";
import { createSkillsmpConnector } from "../packages/connectors/src/skillsmp.ts";

const fixedNow = () => Date.UTC(2026, 11, 29, 12, 0, 0);

const EXPECTED_BAD_RESPONSE = {
  ok: false,
  kind: "bad-response",
  message: "The source returned an invalid response.",
};

const fakeResponse = (status, body, headers = {}) => ({
  status,
  headers: {
    get: (name) => headers[name.toLowerCase()] ?? null,
  },
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});

const validPageBody = () => ({
  success: true,
  data: {
    skills: [
      {
        name: "example-skill-1",
        author: "example-org",
        description: "Synthetic valid skill listing.",
        skillUrl:
          "https://skillsmp.com/creators/example-org/example-skills/skills-example-skill-1",
        githubUrl:
          "https://github.com/example-org/example-skills/tree/main/skills/example-skill-1",
        stars: 12,
      },
    ],
    pagination: { hasNext: false, total: 1, totalIsExact: true },
  },
});

const deferred = () => {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

test("malformed anonymous replies stay independent across interleaved valid and quota responses", async () => {
  const queue = [
    fakeResponse(200, { success: false, data: { skills: [] } }),
    fakeResponse(200, validPageBody()),
    fakeResponse(200, { success: true, data: { skills: "not-an-array" } }),
    fakeResponse(
      403,
      { error: { code: "DAILY_QUOTA_EXCEEDED", message: "Quota used" } },
      { "retry-after": "120" },
    ),
    fakeResponse(200, { success: true }),
  ];
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const next = queue.shift();
    assert.ok(next, "expected a queued synthetic response");
    return next;
  };

  const firstConnector = createSkillsmpConnector({ fetch, now: fixedNow });
  const secondConnector = createSkillsmpConnector({ fetch, now: fixedNow });

  const firstBad = await firstConnector.search({ text: "pdf", page: 1 });
  assert.deepEqual(firstBad, EXPECTED_BAD_RESPONSE);
  const firstSnapshot = structuredClone(firstBad);

  // Consumer annotates and mutates the first returned failure object.
  firstBad.ok = true;
  firstBad.kind = "limit-reached";
  firstBad.message = "Mutated by consumer";
  firstBad.retryAt = 999;
  firstBad.annotation = { note: "first-failure" };

  const validPage = await secondConnector.search({ text: "pdf", page: 2 });
  assert.equal(validPage.ok, true);
  assert.equal(validPage.results.length, 1);
  assert.equal(validPage.results[0].name, "example-skill-1");
  assert.equal(validPage.dropped, 0);

  const secondBad = await secondConnector.search({ text: "pdf", page: 3 });
  assert.notEqual(secondBad, firstBad);
  assert.deepEqual(secondBad, EXPECTED_BAD_RESPONSE);
  assert.equal(Object.hasOwn(secondBad, "annotation"), false);
  assert.equal(Object.hasOwn(secondBad, "retryAt"), false);
  const secondSnapshot = structuredClone(secondBad);

  const quotaReached = await firstConnector.search({ text: "pdf", page: 4 });
  assert.deepEqual(quotaReached, {
    ok: false,
    kind: "limit-reached",
    message: "The source rate limit was reached.",
    retryAt: fixedNow() + 120_000,
  });

  const thirdBad = await firstConnector.search({ text: "pdf", page: 5 });
  assert.notEqual(thirdBad, firstBad);
  assert.notEqual(thirdBad, secondBad);
  assert.deepEqual(thirdBad, EXPECTED_BAD_RESPONSE);
  assert.equal(Object.hasOwn(thirdBad, "annotation"), false);
  assert.equal(Object.hasOwn(thirdBad, "retryAt"), false);

  // Earlier unmutated snapshots and original expected fields remain accurate.
  assert.deepEqual(firstSnapshot, EXPECTED_BAD_RESPONSE);
  assert.deepEqual(secondSnapshot, EXPECTED_BAD_RESPONSE);
  assert.deepEqual(secondBad, EXPECTED_BAD_RESPONSE);

  assert.equal(calls.length, 5);
  for (const call of calls) {
    assert.equal(Object.hasOwn(call.init.headers, "Authorization"), false);
  }
});

test("concurrently completed invalid anonymous pages return distinct objects with one fetch per request", async () => {
  const gates = [deferred(), deferred(), deferred()];
  const bodies = [
    { success: true, data: {} },
    { success: "true", data: { skills: [] } },
    {},
  ];
  const calls = [];
  const fetch = async (url, init) => {
    const index = calls.length;
    calls.push({ url, init });
    assert.ok(index < gates.length, "unexpected extra fetch call");
    await gates[index].promise;
    return fakeResponse(200, bodies[index]);
  };

  const connectorA = createSkillsmpConnector({ fetch, now: fixedNow });
  const connectorB = createSkillsmpConnector({ fetch, now: fixedNow });

  const pending = [
    connectorA.search({ text: "pdf", page: 1 }),
    connectorB.search({ text: "pdf", page: 2 }),
    connectorA.search({ text: "pdf", page: 3 }),
  ];

  // Complete requests out of order.
  gates[2].resolve();
  gates[0].resolve();
  gates[1].resolve();

  const [first, second, third] = await Promise.all(pending);
  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.equal(Object.hasOwn(call.init.headers, "Authorization"), false);
  }

  assert.notEqual(first, second);
  assert.notEqual(first, third);
  assert.notEqual(second, third);

  const firstSnapshot = structuredClone(first);
  first.message = "Changed after concurrent completion";
  first.kind = "offline";
  first.extra = "tagged";

  assert.deepEqual(firstSnapshot, EXPECTED_BAD_RESPONSE);
  assert.deepEqual(second, EXPECTED_BAD_RESPONSE);
  assert.deepEqual(third, EXPECTED_BAD_RESPONSE);
  assert.equal(Object.hasOwn(second, "extra"), false);
  assert.equal(Object.hasOwn(third, "extra"), false);
});
