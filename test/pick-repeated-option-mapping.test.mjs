import assert from "node:assert/strict";
import test from "node:test";
import { pickItem } from "../packages/core/src/pick-item.ts";

const order = ["result-a", "result-b", "result-c", "tail-result"];
const options = [
  { id: "option-a", kind: "skill", name: "Same name" },
  { id: "option-b", kind: "tool", name: "Same name" },
];

function prepared(overrides = {}) {
  return {
    allowed: true,
    job: "Do the task",
    options,
    ids: new Map([
      ["option-a", "result-a"],
      ["option-b", "result-b"],
    ]),
    ...overrides,
  };
}

function response(answers) {
  return {
    ok: true,
    answers,
    usage: { inputTokens: 10, estimatedCostUsd: null },
  };
}

function recordingModel() {
  const calls = [];
  return {
    calls,
    model: {
      id: "recording-fake",
      async ask(request) {
        calls.push(request);
        if (request.questions[0].type === "fits") {
          return response([
            {
              type: "fits",
              option: request.questions[0].option,
              fits: true,
              confidence: 0.9,
            },
          ]);
        }
        return response([
          { type: "amount", value: "one", confidence: 0.9 },
          { type: "best", option: "option-b", confidence: 0.9 },
        ]);
      },
    },
  };
}

async function assertPreparationFallsBack(overrides) {
  const { model, calls } = recordingModel();
  const result = await pickItem({
    order,
    prepare: async () => prepared(overrides),
    model,
  });
  assert.equal(calls.length, 0, "invalid preparation must not reach model");
  assert.equal(result.basis, "index");
  assert.equal(result.pick, null);
  assert.equal(result.confidence, null);
  assert.deepEqual(result.order, order);
}

test("repeated display names with distinct IDs map through both question stages", async () => {
  const { model, calls } = recordingModel();
  const result = await pickItem({
    order,
    prepare: async () => prepared(),
    model,
  });

  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].options, options);
  assert.deepEqual(calls[0].questions, [{ type: "amount" }, { type: "best" }]);
  assert.deepEqual(calls[1].questions, [{ type: "fits", option: "option-b" }]);
  assert.deepEqual(result.pick, { kind: "item", id: "result-b" });
  assert.deepEqual(result.order, order);
});

test("valid filtered shortlist maps through both question stages", async () => {
  const { model, calls } = recordingModel();
  const result = await pickItem({
    order,
    prepare: async () =>
      prepared({
        options: [options[1]],
        ids: new Map([["option-b", "result-b"]]),
      }),
    model,
  });

  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].options, [options[1]]);
  assert.deepEqual(result.pick, { kind: "item", id: "result-b" });
  assert.deepEqual(result.order, order);
});

test("a malformed mapping in an option omitted from the limited tail is ignored", async () => {
  const manyOptions = Array.from({ length: 256 }, (_, index) => ({
    id: `option-${index}`,
    kind: "skill",
    name: `Option ${index}`,
  }));
  const manyIds = new Map(
    manyOptions
      .slice(0, 255)
      .map((option, index) => [option.id, `result-${index}`]),
  );
  manyIds.set("option-255", "not-in-order");
  const limitedOrder = Array.from(
    { length: 255 },
    (_, index) => `result-${index}`,
  );
  const { model, calls } = recordingModel();
  const result = await pickItem({
    order: limitedOrder,
    prepare: async () => prepared({ options: manyOptions, ids: manyIds }),
    model: {
      ...model,
      async ask(request) {
        calls.push(request);
        if (request.questions[0].type === "fits") {
          return response([
            { type: "fits", option: "option-0", fits: true, confidence: 0.9 },
          ]);
        }
        return response([
          { type: "amount", value: "one", confidence: 0.9 },
          { type: "best", option: "option-0", confidence: 0.9 },
        ]);
      },
    },
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.length, 255);
  assert.equal(
    calls[0].options.some((option) => option.id === "option-255"),
    false,
  );
  assert.deepEqual(result.pick, { kind: "item", id: "result-0" });
  assert.deepEqual(result.order, limitedOrder);
});

test("distinct option IDs cannot map to one result", async () => {
  await assertPreparationFallsBack({
    ids: new Map([
      ["option-a", "result-a"],
      ["option-b", "result-a"],
    ]),
  });
});

test("every limited option must have a mapping", async () => {
  await assertPreparationFallsBack({
    ids: new Map([["option-a", "result-a"]]),
  });
});

test("every limited option must map to an ID in the original order", async () => {
  await assertPreparationFallsBack({
    ids: new Map([
      ["option-a", "result-a"],
      ["option-b", "not-in-order"],
    ]),
  });
});
