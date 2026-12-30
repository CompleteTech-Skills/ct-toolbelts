import assert from "node:assert/strict";
import test from "node:test";
import {
  personIsPresent,
  pinBelt,
  readContext,
} from "../packages/adapters/src/adapter-contract.ts";
import { checkAdapter } from "../packages/adapters/src/adapter-test-kit.ts";

const unsupported = { supported: false, reason: "not available in this agent" };

function makeAdapter(overrides = {}) {
  const roundListeners = new Set();
  const serverPins = [];
  const writes = [];
  const adapter = {
    agent: "claude-code",
    openPicker: { supported: true, use: async () => "opened" },
    contextSize: {
      supported: true,
      use: async () => ({ totalWindow: 100, freeSpace: 40 }),
    },
    rounds: {
      supported: true,
      use: (onEnd) => {
        roundListeners.add(onEnd);
        return () => roundListeners.delete(onEnd);
      },
    },
    pinning: {
      supported: true,
      use: {
        select: async () => ({ by: "server" }),
        deliver: async (pin) => {
          serverPins.push({ ...pin });
          writes.push({ by: "server" });
        },
      },
    },
    reload: { supported: true, use: async () => "reloaded" },
    presence: { supported: true, use: async () => "present" },
    ...overrides,
  };
  return {
    adapter,
    roundListeners,
    inspectServerPins: async () => serverPins,
    inspectPinWrites: async () => writes,
  };
}

test("full adapter passes the shared contract checks", async () => {
  const { adapter, roundListeners, inspectServerPins, inspectPinWrites } =
    makeAdapter();
  assert.deepEqual(
    await checkAdapter(adapter, {
      inspectServerPins,
      inspectPinWrites,
      endRound() {
        for (const listener of roundListeners) {
          listener({ sessionId: "fake-session" });
        }
      },
    }),
    [],
  );
});

test("fully unsupported adapter passes the shared contract checks", async () => {
  const adapter = {
    agent: "pi",
    openPicker: unsupported,
    contextSize: unsupported,
    rounds: unsupported,
    pinning: unsupported,
    reload: unsupported,
    presence: unsupported,
  };
  assert.deepEqual(await checkAdapter(adapter), []);
});

test("missing parts, empty reasons and leaking listeners are reported", async () => {
  const { adapter } = makeAdapter({
    reload: undefined,
    presence: { supported: false, reason: "" },
    rounds: {
      supported: true,
      use: (onEnd) => {
        void onEnd;
        return () => {};
      },
    },
  });
  const problems = await checkAdapter(adapter, {
    endRound() {},
  });
  assert.ok(problems.some((problem) => problem.includes("reload")));
  assert.ok(problems.some((problem) => problem.includes("presence")));
  assert.ok(problems.some((problem) => problem.includes("round")));
});

test("unknown presence is not a person", async () => {
  const { adapter } = makeAdapter({
    presence: { supported: true, use: async () => "unknown" },
  });
  assert.equal(await personIsPresent(adapter), false);
});

test("zero context differs from unsupported context", async () => {
  const { adapter } = makeAdapter({
    contextSize: {
      supported: true,
      use: async () => ({ totalWindow: 0, freeSpace: 0 }),
    },
  });
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 0,
    freeSpace: 0,
  });
  adapter.contextSize = unsupported;
  assert.deepEqual(await readContext(adapter), {
    totalWindow: null,
    freeSpace: null,
  });
});

test("pinning refuses the shared Codex and Antigravity folder", async () => {
  const { adapter } = makeAdapter({
    pinning: {
      supported: true,
      use: {
        select: async () => ({
          by: "agent-folder",
          folder: "C:\\work\\.agents\\skills",
        }),
        deliver: async () => {
          throw new Error("must not deliver");
        },
      },
    },
  });
  const result = await pinBelt(adapter, {
    belt: "made-up-belt",
    agent: "claude-code",
    project: null,
  });
  assert.deepEqual(result, {
    by: "unavailable",
    reason: "unverified-destination",
  });
});

test("pinning refuses another agent's pin", async () => {
  const { adapter } = makeAdapter();
  assert.deepEqual(
    await pinBelt(adapter, {
      belt: "made-up-belt",
      agent: "pi",
      project: "/made-up/project",
    }),
    { by: "unavailable", reason: "agent-mismatch" },
  );
});

test("pinning forwards the selected agent and project", async () => {
  let received;
  const { adapter } = makeAdapter({
    pinning: {
      supported: true,
      use: {
        select: async () => ({ by: "server" }),
        deliver: async (pin, destination) => {
          received = { pin, destination };
        },
      },
    },
  });
  const pin = {
    belt: "made-up-belt",
    agent: "claude-code",
    project: "/made-up/project",
  };
  assert.deepEqual(await pinBelt(adapter, pin), { by: "server" });
  assert.deepEqual(received, { pin, destination: { by: "server" } });
});

test("context rejects negative and non-finite values", async () => {
  for (const value of [-1, Number.POSITIVE_INFINITY, Number.NaN]) {
    const { adapter } = makeAdapter({
      contextSize: {
        supported: true,
        use: async () => ({ totalWindow: value, freeSpace: 0 }),
      },
    });
    await assert.rejects(readContext(adapter));
  }
});

test("unverified folders never reach delivery", async () => {
  for (const folder of ["/work/.agents/skills", "/work/other-shared", ""]) {
    let deliveries = 0;
    const { adapter } = makeAdapter({
      pinning: {
        supported: true,
        use: {
          select: async () => ({ by: "agent-folder", folder }),
          deliver: async () => {
            deliveries++;
          },
        },
      },
    });
    const pin = {
      belt: "synthetic",
      agent: "claude-code",
      project: "/project",
    };
    assert.equal((await pinBelt(adapter, pin)).by, "unavailable");
    assert.equal(deliveries, 0);
  }
});

test("kit rejects a shared destination without delivering", async () => {
  let deliveries = 0;
  const { adapter, roundListeners, inspectServerPins, inspectPinWrites } =
    makeAdapter({
      pinning: {
        supported: true,
        use: {
          select: async () => ({
            by: "agent-folder",
            folder: "/work/.agents/skills",
          }),
          deliver: async () => {
            deliveries++;
          },
        },
      },
    });
  const problems = await checkAdapter(adapter, {
    inspectServerPins,
    inspectPinWrites,
    endRound() {
      for (const listener of roundListeners) listener({ sessionId: "session" });
    },
  });
  assert.ok(problems.some((p) => p.includes("destination")));
  assert.equal(deliveries, 0);
});

test("kit rejects invalid round events and actual listener leaks", async () => {
  let listener;
  const { adapter } = makeAdapter({
    rounds: {
      supported: true,
      use: (fn) => {
        listener = fn;
        return () => {};
      },
    },
  });
  const problems = await checkAdapter(adapter, {
    endRound() {
      listener(undefined);
    },
  });
  assert.ok(problems.some((p) => p.includes("invalid event")));
  assert.ok(problems.some((p) => p.includes("after unsubscribing")));
});

test("kit accepts one-shot unsubscribe", async () => {
  let listener;
  let calls = 0;
  const { adapter, inspectServerPins, inspectPinWrites } = makeAdapter({
    rounds: {
      supported: true,
      use: (fn) => {
        listener = fn;
        return () => {
          if (++calls > 1) throw Error("twice");
          listener = undefined;
        };
      },
    },
  });
  const problems = await checkAdapter(adapter, {
    inspectServerPins,
    inspectPinWrites,
    endRound() {
      listener?.({ sessionId: "session" });
    },
  });
  assert.deepEqual(problems, []);
  assert.equal(calls, 1);
});

test("kit detects no-op and misdirected pin delivery", async () => {
  const wrongServer = [];
  for (const deliver of [
    async () => {},
    async (pin) => {
      wrongServer.push(pin);
    },
  ]) {
    const { adapter, inspectServerPins, inspectPinWrites } = makeAdapter({
      rounds: unsupported,
      pinning: {
        supported: true,
        use: { select: async () => ({ by: "server" }), deliver },
      },
    });
    const problems = await checkAdapter(adapter, {
      inspectServerPins,
      inspectPinWrites,
    });
    assert.ok(
      problems.includes(
        "pinning did not store the synthetic pin on the server",
      ),
    );
  }
});

test("kit requires an isolated inspection hook before pin delivery", async () => {
  let delivered = false;
  const { adapter } = makeAdapter({
    rounds: unsupported,
    pinning: {
      supported: true,
      use: {
        select: async () => ({ by: "server" }),
        deliver: async () => {
          delivered = true;
        },
      },
    },
  });
  const problems = await checkAdapter(adapter);
  assert.ok(problems.some((p) => p.includes("inspection hook")));
  assert.equal(delivered, false);
});

test("context accepts extra metadata", async () => {
  const report = { totalWindow: 100, freeSpace: 40, source: "agent" };
  const { adapter } = makeAdapter({
    rounds: unsupported,
    contextSize: { supported: true, use: async () => report },
  });
  assert.deepEqual(await readContext(adapter), report);
  assert.deepEqual(
    await checkAdapter(adapter, {
      inspectServerPins: async () => [],
      inspectPinWrites: async () => [],
    }).then((problems) => problems.filter((p) => p.includes("context"))),
    [],
  );
});

test("pin selection cannot change the pin delivered or its caller's pin", async () => {
  for (const [field, value] of [
    ["agent", "codex"],
    ["belt", "other"],
    ["project", "/other"],
  ]) {
    let delivered = false;
    const pin = {
      belt: "synthetic",
      agent: "claude-code",
      project: "/project",
    };
    const { adapter } = makeAdapter({
      pinning: {
        supported: true,
        use: {
          select: async (received) => {
            received[field] = value;
            return { by: "server" };
          },
          deliver: async () => {
            delivered = true;
          },
        },
      },
    });
    assert.equal((await pinBelt(adapter, pin)).by, "unavailable");
    assert.equal(delivered, false);
    assert.deepEqual(pin, {
      belt: "synthetic",
      agent: "claude-code",
      project: "/project",
    });
  }
});

test("caller changes while selecting cannot change the delivered snapshot", async () => {
  let release;
  let received;
  const waiting = new Promise((resolve) => {
    release = resolve;
  });
  const { adapter } = makeAdapter({
    pinning: {
      supported: true,
      use: {
        select: async () => {
          await waiting;
          return { by: "server" };
        },
        deliver: async (pin) => {
          received = { ...pin };
        },
      },
    },
  });
  const pin = { belt: "synthetic", agent: "claude-code", project: "/project" };
  const result = pinBelt(adapter, pin);
  pin.agent = "codex";
  pin.belt = "other";
  pin.project = "/other";
  release();
  assert.equal((await result).by, "server");
  assert.deepEqual(received, {
    belt: "synthetic",
    agent: "claude-code",
    project: "/project",
  });
});

test("kit catches a selector that changes the synthetic pin", async () => {
  const { adapter, inspectServerPins, inspectPinWrites } = makeAdapter({
    rounds: unsupported,
  });
  adapter.pinning.use.select = async (pin) => {
    pin.agent = "codex";
    return { by: "server" };
  };
  const problems = await checkAdapter(adapter, {
    inspectServerPins,
    inspectPinWrites,
  });
  assert.ok(problems.some((p) => p.includes("pinning")));
});

test("kit detects writes during selection and unintended folder delivery", async () => {
  for (const phase of ["selection", "delivery"]) {
    const writes = [];
    const serverPins = [];
    const { adapter } = makeAdapter({
      rounds: unsupported,
      pinning: {
        supported: true,
        use: {
          select: async () => {
            if (phase === "selection")
              writes.push({ by: "folder", folder: "/work/.agents/skills" });
            return { by: "server" };
          },
          deliver: async (pin) => {
            serverPins.push({ ...pin });
            writes.push({ by: "server" });
            if (phase === "delivery")
              writes.push({ by: "folder", folder: "/work/other" });
          },
        },
      },
    });
    const problems = await checkAdapter(adapter, {
      inspectServerPins: async () => serverPins,
      inspectPinWrites: async () => writes,
    });
    assert.ok(
      problems.some((p) =>
        p.includes(phase === "selection" ? "selection wrote" : "unintended"),
      ),
      problems.join(", "),
    );
  }
});

test("kit requires write observation even when server inspection is provided", async () => {
  const { adapter, inspectServerPins } = makeAdapter({ rounds: unsupported });
  let selected = false;
  adapter.pinning.use.select = async () => {
    selected = true;
    return { by: "server" };
  };
  const problems = await checkAdapter(adapter, { inspectServerPins });
  assert.ok(problems.some((p) => p.includes("inspection hooks")));
  assert.equal(selected, false);
});

test("kit detects a server write during selection", async () => {
  const { adapter, inspectServerPins, inspectPinWrites } = makeAdapter({
    rounds: unsupported,
  });
  const deliver = adapter.pinning.use.deliver;
  adapter.pinning.use.select = async (pin) => {
    await deliver(pin);
    return { by: "server" };
  };
  const problems = await checkAdapter(adapter, {
    inspectServerPins,
    inspectPinWrites,
  });
  assert.ok(problems.some((p) => p.includes("selection wrote")));
});
