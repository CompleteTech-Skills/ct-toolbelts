import assert from "node:assert/strict";
import test from "node:test";
import { checkAdapter } from "../packages/adapters/src/adapter-test-kit.ts";

const parts = [
  "openPicker",
  "contextSize",
  "rounds",
  "pinning",
  "reload",
  "presence",
];

function createInMemoryEnv() {
  const roundListeners = new Set();
  const serverPins = [];
  const writes = [];
  const hooks = {
    endRound() {
      for (const listener of [...roundListeners]) {
        listener({ sessionId: "synthetic-session" });
      }
    },
    async inspectServerPins() {
      return serverPins;
    },
    async inspectPinWrites() {
      return writes;
    },
  };
  return { roundListeners, serverPins, writes, hooks };
}

function makeAdapter(overrides = {}) {
  const env = createInMemoryEnv();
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
        env.roundListeners.add(onEnd);
        return () => env.roundListeners.delete(onEnd);
      },
    },
    pinning: {
      supported: true,
      use: {
        select: async () => ({ by: "server" }),
        deliver: async (pin) => {
          env.serverPins.push({ ...pin });
          env.writes.push({ by: "server" });
        },
      },
    },
    reload: { supported: true, use: async () => "reloaded" },
    presence: { supported: true, use: async () => "present" },
    ...overrides,
  };
  return { adapter, ...env };
}

function defineCountingAccessor(target, key, getValue) {
  const counter = { reads: 0 };
  Object.defineProperty(target, key, {
    enumerable: true,
    configurable: true,
    get() {
      counter.reads += 1;
      return getValue(counter.reads);
    },
  });
  return counter;
}

test("each supported capability and its applicable fields are read once", async () => {
  const env = createInMemoryEnv();
  const counts = {};
  const adapter = { agent: "claude-code" };

  const specs = {
    openPicker: async () => "opened",
    contextSize: async () => ({ totalWindow: 200, freeSpace: 50 }),
    rounds: (onEnd) => {
      env.roundListeners.add(onEnd);
      return () => env.roundListeners.delete(onEnd);
    },
    pinning: {
      select: async () => ({ by: "server" }),
      deliver: async (pin) => {
        env.serverPins.push({ ...pin });
        env.writes.push({ by: "server" });
      },
    },
    reload: async () => "new-session-needed",
    presence: async () => "absent",
  };

  for (const part of parts) {
    const declaration = {};
    counts[part] = {
      prop: defineCountingAccessor(adapter, part, () => declaration),
      supported: defineCountingAccessor(declaration, "supported", () => true),
      use: defineCountingAccessor(declaration, "use", () => specs[part]),
      reason: defineCountingAccessor(declaration, "reason", () => {
        throw new Error(`${part}.reason must not be read when supported`);
      }),
    };
  }

  const pinningUse = {};
  counts.pinning.select = defineCountingAccessor(
    pinningUse,
    "select",
    () => specs.pinning.select,
  );
  counts.pinning.deliver = defineCountingAccessor(
    pinningUse,
    "deliver",
    () => specs.pinning.deliver,
  );
  counts.pinning.use = defineCountingAccessor(
    adapter.pinning,
    "use",
    () => pinningUse,
  );
  // Reset pinning declaration read count back to 0 after wiring pinning.use
  counts.pinning.prop.reads = 0;

  const problems = await checkAdapter(adapter, env.hooks);
  assert.deepEqual(problems, []);
  assert.equal(env.roundListeners.size, 0);

  for (const part of parts) {
    assert.equal(counts[part].prop.reads, 1, `${part} read once`);
    assert.equal(
      counts[part].supported.reads,
      1,
      `${part}.supported read once`,
    );
    assert.equal(counts[part].use.reads, 1, `${part}.use read once`);
    assert.equal(counts[part].reason.reads, 0, `${part}.reason unread`);
  }
  assert.equal(counts.pinning.select.reads, 1, "pinning.use.select read once");
  assert.equal(
    counts.pinning.deliver.reads,
    1,
    "pinning.use.deliver read once",
  );
});

test("unsupported declarations are read once without reading or invoking use", async () => {
  const env = createInMemoryEnv();
  const counts = {};
  let invoked = false;
  const adapter = { agent: "pi" };

  for (const part of parts) {
    const declaration = {};
    counts[part] = {
      prop: defineCountingAccessor(adapter, part, () => declaration),
      supported: defineCountingAccessor(declaration, "supported", () => false),
      reason: defineCountingAccessor(
        declaration,
        "reason",
        () => `${part} unavailable`,
      ),
      use: defineCountingAccessor(declaration, "use", () => {
        invoked = true;
        throw new Error(`${part}.use must not be read when unsupported`);
      }),
    };
  }

  const problems = await checkAdapter(adapter, env.hooks);
  assert.deepEqual(problems, []);
  assert.equal(invoked, false);

  for (const part of parts) {
    assert.equal(counts[part].prop.reads, 1, `${part} read once`);
    assert.equal(
      counts[part].supported.reads,
      1,
      `${part}.supported read once`,
    );
    assert.equal(counts[part].reason.reads, 1, `${part}.reason read once`);
    assert.equal(counts[part].use.reads, 0, `${part}.use unread`);
  }
});

test("throwing capability accessor does not abandon other checks or hide bad results", async (t) => {
  for (const throwingPart of parts) {
    await t.test(throwingPart, async () => {
      const badPart = throwingPart === "presence" ? "reload" : "presence";
      const { adapter, roundListeners, hooks } = makeAdapter({
        [badPart]: { supported: true, use: async () => "invalid-outcome" },
      });
      const propReads = defineCountingAccessor(adapter, throwingPart, () => {
        throw new Error(`${throwingPart} boom`);
      });

      const problems = await checkAdapter(adapter, hooks);
      assert.equal(propReads.reads, 1);
      assert.ok(
        problems.some((p) => p.includes(throwingPart)),
        `expected problem for ${throwingPart}, got: ${problems.join("; ")}`,
      );
      assert.ok(
        problems.some((p) => p.includes(badPart) && p.includes("invalid")),
        `expected bad result for ${badPart}, got: ${problems.join("; ")}`,
      );
      assert.equal(roundListeners.size, 0);
    });
  }
});

test("throwing supported, reason, and use getters are isolated", async () => {
  const { adapter, roundListeners, hooks } = makeAdapter({
    openPicker: Object.defineProperty({}, "supported", {
      enumerable: true,
      get() {
        throw new Error("supported boom");
      },
    }),
    contextSize: {
      supported: false,
      get reason() {
        throw new Error("reason boom");
      },
    },
    reload: {
      supported: true,
      get use() {
        throw new Error("use boom");
      },
    },
    presence: { supported: true, use: async () => "bad-presence" },
  });

  const problems = await checkAdapter(adapter, hooks);
  assert.ok(problems.some((p) => p.includes("openPicker")));
  assert.ok(problems.some((p) => p.includes("contextSize")));
  assert.ok(problems.some((p) => p.includes("reload")));
  assert.ok(
    problems.some((p) => p.includes("presence") && p.includes("invalid")),
  );
  assert.equal(roundListeners.size, 0);
});

test("declarations that change on second read are evaluated once", async () => {
  const { adapter, roundListeners, hooks } = makeAdapter({
    presence: { supported: true, use: async () => "bad-value" },
  });
  let secondReadInvoked = false;

  const pickerReads = defineCountingAccessor(adapter, "openPicker", (read) => {
    if (read === 1) {
      return { supported: true, use: async () => "opened" };
    }
    return {
      supported: true,
      use: async () => {
        secondReadInvoked = true;
        return "bad-second-read";
      },
    };
  });

  const reloadReads = defineCountingAccessor(adapter, "reload", (read) => {
    if (read === 1) {
      return { supported: false, reason: "unsupported here" };
    }
    return {
      supported: true,
      use: async () => {
        secondReadInvoked = true;
        return "reloaded";
      },
    };
  });

  const contextReads = defineCountingAccessor(
    adapter,
    "contextSize",
    (read) => {
      if (read === 1) {
        return { supported: true, use: "not-a-function" };
      }
      return {
        supported: true,
        use: async () => {
          secondReadInvoked = true;
          return { totalWindow: 100, freeSpace: 50 };
        },
      };
    },
  );

  const problems = await checkAdapter(adapter, hooks);
  assert.equal(pickerReads.reads, 1);
  assert.equal(reloadReads.reads, 1);
  assert.equal(contextReads.reads, 1);
  assert.equal(secondReadInvoked, false);
  assert.equal(roundListeners.size, 0);

  assert.ok(!problems.some((p) => p.includes("openPicker")));
  assert.ok(!problems.some((p) => p.includes("reload")));
  assert.ok(problems.some((p) => p.includes("contextSize")));
  assert.ok(
    problems.some((p) => p.includes("presence") && p.includes("invalid")),
  );
});

test("invalid pinning methods are reported without hiding valid later capabilities", async (t) => {
  const cases = [
    {
      name: "null pinning.use",
      use: null,
    },
    {
      name: "non-function select",
      use: {
        select: "invalid",
        deliver: async () => {
          throw new Error("deliver must not be invoked");
        },
      },
    },
    {
      name: "non-function deliver",
      use: {
        select: async () => {
          throw new Error("select must not be invoked");
        },
        deliver: 42,
      },
    },
    {
      name: "throwing select getter",
      use: {
        get select() {
          throw new Error("select getter boom");
        },
        deliver: async () => {
          throw new Error("deliver must not be invoked");
        },
      },
    },
    {
      name: "throwing deliver getter",
      use: {
        select: async () => {
          throw new Error("select must not be invoked");
        },
        get deliver() {
          throw new Error("deliver getter boom");
        },
      },
    },
  ];

  for (const testCase of cases) {
    await t.test(testCase.name, async () => {
      let reloadCalls = 0;
      let presenceCalls = 0;
      const { adapter, roundListeners, serverPins, writes, hooks } =
        makeAdapter({
          pinning: { supported: true, use: testCase.use },
          reload: {
            supported: true,
            use: async () => {
              reloadCalls += 1;
              return "reloaded";
            },
          },
          presence: {
            supported: true,
            use: async () => {
              presenceCalls += 1;
              return "present";
            },
          },
        });

      const problems = await checkAdapter(adapter, hooks);
      assert.equal(
        problems.length,
        1,
        `unexpected problems: ${problems.join("; ")}`,
      );
      assert.ok(problems[0].includes("pinning"));
      assert.equal(reloadCalls, 1);
      assert.equal(presenceCalls, 1);
      assert.equal(serverPins.length, 0);
      assert.equal(writes.length, 0);
      assert.equal(roundListeners.size, 0);
    });
  }
});

test("method receivers are preserved across all six capabilities", async () => {
  const env = createInMemoryEnv();
  const seen = [];

  const openPicker = {
    supported: true,
    outcome: "opened",
    async use() {
      assert.equal(this, openPicker);
      seen.push("openPicker");
      return this.outcome;
    },
  };
  const contextSize = {
    supported: true,
    report: { totalWindow: 500, freeSpace: 250 },
    async use() {
      assert.equal(this, contextSize);
      seen.push("contextSize");
      return this.report;
    },
  };
  const rounds = {
    supported: true,
    listeners: env.roundListeners,
    use(onEnd) {
      assert.equal(this, rounds);
      seen.push("rounds");
      this.listeners.add(onEnd);
      return () => this.listeners.delete(onEnd);
    },
  };
  const pinningUse = {
    pins: env.serverPins,
    log: env.writes,
    async select() {
      assert.equal(this, pinningUse);
      seen.push("pinning.select");
      return { by: "server" };
    },
    async deliver(pin) {
      assert.equal(this, pinningUse);
      seen.push("pinning.deliver");
      this.pins.push({ ...pin });
      this.log.push({ by: "server" });
    },
  };
  const pinning = { supported: true, use: pinningUse };
  const reload = {
    supported: true,
    outcome: "reloaded",
    async use() {
      assert.equal(this, reload);
      seen.push("reload");
      return this.outcome;
    },
  };
  const presence = {
    supported: true,
    outcome: "present",
    async use() {
      assert.equal(this, presence);
      seen.push("presence");
      return this.outcome;
    },
  };

  const problems = await checkAdapter(
    {
      agent: "codex",
      openPicker,
      contextSize,
      rounds,
      pinning,
      reload,
      presence,
    },
    env.hooks,
  );

  assert.deepEqual(problems, []);
  assert.equal(env.roundListeners.size, 0);
  assert.deepEqual(seen, [
    "openPicker",
    "contextSize",
    "rounds",
    "pinning.select",
    "pinning.deliver",
    "reload",
    "presence",
  ]);
});

test("throwing agent accessor does not abandon other checks and skips pinning", async () => {
  let pinningCalled = false;
  let reloadCalled = false;
  const { adapter, roundListeners, hooks } = makeAdapter({
    pinning: {
      supported: true,
      use: {
        select: async () => {
          pinningCalled = true;
          return { by: "server" };
        },
        deliver: async () => {
          pinningCalled = true;
        },
      },
    },
    reload: {
      supported: true,
      use: async () => {
        reloadCalled = true;
        return "reloaded";
      },
    },
    presence: { supported: true, use: async () => "bad-presence" },
  });
  const agentReads = defineCountingAccessor(adapter, "agent", () => {
    throw new Error("agent boom");
  });

  const problems = await checkAdapter(adapter, hooks);
  assert.equal(agentReads.reads, 1);
  assert.equal(pinningCalled, false);
  assert.equal(reloadCalled, true);
  assert.equal(roundListeners.size, 0);
  assert.ok(problems.some((p) => p.includes("agent")));
  assert.ok(
    problems.some((p) => p.includes("presence") && p.includes("invalid")),
  );
});
