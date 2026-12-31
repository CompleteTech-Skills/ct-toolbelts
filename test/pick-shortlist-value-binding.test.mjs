import assert from "node:assert/strict";
import test from "node:test";
import { pickItem } from "../packages/core/src/pick-item.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function ok(answers) {
  return {
    ok: true,
    answers,
    usage: { inputTokens: 10, estimatedCostUsd: null },
  };
}

test("deferred first answer stays bound to prepared shortlist when preparer reuses map and edits belt into skill", async () => {
  const order = ["real-belt", "real-skill", "real-other", "private-tail"];
  const beltOption = {
    id: "opt-belt",
    kind: "belt",
    name: "Release Belt",
    description: "Run release checks together",
  };
  const skillOption = {
    id: "opt-skill",
    kind: "skill",
    name: "Lint Skill",
  };
  const options = [beltOption, skillOption];
  const sharedIds = new Map([
    ["opt-belt", "real-belt"],
    ["opt-skill", "real-skill"],
  ]);
  const prepared = {
    allowed: true,
    job: "Ship the release safely",
    options,
    ids: sharedIds,
  };
  const expectedSnapshot = [
    {
      id: "opt-belt",
      kind: "belt",
      name: "Release Belt",
      description: "Run release checks together",
    },
    {
      id: "opt-skill",
      kind: "skill",
      name: "Lint Skill",
    },
  ];

  const firstGate = deferred();
  const seen = [];
  const model = {
    id: "offline-double",
    async ask(request) {
      seen.push({
        job: request.job,
        optionsRef: request.options,
        firstOptionRef: request.options[0],
        optionsCopy: request.options.map((opt) => ({ ...opt })),
        questions: request.questions.map((q) => ({ ...q })),
      });
      if (seen.length === 1) return firstGate.promise;
      return ok([
        { type: "fits", option: "opt-belt", fits: true, confidence: 0.85 },
      ]);
    },
  };

  const pending = pickItem({
    order,
    prepare: async () => prepared,
    model,
  });

  // Wait until the first model call is in flight.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(seen.length, 1);

  // Preparer reuses the map, mutates the belt into a skill, and overwrites prepared fields.
  sharedIds.clear();
  sharedIds.set("opt-belt", "real-other");
  sharedIds.set("opt-late", "real-skill");
  beltOption.id = "opt-mutated";
  beltOption.kind = "skill";
  beltOption.name = "Changed Into Skill";
  beltOption.description = "Overwritten description";
  options.pop();
  prepared.job = "Completely different job";

  firstGate.resolve(
    ok([
      { type: "amount", value: "several", confidence: 0.9 },
      { type: "best", option: "opt-belt", confidence: 0.8 },
    ]),
  );

  const result = await pending;
  assert.equal(seen.length, 2);
  assert.equal(seen[0].job, "Ship the release safely");
  assert.equal(seen[1].job, "Ship the release safely");
  assert.deepEqual(seen[0].optionsCopy, expectedSnapshot);
  assert.deepEqual(seen[1].optionsCopy, expectedSnapshot);
  assert.equal("description" in seen[1].optionsCopy[1], false);
  assert.deepEqual(seen[1].questions, [{ type: "fits", option: "opt-belt" }]);
  assert.deepEqual(result, {
    pick: { kind: "item", id: "real-belt" },
    confidence: 0.8,
    basis: "model",
    reason: result.reason,
    order,
  });
});

test("mutating the first callback's options does not alter the second callback's candidate", async () => {
  const order = ["real-1", "real-2", "tail"];
  const prepared = {
    allowed: true,
    job: "Check links before deploy",
    options: [
      {
        id: "opt-1",
        kind: "belt",
        name: "Site Belt",
        description: "Original description",
      },
      { id: "opt-2", kind: "tool", name: "Link Tool" },
    ],
    ids: new Map([
      ["opt-1", "real-1"],
      ["opt-2", "real-2"],
    ]),
  };
  const expectedSnapshot = [
    {
      id: "opt-1",
      kind: "belt",
      name: "Site Belt",
      description: "Original description",
    },
    { id: "opt-2", kind: "tool", name: "Link Tool" },
  ];

  const requests = [];
  const model = {
    id: "mutating-double",
    async ask(request) {
      const snapshot = {
        job: request.job,
        options: request.options.map((opt) => ({ ...opt })),
        questions: request.questions.map((q) => ({ ...q })),
        optionsRef: request.options,
        itemRef: request.options[0],
      };
      requests.push(snapshot);
      if (requests.length === 1) {
        // Mutate the first request's option objects and array in place.
        request.options[0].kind = "skill";
        request.options[0].name = "Tampered Name";
        request.options[0].description = "Tampered Description";
        request.options[0].id = "tampered-id";
        request.options.pop();
        request.options.push({ id: "extra", kind: "skill", name: "Injected" });
        return ok([
          { type: "amount", value: "several", confidence: 0.92 },
          { type: "best", option: "opt-1", confidence: 0.88 },
        ]);
      }
      return ok([
        { type: "fits", option: "opt-1", fits: true, confidence: 0.91 },
      ]);
    },
  };

  const result = await pickItem({
    order,
    prepare: async () => prepared,
    model,
  });

  assert.equal(requests.length, 2);
  assert.notEqual(requests[0].optionsRef, requests[1].optionsRef);
  assert.notEqual(requests[0].itemRef, requests[1].itemRef);
  assert.equal(requests[1].job, "Check links before deploy");
  assert.deepEqual(requests[1].options, expectedSnapshot);
  assert.deepEqual(requests[1].questions, [{ type: "fits", option: "opt-1" }]);
  assert.deepEqual(result.pick, { kind: "item", id: "real-1" });
  assert.equal(result.confidence, 0.88);
  assert.equal(result.basis, "model");
  assert.deepEqual(result.order, order);
});

test("unknown IDs, edited skill-to-belt, low confidence, and failures preserve original index order", async () => {
  const order = ["real-a", "real-b", "private-c"];

  const makePrepared = () => {
    const skill = { id: "opt-a", kind: "skill", name: "Original Skill" };
    const belt = { id: "opt-b", kind: "belt", name: "Original Belt" };
    const ids = new Map([
      ["opt-a", "real-a"],
      ["opt-b", "real-b"],
    ]);
    return {
      prepared: {
        allowed: true,
        job: "Original job",
        options: [skill, belt],
        ids,
      },
      skill,
      ids,
    };
  };

  const cases = [
    {
      name: "option added to reused map after first request is still unknown",
      mutate({ ids }) {
        ids.set("opt-late", "real-a");
      },
      responses: [
        ok([
          { type: "amount", value: "one", confidence: 0.9 },
          { type: "best", option: "opt-late", confidence: 0.9 },
        ]),
      ],
      expectedCalls: 1,
    },
    {
      name: "skill edited into belt during deferred first answer is rejected for several",
      mutate({ skill }) {
        skill.kind = "belt";
      },
      responses: [
        ok([
          { type: "amount", value: "several", confidence: 0.9 },
          { type: "best", option: "opt-a", confidence: 0.9 },
        ]),
      ],
      expectedCalls: 1,
    },
    {
      name: "low confidence on fits preserves original index order",
      mutate({ ids, skill }) {
        ids.clear();
        skill.name = "Changed";
      },
      responses: [
        ok([
          { type: "amount", value: "one", confidence: 0.9 },
          { type: "best", option: "opt-a", confidence: 0.9 },
        ]),
        ok([{ type: "fits", option: "opt-a", fits: true, confidence: 0.4 }]),
      ],
      expectedCalls: 2,
    },
    {
      name: "low confidence on first answer preserves original index order",
      mutate({ ids }) {
        ids.delete("opt-a");
      },
      responses: [
        ok([
          { type: "amount", value: "one", confidence: 0.3 },
          { type: "best", option: "opt-a", confidence: 0.9 },
        ]),
      ],
      expectedCalls: 1,
    },
    {
      name: "first call failure preserves original index order",
      mutate({ ids }) {
        ids.set("opt-a", "real-b");
      },
      responses: [{ ok: false, kind: "timeout", message: "offline timeout" }],
      expectedCalls: 1,
    },
    {
      name: "second call failure preserves original index order",
      mutate({ ids, skill }) {
        ids.delete("opt-a");
        skill.kind = "tool";
      },
      responses: [
        ok([
          { type: "amount", value: "one", confidence: 0.9 },
          { type: "best", option: "opt-a", confidence: 0.9 },
        ]),
        { ok: false, kind: "unavailable", message: "offline unavailable" },
      ],
      expectedCalls: 2,
    },
  ];

  for (const c of cases) {
    const state = makePrepared();
    const firstGate = deferred();
    let calls = 0;
    const model = {
      id: "offline-case",
      async ask() {
        calls += 1;
        if (calls === 1) return firstGate.promise;
        return c.responses[calls - 1];
      },
    };
    const pending = pickItem({
      order,
      prepare: async () => state.prepared,
      model,
    });
    await new Promise((resolve) => setImmediate(resolve));
    c.mutate(state);
    firstGate.resolve(c.responses[0]);

    const result = await pending;
    assert.equal(calls, c.expectedCalls, c.name);
    assert.equal(result.basis, "index", c.name);
    assert.equal(result.pick, null, c.name);
    assert.equal(result.confidence, null, c.name);
    assert.deepEqual(result.order, order, c.name);
  }
});
