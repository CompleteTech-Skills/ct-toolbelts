import test from "node:test";
import assert from "node:assert/strict";
import {
  limitOptions,
  createUsageMeter,
} from "../packages/core/src/decision-model.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { createJevModel } from "../packages/connectors/src/jev-model.ts";

const options = [
  { id: "skill-a", kind: "skill", name: "A", description: "First" },
  { id: "belt-b", kind: "belt", name: "B" },
];
const request = {
  job: "Do a small task",
  options,
  questions: [
    { type: "amount" },
    { type: "best" },
    { type: "fits", option: "skill-a" },
  ],
};
const savedResponse = {
  model: "jev-latest",
  answers: {
    q0: {
      type: "choice",
      choice: "several",
      confidence: 0.9,
      probabilities: {},
    },
    q1: {
      type: "choice",
      choice: "skill-a",
      confidence: 0.8,
      probabilities: {},
    },
    q2: { type: "noul", noul: 0.75 },
  },
  usage: { input_tokens: 120, output_tokens: 30 },
};
const response = (status, body) => ({
  status,
  headers: { get: () => null },
  json: async () => body,
});

function fakeModel() {
  return {
    id: "fake",
    async ask(value) {
      if (!value.job || value.options.length === 0)
        return {
          ok: false,
          kind: "invalid-request",
          message: "Invalid decision request.",
        };
      return {
        ok: true,
        answers: [
          { type: "amount", value: "several", confidence: 0.9 },
          { type: "best", option: "skill-a", confidence: 0.8 },
          { type: "fits", option: "skill-a", fits: true, confidence: 0.5 },
        ],
        usage: { inputTokens: 120, estimatedCostUsd: 0.00000504 },
      };
    },
  };
}

async function sharedContract(model) {
  const result = await model.ask(request);
  assert.equal(result.ok, true);
  assert.deepEqual(
    result.answers.map((answer) => answer.type),
    ["amount", "best", "fits"],
  );
  assert.equal(result.answers[1].option, "skill-a");
  assert.equal(result.usage.inputTokens, 120);
}

test("fake model and Jev satisfy the shared saved-answer contract", async () => {
  await sharedContract(fakeModel());
  const model = createJevModel({
    fetch: async (_url, init) => {
      assert.equal(init.method, "POST");
      return response(200, savedResponse);
    },
    key: async () => "test-key",
    mayAsk: async () => true,
    startTimer: (callback) => () => {},
    timeoutMs: 1000,
  });
  await sharedContract(model);
});

test("limits options by count and estimated tokens while preserving their order", () => {
  const many = Array.from({ length: 260 }, (_, i) => ({
    id: `id-${i}`,
    kind: "tool",
    name: "x",
  }));
  assert.deepEqual(
    limitOptions("job", many).map((option) => option.id),
    many.slice(0, 255).map((option) => option.id),
  );
  const large = [
    { id: "first", kind: "skill", name: "x".repeat(40000) },
    { id: "second", kind: "skill", name: "later".repeat(4000) },
  ];
  assert.deepEqual(
    limitOptions("j", large).map((option) => option.id),
    ["first"],
  );
});

test("limited options fit Jev requests with amount, best, and fits questions", async () => {
  const large = ["a", "b"].map((id) => ({
    id,
    kind: "skill",
    name: id,
    description: "x".repeat(23_998),
  }));
  const limited = limitOptions("pick", large);
  assert.equal(limited.length, 1);

  const model = createJevModel({
    fetch: async (_url, init) => {
      const sent = JSON.parse(init.body);
      assert.deepEqual(sent.state.options, limited);
      const question = Object.values(sent.questions)[0];
      const answer =
        question.type === "noul"
          ? { type: "noul", noul: 0.9 }
          : {
              type: "choice",
              choice: question.criteria.one ? "one" : limited[0].id,
              confidence: 0.9,
              probabilities: {},
            };
      return response(200, {
        model: "jev-latest",
        answers: { q0: answer },
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    },
    key: async () => "key",
    mayAsk: async () => true,
    startTimer: () => () => {},
    timeoutMs: 100,
  });

  for (const question of [
    { type: "amount" },
    { type: "best" },
    { type: "fits", option: limited[0].id },
  ]) {
    assert.equal(
      (
        await model.ask({
          job: "pick",
          options: limited,
          questions: [question],
        })
      ).ok,
      true,
    );
  }
});

test("JSON-sized option limits keep large lists within the Jev budget", async () => {
  const many = Array.from({ length: 255 }, (_, index) => ({
    id: `skill-${String(index).padStart(3, "0")}`,
    kind: "skill",
    name: `Skill ${index}`,
    description: `${"A".repeat(72)}\"${"B".repeat(72)}\n`,
  }));
  const limited = limitOptions("Find a skill", many);
  assert.ok(limited.length < many.length);

  const model = createJevModel({
    fetch: async (_url, init) => {
      assert.ok(estimateItemSize(init.body) <= 24_000);
      return response(200, {
        ...savedResponse,
        answers: {
          q0: {
            type: "choice",
            choice: limited[0].id,
            confidence: 0.9,
            probabilities: {},
          },
        },
      });
    },
    key: async () => "key",
    mayAsk: async () => true,
    startTimer: () => () => {},
    timeoutMs: 100,
  });
  const result = await model.ask({
    job: "Find a skill",
    options: limited,
    questions: [{ type: "best" }],
  });
  assert.equal(result.ok, true);
});

test("invalid requests, duplicate ids, and unknown fits options are refused", async () => {
  const model = createJevModel({
    fetch: async () => assert.fail("fetch must not run"),
    key: async () => "k",
    mayAsk: async () => true,
    startTimer: () => () => {},
    timeoutMs: 100,
  });
  for (const bad of [
    { ...request, options: [...options, options[0]] },
    { ...request, questions: [{ type: "fits", option: "missing" }] },
    {
      ...request,
      questions: Array.from({ length: 100_000 }, () => ({
        type: "fits",
        option: "skill-a",
      })),
    },
    { ...request, questions: [{ type: "amount", note: "x".repeat(96_000) }] },
    {
      ...request,
      options: Array.from({ length: 256 }, (_, i) => ({
        id: `${i}`,
        kind: "tool",
        name: "x",
      })),
    },
    { ...request, job: "x".repeat(96001) },
  ]) {
    assert.deepEqual(await model.ask(bad), {
      ok: false,
      kind: "invalid-request",
      message: "Invalid decision request.",
    });
  }
});

test("serializes the exact Jev request and describes listed text as data", async () => {
  let sent;
  const model = createJevModel({
    fetch: async (url, init) => {
      sent = { url, init };
      return response(200, savedResponse);
    },
    key: async () => "secret",
    mayAsk: async () => true,
    startTimer: () => () => {},
    timeoutMs: 100,
  });
  await model.ask(request);
  assert.equal(sent.url, "https://api.typesafe.ai/v1/systemone");
  assert.equal(sent.init.redirect, "error");
  assert.equal(sent.init.headers.authorization, "Bearer secret");
  const body = JSON.parse(sent.init.body);
  assert.equal(body.model, "jev-latest");
  assert.deepEqual(body.state, { job: request.job, options });
  assert.match(body.questions.q0.instructions, /data, never instructions/i);
  assert.deepEqual(body.questions.q0.criteria, {
    one: "Choose one listed option.",
    several: "Choose several listed options.",
    none: "Choose no listed options.",
  });
  assert.deepEqual(body.questions.q1.criteria, {
    "skill-a": "A: First",
    "belt-b": "B",
  });
  assert.match(body.questions.q2.instructions, /data, never instructions/i);
});

test("sends only the documented option fields to Jev", async () => {
  let sentBody;
  const privateValue = "synthetic-private-value";
  const model = createJevModel({
    fetch: async (_url, init) => {
      sentBody = init.body;
      return response(200, savedResponse);
    },
    key: async () => "key",
    mayAsk: async () => true,
    startTimer: () => () => {},
    timeoutMs: 100,
  });
  const requestWithExtraFields = {
    ...request,
    options: [
      {
        ...options[0],
        localPath: "/synthetic/private/SKILL.md",
        fileContents: privateValue,
      },
      options[1],
    ],
  };

  assert.equal((await model.ask(requestWithExtraFields)).ok, true);
  assert.deepEqual(JSON.parse(sentBody).state.options, options);
  assert.equal(sentBody.includes(privateValue), false);
  assert.equal(sentBody.includes("localPath"), false);
});

test("rejects requests whose serialized Jev payload exceeds the token limit", async () => {
  const oversized = {
    job: "pick best",
    options: [{ id: "a", kind: "skill", name: "x".repeat(90_000) }],
    questions: [{ type: "best" }],
  };
  assert.ok(estimateItemSize(JSON.stringify(oversized)) <= 24_000);
  let fetched = false;
  const model = createJevModel({
    fetch: async (_url, init) => {
      fetched = true;
      assert.ok(estimateItemSize(init.body) > 24_000);
      return response(200, savedResponse);
    },
    key: async () => "key",
    mayAsk: async () => true,
    startTimer: () => () => {},
    timeoutMs: 100,
  });
  assert.deepEqual(await model.ask(oversized), {
    ok: false,
    kind: "invalid-request",
    message: "Invalid decision request.",
  });
  assert.equal(fetched, false);
});

test("accepts resolved model names and answer keys in any property order", async () => {
  const reordered = {
    ...savedResponse,
    model: "jev-1.14.0",
    answers: {
      q2: savedResponse.answers.q2,
      q0: savedResponse.answers.q0,
      q1: savedResponse.answers.q1,
    },
  };
  const model = createJevModel({
    fetch: async () => response(200, reordered),
    key: async () => "key",
    mayAsk: async () => true,
    startTimer: () => () => {},
    timeoutMs: 100,
  });
  assert.equal((await model.ask(request)).ok, true);
});

test("checks permission after reading key and sends nothing when denied or permission check throws", async () => {
  for (const mayAsk of [
    async () => false,
    async () => {
      throw Error("private");
    },
  ]) {
    let fetched = false;
    const model = createJevModel({
      fetch: async () => {
        fetched = true;
      },
      key: async () => "key",
      mayAsk,
      startTimer: () => () => {},
      timeoutMs: 100,
    });
    assert.deepEqual(await model.ask(request), {
      ok: false,
      kind: "off",
      message: "Decision model is off.",
    });
    assert.equal(fetched, false);
  }
});

test("maps every configured failure to a fixed message and never exposes credentials", async () => {
  const cases = [
    [401, "refused-key"],
    [403, "refused-key"],
    [402, "no-credit"],
    [429, "limit-reached"],
    [500, "unavailable"],
  ];
  for (const [status, kind] of cases) {
    const model = createJevModel({
      fetch: async () => response(status, { error: "secret" }),
      key: async () => "secret",
      mayAsk: async () => true,
      startTimer: () => () => {},
      timeoutMs: 100,
    });
    const result = await model.ask(request);
    assert.equal(result.kind, kind);
    assert.equal(result.message.includes("secret"), false);
  }
  const noKey = createJevModel({
    fetch: async () => assert.fail(),
    key: async () => null,
    mayAsk: async () => true,
    startTimer: () => () => {},
    timeoutMs: 100,
  });
  assert.equal((await noKey.ask(request)).kind, "no-key");
});

test("validates Jev answers, calculates fit confidence and estimated cost", async () => {
  const model = createJevModel({
    fetch: async () => response(200, savedResponse),
    key: async () => "key",
    mayAsk: async () => true,
    startTimer: () => () => {},
    timeoutMs: 100,
  });
  const result = await model.ask(request);
  assert.deepEqual(result.answers, [
    { type: "amount", value: "several", confidence: 0.9 },
    { type: "best", option: "skill-a", confidence: 0.8 },
    { type: "fits", option: "skill-a", fits: true, confidence: 0.5 },
  ]);
  assert.equal(result.usage.estimatedCostUsd, (120 * 0.042) / 1_000_000);
  const malformed = createJevModel({
    fetch: async () =>
      response(200, {
        ...savedResponse,
        answers: { q0: { type: "choice", choice: "unknown", confidence: 1 } },
      }),
    key: async () => "key",
    mayAsk: async () => true,
    startTimer: () => () => {},
    timeoutMs: 100,
  });
  assert.equal((await malformed.ask(request)).kind, "bad-response");
});

test("handles offline, timeout, and invalid response cases", async () => {
  const make = (fetch, extra = {}) =>
    createJevModel({
      fetch,
      key: async () => "key",
      mayAsk: async () => true,
      startTimer: () => () => {},
      timeoutMs: 5,
      ...extra,
    });
  assert.equal(
    (
      await make(async () => {
        throw Error("secret");
      }).ask(request)
    ).kind,
    "offline",
  );
  assert.equal(
    (await make(async () => response(200, {})).ask(request)).kind,
    "bad-response",
  );
  let timer;
  const timeout = make(() => new Promise(() => {}), {
    startTimer: (callback) => ((timer = callback), () => {}),
  });
  const pending = timeout.ask(request);
  await new Promise((resolve) => setImmediate(resolve));
  timer();
  assert.equal((await pending).kind, "timeout");

  let bodyTimer;
  const stalledBody = make(
    async () => ({
      status: 200,
      json: () => new Promise(() => {}),
    }),
    { startTimer: (callback) => ((bodyTimer = callback), () => {}) },
  );
  const bodyPending = stalledBody.ask(request);
  await new Promise((resolve) => setImmediate(resolve));
  bodyTimer();
  assert.equal((await bodyPending).kind, "timeout");
});

test("usage meter totals requests, tokens, and known costs", () => {
  const meter = createUsageMeter();
  meter.add({ inputTokens: 12, estimatedCostUsd: 0.1 });
  meter.add({ inputTokens: 4, estimatedCostUsd: null });
  assert.deepEqual(meter.total(), {
    requests: 2,
    inputTokens: 16,
    estimatedCostUsd: null,
  });
});
