import assert from "node:assert/strict";
import test from "node:test";
import { pinBelt } from "../packages/adapters/src/adapter-contract.ts";

const unsupported = { supported: false, reason: "not available in this agent" };

const SHARED_BELT = "team/shared-belt";
const PROJECT_A = "/work/project-alpha";
const PROJECT_B = "/work/project-beta";

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeFakeAdapter(agent, { select, deliver, deliveries = [] } = {}) {
  const selectCalls = [];
  const adapter = {
    agent,
    openPicker: unsupported,
    contextSize: unsupported,
    rounds: unsupported,
    pinning: {
      supported: true,
      use: {
        select: async (pin) => {
          selectCalls.push({ ...pin });
          if (select) return select(pin, selectCalls.length - 1);
          return { by: "server" };
        },
        deliver: async (pin, destination) => {
          if (deliver) {
            await deliver(pin, destination);
          } else {
            deliveries.push({
              adapterAgent: agent,
              pin: { ...pin },
              destination: { ...destination },
            });
          }
        },
      },
    },
    reload: unsupported,
    presence: unsupported,
  };
  return { adapter, deliveries, selectCalls };
}

test("reverse-order async selections keep original agent, belt and project together", async () => {
  const pending = [createDeferred(), createDeferred(), createDeferred()];
  const selectOrder = [];
  const deliveries = [];

  const { adapter } = makeFakeAdapter("claude-code", {
    deliveries,
    select: async (pin, index) => {
      selectOrder.push(pin.project);
      return pending[index].promise;
    },
  });

  const requests = [
    { belt: SHARED_BELT, agent: "claude-code", project: PROJECT_A },
    { belt: SHARED_BELT, agent: "claude-code", project: PROJECT_B },
    { belt: SHARED_BELT, agent: "claude-code", project: null },
  ];

  const calls = requests.map((request) => pinBelt(adapter, request));
  assert.deepEqual(selectOrder, [PROJECT_A, PROJECT_B, null]);
  assert.equal(deliveries.length, 0);

  pending[2].resolve({ by: "server" });
  const third = await calls[2];
  assert.deepEqual(third, { by: "server" });
  assert.equal(deliveries.length, 1);

  pending[1].resolve({ by: "server" });
  const second = await calls[1];
  assert.deepEqual(second, { by: "server" });
  assert.equal(deliveries.length, 2);

  pending[0].resolve({ by: "server" });
  const first = await calls[0];
  assert.deepEqual(first, { by: "server" });

  assert.deepEqual(deliveries, [
    {
      adapterAgent: "claude-code",
      pin: { belt: SHARED_BELT, agent: "claude-code", project: null },
      destination: { by: "server" },
    },
    {
      adapterAgent: "claude-code",
      pin: { belt: SHARED_BELT, agent: "claude-code", project: PROJECT_B },
      destination: { by: "server" },
    },
    {
      adapterAgent: "claude-code",
      pin: { belt: SHARED_BELT, agent: "claude-code", project: PROJECT_A },
      destination: { by: "server" },
    },
  ]);
});

test("reverse-order completion across separate fake adapters preserves each binding", async () => {
  const deliveries = [];
  const gates = [createDeferred(), createDeferred(), createDeferred()];
  const configs = [
    { agent: "claude-code", project: PROJECT_A },
    { agent: "codex", project: PROJECT_B },
    { agent: "antigravity", project: null },
  ];

  const adapters = configs.map((config, index) =>
    makeFakeAdapter(config.agent, {
      deliveries,
      select: async () => gates[index].promise,
    }),
  );

  const calls = configs.map((config, index) =>
    pinBelt(adapters[index].adapter, {
      belt: SHARED_BELT,
      agent: config.agent,
      project: config.project,
    }),
  );

  assert.equal(deliveries.length, 0);

  gates[2].resolve({ by: "server" });
  const third = await calls[2];
  gates[1].resolve({ by: "server" });
  const second = await calls[1];
  gates[0].resolve({ by: "server" });
  const first = await calls[0];

  assert.deepEqual(
    [first, second, third],
    [{ by: "server" }, { by: "server" }, { by: "server" }],
  );

  assert.deepEqual(deliveries, [
    {
      adapterAgent: "antigravity",
      pin: { belt: SHARED_BELT, agent: "antigravity", project: null },
      destination: { by: "server" },
    },
    {
      adapterAgent: "codex",
      pin: { belt: SHARED_BELT, agent: "codex", project: PROJECT_B },
      destination: { by: "server" },
    },
    {
      adapterAgent: "claude-code",
      pin: { belt: SHARED_BELT, agent: "claude-code", project: PROJECT_A },
      destination: { by: "server" },
    },
  ]);
});

test("varying which selection is unavailable or fails never misroutes the others", async (t) => {
  const projects = [PROJECT_A, PROJECT_B, null];
  const failureModes = ["unavailable-folder", "unavailable-null", "reject"];

  for (const mode of failureModes) {
    for (let badIndex = 0; badIndex < projects.length; badIndex += 1) {
      await t.test(`${mode} on slot ${badIndex}`, async () => {
        const gates = [createDeferred(), createDeferred(), createDeferred()];
        const deliveries = [];
        const { adapter } = makeFakeAdapter("claude-code", {
          deliveries,
          select: async (_pin, index) => gates[index].promise,
        });

        const calls = projects.map((project) =>
          pinBelt(adapter, {
            belt: SHARED_BELT,
            agent: "claude-code",
            project,
          }),
        );

        const settled = [];
        for (let i = projects.length - 1; i >= 0; i -= 1) {
          if (i === badIndex) {
            if (mode === "unavailable-folder") {
              gates[i].resolve({
                by: "agent-folder",
                folder: "/work/.agents/skills",
              });
            } else if (mode === "unavailable-null") {
              gates[i].resolve(null);
            } else {
              gates[i].reject(new Error(`select failed for slot ${i}`));
            }
          } else {
            gates[i].resolve({ by: "server" });
          }

          if (i === badIndex && mode === "reject") {
            await assert.rejects(
              calls[i],
              new RegExp(`select failed for slot ${i}`),
            );
            settled.unshift({ status: "rejected" });
          } else {
            const value = await calls[i];
            settled.unshift({ status: "fulfilled", value });
          }
        }

        const expectedDeliveries = [];
        for (let i = projects.length - 1; i >= 0; i -= 1) {
          if (i === badIndex) continue;
          expectedDeliveries.push({
            adapterAgent: "claude-code",
            pin: {
              belt: SHARED_BELT,
              agent: "claude-code",
              project: projects[i],
            },
            destination: { by: "server" },
          });
        }

        assert.deepEqual(deliveries, expectedDeliveries);

        for (let i = 0; i < projects.length; i += 1) {
          if (i === badIndex) {
            if (mode === "reject") {
              assert.equal(settled[i].status, "rejected");
            } else {
              assert.deepEqual(settled[i].value, {
                by: "unavailable",
                reason: "unverified-destination",
              });
            }
          } else {
            assert.deepEqual(settled[i].value, { by: "server" });
          }
        }
      });
    }
  }
});

test("reusing and mutating one request object between overlapping calls preserves snapshots", async () => {
  const gates = [createDeferred(), createDeferred(), createDeferred()];
  const deliveries = [];
  const { adapter, selectCalls } = makeFakeAdapter("claude-code", {
    deliveries,
    select: async (_pin, index) => gates[index].promise,
    deliver: async (pin, destination) => {
      deliveries.push({
        pin: { ...pin },
        destination: { ...destination },
      });
      // Mutating the delivered copy must not affect the caller or other calls.
      pin.belt = "mutated/in-deliver";
      pin.agent = "pi";
      pin.project = "/mutated";
    },
  });

  const request = {
    belt: SHARED_BELT,
    agent: "claude-code",
    project: PROJECT_A,
  };
  const firstCall = pinBelt(adapter, request);

  request.project = PROJECT_B;
  const secondCall = pinBelt(adapter, request);

  request.project = null;
  const thirdCall = pinBelt(adapter, request);

  // Mutate all fields while all three selections are still pending.
  request.belt = "team/other-belt";
  request.agent = "codex";
  request.project = "/work/unrelated";

  assert.deepEqual(selectCalls, [
    { belt: SHARED_BELT, agent: "claude-code", project: PROJECT_A },
    { belt: SHARED_BELT, agent: "claude-code", project: PROJECT_B },
    { belt: SHARED_BELT, agent: "claude-code", project: null },
  ]);

  gates[2].resolve({ by: "server" });
  const third = await thirdCall;
  gates[1].resolve({ by: "server" });
  const second = await secondCall;
  gates[0].resolve({ by: "server" });
  const first = await firstCall;

  assert.deepEqual(
    [first, second, third],
    [{ by: "server" }, { by: "server" }, { by: "server" }],
  );

  assert.deepEqual(deliveries, [
    {
      pin: { belt: SHARED_BELT, agent: "claude-code", project: null },
      destination: { by: "server" },
    },
    {
      pin: { belt: SHARED_BELT, agent: "claude-code", project: PROJECT_B },
      destination: { by: "server" },
    },
    {
      pin: { belt: SHARED_BELT, agent: "claude-code", project: PROJECT_A },
      destination: { by: "server" },
    },
  ]);

  assert.deepEqual(request, {
    belt: "team/other-belt",
    agent: "codex",
    project: "/work/unrelated",
  });
});

test("mismatched agent is refused without touching selection or active calls", async () => {
  const gates = [createDeferred(), createDeferred()];
  const deliveries = [];
  const { adapter, selectCalls } = makeFakeAdapter("claude-code", {
    deliveries,
    select: async (_pin, index) => gates[index].promise,
  });

  const firstCall = pinBelt(adapter, {
    belt: SHARED_BELT,
    agent: "claude-code",
    project: PROJECT_A,
  });
  const mismatchedResult = await pinBelt(adapter, {
    belt: SHARED_BELT,
    agent: "codex",
    project: PROJECT_B,
  });
  const globalCall = pinBelt(adapter, {
    belt: SHARED_BELT,
    agent: "claude-code",
    project: null,
  });

  assert.deepEqual(mismatchedResult, {
    by: "unavailable",
    reason: "agent-mismatch",
  });
  assert.deepEqual(selectCalls, [
    { belt: SHARED_BELT, agent: "claude-code", project: PROJECT_A },
    { belt: SHARED_BELT, agent: "claude-code", project: null },
  ]);
  assert.equal(deliveries.length, 0);

  gates[1].resolve({ by: "server" });
  const globalResult = await globalCall;
  gates[0].resolve({ by: "server" });
  const firstResult = await firstCall;

  assert.deepEqual(
    [firstResult, globalResult],
    [{ by: "server" }, { by: "server" }],
  );
  assert.deepEqual(deliveries, [
    {
      adapterAgent: "claude-code",
      pin: { belt: SHARED_BELT, agent: "claude-code", project: null },
      destination: { by: "server" },
    },
    {
      adapterAgent: "claude-code",
      pin: { belt: SHARED_BELT, agent: "claude-code", project: PROJECT_A },
      destination: { by: "server" },
    },
  ]);
});

test("clean retry succeeds after selection rejection, unavailable destination, mutation, or delivery failure", async (t) => {
  await t.test("retry after selection rejection", async () => {
    const deliveries = [];
    let attempt = 0;
    const { adapter } = makeFakeAdapter("claude-code", {
      deliveries,
      select: async () => {
        attempt += 1;
        if (attempt === 1) throw new Error("temporary select failure");
        return { by: "server" };
      },
    });
    const request = {
      belt: SHARED_BELT,
      agent: "claude-code",
      project: PROJECT_A,
    };

    await assert.rejects(pinBelt(adapter, request), /temporary select failure/);
    assert.equal(deliveries.length, 0);

    assert.deepEqual(await pinBelt(adapter, request), { by: "server" });
    assert.deepEqual(deliveries, [
      {
        adapterAgent: "claude-code",
        pin: { belt: SHARED_BELT, agent: "claude-code", project: PROJECT_A },
        destination: { by: "server" },
      },
    ]);
  });

  await t.test("retry after unverified folder selection", async () => {
    const deliveries = [];
    let attempt = 0;
    const { adapter } = makeFakeAdapter("claude-code", {
      deliveries,
      select: async () => {
        attempt += 1;
        if (attempt === 1) {
          return { by: "agent-folder", folder: "/work/.agents/skills" };
        }
        return { by: "server" };
      },
    });
    const request = {
      belt: SHARED_BELT,
      agent: "claude-code",
      project: PROJECT_B,
    };

    assert.deepEqual(await pinBelt(adapter, request), {
      by: "unavailable",
      reason: "unverified-destination",
    });
    assert.equal(deliveries.length, 0);

    assert.deepEqual(await pinBelt(adapter, request), { by: "server" });
    assert.deepEqual(deliveries, [
      {
        adapterAgent: "claude-code",
        pin: { belt: SHARED_BELT, agent: "claude-code", project: PROJECT_B },
        destination: { by: "server" },
      },
    ]);
  });

  await t.test("retry after selector mutates pin copy", async () => {
    const deliveries = [];
    let attempt = 0;
    const { adapter } = makeFakeAdapter("claude-code", {
      deliveries,
      select: async (pin) => {
        attempt += 1;
        if (attempt === 1) {
          pin.project = "/wrong";
        }
        return { by: "server" };
      },
    });
    const request = {
      belt: SHARED_BELT,
      agent: "claude-code",
      project: null,
    };

    assert.deepEqual(await pinBelt(adapter, request), {
      by: "unavailable",
      reason: "pin-changed",
    });
    assert.equal(deliveries.length, 0);
    assert.deepEqual(request, {
      belt: SHARED_BELT,
      agent: "claude-code",
      project: null,
    });

    assert.deepEqual(await pinBelt(adapter, request), { by: "server" });
    assert.deepEqual(deliveries, [
      {
        adapterAgent: "claude-code",
        pin: { belt: SHARED_BELT, agent: "claude-code", project: null },
        destination: { by: "server" },
      },
    ]);
  });

  await t.test("retry after delivery rejection", async () => {
    const deliveries = [];
    let attempt = 0;
    const { adapter } = makeFakeAdapter("claude-code", {
      deliveries,
      deliver: async (pin, destination) => {
        attempt += 1;
        if (attempt === 1) throw new Error("temporary deliver failure");
        deliveries.push({
          adapterAgent: "claude-code",
          pin: { ...pin },
          destination: { ...destination },
        });
      },
    });
    const request = {
      belt: SHARED_BELT,
      agent: "claude-code",
      project: PROJECT_A,
    };

    await assert.rejects(
      pinBelt(adapter, request),
      /temporary deliver failure/,
    );
    assert.equal(deliveries.length, 0);

    assert.deepEqual(await pinBelt(adapter, request), { by: "server" });
    assert.deepEqual(deliveries, [
      {
        adapterAgent: "claude-code",
        pin: { belt: SHARED_BELT, agent: "claude-code", project: PROJECT_A },
        destination: { by: "server" },
      },
    ]);
  });
});
